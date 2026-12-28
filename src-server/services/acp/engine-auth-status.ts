/**
 * Whether an engine reached through a local command is signed in (#1940),
 * from two kinds of evidence, in this order:
 *
 * 1. The engine's documented status command, from its built-in descriptor,
 *    read by that descriptor's rule. argv only (no shell), bounded in time
 *    and output, killed at the deadline. An exit code alone never reads as
 *    signed in unless the rule says the vendor documents that.
 * 2. What the engine itself said: refusing a chat with ACP `auth_required`
 *    (signed out), or finishing a Station-started sign-in the way the
 *    protocol defines success (signed in, as the engine reports it).
 *
 * A session that merely starts is not evidence: some engines accept
 * `session/new` and refuse only at the first prompt.
 */

import { RequestError } from '@agentclientprotocol/sdk/unstable';
import type { ACPEngineAuthStatusRule } from '@kontourai/station-contracts/acp';
import type {
  EngineSignInSource,
  EngineSignInState,
  EngineSignInStatus,
} from '@kontourai/station-contracts/engine-sign-in';
import {
  type CliCommandResult,
  findCliBinaryAsync,
  runCliCommand,
} from '../../providers/auth/cli-auth.js';
import { engineAllowedByManagedPolicy } from '../../security/managed-engine-limits.js';
import { engineHostAuth } from '../engine-host-auth/service.js';
import {
  namesSameExecutable,
  registryAuthFor,
  registryLaunchEnvFor,
  stationOwnsEngineSignIn,
} from './acp-engine-descriptors.js';
import { engineCredentialEnvFor } from './engine-credentials.js';

/**
 * ACP's `auth_required` error, in the exact shape the ACP SDK's
 * `RequestError.authRequired` builds: code -32000 and a message beginning
 * "Authentication required". The code alone is not enough: -32000 opens
 * JSON-RPC's generic server-error range.
 */
const ACP_AUTH_REQUIRED = RequestError.authRequired();

export function isAcpAuthRequired(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === ACP_AUTH_REQUIRED.code &&
    typeof message === 'string' &&
    message.startsWith(ACP_AUTH_REQUIRED.message)
  );
}

const ENGINE_STATUS_COMMAND_TIMEOUT_MS = 8_000;
const ENGINE_STATUS_COMMAND_MAX_OUTPUT = 64 * 1024;
/** How long a status command's answer is reused before it runs again. */
const ENGINE_STATUS_TTL_MS = 60_000;

interface ConnectionLike {
  id: string;
  command: string;
  args?: string[];
}

function executionKey(connection: ConnectionLike): string {
  return JSON.stringify([connection.command, connection.args ?? []]);
}

function jsonField(stdout: string, field: string): unknown {
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)[field]
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads one finished status command. Exported for the rule's own tests. */
export function readStatusCommandResult(
  result: CliCommandResult | null,
  rule: ACPEngineAuthStatusRule,
): EngineSignInState {
  if (!result || result.timedOut || result.outputTruncated) return 'unknown';
  if (rule.signedInJsonField) {
    const field = jsonField(result.stdout, rule.signedInJsonField);
    if (field === false) return 'unauthenticated';
    if (field === true && result.code === 0) return 'authenticated';
  }
  const output = `${result.stdout}\n${result.stderr}`.toLowerCase();
  const mentions = (fragments: readonly string[] | undefined) =>
    (fragments ?? []).some((fragment) =>
      output.includes(fragment.toLowerCase()),
    );
  if (mentions(rule.signedOutText)) return 'unauthenticated';
  if (
    result.code !== null &&
    (rule.signedOutExitCodes ?? []).includes(result.code)
  )
    return 'unauthenticated';
  if (result.code !== 0) return 'unknown';
  if (mentions(rule.signedInText)) return 'authenticated';
  if (rule.exitZeroMeansSignedIn === true) return 'authenticated';
  return 'unknown';
}

export type StatusCommandRunner = (
  command: string,
  args: string[],
  env: Record<string, string> | undefined,
) => Promise<CliCommandResult | null>;

let timeoutMs = ENGINE_STATUS_COMMAND_TIMEOUT_MS;
const defaultRunner: StatusCommandRunner = (command, args, env) =>
  runCliCommand(command, args, undefined, env, {
    timeoutMs,
    maxBuffer: ENGINE_STATUS_COMMAND_MAX_OUTPUT,
    killSignal: 'SIGKILL',
  });

interface Observation {
  state: EngineSignInState;
  source: EngineSignInSource;
  at: number;
}

const accountScopes = new Map<string, string>();
function rememberAccountScope(connection: ConnectionLike): void {
  const scope = registryAuthFor(connection)?.auth.terminalAccount?.scope;
  if (scope) accountScopes.set(connection.id, scope);
  else accountScopes.delete(connection.id);
}

const commandResults = new Map<
  string,
  { key: string; observation: Observation | null }
>();
const inFlight = new Map<
  string,
  { key: string; promise: Promise<Observation | null> }
>();
const engineEvidence = new Map<
  string,
  { key: string; observation: Observation }
>();
/** When a refused engine's sign-in last worked again, by connection. */
const workingSince = new Map<string, string>();
let runner: StatusCommandRunner = defaultRunner;
let now: () => number = Date.now;

/** Test seams: the command runner and the clock. */
export function setEngineStatusTestHooks(hooks: {
  runner?: StatusCommandRunner;
  now?: () => number;
  timeoutMs?: number;
}): void {
  runner = hooks.runner ?? defaultRunner;
  now = hooks.now ?? Date.now;
  timeoutMs = hooks.timeoutMs ?? ENGINE_STATUS_COMMAND_TIMEOUT_MS;
}

export function resetEngineAuthStatus(): void {
  accountScopes.clear();
  commandResults.clear();
  inFlight.clear();
  engineEvidence.clear();
  workingSince.clear();
}

/**
 * Whether an engine's own last words before it stopped are its vendor's
 * documented signed-out text: the descriptor's `statusRule.signedOutText`,
 * the same fragments its status command is read by. Kiro CLI signed out
 * refuses to start with "Not logged in. … run `kiro-cli login` first." on
 * stderr rather than an ACP `auth_required`, so this is the only refusal it
 * gives. An engine with no declared text never matches.
 */
export function stderrSaysSignedOut(
  connection: ConnectionLike,
  line: string | undefined,
): boolean {
  if (!line) return false;
  const fragments = registryAuthFor(connection)?.auth.statusRule?.signedOutText;
  const lower = line.toLowerCase();
  return (fragments ?? []).some((fragment) =>
    lower.includes(fragment.toLowerCase()),
  );
}

/** The engine refused a chat because it needs a sign-in. */
export function recordEngineSignInRefused(connection: ConnectionLike): void {
  rememberAccountScope(connection);
  engineEvidence.set(connection.id, {
    key: executionKey(connection),
    observation: { state: 'unauthenticated', source: 'refusal', at: now() },
  });
  workingSince.delete(connection.id);
  invalidateEngineStatus(connection.id);
}

/** A Station-started sign-in succeeded (`authenticate` answered, or the terminal login exited 0). */
export function recordEngineAuthenticated(connection: ConnectionLike): void {
  rememberAccountScope(connection);
  engineEvidence.set(connection.id, {
    key: executionKey(connection),
    observation: { state: 'authenticated', source: 'sign-in', at: now() },
  });
  workingSince.set(connection.id, new Date(now()).toISOString());
  invalidateEngineStatus(connection.id);
}

/**
 * What became of a refused sign-in: it still stands, or since when it works
 * again. Neither is known after a restart.
 */
export function engineSignInAfterRefusal(connectionId: string): {
  refused: boolean;
  workingSince?: string;
} {
  const since = workingSince.get(connectionId);
  return {
    refused: engineEvidence.get(connectionId)?.observation.source === 'refusal',
    ...(since ? { workingSince: since } : {}),
  };
}

/**
 * The engine answered a prompt, so an earlier refusal no longer describes it
 * (the person may have signed in outside Station). Clears only a refusal;
 * an answer is not itself sign-in evidence.
 */
export function clearEngineSignInRefusal(connection: ConnectionLike): void {
  const evidence = engineEvidence.get(connection.id);
  if (
    evidence?.key === executionKey(connection) &&
    evidence.observation.source === 'refusal'
  ) {
    engineEvidence.delete(connection.id);
    workingSince.set(connection.id, new Date(now()).toISOString());
  }
}

/** Forget a cached status-command answer so the next read runs it again. */
export function invalidateEngineStatus(connectionId: string): void {
  commandResults.delete(connectionId);
  inFlight.delete(connectionId);
}

/**
 * A person signed in or out here, or saved or removed a key. Unlike a failed
 * attempt, this makes everything worthless that was known about the account.
 */
export function engineAccountChanged(connectionId: string): void {
  invalidateEngineStatus(connectionId);
  for (const changed of accountListeners) changed(connectionId);
}

const accountListeners = new Set<(connectionId: string) => void>();

/** For whoever keeps an answer that depends on the account. */
export function onEngineAccountChanged(
  changed: (connectionId: string) => void,
): () => void {
  accountListeners.add(changed);
  return () => accountListeners.delete(changed);
}

/** Retire observations when a connection is removed or its invocation changes. */
export function forgetEngineAuthStatus(connectionId: string): void {
  invalidateEngineStatus(connectionId);
  engineEvidence.delete(connectionId);
  workingSince.delete(connectionId);
  accountScopes.delete(connectionId);
}

export function forgetSharedEngineAccountStatus(connectionId: string): void {
  const scope = accountScopes.get(connectionId);
  forgetEngineAuthStatus(connectionId);
  if (scope === undefined) return;
  for (const [id, candidateScope] of accountScopes)
    if (candidateScope === scope) forgetEngineAuthStatus(id);
}

async function statusCommandFor(
  connection: ConnectionLike,
): Promise<{ command: string; args: string[] } | null> {
  const descriptor = registryAuthFor(connection);
  const argv = descriptor?.auth.statusCommand;
  if (!descriptor || !argv || argv.length === 0 || !descriptor.auth.statusRule)
    return null;
  const [argv0, ...args] = argv as [string, ...string[]];
  // The engine's own program: run the binary this connection launches (it
  // may be a full path), not whatever else on PATH shares the name.
  const program = namesSameExecutable(argv0, descriptor.command)
    ? connection.command
    : argv0;
  const resolved = await findCliBinaryAsync(program);
  return resolved ? { command: resolved, args } : null;
}

async function runStatusCommand(
  connection: ConnectionLike,
): Promise<Observation | null> {
  // #4515: an ACP engine the managed policy does not allow is never run,
  // not even for its sign-in status.
  if (!engineAllowedByManagedPolicy('acp')) return null;
  const auth = registryAuthFor(connection)?.auth;
  const rule = auth?.statusRule;
  const target = await statusCommandFor(connection);
  if (!rule || !target) return null;
  const credentials = engineCredentialEnvFor(connection) ?? {};
  const env = { ...registryLaunchEnvFor(connection), ...credentials };
  const result = await runner(
    target.command,
    target.args,
    Object.keys(env).length > 0 ? env : undefined,
  );
  const state = readStatusCommandResult(result, rule);
  // No vendor documents its status command reading a key from the
  // environment, so with one present "signed out" is not established.
  const keyPresent = (auth.credentialEnvVars ?? []).some(
    (name) => !!(credentials[name] ?? process.env[name]),
  );
  return {
    state: state === 'unauthenticated' && keyPresent ? 'unknown' : state,
    source: 'status-command',
    at: now(),
  };
}

/** Whether the connection's engine has a status command Station may run. */
export function engineStatusCheckable(connection: ConnectionLike): boolean {
  const auth = registryAuthFor(connection)?.auth;
  return !!auth?.statusCommand?.length && !!auth.statusRule;
}

async function commandObservation(
  connection: ConnectionLike,
  refresh: boolean,
  detectOnly = false,
): Promise<Observation | null> {
  // A changed command means a different program; never reuse its answer.
  const key = executionKey(connection);
  const cached = commandResults.get(connection.id);
  // Detect only: what an earlier run recorded, however old, and never a run.
  if (detectOnly) return cached?.key === key ? cached.observation : null;
  if (
    !refresh &&
    cached &&
    cached.key === key &&
    (cached.observation === null ||
      now() - cached.observation.at < ENGINE_STATUS_TTL_MS)
  )
    return cached.observation;
  const pending = inFlight.get(connection.id);
  if (pending?.key === key) return pending.promise;
  const run = runStatusCommand(connection)
    .catch(() => null)
    .then((observation) => {
      if (inFlight.get(connection.id)?.promise !== run) return null;
      commandResults.set(connection.id, { key, observation });
      return observation;
    })
    .finally(() => {
      if (inFlight.get(connection.id)?.promise === run)
        inFlight.delete(connection.id);
    });
  inFlight.set(connection.id, { key, promise: run });
  return run;
}

/**
 * The connection's sign-in status. `refresh` reruns the status command
 * instead of reusing an answer younger than {@link ENGINE_STATUS_TTL_MS}.
 * `commandOnly` leaves out what the engine said: readiness gates chats on
 * this answer, and a refusal is cleared only by a later answered prompt, so
 * gating on it could keep a person who signed in elsewhere locked out.
 * `detectOnly` never runs the status command: it answers from the Station
 * vault, a status an earlier run recorded, or what the engine itself said,
 * for a connection that is turned off or not added.
 */
export async function engineSignInStatus(
  connection: ConnectionLike,
  options: {
    refresh?: boolean;
    commandOnly?: boolean;
    detectOnly?: boolean;
  } = {},
): Promise<EngineSignInStatus> {
  // An engine Station signs in itself: its status is the vault's, read
  // without running anything.
  if (stationOwnsEngineSignIn(connection)) {
    const vault = engineHostAuth()?.status({
      connectionId: connection.id,
      credentialProfileRef: 'default',
    });
    if (!vault || vault.state === 'unknown')
      return { state: 'unknown', source: 'none', checkable: false };
    return {
      state: vault.state === 'signed-in' ? 'authenticated' : 'unauthenticated',
      source: 'station-vault',
      observedAt: new Date(now()).toISOString(),
      checkable: false,
    };
  }
  rememberAccountScope(connection);
  const checkable = engineStatusCheckable(connection);
  const fromCommand = checkable
    ? await commandObservation(
        connection,
        options.refresh === true,
        options.detectOnly === true,
      )
    : null;
  const evidence = engineEvidence.get(connection.id);
  const chosen =
    fromCommand && fromCommand.state !== 'unknown'
      ? fromCommand
      : options.commandOnly
        ? null
        : evidence?.key === executionKey(connection)
          ? evidence.observation
          : null;
  if (!chosen) return { state: 'unknown', source: 'none', checkable };
  return {
    state: chosen.state,
    source: chosen.source,
    observedAt: new Date(chosen.at).toISOString(),
    checkable,
  };
}
