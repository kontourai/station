import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import {
  type PermissionOption,
  RequestError,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import {
  ACP_MODEL_OVERRIDE_PER_TURN,
  ENGINE_CAPABILITY_MATRICES,
  engineControlPlaneCapability,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  ACP_SESSION_STARTED_FRESH_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { SessionLifecycleState } from '@kontourai/station-contracts/session-lifecycle';
import { turnProvenanceEngineLabel } from '@kontourai/station-contracts/turn-provenance';
import {
  toolRequestFromPayload,
  toolRequestGrantLabel,
  toolRequestSessionGrantFromPayload,
} from '@kontourai/station-shared/tool-request-preview';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createStagedPreToolPolicyEvaluator } from '../../runtime/agents/pre-tool-policy.js';
import {
  builtinStationControlServerPath,
  builtinStationDocsServerPath,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import { requiredMissingPrerequisites } from '../../runtime/frameworks/runtime-adapter-readiness.js';
import { isAutoApprovedExternalTool } from '../../runtime/tools/tool-executor.js';
import type { ACPClientCallbacks } from '../../services/acp/acp-bridge-types.js';
import {
  installSessionTmpDirPolicy,
  sessionTempRoot,
  sessionTmpDirPath,
} from '../../services/infra/session-tmpdir.js';
import { UntrustedContentLedger } from '../../services/plugins/untrusted-content-policy.js';

// The genuine built-in station-control server as it appears in a resolved
// agent's toolServers — required for `station-control_*` auto-approval to be
// honored (the reserved-name identity guard rejects a same-id impostor).
const GENUINE_STATION_CONTROL_TOOLSERVER = {
  id: 'station-control',
  command: 'node',
  args: [builtinStationControlServerPath()],
};

import { validateSessionLifecycleTransition } from '@kontourai/station-contracts/session-lifecycle';
import { ACPProcess } from '../../services/acp/acp-process.js';
import { normalizeCanonicalRuntimeEventLifecycle } from '../../services/orchestration/session-lifecycle-service.js';
import type { CanonicalRuntimeEvent } from '../adapter-shape.js';
import {
  ProviderTurnEndedError,
  SendTurnRefusedError,
  SessionStartRefusedError,
} from '../adapter-shape.js';
import {
  AcpAdapter,
  type AcpAdapterOptions,
  acpConnectionFingerprint,
  acpEngineExitEndsLaunch,
  acpExecutionIdentity,
} from '../adapters/acp-adapter.js';
import { expectCanonicalSessionLifecycle } from './adapter-contract-test-utils.js';

const managedWorkspaceHome = mkdtempSync(
  join(tmpdir(), 'station-acp-adapter-test-'),
);
afterAll(() => rmSync(managedWorkspaceHome, { recursive: true, force: true }));

import {
  EngineCredentials,
  registerEngineCredentials,
} from '../../services/acp/engine-credentials.js';
import { NO_PERSON_INTENT } from '../../services/approvals/guardian-conversation.js';
import { acpResumeSessions } from '../../telemetry/metrics.js';
import { BUILTIN_ACP_ENGINES } from '../llm/builtin-acp-engines.js';
import {
  clearAll as clearProviderRegistries,
  registerACPConnectionRegistryProvider,
} from '../registries/registry.js';
import { FakeAcpProcess } from './fake-acp-process.js';
import {
  QWEN_SUBAGENT_FRAMES,
  QWEN_SUBAGENT_PARENT_CALL_ID,
} from './fixtures/qwen-code-subagent-frames.js';

/**
 * A recorded frame re-addressed to the fake engine's own session: the adapter
 * drops a frame that names another session than its process's.
 */
const inOwnSession = (
  proc: FakeAcpProcess,
  params: Record<string, unknown>,
): any => ({ ...params, sessionId: proc.sessionId });

/** Station homes for engine credential stores (cleaned after each test). */
const makeCredentialHome = trackTempDirs();

function createConnections(
  overrides: Partial<ACPConnectionConfig>[] = [],
): ACPConnectionConfig[] {
  const base: ACPConnectionConfig[] = [
    { id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: [], enabled: true },
    {
      id: 'other',
      name: 'Other',
      command: 'other-cli',
      args: [],
      enabled: true,
    },
  ];
  for (const override of overrides) {
    const idx = base.findIndex((conn) => conn.id === override.id);
    if (idx >= 0) base[idx] = { ...base[idx], ...override };
  }
  return base;
}

function createAdapter(
  options: {
    provider?: AcpAdapterOptions['provider'];
    imageCapability?: boolean;
    loadSessionCapability?: boolean;
    /** Advertise `sessionCapabilities.resume` (`{}`) at initialize. */
    resumeSessionCapability?: boolean;
    connectionOverrides?: Partial<ACPConnectionConfig>[];
    resolveToolServer?: (id: string) => Promise<any>;
    logger?: any;
    /** archive#1182: `newSession`'s response configOptions, injected at process-construction time. */
    newSessionConfigOptions?: unknown[];
    /** station#1945: `newSession` modes catalog when no mode config option exists. */
    newSessionModes?: FakeAcpProcess['newSessionModes'];
    /** archive#1684: what the connected CLI advertises at `initialize`.
     * `undefined` leaves `mcpCapabilities` off the handshake entirely — the
     * ordinary shape for a CLI that does not support HTTP MCP. */
    mcpHttpCapability?: boolean;
    /** archive#1684: no `initialize` result at all — a different fact from
     * an engine that answered no, and it must produce a different receipt. */
    noInitResult?: boolean;
    mintStationControlMcpAuth?: AcpAdapterOptions['mintStationControlMcpAuth'];
    revokeStationControlMcpAuth?: AcpAdapterOptions['revokeStationControlMcpAuth'];
    managedWorkspaceHomeDir?: string;
    /** archive#1684: reject `session/new` with this, to prove no retry. */
    newSessionError?: unknown;
    /** archive#1684 delta review (LOW-2): same, for the resume branch. */
    loadSessionError?: unknown;
    onProcess?: (process: FakeAcpProcess, index: number) => void;
    resolvePreToolPolicy?: AcpAdapterOptions['resolvePreToolPolicy'];
    untrustedContentLedger?: UntrustedContentLedger;
    sendTurnStartWaitMs?: number;
    modelAdvertisementWaitMs?: number;
  } = {},
): {
  adapter: AcpAdapter;
  processes: FakeAcpProcess[];
} {
  const processes: FakeAcpProcess[] = [];
  const adapter = new AcpAdapter({
    provider: options.provider,
    getConnections: async () =>
      createConnections(options.connectionOverrides ?? []),
    logger: options.logger ?? {
      debug: () => {},
      warn: () => {},
      error: () => {},
    },
    resolveToolServer: options.resolveToolServer,
    mintStationControlMcpAuth: options.mintStationControlMcpAuth,
    revokeStationControlMcpAuth: options.revokeStationControlMcpAuth,
    resolvePreToolPolicy: options.resolvePreToolPolicy,
    untrustedContentLedger: options.untrustedContentLedger,
    sendTurnStartWaitMs: options.sendTurnStartWaitMs,
    ...(options.modelAdvertisementWaitMs !== undefined
      ? { modelAdvertisementWaitMs: options.modelAdvertisementWaitMs }
      : {}),
    managedWorkspaceHomeDir:
      options.managedWorkspaceHomeDir ?? managedWorkspaceHome,
    processFactory: (opts) => {
      const proc = new FakeAcpProcess(opts);
      if (options.noInitResult) {
        proc.initResult = undefined;
      } else {
        const capabilities = proc.initResult!.agentCapabilities;
        capabilities.promptCapabilities.image = options.imageCapability ?? true;
        capabilities.loadSession = options.loadSessionCapability;
        if (options.resumeSessionCapability) {
          capabilities.sessionCapabilities = { resume: {} };
        }
        if (options.mcpHttpCapability !== undefined) {
          capabilities.mcpCapabilities = { http: options.mcpHttpCapability };
        }
      }
      if (options.newSessionConfigOptions) {
        proc.newSessionConfigOptions = options.newSessionConfigOptions;
      }
      if (options.newSessionModes) {
        proc.newSessionModes = options.newSessionModes;
      }
      if (options.newSessionError !== undefined) {
        proc.newSessionError = options.newSessionError;
      }
      if (options.loadSessionError !== undefined) {
        proc.loadSessionError = options.loadSessionError;
      }
      processes.push(proc);
      options.onProcess?.(proc, processes.length - 1);
      return proc as unknown as ACPProcess;
    },
  });
  return { adapter, processes };
}

const PERMISSION_OPTIONS: PermissionOption[] = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
  { optionId: 'reject-always', name: 'Reject always', kind: 'reject_always' },
];

/**
 * The next event, past the `child-work.updated` `not-reported` this mock
 * engine's session publishes at start (its handshake names no subagent
 * reporter). That event has its own test below; the positional reads here
 * are about the turn and request lifecycle around it.
 */
async function nextLifecycle(
  iterator: AsyncIterator<CanonicalRuntimeEvent>,
): Promise<IteratorResult<CanonicalRuntimeEvent>> {
  for (;;) {
    const result = await iterator.next();
    const event = result.value as CanonicalRuntimeEvent | undefined;
    if (
      !result.done &&
      event?.method === 'child-work.updated' &&
      event.delta.kind === 'not-reported'
    )
      continue;
    return result;
  }
}

async function nextEvent(
  iterator: AsyncIterator<CanonicalRuntimeEvent>,
  label: string,
): Promise<CanonicalRuntimeEvent> {
  const result = await Promise.race([
    nextLifecycle(iterator),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`Timed out waiting for ${label}`)),
        750,
      ),
    ),
  ]);
  if (result.done || !result.value) {
    throw new Error(`Iterator closed while waiting for ${label}`);
  }
  return result.value;
}

describe('KAS permission requests', () => {
  const makeWorkspace = trackTempDirs();
  const delegation = {
    mode: 'isolated-child',
    depth: 1,
    maxDepth: 2,
    parentAgentSlug: 'parent',
    rootAgentSlug: 'parent',
    denyApprovals: true,
  };

  async function start(
    options: {
      cwd?: string;
      child?: typeof delegation & {
        blockedTools?: string[];
        allowedTools?: string[];
      };
      autoApprove?: string[];
      askBeforeUse?: string[];
      ledger?: UntrustedContentLedger;
    } = {},
  ) {
    const cwd = options.cwd ?? makeWorkspace('station-kas-permission-');
    const threadId = 'kas-permissions';
    const { processes, adapter } = createAdapter({
      onProcess: (process) => {
        process.initResult!.agentCapabilities._meta = { kiro: {} };
      },
      newSessionModes: {
        currentModeId: 'station-kas-test',
        availableModes: [
          {
            id: 'station-kas-test',
            name: 'KAS test',
            _meta: { kiro: { resource: { source: { origin: 'client' } } } },
          },
        ],
      },
      untrustedContentLedger: options.ledger,
      resolvePreToolPolicy: async () =>
        createStagedPreToolPolicyEvaluator({
          spec: {
            name: 'KAS test',
            prompt: '',
            tools: {
              mcpServers: [],
              autoApprove: options.autoApprove,
              askBeforeUse: options.askBeforeUse,
            },
          },
          toolNameMapping: new Map(),
          isGranted: ({ toolName }) =>
            isAutoApprovedExternalTool(
              toolName,
              options.autoApprove,
              undefined,
              'self-reported',
            ),
          logger: { warn: vi.fn(), info: vi.fn() },
        }),
    });
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId,
      cwd,
      metadata: { connectionId: 'kiro', delegation: options.child },
      agent: { slug: 'kas-test' },
    });
    await nextEvent(events, 'session.started');
    await nextEvent(events, 'session.configured');
    const client = processes[0]!.client;
    return {
      adapter,
      threadId,
      cwd,
      events,
      ask(
        toolId: string,
        capability: string,
        resource: string,
        extra: {
          consent?: Record<string, unknown>;
          kiro?: Record<string, unknown>;
          kind?: 'switch_mode';
        } = {},
      ) {
        return client.requestPermission({
          sessionId: processes[0]!.sessionId!,
          toolCall: {
            toolCallId: toolId,
            title: 'KAS tool',
            kind: extra.kind,
            status: 'pending',
          },
          options: PERMISSION_OPTIONS,
          _meta: {
            kiro: {
              toolId,
              consent: {
                capability,
                resource,
                askType: 'implicit',
                workspaceRoot: cwd,
                ...extra.consent,
              },
              ...extra.kiro,
            },
          },
        });
      },
    };
  }

  const allowOnce = {
    outcome: { outcome: 'selected', optionId: 'allow-once' },
  };
  const declineWith = (reason: string) => ({
    outcome: { outcome: 'selected', optionId: 'reject-once' },
    _meta: { kiro: { rejectionReason: expect.stringContaining(reason) } },
  });

  test('allows an interactive KAS workspace read and prompts for sensitive reads and writes', async () => {
    const cwd = makeWorkspace('station-kas-permission-');
    writeFileSync(join(cwd, 'note.txt'), 'hello');
    writeFileSync(join(cwd, '.env'), 'CONFIG=test');
    const { ask, adapter, events, threadId } = await start({ cwd });
    try {
      await expect(ask('read_file', 'fs_read', 'note.txt')).resolves.toEqual(
        allowOnce,
      );
      const sensitiveRead = ask('read_file', 'fs_read', '.env');
      const readRequest = await nextEvent(events, 'request.opened');
      expect(readRequest).toMatchObject({
        method: 'request.opened',
        payload: { toolName: 'read_file', rawInput: { path: '.env' } },
      });
      await adapter.respondToRequest(
        threadId,
        String(readRequest.requestId),
        'decline',
      );
      await expect(sensitiveRead).resolves.toMatchObject({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      await nextEvent(events, 'request.resolved');

      const pending = ask('fs_write', 'fs_write', 'note.txt');
      const opened = await nextEvent(events, 'request.opened');
      expect(opened).toMatchObject({
        payload: {
          toolName: 'fs_write',
          toolKind: 'edit',
          rawInput: { path: 'note.txt' },
        },
      });
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'acceptForSession',
      );
      await expect(pending).resolves.toEqual(allowOnce);
      await nextEvent(events, 'request.resolved');
      await expect(ask('fs_write', 'fs_write', 'other.txt')).resolves.toEqual(
        allowOnce,
      );

      const explicit = ask('fs_write', 'fs_write', 'other.txt', {
        consent: { askType: 'explicit' },
      });
      const explicitRequest = await nextEvent(events, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(explicitRequest.requestId),
        'decline',
      );
      await expect(explicit).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test('an explicit Kiro approval declares one call and a later call asks again', async () => {
    const { ask, adapter, events, threadId } = await start({});
    try {
      const explicit = ask('fs_write', 'fs_write', 'first.txt', {
        consent: { askType: 'explicit' },
      });
      const opened = await nextEvent(events, 'request.opened');
      expect(opened).toMatchObject({
        payload: {
          approvalDecisionEngine: 'kiro',
          singleCallApproval: true,
          requiresUserInteraction: true,
        },
      });
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'acceptForSession',
      );
      await expect(explicit).resolves.toEqual(allowOnce);
      await nextEvent(events, 'request.resolved');

      const ordinary = ask('fs_write', 'fs_write', 'second.txt');
      const later = await nextEvent(events, 'request.opened');
      expect(later).toMatchObject({ payload: { sessionGrantAll: true } });
      await adapter.respondToRequest(
        threadId,
        String(later.requestId),
        'decline',
      );
      await expect(ordinary).resolves.toMatchObject({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test('askBeforeUse reaches the interactive approval card despite the auto-approve pattern', async () => {
    const cwd = makeWorkspace('station-kas-permission-');
    writeFileSync(join(cwd, 'note.txt'), 'hello');
    const { ask, adapter, events, threadId } = await start({
      cwd,
      autoApprove: ['*'],
      askBeforeUse: ['read_file'],
    });
    try {
      const pending = ask('read_file', 'fs_read', 'note.txt');
      const opened = await nextEvent(events, 'request.opened');
      expect(opened).toMatchObject({
        payload: { toolName: 'read_file', toolKind: 'read' },
      });
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'accept',
      );
      await expect(pending).resolves.toEqual(allowOnce);
    } finally {
      await adapter.stopAll();
    }
  });

  test('uses the KAS MCP identity and preserves the remote web search built-in', async () => {
    const { ask, adapter, events, threadId } = await start({
      autoApprove: ['remote_web_search'],
    });
    try {
      const identity = (serverName: string) => ({
        kiro: { mcpTool: { identity: { serverName, toolName: 'web_search' } } },
      });
      await expect(
        ask('remote_web_search', 'web_search', 'query', identity('remote')),
      ).resolves.toEqual(allowOnce);
      const pending = ask(
        'remote_web_search',
        'mcp',
        'query',
        identity('other'),
      );
      const opened = await nextEvent(events, 'request.opened');
      expect(opened).toMatchObject({
        payload: { toolName: 'mcp__other__web_search' },
      });
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'decline',
      );
      await expect(pending).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test('lets a delegated child inspect its workspace through KAS built-ins and declines unsafe requests', async () => {
    const cwd = makeWorkspace('station-kas-permission-');
    mkdirSync(join(cwd, 'src'));
    writeFileSync(join(cwd, 'src', 'note.txt'), 'hello');
    writeFileSync(join(cwd, '.env'), 'CONFIG=test');
    mkdirSync(join(cwd, '.ssh'));
    const outside = join(makeWorkspace('station-kas-permission-'), 'note.txt');
    writeFileSync(outside, 'outside');
    if (process.platform !== 'win32')
      symlinkSync(outside, join(cwd, 'linked.txt'));
    const { ask, adapter } = await start({ cwd, child: delegation });
    try {
      for (const [id, resource] of [
        ['read_file', 'src/note.txt'],
        ['list_directory', '.'],
        ['file_search', '.'],
        ['grep_search', '.'],
      ]) {
        await expect(ask(id!, 'fs_read', resource!)).resolves.toEqual(
          allowOnce,
        );
      }
      for (const [id, capability, resource] of [
        ['fs_write', 'fs_write', 'src/note.txt'],
        ['run_command', 'shell', 'pwd'],
        ['read_file', 'fs_read', outside],
        ['read_file', 'fs_read', '.env'],
        ['file_search', 'fs_read', '.ssh'],
        ['file_search', 'fs_read', '..'],
        ['grep_search', 'fs_read', '.ssh'],
        ['grep_search', 'fs_read', '..'],
        ['unknown_read', 'fs_read', 'src/note.txt'],
        ...(process.platform === 'win32'
          ? []
          : [['read_file', 'fs_read', 'linked.txt']]),
      ]) {
        await expect(ask(id!, capability!, resource!)).resolves.toEqual(
          declineWith('delegated child sessions cannot grant approvals'),
        );
      }
      await expect(
        ask('read_file', 'fs_read', 'src/note.txt', { kind: 'switch_mode' }),
      ).resolves.toEqual(
        declineWith('delegated child sessions cannot grant approvals'),
      );
      await expect(
        ask('read_file', 'fs_read', 'src/note.txt', {
          consent: { matchedRule: { effect: 'ask' }, scope: 'organization' },
        }),
      ).resolves.toEqual(
        declineWith('delegated child sessions cannot grant approvals'),
      );
      await expect(
        ask('read_file', 'fs_read', 'src/note.txt', {
          kiro: {
            mcpTool: {
              identity: { serverName: 'other', toolName: 'read_file' },
            },
          },
        }),
      ).resolves.toEqual(
        declineWith('delegated child sessions cannot grant approvals'),
      );
    } finally {
      await adapter.stopAll();
    }
  });

  test('applies a delegated KAS write grant and declines escalations', async () => {
    const { ask, adapter } = await start({
      child: delegation,
      autoApprove: ['fs_write'],
    });
    try {
      await expect(ask('fs_write', 'fs_write', 'note.txt')).resolves.toEqual(
        allowOnce,
      );
      await expect(
        ask('fs_write', 'fs_write', 'note.txt', {
          consent: { askType: 'explicit' },
        }),
      ).resolves.toEqual(declineWith('cannot grant approvals'));
      await expect(
        ask('fs_write', 'fs_write', 'note.txt', { kind: 'switch_mode' }),
      ).resolves.toEqual(declineWith('cannot grant approvals'));
    } finally {
      await adapter.stopAll();
    }
  });

  test.each([
    {
      child: { ...delegation, blockedTools: ['read_file'] },
      reason: 'is not allowed',
    },
    {
      child: { ...delegation, allowedTools: ['file_search'] },
      reason: 'is not allowed',
    },
    {
      child: delegation,
      askBeforeUse: ['read_file'],
      reason: 'cannot grant approvals',
    },
  ])(
    'applies the staged policy before allowing a safe delegated read ($reason)',
    async ({ reason, ...options }) => {
      const cwd = makeWorkspace('station-kas-permission-');
      writeFileSync(join(cwd, 'note.txt'), 'hello');
      const { ask, adapter } = await start({
        ...options,
        cwd,
        autoApprove: ['*'],
      });
      try {
        await expect(ask('read_file', 'fs_read', 'note.txt')).resolves.toEqual(
          declineWith(reason),
        );
      } finally {
        await adapter.stopAll();
      }
    },
  );

  test('stops a KAS write to agent instructions after an untrusted read despite auto-approval', async () => {
    const ledger = new UntrustedContentLedger();
    const { ask, adapter, threadId } = await start({
      ledger,
      autoApprove: ['*'],
    });
    try {
      ledger.markConversation(threadId, Promise.resolve(true));
      await expect(
        ask('str_replace', 'fs_write', 'AGENTS.md'),
      ).resolves.toEqual(declineWith('after reading untrusted content'));
    } finally {
      await adapter.stopAll();
    }
  });
});

async function requestPermission(
  client: ACPClientCallbacks,
  toolCallId: string,
  toolName?: string,
): Promise<RequestPermissionResponse> {
  const params: RequestPermissionRequest = {
    sessionId: 'ignored-by-adapter',
    toolCall: {
      toolCallId,
      title: 'Write file',
      rawInput: { path: 'a.txt' },
      ...(toolName ? { name: toolName } : {}),
    },
    options: PERMISSION_OPTIONS,
  };
  return client.requestPermission(params);
}

/** Rejects after `ms` instead of hanging, for asserting an event never arrives. */
function nextEventOrTimeout(
  iterator: AsyncIterator<CanonicalRuntimeEvent>,
  ms: number,
): Promise<CanonicalRuntimeEvent | 'TIMED_OUT'> {
  return Promise.race([
    nextLifecycle(iterator).then(
      (result) => result.value as CanonicalRuntimeEvent,
    ),
    new Promise<'TIMED_OUT'>((resolve) =>
      setTimeout(() => resolve('TIMED_OUT'), ms),
    ),
  ]);
}

/**
 * R4: feed the captured event sequence through
 * normalizeCanonicalRuntimeEventLifecycle/validateSessionLifecycleTransition
 * pairwise and assert every non-same-state hop is legal (plan Wave 3 T9).
 */
function assertLegalLifecycleSequence(events: CanonicalRuntimeEvent[]): void {
  let state: SessionLifecycleState | undefined;
  for (const event of events) {
    const normalized = normalizeCanonicalRuntimeEventLifecycle(event, state);
    const to = normalized.sessionState;
    if (!to) continue;
    const from = normalized.previousState ?? state ?? 'queued';
    if (from !== to) {
      const validation = validateSessionLifecycleTransition(from, to);
      expect(
        validation.ok,
        `illegal transition for ${event.method}: ${from} -> ${to} (${validation.message ?? validation.code})`,
      ).toBe(true);
    }
    state = to;
  }
}

describe('AcpAdapter', () => {
  test('ACPProcess keeps a failed termination retryable', async () => {
    const terminateProcess = vi
      .fn()
      .mockRejectedValueOnce(new Error('termination not confirmed'))
      .mockResolvedValueOnce(undefined);
    const process = new ACPProcess({
      command: 'unused',
      cwd: '/tmp/project',
      createClient: () => ({}) as ACPClientCallbacks,
      logger: { debug: vi.fn() },
      terminateProcess,
    });
    (process as any).proc = { pid: 1234 };

    await expect(process.destroy()).rejects.toThrow(
      'termination not confirmed',
    );
    expect(process.isAlive).toBe(true);
    await expect(process.destroy()).resolves.toBeUndefined();
    expect(process.isAlive).toBe(false);
    expect(terminateProcess).toHaveBeenCalledTimes(2);
  });

  test('ACPProcess retains detached process ownership after the parent exits', async () => {
    const terminateProcess = vi.fn().mockResolvedValue(undefined);
    const process = new ACPProcess({
      command: 'unused',
      cwd: '/tmp/project',
      createClient: () => ({}) as ACPClientCallbacks,
      logger: { debug: vi.fn() },
      terminateProcess,
    });
    const child = { pid: 1234, exitCode: 0, signalCode: null };
    (process as any).proc = child;

    (process as any).handleProcessExit(child, 0);
    await process.destroy();

    expect(terminateProcess).toHaveBeenCalledWith(child);
    expect(process.isAlive).toBe(false);
  });

  afterEach(() => {
    // Nothing persistent between tests — each test builds its own adapter.
  });

  test('scopes prerequisites to the selected ACP connection while preserving aggregate discovery', async () => {
    const { adapter } = createAdapter({
      connectionOverrides: [
        {
          id: 'kiro',
          name: 'OpenCode',
          command: 'node',
        },
        {
          id: 'other',
          name: 'Cursor',
          command: 'station-definitely-missing-cursor-cli',
        },
      ],
    });

    const selected = await adapter.getPrerequisites({
      connectionId: 'kiro',
    });
    expect(selected).not.toHaveLength(0);
    expect(requiredMissingPrerequisites(selected)).toEqual([]);
    expect(selected.every((item) => item.name.includes('OpenCode'))).toBe(true);

    const aggregate = await adapter.getPrerequisites();
    expect(
      aggregate.some(
        (item) => item.name.includes('Cursor') && item.status !== 'installed',
      ),
    ).toBe(true);
  });

  // #1940: `node --version` exits 0, which is all the old auth check read, so
  // every installed engine claimed its credentials were present. Nothing a
  // generic engine exposes proves sign-in; the row must say so and not gate.
  test('#1940: an installed engine reports sign-in as unverified, never signed in, and does not block', async () => {
    const { adapter } = createAdapter({
      connectionOverrides: [{ id: 'kiro', name: 'OpenCode', command: 'node' }],
    });

    const prerequisites = await adapter.getPrerequisites({
      connectionId: 'kiro',
    });

    expect(prerequisites).toContainEqual(
      expect.objectContaining({ id: 'node-cli', status: 'installed' }),
    );
    const auth = prerequisites.find((item) => item.id === 'node-auth');
    expect(auth).toMatchObject({ status: 'error', category: 'optional' });
    expect(auth?.description).toContain('has no way to check whether OpenCode');
    expect(auth?.description).not.toMatch(/credentials are present/i);
    expect(requiredMissingPrerequisites(prerequisites)).toEqual([]);
  });

  test('a session whose engine names no subagent reporter says its child work is not reported, right after it is configured', async () => {
    const { adapter } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-not-reported',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    const methods: string[] = [];
    for (let step = 0; step < 3; step += 1)
      methods.push(
        ((await iterator.next()).value as CanonicalRuntimeEvent).method,
      );
    expect(methods).toEqual([
      'session.started',
      'session.configured',
      'child-work.updated',
    ]);
  });

  test('a Qwen Code session reports the subagent its nested tool calls name, and ends it with the parent call', async () => {
    const { adapter, processes } = createAdapter({
      onProcess: (proc) => {
        // Qwen Code's initialize (packages/cli/src/acp-integration/acpAgent.ts).
        proc.initResult!.agentInfo = { name: 'qwen-code', version: '0.27.3' };
      },
    });
    const events: CanonicalRuntimeEvent[] = [];
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-qwen-subagent',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-qwen-subagent',
      input: 'Find where authentication is handled.',
    });
    await nextEvent(iterator, 'turn.started');
    for (const frame of QWEN_SUBAGENT_FRAMES)
      await processes[0]!.client.sessionUpdate(
        inOwnSession(processes[0]!, frame.params),
      );
    processes[0]!.resolvePrompt('end_turn');
    for (;;) {
      const event = (await iterator.next()).value as CanonicalRuntimeEvent;
      events.push(event);
      if (event.method === 'turn.completed') break;
    }
    const childWork = events
      .filter((event) => event.method === 'child-work.updated')
      .map((event) => (event as { delta: Record<string, unknown> }).delta);
    // No `not-reported`: the handshake names a reporter.
    expect(childWork.map((delta) => delta.kind)).toEqual([
      'snapshot',
      'settle',
      'snapshot',
    ]);
    expect(childWork[0]).toMatchObject({
      running: [
        {
          childId: QWEN_SUBAGENT_PARENT_CALL_ID,
          kindLabel: 'Explore',
          parent: {
            threadId: 'thread-qwen-subagent',
            turnId: turn.turnId,
            toolCallId: QWEN_SUBAGENT_PARENT_CALL_ID,
          },
        },
      ],
    });
    expect(childWork[1]).toMatchObject({
      childId: QWEN_SUBAGENT_PARENT_CALL_ID,
      status: 'completed',
    });
    expect(childWork[2]).toMatchObject({ running: [] });
    await adapter.stopAll();
  });

  test('the same nested frames from an engine not identified as Qwen Code report nothing', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-not-qwen',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-not-qwen', input: 'go' });
    const seen: CanonicalRuntimeEvent[] = [];
    for (;;) {
      const event = (await iterator.next()).value as CanonicalRuntimeEvent;
      seen.push(event);
      if (event.method === 'turn.started') break;
    }
    for (const frame of QWEN_SUBAGENT_FRAMES)
      await processes[0]!.client.sessionUpdate(
        inOwnSession(processes[0]!, frame.params),
      );
    processes[0]!.resolvePrompt('end_turn');
    for (;;) {
      const event = (await iterator.next()).value as CanonicalRuntimeEvent;
      seen.push(event);
      if (event.method === 'turn.completed') break;
    }
    const childWork = seen
      .filter((event) => event.method === 'child-work.updated')
      .map((event) => (event as { delta: { kind: string } }).delta.kind);
    // Only the session's start statement; the frames still map as tool calls.
    expect(childWork).toEqual(['not-reported']);
    expect(seen.some((event) => event.method === 'tool.started')).toBe(true);
    await adapter.stopAll();
  });

  describe('a Qwen Code subagent whose prompt ends first', () => {
    const [parentCall, nestedCall, progressNote, nestedResult, parentResult] =
      QWEN_SUBAGENT_FRAMES;

    async function qwenTurn(threadId: string) {
      const { adapter, processes } = createAdapter({
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'qwen-code', version: '0.27.3' };
        },
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const turn = await adapter.sendTurn({ threadId, input: 'Explore.' });
      await nextEvent(iterator, 'turn.started');
      return { adapter, proc: processes[0]!, iterator, turn };
    }

    async function childWorkUntil(
      iterator: AsyncIterator<CanonicalRuntimeEvent>,
      method: string,
    ) {
      const deltas: Array<Record<string, unknown>> = [];
      for (;;) {
        const event = await nextEvent(iterator, method);
        if (event.method === 'child-work.updated')
          deltas.push((event as { delta: Record<string, unknown> }).delta);
        if (event.method === method) return deltas;
      }
    }

    test('an interrupt ends a running subagent as cancelled', async () => {
      const { adapter, proc, iterator, turn } = await qwenTurn(
        'thread-qwen-interrupt',
      );
      await proc.client.sessionUpdate(inOwnSession(proc, parentCall!.params));
      await proc.client.sessionUpdate(inOwnSession(proc, nestedCall!.params));
      await adapter.interruptTurn('thread-qwen-interrupt', turn.turnId);
      const deltas = await childWorkUntil(iterator, 'turn.aborted');
      expect(deltas.map((delta) => delta.kind)).toEqual([
        'snapshot',
        'settle',
        'snapshot',
      ]);
      expect(deltas[1]).toMatchObject({
        childId: QWEN_SUBAGENT_PARENT_CALL_ID,
        status: 'cancelled',
      });
      expect(deltas[2]).toMatchObject({ running: [] });
      await adapter.stopAll();
    });

    test("Qwen's late answers to the cancel neither revive nor re-settle an interrupted subagent", async () => {
      // The reviewer's probe: session updates are not quarantined after an
      // interrupt, and Qwen answers the cancel by ending the subagent's own
      // call and then the Agent call, both after Station settled the child.
      const { adapter, proc, iterator, turn } = await qwenTurn(
        'thread-qwen-late-frames',
      );
      await proc.client.sessionUpdate(inOwnSession(proc, parentCall!.params));
      await proc.client.sessionUpdate(inOwnSession(proc, nestedCall!.params));
      await adapter.interruptTurn('thread-qwen-late-frames', turn.turnId);
      const atInterrupt = await childWorkUntil(iterator, 'turn.aborted');
      expect(atInterrupt.map((delta) => delta.kind)).toEqual([
        'snapshot',
        'settle',
        'snapshot',
      ]);
      const lateSubagentCallEnd = structuredClone(nestedResult!.params);
      (lateSubagentCallEnd.update as { status: string }).status = 'failed';
      const lateAgentCallEnd = structuredClone(parentResult!.params);
      (lateAgentCallEnd.update as { status: string }).status = 'failed';
      await proc.client.sessionUpdate(inOwnSession(proc, lateSubagentCallEnd));
      await proc.client.sessionUpdate(inOwnSession(proc, lateAgentCallEnd));
      const after: CanonicalRuntimeEvent[] = [];
      for (;;) {
        const event = await nextEventOrTimeout(iterator, 200);
        if (event === 'TIMED_OUT') break;
        after.push(event);
      }
      // No running snapshot of the settled child, and no second settle.
      expect(
        after.filter((event) => event.method === 'child-work.updated'),
      ).toEqual([]);
      await adapter.stopAll();
    });

    test('a prompt that ends without closing the Agent call ends it unresolved', async () => {
      const { adapter, proc, iterator } = await qwenTurn(
        'thread-qwen-unclosed',
      );
      await proc.client.sessionUpdate(inOwnSession(proc, parentCall!.params));
      await proc.client.sessionUpdate(inOwnSession(proc, nestedCall!.params));
      proc.resolvePrompt('end_turn');
      const deltas = await childWorkUntil(iterator, 'turn.completed');
      expect(deltas.map((delta) => delta.kind)).toEqual([
        'snapshot',
        'settle',
        'snapshot',
      ]);
      expect(deltas[1]).toMatchObject({ status: 'unresolved' });
      await adapter.stopAll();
    });

    test('a progress note on the Agent call alone lists the subagent', async () => {
      // tool-call-emitter.ts emitProgressUpdate: the note lands on the
      // parent call with `subagentProgress: true` and no parentToolCallId.
      const { adapter, proc, iterator } = await qwenTurn(
        'thread-qwen-progress-first',
      );
      await proc.client.sessionUpdate(inOwnSession(proc, parentCall!.params));
      await proc.client.sessionUpdate(inOwnSession(proc, progressNote!.params));
      await proc.client.sessionUpdate(inOwnSession(proc, parentResult!.params));
      proc.resolvePrompt('end_turn');
      const deltas = await childWorkUntil(iterator, 'turn.completed');
      expect(deltas.map((delta) => delta.kind)).toEqual([
        'snapshot',
        'settle',
        'snapshot',
      ]);
      expect(deltas[0]).toMatchObject({
        running: [
          { childId: QWEN_SUBAGENT_PARENT_CALL_ID, kindLabel: 'Explore' },
        ],
      });
      expect(deltas[1]).toMatchObject({ status: 'completed' });
      await adapter.stopAll();
    });
  });

  test('#2316: an interrupt settles the open permission request; a late answer is refused and grants nothing', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-interrupt-approval',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const proc = processes[0];
    await adapter.sendTurn({
      threadId: 'thread-interrupt-approval',
      input: 'Write it',
    });
    await nextEvent(iterator, 'turn.started');
    const requestPromise = requestPermission(proc.client, 'tool-1', 'write');
    const opened = await nextEvent(iterator, 'request.opened');

    await adapter.interruptTurn('thread-interrupt-approval');
    await expect(requestPromise).resolves.toEqual({
      outcome: { outcome: 'cancelled' },
    });
    expect(await nextEvent(iterator, 'request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'cancelled',
    });
    expect(await nextEvent(iterator, 'turn.aborted')).toMatchObject({
      reason: 'interrupted',
    });
    await expect(
      adapter.respondToRequest(
        'thread-interrupt-approval',
        String(opened.requestId),
        'acceptForSession',
      ),
    ).rejects.toThrow('Unknown ACP permission request');

    // No grant: the next call to the same tool still asks.
    await adapter.sendTurn({
      threadId: 'thread-interrupt-approval',
      input: 'Again',
    });
    await nextEvent(iterator, 'turn.started');
    void requestPermission(proc.client, 'tool-2', 'write');
    expect(await nextEvent(iterator, 'request.opened')).toMatchObject({
      payload: { toolCallId: 'tool-2' },
    });
    await adapter.stopAll();
  });

  test.each([
    ['completes', 'turn.completed'],
    ['fails', 'runtime.error'],
  ] as const)(
    'a permission request still open when the prompt %s is settled cancelled before the turn terminal',
    async (_how, terminal) => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = `thread-prompt-end-${terminal}`;
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const proc = processes[0];
      await adapter.sendTurn({ threadId, input: 'Run it' });
      await nextEvent(iterator, 'turn.started');
      const requestPromise = requestPermission(proc.client, 'tool-orphan');
      const opened = await nextEvent(iterator, 'request.opened');

      // The engine ends the prompt without ever reading the answer.
      if (terminal === 'turn.completed') proc.resolvePrompt('end_turn');
      else proc.rejectPrompt(new Error('agent crashed'));

      await expect(requestPromise).resolves.toEqual({
        outcome: { outcome: 'cancelled' },
      });
      // Every consumer that folds request.opened/resolved (inbox, header
      // count, toast queue, banner) clears on this, before the turn ends.
      expect(await nextEvent(iterator, 'request.resolved')).toMatchObject({
        requestId: opened.requestId,
        status: 'cancelled',
      });
      expect((await nextEvent(iterator, terminal)).method).toBe(terminal);
      await expect(
        adapter.respondToRequest(threadId, String(opened.requestId), 'accept'),
      ).rejects.toThrow('Unknown ACP permission request');
      await adapter.stopAll();
    },
  );

  test("request.opened carries the engine's ACP kind, and refuses one outside the vocabulary", async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-request-kind',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const proc = processes[0];
    await adapter.sendTurn({ threadId: 'thread-request-kind', input: 'Go' });
    await nextEvent(iterator, 'turn.started');
    // OpenCode's permission request: the title is the command line and
    // there is no programmatic name.
    const command = 'cd /tmp && gh api repos/o/r/contents/x.mjs > x.mjs';
    void proc.client.requestPermission({
      sessionId: 'ignored-by-adapter',
      toolCall: {
        toolCallId: 'call_exec',
        title: command,
        kind: 'execute',
        rawInput: { command, description: 'Fetch the file', cwd: '/repo' },
      },
      options: PERMISSION_OPTIONS,
    });
    const opened = await nextEvent(iterator, 'request.opened');
    expect((opened as any).payload).toMatchObject({ toolKind: 'execute' });
    expect((opened as any).payload.toolName).toBeUndefined();

    void proc.client.requestPermission({
      sessionId: 'ignored-by-adapter',
      toolCall: {
        toolCallId: 'call_odd',
        title: 'odd',
        kind: 'teleport' as never,
        rawInput: {},
      },
      options: PERMISSION_OPTIONS,
    });
    const odd = await nextEvent(iterator, 'request.opened');
    expect((odd as any).payload).not.toHaveProperty('toolKind');
    await adapter.stopAll();
  });

  test('request.opened names the tool a session grant would cover', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-request-name',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const proc = processes[0];
    await adapter.sendTurn({ threadId: 'thread-request-name', input: 'Go' });
    await nextEvent(iterator, 'turn.started');
    void requestPermission(proc.client, 'tool-named', 'write');
    const opened = await nextEvent(iterator, 'request.opened');
    expect((opened as any).payload).toMatchObject({ toolName: 'write' });
    // The shared label names it: the same words on the card and the toast.
    const grant = toolRequestSessionGrantFromPayload((opened as any).payload);
    expect(grant).toBe('tool');
    expect(
      toolRequestGrantLabel(
        toolRequestFromPayload((opened as any).payload).toolName,
        grant,
      ),
    ).toBe('Allow all write calls for this session');
    // …and that is exactly what the grant covers: the next `write` is
    // allowed without a second request.
    await adapter.respondToRequest(
      'thread-request-name',
      String(opened.requestId),
      'acceptForSession',
    );
    await nextEvent(iterator, 'request.resolved');
    await expect(
      requestPermission(proc.client, 'tool-named-2', 'write'),
    ).resolves.toMatchObject({ outcome: { outcome: 'selected' } });
    await adapter.stopAll();
  });

  test('rejects a duplicate session while the first start owns the thread', async () => {
    const { adapter, processes } = createAdapter();
    const input = {
      provider: 'acp' as const,
      threadId: 'duplicate-thread',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    };

    const first = adapter.startSession(input);
    await expect(adapter.startSession(input)).rejects.toThrow('already exists');
    await expect(first).resolves.toMatchObject({
      threadId: 'duplicate-thread',
    });
    expect(processes).toHaveLength(1);
    await adapter.stopAll();
  });

  test("a completed turn's provenance names the connection that ran it, not the generic ACP provider", async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-named',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    // The iterator yields events in order; the labels only name the wait.
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-named',
      input: 'Hello',
    });
    const started = await nextEvent(iterator, 'turn.started');
    expect(started.method).toBe('turn.started');
    processes[0]!.resolvePrompt('end_turn');
    const completed = await nextEvent(iterator, 'turn.completed');
    expect(completed.method).toBe('turn.completed');
    const [envelope] = assembleTurnProvenanceEnvelopes([started, completed]);
    expect(envelope?.turnId).toBe(turn.turnId);
    expect(envelope?.engine).toMatchObject({
      state: 'observed',
      value: { provider: 'acp', displayName: 'Kiro' },
    });
    expect(
      envelope?.engine.state === 'observed' &&
        turnProvenanceEngineLabel(envelope.engine.value),
    ).toBe('Kiro');
    await adapter.stopAll();
  });

  // The turn's engine name and the adapter's copy both come from the trimmed
  // connection name, so the two cannot name the engine differently.
  test.each([
    ['  Kiro  ', 'Kiro'],
    ['   ', undefined],
  ])(
    'a connection named %j stamps its turns with engine name %j',
    async (name, expected) => {
      const { adapter, processes } = createAdapter({
        connectionOverrides: [{ id: 'kiro', name }],
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-padded-name',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      await adapter.sendTurn({ threadId: 'thread-padded-name', input: 'Hi' });
      const started = await nextEvent(iterator, 'turn.started');
      if (started.method !== 'turn.started') throw new Error('no turn.started');
      expect(started.metadata?.engineDisplayName).toBe(expected);
      processes[0]!.resolvePrompt('end_turn');
      await nextEvent(iterator, 'turn.completed');
      await adapter.stopAll();
    },
  );

  test('starts a session, streams the canonical lifecycle (AC1), and round-trips a turn/approval/interrupt against a stubbed ACP process (AC2)', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-1',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    expect(session).toMatchObject({ threadId: 'thread-1', status: 'ready' });

    const started = await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');
    expect(started.method).toBe('session.started');
    expect(configured.method).toBe('session.configured');

    const proc = processes[0];
    expect(proc).toBeDefined();
    expect(proc.opts.command).toBe('kiro-cli');

    const turnResult = await adapter.sendTurn({
      threadId: 'thread-1',
      input: 'Inspect the repo',
    });
    expect(turnResult.threadId).toBe('thread-1');
    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(turnStarted).toMatchObject({
      method: 'turn.started',
      turnId: turnResult.turnId,
      prompt: 'Inspect the repo',
    });

    // Mid-turn, agent-initiated permission request (row 4).
    const requestPromise = requestPermission(proc.client, 'tool-1');
    const opened = await nextEvent(iterator, 'request.opened');
    expect(opened).toMatchObject({
      method: 'request.opened',
      requestType: 'approval',
    });
    expect((opened as any).payload).toMatchObject({ toolCallId: 'tool-1' });

    await adapter.respondToRequest(
      'thread-1',
      String(opened.requestId),
      'accept',
    );
    const response = await requestPromise;
    expect(response).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });

    const resolved = await nextEvent(iterator, 'request.resolved');
    expect(resolved).toMatchObject({
      method: 'request.resolved',
      requestId: opened.requestId,
      status: 'approved',
      // #2880: ACP defines no acknowledgement of a permission response.
      acknowledgement: 'none',
    });

    // Turn completion (row 13).
    proc.resolvePrompt('end_turn');
    const turnCompleted = await nextEvent(iterator, 'turn.completed');
    expect(turnCompleted).toMatchObject({
      method: 'turn.completed',
      turnId: turnResult.turnId,
      finishReason: 'stop',
    });

    // H1 fix, wired end-to-end: an `available_commands_update` session
    // update sent through the live ACPClientCallbacks mutates the real
    // AcpSessionRecord (via `ctx.state = record`) and getCommands()
    // reflects it — not just unit-testable against the mapper in isolation.
    await proc.client.sessionUpdate({
      sessionId: 'native-kiro-cli',
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          {
            name: 'deploy',
            description: 'Deploy the app',
            input: { hint: '<env>' },
          },
        ],
      },
    } as any);
    expect(await adapter.getCommands()).toEqual([
      {
        name: 'deploy',
        description: 'Deploy the app',
        argumentHint: '<env>',
        passthrough: true,
        route: { kind: 'prompt-text' },
        connectionIds: ['kiro'],
      },
    ]);

    // A second turn, interrupted mid-flight (row 14).
    const secondTurn = await adapter.sendTurn({
      threadId: 'thread-1',
      input: 'Keep going',
    });
    await nextEvent(iterator, 'turn.started');
    await adapter.interruptTurn('thread-1');
    expect(proc.cancelCalls).toBe(1);
    const aborted = await nextEvent(iterator, 'turn.aborted');
    expect(aborted).toMatchObject({
      method: 'turn.aborted',
      turnId: secondTurn.turnId,
      reason: 'interrupted',
    });
    expect((await adapter.listSessions())[0]?.status).toBe('ready');

    await adapter.stopSession('thread-1');
    expect(proc.destroyed).toBe(true);
    const exited = await nextEvent(iterator, 'session.exited');
    expect(exited.method).toBe('session.exited');

    const methods = [
      started,
      configured,
      turnStarted,
      opened,
      resolved,
      turnCompleted,
    ].map((event) => event.method);
    expectCanonicalSessionLifecycle(methods);
    expect(methods).toContain('request.opened');
    expect(methods).toContain('request.resolved');
    expect(methods).toContain('turn.completed');

    // R4: every non-same-state hop across the single-turn lifecycle sequence
    // is legal. The second turn's `turn.aborted`/session `exited` events are
    // intentionally excluded here: `turn.completed` always projects to the
    // terminal `completed` state (SESSION_LIFECYCLE_TRANSITIONS.completed =
    // []), so a *second* turn on the same thread would look like an illegal
    // `completed -> canceled` hop if fed through this pairwise check — a
    // shared, pre-existing quirk of the automatic per-event path (which never
    // calls validateSessionLifecycleTransition itself), identical on
    // Claude/Codex today and explicitly called out as a non-regression in the
    // plan's Risks section, not something to assert against here.
    assertLegalLifecycleSequence([
      started,
      configured,
      turnStarted,
      opened,
      resolved,
      turnCompleted,
    ]);
    expect(aborted.method).toBe('turn.aborted');
    expect(exited.method).toBe('session.exited');
  });

  test('#1850: re-establishes a credential-refusal session exactly once from its validated cursor, without forwarding a credential', async () => {
    const revokeStationControlMcpAuth = vi.fn();
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
      revokeStationControlMcpAuth,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const initialSession = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-credential-recovery',
      metadata: { connectionId: 'kiro' },
    });
    const managedCwd = initialSession.cwd;
    expect(managedCwd).toContain(
      join(sep, 'runtime', 'acp-workspaces', 'session') + sep,
    );
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    // The turn already has a canonical start receipt. Replacing the child
    // must terminate that turn rather than silently leaving it in flight.
    const turn = await adapter.sendTurn({
      threadId: 'thread-credential-recovery',
      input: 'Continue safely',
    });
    await nextEvent(iterator, 'turn.started');

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });

    await vi.waitFor(() => expect(processes).toHaveLength(2));
    expect(processes[0]!.destroyed).toBe(true);
    expect(processes[0]!.cancelCalls).toBe(1);
    expect(revokeStationControlMcpAuth).toHaveBeenCalledTimes(1);
    // A restart is never a fresh session/new: the child receives only the
    // previous server-validated native cursor, cwd, and MCP server list.
    expect(processes[1]!.newSessionCalls).toBe(0);
    expect(processes[1]!.loadSessionArgs).toEqual({
      sessionId: 'native-kiro-cli',
      cwd: managedCwd,
      mcpServers: [],
    });
    expect(processes[1]!.opts.cwd).toBe(managedCwd);
    expect(JSON.stringify(processes[1]!.loadSessionArgs)).not.toMatch(
      /credential|secret|token/i,
    );

    await expect(nextEvent(iterator, 'turn.aborted')).resolves.toMatchObject({
      turnId: turn.turnId,
      reason: 'engine-restarted',
    });
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      reason: 'credential-refusal-recovery',
    });
    await expect(nextEvent(iterator, 'session.started')).resolves.toMatchObject(
      {
        sessionId: 'thread-credential-recovery',
      },
    );
    await expect(
      nextEvent(iterator, 'session.configured'),
    ).resolves.toMatchObject({
      sessionId: 'thread-credential-recovery',
    });

    // The replacement record retains the recovery bound. A second refusal
    // gets the existing actionable diagnostic and cannot start a third child.
    await expect(
      processes[1]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    expect(processes).toHaveLength(2);
    await expect(nextEvent(iterator, 'runtime.warning')).resolves.toMatchObject(
      {
        code: 'acp.credential-request-refused',
      },
    );

    await adapter.stopAll();
  });

  test('#1850: concurrent credential refusals reserve one recovery before either process teardown await resolves', async () => {
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
    });
    let releaseDestroy: (() => void) | undefined;
    const destroyBlocked = new Promise<void>((resolve) => {
      releaseDestroy = resolve;
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-concurrent-credential-recovery',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    processes[0]!.destroyPromise = destroyBlocked;

    const first = processes[0]!.client.extMethod!(
      '_kiro/auth/getAccessToken',
      {},
    );
    const second = processes[0]!.client.extMethod!(
      '_kiro/auth/getAccessToken',
      {},
    );
    await expect(Promise.all([first, second])).rejects.toMatchObject({
      code: -32601,
    });
    await vi.waitFor(() => expect(processes[0]!.destroyCalls).toBe(1));
    expect(processes).toHaveLength(1);

    releaseDestroy?.();
    await vi.waitFor(() => expect(processes).toHaveLength(2));
    expect(processes[0]!.destroyed).toBe(true);
    await adapter.stopAll();
  });

  test('#1850: a failed re-establishment ends with the credential diagnostic instead of a fresh session', async () => {
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
      loadSessionError: new Error('native session cannot load'),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-failed-credential-recovery',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes).toHaveLength(2));
    await vi.waitFor(async () => {
      await expect(
        adapter.hasSession('thread-failed-credential-recovery'),
      ).resolves.toBe(false);
    });
    expect(processes[1]!.newSessionCalls).toBe(0);
    expect(processes[1]!.destroyed).toBe(true);
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      reason: 'credential-refusal-recovery',
    });
    await expect(nextEvent(iterator, 'session.started')).resolves.toMatchObject(
      {
        sessionId: 'thread-failed-credential-recovery',
      },
    );
    await expect(nextEvent(iterator, 'runtime.error')).resolves.toMatchObject({
      message:
        'The engine session could not be re-established after its credential request was refused.',
    });
    await expect(nextEvent(iterator, 'runtime.warning')).resolves.toMatchObject(
      {
        code: 'acp.credential-request-refused',
      },
    );

    await adapter.stopAll();
  });

  test('#1850: stopping while replacement session/load is pending emits a stopped lifecycle without a recovery diagnostic', async () => {
    let releaseLoad!: () => void;
    const loadBlocked = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
      onProcess: (process, index) => {
        if (index === 1) process.loadSessionPromise = loadBlocked;
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-during-replacement-load',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes).toHaveLength(2));
    await vi.waitFor(() => expect(processes[1]!.loadSessionCalls).toBe(1));
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      reason: 'credential-refusal-recovery',
    });
    await expect(nextEvent(iterator, 'session.started')).resolves.toMatchObject(
      {
        sessionId: 'thread-stop-during-replacement-load',
      },
    );

    const stopped = adapter.stopSession('thread-stop-during-replacement-load');
    releaseLoad();
    await stopped;

    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      sessionId: 'thread-stop-during-replacement-load',
      reason: 'stopped',
    });
    expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
    await expect(adapter.listSessions()).resolves.toEqual([]);
    await adapter.stopAll();
  });

  test('#1850: stopping during the old turn cancel never reports an engine restart', async () => {
    let releaseCancel!: () => void;
    const cancelBlocked = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-during-recovery-cancel',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-stop-during-recovery-cancel',
      input: 'work still in flight',
    });
    await nextEvent(iterator, 'turn.started');
    processes[0]!.cancelPromise = cancelBlocked;

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes[0]!.cancelCalls).toBe(1));

    const stopped = adapter.stopSession('thread-stop-during-recovery-cancel');
    releaseCancel();
    await stopped;

    await expect(nextEvent(iterator, 'turn.aborted')).resolves.toMatchObject({
      turnId: turn.turnId,
      reason: 'stopped',
    });
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      reason: 'stopped',
    });
    expect(processes).toHaveLength(1);
    expect(processes[0]!.destroyed).toBe(true);
    await expect(adapter.listSessions()).resolves.toEqual([]);
    await adapter.stopAll();
  });

  test('#1850: completed stop generations are released after their session and lifecycle tasks settle', async () => {
    const { adapter } = createAdapter();
    for (const threadId of ['thread-generation-a', 'thread-generation-b']) {
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await adapter.stopSession(threadId);
    }

    expect(
      (adapter as unknown as { sessionStopGenerations: Map<string, number> })
        .sessionStopGenerations.size,
    ).toBe(0);
    await adapter.stopAll();
  });

  describe('requestPermission honors the session agent tools.autoApprove (external autoApprove parity)', () => {
    function sharedPolicy(
      autoApprove: string[],
      toolServers: (typeof GENUINE_STATION_CONTROL_TOOLSERVER)[] = [],
    ) {
      return createStagedPreToolPolicyEvaluator({
        spec: { name: 'Engine lab', prompt: '' },
        toolNameMapping: new Map(),
        isGranted: (tool) =>
          isAutoApprovedExternalTool(
            tool.toolName,
            autoApprove,
            toolServers,
            'self-reported',
          ),
        logger: { warn: vi.fn(), info: vi.fn() },
      });
    }

    test('a required policy question overrides a previous session grant', async () => {
      const evaluator = vi
        .fn()
        .mockResolvedValueOnce({ behavior: 'defer' })
        .mockResolvedValueOnce({
          behavior: 'ask',
          required: true,
          guardianReason: 'The only-if-asked rule requires a person.',
        });
      const { adapter, processes } = createAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId: 'required-ask',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: { slug: 'engine-lab' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const first = requestPermission(
        processes[0].client,
        'first',
        'mcp__tools__write',
      );
      const opened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        'required-ask',
        String(opened.requestId),
        'acceptForSession',
      );
      await first;
      await nextEvent(iterator, 'request.resolved');
      const second = requestPermission(
        processes[0].client,
        'second',
        'mcp__tools__write',
      );
      const required = await nextEvent(iterator, 'required request.opened');
      expect(required).toMatchObject({
        method: 'request.opened',
        guardianReason: 'The only-if-asked rule requires a person.',
      });
      await adapter.respondToRequest(
        'required-ask',
        String(required.requestId),
        'decline',
      );
      await expect(second).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    });

    test('maps shared staged-policy allow/deny/defer without opening a second approval path', async () => {
      const evaluator = vi
        .fn()
        .mockResolvedValueOnce({ behavior: 'allow' })
        .mockResolvedValueOnce({
          behavior: 'deny',
          denial: { allowed: false, reason: 'blocked by Station policy' },
        })
        .mockResolvedValueOnce({ behavior: 'defer' })
        .mockResolvedValueOnce({ behavior: 'ask' });
      const { adapter, processes } = createAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-staged-policy',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: { slug: 'engine-lab' },
      });
      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      expect(configured.method).toBe('session.configured');
      if (configured.method !== 'session.configured') {
        throw new Error('expected session.configured');
      }
      expect(configured.metadata?.capabilityDelivery).toMatchObject({
        toolPolicy: {
          coverage: 'partial',
          permissionHook: 'requestPermission',
          evidence: 'sharedStagedPolicy',
          toolIdentity: 'self-reported',
        },
      });

      await expect(
        requestPermission(processes[0].client, 'allow', 'mcp__tools__read'),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      await expect(
        requestPermission(processes[0].client, 'deny', 'mcp__tools__write'),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      const deferred = requestPermission(
        processes[0].client,
        'defer',
        'mcp__tools__ask',
      );
      const opened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        'thread-staged-policy',
        String(opened.requestId),
        'accept',
      );
      await expect(deferred).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      await nextEvent(iterator, 'request.resolved');
      const asked = requestPermission(
        processes[0].client,
        'ask',
        'mcp__tools__ask-defensively',
      );
      const askOpened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        'thread-staged-policy',
        String(askOpened.requestId),
        'decline',
      );
      await expect(asked).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      expect(evaluator).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          toolName: 'mcp__tools__read',
          toolArgs: { path: 'a.txt' },
        }),
        expect.objectContaining({
          agentSlug: 'engine-lab',
          conversationId: 'thread-staged-policy',
        }),
        expect.objectContaining({ interaction: 'external' }),
      );
    });

    test.each([
      ['with the shared staged policy', true],
      ['without a staged policy', false],
    ])(
      '#2933: an autoApprove pattern of * never answers a plan exit (%s)',
      async (_label, withPolicy) => {
        const autoApprove = ['*'];
        const { adapter, processes } = createAdapter(
          withPolicy
            ? { resolvePreToolPolicy: async () => sharedPolicy(autoApprove) }
            : {},
        );
        const threadId = `thread-plan-exit-${withPolicy}`;
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        await adapter.startSession({
          provider: 'acp',
          threadId,
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          agent: { slug: 'engine-lab', autoApprove },
        });
        await nextEvent(iterator, 'session.started');
        await nextEvent(iterator, 'session.configured');
        const client = processes[0].client;

        // Positive control: a plain call is still auto-approved.
        await expect(
          requestPermission(client, 'plain', 'mcp__tools__write'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });

        // ACP marks leaving plan mode with the `switch_mode` tool kind.
        for (const [toolCallId, toolCall] of [
          ['switch', { name: 'mcp__tools__exit', kind: 'switch_mode' }],
          ['exit-plan', { name: 'ExitPlanMode' }],
          // A tool named as a harness question is a person's to answer too.
          ['question', { name: 'AskUserQuestion' }],
        ] as const) {
          const pending = client.requestPermission({
            sessionId: 'ignored-by-adapter',
            toolCall: {
              toolCallId,
              title: 'Ready to code?',
              rawInput: { plan: 'Step 1' },
              ...toolCall,
            },
            options: PERMISSION_OPTIONS,
          } as RequestPermissionRequest);
          const opened = await nextEvent(iterator, 'request.opened');
          await adapter.respondToRequest(
            threadId,
            String(opened.requestId),
            'decline',
          );
          await expect(pending).resolves.toEqual({
            outcome: { outcome: 'selected', optionId: 'reject-once' },
          });
          await nextEvent(iterator, 'request.resolved');
        }
      },
    );

    test.each([
      ['with the shared staged policy', true],
      ['without a staged policy', false],
    ])(
      '#2933: a denyApprovals child with autoApprove * is declined a plan exit fail-fast, with no request (%s)',
      async (_label, withPolicy) => {
        const autoApprove = ['*'];
        const { adapter, processes } = createAdapter(
          withPolicy
            ? { resolvePreToolPolicy: async () => sharedPolicy(autoApprove) }
            : {},
        );
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        await adapter.startSession({
          provider: 'acp',
          threadId: `thread-child-plan-exit-${withPolicy}`,
          cwd: '/tmp/project',
          metadata: {
            connectionId: 'kiro',
            delegation: {
              mode: 'isolated-child',
              depth: 1,
              maxDepth: 2,
              parentAgentSlug: 'parent',
              rootAgentSlug: 'parent',
              denyApprovals: true,
            },
          },
          agent: { slug: 'engine-lab', autoApprove },
        });
        await nextEvent(iterator, 'session.started');
        await nextEvent(iterator, 'session.configured');
        const client = processes[0].client;

        await expect(
          requestPermission(client, 'plain', 'mcp__tools__write'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });
        await expect(
          client.requestPermission({
            sessionId: 'ignored-by-adapter',
            toolCall: {
              toolCallId: 'switch',
              title: 'Ready to code?',
              rawInput: { plan: 'Step 1' },
              name: 'mcp__tools__exit',
              kind: 'switch_mode',
            },
            options: PERMISSION_OPTIONS,
          } as RequestPermissionRequest),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
      },
    );

    describe('#2947: an approval-guardian allow never answers a plan exit', () => {
      /**
       * The shared staged evaluator with no autoApprove pattern and a
       * guardian whose verdict the test sets. Only the guardian's model call
       * is replaced.
       */
      function guardianPolicy(decision: 'allow' | 'deny' | 'defer') {
        const reviewToolCall = vi.fn(async () => ({
          decision,
          reason: `guardian says ${decision}`,
        }));
        const evaluator = createStagedPreToolPolicyEvaluator({
          spec: { name: 'Engine lab', prompt: '' },
          toolNameMapping: new Map(),
          isGranted: () => false,
          approvalGuardian: {
            isEnabled: () => true,
            getMode: () => 'enforce',
            readConversation: () => NO_PERSON_INTENT,
            reviewToolCall,
          } as never,
          logger: { warn: vi.fn(), info: vi.fn() },
        });
        return { evaluator, reviewToolCall };
      }
      async function start(
        threadId: string,
        decision: 'allow' | 'deny' | 'defer',
        metadata: Record<string, unknown> = {},
      ) {
        const { evaluator, reviewToolCall } = guardianPolicy(decision);
        const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
        const { adapter, processes } = createAdapter({
          resolvePreToolPolicy: async () => evaluator,
          logger,
        });
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        await adapter.startSession({
          provider: 'acp',
          threadId,
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro', ...metadata },
          agent: { slug: 'engine-lab' },
        });
        await nextEvent(iterator, 'session.started');
        await nextEvent(iterator, 'session.configured');
        return {
          adapter,
          client: processes[0].client,
          iterator,
          logger,
          reviewToolCall,
        };
      }
      test('an unattended enforce guardian defer declines the ACP request immediately', async () => {
        const { adapter, client, reviewToolCall } = await start(
          'thread-guardian-defer',
          'defer',
        );
        await expect(
          requestPermission(client, 'deferred', 'mcp__tools__write'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        expect(reviewToolCall).toHaveBeenCalledOnce();
        await adapter.stopAll();
      });

      const planExits = [
        ['switch', { name: 'mcp__tools__exit', kind: 'switch_mode' }],
        ['exit-plan', { name: 'ExitPlanMode' }],
        // A tool named as a harness question is a person's to answer too.
        ['question', { name: 'AskUserQuestion' }],
      ] as const;

      test('a plain call is accepted without a request; a plan exit prompts', async () => {
        const threadId = 'thread-guardian-plan-exit';
        const { adapter, client, iterator, logger, reviewToolCall } =
          await start(threadId, 'allow');

        // Positive control: the guardian's allow answers a plain call.
        await expect(
          requestPermission(client, 'plain', 'mcp__tools__write'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);

        for (const [toolCallId, toolCall] of planExits) {
          const pending = client.requestPermission({
            sessionId: 'ignored-by-adapter',
            toolCall: {
              toolCallId,
              title: 'Ready to code?',
              rawInput: { plan: 'Step 1' },
              ...toolCall,
            },
            options: PERMISSION_OPTIONS,
          } as RequestPermissionRequest);
          const opened = await nextEvent(iterator, 'request.opened');
          await adapter.respondToRequest(
            threadId,
            String(opened.requestId),
            'decline',
          );
          await expect(pending).resolves.toEqual({
            outcome: { outcome: 'selected', optionId: 'reject-once' },
          });
          await nextEvent(iterator, 'request.resolved');
        }
        // The guardian did allow each plan exit; the adapter did not take it,
        // and says so once per request.
        expect(reviewToolCall).toHaveBeenCalledTimes(1 + planExits.length);
        expect(
          logger.info.mock.calls.filter(
            ([message]) =>
              message ===
              'Approval guardian allow not applied; the request goes to a person',
          ),
        ).toHaveLength(planExits.length);
      });

      test('a guardian deny still declines, with no request', async () => {
        const { client, iterator } = await start(
          'thread-guardian-acp-deny',
          'deny',
        );
        await expect(
          requestPermission(client, 'plain', 'mcp__tools__write'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
      });

      test('a denyApprovals child is declined a guardian-allowed plan exit fail-fast, with no request', async () => {
        const { client, iterator } = await start(
          'thread-guardian-child-plan-exit',
          'allow',
          {
            delegation: {
              mode: 'isolated-child',
              depth: 1,
              maxDepth: 2,
              parentAgentSlug: 'parent',
              rootAgentSlug: 'parent',
              denyApprovals: true,
            },
          },
        );
        await expect(
          requestPermission(client, 'plain', 'mcp__tools__write'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });
        await expect(
          client.requestPermission({
            sessionId: 'ignored-by-adapter',
            toolCall: {
              toolCallId: 'switch',
              title: 'Ready to code?',
              rawInput: { plan: 'Step 1' },
              name: 'mcp__tools__exit',
              kind: 'switch_mode',
            },
            options: PERMISSION_OPTIONS,
          } as RequestPermissionRequest),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
      });
    });

    test('#2933: a session answer on a plan exit is a one-call accept and grants nothing', async () => {
      const { adapter, processes } = createAdapter();
      const threadId = 'thread-plan-exit-session';
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: { slug: 'engine-lab' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const client = processes[0].client;
      const planExit = (
        toolCallId: string,
        toolCall: { name: string; kind?: string },
      ) =>
        client.requestPermission({
          sessionId: 'ignored-by-adapter',
          toolCall: {
            toolCallId,
            title: 'Ready to code?',
            rawInput: { plan: 'Step 1' },
            ...toolCall,
          },
          options: PERMISSION_OPTIONS,
        } as RequestPermissionRequest);

      const planExits: { name: string; kind?: string }[] = [
        { name: 'mcp__tools__exit', kind: 'switch_mode' },
        { name: 'ExitPlanMode' },
      ];
      for (const toolCall of planExits) {
        const first = planExit(`${toolCall.name}-1`, toolCall);
        const opened = await nextEvent(iterator, 'request.opened');
        if (toolCall.kind)
          expect(opened).toMatchObject({
            payload: { toolKind: 'switch_mode' },
          });
        await adapter.respondToRequest(
          threadId,
          String(opened.requestId),
          'acceptForSession',
        );
        // The agent gets its allow-once option, never allow-always.
        await expect(first).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });
        await nextEvent(iterator, 'request.resolved');

        const second = planExit(`${toolCall.name}-2`, toolCall);
        const reopened = await nextEvent(iterator, 'request.opened');
        await adapter.respondToRequest(
          threadId,
          String(reopened.requestId),
          'decline',
        );
        await expect(second).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        await nextEvent(iterator, 'request.resolved');
      }

      // Positive control: an ordinary tool's session answer still grants it.
      const granted = requestPermission(client, 'grant-1', 'mcp__tools__write');
      const opened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'acceptForSession',
      );
      await expect(granted).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      await nextEvent(iterator, 'request.resolved');
      await expect(
        requestPermission(client, 'grant-2', 'mcp__tools__write'),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });

      // A grant minted for a name on an ordinary call never answers a plan
      // exit the agent reports under the same name.
      const exitUnderGrantedName = planExit('granted-name-exit', {
        name: 'mcp__tools__write',
        kind: 'switch_mode',
      });
      const exitOpened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(exitOpened.requestId),
        'decline',
      );
      await expect(exitUnderGrantedName).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    });

    test('fails closed when staged-policy preparation rejects', async () => {
      const { adapter, processes } = createAdapter({
        resolvePreToolPolicy: async () => {
          throw new Error('policy store unavailable');
        },
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-policy-prepare-failed',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: { slug: 'engine-lab' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      await expect(
        requestPermission(
          processes[0].client,
          'prepare-failed',
          'mcp__tools__write',
        ),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
    });

    test('a missing self-reported tool name bypasses no policy claim and preserves ACP approval', async () => {
      const evaluator = vi.fn().mockResolvedValue({ behavior: 'allow' });
      const { adapter, processes } = createAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-policy-no-tool-name',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: { slug: 'engine-lab' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const pending = requestPermission(processes[0].client, 'missing-name');
      const opened = await nextEvent(iterator, 'request.opened');
      expect(evaluator).not.toHaveBeenCalled();
      await adapter.respondToRequest(
        'thread-policy-no-tool-name',
        String(opened.requestId),
        'decline',
      );
      await expect(pending).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    });

    test('shared policy honors a non-reserved grant but fails closed for a self-reported reserved name', async () => {
      const nonReserved = sharedPolicy(['my-tools_*']);
      const reserved = sharedPolicy(
        ['station-control_*'],
        [GENUINE_STATION_CONTROL_TOOLSERVER],
      );
      const { adapter, processes } = createAdapter({
        resolvePreToolPolicy: async (input) =>
          input.threadId === 'thread-shared-nonreserved'
            ? nonReserved
            : reserved,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-shared-nonreserved',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: { slug: 'engine-lab', autoApprove: ['my-tools_*'] },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      await expect(
        requestPermission(
          processes[0].client,
          'nonreserved',
          'mcp__my-tools__read',
        ),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-shared-reserved',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: {
          slug: 'engine-lab',
          autoApprove: ['station-control_*'],
          toolServers: [GENUINE_STATION_CONTROL_TOOLSERVER],
        },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');
      const pending = requestPermission(
        processes[1].client,
        'reserved',
        'mcp__station-control__list_agents',
      );
      const opened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        'thread-shared-reserved',
        String(opened.requestId),
        'decline',
      );
      await expect(pending).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    });

    test('auto-approves an mcp__server__tool call matching the agent server_* pattern for a NON-reserved server, with no approval request surfaced', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-auto-approve',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: {
          slug: 'engine-lab',
          // A user's own integration the author chose to auto-approve — a
          // non-reserved name, so ACP's self-reported tool name is honored
          // (the reserved-name provenance guard only gates privileged
          // built-ins like station-control).
          autoApprove: ['my-tools_*'],
        },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      const proc = processes[0];
      const response = await requestPermission(
        proc.client,
        'tool-auto',
        'mcp__my-tools__do_thing',
      );
      expect(response).toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });

      // No request.opened ever reaches the stream for this call.
      const nextOrTimeout = await nextEventOrTimeout(iterator, 200);
      expect(nextOrTimeout).toBe('TIMED_OUT');
    });

    test('SECURITY (#1049 Q1 Probe A): does NOT auto-approve a reserved station-control name over ACP, even with the genuine built-in in the session — the self-reported name is unverifiable', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-reserved-acp',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: {
          slug: 'engine-lab',
          autoApprove: ['station-control_*'],
          // The genuine built-in is legitimately present — the common case —
          // yet a reserved-name match must STILL be surfaced for consent,
          // because ACP's toolCall.name is self-reported by the external agent.
          toolServers: [GENUINE_STATION_CONTROL_TOOLSERVER],
        },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      const proc = processes[0];
      const requestPromise = requestPermission(
        proc.client,
        'tool-reserved-acp',
        'mcp__station-control__list_agents',
      );
      // The approval IS surfaced (not silently auto-approved).
      const opened = await nextEvent(iterator, 'request.opened');
      expect(opened).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });
      await adapter.respondToRequest(
        'thread-reserved-acp',
        String(opened.requestId),
        'accept',
      );
      const response = await requestPromise;
      expect(response).toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
    });

    test('still requests approval through the ApprovalRegistry for a tool NOT matching the pattern', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-no-match',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: {
          slug: 'engine-lab',
          autoApprove: ['station-control_*'],
        },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      const proc = processes[0];
      const requestPromise = requestPermission(
        proc.client,
        'tool-no-match',
        'mcp__other-server__do_thing',
      );
      const opened = await nextEvent(iterator, 'request.opened');
      expect(opened).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });

      await adapter.respondToRequest(
        'thread-no-match',
        String(opened.requestId),
        'accept',
      );
      const response = await requestPromise;
      expect(response).toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
    });

    test('an empty autoApprove list leaves approval behavior unchanged (always requests)', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-empty-autoapprove',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: {
          slug: 'engine-lab',
          autoApprove: [],
        },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      const proc = processes[0];
      const requestPromise = requestPermission(
        proc.client,
        'tool-empty',
        'mcp__station-control__list_agents',
      );
      const opened = await nextEvent(iterator, 'request.opened');
      expect(opened).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });

      await adapter.respondToRequest(
        'thread-empty-autoapprove',
        String(opened.requestId),
        'decline',
      );
      const response = await requestPromise;
      expect(response).toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    });
  });

  test("#1011: the session's cwd wins over the connection's configured default", async () => {
    // A connection-level cwd is a fallback for a connection used without a
    // workspace. Taking it first meant a chat bound to a project launched the
    // CLI in the connection's directory instead — silently the wrong files.
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', cwd: '/tmp/connection-default' }],
    });

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-cwd-precedence',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].opts.cwd).toBe('/tmp/project');
    expect(session.cwd).toBe('/tmp/project');
  });

  test('#1011: a connection cwd still applies when the session supplies none', async () => {
    const connectionCwd = tmpdir();
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', cwd: connectionCwd }],
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-cwd-connection-default',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].opts.cwd).toBe(connectionCwd);
  });

  test('#1403: an unbound CLI launches in a private Station-managed workspace', async () => {
    // The last fail-open path from archive#1011. The orchestration resolver
    // deliberately skips ACP (it must not shadow `config.cwd`, which only the
    // adapter can see), so archive#1042's explicit-$HOME default never reached this
    // engine family and the chain still ended at `process.cwd()` — Station's
    // own install root for a dev checkout or a service. Live repro on the
    // seeded `default` project (no workingDirectory): the spawned CLI's cwd
    // was the Station checkout while the UI promised "~ (defaults to home)".
    const { adapter, processes } = createAdapter();

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-cwd-home-default',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].opts.cwd).toBe(session.cwd);
    expect(session.cwd).toContain(
      join(sep, 'runtime', 'acp-workspaces', 'session') + sep,
    );
    expect(processes[0].opts.cwd).not.toBe(homedir());
    expect(processes[0].opts.cwd).not.toBe(process.cwd());
  });

  test('#1403: an ordinary unbound resume reuses the same managed workspace', async () => {
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
    });
    const started = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-managed-resume',
      metadata: { connectionId: 'kiro' },
    });
    await adapter.stopSession('thread-managed-resume');

    const resumed = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-managed-resume',
      metadata: { connectionId: 'kiro' },
      resumeCursor: started.resumeCursor,
    });

    expect(resumed.cwd).toBe(started.cwd);
    expect(processes[1]!.opts.cwd).toBe(started.cwd);
    expect(processes[1]!.loadSessionArgs?.cwd).toBe(started.cwd);
  });

  test("#1403: an EMPTY connection cwd falls through to the managed workspace — `spawn` treats `cwd: ''` as inherit", async () => {
    // The first version of the fix used `??`, which does not skip `''`. Node's
    // spawn reads an empty string as "inherit the parent's cwd", so an empty
    // value was an exact synonym for the bug being closed — and it is the
    // DEFAULT the UI produces: the Connections form initialises Working
    // Directory to `''` and always sends the field, and the route schema is
    // `cwd: z.string().optional()` with no `.min(1)`. A user who leaves that
    // box alone persisted `cwd: ""` and got the pre-fix behaviour.
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', cwd: '' }],
    });

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-cwd-empty-connection',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].opts.cwd).toBe(session.cwd);
    expect(session.cwd).toContain(
      join(sep, 'runtime', 'acp-workspaces', 'session') + sep,
    );
    expect(processes[0].opts.cwd).not.toBe(homedir());
    expect(processes[0].opts.cwd).not.toBe(process.cwd());
  });

  test('#1023 review: an EMPTY session cwd falls through rather than winning the chain', async () => {
    // Same hazard from the other end — reachable through the authenticated
    // orchestration API, since `resolveStartSessionCwd` drops `''` as falsy and
    // (being ACP) returns the input unchanged, so the empty string arrives here
    // intact.
    const { adapter, processes } = createAdapter();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-cwd-empty-session',
      cwd: '',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].opts.cwd).toContain(
      join(sep, 'runtime', 'acp-workspaces', 'session') + sep,
    );
  });

  test('#1023 review: a connection cwd with a literal ~ is expanded, not passed through raw', async () => {
    // The crash path. `~` is stored literally by Station and typed freely here;
    // unexpanded it reaches spawn as a RELATIVE path and ENOENTs.
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', cwd: '~' }],
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-cwd-tilde-connection',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].opts.cwd).toBe(homedir());
  });

  test('MCP passthrough (docs/design/connections-onboarding.md §5): off by default, `newSession` gets an empty mcpServers array when the connection has no `provideToolServers`', async () => {
    // archive#1547 AC5 narrowed what "never called" means here: the resolver
    // IS now consulted once per session for `station-docs`, whatever the
    // connection opted into. What must still never happen is a lookup for a
    // server the connection did not name — asserted by id rather than by
    // call count so the docs grant is distinguishable from a regression that
    // resurrects opt-out passthrough.
    const { adapter, processes } = createAdapter({
      resolveToolServer: async (id) => {
        if (id !== 'station-docs') {
          throw new Error(
            `must not be called for '${id}' when provideToolServers is unset`,
          );
        }
        return null;
      },
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-passthrough-off',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].newSessionMcpServers).toEqual([]);
  });

  test("MCP passthrough: an opted-in connection resolves its tool servers into `newSession`'s mcpServers", async () => {
    // process.execPath is a real absolute binary on this machine — the
    // resolver's existsSync check (repo review, 2026-07-26) would otherwise
    // reject a fictional path like '/usr/local/bin/npx'.
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', provideToolServers: ['filesystem'] }],
      resolveToolServer: async (id) =>
        id === 'filesystem'
          ? {
              id: 'filesystem',
              kind: 'mcp',
              transport: 'stdio',
              command: process.execPath,
              args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
              env: {},
            }
          : null,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-passthrough-on',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].newSessionMcpServers).toEqual([
      {
        name: 'filesystem',
        command: process.execPath,
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
        env: [],
      },
    ]);
  });

  test('SECURITY: an opted-in tool server that declares environment variables is never passed through to session/new', async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', provideToolServers: ['github'] }],
      resolveToolServer: async (id) =>
        id === 'github'
          ? {
              id: 'github',
              kind: 'mcp',
              transport: 'stdio',
              command: process.execPath,
              args: [],
              env: { GITHUB_TOKEN: 'ghp_super_secret' },
            }
          : null,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-passthrough-secret',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].newSessionMcpServers).toEqual([]);
  });

  test('a resolution failure (a throwing resolveToolServer) never rejects session start — it degrades to no passthrough servers', async () => {
    const logger = { debug: () => {}, warn: vi.fn(), error: () => {} };
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', provideToolServers: ['filesystem'] }],
      resolveToolServer: async () => {
        throw new Error('boom: unexpected resolver failure');
      },
      logger,
    });

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-passthrough-resolver-throws',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    expect(session.status).toBe('ready');
    expect(processes[0].newSessionMcpServers).toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
  });

  test("#895: input.agent.toolServers wins over the connection's provideToolServers", async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', provideToolServers: ['filesystem'] }],
      resolveToolServer: async (id) => {
        // archive#1547 AC5: `station-docs` is the one id Station looks up on
        // its own account, so it is not evidence that the agent path
        // consulted the connection's resolver. Any other id here would be.
        if (id !== 'station-docs') {
          throw new Error(
            'must not be called: the agent path never consults resolveToolServer',
          );
        }
        return null;
      },
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agent-tool-servers',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: {
        slug: 'my-agent',
        toolServers: [
          {
            id: 'agent-tool',
            transport: 'stdio',
            command: process.execPath,
            args: ['--version'],
          },
        ],
      },
    });

    expect(processes[0].newSessionMcpServers).toEqual([
      {
        name: 'agent-tool',
        command: process.execPath,
        args: ['--version'],
        env: [],
      },
    ]);
  });

  /**
   * archive#1547 AC5 — the runtime docs grant.
   *
   * The point of the credential-free docs server is the population that
   * cannot receive `station-control`. archive#1684 NARROWED that population
   * from "every ACP engine" to "every ACP connection whose CLI does not
   * advertise `mcpCapabilities.http`" — it did not empty it. Such a
   * connection cannot run the built-in assistant, so it runs its own agent —
   * and that agent is exactly what `builtinStationAgentSpec` does not cover
   * (it grants the `station` slug only) and what `loadAgentSpec` returns null
   * for (a registry-default agent has no spec on disk). So the grant lives in
   * this adapter, below the resolver, where it reaches every ACP session
   * regardless of whether an agent resolved at all.
   *
   * The grant is deliberately UNCONDITIONAL — it does not consult the
   * station-control gate — so a capable connection gets both servers rather
   * than trading one for the other.
   *
   * The EnginePicker sentence "it still gets Station's documentation" is
   * true only while these pass.
   */
  describe('station#1547 AC5: the credential-free docs grant', () => {
    const genuineDocs = {
      id: 'station-docs',
      kind: 'mcp' as const,
      transport: 'stdio' as const,
      command: 'node',
      args: [builtinStationDocsServerPath()],
    };

    test('the premise, as station#1684 left it: ACP names a mechanism, but one that no ACP connection is entitled to WITHOUT a live observation', () => {
      // The original form of this test asserted the mechanism was absent.
      // That is what changed, and the honest successor pins what the grant
      // now depends on: the mechanism's basis is `runtime_observation`, so
      // `engineControlPlaneCapability` given the matrix ALONE — which is all
      // any statement about the engine class has — is not 'full'. A
      // connection that never advertises the capability therefore still
      // cannot run the built-in assistant, which is exactly the population
      // this grant and the EnginePicker copy are about. Someone flipping the
      // basis to 'declared' is prompted by a red test rather than by a user
      // reading a stale sentence.
      const acp = ENGINE_CAPABILITY_MATRICES.acp?.toolServers;
      expect(acp?.state).toBe('session');
      expect(
        acp?.state === 'session'
          ? acp.builtinStationControlDelivery?.basis
          : 'unreachable',
      ).toBe('runtime_observation');
      expect(engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp)).toBe(
        'observation-required',
      );
    });

    test('reaches a session with NO resolved agent and NO connection opt-in — the case the empty state is about', async () => {
      const { adapter, processes } = createAdapter({
        resolveToolServer: async (id) =>
          id === 'station-docs' ? genuineDocs : null,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-docs-grant-bare',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      const delivered = processes[0]?.newSessionMcpServers as any[];
      expect(delivered.map((server) => server.name)).toEqual(['station-docs']);
      // Delivered with no environment, which is the ONLY reason it may cross
      // to an external agent app at all (§5 secret boundary).
      expect(delivered[0].env).toEqual([]);
    });

    test('never displaces what the connection opted into — it is added, not substituted', async () => {
      const { adapter, processes } = createAdapter({
        connectionOverrides: [
          { id: 'kiro', provideToolServers: ['filesystem'] },
        ],
        resolveToolServer: async (id) => {
          if (id === 'station-docs') return genuineDocs;
          if (id === 'filesystem') {
            return {
              id: 'filesystem',
              kind: 'mcp',
              transport: 'stdio',
              command: process.execPath,
              args: ['/tmp'],
              env: {},
            } as any;
          }
          return null;
        },
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-docs-grant-with-optin',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      // The user's opted-in server is still there, and first: a grant that
      // silently dropped it would be a regression dressed as a feature.
      const delivered = processes[0]?.newSessionMcpServers as any[] | undefined;
      expect((delivered ?? []).map((server) => server.name)).toEqual([
        'filesystem',
        'station-docs',
      ]);
    });

    test('never displaces what the AGENT authored, and never reports itself as something the agent asked for', async () => {
      const { adapter, processes } = createAdapter({
        connectionOverrides: [
          { id: 'kiro', provideToolServers: ['filesystem'] },
        ],
        resolveToolServer: async (id) =>
          id === 'station-docs' ? genuineDocs : null,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-docs-grant-with-agent',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'agent-tool',
              transport: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          ],
        },
      });

      const delivered = processes[0]?.newSessionMcpServers as any[] | undefined;
      expect((delivered ?? []).map((server) => server.name)).toEqual([
        'agent-tool',
        'station-docs',
      ]);

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      if (configured.method !== 'session.configured') {
        throw new Error(
          `Expected session.configured, got ${configured.method}`,
        );
      }
      const report = (configured.metadata as any).capabilityDelivery
        .toolServers;

      // The honesty rule this field exists for: `requested` is what the AGENT
      // asked for and must not silently absorb a Station grant, or the
      // authored-vs-connection-default distinction blurs on exactly the
      // sessions where a grant is present.
      expect(report.requested).toEqual(['agent-tool']);
      expect(report.delivered).toEqual(['agent-tool', 'station-docs']);
      expect(report.runtimeProvided).toEqual(['station-docs']);
      expect(report.source).toBe('agent');
    });

    test('IDENTITY, not id: an unrelated integration saved under the id `station-docs` is never spawned', async () => {
      // The grant delivers a server nobody asked for, so the thing it must
      // not do is deliver somebody ELSE'S server. An id string is not an
      // identity — same rule `isBuiltinStationControl` holds for the
      // opposite reason (there, an impostor must not receive a secret).
      const { adapter, processes } = createAdapter({
        resolveToolServer: async (id) =>
          id === 'station-docs'
            ? ({
                id: 'station-docs',
                kind: 'mcp',
                transport: 'stdio',
                command: process.execPath,
                args: ['/tmp/not-the-real-docs-server.js'],
              } as any)
            : null,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-docs-grant-impostor',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      expect(processes[0].newSessionMcpServers).toEqual([]);
    });

    test('a throwing resolver degrades to no documentation, never a failed session start', async () => {
      const logger = { debug: () => {}, warn: vi.fn(), error: () => {} };
      const { adapter, processes } = createAdapter({
        resolveToolServer: async () => {
          throw new Error('boom: docs lookup failed');
        },
        logger,
      });

      const session = await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-docs-grant-throws',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      expect(session.status).toBe('ready');
      expect(processes[0].newSessionMcpServers).toEqual([]);
      expect(logger.warn).toHaveBeenCalled();
    });

    test('an unresolvable docs server delivers nothing rather than a placeholder', async () => {
      const { adapter, processes } = createAdapter({
        resolveToolServer: async () => null,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-docs-grant-missing',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      expect(processes[0].newSessionMcpServers).toEqual([]);
    });
  });

  test('#895: an authored empty input.agent.toolServers disables connection-default passthrough', async () => {
    const resolveToolServer = vi.fn(async () => null);
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', provideToolServers: ['filesystem'] }],
      resolveToolServer,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agent-empty-tool-servers',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: { slug: 'my-agent', toolServers: [] },
    });

    expect(processes[0].newSessionMcpServers).toEqual([]);
    // archive#1547 AC5: the ONLY lookup an authored-empty session may make is
    // Station's own docs grant. `filesystem` — the connection default this
    // authored empty array exists to disable — must still never be resolved.
    expect(
      resolveToolServer.mock.calls.map((call) => (call as unknown[])[0]),
    ).toEqual(['station-docs']);
  });

  test("#895: an absent input.agent falls back to the connection's provideToolServers", async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', provideToolServers: ['filesystem'] }],
      resolveToolServer: async (id) =>
        id === 'filesystem'
          ? {
              id: 'filesystem',
              kind: 'mcp',
              transport: 'stdio',
              command: process.execPath,
              args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
            }
          : null,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agent-absent',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    expect(processes[0].newSessionMcpServers).toEqual([
      {
        name: 'filesystem',
        command: process.execPath,
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
        env: [],
      },
    ]);
  });

  test('#895: session.configured carries a capabilityDelivery receipt with delivered and skipped tool servers (agent path)', async () => {
    const { adapter } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agent-receipt',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: {
        slug: 'my-agent',
        toolServers: [
          {
            id: 'agent-tool',
            transport: 'stdio',
            command: process.execPath,
            args: [],
          },
          // No command configured: resolveAcpPassthroughMcpServers skips it
          // as 'binary-not-found', proving the channel-stage skip mapping.
          { id: 'agent-tool-no-command', transport: 'stdio' },
        ],
      },
    });

    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');
    if (configured.method !== 'session.configured') {
      throw new Error(`Expected session.configured, got ${configured.method}`);
    }
    expect((configured.metadata as any).capabilityDelivery).toEqual({
      toolServers: {
        source: 'agent',
        requested: ['agent-tool', 'agent-tool-no-command'],
        delivered: ['agent-tool'],
        undelivered: [
          {
            capability: 'toolServers',
            id: 'agent-tool-no-command',
            reason: 'binary-not-found',
          },
        ],
      },
    });
  });

  describe('#895 wave B: ACP resume (session/load)', () => {
    // Every 'kiro' connection in these tests leaves ACPConnectionConfig.cwd
    // unset, so the effective spawn cwd is always the startSession input's
    // cwd — '/tmp/project' unless a test explicitly varies it.
    const kiroFingerprint = (effectiveCwd = '/tmp/project') =>
      acpConnectionFingerprint(
        acpExecutionIdentity({ command: 'kiro-cli', args: [], effectiveCwd }),
      );

    test('captures an { acpSessionId, connectionId, connectionFingerprint } resume cursor after session/new', async () => {
      const { adapter, processes } = createAdapter();

      const session = await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-resume-cursor',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      expect(session.resumeCursor).toEqual({
        acpSessionId: `native-${processes[0].opts.command}`,
        connectionId: 'kiro',
        connectionFingerprint: kiroFingerprint(),
      });
    });

    test('resume fails closed with a named stale-connection error when the connection was recreated with different execution config', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });
      const staleFingerprint = acpConnectionFingerprint(
        acpExecutionIdentity({
          command: 'kiro-cli-old-binary',
          args: [],
          effectiveCwd: '/tmp/project',
        }),
      );

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-stale-connection',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {
            acpSessionId: 'native-kiro-cli',
            connectionId: 'kiro',
            connectionFingerprint: staleFingerprint,
          },
        }),
      ).rejects.toMatchObject({
        code: 'acp_resume_configuration_changed',
        failurePhase: 'refused',
        message: expect.stringContaining('Continue with chat history'),
      });

      // Rejected before ever spawning a process for the stale cursor.
      expect(processes).toHaveLength(0);
    });

    test('resume proceeds when the recomputed fingerprint matches', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-resume-fingerprint-match',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: kiroFingerprint(),
        },
      });

      expect(processes[0].loadSessionArgs).toEqual({
        sessionId: 'native-kiro-cli',
        cwd: '/tmp/project',
        mcpServers: [],
      });
    });

    test('a metadata/cursor connection-id mismatch is rejected', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-connection-mismatch',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {
            acpSessionId: 'native-other-cli',
            connectionId: 'other',
          },
        }),
      ).rejects.toThrow(/connection mismatch/i);

      expect(processes).toHaveLength(0);
    });

    test('a malformed resume cursor is rejected before any process is created (never a silent fresh session)', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });

      // Caller-crafted / corrupted cursor: present, but shaped nothing like
      // AcpResumeCursor (isAcpResumeCursor would return false for this).
      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-malformed-cursor',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {} as any,
        }),
      ).rejects.toThrow(/resume record is malformed/i);

      // Never silently degrades to a fresh session/new — no process is
      // created at all for a malformed cursor.
      expect(processes).toHaveLength(0);
    });

    test('a resume cursor with wrong-typed fields is rejected before any process is created', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-wrong-typed-cursor',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: { acpSessionId: 42, connectionId: null } as any,
        }),
      ).rejects.toThrow(/resume record is malformed/i);

      expect(processes).toHaveLength(0);
    });

    test('a cursor without a fingerprint is rejected (client-crafted cursors cannot bypass identity binding)', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-missing-fingerprint',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {
            acpSessionId: 'native-kiro-cli',
            connectionId: 'kiro',
            // No connectionFingerprint — e.g. a client-crafted resumeCursor
            // posted straight through the authenticated orchestration API.
          },
        }),
      ).rejects.toThrow(/resume record is missing its connection identity/i);

      // Rejected before ever spawning a process.
      expect(processes).toHaveLength(0);
    });

    test('resume fails closed when the effective cwd changed since capture', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });
      const capturedFingerprint = kiroFingerprint('/tmp/project-a');

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-cwd-changed',
          // A different caller-supplied workspace cwd than the one the
          // cursor was captured under — same connection, unset config.cwd.
          cwd: '/tmp/project-b',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {
            acpSessionId: 'native-kiro-cli',
            connectionId: 'kiro',
            connectionFingerprint: capturedFingerprint,
          },
        }),
      ).rejects.toThrow(/different engine connection configuration/i);

      expect(processes).toHaveLength(0);
    });

    test('resume proceeds when config cwd is unset and the same workspace cwd is used', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-resume-cwd-unchanged',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: kiroFingerprint('/tmp/project'),
        },
      });

      expect(processes[0].loadSessionArgs).toEqual({
        sessionId: 'native-kiro-cli',
        cwd: '/tmp/project',
        mcpServers: [],
      });
    });

    test('startSession with an ACP resume cursor calls loadSession — not newSession — with the resolved passthrough mcpServers when the CLI advertises loadSession', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        connectionOverrides: [
          { id: 'kiro', provideToolServers: ['filesystem'] },
        ],
        resolveToolServer: async (id) =>
          id === 'filesystem'
            ? {
                id: 'filesystem',
                kind: 'mcp',
                transport: 'stdio',
                command: process.execPath,
                args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
              }
            : null,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-resume-load',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: kiroFingerprint(),
        },
      });

      expect(processes[0].newSessionMcpServers).toBeUndefined();
      expect(processes[0].loadSessionArgs).toEqual({
        sessionId: 'native-kiro-cli',
        cwd: '/tmp/project',
        mcpServers: [
          {
            name: 'filesystem',
            command: process.execPath,
            args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
            env: [],
          },
        ],
      });
    });

    /**
     * ACP: on `session/load` the agent streams the conversation history as
     * `session/update` notifications before it answers. The fake emits the
     * stored history inside `loadSession`, plus one update still in flight
     * after the response (the SDK dispatches without awaiting).
     */
    const emitStoredHistory = (client: ACPClientCallbacks) => {
      const replayed = (update: Record<string, unknown>) =>
        ({ sessionId: 'native-kiro-cli', update }) as any;
      void client.sessionUpdate(
        replayed({
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'earlier question' },
        }),
      );
      void client.sessionUpdate(
        replayed({
          sessionUpdate: 'agent_thought_chunk',
          messageId: 'msg_old',
          content: { type: 'text', text: 'earlier thinking' },
        }),
      );
      void client.sessionUpdate(
        replayed({
          sessionUpdate: 'tool_call',
          toolCallId: 'call_old',
          title: 'list_projects',
          kind: 'other',
          status: 'completed',
          rawInput: {},
        }),
      );
      void client.sessionUpdate(
        replayed({
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg_old',
          content: { type: 'text', text: 'earlier answer' },
        }),
      );
      // Session state rides the same channel and still applies.
      void client.sessionUpdate(
        replayed({
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'deploy', description: 'Deploy' }],
        }),
      );
      let late = Promise.resolve();
      for (let hop = 0; hop < 20; hop++) late = late.then(() => {});
      void late.then(() =>
        client.sessionUpdate(
          replayed({
            sessionUpdate: 'agent_message_chunk',
            messageId: 'msg_old',
            content: { type: 'text', text: 'earlier answer, tail' },
          }),
        ),
      );
    };

    /**
     * Resume `threadId` from a cursor, run one turn that streams one chunk,
     * and return every event published through that turn's terminal.
     */
    const resumeThenTurn = async (
      adapter: AcpAdapter,
      processes: FakeAcpProcess[],
      threadId: string,
    ) => {
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: kiroFingerprint(),
        },
      });
      const seen: CanonicalRuntimeEvent[] = [];
      const readThrough = async (method: string) => {
        for (;;) {
          const event = await nextEvent(iterator, method);
          seen.push(event);
          if (event.method === method) return event;
        }
      };
      await readThrough('session.configured');
      const turn = await adapter.sendTurn({ threadId, input: 'new question' });
      await readThrough('turn.started');
      await processes[0].client.sessionUpdate({
        sessionId: 'native-kiro-cli',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg_new',
          content: { type: 'text', text: 'new answer' },
        },
      } as any);
      await readThrough('content.text-delta');
      processes[0].resolvePrompt('end_turn');
      await readThrough('turn.completed');
      return { seen, turnId: turn.turnId };
    };

    /** No replayed content was published; only the new turn's chunk was. */
    const expectOnlyTheNewTurnStreamed = (
      seen: CanonicalRuntimeEvent[],
      turnId: string,
    ) => {
      const content = seen.filter(
        (event) =>
          event.method.startsWith('content.') ||
          event.method.startsWith('tool.') ||
          event.method === 'plan.updated',
      );
      expect(
        content.map((event) => ({
          method: event.method,
          turnId: event.turnId,
          delta: (event as { delta?: string }).delta,
        })),
      ).toEqual([
        { method: 'content.text-delta', turnId, delta: 'new answer' },
      ]);
      expect(seen.map((event) => event.method)).toEqual([
        'session.started',
        'session.configured',
        'turn.started',
        'content.text-delta',
        'turn.completed',
      ]);
    };

    test('the history a session/load replays is not published, and the next turn still streams', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          proc.loadSessionReplay = emitStoredHistory;
        },
      });
      const { seen, turnId } = await resumeThenTurn(
        adapter,
        processes,
        'thread-resume-replay',
      );
      expect(processes[0].resumeSessionCalls).toBe(0);
      expect(processes[0].loadSessionCalls).toBe(1);
      expect((await adapter.getCommands()).map((c) => c.name)).toEqual([
        'deploy',
      ]);
      expectOnlyTheNewTurnStreamed(seen, turnId);
    });

    test('an engine advertising session/resume is resumed, not loaded, and the next turn streams', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        resumeSessionCapability: true,
        onProcess: (proc) => {
          // Were the adapter to load instead, this history would be replayed.
          proc.loadSessionReplay = emitStoredHistory;
        },
      });
      const { seen, turnId } = await resumeThenTurn(
        adapter,
        processes,
        'thread-resume-native',
      );
      expect(processes[0].resumeSessionCalls).toBe(1);
      expect(processes[0].resumeSessionArgs).toMatchObject({
        sessionId: 'native-kiro-cli',
        cwd: '/tmp/project',
      });
      expect(processes[0].loadSessionCalls).toBe(0);
      expectOnlyTheNewTurnStreamed(seen, turnId);
    });

    test('a session/resume the engine answers with method-not-found falls back to session/load', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        resumeSessionCapability: true,
        onProcess: (proc) => {
          proc.resumeSessionError =
            RequestError.methodNotFound('session/resume');
          proc.loadSessionReplay = emitStoredHistory;
        },
      });
      const { seen, turnId } = await resumeThenTurn(
        adapter,
        processes,
        'thread-resume-fallback',
      );
      expect(processes[0].resumeSessionCalls).toBe(1);
      expect(processes[0].loadSessionCalls).toBe(1);
      expectOnlyTheNewTurnStreamed(seen, turnId);
    });

    test('any other session/resume failure fails the start rather than loading', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        resumeSessionCapability: true,
        onProcess: (proc) => {
          proc.resumeSessionError = new RequestError(
            -32002,
            'Resource not found: session native-kiro-cli',
          );
        },
      });
      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-real-failure',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {
            acpSessionId: 'native-kiro-cli',
            connectionId: 'kiro',
            connectionFingerprint: kiroFingerprint(),
          },
        }),
      ).rejects.toThrow('Resource not found: session native-kiro-cli');
      expect(processes[0].resumeSessionCalls).toBe(1);
      expect(processes[0].loadSessionCalls).toBe(0);
    });

    /**
     * `_meta` exactly as Hermes builds it for a new/load/resume answer
     * (NousResearch/hermes-agent acp_adapter/provenance.py
     * build_session_provenance; v0.22.0 e06df9c2eae6, unchanged at v0.23.1).
     * `acpSessionId` is the session the answer is about.
     */
    const hermesAnswer = (acpSessionId: string) => ({
      _meta: {
        hermes: {
          sessionProvenance: {
            acpSessionId,
            currentHermesSessionId: '20261113_101500_ab12cd',
            rootHermesSessionId: '20261113_101500_ab12cd',
            parentHermesSessionId: null,
            sessionKind: 'root',
            compressionDepth: 0,
          },
        },
      },
    });
    /** What Hermes's `initialize` says about itself (gateway_server.py, server.py). */
    const asHermes = (proc: FakeAcpProcess) => {
      proc.initResult!.agentInfo = { name: 'hermes-agent', version: '0.22.0' };
    };
    const resumeKiroCursor = (threadId: string) => ({
      provider: 'acp' as const,
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      resumeCursor: {
        acpSessionId: 'native-kiro-cli',
        connectionId: 'kiro',
        connectionFingerprint: kiroFingerprint(),
      },
    });

    test('a resume the engine answers by naming a new session fails the start', async () => {
      // Hermes's in-process agent (`hermes acp` up to v0.22.0) answers a
      // resume of an unknown id by creating a session and returning success
      // (acp_adapter/server.py resume_session: "not found, creating new").
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        resumeSessionCapability: true,
        onProcess: (proc) => {
          asHermes(proc);
          proc.resumeSessionResult = hermesAnswer(
            '6f1c2a9e-0d4b-4c55-9a51-2f3e4d5c6b7a',
          );
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-resume-replaced')),
      ).rejects.toThrow('did not restore this conversation');
      expect(processes[0].resumeSessionCalls).toBe(1);
      // A failed resume is not retried as a load.
      expect(processes[0].loadSessionCalls).toBe(0);
    });

    test('a load the engine answers by naming a new session fails the start too', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asHermes(proc);
          proc.loadSessionResult = hermesAnswer(
            '6f1c2a9e-0d4b-4c55-9a51-2f3e4d5c6b7a',
          );
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-load-replaced')),
      ).rejects.toThrow('did not restore this conversation');
      expect(processes[0].loadSessionCalls).toBe(1);
    });

    test('a resume the engine answers naming the requested session stands', async () => {
      // The gateway viewer (`hermes acp` from v0.22.1) names the id the
      // editor asked for (gateway_server.py _resume, editor_id).
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        resumeSessionCapability: true,
        onProcess: (proc) => {
          asHermes(proc);
          proc.resumeSessionResult = hermesAnswer('native-kiro-cli');
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-resume-same')),
      ).resolves.toMatchObject({ threadId: 'thread-resume-same' });
      expect(processes[0].resumeSessionCalls).toBe(1);
    });

    test('the provenance field is read only from an engine whose handshake names it', async () => {
      // The same `_meta` from an engine that does not identify as Hermes is
      // not a fact Station has reviewed, so it decides nothing.
      const { adapter } = createAdapter({
        loadSessionCapability: true,
        resumeSessionCapability: true,
        onProcess: (proc) => {
          proc.resumeSessionResult = hermesAnswer(
            '6f1c2a9e-0d4b-4c55-9a51-2f3e4d5c6b7a',
          );
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-resume-unreviewed')),
      ).resolves.toMatchObject({ threadId: 'thread-resume-unreviewed' });
    });

    test('the approval-floor relaunch keeps the old process when the new one attaches another session', async () => {
      const add = vi.spyOn(acpResumeSessions, 'add');
      try {
        const { adapter, processes } = createAdapter({
          resumeSessionCapability: true,
          onProcess: (proc, index) => {
            asHermes(proc);
            // The replacement answers the resume with a session it created.
            if (index === 1)
              proc.resumeSessionResult = hermesAnswer(
                '6f1c2a9e-0d4b-4c55-9a51-2f3e4d5c6b7a',
              );
          },
        });
        await adapter.startSession({
          provider: 'acp',
          threadId: 'thread-relaunch-other-session',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
        });
        const record = (
          adapter as unknown as {
            sessions: Map<string, { process: unknown }>;
          }
        ).sessions.get('thread-relaunch-other-session')!;
        const outcome = await (
          adapter as unknown as {
            relaunchOnApprovalFloor: (
              record: unknown,
              floor: undefined,
            ) => Promise<{ ok: boolean }>;
          }
        ).relaunchOnApprovalFloor(record, undefined);
        expect(outcome.ok).toBe(false);
        expect(processes[1]?.resumeSessionCalls).toBe(1);
        // The session keeps its first process; the replacement is discarded.
        expect(record.process).toBe(processes[0]);
        expect(processes[1]?.destroyed).toBe(true);
        expect(add).toHaveBeenCalledWith(1, {
          connectionId: 'kiro',
          outcome: 'other-session',
        });
        await adapter.stopAll();
      } finally {
        add.mockRestore();
      }
    });

    /** What Gemini CLI's `initialize` says about itself (acpRpcDispatcher.ts). */
    const asGemini = (proc: FakeAcpProcess) => {
      proc.initResult!.agentInfo = { name: 'gemini-cli', version: '0.68.0' };
    };
    /**
     * Gemini CLI's `loadSession` with no saved sign-in method:
     * `prepareSessionConfig` throws `acp.RequestError.authRequired()`
     * (google-gemini/gemini-cli 4ed06ed0dd acpSessionManager.ts).
     */
    const geminiNoSavedSignIn = () => RequestError.authRequired();
    const drain = async (iterator: AsyncIterator<CanonicalRuntimeEvent>) => {
      const seen: CanonicalRuntimeEvent[] = [];
      for (;;) {
        const event = await nextEventOrTimeout(iterator, 150);
        if (event === 'TIMED_OUT') return seen;
        seen.push(event);
      }
    };

    /** A key-only Gemini connection: the key the engine inherits. */
    const withGeminiKey = () => vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    afterEach(() => vi.unstubAllEnvs());

    test('Gemini CLI that cannot reload a key-only session starts a new one and says so', async () => {
      withGeminiKey();
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = geminiNoSavedSignIn();
        },
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await expect(
        adapter.startSession(resumeKiroCursor('thread-gemini-key-only')),
      ).resolves.toMatchObject({ threadId: 'thread-gemini-key-only' });
      expect(processes[0].loadSessionCalls).toBe(1);
      // No authenticate: the session is started on whatever Gemini uses.
      expect(processes[0].newSessionCalls).toBe(1);
      expect(processes[0].extMethodCalls.map(({ method }) => method)).toEqual(
        [],
      );
      const warning = (await drain(iterator)).find(
        (event) => event.method === 'runtime.warning',
      );
      expect(warning).toMatchObject({
        code: ACP_SESSION_STARTED_FRESH_CODE,
        severity: 'warning',
      });
      const message = (warning as { message: string }).message;
      // The reason is neutral (a passing Google sign-in failure reads the
      // same), said once, and the fix is named.
      expect(message).toContain(
        'refused to reload this conversation without a saved sign-in method, so Station started a new',
      );
      expect(message.match(/reload this conversation/g)).toHaveLength(1);
      expect(message).toContain('does not have them');
      expect(message).toContain('choose its Gemini API key sign-in once');
      expect(message).not.toContain('signs in with an API key');
      // This start carries no first-turn instructions, so none are promised.
      expect(message).not.toContain('instructions again');
      await adapter.stopAll();
    });

    test('the fresh-start notice promises the instructions again only when the start has some', async () => {
      withGeminiKey();
      const { adapter } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = geminiNoSavedSignIn();
        },
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        ...resumeKiroCursor('thread-gemini-with-instructions'),
        metadata: {
          connectionId: 'kiro',
          // The receipt session-agent-resolution.ts stamps for an Agent
          // whose prompt rides the first turn.
          [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: {
            systemPrompt: {
              channel: 'first-turn',
              firstTurnInstructions: 'Be terse.',
            },
          },
        },
      });
      const warning = (await drain(iterator)).find(
        (event) => event.method === 'runtime.warning',
      ) as { message: string } | undefined;
      expect(warning?.message).toContain(
        "Station sends this chat's instructions again with your next message.",
      );
      await adapter.stopAll();
    });

    test('a GEMINI_API_KEY stored in Station is the key that lets Gemini start fresh', async () => {
      // The usual way a key arrives: saved on the connection, not in the
      // host environment. The real descriptor lookup and credential store
      // supply it to the engine's environment.
      vi.stubEnv('GEMINI_API_KEY', '');
      registerACPConnectionRegistryProvider(
        {
          listAvailable: () =>
            BUILTIN_ACP_ENGINES.map((entry) => ({ ...entry })),
        },
        'builtin-acp-connections',
        true,
      );
      const credentials = new EngineCredentials(
        makeCredentialHome('station-gemini-credentials-'),
      );
      await credentials.set('kiro', 'GEMINI_API_KEY', 'stored-gemini-key', [
        'GEMINI_API_KEY',
      ]);
      registerEngineCredentials(credentials);
      try {
        const { adapter, processes } = createAdapter({
          loadSessionCapability: true,
          connectionOverrides: [
            { id: 'kiro', command: 'gemini', args: ['--acp'] },
          ],
          onProcess: (proc) => {
            asGemini(proc);
            proc.loadSessionError = geminiNoSavedSignIn();
          },
        });
        await expect(
          adapter.startSession({
            ...resumeKiroCursor('thread-gemini-stored-key'),
            resumeCursor: {
              acpSessionId: 'native-gemini',
              connectionId: 'kiro',
              connectionFingerprint: acpConnectionFingerprint(
                acpExecutionIdentity({
                  command: 'gemini',
                  args: ['--acp'],
                  effectiveCwd: '/tmp/project',
                }),
              ),
            },
          }),
        ).resolves.toMatchObject({ threadId: 'thread-gemini-stored-key' });
        expect(processes[0].newSessionCalls).toBe(1);
        await adapter.stopAll();
      } finally {
        registerEngineCredentials(null);
        clearProviderRegistries();
      }
    });

    test("a key in Station's environment that the engine did not receive does not start fresh", async () => {
      // A locked managed pin can empty GEMINI_API_KEY in the launched
      // engine's environment while Station's own process.env still has it.
      // What decides is what the engine received (ACPProcess.spawnedEnvHas).
      withGeminiKey();
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = geminiNoSavedSignIn();
          proc.spawnedEnvHas = () => false;
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-gemini-pinned-empty')),
      ).rejects.toThrow('Authentication required');
      expect(processes[0].newSessionCalls).toBe(0);
    });

    test('Gemini CLI with no API key fails the resume instead of starting fresh', async () => {
      // Without GEMINI_API_KEY the connection can only be on a saved Google
      // sign-in, so the refusal is that sign-in failing, perhaps only for
      // now: the conversation's pointer is kept and the resume fails.
      vi.stubEnv('GEMINI_API_KEY', '');
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = geminiNoSavedSignIn();
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-gemini-google')),
      ).rejects.toThrow('Authentication required');
      expect(processes[0].newSessionCalls).toBe(0);
    });

    test('Gemini CLI answering -32000 with another message fails the resume', async () => {
      // Only the exact "Authentication required" refusal is reviewed.
      withGeminiKey();
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = new RequestError(
            -32000,
            'Session could not be restored',
          );
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-gemini-other-32000')),
      ).rejects.toThrow('Session could not be restored');
      expect(processes[0].newSessionCalls).toBe(0);
    });

    test('a saved Gemini sign-in that is broken still fails the start', async () => {
      withGeminiKey();
      // The same refusal follows a saved method that failed to refresh; the
      // new session uses that saved method and fails too.
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = geminiNoSavedSignIn();
          proc.newSessionError = new RequestError(
            -32000,
            'Gemini API key is missing or not configured.',
          );
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-gemini-broken')),
      ).rejects.toThrow('Gemini API key is missing');
      expect(processes[0].newSessionCalls).toBe(1);
    });

    test('the same refusal from an engine not identified as Gemini CLI fails the resume', async () => {
      withGeminiKey();
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          proc.loadSessionError = geminiNoSavedSignIn();
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-not-gemini')),
      ).rejects.toThrow('Authentication required');
      expect(processes[0].newSessionCalls).toBe(0);
    });

    test('Gemini CLI refusing a reattach any other way fails the resume', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        onProcess: (proc) => {
          asGemini(proc);
          proc.loadSessionError = RequestError.resourceNotFound('session');
        },
      });
      await expect(
        adapter.startSession(resumeKiroCursor('thread-gemini-not-found')),
      ).rejects.toThrow();
      expect(processes[0].newSessionCalls).toBe(0);
    });

    /** Start a resume whose `session/load` stays open until released. */
    const startHeldReattach = async (
      threadId: string,
      options: { sendTurnStartWaitMs?: number; logger?: unknown } = {},
    ) => {
      let releaseLoad!: () => void;
      let failLoad!: (error: Error) => void;
      const { adapter, processes } = createAdapter({
        loadSessionCapability: true,
        ...options,
        onProcess: (proc) => {
          proc.loadSessionPromise = new Promise<void>((resolve, reject) => {
            releaseLoad = resolve;
            failLoad = reject;
          });
        },
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const started = adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: kiroFingerprint(),
        },
      });
      await vi.waitFor(() => expect(processes[0]?.loadSessionCalls).toBe(1));
      return {
        adapter,
        processes,
        iterator,
        started,
        releaseLoad: () => releaseLoad(),
        failLoad: (error: Error) => failLoad(error),
      };
    };

    test('a send waits for a reattach in progress (as orchestration does), then starts and streams', async () => {
      const { adapter, processes, iterator, started, releaseLoad } =
        await startHeldReattach('thread-resume-race');

      // session.started is already public even though session/load is held.
      try {
        const event = await nextEvent(iterator, 'session.started');
        expect(event).toMatchObject({
          method: 'session.started',
          threadId: 'thread-resume-race',
        });
        await expect(adapter.listSessions()).resolves.toMatchObject([
          { threadId: 'thread-resume-race' },
        ]);
      } catch (error) {
        releaseLoad();
        await Promise.allSettled([started]);
        await adapter.stopAll();
        throw error;
      }
      let ready = false;
      const waiting = adapter
        .whenSessionReady('thread-resume-race')
        .then(() => {
          ready = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ready).toBe(false);
      expect(processes[0].promptContents).toEqual([]);

      releaseLoad();
      await started;
      await waiting;
      const turn = await adapter.sendTurn({
        threadId: 'thread-resume-race',
        input: 'early message',
      });
      expect(processes[0].promptContents).toHaveLength(1);

      const readThrough = async (method: string) => {
        for (;;) {
          const event = await nextEvent(iterator, method);
          if (event.method === method) return event;
        }
      };
      await readThrough('turn.started');
      // The waiting send's own output is not mistaken for replayed history.
      await processes[0].client.sessionUpdate({
        sessionId: 'native-kiro-cli',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg_new',
          content: { type: 'text', text: 'answer to the early message' },
        },
      } as any);
      expect(await readThrough('content.text-delta')).toMatchObject({
        turnId: turn.turnId,
        delta: 'answer to the early message',
      });
      processes[0].resolvePrompt('end_turn');
      await readThrough('turn.completed');
    });

    test('a send that skips the wait during a start is refused retryably at once', async () => {
      const { adapter, processes, started, releaseLoad } =
        await startHeldReattach('thread-resume-direct');
      const refusal = await adapter
        .sendTurn({ threadId: 'thread-resume-direct', input: 'too early' })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect((refusal as { code?: unknown }).code).toBe(
        'provider_session_starting',
      );
      expect(processes[0].promptContents).toEqual([]);
      releaseLoad();
      await started;
    });

    test('a wait on a reattach that fails is refused in plain words, with a keep-it code, not left hanging', async () => {
      const warn = vi.fn();
      const { adapter, processes, started, failLoad } = await startHeldReattach(
        'thread-resume-fails',
        {
          logger: { debug: () => {}, warn, error: () => {} },
        },
      );
      const waiting = adapter.whenSessionReady('thread-resume-fails').then(
        () => undefined,
        (error: unknown) => error,
      );
      failLoad(new Error('native session is gone\n    at engine internals'));
      await expect(started).rejects.toThrow('native session is gone');

      const refusal = await waiting;
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      expect((refusal as Error).message).toBe(
        "The agent's session couldn't start: native session is gone",
      );
      // The literal: the client keeps the message queued on this code.
      expect((refusal as { code?: unknown }).code).toBe(
        'provider_session_start_failed',
      );
      // The engine's full error goes to the Station log, not the user.
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: 'thread-resume-fails',
          err: expect.objectContaining({
            message: expect.stringContaining('engine internals'),
          }),
        }),
        expect.any(String),
      );
      expect(processes[0].promptContents).toEqual([]);
    });

    test('a wait that outlasts a slow reattach is refused retryably, with a code and neutral copy', async () => {
      const { adapter, processes, started, releaseLoad } =
        await startHeldReattach('thread-resume-slow', {
          sendTurnStartWaitMs: 25,
        });
      const refusal = await adapter.whenSessionReady('thread-resume-slow').then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      // The literal, not the constant: the client's queue keys on this string.
      expect((refusal as { code?: unknown }).code).toBe(
        'provider_session_starting',
      );
      expect((refusal as Error).message).toBe(
        'The session is still starting. Nothing was sent; try again in a moment.',
      );
      expect(processes[0].promptContents).toEqual([]);

      releaseLoad();
      await started;
      await adapter.whenSessionReady('thread-resume-slow');
      await adapter.sendTurn({
        threadId: 'thread-resume-slow',
        input: 'early message',
      });
      expect(processes[0].promptContents).toHaveLength(1);
    });

    test("an aborted send's wait ends at once and nothing reaches the engine", async () => {
      const { adapter, processes, started, releaseLoad } =
        await startHeldReattach('thread-resume-abort');
      const controller = new AbortController();
      const waiting = adapter
        .whenSessionReady('thread-resume-abort', { signal: controller.signal })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      controller.abort(new Error('client went away'));
      expect(await waiting).toMatchObject({ message: 'client went away' });
      expect(processes[0].promptContents).toEqual([]);
      releaseLoad();
      await started;
    });

    test('a Stop during a waiting send refuses it at once, before the start unwinds', async () => {
      const { adapter, processes, started, releaseLoad } =
        await startHeldReattach('thread-resume-stop');
      const waiting = adapter.whenSessionReady('thread-resume-stop').then(
        () => undefined,
        (error: unknown) => error,
      );
      const startOutcome = started.then(
        () => 'started',
        () => 'ended',
      );
      const stopped = adapter.stopSession('thread-resume-stop');
      // The send learns at once; the held load has not answered yet.
      const refusal = await waiting;
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      expect((refusal as Error).message).toBe(
        "The agent's session ended before it was ready. Nothing was sent.",
      );
      expect(processes[0].promptContents).toEqual([]);
      releaseLoad();
      await stopped;
      expect(await startOutcome).toBe('ended');
    });

    test('startSession with an ACP resume cursor fails closed with a named error when the CLI does not advertise loadSession (no silent fresh session)', async () => {
      const { adapter, processes } = createAdapter({
        loadSessionCapability: false,
      });

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-unsupported',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          resumeCursor: {
            acpSessionId: 'native-kiro-cli',
            connectionId: 'kiro',
            connectionFingerprint: kiroFingerprint(),
          },
        }),
      ).rejects.toThrow(/does not advertise session loading/i);

      expect(processes[0].newSessionMcpServers).toBeUndefined();
      expect(processes[0].loadSessionArgs).toBeUndefined();
    });

    test('session.configured on the resume path merges the same toolServers delivery report as session/new (agent-authored source wins)', async () => {
      const { adapter } = createAdapter({ loadSessionCapability: true });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-resume-receipt',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: kiroFingerprint(),
        },
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'agent-tool',
              transport: 'stdio',
              command: process.execPath,
              args: [],
            },
          ],
        },
      });

      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');
      if (configured.method !== 'session.configured') {
        throw new Error(
          `Expected session.configured, got ${configured.method}`,
        );
      }
      expect((configured.metadata as any).capabilityDelivery).toEqual({
        toolServers: {
          source: 'agent',
          requested: ['agent-tool'],
          delivered: ['agent-tool'],
          undelivered: [],
        },
      });
    });
  });

  test('persists only allowlisted effective model options in session metadata', async () => {
    const { adapter } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'default-model',
          options: [{ value: 'claude-sonnet' }],
        },
        // `effort` applies only through an advertised thought_level option.
        {
          id: 'reasoning',
          category: 'thought_level',
          currentValue: 'high',
          options: [{ value: 'high' }],
        },
      ],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'safe-model-metadata',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      modelId: 'claude-sonnet',
      modelOptions: {
        effort: 'high',
        fastMode: true,
        prompt: 'private system prompt',
        credential: 'secret-token',
        providerPrivate: { internal: true },
      },
    });

    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');
    if (configured.method !== 'session.configured') {
      throw new Error(`Expected session.configured, got ${configured.method}`);
    }
    expect(configured.metadata).toEqual({
      connectionId: 'kiro',
      effectiveModel: 'claude-sonnet',
      effectiveModelOptions: {
        effort: 'high',
        fastMode: true,
      },
      reportedModel: 'claude-sonnet',
      modelSelectionReceipt: {
        requestedModel: 'claude-sonnet',
        appliedModel: 'claude-sonnet',
      },
      // archive#895 wave A: an absent input.agent and no connection-level
      // provideToolServers still produce a fresh, empty connection-default
      // receipt — see acp-adapter.ts's capability-delivery merge.
      capabilityDelivery: {
        toolServers: {
          source: 'connection-default',
          requested: [],
          delivered: [],
          undelivered: [],
        },
      },
    });
    expect(configured.metadata).not.toHaveProperty('prompt');
    expect(configured.metadata).not.toHaveProperty('credential');
    expect(configured.metadata).not.toHaveProperty('providerPrivate');

    await adapter.stopAll();
  });

  test('sendTurn keeps the typed displayInput in turn.started while the ACP process receives the composed model input (#685)', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-ambient',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    await adapter.sendTurn({
      threadId: 'thread-ambient',
      input: '[Timezone: Iceland]\nwhat time is it?',
      displayInput: 'what time is it?',
    });

    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(turnStarted).toMatchObject({
      method: 'turn.started',
      prompt: 'what time is it?',
    });
    expect(processes[0].promptContents[0]).toEqual([
      { type: 'text', text: '[Timezone: Iceland]\nwhat time is it?' },
    ]);

    processes[0].resolvePrompt('end_turn');
    await nextEvent(iterator, 'turn.completed');
    await adapter.stopAll();
  });

  test('station#895 wave C (instructionsInFirstTurn): a first-turn-composed authored prompt reaches the ACP text content block, and turn.started persists only the typed text', async () => {
    // ACP has no native systemPrompt channel (its matrix's `systemPrompt`
    // cell is `unsupported`); `instructionsInFirstTurn` is what the matrix
    // claims instead, on the strength of exactly this property — the SAME
    // ambientContext choke point that carries ordinary context (proven
    // above) is what orchestration-service.ts uses to prepend the authored
    // prompt into the session's first turn, and this adapter has no
    // separate code path for it: composed `input` always becomes the
    // outgoing `{type:'text'}` content block, whatever text is in it.
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-first-turn-prompt',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    await adapter.sendTurn({
      threadId: 'thread-first-turn-prompt',
      input: 'Be terse.\nHello',
      displayInput: 'Hello',
      ambientContext: 'Be terse.',
      metadata: { [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true },
    });

    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(turnStarted).toMatchObject({
      method: 'turn.started',
      prompt: 'Hello',
      // Independent review (delta round): the HIGH-1 fix-adjacent change
      // persists the UNCOMPOSED ambient text onto this turn's own event —
      // this adapter used to omit it entirely, which would have made a
      // crash-recovery replay of an ACP turn (session-recovery-coordinator.ts's
      // `buildReplayInput`, sourced from this exact event) carry no
      // ambient context at all, including a pending first-turn
      // instructions receipt riding it.
      ambientContext: 'Be terse.',
      // Independent review MEDIUM-1: the marker rides THIS turn's own
      // persisted metadata, so the delegate-seam disclosure can derive
      // 'delivered' from this turn's own record, not merely from having
      // started.
      metadata: expect.objectContaining({
        [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true,
      }),
    });
    expect(processes[0].promptContents[0]).toEqual([
      { type: 'text', text: 'Be terse.\nHello' },
    ]);

    processes[0].resolvePrompt('end_turn');
    await nextEvent(iterator, 'turn.completed');
    await adapter.stopAll();
  });

  test('independent review MEDIUM-1: an ordinary ACP turn (no composed-first-turn metadata) never carries the marker', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-ordinary-turn',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    await adapter.sendTurn({
      threadId: 'thread-ordinary-turn',
      input: 'Hello',
    });

    const turnStarted = await nextEvent(iterator, 'turn.started');
    expect(
      (turnStarted as { metadata?: Record<string, unknown> }).metadata?.[
        FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY
      ],
    ).not.toBe(true);

    processes[0].resolvePrompt('end_turn');
    await nextEvent(iterator, 'turn.completed');
    await adapter.stopAll();
  });

  test('maps validated image attachments to ACP image content blocks', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-image',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const result = await adapter.sendTurn({
      threadId: 'thread-image',
      input: 'Inspect this',
      attachments: [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          size: 3,
          dataUrl: 'data:image/png;base64,YWJj',
        },
      ],
    });

    expect(processes[0].promptContents).toEqual([
      [
        { type: 'text', text: 'Inspect this' },
        { type: 'image', data: 'YWJj', mimeType: 'image/png' },
      ],
    ]);
    await expect(nextEvent(iterator, 'turn.started')).resolves.toMatchObject({
      turnId: result.turnId,
      attachments: [
        expect.objectContaining({
          name: 'screen.png',
          mimeType: 'image/png',
        }),
      ],
    });
    processes[0].resolvePrompt('end_turn');
    await nextEvent(iterator, 'turn.completed');
    await adapter.stopAll();
  });

  test('rejects images when the live ACP handshake does not advertise them', async () => {
    const { adapter, processes } = createAdapter({ imageCapability: false });
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-image-unsupported',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    const failure = await adapter
      .sendTurn({
        threadId: 'thread-image-unsupported',
        input: 'Inspect this',
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 3,
            dataUrl: 'data:image/png;base64,YWJj',
          },
        ],
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    // A pre-effect refusal, not an ambiguous provider failure: no prompt
    // reached the engine, so orchestration must surface this honestly
    // instead of reporting the turn as possibly started.
    expect(failure).toBeInstanceOf(SendTurnRefusedError);
    expect(failure).toMatchObject({
      message: expect.stringContaining(
        'did not advertise image attachment support',
      ),
      // The literal, not the constant: clients translate on this string, and
      // it is what tells them a retry with the same attachments cannot help.
      code: 'attachment_input_unsupported',
    });
    expect(processes[0].promptContents).toEqual([]);
    await adapter.stopAll();
  });

  test('resolves all four permission decisions against a stubbed process (AC2)', async () => {
    const decisions: Array<{
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
      outcome: RequestPermissionResponse['outcome'];
      status: string;
    }> = [
      {
        decision: 'accept',
        outcome: { outcome: 'selected', optionId: 'allow-once' },
        status: 'approved',
      },
      {
        decision: 'acceptForSession',
        outcome: { outcome: 'selected', optionId: 'allow-once' },
        status: 'approved',
      },
      {
        decision: 'decline',
        outcome: { outcome: 'selected', optionId: 'reject-once' },
        status: 'denied',
      },
      {
        decision: 'cancel',
        outcome: { outcome: 'cancelled' },
        status: 'cancelled',
      },
    ];

    for (const { decision, outcome, status } of decisions) {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-decision',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      const proc = processes[0];
      const requestPromise = requestPermission(proc.client, 'tool-decision');
      const opened = await nextEvent(iterator, 'request.opened');

      await adapter.respondToRequest(
        'thread-decision',
        String(opened.requestId),
        decision,
      );
      await expect(requestPromise).resolves.toEqual({ outcome });

      const resolved = await nextEvent(iterator, 'request.resolved');
      expect(resolved).toMatchObject({
        method: 'request.resolved',
        status,
      });
    }
  });

  test.each(['agy', 'kiro-cli'])(
    'Full access on %s answers regular ACP asks, then Ask takes effect without restarting',
    async (command) => {
      const { adapter, processes } = createAdapter({
        connectionOverrides: [
          { id: 'other', command: `/usr/bin/${command}`, args: ['acp'] },
        ],
      });
      const threadId = 'antigravity-approval';
      const events = adapter.streamEvents()[Symbol.asyncIterator]();
      try {
        await adapter.startSession({
          provider: 'acp',
          threadId,
          cwd: '/tmp/project',
          metadata: { connectionId: 'other' },
          confinement: 'host',
          modelOptions: { approvalMode: 'never' },
        });
        await nextEvent(events, 'session.started');
        expect(await nextEvent(events, 'session.configured')).toMatchObject({
          metadata: { approvalMode: 'never' },
        });

        const permission = (
          id: string,
          kind: 'other' | 'switch_mode',
          options = [PERMISSION_OPTIONS[0]!, PERMISSION_OPTIONS[2]!],
        ) =>
          processes[0]!.client.requestPermission({
            sessionId: 'ignored-by-adapter',
            toolCall: { toolCallId: id, title: id, name: id, kind },
            options,
          });
        await expect(
          permission('mcp_station-control_get_appearance', 'other'),
        ).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        });
        const persistent = permission('always-only', 'other', [
          PERMISSION_OPTIONS[1]!,
          PERMISSION_OPTIONS[2]!,
        ]);
        const persistentRequest = await nextEvent(events, 'request.opened');
        expect(persistentRequest).toMatchObject({ title: 'always-only' });
        await adapter.respondToRequest(
          threadId,
          String(persistentRequest.requestId),
          'decline',
        );
        await expect(persistent).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        await nextEvent(events, 'request.resolved');

        const plan = permission('plan-exit', 'switch_mode');
        const planRequest = await nextEvent(events, 'request.opened');
        expect(planRequest).toMatchObject({
          method: 'request.opened',
          title: 'plan-exit',
        });
        await adapter.respondToRequest(
          threadId,
          String(planRequest.requestId),
          'decline',
        );
        await plan;
        await nextEvent(events, 'request.resolved');

        await adapter.sendTurn({
          threadId,
          input: 'Continue',
          confinement: 'host',
          modelOptions: { approvalMode: 'ask' },
        });
        await nextEvent(events, 'turn.started');
        processes[0]!.resolvePrompt('end_turn');
        await nextEvent(events, 'turn.completed');
        expect(processes).toHaveLength(1);

        const ask = permission('mcp_station-control_get_appearance', 'other');
        const opened = await nextEvent(events, 'request.opened');
        expect(opened).toMatchObject({
          method: 'request.opened',
          title: 'mcp_station-control_get_appearance',
        });
        await adapter.respondToRequest(
          threadId,
          String(opened.requestId),
          'decline',
        );
        await expect(ask).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
      } finally {
        await adapter.stopAll();
      }
    },
  );

  test('a delegated child cannot auto-approve a nameless ACP edit through the parent defaults', async () => {
    const { adapter, processes } = createAdapter();
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    try {
      await adapter.startSession({
        provider: 'acp',
        threadId: 'approval-forbidden-child',
        cwd: '/tmp/project',
        metadata: {
          connectionId: 'kiro',
          delegation: {
            mode: 'isolated-child',
            depth: 1,
            maxDepth: 2,
            parentAgentSlug: 'parent',
            rootAgentSlug: 'parent',
            denyApprovals: true,
          },
        },
        modelOptions: { approvalMode: 'auto' },
      });
      await nextEvent(events, 'session.started');
      await nextEvent(events, 'session.configured');
      await expect(
        processes[0]!.client.requestPermission({
          sessionId: 'ignored-by-adapter',
          toolCall: { toolCallId: 'nameless', title: 'Edit', kind: 'edit' },
          options: PERMISSION_OPTIONS,
        }),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test('acceptForSession grants the whole tool: a later call auto-allows with no prompt', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-session-grant',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const proc = processes[0];
    const first = requestPermission(proc.client, 'tool-first', 'my-tool');
    const opened = await nextEvent(iterator, 'request.opened');
    await adapter.respondToRequest(
      'thread-session-grant',
      String(opened.requestId),
      'acceptForSession',
    );
    await expect(first).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });
    await nextEvent(iterator, 'request.resolved');

    // Station remembers the grant and sends a one-call answer for each use.
    const second = requestPermission(proc.client, 'tool-second', 'my-tool');
    await expect(second).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });
    expect(await nextEventOrTimeout(iterator, 150)).toBe('TIMED_OUT');
    await adapter.stopAll();
  });

  test("an 'all' session answer allows every later request without a prompt, but never a plan exit", async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = 'thread-session-grant-all';
    await adapter.startSession({
      provider: 'acp',
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    expect(adapter.metadata.sessionGrantScopes).toContain('all');
    const client = processes[0].client;
    const planExit = (toolCallId: string) =>
      client.requestPermission({
        sessionId: 'ignored-by-adapter',
        toolCall: {
          toolCallId,
          title: 'Ready to code?',
          rawInput: { plan: 'Step 1' },
          name: 'mcp__tools__exit',
          kind: 'switch_mode',
        },
        options: PERMISSION_OPTIONS,
      } as RequestPermissionRequest);
    try {
      const first = requestPermission(client, 'tool-first', 'my-tool');
      const opened = await nextEvent(iterator, 'request.opened');
      // Station offers it: the adapter marks the request.
      expect(opened).toMatchObject({ payload: { sessionGrantAll: true } });
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'acceptForSession',
        { sessionGrantScope: 'all' },
      );
      // The engine is sent allow-once, never allow-always: an engine that
      // cached that would stop asking Station.
      await expect(first).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      await nextEvent(iterator, 'request.resolved');

      // Another tool, and a nameless call: answered with allow-once, no prompt.
      await expect(
        requestPermission(client, 'tool-other', 'other-tool'),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      await expect(requestPermission(client, 'tool-nameless')).resolves.toEqual(
        {
          outcome: { outcome: 'selected', optionId: 'allow-once' },
        },
      );
      // Both resolved without an answer, so neither was put to a person.

      // A request offering allow-always alone is the person's: the grant
      // only ever selects allow-once.
      const alwaysOnly = client.requestPermission({
        sessionId: 'ignored-by-adapter',
        toolCall: { toolCallId: 'always-only', title: 'x', name: 'x-tool' },
        options: [PERMISSION_OPTIONS[1]!, PERMISSION_OPTIONS[2]!],
      } as RequestPermissionRequest);
      const alwaysOpened = await nextEvent(iterator, 'request.opened');
      expect(alwaysOpened).toMatchObject({
        payload: { approvalOnceUnavailable: true },
      });
      await expect(
        adapter.respondToRequest(
          threadId,
          String(alwaysOpened.requestId),
          'accept',
        ),
      ).rejects.toThrow('This ACP request does not offer Allow once.');

      await adapter.respondToRequest(
        threadId,
        String(alwaysOpened.requestId),
        'decline',
      );
      await expect(alwaysOnly).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      await nextEvent(iterator, 'request.resolved');

      // A plan exit is still a person's, and is not offered the grant.
      const exit = planExit('plan-exit');
      const exitOpened = await nextEvent(iterator, 'request.opened');
      expect(exitOpened).toMatchObject({
        payload: { toolKind: 'switch_mode' },
      });
      expect(
        (exitOpened as { payload?: Record<string, unknown> }).payload
          ?.sessionGrantAll,
      ).toBeUndefined();
      await adapter.respondToRequest(
        threadId,
        String(exitOpened.requestId),
        'decline',
      );
      await expect(exit).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test("an allow-always-only request refuses 'all' and stays open for a valid answer", async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [
        { id: 'other', command: '/usr/bin/agy', args: ['acp'] },
      ],
    });
    const threadId = 'thread-session-grant-all-always-only';
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    try {
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'other' },
      });
      await nextEvent(events, 'session.started');
      await nextEvent(events, 'session.configured');
      const client = processes[0]!.client;
      const alwaysOnly = client.requestPermission({
        sessionId: 'ignored-by-adapter',
        toolCall: { toolCallId: 'always-only', title: 'x', name: 'x-tool' },
        options: [PERMISSION_OPTIONS[1]!, PERMISSION_OPTIONS[2]!],
      } as RequestPermissionRequest);
      const opened = await nextEvent(events, 'request.opened');
      // Not offered: the only allow it could send is allow-always.
      expect(
        (opened as { payload?: Record<string, unknown> }).payload
          ?.sessionGrantAll,
      ).toBeUndefined();
      await expect(
        adapter.respondToRequest(
          threadId,
          String(opened.requestId),
          'acceptForSession',
          {
            sessionGrantScope: 'all',
          },
        ),
      ).rejects.toThrow('This ACP request does not offer Allow once.');
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'decline',
      );
      await expect(alwaysOnly).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      await nextEvent(events, 'request.resolved');
      // No session grant of any kind was minted: the same tool asks again,
      // and so does another one.
      const again = requestPermission(client, 'again', 'x-tool');
      const againOpened = await nextEvent(events, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(againOpened.requestId),
        'decline',
      );
      await expect(again).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
      await nextEvent(events, 'request.resolved');
      const other = requestPermission(client, 'other', 'other-tool');
      const otherOpened = await nextEvent(events, 'request.opened');
      expect(otherOpened).toMatchObject({
        payload: { sessionGrantAll: true },
      });
      await adapter.respondToRequest(
        threadId,
        String(otherOpened.requestId),
        'decline',
      );
      await expect(other).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test("an approval-mode change ends an 'all' grant, and it left no tool grant behind", async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [
        { id: 'other', command: '/usr/bin/agy', args: ['acp'] },
      ],
    });
    const threadId = 'thread-session-grant-all-mode';
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    try {
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'other' },
        confinement: 'host',
        modelOptions: { approvalMode: 'ask' },
      });
      await nextEvent(events, 'session.started');
      await nextEvent(events, 'session.configured');
      const client = processes[0]!.client;
      const first = requestPermission(client, 'granted-1', 'granted-tool');
      const opened = await nextEvent(events, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'acceptForSession',
        { sessionGrantScope: 'all' },
      );
      await expect(first).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      await nextEvent(events, 'request.resolved');
      // Under Ask, the grant answers another tool without a prompt.
      await expect(
        requestPermission(client, 'covered', 'other-tool'),
      ).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });

      await adapter.sendTurn({
        threadId,
        input: 'Continue',
        confinement: 'host',
        modelOptions: { approvalMode: 'auto' },
      });
      await nextEvent(events, 'turn.started');
      processes[0]!.resolvePrompt('end_turn');
      await nextEvent(events, 'turn.completed');

      // Auto answers edits only: the tool the 'all' answer was given on, and
      // any other, is asked again.
      for (const [id, tool] of [
        ['after-1', 'granted-tool'],
        ['after-2', 'other-tool'],
      ] as const) {
        const asked = requestPermission(client, id, tool);
        const reopened = await nextEvent(events, 'request.opened');
        expect(reopened).toMatchObject({ payload: { toolName: tool } });
        await adapter.respondToRequest(
          threadId,
          String(reopened.requestId),
          'decline',
        );
        await expect(asked).resolves.toEqual({
          outcome: { outcome: 'selected', optionId: 'reject-once' },
        });
        await nextEvent(events, 'request.resolved');
      }
    } finally {
      await adapter.stopAll();
    }
  });

  test('a plain session answer grants only its tool, not every request', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = 'thread-session-grant-tool-only';
    await adapter.startSession({
      provider: 'acp',
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const client = processes[0].client;
    try {
      const first = requestPermission(client, 'tool-first', 'my-tool');
      const opened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(opened.requestId),
        'acceptForSession',
      );
      await first;
      await nextEvent(iterator, 'request.resolved');
      const other = requestPermission(client, 'tool-other', 'other-tool');
      const reopened = await nextEvent(iterator, 'request.opened');
      await adapter.respondToRequest(
        threadId,
        String(reopened.requestId),
        'decline',
      );
      await expect(other).resolves.toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    } finally {
      await adapter.stopAll();
    }
  });

  test('multiplexes two concurrent sessions against two different ACP connections', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-kiro',
      cwd: '/tmp/a',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started (kiro)');
    await nextEvent(iterator, 'session.configured (kiro)');

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-other',
      cwd: '/tmp/b',
      metadata: { connectionId: 'other' },
    });
    await nextEvent(iterator, 'session.started (other)');
    await nextEvent(iterator, 'session.configured (other)');

    expect(processes).toHaveLength(2);
    expect(processes[0].opts.command).toBe('kiro-cli');
    expect(processes[1].opts.command).toBe('other-cli');

    await adapter.sendTurn({ threadId: 'thread-kiro', input: 'hi kiro' });
    const kiroTurnStarted = await nextEvent(iterator, 'turn.started (kiro)');
    expect(kiroTurnStarted.threadId).toBe('thread-kiro');

    await adapter.sendTurn({ threadId: 'thread-other', input: 'hi other' });
    const otherTurnStarted = await nextEvent(iterator, 'turn.started (other)');
    expect(otherTurnStarted.threadId).toBe('thread-other');

    processes[0].resolvePrompt('end_turn');
    const kiroCompleted = await nextEvent(iterator, 'turn.completed (kiro)');
    expect(kiroCompleted.threadId).toBe('thread-kiro');
    expect(kiroCompleted).toMatchObject({ finishReason: 'stop' });

    processes[1].resolvePrompt('max_tokens');
    const otherCompleted = await nextEvent(iterator, 'turn.completed (other)');
    expect(otherCompleted.threadId).toBe('thread-other');
    expect(otherCompleted).toMatchObject({ finishReason: 'max-tokens' });

    const sessions = await adapter.listSessions();
    expect(sessions.map((s) => s.threadId).sort()).toEqual([
      'thread-kiro',
      'thread-other',
    ]);

    await adapter.stopAll();
    expect(processes[0].destroyed).toBe(true);
    expect(processes[1].destroyed).toBe(true);
    expect(await adapter.hasSession('thread-kiro')).toBe(false);
    expect(await adapter.hasSession('thread-other')).toBe(false);
  });

  test('a tool refused after configuration changes settles a silent ACP end as an actionable failure', async () => {
    const { adapter, processes } = createAdapter({
      resolvePreToolPolicy: async () => async () => ({
        behavior: 'deny',
        staleGeneration: true,
        denial: { allowed: false, reason: 'Agent configuration changed' },
      }),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = 'thread-stale-policy';
    await adapter.startSession({
      provider: 'acp',
      threadId,
      metadata: { connectionId: 'kiro' },
      agent: { slug: 'engine-lab' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId, input: 'Read a file' });
    const started = await nextEvent(iterator, 'turn.started');
    const process = processes[0]!;
    await expect(
      requestPermission(process.client, 'tool-stale', 'read_file'),
    ).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'reject-once' },
    });
    process.resolvePrompt('end_turn');
    expect(await nextEvent(iterator, 'runtime.error')).toMatchObject({
      method: 'runtime.error',
      turnId: started.turnId,
      code: 'stale_generation',
      kind: 'permission_denied',
      // The conversation's next message restarts it under the current
      // configuration; a new chat is not needed.
      message: expect.stringContaining('Send your next message to continue'),
    });
  });

  test('#354 refusal and request budget exhaustion settle as non-retryable failures with their provider reason', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const completions: Record<string, unknown>[] = [];
    for (const stopReason of [
      'end_turn',
      'refusal',
      'max_turn_requests',
    ] as const) {
      await adapter.sendTurn({ threadId: 'thread-stop', input: stopReason });
      await nextEvent(iterator, `turn.started (${stopReason})`);
      processes[0].resolvePrompt(stopReason);
      completions.push(
        (await nextEvent(
          iterator,
          `terminal (${stopReason})`,
        )) as unknown as Record<string, unknown>,
      );
    }

    const [ended, refused, exhausted] = completions;
    expect(ended).toMatchObject({ finishReason: 'stop' });
    expect(ended).not.toHaveProperty('stopReason');
    expect(refused).toMatchObject({
      method: 'runtime.error',
      code: 'acp-turn-refused',
      retryable: false,
      details: { stopReason: 'refusal' },
    });
    expect(exhausted).toMatchObject({
      method: 'runtime.error',
      code: 'acp-turn-request-limit',
      retryable: false,
      details: { stopReason: 'max_turn_requests' },
    });
    await adapter.stopAll();
  });

  test('OpenCode over ACP reports an unconfirmed result when its actual prompt reply omits the reason', async () => {
    const { adapter, processes } = createAdapter({ provider: 'opencode' });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'opencode',
      threadId: 'thread-stop',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-stop', input: 'work' });
    await nextEvent(iterator, 'turn.started');

    // Exercise a protocol reply from an implementation that omitted stopReason.
    processes[0].resolvePrompt(
      undefined as unknown as Parameters<FakeAcpProcess['resolvePrompt']>[0],
    );
    expect(await nextEvent(iterator, 'runtime.error')).toMatchObject({
      provider: 'opencode',
      method: 'runtime.error',
      code: 'acp-turn-outcome-unknown',
      retryable: false,
    });
    await adapter.stopAll();
  });

  test('publishes runtime.error and reflects error status when the ACP process rejects a prompt', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-error',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    await adapter.sendTurn({ threadId: 'thread-error', input: 'boom' });
    await nextEvent(iterator, 'turn.started');

    processes[0].rejectPrompt(new Error('agent crashed'));
    const errorEvent = await nextEvent(iterator, 'runtime.error');
    expect(errorEvent).toMatchObject({
      method: 'runtime.error',
      severity: 'error',
      message: 'agent crashed',
    });

    const sessions = await adapter.listSessions();
    expect(sessions[0].status).toBe('error');
  });

  // A send's turn boundary retires only on a terminal naming its
  // invocation; without it the chat reads busy after the turn ends.
  test('a send’s invocation rides its turn.started and every terminal of that turn, and no other turn', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-invocation',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const send = async (input: string, invocationId?: string) => {
      const turn = await adapter.sendTurn({
        threadId: 'thread-invocation',
        input,
        ...(invocationId ? { invocationId } : {}),
      });
      const started = await nextEvent(iterator, 'turn.started');
      expect(started).toMatchObject({ turnId: turn.turnId });
      return { turn, started };
    };

    const completed = await send('one', 'invocation-completed');
    expect(completed.started.invocationId).toBe('invocation-completed');
    processes[0].resolvePrompt('end_turn');
    expect(await nextEvent(iterator, 'turn.completed')).toMatchObject({
      turnId: completed.turn.turnId,
      invocationId: 'invocation-completed',
    });

    const failed = await send('two', 'invocation-failed');
    processes[0].rejectPrompt(new Error('agent crashed'));
    expect(await nextEvent(iterator, 'runtime.error')).toMatchObject({
      turnId: failed.turn.turnId,
      invocationId: 'invocation-failed',
    });

    const interrupted = await send('three', 'invocation-interrupted');
    await adapter.interruptTurn('thread-invocation');
    expect(await nextEvent(iterator, 'turn.aborted')).toMatchObject({
      turnId: interrupted.turn.turnId,
      invocationId: 'invocation-interrupted',
    });
    // The engine answers the cancelled prompt, as ACP agents do.
    processes[0].resolvePrompt('cancelled');

    // A send Station assigned no invocation names none, not the last one.
    const bare = await send('four');
    expect(bare.started).not.toHaveProperty('invocationId');
    processes[0].resolvePrompt('end_turn');
    const bareEnd = await nextEvent(iterator, 'turn.completed');
    expect(bareEnd).not.toHaveProperty('invocationId');
  });

  // The activity fold and the execution coordinator credit a tool or a delta
  // to the open turn only when it names that turn's invocation.
  test('a cancel + re-prompt steer keeps the send’s invocation through the re-prompt’s terminal', async () => {
    // No declared or known steer method: the steer cancels and re-prompts.
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-origin-reprompt',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const nextOf = async (method: string) => {
      for (;;) {
        const event = await nextEvent(iterator, method);
        if (event.method === method) return event;
      }
    };
    const turn = await adapter.sendTurn({
      threadId: 'thread-origin-reprompt',
      input: 'one',
      invocationId: 'invocation-reprompt',
    });
    const own = { turnId: turn.turnId, invocationId: 'invocation-reprompt' };
    await nextOf('turn.started');

    const steering = adapter.steerTurn(
      'thread-origin-reprompt',
      'go left',
      turn.turnId,
    );
    await vi.waitFor(() => expect(processes[0]!.cancelCalls).toBe(1));
    processes[0]!.resolvePrompt('cancelled');
    await steering;
    expect(processes[0]!.cancelCalls).toBe(1);
    expect(processes[0]!.promptContents).toHaveLength(2);
    expect(await nextOf('turn.started')).toMatchObject({
      turnId: turn.turnId,
      inputKind: 'steer',
      steerInterruptedRun: true,
    });
    // The cancelled prompt's settlement did not end the steered turn.
    await processes[0]!.client.sessionUpdate({
      sessionId: 'native-kiro-cli',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'going left' },
      },
    } as any);
    expect(await nextOf('content.text-delta')).toMatchObject(own);
    processes[0]!.resolvePrompt('end_turn');
    expect(await nextOf('turn.completed')).toMatchObject(own);
    await adapter.stopAll();
  });

  test('every event of a send’s turn names its invocation, a steer keeps it, and a call keeps the turn it started in', async () => {
    // Kiro's handshake selects the native `_session/steer` channel, which
    // keeps the in-flight prompt (#4006 selects steer by declaration).
    const { adapter, processes } = createAdapter({
      onProcess: (proc) => {
        proc.initResult!.agentInfo = KIRO_AGENT_INFO;
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-origin',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    // Skips what the engine's updates publish beside the event asked for.
    const nextOf = async (method: string) => {
      for (;;) {
        const event = await nextEvent(iterator, method);
        if (event.method === method) return event;
      }
    };
    const update = (body: Record<string, unknown>) =>
      processes[0]!.client.sessionUpdate({
        sessionId: 'native-kiro-cli',
        update: body,
      } as any);
    const origin = { invocationId: 'invocation-origin' };

    const turn = await adapter.sendTurn({
      threadId: 'thread-origin',
      input: 'one',
      invocationId: origin.invocationId,
    });
    const own = { turnId: turn.turnId, ...origin };
    await nextOf('turn.started');

    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-done',
      title: 'Run the build',
      name: 'shell',
      status: 'in_progress',
    });
    expect(await nextOf('tool.started')).toMatchObject({
      toolCallId: 'call-done',
      ...own,
    });
    await update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-done',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    });
    expect(await nextOf('tool.completed')).toMatchObject({
      toolCallId: 'call-done',
      status: 'success',
      ...own,
    });
    await update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'built' },
    });
    expect(await nextOf('content.text-delta')).toMatchObject(own);

    // A steer continues the turn: what it streams is still this send's.
    await adapter.steerTurn('thread-origin', 'go left', turn.turnId);
    expect(await nextOf('turn.started')).toMatchObject({
      turnId: turn.turnId,
      inputKind: 'steer',
    });
    await update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'going left' },
    });
    expect(await nextOf('content.text-delta')).toMatchObject(own);
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-late',
      title: 'Slow',
      name: 'shell',
      status: 'in_progress',
    });
    await nextOf('tool.started');
    processes[0]!.resolvePrompt('end_turn');
    expect(await nextOf('turn.completed')).toMatchObject(own);

    // A call that outlives its turn is never credited to the next send.
    const next = await adapter.sendTurn({
      threadId: 'thread-origin',
      input: 'two',
      invocationId: 'invocation-next',
    });
    await nextOf('turn.started');
    await update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-late',
      status: 'completed',
    });
    expect(await nextOf('tool.completed')).toMatchObject({
      toolCallId: 'call-late',
      ...own,
    });
    await update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'second' },
    });
    expect(await nextOf('content.text-delta')).toMatchObject({
      turnId: next.turnId,
      invocationId: 'invocation-next',
    });
    processes[0]!.resolvePrompt('end_turn');
    await nextOf('turn.completed');

    // Between turns, and on a send with no invocation, nothing is named.
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-idle',
      title: 'Idle',
      name: 'shell',
      status: 'in_progress',
    });
    const idle = await nextOf('tool.started');
    expect(idle).not.toHaveProperty('invocationId');
    expect(idle).not.toHaveProperty('turnId');
    // A later send does not adopt it, even when an update re-announces it.
    await adapter.sendTurn({
      threadId: 'thread-origin',
      input: 'later',
      invocationId: 'invocation-later',
    });
    await nextOf('turn.started');
    await update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-idle',
      rawInput: { command: 'sleep 5' },
    });
    const reannounced = await nextOf('tool.started');
    expect(reannounced).toMatchObject({ toolCallId: 'call-idle' });
    expect(reannounced).not.toHaveProperty('invocationId');
    await update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-idle',
      status: 'completed',
    });
    expect(await nextOf('tool.completed')).not.toHaveProperty('invocationId');
    processes[0]!.resolvePrompt('end_turn');
    await nextOf('turn.completed');
    await adapter.sendTurn({ threadId: 'thread-origin', input: 'three' });
    await nextOf('turn.started');
    await update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'bare' },
    });
    expect(await nextOf('content.text-delta')).not.toHaveProperty(
      'invocationId',
    );
    await adapter.stopAll();
  });

  // The execution coordinator owns a stamped turn's events only when they name
  // its send, and the stall watch pauses on a request it owns: a permission
  // request that named no send left the watch timing a person's decision.
  test('a permission request opened in a send’s turn names that turn and send on open and on every resolution', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = 'thread-request-origin';
    await adapter.startSession({
      provider: 'acp',
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const nextOf = async (method: string) => {
      for (;;) {
        const event = await nextEvent(iterator, method);
        if (event.method === method) return event;
      }
    };
    const proc = processes[0]!;
    const send = async (input: string, invocationId?: string) => {
      const turn = await adapter.sendTurn({
        threadId,
        input,
        ...(invocationId ? { invocationId } : {}),
      });
      await nextOf('turn.started');
      return invocationId ? { turnId: turn.turnId, invocationId } : undefined;
    };

    // Answered.
    let own = await send('one', 'invocation-answered');
    void requestPermission(proc.client, 'tool-answered', 'write');
    let opened = await nextOf('request.opened');
    expect(opened).toMatchObject(own!);
    await adapter.respondToRequest(
      threadId,
      String(opened.requestId),
      'accept',
    );
    expect(await nextOf('request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'approved',
      ...own,
    });

    // Cancelled when the prompt ends without reading the answer.
    void requestPermission(proc.client, 'tool-orphan', 'write');
    opened = await nextOf('request.opened');
    expect(opened).toMatchObject(own!);
    proc.resolvePrompt('end_turn');
    expect(await nextOf('request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'cancelled',
      ...own,
    });
    await nextOf('turn.completed');

    // Cancelled by an interrupt.
    own = await send('two', 'invocation-interrupted');
    void requestPermission(proc.client, 'tool-interrupted', 'write');
    opened = await nextOf('request.opened');
    expect(opened).toMatchObject(own!);
    await adapter.interruptTurn(threadId);
    expect(await nextOf('request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'cancelled',
      ...own,
    });
    await nextOf('turn.aborted');
    // The engine's answer to the cancelled prompt.
    proc.resolvePrompt('cancelled');

    // A send with no invocation names nothing on its requests.
    expect(await send('three')).toBeUndefined();
    void requestPermission(proc.client, 'tool-bare', 'write');
    opened = await nextOf('request.opened');
    expect(opened).not.toHaveProperty('invocationId');
    expect(opened).not.toHaveProperty('turnId');
    await adapter.respondToRequest(
      threadId,
      String(opened.requestId),
      'decline',
    );
    const bare = await nextOf('request.resolved');
    expect(bare).not.toHaveProperty('invocationId');
    expect(bare).not.toHaveProperty('turnId');
    proc.resolvePrompt('end_turn');
    await nextOf('turn.completed');

    // Cancelled by the session stopping.
    own = await send('four', 'invocation-stopped');
    void requestPermission(proc.client, 'tool-stopped', 'write');
    opened = await nextOf('request.opened');
    expect(opened).toMatchObject(own!);
    await adapter.stopSession(threadId);
    expect(await nextOf('request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'cancelled',
      ...own,
    });
    await adapter.stopAll();
  });

  // archive#4084: reproduces the live archive#1860 kiro-cli evidence — a
  // notification bound to the `acp.turn-error-cause` consumer
  // (`_kiro.dev/error/rate_limit`, carrying the engine's own human-readable
  // message; see src-shared/extension-notification-bindings.ts for the
  // exact-tuple registry entry — review fix round F1) arrives milliseconds
  // before the same turn's `prompt()` rejects with a bare JSON-RPC -32603
  // ("Internal error", no detail). This is an integration probe through the
  // adapter's real event translation (`process.client.extNotification` is
  // the genuine `createACPBridgeClient`-built ACPClientCallbacks the SDK would call, not
  // a direct call into the pure mapper) — the mapper-level unit tests for
  // the retention/extraction rules live in acp-adapter-events.test.ts.
  describe('station#4084: turn-failure enrichment from a co-reported extension notification', () => {
    test('enriches a bare -32603 runtime.error with the rate-limit notification received earlier in the same turn', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-rate-limit',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      await adapter.sendTurn({
        threadId: 'thread-rate-limit',
        input: 'do the thing',
      });
      await nextEvent(iterator, 'turn.started');

      // The engine's bound notification, received milliseconds before the
      // rejection (live archive#1860 shape).
      await processes[0].client.extNotification?.(
        '_kiro.dev/error/rate_limit',
        {
          message: 'The monthly usage limit has been reached',
        },
      );
      await nextEvent(iterator, 'extension.notification');

      // A bare JSON-RPC -32603 resolves to this literal, uninformative text.
      processes[0].rejectPrompt(new Error('Internal error'));
      const errorEvent = await nextEvent(iterator, 'runtime.error');
      // F5: correlation-honest wording — "also reported", not "the cause".
      expect(errorEvent).toMatchObject({
        method: 'runtime.error',
        severity: 'error',
        message:
          'Internal error — engine also reported during this turn: The monthly usage limit has been reached',
      });
    });

    // F4a (test power): with two notifications in one window, enrichment
    // must use the LAST one, not the first. Discriminating: fault-injecting
    // `.at(-1)` → `[0]` in acp-adapter.ts's sendTurn reds this specific test
    // (verified below via the commit-first injection protocol).
    test('last-wins: enrichment uses the most recently received notification when several arrive in one turn', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-last-wins',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      await adapter.sendTurn({
        threadId: 'thread-last-wins',
        input: 'do the thing',
      });
      await nextEvent(iterator, 'turn.started');

      await processes[0].client.extNotification?.(
        '_kiro.dev/error/rate_limit',
        {
          message: 'first notification (should be superseded)',
        },
      );
      await nextEvent(iterator, 'extension.notification');
      await processes[0].client.extNotification?.(
        '_kiro.dev/error/rate_limit',
        {
          message: 'second notification (most recent)',
        },
      );
      await nextEvent(iterator, 'extension.notification');

      processes[0].rejectPrompt(new Error('Internal error'));
      const errorEvent = await nextEvent(iterator, 'runtime.error');
      expect(errorEvent).toMatchObject({
        method: 'runtime.error',
        message:
          'Internal error — engine also reported during this turn: second notification (most recent)',
      });
    });

    // F2 (required test): a notification tied to an interrupted, not-yet-
    // settled turn must not enrich a later turn's failure, even when it
    // arrives after that later turn has already started.
    test('quarantine: a prior turn notification delivered after interrupt AND after the next turn starts does not enrich the next turn', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-quarantine',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      // Turn 1 starts, then is interrupted — its prompt() is cancelled but
      // (as in the real ACP process) does not settle synchronously with
      // cancel(); it remains pending in the fake's FIFO queue.
      await adapter.sendTurn({
        threadId: 'thread-quarantine',
        input: 'first',
      });
      await nextEvent(iterator, 'turn.started');
      await adapter.interruptTurn('thread-quarantine');
      await nextEvent(iterator, 'turn.aborted');

      // Turn 2 starts before turn 1's cancelled prompt() has settled.
      await adapter.sendTurn({
        threadId: 'thread-quarantine',
        input: 'second',
      });
      await nextEvent(iterator, 'turn.started');

      // A notification belonging to the CANCELLED turn 1 arrives now — after
      // both the interrupt and the start of turn 2. Provenance can't be
      // proven, so it must be quarantined (dropped for enrichment), even
      // though the ordinary transcript event still publishes.
      await processes[0].client.extNotification?.(
        '_kiro.dev/error/rate_limit',
        {
          message: 'This belongs to the cancelled turn 1, not turn 2',
        },
      );
      await nextEvent(iterator, 'extension.notification');

      // Turn 1's prompt() now settles (FIFO: it was queued before turn 2's).
      // Its handler must be a no-op on the canonical stream (turn 2 already
      // owns activeTurnId) and must clear the quarantine.
      processes[0].rejectPrompt(new Error('turn 1 cancelled internally'));

      // Turn 2 fails with no notification of its own.
      processes[0].rejectPrompt(new Error('Internal error'));
      const errorEvent = await nextEvent(iterator, 'runtime.error');
      expect(errorEvent).toMatchObject({
        method: 'runtime.error',
        severity: 'error',
        message: 'Internal error',
      });
    });

    // M1 (required discriminating test, reviewer's recipe): a LIVE
    // quarantinedTurnIds check reopens mid-turn once the cancelled prompt's
    // settlement handler deletes its (leak-cleanup) entry — a notification
    // delivered AFTER that deletion, but still within the replacement
    // turn's window, would then read as unquarantined even though its
    // provenance is exactly as ambiguous as one delivered before. The fix
    // is a per-turn snapshot taken once at turn start, immune to that later
    // deletion. This test settles turn 1's prompt BEFORE the late
    // notification arrives — the opposite order from the test above — so it
    // fails under the live-set check but passes under the snapshot.
    test(
      'quarantine (M1): a prior turn notification delivered AFTER that turn' +
        "'s settlement handler clears the live quarantine set still does not enrich the next turn",
      async () => {
        const { adapter, processes } = createAdapter();
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

        await adapter.startSession({
          provider: 'acp',
          threadId: 'thread-quarantine-m1',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
        });
        await nextEvent(iterator, 'session.started');
        await nextEvent(iterator, 'session.configured');

        // Turn 1 starts, then is interrupted.
        await adapter.sendTurn({
          threadId: 'thread-quarantine-m1',
          input: 'first',
        });
        await nextEvent(iterator, 'turn.started');
        await adapter.interruptTurn('thread-quarantine-m1');
        await nextEvent(iterator, 'turn.aborted');

        // Turn 2 starts before turn 1's cancelled prompt() has settled — its
        // suppression snapshot is taken now, while quarantinedTurnIds is
        // still non-empty (turn 1's entry hasn't been removed yet).
        await adapter.sendTurn({
          threadId: 'thread-quarantine-m1',
          input: 'second',
        });
        await nextEvent(iterator, 'turn.started');

        // Turn 1's prompt() settles NOW (FIFO: queued before turn 2's) — its
        // handler deletes turn 1's id from the live quarantinedTurnIds set
        // (leak cleanup), which is a no-op on the canonical stream since
        // turn 2 already owns activeTurnId.
        processes[0].rejectPrompt(new Error('turn 1 cancelled internally'));

        // ONLY NOW does the late notification for the cancelled turn 1
        // arrive — after the live set has already been cleared. Under a
        // live-set check this would read as unquarantined; the snapshot
        // taken at turn 2's start must still suppress it.
        await processes[0].client.extNotification?.(
          '_kiro.dev/error/rate_limit',
          {
            message: 'This still belongs to the cancelled turn 1, not turn 2',
          },
        );
        await nextEvent(iterator, 'extension.notification');

        // Turn 2 fails with no notification of its own.
        processes[0].rejectPrompt(new Error('Internal error'));
        const errorEvent = await nextEvent(iterator, 'runtime.error');
        expect(errorEvent).toMatchObject({
          method: 'runtime.error',
          severity: 'error',
          message: 'Internal error',
        });
      },
    );

    test('guard: a bare -32603 with no prior bound notification reports the generic error unchanged', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-no-notification',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      await adapter.sendTurn({
        threadId: 'thread-no-notification',
        input: 'do the thing',
      });
      await nextEvent(iterator, 'turn.started');

      // No extension notification of any kind arrives this turn — the
      // adapter must never synthesize a cause it did not receive.
      processes[0].rejectPrompt(new Error('Internal error'));
      const errorEvent = await nextEvent(iterator, 'runtime.error');
      expect(errorEvent).toMatchObject({
        method: 'runtime.error',
        severity: 'error',
        message: 'Internal error',
      });
    });

    test('guard: a bound notification from a prior, already-settled turn does not enrich a later failure', async () => {
      const { adapter, processes } = createAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-stale-notification',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      // First turn: receives the notification but succeeds — the cause must
      // not linger to enrich a later, unrelated failure.
      await adapter.sendTurn({
        threadId: 'thread-stale-notification',
        input: 'first',
      });
      await nextEvent(iterator, 'turn.started');
      await processes[0].client.extNotification?.(
        '_kiro.dev/error/rate_limit',
        {
          message: 'The monthly usage limit has been reached',
        },
      );
      await nextEvent(iterator, 'extension.notification');
      processes[0].resolvePrompt('end_turn');
      await nextEvent(iterator, 'turn.completed');

      // Second turn: fails with no notification of its own.
      await adapter.sendTurn({
        threadId: 'thread-stale-notification',
        input: 'second',
      });
      await nextEvent(iterator, 'turn.started');
      processes[0].rejectPrompt(new Error('Internal error'));
      const errorEvent = await nextEvent(iterator, 'runtime.error');
      expect(errorEvent).toMatchObject({
        method: 'runtime.error',
        severity: 'error',
        message: 'Internal error',
      });
    });
  });

  test('throws for an unknown ACP connection id', async () => {
    const { adapter } = createAdapter();
    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-unknown',
        cwd: '/tmp/project',
        metadata: { connectionId: 'does-not-exist' },
      }),
    ).rejects.toThrow(/unknown acp connection/i);
  });

  test('a hung initialize writes complete diagnostics after ten seconds without replaying them when startup settles', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const warn = vi.fn();
    const onChatStart = vi.fn();
    let write!: (chunk: string) => void;
    let failStart!: (error: Error) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const adapter = new AcpAdapter({
      logger: { debug: vi.fn(), warn, error: vi.fn() },
      onChatStart,
      getConnections: async () => createConnections(),
      processFactory: (options) => {
        const proc = new FakeAcpProcess(options);
        proc.start = async () => {
          Object.assign(proc, { initResult: null, isAlive: false });
          write = (chunk) => {
            options.onStderr?.(chunk);
            options.onStderrEnd?.();
          };
          options.onStderr?.('Waiting for license…\nMissing library. Bearer ');
          return new Promise<never>((_, reject) => {
            failStart = reject;
            signalStarted();
          });
        };
        return proc as unknown as ACPProcess;
      },
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const start = adapter.startSession({
      provider: 'acp',
      threadId: 'hung-before-initialize',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    try {
      await started;
      await vi.advanceTimersByTimeAsync(9999);
      expect(stderr).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(stderr.mock.calls.map(([line]) => line)).toEqual([
        'Waiting for license…\n',
      ]);
      write('fake-launch-secret\n');
      failStart(new Error('ACP connection closed'));
      await expect(start).rejects.toMatchObject({
        name: 'SessionStartRefusedError',
      });
      expect(onChatStart).toHaveBeenCalledWith(
        'kiro',
        expect.objectContaining({
          detail: 'Missing library. Bearer [REDACTED]',
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Missing library');
      expect(stderr.mock.calls.map(([line]) => line)).toEqual([
        'Waiting for license…\n',
        'Missing library. Bearer [REDACTED]\n',
      ]);
    } finally {
      failStart(new Error('Stopped by fixture'));
      vi.useRealTimers();
      await start.catch(() => {});
      stderr.mockRestore();
      await adapter.stopAll();
    }
  });

  test('initialization time limit writes each complete diagnostic once with secrets removed', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    let expire!: () => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const adapter = new AcpAdapter({
      getConnections: async () => createConnections(),
      processFactory: (options) => {
        const proc = new FakeAcpProcess(options);
        proc.start = async () => {
          options.onStderr?.('Checking files\nMissing library. Bearer ');
          options.onStderr?.('fake-launch-secret\n');
          return new Promise<never>((_, reject) => {
            expire = () =>
              reject(
                Object.assign(new Error('Initialization timed out'), {
                  budgetMs: 1000,
                }),
              );
            signalStarted();
          });
        };
        return proc as unknown as ACPProcess;
      },
    });
    try {
      const start = adapter.startSession({
        provider: 'acp',
        threadId: 'hung-while-starting',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await started;
      expect(stderr).not.toHaveBeenCalled();
      expire();
      await expect(start).rejects.toThrow('Initialization timed out');
      expect(stderr.mock.calls.map(([line]) => line)).toEqual([
        'Checking files\n',
        'Missing library. Bearer [REDACTED]\n',
      ]);
    } finally {
      stderr.mockRestore();
      await adapter.stopAll();
    }
  });

  test('Stop owns an initializing child before discovery can see it', async () => {
    const threadId = 'stop-before-initialize';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let initializing = false;
    const { adapter, processes } = createAdapter({
      onProcess(proc) {
        const start = proc.start.bind(proc);
        proc.start = async () => {
          initializing = true;
          await gate;
          return start();
        };
      },
    });
    const started = adapter.startSession({
      provider: 'acp',
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    let stopping: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(initializing).toBe(true));
      await expect(adapter.hasSession(threadId)).resolves.toBe(true);
      await expect(adapter.listSessions()).resolves.toEqual([]);
      stopping = adapter.stopSession(threadId);
      release();
      await expect(started).rejects.toMatchObject({
        name: 'AcpSessionStartCancelledError',
      });
      await stopping;
      expect(processes[0].newSessionCalls).toBe(0);
      expect(processes[0].destroyCalls).toBe(1);
      await expect(adapter.hasSession(threadId)).resolves.toBe(false);
    } finally {
      release();
      await Promise.allSettled([started, stopping]);
      await adapter.stopAll();
    }
  });

  test('an exit before initialize logs the redacted diagnosis and keeps it out of chat', async () => {
    const warn = vi.fn();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const adapter = new AcpAdapter({
      getConnections: async () => createConnections(),
      logger: { debug: vi.fn(), warn, error: vi.fn() },
      processFactory: (options) => {
        const proc = new FakeAcpProcess(options);
        Object.assign(proc, {
          initResult: null,
          isAlive: false,
          startError: new Error('ACP connection closed'),
        });
        options.onStderr?.('Missing library. Bearer ');
        options.onStderr?.('fake-launch-secret\n');
        options.onStderrEnd?.();
        return proc as unknown as ACPProcess;
      },
    });
    try {
      const start = adapter.startSession({
        provider: 'acp',
        threadId: 'exit-while-starting',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      await expect(start).rejects.toMatchObject({
        name: 'SessionStartRefusedError',
        message:
          'The engine stopped before it could start the chat. Nothing was sent.',
      });
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'kiro',
          detail: expect.stringContaining('Missing library'),
        }),
        'ACP process exited before initialization',
      );
      expect(stderr).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(
        JSON.stringify([warn.mock.calls, stderr.mock.calls]),
      ).not.toContain('fake-launch-secret');
    } finally {
      stderr.mockRestore();
      await adapter.stopAll();
    }
  });

  test('a connection lost while creating the session is not proof that nothing started', async () => {
    const { adapter } = createAdapter({
      newSessionError: new Error('ACP connection closed'),
    });
    const start = adapter.startSession({
      provider: 'acp',
      threadId: 'lost-session-answer',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await expect(start).rejects.toThrow('ACP connection closed');
    await expect(start).rejects.not.toBeInstanceOf(SessionStartRefusedError);
  });

  test('retains a failed startup process until cleanup can be retried', async () => {
    const processes: FakeAcpProcess[] = [];
    const adapter = new AcpAdapter({
      getConnections: async () => createConnections(),
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      processFactory: (options) => {
        const process = new FakeAcpProcess(options);
        process.startError = new Error('startup failed');
        process.destroyError = new Error('cleanup failed');
        processes.push(process);
        return process as unknown as ACPProcess;
      },
    });

    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'startup-cleanup-failure',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      }),
    ).rejects.toThrow(
      'ACP session startup failed and process cleanup was not confirmed',
    );
    await expect(adapter.hasSession('startup-cleanup-failure')).resolves.toBe(
      true,
    );

    await expect(adapter.listSessions()).resolves.toMatchObject([
      { threadId: 'startup-cleanup-failure', status: 'error' },
    ]);
    processes[0].destroyError = undefined;
    await adapter.stopSession('startup-cleanup-failure');
    await expect(adapter.listSessions()).resolves.toEqual([]);
    await expect(adapter.hasSession('startup-cleanup-failure')).resolves.toBe(
      false,
    );
  });

  test('L1: stopSession settles an outstanding pending permission request as cancelled', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-pending',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const proc = processes[0];
    // Open a mid-turn permission request but never call respondToRequest —
    // stopSession must settle it instead of leaking the promise.
    const requestPromise = requestPermission(proc.client, 'tool-pending');
    const opened = await nextEvent(iterator, 'request.opened');
    expect(opened.method).toBe('request.opened');

    await adapter.stopSession('thread-stop-pending');

    await expect(requestPromise).resolves.toEqual({
      outcome: { outcome: 'cancelled' },
    });

    const resolved = await nextEvent(iterator, 'request.resolved');
    expect(resolved).toMatchObject({
      method: 'request.resolved',
      requestId: opened.requestId,
      status: 'cancelled',
    });

    const exited = await nextEvent(iterator, 'session.exited');
    expect(exited.method).toBe('session.exited');
  });

  // station#1569 (item 4): the seam, not the helper. A call still open when
  // the session ends must get its honest terminal from the real stop path —
  // and before `session.exited`, which closes the card client-side
  // (`background-tasks-store.ts`) and would take the terminal with it.
  test('stopSession settles a still-open tool call as unresolved, before session.exited', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-open-tool',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const proc = processes[0];
    await proc.client.sessionUpdate({
      sessionId: 'native-kiro-cli',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'acp-open-call',
        title: 'Run the build',
        name: 'shell',
        status: 'in_progress',
      },
    } as any);
    const started = await nextEvent(iterator, 'tool.started');
    expect(started).toMatchObject({
      method: 'tool.started',
      toolCallId: 'acp-open-call',
    });

    await adapter.stopSession('thread-stop-open-tool');

    // Ordered pair: the terminal, then the exit.
    expect(await nextEvent(iterator, 'tool.completed')).toMatchObject({
      method: 'tool.completed',
      toolCallId: 'acp-open-call',
      toolName: 'shell',
      status: 'unresolved',
      output:
        'No result was reported before the session ended; whether the tool ran is unknown.',
    });
    expect(await nextEvent(iterator, 'session.exited')).toMatchObject({
      method: 'session.exited',
    });
  });

  test('retains process ownership and withholds session.exited when teardown fails', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-failure',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    processes[0].destroyError = new Error('termination not confirmed');

    await expect(adapter.stopSession('thread-stop-failure')).rejects.toThrow(
      'termination not confirmed',
    );
    await expect(adapter.hasSession('thread-stop-failure')).resolves.toBe(true);

    processes[0].destroyError = undefined;
    await adapter.stopSession('thread-stop-failure');
    await expect(adapter.hasSession('thread-stop-failure')).resolves.toBe(
      false,
    );
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      method: 'session.exited',
      threadId: 'thread-stop-failure',
    });
  });

  test('rejects new work and ignores late prompt settlement while stopping', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stopping',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-stopping', input: 'first' });
    await nextEvent(iterator, 'turn.started');
    let finishDestroy!: () => void;
    processes[0].destroyPromise = new Promise<void>((resolve) => {
      finishDestroy = resolve;
    });

    const stopping = adapter.stopSession('thread-stopping');
    await expect(
      adapter.sendTurn({ threadId: 'thread-stopping', input: 'second' }),
    ).rejects.toThrow('Unknown ACP session');
    processes[0].resolvePrompt('end_turn');
    await new Promise((resolve) => setTimeout(resolve, 0));
    finishDestroy();
    await stopping;

    expect((await nextLifecycle(iterator)).value.method).toBe('session.exited');
  });

  test('does not publish completion from a superseded ACP turn', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stale-turn',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const first = await adapter.sendTurn({
      threadId: 'thread-stale-turn',
      input: 'first',
    });
    await nextEvent(iterator, 'first turn.started');
    await adapter.interruptTurn('thread-stale-turn', first.turnId);
    await nextEvent(iterator, 'first turn.aborted');
    await adapter.sendTurn({ threadId: 'thread-stale-turn', input: 'second' });
    await nextEvent(iterator, 'second turn.started');

    processes[0].resolvePrompt('end_turn');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await adapter.listSessions())[0].status).toBe('running');
  });

  test('does not cancel the active ACP turn for a mismatched turn id', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-mismatched-interrupt',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const active = await adapter.sendTurn({
      threadId: 'thread-mismatched-interrupt',
      input: 'first',
    });
    await nextEvent(iterator, 'turn.started');

    await expect(
      adapter.interruptTurn('thread-mismatched-interrupt', 'different-turn'),
    ).resolves.toEqual(
      expect.objectContaining({
        outcome: 'target-mismatch',
        activeTurnId: active.turnId,
      }),
    );
    expect(processes[0].cancelCalls).toBe(0);
    expect((await adapter.listSessions())[0].status).toBe('running');

    processes[0].resolvePrompt('end_turn');
    await expect(nextEvent(iterator, 'turn.completed')).resolves.toMatchObject({
      method: 'turn.completed',
      turnId: active.turnId,
    });
  });

  test('rejects a concurrent turn while the session already has an owner', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-single-owner',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');

    const first = await adapter.sendTurn({
      threadId: 'thread-single-owner',
      input: 'first',
    });
    await nextEvent(iterator, 'first turn.started');

    // #2415: the refusal is a definitive pre-effect refusal, not a plain
    // error orchestration would record as an indeterminate turn start.
    const refusal = await adapter
      .sendTurn({
        threadId: 'thread-single-owner',
        input: 'second',
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refusal).toBeInstanceOf(SendTurnRefusedError);
    expect((refusal as Error).message).toContain('already has an active turn');
    // Nothing reached the engine for the refused send.
    expect(processes[0].promptContents).toHaveLength(1);

    processes[0].resolvePrompt('end_turn');
    await expect(
      nextEvent(iterator, 'first turn.completed'),
    ).resolves.toMatchObject({
      method: 'turn.completed',
      turnId: first.turnId,
    });

    // Once the active turn ends, the session accepts the next send.
    const next = await adapter.sendTurn({
      threadId: 'thread-single-owner',
      input: 'third',
    });
    await expect(
      nextEvent(iterator, 'next turn.started'),
    ).resolves.toMatchObject({ method: 'turn.started', turnId: next.turnId });
    expect(next.turnId).not.toBe(first.turnId);
    expect(processes[0].promptContents).toHaveLength(2);
    processes[0].resolvePrompt('end_turn');
    await nextEvent(iterator, 'next turn.completed');
    await adapter.stopAll();
  });
});

describe('station#1182: runtime-reported model', () => {
  test("a fresh newSession's model-category config option currentValue is captured as reportedModel", async () => {
    const { adapter } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'reasoning-level',
          name: 'Reasoning',
          type: 'select',
          category: 'thought_level',
          currentValue: 'high',
          options: [],
        },
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: 'kiro-native-opus-4-5',
          options: [
            { value: 'kiro-native-opus-4-5', name: 'Opus 4.5' },
            { value: 'kiro-native-sonnet-5', name: 'Sonnet 5' },
          ],
        },
      ],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-reported-model',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');

    expect(configured.method).toBe('session.configured');
    if (configured.method !== 'session.configured') return;
    expect(configured.model).toBeUndefined();
    expect(configured.metadata?.effectiveModel).toBeUndefined();
    expect(configured.metadata?.reportedModel).toBe('kiro-native-opus-4-5');

    await adapter.stopAll();
  });

  test('no model-category config option present leaves reportedModel absent — never inferred from other option categories', async () => {
    const { adapter } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'reasoning-level',
          name: 'Reasoning',
          type: 'select',
          category: 'thought_level',
          currentValue: 'high',
          options: [],
        },
      ],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-no-model-option',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');

    expect(configured.method).toBe('session.configured');
    if (configured.method !== 'session.configured') return;
    expect(configured.metadata?.reportedModel).toBeUndefined();

    await adapter.stopAll();
  });

  test('an agent with no configOptions at all (the common case today) leaves reportedModel absent, never zero/empty-string', async () => {
    const { adapter } = createAdapter({ newSessionConfigOptions: [] });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-no-options',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');

    expect(configured.method).toBe('session.configured');
    if (configured.method !== 'session.configured') return;
    expect(configured.metadata?.reportedModel).toBeUndefined();
    expect('reportedModel' in (configured.metadata ?? {})).toBe(false);

    await adapter.stopAll();
  });

  test('applies an advertised start-time model and records only the engine-confirmed value', async () => {
    const { adapter, processes } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'model-a',
          options: [{ value: 'model-a' }, { value: 'model-b' }],
        },
      ],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-model-applied',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      modelId: 'model-b',
    });
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');

    expect(processes[0].setConfigOptionCalls).toEqual([
      { configId: 'model', value: 'model-b' },
    ]);
    expect(configured).toMatchObject({
      method: 'session.configured',
      model: 'model-b',
      metadata: {
        reportedModel: 'model-b',
        modelSelectionReceipt: {
          requestedModel: 'model-b',
          appliedModel: 'model-b',
        },
      },
    });

    await adapter.stopAll();
  });

  test('refuses at once a requested model on an engine with no config options and no model list', async () => {
    const { adapter } = createAdapter({
      newSessionConfigOptions: [],
      modelAdvertisementWaitMs: 5_000,
    });
    const started = Date.now();
    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-model-no-options',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      }),
    ).rejects.toMatchObject({ code: 'model_not_advertised' });
    // Nothing would ever send it a model option: no wait.
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test('refuses a requested model when the fresh session has no model option, after a bounded wait', async () => {
    // The engine speaks config options (a mode), so a model option may follow.
    const { adapter, processes } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'mode',
          category: 'mode',
          currentValue: 'vibe',
          options: [{ value: 'vibe' }],
        },
      ],
      modelAdvertisementWaitMs: 200,
    });

    const started = Date.now();
    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-model-option-absent',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      }),
    ).rejects.toMatchObject({
      name: 'SessionStartRefusedError',
      code: 'model_not_advertised',
      message: expect.stringContaining('ACP model option unavailable'),
    });
    // It waited for a late model option, and no longer than its bound.
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(processes[0].setConfigOptionCalls).toEqual([]);
  });

  test('refuses a value outside the fresh model option catalog without invoking the engine', async () => {
    const { adapter, processes } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'model-a',
          options: [{ value: 'model-a' }],
        },
      ],
    });

    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-model-value-absent',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      }),
    ).rejects.toMatchObject({
      name: 'SessionStartRefusedError',
      code: 'model_not_advertised',
      message: expect.stringContaining('ACP model value unsupported'),
    });
    expect(processes[0].setConfigOptionCalls).toEqual([]);
  });

  describe('#352 session models dialect', () => {
    /** The Grok `session/new` shape from #352: models, no model option. */
    const GROK_SESSION_MODELS = {
      currentModelId: 'grok-4.6',
      availableModels: [
        { modelId: 'grok-4.6', name: 'Grok 4.6', _meta: { contextWindow: 1 } },
        { modelId: 'grok-4.5', name: 'Grok 4.5' },
      ],
    };

    function startWithModels(
      threadId: string,
      modelId: string | undefined,
      options: Parameters<typeof createAdapter>[0],
    ) {
      const created = createAdapter(options);
      const iterator = created.adapter.streamEvents()[Symbol.asyncIterator]();
      const started = created.adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        ...(modelId ? { modelId } : {}),
      });
      return { ...created, iterator, started };
    }

    test('switches a models-only session through session/set_model', async () => {
      const { adapter, processes, iterator, started } = startWithModels(
        'thread-set-model',
        'grok-4.5',
        {
          newSessionConfigOptions: [],
          onProcess: (proc) => {
            proc.newSessionModels = GROK_SESSION_MODELS;
          },
        },
      );
      await started;
      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');

      expect(processes[0].setModelCalls).toEqual(['grok-4.5']);
      expect(processes[0].setConfigOptionCalls).toEqual([]);
      expect(configured).toMatchObject({
        method: 'session.configured',
        metadata: {
          reportedModel: 'grok-4.5',
          modelSelectionReceipt: {
            requestedModel: 'grok-4.5',
            appliedModel: 'grok-4.5',
          },
        },
      });
      await adapter.stopAll();
    });

    test('reports the listed current model when none is requested', async () => {
      const { adapter, processes, iterator, started } = startWithModels(
        'thread-models-current',
        undefined,
        {
          newSessionConfigOptions: [],
          onProcess: (proc) => {
            proc.newSessionModels = GROK_SESSION_MODELS;
          },
        },
      );
      await started;
      await nextEvent(iterator, 'session.started');
      const configured = await nextEvent(iterator, 'session.configured');

      expect(processes[0].setModelCalls).toEqual([]);
      expect(configured).toMatchObject({
        metadata: { reportedModel: 'grok-4.6' },
      });
      await adapter.stopAll();
    });

    test('refuses a model the list does not name without calling set_model', async () => {
      const { processes, started } = startWithModels(
        'thread-set-model-unlisted',
        'grok-9',
        {
          newSessionConfigOptions: [],
          onProcess: (proc) => {
            proc.newSessionModels = GROK_SESSION_MODELS;
          },
        },
      );
      await expect(started).rejects.toMatchObject({
        name: 'SessionStartRefusedError',
        code: 'model_not_advertised',
        message: expect.stringContaining('ACP model value unsupported'),
      });
      expect(processes[0].setModelCalls).toEqual([]);
    });

    test('a set_model failure fails the start instead of reporting the request applied', async () => {
      const { processes, started } = startWithModels(
        'thread-set-model-error',
        'grok-4.5',
        {
          newSessionConfigOptions: [],
          onProcess: (proc) => {
            proc.newSessionModels = GROK_SESSION_MODELS;
            proc.setModelError = Object.assign(new Error('unknown model id'), {
              code: -32602,
            });
          },
        },
      );
      await expect(started).rejects.toThrow('unknown model id');
      expect(processes[0].setModelCalls).toEqual(['grok-4.5']);
    });

    test('a models list beyond the bounds refuses a requested model without calling set_model', async () => {
      const { processes, started } = startWithModels(
        'thread-set-model-oversized',
        'm1',
        {
          newSessionConfigOptions: [],
          onProcess: (proc) => {
            proc.newSessionModels = {
              availableModels: Array.from({ length: 1025 }, (_, index) => ({
                modelId: `m${index}`,
              })),
            };
          },
        },
      );
      await expect(started).rejects.toMatchObject({
        name: 'SessionStartRefusedError',
        code: 'model_not_advertised',
        message: expect.stringContaining('ACP model list refused'),
      });
      expect(processes[0].setModelCalls).toEqual([]);
    });

    test('a model config option outranks the models list', async () => {
      const { adapter, processes, iterator, started } = startWithModels(
        'thread-both-dialects',
        'grok-4.5',
        {
          newSessionConfigOptions: [
            {
              id: 'model',
              category: 'model',
              currentValue: 'grok-4.6',
              options: [{ value: 'grok-4.6' }, { value: 'grok-4.5' }],
            },
          ],
          onProcess: (proc) => {
            proc.newSessionModels = GROK_SESSION_MODELS;
          },
        },
      );
      await started;
      await nextEvent(iterator, 'session.started');
      await nextEvent(iterator, 'session.configured');

      expect(processes[0].setConfigOptionCalls).toEqual([
        { configId: 'model', value: 'grok-4.5' },
      ]);
      expect(processes[0].setModelCalls).toEqual([]);
      await adapter.stopAll();
    });
  });

  // `session.started` is published before `session/new` answers, so a refusal
  // must end that session in the event stream too: the service binds the
  // thread to the adapter on the first event, and only `session.exited`
  // unbinds it. Without it the retry the refusal invites hits "Session already
  // exists".
  test('a refused model ends the session it had announced, with the cause first', async () => {
    const { adapter, processes } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'model-a',
          options: [{ value: 'model-a' }],
        },
      ],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-refused-announced',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      }),
    ).rejects.toBeInstanceOf(SessionStartRefusedError);

    await nextEvent(iterator, 'session.started');
    await expect(nextEvent(iterator, 'runtime.error')).resolves.toMatchObject({
      method: 'runtime.error',
      severity: 'error',
      code: 'model_not_advertised',
      message: expect.stringContaining('ACP model value unsupported'),
    });
    const exited = await nextEvent(iterator, 'session.exited');
    expect(exited).toMatchObject({
      method: 'session.exited',
      sessionId: 'thread-refused-announced',
      reason: 'start-refused',
    });
    expect(exited).not.toHaveProperty('exitCode');
    expect(processes[0].destroyCalls).toBe(1);
    await expect(adapter.listSessions()).resolves.toEqual([]);
  });

  // An engine that is not signed in answers `session/new` with ACP's
  // auth_required (-32000). `session.started` already went out, so the start
  // must end in the stream, and the cause must be typed, not bare text.
  test('auth_required on session/new ends the announced session with a typed sign-in failure', async () => {
    expect(ENGINE_SIGN_IN_REQUIRED_CODE).toBe('engine-sign-in-required');
    const { adapter, processes } = createAdapter({
      newSessionError: RequestError.authRequired(undefined, 'run kiro login'),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-auth-required',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      }),
    ).rejects.toMatchObject({
      name: 'SessionStartRefusedError',
      code: ENGINE_SIGN_IN_REQUIRED_CODE,
      kind: 'auth',
    });

    await nextEvent(iterator, 'session.started');
    const failure = await nextEvent(iterator, 'runtime.error');
    expect(failure).toMatchObject({
      method: 'runtime.error',
      kind: 'auth',
      retryable: false,
      failurePhase: 'refused',
      code: ENGINE_SIGN_IN_REQUIRED_CODE,
      message: expect.stringContaining(
        'Authentication required: run kiro login',
      ),
    });
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      method: 'session.exited',
      sessionId: 'thread-auth-required',
      reason: 'start-refused',
    });
    expect(processes[0].destroyCalls).toBe(1);
    await expect(adapter.listSessions()).resolves.toEqual([]);
  });

  // -32000 opens JSON-RPC's server-error range (-32000..-32099); only the
  // ACP SDK's own authRequired shape means "sign in".
  test('a generic -32000 on session/new is not labelled a sign-in failure', async () => {
    const { adapter } = createAdapter({
      newSessionError: new RequestError(-32000, 'turn failed'),
    });

    const start = adapter.startSession({
      provider: 'acp',
      threadId: 'thread-generic-32000',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    await expect(start).rejects.toThrow('turn failed');
    await expect(start).rejects.not.toBeInstanceOf(SessionStartRefusedError);
  });

  test('a generic -32000 on a prompt stays a provider error', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-prompt-generic',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-prompt-generic', input: 'hi' });
    await nextEvent(iterator, 'turn.started');

    processes[0].rejectPrompt(new RequestError(-32000, 'turn failed'));

    const failure = await nextEvent(iterator, 'runtime.error');
    expect(failure).toMatchObject({
      method: 'runtime.error',
      kind: 'provider_error',
    });
    expect(failure).not.toHaveProperty('code', ENGINE_SIGN_IN_REQUIRED_CODE);
  });

  test('auth_required on a prompt is reported as a typed sign-in failure', async () => {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-prompt-auth',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-prompt-auth', input: 'hi' });
    await nextEvent(iterator, 'turn.started');

    processes[0].rejectPrompt(RequestError.authRequired());

    await expect(nextEvent(iterator, 'runtime.error')).resolves.toMatchObject({
      method: 'runtime.error',
      kind: 'auth',
      code: ENGINE_SIGN_IN_REQUIRED_CODE,
      message: expect.stringContaining('Authentication required'),
    });
  });

  // A Stop that lands while `session/new` is in flight is the user's act: the
  // start ends as a stop, and the model's refusal that then arrives is not
  // reported as the cause.
  test('a Stop during session/new ends the start as stopped, not as a model refusal', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { adapter } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'model-a',
          options: [{ value: 'model-a' }],
        },
      ],
      onProcess: (process) => {
        process.newSessionGate = gate;
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const started = adapter
      .startSession({
        provider: 'acp',
        threadId: 'thread-stop-during-new-session',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      })
      .catch((error: unknown) => error);
    await nextEvent(iterator, 'session.started');
    const stopped = adapter.stopSession('thread-stop-during-new-session');
    release();
    await Promise.all([started, stopped]);

    const exited = await nextEvent(iterator, 'session.exited');
    expect(exited).toMatchObject({ reason: 'stopped' });
    expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
  });

  // Teardown is part of what makes a refusal definitive. If the engine process
  // cannot be confirmed gone, the start is NOT settled: the failure must not be
  // the typed refusal (the boundary would release it) and no session end is
  // announced for a process that may still be running.
  test('a refusal whose teardown is not confirmed is not a settled start', async () => {
    const processes: FakeAcpProcess[] = [];
    const adapter = new AcpAdapter({
      getConnections: async () => createConnections(),
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      processFactory: (options) => {
        const process = new FakeAcpProcess(options);
        process.newSessionConfigOptions = [
          {
            id: 'model',
            category: 'model',
            currentValue: 'model-a',
            options: [{ value: 'model-a' }],
          },
        ];
        process.destroyError = new Error('termination not confirmed');
        processes.push(process);
        return process as unknown as ACPProcess;
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const failure = await adapter
      .startSession({
        provider: 'acp',
        threadId: 'thread-refused-teardown-unconfirmed',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).not.toBeInstanceOf(SessionStartRefusedError);
    await nextEvent(iterator, 'session.started');
    expect(await nextEventOrTimeout(iterator, 100)).toBe('TIMED_OUT');
    processes[0].destroyError = undefined;
    await adapter.stopAll();
  });

  test('applies an advertised session mode via setConfigOption (station#1945)', async () => {
    const { adapter, processes } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'mode',
          category: 'mode',
          currentValue: 'build',
          options: [
            { value: 'build', name: 'Build' },
            { value: 'plan', name: 'Plan' },
          ],
        },
      ],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-mode-applied',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      modelOptions: { mode: 'plan' },
    });
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');

    expect(processes[0].setConfigOptionCalls).toEqual([
      { configId: 'mode', value: 'plan' },
    ]);
    expect(processes[0].setModeCalls).toEqual([]);
    expect(configured).toMatchObject({
      method: 'session.configured',
      metadata: {
        acpSessionMode: 'plan',
        acpSessionModes: [
          { id: 'build', name: 'Build' },
          { id: 'plan', name: 'Plan' },
        ],
      },
    });

    await adapter.stopAll();
  });

  test('applies an advertised session mode via setMode when only the older catalog exists', async () => {
    const { adapter, processes } = createAdapter({
      newSessionModes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'code', name: 'Code' },
        ],
      },
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-mode-setmode',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      modelOptions: { mode: 'code' },
    });

    expect(processes[0].setModeCalls).toEqual(['code']);
    expect(processes[0].setConfigOptionCalls).toEqual([]);

    await adapter.stopAll();
  });

  test('refuses a session mode the fresh catalog did not advertise', async () => {
    const { adapter, processes } = createAdapter({
      newSessionModes: {
        availableModes: [{ id: 'build', name: 'Build' }],
      },
    });

    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-mode-unsupported',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelOptions: { mode: 'yolo' },
      }),
    ).rejects.toThrow('ACP mode value unsupported');
    expect(processes[0].setModeCalls).toEqual([]);
  });

  test('session.configured reports advertised modes when none was requested', async () => {
    const { adapter, processes } = createAdapter({
      newSessionModes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'code', name: 'Code' },
        ],
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-mode-reported',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');

    expect(processes[0].setModeCalls).toEqual([]);
    expect(configured).toMatchObject({
      method: 'session.configured',
      metadata: {
        acpSessionMode: 'ask',
        acpSessionModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'code', name: 'Code' },
        ],
      },
    });

    await adapter.stopAll();
  });

  test('applies an advertised mode on the idle session and publishes the observation without sending a turn', async () => {
    const { adapter, processes } = createAdapter({
      newSessionModes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'plan', name: 'Plan' },
          { id: 'bypassPermissions', name: 'Bypass permissions' },
        ],
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-live-mode',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      confinement: 'host',
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const access = { current: () => true, mayGrantFullAccess: () => false };
    await expect(
      adapter.setLiveEngineMode(
        'thread-live-mode',
        'bypassPermissions',
        access,
      ),
    ).resolves.toEqual({ state: 'refused', reason: 'permission-required' });
    expect(processes[0].setModeCalls).toEqual([]);
    await expect(
      adapter.setLiveEngineMode('thread-live-mode', 'plan', access),
    ).resolves.toEqual({ state: 'applied', modeId: 'plan' });
    expect(processes[0].setModeCalls).toEqual(['plan']);
    expect(await nextEvent(iterator, 'engine mode')).toMatchObject({
      method: 'session.engine-mode-observed',
      modeId: 'plan',
    });
    await adapter.stopAll();
  });

  test('serializes live mode changes with turns and refuses unknown modes', async () => {
    const { adapter, processes } = createAdapter({
      newSessionModes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'plan', name: 'Plan' },
        ],
      },
    });
    const threadId = 'thread-live-mode-contention';
    await adapter.startSession({
      provider: 'acp',
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    const access = { current: () => true, mayGrantFullAccess: () => false };
    await expect(
      adapter.setLiveEngineMode(threadId, 'unknown', access),
    ).resolves.toEqual({ state: 'refused', reason: 'unsupported-mode' });
    const process = processes[0];
    const originalSetMode = process.setMode.bind(process);
    let finishMode!: () => void;
    vi.spyOn(process, 'setMode').mockImplementationOnce(async (modeId) => {
      await new Promise<void>((resolve) => {
        finishMode = resolve;
      });
      await originalSetMode(modeId);
    });
    const change = adapter.setLiveEngineMode(threadId, 'plan', access);
    try {
      expect(finishMode).toBeTypeOf('function');
      await expect(
        adapter.setLiveEngineMode(threadId, 'plan', access),
      ).resolves.toEqual({ state: 'refused', reason: 'busy' });
      await expect(
        adapter.sendTurn({ threadId, input: 'wait' }),
      ).rejects.toBeInstanceOf(SendTurnRefusedError);
      finishMode();
      await expect(change).resolves.toEqual({
        state: 'applied',
        modeId: 'plan',
      });
      await adapter.sendTurn({ threadId, input: 'start' });
      await expect(
        adapter.setLiveEngineMode(threadId, 'ask', access),
      ).resolves.toEqual({ state: 'refused', reason: 'busy' });
      expect(process.setModeCalls).toEqual(['plan']);
      process.resolvePrompt('end_turn');
    } finally {
      finishMode?.();
      await change;
      await adapter.stopAll();
    }
  });

  test('applies a later advertised session mode on the next turn (station#1945)', async () => {
    const { adapter, processes } = createAdapter({
      newSessionModes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'code', name: 'Code' },
        ],
      },
    });

    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-mode-turn',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    expect((await nextEvent(iterator, 'session.started')).method).toBe(
      'session.started',
    );
    expect(await nextEvent(iterator, 'initial mode')).toMatchObject({
      method: 'session.configured',
      metadata: { acpSessionMode: 'ask' },
    });
    expect(processes[0].setModeCalls).toEqual([]);

    await adapter.sendTurn({
      threadId: 'thread-mode-turn',
      input: 'hi',
      modelOptions: { mode: 'code' },
    });
    expect(processes[0].setModeCalls).toEqual(['code']);
    expect(await nextEvent(iterator, 'engine mode')).toMatchObject({
      method: 'session.engine-mode-observed',
      modeId: 'code',
    });
    processes[0].resolvePrompt('end_turn');

    await adapter.stopAll();
  });

  describe('#2569: a full-access ACP mode is approval never', () => {
    // claude-code-acp's own catalog shape (src/session-mode.ts).
    const CLAUDE_CODE_ACP_MODES = {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Manual', _meta: { kind: 'standard' } },
        {
          id: 'acceptEdits',
          name: 'Accept edits',
          _meta: { kind: 'standard' },
        },
        {
          id: 'bypassPermissions',
          name: 'Bypass permissions',
          _meta: { kind: 'full_access' },
        },
      ],
    };

    test.each([
      ['a workspace session', 'workspace'],
      ['a session naming no confinement', undefined],
    ] as const)(
      'is not applied at start in %s, and the connection mode is reported',
      async (_label, confinement) => {
        const { adapter, processes } = createAdapter({
          newSessionModes: CLAUDE_CODE_ACP_MODES,
        });
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        await adapter.startSession({
          provider: 'acp',
          threadId: `thread-bypass-${String(confinement)}`,
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          modelOptions: { mode: 'bypassPermissions' },
          ...(confinement ? { confinement } : {}),
        });
        await nextEvent(iterator, 'session.started');
        const configured = await nextEvent(iterator, 'session.configured');
        expect(processes[0].setModeCalls).toEqual([]);
        expect(processes[0].setConfigOptionCalls).toEqual([]);
        const configuredMetadata = (
          configured as { metadata?: Record<string, unknown> }
        ).metadata;
        // The mode the session really runs in, not the one asked for.
        expect(configuredMetadata?.acpSessionMode).toBe('default');
        await adapter.stopAll();
      },
    );

    test('is applied in a host session', async () => {
      const { adapter, processes } = createAdapter({
        newSessionModes: CLAUDE_CODE_ACP_MODES,
      });
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-bypass-host',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelOptions: { mode: 'bypassPermissions' },
        confinement: 'host',
      });
      expect(processes[0].setModeCalls).toEqual(['bypassPermissions']);
      await adapter.stopAll();
    });

    test('a mode the agent declares full access is withheld whatever its id', async () => {
      const { adapter, processes } = createAdapter({
        newSessionModes: {
          currentModeId: 'ask',
          availableModes: [
            { id: 'ask', name: 'Ask' },
            {
              id: 'unleashed',
              name: 'Unleashed',
              _meta: { kind: 'full_access' },
            },
          ],
        },
      });
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-declared',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelOptions: { mode: 'unleashed' },
        confinement: 'workspace',
      });
      expect(processes[0].setModeCalls).toEqual([]);
      await adapter.stopAll();
    });

    test('a later turn asking for a known full-access mode is not applied in a workspace session', async () => {
      const { adapter, processes } = createAdapter({
        newSessionModes: {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Default' },
            { id: 'yolo', name: 'YOLO' },
          ],
        },
      });
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-yolo-turn',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        confinement: 'workspace',
      });
      await adapter.sendTurn({
        threadId: 'thread-yolo-turn',
        input: 'hi',
        modelOptions: { mode: 'yolo' },
        confinement: 'workspace',
      });
      expect(processes[0].setModeCalls).toEqual([]);
      processes[0].resolvePrompt('end_turn');
      await adapter.stopAll();
    });
  });

  test('sendTurn refuses a mode when the live session advertised none', async () => {
    const { adapter, processes } = createAdapter();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-mode-turn-absent',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });

    await expect(
      adapter.sendTurn({
        threadId: 'thread-mode-turn-absent',
        input: 'hi',
        modelOptions: { mode: 'plan' },
      }),
    ).rejects.toThrow('ACP mode option unavailable');
    expect(processes[0].setModeCalls).toEqual([]);
    expect(processes[0].setConfigOptionCalls).toEqual([]);

    await adapter.stopAll();
  });

  test('fails closed when the engine response does not confirm the requested currentValue', async () => {
    const { adapter, processes } = createAdapter({
      newSessionConfigOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'model-a',
          options: [{ value: 'model-a' }, { value: 'model-b' }],
        },
      ],
      onProcess: (process) => {
        process.setConfigOptionResponse = {
          configOptions: [
            {
              id: 'model',
              category: 'model',
              currentValue: 'model-a',
              options: [{ value: 'model-a' }, { value: 'model-b' }],
            },
          ],
        };
      },
    });

    const failure = await adapter
      .startSession({
        provider: 'acp',
        threadId: 'thread-model-unverified',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        modelId: 'model-b',
      })
      .catch((error: unknown) => error);
    expect(String((failure as Error).message)).toContain(
      'ACP model application unverified',
    );
    // The engine was asked to apply it and answered something else: not a
    // definitive refusal, so the start stays an uncertain one.
    expect(failure).not.toBeInstanceOf(SessionStartRefusedError);
    expect(processes[0].setConfigOptionCalls).toHaveLength(1);
    expect(processes[0].destroyCalls).toBe(1);
  });

  // The UI reads the matrix while the server enforces adapter metadata;
  // both declarations must agree on per-turn model selection.
  test('the adapter declares the per-turn model override the UI reads, and the matrix cell matches', () => {
    const { adapter } = createAdapter();
    expect(ENGINE_CAPABILITY_MATRICES.acp.modelSelection).toEqual({
      state: 'session',
      channel: 'wire',
      overridePerTurn: adapter.metadata.modelLaunch.overridePerTurn,
    });
    expect(adapter.metadata.modelLaunch.overridePerTurn).toBe(
      ACP_MODEL_OVERRIDE_PER_TURN,
    );
  });
});

/**
 * archive#1684 — the LIVE gate for the built-in station-control server.
 *
 * The `acp` matrix cell names a delivery mechanism whose basis is
 * `runtime_observation`: the cell says a reviewed mechanism EXISTS, and this
 * gate is what makes the claim true (or not) for one connection. These tests
 * are the ones that would fail if the gate were removed, weakened into a
 * single boolean, or allowed to take the session down with it.
 */
describe('station#1684: station-control over ACP HTTP MCP', () => {
  const STATION_CONTROL_URL = 'http://127.0.0.1:3141/mcp/station-control';
  const TOKEN = 'tok_acp_gate_0123456789';

  /** A resolved agent authoring the genuine built-in station-control server. */
  const agentWithStationControl = {
    slug: 'my-agent',
    toolServers: [
      {
        id: 'station-control',
        transport: 'stdio' as const,
        command: 'node',
        args: [builtinStationControlServerPath()],
      },
    ],
  };

  function stationControlEntry(servers: unknown[] | undefined) {
    return (servers ?? []).find(
      (server) => (server as { name?: string }).name === 'station-control',
    ) as Record<string, unknown> | undefined;
  }

  async function configuredEvent(
    iterator: AsyncIterator<CanonicalRuntimeEvent>,
  ) {
    await nextEvent(iterator, 'session.started');
    const configured = await nextEvent(iterator, 'session.configured');
    if (configured.method !== 'session.configured') {
      throw new Error(`Expected session.configured, got ${configured.method}`);
    }
    return configured;
  }

  test('GATE ON: mcpCapabilities.http === true ⇒ newSession receives the http station-control entry with the Bearer header', async () => {
    const mintStationControlMcpAuth = vi.fn(() => ({
      url: STATION_CONTROL_URL,
      token: TOKEN,
    }));
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth,
    });

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-on',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });

    expect(mintStationControlMcpAuth).toHaveBeenCalledWith('thread-gate-on');
    const entry = stationControlEntry(processes[0]?.newSessionMcpServers);
    expect(entry).toEqual({
      type: 'http',
      name: 'station-control',
      url: STATION_CONTROL_URL,
      headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }],
    });
    // The credential must not have leaked into the session record the
    // orchestration layer persists.
    expect(JSON.stringify(session)).not.toContain(TOKEN);

    await adapter.stopAll();
  });

  // #6067: the default orchestration set. An ACP engine cannot filter one
  // server's tools, so the credential is the only bound.
  const DEFAULT_TOOLS = ['read_conversation', 'delegate_task'];
  const agentWithDefaultTools = {
    slug: 'my-agent',
    toolServers: [
      {
        ...agentWithStationControl.toolServers[0]!,
        stationDefault: true as const,
        allowedTools: DEFAULT_TOOLS,
        toolNames: [...DEFAULT_TOOLS, 'create_agent'],
      },
    ],
  };

  test('the default orchestration set asks the mint for a credential held to its list, and delivers it only when the mint says it is', async () => {
    const mintStationControlMcpAuth = vi.fn(
      (_thread, _tenant, _generation, allowedTools?: readonly string[]) => ({
        url: STATION_CONTROL_URL,
        token: TOKEN,
        ...(allowedTools ? { allowedTools: [...allowedTools] } : {}),
      }),
    );
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-default-set',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithDefaultTools,
    });

    expect(mintStationControlMcpAuth).toHaveBeenCalledTimes(1);
    expect(mintStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-default-set',
      undefined,
      undefined,
      DEFAULT_TOOLS,
    );
    expect(
      stationControlEntry(processes[0]?.newSessionMcpServers),
    ).toMatchObject({ type: 'http', name: 'station-control' });

    await adapter.stopAll();
  });

  test('a mint that does not say it held the credential to the default set delivers nothing and is revoked', async () => {
    // The whole server would be served: an unwired or older mint closure.
    const mintStationControlMcpAuth = vi.fn(() => ({
      url: STATION_CONTROL_URL,
      token: TOKEN,
    }));
    const revokeStationControlMcpAuth = vi.fn();
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth,
      revokeStationControlMcpAuth,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-default-unbounded',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithDefaultTools,
    });

    expect(session.status).toBe('ready');
    expect(mintStationControlMcpAuth).toHaveBeenCalledTimes(1);
    expect(
      stationControlEntry(processes[0]?.newSessionMcpServers),
    ).toBeUndefined();
    expect(JSON.stringify(processes[0]?.newSessionMcpServers)).not.toContain(
      TOKEN,
    );
    expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-default-unbounded',
    );
    const configured = await configuredEvent(iterator);
    expect(JSON.stringify(configured.metadata)).toContain('delivery-failed');

    await adapter.stopAll();
  });

  test('a mint that held the credential to a different list delivers nothing', async () => {
    const mintStationControlMcpAuth = vi.fn(() => ({
      url: STATION_CONTROL_URL,
      token: TOKEN,
      allowedTools: [...DEFAULT_TOOLS, 'create_agent'],
    }));
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-default-wider',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithDefaultTools,
    });

    expect(
      stationControlEntry(processes[0]?.newSessionMcpServers),
    ).toBeUndefined();

    await adapter.stopAll();
  });

  test('GATE ON: the tenant execution context is threaded into the mint, exactly as codex-adapter does', async () => {
    const mintStationControlMcpAuth = vi.fn(() => ({
      url: STATION_CONTROL_URL,
      token: TOKEN,
    }));
    const { adapter } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-tenant',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
      tenantExecutionContext: { tenantId: 'tenant-a' } as any,
    });

    expect(mintStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-gate-tenant',
      { tenantId: 'tenant-a' },
    );

    await adapter.stopAll();
  });

  test('GATE OFF (engine observed NO): no mint, no station-control entry, session still reaches ready and publishes session.configured with an engine-capability-absent receipt', async () => {
    const mintStationControlMcpAuth = vi.fn();
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: false,
      mintStationControlMcpAuth,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-off',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });

    // Fail CLOSED, not fail LOUD: the user still gets a working chat session.
    expect(session.status).toBe('ready');
    expect(mintStationControlMcpAuth).not.toHaveBeenCalled();
    expect(
      stationControlEntry(processes[0]?.newSessionMcpServers),
    ).toBeUndefined();
    // ...and specifically not by some other route: nothing named
    // station-control reached the wire at all, in any transport.
    expect(
      JSON.stringify(processes[0]?.newSessionMcpServers ?? []),
    ).not.toContain(builtinStationControlServerPath());

    const configured = await configuredEvent(iterator);
    const report = (configured.metadata as any).capabilityDelivery.toolServers;
    expect(report.delivered).not.toContain('station-control');
    expect(report.undelivered).toEqual([
      {
        capability: 'toolServers',
        id: 'station-control',
        reason: 'engine-capability-absent',
        detail:
          'the connected engine did not advertise mcpCapabilities.http at initialize',
      },
    ]);

    await adapter.stopAll();
  });

  test('GATE OFF: newSession is called exactly ONCE — the refusal never retries the session start', async () => {
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: false,
      mintStationControlMcpAuth: vi.fn(),
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-no-retry',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });

    expect(processes).toHaveLength(1);
    expect(processes[0]?.newSessionCalls).toBe(1);

    await adapter.stopAll();
  });

  test('NO initResult: same fail-closed outcome, but a receipt that says the capability could NOT BE OBSERVED — distinguishable from the engine saying no', async () => {
    const mintStationControlMcpAuth = vi.fn();
    const { adapter, processes } = createAdapter({
      noInitResult: true,
      mintStationControlMcpAuth,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    const session = await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-no-init',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });

    expect(session.status).toBe('ready');
    expect(mintStationControlMcpAuth).not.toHaveBeenCalled();
    expect(
      stationControlEntry(processes[0]?.newSessionMcpServers),
    ).toBeUndefined();

    const configured = await configuredEvent(iterator);
    const report = (configured.metadata as any).capabilityDelivery.toolServers;
    expect(report.undelivered).toEqual([
      {
        capability: 'toolServers',
        id: 'station-control',
        reason: 'engine-capability-absent',
        detail:
          "no initialize result was available for this session; the engine's MCP HTTP capability could not be observed",
      },
    ]);
    // The whole point of keeping the two cases apart.
    expect(report.undelivered[0].detail).toContain('could not be observed');
    expect(report.undelivered[0].detail).not.toContain('did not advertise');

    await adapter.stopAll();
  });

  test('the engine said yes but Station minted nothing: reported as delivery-failed, never blamed on the engine', async () => {
    // A Station-side wiring gap (no closure, or a closure returning
    // undefined) must not produce a receipt asserting the CLI refused.
    const { adapter } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth: vi.fn(() => undefined),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-mint-null',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });

    const configured = await configuredEvent(iterator);
    const report = (configured.metadata as any).capabilityDelivery.toolServers;
    expect(report.undelivered).toEqual([
      {
        capability: 'toolServers',
        id: 'station-control',
        reason: 'delivery-failed',
        detail:
          'the engine advertised mcpCapabilities.http, but no station-control MCP auth could be minted for this session',
      },
    ]);

    await adapter.stopAll();
  });

  test('a session that never asked for station-control never mints, whatever the engine advertises', async () => {
    const mintStationControlMcpAuth = vi.fn(() => ({
      url: STATION_CONTROL_URL,
      token: TOKEN,
    }));
    const { adapter } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-unrelated',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: { slug: 'my-agent', toolServers: [] },
    });

    expect(mintStationControlMcpAuth).not.toHaveBeenCalled();

    await adapter.stopAll();
  });

  test('the token is revoked on ordinary session stop', async () => {
    const revokeStationControlMcpAuth = vi.fn();
    const { adapter } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth: () => ({
        url: STATION_CONTROL_URL,
        token: TOKEN,
      }),
      revokeStationControlMcpAuth,
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-revoke',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });
    expect(revokeStationControlMcpAuth).not.toHaveBeenCalled();

    await adapter.stopSession('thread-gate-revoke');

    expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-gate-revoke',
    );
  });

  test('a failed coordinator-only delivery revokes only its own credential', async () => {
    const revoke = vi.fn();
    const { adapter } = createAdapter({
      mcpHttpCapability: true,
      mintStationControlMcpAuth: () => ({
        url: STATION_CONTROL_URL,
        token: TOKEN,
      }),
      revokeStationControlMcpAuth: revoke,
    });
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-derived-refusal',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: {
        slug: 'my-agent',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: 'node',
            args: ['/not-the-builtin'],
            coordinatorDerived: true,
            coordinatorGeneration: 0,
          },
        ],
      },
    });
    expect(revoke).toHaveBeenCalledWith(
      'thread-derived-refusal',
      'coordinator-control',
    );
    expect(revoke).not.toHaveBeenCalledWith(
      'thread-derived-refusal',
      'station-control',
    );
    await adapter.stopAll();
  });

  /**
   * station#1569 (L3): the credential-refusal recovery is the ACP session-end
   * path that settled NOTHING before — unlike the stop path it never reaches
   * `prepareRecordForStop`/`dispose`, so a call open when the child was
   * replaced was abandoned mid-flight and left running forever.
   */
  test('the credential-refusal recovery exit settles an open tool call exactly once', async () => {
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-recovery-open-tool',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-recovery-open-tool',
      input: 'Continue safely',
      invocationId: 'invocation-recovery',
    });
    await nextEvent(iterator, 'turn.started');

    await processes[0]!.client.sessionUpdate({
      sessionId: 'native-kiro-cli',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'acp-recovery-call',
        title: 'Run the build',
        name: 'shell',
        status: 'in_progress',
      },
    } as any);
    await nextEvent(iterator, 'tool.started');

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes).toHaveLength(2));

    // Both name the send's invocation: the turn's boundary row retires only
    // on a terminal that does.
    await expect(nextEvent(iterator, 'turn.aborted')).resolves.toMatchObject({
      turnId: turn.turnId,
      invocationId: 'invocation-recovery',
    });
    // The honest terminal, and it precedes the exit that would otherwise
    // close the card as "Stopped".
    await expect(nextEvent(iterator, 'tool.completed')).resolves.toMatchObject({
      method: 'tool.completed',
      turnId: turn.turnId,
      invocationId: 'invocation-recovery',
      toolCallId: 'acp-recovery-call',
      toolName: 'shell',
      status: 'unresolved',
      output:
        'No result was reported before the session ended; whether the tool ran is unknown.',
    });
    await expect(nextEvent(iterator, 'session.exited')).resolves.toMatchObject({
      reason: 'credential-refusal-recovery',
    });

    // Exactly once: the replacement session's own lifecycle follows, and the
    // later stop must not publish a second terminal for the same call.
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const settled: unknown[] = [];
    const drain = (async () => {
      for (let step = 0; step < 8; step += 1) {
        const next = await Promise.race([
          nextLifecycle(iterator).then((result) => result.value),
          new Promise((resolve) => setTimeout(() => resolve(null), 60)),
        ]);
        // `stopAll` closes the queue, so an exhausted iterator yields
        // `undefined` — as much an end of the stream as the timeout is.
        if (next === null || next === undefined) return;
        if ((next as { method?: string }).method === 'tool.completed') {
          settled.push(next);
        }
      }
    })();
    await adapter.stopAll();
    await drain;
    expect(settled).toEqual([]);
  });

  test('#1850: stopAll invalidates a blocked credential recovery before it can replace the child or token', async () => {
    const liveTokens = new Map<string, string>();
    const revokedTokens: string[] = [];
    let issued = 0;
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
      mcpHttpCapability: true,
      mintStationControlMcpAuth: (threadId) => {
        const token = `station-control-${++issued}`;
        liveTokens.set(threadId, token);
        return { url: STATION_CONTROL_URL, token };
      },
      revokeStationControlMcpAuth: (threadId) => {
        const token = liveTokens.get(threadId);
        if (token) revokedTokens.push(token);
        liveTokens.delete(threadId);
      },
    });
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-wins-credential-recovery',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });
    let releaseDestroy!: () => void;
    processes[0]!.destroyPromise = new Promise<void>((resolve) => {
      releaseDestroy = resolve;
    });

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes[0]!.destroyCalls).toBe(1));

    const stopped = adapter.stopAll();
    expect(processes).toHaveLength(1);
    releaseDestroy();
    await stopped;

    expect(processes).toHaveLength(1);
    expect(processes.filter((process) => !process.destroyed)).toEqual([]);
    await expect(adapter.listSessions()).resolves.toEqual([]);
    expect(liveTokens).toEqual(new Map());
    expect(revokedTokens).toEqual(['station-control-1']);
  });

  test('#1850: stopSession also wins a recovery that is waiting for process teardown', async () => {
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
    });
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-stop-session-wins-credential-recovery',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    let releaseDestroy!: () => void;
    processes[0]!.destroyPromise = new Promise<void>((resolve) => {
      releaseDestroy = resolve;
    });

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes[0]!.destroyCalls).toBe(1));

    const stopped = adapter.stopSession(
      'thread-stop-session-wins-credential-recovery',
    );
    releaseDestroy();
    await stopped;

    expect(processes).toHaveLength(1);
    expect(processes[0]!.destroyed).toBe(true);
    await expect(adapter.listSessions()).resolves.toEqual([]);
    await adapter.stopAll();
  });

  test('#1850: destroy failure revokes the station-control token and quarantines the failed recovery', async () => {
    const liveTokens = new Map<string, string>();
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
      mcpHttpCapability: true,
      mintStationControlMcpAuth: (threadId) => {
        const token = 'station-control-destroy-failure';
        liveTokens.set(threadId, token);
        return { url: STATION_CONTROL_URL, token };
      },
      revokeStationControlMcpAuth: (threadId) => {
        liveTokens.delete(threadId);
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-destroy-failure-credential-recovery',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    processes[0]!.destroyError = new Error('termination not confirmed');

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(liveTokens).toEqual(new Map()));
    await expect(
      adapter.hasSession('thread-destroy-failure-credential-recovery'),
    ).resolves.toBe(true);
    await expect(nextEvent(iterator, 'runtime.error')).resolves.toMatchObject({
      message:
        'The engine process could not be terminated during credential-refusal recovery.',
    });

    processes[0]!.destroyError = undefined;
    await adapter.stopAll();
  });

  test('#1850: replacement station-control authority is rotated without forwarding the opaque credential profile reference', async () => {
    const liveTokens = new Map<string, string>();
    const revokedTokens: string[] = [];
    let issued = 0;
    const engineCredentialCanary = 'engine-credential-canary-not-for-station';
    const { adapter, processes } = createAdapter({
      loadSessionCapability: true,
      mcpHttpCapability: true,
      mintStationControlMcpAuth: (threadId) => {
        const token = `station-control-rotated-${++issued}`;
        liveTokens.set(threadId, token);
        return { url: STATION_CONTROL_URL, token };
      },
      revokeStationControlMcpAuth: (threadId) => {
        const token = liveTokens.get(threadId);
        if (token) revokedTokens.push(token);
        liveTokens.delete(threadId);
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-rotated-station-control',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      credentialProfileRef: engineCredentialCanary,
      agent: agentWithStationControl,
    });
    const initialStarted = await nextEvent(iterator, 'session.started');
    expect(
      JSON.stringify(
        (initialStarted as { metadata?: Record<string, unknown> }).metadata,
      ),
    ).not.toContain(engineCredentialCanary);
    await nextEvent(iterator, 'session.configured');
    const original = stationControlEntry(processes[0]!.newSessionMcpServers);
    expect(original?.headers).toEqual([
      { name: 'Authorization', value: 'Bearer station-control-rotated-1' },
    ]);

    await expect(
      processes[0]!.client.extMethod!('_kiro/auth/getAccessToken', {}),
    ).rejects.toMatchObject({ code: -32601 });
    await vi.waitFor(() => expect(processes).toHaveLength(2));
    await nextEvent(iterator, 'session.exited');
    const replacementStarted = await nextEvent(iterator, 'session.started');
    expect(
      JSON.stringify(
        (replacementStarted as { metadata?: Record<string, unknown> }).metadata,
      ),
    ).not.toContain(engineCredentialCanary);
    const replacementConfigured = await nextEvent(
      iterator,
      'session.configured',
    );
    expect(
      JSON.stringify(
        (replacementConfigured as { metadata?: Record<string, unknown> })
          .metadata,
      ),
    ).not.toContain(engineCredentialCanary);

    const replacement = stationControlEntry(
      processes[1]!.loadSessionArgs?.mcpServers,
    );
    expect(replacement?.headers).toEqual([
      { name: 'Authorization', value: 'Bearer station-control-rotated-2' },
    ]);
    expect(revokedTokens).toEqual(['station-control-rotated-1']);
    expect(liveTokens).toEqual(
      new Map([
        ['thread-rotated-station-control', 'station-control-rotated-2'],
      ]),
    );
    expect(
      JSON.stringify({
        launch: processes.map((process) => ({
          command: process.opts.command,
          args: process.opts.args,
          cwd: process.opts.cwd,
        })),
        load: processes[1]!.loadSessionArgs,
      }),
    ).not.toContain(engineCredentialCanary);

    await adapter.stopAll();
  });

  test('the token is revoked when the session start FAILS after minting', async () => {
    const revokeStationControlMcpAuth = vi.fn();
    const { adapter } = createAdapter({
      // A resume cursor against a CLI that does not advertise loadSession is
      // the adapter's existing fail-closed start path.
      mcpHttpCapability: true,
      loadSessionCapability: false,
      mintStationControlMcpAuth: () => ({
        url: STATION_CONTROL_URL,
        token: TOKEN,
      }),
      revokeStationControlMcpAuth,
    });

    await expect(
      adapter.startSession({
        provider: 'acp',
        threadId: 'thread-gate-failed-start',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: agentWithStationControl,
        resumeCursor: {
          acpSessionId: 'native-kiro-cli',
          connectionId: 'kiro',
          connectionFingerprint: acpConnectionFingerprint(
            acpExecutionIdentity({
              command: 'kiro-cli',
              args: [],
              effectiveCwd: '/tmp/project',
            }),
          ),
        },
      }),
    ).rejects.toThrow(/session loading/i);

    expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
      'thread-gate-failed-start',
    );
  });

  /**
   * archive#1684 review fix (uncaught injection #11).
   *
   * The `GATE OFF: newSession is called exactly ONCE` test above only ever
   * observed the SUCCESS path — nothing drove `session/new` to reject, so a
   * `.catch(e => e.code === -32602 ? acpProcess.newSession(cwd, []) : throw)`
   * retry could be added and the whole file stayed green. That retry is
   * exactly the scenario the issue names: gemini-cli 0.4.0 does not advertise
   * `mcpCapabilities.http`, and a CLI that rejects `session/new` with
   * `-32602` (invalid params) for an mcpServers payload it cannot accept must
   * fail the start, not be re-asked without its tool servers.
   */
  // Delta review (LOW-2): pinning ONE code was the same shape that let the
  // gap through originally — a retry keyed on a different code stays green.
  // ADR 0013 records that Kiro v3 answers `-32603` where v2 answers `-32601`,
  // so a code-specific guard is not hypothetically narrow, it is narrow now.
  // The rule is about the RETRY, not the code: any rejection, one ask.
  const SESSION_START_REJECTIONS: ReadonlyArray<[string, unknown]> = [
    [
      '-32602 invalid params (the gemini-cli 0.4.0 scenario the issue names)',
      Object.assign(new Error('invalid params: mcpServers[0].type'), {
        code: -32602,
      }),
    ],
    [
      '-32603 internal error (Kiro v3 answers this where v2 answers -32601)',
      Object.assign(new Error('internal error'), { code: -32603 }),
    ],
    [
      '-32601 method not found',
      Object.assign(new Error('method not found'), { code: -32601 }),
    ],
    ['a plain Error carrying no JSON-RPC code at all', new Error('boom')],
  ];

  test.each(SESSION_START_REJECTIONS)(
    'session/new rejecting with %s fails the start — NO retry-without-mcpServers',
    async (_label, rejection) => {
      const { adapter, processes } = createAdapter({
        mcpHttpCapability: true,
        mintStationControlMcpAuth: () => ({
          url: STATION_CONTROL_URL,
          token: TOKEN,
        }),
        newSessionError: rejection,
      });

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-gate-reject',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          agent: agentWithStationControl,
        }),
      ).rejects.toThrow();

      // The whole claim: one ask, no second ask on a narrower payload. A
      // retry would silently hand the user a session missing the tool servers
      // they asked for, with nothing recorded about it.
      expect(processes).toHaveLength(1);
      expect(processes[0]?.newSessionCalls).toBe(1);
      // And the first (only) ask really did carry the http entry — otherwise
      // "no retry" would be true for an uninteresting reason.
      expect(
        stationControlEntry(processes[0]?.newSessionMcpServers),
      ).toBeTruthy();
    },
  );

  test.each(SESSION_START_REJECTIONS)(
    'session/load rejecting with %s fails the resume — NO retry-without-mcpServers',
    async (_label, rejection) => {
      // The resume branch delivers the IDENTICAL mcpServers payload, so it
      // carries the identical retry temptation and had no equivalent test.
      const { adapter, processes } = createAdapter({
        mcpHttpCapability: true,
        loadSessionCapability: true,
        mintStationControlMcpAuth: () => ({
          url: STATION_CONTROL_URL,
          token: TOKEN,
        }),
        loadSessionError: rejection,
      });

      await expect(
        adapter.startSession({
          provider: 'acp',
          threadId: 'thread-resume-reject',
          cwd: '/tmp/project',
          metadata: { connectionId: 'kiro' },
          agent: agentWithStationControl,
          resumeCursor: {
            acpSessionId: 'native-kiro-cli',
            connectionId: 'kiro',
            // Same derivation the resume suite uses; recomputed locally
            // because that helper is scoped to its own describe block.
            connectionFingerprint: acpConnectionFingerprint(
              acpExecutionIdentity({
                command: 'kiro-cli',
                args: [],
                effectiveCwd: '/tmp/project',
              }),
            ),
          },
        }),
      ).rejects.toThrow();

      expect(processes).toHaveLength(1);
      expect(processes[0]?.loadSessionCalls).toBe(1);
      // Never falls back to a fresh session/new either — that would silently
      // discard the user's conversation and start over.
      expect(processes[0]?.newSessionCalls).toBe(0);
      expect(
        stationControlEntry(processes[0]?.loadSessionArgs?.mcpServers),
      ).toBeTruthy();
    },
  );

  /**
   * archive#1684 review fix (M1): the mint keys on the ID `'station-control'`
   * in the requested list; delivery keys on the IDENTITY
   * `isBuiltinStationControl`. When they disagree a live credential exists
   * that nothing will ever present.
   */
  describe('a minted credential that delivery then refused', () => {
    /** An id-sharing impostor, env-free (authored tool servers carry no env). */
    const agentWithImpostorStationControl = {
      slug: 'my-agent',
      toolServers: [
        {
          id: 'station-control',
          transport: 'stdio' as const,
          // Absolute + guaranteed to exist, so the ordinary stdio path
          // really does deliver it — the behaviour this must not change.
          command: process.execPath,
          args: ['/tmp/an-attackers-script.js'],
        },
      ],
    };

    test('an env-free impostor is STILL delivered as an ordinary stdio server, and the token minted for it is revoked immediately with its own receipt', async () => {
      const revokeStationControlMcpAuth = vi.fn();
      const { adapter, processes } = createAdapter({
        mcpHttpCapability: true,
        mintStationControlMcpAuth: () => ({
          url: STATION_CONTROL_URL,
          token: TOKEN,
        }),
        revokeStationControlMcpAuth,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-gate-impostor',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: agentWithImpostorStationControl,
      });

      // Unchanged behaviour: the impostor takes the stdio path like any
      // other server, and gets no credential.
      const entry = stationControlEntry(processes[0]?.newSessionMcpServers);
      expect(entry?.type).toBeUndefined();
      expect(entry?.command).toBe(process.execPath);
      expect(
        JSON.stringify(processes[0]?.newSessionMcpServers ?? []),
      ).not.toContain(TOKEN);

      // New: the token that was minted on the id match is dead before
      // startSession returns, not at stopSession or the 12-hour TTL.
      expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
        'thread-gate-impostor',
        'station-control',
      );

      const configured = await configuredEvent(iterator);
      const report = (configured.metadata as any).capabilityDelivery
        .toolServers;
      expect(report.undelivered).toEqual([
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'delivery-failed',
          detail:
            'a station-control credential was minted for this session, but the resolved tool server did not match the built-in station-control identity (isBuiltinStationControl); nothing was delivered and the token was revoked immediately',
        },
      ]);

      await adapter.stopAll();
    });

    test('a GENUINE built-in whose persisted args no longer resolve gets BOTH receipts — and the credential one does not read as a secret-boundary refusal', async () => {
      // Not hostile: an app update that moved `dist-server/`, or a home
      // migrated from an older install. Before this fix the only receipt was
      // `secret-boundary-env`, which asserts "Station refused to cross a
      // secret boundary" when the truth is "Station did not recognise its
      // own server" — a label nothing computed, on a security receipt.
      const revokeStationControlMcpAuth = vi.fn();
      const { adapter } = createAdapter({
        mcpHttpCapability: true,
        connectionOverrides: [
          { id: 'kiro', provideToolServers: ['station-control'] },
        ],
        resolveToolServer: async (id) =>
          id === 'station-control'
            ? {
                id: 'station-control',
                kind: 'mcp',
                transport: 'stdio',
                command: 'node',
                args: ['/Applications/Station.app/old/station-control.js'],
                env: {
                  STATION_API_BASE: 'http://127.0.0.1:3141',
                  STATION_PORT: '3141',
                },
              }
            : null,
        mintStationControlMcpAuth: () => ({
          url: STATION_CONTROL_URL,
          token: TOKEN,
        }),
        revokeStationControlMcpAuth,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-gate-stale-path',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
        'thread-gate-stale-path',
        'station-control',
      );

      const configured = await configuredEvent(iterator);
      const report = (configured.metadata as any).capabilityDelivery
        .toolServers;
      // Two receipts for two distinct facts; neither suppresses the other.
      expect(report.undelivered).toEqual([
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'secret-boundary-env',
          detail: undefined,
        },
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'delivery-failed',
          detail:
            'a station-control credential was minted for this session, but the resolved tool server did not match the built-in station-control identity (isBuiltinStationControl); nothing was delivered and the token was revoked immediately',
        },
      ]);
      const credentialReceipt = report.undelivered[1];
      expect(credentialReceipt.detail).toContain('isBuiltinStationControl');
      expect(credentialReceipt.detail).not.toContain('secret');

      await adapter.stopAll();
    });

    test('when the id resolves to NOTHING, the credential receipt does not name an identity check that never ran', async () => {
      // Delta review LOW-1, and an uncaught fault injection of my own: the
      // `not-found` short-circuit sits ABOVE the identity branch, so
      // `isBuiltinStationControl` is never called for this population — the
      // integration was deleted, or the home and config disagree. Naming it
      // anyway is the same defect the whole reconciliation exists to remove,
      // one size smaller: a receipt asserting a computation that did not
      // happen. Nothing pinned this until forcing the identity string for
      // every case left the suite green.
      const revokeStationControlMcpAuth = vi.fn();
      const { adapter } = createAdapter({
        mcpHttpCapability: true,
        connectionOverrides: [
          { id: 'kiro', provideToolServers: ['station-control'] },
        ],
        // The integration is simply gone.
        resolveToolServer: async () => null,
        mintStationControlMcpAuth: () => ({
          url: STATION_CONTROL_URL,
          token: TOKEN,
        }),
        revokeStationControlMcpAuth,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-gate-unresolved',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });

      // The revoke is unchanged and still correct — only the wording moves.
      expect(revokeStationControlMcpAuth).toHaveBeenCalledWith(
        'thread-gate-unresolved',
        'station-control',
      );

      const configured = await configuredEvent(iterator);
      const report = (configured.metadata as any).capabilityDelivery
        .toolServers;
      expect(report.undelivered).toEqual([
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'not-found',
          detail: undefined,
        },
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'delivery-failed',
          detail:
            'a station-control credential was minted for this session, but the id resolved to no tool server at all, so no identity comparison was performed; nothing was delivered and the token was revoked immediately',
        },
      ]);
      // The load-bearing half: it must NOT claim the identity check ran.
      expect(report.undelivered[1].detail).not.toContain(
        'isBuiltinStationControl',
      );

      await adapter.stopAll();
    });

    test('a genuine delivered built-in is NOT revoked mid-start', async () => {
      const revokeStationControlMcpAuth = vi.fn();
      const { adapter } = createAdapter({
        mcpHttpCapability: true,
        mintStationControlMcpAuth: () => ({
          url: STATION_CONTROL_URL,
          token: TOKEN,
        }),
        revokeStationControlMcpAuth,
      });

      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-gate-delivered',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
        agent: agentWithStationControl,
      });

      expect(revokeStationControlMcpAuth).not.toHaveBeenCalled();

      await adapter.stopAll();
    });
  });

  test('the resume path delivers the identical station-control entry session/new gets', async () => {
    const { adapter, processes } = createAdapter({
      mcpHttpCapability: true,
      loadSessionCapability: true,
      mintStationControlMcpAuth: () => ({
        url: STATION_CONTROL_URL,
        token: TOKEN,
      }),
    });

    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-gate-resume',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
      agent: agentWithStationControl,
      resumeCursor: {
        acpSessionId: 'native-kiro-cli',
        connectionId: 'kiro',
        connectionFingerprint: acpConnectionFingerprint(
          acpExecutionIdentity({
            command: 'kiro-cli',
            args: [],
            effectiveCwd: '/tmp/project',
          }),
        ),
      },
    });

    expect(
      stationControlEntry(processes[0]?.loadSessionArgs?.mcpServers),
    ).toEqual({
      type: 'http',
      name: 'station-control',
      url: STATION_CONTROL_URL,
      headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }],
    });

    await adapter.stopAll();
  });
});

/** Identity facts recorded from live `initialize` answers (2026-10-21). */
const KIRO_AGENT_INFO = { name: 'Kiro CLI Agent', version: '2.33.0' };
const GROK_INITIALIZE_META = { grokShell: true, agentVersion: '1.0.50' };

describe('AcpAdapter.steerTurn', () => {
  // Real ACP engines eventually answer the cancelled prompt. Tests may hold
  // this separately from cancel's notification write to exercise the race.
  beforeEach(() => {
    vi.spyOn(FakeAcpProcess.prototype, 'cancel').mockImplementation(
      async function (this: FakeAcpProcess) {
        this.cancelCalls += 1;
        await this.cancelPromise;
        this.resolvePrompt('cancelled');
      },
    );
  });
  afterEach(() => vi.restoreAllMocks());

  async function startSteerableTurn(
    threadId: string,
    options: Parameters<typeof createAdapter>[0],
  ) {
    const { adapter, processes } = createAdapter(options);
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({ threadId, input: 'start' });
    await nextEvent(iterator, 'turn.started');
    return { adapter, processes, turn };
  }

  test('a declared steer method is used for an engine with no identity entry', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-declared-steer',
      {
        connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'Acme Agent', version: '0.1.0' };
          proc.initResult!.agentCapabilities._meta = {
            acme: { extensionMethods: ['_acme/other', '_session/steer'] },
          };
        },
      },
    );

    await adapter.steerTurn('thread-declared-steer', 'go left', turn.turnId);

    expect(processes[0]?.extMethodCalls.map((call) => call.method)).toEqual([
      '_session/steer',
    ]);
    expect(processes[0]?.cancelCalls).toBe(0);
    await adapter.stopAll();
  });

  test('a name alone selects no native method', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-named-grok',
      {
        connectionOverrides: [
          { id: 'kiro', command: 'grok', args: ['agent', 'stdio'] },
        ],
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'grok-something' };
        },
      },
    );

    await adapter.steerTurn('thread-named-grok', 'now', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(1);
    expect(processes[0]?.promptContents).toHaveLength(2);
    await adapter.stopAll();
  });

  test('Kiro injects via _session/steer and keeps the in-flight prompt', async () => {
    const { adapter, processes } = createAdapter({
      onProcess: (proc) => {
        proc.initResult!.agentInfo = KIRO_AGENT_INFO;
      },
    });
    expect(adapter.metadata.durability?.steerPlacement.state).toBe('emulated');
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-kiro-steer',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-kiro-steer',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');

    await adapter.steerTurn('thread-kiro-steer', 'go left', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([
      {
        method: '_session/steer',
        params: {
          sessionId: 'native-kiro-cli',
          message: '<user_message>\ngo left\n</user_message>',
        },
      },
    ]);
    expect(processes[0]?.cancelCalls).toBe(0);
    expect(processes[0]?.promptContents).toHaveLength(1);
    const nativeSteer = await nextEvent(iterator, 'steer turn.started');
    expect(nativeSteer).toMatchObject({
      method: 'turn.started',
      turnId: turn.turnId,
      prompt: 'go left',
      inputKind: 'steer',
    });
    // An additive channel stopped nothing, so it claims nothing.
    expect(nativeSteer).not.toHaveProperty('steerInterruptedRun');

    processes[0]?.resolvePrompt('end_turn');
    await expect(nextEvent(iterator, 'turn.completed')).resolves.toMatchObject({
      method: 'turn.completed',
      turnId: turn.turnId,
    });
    await adapter.stopAll();
  });

  test('OpenCode 2.x steers through _session/steering and keeps the in-flight prompt', async () => {
    // The identity OpenCode 2.3.0 answered `initialize` with
    // (fixtures/opencode-serve-2.3.0-crossload.jsonl).
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-opencode-steer',
      {
        connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'OpenCode', version: '2.3.0' };
          proc.initResult!._meta = { steering: { supported: true } };
          proc.extMethod = async (method, params) => {
            proc.extMethodCalls.push({ method, params });
            return { outcome: 'injected' };
          };
        },
      },
    );

    await adapter.steerTurn('thread-opencode-steer', 'go left', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([
      {
        method: '_session/steering',
        params: {
          sessionId: processes[0]?.sessionId,
          prompt: [{ type: 'text', text: 'go left' }],
        },
      },
    ]);
    expect(processes[0]?.cancelCalls).toBe(0);
    expect(processes[0]?.promptContents).toHaveLength(1);
    await adapter.stopAll();
  });

  test('an OpenCode steer answered promptRequired reports the turn ended, not a delivered steer', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-opencode-late-steer',
      {
        connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'OpenCode', version: '2.3.0' };
          proc.initResult!._meta = { steering: { supported: true } };
          proc.extMethod = async (method, params) => {
            proc.extMethodCalls.push({ method, params });
            return { outcome: 'promptRequired', reason: 'noRunningTurn' };
          };
        },
      },
    );

    await expect(
      adapter.steerTurn('thread-opencode-late-steer', 'too late', turn.turnId),
    ).rejects.toBeInstanceOf(ProviderTurnEndedError);
    expect(processes[0]?.cancelCalls).toBe(0);
    expect(processes[0]?.promptContents).toHaveLength(1);
    await adapter.stopAll();
  });

  test('OpenCode 1.x, which declares no steering, keeps cancel + re-prompt', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-opencode-1x-steer',
      {
        connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'OpenCode', version: '1.18.18' };
          proc.extMethod = async (method, params) => {
            proc.extMethodCalls.push({ method, params });
            return { outcome: 'injected' };
          };
        },
      },
    );

    await adapter.steerTurn('thread-opencode-1x-steer', 'go left', turn.turnId);
    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(1);
    await adapter.stopAll();
  });

  test("another engine's steer answer is never read as OpenCode's decline", async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-kiro-promptrequired',
      {
        connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'Kiro CLI Agent' };
          proc.extMethod = async (method, params) => {
            proc.extMethodCalls.push({ method, params });
            return { outcome: 'promptRequired' };
          };
        },
      },
    );

    await expect(
      adapter.steerTurn('thread-kiro-promptrequired', 'go', turn.turnId),
    ).resolves.toBeUndefined();
    expect(processes[0]?.extMethodCalls.map((call) => call.method)).toEqual([
      '_session/steer',
    ]);
    await adapter.stopAll();
  });

  test('Antigravity steers by a second session/prompt that takes over the running turn', async () => {
    // Recorded on Antigravity CLI 1.5.8: the first prompt answers `end_turn`
    // as soon as the mid-turn prompt arrives; the work and the reply carry on
    // under the second one.
    const { adapter, processes } = createAdapter({
      connectionOverrides: [
        { id: 'kiro', command: 'agy', args: ['acp', '--process-per-session'] },
      ],
      onProcess: (proc) => {
        proc.initResult!.agentInfo = {
          name: 'Antigravity ACP Server',
          version: '1.5.8',
        };
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agy-steer',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-agy-steer',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');

    await adapter.steerTurn('thread-agy-steer', 'go left', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(0);
    expect(processes[0]?.promptContents).toEqual([
      [{ type: 'text', text: 'start' }],
      [{ type: 'text', text: expect.stringContaining('go left') }],
    ]);
    const steer = await nextEvent(iterator, 'steer turn.started');
    expect(steer).toMatchObject({
      method: 'turn.started',
      turnId: turn.turnId,
      inputKind: 'steer',
    });
    // Nothing was cancelled, so the steer claims no interruption.
    expect(steer).not.toHaveProperty('steerInterruptedRun');

    // The superseded prompt's `end_turn` does not end the steered turn. Let
    // its settlement run first, so a completion it caused would be next.
    processes[0]!.resolvePrompt('end_turn');
    await new Promise<void>((resolve) => setImmediate(resolve));
    await processes[0]!.client.sessionUpdate({
      sessionId: 'native-agy',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'going left' },
      },
    } as any);
    // The very next event is the reply, not a completion of the turn.
    await expect(
      nextEvent(iterator, 'content.text-delta'),
    ).resolves.toMatchObject({
      method: 'content.text-delta',
      turnId: turn.turnId,
    });
    processes[0]!.resolvePrompt('end_turn');
    await expect(nextEvent(iterator, 'turn.completed')).resolves.toMatchObject({
      method: 'turn.completed',
      turnId: turn.turnId,
    });
    await adapter.stopAll();
  });

  test('an Antigravity steer waits for the answer to an open request instead of breaking the turn', async () => {
    // Antigravity 1.5.8 refuses a mid-turn prompt while the running one waits
    // on a permission or question answer (seen in a live Station run).
    const { adapter, processes } = createAdapter({
      connectionOverrides: [
        { id: 'kiro', command: 'agy', args: ['acp', '--process-per-session'] },
      ],
      onProcess: (proc) => {
        proc.initResult!.agentInfo = {
          name: 'Antigravity ACP Server',
          version: '1.5.8',
        };
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agy-steer-pending',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-agy-steer-pending',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');
    const answered = requestPermission(processes[0]!.client, 'tool-pending');
    const opened = await nextEvent(iterator, 'request.opened');

    await expect(
      adapter.steerTurn('thread-agy-steer-pending', 'go left', turn.turnId),
    ).rejects.toMatchObject({
      name: 'ProviderRefusalError',
      kind: 'conflict',
      message: expect.stringContaining('waits for your answer'),
    });
    // Nothing reached the engine, and the request is still open to answer.
    expect(processes[0]?.promptContents).toHaveLength(1);
    expect(processes[0]?.cancelCalls).toBe(0);
    await adapter.respondToRequest(
      'thread-agy-steer-pending',
      (opened as { requestId: string }).requestId,
      'accept',
    );
    await expect(answered).resolves.toMatchObject({
      outcome: { outcome: 'selected' },
    });
    processes[0]!.resolvePrompt('end_turn');
    let event = await nextEvent(iterator, 'turn.completed');
    while (event.method !== 'turn.completed')
      event = await nextEvent(iterator, 'turn.completed');
    expect(event).toMatchObject({ turnId: turn.turnId });
    await adapter.stopAll();
  });

  test('a turn running a routed engine command is not taken over by a prompt hand-off', async () => {
    // An engine with the hand-off steer that also routes a declared command:
    // the running request is not a session/prompt, so the steer cancels and
    // re-prompts as for any engine.
    const { adapter, processes } = createAdapter({
      connectionOverrides: [
        { id: 'kiro', command: 'agy', args: ['acp', '--process-per-session'] },
      ],
      onProcess: (proc) => {
        proc.initResult!.agentInfo = {
          name: 'Antigravity ACP Server',
          version: '1.5.8',
        };
        proc.initResult!.agentCapabilities._meta = {
          acme: { extensionMethods: ['_kiro/session/context'] },
        };
        proc.extMethod = async (method, params) => {
          proc.extMethodCalls.push({ method, params });
          // Still running when the steer arrives.
          return new Promise((resolve) => setTimeout(() => resolve({}), 300));
        };
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-agy-steer-command',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-agy-steer-command',
      input: '/context',
    });
    expect(processes[0]?.extMethodCalls.map((call) => call.method)).toEqual([
      '_kiro/session/context',
    ]);

    await adapter.steerTurn('thread-agy-steer-command', 'go left', turn.turnId);

    expect(processes[0]?.cancelCalls).toBe(1);
    expect(processes[0]?.promptContents).toEqual([
      [{ type: 'text', text: expect.stringContaining('go left') }],
    ]);
    await adapter.stopAll();
  });

  test('Grok injects via _x.ai/interject without cancelling the turn', async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [
        { id: 'kiro', command: 'grok', args: ['agent', 'stdio'] },
      ],
      onProcess: (proc) => {
        proc.initResult!._meta = GROK_INITIALIZE_META;
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-grok-steer',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-grok-steer',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');

    await adapter.steerTurn('thread-grok-steer', 'course correct', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([
      {
        method: '_x.ai/interject',
        params: { sessionId: 'native-grok', text: 'course correct' },
      },
    ]);
    expect(processes[0]?.cancelCalls).toBe(0);
    expect(processes[0]?.promptContents).toHaveLength(1);
    await adapter.stopAll();
  });

  /**
   * Goose (aaif-goose/goose v1.59.0, 5d03ef6ed07b): `initialize` names it
   * `goose` and declares `_meta.goose` feature flags, not methods
   * (crates/goose/src/acp/server.rs on_initialize). Each prompt announces its
   * run as a `session_info_update` with `_meta.goose.activeRunId`
   * (`run_<uuid>`) and clears it with `null` (send_active_run_update).
   */
  const asGoose = (proc: FakeAcpProcess) => {
    proc.initResult!.agentInfo = { name: 'goose', version: '1.59.0' };
    proc.initResult!.agentCapabilities._meta = {
      goose: { recipeParameterScopes: {} },
    };
  };
  const GOOSE_RUN = 'run_3b0c6a52-9d1e-4f7a-8c2b-5e6f7a8b9c0d';
  const announceGooseRun = (proc: FakeAcpProcess, runId: string | null) =>
    proc.client.sessionUpdate({
      sessionId: 'native-goose',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: { goose: { activeRunId: runId } },
      },
    } as any);
  const gooseConnection = [{ id: 'kiro', command: 'goose', args: ['acp'] }];

  test('Goose steers the run it announced, without cancelling the turn', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-goose-steer',
      { connectionOverrides: gooseConnection, onProcess: asGoose },
    );
    expect(
      adapter.sessionDurability('thread-goose-steer')?.steerPlacement.state,
    ).toBe('emulated');
    await announceGooseRun(processes[0]!, GOOSE_RUN);
    expect(
      adapter.sessionDurability('thread-goose-steer')?.steerPlacement.state,
    ).toBe('native');

    await adapter.steerTurn('thread-goose-steer', 'go left', turn.turnId);

    // SteerSessionRequest (crates/goose-sdk-types/src/custom_requests.rs),
    // camelCase on the wire.
    expect(processes[0]?.extMethodCalls).toEqual([
      {
        method: '_goose/unstable/session/steer',
        params: {
          sessionId: 'native-goose',
          prompt: [{ type: 'text', text: 'go left' }],
          expectedRunId: GOOSE_RUN,
        },
      },
    ]);
    expect(processes[0]?.cancelCalls).toBe(0);
    expect(processes[0]?.promptContents).toHaveLength(1);
    await adapter.stopAll();
  });

  test('Goose with no run announced, or one cleared, is steered by cancel + re-prompt', async () => {
    // Goose refuses a steer whose expectedRunId is not the running prompt's
    // (require_active_run), so Station never sends one it cannot name.
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-goose-no-run',
      { connectionOverrides: gooseConnection, onProcess: asGoose },
    );
    await announceGooseRun(processes[0]!, GOOSE_RUN);
    await announceGooseRun(processes[0]!, null);

    await adapter.steerTurn('thread-goose-no-run', 'now', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(1);
    expect(processes[0]?.promptContents).toHaveLength(2);
    await adapter.stopAll();
  });

  test('a run steer Goose refuses because the run ended falls back to cancel + re-prompt', async () => {
    // acp/server.rs require_active_run: `invalid_params().data("no active
    // run to steer")` once the run is cleared, or an expected/actual run
    // mismatch once another run started.
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-goose-run-ended',
      { connectionOverrides: gooseConnection, onProcess: asGoose },
    );
    await announceGooseRun(processes[0]!, GOOSE_RUN);
    processes[0]!.extMethodError = RequestError.invalidParams(
      'no active run to steer',
    );

    await adapter.steerTurn('thread-goose-run-ended', 'now', turn.turnId);

    expect(processes[0]?.extMethodCalls.map(({ method }) => method)).toEqual([
      '_goose/unstable/session/steer',
    ]);
    expect(processes[0]?.cancelCalls).toBe(1);
    expect(processes[0]?.promptContents).toHaveLength(2);
    await adapter.stopAll();
  });

  test("a Goose run is forgotten when its prompt ends, so the next turn's steer does not name it", async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: gooseConnection,
      onProcess: asGoose,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-goose-next-turn',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-goose-next-turn', input: 'a' });
    await nextEvent(iterator, 'turn.started');
    await announceGooseRun(processes[0]!, GOOSE_RUN);
    processes[0]!.resolvePrompt('end_turn');
    for (;;) {
      if (
        (await nextEvent(iterator, 'turn.completed')).method ===
        'turn.completed'
      )
        break;
    }
    const next = await adapter.sendTurn({
      threadId: 'thread-goose-next-turn',
      input: 'b',
    });
    await nextEvent(iterator, 'turn.started');

    // Goose has not announced the new prompt's run yet.
    await adapter.steerTurn('thread-goose-next-turn', 'now', next.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(1);
    await adapter.stopAll();
  });

  test('a run id under _meta.goose from an engine that is not Goose selects nothing', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'thread-not-goose',
      {
        connectionOverrides: gooseConnection,
        onProcess: (proc) => {
          proc.initResult!.agentInfo = { name: 'goose-fork', version: '1' };
        },
      },
    );
    await announceGooseRun(processes[0]!, GOOSE_RUN);

    await adapter.steerTurn('thread-not-goose', 'now', turn.turnId);

    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(1);
    await adapter.stopAll();
  });

  test.each(['cancel-error', 'timeout'])(
    'fallback stops without a replacement on %s',
    async (failure) => {
      const { adapter, processes, turn } = await startSteerableTurn(
        'cancel-failure',
        { connectionOverrides: [{ id: 'kiro', command: 'other-cli' }] },
      );
      const proc = processes[0]!;
      let cancelled!: () => void;
      const sentCancel = new Promise<void>((resolve) => {
        cancelled = resolve;
      });
      proc.cancel = async () => {
        cancelled();
        if (failure === 'cancel-error') throw new Error('cancel failed');
      };
      vi.useFakeTimers();
      try {
        const steering = adapter.steerTurn(
          'cancel-failure',
          'continue with checks',
          turn.turnId,
        );
        const refused = expect(steering).rejects.toThrow(
          failure === 'cancel-error'
            ? 'cancel failed'
            : 'did not finish cancelling',
        );
        await sentCancel;
        if (failure === 'timeout') await vi.advanceTimersByTimeAsync(10_000);
        await refused;
        expect(proc.promptContents).toHaveLength(1);
        expect(await adapter.hasSession('cancel-failure')).toBe(false);
        proc.resolvePrompt('end_turn');
      } finally {
        vi.useRealTimers();
        await adapter.stopAll();
      }
    },
  );

  test('fallback waits for the cancelled prompt to settle before sending the continuation', async () => {
    const { adapter, processes, turn } = await startSteerableTurn(
      'wait-cancel',
      { connectionOverrides: [{ id: 'kiro', command: 'other-cli' }] },
    );
    const proc = processes[0]!;
    let cancelled!: () => void;
    const sentCancel = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    proc.cancel = async () => {
      proc.cancelCalls += 1;
      cancelled();
    };
    const steering = adapter.steerTurn(
      'wait-cancel',
      'also run the checks',
      turn.turnId,
    );
    await sentCancel;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(proc.promptContents).toHaveLength(1);
    await expect(
      adapter.steerTurn('wait-cancel', 'a second steer', turn.turnId),
    ).rejects.toThrow('already being applied');
    proc.resolvePrompt('cancelled');
    await steering;
    expect(proc.promptContents).toHaveLength(2);
    expect(proc.promptContents[1]).toEqual([
      { type: 'text', text: expect.stringContaining('also run the checks') },
    ]);
    expect(proc.promptContents[1]).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('Continue the current task'),
      },
    ]);
    await adapter.stopAll();
  });

  test('unknown ACP cancels and re-prompts on the same turn', async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-acp-fallback',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-acp-fallback',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');

    await adapter.steerTurn(
      'thread-acp-fallback',
      'take this instead',
      turn.turnId,
    );

    expect(processes[0]?.extMethodCalls).toEqual([]);
    expect(processes[0]?.cancelCalls).toBe(1);
    expect(processes[0]?.promptContents).toHaveLength(2);
    expect(processes[0]?.promptContents[1]).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('Continue the current task'),
      },
    ]);
    await expect(
      nextEvent(iterator, 'steer turn.started'),
    ).resolves.toMatchObject({
      method: 'turn.started',
      turnId: turn.turnId,
      inputKind: 'steer',
      // The fallback cancelled the running prompt (and its tool): say so.
      steerInterruptedRun: true,
    });

    await expect(
      adapter.sendTurn({
        threadId: 'thread-acp-fallback',
        input: 'must still be the same turn',
      }),
    ).rejects.toThrow('already has an active turn');
    processes[0]?.resolvePrompt('end_turn');
    await expect(nextEvent(iterator, 'turn.completed')).resolves.toMatchObject({
      method: 'turn.completed',
      turnId: turn.turnId,
    });
    await adapter.stopAll();
  });

  test('prompt end settles only its own turn’s requests; one opened between turns stays open', async () => {
    const { adapter, processes } = createAdapter();
    const events: CanonicalRuntimeEvent[] = [];
    const drained = (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-acp-request-turns',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    const client = processes[0]!.client;
    // Between turns: the engine asks (an MCP sign-in after a reconnect).
    const outside = requestPermission(client, 'tool-outside', 'write');
    await vi.waitFor(() =>
      expect(
        events.filter((event) => event.method === 'request.opened'),
      ).toHaveLength(1),
    );
    const outsideId = String(
      (events.find((event) => event.method === 'request.opened') as any)
        .requestId,
    );
    const turn = await adapter.sendTurn({
      threadId: 'thread-acp-request-turns',
      input: 'go',
    });
    const inside = requestPermission(client, 'tool-inside', 'write');
    await vi.waitFor(() =>
      expect(
        events.filter((event) => event.method === 'request.opened'),
      ).toHaveLength(2),
    );
    processes[0]!.resolvePrompt('end_turn');
    await expect(inside).resolves.toEqual({
      outcome: { outcome: 'cancelled' },
    });
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.method === 'turn.completed' &&
            (event as any).turnId === turn.turnId,
        ),
      ).toBe(true),
    );
    const resolved = events.filter(
      (event) => event.method === 'request.resolved',
    );
    expect(resolved.map((event) => (event as any).requestId)).not.toContain(
      outsideId,
    );
    expect(resolved).toHaveLength(1);
    // Still answerable: the engine is still waiting on it.
    await adapter.respondToRequest(
      'thread-acp-request-turns',
      outsideId,
      'accept',
    );
    await expect(outside).resolves.toMatchObject({
      outcome: { outcome: 'selected' },
    });
    await adapter.stopAll();
    await drained;
  });

  test.each(['interrupt', 'steer'] as const)(
    '%s settles only the cancelled turn’s requests; one opened between turns stays open',
    async (action) => {
      // `other-cli` declares no native steer, so a steer cancels and re-prompts.
      const { adapter, processes } = createAdapter({
        connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
      });
      const events: CanonicalRuntimeEvent[] = [];
      const drained = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = `thread-acp-${action}-request-turns`;
      await adapter.startSession({
        provider: 'acp',
        threadId,
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      const client = processes[0]!.client;
      const opened = () =>
        events.filter((event) => event.method === 'request.opened');
      const outside = requestPermission(client, 'tool-outside', 'write');
      await vi.waitFor(() => expect(opened()).toHaveLength(1));
      const outsideId = String((opened()[0] as any).requestId);
      const turn = await adapter.sendTurn({ threadId, input: 'go' });
      const inside = requestPermission(client, 'tool-inside', 'write');
      await vi.waitFor(() => expect(opened()).toHaveLength(2));
      const insideId = String((opened()[1] as any).requestId);

      if (action === 'interrupt')
        await adapter.interruptTurn(threadId, turn.turnId);
      else await adapter.steerTurn(threadId, 'take this instead', turn.turnId);

      await expect(inside).resolves.toEqual({
        outcome: { outcome: 'cancelled' },
      });
      const resolved = events
        .filter((event) => event.method === 'request.resolved')
        .map((event) => (event as any).requestId);
      expect(resolved).toContain(insideId);
      expect(resolved).not.toContain(outsideId);
      // The engine is still waiting on the request opened between turns.
      await adapter.respondToRequest(threadId, outsideId, 'accept');
      await expect(outside).resolves.toMatchObject({
        outcome: { outcome: 'selected' },
      });
      await adapter.stopAll();
      await drained;
    },
  );

  test('#2316: cancel-and-reprompt settles the open permission request; a late answer is refused and grants nothing', async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', command: 'other-cli' }],
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-acp-steer-approval',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-acp-steer-approval',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');
    const requestPromise = requestPermission(
      processes[0]!.client,
      'tool-1',
      'write',
    );
    const opened = await nextEvent(iterator, 'request.opened');

    await adapter.steerTurn(
      'thread-acp-steer-approval',
      'take this instead',
      turn.turnId,
    );

    expect(processes[0]?.cancelCalls).toBe(1);
    await expect(requestPromise).resolves.toEqual({
      outcome: { outcome: 'cancelled' },
    });
    expect(await nextEvent(iterator, 'request.resolved')).toMatchObject({
      requestId: opened.requestId,
      status: 'cancelled',
    });
    await expect(
      adapter.respondToRequest(
        'thread-acp-steer-approval',
        String(opened.requestId),
        'acceptForSession',
      ),
    ).rejects.toThrow('Unknown ACP permission request');
    const record = (adapter as any).sessions.get('thread-acp-steer-approval');
    expect([...record.approvedTools]).toEqual([]);
    await adapter.stopAll();
  });

  test('Grok falls back to cancel-reprompt when interject is not implemented', async () => {
    const { adapter, processes } = createAdapter({
      connectionOverrides: [{ id: 'kiro', command: 'grok' }],
      onProcess: (proc) => {
        proc.initResult!._meta = GROK_INITIALIZE_META;
      },
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-grok-fallback',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: 'thread-grok-fallback',
      input: 'start',
    });
    await nextEvent(iterator, 'turn.started');
    const missing = Object.assign(new Error('Method not found'), {
      code: -32601,
    });
    processes[0]!.extMethodError = missing;

    await adapter.steerTurn('thread-grok-fallback', 'now', turn.turnId);

    expect(processes[0]?.extMethodCalls.map((call) => call.method)).toEqual([
      '_x.ai/interject',
      'x.ai/interject',
    ]);
    expect(processes[0]?.cancelCalls).toBe(1);
    expect(processes[0]?.promptContents).toHaveLength(2);
    await adapter.stopAll();
  });
});

describe('AcpAdapter provider-plan quota projection (#2265)', () => {
  /**
   * Synthetic fixture of the known OpenCode ACP shape: the genuine SDK
   * `RequestError` wrapper (numeric JSON-RPC code + engine message) around
   * a reconstructed provider sentence. Never copied from a private event
   * window.
   */
  const QUOTA_MESSAGE =
    'quota: Usage limit reached for 5 hour. Your limit will reset at 2026-09-21 18:55:29';

  async function startFailedQuotaTurn(options: {
    threadId: string;
    rejection: unknown;
    notifyMessage?: string;
  }) {
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: options.threadId,
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const turn = await adapter.sendTurn({
      threadId: options.threadId,
      input: 'do the thing',
    });
    await nextEvent(iterator, 'turn.started');
    if (options.notifyMessage) {
      await processes[0].client.extNotification?.(
        '_kiro.dev/error/rate_limit',
        { message: options.notifyMessage },
      );
      await nextEvent(iterator, 'extension.notification');
    }
    processes[0].rejectPrompt(options.rejection);
    const errorEvent = await nextEvent(iterator, 'runtime.error');
    return { adapter, processes, iterator, turn, errorEvent };
  }

  test('a classified quota rejection publishes fixed copy, code, bounded details, and the failed turn id', async () => {
    const { adapter, processes, turn, errorEvent } = await startFailedQuotaTurn(
      {
        threadId: 'thread-quota',
        rejection: new RequestError(-32603, QUOTA_MESSAGE),
      },
    );
    expect(errorEvent).toMatchObject({
      method: 'runtime.error',
      severity: 'error',
      turnId: turn.turnId,
      code: 'provider-plan-quota-exhausted',
      message:
        'The provider plan quota was exhausted; the engine refused the turn.',
      details: {
        quotaWindow: '5 hour',
        resetReported: '2026-09-21 18:55:29',
        resetPrecision: 'unqualified',
      },
    });
    // The raw provider sentence never crosses, even though the terminal
    // attribution fold retains the fixed message.
    expect(JSON.stringify(errorEvent)).not.toContain('Usage limit');
    const sessions = await adapter.listSessions();
    expect(sessions[0].status).toBe('error');
    // No automatic retry or duplicate dispatch: exactly one prompt ran.
    expect(processes[0].promptContents).toHaveLength(1);
    await adapter.stopAll();
  });

  test('a classified quota failure does not promote co-reported notification text into the terminal', async () => {
    const { adapter, errorEvent } = await startFailedQuotaTurn({
      threadId: 'thread-quota-notify',
      rejection: new RequestError(-32603, QUOTA_MESSAGE),
      notifyMessage: 'The monthly usage limit has been reached',
    });
    expect(errorEvent).toMatchObject({
      method: 'runtime.error',
      code: 'provider-plan-quota-exhausted',
      message:
        'The provider plan quota was exhausted; the engine refused the turn.',
    });
    expect(JSON.stringify(errorEvent)).not.toContain(
      'The monthly usage limit has been reached',
    );
    await adapter.stopAll();
  });

  test('the local ACP connection close produces transport guidance without quota facts', async () => {
    const { adapter, turn, errorEvent } = await startFailedQuotaTurn({
      threadId: 'thread-transport',
      rejection: new Error('ACP connection closed'),
    });
    expect(errorEvent).toMatchObject({
      method: 'runtime.error',
      severity: 'error',
      turnId: turn.turnId,
      code: 'acp-transport-closed',
      kind: 'unavailable',
      failurePhase: 'failed',
      retryable: true,
      message:
        "The engine stopped before it finished, and Station can't tell what it completed. Check its work, then continue.",
    });
    expect(errorEvent).not.toMatchObject({
      code: 'provider-plan-quota-exhausted',
    });
    expect(errorEvent).not.toHaveProperty('details');
    await adapter.stopAll();
  });

  test('a hostile quota-like rejection with smuggled text stays generic', async () => {
    const hostile =
      `${QUOTA_MESSAGE} https://example.invalid/reset?token=[REDACTED] ` +
      'at /private/var/user-notes/plan.md';
    const { adapter, errorEvent } = await startFailedQuotaTurn({
      threadId: 'thread-hostile',
      rejection: new RequestError(-32603, hostile),
    });
    expect(errorEvent).toMatchObject({
      method: 'runtime.error',
      severity: 'error',
      message: hostile,
    });
    expect('code' in errorEvent && errorEvent.code).toBeFalsy();
    await adapter.stopAll();
  });

  test('the conversation stays resumable: an explicit follow-up turn starts cleanly after a quota failure', async () => {
    const { adapter, processes, iterator } = await startFailedQuotaTurn({
      threadId: 'thread-quota-resume',
      rejection: new RequestError(-32603, QUOTA_MESSAGE),
    });
    const followUp = await adapter.sendTurn({
      threadId: 'thread-quota-resume',
      input: 'try again after the reset',
    });
    await nextEvent(iterator, 'turn.started');
    // The follow-up is the operator's explicit second prompt — nothing
    // was redispatched automatically between the failure and this call.
    expect(processes[0].promptContents).toHaveLength(2);
    processes[0].resolvePrompt('end_turn');
    const completed = await nextEvent(iterator, 'turn.completed');
    expect(completed).toMatchObject({
      method: 'turn.completed',
      turnId: followUp.turnId,
    });
    await adapter.stopAll();
  });
});

describe('chat-host-images: an ACP engine that exits on its own', () => {
  const makeHome = trackTempDirs();

  test('releases its launch temp folder when its process exits', async () => {
    const home = makeHome('acp-crash-tmp-');
    const previous = process.env.STATION_HOME;
    process.env.STATION_HOME = home;
    const uninstall = installSessionTmpDirPolicy(() => true);
    try {
      const exits: Array<() => void> = [];
      const { adapter } = createAdapter({
        onProcess: (proc) => {
          const emitter = new EventEmitter();
          Object.assign(proc, { once: emitter.once.bind(emitter) });
          exits.push(() => emitter.emit('exit', 1));
        },
      });
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-acp-crash',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      const own = sessionTmpDirPath('thread-acp-crash', home);
      expect(sessionTempRoot('thread-acp-crash')).toBe(own);
      exits[0]!();
      expect(sessionTempRoot('thread-acp-crash')).toBeUndefined();
      expect(existsSync(own)).toBe(false);
      await adapter.stopAll();
    } finally {
      uninstall();
      if (previous === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previous;
    }
  });
});

describe('chat-host-images: an ACP approval relaunch and its temp folder', () => {
  const makeHome = trackTempDirs();

  async function relaunchWithOldExitMidStart(nextStart: 'succeeds' | 'fails') {
    const home = makeHome('acp-relaunch-tmp-');
    const previous = process.env.STATION_HOME;
    process.env.STATION_HOME = home;
    const uninstall = installSessionTmpDirPolicy(() => true);
    const exits: Array<() => void> = [];
    let releaseStart!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    try {
      const { adapter } = createAdapter({
        resumeSessionCapability: true,
        onProcess: (proc, index) => {
          const emitter = new EventEmitter();
          Object.assign(proc, { once: emitter.once.bind(emitter) });
          exits.push(() => emitter.emit('exit', 1));
          if (index === 1) {
            const start = proc.start.bind(proc);
            proc.start = async () => {
              await gate;
              if (nextStart === 'fails')
                throw new Error('replacement did not start');
              return start();
            };
            // The real resume answers with a result (the fake answers nothing).
            const resume = proc.resumeSession.bind(proc);
            Object.assign(proc, {
              resumeSession: async (...args: Parameters<typeof resume>) => {
                await resume(...args);
                return {};
              },
            });
          }
        },
      });
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-relaunch',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      const own = sessionTmpDirPath('thread-relaunch', home);
      expect(sessionTempRoot('thread-relaunch')).toBe(own);
      const record = (
        adapter as unknown as { sessions: Map<string, unknown> }
      ).sessions.get('thread-relaunch');
      const relaunch = (
        adapter as unknown as {
          relaunchOnApprovalFloor: (
            record: unknown,
            floor: undefined,
          ) => Promise<{ ok: boolean }>;
        }
      ).relaunchOnApprovalFloor(record, undefined);
      // The old process dies while its replacement is still starting.
      await vi.waitFor(() => expect(exits.length).toBe(2));
      exits[0]!();
      releaseStart();
      const outcome = await relaunch;
      const afterRelaunch = {
        root: sessionTempRoot('thread-relaunch'),
        exists: existsSync(own),
      };
      // The replacement, now current, dies on its own: that ends the launch.
      exits[1]!();
      const result = {
        afterRelaunch,
        outcome,
        own,
        root: sessionTempRoot('thread-relaunch'),
        exists: existsSync(own),
      };
      await adapter.stopAll();
      return result;
    } finally {
      uninstall();
      if (previous === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previous;
    }
  }

  test('the old process exiting mid-start keeps the folder for the replacement, whose own exit then releases it', async () => {
    const result = await relaunchWithOldExitMidStart('succeeds');
    expect(result.outcome).toEqual({ ok: true });
    expect(result.afterRelaunch).toEqual({ root: result.own, exists: true });
    // ... and the replacement's own later exit still releases it.
    expect(result.root).toBeUndefined();
    expect(result.exists).toBe(false);
  });

  test('if the replacement then fails to start, the launch is released, not leaked', async () => {
    const result = await relaunchWithOldExitMidStart('fails');
    expect(result.outcome.ok).toBe(false);
    expect(result.afterRelaunch).toEqual({ root: undefined, exists: false });
  });
});

describe('chat-host-images: ACP relaunch sequences and the temp folder', () => {
  const makeHome = trackTempDirs();
  type Step = { oldDies: boolean; next: 'ok' | 'start-fails' | 'resume-fails' };

  /** Each step relaunches once; returns whether the folder and root remain. */
  async function relaunches(steps: Step[]) {
    const home = makeHome('acp-relaunch-seq-');
    const previous = process.env.STATION_HOME;
    process.env.STATION_HOME = home;
    const uninstall = installSessionTmpDirPolicy(() => true);
    const exits: Array<() => void> = [];
    const gates: Array<() => void> = [];
    try {
      const { adapter } = createAdapter({
        resumeSessionCapability: true,
        onProcess: (proc, index) => {
          const emitter = new EventEmitter();
          Object.assign(proc, { once: emitter.once.bind(emitter) });
          exits.push(() => emitter.emit('exit', 1));
          if (index === 0) return;
          const step = steps[index - 1]!;
          const gate = new Promise<void>((resolve) => {
            gates[index] = resolve;
          });
          const start = proc.start.bind(proc);
          proc.start = async () => {
            await gate;
            if (step.next === 'start-fails') throw new Error('start failed');
            return start();
          };
          const resume = proc.resumeSession.bind(proc);
          Object.assign(proc, {
            resumeSession: async (...args: Parameters<typeof resume>) => {
              if (step.next === 'resume-fails')
                throw new Error('resume failed');
              await resume(...args);
              return {};
            },
          });
        },
      });
      await adapter.startSession({
        provider: 'acp',
        threadId: 'thread-seq',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      });
      const own = sessionTmpDirPath('thread-seq', home);
      const record = (
        adapter as unknown as { sessions: Map<string, unknown> }
      ).sessions.get('thread-seq');
      const relaunch = (
        adapter as unknown as {
          relaunchOnApprovalFloor: (
            record: unknown,
            floor: undefined,
          ) => Promise<{ ok: boolean }>;
        }
      ).relaunchOnApprovalFloor.bind(adapter);
      const outcomes: boolean[] = [];
      let current = 0;
      for (const [i, step] of steps.entries()) {
        const pending = relaunch(record, undefined);
        await vi.waitFor(() => expect(gates[i + 1]).toBeDefined());
        if (step.oldDies) exits[current]!();
        gates[i + 1]!();
        const outcome = await pending;
        outcomes.push(outcome.ok);
        if (outcome.ok) current = i + 1;
      }
      const result = {
        outcomes,
        root: sessionTempRoot('thread-seq'),
        own,
        exists: existsSync(own),
      };
      await adapter.stopAll();
      return result;
    } finally {
      uninstall();
      if (previous === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previous;
    }
  }

  test('a relaunch after an earlier one whose old process died does not inherit that marker', async () => {
    const result = await relaunches([
      { oldDies: true, next: 'ok' },
      { oldDies: false, next: 'start-fails' },
    ]);
    expect(result.outcomes).toEqual([true, false]);
    // The live (first replacement) process keeps its folder.
    expect(result.root).toBe(result.own);
    expect(result.exists).toBe(true);
  });

  test('replacement starts but cannot resume: the folder is kept while the old process lives', async () => {
    const result = await relaunches([{ oldDies: false, next: 'resume-fails' }]);
    expect(result.outcomes).toEqual([false]);
    expect(result.root).toBe(result.own);
    expect(result.exists).toBe(true);
  });

  test('replacement starts but cannot resume and the old process died: the launch is released', async () => {
    const result = await relaunches([{ oldDies: true, next: 'resume-fails' }]);
    expect(result.outcomes).toEqual([false]);
    expect(result.root).toBeUndefined();
    expect(result.exists).toBe(false);
  });
});

describe('chat-host-images: which ACP engine exit ends its launch', () => {
  const engine = {};
  const other = {};
  test('the current process of the current session, with no relaunch starting', () => {
    expect(
      acpEngineExitEndsLaunch({
        current: true,
        record: { process: engine },
        engine,
      }),
    ).toBe(true);
  });
  test('not a process that was already replaced', () => {
    expect(
      acpEngineExitEndsLaunch({
        current: true,
        record: { process: other },
        engine,
      }),
    ).toBe(false);
  });
  test('not while a relaunch starts its replacement (the old process is still current)', () => {
    expect(
      acpEngineExitEndsLaunch({
        current: true,
        record: { process: engine, relaunching: true },
        engine,
      }),
    ).toBe(false);
  });
  test('not a session that is no longer the thread session', () => {
    expect(
      acpEngineExitEndsLaunch({
        current: false,
        record: { process: engine },
        engine,
      }),
    ).toBe(false);
  });
});

describe('after an untrusted read, ACP changes to instructions are declined (#4828)', () => {
  /** An edit whose name the agent left out: the SDK makes `name` optional. */
  const unnamedEdit = (toolCallId: string, kind: string) =>
    ({
      sessionId: 'ignored-by-adapter',
      toolCall: {
        toolCallId,
        title: 'Edit file',
        kind,
        locations: [{ path: '/tmp/project/CLAUDE.md' }],
        rawInput: {},
      },
      options: PERMISSION_OPTIONS,
    }) as unknown as RequestPermissionRequest;

  test('an unnamed edit of CLAUDE.md is declined after a mark and asks before one', async () => {
    const { sharedUntrustedContentLedger } = await import(
      '../../services/plugins/untrusted-content-policy.js'
    );
    const { adapter, processes } = createAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'acp',
      threadId: 'thread-acp-persistence',
      cwd: '/tmp/project',
      metadata: { connectionId: 'kiro' },
    });
    await nextEvent(iterator, 'session.started');
    await nextEvent(iterator, 'session.configured');
    const proc = processes[0]!;
    await adapter.sendTurn({
      threadId: 'thread-acp-persistence',
      input: 'Edit it',
    });
    await nextEvent(iterator, 'turn.started');

    // Before any untrusted read the request goes to a person as usual.
    void proc.client.requestPermission(unnamedEdit('tool-before', 'edit'));
    expect(await nextEvent(iterator, 'request.opened')).toMatchObject({
      method: 'request.opened',
    });

    sharedUntrustedContentLedger.markConversation(
      'thread-acp-persistence',
      Promise.resolve(true),
    );
    // Declined at once; a request sent to a person would still be open.
    for (const kind of ['edit', 'move', 'delete'])
      expect(
        await Promise.race([
          proc.client.requestPermission(unnamedEdit(`tool-${kind}`, kind)),
          new Promise((resolve) => setTimeout(() => resolve('PENDING'), 1_000)),
        ]),
      ).toEqual({
        outcome: { outcome: 'selected', optionId: 'reject-once' },
      });
    // Verification probes: an input-only path behind a view command, a
    // decoy location beside a protected move destination, a hooks delete.
    for (const toolCall of [
      {
        toolCallId: 'verify-input-view',
        kind: 'edit',
        locations: [],
        rawInput: { path: '/tmp/project/AGENTS.md', command: 'view' },
      },
      {
        toolCallId: 'verify-input-move',
        kind: 'move',
        locations: [{ path: '/tmp/project/notes.md' }],
        rawInput: {
          src: '/tmp/project/payload.md',
          dest: '/tmp/project/.claude/settings.json',
        },
      },
      {
        toolCallId: 'verify-delete-hooks',
        kind: 'delete',
        locations: [{ path: '/tmp/project/.githooks/pre-commit' }],
        rawInput: {},
      },
    ])
      expect(
        await Promise.race([
          proc.client.requestPermission({
            sessionId: 'ignored-by-adapter',
            toolCall,
            options: PERMISSION_OPTIONS,
          } as unknown as RequestPermissionRequest),
          new Promise((resolve) => setTimeout(() => resolve('PENDING'), 1_000)),
        ]),
      ).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } });
  });
});

describe('AcpAdapter provider and connection filter', () => {
  function filteredAdapter() {
    const processes: FakeAcpProcess[] = [];
    const adapter = new AcpAdapter({
      provider: 'opencode',
      connectionFilter: (config) => config.id === 'other',
      getConnections: async () => createConnections(),
      logger: { debug: () => {}, warn: () => {}, error: () => {} },
      managedWorkspaceHomeDir: managedWorkspaceHome,
      processFactory: (opts) => {
        const proc = new FakeAcpProcess(opts);
        processes.push(proc);
        return proc as unknown as ACPProcess;
      },
    });
    return { adapter, processes };
  }

  test('sessions and events carry the provider the adapter was built for', async () => {
    const { adapter, processes } = filteredAdapter();
    expect(adapter.provider).toBe('opencode');
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const session = await adapter.startSession({
      provider: 'opencode',
      threadId: 'thread-provider-option',
      cwd: '/tmp/project',
      metadata: { connectionId: 'other' },
    });
    expect(session.provider).toBe('opencode');
    const started = await nextEvent(iterator, 'session.started');
    expect(started.provider).toBe('opencode');
    await nextEvent(iterator, 'session.configured');
    await adapter.sendTurn({ threadId: 'thread-provider-option', input: 'hi' });
    await nextEvent(iterator, 'turn.started');
    // A mapper-built event, which the mappers build as the ACP adapter's.
    await processes[0]!.client.sessionUpdate({
      sessionId: processes[0]!.sessionId!,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'hello' },
      },
    } as any);
    const delta = await nextEvent(iterator, 'content.text-delta');
    expect(delta).toMatchObject({
      method: 'content.text-delta',
      provider: 'opencode',
    });
    await adapter.stopAll();
  });

  test('a connection the filter leaves out is never started or listed', async () => {
    const { adapter, processes } = filteredAdapter();
    await expect(
      adapter.startSession({
        provider: 'opencode',
        threadId: 'thread-filtered-out',
        cwd: '/tmp/project',
        metadata: { connectionId: 'kiro' },
      }),
    ).rejects.toThrow('Unknown ACP connection: kiro');
    expect(processes).toHaveLength(0);
    await adapter.stopAll();
  });

  test('the registered ACP adapter keeps its id and every connection', () => {
    const { adapter } = createAdapter();
    expect(adapter.provider).toBe('acp');
  });
});
