import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type ACPEngineInstallRecipe,
  type EngineInstallOutputState,
  type EngineInstallTerminalSetup,
  type GitInstallPlan,
  installRecipeForPlatform,
} from '@kontourai/station-contracts/acp';
import { BUILTIN_STATION_AGENT_MCP_SERVER_IDS } from '@kontourai/station-contracts/agent';
import { gitCommand, MISSING_GIT } from '@kontourai/station-shared/git';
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
import {
  assertEngineAllowedByManagedPolicy,
  isManagedEngineRefusal,
  managedEngineRefusalBody,
} from '../../security/managed-engine-limits.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  listValidatedACPRegistryEntries,
  namesSameExecutable,
} from '../../services/acp/acp-engine-descriptors.js';
import {
  classifyInstallFailure,
  downloadFailure,
} from '../../services/engines/install-failure.js';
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

const installRequest = z
  .object({
    command: z.string().min(1).max(8192),
    operationId: z.string().min(1).max(128),
  })
  .strict();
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
const NPM_GLOBAL_INSTALL = /(?:^|[\s;&|(])npm(?:\.cmd)?\s+(?:i|install)\s+-g\b/;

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

/**
 * The installed program, or null. Apple's stand-in for Git is not one:
 * starting it opens Apple's install window.
 */
async function findProgram(command: string): Promise<string | null> {
  if (command === GIT_TOOL.command && gitCommand() === MISSING_GIT) return null;
  return findCliBinaryAsync(command);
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
  /** Recipes in one group write to the same place, so they run one at a time. */
  group?: string;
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
        ...(install.command && NPM_GLOBAL_INSTALL.test(install.command)
          ? { group: 'npm-global' }
          : {}),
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
        ...(install.command && NPM_GLOBAL_INSTALL.test(install.command)
          ? { group: 'npm-global' }
          : {}),
      });
  }
  return recipes;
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
  /** Watches installers and knows which began without their program. */
  attempts?: InstallerAttempts;
  /** Whether an engine's program is there and starts. */
  programStarts?: (command: string) => Promise<boolean>;
  /** How Git is installed on this computer. Default: read from the computer. */
  gitInstall?: () => Promise<GitInstallPlan>;
  /** Test seam: what the numbers of this server start begin with. */
  serverStart?: string;
  /** App Installer's own winget. Default: where Windows says it is. */
  winget?: () => Promise<string | null>;
}) {
  const app = new Hono();
  const attempts = deps.attempts ?? createInstallerAttempts();
  /**
   * Every installation has a number that Station hands out with its state, and
   * that names this start of the server. One number starts at most one
   * installer: a number that was stopped, used, or comes from an earlier start
   * of the server starts nothing. So what is known of them may end with it.
   */
  const thisStart = deps.serverStart ?? randomUUID().slice(0, 8);
  const newNumber = () => `${thisStart}.${randomUUID()}`;
  const isOfThisStart = (operationId: string) =>
    operationId.startsWith(`${thisStart}.`);
  const stoppedEarly = new Set<string>();
  const used = new Set<string>();
  /** The start that is on its way to a terminal, by its installer. */
  const preparing = new Map<string, string>();
  const numbered = (bindingKey: string, operationId: string) =>
    `${bindingKey}:${operationId}`;
  const starts = deps.programStarts ?? programStarts;
  /** Stops this installer if it comes to wait for an answer. */
  function watchInstaller(
    terminals: TerminalSessions<Request>,
    record: InstallerRecord,
  ) {
    const { terminalId, operationId } = record;
    if (!operationId) return;
    const scope = {
      projectId: record.projectId,
      bindingKey: record.bindingKey,
    };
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
      stop: () =>
        terminals.closeInternal(scope, terminalId, undefined, { operationId }),
    });
  }
  const queue = createKeyedSerialQueue();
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
   * A stopped installer has no exit code of its own: a terminal records one
   * ended by a signal with code 0 beside the signal, and Windows has no
   * signals. Read as it stands, that would be a good install.
   */
  function asEnded<T extends InstallerRecord | undefined>(record: T): T {
    return record &&
      (record.exitSignal || attempts.wasStopped(record.terminalId))
      ? { ...record, exitCode: null }
      : record;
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
    const record = asEnded(retained);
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
  /** The group an installer's binding belongs to, if it has one. */
  function groupOf(bindingKey: string): string | undefined {
    return installRecipes().find(
      (item) => installScope(item.entry.command).bindingKey === bindingKey,
    )?.group;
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
    const latest = asEnded(await asAlive(records.at(-1)));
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
        ...(watching
          ? {
              preparing:
                preparing.get(installScope(found.entry.command).bindingKey) ??
                null,
            }
          : {}),
        ...(mayStart(c) ? { operation: newNumber() } : {}),
        ...forClient(read, c.req.query('failureKinds')),
      },
    });
  });
  app.post(path, async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    if (!mayStart(c))
      return c.json(
        {
          success: false,
          code: 'terminal_scope',
          error:
            'Allow this device to run and view terminals before installing engines here.',
        },
        403,
      );
    const body = await setupBody(c.req.raw);
    const parsed = installRequest.safeParse(body);
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error: 'Review the installer command before starting.',
        },
        400,
      );
    const initial = await recipe(c.req.param('id'));
    if (!initial)
      return c.json(
        {
          success: false,
          error: 'No supported installer is available for this engine.',
        },
        404,
      );
    const { operationId } = parsed.data;
    const { bindingKey } = installScope(initial.entry.command);
    // Asked meanwhile, Station says that it is on its way.
    if (!preparing.has(bindingKey)) preparing.set(bindingKey, operationId);
    const begin = async () => {
      const refused = guard(c);
      if (refused) return refused;
      // Re-read after the wait: the credential, its scope and the policy may
      // all have changed while this request queued.
      if (!mayStart(c))
        return c.json(
          {
            success: false,
            code: 'terminal_scope',
            error:
              'Allow this device to run and view terminals before installing engines here.',
          },
          403,
        );
      const found = await recipe(c.req.param('id'));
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
      if (parsed.data.command !== found.install.command)
        return c.json(
          {
            success: false,
            code: 'engine-installer-changed',
            error: 'The installer changed. Review its command again.',
          },
          409,
        );
      const terminals = deps.terminals();
      if (!terminals)
        return c.json(
          {
            success: false,
            error: 'Terminals are unavailable on this Station.',
          },
          503,
        );
      const scope = installScope(found.entry.command);
      const stopped = () =>
        stoppedEarly.has(numbered(scope.bindingKey, operationId));
      const wasStopped = () =>
        c.json(
          {
            success: false,
            code: 'engine-install-stopped',
            error: 'This installation was stopped before it started.',
          },
          409,
        );
      const records = await terminals.list(c.req.raw, scope);
      // The workloads that are alive, by id: a record can say `failed` while
      // its process is still running or still ending.
      const allInstallers = await terminals.listInternal(
        ENGINE_INSTALL_PROJECT_ID,
      );
      const busy = (record: { status: string; active?: boolean }) =>
        record.status === 'running' ||
        record.status === 'starting' ||
        record.active === true;
      const previous = records.find(
        (record) => record.operationId === operationId,
      );
      if (previous)
        return c.json({
          success: true,
          data: { terminal: terminalView(previous) },
        });
      if (stopped()) return wasStopped();
      // Its terminal is gone, or it is another server's: nobody knows any more
      // what became of it, so it isn't started a second time.
      if (
        !isOfThisStart(operationId) ||
        used.has(numbered(scope.bindingKey, operationId))
      )
        return c.json(
          {
            success: false,
            code: 'engine-install-look-again',
            error: 'Station has news of this installation. Look again.',
          },
          409,
        );
      if (
        allInstallers.some(
          (record) => record.bindingKey === scope.bindingKey && busy(record),
        )
      )
        return c.json(
          {
            success: false,
            code: 'engine-install-running',
            error: 'An installer is already running. Follow it in this pane.',
          },
          409,
        );
      // One at a time across the whole group, for the whole run: two npm
      // installs into one global folder must not overlap, and the check reads
      // every installer terminal, not only this engine's.
      if (
        found.group &&
        allInstallers.some(
          (record) =>
            busy(record) && groupOf(record.bindingKey) === found.group,
        )
      )
        return c.json(
          {
            success: false,
            code: 'engine-install-busy',
            error:
              'Another engine is installing. Wait for it to finish, then try again.',
          },
          409,
        );
      const file = installerShell();
      const run =
        file &&
        (await runnableCommand(
          found.install.command,
          deps.winget ?? findWinget,
        ));
      if (!file || !run)
        return c.json(
          {
            success: false,
            code: 'engine-installer-unavailable',
            error: `Station couldn’t find ${file ? 'Microsoft’s App Installer' : 'Windows PowerShell'} on this computer, so nothing was started. Follow the install guide instead.`,
          },
          503,
        );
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
      used.add(numbered(scope.bindingKey, operationId));
      let opened: Awaited<ReturnType<typeof terminals.openInternal>>;
      try {
        opened = await terminals.openInternal(
          scope,
          {
            cwd: homedir(),
            cols: 100,
            rows: 30,
            operationId,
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
            // The last look before the spawn: who is asking, what they may do,
            // what the policy says now and whether they still want it.
            if (stopped())
              throw Object.assign(new Error('Stopped before launch.'), {
                installerRefusal: 'stopped' as const,
              });
            if (guard(c) || !mayStart(c))
              throw Object.assign(
                new Error('Installation permission changed before launch.'),
                { installerRefusal: 'permission' as const },
              );
            assertPolicyAllows(found);
          },
        );
      } catch (error) {
        if (isManagedEngineRefusal(error))
          return c.json(managedEngineRefusalBody(error), 403);
        if (stopped()) return wasStopped();
        if (
          error instanceof Error &&
          'installerRefusal' in error &&
          error.installerRefusal === 'permission'
        )
          return c.json(
            {
              success: false,
              code: OPERATOR_ONLY_CODE,
              error: 'Complete this step from the Station operator’s device.',
            },
            403,
          );
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'terminal-lifetime-unsupported'
        )
          return c.json(
            {
              success: false,
              code: 'engine-install-host-update-required',
              error:
                'Update and restart the Station service to install engines here.',
            },
            409,
          );
        return c.json(
          {
            success: false,
            error:
              'The installer terminal could not start. Check terminal access and try again.',
          },
          503,
        );
      }
      const current = (await terminals.list(c.req.raw, scope)).find(
        (record) => record.terminalId === opened.terminalId,
      );
      if (absent) attempts.startedWithoutProgram(opened.terminalId);
      if (current) watchInstaller(terminals, current);
      return c.json({
        success: true,
        data: { terminal: terminalView(current) },
      });
    };
    try {
      return await queue.run(initial.group ?? initial.entry.command, begin);
    } finally {
      if (preparing.get(bindingKey) === operationId)
        preparing.delete(bindingKey);
    }
  });
  app.delete(path, async (c) => {
    const refused = guard(c);
    if (refused) return refused;
    if (!mayStop(c))
      return c.json(
        {
          success: false,
          code: 'terminal_scope',
          error: 'This device cannot stop installers.',
        },
        403,
      );
    const id = c.req.param('id');
    const target = z
      .object({
        // Absent when a person stops what they started before the answer to
        // the start has reached them: the operation alone names it.
        terminalId: z.string().uuid().optional(),
        operationId: z.string().min(1).max(128),
      })
      .strict()
      .safeParse(await setupBody(c.req.raw));
    if (!target.success)
      return c.json(
        {
          success: false,
          error: 'Read the installer status before stopping it.',
        },
        400,
      );
    const terminals = deps.terminals();
    // What runs may be stopped, also when Git would be installed another way by
    // now, or not at all.
    const installer =
      id === GIT_TOOL.id
        ? { entry: GIT_TOOL, group: undefined }
        : await recipe(id);
    if (!terminals || !installer)
      return c.json({ success: false, error: 'Installer not found.' }, 404);
    const { terminalId, operationId } = target.data;
    const scope = installScope(installer.entry.command);
    // Its start may still be on the way, or wait inside the queue: noted at
    // once, it starts nothing. One that runs already is closed below.
    if (isOfThisStart(operationId))
      stoppedEarly.add(numbered(scope.bindingKey, operationId));
    return queue.run(installer.group ?? installer.entry.command, async () => {
      const refused = guard(c);
      if (refused) return refused;
      // Re-read after the wait, as Start does. Stop never asks the managed
      // policy: ending a running install must stay possible when the policy
      // no longer lets a new one start.
      if (!mayStop(c))
        return c.json(
          {
            success: false,
            code: 'terminal_scope',
            error: 'This device cannot stop installers.',
          },
          403,
        );
      // The ids must name the one attempt, in this engine's own binding.
      const selected = (await terminals.list(c.req.raw, scope)).find(
        (record) =>
          record.operationId === operationId &&
          (terminalId === undefined || record.terminalId === terminalId),
      );
      if (!selected && !isOfThisStart(operationId))
        return c.json(
          {
            success: false,
            code: 'engine-install-look-again',
            error: 'Station has news of this installation. Look again.',
          },
          409,
        );
      const stillThere = () =>
        c.json(
          {
            success: false,
            code: 'engine-install-still-running',
            error:
              'Station couldn’t end the installer. It may still be running.',
          },
          409,
        );
      if (
        selected &&
        (selected.status === 'running' ||
          selected.status === 'starting' ||
          (await isAlive(selected.terminalId)))
      ) {
        // And once more inside the service's own queue, after it has
        // selected this attempt and before the process is stopped: the close
        // can wait behind other terminal work, and the credential may change
        // in that time.
        try {
          await terminals.closeInternal(
            scope,
            selected.terminalId,
            () => {
              if (guard(c) || !mayStop(c))
                throw Object.assign(
                  new Error('Stop permission changed before the close.'),
                  { installerRefusal: 'permission' as const },
                );
            },
            { operationId },
          );
        } catch (error) {
          if (
            error instanceof Error &&
            'installerRefusal' in error &&
            error.installerRefusal === 'permission'
          )
            return c.json(
              {
                success: false,
                code: OPERATOR_ONLY_CODE,
                error: 'Complete this step from the Station operator’s device.',
              },
              403,
            );
          if (await isAlive(selected.terminalId)) return stillThere();
          throw error;
        }
        // Said only once it is true.
        if (await isAlive(selected.terminalId)) return stillThere();
        attempts.noteStopped(selected.terminalId);
      }
      return c.json({ success: true, data: null });
    });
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
