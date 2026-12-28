import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type ACPEngineInstallRecipe,
  type EngineInstallOutputState,
  type EngineInstallTerminalSetup,
  type GitInstallPlan,
  type InstallationView,
  installRecipeForPlatform,
} from '@kontourai/station-contracts/acp';
import { BUILTIN_STATION_AGENT_MCP_SERVER_IDS } from '@kontourai/station-contracts/agent';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { findEngineAgent } from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import {
  findCliBinaryAsync,
  recaptureLoginShellPath,
  resolveAugmentedPath,
  runCliCommand,
} from '../../providers/auth/cli-auth.js';
import { readNpmPrefix } from '../../providers/auth/npm-prefix.js';
import { NATIVE_ENGINE_INSTALLS } from '../../providers/llm/native-engine-installs.js';
import type { RuntimeContext } from '../../runtime/types.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import {
  isOperatorInPersonNotAgent,
  mayRunCommandsOnHost,
} from '../../security/coding-authority.js';
import { maySignInEngines } from '../../security/engine-login-authority.js';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineRefusalBody,
} from '../../security/managed-engine-limits.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  listValidatedACPRegistryEntries,
  namesSameExecutable,
} from '../../services/acp/acp-engine-descriptors.js';
import { engineInstallerFor } from '../../services/acp/engine-setup.js';
import {
  classifyInstallFailure,
  downloadFailure,
} from '../../services/engines/install-failure.js';
import {
  Installations,
  type InstallationsDeps,
  type Launch,
} from '../../services/engines/installations.js';
import {
  createInstallerAttempts,
  type InstallerAttempts,
} from '../../services/engines/installer-attempts.js';
import {
  allowedEnvironment,
  buildInstallerEnvironment,
} from '../../services/engines/installer-environment.js';
import {
  findWinget,
  installerShell,
  runnableCommand,
  windowsSystemPath,
} from '../../services/engines/installer-shell.js';
import {
  findGit,
  planGitInstall,
  readGitInstallHost,
  SYSTEM_PATH,
} from '../../services/setup/git-install.js';
import {
  ENGINE_INSTALL_PROJECT_ID,
  type TerminalSessions,
} from '../../services/terminal/terminal-sessions.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import {
  captureConfigurationMutation,
  configurationMutationResponse,
} from '../system/configuration-activation.js';

const NUMBER = z.string().min(1).max(64);
const installRequest = z
  .object({
    number: NUMBER,
    id: z.string().min(1).max(200),
    command: z.string().min(1).max(8192),
  })
  .strict();
const numberRequest = z.object({ number: NUMBER }).strict();
const installScope = (id: string) => ({
  projectId: ENGINE_INSTALL_PROJECT_ID,
  bindingKey: `install:${id}`,
});

/** An installer that builds its own tools takes a quarter of an hour on Windows. */
const INSTALLER_MAX_RUNTIME_MS = 30 * 60_000;

/** The tool Station helps install beside the engines. */
const GIT_TOOL = { id: 'git', name: 'Git', command: 'git' } as const;

/** The refusal code for anyone who is not the Station operator. */
const OPERATOR_ONLY_CODE = 'operator_only';

/**
 * The failure kinds every released client knows. A client that knows more says
 * so with `?failureKinds=a,b,c`; one that does not name a kind receives
 * `stopped` (the installer stopped, with its exit code) in its place, so an
 * older client's strict reader still returns the terminal and the output.
 */
const LEGACY_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'missing-node',
  'missing-tool',
  'network',
  'permissions',
  'stopped',
]);

function forClient<
  T extends { failure?: { kind: string; exitCode: number | null } },
>(read: T, accepted: string | undefined): T {
  const failure = read.failure;
  if (!failure || LEGACY_FAILURE_KINDS.has(failure.kind)) return read;
  if (accepted?.split(',').includes(failure.kind)) return read;
  return {
    ...read,
    failure: { kind: 'stopped', exitCode: failure.exitCode },
  };
}

/** How much of an installer's end is read to say why it stopped. */
const INSTALLER_TAIL_RECORDS = 256;
const INSTALLER_TAIL_BYTES = 512 * 1024;

type InstallerRecord = Awaited<
  ReturnType<TerminalSessions<Request>['list']>
>[number];

/** What the read says about an installer that has ended. */
type InstallerEnd = Pick<
  EngineInstallTerminalSetup,
  'failure' | 'installed' | 'output'
>;

/** The end of an installer's journal, and where the journal stands. */
async function readInstallerTail(
  terminals: TerminalSessions<Request>,
  record: InstallerRecord,
) {
  const scope = {
    projectId: record.projectId,
    bindingKey: record.bindingKey,
  };
  const head = await terminals.readInternal(scope, record.terminalId, 0, 2048);
  const tail = await terminals.readInternal(
    scope,
    record.terminalId,
    Math.max(0, head.journal.lastSeq - INSTALLER_TAIL_RECORDS),
    INSTALLER_TAIL_BYTES,
  );
  return { head: head.journal, tail: tail.journal };
}

/** How long a program gets to answer after an installer that ended badly. */
const PROGRAM_ANSWER_MS = 15_000;

/** The installed program, or null. Git's is the one Station starts. */
async function findProgram(command: string): Promise<string | null> {
  return command === GIT_TOOL.command
    ? ((await findGit()) ?? null)
    : findCliBinaryAsync(command);
}

/** The program is on this computer now, and answers when it is started. */
async function programStarts(command: string): Promise<boolean> {
  await recaptureLoginShellPath(undefined, { fresh: true });
  const program = await findProgram(command);
  if (!program) return false;
  const answer = await runCliCommand(
    program,
    ['--version'],
    undefined,
    undefined,
    {
      timeoutMs: PROGRAM_ANSWER_MS,
      killSignal: 'SIGKILL',
      // The same as its installer had: it only says its version.
      onlyEnv: allowedEnvironment(process.platform, process.env),
    },
  );
  return answer?.code === 0;
}

/**
 * What the installer printed that Station still holds, and why it ended badly
 * when it did, or why nothing was downloaded though it ended well. The text is read from the end of the terminal's journal. A
 * journal that starts after record 1 has lost its beginning; an unreadable one
 * has lost it all, and an installer that ended badly still says so with its
 * exit code.
 */
async function readInstallerOutput(
  terminals: TerminalSessions<Request>,
  record: InstallerRecord,
): Promise<InstallerEnd> {
  if (record.status === 'starting' || record.status === 'running') return {};
  const ended =
    record.status === 'exited' && record.exitCode === 0 ? 'succeeded' : 'bad';
  let output = '';
  // Whether the text starts where the installer's output did. A tail of it
  // may begin in the middle of a line.
  let complete = true;
  let kept: EngineInstallOutputState = 'complete';
  try {
    const { head, tail } = await readInstallerTail(terminals, record);
    if (head.firstSeq > 1 || head.reset) kept = 'truncated';
    output = tail.records.map((entry) => entry.data).join('');
    complete = (tail.records[0]?.seq ?? 1) === 1;
  } catch {
    kept = 'unavailable';
  }
  const failure =
    ended === 'bad'
      ? classifyInstallFailure({
          exitCode: record.exitCode ?? null,
          output,
          complete,
        })
      : complete
        ? downloadFailure(output)
        : undefined;
  return { output: kept, ...(failure ? { failure } : {}) };
}

async function setupBody(request: Request): Promise<unknown> {
  const read = await readBoundedRequestBody(request, 16 * 1024);
  if (read.status !== 'ok') return null;
  try {
    return JSON.parse(read.body);
  } catch {
    return null;
  }
}

/** One install the route can run: where it came from and how it is governed. */
interface InstallRecipe {
  entry: { id: string; name: string; command: string };
  install: ACPEngineInstallRecipe;
  /**
   * The managed-policy engine identity the install is checked against. A tool
   * beside the engines (Git) has none: the policy governs engines.
   */
  policyEngine?: string;
  /** Only this search path, for a command that may run as root. */
  path?: string;
}

/** Every engine install this Station can run on this platform. */
function installRecipes(platform = process.platform): InstallRecipe[] {
  const recipes: InstallRecipe[] = [];
  for (const native of NATIVE_ENGINE_INSTALLS) {
    const install = installRecipeForPlatform(native.install, platform);
    if (install)
      recipes.push({
        entry: { id: native.id, name: native.name, command: native.id },
        install,
        policyEngine: native.policyEngine,
      });
  }
  for (const item of listValidatedACPRegistryEntries({ detect: false })) {
    if (!item.builtin) continue;
    const install = installRecipeForPlatform(item.entry.install, platform);
    if (install)
      recipes.push({
        entry: item.entry,
        install,
        policyEngine: 'acp',
      });
  }
  return recipes;
}

/** The installations of a Station, and what tells how each one ended. */
export function createInstalling({
  home,
  terminals,
  attempts = createInstallerAttempts(),
  starts = programStarts,
  ...seams
}: {
  home: string;
  terminals: () => TerminalSessions<Request> | undefined;
  /** Watches installers and knows which began without their program. */
  attempts?: InstallerAttempts;
  /** Whether an engine's program is there and starts. */
  starts?: (command: string) => Promise<boolean>;
} & Pick<
  InstallationsDeps,
  'serverStart' | 'bootedAt' | 'followMs' | 'settleMs'
>) {
  const installations = new Installations({
    home,
    projectId: ENGINE_INSTALL_PROJECT_ID,
    terminals,
    describe: async (terminalId) => {
      const sessions = terminals();
      const record = (
        await sessions?.listInternal(ENGINE_INSTALL_PROJECT_ID)
      )?.find((one) => one.terminalId === terminalId);
      if (!sessions || !record) return { exitCode: null };
      const ended = asEnded(attempts, record);
      const { failure } = await readInstallerOutput(sessions, ended);
      const installed =
        failure !== undefined &&
        (await attempts.installedAnyway(terminalId, () =>
          starts(record.bindingKey.replace(/^install:/, '')),
        ));
      return {
        exitCode: ended.exitCode ?? null,
        ...(installed ? { installed } : failure ? { failure } : {}),
      };
    },
    ...seams,
  });
  return { installations, attempts, starts };
}
export type Installing = ReturnType<typeof createInstalling>;

/** Which of the operator's devices asks; it never leaves the server. */
function deviceOf(c: Context): string | undefined {
  const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
  return (
    principal &&
    createHash('sha256').update(principal.credential).digest('hex').slice(0, 16)
  );
}

/**
 * A stopped installer has no exit code of its own: a terminal records one
 * ended by a signal with code 0 beside the signal, and Windows has no signals.
 * Read as it stands, that would be a good install.
 */
function asEnded<T extends InstallerRecord>(
  attempts: InstallerAttempts,
  record: T,
): T {
  return record.exitSignal || attempts.wasStopped(record.terminalId)
    ? { ...record, exitCode: null }
    : record;
}

export function createEngineSetupActionsRoutes(deps: {
  configLoader: ConfigLoader;
  personalHost: boolean;
  terminals: () => TerminalSessions<Request> | undefined;
  /** The live terminal decision for this request: credential, scope, current. */
  terminalAllows: (
    request: Request,
    operation: 'observe' | 'operate',
  ) => boolean;
  /**
   * Whether this request's principal would pass the HTTP boundary for the
   * same path with another method (start is a POST, stop a DELETE). The read
   * is a GET, a lower tier, so it asks this before offering either.
   */
  operateAllows: (request: Request, method: 'POST' | 'DELETE') => boolean;
  current: (request: Request) => boolean;
  changed: () => void;
  apply?: RuntimeContext['applyAgentConfigurationMutation'];
  advertisedHttp: (id: string) => boolean;
  reconnect: (
    config: Awaited<
      ReturnType<ConfigLoader['loadACPConfig']>
    >['connections'][number],
  ) => Promise<boolean>;
  /** Where the installer's empty npm config lives. Default: under the home. */
  installerConfigDirectory?: string;
  installing: Installing;
  /** How Git is installed on this computer. Default: read from the computer. */
  gitInstall?: () => Promise<GitInstallPlan>;
  /** App Installer's own winget. Default: where Windows says it is. */
  winget?: () => Promise<string | null>;
}) {
  const app = new Hono();
  const { installations, attempts, starts } = deps.installing;
  const queue = createKeyedSerialQueue();
  /** Stops this installer if it comes to wait for an answer. */
  function watchInstaller(
    terminals: TerminalSessions<Request>,
    record: InstallerRecord,
  ) {
    const { terminalId } = record;
    attempts.watch({
      terminalId,
      progress: async () => {
        const now = (await terminals.listInternal(record.projectId)).find(
          (item) => item.terminalId === terminalId,
        );
        if (now?.status !== 'running' && now?.status !== 'starting')
          return null;
        const { head, tail } = await readInstallerTail(terminals, record);
        return {
          lastSeq: head.lastSeq,
          tail: tail.records.map((entry) => entry.data).join(''),
        };
      },
      stop: async () => {
        const now = await installations.read();
        if (now.terminalId === terminalId) await installations.stop(now.number);
      },
    });
  }
  /** The Station operator: their own credential or one of their own devices. */
  function isOperator(c: Context) {
    return (
      deps.current(c.req.raw) &&
      stationControlRequestAuthority(c.req.raw)?.kind !== 'caller' &&
      isOperatorInPersonNotAgent(c.req.raw)
    );
  }
  function guard(c: Context) {
    if (!deps.personalHost)
      return c.json(
        {
          success: false,
          error: 'Engine setup is available on personal Stations.',
        },
        404,
      );
    if (!isOperator(c))
      return c.json(
        {
          success: false,
          code: OPERATOR_ONLY_CODE,
          error: 'Complete this step from the Station operator’s device.',
        },
        403,
      );
  }
  // Three separate decisions, each re-read where it acts: watching an
  // installer, starting one, and stopping one.
  function mayWatch(c: Context) {
    return isOperator(c) && deps.terminalAllows(c.req.raw, 'observe');
  }
  function mayStart(c: Context) {
    return (
      isOperator(c) &&
      mayRunCommandsOnHost(c.req.raw, grantedPairingScope(c)) &&
      deps.terminalAllows(c.req.raw, 'operate')
    );
  }
  const mayStop = mayStart;
  const gitInstall =
    deps.gitInstall ?? (() => planGitInstall(readGitInstallHost()));
  /**
   * One install by id. Git is installed like an engine, through the same
   * checks and the same read-only terminal, but only where Station can run it
   * itself: a command for a person to copy never starts here.
   */
  async function recipe(id: string): Promise<InstallRecipe | null> {
    if (id !== GIT_TOOL.id)
      return installRecipes().find((item) => item.entry.id === id) ?? null;
    const plan = await gitInstall();
    return plan.how === 'run'
      ? {
          entry: GIT_TOOL,
          install: { command: plan.command },
          path:
            process.platform === 'win32' ? windowsSystemPath() : SYSTEM_PATH,
        }
      : null;
  }
  function assertPolicyAllows(found: InstallRecipe) {
    if (found.policyEngine)
      assertEngineAllowedByManagedPolicy(found.policyEngine, {});
  }
  function policyAllows(found: InstallRecipe) {
    try {
      assertPolicyAllows(found);
      return true;
    } catch {
      return false;
    }
  }
  /**
   * Whether its process, or something it started, is still there. A record can
   * say `failed` or even `exited` while that is being ended.
   */
  async function isAlive(terminalId: string): Promise<boolean> {
    const all = await deps.terminals()?.listInternal(ENGINE_INSTALL_PROJECT_ID);
    return (
      all?.some((one) => one.terminalId === terminalId && one.active) ?? false
    );
  }
  async function asAlive<T extends InstallerRecord | undefined>(
    record: T,
  ): Promise<T> {
    return record && (await isAlive(record.terminalId))
      ? { ...record, status: 'running' as const, exitCode: undefined }
      : record;
  }
  function terminalView(retained: InstallerRecord | undefined) {
    const record = retained && asEnded(attempts, retained);
    return record
      ? {
          projectSlug: ENGINE_INSTALL_PROJECT_ID,
          projectId: record.projectId,
          bindingKey: record.bindingKey,
          terminalId: record.terminalId,
          operationId: record.operationId,
          status: record.status,
          exitCode: record.exitCode ?? null,
        }
      : null;
  }
  const path = '/registry/:id/install-terminal';
  app.get(path, async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    const found = await recipe(c.req.param('id'));
    if (!found)
      return c.json(
        {
          success: false,
          error: 'No supported installer is available for this engine.',
        },
        404,
      );
    const terminals = deps.terminals();
    const watching = mayWatch(c) && !!terminals;
    const records = watching
      ? await terminals!.list(c.req.raw, installScope(found.entry.command))
      : [];
    const last = await asAlive(records.at(-1));
    const latest = last && asEnded(attempts, last);
    let read: InstallerEnd = {};
    if (watching && latest) {
      read = await readInstallerOutput(terminals!, latest);
      if (latest.status === 'running' || latest.status === 'starting')
        watchInstaller(terminals!, latest);
      else if (
        read.failure?.exitCode === 0 &&
        (await starts(found.entry.command))
      )
        read = { output: read.output };
      else if (
        read.failure &&
        (await attempts.installedAnyway(latest.terminalId, () =>
          starts(found.entry.command),
        ))
      )
        read = { output: read.output, installed: true };
    }
    return c.json({
      success: true,
      data: {
        name: found.entry.name,
        command: found.install.command,
        ...(found.install.docsUrl ? { docsUrl: found.install.docsUrl } : {}),
        allowed:
          mayStart(c) &&
          deps.operateAllows(c.req.raw, 'POST') &&
          !!terminals &&
          policyAllows(found),
        canStop:
          mayStop(c) && deps.operateAllows(c.req.raw, 'DELETE') && !!terminals,
        terminal: terminalView(latest),
        ...forClient(read, c.req.query('failureKinds')),
      },
    });
  });
  /** What a page shows of the record: nobody learns which device it was. */
  async function shown(c: Context): Promise<InstallationView> {
    const { startedFrom, ...record } = await installations.read();
    return {
      ...record,
      ...(startedFrom && startedFrom !== deviceOf(c)
        ? { startedElsewhere: true as const }
        : {}),
    };
  }
  const answer = async (c: Context) =>
    c.json({ success: true, data: await shown(c) });
  /** Refused: the page gets the present record with it, and shows that. */
  const refuse = async (c: Context, code: string, error: string) =>
    c.json({ success: false, code, error, record: await shown(c) }, 409);
  const outOfDate = (c: Context) =>
    refuse(c, 'installation-changed', 'This is how it stands by now.');
  app.get('/installation', async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    if (!mayWatch(c)) return c.json({ success: true, data: null });
    return answer(c);
  });
  /** Begins what the record has accepted; everything that takes time is here. */
  const launch =
    (c: Context, found: InstallRecipe): Launch =>
    async ({ number, assertWanted }) => {
      const terminals = deps.terminals();
      if (!terminals)
        return { reason: 'Terminals are unavailable on this Station.' };
      const file = installerShell();
      const run =
        file &&
        (await runnableCommand(
          found.install.command as string,
          deps.winget ?? findWinget,
        ));
      if (!file || !run)
        return {
          reason: `Station couldn’t find ${file ? 'Microsoft’s App Installer' : 'Windows PowerShell'} on this computer, so nothing was started. Follow the install guide instead.`,
        };
      const environment = buildInstallerEnvironment({
        platform: process.platform,
        source: process.env,
        path: found.path ?? (await resolveAugmentedPath()),
        configDirectory:
          deps.installerConfigDirectory ??
          join(deps.configLoader.getProjectHomeDir(), 'engine-install'),
        prefix: readNpmPrefix({
          env: process.env,
          platform: process.platform,
          home: homedir(),
          nodeExecutable: (await findCliBinaryAsync('npm')) ?? process.execPath,
        }),
      });
      const absent = !(await findProgram(found.entry.command));
      const opened = await terminals.openInternal(
        installScope(found.entry.command),
        {
          cwd: homedir(),
          cols: 100,
          rows: 30,
          operationId: number,
          maxRuntimeMs: INSTALLER_MAX_RUNTIME_MS,
          launch: {
            file,
            args:
              process.platform === 'win32'
                ? ['-NoProfile', '-Command', run]
                : ['-c', run],
            env: environment,
            environment: 'replace',
          },
        },
        async () => {
          // The last look before the process: whether it is still wanted, who
          // asked, what they may do and what the policy says now.
          assertWanted();
          if (guard(c) || !mayStart(c))
            throw new Error('Your access changed before it began.');
          assertPolicyAllows(found);
        },
      );
      if (absent) attempts.startedWithoutProgram(opened.terminalId);
      const [current] = (
        await terminals.listInternal(ENGINE_INSTALL_PROJECT_ID)
      ).filter((one) => one.terminalId === opened.terminalId);
      if (current) watchInstaller(terminals, current);
      return { terminalId: opened.terminalId };
    };
  const terminalScope = (c: Context) =>
    c.json(
      {
        success: false,
        code: 'terminal_scope',
        error:
          'Allow this device to run and view terminals before installing engines here.',
      },
      403,
    );
  app.post('/installation', async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    if (!mayStart(c)) return terminalScope(c);
    const parsed = installRequest.safeParse(await setupBody(c.req.raw));
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error: 'Review the installer command before starting.',
        },
        400,
      );
    const { number, id, command } = parsed.data;
    // First what runs: the plan can have changed because of it.
    const now = await installations.read();
    if (installations.isActive() && now.tool)
      return refuse(
        c,
        'installation-running',
        `${now.tool.name} is being installed. Wait for it to finish.`,
      );
    const found = await recipe(id);
    if (!found)
      return c.json(
        {
          success: false,
          error: 'No supported installer is available for this engine.',
        },
        404,
      );
    try {
      assertPolicyAllows(found);
    } catch (error) {
      return c.json(managedEngineRefusalBody(error), 403);
    }
    if (command !== found.install.command)
      return refuse(
        c,
        'engine-installer-changed',
        'The installer changed. Review its command again.',
      );
    const { name } = found.entry;
    const accepted = await installations.start(number, {
      tool: { id, name },
      startedFrom: deviceOf(c),
      launch: launch(c, found),
      allowed: () => !guard(c) && mayStart(c),
    });
    return accepted ? answer(c) : outOfDate(c);
  });
  /** What a request with nothing but a number does to the record. */
  const change =
    (what: (number: string, allowed: () => boolean) => Promise<boolean>) =>
    async (c: Context) => {
      const refused = guard(c);
      if (refused) return refused;
      if (!mayStop(c)) return terminalScope(c);
      const parsed = numberRequest.safeParse(await setupBody(c.req.raw));
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Read how the installation stands first.' },
          400,
        );
      return (await what(parsed.data.number, () => !guard(c) && mayStop(c)))
        ? answer(c)
        : outOfDate(c);
    };
  // Stopping never asks the managed policy: ending what runs must stay
  // possible when the policy no longer lets a new one start.
  app.delete(
    '/installation',
    change((number, allowed) => installations.stop(number, allowed)),
  );
  app.post(
    '/installation/check',
    change((number) => installations.checkAgain(number)),
  );
  app.post(
    '/installation/clear',
    change((number, allowed) => installations.clear(number, allowed)),
  );
  // Signing in is no installation and waits for none, except for the one of
  // the same engine: its program may be half there.
  app.post('/connections/:id/sign-in/start', async (c, next) => {
    // Who may not sign in gets that answer from the sign-in itself.
    if (!maySignInEngines(c)) return next();
    const now = await installations.read();
    if (installations.isActive() && now.tool) {
      const id = c.req.param('id');
      const saved = (await deps.configLoader.loadACPConfig()).connections.find(
        (one) => one.id === id,
      );
      const installer = saved ? engineInstallerFor(saved).installerId : id;
      if (installer === now.tool.id)
        return c.json(
          {
            success: false,
            code: 'installation-running',
            error: `${now.tool.name} is being installed. Wait for it to finish.`,
          },
          409,
        );
    }
    await next();
  });
  app.get('/connections/:id/station-tools', async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    const id = c.req.param('id');
    const config = (await deps.configLoader.loadACPConfig()).connections.find(
      (entry) => entry.id === id,
    );
    if (!config)
      return c.json({ success: false, error: 'Engine not found.' }, 404);
    const slug = await findEngineAgent(deps.configLoader, id, config.name);
    const agent = slug ? await deps.configLoader.loadAgent(slug) : null;
    const candidates = listValidatedACPRegistryEntries({
      detect: false,
    }).filter(
      (item) =>
        item.builtin && namesSameExecutable(config.command, item.entry.command),
    );
    const matched = candidates.some((item) =>
      isDeepStrictEqual(config.args ?? [], item.entry.args ?? []),
    );
    const builtin =
      matched || deps.advertisedHttp(id)
        ? undefined
        : (
            candidates.find((item) => item.entry.id === id) ??
            (candidates.length === 1 ? candidates[0] : undefined)
          )?.entry;
    return c.json({
      success: true,
      data: {
        agentSlug: slug,
        ...(builtin
          ? {
              recommended: {
                id: builtin.id,
                name: builtin.name,
                command: builtin.command,
                args: builtin.args ?? [],
              },
            }
          : {}),
        supported: deps.advertisedHttp(id),
        selected: BUILTIN_STATION_AGENT_MCP_SERVER_IDS.every((server) =>
          agent?.tools?.mcpServers.includes(server),
        ),
      },
    });
  });
  app.post('/connections/:id/recommended-setup', async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    if (!mayRunCommandsOnHost(c.req.raw, grantedPairingScope(c)))
      return c.json(
        { success: false, error: 'This device cannot change engine commands.' },
        403,
      );
    const input = await setupBody(c.req.raw);
    const parsed = z
      .object({
        id: z.string().min(1).max(128),
        command: z.string().min(1).max(4096),
        args: z.array(z.string().max(1024)).max(32),
      })
      .strict()
      .safeParse(input);
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error: 'Review the recommended setup before applying it.',
        },
        400,
      );
    return configurationMutationResponse(
      await captureConfigurationMutation(deps.apply, async (beginMutation) => {
        const refused = guard(c);
        if (refused) return refused;
        const entry = listValidatedACPRegistryEntries({ detect: false }).find(
          (item) => item.builtin && item.entry.id === parsed.data.id,
        )?.entry;
        if (
          !entry ||
          entry.command !== parsed.data.command ||
          !isDeepStrictEqual(entry.args ?? [], parsed.data.args)
        )
          return c.json(
            {
              success: false,
              error: 'The recommended setup changed. Review it again.',
            },
            409,
          );
        const config = await deps.configLoader.loadACPConfig();
        const saved = config.connections.find(
          (item) => item.id === c.req.param('id'),
        );
        if (!saved || !namesSameExecutable(saved.command, entry.command))
          return c.json(
            {
              success: false,
              error: 'Engine setup changed. Review its current connection.',
            },
            409,
          );
        try {
          assertEngineAllowedByManagedPolicy('acp', saved);
        } catch (error) {
          return c.json(managedEngineRefusalBody(error), 403);
        }
        if (guard(c))
          return c.json(
            { success: false, error: 'Permission changed before saving.' },
            403,
          );
        if (isDeepStrictEqual(saved.args ?? [], entry.args ?? []))
          return c.json({
            success: true,
            data: { connected: deps.advertisedHttp(saved.id) },
          });
        const next = { ...saved, args: [...(entry.args ?? [])] };
        config.connections = config.connections.map((item) =>
          item.id === saved.id ? next : item,
        );
        beginMutation();
        await deps.configLoader.saveACPConfig(config);
        const connected = await deps.reconnect(next);
        return c.json({ success: true, data: { connected } });
      }),
    );
  });
  app.post('/connections/:id/station-tools', async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    const id = c.req.param('id');
    return configurationMutationResponse(
      await captureConfigurationMutation(deps.apply, (beginMutation) =>
        queue.run(`tools:${id}`, async () => {
          const refused = guard(c);
          if (refused) return refused;
          const config = (
            await deps.configLoader.loadACPConfig()
          ).connections.find((entry) => entry.id === id);
          if (!config || !deps.advertisedHttp(id))
            return c.json(
              {
                success: false,
                error:
                  'Check this engine’s connection first. It must support Station’s HTTP tools.',
              },
              409,
            );
          try {
            assertEngineAllowedByManagedPolicy('acp', config);
          } catch (error) {
            return c.json(managedEngineRefusalBody(error), 403);
          }
          const slug = await findEngineAgent(
            deps.configLoader,
            id,
            config.name,
          );
          if (!slug)
            return c.json(
              {
                success: false,
                error:
                  'Finish connecting this engine before adding Station tools.',
              },
              409,
            );
          await deps.configLoader.mutateAgent(slug, (current) => {
            if (guard(c) || current.execution?.agentConnectionId !== id)
              throw new Error(
                'Engine setup or permission changed. Check it again.',
              );
            const selected = current.tools?.mcpServers ?? [];
            const missing = BUILTIN_STATION_AGENT_MCP_SERVER_IDS.filter(
              (server) => !selected.includes(server),
            );
            if (missing.length === 0) return null;
            beginMutation();
            return {
              ...current,
              tools: {
                ...current.tools,
                mcpServers: [...selected, ...missing],
              },
            };
          });
          deps.changed();
          return c.json({
            success: true,
            data: { agentSlug: slug, enabled: true },
          });
        }),
      ),
    );
  });
  return app;
}
