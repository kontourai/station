import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type ACPEngineInstallRecipe,
  type EngineInstallOutputState,
  type EngineInstallTerminalSetup,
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
import { classifyInstallFailure } from '../../services/engines/install-failure.js';
import {
  createInstallerAttempts,
  type InstallerAttempts,
} from '../../services/engines/installer-attempts.js';
import { buildInstallerEnvironment } from '../../services/engines/installer-environment.js';
import {
  findWinget,
  installerShell,
  runnableCommand,
} from '../../services/engines/installer-shell.js';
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
    operationId: z.string().uuid(),
  })
  .strict();
const installScope = (id: string) => ({
  projectId: ENGINE_INSTALL_PROJECT_ID,
  bindingKey: `install:${id}`,
});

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

/** The program is on this computer now, and answers when it is started. */
async function programStarts(command: string): Promise<boolean> {
  await recaptureLoginShellPath(undefined, { fresh: true });
  const program = await findCliBinaryAsync(command);
  if (!program) return false;
  const answer = await runCliCommand(
    program,
    ['--version'],
    undefined,
    undefined,
    { timeoutMs: PROGRAM_ANSWER_MS, killSignal: 'SIGKILL' },
  );
  return answer?.code === 0;
}

/**
 * What the installer printed that Station still holds, and why it ended badly
 * when it did. The text is read from the end of the terminal's journal. A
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
    if (ended === 'bad') {
      output = tail.records.map((entry) => entry.data).join('');
      complete = (tail.records[0]?.seq ?? 1) === 1;
    }
  } catch {
    kept = 'unavailable';
  }
  return {
    output: kept,
    ...(ended === 'bad'
      ? {
          failure: classifyInstallFailure({
            exitCode: record.exitCode ?? null,
            output,
            complete,
          }),
        }
      : {}),
  };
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
  /** The managed-policy engine identity the install is checked against. */
  policyEngine: string;
  /** Recipes in one group write to the same place, so they run one at a time. */
  group?: string;
}

/** Every install this Station can run on this platform. */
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
  /** App Installer's own winget. Default: where Windows says it is. */
  winget?: () => Promise<string | null>;
  /** Where the installer's empty npm config lives. Default: under the home. */
  installerConfigDirectory?: string;
  /** Watches installers and knows which began without their program. */
  attempts?: InstallerAttempts;
  /** Whether an engine's program is there and starts. */
  programStarts?: (command: string) => Promise<boolean>;
}) {
  const app = new Hono();
  const attempts = deps.attempts ?? createInstallerAttempts();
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
  function recipe(id: string) {
    return installRecipes().find((item) => item.entry.id === id) ?? null;
  }
  function policyAllows(found: InstallRecipe) {
    try {
      assertEngineAllowedByManagedPolicy(found.policyEngine, {});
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
    const found = recipe(c.req.param('id'));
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
    const latest = asEnded(records.at(-1));
    let read: InstallerEnd = {};
    if (watching && latest) {
      read = await readInstallerOutput(terminals!, latest);
      if (latest.status === 'running' || latest.status === 'starting')
        watchInstaller(terminals!, latest);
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
    const initial = recipe(c.req.param('id'));
    if (!initial)
      return c.json(
        {
          success: false,
          error: 'No supported installer is available for this engine.',
        },
        404,
      );
    return queue.run(initial.group ?? initial.entry.command, async () => {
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
      const found = recipe(c.req.param('id'));
      if (!found)
        return c.json(
          {
            success: false,
            error: 'No supported installer is available for this engine.',
          },
          404,
        );
      try {
        assertEngineAllowedByManagedPolicy(found.policyEngine, {});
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
        (record) => record.operationId === parsed.data.operationId,
      );
      if (previous)
        return c.json({
          success: true,
          data: { terminal: terminalView(previous) },
        });
      if (
        allInstallers.some(
          (record) => record.bindingKey === scope.bindingKey && busy(record),
        )
      )
        return c.json(
          {
            success: false,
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
        path: await resolveAugmentedPath(),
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
      const absent = !(await findCliBinaryAsync(found.entry.command));
      let opened: Awaited<ReturnType<typeof terminals.openInternal>>;
      try {
        opened = await terminals.openInternal(
          scope,
          {
            cwd: homedir(),
            cols: 100,
            rows: 30,
            operationId: parsed.data.operationId,
            maxRuntimeMs: 15 * 60_000,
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
            // The last look before the spawn: who is asking, what they may do
            // and what the policy says now.
            if (guard(c) || !mayStart(c))
              throw Object.assign(
                new Error('Installation permission changed before launch.'),
                { installerRefusal: 'permission' as const },
              );
            assertEngineAllowedByManagedPolicy(found.policyEngine, {});
          },
        );
      } catch (error) {
        if (isManagedEngineRefusal(error))
          return c.json(managedEngineRefusalBody(error), 403);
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
    });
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
      .object({ terminalId: z.string().uuid(), operationId: z.string().uuid() })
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
    if (!terminals || !recipe(id))
      return c.json({ success: false, error: 'Installer not found.' }, 404);
    const installer = recipe(id)!;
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
      const scope = installScope(installer.entry.command);
      // Both ids must name the one attempt, in this engine's own binding.
      const selected = (await terminals.list(c.req.raw, scope)).find(
        (record) =>
          record.terminalId === target.data.terminalId &&
          record.operationId === target.data.operationId,
      );
      if (
        selected &&
        (selected.status === 'running' || selected.status === 'starting')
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
            { operationId: target.data.operationId },
          );
          attempts.noteStopped(selected.terminalId);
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
          throw error;
        }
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
