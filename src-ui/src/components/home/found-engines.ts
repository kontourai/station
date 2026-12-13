/**
 * found-engines — what Station found on the computer, as the rows Home lists.
 *
 * Two evidence sources, never merged into one guess:
 *
 * - The engine connections Station already has (`AgentConnectionView`): their
 *   readiness is the one derivation Customize reads (`deriveConnectionHealth`),
 *   and a sign-in counts as verified only on the engine's own sign-in check
 *   (a met `<command>-auth` prerequisite). An engine with no such check is
 *   `sign-in-not-checked`, never "Signed in".
 * - The status projection's detected-but-not-connected engines
 *   (`ExternalEngineReadinessProjection`). Those are suggestions: nothing is
 *   written until the person chooses Add.
 */

import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import type {
  AgentConnectionView,
  ConnectionConfig,
} from '@kontourai/station-contracts/tool';
import { connectionEngineId } from '../../utils/execution';
import {
  deriveConnectionHealth,
  engineHealthInput,
  programMissing,
} from '../../views/connections-hub/connection-health';

type FoundEngineStep =
  /** Claude Code or Codex, sign-in verified by the engine's own check. */
  | 'signed-in'
  /** Another engine whose sign-in check is met: ready, with no pill. */
  | 'ready'
  /** Installed, and the engine's check says it is not signed in. */
  | 'sign-in-needed'
  /** Ready to run, but Station has no way to check the sign-in. */
  | 'sign-in-not-checked'
  /** Detected, not connected: a suggestion until the person adds it. */
  | 'add'
  /** Found, and turned off: the row says so and how to turn it on. */
  | 'off'
  /** Found, with a state the row can only describe (failing, …). */
  | 'other';

export interface FoundEngine {
  /** Connection id, or the registry entry id for an `add` row. */
  id: string;
  name: string;
  step: FoundEngineStep;
  /** The sentence under the name, when the state has one. */
  detail?: string;
  /** `add` rows only: what the explicit add connects. */
  registryEntryId?: string;
  /**
   * `add` rows only: a built-in engine (Claude Code, Codex) that is on the
   * computer but that Station has not added. The engine page's own Add flow
   * adds it and goes on to its sign-in; `id` is the connection that flow opens.
   */
  addOnEnginePage?: true;
  /** Engines with a sign-in check and an allowance meter. */
  allowanceEngine?: 'claude' | 'codex';
  /**
   * How Home signs this engine in. `account`: Station signs in the engine's
   * default account (Claude Code, Codex), with the engine's own terminal
   * command as the way to do it by hand. `panel`: an engine reached as a local
   * command, through the sign-in sheet Customize › Engines uses.
   */
  signIn?: { kind: 'account'; command: string } | { kind: 'panel' };
  /** Whose subscription a successful allowance read proves. */
  subscription?: 'Claude' | 'ChatGPT';
}

/**
 * Station has verified this engine connection's sign-in: its login
 * prerequisite (`<command>-auth`, written by the engine's sign-in check) is
 * met. A login Station cannot check is written as errored, never met, and an
 * engine with no such row has no check at all.
 */
export function engineSignInVerified(
  connection: Pick<ConnectionConfig, 'prerequisites'> | undefined,
): boolean {
  return Boolean(
    connection?.prerequisites?.some(
      (prerequisite) =>
        prerequisite.id.endsWith('-auth') &&
        prerequisite.status === 'installed',
    ),
  );
}

const SIGN_IN_COMMANDS = { claude: 'claude auth login', codex: 'codex login' };
const SUBSCRIPTIONS = { claude: 'Claude', codex: 'ChatGPT' } as const;

/** The fixed order new chats use: Claude Code, Codex, then the rest by name. */
function engineOrder({ id }: FoundEngine): number {
  return id === 'claude' ? 0 : id === 'codex' ? 1 : 2;
}

function fromConnection(
  connection: AgentConnectionView,
  engineId: string | undefined,
): FoundEngine | undefined {
  const input = engineHealthInput(connection);
  if (programMissing(input)) return undefined;
  const health = deriveConnectionHealth(input);
  const base = {
    id: connection.id,
    name: connection.name,
    ...(engineId === 'claude' || engineId === 'codex'
      ? { allowanceEngine: engineId, subscription: SUBSCRIPTIONS[engineId] }
      : {}),
  } satisfies Omit<FoundEngine, 'step'> as Omit<FoundEngine, 'step'>;
  if (health.verdict === 'ready') {
    if (engineSignInVerified(connection))
      return base.allowanceEngine
        ? { ...base, step: 'signed-in' }
        : { ...base, step: 'ready', detail: 'Ready to run chats.' };
    return {
      ...base,
      step: 'sign-in-not-checked',
      detail: `Installed. Station can’t check ${connection.name}’s sign-in; if a chat fails, it will say why.`,
    };
  }
  if (health.label === 'Sign in required')
    return {
      ...base,
      step: 'sign-in-needed',
      ...(connection.type === 'acp'
        ? { signIn: { kind: 'panel' as const } }
        : base.allowanceEngine
          ? {
              signIn: {
                kind: 'account' as const,
                command: SIGN_IN_COMMANDS[base.allowanceEngine],
              },
            }
          : {}),
      detail: 'Installed. Not signed in yet, so it can’t run chats.',
    };
  return {
    ...base,
    step: health.verdict === 'off' ? 'off' : 'other',
    ...(health.reason ? { detail: health.reason } : {}),
  };
}

/** Add targets from the host's discovery, excluding connections already saved. */
export function foundEngineAddTarget(
  entry: ExternalEngineReadinessProjection,
  connections: readonly AgentConnectionView[],
): { id: string; registryEntryId?: string } | undefined {
  if (!entry.detected) return undefined;
  if (entry.registryEntryId)
    return entry.reason === 'not_connected'
      ? { id: entry.registryEntryId, registryEntryId: entry.registryEntryId }
      : undefined;
  if (!entry.engineConnectionId && entry.reason !== 'disabled') {
    const supported = connections.find(
      (connection) => connectionEngineId(connection) === entry.engineId,
    );
    return { id: supported?.id ?? entry.engineId };
  }
  return undefined;
}

/** The engines Station found, in the new-chat order. */
export function buildFoundEngines({
  connections,
  detected,
}: {
  connections: readonly AgentConnectionView[];
  detected: readonly ExternalEngineReadinessProjection[];
}): FoundEngine[] {
  const rows: FoundEngine[] = [];
  const added = new Set<string>();
  for (const connection of connections) {
    if (connection.setup.state === 'available') continue;
    // Saved connections suppress Add even when the program is missing.
    const engineId = connectionEngineId(connection);
    added.add(connection.id);
    if (engineId) added.add(engineId);
    if (engineId === 'station') continue;
    const row = fromConnection(connection, engineId);
    if (row) rows.push(row);
  }
  for (const entry of detected) {
    const target = foundEngineAddTarget(entry, connections);
    if (!target || added.has(target.id)) continue;
    rows.push({
      ...target,
      name: entry.name,
      step: 'add',
      ...(target.registryEntryId ? {} : { addOnEnginePage: true }),
      detail: 'Found on this computer',
    });
    added.add(target.id);
  }
  return rows.sort(
    (a, b) => engineOrder(a) - engineOrder(b) || a.name.localeCompare(b.name),
  );
}

const NUMBER_WORDS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
];

function count(total: number): string {
  return NUMBER_WORDS[total] ?? String(total);
}

/**
 * The sentence under Home's heading. It names the computer Station runs on, so
 * a phone reading this Home is told which machine was searched.
 */
export function foundEnginesLede(
  rows: readonly FoundEngine[],
  hostName: string,
  canStart = false,
): string | undefined {
  const size = rows.length;
  if (!size) return undefined;
  const only = size === 1;
  const found = `Station found ${count(size)} coding ${only ? 'engine' : 'engines'} on ${hostName}`;
  const totals: Partial<Record<FoundEngineStep, number>> = {};
  for (const { step } of rows) totals[step] = (totals[step] ?? 0) + 1;
  const signedIn = (totals['signed-in'] ?? 0) + (totals.ready ?? 0);
  const runnable = signedIn || totals['sign-in-not-checked'];
  // A provider can power Station's own agent without a local coding engine.
  if (canStart && !runnable) return `${found}. Ready to chat.`;
  if (!runnable && totals.add)
    return totals.off
      ? `${found}. Turn one on or add one to start.`
      : `${found}. ${only ? 'Add it' : 'Add one'} to start.`;
  if (totals.off === size)
    return `${found}. ${only ? 'Turn it on' : 'Turn one on'} to start.`;
  const needsSignIn = totals['sign-in-needed'];
  if (needsSignIn) {
    const lead = count(needsSignIn);
    return `${found}. ${lead[0].toUpperCase()}${lead.slice(1)} ${
      needsSignIn === 1 ? 'needs' : 'need'
    } you to sign in.`;
  }
  if (signedIn === size)
    return `${found}, ${
      only ? '' : size === 2 ? 'both ' : 'all '
    }signed in. You can start right away.`;
  if (runnable) return `${found}. You can start right away.`;
  return `${found}. ${only ? "It can't" : 'None of them can'} run chats yet.`;
}

/**
 * The share of the weekly allowance left, from the weekly window of a
 * provider-reported allowance. `undefined` when the provider reported no
 * weekly window, so no number is claimed.
 */
export function weeklyAllowanceLeft(
  windows: readonly { usedPercent: number; durationSeconds?: number }[],
): number | undefined {
  const weekly = windows.find((window) => window.durationSeconds === 604_800);
  if (!weekly) return undefined;
  return Math.min(100, Math.max(0, Math.round(100 - weekly.usedPercent)));
}
