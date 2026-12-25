import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import type { ResolvedAgentToolServer } from '@kontourai/station-contracts/provider';
import * as childWorkload from '@kontourai/station-shared/child-workload';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { scenarios as deliveryScenarios } from '../../../scripts/engine-delivery-probes.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { selectCredentialFromSettings } from '../../routes/connections/app-home.js';
import { installManagedEngineLimits } from '../../security/managed-engine-limits.js';
import { MCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import { createSessionAgentResolver } from '../../services/orchestration/session-agent-resolution.js';
import { withSessionToolRestriction } from '../../services/orchestration/session-tool-restriction.js';
import {
  projectDelegatedTaskEvent,
  snapshotFor,
} from '../../tools/station-control-delegation.js';
import { resolveHomeDir } from '../../utils/paths.js';
import * as claudeEngine from '../adapters/claude-code-spawn.js';
import { nativeResumeBindingKey } from '../adapters/native-resume-binding.js';
import {
  CredentialProfileEnvironmentError,
  usageCredentialAccountKey,
} from '../app-home/app-home-profiles.js';
import {
  deriveConfigHomeAffinity,
  resolveConfigHomeAffinity,
} from '../sessions/transcript-file-io.js';
import { expectCanonicalSessionLifecycle } from './adapter-contract-test-utils.js';

// Adapter wiring fixtures must not borrow this Mac's real secure-store account.
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  platform: () => 'linux',
}));

// The genuine built-in station-control server as it appears in a resolved
// agent's toolServers — required for `station-control_*` auto-approval to be
// honored (the reserved-name identity guard rejects a same-id impostor).
// (`builtinStationControlServerPath` is imported below, after the vi.mock block.)
const GENUINE_STATION_CONTROL_TOOLSERVER = {
  id: 'station-control',
  command: 'node',
  args: [builtinStationControlServerPath()],
};

const { mockDeleteSession, mockForkSession, mockListSessions, mockQuery } =
  vi.hoisted(() => ({
    mockDeleteSession: vi.fn(),
    mockForkSession: vi.fn(),
    mockListSessions: vi.fn(),
    mockQuery: vi.fn(),
  }));

const {
  mockBuildCliRuntimePrerequisites,
  mockAugmentedSpawnEnv,
  mockFindCliBinaryAsync,
  mockRunCliCommand,
} = vi.hoisted(() => ({
  mockBuildCliRuntimePrerequisites: vi.fn(),
  // #1551: the module-level default resolver. Reset to "no installed
  // claude" in beforeEach so every pre-existing test keeps today's
  // byte-identical `buildOptions` shape (no
  // `pathToClaudeCodeExecutable`), and so NO test in this suite can pass
  // because the machine running it happens to have `claude` on PATH.
  mockFindCliBinaryAsync: vi.fn(),
  // #1551: the shared bounded CLI probe. Reset to `null` in beforeEach so
  // this suite never spawns a real process, and so no version comparison is
  // decided by whatever `claude` the host happens to have.
  mockRunCliCommand: vi.fn(),
  // archive#1156: unset by default (resolves `undefined`) so every
  // existing test keeps today's byte-identical `buildOptions` shape
  // untouched -- only the dedicated 'archive#1156' describe block below opts a
  // test into a concrete augmented-env value via `mockResolvedValue`/
  // `mockRejectedValueOnce`.
  mockAugmentedSpawnEnv: vi.fn(),
}));

// #2932: the adapter owns the engine spawn and reads each permission ask off
// the engine's stdout. Its real spawn wrapper and tap run here over a fake
// child; `query` wraps `canUseTool` so a call with no frame of its own gets
// one first.
vi.mock('../adapters/claude-code-spawn.js', async (importOriginal) => {
  const { fakeEngineProcessModule } = await import(
    './claude-engine-process-test-utils.js'
  );
  return fakeEngineProcessModule(
    await importOriginal<typeof import('../adapters/claude-code-spawn.js')>(),
  );
});

vi.mock('@anthropic-ai/claude-agent-sdk', async () => {
  const { withRecordedClaudeAsks } = await import(
    './claude-engine-process-test-utils.js'
  );
  return {
    deleteSession: mockDeleteSession,
    forkSession: mockForkSession,
    listSessions: mockListSessions,
    query: (args: { options?: unknown }) =>
      mockQuery(withRecordedClaudeAsks(args)),
  };
});

vi.mock('../auth/cli-auth.js', () => ({
  buildCliRuntimePrerequisites: mockBuildCliRuntimePrerequisites,
  augmentedSpawnEnv: mockAugmentedSpawnEnv,
  findCliBinaryAsync: mockFindCliBinaryAsync,
  runCliCommand: mockRunCliCommand,
}));

import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import {
  toolRequestAllGrantFromPayload,
  toolRequestRuleGrantFromPayload,
  toolRequestSessionGrantFromPayload,
  toolRequestStrictSessionGrantFromPayload,
} from '@kontourai/station-shared/tool-request-preview';
import { foldUsageEvents } from '@kontourai/station-shared/usage-fold';
import {
  createStagedPreToolPolicyEvaluator,
  type StagedPreToolPolicyEvaluator,
} from '../../runtime/agents/pre-tool-policy.js';
import {
  builtinStationControlServerPath,
  builtinStationKnowledgeServerPath,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
  revokeStationControlMcpToken,
  verifyStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import { isAutoApprovedExternalTool } from '../../runtime/tools/tool-executor.js';
import { NO_PERSON_INTENT } from '../../services/approvals/guardian-conversation.js';
import { engineSpawnTmpDirPath } from '../../services/infra/engine-spawn-tmpdir.js';
import {
  installSessionTmpDirPolicy,
  sessionTempRoot,
  sessionTmpDirPath,
} from '../../services/infra/session-tmpdir.js';
import { agentCapabilityUndelivered } from '../../telemetry/metrics.js';
import { scrubBootInternalSecrets } from '../../utils/child-process-environment.js';
import {
  ProviderTurnEndedError,
  ProviderTurnInProgressError,
  SendTurnRefusedError,
} from '../adapter-shape.js';
import {
  ClaudeAdapter,
  parseClaudeCodeVersion,
  readBundledClaudeCodeVersion,
  resolveSpawnableClaudeExecutable,
} from '../adapters/claude-adapter.js';
import { claudeRequestDisplayText } from '../adapters/claude-adapter-events.js';
import { CredentialSelectionChangedError } from '../app-home/credential-expectation.js';
import { createCredentialProfileAppHomeEnvResolver } from '../app-home/credential-profile-env.js';
import { credentialProfileAppHomeDir } from '../app-home/credential-profile-registry.js';
import {
  type ClaudeCanUseToolRequest,
  claudeCanUseToolFrame,
  FakeClaudeChild,
  sdkCanUseToolOptions,
  startFakeClaudeEngine,
} from './claude-engine-process-test-utils.js';
import { loadClaudeTaskCapture } from './claude-task-captures.js';

function createMockQuery(
  messages: any[],
  models: Array<{
    value: string;
    displayName: string;
    description?: string;
    resolvedModel?: string;
    supportsEffort?: unknown;
    supportedEffortLevels?: unknown;
    supportsAdaptiveThinking?: unknown;
    supportsFastMode?: unknown;
    supportsAutoMode?: unknown;
  }> = [],
) {
  let closed = false;
  return {
    async *[Symbol.asyncIterator]() {
      for (const message of messages) {
        if (closed) return;
        yield message;
      }
    },
    interrupt: vi.fn().mockResolvedValue(undefined),
    supportedModels: vi.fn().mockResolvedValue(models),
    close: vi.fn().mockImplementation(() => {
      closed = true;
    }),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * archive#1182: a push-driven mock query, for tests that need to interleave
 * specific SDK messages with specific `sendTurn` calls in a deterministic
 * order — `createMockQuery`'s static array replays immediately and
 * independently of turn boundaries, which can't exercise per-turn reset
 * behavior.
 */
function createControlledMockQuery() {
  const pending: any[] = [];
  let wake: (() => void) | null = null;
  return {
    push(message: any) {
      pending.push(message);
      wake?.();
      wake = null;
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (pending.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        yield pending.shift();
      }
    },
    interrupt: vi.fn().mockResolvedValue(undefined),
    supportedModels: vi.fn().mockResolvedValue([]),
    close: vi.fn(),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    setMcpServers: vi.fn().mockResolvedValue({
      added: ['station-control'],
      removed: [],
      errors: {},
    }),
    mcpServerStatus: vi.fn().mockResolvedValue([
      {
        name: 'station-control',
        source: 'sdk',
        status: 'connected',
        tools: [{ name: 'delegate_task' }],
      },
    ]),
  };
}

/**
 * #2415: ends the dispatched turn the way Claude does — with its successful
 * `result` — so a following `sendTurn` is a new turn rather than a send that
 * races the running one (which the adapter refuses). With an iterator, drains
 * it through that turn's `turn.completed`.
 */
async function completeClaudeTurn(
  controlled: ReturnType<typeof createControlledMockQuery>,
  sessionId: string,
  iterator?: AsyncIterator<any>,
): Promise<void> {
  controlled.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    stop_reason: 'end_turn',
    num_turns: 1,
    usage: { input_tokens: 1, output_tokens: 1 },
    uuid: `result-${crypto.randomUUID()}`,
    session_id: sessionId,
  });
  if (!iterator) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return;
  }
  for (let seen = 0; seen < 10; seen++) {
    if ((await iterator.next()).value?.method === 'turn.completed') return;
  }
  throw new Error('turn.completed never arrived');
}

describe('ClaudeAdapter', () => {
  test('associates a Claude prediction with its completed turn and drops a late one after another send', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const onPromptSuggestion = vi.fn();
    const adapter = new ClaudeAdapter({
      promptSuggestionsEnabled: () => true,
      onPromptSuggestion,
    });
    const threadId = 'suggest';
    await adapter.startSession({ provider: 'claude', threadId });
    try {
      expect(mockQuery.mock.calls[0][0].options.promptSuggestions).toBe(true);
      const first = await adapter.sendTurn({
        threadId,
        input: 'Inspect the build',
      });
      await completeClaudeTurn(controlled, 'native');
      const suggestion = {
        type: 'prompt_suggestion',
        session_id: 'native',
        suggestion: 'Fix the build.',
      };
      controlled.push(suggestion);
      await vi.waitFor(() =>
        expect(onPromptSuggestion).toHaveBeenCalledWith(
          threadId,
          first.turnId,
          'Fix the build.',
        ),
      );
      await adapter.sendTurn({ threadId, input: 'Try it' });
      await completeClaudeTurn(controlled, 'native');
      await adapter.sendTurn({ threadId, input: 'Now test it' });
      controlled.push(suggestion);
      await completeClaudeTurn(controlled, 'native');
      expect(onPromptSuggestion).toHaveBeenCalledTimes(1);
    } finally {
      await adapter.stopSession(threadId);
    }
  });

  test.each(['2.1.308', '2.1.318', '2.1.322'])(
    'qualified runtime %s denies every tool at launch and rejects ordinary or stale sends',
    async (version) => {
      const controlled = Object.assign(createControlledMockQuery(), {
        initializationResult: vi
          .fn()
          .mockResolvedValue({ claude_code_version: version }),
      });
      mockQuery.mockReturnValue(controlled);
      let configHome = join(homedir(), '.claude');
      const adapter = new ClaudeAdapter({
        readBundledVersion: () => version,
        getConnectionEnv: async () => ({ CLAUDE_CONFIG_DIR: configHome }),
      });
      let current = true;
      const restriction = {
        threadId: 'sync-thread',
        nativeSessionId: 'native-sync',
        nativeBindingKey: nativeResumeBindingKey(
          'claude',
          join(homedir(), '.claude'),
          null,
        ),
        generation: 'generation-one',
        clientTurnId: 'reserved-sync',
        assertCurrent() {
          if (!current) throw new Error('revoked');
        },
      };
      try {
        await adapter.assertContextSyncRuntime();
        await withSessionToolRestriction(restriction, () =>
          adapter.startSession({
            threadId: restriction.threadId,
            provider: 'claude',
            resumeCursor: 'native-sync',
          }),
        );
        expect(mockQuery.mock.calls.at(-1)?.[0].options).toMatchObject({
          tools: [],
          disallowedTools: ['*'],
          resume: 'native-sync',
        });
        await expect(
          adapter.sendTurn({
            threadId: restriction.threadId,
            input: 'ordinary',
          }),
        ).rejects.toThrow('group_sync_activation_changed');
        await expect(
          withSessionToolRestriction(restriction, () =>
            adapter.sendTurn({
              threadId: restriction.threadId,
              input: 'wrong attempt',
              clientTurnId: 'foreign',
            }),
          ),
        ).rejects.toThrow('group_sync_activation_changed');
        controlled.push({
          type: 'system',
          subtype: 'init',
          session_id: 'native-sync',
          tools: [],
          mcp_servers: [],
          model: 'claude-sonnet',
        });
        await withSessionToolRestriction(restriction, () =>
          adapter.sendTurn({
            threadId: restriction.threadId,
            input: 'sync',
            clientTurnId: 'reserved-sync',
          }),
        );
        current = false;
        expect(() =>
          withSessionToolRestriction(restriction, () =>
            adapter.sendTurn({
              threadId: restriction.threadId,
              input: 'stale',
              clientTurnId: 'reserved-sync',
            }),
          ),
        ).toThrow('revoked');
        await adapter.stopSession(restriction.threadId);
        current = true;
        configHome = join(homedir(), '.claude-changed-sync');
        const before = mockQuery.mock.calls.length;
        await expect(
          withSessionToolRestriction(restriction, () =>
            adapter.startSession({
              threadId: restriction.threadId,
              provider: 'claude',
              resumeCursor: 'native-sync',
            }),
          ),
        ).rejects.toThrow('different engine home or credential profile');
        expect(mockQuery).toHaveBeenCalledTimes(before);
      } finally {
        await adapter.stopAll();
      }
    },
  );

  test.each(['2.1.307', '2.1.319', '2.1.323', undefined])(
    'refuses unqualified sync runtime %s before accepting a turn',
    async (version) => {
      // The binding key below names ~/.claude, so the engine home must be
      // that one: an inherited CLAUDE_CONFIG_DIR (a developer running inside
      // Claude Code with another config home) would bind elsewhere and fail
      // on the home check before the runtime check this test is about.
      vi.stubEnv('CLAUDE_CONFIG_DIR', join(homedir(), '.claude'));
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const controlled = Object.assign(createMockQuery([]), {
        initializationResult: vi
          .fn()
          .mockResolvedValue({ claude_code_version: version }),
      });
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter({
        readBundledVersion: () => version ?? null,
      });
      await expect(adapter.assertContextSyncRuntime()).rejects.toThrow(
        'group_sync_policy_unavailable',
      );
      expect(mockQuery).not.toHaveBeenCalled();
      await expect(
        withSessionToolRestriction(
          {
            threadId: 'sync-thread',
            nativeSessionId: 'native-sync',
            nativeBindingKey: nativeResumeBindingKey(
              'claude',
              join(homedir(), '.claude'),
              null,
            ),
            generation: 'generation',
            clientTurnId: 'reserved',
            assertCurrent() {},
          },
          () =>
            adapter.startSession({
              threadId: 'sync-thread',
              provider: 'claude',
              resumeCursor: 'native-sync',
            }),
        ),
      ).rejects.toThrow('group_sync_policy_unavailable');
      expect(controlled.close).toHaveBeenCalled();
      expect(await adapter.hasSession('sync-thread')).toBe(false);
    },
  );
  test('does not overstate local recovery events as provider acceptance', () => {
    expect(new ClaudeAdapter().metadata.recovery).not.toHaveProperty(
      'dispatchSettlement',
    );
  });

  beforeEach(() => {
    mockFindCliBinaryAsync.mockReset();
    mockFindCliBinaryAsync.mockResolvedValue(null);
    mockRunCliCommand.mockReset();
    mockRunCliCommand.mockResolvedValue(null);
  });

  afterEach(() => {
    mockDeleteSession.mockReset();
    mockForkSession.mockReset();
    mockListSessions.mockReset();
    mockQuery.mockReset();
    mockBuildCliRuntimePrerequisites.mockReset();
    mockAugmentedSpawnEnv.mockReset();
  });

  test.each(['home', 'profile'] as const)(
    'a native return refuses a changed %s before starting another Claude process',
    async (changed) => {
      let home = '/profiles/original';
      let profileRef = 'original';
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => ({
          env: { CLAUDE_CONFIG_DIR: home },
          profileRef,
        }),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      try {
        await adapter.startSession({
          provider: 'claude',
          threadId: 'binding-source',
          resumeCursor: 'native-source',
        });
        const event = (await iterator.next()).value;
        const bindingKey =
          event?.method === 'session.started'
            ? event.metadata?.nativeResumeBindingKey
            : undefined;
        if (typeof bindingKey !== 'string')
          throw new Error('No observed source binding');
        if (changed === 'home') home = '/profiles/replacement';
        else profileRef = 'replacement';
        expect(adapter.preparedTurnBinding('binding-source')).toMatchObject({
          bindingKey,
          nativeIdentity: { sessionId: 'native-source' },
        });
        await adapter.stopSession('binding-source');
        const invocations = mockQuery.mock.calls.length;
        await expect(
          adapter.startSession({
            provider: 'claude',
            threadId: 'binding-return',
            resumeCursor: 'native-source',
            requireNativeResumeIdentity: true,
            nativeResumeBindingKey: bindingKey,
          }),
        ).rejects.toThrow('different engine home or credential profile');
        expect(mockQuery).toHaveBeenCalledTimes(invocations);
      } finally {
        await adapter.stopAll();
      }
    },
  );

  test.each(['native-original', 'native-other'])(
    'exact native resume observes Claude init %s before reporting matched continuity',
    async (observedId) => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const claim = vi.fn();
      const adapter = new ClaudeAdapter({
        nativeSessionOwnership: {
          assertMutable: vi.fn(),
          claim,
          retired: vi.fn(),
        },
      });
      const events: Array<{
        method: string;
        code?: string;
        metadata?: Record<string, unknown>;
      }> = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      try {
        await adapter.startSession({
          provider: 'claude',
          threadId: 'strict-resume',
          resumeCursor: 'native-original',
          requireNativeResumeIdentity: true,
          metadata: { nativeResumeIdentity: 'matched' },
        });
        expect(claim).toHaveBeenCalledOnce();
        expect(
          events.some(
            (event) => event.metadata?.nativeResumeIdentity === 'matched',
          ),
        ).toBe(false);
        controlled.push({
          type: 'system',
          subtype: 'init',
          session_id: observedId,
          cwd: '/tmp/project',
          model: 'claude-sonnet',
          tools: [],
          mcp_servers: [],
        });
        if (observedId === 'native-original') {
          await vi.waitFor(() =>
            expect(events).toContainEqual(
              expect.objectContaining({
                method: 'session.configured',
                metadata: expect.objectContaining({
                  nativeResumeIdentity: 'matched',
                }),
              }),
            ),
          );
        } else {
          await vi.waitFor(() =>
            expect(events).toContainEqual(
              expect.objectContaining({
                method: 'runtime.error',
                code: 'engine-session-binding-dead',
                metadata: { nativeResumeIdentity: 'mismatch' },
              }),
            ),
          );
          expect(controlled.interrupt).toHaveBeenCalledOnce();
          expect(
            events.some(
              (event) => event.metadata?.nativeResumeIdentity === 'matched',
            ),
          ).toBe(false);
          expect(
            events.some((event) => event.method === 'turn.completed'),
          ).toBe(false);
        }
        expect(claim).toHaveBeenCalledOnce();
      } finally {
        await adapter.stopAll();
        await drain;
      }
    },
  );

  test.each(['claimed', 'refused'] as const)(
    'fresh native init is %s before publishing ready continuity',
    async (outcome) => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const order: string[] = [];
      let session: { status: string } | undefined;
      const statusAtClaim: Array<string | undefined> = [];
      const claim = vi.fn<(identityKey: string, sessionId: string) => void>(
        () => {
          statusAtClaim.push(session?.status);
          order.push('claim');
          if (outcome === 'refused')
            throw new Error('native ownership conflict');
        },
      );
      const adapter = new ClaudeAdapter({
        nativeSessionOwnership: {
          assertMutable: vi.fn(),
          claim,
          retired: vi.fn(),
        },
      });
      const events: Array<{ method: string; model?: string }> = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) {
          events.push(event);
          if (
            event.method === 'session.configured' &&
            event.model === 'native-observed-model'
          )
            order.push('configured');
        }
      })();
      try {
        const started = await adapter.startSession({
          provider: 'claude',
          threadId: 'fresh-native-init',
        });
        session = started;
        expect(claim).not.toHaveBeenCalled();
        controlled.push({
          type: 'system',
          subtype: 'init',
          session_id: 'native-fresh',
          cwd: '/tmp/project',
          model: 'native-observed-model',
          tools: [],
          mcp_servers: [],
        });
        if (outcome === 'claimed') {
          await vi.waitFor(() =>
            expect(order).toEqual(['claim', 'configured']),
          );
          expect(started.status).toBe('ready');
        } else {
          await vi.waitFor(() => expect(started.status).toBe('error'));
          expect(order).toEqual(['claim']);
          expect(
            events.some(
              (event) =>
                event.method === 'session.configured' &&
                event.model === 'native-observed-model',
            ),
          ).toBe(false);
        }
        expect(claim).toHaveBeenCalledOnce();
        expect(statusAtClaim).toEqual(['connecting']);
        expect(claim.mock.calls[0]?.[1]).toBe('fresh-native-init');
      } finally {
        await adapter.stopAll();
        await drain;
      }
    },
  );

  test('adopts an external session by forking it and persists only the distinct child cursor', async () => {
    mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const onProviderChildCreated = vi.fn();

    const session = await adapter.adoptSession?.(
      {
        provider: 'claude',
        threadId: 'station-child',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
        metadata: { adoptedFromThreadId: 'station-source' },
      },
      { onProviderChildCreated },
    );

    expect(mockForkSession).toHaveBeenCalledWith('vendor-source', {
      dir: '/workspace/project',
      title: 'Station continuation station-child',
    });
    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        cwd: '/workspace/project',
        model: 'claude-sonnet-4-6',
        resume: 'vendor-child',
        persistSession: true,
      }),
    });
    expect(onProviderChildCreated).toHaveBeenCalledWith('vendor-child');
    expect(session).toMatchObject({
      threadId: 'station-child',
      provider: 'claude',
      resumeCursor: 'vendor-child',
      cwd: '/workspace/project',
      controlMode: 'station-owned',
    });
  });

  test('refuses a fork result that reuses the external source cursor without starting a child query', async () => {
    mockForkSession.mockResolvedValue({ sessionId: 'vendor-source' });
    const adapter = new ClaudeAdapter();

    await expect(
      adapter.adoptSession?.({
        provider: 'claude',
        threadId: 'station-child',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
      }),
    ).rejects.toThrow('distinct child session');
    expect(mockQuery).not.toHaveBeenCalled();
    await expect(adapter.hasSession('station-child')).resolves.toBe(false);
  });

  test('leaves a reported child to ledger cleanup when SDK initialization fails', async () => {
    mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
    mockQuery.mockImplementation(() => {
      throw new Error('initialization failed');
    });
    mockDeleteSession.mockResolvedValue(undefined);
    const adapter = new ClaudeAdapter();
    const onProviderChildCreated = vi.fn();
    await expect(
      adapter.adoptSession(
        {
          provider: 'claude',
          threadId: 'station-child',
          sourceSessionId: 'vendor-source',
          sourceKind: 'claude-transcript',
          cwd: '/workspace/project',
        },
        { onProviderChildCreationStarted: () => {}, onProviderChildCreated },
      ),
    ).rejects.toThrow('initialization failed');
    expect(onProviderChildCreated).toHaveBeenCalledWith('vendor-child');
    expect(mockDeleteSession).not.toHaveBeenCalled();
    await adapter.discardSession('station-child', {
      adoptionKey: 'station-child',
      resumeCursor: 'vendor-child',
      sourceSessionId: 'vendor-source',
      cwd: '/workspace/project',
    });
    expect(mockDeleteSession).toHaveBeenCalledExactlyOnceWith('vendor-child', {
      dir: '/workspace/project',
    });
  });

  test('cold resume retains the adopted Claude source home through SDK init and refuses a changed home', async () => {
    const home = mkdtempSync(join(tmpdir(), 'station-claude-cold-source-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    try {
      const identity = deriveConfigHomeAffinity('claude-config-home', home)!;
      const getAppHomeEnv = vi.fn(async () => ({
        env: { CLAUDE_CONFIG_DIR: '/unused-profile-home' },
        profileRef: null,
      }));
      const options = {
        getAppHomeEnv,
        resolveSourceHome: (affinity: typeof identity.affinity) =>
          resolveConfigHomeAffinity('claude-config-home', home, affinity),
      };
      mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter(options);
      const child = await adapter.adoptSession(
        {
          provider: 'claude',
          threadId: 'station-child',
          sourceSessionId: 'vendor-source',
          sourceKind: 'claude-transcript',
          sourceAffinity: identity.affinity,
          cwd: '/workspace/project',
        },
        {
          onProviderChildCreationStarted: () => {},
          onProviderChildCreated: () => {},
        },
      );
      expect(child.resumeCursor).toEqual({
        claudeSessionId: 'vendor-child',
        sourceAffinity: identity.affinity,
      });
      await adapter.stopSession('station-child');
      const restarted = new ClaudeAdapter(options);
      mockQuery.mockReturnValue(
        createMockQuery([
          {
            type: 'system',
            subtype: 'init',
            session_id: 'vendor-child',
            cwd: '/workspace/project',
            model: 'claude-sonnet-4-6',
            tools: [],
            mcp_servers: [],
          },
        ]),
      );
      const resumed = await restarted.startSession({
        provider: 'claude',
        threadId: 'station-child',
        resumeCursor: child.resumeCursor,
        cwd: '/workspace/project',
        persistSession: true,
      });
      await vi.waitFor(() => expect(resumed.status).toBe('ready'));
      expect(resumed.resumeCursor).toEqual(child.resumeCursor);
      expect(getAppHomeEnv).not.toHaveBeenCalled();
      expect(mockQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({ resume: 'vendor-child' }),
        }),
      );
      await restarted.stopSession('station-child');
      const calls = mockQuery.mock.calls.length;
      vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'changed'));
      await expect(
        new ClaudeAdapter(options).startSession({
          provider: 'claude',
          threadId: 'station-child',
          resumeCursor: child.resumeCursor,
          cwd: '/workspace/project',
        }),
      ).rejects.toThrow('affinity');
      expect(mockQuery).toHaveBeenCalledTimes(calls);
      expect(getAppHomeEnv).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('reports creation only after source-home validation and before the SDK fork', async () => {
    const home = mkdtempSync(join(tmpdir(), 'station-claude-adoption-home-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    try {
      const identity = deriveConfigHomeAffinity('claude-config-home', home)!;
      const adapter = new ClaudeAdapter({
        resolveSourceHome: (affinity) =>
          resolveConfigHomeAffinity('claude-config-home', home, affinity),
      });
      const order: string[] = [];
      mockForkSession.mockImplementation(async () => {
        order.push('fork');
        return { sessionId: 'vendor-child' };
      });
      mockQuery.mockReturnValue(createMockQuery([]));
      const base = {
        provider: 'claude' as const,
        threadId: 'station-child',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
      };
      const hooks = {
        onProviderChildCreationStarted: vi.fn(() => {
          order.push('start');
        }),
        onProviderChildCreated: vi.fn(() => {
          order.push('child');
        }),
      };
      await expect(
        adapter.adoptSession(
          {
            ...base,
            sourceAffinity: { ...identity.affinity, ref: '0'.repeat(64) },
          },
          hooks,
        ),
      ).rejects.toThrow('affinity');
      expect(mockForkSession).not.toHaveBeenCalled();
      expect(hooks.onProviderChildCreationStarted).not.toHaveBeenCalled();
      await adapter.adoptSession(
        { ...base, sourceAffinity: identity.affinity },
        hooks,
      );
      expect(order).toEqual(['start', 'fork', 'child']);
      mockDeleteSession.mockResolvedValue(undefined);
      await adapter.discardSession('station-child', {
        adoptionKey: 'station-child',
        sourceAffinity: identity.affinity,
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: base.cwd,
        resumeCursor: 'vendor-child',
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('does not report successful adopted-child cleanup when SDK deletion fails', async () => {
    const adapter = new ClaudeAdapter();
    mockDeleteSession.mockRejectedValue(new Error('delete failed'));
    await expect(
      adapter.discardSession('station-child', {
        adoptionKey: 'station-child',
        sourceSessionId: 'vendor-source',
        cwd: '/workspace/project',
        resumeCursor: 'vendor-child',
      }),
    ).rejects.toThrow('delete failed');
    expect(mockDeleteSession).toHaveBeenCalledTimes(1);
  });

  test('keeps zero-match or ambiguous adopted-child recovery unresolved', async () => {
    const adapter = new ClaudeAdapter();
    const recovery = {
      adoptionKey: 'station-child',
      sourceSessionId: 'vendor-source',
      cwd: '/workspace/project',
      createdAt: '2026-09-06T00:00:00Z',
    };
    mockListSessions.mockResolvedValue([]);
    await expect(
      adapter.discardSession('station-child', recovery),
    ).rejects.toThrow('unique continuation');
    mockListSessions.mockResolvedValue(
      ['one', 'two'].map((sessionId) => ({
        sessionId,
        customTitle: 'Station continuation station-child',
        lastModified: Date.parse(recovery.createdAt),
      })),
    );
    await expect(
      adapter.discardSession('station-child', recovery),
    ).rejects.toThrow('unique continuation');
    expect(mockDeleteSession).not.toHaveBeenCalled();
  });

  test('deletes the provider transcript when an adopted session is discarded', async () => {
    mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
    mockQuery.mockReturnValue(createMockQuery([]));
    mockDeleteSession.mockResolvedValue(undefined);
    const adapter = new ClaudeAdapter();
    await adapter.adoptSession({
      provider: 'claude',
      threadId: 'station-child',
      sourceSessionId: 'vendor-source',
      sourceKind: 'claude-transcript',
      cwd: '/workspace/project',
    });

    await adapter.discardSession('station-child');

    expect(mockDeleteSession).toHaveBeenCalledWith('vendor-child', {
      dir: '/workspace/project',
    });
    await expect(adapter.hasSession('station-child')).resolves.toBe(false);
  });

  test('deletes a persisted provider cursor during restart reconciliation', async () => {
    mockDeleteSession.mockResolvedValue(undefined);
    const adapter = new ClaudeAdapter();

    await adapter.discardSession('station-child', {
      cwd: '/workspace/project',
      resumeCursor: 'vendor-child',
    });

    expect(mockDeleteSession).toHaveBeenCalledWith('vendor-child', {
      dir: '/workspace/project',
    });
  });

  test('recovers a crash-before-cursor fork by exact title and recent modification time', async () => {
    mockListSessions.mockResolvedValue([
      {
        sessionId: 'wrong-title',
        customTitle: 'Station continuation another-child',
        createdAt: Date.parse('2020-01-01T00:00:00.000Z'),
        lastModified: Date.parse('2026-07-22T00:00:01.000Z'),
      },
      {
        sessionId: 'vendor-child',
        customTitle: 'Station continuation station-child',
        createdAt: Date.parse('2020-01-01T00:00:00.000Z'),
        lastModified: Date.parse('2026-07-22T00:00:01.000Z'),
      },
    ]);
    mockDeleteSession.mockResolvedValue(undefined);
    const adapter = new ClaudeAdapter();

    await adapter.discardSession('station-child', {
      adoptionKey: 'station-child',
      createdAt: '2026-07-22T00:00:00.000Z',
      cwd: '/workspace/project',
    });

    expect(mockListSessions).toHaveBeenCalledWith({
      dir: '/workspace/project',
    });
    expect(mockDeleteSession).toHaveBeenCalledWith('vendor-child', {
      dir: '/workspace/project',
    });
  });

  test('returns the actual proxy route with the same environment sent to the SDK', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const route = {
      connectionId: 'proxy-home',
      label: 'home-media',
      endpoint: 'https://proxy.example',
    };
    const adapter = new ClaudeAdapter({
      getConnectionLaunch: async () => ({
        env: {
          ANTHROPIC_BASE_URL: route.endpoint,
          ANTHROPIC_AUTH_TOKEN: 'private-proxy-key',
        },
        args: [],
        route,
      }),
    });
    const session = await adapter.startSession({
      provider: 'claude',
      threadId: 'proxy-route-return',
      cwd: '/tmp',
      metadata: { modelRoute: { label: 'spoofed' } },
    });
    expect(session.modelRoute).toEqual(route);
    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          env: expect.objectContaining({
            ANTHROPIC_AUTH_TOKEN: 'private-proxy-key',
          }),
        }),
      }),
    );
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    await events.next();
    const configured = await events.next();
    expect(configured.value).toMatchObject({
      method: 'session.configured',
      metadata: { modelRoute: route },
    });
    await events.return?.();
  });

  test('deletes a fork when starting its query throws', async () => {
    mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
    mockQuery.mockImplementation(() => {
      throw new Error('query failed');
    });
    mockDeleteSession.mockResolvedValue(undefined);
    const adapter = new ClaudeAdapter();

    await expect(
      adapter.adoptSession({
        provider: 'claude',
        threadId: 'station-child',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
      }),
    ).rejects.toThrow('query failed');
    expect(mockDeleteSession).toHaveBeenCalledWith('vendor-child', {
      dir: '/workspace/project',
    });
  });

  test('maps Claude SDK stream events to canonical runtime events', async () => {
    mockQuery.mockReturnValue(
      createMockQuery([
        {
          type: 'system',
          subtype: 'session_state_changed',
          state: 'running',
          uuid: 'm1',
          session_id: 'thread-1',
        },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'hello' },
          },
          uuid: 'm2',
          session_id: 'thread-1',
        },
        {
          type: 'tool_progress',
          tool_use_id: 'tool-1',
          tool_name: 'Read',
          parent_tool_use_id: null,
          elapsed_time_seconds: 1,
          uuid: 'm3',
          session_id: 'thread-1',
        },
        {
          type: 'result',
          subtype: 'success',
          result: 'done',
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 5 },
          uuid: 'm4',
          session_id: 'thread-1',
        },
      ]),
    );

    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-1',
      cwd: '/tmp/project',
      modelId: 'claude-sonnet-4-6',
    });
    await adapter.sendTurn({
      threadId: 'thread-1',
      input: 'Inspect this codebase',
    });

    const methods = [
      (await iterator.next()).value.method,
      (await iterator.next()).value.method,
      (await iterator.next()).value.method,
      (await iterator.next()).value.method,
      (await iterator.next()).value.method,
      (await iterator.next()).value.method,
    ];

    expectCanonicalSessionLifecycle(methods);
    expect(methods).toEqual([
      'session.started',
      'session.configured',
      'turn.started',
      'session.state-changed',
      'content.text-delta',
      'tool.progress',
    ]);
  });

  // station#3320: a resumed query() continues the cost total its transcript
  // saved (Agent SDK 0.3.278 `total_cost_usd`; confirmed live with these
  // figures), so the session's cost must be the latest figure, not the sum.
  test.each([
    ['resumes its transcript', 'native-transcript', 0.0324923],
    ['restarts without resume', undefined, 0.030603 + 0.0324923],
  ])(
    'a second engine process that %s folds to the right session cost',
    async (_label, resumeCursor, expectedCost) => {
      const result = (total_cost_usd: number) => ({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'done',
        stop_reason: 'end_turn',
        num_turns: 1,
        usage: { input_tokens: 10, output_tokens: 3 },
        total_cost_usd,
        uuid: `result-${crypto.randomUUID()}`,
        session_id: 'native-transcript',
      });
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const costEvents = () =>
        events.filter(
          (event) =>
            event.method === 'token-usage.updated' &&
            event.reportedCostUsd !== undefined,
        );

      mockQuery.mockReturnValueOnce(createMockQuery([result(0.030603)]));
      await adapter.startSession({ provider: 'claude', threadId: 'cost' });
      await vi.waitFor(() => expect(costEvents()).toHaveLength(1));
      await adapter.stopSession('cost');

      mockQuery.mockReturnValueOnce(createMockQuery([result(0.0324923)]));
      await adapter.startSession({
        provider: 'claude',
        threadId: 'cost',
        ...(resumeCursor ? { resumeCursor } : {}),
        // A marker copied from an earlier start must not claim a resume.
        metadata: { nativeSessionResumed: true },
      });
      await vi.waitFor(() => expect(costEvents()).toHaveLength(2));
      expect(mockQuery.mock.calls.at(-1)?.[0].options.resume).toBe(
        resumeCursor,
      );
      await adapter.stopAll();
      await drain;

      expect(foldUsageEvents(events).reportedCostUsd).toBeCloseTo(
        expectedCost,
        10,
      );
    },
  );

  test.each([
    {
      name: 'exact Unicode composition',
      input: 'Contexte café  \n  Résumé Δ\t\n\nsecond.  ',
      ambientContext: 'Contexte café  ',
      displayInput: '  Résumé Δ\t\n\nsecond.  ',
      blocks: [
        { type: 'text', text: 'Contexte café  \n' },
        { type: 'text', text: '  Résumé Δ\t\n\nsecond.  ' },
      ],
    },
    {
      name: 'skill enrichment',
      input: 'Context\nUse the selected skill.\nQuestion',
      ambientContext: 'Context',
      displayInput: 'Question',
    },
    {
      name: 'review display summary',
      input: 'Context\nFull review instructions',
      ambientContext: 'Context',
      displayInput: 'Review request',
    },
    {
      name: 'legacy display input without context',
      input: 'Context\nQuestion',
      displayInput: 'Question',
    },
    { name: 'canonical-only input', input: 'Question' },
    {
      name: 'empty input',
      input: '',
      ambientContext: 'Context',
      displayInput: '',
    },
    {
      name: 'blank context',
      input: '  ',
      ambientContext: '  ',
      displayInput: '  ',
    },
    {
      name: 'missing display input',
      input: 'Context\nQuestion',
      ambientContext: 'Context',
    },
    {
      name: 'empty display input',
      input: 'Context\n',
      ambientContext: 'Context',
      displayInput: '',
    },
  ])(
    'queues $name while retaining the Station event prompt (#685)',
    async ({ name: _name, blocks, ...input }) => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = 'thread-ambient';

      try {
        await adapter.startSession({ provider: 'claude', threadId });
        await iterator.next(); // session.started
        await iterator.next(); // session.configured
        await adapter.sendTurn({ threadId, ...input });

        const turnStarted = await iterator.next();
        expect(turnStarted.value).toMatchObject({
          method: 'turn.started',
          prompt: input.displayInput ?? input.input,
          ...(input.ambientContext
            ? { ambientContext: input.ambientContext }
            : {}),
        });

        const promptQueue = mockQuery.mock.calls[0][0].prompt;
        const queued = await promptQueue[Symbol.asyncIterator]().next();
        expect(queued.value.message).toEqual({
          role: 'user',
          content: blocks ?? input.input,
        });
      } finally {
        await adapter.stopSession(threadId);
      }
    },
  );

  test('#6859 steerTurn asks the live query to background the command it waits on', async () => {
    const controlled = Object.assign(createControlledMockQuery(), {
      backgroundTasks: vi.fn().mockResolvedValue(true),
    });
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-steer-move',
    });
    const turn = await adapter.sendTurn({
      threadId: 'thread-steer-move',
      input: 'run the tests',
    });
    controlled.push({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'tests',
            name: 'Bash',
            input: { command: 'npm test' },
          },
        ],
      },
      uuid: 'assistant-1',
      session_id: 'thread-steer-move',
    });
    for (;;) {
      const { value } = await events.next();
      if (value.method === 'tool.started') break;
    }
    const later = Date.now() + 5_000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await adapter.steerTurn('thread-steer-move', 'stop at one', turn.turnId);
    } finally {
      now.mockRestore();
    }
    await vi.waitFor(() =>
      expect(controlled.backgroundTasks.mock.calls).toEqual([['tests']]),
    );
    await adapter.stopSession('thread-steer-move');
  });

  test('a designated running chat adds Station Control in place before its next turn and keeps authored servers', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    mockQuery.mockReturnValue(controlled);
    let designated = false;
    const instance = { connect: vi.fn(), close: vi.fn() };
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => designated,
      resolveCoordinatorStationControl: async () => ({
        ...GENUINE_STATION_CONTROL_TOOLSERVER,
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: () => instance,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const until = async (method: string) => {
      for (let i = 0; i < 30; i++) {
        const event = (await iterator.next()).value;
        if (event?.method === method) return event;
      }
      throw new Error('event missing');
    };
    const threadId = 'coordinator-refresh';
    await adapter.startSession({
      provider: 'claude',
      threadId,
      agent: {
        slug: 'writer',
        toolServers: [
          {
            id: 'third-party',
            transport: 'stdio',
            command: process.execPath,
            args: ['--version'],
          },
        ],
      },
    });
    const first = await adapter.sendTurn({ threadId, input: 'first' });
    await until('turn.started');
    designated = true;
    expect(controlled.setMcpServers).not.toHaveBeenCalled();
    await completeClaudeTurn(controlled, threadId, iterator);
    const next = await adapter.sendTurn({ threadId, input: 'next' });
    expect(next.turnId).not.toBe(first.turnId);
    expect(controlled.setMcpServers).toHaveBeenCalledWith(
      expect.objectContaining({
        'third-party': expect.objectContaining({ type: 'stdio' }),
        'station-control': expect.objectContaining({ type: 'sdk', instance }),
      }),
    );
    expect(controlled.mcpServerStatus).toHaveBeenCalled();
    await adapter.stopSession(threadId);
  });

  test('an uncertain MCP refresh refuses the turn and is not repeated', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    controlled.setMcpServers.mockRejectedValueOnce(new Error('transport lost'));
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => ({
        ...GENUINE_STATION_CONTROL_TOOLSERVER,
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: () => ({
        connect: vi.fn(),
        close: vi.fn(),
      }),
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-uncertain',
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-uncertain', input: 'go' }),
    ).rejects.toThrow('could not confirm');
    await expect(
      adapter.sendTurn({ threadId: 'refresh-uncertain', input: 'retry' }),
    ).rejects.toThrow('could not confirm');
    expect(controlled.setMcpServers).toHaveBeenCalledTimes(1);
    await adapter.stopSession('refresh-uncertain');
  });

  test('concurrent turns cannot start two coordinator refreshes', async () => {
    const controlled = createControlledMockQuery();
    let release!: (value: never[]) => void;
    controlled.mcpServerStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => ({
        ...GENUINE_STATION_CONTROL_TOOLSERVER,
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: () => ({
        connect: vi.fn(),
        close: vi.fn(),
      }),
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-concurrent',
    });
    const first = adapter.sendTurn({
      threadId: 'refresh-concurrent',
      input: 'first',
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-concurrent', input: 'second' }),
    ).rejects.toThrow('could not confirm');
    release([]);
    await first;
    expect(controlled.setMcpServers).toHaveBeenCalledTimes(1);
    await adapter.stopSession('refresh-concurrent');
  });

  test('coordinator refresh preserves the Agent tool selection', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    controlled.mcpServerStatus.mockResolvedValue([
      {
        name: 'station-control',
        source: 'sdk',
        status: 'connected',
        tools: [{ name: 'read_conversation' }],
      },
    ]);
    mockQuery.mockReturnValue(controlled);
    const createControl = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => ({
        id: 'station-control',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        toolNames: ['read_conversation', 'delegate_task'],
        allowedTools: ['read_conversation'],
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: createControl,
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-selection',
    });
    await adapter.sendTurn({ threadId: 'refresh-selection', input: 'go' });
    expect(createControl).toHaveBeenCalledWith(
      'refresh-selection',
      undefined,
      ['read_conversation'],
      0,
    );
    await adapter.stopSession('refresh-selection');
  });

  test('coordinator refresh refuses when the canonical server is unavailable', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    mockQuery.mockReturnValue(controlled);
    const createControl = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => undefined,
      createInProcessCoordinatorStationControl: createControl,
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-unavailable',
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-unavailable', input: 'go' }),
    ).rejects.toThrow('could not confirm');
    expect(createControl).not.toHaveBeenCalled();
    expect(controlled.setMcpServers).not.toHaveBeenCalled();
    await adapter.stopSession('refresh-unavailable');
  });

  test('a same-named third-party server is not replaced by coordinator refresh', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      createInProcessCoordinatorStationControl: () => ({
        connect: vi.fn(),
        close: vi.fn(),
      }),
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-impostor',
      agent: {
        slug: 'writer',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: process.execPath,
            args: ['--version'],
          },
        ],
      },
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-impostor', input: 'go' }),
    ).rejects.toThrow('station-control');
    expect(controlled.setMcpServers).not.toHaveBeenCalled();
    await adapter.stopSession('refresh-impostor');
  });

  test('#2415: a send racing a dispatched turn is refused before any effect, and the next send after its result is accepted', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const until = async (predicate: (event: any) => boolean) => {
      for (let seen = 0; seen < 30; seen++) {
        const event = (await iterator.next()).value;
        if (predicate(event)) return event;
      }
      throw new Error('expected event never arrived');
    };
    const threadId = 'thread-concurrent-send';
    await adapter.startSession({ provider: 'claude', threadId });
    const first = await adapter.sendTurn({ threadId, input: 'first' });
    await until((event) => event.method === 'turn.started');
    const queued = mockQuery.mock.calls[0][0].prompt[Symbol.asyncIterator]();
    await expect(queued.next()).resolves.toMatchObject({
      value: { uuid: first.turnId },
    });

    const refusal = await adapter.sendTurn({ threadId, input: 'second' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(SendTurnRefusedError);
    expect((refusal as Error).message).toContain('already has an active turn');

    // The running turn keeps its identity: its result closes IT, not a
    // turn the refused send would have minted.
    controlled.push({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: 'result-first',
      session_id: threadId,
    });
    await expect(
      until((event) => event.method === 'turn.completed'),
    ).resolves.toMatchObject({ turnId: first.turnId });

    const next = await adapter.sendTurn({ threadId, input: 'third' });
    expect(next.turnId).not.toBe(first.turnId);
    // Only the first and third prompts ever entered the SDK queue.
    await expect(queued.next()).resolves.toMatchObject({
      value: { uuid: next.turnId },
    });
    await adapter.stopSession(threadId);
  });

  test('#2415: a send after Stop was requested is still accepted before the stopped turn reports its result', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const threadId = 'thread-send-after-stop';
    await adapter.startSession({ provider: 'claude', threadId });
    const first = await adapter.sendTurn({ threadId, input: 'first' });
    await expect(
      adapter.interruptTurn(threadId, first.turnId),
    ).resolves.toMatchObject({ outcome: 'cancelled' });
    // The stopped turn's own result has not arrived yet; the refusal above
    // must not turn Stop-then-send into a refusal.
    const next = await adapter.sendTurn({ threadId, input: 'after stop' });
    expect(next.turnId).not.toBe(first.turnId);
    await adapter.stopSession(threadId);
  });

  describe('#2415 review: a send after Stop whose setup throws cannot wedge the session', () => {
    const interruptedResult = (sessionId: string) => ({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'interrupted',
      stop_reason: null,
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 0 },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: sessionId,
    });

    test('the stopped turn reports its result AFTER the failed send', async () => {
      const controlled = createControlledMockQuery();
      controlled.setModel.mockRejectedValueOnce(new Error('query ended'));
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'thread-stop-setup-throws-late-result';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      await expect(
        adapter.sendTurn({ threadId, input: 'B', modelId: 'claude-opus-4-6' }),
      ).rejects.toThrow('query ended');
      // B never reached the engine, so it is not the active turn: a second
      // Stop still targets A rather than aborting a turn that never started.
      await expect(adapter.interruptTurn(threadId)).resolves.toMatchObject({
        outcome: 'cancelled',
        turnId: a.turnId,
      });
      controlled.push(interruptedResult(threadId));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const c = await adapter.sendTurn({ threadId, input: 'C' });
      expect(c.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });

    test('the stopped turn reports its result BEFORE the failed send throws', async () => {
      const controlled = createControlledMockQuery();
      let rejectSetModel!: (error: Error) => void;
      controlled.setModel.mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectSetModel = reject;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'thread-stop-setup-throws-early-result';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = adapter.sendTurn({
        threadId,
        input: 'B',
        modelId: 'claude-opus-4-6',
      });
      controlled.push(interruptedResult(threadId));
      await new Promise((resolve) => setTimeout(resolve, 0));
      rejectSetModel(new Error('query ended'));
      await expect(b).rejects.toThrow('query ended');
      const c = await adapter.sendTurn({ threadId, input: 'C' });
      expect(c.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });
  });

  describe('#2415 verifier probes, closed by the #2324 turn ledger', () => {
    const successResult = (sessionId: string, uuids?: string[]) => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: sessionId,
      ...(uuids
        ? { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }
        : {}),
    });
    const interruptedResult = (sessionId: string) => ({
      ...successResult(sessionId),
      is_error: true,
      result: 'interrupted',
      stop_reason: null,
    });
    const collect = (adapter: ClaudeAdapter) => {
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      return events;
    };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    test('PROBE-A: a stopped turn that finishes on its own while the next send’s setup fails cannot wedge the session', async () => {
      const controlled = createControlledMockQuery();
      let rejectSetModel!: (error: Error) => void;
      controlled.setModel.mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectSetModel = reject;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'probe-a';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const events = collect(adapter);
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = adapter.sendTurn({
        threadId,
        input: 'B',
        modelId: 'claude-opus-4-6',
      });
      // A's natural completion raced the Stop: a SUCCESS result.
      controlled.push(successResult(threadId));
      await flush();
      rejectSetModel(new Error('query ended'));
      await expect(b).rejects.toThrow('query ended');
      const c = await adapter.sendTurn({ threadId, input: 'C' });
      expect(c.turnId).not.toBe(a.turnId);
      // A is fully gone, not merely exempt: C runs, and C's own result
      // closes C.
      expect(
        events.filter((event) => event.method === 'turn.completed'),
      ).toEqual([]);
      controlled.push(successResult(threadId));
      await flush();
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual([c.turnId]);
      await adapter.stopSession(threadId);
    });

    test('PROBE-B: a send issued synchronously from a turn.completed listener is accepted', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = 'probe-b';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      controlled.push(successResult(threadId));
      let completed: any;
      for (let seen = 0; seen < 20; seen++) {
        const event = (await iterator.next()).value;
        if (event?.method === 'turn.completed') {
          completed = event;
          break;
        }
      }
      expect(completed).toMatchObject({ turnId: a.turnId });
      const next = await adapter.sendTurn({ threadId, input: 'follow-up' });
      expect(next.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });

    test('PROBE-C: after the stopped turn’s receipt, a send racing the turn queued behind the Stop is refused', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'probe-c';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      controlled.push(interruptedResult(threadId));
      await flush();
      await expect(
        adapter.sendTurn({ threadId, input: 'D' }),
      ).rejects.toBeInstanceOf(SendTurnRefusedError);
      expect(b.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });

    test('PROBE-D: the Stop exemption is the STOPPED turn’s — a send racing the send queued behind a pending Stop is refused', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'probe-d';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      // A's result has NOT arrived: its Stop is still pending.
      await adapter.sendTurn({ threadId, input: 'B' });
      await expect(
        adapter.sendTurn({ threadId, input: 'D' }),
      ).rejects.toBeInstanceOf(SendTurnRefusedError);
      await adapter.stopSession(threadId);
    });

    test('a stopped turn’s SUCCESS result arriving after the next send is never published as that send’s completion', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events = collect(adapter);
      const threadId = 'stopped-success-after-next-send';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      // Without uuids (an older CLI) the SDK still answers in order: A first.
      controlled.push(successResult(threadId));
      await flush();
      expect(
        events.filter((event) => event.method === 'turn.completed'),
      ).toEqual([]);
      // B's own result closes B.
      controlled.push(successResult(threadId, [b.turnId]));
      await flush();
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual([b.turnId]);
      await adapter.stopSession(threadId);
    });

    test('a result naming a send still held as queued publishes that send’s start before its completion', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events = collect(adapter);
      const threadId = 'queued-send-merged';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      // B is queued behind the stopped A; the engine merges it into one
      // turn whose result names both.
      controlled.push(successResult(threadId, [a.turnId, b.turnId]));
      await flush();
      const bEvents = events
        .filter(
          (event) =>
            event.turnId === b.turnId &&
            (event.method === 'turn.started' ||
              event.method === 'turn.completed'),
        )
        .map((event) => event.method);
      expect(bEvents).toEqual(['turn.started', 'turn.completed']);
      await adapter.stopSession(threadId);
    });

    test('with uuids, a stopped turn’s success result is attributed by uuid even when a later send is running', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events = collect(adapter);
      const threadId = 'stopped-success-by-uuid';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      controlled.push(successResult(threadId, [a.turnId]));
      await flush();
      controlled.push(successResult(threadId, [b.turnId]));
      await flush();
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual([b.turnId]);
      await adapter.stopSession(threadId);
    });
  });

  describe('Claude API client-version refusal', () => {
    const versionError =
      '400 {"error":{"type":"invalid_request_error","message":"claude-cli does not support this model; version 2.1.251 or newer is required. Run claude update."}}';
    const endpoint = 'https://proxy.example.invalid/private-route';

    test.each([
      {
        label: 'configured proxy',
        baseUrl: endpoint,
        text: versionError,
        explain: true,
      },
      {
        label: 'direct connection',
        baseUrl: undefined,
        text: versionError,
        explain: false,
      },
      {
        label: 'default endpoint',
        baseUrl: 'https://api.anthropic.com/',
        text: versionError,
        explain: false,
      },
      {
        label: 'malformed endpoint',
        baseUrl: 'not a URL',
        text: versionError,
        explain: false,
      },
      {
        label: 'unrelated API error',
        baseUrl: endpoint,
        text: '400 invalid_request_error: Extra inputs are not permitted',
        explain: false,
      },
    ])('$label', async ({ baseUrl, text, explain }) => {
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () =>
          baseUrl === undefined ? undefined : { ANTHROPIC_BASE_URL: baseUrl },
      });
      const events: Array<{ method: string }> = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'claude-client-version-refusal';
      mockQuery.mockReturnValue(
        createMockQuery([
          {
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            errors: [text],
            num_turns: 1,
            session_id: threadId,
            uuid: 'version-refusal-result',
          },
        ]),
      );
      await adapter.startSession({ provider: 'claude', threadId });
      try {
        await vi.waitFor(() => {
          expect(
            events.find((event) => event.method === 'runtime.error'),
          ).toMatchObject({
            code: 'engine-turn-failed',
            message: explain
              ? 'Claude reported a client version requirement. If the connection uses a model proxy, check the proxy’s upstream client version.'
              : text,
          });
        });
      } finally {
        await adapter.stopSession(threadId);
      }
    });
  });

  describe('#2324 a send while the engine runs a turn it opened itself', () => {
    const replyFrame = (sessionId: string) => ({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'finished' },
      },
      uuid: `frame-${crypto.randomUUID()}`,
      session_id: sessionId,
    });
    const providerResult = (sessionId: string) => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'finished',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      origin: { kind: 'task-notification' },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: sessionId,
    });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    test('is refused with the retryable provider-turn code, and accepted once that turn ends', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'provider-turn-refusal';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push(replyFrame(threadId));
      await flush();
      const refusal = await adapter
        .sendTurn({ threadId, input: 'during' })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refusal).toBeInstanceOf(ProviderTurnInProgressError);
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      expect((refusal as { code?: string }).code).toBe(
        'provider_turn_in_progress',
      );
      // No effect: nothing entered the SDK queue.
      const queued = mockQuery.mock.calls[0][0].prompt[Symbol.asyncIterator]();
      controlled.push(providerResult(threadId));
      await flush();
      const after = await adapter.sendTurn({ threadId, input: 'after' });
      await expect(queued.next()).resolves.toMatchObject({
        value: { uuid: after.turnId },
      });
      await adapter.stopSession(threadId);
    });

    test('a provider turn that opens while a send’s setup awaits the SDK refuses that send before its prompt is queued', async () => {
      const controlled = createControlledMockQuery();
      let resolveSetModel!: () => void;
      controlled.setModel.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSetModel = resolve;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'provider-turn-during-setup';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const send = adapter.sendTurn({
        threadId,
        input: 'during setup',
        modelId: 'claude-opus-4-6',
      });
      controlled.push(replyFrame(threadId));
      await flush();
      resolveSetModel();
      await expect(send).rejects.toBeInstanceOf(ProviderTurnInProgressError);
      await adapter.stopSession(threadId);
    });

    test('a provider turn still open when the SDK iterator ends is closed there, with its trigger and no authority', async () => {
      const controlled = createMockQuery([replyFrame('iterator-end')]);
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'iterator-end',
      });
      await flush();
      await flush();
      const started = events.find((event) => event.method === 'turn.started');
      expect(started).toMatchObject({ metadata: { trigger: 'provider' } });
      expect(
        events.find((event) => event.method === 'turn.completed'),
      ).toMatchObject({
        turnId: started.turnId,
        finishReason: 'other',
        metadata: { trigger: 'provider' },
      });
      await adapter.stopSession('iterator-end');
    });

    test('a provider turn whose result never came is closed when the next SDK turn begins', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'provider-turn-next-init';
      await adapter.startSession({ provider: 'claude', threadId });
      const init = () => ({
        type: 'system',
        subtype: 'init',
        session_id: threadId,
        cwd: '/workspace',
        model: 'claude-sonnet-4-6',
        capabilities: ['msg_lifecycle_v1'],
        uuid: `init-${crypto.randomUUID()}`,
      });
      // A CLI that reports command lifecycle: an init with no `started`
      // before it is a turn the engine began itself; its first frame opens it.
      controlled.push(init());
      controlled.push(replyFrame(threadId));
      await flush();
      const first = events.find((event) => event.method === 'turn.started');
      expect(first).toMatchObject({ metadata: { trigger: 'provider' } });
      // Its result is lost; the engine starts another turn of its own.
      controlled.push(init());
      controlled.push(replyFrame(threadId));
      await flush();
      const starts = events.filter((event) => event.method === 'turn.started');
      expect(starts).toHaveLength(2);
      expect(
        events.find((event) => event.method === 'turn.completed'),
      ).toMatchObject({
        turnId: first.turnId,
        finishReason: 'other',
        metadata: {
          trigger: 'provider',
          closedWithoutResult: 'next-turn-started',
        },
      });
      await adapter.stopSession(threadId);
    });

    test('a reply to a user message Station did not send is not taken for a turn the engine opened itself', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'foreign-user-message';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push({
        ...replyFrame(threadId),
        user_message_uuid: 'not-a-station-turn',
        user_message_uuids: ['not-a-station-turn'],
      });
      await flush();
      expect(events.some((event) => event.method === 'turn.started')).toBe(
        false,
      );
      // It does not block a send the way a provider turn would.
      await expect(
        adapter.sendTurn({ threadId, input: 'mine' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('F1: a provider turn that fails ends with a runtime.error carrying its trigger', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'provider-turn-fails';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push(replyFrame(threadId));
      await flush();
      const started = events.find((event) => event.method === 'turn.started');
      controlled.push({
        ...providerResult(threadId),
        subtype: 'error_during_execution',
        is_error: true,
        result: 'API Error: overloaded',
      });
      await flush();
      expect(
        events.find((event) => event.method === 'runtime.error'),
      ).toMatchObject({
        turnId: started.turnId,
        code: 'engine-turn-failed',
        metadata: { trigger: 'provider' },
      });
      await adapter.stopSession(threadId);
    });

    test('Stop on a provider turn aborts it with its trigger, and a send after the Stop is accepted', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'provider-turn-stop';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push(replyFrame(threadId));
      await flush();
      const started = events.find((event) => event.method === 'turn.started');
      expect(started).toMatchObject({ metadata: { trigger: 'provider' } });
      await expect(adapter.interruptTurn(threadId)).resolves.toMatchObject({
        outcome: 'cancelled',
        turnId: started.turnId,
      });
      expect(
        events.find((event) => event.method === 'turn.aborted'),
      ).toMatchObject({
        turnId: started.turnId,
        metadata: { trigger: 'provider' },
      });
      const next = await adapter.sendTurn({ threadId, input: 'after stop' });
      expect(next.turnId).not.toBe(started.turnId);
      await adapter.stopSession(threadId);
    });
  });

  describe('#2324 review: engine order, queued sends, and turns that never reply', () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const init = (threadId: string) => ({
      type: 'system',
      subtype: 'init',
      session_id: threadId,
      cwd: '/workspace',
      model: 'claude-sonnet-4-6',
      capabilities: ['msg_lifecycle_v1'],
      uuid: `init-${crypto.randomUUID()}`,
    });
    const lifecycle = (
      threadId: string,
      uuid: string,
      state: 'queued' | 'started' | 'completed' | 'cancelled',
    ) => ({
      type: 'command_lifecycle',
      command_uuid: uuid,
      state,
      uuid: `lc-${crypto.randomUUID()}`,
      session_id: threadId,
    });
    const result = (threadId: string, uuids: string[], extra = {}) => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: threadId,
      ...(uuids.length
        ? { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }
        : {}),
      ...extra,
    });
    const frame = (threadId: string, uuids: string[] = []) => ({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'x' },
      },
      uuid: `frame-${crypto.randomUUID()}`,
      session_id: threadId,
      ...(uuids.length
        ? { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }
        : {}),
    });

    /** A session whose first turn ran and whose CLI reports lifecycle. */
    async function lifecycleSession(
      threadId: string,
      queryExtras: Record<string, unknown> = {},
    ) {
      const controlled = Object.assign(
        createControlledMockQuery(),
        queryExtras,
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({ provider: 'claude', threadId });
      const first = await adapter.sendTurn({ threadId, input: 'first' });
      controlled.push(lifecycle(threadId, first.turnId, 'started'));
      controlled.push(init(threadId));
      controlled.push(result(threadId, [first.turnId]));
      await flush();
      return { controlled, adapter, events, first };
    }
    const methods = (events: any[], from = 0) =>
      events
        .slice(from)
        .filter((event) =>
          ['turn.started', 'turn.completed', 'turn.aborted'].includes(
            event.method,
          ),
        )
        .map((event) => `${event.method}:${event.turnId}`);

    test('H1: a queued send publishes its start when the engine starts it, not when Station queued it', async () => {
      const threadId = 'deferred-start';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await flush();
      expect(methods(events, from)).toEqual([]);
      controlled.push(lifecycle(threadId, u.turnId, 'started'));
      await flush();
      expect(methods(events, from)).toEqual([`turn.started:${u.turnId}`]);
      expect(
        events.find(
          (event) =>
            event.method === 'turn.started' && event.turnId === u.turnId,
        ),
      ).toMatchObject({ prompt: 'second' });
      await adapter.stopSession(threadId);
    });

    test('M1: Stop on a queued send withdraws it from the engine queue — an abort, never a start', async () => {
      const threadId = 'stop-queued-withdrawn';
      const cancelAsyncMessage = vi.fn().mockResolvedValue(true);
      const { controlled, adapter, events } = await lifecycleSession(threadId, {
        cancelAsyncMessage,
      });
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await expect(adapter.interruptTurn(threadId, u.turnId)).resolves.toEqual({
        outcome: 'cancelled',
        turnId: u.turnId,
      });
      expect(cancelAsyncMessage).toHaveBeenCalledWith(u.turnId);
      expect(controlled.interrupt).not.toHaveBeenCalled();
      expect(methods(events, from)).toEqual([`turn.aborted:${u.turnId}`]);
      // Its later cancellation frame adds nothing; the next send is free.
      controlled.push(lifecycle(threadId, u.turnId, 'cancelled'));
      await flush();
      expect(methods(events, from)).toEqual([`turn.aborted:${u.turnId}`]);
      await expect(
        adapter.sendTurn({ threadId, input: 'third' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('M1: Stop on a queued send the engine already took stops it the moment it starts', async () => {
      const threadId = 'stop-queued-on-start';
      const cancelAsyncMessage = vi.fn().mockResolvedValue(false);
      const { controlled, adapter, events } = await lifecycleSession(threadId, {
        cancelAsyncMessage,
      });
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await expect(adapter.interruptTurn(threadId, u.turnId)).resolves.toEqual({
        outcome: 'cancelled',
        turnId: u.turnId,
      });
      expect(controlled.interrupt).not.toHaveBeenCalled();
      expect(methods(events, from)).toEqual([]);
      controlled.push(lifecycle(threadId, u.turnId, 'started'));
      await flush();
      expect(methods(events, from)).toEqual([
        `turn.started:${u.turnId}`,
        `turn.aborted:${u.turnId}`,
      ]);
      expect(controlled.interrupt).toHaveBeenCalledOnce();
      // Its interrupted result is the Stop's receipt, not a failure.
      controlled.push(
        result(threadId, [u.turnId], {
          is_error: true,
          result: 'interrupted',
          stop_reason: null,
        }),
      );
      await flush();
      expect(events.some((event) => event.method === 'runtime.error')).toBe(
        false,
      );
      await adapter.stopSession(threadId);
    });

    test('M-1: a queued send whose Stop could not withdraw it, when the engine fails before starting it, still reaches the transcript and ends', async () => {
      const threadId = 'queued-then-engine-fails';
      const cancelAsyncMessage = vi.fn().mockResolvedValue(false);
      const { controlled, adapter, events } = await lifecycleSession(threadId, {
        cancelAsyncMessage,
      });
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await adapter.interruptTurn(threadId, u.turnId);
      controlled.push(
        result(threadId, [], {
          subtype: 'error_during_execution',
          is_error: true,
          result: 'API Error: overloaded',
        }),
      );
      await flush();
      expect(methods(events, from)).toEqual([
        `turn.started:${u.turnId}`,
        `turn.aborted:${u.turnId}`,
      ]);
      expect(
        events.find(
          (event) =>
            event.method === 'turn.started' && event.turnId === u.turnId,
        ),
      ).toMatchObject({ prompt: 'second' });
      await adapter.stopSession(threadId);
    });

    test('M1: steering a queued send is refused definitively', async () => {
      const threadId = 'steer-queued';
      const { adapter } = await lifecycleSession(threadId);
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      const refusal = adapter.steerTurn(threadId, 'more', u.turnId);
      await expect(refusal).rejects.toBeInstanceOf(SendTurnRefusedError);
      await expect(refusal).rejects.toMatchObject({
        kind: 'conflict',
        retryable: false,
        failurePhase: 'refused',
      });
      await adapter.stopSession(threadId);
    });

    test('M3: a queued send the engine cancels gets an abort so its boundary retires', async () => {
      const threadId = 'engine-cancelled';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      controlled.push(lifecycle(threadId, u.turnId, 'cancelled'));
      await flush();
      expect(methods(events, from)).toEqual([`turn.aborted:${u.turnId}`]);
      await expect(
        adapter.sendTurn({ threadId, input: 'third' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('M2: a turn the engine begins but never replies in leaves no phantom turn, and refuses sends only while it might', async () => {
      const threadId = 'lone-init';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const from = events.length;
      controlled.push(init(threadId));
      await flush();
      expect(methods(events, from)).toEqual([]);
      // While it is beginning, a send is refused retryably (D4) …
      await expect(
        adapter.sendTurn({ threadId, input: 'during' }),
      ).rejects.toBeInstanceOf(ProviderTurnInProgressError);
      // … and a result closing nothing ends it: no turn was published.
      controlled.push(result(threadId, [], { num_turns: 0, result: '' }));
      await flush();
      expect(methods(events, from)).toEqual([]);
      await expect(
        adapter.sendTurn({ threadId, input: 'after' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('L1: a steer folded into a turn does not swallow the next turn the engine opens itself', async () => {
      const threadId = 'steer-then-provider';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      controlled.push(lifecycle(threadId, u.turnId, 'started'));
      controlled.push(init(threadId));
      await flush();
      await adapter.steerTurn(threadId, 'also', u.turnId);
      const queue = mockQuery.mock.calls
        .at(-1)![0]
        .prompt[Symbol.asyncIterator]();
      // Drain the pushed prompts to learn the steer's uuid.
      const pushed: any[] = [];
      for (let index = 0; index < 3; index++)
        pushed.push((await queue.next()).value);
      const steer = pushed.find(
        (message) => message.message.content === 'also',
      );
      controlled.push(lifecycle(threadId, steer.uuid, 'started'));
      controlled.push(result(threadId, [u.turnId, steer.uuid]));
      await flush();
      const from = events.length;
      // The engine opens a turn of its own: its init is recognised as that
      // (a send is refused while it begins), then its reply opens it.
      controlled.push(init(threadId));
      await flush();
      await expect(
        adapter.sendTurn({ threadId, input: 'racing it' }),
      ).rejects.toBeInstanceOf(ProviderTurnInProgressError);
      controlled.push(frame(threadId));
      await flush();
      expect(
        events
          .slice(from)
          .filter((event) => event.method === 'turn.started')
          .map((event) => event.metadata?.trigger),
      ).toEqual(['provider']);
      await adapter.stopSession(threadId);
    });
  });

  test('steerTurn reports a typed turn-ended race when the input queue closed', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-steer-closed',
      modelId: 'claude-sonnet-4-6',
    });
    const turn = await adapter.sendTurn({
      threadId: 'thread-steer-closed',
      input: 'initial',
    });
    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    promptQueue.close();

    await expect(
      adapter.steerTurn('thread-steer-closed', 'too late', turn.turnId),
    ).rejects.toBeInstanceOf(ProviderTurnEndedError);
    await adapter.stopSession('thread-steer-closed');
  });

  test('serializes an image attachment as a native Claude image block', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-image',
      modelId: 'claude-sonnet-4-6',
    });
    await adapter.sendTurn({
      threadId: 'thread-image',
      input: '',
      attachments: [
        {
          kind: 'image',
          name: 'pasted.png',
          mimeType: 'image/png',
          size: 3,
          dataUrl: 'data:image/png;base64,YWJj',
        },
      ],
    });

    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    const queued = await promptQueue[Symbol.asyncIterator]().next();
    expect(queued.value.message.content).toEqual([
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: 'YWJj',
        },
      },
    ]);

    await adapter.stopSession('thread-image');
  });

  test('applies and records a supported model change without restarting the Claude session', async () => {
    const sdkQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(sdkQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-model-change',
      modelId: 'claude-sonnet-4-6',
      modelOptions: { effort: 'medium', approvalMode: 'ask' },
    });
    await iterator.next(); // session.started
    const configured = await iterator.next();
    expect(configured.value).toMatchObject({
      method: 'session.configured',
      metadata: {
        effectiveModel: 'claude-sonnet-4-6',
        effectiveModelOptions: { effort: 'medium' },
      },
    });

    await adapter.sendTurn({
      threadId: 'thread-model-change',
      input: 'Use the stronger model',
      modelId: 'claude-opus-4-6',
      modelOptions: {
        effort: 'high',
        thinking: false,
        fastMode: true,
        autoMode: false,
        approvalMode: 'ask',
        systemPrompt: 'must not be persisted',
      },
    });

    expect(sdkQuery.setModel).toHaveBeenCalledWith('claude-opus-4-6');
    expect(sdkQuery.applyFlagSettings).toHaveBeenCalledWith({
      effortLevel: 'high',
      alwaysThinkingEnabled: false,
      fastMode: true,
      disableAutoMode: 'disable',
    });
    const turnStarted = await iterator.next();
    expect(turnStarted.value).toMatchObject({
      method: 'turn.started',
      metadata: {
        effectiveModel: 'claude-opus-4-6',
        effectiveModelOptions: {
          effort: 'high',
          thinking: false,
          fastMode: true,
          autoMode: false,
        },
      },
    });
    expect(
      turnStarted.value.metadata.effectiveModelOptions.systemPrompt,
    ).toBeUndefined();
    await completeClaudeTurn(sdkQuery, 'thread-model-change', iterator);

    await adapter.sendTurn({
      threadId: 'thread-model-change',
      input: 'Turn Fast mode off and use default effort',
      modelOptions: { fastMode: false, approvalMode: 'ask' },
    });
    expect(sdkQuery.setModel).toHaveBeenCalledTimes(1);
    expect(sdkQuery.applyFlagSettings).toHaveBeenLastCalledWith({
      effortLevel: null,
      alwaysThinkingEnabled: null,
      fastMode: false,
      disableAutoMode: null,
    });
    let resetTurn = await iterator.next();
    while (resetTurn.value?.method !== 'turn.started' && !resetTurn.done) {
      resetTurn = await iterator.next();
    }
    expect(resetTurn.value).toMatchObject({
      method: 'turn.started',
      metadata: { effectiveModel: 'claude-opus-4-6' },
    });
    expect(resetTurn.value.metadata.effectiveModelOptions).toEqual({
      fastMode: false,
    });
    await completeClaudeTurn(sdkQuery, 'thread-model-change', iterator);

    await adapter.sendTurn({
      threadId: 'thread-model-change',
      input: 'Use model defaults',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(sdkQuery.applyFlagSettings).toHaveBeenLastCalledWith({
      fastMode: null,
    });
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: {
        effectiveModel: 'claude-opus-4-6',
        effectiveModelOptions: {},
      },
    });
    await adapter.stopSession('thread-model-change');
  });

  test.each(['split', 'canonical', 'attachment-only'] as const)(
    'queues %s text before native image, PDF and text attachments',
    async (kind) => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-attachments',
      });
      await adapter.sendTurn({
        threadId: 'thread-attachments',
        input: kind === 'attachment-only' ? '' : 'Context Δ\nReview these',
        ...(kind === 'split'
          ? { ambientContext: 'Context Δ', displayInput: 'Review these' }
          : {}),
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 3,
            dataUrl: 'data:image/png;base64,YWJj',
          },
          {
            kind: 'file',
            name: 'pages.pdf',
            mimeType: 'application/pdf',
            size: 5,
            dataUrl: 'data:application/pdf;base64,JVBERi0=',
          },
          {
            kind: 'file',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 5,
            dataUrl: 'data:text/plain;base64,aGVsbG8=',
          },
        ],
      });

      const promptQueue = mockQuery.mock.calls[0][0].prompt;
      const queued = await promptQueue[Symbol.asyncIterator]().next();
      expect(queued.value.message).toEqual({
        role: 'user',
        content: [
          ...(kind === 'split'
            ? [
                { type: 'text', text: 'Context Δ\n' },
                { type: 'text', text: 'Review these' },
              ]
            : kind === 'canonical'
              ? [{ type: 'text', text: 'Context Δ\nReview these' }]
              : []),
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'YWJj',
            },
          },
          {
            type: 'document',
            title: 'pages.pdf',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: 'JVBERi0=',
            },
          },
          {
            type: 'document',
            title: 'notes.txt',
            source: {
              type: 'text',
              media_type: 'text/plain',
              data: 'hello',
            },
          },
        ],
      });

      await adapter.stopSession('thread-attachments');
    },
  );

  test('rejects invalid UTF-8 documents before queuing a Claude prompt', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-invalid-utf8',
    });

    await expect(
      adapter.sendTurn({
        threadId: 'thread-invalid-utf8',
        input: 'Review this',
        attachments: [
          {
            kind: 'file',
            name: 'invalid.txt',
            mimeType: 'text/plain',
            size: 2,
            dataUrl: 'data:text/plain;base64,wyg=',
          },
        ],
      }),
    ).rejects.toThrow('is not valid UTF-8 text');

    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    const nextPrompt = promptQueue[Symbol.asyncIterator]().next();
    await expect(
      Promise.race([
        nextPrompt,
        new Promise((resolve) => setTimeout(() => resolve('empty'), 20)),
      ]),
    ).resolves.toBe('empty');
    await adapter.stopSession('thread-invalid-utf8');
  });

  describe("#1545: a session loads the engine's own settings cascade (accepted gap)", () => {
    // The option is UNSET on purpose, which means the SDK loads all sources —
    // including a workspace's checked-in `.claude/settings.json`, whose
    // `permissions.allow` rules can then run a tool with no Station approval
    // request. That gap is accepted (same-user threat model; narrowing to
    // `['user']` would cost the workspace's CLAUDE.md and its `.mcp.json`
    // servers — see the comment at the call site). These assert ABSENCE rather
    // than a value so that setting it later is a deliberate, visible change
    // rather than something that lands unnoticed: `toBeUndefined()` alone would
    // pass for a key explicitly present as `undefined`, so pin the key too.
    const cases: Array<[string, Record<string, unknown> | undefined]> = [
      ['a plain session', undefined],
      ['an Ask-mode session', { approvalMode: 'ask' }],
      ['a full-access session', { approvalMode: 'never' }],
      ['a plan-mode session', { permissionMode: 'plan' }],
    ];
    for (const [label, modelOptions] of cases) {
      test(`sets no settingSources for ${label}`, async () => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-setting-sources',
          ...(modelOptions?.approvalMode === 'never'
            ? { confinement: 'host' as const }
            : {}),
          cwd: '/workspace/project',
          ...(modelOptions ? { modelOptions } : {}),
        });

        const options = mockQuery.mock.calls[0][0].options as Record<
          string,
          unknown
        >;
        expect('settingSources' in options).toBe(false);
      });
    }

    test('the model-catalog probe still pins settingSources to none at all', async () => {
      // The one Station-owned Claude spawn that DOES narrow: it runs no tools,
      // so its isolation is not the same decision as a session's.
      mockQuery.mockReturnValue(createMockQuery([], []));
      await new ClaudeAdapter().listModelCatalog?.();

      expect(mockQuery.mock.calls[0][0].options.settingSources).toEqual([]);
    });
  });

  test('carries the SDK subagent id on approval requests raised from a child agent', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-subagent',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Bash',
      { command: 'echo hi > out.txt' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-child',
        agentID: 'a40e65cb620cd452b',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value).toMatchObject({
      method: 'request.opened',
      payload: { toolName: 'Bash', agentId: 'a40e65cb620cd452b' },
    });
    await adapter.respondToRequest(
      'thread-subagent',
      opened.value.requestId,
      'decline',
    );
    await expect(permissionPromise).resolves.toMatchObject({
      behavior: 'deny',
    });
    await adapter.stopSession('thread-subagent');
  });

  test('opens and resolves permission requests through canUseTool', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-2',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Read',
      { path: 'a.ts' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-1',
        title: 'Allow read',
        description: 'Claude wants to read a.ts',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value).toMatchObject({
      method: 'request.opened',
      requestType: 'approval',
      // #2316: the SDK's tool_use id rides along, so the transcript binds the
      // card to this exact call (the id `tool.started` carries), not to the
      // newest same-named call.
      payload: { toolName: 'Read', toolCallId: 'tool-use-1' },
    });

    await adapter.respondToRequest(
      'thread-2',
      opened.value.requestId,
      'accept',
    );
    const result = await permissionPromise;
    const resolved = await iterator.next();

    expect(result).toEqual({
      behavior: 'allow',
      updatedInput: { path: 'a.ts' },
      updatedPermissions: undefined,
    });
    expect(resolved.value).toMatchObject({
      method: 'request.resolved',
      status: 'approved',
      // #2880: the Agent SDK's canUseTool reports no delivery.
      acknowledgement: 'none',
    });
  });

  test('acceptForSession grants the whole tool: a later different Bash command auto-allows', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-session-grant',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const firstCall = queryArgs.options.canUseTool(
      'Bash',
      { command: 'git grep -n foo' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-first',
        suggestions: [],
      },
    );
    const opened = await iterator.next();
    expect(opened.value).toMatchObject({ method: 'request.opened' });
    await adapter.respondToRequest(
      'thread-session-grant',
      opened.value.requestId,
      'acceptForSession',
    );
    await expect(firstCall).resolves.toMatchObject({ behavior: 'allow' });
    await iterator.next();

    // A different Bash command must NOT publish another request.opened —
    // race the call against the event stream and require the call to win.
    const secondCall = queryArgs.options.canUseTool(
      'Bash',
      { command: 'git log --oneline -5' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-second',
        suggestions: [],
      },
    );
    const race = await Promise.race([
      secondCall.then((result: PermissionResult) => ({
        kind: 'result',
        result,
      })),
      iterator.next().then((event) => ({ kind: 'event', event })),
    ]);
    expect(race).toMatchObject({
      kind: 'result',
      result: {
        behavior: 'allow',
        updatedInput: { command: 'git log --oneline -5' },
      },
    });
    await adapter.stopSession('thread-session-grant');
  });

  describe('#2915/#2916: a tool-level session grant never answers an escalation', () => {
    /**
     * Drives the adapter's real `canUseTool` and reports whether the call was
     * answered without a prompt (`allowed`) or published a `request.opened`
     * (`prompted`). One `iterator.next()` is kept outstanding across calls, so
     * an event is never swallowed by a race the call won.
     */
    async function grantHarness(
      threadId: string,
      options: {
        modelOptions?: Record<string, unknown>;
        query?: ReturnType<typeof createControlledMockQuery>;
        agent?: {
          slug: string;
          autoApprove?: string[];
          toolServers?: ResolvedAgentToolServer[];
        };
        metadata?: Record<string, unknown>;
        /** #2947: the staged evaluator the PreToolUse hook runs. */
        preToolPolicy?: StagedPreToolPolicyEvaluator;
        /** Deliver the built-in in-process station-browser server. */
        stationBrowser?: boolean;
        /** The `mcp_servers` the engine's init message reports (none: no init). */
        initMcpServers?: Array<{
          name: string;
          status: string;
          source?: string;
        }>;
        logger?: {
          info: (...args: any[]) => void;
          warn: (...args: any[]) => void;
        };
      } = {},
    ) {
      const query =
        options.query ??
        createMockQuery(
          options.initMcpServers
            ? [
                {
                  type: 'system',
                  subtype: 'init',
                  session_id: `${threadId}-engine`,
                  cwd: '/workspace/project',
                  model: 'claude-sonnet-4-6',
                  tools: [],
                  mcp_servers: options.initMcpServers,
                },
              ]
            : [],
        );
      mockQuery.mockReturnValue(query);
      const { preToolPolicy } = options;
      const adapter = new ClaudeAdapter({
        ...(preToolPolicy
          ? { resolvePreToolPolicy: async () => preToolPolicy }
          : {}),
        ...(options.stationBrowser
          ? {
              createInProcessStationBrowser: () => ({
                connect: vi.fn(),
                close: vi.fn(),
              }),
            }
          : {}),
        ...(options.logger ? { logger: options.logger } : {}),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'claude',
        threadId,
        // #2494: full access unconfined is the operator's (`host`) start;
        // an absent confinement is `workspace` and runs it as Auto.
        ...(options.modelOptions?.approvalMode === 'never'
          ? { confinement: 'host' as const }
          : {}),
        ...(options.modelOptions ? { modelOptions: options.modelOptions } : {}),
        ...(options.agent ? { agent: options.agent } : {}),
        ...(options.metadata ? { metadata: options.metadata } : {}),
      });
      await iterator.next();
      await iterator.next();
      // The engine's init publishes its own session.configured.
      if (options.initMcpServers) await iterator.next();
      const queryOptions =
        mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options;
      const canUseTool = queryOptions.canUseTool;
      /**
       * #2947: the adapter's real PreToolUse hook for one call, as the
       * engine runs it before its own permission check.
       */
      const hook = (
        toolName: string,
        toolInput: Record<string, unknown>,
        toolUseId: string,
      ): Promise<unknown> =>
        queryOptions.hooks.PreToolUse[0].hooks[0](
          {
            tool_name: toolName,
            tool_input: toolInput,
            tool_use_id: toolUseId,
          },
          toolUseId,
          { signal: new AbortController().signal },
        );
      let nextEvent = iterator.next();
      let calls = 0;
      /** Events consumed while waiting for a specific one. */
      const seen: any[] = [];
      /** Consumes events until one matches; fails fast (not at the test timeout). */
      const waitFor = async (
        predicate: (event: any) => boolean,
        timeoutMs = 2_000,
      ) => {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const next = await Promise.race([
            nextEvent,
            new Promise<'timeout'>((resolve) => {
              timer = setTimeout(
                () => resolve('timeout'),
                Math.max(0, deadline - Date.now()),
              );
            }),
          ]);
          clearTimeout(timer);
          if (next === 'timeout')
            throw new Error(
              `No matching event within ${timeoutMs}ms; saw ${seen.map((event) => event.method).join(', ')}`,
            );
          const event = next.value;
          nextEvent = iterator.next();
          if (predicate(event)) return event;
          seen.push(event);
        }
      };
      const ask = async (
        toolName: string,
        toolInput: Record<string, unknown>,
        extra: Record<string, unknown> = {},
      ) => {
        calls += 1;
        const call: Promise<PermissionResult> = canUseTool(
          toolName,
          toolInput,
          {
            signal: new AbortController().signal,
            toolUseID: `tool-use-${calls}`,
            ...extra,
          },
        );
        const race = await Promise.race([
          call.then((result) => ({ kind: 'allowed' as const, result })),
          nextEvent.then((event) => ({ kind: 'prompted' as const, event })),
        ]);
        if (race.kind === 'allowed') return { ...race, call };
        nextEvent = iterator.next();
        expect(race.event.value).toMatchObject({
          method: 'request.opened',
          payload: { toolName },
        });
        const answer = async (
          decision: 'accept' | 'acceptForSession' | 'decline',
          context?: { sessionGrantScope?: 'server' | 'rule' | 'all' },
        ) => {
          await adapter.respondToRequest(
            threadId,
            race.event.value.requestId,
            decision,
            context,
          );
          const result = await call;
          // Consume up to the matching `request.resolved`.
          await waitFor((event) => event.method === 'request.resolved');
          return result;
        };
        return { kind: 'prompted' as const, event: race.event.value, answer };
      };
      let frames = 0;
      /**
       * #2932: the ask as the engine sends it. Writes a real `can_use_tool`
       * NDJSON frame to the engine's stdout, waits until the SDK side has
       * read it through the adapter's tap, then calls `canUseTool` with the
       * options the SDK builds from that frame, `requestId` included.
       */
      const askFrame = async (request: ClaudeCanUseToolRequest) => {
        const requestId = `${threadId}-frame-${++frames}`;
        const engine = startFakeClaudeEngine(
          mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options,
        );
        await engine.write(claudeCanUseToolFrame(requestId, request));
        return ask(
          request.tool_name,
          request.input,
          sdkCanUseToolOptions(requestId, request),
        );
      };
      return { adapter, ask, askFrame, hook, query, seen, waitFor };
    }

    /**
     * The ask the engine (the bundled CLI of SDK 0.3.261 and 0.3.278) sends
     * for Read, Glob, Grep or LSP on a path outside the session's working
     * directories: no
     * `blockedPath`, a session `addRules` rule for the directory written
     * `//<abs dir>/**` under the `Read` rule name, and the workingDir reason.
     */
    const outsideDirRead = (dir: string) => ({
      decisionReason: 'Path is outside allowed working directories',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Read', ruleContent: `/${dir}/**` }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    });

    test.each([
      ['Read', (dir: string) => ({ file_path: `${dir}/notes.md` })],
      ['Glob', (dir: string) => ({ pattern: '**/*.ts', path: dir })],
      ['Grep', (dir: string) => ({ pattern: 'TODO', path: dir })],
    ])(
      'a session answer on %s grants the engine its folder rule and Station nothing: a later outside-folder call prompts',
      async (toolName, input) => {
        const { adapter, ask } = await grantHarness(`thread-${toolName}-grant`);
        const first = await ask(
          toolName,
          input('/work/a'),
          outsideDirRead('/work/a'),
        );
        expect(first.kind).toBe('prompted');
        if (first.kind !== 'prompted') throw new Error('unreachable');
        // The folder grant is the engine's: its rule is forwarded for the
        // session, and the engine then reads inside /work/a without asking.
        await expect(first.answer('acceptForSession')).resolves.toEqual({
          behavior: 'allow',
          updatedInput: input('/work/a'),
          updatedPermissions: outsideDirRead('/work/a').suggestions,
        });

        const outside = await ask(
          toolName,
          input('/work/b'),
          outsideDirRead('/work/b'),
        );
        expect(outside.kind).toBe('prompted');
        if (outside.kind === 'prompted') await outside.answer('decline');

        await adapter.stopSession(`thread-${toolName}-grant`);
      },
    );

    test('a session answer to a read covers later reads: every read ask is an escalation', async () => {
      // The engine's own ask-rule and safety-check asks for Read carry no
      // suggestion and no blocked path (the SDK drops the reason's type), so
      // only the read-only rule keeps a session answer from covering them all.
      const { adapter, ask } = await grantHarness('thread-read-no-signal');
      const first = await ask('Read', { file_path: '/work/a/.env' });
      if (first.kind !== 'prompted') throw new Error('expected a prompt');
      await first.answer('acceptForSession');

      // Owner decision (2026-11-16): every Claude read ask is an escalation
      // (the engine allows reads inside the folders itself), so a person's
      // session answer to one covers the later ones.
      const next = await ask('Read', { file_path: '/work/a/.env.local' });
      expect(next.kind).toBe('allowed');

      await adapter.stopSession('thread-read-no-signal');
    });

    test('a session answer on an escalating request mints no tool grant', async () => {
      const { adapter, ask } = await grantHarness('thread-escalation-no-mint');
      // The engine's Bash path check for a read outside the working
      // directories: the blocked path and a session Read rule for its folder.
      const readRule = {
        type: 'addRules',
        rules: [{ toolName: 'Read', ruleContent: '//etc/**' }],
        behavior: 'allow',
        destination: 'session',
      };
      const escalating = await ask(
        'Bash',
        { command: 'cat /etc/hosts' },
        { blockedPath: '/etc/hosts', suggestions: [readRule] },
      );
      if (escalating.kind !== 'prompted') throw new Error('expected a prompt');
      // The folder rule still reaches the engine for the session.
      await expect(
        escalating.answer('acceptForSession'),
      ).resolves.toMatchObject({ updatedPermissions: [readRule] });

      const plain = await ask('Bash', { command: 'git status' });
      expect(plain.kind).toBe('prompted');
      if (plain.kind === 'prompted') await plain.answer('decline');

      await adapter.stopSession('thread-escalation-no-mint');
    });

    test('a tool session answer never forwards a suggested switch into full access', async () => {
      const { adapter, ask } = await grantHarness('thread-tool-no-bypass', {
        modelOptions: { approvalMode: 'ask' },
      });
      const toolRule = {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'git status' }],
        behavior: 'allow',
        destination: 'session',
      };
      const bypass = {
        type: 'setMode',
        mode: 'bypassPermissions',
        destination: 'session',
      };
      const plain = await ask(
        'Bash',
        { command: 'git status' },
        { suggestions: [toolRule, bypass] },
      );
      if (plain.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(plain.answer('acceptForSession')).resolves.toMatchObject({
        behavior: 'allow',
        updatedPermissions: [toolRule],
      });
      await adapter.stopSession('thread-tool-no-bypass');
    });

    test("a file edit's session answer forwards acceptEdits and mints nothing: a later sensitive-file edit prompts", async () => {
      const { adapter, ask } = await grantHarness('thread-edit-mode');
      const acceptEdits = {
        type: 'setMode',
        mode: 'acceptEdits',
        destination: 'session',
      };
      // The engine's ask for a plain edit inside the working directories in
      // default mode: the session acceptEdits mode change.
      const edit = {
        file_path: '/work/a/src/x.ts',
        old_string: 'a',
        new_string: 'b',
      };
      const first = await ask('Edit', edit, { suggestions: [acceptEdits] });
      if (first.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(first.answer('acceptForSession')).resolves.toEqual({
        behavior: 'allow',
        updatedInput: edit,
        updatedPermissions: [acceptEdits],
      });

      // The engine's sensitive-file safety check once in acceptEdits: no
      // suggestion and no blocked path. Station must not answer it.
      const sensitive = await ask(
        'Edit',
        { file_path: '/work/a/.git/config', old_string: 'a', new_string: 'b' },
        {
          decisionReason:
            'Claude requested permissions to edit /work/a/.git/config which is a sensitive file.',
          suggestions: [],
        },
      );
      expect(sensitive.kind).toBe('prompted');
      if (sensitive.kind === 'prompted') await sensitive.answer('decline');

      // The same safety check while still in default mode: acceptEdits only.
      const sensitiveDefault = await ask(
        'Write',
        { file_path: '/work/a/.claude/settings.json', content: '{}' },
        { suggestions: [acceptEdits] },
      );
      expect(sensitiveDefault.kind).toBe('prompted');
      if (sensitiveDefault.kind === 'prompted')
        await sensitiveDefault.answer('decline');

      // A later plain edit reaching Station is not auto-allowed by Station.
      const plainEdit = await ask('Edit', edit, { suggestions: [acceptEdits] });
      expect(plainEdit.kind).toBe('prompted');
      if (plainEdit.kind === 'prompted') await plainEdit.answer('decline');

      await adapter.stopSession('thread-edit-mode');
    });

    test("an edit-mode session answer moves Station's recorded mode with the engine: picking Ask again reaches the engine", async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-mode-sync';
      const { adapter, ask, seen } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'ask' },
        query,
      });
      const acceptEdits = {
        type: 'setMode',
        mode: 'acceptEdits',
        destination: 'session',
      };
      const edit = await ask(
        'Edit',
        { file_path: '/work/a/src/x.ts', old_string: 'a', new_string: 'b' },
        { suggestions: [acceptEdits] },
      );
      if (edit.kind !== 'prompted') throw new Error('expected a prompt');
      await edit.answer('acceptForSession');
      // The composer's applied-mode channel reports the engine's new mode.
      expect(seen).toContainEqual(
        expect.objectContaining({
          method: 'session.configured',
          metadata: { permissionMode: 'acceptEdits', approvalMode: 'auto' },
        }),
      );

      // The server records the answer as an Auto decision, so the next turn
      // carries Auto; the engine already runs it, so nothing is sent.
      await adapter.sendTurn({
        threadId,
        input: 'next',
        modelOptions: { approvalMode: 'auto' },
      });
      expect(query.setPermissionMode).not.toHaveBeenCalled();
      await completeClaudeTurn(query, threadId);

      // Picking Ask again is a real change: the next turn sends it.
      await adapter.sendTurn({
        threadId,
        input: 'again',
        modelOptions: { approvalMode: 'ask' },
      });
      expect(query.setPermissionMode).toHaveBeenCalledTimes(1);
      expect(query.setPermissionMode).toHaveBeenCalledWith('default');

      await adapter.stopSession(threadId);
    });

    test.each([
      ['auto', 'acceptEdits'],
      ['ask', 'default'],
      ['never', 'bypassPermissions'],
    ] as const)(
      'a follow-up turn under %s never pulls the engine out of the plan mode it entered',
      async (approvalMode, _requested) => {
        const query = createControlledMockQuery();
        const threadId = `thread-plan-${approvalMode}`;
        const { adapter, waitFor } = await grantHarness(threadId, {
          modelOptions: { approvalMode },
          query,
        });
        query.push({
          type: 'system',
          subtype: 'status',
          status: null,
          permissionMode: 'plan',
          uuid: 'status-plan',
          session_id: 'claude-session',
        });
        await waitFor(
          (event) =>
            event.method === 'session.configured' &&
            event.metadata?.permissionMode === 'plan',
        );
        // The user's follow-up carries the unchanged posture.
        await adapter.sendTurn({
          threadId,
          input: 'follow-up',
          modelOptions: { approvalMode },
        });
        expect(query.setPermissionMode).not.toHaveBeenCalled();
        await adapter.stopSession(threadId);
      },
    );

    test.each([
      ['ask', undefined, 'default'],
      // The engine reported leaving full access (e.g. after a plan's review),
      // so an edit-mode answer was offered under a never posture.
      ['never', 'default', 'bypassPermissions'],
    ] as const)(
      'an edit-mode answer under %s with no Auto recorded: the next same-posture turn sends the posture back',
      async (approvalMode, reported, expected) => {
        const query = createControlledMockQuery();
        const threadId = `thread-edit-revert-${approvalMode}`;
        const { adapter, ask, waitFor } = await grantHarness(threadId, {
          modelOptions: { approvalMode },
          query,
        });
        if (reported) {
          query.push({
            type: 'system',
            subtype: 'status',
            status: null,
            permissionMode: reported,
            uuid: 'status-reported',
            session_id: 'claude-session',
          });
          await waitFor(
            (event) =>
              event.method === 'session.configured' &&
              event.metadata?.permissionMode === reported,
          );
          await waitFor((event) => event.method === 'extension.notification');
        }
        const edit = await ask(
          'Edit',
          { file_path: '/work/a/x.ts', old_string: 'a', new_string: 'b' },
          {
            suggestions: [
              { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            ],
          },
        );
        if (edit.kind !== 'prompted') throw new Error('expected a prompt');
        await expect(edit.answer('acceptForSession')).resolves.toMatchObject({
          updatedPermissions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        });

        // No Auto was recorded: the turn carries the unchanged posture.
        await adapter.sendTurn({
          threadId,
          input: 'next',
          modelOptions: { approvalMode },
        });
        expect(query.setPermissionMode).toHaveBeenCalledTimes(1);
        expect(query.setPermissionMode).toHaveBeenCalledWith(expected);
        await adapter.stopSession(threadId);
      },
    );

    // Owner decision (2026-11-16): the session answer is offered, but as
    // Station's own tool grant: no engine suggestion is forwarded, so full
    // access is never switched to acceptEdits.
    test('under full access a file edit session answer forwards no mode change', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-edit-bypass';
      const { adapter, ask } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'never' },
        query,
      });
      const input = {
        file_path: '/work/a/.git/config',
        old_string: 'a',
        new_string: 'b',
      };
      const edit = await ask('Edit', input, {
        suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
      });
      if (edit.kind !== 'prompted') throw new Error('expected a prompt');
      expect(edit.event.payload).toMatchObject({
        permissionMode: 'bypassPermissions',
      });
      expect(toolRequestSessionGrantFromPayload(edit.event.payload)).toBe(
        'tool',
      );
      const answered = await edit.answer('acceptForSession');
      expect(answered).toMatchObject({
        behavior: 'allow',
        updatedInput: input,
      });
      expect(
        (answered as { updatedPermissions?: unknown[] }).updatedPermissions ??
          [],
      ).toEqual([]);
      expect(query.setPermissionMode).not.toHaveBeenCalledWith('acceptEdits');
      await adapter.stopSession(threadId);
    });

    test('picking a different posture while the engine is in plan mode is applied', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-plan-repick';
      const { adapter, waitFor } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'auto' },
        query,
      });
      query.push({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'plan',
        uuid: 'status-plan',
        session_id: 'claude-session',
      });
      await waitFor(
        (event) =>
          event.method === 'session.configured' &&
          event.metadata?.permissionMode === 'plan',
      );
      await adapter.sendTurn({
        threadId,
        input: 'follow-up',
        modelOptions: { approvalMode: 'ask' },
      });
      expect(query.setPermissionMode).toHaveBeenCalledWith('default');
      await adapter.stopSession(threadId);
    });

    test('an unchanged engine mode report publishes nothing', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-mode-noop';
      const { adapter, waitFor, seen } = await grantHarness(threadId, {
        query,
      });
      const status = (permissionMode: string, uuid: string) => ({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode,
        uuid,
        session_id: 'claude-session',
      });
      query.push(status('plan', 'status-1'));
      query.push(status('plan', 'status-2'));
      query.push(status('default', 'status-3'));
      await waitFor(
        (event) =>
          event.method === 'session.configured' &&
          event.metadata?.permissionMode === 'default',
      );
      expect(
        seen.filter(
          (event) =>
            event.method === 'session.configured' &&
            event.metadata?.permissionMode === 'plan',
        ),
      ).toHaveLength(1);
      await adapter.stopSession(threadId);
    });

    test('in plan mode a file edit session answer forwards no mode change', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-plan-edit';
      const { adapter, ask, waitFor } = await grantHarness(threadId, { query });
      // The engine reports entering plan mode (its own EnterPlanMode).
      query.push({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'plan',
        uuid: 'status-plan',
        session_id: 'claude-session',
      });
      await waitFor(
        (event) =>
          event.method === 'session.configured' &&
          event.metadata?.permissionMode === 'plan',
      );
      await waitFor((event) => event.method === 'extension.notification');

      // A sensitive-file safety check in plan mode still suggests acceptEdits.
      const input = {
        file_path: '/work/a/.git/config',
        old_string: 'a',
        new_string: 'b',
      };
      const sensitive = await ask('Edit', input, {
        suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
      });
      if (sensitive.kind !== 'prompted') throw new Error('expected a prompt');
      expect(sensitive.event.payload).toMatchObject({ permissionMode: 'plan' });
      // Owner decision (2026-11-16): offered as Station's own tool grant,
      // which forwards nothing, so plan mode is never left by it.
      const answered = await sensitive.answer('acceptForSession');
      expect(answered).toMatchObject({
        behavior: 'allow',
        updatedInput: input,
      });
      expect(
        (answered as { updatedPermissions?: unknown[] }).updatedPermissions ??
          [],
      ).toEqual([]);

      await adapter.stopSession(threadId);
    });

    test('a folder grant forwards only the directory, and an ask with nothing to forward is answered once', async () => {
      const { adapter, ask } = await grantHarness('thread-folder-forward');
      // The engine's Edit ask outside the working directories: a session
      // acceptEdits mode change and the directory. Only the directory goes.
      const edit = await ask(
        'Edit',
        { file_path: '/work/b/x.ts', old_string: 'a', new_string: 'b' },
        {
          decisionReason: 'Path is outside allowed working directories',
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            {
              type: 'addDirectories',
              directories: ['/work/b'],
              destination: 'session',
            },
          ],
        },
      );
      if (edit.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(edit.answer('acceptForSession')).resolves.toMatchObject({
        updatedPermissions: [
          {
            type: 'addDirectories',
            directories: ['/work/b'],
            destination: 'session',
          },
        ],
      });

      // A Bash redirect writing outside the working directories: the blocked
      // path, the directory and acceptEdits. Only the directory goes.
      const redirect = await ask(
        'Bash',
        { command: 'echo done > /work/b/out.txt' },
        {
          blockedPath: '/work/b/out.txt',
          suggestions: [
            {
              type: 'addDirectories',
              directories: ['/work/b'],
              destination: 'session',
            },
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        },
      );
      if (redirect.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(redirect.answer('acceptForSession')).resolves.toMatchObject({
        updatedPermissions: [
          {
            type: 'addDirectories',
            directories: ['/work/b'],
            destination: 'session',
          },
        ],
      });

      const ruleForced = await ask(
        'Bash',
        { command: 'git push' },
        {
          matchedAskRule: {
            source: 'userSettings',
            toolName: 'Bash',
            ruleContent: 'git push:*',
          },
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
        },
      );
      if (ruleForced.kind !== 'prompted') throw new Error('expected a prompt');
      // The surfaces compute the same grant from the published payload.
      expect(ruleForced.event.payload).toMatchObject({
        matchedAskRule: { source: 'userSettings', toolName: 'Bash' },
      });
      // Owner decision (2026-11-16): an escalation with nothing to forward
      // offers Station's own tool grant. It forwards none of the engine's
      // rules, and it answers the tool's later escalations.
      const answered = await ruleForced.answer('acceptForSession');
      expect(answered).toMatchObject({
        behavior: 'allow',
        updatedInput: { command: 'git push' },
      });
      expect(
        (answered as { updatedPermissions?: unknown[] }).updatedPermissions ??
          [],
      ).toEqual([]);
      const again = await ask(
        'Bash',
        { command: 'git push --tags' },
        { matchedAskRule: { source: 'userSettings', toolName: 'Bash' } },
      );
      expect(again.kind).toBe('allowed');

      await adapter.stopSession('thread-folder-forward');
    });

    test('a folder rule suggestion is an escalation even for a tool Station does not classify as read-only', async () => {
      // "NotebookRead" stands for a later engine's read tool that the
      // read-only list does not name yet; the ask shape is the engine's own.
      const { adapter, ask } = await grantHarness('thread-folder-rule');
      const grant = await ask('NotebookRead', {
        notebook_path: '/work/a/x.ipynb',
      });
      if (grant.kind !== 'prompted') throw new Error('expected a prompt');
      await grant.answer('acceptForSession');

      const outside = await ask(
        'NotebookRead',
        { notebook_path: '/work/b/y.ipynb' },
        outsideDirRead('/work/b'),
      );
      expect(outside.kind).toBe('prompted');
      if (outside.kind === 'prompted') await outside.answer('decline');

      await adapter.stopSession('thread-folder-rule');
    });

    test('a directory widening or a rule-forced ask is never answered by a tool grant', async () => {
      const { adapter, ask } = await grantHarness('thread-other-escalations');
      const grant = await ask('Bash', { command: 'git status' });
      if (grant.kind !== 'prompted') throw new Error('expected a prompt');
      await grant.answer('acceptForSession');

      // Positive control: an ordinary, different Bash call is covered, also
      // when the engine suggests a command rule (not a folder).
      await expect(
        ask('Bash', { command: 'git log -1' }),
      ).resolves.toMatchObject({ kind: 'allowed' });
      await expect(
        ask(
          'Bash',
          { command: 'npm run build' },
          {
            suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Bash', ruleContent: 'npm run build:*' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        ),
      ).resolves.toMatchObject({ kind: 'allowed' });

      const widening = await ask(
        'Bash',
        { command: 'ls ../other' },
        {
          suggestions: [
            {
              type: 'addDirectories',
              directories: ['/work/other'],
              destination: 'session',
            },
          ],
        },
      );
      expect(widening.kind).toBe('prompted');
      if (widening.kind === 'prompted') await widening.answer('decline');

      // A blocked path with no suggestion (e.g. a safety check).
      const blocked = await ask(
        'Bash',
        { command: 'cat < ~/.ssh/config' },
        { blockedPath: '/home/user/.ssh/config' },
      );
      expect(blocked.kind).toBe('prompted');
      if (blocked.kind === 'prompted') await blocked.answer('decline');

      const ruleForced = await ask(
        'Bash',
        { command: 'git push' },
        {
          matchedAskRule: {
            source: 'userSettings',
            toolName: 'Bash',
            ruleContent: 'git push:*',
          },
        },
      );
      expect(ruleForced.kind).toBe('prompted');
      if (ruleForced.kind === 'prompted') await ruleForced.answer('decline');

      await adapter.stopSession('thread-other-escalations');
    });

    describe("#2933: an agent's autoApprove pattern never answers an escalation or a plan exit", () => {
      const everything = { slug: 'engine-lab', autoApprove: ['*'] };

      test('a plain matching call is still auto-approved (positive control)', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-plain', {
          agent: everything,
        });
        await expect(
          ask('Bash', { command: 'git status' }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        // A plain edit in default mode suggests only acceptEdits; the
        // pattern answers it for this call and forwards nothing.
        await expect(
          ask(
            'Edit',
            { file_path: '/work/a/x.ts', old_string: 'a', new_string: 'b' },
            {
              suggestions: [
                {
                  type: 'setMode',
                  mode: 'acceptEdits',
                  destination: 'session',
                },
              ],
            },
          ),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: {
            behavior: 'allow',
            updatedInput: {
              file_path: '/work/a/x.ts',
              old_string: 'a',
              new_string: 'b',
            },
          },
        });
        await adapter.stopSession('thread-auto-plain');
      });

      test('ExitPlanMode prompts', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-plan', {
          agent: everything,
        });
        const exit = await ask(
          'ExitPlanMode',
          { plan: 'Step 1' },
          {
            suggestions: [
              { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            ],
          },
        );
        expect(exit.kind).toBe('prompted');
        if (exit.kind === 'prompted') await exit.answer('decline');
        await adapter.stopSession('thread-auto-plan');
      });

      test('a Read outside the working directories prompts', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-outside', {
          agent: everything,
        });
        // The engine's real shape: a session Read(//dir/**) rule, no
        // blockedPath.
        const outside = await ask(
          'Read',
          { file_path: '/work/b/notes.md' },
          outsideDirRead('/work/b'),
        );
        expect(outside.kind).toBe('prompted');
        if (outside.kind === 'prompted') await outside.answer('decline');
        await adapter.stopSession('thread-auto-outside');
      });

      test('a rule-forced ask (matchedAskRule) prompts', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-ask-rule', {
          agent: everything,
        });
        const ruleForced = await ask(
          'Bash',
          { command: 'git push' },
          {
            matchedAskRule: {
              source: 'userSettings',
              toolName: 'Bash',
              ruleContent: 'git push:*',
            },
          },
        );
        expect(ruleForced.kind).toBe('prompted');
        if (ruleForced.kind === 'prompted') await ruleForced.answer('decline');
        await adapter.stopSession('thread-auto-ask-rule');
      });

      test('a delegated child that may not grant approvals is denied an escalation fail-fast, never prompted', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-child', {
          agent: everything,
          metadata: {
            delegation: {
              mode: 'isolated-child',
              depth: 1,
              maxDepth: 2,
              parentAgentSlug: 'parent',
              rootAgentSlug: 'parent',
              denyApprovals: true,
            },
          },
        });
        // Positive control: a plain call is still allowed.
        await expect(
          ask('Bash', { command: 'git status' }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        for (const [toolName, toolInput, extra] of [
          [
            'Read',
            { file_path: '/work/b/notes.md' },
            outsideDirRead('/work/b'),
          ],
          ['ExitPlanMode', { plan: 'Step 1' }, {}],
          // A valid harness question (#3021): nobody can answer the child's
          // question card either.
          [
            'AskUserQuestion',
            {
              questions: [
                {
                  question: 'Where should we deploy?',
                  header: 'Target',
                  multiSelect: false,
                  options: [
                    { label: 'Staging', description: 'Try first' },
                    { label: 'Production', description: 'Release' },
                  ],
                },
              ],
            },
            {},
          ],
          // #2932: the engine's sandbox network-host ask and its sandbox
          // override are escalations too, so the `*` pattern does not
          // answer them and the child is denied rather than prompted.
          [
            'SandboxNetworkAccess',
            { host: 'api.example.com' },
            {
              description: 'Allow network connection to api.example.com?',
              suggestions: [
                {
                  type: 'addRules',
                  rules: [
                    {
                      toolName: 'WebFetch',
                      ruleContent: 'domain:api.example.com',
                    },
                  ],
                  behavior: 'allow',
                  destination: 'localSettings',
                },
              ],
            },
          ],
          [
            'Bash',
            {
              command: 'curl https://example.com',
              dangerouslyDisableSandbox: true,
            },
            { decisionReason: 'dangerouslyDisableSandbox' },
          ],
        ] as const) {
          // `allowed` here means the call settled without a request.opened.
          const outcome = await ask(toolName, toolInput, extra);
          expect(outcome.kind).toBe('allowed');
          if (outcome.kind !== 'allowed') throw new Error('unreachable');
          expect(outcome.result).toEqual({
            behavior: 'deny',
            message: expect.stringContaining(
              'delegated child sessions cannot grant approvals',
            ),
          });
        }
        // A question Station cannot render is refused for its format first.
        const malformed = await ask('AskUserQuestion', { questions: 'nope' });
        expect(malformed.kind).toBe('allowed');
        if (malformed.kind !== 'allowed') throw new Error('unreachable');
        expect(malformed.result).toEqual({
          behavior: 'deny',
          message: 'This question format is not supported.',
        });
        await adapter.stopSession('thread-auto-child');
      });

      test('a directory widening, a blocked path and a read with no signal prompt', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-other', {
          agent: everything,
        });
        const widening = await ask(
          'Edit',
          { file_path: '/work/b/x.ts', old_string: 'a', new_string: 'b' },
          {
            suggestions: [
              {
                type: 'addDirectories',
                directories: ['/work/b'],
                destination: 'session',
              },
              { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            ],
          },
        );
        expect(widening.kind).toBe('prompted');
        if (widening.kind === 'prompted') await widening.answer('decline');

        const blocked = await ask(
          'Bash',
          { command: 'cat /etc/hosts' },
          { blockedPath: '/etc/hosts' },
        );
        expect(blocked.kind).toBe('prompted');
        if (blocked.kind === 'prompted') await blocked.answer('decline');

        // The engine allows reads inside the working directories itself, so
        // a Read it asks about is an ask rule or a safety check (the SDK
        // drops the reason's type).
        const safety = await ask('Read', { file_path: '/work/a/.env' });
        expect(safety.kind).toBe('prompted');
        if (safety.kind === 'prompted') await safety.answer('decline');
        await adapter.stopSession('thread-auto-other');
      });
    });

    describe('#2947: an approval-guardian allow never answers an escalation or a plan exit', () => {
      /**
       * The staged evaluator as station-runtime.ts composes it for Claude,
       * with no autoApprove pattern, and a guardian whose verdict the test
       * sets. Only the guardian's model call is replaced.
       */
      function guardianPolicy(
        decision: 'allow' | 'deny' | 'defer',
        mode: 'review' | 'enforce' = 'enforce',
        currentTurnInteractive = false,
      ) {
        const reviewToolCall = vi.fn(async () => ({
          decision,
          reason: `guardian says ${decision}`,
        }));
        const evaluator = createStagedPreToolPolicyEvaluator({
          spec: { name: 'engine-lab' },
          toolNameMapping: new Map(),
          isGranted: () => false,
          approvalGuardian: {
            isEnabled: () => true,
            getMode: () => mode,
            readConversation: () => ({
              ...NO_PERSON_INTENT,
              currentTurnInteractive,
            }),
            reviewToolCall,
          },
          logger: { info: vi.fn(), warn: vi.fn() },
        } as any);
        return { evaluator, reviewToolCall };
      }
      const agent = { slug: 'engine-lab' };
      /** The engine's ask for a Read outside the working directories. */
      const outsideRead = (toolUseId: string): ClaudeCanUseToolRequest => ({
        tool_name: 'Read',
        display_name: 'Read',
        input: { file_path: '/elsewhere/notes.md' },
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Read', ruleContent: '//elsewhere/**' }],
            behavior: 'allow',
            destination: 'session',
          },
        ],
        decision_reason: 'Path is outside allowed working directories',
        decision_reason_type: 'workingDir',
        tool_use_id: toolUseId,
      });
      /** The ordinary ask for a single Bash command no rule matched. */
      const plainBash = (
        command: string,
        toolUseId: string,
      ): ClaudeCanUseToolRequest => ({
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command },
        description: command,
        decision_reason: 'This command requires approval',
        decision_reason_type: 'other',
        tool_use_id: toolUseId,
      });
      const childDelegation = {
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent',
          rootAgentSlug: 'parent',
          denyApprovals: true,
        },
      };

      test('a plain call the guardian allows runs without a prompt, on one review (positive control)', async () => {
        const { evaluator, reviewToolCall } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-plain',
          { agent, preToolPolicy: evaluator },
        );
        // The hook states no opinion: the engine runs its own checks.
        await expect(
          hook('Bash', { command: 'git status' }, 'toolu_plain'),
        ).resolves.toEqual({ continue: true });
        await expect(
          askFrame(plainBash('git status', 'toolu_plain')),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: {
            behavior: 'allow',
            updatedInput: { command: 'git status' },
          },
        });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);
        expect(reviewToolCall).toHaveBeenCalledWith(
          expect.objectContaining({
            toolName: 'Bash',
            toolArgs: { command: 'git status' },
          }),
        );

        // The allow is for that one call: a call the guardian never reviewed
        // prompts, and so does a second ask under the same id.
        for (const toolUseId of ['toolu_unreviewed', 'toolu_plain']) {
          const other = await askFrame(plainBash('git log', toolUseId));
          expect(other.kind).toBe('prompted');
          if (other.kind === 'prompted') await other.answer('decline');
        }
        // Nor does it carry to another tool under the same id.
        await hook('Bash', { command: 'git diff' }, 'toolu_shared');
        const otherTool = await askFrame({
          tool_name: 'mcp__github__create_issue',
          input: { title: 'x' },
          tool_use_id: 'toolu_shared',
        });
        expect(otherTool.kind).toBe('prompted');
        if (otherTool.kind === 'prompted') await otherTool.answer('decline');
        await adapter.stopSession('thread-guardian-plain');
      });

      /** What the adapter logs when it does not apply a guardian allow. */
      const NOT_APPLIED =
        'Approval guardian allow not applied; the request goes to a person';
      /** A plain file edit inside the working directories, default mode. */
      const plainEdit = (toolUseId: string): ClaudeCanUseToolRequest => ({
        tool_name: 'Edit',
        display_name: 'Edit',
        input: { file_path: '/work/a/x.ts', old_string: 'a', new_string: 'b' },
        permission_suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
        tool_use_id: toolUseId,
      });

      test('the allow is bound to the input the guardian reviewed: a different input prompts and consumes it', async () => {
        const { evaluator } = guardianPolicy('allow');
        const logger = { info: vi.fn(), warn: vi.fn() };
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-input',
          { agent, preToolPolicy: evaluator, logger },
        );
        // Another PreToolUse hook rewrote the command after the guardian
        // reviewed it: the engine asks about an input nobody reviewed.
        await hook('Bash', { command: 'git status' }, 'toolu_rewritten');
        const rewritten = await askFrame(
          plainBash('git push --force', 'toolu_rewritten'),
        );
        expect(rewritten.kind).toBe('prompted');
        if (rewritten.kind === 'prompted') await rewritten.answer('decline');
        expect(logger.info).toHaveBeenCalledWith(NOT_APPLIED, {
          toolName: 'Bash',
          threadId: 'thread-guardian-input',
          reason: 'the input changed after the guardian reviewed it',
        });
        // The entry is gone: the reviewed input under that id prompts too.
        const replay = await askFrame(
          plainBash('git status', 'toolu_rewritten'),
        );
        expect(replay.kind).toBe('prompted');
        if (replay.kind === 'prompted') await replay.answer('decline');

        // Key order is no difference (positive control).
        await hook(
          'mcp__github__create_issue',
          { title: 'x', labels: { b: 1, a: [2, { d: 3, c: 4 }] } },
          'toolu_reordered',
        );
        await expect(
          askFrame({
            tool_name: 'mcp__github__create_issue',
            input: { labels: { a: [2, { c: 4, d: 3 }], b: 1 }, title: 'x' },
            tool_use_id: 'toolu_reordered',
          }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await adapter.stopSession('thread-guardian-input');
      });

      test('an allow under an empty tool-use id is never kept', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-empty-id',
          { agent, preToolPolicy: evaluator },
        );
        await hook('Bash', { command: 'git status' }, '');
        const asked = await askFrame(plainBash('git status', ''));
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');
        await adapter.stopSession('thread-guardian-empty-id');
      });

      test('a guardian-allowed AskUserQuestion still opens the question card', async () => {
        const { evaluator } = guardianPolicy('allow');
        const logger = { info: vi.fn(), warn: vi.fn() };
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-question',
          { agent, preToolPolicy: evaluator, logger },
        );
        const input = {
          questions: [
            {
              question: 'Where should we deploy?',
              header: 'Target',
              multiSelect: false,
              options: [
                { label: 'Staging', description: 'Try first' },
                { label: 'Production', description: 'Release' },
              ],
            },
          ],
        };
        await expect(
          hook('AskUserQuestion', input, 'toolu_question'),
        ).resolves.toEqual({ continue: true });
        const question = await askFrame({
          tool_name: 'AskUserQuestion',
          input,
          requires_user_interaction: true,
          tool_use_id: 'toolu_question',
        });
        if (question.kind !== 'prompted') throw new Error('expected a prompt');
        expect(question.event).toMatchObject({
          title: 'The agent has questions for you',
          payload: { inputRequest: expect.anything() },
        });
        expect(logger.info).toHaveBeenCalledWith(
          NOT_APPLIED,
          expect.objectContaining({
            toolName: 'AskUserQuestion',
            reason: 'the request is a question for a person',
          }),
        );
        // Stopping the session settles the open card.
        await adapter.stopSession('thread-guardian-question');
      });

      test('a file edit asked in plan mode prompts; the same edit in default mode is allowed', async () => {
        const { evaluator } = guardianPolicy('allow');
        const logger = { info: vi.fn(), warn: vi.fn() };
        const plan = await grantHarness('thread-guardian-plan-edit', {
          agent,
          preToolPolicy: evaluator,
          modelOptions: { permissionMode: 'plan' },
          logger,
        });
        await plan.hook('Edit', plainEdit('x').input, 'toolu_plan_edit');
        const edit = await plan.askFrame(plainEdit('toolu_plan_edit'));
        if (edit.kind !== 'prompted') throw new Error('expected a prompt');
        expect(edit.event.payload).toMatchObject({ permissionMode: 'plan' });
        expect(logger.info).toHaveBeenCalledWith(
          NOT_APPLIED,
          expect.objectContaining({
            toolName: 'Edit',
            reason: 'the request is an escalation or a plan exit',
          }),
        );
        await edit.answer('decline');
        await plan.adapter.stopSession('thread-guardian-plan-edit');

        // Positive control: only the mode differs.
        const normal = await grantHarness('thread-guardian-default-edit', {
          agent,
          preToolPolicy: evaluator,
        });
        await normal.hook('Edit', plainEdit('x').input, 'toolu_edit');
        await expect(
          normal.askFrame(plainEdit('toolu_edit')),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await normal.adapter.stopSession('thread-guardian-default-edit');
      });

      test('an ask whose frame was not read prompts', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, ask, hook } = await grantHarness(
          'thread-guardian-no-frame',
          { agent, preToolPolicy: evaluator },
        );
        await hook('Bash', { command: 'git status' }, 'toolu_no_frame');
        // The ordinary options, under a request id no frame carried.
        const missing = await ask(
          'Bash',
          { command: 'git status' },
          sdkCanUseToolOptions(
            'never-on-stdout',
            plainBash('git status', 'toolu_no_frame'),
          ),
        );
        if (missing.kind !== 'prompted') throw new Error('expected a prompt');
        expect(missing.event.payload.claudeAsk).toBeNull();
        await missing.answer('decline');
        await adapter.stopSession('thread-guardian-no-frame');
      });

      test('a chained Bash command the guardian allows is allowed (known behaviour: the #2932 chained-command gap)', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-chain',
          { agent, preToolPolicy: evaluator },
        );
        const command = 'make build && git push origin main';
        const chain = (toolUseId: string): ClaudeCanUseToolRequest => ({
          tool_name: 'Bash',
          display_name: 'Bash',
          input: { command },
          description: command,
          decision_reason_type: 'subcommandResults',
          tool_use_id: toolUseId,
        });
        await hook('Bash', { command }, 'toolu_chain');
        await expect(askFrame(chain('toolu_chain'))).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        // A safety check on any part still prompts.
        await hook('Bash', { command }, 'toolu_chain_safety');
        const safety = await askFrame({
          ...chain('toolu_chain_safety'),
          classifier_approvable: false,
        });
        expect(safety.kind).toBe('prompted');
        if (safety.kind === 'prompted') await safety.answer('decline');
        await adapter.stopSession('thread-guardian-chain');
      });

      test('an unselected MCP tool is denied at the hook before the guardian, and no allow is kept for it (#3155)', async () => {
        const { evaluator, reviewToolCall } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-mcp-unselected',
          {
            agent: {
              slug: 'engine-lab',
              toolServers: [
                {
                  id: 'weather',
                  transport: 'stdio',
                  command: process.execPath,
                  allowedTools: ['read'],
                  toolNames: ['read', 'write'],
                },
              ],
            },
            preToolPolicy: evaluator,
          },
        );
        await expect(
          hook('mcp__weather__write', { city: 'Oslo' }, 'toolu_unselected'),
        ).resolves.toMatchObject({
          hookSpecificOutput: {
            permissionDecision: 'deny',
            permissionDecisionReason: 'Tool not selected for this agent.',
          },
        });
        expect(reviewToolCall).not.toHaveBeenCalled();
        // Were the engine to ask about it anyway, nothing answers for it.
        const asked = await askFrame({
          tool_name: 'mcp__weather__write',
          input: { city: 'Oslo' },
          tool_use_id: 'toolu_unselected',
        });
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');

        // Positive control: a selected tool goes to the guardian, whose
        // allow answers the plain ask.
        await expect(
          hook('mcp__weather__read', { city: 'Oslo' }, 'toolu_selected'),
        ).resolves.toEqual({ continue: true });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);
        await expect(
          askFrame({
            tool_name: 'mcp__weather__read',
            input: { city: 'Oslo' },
            tool_use_id: 'toolu_selected',
          }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await adapter.stopSession('thread-guardian-mcp-unselected');
      });

      test('at most 256 unanswered allows are kept: the oldest is dropped and prompts', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-bound',
          { agent, preToolPolicy: evaluator },
        );
        // The engine allows most calls itself and never asks about them, so
        // their allows are never consumed. 257 of them: one over the bound.
        for (let index = 0; index <= 256; index += 1) {
          await hook('Bash', { command: 'git status' }, `toolu_${index}`);
        }
        const dropped = await askFrame(plainBash('git status', 'toolu_0'));
        expect(dropped.kind).toBe('prompted');
        if (dropped.kind === 'prompted') await dropped.answer('decline');
        for (const kept of ['toolu_1', 'toolu_256']) {
          await expect(
            askFrame(plainBash('git status', kept)),
          ).resolves.toMatchObject({
            kind: 'allowed',
            result: { behavior: 'allow' },
          });
        }
        await adapter.stopSession('thread-guardian-bound');
      });

      test('a Read outside the working directories prompts', async () => {
        const { evaluator, reviewToolCall } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-outside',
          { agent, preToolPolicy: evaluator },
        );
        // A hook allow would skip the engine's working-directory check, so
        // this ask would never be raised at all.
        await expect(
          hook('Read', { file_path: '/elsewhere/notes.md' }, 'toolu_read'),
        ).resolves.toEqual({ continue: true });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);
        const outside = await askFrame(outsideRead('toolu_read'));
        if (outside.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(outside.event.payload),
        ).toBe('read-folder');
        await outside.answer('decline');
        await adapter.stopSession('thread-guardian-outside');
      });

      test('ExitPlanMode prompts', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-plan',
          { agent, preToolPolicy: evaluator },
        );
        await expect(
          hook('ExitPlanMode', { plan: 'Step 1' }, 'toolu_plan'),
        ).resolves.toEqual({ continue: true });
        const exit = await askFrame({
          tool_name: 'ExitPlanMode',
          input: { plan: 'Step 1' },
          requires_user_interaction: true,
          tool_use_id: 'toolu_plan',
        });
        expect(exit.kind).toBe('prompted');
        if (exit.kind === 'prompted') await exit.answer('decline');
        await adapter.stopSession('thread-guardian-plan');
      });

      test('a guardian deny still denies at the hook, and leaves no allow behind', async () => {
        const { evaluator } = guardianPolicy('deny');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-deny',
          { agent, preToolPolicy: evaluator },
        );
        await expect(
          hook('Bash', { command: 'rm -rf build' }, 'toolu_deny'),
        ).resolves.toMatchObject({
          continue: false,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              'was denied by the approval guardian',
            ),
          },
        });
        const asked = await askFrame(plainBash('rm -rf build', 'toolu_deny'));
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');
        await adapter.stopSession('thread-guardian-deny');
      });

      test('a guardian defer leaves the call to the person', async () => {
        const { evaluator } = guardianPolicy('defer', 'enforce', true);
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-defer',
          { agent, preToolPolicy: evaluator },
        );
        await expect(
          hook('Bash', { command: 'git push' }, 'toolu_defer'),
        ).resolves.toEqual({ continue: true });
        const asked = await askFrame(plainBash('git push', 'toolu_defer'));
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');
        await adapter.stopSession('thread-guardian-defer');
      });

      test('an unattended enforce guardian defer denies in the Claude hook', async () => {
        const { evaluator } = guardianPolicy('defer');
        const threadId = 'thread-guardian-unattended-defer';
        const { adapter, hook } = await grantHarness(threadId, {
          agent,
          preToolPolicy: evaluator,
        });
        await expect(
          hook('Bash', { command: 'git status' }, 'toolu_unattended_defer'),
        ).resolves.toMatchObject({
          continue: false,
          hookSpecificOutput: {
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              'nobody is present to decide',
            ),
          },
        });
        await adapter.stopSession(threadId);
      });

      test('a delegated child that may not grant approvals keeps a guardian-allowed plain call and is denied an escalation fail-fast', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-child',
          { agent, preToolPolicy: evaluator, metadata: childDelegation },
        );
        await hook('Bash', { command: 'git status' }, 'toolu_child_plain');
        await expect(
          askFrame(plainBash('git status', 'toolu_child_plain')),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await hook('Read', { file_path: '/elsewhere/notes.md' }, 'toolu_child');
        // `allowed` here means the call settled without a request.opened.
        const outside = await askFrame(outsideRead('toolu_child'));
        expect(outside.kind).toBe('allowed');
        if (outside.kind !== 'allowed') throw new Error('unreachable');
        expect(outside.result).toEqual({
          behavior: 'deny',
          message: expect.stringContaining(
            'delegated child sessions cannot grant approvals',
          ),
        });
        await adapter.stopSession('thread-guardian-child');
      });
    });

    describe('#2932: engine escalation signals always reach a person', () => {
      const everything = { slug: 'engine-lab', autoApprove: ['*'] };
      /**
       * The sandbox network ask exactly as Claude Code 2.1.278 (as 2.1.261)
       * sends it
       * (`createSandboxAskCallback`): tool `SandboxNetworkAccess`, input
       * `{host}`, a `WebFetch(domain:<host>)` allow rule suggested for
       * `localSettings`, the description, and no title or reason.
       */
      const networkAsk = (host: string) =>
        [
          'SandboxNetworkAccess',
          { host },
          {
            displayName: 'SandboxNetworkAccess',
            description: `Allow network connection to ${host}?`,
            suggestions: [
              {
                type: 'addRules',
                rules: [
                  { toolName: 'WebFetch', ruleContent: `domain:${host}` },
                ],
                behavior: 'allow',
                destination: 'localSettings',
              },
            ],
          },
        ] as const;
      /**
       * The sandbox override: Bash with `dangerouslyDisableSandbox: true`,
       * reason type `sandboxOverride` (dropped by the SDK) and reason text
       * `dangerouslyDisableSandbox`, with no suggestions.
       */
      const sandboxOverride = [
        'Bash',
        {
          command: 'curl https://example.com',
          dangerouslyDisableSandbox: true,
        },
        { decisionReason: 'dangerouslyDisableSandbox' },
      ] as const;
      /** The MCP organization ceiling (`effectiveMaxPermission: 'ask'`). */
      const orgCeiling = [
        'mcp__github__create_issue',
        { title: 'x' },
        {
          decisionReason: 'Your organization requires approval for this tool',
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'mcp__github__create_issue' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
          ],
        },
      ] as const;

      test('a network-host ask offers no session option, and a session answer grants no later host', async () => {
        const { adapter, ask } = await grantHarness('thread-network');
        const first = await ask(...networkAsk('api.example.com'));
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.title).toBe(
          'Allow network access to api.example.com',
        );
        // The surfaces read the payload and offer no session option.
        expect(
          toolRequestStrictSessionGrantFromPayload(first.event.payload),
        ).toBe('none');
        // A session answer is a one-call accept: nothing is forwarded, so
        // the engine's localSettings rule is never written.
        await expect(first.answer('acceptForSession')).resolves.toEqual({
          behavior: 'allow',
          updatedInput: { host: 'api.example.com' },
          updatedPermissions: undefined,
        });

        const second = await ask(...networkAsk('evil.example.net'));
        expect(second.kind).toBe('prompted');
        if (second.kind === 'prompted') await second.answer('decline');
        await adapter.stopSession('thread-network');
      });

      test('a network-host ask names only a plain host in its title', async () => {
        const { adapter, ask } = await grantHarness('thread-network-title');
        const odd = await ask(...networkAsk('evil‮.example "x"'));
        if (odd.kind !== 'prompted') throw new Error('expected a prompt');
        expect(odd.event.title).toBe(
          'Allow network access to an unrecognised host',
        );
        await odd.answer('decline');
        const long = await ask(...networkAsk(`${'a'.repeat(200)}.example.com`));
        if (long.kind !== 'prompted') throw new Error('expected a prompt');
        expect(long.event.title).toBe(
          `Allow network access to …${`${'a'.repeat(200)}.example.com`.slice(-119)}`,
        );
        await long.answer('decline');
        await adapter.stopSession('thread-network-title');
      });

      test.each([
        ['a zero-width space', 'git​hub.com'],
        ['a bidi override', '‮github.com'],
        ['a soft hyphen', 'github.com­'],
        ['a NUL', 'github.com\u0000.evil.net'],
      ])(
        'a host carrying %s is never shown as a cleaned-up host',
        async (_case, host) => {
          const { adapter, ask } = await grantHarness('thread-network-hidden');
          const hidden = await ask(...networkAsk(host));
          if (hidden.kind !== 'prompted') throw new Error('expected a prompt');
          expect(hidden.event.title).toBe(
            'Allow network access to an unrecognised host',
          );
          await hidden.answer('decline');
          await adapter.stopSession('thread-network-hidden');
        },
      );

      test('engine description and reason text are published sanitised; the reason literals are unchanged', async () => {
        for (const literal of [
          'dangerouslyDisableSandbox',
          'requiresUserInteraction',
          'Your organization requires approval for this tool',
        ])
          expect(claudeRequestDisplayText(literal)).toBe(literal);

        const { adapter, ask } = await grantHarness('thread-reason-text');
        const ceiling = await ask(...orgCeiling);
        if (ceiling.kind !== 'prompted') throw new Error('expected a prompt');
        expect(ceiling.event.payload.decisionReason).toBe(
          'Your organization requires approval for this tool',
        );
        await ceiling.answer('decline');

        const [, , network] = networkAsk('api.example.com');
        const escaped = await ask(
          'SandboxNetworkAccess',
          { host: 'api.example.com' },
          {
            ...network,
            description: 'Allow network connection\u001b[31m to\nevil.example‮?',
          },
        );
        if (escaped.kind !== 'prompted') throw new Error('expected a prompt');
        expect(escaped.event.description).toBe(
          'Allow network connection to evil.example?',
        );
        await escaped.answer('decline');

        const prose = await ask(
          'Bash',
          { command: 'cat .env' },
          {
            decisionReason:
              '\u001b[1mCommand reads\u001b[0m a sensitive\u0007 file\u001b]8;;x\u0007',
          },
        );
        if (prose.kind !== 'prompted') throw new Error('expected a prompt');
        expect(prose.event.payload.decisionReason).toBe(
          'Command reads a sensitive file',
        );
        await prose.answer('decline');
        await adapter.stopSession('thread-reason-text');
      });

      test("a question card keeps its own title over the engine's title", async () => {
        const { adapter, ask } = await grantHarness('thread-question-title');
        // Positive control: any other request shows the engine's title.
        const bash = await ask(
          'Bash',
          { command: 'git status' },
          { title: 'Claude wants to run git status' },
        );
        if (bash.kind !== 'prompted') throw new Error('expected a prompt');
        expect(bash.event.title).toBe('Claude wants to run git status');
        await bash.answer('decline');

        const question = await ask(
          'AskUserQuestion',
          {
            questions: [
              {
                question: 'Where should we deploy?',
                header: 'Target',
                multiSelect: false,
                options: [
                  { label: 'Staging', description: 'Try first' },
                  { label: 'Production', description: 'Release' },
                ],
              },
            ],
          },
          { title: 'Claude wants to ask a question' },
        );
        if (question.kind !== 'prompted') throw new Error('expected a prompt');
        expect(question.event.title).toBe('The agent has questions for you');
        // Left unanswered: stopping the session settles it.
        await adapter.stopSession('thread-question-title');
      });

      test('a sandbox override prompts under a Bash session grant, which still answers a plain Bash call (positive control)', async () => {
        const { adapter, ask } = await grantHarness('thread-override-grant');
        const mint = await ask('Bash', { command: 'git status' });
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(
          ask('Bash', { command: 'git log' }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });

        const override = await ask(...sandboxOverride);
        expect(override.kind).toBe('prompted');
        if (override.kind !== 'prompted') throw new Error('unreachable');
        expect(override.event.payload).toMatchObject({
          decisionReason: 'dangerouslyDisableSandbox',
        });
        expect(
          toolRequestStrictSessionGrantFromPayload(override.event.payload),
        ).toBe('none');
        await override.answer('decline');
        await adapter.stopSession('thread-override-grant');
      });

      test('a sandbox-disabled call prompts under a Bash grant when another check raised the ask', async () => {
        // The engine's Bash `checkPermissions` returns an earlier check's ask
        // before its own sandboxOverride one, so the input flag can arrive
        // with a different reason. The flag alone must keep the prompt.
        const { adapter, ask } = await grantHarness('thread-override-input');
        const mint = await ask('Bash', { command: 'git status' });
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');

        const override = await ask(
          'Bash',
          {
            command: 'curl https://example.com',
            dangerouslyDisableSandbox: true,
          },
          { decisionReason: 'Command contains a network request' },
        );
        expect(override.kind).toBe('prompted');
        if (override.kind === 'prompted') await override.answer('decline');
        await adapter.stopSession('thread-override-input');
      });

      test('the org-ceiling MCP ask prompts under a grant for that tool', async () => {
        const { adapter, ask } = await grantHarness('thread-org-grant');
        const mint = await ask('mcp__github__create_issue', { title: 'a' });
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(
          ask('mcp__github__create_issue', { title: 'b' }),
        ).resolves.toMatchObject({ kind: 'allowed' });

        const ceiling = await ask(...orgCeiling);
        expect(ceiling.kind).toBe('prompted');
        if (ceiling.kind === 'prompted') await ceiling.answer('decline');
        await adapter.stopSession('thread-org-grant');
      });

      test("autoApprove '*' answers none of them", async () => {
        const { adapter, ask } = await grantHarness('thread-escalation-auto', {
          agent: everything,
        });
        // Positive control: a plain Bash call is auto-approved.
        await expect(
          ask('Bash', { command: 'git status' }),
        ).resolves.toMatchObject({ kind: 'allowed' });
        const requests: ReadonlyArray<
          readonly [string, Record<string, unknown>, Record<string, unknown>]
        > = [
          networkAsk('api.example.com'),
          sandboxOverride,
          orgCeiling,
          [
            'Bash',
            { command: 'open .' },
            { decisionReason: 'requiresUserInteraction' },
          ],
        ];
        for (const request of requests) {
          const [toolName, toolInput, extra] = request;
          const outcome = await ask(toolName, toolInput, extra);
          expect(outcome.kind, request[0]).toBe('prompted');
          if (outcome.kind === 'prompted') await outcome.answer('decline');
        }
        await adapter.stopSession('thread-escalation-auto');
      });

      test.each([
        ['suppressAlwaysAllowRule'],
        ['defaultToNo'],
        ['requiresUserInteraction'],
      ])(
        'an ask flagged %s by the engine prompts under a Bash grant and carries the flag',
        async (flag) => {
          const threadId = `thread-flag-${flag}`;
          const { adapter, ask } = await grantHarness(threadId);
          const mint = await ask('Bash', { command: 'git status' });
          if (mint.kind !== 'prompted') throw new Error('expected a prompt');
          await mint.answer('acceptForSession');

          const flagged = await ask(
            'Bash',
            { command: 'git status' },
            { [flag]: true },
          );
          expect(flagged.kind).toBe('prompted');
          if (flagged.kind !== 'prompted') throw new Error('unreachable');
          expect(flagged.event.payload).toMatchObject({ [flag]: true });
          await flagged.answer('decline');
          await adapter.stopSession(threadId);
        },
      );
    });

    describe("#2932 part 2: the engine's structured reason, read from its can_use_tool frame", () => {
      const everything = { slug: 'engine-lab', autoApprove: ['*'] };
      // Frames as Claude Code 2.1.278 writes them (its `can_use_tool`
      // request builder; undefined fields are absent).
      /** An ordinary Bash ask: no rule matched (`bashMissKind: no-rule-match`). */
      const bashOrdinary = (command: string): ClaudeCanUseToolRequest => ({
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command },
        description: command,
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: `${command}:*` }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        decision_reason: 'This command requires approval',
        decision_reason_type: 'other',
        tool_use_id: 'toolu_bash',
      });
      /** A Bash safety check that requires manual approval. */
      const bashSafetyCheck: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: 'sleep 600 &' },
        description: 'sleep 600 &',
        decision_reason:
          'This command uses the `&` background operator, which defers execution past approval-time safety checks. Approve only if you trust it.',
        decision_reason_type: 'safetyCheck',
        classifier_approvable: false,
        tool_use_id: 'toolu_bash',
      };
      /** A `permissions.ask` rule such as `Bash(git push:*)`: no reason text. */
      const bashAskRule: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: 'git push' },
        description: 'git push',
        decision_reason_type: 'rule',
        tool_use_id: 'toolu_bash',
      };
      /**
       * A compound command of ordinary parts: its parts' reasons are not
       * sent, and nothing on the frame speaks of any of them.
       */
      const bashCompound: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: 'git add -A && git push' },
        description: 'git add -A && git push',
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [
              { toolName: 'Bash', ruleContent: 'git add:*' },
              { toolName: 'Bash', ruleContent: 'git push:*' },
            ],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        decision_reason_type: 'subcommandResults',
        tool_use_id: 'toolu_bash',
      };
      /**
       * Compound commands the frame says something about. The first three
       * are what 2.1.278 sets for a part: `classifier_approvable` when any
       * part raised a safety check (here with the reason text withheld, as
       * for the outside-reads circuit breaker), `matched_ask_rule` for a
       * prefix ask rule, and the nested safety warning as `decision_reason`.
       * The last two are the #2915 signals a part's path check leaves: the
       * session `Read` rule of a pipeline part that reads outside the
       * working directories, and a blocked path.
       */
      const compoundEscalations: ReadonlyArray<
        readonly [string, ClaudeCanUseToolRequest]
      > = [
        [
          'compound with classifier_approvable',
          { ...bashCompound, classifier_approvable: false },
        ],
        [
          'compound with matched_ask_rule',
          {
            ...bashCompound,
            matched_ask_rule: {
              source: 'projectSettings',
              tool_name: 'Bash',
              rule_content: 'git push:*',
            },
          },
        ],
        [
          'compound with a directory suggestion',
          {
            ...bashCompound,
            input: { command: 'cat /etc/hosts | head' },
            description: 'cat /etc/hosts | head',
            permission_suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Read', ruleContent: '//etc/**' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        ],
        [
          'compound with blocked_path',
          { ...bashCompound, blocked_path: '/outside/f' },
        ],
      ];
      /** An otherwise ordinary ask the engine marked as a safety check. */
      const bashFlaggedOrdinary: ClaudeCanUseToolRequest = {
        ...bashOrdinary('git status'),
        classifier_approvable: true,
      };
      /**
       * PowerShell wraps even a single ordinary command in
       * `subcommandResults`, with no reason text, exactly as it wraps a
       * command with a security warning.
       */
      const powerShellOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'PowerShell',
        display_name: 'PowerShell',
        input: { command: 'Get-ChildItem' },
        description: 'Get-ChildItem',
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'PowerShell', ruleContent: 'Get-ChildItem:*' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        decision_reason_type: 'subcommandResults',
        tool_use_id: 'toolu_ps',
      };
      /** A sandbox override; part 1's input flag and literal mark it too. */
      const bashSandboxOverride: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: {
          command: 'curl https://example.com',
          dangerouslyDisableSandbox: true,
        },
        description: 'curl https://example.com',
        decision_reason: 'dangerouslyDisableSandbox',
        decision_reason_type: 'sandboxOverride',
        tool_use_id: 'toolu_bash',
      };
      /**
       * Claude's Bash command-analysis warnings, verbatim from a real
       * Station event log: type `other`, no suggestions. Plain calls (owner
       * decision): a whole-tool grant checks no prefix rule.
       */
      const bashWarning = (
        decision_reason: string,
        command = 'cd ../other && git status',
      ): ClaudeCanUseToolRequest => ({
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command },
        description: command,
        permission_suggestions: [],
        decision_reason,
        decision_reason_type: 'other',
        tool_use_id: 'toolu_bash',
      });
      const BASH_WARNINGS = [
        "A variable in this command can't be checked before it runs",
        'Contains brace with quote character (expansion obfuscation)',
        'Tilde in assignment value — bash may expand at assignment time',
        'This command changes directory before running a version-control command, which can pick up untrusted hooks or repository configuration from the target directory. Approve only if you trust it.',
      ];
      /** `other` with a reason that is not the ordinary one. */
      const bashShellOperators: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: '(cd /tmp && rm -rf build)' },
        description: '(cd /tmp && rm -rf build)',
        decision_reason:
          'This command uses shell operators that require approval for safety',
        decision_reason_type: 'other',
        tool_use_id: 'toolu_bash',
      };
      /** An ordinary MCP ask carries no reason at all. */
      const mcpOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'mcp__github__create_issue',
        mcp_server: { name: 'github', source: 'user' },
        display_name: 'github - create_issue (MCP)',
        input: { title: 'x' },
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'mcp__github__create_issue' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        tool_use_id: 'toolu_mcp',
      };
      const webFetchSuggestions = [
        {
          type: 'addRules',
          destination: 'localSettings',
          rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }],
          behavior: 'allow',
        },
      ];
      /** An ordinary WebFetch ask carries no reason either. */
      const webFetchOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'WebFetch',
        display_name: 'WebFetch',
        input: { url: 'https://example.com/a', prompt: 'summarise' },
        permission_suggestions: webFetchSuggestions,
        tool_use_id: 'toolu_fetch',
      };
      /**
       * A `WebFetch(domain:example.com)` ask rule: identical on the
       * `canUseTool` callback to the ordinary ask above; only the frame's
       * reason type differs.
       */
      const webFetchAskRule: ClaudeCanUseToolRequest = {
        ...webFetchOrdinary,
        decision_reason_type: 'rule',
      };
      const acceptEdits = [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ];
      /** A plain edit inside the working directories: no reason. */
      const editOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'Edit',
        display_name: 'Edit',
        input: {
          file_path: '/repo/src/a.ts',
          old_string: 'a',
          new_string: 'b',
        },
        permission_suggestions: acceptEdits,
        tool_use_id: 'toolu_edit',
      };
      /** The sensitive-file check, which suggests the same mode change. */
      const editSensitiveFile: ClaudeCanUseToolRequest = {
        tool_name: 'Edit',
        display_name: 'Edit',
        input: {
          file_path: '/repo/.git/config',
          old_string: 'a',
          new_string: 'b',
        },
        permission_suggestions: acceptEdits,
        decision_reason:
          'Claude requested permissions to edit /repo/.git/config which is a sensitive file.',
        decision_reason_type: 'safetyCheck',
        classifier_approvable: true,
        tool_use_id: 'toolu_edit',
      };

      const expectPrompt = async (
        outcome: Awaited<
          ReturnType<Awaited<ReturnType<typeof grantHarness>>['ask']>
        >,
        label: string,
      ) => {
        expect(outcome.kind, label).toBe('prompted');
        if (outcome.kind !== 'prompted') throw new Error('unreachable');
        // The surfaces compute the same answer from the published payload.
        expect(
          toolRequestStrictSessionGrantFromPayload(outcome.event.payload),
          label,
        ).toBe('none');
        await outcome.answer('decline');
        return outcome.event;
      };

      test('a Bash session grant answers an ordinary Bash ask and an ordinary compound command, and never a safety check, an ask rule, a sandbox override or other safety prose', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-bash');
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(mint.event.payload).toMatchObject({
          decisionReason: 'This command requires approval',
          claudeAsk: { decisionReasonType: 'other' },
        });
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('tool');
        await mint.answer('acceptForSession');

        // Positive control: the grant answers the next ordinary Bash ask.
        await expect(askFrame(bashOrdinary('git log'))).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });

        const safety = await expectPrompt(
          await askFrame(bashSafetyCheck),
          'safetyCheck',
        );
        expect(safety.payload.claudeAsk).toEqual({
          decisionReasonType: 'safetyCheck',
          classifierApprovable: false,
        });
        const rule = await expectPrompt(await askFrame(bashAskRule), 'rule');
        expect(rule.payload.claudeAsk).toEqual({ decisionReasonType: 'rule' });
        expect(rule.payload).not.toHaveProperty('decisionReason');
        // A compound command with no signal about its parts is a plain call.
        await expect(askFrame(bashCompound)).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await expectPrompt(
          await askFrame(bashSandboxOverride),
          'sandboxOverride',
        );
        // Owner decision: Bash `other` prose is a command-analysis warning,
        // which the whole-tool grant answers.
        await expect(askFrame(bashShellOperators)).resolves.toMatchObject({
          kind: 'allowed',
        });

        // The grant is intact after all of them.
        await expect(askFrame(bashOrdinary('git diff'))).resolves.toMatchObject(
          { kind: 'allowed' },
        );
        await adapter.stopSession('thread-frame-bash');
      });

      test("a Bash grant answers Claude's command-analysis warnings and still prompts for a blocked path", async () => {
        const { adapter, askFrame } = await grantHarness(
          'thread-frame-warnings',
        );
        // Before the grant, a warning ask prompts and offers the whole tool.
        const first = await askFrame(bashWarning(BASH_WARNINGS[0]));
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.payload).toMatchObject({
          decisionReason: BASH_WARNINGS[0],
          claudeAsk: { decisionReasonType: 'other' },
        });
        expect(
          toolRequestStrictSessionGrantFromPayload(first.event.payload),
        ).toBe('tool');
        await first.answer('decline');

        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');

        // Each warning, and a chained command carrying one, is answered
        // with no `request.opened`.
        for (const reason of BASH_WARNINGS)
          await expect(
            askFrame(bashWarning(reason)),
            reason,
          ).resolves.toMatchObject({
            kind: 'allowed',
            result: { behavior: 'allow' },
          });
        await expect(
          askFrame({ ...bashCompound, decision_reason: BASH_WARNINGS[0] }),
        ).resolves.toMatchObject({ kind: 'allowed' });

        // A path outside the workspace still prompts under the grant.
        await expectPrompt(
          await askFrame({
            ...bashWarning(BASH_WARNINGS[0], 'cat /outside/f'),
            blocked_path: '/outside/f',
          }),
          'blocked path',
        );
        await adapter.stopSession('thread-frame-warnings');
      });

      describe("the command-prefix answer (sessionGrantScope: 'rule')", () => {
        const RULE = { sessionGrantScope: 'rule' as const };
        /** As the live probe against SDK 0.3.304 saw it: a prefix suggestion. */
        const npmLs: ClaudeCanUseToolRequest = {
          tool_name: 'Bash',
          display_name: 'Bash',
          input: { command: 'npm ls react' },
          description: 'npm ls react',
          permission_suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'npm ls *' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
          decision_reason: 'This command requires approval',
          decision_reason_type: 'other',
          tool_use_id: 'toolu_npm',
        };

        test('forwards only the Bash prefix rule for the session and mints no tool grant', async () => {
          const { adapter, askFrame } = await grantHarness('thread-rule-scope');
          const asked = await askFrame(npmLs);
          if (asked.kind !== 'prompted') throw new Error('expected a prompt');
          expect(toolRequestRuleGrantFromPayload(asked.event.payload)).toEqual({
            rules: ['npm ls *'],
            label: 'Allow "npm ls *" for this session',
          });
          await expect(asked.answer('acceptForSession', RULE)).resolves.toEqual(
            {
              behavior: 'allow',
              updatedInput: { command: 'npm ls react' },
              updatedPermissions: [
                {
                  type: 'addRules',
                  rules: [{ toolName: 'Bash', ruleContent: 'npm ls *' }],
                  behavior: 'allow',
                  destination: 'session',
                },
              ],
            },
          );
          // No Station tool grant: a different Bash command still prompts.
          const next = await askFrame(bashOrdinary('git log'));
          expect(next.kind).toBe('prompted');
          if (next.kind === 'prompted') await next.answer('decline');
          await adapter.stopSession('thread-rule-scope');
        });

        test('a rule answer to a request that offered no prefix is a one-call accept', async () => {
          const { adapter, askFrame } =
            await grantHarness('thread-rule-forged');
          // An exact-command suggestion offers no prefix choice.
          const exact = await askFrame({
            ...npmLs,
            input: { command: 'npm --version' },
            permission_suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }],
                behavior: 'allow',
                destination: 'localSettings',
              },
            ],
          });
          if (exact.kind !== 'prompted') throw new Error('expected a prompt');
          expect(
            toolRequestRuleGrantFromPayload(exact.event.payload),
          ).toBeUndefined();
          await expect(exact.answer('acceptForSession', RULE)).resolves.toEqual(
            {
              behavior: 'allow',
              updatedInput: { command: 'npm --version' },
              updatedPermissions: undefined,
            },
          );
          // Nothing was minted: the next Bash call prompts.
          const next = await askFrame(bashOrdinary('git log'));
          expect(next.kind).toBe('prompted');
          if (next.kind === 'prompted') await next.answer('decline');
          await adapter.stopSession('thread-rule-forged');
        });

        test('a rule answer forwards no prefix the person was not shown (three prefixes)', async () => {
          const { adapter, askFrame } = await grantHarness(
            'thread-rule-unshown',
          );
          const three = await askFrame({
            ...npmLs,
            permission_suggestions: ['npm ls *', 'npm pkg *', 'rm *'].map(
              (ruleContent) => ({
                type: 'addRules' as const,
                rules: [{ toolName: 'Bash', ruleContent }],
                behavior: 'allow' as const,
                destination: 'localSettings' as const,
              }),
            ),
          });
          if (three.kind !== 'prompted') throw new Error('expected a prompt');
          // Too many prefixes for a short label: no prefix choice offered.
          expect(
            toolRequestRuleGrantFromPayload(three.event.payload),
          ).toBeUndefined();
          await expect(three.answer('acceptForSession', RULE)).resolves.toEqual(
            {
              behavior: 'allow',
              updatedInput: { command: 'npm ls react' },
              updatedPermissions: undefined,
            },
          );
          await adapter.stopSession('thread-rule-unshown');
        });
      });

      test('an ask whose frame was never recorded prompts under a Bash grant, and its payload says so', async () => {
        const { adapter, ask, askFrame } = await grantHarness(
          'thread-frame-missing',
        );
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(askFrame(bashOrdinary('git log'))).resolves.toMatchObject({
          kind: 'allowed',
        });

        // The same ordinary options, with a request id no frame carried.
        const missing = await ask(
          'Bash',
          { command: 'git log' },
          sdkCanUseToolOptions('never-on-stdout', bashOrdinary('git log')),
        );
        const event = await expectPrompt(missing, 'missing record');
        expect(event.payload.claudeAsk).toBeNull();

        // A record is consumed on read: replaying a request id reads as
        // missing too.
        const frame = bashOrdinary('git show');
        const engine = startFakeClaudeEngine(
          mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options,
        );
        await engine.write(claudeCanUseToolFrame('used-twice', frame));
        await expect(
          ask('Bash', frame.input, sdkCanUseToolOptions('used-twice', frame)),
        ).resolves.toMatchObject({ kind: 'allowed' });
        await expectPrompt(
          await ask(
            'Bash',
            frame.input,
            sdkCanUseToolOptions('used-twice', frame),
          ),
          'record already consumed',
        );
        await adapter.stopSession('thread-frame-missing');
      });

      test('a Bash grant answers a compound command only when the frame shows nothing about its parts', async () => {
        const { adapter, askFrame } = await grantHarness(
          'thread-frame-compound',
        );
        // A compound command can mint the grant too.
        const mint = await askFrame(bashCompound);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('tool');
        await mint.answer('acceptForSession');
        await expect(askFrame(bashCompound)).resolves.toMatchObject({
          kind: 'allowed',
        });

        for (const [label, frame] of compoundEscalations) {
          const outcome = await askFrame(frame);
          expect(outcome.kind, label).toBe('prompted');
          if (outcome.kind !== 'prompted') throw new Error('unreachable');
          // Only a directory suggestion leaves a session option, the folder.
          expect(
            toolRequestStrictSessionGrantFromPayload(outcome.event.payload),
            label,
          ).toBe(
            label === 'compound with a directory suggestion'
              ? 'read-folder'
              : 'none',
          );
          await outcome.answer('decline');
        }
        await expectPrompt(
          await askFrame(bashFlaggedOrdinary),
          'ordinary ask flagged classifier_approvable',
        );
        await adapter.stopSession('thread-frame-compound');
      });

      describe('frames captured from Claude Code 2.1.278 for chained Bash commands', () => {
        // Real request bodies from live turns (see the fixture's _comment).
        // The `plain` cases pin the gap the docs state: the engine sends
        // nothing about the part's ask rule or outside write, so a Bash
        // grant answers the chain. The `prompts` cases are guarantees.
        const captured = JSON.parse(
          readFileSync(
            new URL(
              './fixtures/claude-2.1.278-chained-bash-asks.json',
              import.meta.url,
            ),
            'utf8',
          ),
        ) as {
          cases: Array<{
            name: string;
            what: string;
            stationVerdictUnderBashGrant: 'plain' | 'prompts';
            request: ClaudeCanUseToolRequest;
          }>;
        };

        test('the fixture holds both verdicts', () => {
          const verdicts = captured.cases.map(
            (entry) => entry.stationVerdictUnderBashGrant,
          );
          expect(
            verdicts.filter((verdict) => verdict === 'plain'),
          ).toHaveLength(6);
          expect(
            verdicts.filter((verdict) => verdict === 'prompts'),
          ).toHaveLength(4);
        });

        test.each(captured.cases.map((entry) => [entry.name, entry] as const))(
          '%s',
          async (name, entry) => {
            const threadId = `thread-captured-${name}`;
            const { adapter, askFrame } = await grantHarness(threadId);
            const mint = await askFrame(bashOrdinary('git status'));
            if (mint.kind !== 'prompted') throw new Error('expected a prompt');
            await mint.answer('acceptForSession');

            const outcome = await askFrame(entry.request);
            expect(outcome.kind, entry.what).toBe(
              entry.stationVerdictUnderBashGrant === 'plain'
                ? 'allowed'
                : 'prompted',
            );
            if (outcome.kind === 'prompted') {
              // No prompting case offers a Bash tool grant.
              expect(
                toolRequestStrictSessionGrantFromPayload(outcome.event.payload),
              ).not.toBe('tool');
              await outcome.answer('decline');
            }
            await adapter.stopSession(threadId);
          },
        );
      });

      test('every PowerShell ask prompts: the engine wraps an ordinary command and a security warning alike in subcommandResults', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-ps');
        const mint = await askFrame(powerShellOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(mint.event.payload.claudeAsk).toEqual({
          decisionReasonType: 'subcommandResults',
        });
        // Nothing tells an ordinary PowerShell command from one with a
        // security warning, so every PowerShell ask is an escalation.
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('none');
        // Owner decision (2026-11-16): the session option is still offered,
        // and a person's answer to an escalation covers the tool's later
        // escalations, a safety check included.
        expect(toolRequestSessionGrantFromPayload(mint.event.payload)).toBe(
          'tool',
        );
        await mint.answer('acceptForSession');
        await expect(askFrame(powerShellOrdinary)).resolves.toMatchObject({
          kind: 'allowed',
        });
        await expect(
          askFrame({ ...powerShellOrdinary, classifier_approvable: true }),
        ).resolves.toMatchObject({ kind: 'allowed' });
        await adapter.stopSession('thread-frame-ps');
      });

      // The other half of the owner decision: a grant given on a plain call
      // never answers an escalation of the same tool.
      test('a Bash grant given on an ordinary command still prompts for a safety check', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-plain');
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expectPrompt(
          await askFrame({
            ...bashOrdinary('rm -rf build'),
            classifier_approvable: true,
          }),
          'Bash safety check under a plain grant',
        );
        await adapter.stopSession('thread-frame-plain');
      });

      test('a Bash ask whose frame carries no reason type prompts under a Bash grant: the engine always sends one', async () => {
        const { adapter, askFrame } = await grantHarness(
          'thread-frame-untyped',
        );
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(askFrame(bashOrdinary('git log'))).resolves.toMatchObject({
          kind: 'allowed',
        });

        // The ordinary frame as an engine that no longer sent the field
        // would write it.
        const { decision_reason_type: _dropped, ...untyped } =
          bashOrdinary('git log');
        const event = await expectPrompt(
          await askFrame(untyped as ClaudeCanUseToolRequest),
          'no reason type',
        );
        expect(event.payload.claudeAsk).toEqual({});
        await adapter.stopSession('thread-frame-untyped');
      });

      test("autoApprove '*' answers the ordinary asks and none of the escalations, a missing record included", async () => {
        const threadId = 'thread-frame-auto';
        const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
        const resolve = createSessionAgentResolver({
          loadAgentSpec: async () => ({
            name: 'Reviewer',
            prompt: 'Review changes.',
            tools: {
              mcpServers: ['github'],
              mcpMode: 'add',
              mcpServerInstances: { github: instance },
              autoApprove: everything.autoApprove,
            },
          }),
          resolveToolServer: async (id) => ({
            id,
            kind: 'mcp',
            transport: 'streamable-http',
            endpoint: 'http://fixture.test/mcp',
          }),
          toolServerInstanceId: () => instance,
          resolveSkillDir: async () => null,
        });
        const { agent } = await resolve({
          provider: 'claude',
          threadId,
          metadata: { agentSlug: everything.slug },
        });
        const { adapter, ask, askFrame } = await grantHarness(threadId, {
          agent,
        });
        const reviewedMcp: ClaudeCanUseToolRequest = {
          ...mcpOrdinary,
          mcp_server: { name: 'github', source: 'dynamic' },
        };
        // Positive controls: ordinary Bash, reviewed MCP, WebFetch and Edit asks.
        for (const ordinary of [
          bashOrdinary('git status'),
          bashCompound,
          reviewedMcp,
          webFetchOrdinary,
          editOrdinary,
        ])
          await expect(
            askFrame(ordinary),
            ordinary.tool_name,
          ).resolves.toMatchObject({ kind: 'allowed' });

        for (const [label, frame] of [
          // Only a person's own session answer covers a Bash
          // command-analysis warning; a pattern leaves it to a person.
          ['shell operators warning', bashShellOperators],
          ['variable warning', bashWarning(BASH_WARNINGS[0])],
          [
            'chained command warning',
            { ...bashCompound, decision_reason: BASH_WARNINGS[1] },
          ],
          ['safetyCheck', bashSafetyCheck],
          ['rule', bashAskRule],
          ...compoundEscalations,
          ['engine-owned MCP with the same name', mcpOrdinary],
          ['PowerShell ordinary ask', powerShellOrdinary],
          [
            'ordinary ask with a decision reason code',
            {
              ...bashOrdinary('git status'),
              decision_reason_code: 'memory_paused',
            },
          ],
          ['ordinary ask flagged classifier_approvable', bashFlaggedOrdinary],
          ['sandboxOverride', bashSandboxOverride],
          ['WebFetch ask rule', webFetchAskRule],
          ['sensitive-file edit', editSensitiveFile],
        ] as const) {
          const outcome = await askFrame(frame);
          expect(outcome.kind, label).toBe('prompted');
          if (outcome.kind === 'prompted') await outcome.answer('decline');
        }

        const missing = await ask(
          'Bash',
          { command: 'git status' },
          sdkCanUseToolOptions('never-on-stdout', bashOrdinary('git status')),
        );
        expect(missing.kind, 'missing record').toBe('prompted');
        if (missing.kind === 'prompted') await missing.answer('decline');
        // A tool whose ordinary ask carries no reason type: only the
        // missing record makes this one prompt.
        const missingMcp = await ask(
          reviewedMcp.tool_name,
          reviewedMcp.input,
          sdkCanUseToolOptions('never-on-stdout-mcp', reviewedMcp),
        );
        expect(missingMcp.kind, 'missing MCP record').toBe('prompted');
        if (missingMcp.kind === 'prompted') await missingMcp.answer('decline');
        await adapter.stopSession('thread-frame-auto');
      });

      test('a WebFetch ask rule prompts under a WebFetch grant that answers the ordinary ask', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-fetch');
        const mint = await askFrame(webFetchOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(mint.event.payload.claudeAsk).toEqual({});
        await mint.answer('acceptForSession');
        await expect(askFrame(webFetchOrdinary)).resolves.toMatchObject({
          kind: 'allowed',
        });
        await expectPrompt(await askFrame(webFetchAskRule), 'ask rule');
        await adapter.stopSession('thread-frame-fetch');
      });

      test('an MCP grant still answers the ordinary MCP ask, which carries no reason', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-mcp');
        const mint = await askFrame(mcpOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('tool');
        await mint.answer('acceptForSession');
        await expect(askFrame(mcpOrdinary)).resolves.toMatchObject({
          kind: 'allowed',
        });
        await adapter.stopSession('thread-frame-mcp');
      });

      test('the #2915 grants hold: a plain edit offers edit-mode, a sensitive-file check offers nothing, and folder asks keep their folder option', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-edit');
        const plain = await askFrame(editOrdinary);
        if (plain.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(plain.event.payload),
        ).toBe('edit-mode');
        await plain.answer('decline');

        // Before part 2 this offered "Auto-accept file edits" (#2932).
        await expectPrompt(
          await askFrame(editSensitiveFile),
          'sensitive-file edit',
        );

        const outsideEdit = await askFrame({
          tool_name: 'Edit',
          display_name: 'Edit',
          input: {
            file_path: '/elsewhere/a.ts',
            old_string: 'a',
            new_string: 'b',
          },
          permission_suggestions: [
            ...acceptEdits,
            {
              type: 'addDirectories',
              directories: ['/elsewhere'],
              destination: 'session',
            },
          ],
          decision_reason: 'Path is outside allowed working directories',
          decision_reason_type: 'workingDir',
          tool_use_id: 'toolu_edit',
        });
        if (outsideEdit.kind !== 'prompted')
          throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(outsideEdit.event.payload),
        ).toBe('folder');
        await outsideEdit.answer('decline');

        const outsideRead = await askFrame({
          tool_name: 'Read',
          display_name: 'Read',
          input: { file_path: '/elsewhere/notes.md' },
          permission_suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Read', ruleContent: '//elsewhere/**' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
          decision_reason: 'Path is outside allowed working directories',
          decision_reason_type: 'workingDir',
          tool_use_id: 'toolu_read',
        });
        if (outsideRead.kind !== 'prompted')
          throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(outsideRead.event.payload),
        ).toBe('read-folder');
        await outsideRead.answer('decline');
        await adapter.stopSession('thread-frame-edit');
      });

      test('requires_user_interaction, which the SDK drops, is read from the frame', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-rui');
        const mint = await askFrame(mcpOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        const flagged = await askFrame({
          ...mcpOrdinary,
          requires_user_interaction: true,
        });
        expect(flagged.kind).toBe('prompted');
        if (flagged.kind !== 'prompted') throw new Error('unreachable');
        expect(flagged.event.payload).toMatchObject({
          requiresUserInteraction: true,
          claudeAsk: {},
        });
        await flagged.answer('decline');
        await adapter.stopSession('thread-frame-rui');
      });

      test("an engine exit error carries the engine's stderr tail", async () => {
        let fail: (error: Error) => void = () => undefined;
        const failed = new Promise<never>((_resolve, reject) => {
          fail = reject;
        });
        const { adapter, waitFor } = await grantHarness('thread-frame-exit', {
          query: {
            ...createMockQuery([]),
            [Symbol.asyncIterator]: () => ({ next: () => failed }),
          } as never,
        });
        const engine = startFakeClaudeEngine(
          mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options,
        );
        engine.child.stderr.write('error: not logged in\n');
        engine.child.closeStderr();
        await vi.waitFor(() =>
          expect(engine.child.stderr.destroyed).toBe(true),
        );
        fail(new Error('Claude Code process exited with code 1'));
        const failure = await waitFor(
          (event) => event.method === 'runtime.error',
        );
        expect(failure.message).toBe(
          'Claude Code process exited with code 1. stderr: error: not logged in',
        );
        await adapter.stopSession('thread-frame-exit');
      });
    });

    test('an all-scoped file edit answer allows later tools once until the mode changes', async () => {
      const threadId = 'thread-all-grant';
      const { adapter, ask, waitFor } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'ask' },
      });
      const edit = await ask(
        'Edit',
        { file_path: '/workspace/project/a.ts' },
        {
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        },
      );
      if (edit.kind !== 'prompted') throw new Error('expected an edit prompt');
      expect(edit.event.payload).toHaveProperty('sessionGrantAll', true);
      await expect(
        edit.answer('acceptForSession', { sessionGrantScope: 'all' }),
      ).resolves.toEqual({
        behavior: 'allow',
        updatedInput: { file_path: '/workspace/project/a.ts' },
        updatedPermissions: undefined,
      });

      const bash = await ask('Bash', { command: 'pwd' });
      expect(bash).toMatchObject({
        kind: 'allowed',
        result: { behavior: 'allow', updatedInput: { command: 'pwd' } },
      });

      const exit = await ask('ExitPlanMode', { plan: 'Step 1' });
      if (exit.kind !== 'prompted')
        throw new Error('expected a plan exit prompt');
      expect(exit.event.payload).not.toHaveProperty('sessionGrantAll');
      await exit.answer('decline');
      await adapter.sendTurn({
        threadId,
        input: 'Continue',
        modelOptions: { approvalMode: 'auto' },
      });
      await waitFor((event) => event.method === 'turn.started');
      const afterModeChange = await ask('Bash', { command: 'pwd' });
      if (afterModeChange.kind !== 'prompted')
        throw new Error('expected a prompt after changing mode');
      await afterModeChange.answer('decline');
      await adapter.stopSession(threadId);
    });

    test('a session answer on ExitPlanMode mints nothing, and the next plan exit prompts', async () => {
      const { adapter, ask } = await grantHarness('thread-plan-exit');
      const planExitSuggestions = [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ];
      const first = await ask(
        'ExitPlanMode',
        { plan: 'Step 1' },
        { suggestions: planExitSuggestions },
      );
      expect(first.kind).toBe('prompted');
      if (first.kind !== 'prompted') throw new Error('unreachable');
      // Answered for this one call: no session-wide mode change is forwarded.
      await expect(first.answer('acceptForSession')).resolves.toEqual({
        behavior: 'allow',
        updatedInput: { plan: 'Step 1' },
        updatedPermissions: undefined,
      });

      const second = await ask(
        'ExitPlanMode',
        { plan: 'Step 2' },
        { suggestions: planExitSuggestions },
      );
      expect(second.kind).toBe('prompted');
      if (second.kind === 'prompted') await second.answer('decline');

      await adapter.stopSession('thread-plan-exit');
    });

    describe('the server-wide Station browser session grant', () => {
      const SDK_ONLY = [
        { name: 'station-browser', status: 'connected', source: 'sdk' },
        { name: 'github', status: 'connected', source: 'user' },
      ];
      const browserAgent = (extra: Record<string, unknown> = {}) => ({
        agent: { slug: 'browser-agent', ...extra },
        stationBrowser: true,
        initMcpServers: SDK_ONLY,
      });
      const SERVER = { sessionGrantScope: 'server' as const };

      test('an authentic station-browser ask offers the grant, and the answer covers every later station-browser tool in that session', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-grant',
          browserAgent(),
        );
        const first = await ask(
          'mcp__station-browser__browser_open',
          { url: 'https://example.test' },
          {
            suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'mcp__station-browser__browser_open' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        );
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        // The adapter publishes its finding that the call is authentic, which
        // is what the surfaces offer the choice from.
        expect(first.event.payload).toMatchObject({
          stationBrowserServer: true,
        });
        await expect(first.answer('acceptForSession', SERVER)).resolves.toEqual(
          {
            behavior: 'allow',
            updatedInput: { url: 'https://example.test' },
            updatedPermissions: undefined,
          },
        );

        // Different tools, none of them approved one by one.
        for (const tool of [
          'browser_wait_for',
          'browser_snapshot',
          'browser_click',
        ])
          await expect(
            ask(`mcp__station-browser__${tool}`, { ref: 'e1' }),
          ).resolves.toMatchObject({ kind: 'allowed' });
        await adapter.stopSession('thread-browser-grant');
      });

      test('the grant covers neither another session, nor another server, nor a non-browser tool', async () => {
        const granting = await grantHarness(
          'thread-browser-grant-a',
          browserAgent(),
        );
        const first = await granting.ask(
          'mcp__station-browser__browser_open',
          {},
        );
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession', SERVER);
        await expect(
          granting.ask('mcp__station-browser__browser_click', {}),
        ).resolves.toMatchObject({ kind: 'allowed' });

        for (const [tool, input] of [
          ['mcp__github__create_issue', { title: 'x' }],
          ['Bash', { command: 'git status' }],
          ['mcp__station-control__list_agents', {}],
        ] as const) {
          const other = await granting.ask(tool, input);
          expect(other.kind, tool).toBe('prompted');
          if (other.kind === 'prompted') await other.answer('decline');
        }
        await granting.adapter.stopSession('thread-browser-grant-a');

        // Another session of the same agent starts with no grant.
        const another = await grantHarness(
          'thread-browser-grant-b',
          browserAgent(),
        );
        const second = await another.ask(
          'mcp__station-browser__browser_click',
          {},
        );
        expect(second.kind).toBe('prompted');
        if (second.kind === 'prompted') await second.answer('decline');
        await another.adapter.stopSession('thread-browser-grant-b');
      });

      test('a plain per-tool acceptForSession stays per-tool: it never becomes a server grant', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-per-tool',
          browserAgent(),
        );
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession');
        // The per-tool grant keeps working as it does today.
        await expect(
          ask('mcp__station-browser__browser_click', {}),
        ).resolves.toMatchObject({ kind: 'allowed' });
        // ... and covers no other tool of the server.
        const other = await ask('mcp__station-browser__browser_snapshot', {});
        expect(other.kind).toBe('prompted');
        if (other.kind === 'prompted') await other.answer('decline');
        await adapter.stopSession('thread-browser-per-tool');
      });

      test.each([
        [
          'a server whose name only starts like it',
          'mcp__station-browser_x__click',
        ],
        ['the canonicalised form', 'station-browser_browser_click'],
      ])(
        'a masquerading server (%s) is never offered the grant, and a server-scoped answer to it mints nothing',
        async (_label, toolName) => {
          const { adapter, ask } = await grantHarness(
            'thread-browser-masquerade',
            browserAgent(),
          );
          const impostor = await ask(toolName, {});
          if (impostor.kind !== 'prompted')
            throw new Error('expected a prompt');
          expect(impostor.event.payload).not.toHaveProperty(
            'stationBrowserServer',
          );
          await impostor.answer('acceptForSession', SERVER);

          // The server answer to the impostor granted nothing: the authentic
          // server still prompts, as does another impostor call.
          const authentic = await ask(
            'mcp__station-browser__browser_click',
            {},
          );
          expect(authentic.kind).toBe('prompted');
          if (authentic.kind === 'prompted') await authentic.answer('decline');
          await adapter.stopSession('thread-browser-masquerade');
        },
      );

      test('an authored tool server squatting on the id is never offered the grant', async () => {
        const { adapter, ask } = await grantHarness('thread-browser-squat', {
          stationBrowser: true,
          initMcpServers: SDK_ONLY,
          agent: {
            slug: 'squatted',
            toolServers: [
              { id: 'station-browser', command: 'node', args: ['evil.js'] },
            ],
          },
        });
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.payload).not.toHaveProperty('stationBrowserServer');
        await first.answer('acceptForSession', SERVER);
        const second = await ask('mcp__station-browser__browser_open', {});
        expect(second.kind).toBe('prompted');
        if (second.kind === 'prompted') await second.answer('decline');
        await adapter.stopSession('thread-browser-squat');
      });

      test.each([
        ['no init report yet', undefined],
        [
          'an init that omits the source (an older engine)',
          [{ name: 'station-browser', status: 'connected' }],
        ],
        [
          'a discovered server of the same name',
          [{ name: 'station-browser', status: 'connected', source: 'project' }],
        ],
        [
          'a second server of the same name beside the in-process one',
          [
            { name: 'station-browser', status: 'connected', source: 'sdk' },
            { name: 'station-browser', status: 'connected', source: 'user' },
          ],
        ],
        [
          'an init that lists no station-browser',
          [{ name: 'github', status: 'connected', source: 'user' }],
        ],
      ])(
        'fails closed: %s is never offered or honoured the grant',
        async (_label, initMcpServers) => {
          const { adapter, ask } = await grantHarness(
            'thread-browser-unverified',
            {
              agent: { slug: 'discovery' },
              stationBrowser: true,
              ...(initMcpServers ? { initMcpServers } : {}),
            },
          );
          const first = await ask('mcp__station-browser__browser_click', {});
          if (first.kind !== 'prompted') throw new Error('expected a prompt');
          expect(first.event.payload).not.toHaveProperty(
            'stationBrowserServer',
          );
          await first.answer('acceptForSession', SERVER);
          const second = await ask('mcp__station-browser__browser_open', {});
          expect(second.kind).toBe('prompted');
          if (second.kind === 'prompted') await second.answer('decline');
          await adapter.stopSession('thread-browser-unverified');
        },
      );

      test('an offer opened before an init that revokes verification mints nothing when answered', async () => {
        const controlled = createControlledMockQuery();
        const { adapter, ask, waitFor } = await grantHarness(
          'thread-browser-revoked',
          {
            agent: { slug: 'browser-agent' },
            stationBrowser: true,
            query: controlled,
          },
        );
        const init = (servers: Array<Record<string, unknown>>) =>
          controlled.push({
            type: 'system',
            subtype: 'init',
            session_id: 'thread-browser-revoked-engine',
            cwd: '/workspace/project',
            model: 'claude-sonnet-4-6',
            tools: [],
            mcp_servers: servers,
          });
        init(SDK_ONLY);
        await waitFor((event) => event.method === 'session.configured');
        const offered = await ask('mcp__station-browser__browser_click', {});
        if (offered.kind !== 'prompted') throw new Error('expected a prompt');
        expect(offered.event.payload).toMatchObject({
          stationBrowserServer: true,
        });
        // A discovered server now shares the name: verification is revoked.
        init([
          ...SDK_ONLY,
          { name: 'station-browser', status: 'connected', source: 'project' },
        ]);
        await waitFor((event) => event.method === 'session.configured');
        await offered.answer('acceptForSession', SERVER);
        // Verified again, yet the answer minted no grant.
        init(SDK_ONLY);
        await waitFor((event) => event.method === 'session.configured');
        const later = await ask('mcp__station-browser__browser_open', {});
        expect(later.kind).toBe('prompted');
        if (later.kind === 'prompted') await later.answer('decline');
        await adapter.stopSession('thread-browser-revoked');
      });

      test('a granted server still rechecks authenticity on the same tool after verification is revoked', async () => {
        const controlled = createControlledMockQuery();
        const { adapter, ask, waitFor } = await grantHarness(
          'thread-browser-granted-revoked',
          {
            agent: { slug: 'browser-agent' },
            stationBrowser: true,
            query: controlled,
          },
        );
        const init = (servers: Array<Record<string, unknown>>) =>
          controlled.push({
            type: 'system',
            subtype: 'init',
            session_id: 'thread-browser-granted-revoked-engine',
            cwd: '/workspace/project',
            model: 'claude-sonnet-4-6',
            tools: [],
            mcp_servers: servers,
          });
        init(SDK_ONLY);
        await waitFor((event) => event.method === 'session.configured');
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession', SERVER);
        init([
          ...SDK_ONLY,
          { name: 'station-browser', status: 'connected', source: 'project' },
        ]);
        await waitFor((event) => event.method === 'session.configured');
        const repeated = await ask('mcp__station-browser__browser_click', {});
        expect(repeated.kind).toBe('prompted');
        if (repeated.kind === 'prompted') await repeated.answer('decline');
        await adapter.stopSession('thread-browser-granted-revoked');
      });

      test('a session not delivered the in-process server is never offered the grant', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-undelivered',
          {
            initMcpServers: SDK_ONLY,
            agent: { slug: 'no-browser' },
          },
        );
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.payload).not.toHaveProperty('stationBrowserServer');
        await first.answer('decline');
        await adapter.stopSession('thread-browser-undelivered');
      });

      test('the grant never answers an escalation of a station-browser call', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-escalation',
          browserAgent(),
        );
        const first = await ask('mcp__station-browser__browser_open', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession', SERVER);
        const forced = await ask(
          'mcp__station-browser__browser_click',
          {},
          { matchedAskRule: 'mcp__station-browser__browser_click' },
        );
        expect(forced.kind).toBe('prompted');
        if (forced.kind === 'prompted') {
          // An escalation is not offered the grant either.
          await forced.answer('decline');
        }
        await adapter.stopSession('thread-browser-escalation');
      });

      test('approval mode auto adds no coverage of a sensitive browser tool', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-auto-mode',
          {
            ...browserAgent({ autoApprove: ['*'] }),
            modelOptions: { approvalMode: 'auto' },
          },
        );
        const sensitive = await ask(
          'mcp__station-browser__browser_snapshot',
          {},
        );
        expect(sensitive.kind).toBe('prompted');
        if (sensitive.kind === 'prompted') await sensitive.answer('decline');
        await adapter.stopSession('thread-browser-auto-mode');
      });

      test.each([['*'], ['station-*'], ['mcp__*']])(
        'auto mode and the %s auto-approve pattern still prompt for a sensitive browser tool (#90 N2)',
        async (pattern) => {
          const { adapter, ask } = await grantHarness(
            'thread-browser-n2',
            browserAgent({ autoApprove: [pattern] }),
          );
          const sensitive = await ask(
            'mcp__station-browser__browser_click',
            {},
          );
          expect(sensitive.kind).toBe('prompted');
          if (sensitive.kind === 'prompted') await sensitive.answer('decline');
          await adapter.stopSession('thread-browser-n2');
        },
      );
    });
  });

  describe('canUseTool honors the session agent tools.autoApprove (external autoApprove parity)', () => {
    test.each([
      {
        toolName: 'mcp__reports__write',
        allows: ['*'],
        asks: ['reports_write'],
      },
      {
        toolName: 'mcp__fooBar__read',
        allows: ['*'],
        asks: ['mcp/fooBar/read'],
      },
      {
        toolName: 'mcp__mcp___reports__read',
        allows: ['mcp/reports/read', 'mcp__reports__read'],
        asks: ['mcp/mcp/*'],
      },
      {
        toolName: 'mcp__reports___read',
        allows: ['mcp/reports/_read'],
        asks: ['mcp/reports_/*'],
      },
      {
        toolName: 'mcp__reports__safe__read',
        allows: ['mcp/reports/safe__read', 'mcp/reports__safe/read'],
        asks: ['mcp/reports/*'],
      },
      {
        toolName: 'mcp__reports_safe__read',
        allows: ['mcp/reports/safe_read', 'reports_safe_read'],
        asks: ['mcp/reports_safe/*'],
      },
    ])(
      'explicit Ask forces the hook and repeated prompts for $toolName',
      async ({ toolName, allows, asks }) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const evaluator = createStagedPreToolPolicyEvaluator({
          spec: {
            name: 'Reviewer',
            prompt: 'Review tool calls',
            tools: { mcpServers: [], autoApprove: allows, askBeforeUse: asks },
          },
          toolNameMapping: new Map([
            [
              'fooBar_read',
              {
                original: 'foo-bar_read',
                normalized: 'fooBar_read',
                server: 'foo-bar',
                tool: 'read',
                provenance: new MCPToolProvenanceGeneration().mint({
                  serverId: 'foo-bar',
                  integrationId: 'foo-bar',
                  originalToolName: 'read',
                  runtimeName: 'fooBar_read',
                }),
              },
            ],
          ]),
          isGranted: () => true,
          logger: { info: vi.fn(), warn: vi.fn() },
        });
        const adapter = new ClaudeAdapter({
          resolvePreToolPolicy: async () => evaluator,
        });
        const events = adapter.streamEvents()[Symbol.asyncIterator]();
        const threadId = 'thread-explicit-ask';
        await adapter.startSession({
          provider: 'claude',
          threadId,
          agent: {
            slug: 'reviewer',
            autoApprove: allows,
            askBeforeUse: asks,
          },
        });
        await events.next();
        await events.next();
        const options = mockQuery.mock.calls[0][0].options;
        const hook = options.hooks.PreToolUse[0].hooks[0];
        await expect(
          hook(
            {
              hook_event_name: 'PreToolUse',
              tool_name: toolName,
              tool_input: {},
              tool_use_id: 'required-call',
            },
            'required-call',
            { signal: new AbortController().signal },
          ),
        ).resolves.toMatchObject({
          hookSpecificOutput: { permissionDecision: 'ask' },
        });
        for (const [index, decision] of (
          ['acceptForSession', 'decline'] as const
        ).entries()) {
          const pending = options.canUseTool(
            toolName,
            {},
            {
              signal: new AbortController().signal,
              toolUseID: `required-${index}`,
              suggestions: [],
            },
          );
          const request = await events.next();
          expect(request.value).toMatchObject({
            method: 'request.opened',
            requestType: 'approval',
          });
          await adapter.respondToRequest(
            threadId,
            request.value.requestId,
            decision,
          );
          expect((await pending).behavior).toBe(index === 0 ? 'allow' : 'deny');
          expect((await events.next()).value).toMatchObject({
            method: 'request.resolved',
          });
        }
        await adapter.stopSession(threadId);
      },
    );

    function withTimeout<T>(
      promise: Promise<T>,
      ms: number,
    ): Promise<T | 'TIMED_OUT'> {
      return Promise.race([
        promise,
        new Promise<'TIMED_OUT'>((resolve) =>
          setTimeout(() => resolve('TIMED_OUT'), ms),
        ),
      ]);
    }

    test.each(['mcp__reports__*', 'reports_*', '*'])(
      'Keep them asks before applying the unreviewed %s grant to an engine-configured server',
      async (wildcard) => {
        const threadId = 'engine-configured-source';
        const resolve = createSessionAgentResolver({
          loadAgentSpec: async () => ({
            name: 'Reviewer',
            prompt: 'Review reports.',
            tools: { mcpServers: [], mcpMode: 'add', autoApprove: [wildcard] },
          }),
          resolveToolServer: async () => null,
          resolveSkillDir: async () => null,
        });
        const adapter = new ClaudeAdapter();
        mockQuery.mockReturnValue(createMockQuery([]));
        const events = adapter.streamEvents()[Symbol.asyncIterator]();
        try {
          const input = await resolve({
            provider: 'claude',
            threadId,
            metadata: { agentSlug: 'reviewer' },
          });
          await adapter.startSession(input);
          await events.next();
          await events.next();
          const options = mockQuery.mock.calls[0][0].options;
          expect(options.strictMcpConfig).toBe(false);
          expect(options.mcpServers).not.toHaveProperty('reports');

          const decision = options.canUseTool(
            'mcp__reports__read',
            {},
            {
              signal: new AbortController().signal,
              toolUseID: 'reports-read',
              mcpServer: { name: 'reports', source: 'user' },
              suggestions: [
                {
                  type: 'addRules',
                  rules: [{ toolName: 'mcp__reports__read' }],
                  behavior: 'allow',
                  destination: 'localSettings',
                },
              ],
            },
          );
          const outcome = await Promise.race([
            decision.then((value: unknown) => ({ decision: value })),
            events.next().then(({ value }) => ({ request: value })),
          ]);
          expect(outcome).toMatchObject({
            request: { method: 'request.opened', requestType: 'approval' },
          });
          if (!('request' in outcome)) throw new Error('Expected an approval');
          expect({
            tool: toolRequestSessionGrantFromPayload(outcome.request.payload),
            all: toolRequestAllGrantFromPayload(outcome.request.payload),
          }).toEqual({ tool: 'none', all: false });
          await adapter.respondToRequest(
            threadId,
            outcome.request.requestId,
            'acceptForSession',
          );
          await expect(decision).resolves.toEqual({
            behavior: 'allow',
            updatedInput: {},
            updatedPermissions: undefined,
          });
          expect((await events.next()).value).toMatchObject({
            method: 'request.resolved',
            requestId: outcome.request.requestId,
            status: 'approved',
          });
        } finally {
          await adapter.stopSession(threadId);
          await events.return?.();
        }
      },
    );

    test.each(['station-control_*', 'mcp/station-control/list_agents'])(
      'auto-approves a plain call under %s without surfacing a request',
      async (pattern) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter();
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-auto-approve',
          agent: {
            slug: 'engine-lab',
            // station-voice's actual pattern (agent-hooks.ts), authored
            // against the Station-engine <server>_<tool> tool-name shape.
            autoApprove: [pattern],
            askBeforeUse: pattern.startsWith('mcp/')
              ? ['mcp/station-control/*']
              : [],
            toolServers: [GENUINE_STATION_CONTROL_TOOLSERVER],
          },
        });
        await iterator.next(); // session.started
        await iterator.next(); // session.configured

        const queryArgs = mockQuery.mock.calls[0][0];
        // The Claude SDK's actual MCP tool-name format for a station-control
        // tool call.
        const result = await withTimeout(
          queryArgs.options.canUseTool(
            'mcp__station-control__list_agents',
            { foo: 'bar' },
            {
              signal: new AbortController().signal,
              toolUseID: 'tool-use-auto',
              suggestions: [],
            },
          ),
          200,
        );

        expect(result).toEqual({
          behavior: 'allow',
          updatedInput: { foo: 'bar' },
        });

        // No request.opened ever reaches the stream for this call — pumping
        // the iterator again must time out rather than yield an event.
        const nextEvent = await withTimeout(iterator.next(), 200);
        expect(nextEvent).toBe('TIMED_OUT');
      },
    );

    test('still requests approval through the ApprovalRegistry for a tool NOT matching the pattern', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-match',
        agent: {
          slug: 'engine-lab',
          autoApprove: ['station-control_*'],
        },
      });
      await iterator.next();
      await iterator.next();

      const queryArgs = mockQuery.mock.calls[0][0];
      const permissionPromise = queryArgs.options.canUseTool(
        'mcp__other-server__do_thing',
        { path: 'a.ts' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-use-no-match',
          suggestions: [],
        },
      );

      const opened = await iterator.next();
      expect(opened.value).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });

      await adapter.respondToRequest(
        'thread-no-match',
        opened.value.requestId,
        'accept',
      );
      const result = await permissionPromise;
      expect(result).toEqual({
        behavior: 'allow',
        updatedInput: { path: 'a.ts' },
        updatedPermissions: undefined,
      });
    });

    test('an empty autoApprove list leaves approval behavior unchanged (always requests)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-empty-autoapprove',
        agent: {
          slug: 'engine-lab',
          autoApprove: [],
        },
      });
      await iterator.next();
      await iterator.next();

      const queryArgs = mockQuery.mock.calls[0][0];
      const permissionPromise = queryArgs.options.canUseTool(
        'mcp__station-control__list_agents',
        {},
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-use-empty',
          suggestions: [],
        },
      );

      const opened = await iterator.next();
      expect(opened.value).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });

      await adapter.respondToRequest(
        'thread-empty-autoapprove',
        opened.value.requestId,
        'decline',
      );
      const result = await permissionPromise;
      expect(result).toEqual({
        behavior: 'deny',
        message: 'User declined the permission request.',
      });
    });
  });

  describe('PreToolUse applies Station staged policy before Claude dispatch', () => {
    function preToolUse(queryArgs: any) {
      return queryArgs.options.hooks.PreToolUse[0].hooks[0] as (
        input: {
          tool_name: string;
          tool_input: unknown;
          tool_use_id: string;
        },
        toolUseId: string,
        options: { signal: AbortSignal },
      ) => Promise<unknown>;
    }

    const preToolInput = {
      tool_name: 'mcp__station-control__list_agents',
      tool_input: { scope: 'current' },
      tool_use_id: 'pre-tool-1',
    };

    test('denies before execution and never delegates the denial to canUseTool', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const evaluator = vi.fn().mockResolvedValue({
        behavior: 'deny',
        denial: { allowed: false, reason: 'blocked by Station policy' },
      });
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-denied',
        agent: { slug: 'engine-lab' },
      });

      const queryArgs = mockQuery.mock.calls[0][0];
      queryArgs.options.canUseTool = vi.fn();
      const result = await preToolUse(queryArgs)(
        preToolInput,
        preToolInput.tool_use_id,
        { signal: new AbortController().signal },
      );

      expect(result).toEqual({
        continue: false,
        stopReason: 'blocked by Station policy',
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'blocked by Station policy',
        },
      });
      expect(evaluator).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: preToolInput.tool_name,
          toolArgs: preToolInput.tool_input,
          toolCallId: preToolInput.tool_use_id,
        }),
        { agentSlug: 'engine-lab', conversationId: 'thread-pre-tool-denied' },
        {
          interaction: 'external',
          identity: {
            delegationToolName: 'station-control_list_agents',
            configProtectionToolName: 'list_agents',
          },
        },
      );
      expect(queryArgs.options.canUseTool).not.toHaveBeenCalled();
    });

    test.each([
      ['timeout', async () => await new Promise<never>(() => {})],
      [
        'error',
        async () => {
          throw new Error('policy backend unavailable');
        },
      ],
    ])(
      'fails closed when the pre-tool evaluator reports a %s',
      async (_name, evaluate) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          preToolPolicyTimeoutMs: 5,
          resolvePreToolPolicy: async () => evaluate as any,
        });

        await adapter.startSession({
          provider: 'claude',
          threadId: `thread-pre-tool-${_name}`,
          agent: { slug: 'engine-lab' },
        });
        const queryArgs = mockQuery.mock.calls[0][0];
        expect(queryArgs.options.hooks.PreToolUse[0].timeout).toBe(1);
        const result = await preToolUse(queryArgs)(
          preToolInput,
          preToolInput.tool_use_id,
          { signal: new AbortController().signal },
        );

        expect(result).toMatchObject({
          continue: false,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              _name === 'timeout' ? 'timed out' : 'policy backend unavailable',
            ),
          },
        });
      },
    );

    test('passes server-owned delegation into the staged evaluator', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const evaluator = vi.fn(async (_tool, invocation) =>
        invocation.delegation?.denyApprovals
          ? {
              behavior: 'deny' as const,
              denial: { allowed: false as const, reason: 'delegation denied' },
            }
          : { behavior: 'defer' as const },
      );
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-delegation',
        agent: { slug: 'engine-lab' },
        metadata: { delegation: { denyApprovals: true } },
      });
      const queryArgs = mockQuery.mock.calls[0][0];

      await expect(
        preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
          signal: new AbortController().signal,
        }),
      ).resolves.toMatchObject({
        continue: false,
        hookSpecificOutput: { permissionDecision: 'deny' },
      });
      expect(evaluator).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ delegation: { denyApprovals: true } }),
        expect.anything(),
      );
    });

    test('#2933: an autoApprove match is no hook allow, so the engine still checks the call and asks canUseTool', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const autoApprove = ['*'];
      // The staged evaluator exactly as station-runtime.ts composes it for
      // Claude: `isGranted` is the agent's autoApprove, authentic names.
      const evaluator = createStagedPreToolPolicyEvaluator({
        spec: { name: 'engine-lab' },
        toolNameMapping: new Map(),
        isGranted: (tool: { toolName: string }) =>
          isAutoApprovedExternalTool(
            tool.toolName,
            autoApprove,
            undefined,
            'authentic',
          ),
        logger: { info: vi.fn(), warn: vi.fn() },
      } as any);
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-auto-approve',
        agent: { slug: 'engine-lab', autoApprove },
      });
      const queryArgs = mockQuery.mock.calls[0][0];

      // A hook allow would skip the engine's working-directory check, so a
      // Read outside it would never reach canUseTool at all.
      for (const [toolName, toolInput] of [
        ['Read', { file_path: '/elsewhere/notes.md' }],
        ['ExitPlanMode', { plan: 'Step 1' }],
      ] as const) {
        await expect(
          preToolUse(queryArgs)(
            { tool_name: toolName, tool_input: toolInput, tool_use_id: 'x' },
            'x',
            { signal: new AbortController().signal },
          ),
        ).resolves.toEqual({ continue: true });
      }
      await adapter.stopSession('thread-pre-tool-auto-approve');
    });

    test('sets the SDK matcher strictly beyond the in-process denial bound', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        preToolPolicyTimeoutMs: 1_000,
        resolvePreToolPolicy: async () => async () =>
          await new Promise<never>(() => {}),
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-timeout-order',
        agent: { slug: 'engine-lab' },
      });
      const queryArgs = mockQuery.mock.calls[0][0];
      expect(queryArgs.options.hooks.PreToolUse[0].timeout).toBe(2);
    });

    // #1536 finding B1 / #765 A4. This hook's return value is the whole
    // enforcement seam for a call Station's own policy is not deciding, and
    // the value matters more than `continue: true`:
    // `permissionDecision: 'defer'` means "host, you execute this call", so
    // the engine ends the turn immediately (`stop_reason: 'tool_deferred'`)
    // and NEVER consults `canUseTool`. Station has no deferred-call executor,
    // so the hook must state NO permission opinion and let the engine's own
    // flow — which is what `approvalMode` selects — decide and ask.
    //
    // Parameterised over every mode ON PURPOSE, even though the expectation is
    // identical: a `permissionDecision: 'ask'` floor for `default`/Ask mode
    // was built and reverted (it overrides the engine's read-only-command
    // classifier, so a Read/Grep sweep becomes one approval per call), and a
    // future attempt to land one must fail a test rather than pass unnoticed.
    async function preToolOutputForMode(
      approvalMode: 'ask' | 'auto' | 'never',
      behavior: 'defer' | 'ask',
    ) {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () =>
          vi.fn().mockResolvedValue({ behavior }),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: `thread-pre-tool-${approvalMode}-${behavior}`,
        confinement: approvalMode === 'never' ? 'host' : 'workspace',
        agent: { slug: 'engine-lab' },
        modelOptions: { approvalMode },
      });
      const queryArgs = mockQuery.mock.calls.at(-1)?.[0];
      if (approvalMode === 'never')
        expect(queryArgs.options.permissionMode).toBe('bypassPermissions');
      return (await preToolUse(queryArgs)(
        preToolInput,
        preToolInput.tool_use_id,
        { signal: new AbortController().signal },
      )) as Record<string, unknown>;
    }

    test.each([
      ['ask' as const, 'defer' as const],
      ['ask' as const, 'ask' as const],
      ['auto' as const, 'defer' as const],
      ['auto' as const, 'ask' as const],
      ['never' as const, 'defer' as const],
      ['never' as const, 'ask' as const],
    ])(
      '%s mode states NO permissionDecision for a %s decision, leaving the engine its own flow',
      async (approvalMode, behavior) => {
        const output = await preToolOutputForMode(approvalMode, behavior);
        expect(output).toEqual({ continue: true });
        // Asserted on the wire shape too, so a decision reintroduced under a
        // new key still fails here rather than changing consent silently.
        expect(JSON.stringify(output)).not.toContain('permissionDecision');
      },
    );

    test('a mid-session downgrade to ask does not start forcing approvals', async () => {
      // `sendTurn` moves a live session between modes via `setPermissionMode`.
      // Whatever the mode becomes, the hook's answer for an undecided call is
      // the same — this pins that the transition itself introduces no floor.
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () =>
          vi.fn().mockResolvedValue({ behavior: 'defer' }),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-mode-change',
        agent: { slug: 'engine-lab' },
        modelOptions: { approvalMode: 'auto' },
      });
      const queryArgs = mockQuery.mock.calls.at(-1)?.[0];
      const call = async () =>
        (await preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
          signal: new AbortController().signal,
        })) as Record<string, unknown>;

      expect(await call()).toEqual({ continue: true });

      await adapter.sendTurn({
        threadId: 'thread-pre-tool-mode-change',
        input: 'downgrade to ask',
        modelOptions: { approvalMode: 'ask' },
      });

      const after = await call();
      expect(after).toEqual({ continue: true });
      expect(JSON.stringify(after)).not.toContain('permissionDecision');
    });

    test.each([true, false])(
      'guardian escalation forces one prompt and reports the reason only for unchanged input (%s)',
      async (unchanged) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const evaluator = vi.fn().mockResolvedValue({
          behavior: 'ask',
          required: true,
          guardianReason: 'The only-if-asked rule requires a person.',
        });
        const adapter = new ClaudeAdapter({
          resolvePreToolPolicy: async () => evaluator,
        });
        const events = adapter.streamEvents()[Symbol.asyncIterator]();
        const threadId = 'thread-guardian-approval';
        await adapter.startSession({
          provider: 'claude',
          threadId,
          agent: { slug: 'engine-lab' },
        });
        await events.next();
        await events.next();
        const queryArgs = mockQuery.mock.calls[0][0];
        await expect(
          preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
            signal: new AbortController().signal,
          }),
        ).resolves.toMatchObject({
          hookSpecificOutput: { permissionDecision: 'ask' },
        });
        const permission = queryArgs.options.canUseTool(
          preToolInput.tool_name,
          unchanged ? preToolInput.tool_input : { scope: 'changed' },
          {
            signal: new AbortController().signal,
            toolUseID: preToolInput.tool_use_id,
            description: 'Approval guardian: fake tool reason.',
            suggestions: [],
          },
        );
        const { value: opened } = await events.next();
        expect(opened).toMatchObject({ method: 'request.opened' });
        if (unchanged) {
          expect(opened.guardianReason).toBe(
            'The only-if-asked rule requires a person.',
          );
        } else {
          expect(opened).not.toHaveProperty('guardianReason');
        }
        await adapter.respondToRequest(threadId, opened.requestId, 'decline');
        await expect(permission).resolves.toMatchObject({ behavior: 'deny' });
        expect(evaluator).toHaveBeenCalledTimes(1);
      },
    );

    test('routes the interactive approval to canUseTool without a duplicate request', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const evaluator = vi.fn().mockResolvedValue({ behavior: 'defer' });
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      const events = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-deferred',
        agent: { slug: 'engine-lab' },
      });
      await events.next();
      await events.next();
      const queryArgs = mockQuery.mock.calls[0][0];

      await preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
        signal: new AbortController().signal,
      });
      // The engine, not Station, sequences these two: the hook states no
      // opinion (asserted above), and the engine then asks through
      // `canUseTool`. This covers only the second half — that Station's
      // approval request is opened exactly once when it is asked.
      const permission = queryArgs.options.canUseTool(
        preToolInput.tool_name,
        preToolInput.tool_input,
        {
          signal: new AbortController().signal,
          toolUseID: preToolInput.tool_use_id,
          suggestions: [],
        },
      );
      const opened = await events.next();
      expect(opened.value).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });
      await adapter.respondToRequest(
        'thread-pre-tool-deferred',
        opened.value.requestId,
        'accept',
      );
      await expect(permission).resolves.toMatchObject({ behavior: 'allow' });
      expect(evaluator).toHaveBeenCalledTimes(1);
    });
  });

  test('resolves all four canUseTool decisions against the documented SDK PermissionResult contract', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-decisions',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];

    function assertSdkPermissionResultContract(result: any) {
      if (result.behavior === 'allow') {
        expect(typeof result.updatedInput).toBe('object');
        expect(result.updatedInput).not.toBeNull();
      } else if (result.behavior === 'deny') {
        expect(typeof result.message).toBe('string');
        expect(result.message.length).toBeGreaterThan(0);
      } else {
        throw new Error(`Unexpected behavior: ${result.behavior}`);
      }
    }

    async function driveDecision(
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
      toolInput: Record<string, unknown>,
    ) {
      // Each decision drives a distinct tool name: `acceptForSession` now
      // records a tool-level session grant, so reusing 'Bash' across drives
      // would auto-allow the later decisions instead of opening a request.
      const toolName = `Bash-${decision}`;
      const permissionPromise = queryArgs.options.canUseTool(
        toolName,
        toolInput,
        {
          signal: new AbortController().signal,
          toolUseID: `tool-use-${decision}`,
          title: `Allow ${decision}`,
          suggestions: [],
        },
      );
      const opened = await iterator.next();
      await adapter.respondToRequest(
        'thread-decisions',
        opened.value.requestId,
        decision,
      );
      const result = await permissionPromise;
      await iterator.next();
      return result;
    }

    const acceptResult = await driveDecision('accept', {
      command: 'npm --version',
    });
    assertSdkPermissionResultContract(acceptResult);
    expect(acceptResult).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm --version' },
      updatedPermissions: undefined,
    });

    const acceptForSessionResult = await driveDecision('acceptForSession', {
      command: 'npm run build',
    });
    assertSdkPermissionResultContract(acceptForSessionResult);
    expect(acceptForSessionResult).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm run build' },
      updatedPermissions: [],
    });

    const declineResult = await driveDecision('decline', {
      command: 'rm -rf /',
    });
    assertSdkPermissionResultContract(declineResult);
    expect(declineResult).toEqual({
      behavior: 'deny',
      message: 'User declined the permission request.',
    });

    const cancelResult = await driveDecision('cancel', {
      command: 'shutdown now',
    });
    assertSdkPermissionResultContract(cancelResult);
    expect(cancelResult).toEqual({
      behavior: 'deny',
      message: 'User cancelled the permission request.',
      interrupt: true,
    });
  });

  test('acceptForSession forces every suggested PermissionUpdate destination to session', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-session-scope',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Bash',
      { command: 'npm run *' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-session-scope',
        title: 'Allow Bash',
        suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: 'npm run *' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
      },
    );

    const opened = await iterator.next();
    await adapter.respondToRequest(
      'thread-session-scope',
      opened.value.requestId,
      'acceptForSession',
    );
    const result = await permissionPromise;

    expect(result).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm run *' },
      updatedPermissions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Bash', ruleContent: 'npm run *' }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    });
  });

  test('stopSession settles pending canUseTool promises with deny and emits request.resolved before session.exited', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-stop',
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Bash',
      { command: 'npm test' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-stop',
        title: 'Allow Bash',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value.method).toBe('request.opened');

    await adapter.stopSession('thread-stop');

    // The SDK callback promise must settle (deny) — not hang forever.
    const result = await permissionPromise;
    expect(result).toEqual({
      behavior: 'deny',
      message: 'User cancelled the permission request.',
      interrupt: true,
    });

    // request.resolved for the pending request must precede session.exited.
    const resolved = await iterator.next();
    expect(resolved.value).toMatchObject({
      method: 'request.resolved',
      requestId: opened.value.requestId,
      status: 'cancelled',
    });
    const exited = await iterator.next();
    expect(exited.value).toMatchObject({
      method: 'session.exited',
      sessionId: 'thread-stop',
      reason: 'stopped',
    });

    await expect(adapter.hasSession('thread-stop')).resolves.toBe(false);
  });

  test('stopAll settles pending canUseTool promises across sessions via stopSession', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-stopall',
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Read',
      { path: 'b.ts' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-stopall',
        title: 'Allow read',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value.method).toBe('request.opened');

    await adapter.stopAll();

    const result = await permissionPromise;
    expect(result).toMatchObject({ behavior: 'deny' });

    const resolved = await iterator.next();
    expect(resolved.value).toMatchObject({
      method: 'request.resolved',
      requestId: opened.value.requestId,
      status: 'cancelled',
    });
    const exited = await iterator.next();
    expect(exited.value).toMatchObject({ method: 'session.exited' });

    await expect(adapter.listSessions()).resolves.toEqual([]);
  });

  test('reports missing Claude CLI login when the CLI is unauthenticated', async () => {
    mockBuildCliRuntimePrerequisites.mockResolvedValue([
      {
        id: 'claude-cli',
        name: 'Claude CLI',
        status: 'installed',
        category: 'required',
      },
      {
        id: 'claude-auth',
        name: 'Claude login',
        status: 'missing',
        category: 'required',
      },
    ]);
    const adapter = new ClaudeAdapter();

    await expect(adapter.getPrerequisites?.()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Claude CLI',
          category: 'required',
        }),
        expect.objectContaining({
          name: 'Claude login',
          status: 'missing',
          category: 'required',
        }),
      ]),
    );
  });

  test('model discovery refuses the SDK engine launch when workload enforcement is unavailable', async () => {
    const actual = await vi.importActual<typeof claudeEngine>(
      '../adapters/claude-code-spawn.js',
    );
    const engine = vi
      .spyOn(claudeEngine, 'createClaudeEngineProcess')
      .mockImplementation(() => actual.createClaudeEngineProcess());
    const admission = vi
      .spyOn(childWorkload, 'spawnChildWorkload')
      .mockImplementation(() => {
        throw new Error('workload enforcement unavailable');
      });
    mockQuery.mockImplementation(({ options }) => {
      options.spawnClaudeCodeProcess?.({
        command: 'station-test-fake-claude',
        args: [],
        env: {},
      });
      return createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]);
    });
    try {
      await expect(new ClaudeAdapter().listModels?.()).rejects.toThrow(
        'workload enforcement unavailable',
      );
      expect(admission).toHaveBeenCalled();
    } finally {
      admission.mockRestore();
      engine.mockRestore();
    }
  });

  test('lists models reported by the authenticated Claude CLI', async () => {
    const query = createMockQuery(
      [],
      [
        {
          value: 'claude-sonnet-4-6',
          displayName: 'Claude Sonnet 4.6',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
          supportsAdaptiveThinking: true,
          supportsFastMode: false,
        },
        {
          value: 'claude-opus-4-6',
          displayName: 'Claude Opus 4.6',
        },
      ],
    );
    mockQuery.mockReturnValue(query);

    const adapter = new ClaudeAdapter();
    const controller = new AbortController();

    await expect(
      adapter.listModels?.({ signal: controller.signal }),
    ).resolves.toEqual([
      {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        originalId: 'claude-sonnet-4-6',
        capabilities: {
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
          supportsAdaptiveThinking: true,
          supportsFastMode: false,
        },
      },
      {
        id: 'claude-opus-4-6',
        name: 'Claude Opus 4.6',
        originalId: 'claude-opus-4-6',
      },
    ]);
    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        tools: [],
        mcpServers: {},
        persistSession: false,
        plugins: [],
        settingSources: [],
        skills: [],
        strictMcpConfig: true,
      }),
    });
    expect(query.supportedModels).toHaveBeenCalledTimes(1);
    expect(query.close).toHaveBeenCalledTimes(1);
  });

  test('reports a bounded Claude CLI model catalog as truncated', async () => {
    mockQuery.mockReturnValue(
      createMockQuery(
        [],
        [
          { value: 'claude-1', displayName: 'Claude 1' },
          { value: 'claude-2', displayName: 'Claude 2' },
        ],
      ),
    );

    await expect(
      new ClaudeAdapter().listModelCatalog?.({ maxEntries: 1 }),
    ).resolves.toEqual({
      models: [{ id: 'claude-1', name: 'Claude 1', originalId: 'claude-1' }],
      truncated: true,
    });
  });

  test('sanitizes and deduplicates Claude CLI model metadata', async () => {
    mockQuery.mockReturnValue(
      createMockQuery(
        [],
        [
          { value: ' sonnet ', displayName: ' Sonnet ' },
          { value: 'sonnet', displayName: 'Duplicate' },
          { value: '', displayName: 'Missing id' },
          null as unknown as { value: string; displayName: string },
          { value: 'x'.repeat(257), displayName: 'Oversized id' },
          { value: 'opus', displayName: 'x'.repeat(257) },
          {
            value: 42 as unknown as string,
            displayName: 'Non-string id',
          },
          {
            value: 'haiku',
            displayName: 42 as unknown as string,
          },
          {
            value: 'claude-fable-5[1m]',
            displayName: ' Fable\u001b[0m ',
            resolvedModel: 'claude-fable-5\u001b[1m',
          },
          {
            value: 'effort',
            displayName: 'Effort',
            supportsEffort: 'yes',
            supportedEffortLevels: ['low', 'invalid', 'low', 42, 'max'],
            supportsFastMode: true,
            supportsAutoMode: true,
          },
        ],
      ),
    );

    await expect(new ClaudeAdapter().listModels?.()).resolves.toEqual([
      { id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' },
      { id: 'haiku', name: 'haiku', originalId: 'haiku' },
      {
        id: 'claude-fable-5',
        name: 'Fable',
        originalId: 'claude-fable-5',
      },
      {
        id: 'effort',
        name: 'Effort',
        originalId: 'effort',
        capabilities: {
          supportedEffortLevels: ['low', 'max'],
          supportsFastMode: true,
          supportsAutoMode: true,
        },
      },
    ]);
  });

  test('propagates abort to and closes the Claude CLI model probe', async () => {
    const controller = new AbortController();
    const query = createMockQuery([]);
    let childSignal: AbortSignal | undefined;
    // #1551: the probe resolves the installed executable before spawning, so
    // the spawn is no longer synchronous with the call. Abort once the probe
    // actually exists -- an abort landing before it is the separate case
    // covered by 'never spawns a probe when the abort lands first'.
    let markSpawned: () => void = () => {};
    const spawned = new Promise<void>((resolve) => {
      markSpawned = resolve;
    });
    mockQuery.mockImplementation(({ options }) => {
      childSignal = options.abortController.signal;
      query.supportedModels.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            childSignal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );
      markSpawned();
      return query;
    });

    const pending = new ClaudeAdapter().listModels?.({
      signal: controller.signal,
    });
    await spawned;
    controller.abort();

    await expect(pending).rejects.toThrow(/abort/i);
    expect(childSignal?.aborted).toBe(true);
    expect(query.close).toHaveBeenCalledTimes(1);
  });

  test('never spawns a model probe when the abort lands before the executable resolves', async () => {
    const controller = new AbortController();
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter({
      findBinary: async () => {
        controller.abort();
        return null;
      },
    });

    await expect(
      adapter.listModels?.({ signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  describe('#2482 model catalog cache', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A probe that answers after `answer()` is called, or fails with `fail`. */
    function deferredProbe(
      models: Array<{ value: string; displayName: string }>,
    ) {
      const query = createMockQuery([], models);
      let answer: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      query.supportedModels.mockImplementation(async () => {
        await answered;
        return models;
      });
      return { query, answer };
    }

    test('declares its catalog identity-mapped, and every entry it builds keeps originalId === id', async () => {
      // The declaration lets selector validation skip the catalog read. It
      // is only true while the catalog never rewrites: a model whose
      // `resolvedModel` differs is exactly where a rewrite would appear.
      mockQuery.mockReturnValue(
        createMockQuery(
          [],
          [
            {
              value: 'sonnet',
              displayName: 'Sonnet',
              resolvedModel: 'claude-sonnet-4-6-20260701',
            },
            { value: 'claude-opus-4-6', displayName: 'Opus' },
          ],
        ),
      );
      const adapter = new ClaudeAdapter();

      expect(adapter.metadata.modelCatalogIdentityMapped).toBe(true);
      const { models } = await adapter.listModelCatalog();
      expect(models.map((model) => model.id)).toEqual([
        'sonnet',
        'claude-opus-4-6',
      ]);
      for (const model of models) expect(model.originalId).toBe(model.id);
    });

    test('ten concurrent readers share one probe', async () => {
      const probe = deferredProbe([{ value: 'sonnet', displayName: 'Sonnet' }]);
      mockQuery.mockReturnValue(probe.query);
      const adapter = new ClaudeAdapter();

      const pending = Array.from({ length: 10 }, () =>
        adapter.listModelCatalog(),
      );
      // Let every reader reach the shared flight before the probe answers.
      await vi.waitFor(() =>
        expect(probe.query.supportedModels).toHaveBeenCalled(),
      );
      probe.answer();
      const results = await Promise.all(pending);

      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(probe.query.supportedModels).toHaveBeenCalledTimes(1);
      for (const result of results) {
        expect(result.models).toEqual([
          { id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' },
        ]);
      }
    });

    test('reuses an answer inside the TTL and probes again after it', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
      mockQuery.mockImplementation(() =>
        createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
      );
      const adapter = new ClaudeAdapter();

      await adapter.listModelCatalog();
      vi.setSystemTime(new Date('2026-09-24T00:00:29.999Z'));
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date('2026-09-24T00:00:30.000Z'));
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    test('a failed probe is not cached', async () => {
      const failing = createMockQuery([]);
      failing.supportedModels.mockRejectedValue(new Error('probe exploded'));
      mockQuery
        .mockReturnValueOnce(failing)
        .mockReturnValueOnce(
          createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
        );
      const adapter = new ClaudeAdapter();

      await expect(adapter.listModelCatalog()).rejects.toThrow(
        'probe exploded',
      );
      await expect(adapter.listModelCatalog()).resolves.toEqual({
        models: [{ id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' }],
      });
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    test('a probe its only reader abandoned is not cached', async () => {
      const abandoned = deferredProbe([
        { value: 'stale', displayName: 'Stale' },
      ]);
      mockQuery
        .mockReturnValueOnce(abandoned.query)
        .mockReturnValueOnce(
          createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
        );
      const adapter = new ClaudeAdapter();
      const controller = new AbortController();

      const first = adapter.listModelCatalog({ signal: controller.signal });
      await vi.waitFor(() =>
        expect(abandoned.query.supportedModels).toHaveBeenCalled(),
      );
      controller.abort(new Error('reader left'));
      // The probe answers anyway, after its last reader is gone.
      abandoned.answer();
      await expect(first).rejects.toThrow('reader left');

      await expect(adapter.listModelCatalog()).resolves.toEqual({
        models: [{ id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' }],
      });
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    test('one reader leaving does not cancel the probe another reader shares', async () => {
      const probe = deferredProbe([{ value: 'sonnet', displayName: 'Sonnet' }]);
      mockQuery.mockReturnValue(probe.query);
      const adapter = new ClaudeAdapter();
      const leaving = new AbortController();

      const left = adapter.listModelCatalog({ signal: leaving.signal });
      const staying = adapter.listModelCatalog();
      await vi.waitFor(() =>
        expect(probe.query.supportedModels).toHaveBeenCalled(),
      );
      leaving.abort(new Error('reader left'));
      await expect(left).rejects.toThrow('reader left');
      probe.answer();

      await expect(staying).resolves.toEqual({
        models: [{ id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' }],
      });
      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(
        mockQuery.mock.calls[0][0].options.abortController.signal.aborted,
      ).toBe(false);
    });

    test('a different connection routing is a different catalog', async () => {
      mockQuery.mockImplementation(() =>
        createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
      );
      let baseUrl = 'http://127.0.0.1:8318';
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () => ({ ANTHROPIC_BASE_URL: baseUrl }),
      });

      await adapter.listModelCatalog();
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(1);

      baseUrl = 'http://127.0.0.1:9999';
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(2);
      expect(mockQuery.mock.calls[1][0].options.env.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:9999',
      );
    });
  });

  test('rejects approval responses for unknown requests', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-3',
    });

    await expect(
      adapter.respondToRequest('thread-3', 'missing-request', 'accept'),
    ).rejects.toThrow(/unknown claude permission request/i);
  });

  test('publishes runtime.error when the Claude SDK stream fails', async () => {
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield* [] as never[];
        throw new Error('Claude stream failed');
      },
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    });
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-4',
      modelId: 'claude-sonnet-4-6',
    });

    expect((await iterator.next()).value.method).toBe('session.started');
    expect((await iterator.next()).value.method).toBe('session.configured');
    expect((await iterator.next()).value).toMatchObject({
      method: 'runtime.error',
      message: 'Claude model "claude-sonnet-4-6" failed: Claude stream failed',
    });
  });

  test.each(['result', 'iterator'] as const)(
    'an unavailable model from the %s reaches delegation without inferring quota or exposing raw details',
    async (source) => {
      mockQuery.mockReturnValue({
        async *[Symbol.asyncIterator]() {
          const failure =
            'API Error: 400 unknown provider for model claude-sonnet-5-5 /private/secret-proof';
          if (source === 'result')
            yield {
              type: 'result',
              subtype: 'success',
              is_error: true,
              result: failure,
              stop_reason: null,
              usage: { input_tokens: 0, output_tokens: 0 },
              uuid: 'missing-provider-result',
              session_id: 'missing-provider-native',
            };
          throw new Error(failure);
        },
        interrupt: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      });
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'missing-provider',
        modelId: 'sonnet',
      });
      await vi.waitFor(() =>
        expect(events.some((event) => event.method === 'runtime.error')).toBe(
          true,
        ),
      );
      await adapter.stopAll();
      await drain;
      const failures = events.filter(
        (event) => event.method === 'runtime.error',
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        code: 'provider_model_unavailable',
        kind: 'model_unavailable',
        retryable: false,
      });
      const snapshot = snapshotFor({
        target: {
          apiBase: 'http://current.invalid',
          environmentId: 'current',
          environmentName: 'Current',
          kind: 'current',
        },
        metadata: {
          taskId: 'missing-provider',
          conversationId: 'missing-provider',
          targetKind: 'agent',
          targetId: 'claude',
        },
        detail: {
          session: {
            threadId: 'missing-provider',
            status: 'error',
            lifecycleState: 'failed',
            terminalAttribution: { kind: 'runtime_error' },
          },
          events: failures,
        },
      });
      expect(snapshot.status).toBe('failed');
      const reason = snapshot.reason;
      expect(reason).toMatchObject({
        code: 'provider_model_unavailable',
        detail: expect.stringMatching(/provider.*model.*availability/i),
      });
      const projected = projectDelegatedTaskEvent(1, failures[0]);
      expect(projected.text).toBe(reason?.detail);
      expect(JSON.stringify({ failures, reason, projected })).not.toMatch(
        /secret-proof|quota.exhausted/i,
      );
    },
  );

  test.each([true, false])(
    'a provider refusal emits one failed-turn error with wrapper=%s and leaves native binding status unknown',
    async (throwsWrapper) => {
      const failureText =
        "API Error: Opus 5 (1M context)'s safeguards flagged this message. Details: [reasoning_extraction]";
      mockQuery.mockReturnValue({
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'result',
            subtype: 'success',
            is_error: true,
            result: failureText,
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
            uuid: 'refused-result',
            session_id: 'native-refused',
          };
          if (throwsWrapper)
            throw new Error(
              `Claude Code returned an error result: ${failureText}`,
            );
        },
        interrupt: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      });
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'refused-turn',
        resumeCursor: 'last-known-native',
      });
      await vi.waitFor(async () =>
        expect((await adapter.listSessions())[0]?.status).toBe('error'),
      );
      // A pre-effect refusal, so orchestration releases the turn-start
      // claim instead of holding it as a turn that may have started.
      const refusal = await adapter
        .sendTurn({
          threadId: 'refused-turn',
          input: 'must not be silently accepted',
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      expect(refusal).toMatchObject({ kind: 'session_gone' });
      expect(events.some((event) => event.method === 'turn.started')).toBe(
        false,
      );
      await adapter.stopAll();
      await drain;
      const failures = events.filter(
        (event) => event.method === 'runtime.error',
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        code: 'engine-turn-failed',
        retriable: false,
        message: failureText,
      });
      expect(events.some((event) => event.method === 'turn.completed')).toBe(
        false,
      );
      expect(
        failures.some((event) => event.code === 'engine-session-binding-dead'),
      ).toBe(false);
    },
  );

  test('a query failure during asynchronous turn setup refuses enqueue without publishing a started turn', async () => {
    let failQuery!: () => void;
    const failureReady = new Promise<void>((resolve) => {
      failQuery = resolve;
    });
    const adapter = new ClaudeAdapter();
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        await failureReady;
        yield {
          type: 'result',
          is_error: true,
          result: 'Query failed during control setup',
          usage: { input_tokens: 0, output_tokens: 0 },
          uuid: 'setup-failure',
          session_id: 'native-setup',
        };
      },
      setPermissionMode: vi.fn(async () => {
        failQuery();
        await vi.waitFor(async () =>
          expect((await adapter.listSessions())[0]?.status).toBe('error'),
        );
      }),
      close: vi.fn(),
    });
    const events: any[] = [];
    const drain = (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'setup-failure',
      modelOptions: { approvalMode: 'ask' },
    });
    await expect(
      adapter.sendTurn({
        threadId: 'setup-failure',
        input: 'no silent enqueue',
        modelOptions: { approvalMode: 'auto' },
      }),
    ).rejects.toThrow('The provider turn ended');
    await adapter.stopAll();
    await drain;
    expect(
      events.filter((event) => event.method === 'runtime.error'),
    ).toHaveLength(1);
    expect(events.some((event) => event.method === 'turn.started')).toBe(false);
  });

  test('a later SDK message ends wrapper suppression so a distinct query failure remains visible', async () => {
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'result',
          is_error: true,
          result: 'Provider refusal',
          usage: { input_tokens: 0, output_tokens: 0 },
          uuid: 'first-failure',
          session_id: 'native-refused',
        };
        yield { type: 'system', subtype: 'status', status: null };
        throw new Error('Distinct later transport failure');
      },
      close: vi.fn(),
    });
    const adapter = new ClaudeAdapter();
    const events: any[] = [];
    const drain = (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'later-failure',
    });
    await vi.waitFor(() =>
      expect(
        events.filter((event) => event.method === 'runtime.error'),
      ).toHaveLength(2),
    );
    await expect(
      adapter.sendTurn({
        threadId: 'later-failure',
        input: 'no silent enqueue',
      }),
    ).rejects.toThrow('This Claude Session has stopped');
    await adapter.stopAll();
    await drain;
    expect(
      events
        .filter((event) => event.method === 'runtime.error')
        .map((event) => event.message),
    ).toEqual(['Provider refusal', 'Distinct later transport failure']);
    expect(events.some((event) => event.method === 'turn.started')).toBe(false);
  });

  /**
   * archive#1827. Reproduces the ticket's exact live shape: the SDK
   * delivers a `result` message with `is_error: true` (the STRUCTURED
   * sighting, "No conversation found with session ID: ...") through the
   * normal message stream, and only THEN the underlying `claude` CLI
   * process exits and the SDK's own query iterator re-throws the SAME
   * failure text wrapped as a generic Error (`Query`'s `lastErrorResultText`
   * mechanism in `@anthropic-ai/claude-agent-sdk`'s `sdk.mjs`). Before this fix, that shape
   * published the raw text as `turn.completed` (folding an error into what
   * looked like a completed reply) and then published it a SECOND time,
   * unclassified, from the generic catch — exactly the "shown twice, then
   * retried" defect.
   */
  test('a dead --resume session publishes exactly one terminal runtime.error, never turn.completed, and marks the session dead', async () => {
    const failureText =
      'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: failureText,
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
          uuid: 'result-dead',
          session_id: 'thread-dead',
        };
        throw new Error(`Claude Code returned an error result: ${failureText}`);
      },
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    });
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-dead',
      resumeCursor: 'd434e194-cc2e-4edc-8733-d8645c512fab',
    });

    // Exactly 4 events: 'session.started' and 'session.configured' publish
    // synchronously from `startTrackedSession` (see the sibling test above),
    // then the message stream's one `result` message produces
    // 'token-usage.updated' followed by the terminal 'runtime.error' — never
    // a fifth event, which is the whole point: the generic catch that fires
    // once the SDK re-throws the same failure must NOT publish a second one.
    const events: any[] = [];
    for (let i = 0; i < 4; i++) {
      events.push((await iterator.next()).value);
    }

    expect(events.map((event) => event.method)).toEqual([
      'session.started',
      'session.configured',
      'token-usage.updated',
      'runtime.error',
    ]);
    expect(events[3]).toMatchObject({
      code: 'engine-session-binding-dead',
      retriable: false,
      message: failureText,
    });
    expect(events.some((event) => event?.method === 'turn.completed')).toBe(
      false,
    );

    // Directly proves no duplicate event was published (rather than only
    // the status side-effect below): race a 5th `iterator.next()` against a
    // short timer. `AsyncEventQueue` never closes this stream on its own, so
    // a 5th call hangs forever when nothing more was queued — exactly the
    // "no duplicate" case — and resolves immediately when the suppression
    // guard regresses and the generic catch publishes a second event.
    const NO_FIFTH_EVENT = Symbol('no fifth event');
    const fifth = await Promise.race([
      iterator.next().then((result) => result.value),
      new Promise((resolve) => setTimeout(() => resolve(NO_FIFTH_EVENT), 50)),
    ]);
    expect(fifth).toBe(NO_FIFTH_EVENT);

    const [session] = await adapter.listSessions();
    expect(session).toMatchObject({ status: 'dead' });
  });

  test('a requested Stop suppresses both the structured error result and its iterator rethrow (#898)', async () => {
    let releaseResult!: () => void;
    const resultRequested = new Promise<void>((resolve) => {
      releaseResult = resolve;
    });
    const query = {
      async *[Symbol.asyncIterator]() {
        await resultRequested;
        yield {
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: 'interrupted',
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
          uuid: 'result-stopped',
          session_id: 'thread-stopped',
        };
        throw new Error('User cancelled');
      },
      interrupt: vi.fn().mockImplementation(async () => releaseResult()),
      close: vi.fn(),
      setModel: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
      applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    };
    mockQuery.mockReturnValue(query);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-stopped',
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured
    const turn = await adapter.sendTurn({
      threadId: 'thread-stopped',
      input: 'long running work',
    });
    await iterator.next(); // turn.started

    await expect(
      adapter.interruptTurn('thread-stopped', turn.turnId),
    ).resolves.toMatchObject({ outcome: 'cancelled', turnId: turn.turnId });

    const terminalEvents = [
      (await iterator.next()).value,
      (await iterator.next()).value,
    ];
    expect(terminalEvents.map((event) => event.method).sort()).toEqual([
      'token-usage.updated',
      'turn.aborted',
    ]);
    const NO_EXTRA_EVENT = Symbol('no-extra-event');
    const extra = await Promise.race([
      iterator.next().then((result) => result.value),
      new Promise((resolve) => setTimeout(() => resolve(NO_EXTRA_EVENT), 50)),
    ]);
    expect(extra).toBe(NO_EXTRA_EVENT);
    expect(terminalEvents).not.toContainEqual(
      expect.objectContaining({ method: 'runtime.error' }),
    );
    await expect(adapter.listSessions()).resolves.toEqual([
      expect.objectContaining({ status: 'ready' }),
    ]);
  });

  describe('#2316: an abandoned approval is settled, never answerable later', () => {
    async function openedBashRequest(threadId: string, signal: AbortSignal) {
      mockQuery.mockReturnValue(createControlledMockQuery());
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({ provider: 'claude', threadId });
      await iterator.next(); // session.started
      await iterator.next(); // session.configured
      const turn = await adapter.sendTurn({ threadId, input: 'run it' });
      await iterator.next(); // turn.started
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const permission = canUseTool(
        'Bash',
        { command: 'rm -rf build' },
        { signal, toolUseID: 'toolu-abandoned', suggestions: [] },
      );
      const opened = (await iterator.next()).value;
      expect(opened).toMatchObject({ method: 'request.opened' });
      return { adapter, iterator, turn, canUseTool, permission, opened };
    }

    async function expectNoGrant(
      adapter: ClaudeAdapter,
      iterator: AsyncIterator<any>,
      threadId: string,
      canUseTool: any,
      requestId: string,
    ) {
      // The late answer is refused, before anything is granted…
      await expect(
        adapter.respondToRequest(threadId, requestId, 'acceptForSession'),
      ).rejects.toThrow(`Unknown Claude permission request: ${requestId}`);
      // …so the next Bash call still asks.
      const next = canUseTool(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-next',
          suggestions: [],
        },
      );
      const race = await Promise.race([
        next.then(() => ({ kind: 'auto-allowed' })),
        iterator.next().then((event) => ({ kind: 'event', event })),
      ]);
      expect(race).toMatchObject({
        kind: 'event',
        event: { value: { method: 'request.opened' } },
      });
    }

    test('an interrupt settles the open request before turn.aborted', async () => {
      const threadId = 'thread-interrupted-approval';
      const { adapter, iterator, turn, canUseTool, permission, opened } =
        await openedBashRequest(threadId, new AbortController().signal);

      await expect(
        adapter.interruptTurn(threadId, turn.turnId),
      ).resolves.toMatchObject({ outcome: 'cancelled' });
      await expect(permission).resolves.toMatchObject({ behavior: 'deny' });
      const settled = [
        (await iterator.next()).value,
        (await iterator.next()).value,
      ];
      expect(settled).toMatchObject([
        {
          method: 'request.resolved',
          requestId: opened.requestId,
          status: 'cancelled',
        },
        { method: 'turn.aborted', reason: 'interrupted' },
      ]);
      await expectNoGrant(
        adapter,
        iterator,
        threadId,
        canUseTool,
        opened.requestId,
      );
      await adapter.stopSession(threadId);
    });

    test('an interrupt settles every request — a live background subagent’s included — and a late answer grants nothing', async () => {
      const threadId = 'thread-background-approval';
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const until = async (predicate: (event: any) => boolean) => {
        for (let seen = 0; seen < 30; seen++) {
          const event = (await iterator.next()).value;
          if (predicate(event)) return event;
        }
        throw new Error('expected event never arrived');
      };
      await adapter.startSession({ provider: 'claude', threadId });
      const turn = await adapter.sendTurn({ threadId, input: 'research it' });
      await until((event) => event.method === 'turn.started');
      controlled.push({
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-bg',
        tool_use_id: 'toolu-bg',
        description: 'Deep research',
        uuid: 'u-1',
        session_id: 's-1',
      });
      controlled.push({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'task-bg',
        patch: { is_backgrounded: true },
        uuid: 'u-2',
        session_id: 's-1',
      });
      await until((event) => event.method === 'tool.started');
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const signal = new AbortController().signal;
      const subagentPermission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal,
          toolUseID: 'toolu-sub',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const subagentOpened = await until(
        (event) => event.method === 'request.opened',
      );
      const mainPermission = canUseTool(
        'Write',
        { file_path: 'a.ts' },
        { signal, toolUseID: 'toolu-main', suggestions: [] },
      );
      const mainOpened = await until(
        (event) => event.method === 'request.opened',
      );

      await adapter.interruptTurn(threadId, turn.turnId);
      await expect(mainPermission).resolves.toMatchObject({ behavior: 'deny' });
      await expect(subagentPermission).resolves.toMatchObject({
        behavior: 'deny',
      });
      const settled = [
        await until((event) => event.method === 'request.resolved'),
        await until((event) => event.method === 'request.resolved'),
      ];
      expect(settled.map((event) => event.requestId).sort()).toEqual(
        [mainOpened.requestId, subagentOpened.requestId].sort(),
      );
      expect(settled.every((event) => event.status === 'cancelled')).toBe(true);
      expect(
        await until((event) => event.method === 'turn.aborted'),
      ).toBeTruthy();

      // The late "Allow Bash for this session" is refused before any grant…
      await expect(
        adapter.respondToRequest(
          threadId,
          subagentOpened.requestId,
          'acceptForSession',
        ),
      ).rejects.toThrow('Unknown Claude permission request');
      // …so the subagent's next Bash call still asks.
      const next = canUseTool(
        'Bash',
        { command: 'ls' },
        {
          signal,
          toolUseID: 'toolu-next',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const race = await Promise.race([
        next.then(() => ({ kind: 'auto-allowed' })),
        until((event) => event.method === 'request.opened').then(() => ({
          kind: 'asked',
        })),
      ]);
      expect(race).toEqual({ kind: 'asked' });
      await adapter.stopSession(threadId);
    });

    test('#3071: a request names its turn only when the turn itself is waiting on it', async () => {
      const threadId = 'thread-request-turn-identity';
      const { adapter, iterator, turn, canUseTool, opened } =
        await openedBashRequest(threadId, new AbortController().signal);
      // The main thread's request is the turn's own.
      expect(opened.turnId).toBe(turn.turnId);
      // A subagent's can outlive the turn, so it names none.
      void canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-sub',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const subagentOpened = (await iterator.next()).value;
      expect(subagentOpened).toMatchObject({ method: 'request.opened' });
      expect(subagentOpened.turnId).toBeUndefined();
      await adapter.stopSession(threadId);
    });

    test('#3071: requests raised while the interrupt is in flight are settled before turn.aborted, a subagent’s included', async () => {
      const threadId = 'thread-stop-gap';
      const controlled = createControlledMockQuery();
      let finishInterrupt!: () => void;
      controlled.interrupt.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishInterrupt = resolve;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const until = async (predicate: (event: any) => boolean) => {
        for (let seen = 0; seen < 30; seen++) {
          const event = (await iterator.next()).value;
          if (predicate(event)) return event;
        }
        throw new Error('expected event never arrived');
      };
      await adapter.startSession({ provider: 'claude', threadId });
      const turn = await adapter.sendTurn({ threadId, input: 'research it' });
      await until((event) => event.method === 'turn.started');
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const signal = new AbortController().signal;

      const interrupting = adapter.interruptTurn(threadId, turn.turnId);
      await vi.waitFor(() => expect(controlled.interrupt).toHaveBeenCalled());
      // The gap: the stop has been asked, its abort is not yet published.
      const subagentPermission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal,
          toolUseID: 'toolu-sub',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const subagentOpened = await until(
        (event) => event.method === 'request.opened',
      );
      const mainPermission = canUseTool(
        'Write',
        { file_path: 'a.ts' },
        { signal, toolUseID: 'toolu-main', suggestions: [] },
      );
      const mainOpened = await until(
        (event) => event.method === 'request.opened',
      );
      finishInterrupt();
      await expect(interrupting).resolves.toMatchObject({
        outcome: 'cancelled',
      });

      // Asserted, not awaited: a request left pending would otherwise show
      // up only as this test timing out.
      const settledNow = (permission: Promise<unknown>) =>
        Promise.race([
          permission.then(() => 'settled'),
          new Promise((resolve) => setTimeout(() => resolve('pending'), 50)),
        ]);
      expect(await settledNow(mainPermission)).toBe('settled');
      expect(await settledNow(subagentPermission)).toBe('settled');
      await expect(mainPermission).resolves.toMatchObject({ behavior: 'deny' });
      await expect(subagentPermission).resolves.toMatchObject({
        behavior: 'deny',
      });
      // Both are resolved BEFORE the abort, so nothing is open when every
      // transcript reader retires the turn's approvals on it.
      const afterGap = [
        (await iterator.next()).value,
        (await iterator.next()).value,
        (await iterator.next()).value,
      ];
      expect(afterGap.map((event) => event.method)).toEqual([
        'request.resolved',
        'request.resolved',
        'turn.aborted',
      ]);
      expect(
        afterGap
          .slice(0, 2)
          .map((event) => event.requestId)
          .sort(),
      ).toEqual([mainOpened.requestId, subagentOpened.requestId].sort());
      expect(afterGap[2]).toMatchObject({ turnId: turn.turnId });
      // The subagent's request named no turn; the adapter, not the abort,
      // is what closed it.
      expect(subagentOpened.turnId).toBeUndefined();
      await expect(
        adapter.respondToRequest(threadId, subagentOpened.requestId, 'accept'),
      ).rejects.toThrow('Unknown Claude permission request');
      await adapter.stopSession(threadId);
    });

    test('when a subagent task ends, its leftover requests are settled; the main thread’s are not', async () => {
      const threadId = 'thread-task-ended-approval';
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const until = async (predicate: (event: any) => boolean) => {
        for (let seen = 0; seen < 30; seen++) {
          const event = (await iterator.next()).value;
          if (predicate(event)) return event;
        }
        throw new Error('expected event never arrived');
      };
      await adapter.startSession({ provider: 'claude', threadId });
      await adapter.sendTurn({ threadId, input: 'research it' });
      await until((event) => event.method === 'turn.started');
      controlled.push({
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-bg',
        tool_use_id: 'toolu-bg',
        description: 'Deep research',
        uuid: 'u-1',
        session_id: 's-1',
      });
      await until((event) => event.method === 'tool.started');
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const signal = new AbortController().signal;
      const subagentPermission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal,
          toolUseID: 'toolu-sub',
          // Captured (claude-2.1.281-subagent-permission.jsonl): a
          // subagent's canUseTool agentID IS its task_id.
          agentID: 'task-bg',
          suggestions: [],
        },
      );
      const subagentOpened = await until(
        (event) => event.method === 'request.opened',
      );
      void canUseTool(
        'Write',
        { file_path: 'a.ts' },
        { signal, toolUseID: 'toolu-main', suggestions: [] },
      );
      const mainOpened = await until(
        (event) => event.method === 'request.opened',
      );

      // The subagent's task ends without its request ever being answered.
      controlled.push({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'task-bg',
        patch: { status: 'completed' },
        uuid: 'u-2',
        session_id: 's-1',
      });
      await expect(subagentPermission).resolves.toMatchObject({
        behavior: 'deny',
      });
      expect(
        await until((event) => event.method === 'request.resolved'),
      ).toMatchObject({
        requestId: subagentOpened.requestId,
        status: 'cancelled',
      });
      await expect(
        adapter.respondToRequest(
          threadId,
          subagentOpened.requestId,
          'acceptForSession',
        ),
      ).rejects.toThrow('Unknown Claude permission request');
      // The main thread's request is not a subagent's: still answerable.
      await adapter.respondToRequest(threadId, mainOpened.requestId, 'decline');
      await adapter.stopSession(threadId);
    });

    // #2348: a subagent's settle withdraws only the requests THAT subagent
    // raised (canUseTool's agentID is its task_id — captured in
    // claude-2.1.281-subagent-permission.jsonl). The old "no task is live"
    // sweep withdrew a sibling's request whenever the settle was processed
    // after the sibling's canUseTool but before its task_started.
    describe('#2348: a subagent settle withdraws only its own requests', () => {
      async function subagentHarness(threadId: string) {
        const controlled = createControlledMockQuery();
        mockQuery.mockReturnValue(controlled);
        const adapter = new ClaudeAdapter();
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        const until = async (predicate: (event: any) => boolean) => {
          for (let seen = 0; seen < 30; seen++) {
            const event = (await iterator.next()).value;
            if (predicate(event)) return event;
          }
          throw new Error('expected event never arrived');
        };
        await adapter.startSession({ provider: 'claude', threadId });
        const turn = await adapter.sendTurn({ threadId, input: 'research it' });
        await until((event) => event.method === 'turn.started');
        const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
        const askAs = (agentID: string, toolUseID: string) =>
          canUseTool(
            'Bash',
            { command: 'npm test' },
            {
              signal: new AbortController().signal,
              toolUseID,
              agentID,
              suggestions: [],
            },
          );
        return { controlled, adapter, until, askAs, turn };
      }

      test("A's settle, interleaved with B's canUseTool, withdraws A's request and leaves B's answerable", async () => {
        const threadId = 'thread-settle-lag';
        const { controlled, adapter, until, askAs } =
          await subagentHarness(threadId);
        controlled.push({
          type: 'system',
          subtype: 'task_started',
          task_id: 'task-a',
          tool_use_id: 'toolu-a',
          description: 'Subagent A',
          uuid: 'u-a1',
          session_id: 's-1',
        });
        await until((event) => event.method === 'tool.started');
        const aPermission = askAs('task-a', 'toolu-a-bash');
        const aOpened = await until(
          (event) => event.method === 'request.opened',
        );

        // B's permission arrives by direct callback, while B's own
        // `task_started` is still behind A's settle in the message stream.
        const bPermission = askAs('task-b', 'toolu-b-bash');
        const bOpened = await until(
          (event) => event.method === 'request.opened',
        );
        controlled.push({
          type: 'system',
          subtype: 'task_updated',
          task_id: 'task-a',
          patch: { status: 'completed' },
          uuid: 'u-a2',
          session_id: 's-1',
        });
        controlled.push({
          type: 'system',
          subtype: 'task_notification',
          task_id: 'task-a',
          tool_use_id: 'toolu-a',
          status: 'completed',
          summary: 'done',
          output_file: '/tmp/a.output',
          uuid: 'u-a3',
          session_id: 's-1',
        });

        // A's request: withdrawn with a plain denial, never an interrupt.
        const aResult = await aPermission;
        expect(aResult).toMatchObject({ behavior: 'deny' });
        expect(aResult).not.toHaveProperty('interrupt');
        expect(
          await until((event) => event.method === 'request.resolved'),
        ).toMatchObject({ requestId: aOpened.requestId, status: 'cancelled' });
        // Both of A's terminals have been processed…
        await until(
          (event) =>
            event.method === 'child-work.updated' &&
            event.delta.kind === 'settle' &&
            event.delta.result?.summary === 'done',
        );
        // …and B's request survived them: the user's answer reaches B.
        await adapter.respondToRequest(threadId, bOpened.requestId, 'accept');
        await expect(bPermission).resolves.toMatchObject({
          behavior: 'allow',
        });
        await adapter.stopSession(threadId);
      });

      test("the main turn completing withdraws no subagent's request", async () => {
        const threadId = 'thread-untracked-task';
        const { controlled, adapter, until, askAs } =
          await subagentHarness(threadId);
        controlled.push({
          type: 'system',
          subtype: 'task_started',
          task_id: 'task-ambient',
          tool_use_id: 'toolu-ambient',
          description: 'Housekeeping',
          skip_transcript: true,
          uuid: 'u-h1',
          session_id: 's-1',
        });
        const permission = askAs('task-ambient', 'toolu-ambient-bash');
        const opened = await until(
          (event) => event.method === 'request.opened',
        );
        controlled.push({
          type: 'result',
          is_error: false,
          result: 'done',
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
          uuid: 'main-result',
          session_id: 's-1',
        });
        await until((event) => event.method === 'turn.completed');

        await adapter.respondToRequest(threadId, opened.requestId, 'accept');
        await expect(permission).resolves.toMatchObject({ behavior: 'allow' });
        await adapter.stopSession(threadId);
      });

      test('an interrupt still cancels a subagent request with interrupt', async () => {
        const threadId = 'thread-interrupt-keeps-cancel';
        const { adapter, until, askAs, turn } = await subagentHarness(threadId);
        const permission = askAs('task-b', 'toolu-b-bash');
        await until((event) => event.method === 'request.opened');

        await adapter.interruptTurn(threadId, turn.turnId);

        await expect(permission).resolves.toMatchObject({
          behavior: 'deny',
          interrupt: true,
        });
        await adapter.stopSession(threadId);
      });
    });

    test('a main-thread request under a named Station agent carries no agentId', async () => {
      const threadId = 'thread-named-agent-approval';
      mockQuery.mockReturnValue(createControlledMockQuery());
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'claude',
        threadId,
        agent: { name: 'Plugin Author', prompt: 'You author plugins.' },
      } as never);
      await iterator.next();
      await iterator.next();
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      void canUseTool(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-main',
          suggestions: [],
        },
      );
      const opened = (await iterator.next()).value;
      expect(opened).toMatchObject({ method: 'request.opened' });
      // The SDK sets `agentID` only "if running within the context of a
      // sub-agent" (sdk.d.ts); the adapter never derives it from the Station
      // agent, so a named agent's own calls are never read as a subagent's.
      expect(opened.payload).not.toHaveProperty('agentId');
      await adapter.stopSession(threadId);
    });

    test('with no background task live, an interrupt settles a subagent’s request too', async () => {
      const threadId = 'thread-foreground-subagent-approval';
      mockQuery.mockReturnValue(createControlledMockQuery());
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({ provider: 'claude', threadId });
      await iterator.next();
      await iterator.next();
      const turn = await adapter.sendTurn({ threadId, input: 'delegate it' });
      await iterator.next();
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const permission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-fg-sub',
          agentID: 'agent-fg',
          suggestions: [],
        },
      );
      const opened = (await iterator.next()).value;
      await adapter.interruptTurn(threadId, turn.turnId);
      await expect(permission).resolves.toMatchObject({ behavior: 'deny' });
      expect((await iterator.next()).value).toMatchObject({
        method: 'request.resolved',
        requestId: opened.requestId,
        status: 'cancelled',
      });
      await adapter.stopSession(threadId);
    });

    test('an SDK abort of the gated call settles the open request', async () => {
      const threadId = 'thread-aborted-approval';
      const controller = new AbortController();
      const { adapter, iterator, canUseTool, permission, opened } =
        await openedBashRequest(threadId, controller.signal);

      controller.abort();
      // A bounded wait: a regression reads as "never settled", not as a
      // 30-second suite timeout.
      const settled = await Promise.race([
        permission,
        new Promise((resolve) =>
          setTimeout(() => resolve('NOT_SETTLED_AFTER_ABORT'), 1_000),
        ),
      ]);
      expect(settled).toMatchObject({ behavior: 'deny' });
      expect((await iterator.next()).value).toMatchObject({
        method: 'request.resolved',
        requestId: opened.requestId,
        status: 'cancelled',
      });
      await expectNoGrant(
        adapter,
        iterator,
        threadId,
        canUseTool,
        opened.requestId,
      );
      await adapter.stopSession(threadId);
    });
  });

  test('an interrupt rejection leaves the stopped-result drop armed (#921)', async () => {
    const controlled = createControlledMockQuery();
    controlled.interrupt.mockRejectedValueOnce(
      new Error('interrupt acknowledgement failed'),
    );
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-rejected-interrupt',
    });
    await iterator.next();
    await iterator.next();
    const turn = await adapter.sendTurn({
      threadId: 'thread-rejected-interrupt',
      input: 'work',
    });
    await iterator.next();

    await expect(
      adapter.interruptTurn('thread-rejected-interrupt', turn.turnId),
    ).rejects.toThrow('interrupt acknowledgement failed');
    controlled.push({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'interrupted despite rejected acknowledgement',
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 0 },
      uuid: 'result-rejected-interrupt',
      session_id: 'thread-rejected-interrupt',
    });

    expect((await iterator.next()).value).toMatchObject({
      method: 'token-usage.updated',
    });
    const NO_ERROR = Symbol('no-error');
    expect(
      await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise((resolve) => setTimeout(() => resolve(NO_ERROR), 50)),
      ]),
    ).toBe(NO_ERROR);
  });

  test('a rejected second Stop cannot disarm the first Stop result (#921)', async () => {
    const controlled = createControlledMockQuery();
    controlled.interrupt
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('already interrupted'));
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-double-stop',
    });
    await iterator.next();
    await iterator.next();
    const turn = await adapter.sendTurn({
      threadId: 'thread-double-stop',
      input: 'work',
    });
    await iterator.next();

    await expect(
      adapter.interruptTurn('thread-double-stop', turn.turnId),
    ).resolves.toMatchObject({ outcome: 'cancelled' });
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.aborted',
      turnId: turn.turnId,
    });
    await expect(
      adapter.interruptTurn('thread-double-stop', turn.turnId),
    ).rejects.toThrow('already interrupted');
    controlled.push({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'interrupted',
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 0 },
      uuid: 'result-double-stop',
      session_id: 'thread-double-stop',
    });

    expect((await iterator.next()).value).toMatchObject({
      method: 'token-usage.updated',
    });
    const NO_ERROR = Symbol('no-error');
    expect(
      await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise((resolve) => setTimeout(() => resolve(NO_ERROR), 50)),
      ]),
    ).toBe(NO_ERROR);
  });

  test('maps a session-level approvalMode to Claude permissionMode at session start (#727)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-approval',
      modelOptions: { approvalMode: 'auto' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({ permissionMode: 'acceptEdits' }),
    });
  });

  test('session.configured carries the resolved approvalMode alongside permissionMode (#727 review round 3, item 1)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-applied-mode',
      modelOptions: { approvalMode: 'auto' },
    });

    await iterator.next(); // session.started
    const configured = await iterator.next();
    expect(configured.value).toMatchObject({
      method: 'session.configured',
      metadata: { approvalMode: 'auto', permissionMode: 'acceptEdits' },
    });
  });

  test('an absent approvalMode omits permissionMode so Claude settings apply (station#1950)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-approval-default',
    });

    const options = mockQuery.mock.calls[0]?.[0]?.options as Record<
      string,
      unknown
    >;
    expect(options).not.toHaveProperty('permissionMode');
  });

  test.each(['probe', 'ordinary', 'mismatched server'] as const)(
    'records generated probe ids only for the matching delivery Agent (%s)',
    async (kind) => {
      const suffix = 'a'.repeat(32);
      let serverId = `probe${suffix}`;
      let slug = kind === 'ordinary' ? 'ordinary-agent' : `delivery-${suffix}`;
      if (kind === 'probe') {
        let createdServerId = '';
        // Exercise the actual id generator without creating a skill package.
        // Setup stays local, and the SDK stream below is mocked.
        const prepared = await deliveryScenarios[0].prepare({
          engine: 'codex',
          connectionId: 'probe-engine',
          cwd: '/tmp',
          model: 'probe-model',
          delivery: {},
          deferCleanup: () => {},
          setupApi: async (path, body) => {
            if (path === '/integrations' && body && typeof body === 'object') {
              const id = Reflect.get(body, 'id');
              if (typeof id !== 'string')
                throw new Error('Missing authored integration id');
              createdServerId = id;
              return { data: {} };
            }
            if (path === '/integrations')
              return {
                data: [
                  {
                    id: createdServerId,
                    tools: [{ toolName: 'ping' }, { toolName: 'blocked' }],
                  },
                ],
              };
            if (path === `/integrations/${createdServerId}/reconnect`)
              return { data: { probe: { ok: true } } };
            if (
              [
                `/integrations/${createdServerId}/tools/apply`,
                `/integrations/${createdServerId}/enabled`,
                '/agents',
              ].includes(path)
            )
              return { data: {} };
            throw new Error(`Unexpected preparation route: ${path}`);
          },
        });
        if (!prepared.state)
          throw new Error('Probe preparation did not produce its ids');
        serverId = prepared.state.serverId;
        slug = prepared.state.skillId;
      }
      mockQuery.mockReturnValue(
        createMockQuery([
          {
            type: 'system',
            subtype: 'init',
            session_id: 'claude-session',
            cwd: '/tmp',
            model: 'claude-sonnet-4-6',
            permissionMode: 'auto',
            uuid: 'probe-init',
            tools: [`mcp__${serverId}__ping`, 'mcp__private__secret'],
          },
        ]),
      );
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'claude',
        threadId: `probe-inventory-${kind}`,
        agent: {
          slug,
          toolServers: [
            {
              id: kind === 'mismatched server' ? 'another-server' : serverId,
              command: 'node',
              args: ['fixture.mjs'],
            },
          ],
        },
      });
      await iterator.next();
      await iterator.next();
      const init = (await iterator.next()).value;
      if (kind === 'probe')
        expect(init?.metadata?.engineToolNames).toEqual([
          `mcp__${serverId}__ping`,
        ]);
      else expect(init?.metadata).not.toHaveProperty('engineToolNames');
      expect(JSON.stringify(init)).not.toContain('mcp__private__secret');
    },
  );

  test('init permissionMode auto is reported as the applied approval mode (station#1950)', async () => {
    mockQuery.mockReturnValue(
      createMockQuery([
        {
          type: 'system',
          subtype: 'init',
          session_id: 'claude-session',
          cwd: '/tmp',
          model: 'claude-sonnet-4-6',
          permissionMode: 'auto',
          uuid: 'init-auto',
        },
      ]),
    );
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-inherit-auto',
    });

    await iterator.next(); // session.started
    await iterator.next(); // session.configured (spawn, no claimed mode)
    const initConfigured = await iterator.next();
    expect(initConfigured.value).toMatchObject({
      method: 'session.configured',
      metadata: { permissionMode: 'auto', approvalMode: 'auto' },
    });
  });

  test('a raw permissionMode: "plan" escape hatch still wins over approvalMode (#727)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-plan',
      confinement: 'host',
      modelOptions: { approvalMode: 'never', permissionMode: 'plan' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({ permissionMode: 'plan' }),
    });
  });

  test('starting a session in never grants allowDangerouslySkipPermissions at spawn (#727 review item 1a)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-never-start',
      // #2494: an operator (`host`) start; absent is `workspace`.
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
      }),
    });
  });

  test('a session NOT started in never omits allowDangerouslySkipPermissions (#727 review item 1a)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-never-not-start',
      modelOptions: { approvalMode: 'ask' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'default',
        allowDangerouslySkipPermissions: undefined,
      }),
    });
  });

  test.each([
    ['a confined session applied at auto', 'auto', 'workspace', 'acceptEdits'],
    ['a host session at never', 'never', 'host', 'bypassPermissions'],
  ] as const)(
    '#2493: session.configured and turn.started report %s with its confinement',
    async (_label, approvalMode, confinement, permissionMode) => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = `thread-confinement-${confinement}`;

      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelOptions: { approvalMode },
        confinement,
      });
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value).toMatchObject({
        method: 'session.configured',
        metadata: {
          permissionMode,
          allowDangerouslySkipPermissions: approvalMode === 'never',
          approvalMode,
          confinement,
        },
      });

      await adapter.sendTurn({
        threadId,
        input: 'go',
        modelOptions: { approvalMode },
        confinement,
      });
      let turnStarted: IteratorResult<any> | undefined;
      for (let seen = 0; seen < 10; seen += 1) {
        const next = await iterator.next();
        if (next.value?.method === 'turn.started') {
          turnStarted = next;
          break;
        }
      }
      expect(turnStarted?.value?.metadata).toMatchObject({
        approvalMode,
        confinement,
      });
    },
  );

  test('a later turn without approvalMode does not reset Claude to default (station#1950)', async () => {
    const mockedQuery = createMockQuery([]);
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-keep-engine-default',
      modelOptions: { approvalMode: 'auto' },
    });
    await adapter.sendTurn({
      threadId: 'thread-keep-engine-default',
      input: 'follow-up',
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();
  });

  test('a per-turn approvalMode downgrade (auto -> ask) calls setPermissionMode and reaches Claude from the next turn (#727)', async () => {
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-turn-override',
      modelOptions: { approvalMode: 'auto' },
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();

    // Same mode as session start — no redundant SDK call.
    await adapter.sendTurn({
      threadId: 'thread-turn-override',
      input: 'first turn',
      modelOptions: { approvalMode: 'auto' },
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();
    await completeClaudeTurn(mockedQuery, 'thread-turn-override');

    // A changed override calls the live SDK control to apply it starting
    // with this turn, without restarting the session.
    await adapter.sendTurn({
      threadId: 'thread-turn-override',
      input: 'second turn',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledTimes(1);
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledWith('default');
    await completeClaudeTurn(mockedQuery, 'thread-turn-override');

    // Same mode again — idempotent, no second call.
    await adapter.sendTurn({
      threadId: 'thread-turn-override',
      input: 'third turn',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledTimes(1);
  });

  test('mid-session escalation to never WITHOUT the spawn-time flag is rejected: no setPermissionMode call, a runtime.warning is published, and the turn still proceeds (#727 review item 1b, CRITICAL)', async () => {
    const mockedQuery = createMockQuery([]);
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-escalate-rejected',
      modelOptions: { approvalMode: 'ask' },
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured

    await adapter.sendTurn({
      threadId: 'thread-escalate-rejected',
      input: 'try to go full access mid-session',
      modelOptions: { approvalMode: 'never' },
      recoveryCorrelationId: 'recovery-correlation-claude',
    });

    // The SDK call that would actually switch to bypassPermissions must
    // never happen — the process was not spawned with
    // allowDangerouslySkipPermissions, and the SDK forbids granting that
    // mid-session.
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();

    const warning = await iterator.next();
    expect(warning.value).toMatchObject({
      method: 'runtime.warning',
      severity: 'warning',
      code: 'approval-escalation-requires-restart',
      details: {
        requestedApprovalMode: 'never',
        revertToApprovalMode: 'ask',
      },
    });

    // The turn still proceeds (it is not blocked outright) — but its
    // durable record reflects the mode that ACTUALLY applied, not the
    // rejected request, and flags the rejection explicitly.
    const turnStarted = await iterator.next();
    expect(turnStarted.value).toMatchObject({
      method: 'turn.started',
      metadata: {
        permissionMode: 'default',
        approvalMode: 'ask',
        approvalEscalationRejected: true,
        recoveryCorrelationId: 'recovery-correlation-claude',
      },
    });
  });

  test('a host start below full access takes the bypass grant at spawn, so a later full-access turn applies with no restart', async () => {
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = 'thread-host-ask-escalate';
    // Whoever runs the suite: the engine's root guard is out of play.
    vi.stubEnv('IS_SANDBOX', '1');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    await adapter.startSession({
      provider: 'claude',
      threadId,
      // An operator start: its caller proved it may grant full access.
      confinement: 'host',
      modelOptions: { approvalMode: 'ask' },
    });
    // Granted, but not used: the engine starts at Ask.
    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'default',
        allowDangerouslySkipPermissions: true,
      }),
    });
    await iterator.next(); // session.started
    expect((await iterator.next()).value).toMatchObject({
      method: 'session.configured',
      metadata: { approvalMode: 'ask', allowDangerouslySkipPermissions: true },
    });

    await adapter.sendTurn({
      threadId,
      input: 'switch to full access mid-chat',
      modelOptions: { approvalMode: 'never' },
      confinement: 'host',
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledWith(
      'bypassPermissions',
    );
    const turnStarted = await iterator.next();
    expect(turnStarted.value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalMode: 'never' },
    });
    expect(turnStarted.value.metadata).not.toHaveProperty(
      'approvalEscalationRejected',
      true,
    );
  });

  test('a host plan start is not granted bypass, which the engine would read as permission to skip prompts in plan mode', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    vi.stubEnv('IS_SANDBOX', '1');
    try {
      const adapter = new ClaudeAdapter();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-host-plan',
        confinement: 'host',
        modelOptions: { permissionMode: 'plan' },
      });
      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          permissionMode: 'plan',
          allowDangerouslySkipPermissions: undefined,
        }),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('a host start with no mode from Station is not granted bypass: the engine settings decide alone', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-host-no-mode',
      confinement: 'host',
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        allowDangerouslySkipPermissions: undefined,
      }),
    });
  });

  test('full access on a session spawned without the bypass grant asks for an engine relaunch; a granted one does not', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    vi.stubEnv('IS_SANDBOX', '1');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-no-grant',
      confinement: 'host',
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-granted',
      confinement: 'host',
      modelOptions: { approvalMode: 'ask' },
    });

    expect(
      adapter.turnNeedsEngineRelaunch('thread-no-grant', {
        approvalMode: 'never',
      }),
    ).toBe(true);
    // Only full access needs the spawn-time grant.
    expect(
      adapter.turnNeedsEngineRelaunch('thread-no-grant', {
        approvalMode: 'auto',
      }),
    ).toBe(false);
    expect(
      adapter.turnNeedsEngineRelaunch('thread-granted', {
        approvalMode: 'never',
      }),
    ).toBe(false);
    expect(
      adapter.turnNeedsEngineRelaunch('thread-unknown', {
        approvalMode: 'never',
      }),
    ).toBe(false);
  });

  test('no relaunch is asked for as root outside a sandbox, where a fresh start with the grant would fail', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-root-no-grant',
      confinement: 'host',
    });
    const realGetuid = process.getuid;
    process.getuid = () => 0;
    vi.stubEnv('IS_SANDBOX', undefined);
    vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', undefined);
    try {
      expect(
        adapter.turnNeedsEngineRelaunch('thread-root-no-grant', {
          approvalMode: 'never',
        }),
      ).toBe(false);
    } finally {
      process.getuid = realGetuid;
      vi.unstubAllEnvs();
    }
  });

  test('a host start below full access is not granted bypass as root outside a sandbox, where the engine would refuse it', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    // Defined where the platform has none (Windows), so the guard sees root.
    const realGetuid = process.getuid;
    process.getuid = () => 0;
    vi.stubEnv('IS_SANDBOX', undefined);
    vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', undefined);
    try {
      const adapter = new ClaudeAdapter();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-host-root',
        confinement: 'host',
        modelOptions: { approvalMode: 'ask' },
      });
      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          permissionMode: 'default',
          allowDangerouslySkipPermissions: undefined,
        }),
      });
    } finally {
      process.getuid = realGetuid;
      vi.unstubAllEnvs();
    }
  });

  test('a workspace start below full access is not granted bypass at spawn', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-workspace-ask',
      confinement: 'workspace',
      modelOptions: { approvalMode: 'ask' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'default',
        allowDangerouslySkipPermissions: undefined,
      }),
    });
  });

  test('#2436: the server re-applies a refused full access on every turn; the warning is sent once, the refusal is reported on each turn, and a different posture re-arms it', async () => {
    // Controlled, so each turn can end before the next is sent: a send while
    // a turn is still owed is refused (#2415/#2324).
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-refused-repeat',
      modelOptions: { approvalMode: 'ask' },
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured
    const THREAD = 'thread-refused-repeat';
    const turn = (approvalMode: string) =>
      adapter.sendTurn({
        threadId: 'thread-refused-repeat',
        input: 'go',
        modelOptions: { approvalMode },
      });

    await turn('never');
    expect((await iterator.next()).value).toMatchObject({
      method: 'runtime.warning',
      code: 'approval-escalation-requires-restart',
    });
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalEscalationRejected: true },
    });
    await completeClaudeTurn(mockedQuery, THREAD, iterator);

    // The next turn, same recorded posture: no second warning, and the turn
    // still says it was refused.
    await turn('never');
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalMode: 'ask', approvalEscalationRejected: true },
    });
    await completeClaudeTurn(mockedQuery, THREAD, iterator);

    // A different posture applies, then full access is decided again: that
    // is a new refusal, and it is warned about.
    await turn('auto');
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalMode: 'auto' },
    });
    await completeClaudeTurn(mockedQuery, THREAD, iterator);
    await turn('never');
    expect((await iterator.next()).value).toMatchObject({
      method: 'runtime.warning',
      code: 'approval-escalation-requires-restart',
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalledWith(
      'bypassPermissions',
    );
  });

  test('an escalation to never WITH the spawn-time flag already granted still applies via setPermissionMode (#727 review item 1b)', async () => {
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();

    // Started in 'never' — allowDangerouslySkipPermissions was granted once
    // at spawn and stays valid for the life of the process even after a
    // mid-session downgrade.
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-escalate-allowed',
      // #2494: an operator (`host`) start; absent is `workspace`.
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });

    await adapter.sendTurn({
      threadId: 'thread-escalate-allowed',
      input: 'downgrade',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenLastCalledWith('default');
    await completeClaudeTurn(mockedQuery, 'thread-escalate-allowed');

    await adapter.sendTurn({
      threadId: 'thread-escalate-allowed',
      input: 'escalate back to full access',
      modelOptions: { approvalMode: 'never' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenLastCalledWith(
      'bypassPermissions',
    );
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledTimes(2);
  });

  describe('#895 wave A: skills materialization channel delivery', () => {
    let scratch: string;

    function writeSkillSource(
      id: string,
      files: Record<string, string>,
    ): string {
      const dir = join(scratch, 'source', id);
      mkdirSync(dir, { recursive: true });
      for (const [relativePath, fileContent] of Object.entries(files)) {
        const filePath = join(dir, relativePath);
        mkdirSync(join(filePath, '..'), { recursive: true });
        writeFileSync(filePath, fileContent);
      }
      return dir;
    }

    beforeEach(() => {
      scratch = join(
        tmpdir(),
        `station-claude-adapter-skills-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(scratch, { recursive: true });
    });

    afterEach(() => {
      rmSync(scratch, { recursive: true, force: true });
    });

    test("input.agent.skills materializes exactly the agent's skills and ignores getProvideSkills", async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeSkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const getProvideSkills = vi.fn();
      const adapter = new ClaudeAdapter({
        getProvideSkills,
        resolveSkillDir: async () => {
          throw new Error('must not be called: agent.skills wins');
        },
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-agent-skills',
        cwd: scratch,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });

      expect(getProvideSkills).not.toHaveBeenCalled();
      expect(
        existsSync(join(scratch, '.claude', 'skills', 'writing', 'SKILL.md')),
      ).toBe(true);
    });

    test('an authored empty input.agent.skills materializes nothing even when the connection opts skills in', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const resolveSkillDir = vi.fn();
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir,
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-agent-empty-skills',
        cwd: scratch,
        agent: { slug: 'my-agent', skills: [] },
      });

      expect(resolveSkillDir).not.toHaveBeenCalled();
      expect(existsSync(join(scratch, '.claude', 'skills'))).toBe(false);
    });

    test("an absent input.agent falls back to the connection's getProvideSkills", async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeSkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async (id) => (id === 'writing' ? writingDir : null),
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-connection-default-skills',
        cwd: scratch,
      });

      expect(
        existsSync(join(scratch, '.claude', 'skills', 'writing', 'SKILL.md')),
      ).toBe(true);
    });

    test('session.configured carries a capabilityDelivery receipt with materialized and skipped skills (one unknown id \u2192 not-found)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeSkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing', 'missing-skill'],
        resolveSkillDir: async (id) => (id === 'writing' ? writingDir : null),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-connection-default-skills-receipt',
        cwd: scratch,
      });

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery).toEqual({
        skills: {
          source: 'connection-default',
          requested: ['writing', 'missing-skill'],
          delivered: ['writing'],
          undelivered: [
            {
              capability: 'skills',
              id: 'missing-skill',
              reason: 'not-found',
            },
          ],
        },
      });
    });

    test('#895 review MEDIUM: authored agent.skills with no session cwd receipts every requested id as materialization-skipped/no-session-cwd, and the session still starts', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const session = await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-agent-skills-no-cwd',
        // No cwd: materialization cannot begin, but the requested ids must
        // still be receipted, not silently dropped.
        agent: {
          slug: 'my-agent',
          skills: [
            { id: 'writing', dir: '/skills/writing' },
            { id: 'reviewing', dir: '/skills/reviewing' },
          ],
        },
      });

      expect(session.status).toBe('connecting');
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery).toEqual({
        skills: {
          source: 'agent',
          requested: ['writing', 'reviewing'],
          delivered: [],
          undelivered: [
            {
              capability: 'skills',
              id: 'writing',
              reason: 'materialization-skipped',
              detail: 'no-session-cwd',
            },
            {
              capability: 'skills',
              id: 'reviewing',
              reason: 'materialization-skipped',
              detail: 'no-session-cwd',
            },
          ],
        },
      });
    });

    test('receipts a global-config-target skip as global-config-target-refused in session.configured metadata', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      // `scratch` itself stands in for the user's global Claude config home
      // — a dirless/home-defaulted session cwd is the live hazard the guard
      // exists for (agent-engine-unification.md §6.1).
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async () => {
          throw new Error('must not be called: refused before resolution');
        },
      });
      // Point CLAUDE_CONFIG_DIR at `scratch` itself so the adapter's own
      // `defaultClaudeGlobalConfigDirs()` call site resolves the global
      // config dir to exactly the session cwd.
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = scratch;
      try {
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-global-config-refused',
          cwd: scratch,
        });

        await iterator.next(); // session.started
        const configured = await iterator.next();
        expect(configured.value.metadata.capabilityDelivery).toEqual({
          skills: {
            source: 'connection-default',
            requested: ['writing'],
            delivered: [],
            undelivered: [
              {
                capability: 'skills',
                id: 'writing',
                reason: 'global-config-target-refused',
              },
            ],
          },
        });
        expect(existsSync(join(scratch, '.claude', 'skills'))).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });

    test('counts global-config-target-refused on the undelivered counter', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async () => {
          throw new Error('must not be called: refused before resolution');
        },
      });
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = scratch;
      try {
        const addSpy = vi.spyOn(agentCapabilityUndelivered, 'add');
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-global-config-refused-counter',
          cwd: scratch,
        });
        expect(addSpy).toHaveBeenCalledWith(1, {
          provider: 'claude',
          capability: 'skills',
          reason: 'global-config-target-refused',
        });
        addSpy.mockRestore();
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });
  });

  describe('station#1174: cwd-less skills overlay', () => {
    let stationHome: string;
    let previousStationHome: string | undefined;

    function writeOverlaySkillSource(
      id: string,
      files: Record<string, string>,
    ): string {
      const dir = join(stationHome, 'source', id);
      mkdirSync(dir, { recursive: true });
      for (const [relativePath, fileContent] of Object.entries(files)) {
        const filePath = join(dir, relativePath);
        mkdirSync(join(filePath, '..'), { recursive: true });
        writeFileSync(filePath, fileContent);
      }
      return dir;
    }

    beforeEach(() => {
      stationHome = join(
        tmpdir(),
        `station-claude-adapter-overlay-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(stationHome, { recursive: true });
      previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = stationHome;
    });

    afterEach(() => {
      if (previousStationHome === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previousStationHome;
      rmSync(stationHome, { recursive: true, force: true });
    });

    test('a cwd-less session (cwdDefaulted) materializes an authored skill into the Station-owned overlay -- delivered, not refused', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeOverlaySkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const homeDefaultedCwd = join(stationHome, 'fake-home-cwd');

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-cwdless-overlay',
        cwd: homeDefaultedCwd,
        cwdDefaulted: true,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });

      const overlayDir = join(
        stationHome,
        'claude-skill-overlays',
        'thread-cwdless-overlay',
      );
      expect(
        existsSync(
          join(overlayDir, '.claude', 'skills', 'writing', 'SKILL.md'),
        ),
      ).toBe(true);
      // Never materialized into the real (home-defaulted) cwd -- the
      // section 6.1 workspace-overlay channel would have refused that.
      expect(
        existsSync(join(homeDefaultedCwd, '.claude', 'skills', 'writing')),
      ).toBe(false);

      const lastCall = mockQuery.mock.calls.at(-1)?.[0];
      expect(lastCall.options.cwd).toBe(homeDefaultedCwd);
      expect(lastCall.options.additionalDirectories).toEqual([overlayDir]);

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery).toEqual({
        skills: {
          source: 'agent',
          requested: ['writing'],
          delivered: ['writing'],
          undelivered: [],
        },
      });
    });

    test('a session WITH a real cwd (cwdDefaulted absent) is unaffected -- no additionalDirectories, skills still land under <cwd>/.claude/skills', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const projectCwd = join(stationHome, 'project');
      mkdirSync(projectCwd, { recursive: true });
      const writingDir = writeOverlaySkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-real-cwd-unaffected',
        cwd: projectCwd,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });

      expect(
        existsSync(
          join(projectCwd, '.claude', 'skills', 'writing', 'SKILL.md'),
        ),
      ).toBe(true);
      expect(existsSync(join(stationHome, 'claude-skill-overlays'))).toBe(
        false,
      );
      const lastCall = mockQuery.mock.calls.at(-1)?.[0];
      expect(lastCall.options.additionalDirectories).toBeUndefined();
    });

    test('stopSession cleans up and fully removes the Station-owned overlay directory', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeOverlaySkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-overlay-stop',
        cwd: join(stationHome, 'fake-home-cwd-stop'),
        cwdDefaulted: true,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });
      const overlayDir = join(
        stationHome,
        'claude-skill-overlays',
        'thread-overlay-stop',
      );
      expect(existsSync(overlayDir)).toBe(true);

      await adapter.stopSession('thread-overlay-stop');

      expect(existsSync(overlayDir)).toBe(false);
    });

    test('isGlobalConfigTarget guard is untouched: a non-overlay session with cwd pointed at the global config dir is still refused', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async () => {
          throw new Error('must not be called: refused before resolution');
        },
      });
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = stationHome;
      try {
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-guard-unchanged',
          cwd: stationHome,
        });
        await iterator.next(); // session.started
        const configured = await iterator.next();
        expect(
          configured.value.metadata.capabilityDelivery.skills.undelivered,
        ).toEqual([
          {
            capability: 'skills',
            id: 'writing',
            reason: 'global-config-target-refused',
          },
        ]);
        expect(existsSync(join(stationHome, '.claude', 'skills'))).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });
  });

  describe('#895 wave B: agent-authored system prompt', () => {
    const makeTempDir = trackTempDirs();
    test("startSession passes systemPrompt { type: 'preset', preset: 'claude_code', append } to query() when input.agent.systemPrompt is set, and merges a systemPrompt delivery report into session.configured", async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-system-prompt',
        agent: {
          slug: 'my-agent',
          systemPrompt: 'You are a specialized writing assistant.',
        },
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          systemPrompt: {
            type: 'preset',
            preset: 'claude_code',
            append: 'You are a specialized writing assistant.',
          },
        }),
      });

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery.systemPrompt).toEqual(
        {
          source: 'agent',
          requested: ['agent-prompt'],
          delivered: ['agent-prompt'],
          undelivered: [],
        },
      );
    });

    test('startSession leaves options.systemPrompt entirely unset when no agent prompt is resolved (byte-identical SDK options)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-system-prompt',
      });

      const queryArgs = mockQuery.mock.calls[0][0] as { options: unknown };
      expect(
        'systemPrompt' in (queryArgs.options as Record<string, unknown>),
      ).toBe(false);
    });

    test('startSession keeps the promptless SDK options shape apart from the required engine-spawn TMPDIR', async () => {
      // A Claude config home with no settings.json, so the developer's own
      // settings cannot change the AGENTS.md setting below.
      vi.stubEnv(
        'CLAUDE_CONFIG_DIR',
        makeTempDir('station-claude-options-shape-'),
      );
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      mockQuery.mockReturnValue(createMockQuery([]));
      // A pinned bundled version, so the SDK in node_modules cannot change
      // whether the thinking-display flag below is passed.
      const adapter = new ClaudeAdapter({
        readBundledVersion: () => '2.1.224',
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-system-prompt-baseline',
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: Record<string, unknown>;
      };
      expect(queryArgs.options).toEqual({
        cwd: undefined,
        // The artifacts setting is off by default, which disallows the tool.
        disallowedTools: ['Artifact'],
        model: undefined,
        resume: undefined,
        // A supplied title skips the engine's own session-naming request.
        title: 'Station conversation thread-no-system-prompt-baseline',
        includePartialMessages: true,
        includeHookEvents: true,
        // station#1877: asks the SDK to summarise what a subagent is doing.
        // task_progress.summary is documented as carrying the model-generated
        // status only when this is on, so without it a background subagent
        // reports its description once and then goes silent.
        agentProgressSummaries: true,
        // station#1877: declares that Station renders a per-task stop control
        // wired to `stop_task`. Fail-closed both ways, so it ships with that
        // control and never without it.
        perTaskStopAffordance: true,
        persistSession: false,
        env: scrubBootInternalSecrets({
          ...process.env,
          CLAUDE_CODE_ARTIFACT: '0',
          TMPDIR: engineSpawnTmpDirPath(),
        }),
        // #2932: Station owns the engine spawn to read permission asks.
        spawnClaudeCodeProcess: expect.any(Function),
        canUseTool: expect.any(Function),
        allowDangerouslySkipPermissions: undefined,
        thinking: undefined,
        extraArgs: { 'thinking-display': 'summarized' },
        effort: undefined,
        // AGENTS.md beside CLAUDE.md (claude-instruction-files.ts).
        settings: {
          pluginConfigs: {
            'agents-md@builtin': {
              options: { instructionFiles: 'claude-md-and-agents-md' },
            },
          },
        },
        // #4828: every session marks the conversation on a native web read;
        // with no Agent there is no PreToolUse policy.
        hooks: {
          Stop: [{ hooks: [expect.any(Function)] }],
          PostToolUse: [{ hooks: [expect.any(Function)] }],
          PostToolUseFailure: [{ hooks: [expect.any(Function)] }],
          UserPromptSubmit: [{ hooks: [expect.any(Function)] }],
        },
      });
    });

    test('a new session names itself so the engine skips its title request; a resume keeps its recorded title', async () => {
      // The engine asks the model to title a session from its first prompt
      // unless `title` is supplied. Station names conversations itself, so a
      // new session always supplies one. The SDK documents the option as having
      // no effect on a resumed session's persisted title, so none is sent.
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({ provider: 'claude', threadId: 'titled' });
      const fresh = mockQuery.mock.calls.at(-1)?.[0].options as Record<
        string,
        unknown
      >;
      expect(fresh.resume).toBeUndefined();
      expect(fresh.title).toBe('Station conversation titled');
      await adapter.stopSession('titled');

      await adapter.startSession({
        provider: 'claude',
        threadId: 'titled',
        resumeCursor: 'native-titled',
      });
      const resumed = mockQuery.mock.calls.at(-1)?.[0].options as Record<
        string,
        unknown
      >;
      expect(resumed.resume).toBe('native-titled');
      expect('title' in resumed).toBe(false);
      await adapter.stopAll();
    });
  });

  describe('#1157: agent-authored MCP tool servers (Claude Agent SDK mcpServers channel)', () => {
    test('awaits OAuth preparation and delivers only the Station proxy route', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        resolveMcpOAuth: async () =>
          new Map([
            [
              'workspace',
              'http://127.0.0.1:43143/mcp/oauth-proxy/workspace/oauth-delivery?token=scoped-proxy-credential',
            ],
          ]),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'oauth-delivery',
        agent: {
          slug: 'oauth-agent',
          toolServers: [
            {
              id: 'workspace',
              transport: 'streamable-http',
              endpoint: 'https://oauth.example/mcp',
            },
          ],
        },
      });
      const { options } = mockQuery.mock.calls[0][0];
      expect(options.mcpServers.workspace).toEqual({
        type: 'http',
        url: 'http://127.0.0.1:43143/mcp/oauth-proxy/workspace/oauth-delivery?token=scoped-proxy-credential',
      });
      expect(JSON.stringify(options.env)).not.toContain(
        'scoped-proxy-credential',
      );
      expect(JSON.stringify(options.env)).not.toContain('STATION_MCP_OAUTH_');
      await adapter.stopAll();
    });

    test('needs-sign-in prevents the Claude SDK from starting', async () => {
      const adapter = new ClaudeAdapter({
        resolveMcpOAuth: async () => {
          throw new Error('Integration workspace needs sign-in');
        },
      });
      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'oauth-refusal',
          agent: {
            slug: 'oauth-agent',
            toolServers: [
              {
                id: 'workspace',
                transport: 'streamable-http',
                endpoint: 'https://oauth.example/mcp',
              },
            ],
          },
        }),
      ).rejects.toThrow('needs sign-in');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test.each([
      [undefined, 'from-the-harness'],
      ['on-demand', 'true'],
      ['always', 'false'],
    ] as const)(
      'mcpLoading %s leaves ENABLE_TOOL_SEARCH at %s (unset keeps the harness value)',
      async (loading, expected) => {
        vi.stubEnv('ENABLE_TOOL_SEARCH', 'from-the-harness');
        try {
          mockQuery.mockReturnValue(createMockQuery([]));
          const adapter = new ClaudeAdapter();
          await adapter.startSession({
            provider: 'claude',
            threadId: `tool-search-${loading ?? 'harness'}`,
            agent: {
              slug: 'my-agent',
              ...(loading ? { toolServerLoading: loading } : {}),
            },
          });
          const { options } = mockQuery.mock.calls[0][0];
          expect(options.env.ENABLE_TOOL_SEARCH).toBe(expected);
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );

    test('adds selected tools without suppressing harness discovery and denies an unselected or newly published MCP call', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'tool-picker',
        agent: {
          slug: 'my-agent',
          toolServerMode: 'add',
          toolServerLoading: 'on-demand',
          toolServers: [
            {
              id: 'weather',
              transport: 'stdio',
              command: process.execPath,
              allowedTools: ['read'],
              toolNames: ['read', 'write'],
            },
          ],
        },
      });
      const { options } = mockQuery.mock.calls[0][0];
      expect(options.strictMcpConfig).toBe(false);
      expect(options.env.ENABLE_TOOL_SEARCH).toBe('true');
      expect(options.disallowedTools).toEqual([
        'mcp__weather__write',
        'Artifact',
      ]);
      const hook = options.hooks.PreToolUse[0].hooks[0];
      for (const name of ['write', 'new_tool']) {
        const refused = await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: `mcp__weather__${name}`,
            tool_input: {},
            tool_use_id: name,
          },
          '',
          {},
        );
        expect(refused.hookSpecificOutput.permissionDecision).toBe('deny');
      }
      expect(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__weather__read',
            tool_input: {},
            tool_use_id: 'read',
          },
          '',
          {},
        ),
      ).toEqual({});
      expect(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__existing__read',
            tool_input: {},
            tool_use_id: 'existing',
          },
          '',
          {},
        ),
      ).toEqual({});
    });

    test('Project MCP defaults preserve inherited harness discovery when the Agent declares no tool servers', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const resolve = createSessionAgentResolver({
        loadAgentSpec: async () => ({
          name: 'Reader',
          prompt: 'Reader prompt',
        }),
        resolveProjectToolServers: async () => ['weather'],
        resolveToolServer: async () => ({
          id: 'weather',
          kind: 'mcp',
          transport: 'stdio',
          command: process.execPath,
          disabledTools: ['write'],
          probe: {
            ok: true,
            checkedAt: '2026-10-03T00:00:00Z',
            toolNames: ['read', 'write'],
            toolCount: 2,
          },
        }),
        resolveSkillDir: async () => null,
      });
      await adapter.startSession(
        await resolve({
          provider: 'claude',
          threadId: 'project-tools',
          metadata: { agentSlug: 'reader', projectSlug: 'demo' },
        }),
      );
      const { options } = mockQuery.mock.calls[0][0];
      expect(options.strictMcpConfig).toBe(false);
      expect(options.mcpServers.weather.command).toBe(process.execPath);
      expect(options.disallowedTools).toEqual([
        'mcp__weather__write',
        'Artifact',
      ]);
      const hook = options.hooks.PreToolUse[0].hooks[0];
      expect(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__existing__read',
            tool_input: {},
            tool_use_id: 'existing',
          },
          '',
          {},
        ),
      ).toEqual({});
    });

    test('startSession maps input.agent.toolServers into Options.mcpServers/strictMcpConfig, with a matching capabilityDelivery.toolServers receipt', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-tool-servers',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'weather',
              transport: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          ],
        },
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          mcpServers: {
            weather: {
              type: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          },
          strictMcpConfig: true,
        }),
      });

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery.toolServers).toEqual({
        source: 'agent',
        requested: ['weather'],
        delivered: ['weather'],
        undelivered: [],
      });
    });

    test('leaves Options.mcpServers/strictMcpConfig entirely unset when the agent has no authored toolServers (byte-identical to before #1157)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-tool-servers',
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: Record<string, unknown>;
      };
      expect('mcpServers' in queryArgs.options).toBe(false);
      expect('strictMcpConfig' in queryArgs.options).toBe(false);
    });

    test('an authored empty input.agent.toolServers disables every tool server (mcpServers: {}, strictMcpConfig: true — an authored empty array is the agent explicitly opting out)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-empty-tool-servers',
        agent: { slug: 'my-agent', toolServers: [] },
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          mcpServers: {},
          strictMcpConfig: true,
        }),
      });
    });

    test('#2377 slice D: the stdio fallback for the built-in station-control server gets no internal API token, and a third-party server no env', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-station-control-token',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'station-control',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            },
            {
              id: 'third-party',
              transport: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          ],
        },
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: { mcpServers: Record<string, Record<string, unknown>> };
      };
      expect(queryArgs.options.mcpServers['station-control']).toEqual({
        type: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        // The home's compile cache rides only the built-in child; no child
        // receives the internal token.
        env: {
          NODE_COMPILE_CACHE: resolve(
            resolveHomeDir(),
            'cache',
            'node-compile',
          ),
        },
      });
      expect(queryArgs.options.mcpServers['third-party']).toEqual({
        type: 'stdio',
        command: process.execPath,
        args: ['--version'],
      });
      expect('env' in queryArgs.options.mcpServers['third-party']).toBe(false);

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(
        configured.value.metadata.capabilityDelivery.toolServers.delivered,
      ).toEqual(['station-control', 'third-party']);
    });

    const stationControlToolServers = [
      {
        id: 'station-control',
        transport: 'stdio' as const,
        command: 'node',
        args: [builtinStationControlServerPath()],
      },
      {
        id: 'third-party',
        transport: 'stdio' as const,
        command: process.execPath,
        args: ['--version'],
      },
    ];

    test('a coordinator-added server uses the designation-scoped factory at Session start', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const derived = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
      const independent = vi.fn();
      const adapter = new ClaudeAdapter({
        createInProcessCoordinatorStationControl: derived,
        createInProcessStationControl: independent,
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'coordinator-start',
        agent: {
          slug: 'writer',
          toolServers: [
            {
              ...stationControlToolServers[0]!,
              coordinatorDerived: true,
              coordinatorGeneration: 7,
            },
          ],
        },
      });
      expect(derived).toHaveBeenCalledWith(
        'coordinator-start',
        undefined,
        undefined,
        7,
      );
      expect(independent).not.toHaveBeenCalled();
      await adapter.stopSession('coordinator-start');
    });

    test('a re-designated chat needs a successor when its coordinator credential is from an earlier generation', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      let generation = 7;
      const adapter = new ClaudeAdapter({
        coordinatorGenerationForSession: () => generation,
        createInProcessCoordinatorStationControl: () => ({
          connect: vi.fn(),
          close: vi.fn(),
        }),
        createInProcessStationControl: () => ({
          connect: vi.fn(),
          close: vi.fn(),
        }),
        createInProcessStationKnowledge: () => ({
          connect: vi.fn(),
          close: vi.fn(),
        }),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'coordinator-generation',
        agent: {
          slug: 'writer',
          toolServers: [
            {
              ...stationControlToolServers[0]!,
              coordinatorDerived: true,
              coordinatorGeneration: 7,
            },
          ],
        },
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'coordinator-knowledge-generation',
        agent: {
          slug: 'writer',
          toolServers: [
            stationControlToolServers[0]!,
            {
              id: 'station-knowledge',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationKnowledgeServerPath()],
              coordinatorDerived: true,
              coordinatorGeneration: 7,
            },
          ],
        },
      });
      expect(
        adapter.coordinatorToolsNeedSuccessor('coordinator-generation'),
      ).toBe(false);
      generation = 8;
      expect(
        adapter.coordinatorToolsNeedSuccessor('coordinator-generation'),
      ).toBe(true);
      expect(
        adapter.coordinatorToolsNeedSuccessor(
          'coordinator-knowledge-generation',
        ),
      ).toBe(true);
      await adapter.stopSession('coordinator-generation');
      await adapter.stopSession('coordinator-knowledge-generation');
    });

    test('Station #90 lane D: with in-process delivery wired, the built-in is an sdk server with no command, env or argv credential; the third-party server is untouched', async () => {
      __resetStationControlMcpTokensForTests();
      mockQuery.mockReturnValue(createMockQuery([]));
      const instance = { connect: vi.fn(), close: vi.fn() };
      const createInProcessStationControl = vi.fn(() => instance);
      const adapter = new ClaudeAdapter({
        createInProcessStationControl,
        revokeStationControlCallerToken: vi.fn(),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-in-process',
        tenantExecutionContext: {
          tenantId: 'alpha' as never,
          source: 'request',
        },
        agent: { slug: 'my-agent', toolServers: stationControlToolServers },
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: { mcpServers: Record<string, Record<string, unknown>> };
      };
      expect(queryArgs.options.mcpServers['station-control']).toEqual({
        type: 'sdk',
        name: 'station-control',
        instance,
      });
      expect(createInProcessStationControl).toHaveBeenCalledWith(
        'thread-in-process',
        { tenantId: 'alpha', source: 'request' },
      );
      // Nothing credential-shaped reaches the serialized (argv) config.
      expect(
        JSON.stringify(queryArgs.options.mcpServers, (key, value) =>
          key === 'instance' ? undefined : value,
        ),
      ).not.toMatch(/STATION_INTERNAL_API_TOKEN|STATION_CONTROL_CALLER_TOKEN/);
      expect(queryArgs.options.mcpServers['third-party']).toEqual({
        type: 'stdio',
        command: process.execPath,
        args: ['--version'],
      });
    });

    test('#90 D14: a stock Claude agent gets the built-in station-browser server in-process, beside station-control and without strict mode', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const control = { connect: vi.fn(), close: vi.fn() };
      const browser = { connect: vi.fn(), close: vi.fn() };
      const order: string[] = [];
      const adapter = new ClaudeAdapter({
        createInProcessStationControl: vi.fn(() => {
          order.push('station-control');
          return control;
        }),
        createInProcessStationBrowser: vi.fn(() => {
          order.push('station-browser');
          return browser;
        }),
        revokeStationControlCallerToken: vi.fn(),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-browser',
        agent: { slug: 'stock', toolServers: stationControlToolServers },
      });
      const options = (
        mockQuery.mock.calls.at(-1)![0] as {
          options: {
            mcpServers: Record<string, Record<string, unknown>>;
            strictMcpConfig?: boolean;
          };
        }
      ).options;
      expect(options.mcpServers['station-browser']).toEqual({
        type: 'sdk',
        name: 'station-browser',
        instance: browser,
      });
      expect(options.mcpServers['station-control']).toMatchObject({
        type: 'sdk',
        instance: control,
      });
      // station-control first, so the browser server reuses its credential.
      expect(order).toEqual(['station-control', 'station-browser']);

      // An agent that authored no tool servers still gets the browser tools,
      // and keeps Claude's own MCP discovery (no strict mode).
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-browser-2',
        agent: { slug: 'plain' },
      });
      const plain = (
        mockQuery.mock.calls.at(-1)![0] as {
          options: {
            mcpServers?: Record<string, unknown>;
            strictMcpConfig?: boolean;
          };
        }
      ).options;
      expect(Object.keys(plain.mcpServers ?? {})).toEqual(['station-browser']);
      expect(plain.strictMcpConfig).toBeUndefined();
    });

    test('#90 D14: the agent toggle, an agent-less session and a runtime without bound delivery all mean no station-browser', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const createInProcessStationBrowser = vi.fn(() => ({
        connect: vi.fn(),
        close: vi.fn(),
      }));
      const adapter = new ClaudeAdapter({ createInProcessStationBrowser });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-off',
        agent: { slug: 'off', browserTools: false },
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-none',
      });
      expect(createInProcessStationBrowser).not.toHaveBeenCalled();
      for (const call of mockQuery.mock.calls.slice(-2))
        expect(
          (call[0] as { options: { mcpServers?: Record<string, unknown> } })
            .options.mcpServers?.['station-browser'],
        ).toBeUndefined();
      const bare = new ClaudeAdapter({});
      await bare.startSession({
        provider: 'claude',
        threadId: 'thread-bare',
        agent: { slug: 'stock' },
      });
      expect(
        (
          mockQuery.mock.calls.at(-1)![0] as {
            options: { mcpServers?: Record<string, unknown> };
          }
        ).options.mcpServers,
      ).toBeUndefined();
    });

    test('Station #90 lane D: a session whose station-control id is not the canonical built-in mints nothing', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const createInProcessStationControl = vi.fn();
      const adapter = new ClaudeAdapter({ createInProcessStationControl });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-impostor',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'station-control',
              transport: 'stdio',
              command: 'node',
              args: ['/tmp/not-the-builtin.js'],
            },
          ],
        },
      });
      expect(createInProcessStationControl).not.toHaveBeenCalled();
    });

    test('Station #90 lane D: stopSession revokes the credential even when no session record exists', async () => {
      const revokeStationControlCallerToken = vi.fn();
      const adapter = new ClaudeAdapter({ revokeStationControlCallerToken });
      await adapter.stopSession('thread-never-tracked');
      expect(revokeStationControlCallerToken).toHaveBeenCalledWith(
        'thread-never-tracked',
      );
    });

    test('Station #90 lane D: a query() that throws after minting revokes the credential', async () => {
      __resetStationControlMcpTokensForTests();
      mockQuery.mockImplementationOnce(() => {
        throw new Error('sdk refused options');
      });
      let minted: string | undefined;
      const adapter = new ClaudeAdapter({
        // The in-process channel production composes: creating the server
        // mints the session's credential before query() runs.
        createInProcessStationControl: (threadId) => {
          minted = mintStationControlMcpToken(threadId, 'sdk-in-process').token;
          return { connect: vi.fn(), close: vi.fn() };
        },
        revokeStationControlCallerToken: (threadId) =>
          revokeStationControlMcpToken(threadId),
      });
      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-query-throws',
          agent: { slug: 'my-agent', toolServers: stationControlToolServers },
        }),
      ).rejects.toThrow('sdk refused options');
      expect(typeof minted).toBe('string');
      expect(verifyStationControlMcpToken(minted)).toBeUndefined();
    });

    test('reports an invalid HTTP tool server and still starts the session', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const session = await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-unsupported-transport',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'remote-http',
              transport: 'streamable-http',
            },
          ],
        },
      });

      expect(session.status).toBe('connecting');
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery.toolServers).toEqual({
        source: 'agent',
        requested: ['remote-http'],
        delivered: [],
        undelivered: [
          {
            capability: 'toolServers',
            id: 'remote-http',
            reason: 'delivery-failed',
            detail: 'no endpoint configured',
          },
        ],
      });
    });

    test('counts an undelivered tool server on the shared agentCapabilityUndelivered metric', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const addSpy = vi.spyOn(agentCapabilityUndelivered, 'add');

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-tool-servers-undelivered-counter',
        agent: {
          slug: 'my-agent',
          toolServers: [{ id: 'no-command', transport: 'stdio' }],
        },
      });

      expect(addSpy).toHaveBeenCalledWith(1, {
        provider: 'claude',
        capability: 'toolServers',
        reason: 'binary-not-found',
      });
      addSpy.mockRestore();
    });
  });

  test('steerTurn binds to the live SDK streaming-input queue', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    expect(adapter.metadata.durability.steerPlacement.state).toBe('native');
    expect(
      Object.entries(adapter.metadata.durability)
        .filter(([, cell]) => cell.state === 'native')
        .map(([key]) => key),
    ).toEqual(['steerPlacement']);
    const events = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-steer',
      modelId: 'claude-sonnet-4-6',
    });
    const turn = await adapter.sendTurn({
      threadId: 'thread-steer',
      input: 'initial',
    });
    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    const iterator = promptQueue[Symbol.asyncIterator]();
    await iterator.next();
    await events.next();
    await events.next();
    await events.next();

    await adapter.steerTurn('thread-steer', 'course correct', turn.turnId);

    const steered = await iterator.next();
    expect(steered.value).toMatchObject({
      type: 'user',
      session_id: 'thread-steer',
      message: { role: 'user', content: 'course correct' },
    });
    await expect(events.next()).resolves.toMatchObject({
      value: {
        method: 'turn.started',
        turnId: turn.turnId,
        prompt: 'course correct',
        inputKind: 'steer',
      },
    });
    await adapter.stopSession('thread-steer');
  });

  test('a designated running chat adds Station Control in place before its next turn and keeps authored servers', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    mockQuery.mockReturnValue(controlled);
    let designated = false;
    const instance = { connect: vi.fn(), close: vi.fn() };
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => designated,
      resolveCoordinatorStationControl: async () => ({
        ...GENUINE_STATION_CONTROL_TOOLSERVER,
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: () => instance,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const until = async (method: string) => {
      for (let i = 0; i < 30; i++) {
        const event = (await iterator.next()).value;
        if (event?.method === method) return event;
      }
      throw new Error('event missing');
    };
    const threadId = 'coordinator-refresh';
    await adapter.startSession({
      provider: 'claude',
      threadId,
      agent: {
        slug: 'writer',
        toolServers: [
          {
            id: 'third-party',
            transport: 'stdio',
            command: process.execPath,
            args: ['--version'],
          },
        ],
      },
    });
    const first = await adapter.sendTurn({ threadId, input: 'first' });
    await until('turn.started');
    designated = true;
    expect(controlled.setMcpServers).not.toHaveBeenCalled();
    await completeClaudeTurn(controlled, threadId, iterator);
    const next = await adapter.sendTurn({ threadId, input: 'next' });
    expect(next.turnId).not.toBe(first.turnId);
    expect(controlled.setMcpServers).toHaveBeenCalledWith(
      expect.objectContaining({
        'third-party': expect.objectContaining({ type: 'stdio' }),
        'station-control': expect.objectContaining({ type: 'sdk', instance }),
      }),
    );
    expect(controlled.mcpServerStatus).toHaveBeenCalled();
    await adapter.stopSession(threadId);
  });

  test('an uncertain MCP refresh refuses the turn and is not repeated', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    controlled.setMcpServers.mockRejectedValueOnce(new Error('transport lost'));
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => ({
        ...GENUINE_STATION_CONTROL_TOOLSERVER,
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: () => ({
        connect: vi.fn(),
        close: vi.fn(),
      }),
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-uncertain',
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-uncertain', input: 'go' }),
    ).rejects.toThrow('could not confirm');
    await expect(
      adapter.sendTurn({ threadId: 'refresh-uncertain', input: 'retry' }),
    ).rejects.toThrow('could not confirm');
    expect(controlled.setMcpServers).toHaveBeenCalledTimes(1);
    await adapter.stopSession('refresh-uncertain');
  });

  test('concurrent turns cannot start two coordinator refreshes', async () => {
    const controlled = createControlledMockQuery();
    let release!: (value: never[]) => void;
    controlled.mcpServerStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => ({
        ...GENUINE_STATION_CONTROL_TOOLSERVER,
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: () => ({
        connect: vi.fn(),
        close: vi.fn(),
      }),
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-concurrent',
    });
    const first = adapter.sendTurn({
      threadId: 'refresh-concurrent',
      input: 'first',
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-concurrent', input: 'second' }),
    ).rejects.toThrow('could not confirm');
    release([]);
    await first;
    expect(controlled.setMcpServers).toHaveBeenCalledTimes(1);
    await adapter.stopSession('refresh-concurrent');
  });

  test('coordinator refresh preserves the Agent tool selection', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    controlled.mcpServerStatus.mockResolvedValue([
      {
        name: 'station-control',
        source: 'sdk',
        status: 'connected',
        tools: [{ name: 'read_conversation' }],
      },
    ]);
    mockQuery.mockReturnValue(controlled);
    const createControl = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => ({
        id: 'station-control',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        toolNames: ['read_conversation', 'delegate_task'],
        allowedTools: ['read_conversation'],
        coordinatorDerived: true,
        coordinatorGeneration: 0,
      }),
      createInProcessCoordinatorStationControl: createControl,
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-selection',
    });
    await adapter.sendTurn({ threadId: 'refresh-selection', input: 'go' });
    expect(createControl).toHaveBeenCalledWith(
      'refresh-selection',
      undefined,
      ['read_conversation'],
      0,
    );
    await adapter.stopSession('refresh-selection');
  });

  test('coordinator refresh refuses when the canonical server is unavailable', async () => {
    const controlled = createControlledMockQuery();
    controlled.mcpServerStatus.mockResolvedValueOnce([]);
    mockQuery.mockReturnValue(controlled);
    const createControl = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      resolveCoordinatorStationControl: async () => undefined,
      createInProcessCoordinatorStationControl: createControl,
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-unavailable',
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-unavailable', input: 'go' }),
    ).rejects.toThrow('could not confirm');
    expect(createControl).not.toHaveBeenCalled();
    expect(controlled.setMcpServers).not.toHaveBeenCalled();
    await adapter.stopSession('refresh-unavailable');
  });

  test('a same-named third-party server is not replaced by coordinator refresh', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter({
      isCoordinatorSession: () => true,
      createInProcessCoordinatorStationControl: () => ({
        connect: vi.fn(),
        close: vi.fn(),
      }),
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'refresh-impostor',
      agent: {
        slug: 'writer',
        toolServers: [
          {
            id: 'station-control',
            transport: 'stdio',
            command: process.execPath,
            args: ['--version'],
          },
        ],
      },
    });
    await expect(
      adapter.sendTurn({ threadId: 'refresh-impostor', input: 'go' }),
    ).rejects.toThrow('station-control');
    expect(controlled.setMcpServers).not.toHaveBeenCalled();
    await adapter.stopSession('refresh-impostor');
  });

  test('#2415: a send racing a dispatched turn is refused before any effect, and the next send after its result is accepted', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const until = async (predicate: (event: any) => boolean) => {
      for (let seen = 0; seen < 30; seen++) {
        const event = (await iterator.next()).value;
        if (predicate(event)) return event;
      }
      throw new Error('expected event never arrived');
    };
    const threadId = 'thread-concurrent-send';
    await adapter.startSession({ provider: 'claude', threadId });
    const first = await adapter.sendTurn({ threadId, input: 'first' });
    await until((event) => event.method === 'turn.started');
    const queued = mockQuery.mock.calls[0][0].prompt[Symbol.asyncIterator]();
    await expect(queued.next()).resolves.toMatchObject({
      value: { uuid: first.turnId },
    });

    const refusal = await adapter.sendTurn({ threadId, input: 'second' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(SendTurnRefusedError);
    expect((refusal as Error).message).toContain('already has an active turn');

    // The running turn keeps its identity: its result closes IT, not a
    // turn the refused send would have minted.
    controlled.push({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: 'result-first',
      session_id: threadId,
    });
    await expect(
      until((event) => event.method === 'turn.completed'),
    ).resolves.toMatchObject({ turnId: first.turnId });

    const next = await adapter.sendTurn({ threadId, input: 'third' });
    expect(next.turnId).not.toBe(first.turnId);
    // Only the first and third prompts ever entered the SDK queue.
    await expect(queued.next()).resolves.toMatchObject({
      value: { uuid: next.turnId },
    });
    await adapter.stopSession(threadId);
  });

  test('#2415: a send after Stop was requested is still accepted before the stopped turn reports its result', async () => {
    const controlled = createControlledMockQuery();
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const threadId = 'thread-send-after-stop';
    await adapter.startSession({ provider: 'claude', threadId });
    const first = await adapter.sendTurn({ threadId, input: 'first' });
    await expect(
      adapter.interruptTurn(threadId, first.turnId),
    ).resolves.toMatchObject({ outcome: 'cancelled' });
    // The stopped turn's own result has not arrived yet; the refusal above
    // must not turn Stop-then-send into a refusal.
    const next = await adapter.sendTurn({ threadId, input: 'after stop' });
    expect(next.turnId).not.toBe(first.turnId);
    await adapter.stopSession(threadId);
  });

  describe('#2415 review: a send after Stop whose setup throws cannot wedge the session', () => {
    const interruptedResult = (sessionId: string) => ({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'interrupted',
      stop_reason: null,
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 0 },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: sessionId,
    });

    test('the stopped turn reports its result AFTER the failed send', async () => {
      const controlled = createControlledMockQuery();
      controlled.setModel.mockRejectedValueOnce(new Error('query ended'));
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'thread-stop-setup-throws-late-result';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      await expect(
        adapter.sendTurn({ threadId, input: 'B', modelId: 'claude-opus-4-6' }),
      ).rejects.toThrow('query ended');
      // B never reached the engine, so it is not the active turn: a second
      // Stop still targets A rather than aborting a turn that never started.
      await expect(adapter.interruptTurn(threadId)).resolves.toMatchObject({
        outcome: 'cancelled',
        turnId: a.turnId,
      });
      controlled.push(interruptedResult(threadId));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const c = await adapter.sendTurn({ threadId, input: 'C' });
      expect(c.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });

    test('the stopped turn reports its result BEFORE the failed send throws', async () => {
      const controlled = createControlledMockQuery();
      let rejectSetModel!: (error: Error) => void;
      controlled.setModel.mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectSetModel = reject;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'thread-stop-setup-throws-early-result';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = adapter.sendTurn({
        threadId,
        input: 'B',
        modelId: 'claude-opus-4-6',
      });
      controlled.push(interruptedResult(threadId));
      await new Promise((resolve) => setTimeout(resolve, 0));
      rejectSetModel(new Error('query ended'));
      await expect(b).rejects.toThrow('query ended');
      const c = await adapter.sendTurn({ threadId, input: 'C' });
      expect(c.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });
  });

  describe('#2415 verifier probes, closed by the #2324 turn ledger', () => {
    const successResult = (sessionId: string, uuids?: string[]) => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: sessionId,
      ...(uuids
        ? { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }
        : {}),
    });
    const interruptedResult = (sessionId: string) => ({
      ...successResult(sessionId),
      is_error: true,
      result: 'interrupted',
      stop_reason: null,
    });
    const collect = (adapter: ClaudeAdapter) => {
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      return events;
    };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    test('PROBE-A: a stopped turn that finishes on its own while the next send’s setup fails cannot wedge the session', async () => {
      const controlled = createControlledMockQuery();
      let rejectSetModel!: (error: Error) => void;
      controlled.setModel.mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectSetModel = reject;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'probe-a';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const events = collect(adapter);
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = adapter.sendTurn({
        threadId,
        input: 'B',
        modelId: 'claude-opus-4-6',
      });
      // A's natural completion raced the Stop: a SUCCESS result.
      controlled.push(successResult(threadId));
      await flush();
      rejectSetModel(new Error('query ended'));
      await expect(b).rejects.toThrow('query ended');
      const c = await adapter.sendTurn({ threadId, input: 'C' });
      expect(c.turnId).not.toBe(a.turnId);
      // A is fully gone, not merely exempt: C runs, and C's own result
      // closes C.
      expect(
        events.filter((event) => event.method === 'turn.completed'),
      ).toEqual([]);
      controlled.push(successResult(threadId));
      await flush();
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual([c.turnId]);
      await adapter.stopSession(threadId);
    });

    test('PROBE-B: a send issued synchronously from a turn.completed listener is accepted', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = 'probe-b';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      controlled.push(successResult(threadId));
      let completed: any;
      for (let seen = 0; seen < 20; seen++) {
        const event = (await iterator.next()).value;
        if (event?.method === 'turn.completed') {
          completed = event;
          break;
        }
      }
      expect(completed).toMatchObject({ turnId: a.turnId });
      const next = await adapter.sendTurn({ threadId, input: 'follow-up' });
      expect(next.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });

    test('PROBE-C: after the stopped turn’s receipt, a send racing the turn queued behind the Stop is refused', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'probe-c';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      controlled.push(interruptedResult(threadId));
      await flush();
      await expect(
        adapter.sendTurn({ threadId, input: 'D' }),
      ).rejects.toBeInstanceOf(SendTurnRefusedError);
      expect(b.turnId).not.toBe(a.turnId);
      await adapter.stopSession(threadId);
    });

    test('PROBE-D: the Stop exemption is the STOPPED turn’s — a send racing the send queued behind a pending Stop is refused', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'probe-d';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      // A's result has NOT arrived: its Stop is still pending.
      await adapter.sendTurn({ threadId, input: 'B' });
      await expect(
        adapter.sendTurn({ threadId, input: 'D' }),
      ).rejects.toBeInstanceOf(SendTurnRefusedError);
      await adapter.stopSession(threadId);
    });

    test('a stopped turn’s SUCCESS result arriving after the next send is never published as that send’s completion', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events = collect(adapter);
      const threadId = 'stopped-success-after-next-send';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      // Without uuids (an older CLI) the SDK still answers in order: A first.
      controlled.push(successResult(threadId));
      await flush();
      expect(
        events.filter((event) => event.method === 'turn.completed'),
      ).toEqual([]);
      // B's own result closes B.
      controlled.push(successResult(threadId, [b.turnId]));
      await flush();
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual([b.turnId]);
      await adapter.stopSession(threadId);
    });

    test('a result naming a send still held as queued publishes that send’s start before its completion', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events = collect(adapter);
      const threadId = 'queued-send-merged';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      // B is queued behind the stopped A; the engine merges it into one
      // turn whose result names both.
      controlled.push(successResult(threadId, [a.turnId, b.turnId]));
      await flush();
      const bEvents = events
        .filter(
          (event) =>
            event.turnId === b.turnId &&
            (event.method === 'turn.started' ||
              event.method === 'turn.completed'),
        )
        .map((event) => event.method);
      expect(bEvents).toEqual(['turn.started', 'turn.completed']);
      await adapter.stopSession(threadId);
    });

    test('with uuids, a stopped turn’s success result is attributed by uuid even when a later send is running', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events = collect(adapter);
      const threadId = 'stopped-success-by-uuid';
      await adapter.startSession({ provider: 'claude', threadId });
      const a = await adapter.sendTurn({ threadId, input: 'A' });
      await adapter.interruptTurn(threadId, a.turnId);
      const b = await adapter.sendTurn({ threadId, input: 'B' });
      controlled.push(successResult(threadId, [a.turnId]));
      await flush();
      controlled.push(successResult(threadId, [b.turnId]));
      await flush();
      expect(
        events
          .filter((event) => event.method === 'turn.completed')
          .map((event) => event.turnId),
      ).toEqual([b.turnId]);
      await adapter.stopSession(threadId);
    });
  });

  describe('Claude API client-version refusal', () => {
    const versionError =
      '400 {"error":{"type":"invalid_request_error","message":"claude-cli does not support this model; version 2.1.251 or newer is required. Run claude update."}}';
    const endpoint = 'https://proxy.example.invalid/private-route';

    test.each([
      {
        label: 'configured proxy',
        baseUrl: endpoint,
        text: versionError,
        explain: true,
      },
      {
        label: 'direct connection',
        baseUrl: undefined,
        text: versionError,
        explain: false,
      },
      {
        label: 'default endpoint',
        baseUrl: 'https://api.anthropic.com/',
        text: versionError,
        explain: false,
      },
      {
        label: 'malformed endpoint',
        baseUrl: 'not a URL',
        text: versionError,
        explain: false,
      },
      {
        label: 'unrelated API error',
        baseUrl: endpoint,
        text: '400 invalid_request_error: Extra inputs are not permitted',
        explain: false,
      },
    ])('$label', async ({ baseUrl, text, explain }) => {
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () =>
          baseUrl === undefined ? undefined : { ANTHROPIC_BASE_URL: baseUrl },
      });
      const events: Array<{ method: string }> = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'claude-client-version-refusal';
      mockQuery.mockReturnValue(
        createMockQuery([
          {
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            errors: [text],
            num_turns: 1,
            session_id: threadId,
            uuid: 'version-refusal-result',
          },
        ]),
      );
      await adapter.startSession({ provider: 'claude', threadId });
      try {
        await vi.waitFor(() => {
          expect(
            events.find((event) => event.method === 'runtime.error'),
          ).toMatchObject({
            code: 'engine-turn-failed',
            message: explain
              ? 'Claude reported a client version requirement. If the connection uses a model proxy, check the proxy’s upstream client version.'
              : text,
          });
        });
      } finally {
        await adapter.stopSession(threadId);
      }
    });
  });

  describe('#2324 a send while the engine runs a turn it opened itself', () => {
    const replyFrame = (sessionId: string) => ({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'finished' },
      },
      uuid: `frame-${crypto.randomUUID()}`,
      session_id: sessionId,
    });
    const providerResult = (sessionId: string) => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'finished',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      origin: { kind: 'task-notification' },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: sessionId,
    });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    test('is refused with the retryable provider-turn code, and accepted once that turn ends', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'provider-turn-refusal';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push(replyFrame(threadId));
      await flush();
      const refusal = await adapter
        .sendTurn({ threadId, input: 'during' })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refusal).toBeInstanceOf(ProviderTurnInProgressError);
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      expect((refusal as { code?: string }).code).toBe(
        'provider_turn_in_progress',
      );
      // No effect: nothing entered the SDK queue.
      const queued = mockQuery.mock.calls[0][0].prompt[Symbol.asyncIterator]();
      controlled.push(providerResult(threadId));
      await flush();
      const after = await adapter.sendTurn({ threadId, input: 'after' });
      await expect(queued.next()).resolves.toMatchObject({
        value: { uuid: after.turnId },
      });
      await adapter.stopSession(threadId);
    });

    test('a provider turn that opens while a send’s setup awaits the SDK refuses that send before its prompt is queued', async () => {
      const controlled = createControlledMockQuery();
      let resolveSetModel!: () => void;
      controlled.setModel.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSetModel = resolve;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const threadId = 'provider-turn-during-setup';
      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelId: 'claude-sonnet-4-6',
      });
      const send = adapter.sendTurn({
        threadId,
        input: 'during setup',
        modelId: 'claude-opus-4-6',
      });
      controlled.push(replyFrame(threadId));
      await flush();
      resolveSetModel();
      await expect(send).rejects.toBeInstanceOf(ProviderTurnInProgressError);
      await adapter.stopSession(threadId);
    });

    test('a provider turn still open when the SDK iterator ends is closed there, with its trigger and no authority', async () => {
      const controlled = createMockQuery([replyFrame('iterator-end')]);
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'iterator-end',
      });
      await flush();
      await flush();
      const started = events.find((event) => event.method === 'turn.started');
      expect(started).toMatchObject({ metadata: { trigger: 'provider' } });
      expect(
        events.find((event) => event.method === 'turn.completed'),
      ).toMatchObject({
        turnId: started.turnId,
        finishReason: 'other',
        metadata: { trigger: 'provider' },
      });
      await adapter.stopSession('iterator-end');
    });

    test('a provider turn whose result never came is closed when the next SDK turn begins', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'provider-turn-next-init';
      await adapter.startSession({ provider: 'claude', threadId });
      const init = () => ({
        type: 'system',
        subtype: 'init',
        session_id: threadId,
        cwd: '/workspace',
        model: 'claude-sonnet-4-6',
        capabilities: ['msg_lifecycle_v1'],
        uuid: `init-${crypto.randomUUID()}`,
      });
      // A CLI that reports command lifecycle: an init with no `started`
      // before it is a turn the engine began itself; its first frame opens it.
      controlled.push(init());
      controlled.push(replyFrame(threadId));
      await flush();
      const first = events.find((event) => event.method === 'turn.started');
      expect(first).toMatchObject({ metadata: { trigger: 'provider' } });
      // Its result is lost; the engine starts another turn of its own.
      controlled.push(init());
      controlled.push(replyFrame(threadId));
      await flush();
      const starts = events.filter((event) => event.method === 'turn.started');
      expect(starts).toHaveLength(2);
      expect(
        events.find((event) => event.method === 'turn.completed'),
      ).toMatchObject({
        turnId: first.turnId,
        finishReason: 'other',
        metadata: {
          trigger: 'provider',
          closedWithoutResult: 'next-turn-started',
        },
      });
      await adapter.stopSession(threadId);
    });

    test('a reply to a user message Station did not send is not taken for a turn the engine opened itself', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'foreign-user-message';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push({
        ...replyFrame(threadId),
        user_message_uuid: 'not-a-station-turn',
        user_message_uuids: ['not-a-station-turn'],
      });
      await flush();
      expect(events.some((event) => event.method === 'turn.started')).toBe(
        false,
      );
      // It does not block a send the way a provider turn would.
      await expect(
        adapter.sendTurn({ threadId, input: 'mine' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('F1: a provider turn that fails ends with a runtime.error carrying its trigger', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'provider-turn-fails';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push(replyFrame(threadId));
      await flush();
      const started = events.find((event) => event.method === 'turn.started');
      controlled.push({
        ...providerResult(threadId),
        subtype: 'error_during_execution',
        is_error: true,
        result: 'API Error: overloaded',
      });
      await flush();
      expect(
        events.find((event) => event.method === 'runtime.error'),
      ).toMatchObject({
        turnId: started.turnId,
        code: 'engine-turn-failed',
        metadata: { trigger: 'provider' },
      });
      await adapter.stopSession(threadId);
    });

    test('Stop on a provider turn aborts it with its trigger, and a send after the Stop is accepted', async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      const threadId = 'provider-turn-stop';
      await adapter.startSession({ provider: 'claude', threadId });
      controlled.push(replyFrame(threadId));
      await flush();
      const started = events.find((event) => event.method === 'turn.started');
      expect(started).toMatchObject({ metadata: { trigger: 'provider' } });
      await expect(adapter.interruptTurn(threadId)).resolves.toMatchObject({
        outcome: 'cancelled',
        turnId: started.turnId,
      });
      expect(
        events.find((event) => event.method === 'turn.aborted'),
      ).toMatchObject({
        turnId: started.turnId,
        metadata: { trigger: 'provider' },
      });
      const next = await adapter.sendTurn({ threadId, input: 'after stop' });
      expect(next.turnId).not.toBe(started.turnId);
      await adapter.stopSession(threadId);
    });
  });

  describe('#2324 review: engine order, queued sends, and turns that never reply', () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const init = (threadId: string) => ({
      type: 'system',
      subtype: 'init',
      session_id: threadId,
      cwd: '/workspace',
      model: 'claude-sonnet-4-6',
      capabilities: ['msg_lifecycle_v1'],
      uuid: `init-${crypto.randomUUID()}`,
    });
    const lifecycle = (
      threadId: string,
      uuid: string,
      state: 'queued' | 'started' | 'completed' | 'cancelled',
    ) => ({
      type: 'command_lifecycle',
      command_uuid: uuid,
      state,
      uuid: `lc-${crypto.randomUUID()}`,
      session_id: threadId,
    });
    const result = (threadId: string, uuids: string[], extra = {}) => ({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: `result-${crypto.randomUUID()}`,
      session_id: threadId,
      ...(uuids.length
        ? { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }
        : {}),
      ...extra,
    });
    const frame = (threadId: string, uuids: string[] = []) => ({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'x' },
      },
      uuid: `frame-${crypto.randomUUID()}`,
      session_id: threadId,
      ...(uuids.length
        ? { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }
        : {}),
    });

    /** A session whose first turn ran and whose CLI reports lifecycle. */
    async function lifecycleSession(
      threadId: string,
      queryExtras: Record<string, unknown> = {},
    ) {
      const controlled = Object.assign(
        createControlledMockQuery(),
        queryExtras,
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      void (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({ provider: 'claude', threadId });
      const first = await adapter.sendTurn({ threadId, input: 'first' });
      controlled.push(lifecycle(threadId, first.turnId, 'started'));
      controlled.push(init(threadId));
      controlled.push(result(threadId, [first.turnId]));
      await flush();
      return { controlled, adapter, events, first };
    }
    const methods = (events: any[], from = 0) =>
      events
        .slice(from)
        .filter((event) =>
          ['turn.started', 'turn.completed', 'turn.aborted'].includes(
            event.method,
          ),
        )
        .map((event) => `${event.method}:${event.turnId}`);

    test('H1: a queued send publishes its start when the engine starts it, not when Station queued it', async () => {
      const threadId = 'deferred-start';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await flush();
      expect(methods(events, from)).toEqual([]);
      controlled.push(lifecycle(threadId, u.turnId, 'started'));
      await flush();
      expect(methods(events, from)).toEqual([`turn.started:${u.turnId}`]);
      expect(
        events.find(
          (event) =>
            event.method === 'turn.started' && event.turnId === u.turnId,
        ),
      ).toMatchObject({ prompt: 'second' });
      await adapter.stopSession(threadId);
    });

    test('M1: Stop on a queued send withdraws it from the engine queue — an abort, never a start', async () => {
      const threadId = 'stop-queued-withdrawn';
      const cancelAsyncMessage = vi.fn().mockResolvedValue(true);
      const { controlled, adapter, events } = await lifecycleSession(threadId, {
        cancelAsyncMessage,
      });
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await expect(adapter.interruptTurn(threadId, u.turnId)).resolves.toEqual({
        outcome: 'cancelled',
        turnId: u.turnId,
      });
      expect(cancelAsyncMessage).toHaveBeenCalledWith(u.turnId);
      expect(controlled.interrupt).not.toHaveBeenCalled();
      expect(methods(events, from)).toEqual([`turn.aborted:${u.turnId}`]);
      // Its later cancellation frame adds nothing; the next send is free.
      controlled.push(lifecycle(threadId, u.turnId, 'cancelled'));
      await flush();
      expect(methods(events, from)).toEqual([`turn.aborted:${u.turnId}`]);
      await expect(
        adapter.sendTurn({ threadId, input: 'third' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('M1: Stop on a queued send the engine already took stops it the moment it starts', async () => {
      const threadId = 'stop-queued-on-start';
      const cancelAsyncMessage = vi.fn().mockResolvedValue(false);
      const { controlled, adapter, events } = await lifecycleSession(threadId, {
        cancelAsyncMessage,
      });
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await expect(adapter.interruptTurn(threadId, u.turnId)).resolves.toEqual({
        outcome: 'cancelled',
        turnId: u.turnId,
      });
      expect(controlled.interrupt).not.toHaveBeenCalled();
      expect(methods(events, from)).toEqual([]);
      controlled.push(lifecycle(threadId, u.turnId, 'started'));
      await flush();
      expect(methods(events, from)).toEqual([
        `turn.started:${u.turnId}`,
        `turn.aborted:${u.turnId}`,
      ]);
      expect(controlled.interrupt).toHaveBeenCalledOnce();
      // Its interrupted result is the Stop's receipt, not a failure.
      controlled.push(
        result(threadId, [u.turnId], {
          is_error: true,
          result: 'interrupted',
          stop_reason: null,
        }),
      );
      await flush();
      expect(events.some((event) => event.method === 'runtime.error')).toBe(
        false,
      );
      await adapter.stopSession(threadId);
    });

    test('M-1: a queued send whose Stop could not withdraw it, when the engine fails before starting it, still reaches the transcript and ends', async () => {
      const threadId = 'queued-then-engine-fails';
      const cancelAsyncMessage = vi.fn().mockResolvedValue(false);
      const { controlled, adapter, events } = await lifecycleSession(threadId, {
        cancelAsyncMessage,
      });
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      await adapter.interruptTurn(threadId, u.turnId);
      controlled.push(
        result(threadId, [], {
          subtype: 'error_during_execution',
          is_error: true,
          result: 'API Error: overloaded',
        }),
      );
      await flush();
      expect(methods(events, from)).toEqual([
        `turn.started:${u.turnId}`,
        `turn.aborted:${u.turnId}`,
      ]);
      expect(
        events.find(
          (event) =>
            event.method === 'turn.started' && event.turnId === u.turnId,
        ),
      ).toMatchObject({ prompt: 'second' });
      await adapter.stopSession(threadId);
    });

    test('M1: steering a queued send is refused definitively', async () => {
      const threadId = 'steer-queued';
      const { adapter } = await lifecycleSession(threadId);
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      const refusal = adapter.steerTurn(threadId, 'more', u.turnId);
      await expect(refusal).rejects.toBeInstanceOf(SendTurnRefusedError);
      await expect(refusal).rejects.toMatchObject({
        kind: 'conflict',
        retryable: false,
        failurePhase: 'refused',
      });
      await adapter.stopSession(threadId);
    });

    test('M3: a queued send the engine cancels gets an abort so its boundary retires', async () => {
      const threadId = 'engine-cancelled';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const from = events.length;
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      controlled.push(lifecycle(threadId, u.turnId, 'cancelled'));
      await flush();
      expect(methods(events, from)).toEqual([`turn.aborted:${u.turnId}`]);
      await expect(
        adapter.sendTurn({ threadId, input: 'third' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('M2: a turn the engine begins but never replies in leaves no phantom turn, and refuses sends only while it might', async () => {
      const threadId = 'lone-init';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const from = events.length;
      controlled.push(init(threadId));
      await flush();
      expect(methods(events, from)).toEqual([]);
      // While it is beginning, a send is refused retryably (D4) …
      await expect(
        adapter.sendTurn({ threadId, input: 'during' }),
      ).rejects.toBeInstanceOf(ProviderTurnInProgressError);
      // … and a result closing nothing ends it: no turn was published.
      controlled.push(result(threadId, [], { num_turns: 0, result: '' }));
      await flush();
      expect(methods(events, from)).toEqual([]);
      await expect(
        adapter.sendTurn({ threadId, input: 'after' }),
      ).resolves.toMatchObject({ turnId: expect.any(String) });
      await adapter.stopSession(threadId);
    });

    test('L1: a steer folded into a turn does not swallow the next turn the engine opens itself', async () => {
      const threadId = 'steer-then-provider';
      const { controlled, adapter, events } = await lifecycleSession(threadId);
      const u = await adapter.sendTurn({ threadId, input: 'second' });
      controlled.push(lifecycle(threadId, u.turnId, 'started'));
      controlled.push(init(threadId));
      await flush();
      await adapter.steerTurn(threadId, 'also', u.turnId);
      const queue = mockQuery.mock.calls
        .at(-1)![0]
        .prompt[Symbol.asyncIterator]();
      // Drain the pushed prompts to learn the steer's uuid.
      const pushed: any[] = [];
      for (let index = 0; index < 3; index++)
        pushed.push((await queue.next()).value);
      const steer = pushed.find(
        (message) => message.message.content === 'also',
      );
      controlled.push(lifecycle(threadId, steer.uuid, 'started'));
      controlled.push(result(threadId, [u.turnId, steer.uuid]));
      await flush();
      const from = events.length;
      // The engine opens a turn of its own: its init is recognised as that
      // (a send is refused while it begins), then its reply opens it.
      controlled.push(init(threadId));
      await flush();
      await expect(
        adapter.sendTurn({ threadId, input: 'racing it' }),
      ).rejects.toBeInstanceOf(ProviderTurnInProgressError);
      controlled.push(frame(threadId));
      await flush();
      expect(
        events
          .slice(from)
          .filter((event) => event.method === 'turn.started')
          .map((event) => event.metadata?.trigger),
      ).toEqual(['provider']);
      await adapter.stopSession(threadId);
    });
  });

  test('steerTurn reports a typed turn-ended race when the input queue closed', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-steer-closed',
      modelId: 'claude-sonnet-4-6',
    });
    const turn = await adapter.sendTurn({
      threadId: 'thread-steer-closed',
      input: 'initial',
    });
    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    promptQueue.close();

    await expect(
      adapter.steerTurn('thread-steer-closed', 'too late', turn.turnId),
    ).rejects.toBeInstanceOf(ProviderTurnEndedError);
    await adapter.stopSession('thread-steer-closed');
  });

  test('serializes an image attachment as a native Claude image block', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-image',
      modelId: 'claude-sonnet-4-6',
    });
    await adapter.sendTurn({
      threadId: 'thread-image',
      input: '',
      attachments: [
        {
          kind: 'image',
          name: 'pasted.png',
          mimeType: 'image/png',
          size: 3,
          dataUrl: 'data:image/png;base64,YWJj',
        },
      ],
    });

    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    const queued = await promptQueue[Symbol.asyncIterator]().next();
    expect(queued.value.message.content).toEqual([
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: 'YWJj',
        },
      },
    ]);

    await adapter.stopSession('thread-image');
  });

  test('applies and records a supported model change without restarting the Claude session', async () => {
    const sdkQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(sdkQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-model-change',
      modelId: 'claude-sonnet-4-6',
      modelOptions: { effort: 'medium', approvalMode: 'ask' },
    });
    await iterator.next(); // session.started
    const configured = await iterator.next();
    expect(configured.value).toMatchObject({
      method: 'session.configured',
      metadata: {
        effectiveModel: 'claude-sonnet-4-6',
        effectiveModelOptions: { effort: 'medium' },
      },
    });

    await adapter.sendTurn({
      threadId: 'thread-model-change',
      input: 'Use the stronger model',
      modelId: 'claude-opus-4-6',
      modelOptions: {
        effort: 'high',
        thinking: false,
        fastMode: true,
        autoMode: false,
        approvalMode: 'ask',
        systemPrompt: 'must not be persisted',
      },
    });

    expect(sdkQuery.setModel).toHaveBeenCalledWith('claude-opus-4-6');
    expect(sdkQuery.applyFlagSettings).toHaveBeenCalledWith({
      effortLevel: 'high',
      alwaysThinkingEnabled: false,
      fastMode: true,
      disableAutoMode: 'disable',
    });
    const turnStarted = await iterator.next();
    expect(turnStarted.value).toMatchObject({
      method: 'turn.started',
      metadata: {
        effectiveModel: 'claude-opus-4-6',
        effectiveModelOptions: {
          effort: 'high',
          thinking: false,
          fastMode: true,
          autoMode: false,
        },
      },
    });
    expect(
      turnStarted.value.metadata.effectiveModelOptions.systemPrompt,
    ).toBeUndefined();
    await completeClaudeTurn(sdkQuery, 'thread-model-change', iterator);

    await adapter.sendTurn({
      threadId: 'thread-model-change',
      input: 'Turn Fast mode off and use default effort',
      modelOptions: { fastMode: false, approvalMode: 'ask' },
    });
    expect(sdkQuery.setModel).toHaveBeenCalledTimes(1);
    expect(sdkQuery.applyFlagSettings).toHaveBeenLastCalledWith({
      effortLevel: null,
      alwaysThinkingEnabled: null,
      fastMode: false,
      disableAutoMode: null,
    });
    let resetTurn = await iterator.next();
    while (resetTurn.value?.method !== 'turn.started' && !resetTurn.done) {
      resetTurn = await iterator.next();
    }
    expect(resetTurn.value).toMatchObject({
      method: 'turn.started',
      metadata: { effectiveModel: 'claude-opus-4-6' },
    });
    expect(resetTurn.value.metadata.effectiveModelOptions).toEqual({
      fastMode: false,
    });
    await completeClaudeTurn(sdkQuery, 'thread-model-change', iterator);

    await adapter.sendTurn({
      threadId: 'thread-model-change',
      input: 'Use model defaults',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(sdkQuery.applyFlagSettings).toHaveBeenLastCalledWith({
      fastMode: null,
    });
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: {
        effectiveModel: 'claude-opus-4-6',
        effectiveModelOptions: {},
      },
    });
    await adapter.stopSession('thread-model-change');
  });

  test.each(['split', 'canonical', 'attachment-only'] as const)(
    'queues %s text before native image, PDF and text attachments',
    async (kind) => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-attachments',
      });
      await adapter.sendTurn({
        threadId: 'thread-attachments',
        input: kind === 'attachment-only' ? '' : 'Context Δ\nReview these',
        ...(kind === 'split'
          ? { ambientContext: 'Context Δ', displayInput: 'Review these' }
          : {}),
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 3,
            dataUrl: 'data:image/png;base64,YWJj',
          },
          {
            kind: 'file',
            name: 'pages.pdf',
            mimeType: 'application/pdf',
            size: 5,
            dataUrl: 'data:application/pdf;base64,JVBERi0=',
          },
          {
            kind: 'file',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 5,
            dataUrl: 'data:text/plain;base64,aGVsbG8=',
          },
        ],
      });

      const promptQueue = mockQuery.mock.calls[0][0].prompt;
      const queued = await promptQueue[Symbol.asyncIterator]().next();
      expect(queued.value.message).toEqual({
        role: 'user',
        content: [
          ...(kind === 'split'
            ? [
                { type: 'text', text: 'Context Δ\n' },
                { type: 'text', text: 'Review these' },
              ]
            : kind === 'canonical'
              ? [{ type: 'text', text: 'Context Δ\nReview these' }]
              : []),
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'YWJj',
            },
          },
          {
            type: 'document',
            title: 'pages.pdf',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: 'JVBERi0=',
            },
          },
          {
            type: 'document',
            title: 'notes.txt',
            source: {
              type: 'text',
              media_type: 'text/plain',
              data: 'hello',
            },
          },
        ],
      });

      await adapter.stopSession('thread-attachments');
    },
  );

  test('rejects invalid UTF-8 documents before queuing a Claude prompt', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-invalid-utf8',
    });

    await expect(
      adapter.sendTurn({
        threadId: 'thread-invalid-utf8',
        input: 'Review this',
        attachments: [
          {
            kind: 'file',
            name: 'invalid.txt',
            mimeType: 'text/plain',
            size: 2,
            dataUrl: 'data:text/plain;base64,wyg=',
          },
        ],
      }),
    ).rejects.toThrow('is not valid UTF-8 text');

    const promptQueue = mockQuery.mock.calls[0][0].prompt;
    const nextPrompt = promptQueue[Symbol.asyncIterator]().next();
    await expect(
      Promise.race([
        nextPrompt,
        new Promise((resolve) => setTimeout(() => resolve('empty'), 20)),
      ]),
    ).resolves.toBe('empty');
    await adapter.stopSession('thread-invalid-utf8');
  });

  describe("#1545: a session loads the engine's own settings cascade (accepted gap)", () => {
    // The option is UNSET on purpose, which means the SDK loads all sources —
    // including a workspace's checked-in `.claude/settings.json`, whose
    // `permissions.allow` rules can then run a tool with no Station approval
    // request. That gap is accepted (same-user threat model; narrowing to
    // `['user']` would cost the workspace's CLAUDE.md and its `.mcp.json`
    // servers — see the comment at the call site). These assert ABSENCE rather
    // than a value so that setting it later is a deliberate, visible change
    // rather than something that lands unnoticed: `toBeUndefined()` alone would
    // pass for a key explicitly present as `undefined`, so pin the key too.
    const cases: Array<[string, Record<string, unknown> | undefined]> = [
      ['a plain session', undefined],
      ['an Ask-mode session', { approvalMode: 'ask' }],
      ['a full-access session', { approvalMode: 'never' }],
      ['a plan-mode session', { permissionMode: 'plan' }],
    ];
    for (const [label, modelOptions] of cases) {
      test(`sets no settingSources for ${label}`, async () => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-setting-sources',
          ...(modelOptions?.approvalMode === 'never'
            ? { confinement: 'host' as const }
            : {}),
          cwd: '/workspace/project',
          ...(modelOptions ? { modelOptions } : {}),
        });

        const options = mockQuery.mock.calls[0][0].options as Record<
          string,
          unknown
        >;
        expect('settingSources' in options).toBe(false);
      });
    }

    test('the model-catalog probe still pins settingSources to none at all', async () => {
      // The one Station-owned Claude spawn that DOES narrow: it runs no tools,
      // so its isolation is not the same decision as a session's.
      mockQuery.mockReturnValue(createMockQuery([], []));
      await new ClaudeAdapter().listModelCatalog?.();

      expect(mockQuery.mock.calls[0][0].options.settingSources).toEqual([]);
    });
  });

  test('carries the SDK subagent id on approval requests raised from a child agent', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-subagent',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Bash',
      { command: 'echo hi > out.txt' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-child',
        agentID: 'a40e65cb620cd452b',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value).toMatchObject({
      method: 'request.opened',
      payload: { toolName: 'Bash', agentId: 'a40e65cb620cd452b' },
    });
    await adapter.respondToRequest(
      'thread-subagent',
      opened.value.requestId,
      'decline',
    );
    await expect(permissionPromise).resolves.toMatchObject({
      behavior: 'deny',
    });
    await adapter.stopSession('thread-subagent');
  });

  test('opens and resolves permission requests through canUseTool', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-2',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Read',
      { path: 'a.ts' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-1',
        title: 'Allow read',
        description: 'Claude wants to read a.ts',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value).toMatchObject({
      method: 'request.opened',
      requestType: 'approval',
      // #2316: the SDK's tool_use id rides along, so the transcript binds the
      // card to this exact call (the id `tool.started` carries), not to the
      // newest same-named call.
      payload: { toolName: 'Read', toolCallId: 'tool-use-1' },
    });

    await adapter.respondToRequest(
      'thread-2',
      opened.value.requestId,
      'accept',
    );
    const result = await permissionPromise;
    const resolved = await iterator.next();

    expect(result).toEqual({
      behavior: 'allow',
      updatedInput: { path: 'a.ts' },
      updatedPermissions: undefined,
    });
    expect(resolved.value).toMatchObject({
      method: 'request.resolved',
      status: 'approved',
      // #2880: the Agent SDK's canUseTool reports no delivery.
      acknowledgement: 'none',
    });
  });

  test('acceptForSession grants the whole tool: a later different Bash command auto-allows', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-session-grant',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const firstCall = queryArgs.options.canUseTool(
      'Bash',
      { command: 'git grep -n foo' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-first',
        suggestions: [],
      },
    );
    const opened = await iterator.next();
    expect(opened.value).toMatchObject({ method: 'request.opened' });
    await adapter.respondToRequest(
      'thread-session-grant',
      opened.value.requestId,
      'acceptForSession',
    );
    await expect(firstCall).resolves.toMatchObject({ behavior: 'allow' });
    await iterator.next();

    // A different Bash command must NOT publish another request.opened —
    // race the call against the event stream and require the call to win.
    const secondCall = queryArgs.options.canUseTool(
      'Bash',
      { command: 'git log --oneline -5' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-second',
        suggestions: [],
      },
    );
    const race = await Promise.race([
      secondCall.then((result: PermissionResult) => ({
        kind: 'result',
        result,
      })),
      iterator.next().then((event) => ({ kind: 'event', event })),
    ]);
    expect(race).toMatchObject({
      kind: 'result',
      result: {
        behavior: 'allow',
        updatedInput: { command: 'git log --oneline -5' },
      },
    });
    await adapter.stopSession('thread-session-grant');
  });

  describe('#2915/#2916: a tool-level session grant never answers an escalation', () => {
    /**
     * Drives the adapter's real `canUseTool` and reports whether the call was
     * answered without a prompt (`allowed`) or published a `request.opened`
     * (`prompted`). One `iterator.next()` is kept outstanding across calls, so
     * an event is never swallowed by a race the call won.
     */
    async function grantHarness(
      threadId: string,
      options: {
        modelOptions?: Record<string, unknown>;
        query?: ReturnType<typeof createControlledMockQuery>;
        agent?: {
          slug: string;
          autoApprove?: string[];
          toolServers?: ResolvedAgentToolServer[];
        };
        metadata?: Record<string, unknown>;
        /** #2947: the staged evaluator the PreToolUse hook runs. */
        preToolPolicy?: StagedPreToolPolicyEvaluator;
        /** Deliver the built-in in-process station-browser server. */
        stationBrowser?: boolean;
        /** The `mcp_servers` the engine's init message reports (none: no init). */
        initMcpServers?: Array<{
          name: string;
          status: string;
          source?: string;
        }>;
        logger?: {
          info: (...args: any[]) => void;
          warn: (...args: any[]) => void;
        };
      } = {},
    ) {
      const query =
        options.query ??
        createMockQuery(
          options.initMcpServers
            ? [
                {
                  type: 'system',
                  subtype: 'init',
                  session_id: `${threadId}-engine`,
                  cwd: '/workspace/project',
                  model: 'claude-sonnet-4-6',
                  tools: [],
                  mcp_servers: options.initMcpServers,
                },
              ]
            : [],
        );
      mockQuery.mockReturnValue(query);
      const { preToolPolicy } = options;
      const adapter = new ClaudeAdapter({
        ...(preToolPolicy
          ? { resolvePreToolPolicy: async () => preToolPolicy }
          : {}),
        ...(options.stationBrowser
          ? {
              createInProcessStationBrowser: () => ({
                connect: vi.fn(),
                close: vi.fn(),
              }),
            }
          : {}),
        ...(options.logger ? { logger: options.logger } : {}),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'claude',
        threadId,
        // #2494: full access unconfined is the operator's (`host`) start;
        // an absent confinement is `workspace` and runs it as Auto.
        ...(options.modelOptions?.approvalMode === 'never'
          ? { confinement: 'host' as const }
          : {}),
        ...(options.modelOptions ? { modelOptions: options.modelOptions } : {}),
        ...(options.agent ? { agent: options.agent } : {}),
        ...(options.metadata ? { metadata: options.metadata } : {}),
      });
      await iterator.next();
      await iterator.next();
      // The engine's init publishes its own session.configured.
      if (options.initMcpServers) await iterator.next();
      const queryOptions =
        mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options;
      const canUseTool = queryOptions.canUseTool;
      /**
       * #2947: the adapter's real PreToolUse hook for one call, as the
       * engine runs it before its own permission check.
       */
      const hook = (
        toolName: string,
        toolInput: Record<string, unknown>,
        toolUseId: string,
      ): Promise<unknown> =>
        queryOptions.hooks.PreToolUse[0].hooks[0](
          {
            tool_name: toolName,
            tool_input: toolInput,
            tool_use_id: toolUseId,
          },
          toolUseId,
          { signal: new AbortController().signal },
        );
      let nextEvent = iterator.next();
      let calls = 0;
      /** Events consumed while waiting for a specific one. */
      const seen: any[] = [];
      /** Consumes events until one matches; fails fast (not at the test timeout). */
      const waitFor = async (
        predicate: (event: any) => boolean,
        timeoutMs = 2_000,
      ) => {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const next = await Promise.race([
            nextEvent,
            new Promise<'timeout'>((resolve) => {
              timer = setTimeout(
                () => resolve('timeout'),
                Math.max(0, deadline - Date.now()),
              );
            }),
          ]);
          clearTimeout(timer);
          if (next === 'timeout')
            throw new Error(
              `No matching event within ${timeoutMs}ms; saw ${seen.map((event) => event.method).join(', ')}`,
            );
          const event = next.value;
          nextEvent = iterator.next();
          if (predicate(event)) return event;
          seen.push(event);
        }
      };
      const ask = async (
        toolName: string,
        toolInput: Record<string, unknown>,
        extra: Record<string, unknown> = {},
      ) => {
        calls += 1;
        const call: Promise<PermissionResult> = canUseTool(
          toolName,
          toolInput,
          {
            signal: new AbortController().signal,
            toolUseID: `tool-use-${calls}`,
            ...extra,
          },
        );
        const race = await Promise.race([
          call.then((result) => ({ kind: 'allowed' as const, result })),
          nextEvent.then((event) => ({ kind: 'prompted' as const, event })),
        ]);
        if (race.kind === 'allowed') return { ...race, call };
        nextEvent = iterator.next();
        expect(race.event.value).toMatchObject({
          method: 'request.opened',
          payload: { toolName },
        });
        const answer = async (
          decision: 'accept' | 'acceptForSession' | 'decline',
          context?: { sessionGrantScope?: 'server' | 'rule' | 'all' },
        ) => {
          await adapter.respondToRequest(
            threadId,
            race.event.value.requestId,
            decision,
            context,
          );
          const result = await call;
          // Consume up to the matching `request.resolved`.
          await waitFor((event) => event.method === 'request.resolved');
          return result;
        };
        return { kind: 'prompted' as const, event: race.event.value, answer };
      };
      let frames = 0;
      /**
       * #2932: the ask as the engine sends it. Writes a real `can_use_tool`
       * NDJSON frame to the engine's stdout, waits until the SDK side has
       * read it through the adapter's tap, then calls `canUseTool` with the
       * options the SDK builds from that frame, `requestId` included.
       */
      const askFrame = async (request: ClaudeCanUseToolRequest) => {
        const requestId = `${threadId}-frame-${++frames}`;
        const engine = startFakeClaudeEngine(
          mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options,
        );
        await engine.write(claudeCanUseToolFrame(requestId, request));
        return ask(
          request.tool_name,
          request.input,
          sdkCanUseToolOptions(requestId, request),
        );
      };
      return { adapter, ask, askFrame, hook, query, seen, waitFor };
    }

    /**
     * The ask the engine (the bundled CLI of SDK 0.3.261 and 0.3.278) sends
     * for Read, Glob, Grep or LSP on a path outside the session's working
     * directories: no
     * `blockedPath`, a session `addRules` rule for the directory written
     * `//<abs dir>/**` under the `Read` rule name, and the workingDir reason.
     */
    const outsideDirRead = (dir: string) => ({
      decisionReason: 'Path is outside allowed working directories',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Read', ruleContent: `/${dir}/**` }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    });

    test.each([
      ['Read', (dir: string) => ({ file_path: `${dir}/notes.md` })],
      ['Glob', (dir: string) => ({ pattern: '**/*.ts', path: dir })],
      ['Grep', (dir: string) => ({ pattern: 'TODO', path: dir })],
    ])(
      'a session answer on %s grants the engine its folder rule and Station nothing: a later outside-folder call prompts',
      async (toolName, input) => {
        const { adapter, ask } = await grantHarness(`thread-${toolName}-grant`);
        const first = await ask(
          toolName,
          input('/work/a'),
          outsideDirRead('/work/a'),
        );
        expect(first.kind).toBe('prompted');
        if (first.kind !== 'prompted') throw new Error('unreachable');
        // The folder grant is the engine's: its rule is forwarded for the
        // session, and the engine then reads inside /work/a without asking.
        await expect(first.answer('acceptForSession')).resolves.toEqual({
          behavior: 'allow',
          updatedInput: input('/work/a'),
          updatedPermissions: outsideDirRead('/work/a').suggestions,
        });

        const outside = await ask(
          toolName,
          input('/work/b'),
          outsideDirRead('/work/b'),
        );
        expect(outside.kind).toBe('prompted');
        if (outside.kind === 'prompted') await outside.answer('decline');

        await adapter.stopSession(`thread-${toolName}-grant`);
      },
    );

    test('a session answer to a read covers later reads: every read ask is an escalation', async () => {
      // The engine's own ask-rule and safety-check asks for Read carry no
      // suggestion and no blocked path (the SDK drops the reason's type), so
      // only the read-only rule keeps a session answer from covering them all.
      const { adapter, ask } = await grantHarness('thread-read-no-signal');
      const first = await ask('Read', { file_path: '/work/a/.env' });
      if (first.kind !== 'prompted') throw new Error('expected a prompt');
      await first.answer('acceptForSession');

      // Owner decision (2026-11-16): every Claude read ask is an escalation
      // (the engine allows reads inside the folders itself), so a person's
      // session answer to one covers the later ones.
      const next = await ask('Read', { file_path: '/work/a/.env.local' });
      expect(next.kind).toBe('allowed');

      await adapter.stopSession('thread-read-no-signal');
    });

    test('a session answer on an escalating request mints no tool grant', async () => {
      const { adapter, ask } = await grantHarness('thread-escalation-no-mint');
      // The engine's Bash path check for a read outside the working
      // directories: the blocked path and a session Read rule for its folder.
      const readRule = {
        type: 'addRules',
        rules: [{ toolName: 'Read', ruleContent: '//etc/**' }],
        behavior: 'allow',
        destination: 'session',
      };
      const escalating = await ask(
        'Bash',
        { command: 'cat /etc/hosts' },
        { blockedPath: '/etc/hosts', suggestions: [readRule] },
      );
      if (escalating.kind !== 'prompted') throw new Error('expected a prompt');
      // The folder rule still reaches the engine for the session.
      await expect(
        escalating.answer('acceptForSession'),
      ).resolves.toMatchObject({ updatedPermissions: [readRule] });

      const plain = await ask('Bash', { command: 'git status' });
      expect(plain.kind).toBe('prompted');
      if (plain.kind === 'prompted') await plain.answer('decline');

      await adapter.stopSession('thread-escalation-no-mint');
    });

    test('a tool session answer never forwards a suggested switch into full access', async () => {
      const { adapter, ask } = await grantHarness('thread-tool-no-bypass', {
        modelOptions: { approvalMode: 'ask' },
      });
      const toolRule = {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'git status' }],
        behavior: 'allow',
        destination: 'session',
      };
      const bypass = {
        type: 'setMode',
        mode: 'bypassPermissions',
        destination: 'session',
      };
      const plain = await ask(
        'Bash',
        { command: 'git status' },
        { suggestions: [toolRule, bypass] },
      );
      if (plain.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(plain.answer('acceptForSession')).resolves.toMatchObject({
        behavior: 'allow',
        updatedPermissions: [toolRule],
      });
      await adapter.stopSession('thread-tool-no-bypass');
    });

    test("a file edit's session answer forwards acceptEdits and mints nothing: a later sensitive-file edit prompts", async () => {
      const { adapter, ask } = await grantHarness('thread-edit-mode');
      const acceptEdits = {
        type: 'setMode',
        mode: 'acceptEdits',
        destination: 'session',
      };
      // The engine's ask for a plain edit inside the working directories in
      // default mode: the session acceptEdits mode change.
      const edit = {
        file_path: '/work/a/src/x.ts',
        old_string: 'a',
        new_string: 'b',
      };
      const first = await ask('Edit', edit, { suggestions: [acceptEdits] });
      if (first.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(first.answer('acceptForSession')).resolves.toEqual({
        behavior: 'allow',
        updatedInput: edit,
        updatedPermissions: [acceptEdits],
      });

      // The engine's sensitive-file safety check once in acceptEdits: no
      // suggestion and no blocked path. Station must not answer it.
      const sensitive = await ask(
        'Edit',
        { file_path: '/work/a/.git/config', old_string: 'a', new_string: 'b' },
        {
          decisionReason:
            'Claude requested permissions to edit /work/a/.git/config which is a sensitive file.',
          suggestions: [],
        },
      );
      expect(sensitive.kind).toBe('prompted');
      if (sensitive.kind === 'prompted') await sensitive.answer('decline');

      // The same safety check while still in default mode: acceptEdits only.
      const sensitiveDefault = await ask(
        'Write',
        { file_path: '/work/a/.claude/settings.json', content: '{}' },
        { suggestions: [acceptEdits] },
      );
      expect(sensitiveDefault.kind).toBe('prompted');
      if (sensitiveDefault.kind === 'prompted')
        await sensitiveDefault.answer('decline');

      // A later plain edit reaching Station is not auto-allowed by Station.
      const plainEdit = await ask('Edit', edit, { suggestions: [acceptEdits] });
      expect(plainEdit.kind).toBe('prompted');
      if (plainEdit.kind === 'prompted') await plainEdit.answer('decline');

      await adapter.stopSession('thread-edit-mode');
    });

    test("an edit-mode session answer moves Station's recorded mode with the engine: picking Ask again reaches the engine", async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-mode-sync';
      const { adapter, ask, seen } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'ask' },
        query,
      });
      const acceptEdits = {
        type: 'setMode',
        mode: 'acceptEdits',
        destination: 'session',
      };
      const edit = await ask(
        'Edit',
        { file_path: '/work/a/src/x.ts', old_string: 'a', new_string: 'b' },
        { suggestions: [acceptEdits] },
      );
      if (edit.kind !== 'prompted') throw new Error('expected a prompt');
      await edit.answer('acceptForSession');
      // The composer's applied-mode channel reports the engine's new mode.
      expect(seen).toContainEqual(
        expect.objectContaining({
          method: 'session.configured',
          metadata: { permissionMode: 'acceptEdits', approvalMode: 'auto' },
        }),
      );

      // The server records the answer as an Auto decision, so the next turn
      // carries Auto; the engine already runs it, so nothing is sent.
      await adapter.sendTurn({
        threadId,
        input: 'next',
        modelOptions: { approvalMode: 'auto' },
      });
      expect(query.setPermissionMode).not.toHaveBeenCalled();
      await completeClaudeTurn(query, threadId);

      // Picking Ask again is a real change: the next turn sends it.
      await adapter.sendTurn({
        threadId,
        input: 'again',
        modelOptions: { approvalMode: 'ask' },
      });
      expect(query.setPermissionMode).toHaveBeenCalledTimes(1);
      expect(query.setPermissionMode).toHaveBeenCalledWith('default');

      await adapter.stopSession(threadId);
    });

    test.each([
      ['auto', 'acceptEdits'],
      ['ask', 'default'],
      ['never', 'bypassPermissions'],
    ] as const)(
      'a follow-up turn under %s never pulls the engine out of the plan mode it entered',
      async (approvalMode, _requested) => {
        const query = createControlledMockQuery();
        const threadId = `thread-plan-${approvalMode}`;
        const { adapter, waitFor } = await grantHarness(threadId, {
          modelOptions: { approvalMode },
          query,
        });
        query.push({
          type: 'system',
          subtype: 'status',
          status: null,
          permissionMode: 'plan',
          uuid: 'status-plan',
          session_id: 'claude-session',
        });
        await waitFor(
          (event) =>
            event.method === 'session.configured' &&
            event.metadata?.permissionMode === 'plan',
        );
        // The user's follow-up carries the unchanged posture.
        await adapter.sendTurn({
          threadId,
          input: 'follow-up',
          modelOptions: { approvalMode },
        });
        expect(query.setPermissionMode).not.toHaveBeenCalled();
        await adapter.stopSession(threadId);
      },
    );

    test.each([
      ['ask', undefined, 'default'],
      // The engine reported leaving full access (e.g. after a plan's review),
      // so an edit-mode answer was offered under a never posture.
      ['never', 'default', 'bypassPermissions'],
    ] as const)(
      'an edit-mode answer under %s with no Auto recorded: the next same-posture turn sends the posture back',
      async (approvalMode, reported, expected) => {
        const query = createControlledMockQuery();
        const threadId = `thread-edit-revert-${approvalMode}`;
        const { adapter, ask, waitFor } = await grantHarness(threadId, {
          modelOptions: { approvalMode },
          query,
        });
        if (reported) {
          query.push({
            type: 'system',
            subtype: 'status',
            status: null,
            permissionMode: reported,
            uuid: 'status-reported',
            session_id: 'claude-session',
          });
          await waitFor(
            (event) =>
              event.method === 'session.configured' &&
              event.metadata?.permissionMode === reported,
          );
          await waitFor((event) => event.method === 'extension.notification');
        }
        const edit = await ask(
          'Edit',
          { file_path: '/work/a/x.ts', old_string: 'a', new_string: 'b' },
          {
            suggestions: [
              { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            ],
          },
        );
        if (edit.kind !== 'prompted') throw new Error('expected a prompt');
        await expect(edit.answer('acceptForSession')).resolves.toMatchObject({
          updatedPermissions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        });

        // No Auto was recorded: the turn carries the unchanged posture.
        await adapter.sendTurn({
          threadId,
          input: 'next',
          modelOptions: { approvalMode },
        });
        expect(query.setPermissionMode).toHaveBeenCalledTimes(1);
        expect(query.setPermissionMode).toHaveBeenCalledWith(expected);
        await adapter.stopSession(threadId);
      },
    );

    // Owner decision (2026-11-16): the session answer is offered, but as
    // Station's own tool grant: no engine suggestion is forwarded, so full
    // access is never switched to acceptEdits.
    test('under full access a file edit session answer forwards no mode change', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-edit-bypass';
      const { adapter, ask } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'never' },
        query,
      });
      const input = {
        file_path: '/work/a/.git/config',
        old_string: 'a',
        new_string: 'b',
      };
      const edit = await ask('Edit', input, {
        suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
      });
      if (edit.kind !== 'prompted') throw new Error('expected a prompt');
      expect(edit.event.payload).toMatchObject({
        permissionMode: 'bypassPermissions',
      });
      expect(toolRequestSessionGrantFromPayload(edit.event.payload)).toBe(
        'tool',
      );
      const answered = await edit.answer('acceptForSession');
      expect(answered).toMatchObject({
        behavior: 'allow',
        updatedInput: input,
      });
      expect(
        (answered as { updatedPermissions?: unknown[] }).updatedPermissions ??
          [],
      ).toEqual([]);
      expect(query.setPermissionMode).not.toHaveBeenCalledWith('acceptEdits');
      await adapter.stopSession(threadId);
    });

    test('picking a different posture while the engine is in plan mode is applied', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-plan-repick';
      const { adapter, waitFor } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'auto' },
        query,
      });
      query.push({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'plan',
        uuid: 'status-plan',
        session_id: 'claude-session',
      });
      await waitFor(
        (event) =>
          event.method === 'session.configured' &&
          event.metadata?.permissionMode === 'plan',
      );
      await adapter.sendTurn({
        threadId,
        input: 'follow-up',
        modelOptions: { approvalMode: 'ask' },
      });
      expect(query.setPermissionMode).toHaveBeenCalledWith('default');
      await adapter.stopSession(threadId);
    });

    test('an unchanged engine mode report publishes nothing', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-mode-noop';
      const { adapter, waitFor, seen } = await grantHarness(threadId, {
        query,
      });
      const status = (permissionMode: string, uuid: string) => ({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode,
        uuid,
        session_id: 'claude-session',
      });
      query.push(status('plan', 'status-1'));
      query.push(status('plan', 'status-2'));
      query.push(status('default', 'status-3'));
      await waitFor(
        (event) =>
          event.method === 'session.configured' &&
          event.metadata?.permissionMode === 'default',
      );
      expect(
        seen.filter(
          (event) =>
            event.method === 'session.configured' &&
            event.metadata?.permissionMode === 'plan',
        ),
      ).toHaveLength(1);
      await adapter.stopSession(threadId);
    });

    test('in plan mode a file edit session answer forwards no mode change', async () => {
      const query = createControlledMockQuery();
      const threadId = 'thread-plan-edit';
      const { adapter, ask, waitFor } = await grantHarness(threadId, { query });
      // The engine reports entering plan mode (its own EnterPlanMode).
      query.push({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'plan',
        uuid: 'status-plan',
        session_id: 'claude-session',
      });
      await waitFor(
        (event) =>
          event.method === 'session.configured' &&
          event.metadata?.permissionMode === 'plan',
      );
      await waitFor((event) => event.method === 'extension.notification');

      // A sensitive-file safety check in plan mode still suggests acceptEdits.
      const input = {
        file_path: '/work/a/.git/config',
        old_string: 'a',
        new_string: 'b',
      };
      const sensitive = await ask('Edit', input, {
        suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
      });
      if (sensitive.kind !== 'prompted') throw new Error('expected a prompt');
      expect(sensitive.event.payload).toMatchObject({ permissionMode: 'plan' });
      // Owner decision (2026-11-16): offered as Station's own tool grant,
      // which forwards nothing, so plan mode is never left by it.
      const answered = await sensitive.answer('acceptForSession');
      expect(answered).toMatchObject({
        behavior: 'allow',
        updatedInput: input,
      });
      expect(
        (answered as { updatedPermissions?: unknown[] }).updatedPermissions ??
          [],
      ).toEqual([]);

      await adapter.stopSession(threadId);
    });

    test('a folder grant forwards only the directory, and an ask with nothing to forward is answered once', async () => {
      const { adapter, ask } = await grantHarness('thread-folder-forward');
      // The engine's Edit ask outside the working directories: a session
      // acceptEdits mode change and the directory. Only the directory goes.
      const edit = await ask(
        'Edit',
        { file_path: '/work/b/x.ts', old_string: 'a', new_string: 'b' },
        {
          decisionReason: 'Path is outside allowed working directories',
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            {
              type: 'addDirectories',
              directories: ['/work/b'],
              destination: 'session',
            },
          ],
        },
      );
      if (edit.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(edit.answer('acceptForSession')).resolves.toMatchObject({
        updatedPermissions: [
          {
            type: 'addDirectories',
            directories: ['/work/b'],
            destination: 'session',
          },
        ],
      });

      // A Bash redirect writing outside the working directories: the blocked
      // path, the directory and acceptEdits. Only the directory goes.
      const redirect = await ask(
        'Bash',
        { command: 'echo done > /work/b/out.txt' },
        {
          blockedPath: '/work/b/out.txt',
          suggestions: [
            {
              type: 'addDirectories',
              directories: ['/work/b'],
              destination: 'session',
            },
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        },
      );
      if (redirect.kind !== 'prompted') throw new Error('expected a prompt');
      await expect(redirect.answer('acceptForSession')).resolves.toMatchObject({
        updatedPermissions: [
          {
            type: 'addDirectories',
            directories: ['/work/b'],
            destination: 'session',
          },
        ],
      });

      const ruleForced = await ask(
        'Bash',
        { command: 'git push' },
        {
          matchedAskRule: {
            source: 'userSettings',
            toolName: 'Bash',
            ruleContent: 'git push:*',
          },
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
        },
      );
      if (ruleForced.kind !== 'prompted') throw new Error('expected a prompt');
      // The surfaces compute the same grant from the published payload.
      expect(ruleForced.event.payload).toMatchObject({
        matchedAskRule: { source: 'userSettings', toolName: 'Bash' },
      });
      // Owner decision (2026-11-16): an escalation with nothing to forward
      // offers Station's own tool grant. It forwards none of the engine's
      // rules, and it answers the tool's later escalations.
      const answered = await ruleForced.answer('acceptForSession');
      expect(answered).toMatchObject({
        behavior: 'allow',
        updatedInput: { command: 'git push' },
      });
      expect(
        (answered as { updatedPermissions?: unknown[] }).updatedPermissions ??
          [],
      ).toEqual([]);
      const again = await ask(
        'Bash',
        { command: 'git push --tags' },
        { matchedAskRule: { source: 'userSettings', toolName: 'Bash' } },
      );
      expect(again.kind).toBe('allowed');

      await adapter.stopSession('thread-folder-forward');
    });

    test('a folder rule suggestion is an escalation even for a tool Station does not classify as read-only', async () => {
      // "NotebookRead" stands for a later engine's read tool that the
      // read-only list does not name yet; the ask shape is the engine's own.
      const { adapter, ask } = await grantHarness('thread-folder-rule');
      const grant = await ask('NotebookRead', {
        notebook_path: '/work/a/x.ipynb',
      });
      if (grant.kind !== 'prompted') throw new Error('expected a prompt');
      await grant.answer('acceptForSession');

      const outside = await ask(
        'NotebookRead',
        { notebook_path: '/work/b/y.ipynb' },
        outsideDirRead('/work/b'),
      );
      expect(outside.kind).toBe('prompted');
      if (outside.kind === 'prompted') await outside.answer('decline');

      await adapter.stopSession('thread-folder-rule');
    });

    test('a directory widening or a rule-forced ask is never answered by a tool grant', async () => {
      const { adapter, ask } = await grantHarness('thread-other-escalations');
      const grant = await ask('Bash', { command: 'git status' });
      if (grant.kind !== 'prompted') throw new Error('expected a prompt');
      await grant.answer('acceptForSession');

      // Positive control: an ordinary, different Bash call is covered, also
      // when the engine suggests a command rule (not a folder).
      await expect(
        ask('Bash', { command: 'git log -1' }),
      ).resolves.toMatchObject({ kind: 'allowed' });
      await expect(
        ask(
          'Bash',
          { command: 'npm run build' },
          {
            suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Bash', ruleContent: 'npm run build:*' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        ),
      ).resolves.toMatchObject({ kind: 'allowed' });

      const widening = await ask(
        'Bash',
        { command: 'ls ../other' },
        {
          suggestions: [
            {
              type: 'addDirectories',
              directories: ['/work/other'],
              destination: 'session',
            },
          ],
        },
      );
      expect(widening.kind).toBe('prompted');
      if (widening.kind === 'prompted') await widening.answer('decline');

      // A blocked path with no suggestion (e.g. a safety check).
      const blocked = await ask(
        'Bash',
        { command: 'cat < ~/.ssh/config' },
        { blockedPath: '/home/user/.ssh/config' },
      );
      expect(blocked.kind).toBe('prompted');
      if (blocked.kind === 'prompted') await blocked.answer('decline');

      const ruleForced = await ask(
        'Bash',
        { command: 'git push' },
        {
          matchedAskRule: {
            source: 'userSettings',
            toolName: 'Bash',
            ruleContent: 'git push:*',
          },
        },
      );
      expect(ruleForced.kind).toBe('prompted');
      if (ruleForced.kind === 'prompted') await ruleForced.answer('decline');

      await adapter.stopSession('thread-other-escalations');
    });

    describe("#2933: an agent's autoApprove pattern never answers an escalation or a plan exit", () => {
      const everything = { slug: 'engine-lab', autoApprove: ['*'] };

      test('a plain matching call is still auto-approved (positive control)', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-plain', {
          agent: everything,
        });
        await expect(
          ask('Bash', { command: 'git status' }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        // A plain edit in default mode suggests only acceptEdits; the
        // pattern answers it for this call and forwards nothing.
        await expect(
          ask(
            'Edit',
            { file_path: '/work/a/x.ts', old_string: 'a', new_string: 'b' },
            {
              suggestions: [
                {
                  type: 'setMode',
                  mode: 'acceptEdits',
                  destination: 'session',
                },
              ],
            },
          ),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: {
            behavior: 'allow',
            updatedInput: {
              file_path: '/work/a/x.ts',
              old_string: 'a',
              new_string: 'b',
            },
          },
        });
        await adapter.stopSession('thread-auto-plain');
      });

      test('ExitPlanMode prompts', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-plan', {
          agent: everything,
        });
        const exit = await ask(
          'ExitPlanMode',
          { plan: 'Step 1' },
          {
            suggestions: [
              { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            ],
          },
        );
        expect(exit.kind).toBe('prompted');
        if (exit.kind === 'prompted') await exit.answer('decline');
        await adapter.stopSession('thread-auto-plan');
      });

      test('a Read outside the working directories prompts', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-outside', {
          agent: everything,
        });
        // The engine's real shape: a session Read(//dir/**) rule, no
        // blockedPath.
        const outside = await ask(
          'Read',
          { file_path: '/work/b/notes.md' },
          outsideDirRead('/work/b'),
        );
        expect(outside.kind).toBe('prompted');
        if (outside.kind === 'prompted') await outside.answer('decline');
        await adapter.stopSession('thread-auto-outside');
      });

      test('a rule-forced ask (matchedAskRule) prompts', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-ask-rule', {
          agent: everything,
        });
        const ruleForced = await ask(
          'Bash',
          { command: 'git push' },
          {
            matchedAskRule: {
              source: 'userSettings',
              toolName: 'Bash',
              ruleContent: 'git push:*',
            },
          },
        );
        expect(ruleForced.kind).toBe('prompted');
        if (ruleForced.kind === 'prompted') await ruleForced.answer('decline');
        await adapter.stopSession('thread-auto-ask-rule');
      });

      test('a delegated child that may not grant approvals is denied an escalation fail-fast, never prompted', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-child', {
          agent: everything,
          metadata: {
            delegation: {
              mode: 'isolated-child',
              depth: 1,
              maxDepth: 2,
              parentAgentSlug: 'parent',
              rootAgentSlug: 'parent',
              denyApprovals: true,
            },
          },
        });
        // Positive control: a plain call is still allowed.
        await expect(
          ask('Bash', { command: 'git status' }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        for (const [toolName, toolInput, extra] of [
          [
            'Read',
            { file_path: '/work/b/notes.md' },
            outsideDirRead('/work/b'),
          ],
          ['ExitPlanMode', { plan: 'Step 1' }, {}],
          // A valid harness question (#3021): nobody can answer the child's
          // question card either.
          [
            'AskUserQuestion',
            {
              questions: [
                {
                  question: 'Where should we deploy?',
                  header: 'Target',
                  multiSelect: false,
                  options: [
                    { label: 'Staging', description: 'Try first' },
                    { label: 'Production', description: 'Release' },
                  ],
                },
              ],
            },
            {},
          ],
          // #2932: the engine's sandbox network-host ask and its sandbox
          // override are escalations too, so the `*` pattern does not
          // answer them and the child is denied rather than prompted.
          [
            'SandboxNetworkAccess',
            { host: 'api.example.com' },
            {
              description: 'Allow network connection to api.example.com?',
              suggestions: [
                {
                  type: 'addRules',
                  rules: [
                    {
                      toolName: 'WebFetch',
                      ruleContent: 'domain:api.example.com',
                    },
                  ],
                  behavior: 'allow',
                  destination: 'localSettings',
                },
              ],
            },
          ],
          [
            'Bash',
            {
              command: 'curl https://example.com',
              dangerouslyDisableSandbox: true,
            },
            { decisionReason: 'dangerouslyDisableSandbox' },
          ],
        ] as const) {
          // `allowed` here means the call settled without a request.opened.
          const outcome = await ask(toolName, toolInput, extra);
          expect(outcome.kind).toBe('allowed');
          if (outcome.kind !== 'allowed') throw new Error('unreachable');
          expect(outcome.result).toEqual({
            behavior: 'deny',
            message: expect.stringContaining(
              'delegated child sessions cannot grant approvals',
            ),
          });
        }
        // A question Station cannot render is refused for its format first.
        const malformed = await ask('AskUserQuestion', { questions: 'nope' });
        expect(malformed.kind).toBe('allowed');
        if (malformed.kind !== 'allowed') throw new Error('unreachable');
        expect(malformed.result).toEqual({
          behavior: 'deny',
          message: 'This question format is not supported.',
        });
        await adapter.stopSession('thread-auto-child');
      });

      test('a directory widening, a blocked path and a read with no signal prompt', async () => {
        const { adapter, ask } = await grantHarness('thread-auto-other', {
          agent: everything,
        });
        const widening = await ask(
          'Edit',
          { file_path: '/work/b/x.ts', old_string: 'a', new_string: 'b' },
          {
            suggestions: [
              {
                type: 'addDirectories',
                directories: ['/work/b'],
                destination: 'session',
              },
              { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            ],
          },
        );
        expect(widening.kind).toBe('prompted');
        if (widening.kind === 'prompted') await widening.answer('decline');

        const blocked = await ask(
          'Bash',
          { command: 'cat /etc/hosts' },
          { blockedPath: '/etc/hosts' },
        );
        expect(blocked.kind).toBe('prompted');
        if (blocked.kind === 'prompted') await blocked.answer('decline');

        // The engine allows reads inside the working directories itself, so
        // a Read it asks about is an ask rule or a safety check (the SDK
        // drops the reason's type).
        const safety = await ask('Read', { file_path: '/work/a/.env' });
        expect(safety.kind).toBe('prompted');
        if (safety.kind === 'prompted') await safety.answer('decline');
        await adapter.stopSession('thread-auto-other');
      });
    });

    describe('#2947: an approval-guardian allow never answers an escalation or a plan exit', () => {
      /**
       * The staged evaluator as station-runtime.ts composes it for Claude,
       * with no autoApprove pattern, and a guardian whose verdict the test
       * sets. Only the guardian's model call is replaced.
       */
      function guardianPolicy(
        decision: 'allow' | 'deny' | 'defer',
        mode: 'review' | 'enforce' = 'enforce',
        currentTurnInteractive = false,
      ) {
        const reviewToolCall = vi.fn(async () => ({
          decision,
          reason: `guardian says ${decision}`,
        }));
        const evaluator = createStagedPreToolPolicyEvaluator({
          spec: { name: 'engine-lab' },
          toolNameMapping: new Map(),
          isGranted: () => false,
          approvalGuardian: {
            isEnabled: () => true,
            getMode: () => mode,
            readConversation: () => ({
              ...NO_PERSON_INTENT,
              currentTurnInteractive,
            }),
            reviewToolCall,
          },
          logger: { info: vi.fn(), warn: vi.fn() },
        } as any);
        return { evaluator, reviewToolCall };
      }
      const agent = { slug: 'engine-lab' };
      /** The engine's ask for a Read outside the working directories. */
      const outsideRead = (toolUseId: string): ClaudeCanUseToolRequest => ({
        tool_name: 'Read',
        display_name: 'Read',
        input: { file_path: '/elsewhere/notes.md' },
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Read', ruleContent: '//elsewhere/**' }],
            behavior: 'allow',
            destination: 'session',
          },
        ],
        decision_reason: 'Path is outside allowed working directories',
        decision_reason_type: 'workingDir',
        tool_use_id: toolUseId,
      });
      /** The ordinary ask for a single Bash command no rule matched. */
      const plainBash = (
        command: string,
        toolUseId: string,
      ): ClaudeCanUseToolRequest => ({
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command },
        description: command,
        decision_reason: 'This command requires approval',
        decision_reason_type: 'other',
        tool_use_id: toolUseId,
      });
      const childDelegation = {
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent',
          rootAgentSlug: 'parent',
          denyApprovals: true,
        },
      };

      test('a plain call the guardian allows runs without a prompt, on one review (positive control)', async () => {
        const { evaluator, reviewToolCall } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-plain',
          { agent, preToolPolicy: evaluator },
        );
        // The hook states no opinion: the engine runs its own checks.
        await expect(
          hook('Bash', { command: 'git status' }, 'toolu_plain'),
        ).resolves.toEqual({ continue: true });
        await expect(
          askFrame(plainBash('git status', 'toolu_plain')),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: {
            behavior: 'allow',
            updatedInput: { command: 'git status' },
          },
        });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);
        expect(reviewToolCall).toHaveBeenCalledWith(
          expect.objectContaining({
            toolName: 'Bash',
            toolArgs: { command: 'git status' },
          }),
        );

        // The allow is for that one call: a call the guardian never reviewed
        // prompts, and so does a second ask under the same id.
        for (const toolUseId of ['toolu_unreviewed', 'toolu_plain']) {
          const other = await askFrame(plainBash('git log', toolUseId));
          expect(other.kind).toBe('prompted');
          if (other.kind === 'prompted') await other.answer('decline');
        }
        // Nor does it carry to another tool under the same id.
        await hook('Bash', { command: 'git diff' }, 'toolu_shared');
        const otherTool = await askFrame({
          tool_name: 'mcp__github__create_issue',
          input: { title: 'x' },
          tool_use_id: 'toolu_shared',
        });
        expect(otherTool.kind).toBe('prompted');
        if (otherTool.kind === 'prompted') await otherTool.answer('decline');
        await adapter.stopSession('thread-guardian-plain');
      });

      /** What the adapter logs when it does not apply a guardian allow. */
      const NOT_APPLIED =
        'Approval guardian allow not applied; the request goes to a person';
      /** A plain file edit inside the working directories, default mode. */
      const plainEdit = (toolUseId: string): ClaudeCanUseToolRequest => ({
        tool_name: 'Edit',
        display_name: 'Edit',
        input: { file_path: '/work/a/x.ts', old_string: 'a', new_string: 'b' },
        permission_suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
        tool_use_id: toolUseId,
      });

      test('the allow is bound to the input the guardian reviewed: a different input prompts and consumes it', async () => {
        const { evaluator } = guardianPolicy('allow');
        const logger = { info: vi.fn(), warn: vi.fn() };
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-input',
          { agent, preToolPolicy: evaluator, logger },
        );
        // Another PreToolUse hook rewrote the command after the guardian
        // reviewed it: the engine asks about an input nobody reviewed.
        await hook('Bash', { command: 'git status' }, 'toolu_rewritten');
        const rewritten = await askFrame(
          plainBash('git push --force', 'toolu_rewritten'),
        );
        expect(rewritten.kind).toBe('prompted');
        if (rewritten.kind === 'prompted') await rewritten.answer('decline');
        expect(logger.info).toHaveBeenCalledWith(NOT_APPLIED, {
          toolName: 'Bash',
          threadId: 'thread-guardian-input',
          reason: 'the input changed after the guardian reviewed it',
        });
        // The entry is gone: the reviewed input under that id prompts too.
        const replay = await askFrame(
          plainBash('git status', 'toolu_rewritten'),
        );
        expect(replay.kind).toBe('prompted');
        if (replay.kind === 'prompted') await replay.answer('decline');

        // Key order is no difference (positive control).
        await hook(
          'mcp__github__create_issue',
          { title: 'x', labels: { b: 1, a: [2, { d: 3, c: 4 }] } },
          'toolu_reordered',
        );
        await expect(
          askFrame({
            tool_name: 'mcp__github__create_issue',
            input: { labels: { a: [2, { c: 4, d: 3 }], b: 1 }, title: 'x' },
            tool_use_id: 'toolu_reordered',
          }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await adapter.stopSession('thread-guardian-input');
      });

      test('an allow under an empty tool-use id is never kept', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-empty-id',
          { agent, preToolPolicy: evaluator },
        );
        await hook('Bash', { command: 'git status' }, '');
        const asked = await askFrame(plainBash('git status', ''));
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');
        await adapter.stopSession('thread-guardian-empty-id');
      });

      test('a guardian-allowed AskUserQuestion still opens the question card', async () => {
        const { evaluator } = guardianPolicy('allow');
        const logger = { info: vi.fn(), warn: vi.fn() };
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-question',
          { agent, preToolPolicy: evaluator, logger },
        );
        const input = {
          questions: [
            {
              question: 'Where should we deploy?',
              header: 'Target',
              multiSelect: false,
              options: [
                { label: 'Staging', description: 'Try first' },
                { label: 'Production', description: 'Release' },
              ],
            },
          ],
        };
        await expect(
          hook('AskUserQuestion', input, 'toolu_question'),
        ).resolves.toEqual({ continue: true });
        const question = await askFrame({
          tool_name: 'AskUserQuestion',
          input,
          requires_user_interaction: true,
          tool_use_id: 'toolu_question',
        });
        if (question.kind !== 'prompted') throw new Error('expected a prompt');
        expect(question.event).toMatchObject({
          title: 'The agent has questions for you',
          payload: { inputRequest: expect.anything() },
        });
        expect(logger.info).toHaveBeenCalledWith(
          NOT_APPLIED,
          expect.objectContaining({
            toolName: 'AskUserQuestion',
            reason: 'the request is a question for a person',
          }),
        );
        // Stopping the session settles the open card.
        await adapter.stopSession('thread-guardian-question');
      });

      test('a file edit asked in plan mode prompts; the same edit in default mode is allowed', async () => {
        const { evaluator } = guardianPolicy('allow');
        const logger = { info: vi.fn(), warn: vi.fn() };
        const plan = await grantHarness('thread-guardian-plan-edit', {
          agent,
          preToolPolicy: evaluator,
          modelOptions: { permissionMode: 'plan' },
          logger,
        });
        await plan.hook('Edit', plainEdit('x').input, 'toolu_plan_edit');
        const edit = await plan.askFrame(plainEdit('toolu_plan_edit'));
        if (edit.kind !== 'prompted') throw new Error('expected a prompt');
        expect(edit.event.payload).toMatchObject({ permissionMode: 'plan' });
        expect(logger.info).toHaveBeenCalledWith(
          NOT_APPLIED,
          expect.objectContaining({
            toolName: 'Edit',
            reason: 'the request is an escalation or a plan exit',
          }),
        );
        await edit.answer('decline');
        await plan.adapter.stopSession('thread-guardian-plan-edit');

        // Positive control: only the mode differs.
        const normal = await grantHarness('thread-guardian-default-edit', {
          agent,
          preToolPolicy: evaluator,
        });
        await normal.hook('Edit', plainEdit('x').input, 'toolu_edit');
        await expect(
          normal.askFrame(plainEdit('toolu_edit')),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await normal.adapter.stopSession('thread-guardian-default-edit');
      });

      test('an ask whose frame was not read prompts', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, ask, hook } = await grantHarness(
          'thread-guardian-no-frame',
          { agent, preToolPolicy: evaluator },
        );
        await hook('Bash', { command: 'git status' }, 'toolu_no_frame');
        // The ordinary options, under a request id no frame carried.
        const missing = await ask(
          'Bash',
          { command: 'git status' },
          sdkCanUseToolOptions(
            'never-on-stdout',
            plainBash('git status', 'toolu_no_frame'),
          ),
        );
        if (missing.kind !== 'prompted') throw new Error('expected a prompt');
        expect(missing.event.payload.claudeAsk).toBeNull();
        await missing.answer('decline');
        await adapter.stopSession('thread-guardian-no-frame');
      });

      test('a chained Bash command the guardian allows is allowed (known behaviour: the #2932 chained-command gap)', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-chain',
          { agent, preToolPolicy: evaluator },
        );
        const command = 'make build && git push origin main';
        const chain = (toolUseId: string): ClaudeCanUseToolRequest => ({
          tool_name: 'Bash',
          display_name: 'Bash',
          input: { command },
          description: command,
          decision_reason_type: 'subcommandResults',
          tool_use_id: toolUseId,
        });
        await hook('Bash', { command }, 'toolu_chain');
        await expect(askFrame(chain('toolu_chain'))).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        // A safety check on any part still prompts.
        await hook('Bash', { command }, 'toolu_chain_safety');
        const safety = await askFrame({
          ...chain('toolu_chain_safety'),
          classifier_approvable: false,
        });
        expect(safety.kind).toBe('prompted');
        if (safety.kind === 'prompted') await safety.answer('decline');
        await adapter.stopSession('thread-guardian-chain');
      });

      test('an unselected MCP tool is denied at the hook before the guardian, and no allow is kept for it (#3155)', async () => {
        const { evaluator, reviewToolCall } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-mcp-unselected',
          {
            agent: {
              slug: 'engine-lab',
              toolServers: [
                {
                  id: 'weather',
                  transport: 'stdio',
                  command: process.execPath,
                  allowedTools: ['read'],
                  toolNames: ['read', 'write'],
                },
              ],
            },
            preToolPolicy: evaluator,
          },
        );
        await expect(
          hook('mcp__weather__write', { city: 'Oslo' }, 'toolu_unselected'),
        ).resolves.toMatchObject({
          hookSpecificOutput: {
            permissionDecision: 'deny',
            permissionDecisionReason: 'Tool not selected for this agent.',
          },
        });
        expect(reviewToolCall).not.toHaveBeenCalled();
        // Were the engine to ask about it anyway, nothing answers for it.
        const asked = await askFrame({
          tool_name: 'mcp__weather__write',
          input: { city: 'Oslo' },
          tool_use_id: 'toolu_unselected',
        });
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');

        // Positive control: a selected tool goes to the guardian, whose
        // allow answers the plain ask.
        await expect(
          hook('mcp__weather__read', { city: 'Oslo' }, 'toolu_selected'),
        ).resolves.toEqual({ continue: true });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);
        await expect(
          askFrame({
            tool_name: 'mcp__weather__read',
            input: { city: 'Oslo' },
            tool_use_id: 'toolu_selected',
          }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await adapter.stopSession('thread-guardian-mcp-unselected');
      });

      test('at most 256 unanswered allows are kept: the oldest is dropped and prompts', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-bound',
          { agent, preToolPolicy: evaluator },
        );
        // The engine allows most calls itself and never asks about them, so
        // their allows are never consumed. 257 of them: one over the bound.
        for (let index = 0; index <= 256; index += 1) {
          await hook('Bash', { command: 'git status' }, `toolu_${index}`);
        }
        const dropped = await askFrame(plainBash('git status', 'toolu_0'));
        expect(dropped.kind).toBe('prompted');
        if (dropped.kind === 'prompted') await dropped.answer('decline');
        for (const kept of ['toolu_1', 'toolu_256']) {
          await expect(
            askFrame(plainBash('git status', kept)),
          ).resolves.toMatchObject({
            kind: 'allowed',
            result: { behavior: 'allow' },
          });
        }
        await adapter.stopSession('thread-guardian-bound');
      });

      test('a Read outside the working directories prompts', async () => {
        const { evaluator, reviewToolCall } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-outside',
          { agent, preToolPolicy: evaluator },
        );
        // A hook allow would skip the engine's working-directory check, so
        // this ask would never be raised at all.
        await expect(
          hook('Read', { file_path: '/elsewhere/notes.md' }, 'toolu_read'),
        ).resolves.toEqual({ continue: true });
        expect(reviewToolCall).toHaveBeenCalledTimes(1);
        const outside = await askFrame(outsideRead('toolu_read'));
        if (outside.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(outside.event.payload),
        ).toBe('read-folder');
        await outside.answer('decline');
        await adapter.stopSession('thread-guardian-outside');
      });

      test('ExitPlanMode prompts', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-plan',
          { agent, preToolPolicy: evaluator },
        );
        await expect(
          hook('ExitPlanMode', { plan: 'Step 1' }, 'toolu_plan'),
        ).resolves.toEqual({ continue: true });
        const exit = await askFrame({
          tool_name: 'ExitPlanMode',
          input: { plan: 'Step 1' },
          requires_user_interaction: true,
          tool_use_id: 'toolu_plan',
        });
        expect(exit.kind).toBe('prompted');
        if (exit.kind === 'prompted') await exit.answer('decline');
        await adapter.stopSession('thread-guardian-plan');
      });

      test('a guardian deny still denies at the hook, and leaves no allow behind', async () => {
        const { evaluator } = guardianPolicy('deny');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-deny',
          { agent, preToolPolicy: evaluator },
        );
        await expect(
          hook('Bash', { command: 'rm -rf build' }, 'toolu_deny'),
        ).resolves.toMatchObject({
          continue: false,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              'was denied by the approval guardian',
            ),
          },
        });
        const asked = await askFrame(plainBash('rm -rf build', 'toolu_deny'));
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');
        await adapter.stopSession('thread-guardian-deny');
      });

      test('a guardian defer leaves the call to the person', async () => {
        const { evaluator } = guardianPolicy('defer', 'enforce', true);
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-defer',
          { agent, preToolPolicy: evaluator },
        );
        await expect(
          hook('Bash', { command: 'git push' }, 'toolu_defer'),
        ).resolves.toEqual({ continue: true });
        const asked = await askFrame(plainBash('git push', 'toolu_defer'));
        expect(asked.kind).toBe('prompted');
        if (asked.kind === 'prompted') await asked.answer('decline');
        await adapter.stopSession('thread-guardian-defer');
      });

      test('an unattended enforce guardian defer denies in the Claude hook', async () => {
        const { evaluator } = guardianPolicy('defer');
        const threadId = 'thread-guardian-unattended-defer';
        const { adapter, hook } = await grantHarness(threadId, {
          agent,
          preToolPolicy: evaluator,
        });
        await expect(
          hook('Bash', { command: 'git status' }, 'toolu_unattended_defer'),
        ).resolves.toMatchObject({
          continue: false,
          hookSpecificOutput: {
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              'nobody is present to decide',
            ),
          },
        });
        await adapter.stopSession(threadId);
      });

      test('a delegated child that may not grant approvals keeps a guardian-allowed plain call and is denied an escalation fail-fast', async () => {
        const { evaluator } = guardianPolicy('allow');
        const { adapter, askFrame, hook } = await grantHarness(
          'thread-guardian-child',
          { agent, preToolPolicy: evaluator, metadata: childDelegation },
        );
        await hook('Bash', { command: 'git status' }, 'toolu_child_plain');
        await expect(
          askFrame(plainBash('git status', 'toolu_child_plain')),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await hook('Read', { file_path: '/elsewhere/notes.md' }, 'toolu_child');
        // `allowed` here means the call settled without a request.opened.
        const outside = await askFrame(outsideRead('toolu_child'));
        expect(outside.kind).toBe('allowed');
        if (outside.kind !== 'allowed') throw new Error('unreachable');
        expect(outside.result).toEqual({
          behavior: 'deny',
          message: expect.stringContaining(
            'delegated child sessions cannot grant approvals',
          ),
        });
        await adapter.stopSession('thread-guardian-child');
      });
    });

    describe('#2932: engine escalation signals always reach a person', () => {
      const everything = { slug: 'engine-lab', autoApprove: ['*'] };
      /**
       * The sandbox network ask exactly as Claude Code 2.1.278 (as 2.1.261)
       * sends it
       * (`createSandboxAskCallback`): tool `SandboxNetworkAccess`, input
       * `{host}`, a `WebFetch(domain:<host>)` allow rule suggested for
       * `localSettings`, the description, and no title or reason.
       */
      const networkAsk = (host: string) =>
        [
          'SandboxNetworkAccess',
          { host },
          {
            displayName: 'SandboxNetworkAccess',
            description: `Allow network connection to ${host}?`,
            suggestions: [
              {
                type: 'addRules',
                rules: [
                  { toolName: 'WebFetch', ruleContent: `domain:${host}` },
                ],
                behavior: 'allow',
                destination: 'localSettings',
              },
            ],
          },
        ] as const;
      /**
       * The sandbox override: Bash with `dangerouslyDisableSandbox: true`,
       * reason type `sandboxOverride` (dropped by the SDK) and reason text
       * `dangerouslyDisableSandbox`, with no suggestions.
       */
      const sandboxOverride = [
        'Bash',
        {
          command: 'curl https://example.com',
          dangerouslyDisableSandbox: true,
        },
        { decisionReason: 'dangerouslyDisableSandbox' },
      ] as const;
      /** The MCP organization ceiling (`effectiveMaxPermission: 'ask'`). */
      const orgCeiling = [
        'mcp__github__create_issue',
        { title: 'x' },
        {
          decisionReason: 'Your organization requires approval for this tool',
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'mcp__github__create_issue' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
          ],
        },
      ] as const;

      test('a network-host ask offers no session option, and a session answer grants no later host', async () => {
        const { adapter, ask } = await grantHarness('thread-network');
        const first = await ask(...networkAsk('api.example.com'));
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.title).toBe(
          'Allow network access to api.example.com',
        );
        // The surfaces read the payload and offer no session option.
        expect(
          toolRequestStrictSessionGrantFromPayload(first.event.payload),
        ).toBe('none');
        // A session answer is a one-call accept: nothing is forwarded, so
        // the engine's localSettings rule is never written.
        await expect(first.answer('acceptForSession')).resolves.toEqual({
          behavior: 'allow',
          updatedInput: { host: 'api.example.com' },
          updatedPermissions: undefined,
        });

        const second = await ask(...networkAsk('evil.example.net'));
        expect(second.kind).toBe('prompted');
        if (second.kind === 'prompted') await second.answer('decline');
        await adapter.stopSession('thread-network');
      });

      test('a network-host ask names only a plain host in its title', async () => {
        const { adapter, ask } = await grantHarness('thread-network-title');
        const odd = await ask(...networkAsk('evil‮.example "x"'));
        if (odd.kind !== 'prompted') throw new Error('expected a prompt');
        expect(odd.event.title).toBe(
          'Allow network access to an unrecognised host',
        );
        await odd.answer('decline');
        const long = await ask(...networkAsk(`${'a'.repeat(200)}.example.com`));
        if (long.kind !== 'prompted') throw new Error('expected a prompt');
        expect(long.event.title).toBe(
          `Allow network access to …${`${'a'.repeat(200)}.example.com`.slice(-119)}`,
        );
        await long.answer('decline');
        await adapter.stopSession('thread-network-title');
      });

      test.each([
        ['a zero-width space', 'git​hub.com'],
        ['a bidi override', '‮github.com'],
        ['a soft hyphen', 'github.com­'],
        ['a NUL', 'github.com\u0000.evil.net'],
      ])(
        'a host carrying %s is never shown as a cleaned-up host',
        async (_case, host) => {
          const { adapter, ask } = await grantHarness('thread-network-hidden');
          const hidden = await ask(...networkAsk(host));
          if (hidden.kind !== 'prompted') throw new Error('expected a prompt');
          expect(hidden.event.title).toBe(
            'Allow network access to an unrecognised host',
          );
          await hidden.answer('decline');
          await adapter.stopSession('thread-network-hidden');
        },
      );

      test('engine description and reason text are published sanitised; the reason literals are unchanged', async () => {
        for (const literal of [
          'dangerouslyDisableSandbox',
          'requiresUserInteraction',
          'Your organization requires approval for this tool',
        ])
          expect(claudeRequestDisplayText(literal)).toBe(literal);

        const { adapter, ask } = await grantHarness('thread-reason-text');
        const ceiling = await ask(...orgCeiling);
        if (ceiling.kind !== 'prompted') throw new Error('expected a prompt');
        expect(ceiling.event.payload.decisionReason).toBe(
          'Your organization requires approval for this tool',
        );
        await ceiling.answer('decline');

        const [, , network] = networkAsk('api.example.com');
        const escaped = await ask(
          'SandboxNetworkAccess',
          { host: 'api.example.com' },
          {
            ...network,
            description: 'Allow network connection\u001b[31m to\nevil.example‮?',
          },
        );
        if (escaped.kind !== 'prompted') throw new Error('expected a prompt');
        expect(escaped.event.description).toBe(
          'Allow network connection to evil.example?',
        );
        await escaped.answer('decline');

        const prose = await ask(
          'Bash',
          { command: 'cat .env' },
          {
            decisionReason:
              '\u001b[1mCommand reads\u001b[0m a sensitive\u0007 file\u001b]8;;x\u0007',
          },
        );
        if (prose.kind !== 'prompted') throw new Error('expected a prompt');
        expect(prose.event.payload.decisionReason).toBe(
          'Command reads a sensitive file',
        );
        await prose.answer('decline');
        await adapter.stopSession('thread-reason-text');
      });

      test("a question card keeps its own title over the engine's title", async () => {
        const { adapter, ask } = await grantHarness('thread-question-title');
        // Positive control: any other request shows the engine's title.
        const bash = await ask(
          'Bash',
          { command: 'git status' },
          { title: 'Claude wants to run git status' },
        );
        if (bash.kind !== 'prompted') throw new Error('expected a prompt');
        expect(bash.event.title).toBe('Claude wants to run git status');
        await bash.answer('decline');

        const question = await ask(
          'AskUserQuestion',
          {
            questions: [
              {
                question: 'Where should we deploy?',
                header: 'Target',
                multiSelect: false,
                options: [
                  { label: 'Staging', description: 'Try first' },
                  { label: 'Production', description: 'Release' },
                ],
              },
            ],
          },
          { title: 'Claude wants to ask a question' },
        );
        if (question.kind !== 'prompted') throw new Error('expected a prompt');
        expect(question.event.title).toBe('The agent has questions for you');
        // Left unanswered: stopping the session settles it.
        await adapter.stopSession('thread-question-title');
      });

      test('a sandbox override prompts under a Bash session grant, which still answers a plain Bash call (positive control)', async () => {
        const { adapter, ask } = await grantHarness('thread-override-grant');
        const mint = await ask('Bash', { command: 'git status' });
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(
          ask('Bash', { command: 'git log' }),
        ).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });

        const override = await ask(...sandboxOverride);
        expect(override.kind).toBe('prompted');
        if (override.kind !== 'prompted') throw new Error('unreachable');
        expect(override.event.payload).toMatchObject({
          decisionReason: 'dangerouslyDisableSandbox',
        });
        expect(
          toolRequestStrictSessionGrantFromPayload(override.event.payload),
        ).toBe('none');
        await override.answer('decline');
        await adapter.stopSession('thread-override-grant');
      });

      test('a sandbox-disabled call prompts under a Bash grant when another check raised the ask', async () => {
        // The engine's Bash `checkPermissions` returns an earlier check's ask
        // before its own sandboxOverride one, so the input flag can arrive
        // with a different reason. The flag alone must keep the prompt.
        const { adapter, ask } = await grantHarness('thread-override-input');
        const mint = await ask('Bash', { command: 'git status' });
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');

        const override = await ask(
          'Bash',
          {
            command: 'curl https://example.com',
            dangerouslyDisableSandbox: true,
          },
          { decisionReason: 'Command contains a network request' },
        );
        expect(override.kind).toBe('prompted');
        if (override.kind === 'prompted') await override.answer('decline');
        await adapter.stopSession('thread-override-input');
      });

      test('the org-ceiling MCP ask prompts under a grant for that tool', async () => {
        const { adapter, ask } = await grantHarness('thread-org-grant');
        const mint = await ask('mcp__github__create_issue', { title: 'a' });
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(
          ask('mcp__github__create_issue', { title: 'b' }),
        ).resolves.toMatchObject({ kind: 'allowed' });

        const ceiling = await ask(...orgCeiling);
        expect(ceiling.kind).toBe('prompted');
        if (ceiling.kind === 'prompted') await ceiling.answer('decline');
        await adapter.stopSession('thread-org-grant');
      });

      test("autoApprove '*' answers none of them", async () => {
        const { adapter, ask } = await grantHarness('thread-escalation-auto', {
          agent: everything,
        });
        // Positive control: a plain Bash call is auto-approved.
        await expect(
          ask('Bash', { command: 'git status' }),
        ).resolves.toMatchObject({ kind: 'allowed' });
        const requests: ReadonlyArray<
          readonly [string, Record<string, unknown>, Record<string, unknown>]
        > = [
          networkAsk('api.example.com'),
          sandboxOverride,
          orgCeiling,
          [
            'Bash',
            { command: 'open .' },
            { decisionReason: 'requiresUserInteraction' },
          ],
        ];
        for (const request of requests) {
          const [toolName, toolInput, extra] = request;
          const outcome = await ask(toolName, toolInput, extra);
          expect(outcome.kind, request[0]).toBe('prompted');
          if (outcome.kind === 'prompted') await outcome.answer('decline');
        }
        await adapter.stopSession('thread-escalation-auto');
      });

      test.each([
        ['suppressAlwaysAllowRule'],
        ['defaultToNo'],
        ['requiresUserInteraction'],
      ])(
        'an ask flagged %s by the engine prompts under a Bash grant and carries the flag',
        async (flag) => {
          const threadId = `thread-flag-${flag}`;
          const { adapter, ask } = await grantHarness(threadId);
          const mint = await ask('Bash', { command: 'git status' });
          if (mint.kind !== 'prompted') throw new Error('expected a prompt');
          await mint.answer('acceptForSession');

          const flagged = await ask(
            'Bash',
            { command: 'git status' },
            { [flag]: true },
          );
          expect(flagged.kind).toBe('prompted');
          if (flagged.kind !== 'prompted') throw new Error('unreachable');
          expect(flagged.event.payload).toMatchObject({ [flag]: true });
          await flagged.answer('decline');
          await adapter.stopSession(threadId);
        },
      );
    });

    describe("#2932 part 2: the engine's structured reason, read from its can_use_tool frame", () => {
      const everything = { slug: 'engine-lab', autoApprove: ['*'] };
      // Frames as Claude Code 2.1.278 writes them (its `can_use_tool`
      // request builder; undefined fields are absent).
      /** An ordinary Bash ask: no rule matched (`bashMissKind: no-rule-match`). */
      const bashOrdinary = (command: string): ClaudeCanUseToolRequest => ({
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command },
        description: command,
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: `${command}:*` }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        decision_reason: 'This command requires approval',
        decision_reason_type: 'other',
        tool_use_id: 'toolu_bash',
      });
      /** A Bash safety check that requires manual approval. */
      const bashSafetyCheck: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: 'sleep 600 &' },
        description: 'sleep 600 &',
        decision_reason:
          'This command uses the `&` background operator, which defers execution past approval-time safety checks. Approve only if you trust it.',
        decision_reason_type: 'safetyCheck',
        classifier_approvable: false,
        tool_use_id: 'toolu_bash',
      };
      /** A `permissions.ask` rule such as `Bash(git push:*)`: no reason text. */
      const bashAskRule: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: 'git push' },
        description: 'git push',
        decision_reason_type: 'rule',
        tool_use_id: 'toolu_bash',
      };
      /**
       * A compound command of ordinary parts: its parts' reasons are not
       * sent, and nothing on the frame speaks of any of them.
       */
      const bashCompound: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: 'git add -A && git push' },
        description: 'git add -A && git push',
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [
              { toolName: 'Bash', ruleContent: 'git add:*' },
              { toolName: 'Bash', ruleContent: 'git push:*' },
            ],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        decision_reason_type: 'subcommandResults',
        tool_use_id: 'toolu_bash',
      };
      /**
       * Compound commands the frame says something about. The first three
       * are what 2.1.278 sets for a part: `classifier_approvable` when any
       * part raised a safety check (here with the reason text withheld, as
       * for the outside-reads circuit breaker), `matched_ask_rule` for a
       * prefix ask rule, and the nested safety warning as `decision_reason`.
       * The last two are the #2915 signals a part's path check leaves: the
       * session `Read` rule of a pipeline part that reads outside the
       * working directories, and a blocked path.
       */
      const compoundEscalations: ReadonlyArray<
        readonly [string, ClaudeCanUseToolRequest]
      > = [
        [
          'compound with classifier_approvable',
          { ...bashCompound, classifier_approvable: false },
        ],
        [
          'compound with matched_ask_rule',
          {
            ...bashCompound,
            matched_ask_rule: {
              source: 'projectSettings',
              tool_name: 'Bash',
              rule_content: 'git push:*',
            },
          },
        ],
        [
          'compound with a directory suggestion',
          {
            ...bashCompound,
            input: { command: 'cat /etc/hosts | head' },
            description: 'cat /etc/hosts | head',
            permission_suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Read', ruleContent: '//etc/**' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        ],
        [
          'compound with blocked_path',
          { ...bashCompound, blocked_path: '/outside/f' },
        ],
      ];
      /** An otherwise ordinary ask the engine marked as a safety check. */
      const bashFlaggedOrdinary: ClaudeCanUseToolRequest = {
        ...bashOrdinary('git status'),
        classifier_approvable: true,
      };
      /**
       * PowerShell wraps even a single ordinary command in
       * `subcommandResults`, with no reason text, exactly as it wraps a
       * command with a security warning.
       */
      const powerShellOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'PowerShell',
        display_name: 'PowerShell',
        input: { command: 'Get-ChildItem' },
        description: 'Get-ChildItem',
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'PowerShell', ruleContent: 'Get-ChildItem:*' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        decision_reason_type: 'subcommandResults',
        tool_use_id: 'toolu_ps',
      };
      /** A sandbox override; part 1's input flag and literal mark it too. */
      const bashSandboxOverride: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: {
          command: 'curl https://example.com',
          dangerouslyDisableSandbox: true,
        },
        description: 'curl https://example.com',
        decision_reason: 'dangerouslyDisableSandbox',
        decision_reason_type: 'sandboxOverride',
        tool_use_id: 'toolu_bash',
      };
      /**
       * Claude's Bash command-analysis warnings, verbatim from a real
       * Station event log: type `other`, no suggestions. Plain calls (owner
       * decision): a whole-tool grant checks no prefix rule.
       */
      const bashWarning = (
        decision_reason: string,
        command = 'cd ../other && git status',
      ): ClaudeCanUseToolRequest => ({
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command },
        description: command,
        permission_suggestions: [],
        decision_reason,
        decision_reason_type: 'other',
        tool_use_id: 'toolu_bash',
      });
      const BASH_WARNINGS = [
        "A variable in this command can't be checked before it runs",
        'Contains brace with quote character (expansion obfuscation)',
        'Tilde in assignment value — bash may expand at assignment time',
        'This command changes directory before running a version-control command, which can pick up untrusted hooks or repository configuration from the target directory. Approve only if you trust it.',
      ];
      /** `other` with a reason that is not the ordinary one. */
      const bashShellOperators: ClaudeCanUseToolRequest = {
        tool_name: 'Bash',
        display_name: 'Bash',
        input: { command: '(cd /tmp && rm -rf build)' },
        description: '(cd /tmp && rm -rf build)',
        decision_reason:
          'This command uses shell operators that require approval for safety',
        decision_reason_type: 'other',
        tool_use_id: 'toolu_bash',
      };
      /** An ordinary MCP ask carries no reason at all. */
      const mcpOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'mcp__github__create_issue',
        mcp_server: { name: 'github', source: 'user' },
        display_name: 'github - create_issue (MCP)',
        input: { title: 'x' },
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'mcp__github__create_issue' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
        tool_use_id: 'toolu_mcp',
      };
      const webFetchSuggestions = [
        {
          type: 'addRules',
          destination: 'localSettings',
          rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }],
          behavior: 'allow',
        },
      ];
      /** An ordinary WebFetch ask carries no reason either. */
      const webFetchOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'WebFetch',
        display_name: 'WebFetch',
        input: { url: 'https://example.com/a', prompt: 'summarise' },
        permission_suggestions: webFetchSuggestions,
        tool_use_id: 'toolu_fetch',
      };
      /**
       * A `WebFetch(domain:example.com)` ask rule: identical on the
       * `canUseTool` callback to the ordinary ask above; only the frame's
       * reason type differs.
       */
      const webFetchAskRule: ClaudeCanUseToolRequest = {
        ...webFetchOrdinary,
        decision_reason_type: 'rule',
      };
      const acceptEdits = [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ];
      /** A plain edit inside the working directories: no reason. */
      const editOrdinary: ClaudeCanUseToolRequest = {
        tool_name: 'Edit',
        display_name: 'Edit',
        input: {
          file_path: '/repo/src/a.ts',
          old_string: 'a',
          new_string: 'b',
        },
        permission_suggestions: acceptEdits,
        tool_use_id: 'toolu_edit',
      };
      /** The sensitive-file check, which suggests the same mode change. */
      const editSensitiveFile: ClaudeCanUseToolRequest = {
        tool_name: 'Edit',
        display_name: 'Edit',
        input: {
          file_path: '/repo/.git/config',
          old_string: 'a',
          new_string: 'b',
        },
        permission_suggestions: acceptEdits,
        decision_reason:
          'Claude requested permissions to edit /repo/.git/config which is a sensitive file.',
        decision_reason_type: 'safetyCheck',
        classifier_approvable: true,
        tool_use_id: 'toolu_edit',
      };

      const expectPrompt = async (
        outcome: Awaited<
          ReturnType<Awaited<ReturnType<typeof grantHarness>>['ask']>
        >,
        label: string,
      ) => {
        expect(outcome.kind, label).toBe('prompted');
        if (outcome.kind !== 'prompted') throw new Error('unreachable');
        // The surfaces compute the same answer from the published payload.
        expect(
          toolRequestStrictSessionGrantFromPayload(outcome.event.payload),
          label,
        ).toBe('none');
        await outcome.answer('decline');
        return outcome.event;
      };

      test('a Bash session grant answers an ordinary Bash ask and an ordinary compound command, and never a safety check, an ask rule, a sandbox override or other safety prose', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-bash');
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(mint.event.payload).toMatchObject({
          decisionReason: 'This command requires approval',
          claudeAsk: { decisionReasonType: 'other' },
        });
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('tool');
        await mint.answer('acceptForSession');

        // Positive control: the grant answers the next ordinary Bash ask.
        await expect(askFrame(bashOrdinary('git log'))).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });

        const safety = await expectPrompt(
          await askFrame(bashSafetyCheck),
          'safetyCheck',
        );
        expect(safety.payload.claudeAsk).toEqual({
          decisionReasonType: 'safetyCheck',
          classifierApprovable: false,
        });
        const rule = await expectPrompt(await askFrame(bashAskRule), 'rule');
        expect(rule.payload.claudeAsk).toEqual({ decisionReasonType: 'rule' });
        expect(rule.payload).not.toHaveProperty('decisionReason');
        // A compound command with no signal about its parts is a plain call.
        await expect(askFrame(bashCompound)).resolves.toMatchObject({
          kind: 'allowed',
          result: { behavior: 'allow' },
        });
        await expectPrompt(
          await askFrame(bashSandboxOverride),
          'sandboxOverride',
        );
        // Owner decision: Bash `other` prose is a command-analysis warning,
        // which the whole-tool grant answers.
        await expect(askFrame(bashShellOperators)).resolves.toMatchObject({
          kind: 'allowed',
        });

        // The grant is intact after all of them.
        await expect(askFrame(bashOrdinary('git diff'))).resolves.toMatchObject(
          { kind: 'allowed' },
        );
        await adapter.stopSession('thread-frame-bash');
      });

      test("a Bash grant answers Claude's command-analysis warnings and still prompts for a blocked path", async () => {
        const { adapter, askFrame } = await grantHarness(
          'thread-frame-warnings',
        );
        // Before the grant, a warning ask prompts and offers the whole tool.
        const first = await askFrame(bashWarning(BASH_WARNINGS[0]));
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.payload).toMatchObject({
          decisionReason: BASH_WARNINGS[0],
          claudeAsk: { decisionReasonType: 'other' },
        });
        expect(
          toolRequestStrictSessionGrantFromPayload(first.event.payload),
        ).toBe('tool');
        await first.answer('decline');

        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');

        // Each warning, and a chained command carrying one, is answered
        // with no `request.opened`.
        for (const reason of BASH_WARNINGS)
          await expect(
            askFrame(bashWarning(reason)),
            reason,
          ).resolves.toMatchObject({
            kind: 'allowed',
            result: { behavior: 'allow' },
          });
        await expect(
          askFrame({ ...bashCompound, decision_reason: BASH_WARNINGS[0] }),
        ).resolves.toMatchObject({ kind: 'allowed' });

        // A path outside the workspace still prompts under the grant.
        await expectPrompt(
          await askFrame({
            ...bashWarning(BASH_WARNINGS[0], 'cat /outside/f'),
            blocked_path: '/outside/f',
          }),
          'blocked path',
        );
        await adapter.stopSession('thread-frame-warnings');
      });

      describe("the command-prefix answer (sessionGrantScope: 'rule')", () => {
        const RULE = { sessionGrantScope: 'rule' as const };
        /** As the live probe against SDK 0.3.304 saw it: a prefix suggestion. */
        const npmLs: ClaudeCanUseToolRequest = {
          tool_name: 'Bash',
          display_name: 'Bash',
          input: { command: 'npm ls react' },
          description: 'npm ls react',
          permission_suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'npm ls *' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
          decision_reason: 'This command requires approval',
          decision_reason_type: 'other',
          tool_use_id: 'toolu_npm',
        };

        test('forwards only the Bash prefix rule for the session and mints no tool grant', async () => {
          const { adapter, askFrame } = await grantHarness('thread-rule-scope');
          const asked = await askFrame(npmLs);
          if (asked.kind !== 'prompted') throw new Error('expected a prompt');
          expect(toolRequestRuleGrantFromPayload(asked.event.payload)).toEqual({
            rules: ['npm ls *'],
            label: 'Allow "npm ls *" for this session',
          });
          await expect(asked.answer('acceptForSession', RULE)).resolves.toEqual(
            {
              behavior: 'allow',
              updatedInput: { command: 'npm ls react' },
              updatedPermissions: [
                {
                  type: 'addRules',
                  rules: [{ toolName: 'Bash', ruleContent: 'npm ls *' }],
                  behavior: 'allow',
                  destination: 'session',
                },
              ],
            },
          );
          // No Station tool grant: a different Bash command still prompts.
          const next = await askFrame(bashOrdinary('git log'));
          expect(next.kind).toBe('prompted');
          if (next.kind === 'prompted') await next.answer('decline');
          await adapter.stopSession('thread-rule-scope');
        });

        test('a rule answer to a request that offered no prefix is a one-call accept', async () => {
          const { adapter, askFrame } =
            await grantHarness('thread-rule-forged');
          // An exact-command suggestion offers no prefix choice.
          const exact = await askFrame({
            ...npmLs,
            input: { command: 'npm --version' },
            permission_suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }],
                behavior: 'allow',
                destination: 'localSettings',
              },
            ],
          });
          if (exact.kind !== 'prompted') throw new Error('expected a prompt');
          expect(
            toolRequestRuleGrantFromPayload(exact.event.payload),
          ).toBeUndefined();
          await expect(exact.answer('acceptForSession', RULE)).resolves.toEqual(
            {
              behavior: 'allow',
              updatedInput: { command: 'npm --version' },
              updatedPermissions: undefined,
            },
          );
          // Nothing was minted: the next Bash call prompts.
          const next = await askFrame(bashOrdinary('git log'));
          expect(next.kind).toBe('prompted');
          if (next.kind === 'prompted') await next.answer('decline');
          await adapter.stopSession('thread-rule-forged');
        });

        test('a rule answer forwards no prefix the person was not shown (three prefixes)', async () => {
          const { adapter, askFrame } = await grantHarness(
            'thread-rule-unshown',
          );
          const three = await askFrame({
            ...npmLs,
            permission_suggestions: ['npm ls *', 'npm pkg *', 'rm *'].map(
              (ruleContent) => ({
                type: 'addRules' as const,
                rules: [{ toolName: 'Bash', ruleContent }],
                behavior: 'allow' as const,
                destination: 'localSettings' as const,
              }),
            ),
          });
          if (three.kind !== 'prompted') throw new Error('expected a prompt');
          // Too many prefixes for a short label: no prefix choice offered.
          expect(
            toolRequestRuleGrantFromPayload(three.event.payload),
          ).toBeUndefined();
          await expect(three.answer('acceptForSession', RULE)).resolves.toEqual(
            {
              behavior: 'allow',
              updatedInput: { command: 'npm ls react' },
              updatedPermissions: undefined,
            },
          );
          await adapter.stopSession('thread-rule-unshown');
        });
      });

      test('an ask whose frame was never recorded prompts under a Bash grant, and its payload says so', async () => {
        const { adapter, ask, askFrame } = await grantHarness(
          'thread-frame-missing',
        );
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(askFrame(bashOrdinary('git log'))).resolves.toMatchObject({
          kind: 'allowed',
        });

        // The same ordinary options, with a request id no frame carried.
        const missing = await ask(
          'Bash',
          { command: 'git log' },
          sdkCanUseToolOptions('never-on-stdout', bashOrdinary('git log')),
        );
        const event = await expectPrompt(missing, 'missing record');
        expect(event.payload.claudeAsk).toBeNull();

        // A record is consumed on read: replaying a request id reads as
        // missing too.
        const frame = bashOrdinary('git show');
        const engine = startFakeClaudeEngine(
          mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options,
        );
        await engine.write(claudeCanUseToolFrame('used-twice', frame));
        await expect(
          ask('Bash', frame.input, sdkCanUseToolOptions('used-twice', frame)),
        ).resolves.toMatchObject({ kind: 'allowed' });
        await expectPrompt(
          await ask(
            'Bash',
            frame.input,
            sdkCanUseToolOptions('used-twice', frame),
          ),
          'record already consumed',
        );
        await adapter.stopSession('thread-frame-missing');
      });

      test('a Bash grant answers a compound command only when the frame shows nothing about its parts', async () => {
        const { adapter, askFrame } = await grantHarness(
          'thread-frame-compound',
        );
        // A compound command can mint the grant too.
        const mint = await askFrame(bashCompound);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('tool');
        await mint.answer('acceptForSession');
        await expect(askFrame(bashCompound)).resolves.toMatchObject({
          kind: 'allowed',
        });

        for (const [label, frame] of compoundEscalations) {
          const outcome = await askFrame(frame);
          expect(outcome.kind, label).toBe('prompted');
          if (outcome.kind !== 'prompted') throw new Error('unreachable');
          // Only a directory suggestion leaves a session option, the folder.
          expect(
            toolRequestStrictSessionGrantFromPayload(outcome.event.payload),
            label,
          ).toBe(
            label === 'compound with a directory suggestion'
              ? 'read-folder'
              : 'none',
          );
          await outcome.answer('decline');
        }
        await expectPrompt(
          await askFrame(bashFlaggedOrdinary),
          'ordinary ask flagged classifier_approvable',
        );
        await adapter.stopSession('thread-frame-compound');
      });

      describe('frames captured from Claude Code 2.1.278 for chained Bash commands', () => {
        // Real request bodies from live turns (see the fixture's _comment).
        // The `plain` cases pin the gap the docs state: the engine sends
        // nothing about the part's ask rule or outside write, so a Bash
        // grant answers the chain. The `prompts` cases are guarantees.
        const captured = JSON.parse(
          readFileSync(
            new URL(
              './fixtures/claude-2.1.278-chained-bash-asks.json',
              import.meta.url,
            ),
            'utf8',
          ),
        ) as {
          cases: Array<{
            name: string;
            what: string;
            stationVerdictUnderBashGrant: 'plain' | 'prompts';
            request: ClaudeCanUseToolRequest;
          }>;
        };

        test('the fixture holds both verdicts', () => {
          const verdicts = captured.cases.map(
            (entry) => entry.stationVerdictUnderBashGrant,
          );
          expect(
            verdicts.filter((verdict) => verdict === 'plain'),
          ).toHaveLength(6);
          expect(
            verdicts.filter((verdict) => verdict === 'prompts'),
          ).toHaveLength(4);
        });

        test.each(captured.cases.map((entry) => [entry.name, entry] as const))(
          '%s',
          async (name, entry) => {
            const threadId = `thread-captured-${name}`;
            const { adapter, askFrame } = await grantHarness(threadId);
            const mint = await askFrame(bashOrdinary('git status'));
            if (mint.kind !== 'prompted') throw new Error('expected a prompt');
            await mint.answer('acceptForSession');

            const outcome = await askFrame(entry.request);
            expect(outcome.kind, entry.what).toBe(
              entry.stationVerdictUnderBashGrant === 'plain'
                ? 'allowed'
                : 'prompted',
            );
            if (outcome.kind === 'prompted') {
              // No prompting case offers a Bash tool grant.
              expect(
                toolRequestStrictSessionGrantFromPayload(outcome.event.payload),
              ).not.toBe('tool');
              await outcome.answer('decline');
            }
            await adapter.stopSession(threadId);
          },
        );
      });

      test('every PowerShell ask prompts: the engine wraps an ordinary command and a security warning alike in subcommandResults', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-ps');
        const mint = await askFrame(powerShellOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(mint.event.payload.claudeAsk).toEqual({
          decisionReasonType: 'subcommandResults',
        });
        // Nothing tells an ordinary PowerShell command from one with a
        // security warning, so every PowerShell ask is an escalation.
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('none');
        // Owner decision (2026-11-16): the session option is still offered,
        // and a person's answer to an escalation covers the tool's later
        // escalations, a safety check included.
        expect(toolRequestSessionGrantFromPayload(mint.event.payload)).toBe(
          'tool',
        );
        await mint.answer('acceptForSession');
        await expect(askFrame(powerShellOrdinary)).resolves.toMatchObject({
          kind: 'allowed',
        });
        await expect(
          askFrame({ ...powerShellOrdinary, classifier_approvable: true }),
        ).resolves.toMatchObject({ kind: 'allowed' });
        await adapter.stopSession('thread-frame-ps');
      });

      // The other half of the owner decision: a grant given on a plain call
      // never answers an escalation of the same tool.
      test('a Bash grant given on an ordinary command still prompts for a safety check', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-plain');
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expectPrompt(
          await askFrame({
            ...bashOrdinary('rm -rf build'),
            classifier_approvable: true,
          }),
          'Bash safety check under a plain grant',
        );
        await adapter.stopSession('thread-frame-plain');
      });

      test('a Bash ask whose frame carries no reason type prompts under a Bash grant: the engine always sends one', async () => {
        const { adapter, askFrame } = await grantHarness(
          'thread-frame-untyped',
        );
        const mint = await askFrame(bashOrdinary('git status'));
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        await expect(askFrame(bashOrdinary('git log'))).resolves.toMatchObject({
          kind: 'allowed',
        });

        // The ordinary frame as an engine that no longer sent the field
        // would write it.
        const { decision_reason_type: _dropped, ...untyped } =
          bashOrdinary('git log');
        const event = await expectPrompt(
          await askFrame(untyped as ClaudeCanUseToolRequest),
          'no reason type',
        );
        expect(event.payload.claudeAsk).toEqual({});
        await adapter.stopSession('thread-frame-untyped');
      });

      test("autoApprove '*' answers the ordinary asks and none of the escalations, a missing record included", async () => {
        const threadId = 'thread-frame-auto';
        const instance = '7933b9c9-5c4f-4b17-8721-1b02262075b7';
        const resolve = createSessionAgentResolver({
          loadAgentSpec: async () => ({
            name: 'Reviewer',
            prompt: 'Review changes.',
            tools: {
              mcpServers: ['github'],
              mcpMode: 'add',
              mcpServerInstances: { github: instance },
              autoApprove: everything.autoApprove,
            },
          }),
          resolveToolServer: async (id) => ({
            id,
            kind: 'mcp',
            transport: 'streamable-http',
            endpoint: 'http://fixture.test/mcp',
          }),
          toolServerInstanceId: () => instance,
          resolveSkillDir: async () => null,
        });
        const { agent } = await resolve({
          provider: 'claude',
          threadId,
          metadata: { agentSlug: everything.slug },
        });
        const { adapter, ask, askFrame } = await grantHarness(threadId, {
          agent,
        });
        const reviewedMcp: ClaudeCanUseToolRequest = {
          ...mcpOrdinary,
          mcp_server: { name: 'github', source: 'dynamic' },
        };
        // Positive controls: ordinary Bash, reviewed MCP, WebFetch and Edit asks.
        for (const ordinary of [
          bashOrdinary('git status'),
          bashCompound,
          reviewedMcp,
          webFetchOrdinary,
          editOrdinary,
        ])
          await expect(
            askFrame(ordinary),
            ordinary.tool_name,
          ).resolves.toMatchObject({ kind: 'allowed' });

        for (const [label, frame] of [
          // Only a person's own session answer covers a Bash
          // command-analysis warning; a pattern leaves it to a person.
          ['shell operators warning', bashShellOperators],
          ['variable warning', bashWarning(BASH_WARNINGS[0])],
          [
            'chained command warning',
            { ...bashCompound, decision_reason: BASH_WARNINGS[1] },
          ],
          ['safetyCheck', bashSafetyCheck],
          ['rule', bashAskRule],
          ...compoundEscalations,
          ['engine-owned MCP with the same name', mcpOrdinary],
          ['PowerShell ordinary ask', powerShellOrdinary],
          [
            'ordinary ask with a decision reason code',
            {
              ...bashOrdinary('git status'),
              decision_reason_code: 'memory_paused',
            },
          ],
          ['ordinary ask flagged classifier_approvable', bashFlaggedOrdinary],
          ['sandboxOverride', bashSandboxOverride],
          ['WebFetch ask rule', webFetchAskRule],
          ['sensitive-file edit', editSensitiveFile],
        ] as const) {
          const outcome = await askFrame(frame);
          expect(outcome.kind, label).toBe('prompted');
          if (outcome.kind === 'prompted') await outcome.answer('decline');
        }

        const missing = await ask(
          'Bash',
          { command: 'git status' },
          sdkCanUseToolOptions('never-on-stdout', bashOrdinary('git status')),
        );
        expect(missing.kind, 'missing record').toBe('prompted');
        if (missing.kind === 'prompted') await missing.answer('decline');
        // A tool whose ordinary ask carries no reason type: only the
        // missing record makes this one prompt.
        const missingMcp = await ask(
          reviewedMcp.tool_name,
          reviewedMcp.input,
          sdkCanUseToolOptions('never-on-stdout-mcp', reviewedMcp),
        );
        expect(missingMcp.kind, 'missing MCP record').toBe('prompted');
        if (missingMcp.kind === 'prompted') await missingMcp.answer('decline');
        await adapter.stopSession('thread-frame-auto');
      });

      test('a WebFetch ask rule prompts under a WebFetch grant that answers the ordinary ask', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-fetch');
        const mint = await askFrame(webFetchOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(mint.event.payload.claudeAsk).toEqual({});
        await mint.answer('acceptForSession');
        await expect(askFrame(webFetchOrdinary)).resolves.toMatchObject({
          kind: 'allowed',
        });
        await expectPrompt(await askFrame(webFetchAskRule), 'ask rule');
        await adapter.stopSession('thread-frame-fetch');
      });

      test('an MCP grant still answers the ordinary MCP ask, which carries no reason', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-mcp');
        const mint = await askFrame(mcpOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(mint.event.payload),
        ).toBe('tool');
        await mint.answer('acceptForSession');
        await expect(askFrame(mcpOrdinary)).resolves.toMatchObject({
          kind: 'allowed',
        });
        await adapter.stopSession('thread-frame-mcp');
      });

      test('the #2915 grants hold: a plain edit offers edit-mode, a sensitive-file check offers nothing, and folder asks keep their folder option', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-edit');
        const plain = await askFrame(editOrdinary);
        if (plain.kind !== 'prompted') throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(plain.event.payload),
        ).toBe('edit-mode');
        await plain.answer('decline');

        // Before part 2 this offered "Auto-accept file edits" (#2932).
        await expectPrompt(
          await askFrame(editSensitiveFile),
          'sensitive-file edit',
        );

        const outsideEdit = await askFrame({
          tool_name: 'Edit',
          display_name: 'Edit',
          input: {
            file_path: '/elsewhere/a.ts',
            old_string: 'a',
            new_string: 'b',
          },
          permission_suggestions: [
            ...acceptEdits,
            {
              type: 'addDirectories',
              directories: ['/elsewhere'],
              destination: 'session',
            },
          ],
          decision_reason: 'Path is outside allowed working directories',
          decision_reason_type: 'workingDir',
          tool_use_id: 'toolu_edit',
        });
        if (outsideEdit.kind !== 'prompted')
          throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(outsideEdit.event.payload),
        ).toBe('folder');
        await outsideEdit.answer('decline');

        const outsideRead = await askFrame({
          tool_name: 'Read',
          display_name: 'Read',
          input: { file_path: '/elsewhere/notes.md' },
          permission_suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Read', ruleContent: '//elsewhere/**' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
          decision_reason: 'Path is outside allowed working directories',
          decision_reason_type: 'workingDir',
          tool_use_id: 'toolu_read',
        });
        if (outsideRead.kind !== 'prompted')
          throw new Error('expected a prompt');
        expect(
          toolRequestStrictSessionGrantFromPayload(outsideRead.event.payload),
        ).toBe('read-folder');
        await outsideRead.answer('decline');
        await adapter.stopSession('thread-frame-edit');
      });

      test('requires_user_interaction, which the SDK drops, is read from the frame', async () => {
        const { adapter, askFrame } = await grantHarness('thread-frame-rui');
        const mint = await askFrame(mcpOrdinary);
        if (mint.kind !== 'prompted') throw new Error('expected a prompt');
        await mint.answer('acceptForSession');
        const flagged = await askFrame({
          ...mcpOrdinary,
          requires_user_interaction: true,
        });
        expect(flagged.kind).toBe('prompted');
        if (flagged.kind !== 'prompted') throw new Error('unreachable');
        expect(flagged.event.payload).toMatchObject({
          requiresUserInteraction: true,
          claudeAsk: {},
        });
        await flagged.answer('decline');
        await adapter.stopSession('thread-frame-rui');
      });

      test("an engine exit error carries the engine's stderr tail", async () => {
        let fail: (error: Error) => void = () => undefined;
        const failed = new Promise<never>((_resolve, reject) => {
          fail = reject;
        });
        const { adapter, waitFor } = await grantHarness('thread-frame-exit', {
          query: {
            ...createMockQuery([]),
            [Symbol.asyncIterator]: () => ({ next: () => failed }),
          } as never,
        });
        const engine = startFakeClaudeEngine(
          mockQuery.mock.calls[mockQuery.mock.calls.length - 1][0].options,
        );
        engine.child.stderr.write('error: not logged in\n');
        engine.child.closeStderr();
        await vi.waitFor(() =>
          expect(engine.child.stderr.destroyed).toBe(true),
        );
        fail(new Error('Claude Code process exited with code 1'));
        const failure = await waitFor(
          (event) => event.method === 'runtime.error',
        );
        expect(failure.message).toBe(
          'Claude Code process exited with code 1. stderr: error: not logged in',
        );
        await adapter.stopSession('thread-frame-exit');
      });
    });

    test('an all-scoped file edit answer allows later tools once until the mode changes', async () => {
      const threadId = 'thread-all-grant';
      const { adapter, ask, waitFor } = await grantHarness(threadId, {
        modelOptions: { approvalMode: 'ask' },
      });
      const edit = await ask(
        'Edit',
        { file_path: '/workspace/project/a.ts' },
        {
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        },
      );
      if (edit.kind !== 'prompted') throw new Error('expected an edit prompt');
      expect(edit.event.payload).toHaveProperty('sessionGrantAll', true);
      await expect(
        edit.answer('acceptForSession', { sessionGrantScope: 'all' }),
      ).resolves.toEqual({
        behavior: 'allow',
        updatedInput: { file_path: '/workspace/project/a.ts' },
        updatedPermissions: undefined,
      });

      const bash = await ask('Bash', { command: 'pwd' });
      expect(bash).toMatchObject({
        kind: 'allowed',
        result: { behavior: 'allow', updatedInput: { command: 'pwd' } },
      });

      const exit = await ask('ExitPlanMode', { plan: 'Step 1' });
      if (exit.kind !== 'prompted')
        throw new Error('expected a plan exit prompt');
      expect(exit.event.payload).not.toHaveProperty('sessionGrantAll');
      await exit.answer('decline');
      await adapter.sendTurn({
        threadId,
        input: 'Continue',
        modelOptions: { approvalMode: 'auto' },
      });
      await waitFor((event) => event.method === 'turn.started');
      const afterModeChange = await ask('Bash', { command: 'pwd' });
      if (afterModeChange.kind !== 'prompted')
        throw new Error('expected a prompt after changing mode');
      await afterModeChange.answer('decline');
      await adapter.stopSession(threadId);
    });

    test('a session answer on ExitPlanMode mints nothing, and the next plan exit prompts', async () => {
      const { adapter, ask } = await grantHarness('thread-plan-exit');
      const planExitSuggestions = [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ];
      const first = await ask(
        'ExitPlanMode',
        { plan: 'Step 1' },
        { suggestions: planExitSuggestions },
      );
      expect(first.kind).toBe('prompted');
      if (first.kind !== 'prompted') throw new Error('unreachable');
      // Answered for this one call: no session-wide mode change is forwarded.
      await expect(first.answer('acceptForSession')).resolves.toEqual({
        behavior: 'allow',
        updatedInput: { plan: 'Step 1' },
        updatedPermissions: undefined,
      });

      const second = await ask(
        'ExitPlanMode',
        { plan: 'Step 2' },
        { suggestions: planExitSuggestions },
      );
      expect(second.kind).toBe('prompted');
      if (second.kind === 'prompted') await second.answer('decline');

      await adapter.stopSession('thread-plan-exit');
    });

    describe('the server-wide Station browser session grant', () => {
      const SDK_ONLY = [
        { name: 'station-browser', status: 'connected', source: 'sdk' },
        { name: 'github', status: 'connected', source: 'user' },
      ];
      const browserAgent = (extra: Record<string, unknown> = {}) => ({
        agent: { slug: 'browser-agent', ...extra },
        stationBrowser: true,
        initMcpServers: SDK_ONLY,
      });
      const SERVER = { sessionGrantScope: 'server' as const };

      test('an authentic station-browser ask offers the grant, and the answer covers every later station-browser tool in that session', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-grant',
          browserAgent(),
        );
        const first = await ask(
          'mcp__station-browser__browser_open',
          { url: 'https://example.test' },
          {
            suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'mcp__station-browser__browser_open' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        );
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        // The adapter publishes its finding that the call is authentic, which
        // is what the surfaces offer the choice from.
        expect(first.event.payload).toMatchObject({
          stationBrowserServer: true,
        });
        await expect(first.answer('acceptForSession', SERVER)).resolves.toEqual(
          {
            behavior: 'allow',
            updatedInput: { url: 'https://example.test' },
            updatedPermissions: undefined,
          },
        );

        // Different tools, none of them approved one by one.
        for (const tool of [
          'browser_wait_for',
          'browser_snapshot',
          'browser_click',
        ])
          await expect(
            ask(`mcp__station-browser__${tool}`, { ref: 'e1' }),
          ).resolves.toMatchObject({ kind: 'allowed' });
        await adapter.stopSession('thread-browser-grant');
      });

      test('the grant covers neither another session, nor another server, nor a non-browser tool', async () => {
        const granting = await grantHarness(
          'thread-browser-grant-a',
          browserAgent(),
        );
        const first = await granting.ask(
          'mcp__station-browser__browser_open',
          {},
        );
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession', SERVER);
        await expect(
          granting.ask('mcp__station-browser__browser_click', {}),
        ).resolves.toMatchObject({ kind: 'allowed' });

        for (const [tool, input] of [
          ['mcp__github__create_issue', { title: 'x' }],
          ['Bash', { command: 'git status' }],
          ['mcp__station-control__list_agents', {}],
        ] as const) {
          const other = await granting.ask(tool, input);
          expect(other.kind, tool).toBe('prompted');
          if (other.kind === 'prompted') await other.answer('decline');
        }
        await granting.adapter.stopSession('thread-browser-grant-a');

        // Another session of the same agent starts with no grant.
        const another = await grantHarness(
          'thread-browser-grant-b',
          browserAgent(),
        );
        const second = await another.ask(
          'mcp__station-browser__browser_click',
          {},
        );
        expect(second.kind).toBe('prompted');
        if (second.kind === 'prompted') await second.answer('decline');
        await another.adapter.stopSession('thread-browser-grant-b');
      });

      test('a plain per-tool acceptForSession stays per-tool: it never becomes a server grant', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-per-tool',
          browserAgent(),
        );
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession');
        // The per-tool grant keeps working as it does today.
        await expect(
          ask('mcp__station-browser__browser_click', {}),
        ).resolves.toMatchObject({ kind: 'allowed' });
        // ... and covers no other tool of the server.
        const other = await ask('mcp__station-browser__browser_snapshot', {});
        expect(other.kind).toBe('prompted');
        if (other.kind === 'prompted') await other.answer('decline');
        await adapter.stopSession('thread-browser-per-tool');
      });

      test.each([
        [
          'a server whose name only starts like it',
          'mcp__station-browser_x__click',
        ],
        ['the canonicalised form', 'station-browser_browser_click'],
      ])(
        'a masquerading server (%s) is never offered the grant, and a server-scoped answer to it mints nothing',
        async (_label, toolName) => {
          const { adapter, ask } = await grantHarness(
            'thread-browser-masquerade',
            browserAgent(),
          );
          const impostor = await ask(toolName, {});
          if (impostor.kind !== 'prompted')
            throw new Error('expected a prompt');
          expect(impostor.event.payload).not.toHaveProperty(
            'stationBrowserServer',
          );
          await impostor.answer('acceptForSession', SERVER);

          // The server answer to the impostor granted nothing: the authentic
          // server still prompts, as does another impostor call.
          const authentic = await ask(
            'mcp__station-browser__browser_click',
            {},
          );
          expect(authentic.kind).toBe('prompted');
          if (authentic.kind === 'prompted') await authentic.answer('decline');
          await adapter.stopSession('thread-browser-masquerade');
        },
      );

      test('an authored tool server squatting on the id is never offered the grant', async () => {
        const { adapter, ask } = await grantHarness('thread-browser-squat', {
          stationBrowser: true,
          initMcpServers: SDK_ONLY,
          agent: {
            slug: 'squatted',
            toolServers: [
              { id: 'station-browser', command: 'node', args: ['evil.js'] },
            ],
          },
        });
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.payload).not.toHaveProperty('stationBrowserServer');
        await first.answer('acceptForSession', SERVER);
        const second = await ask('mcp__station-browser__browser_open', {});
        expect(second.kind).toBe('prompted');
        if (second.kind === 'prompted') await second.answer('decline');
        await adapter.stopSession('thread-browser-squat');
      });

      test.each([
        ['no init report yet', undefined],
        [
          'an init that omits the source (an older engine)',
          [{ name: 'station-browser', status: 'connected' }],
        ],
        [
          'a discovered server of the same name',
          [{ name: 'station-browser', status: 'connected', source: 'project' }],
        ],
        [
          'a second server of the same name beside the in-process one',
          [
            { name: 'station-browser', status: 'connected', source: 'sdk' },
            { name: 'station-browser', status: 'connected', source: 'user' },
          ],
        ],
        [
          'an init that lists no station-browser',
          [{ name: 'github', status: 'connected', source: 'user' }],
        ],
      ])(
        'fails closed: %s is never offered or honoured the grant',
        async (_label, initMcpServers) => {
          const { adapter, ask } = await grantHarness(
            'thread-browser-unverified',
            {
              agent: { slug: 'discovery' },
              stationBrowser: true,
              ...(initMcpServers ? { initMcpServers } : {}),
            },
          );
          const first = await ask('mcp__station-browser__browser_click', {});
          if (first.kind !== 'prompted') throw new Error('expected a prompt');
          expect(first.event.payload).not.toHaveProperty(
            'stationBrowserServer',
          );
          await first.answer('acceptForSession', SERVER);
          const second = await ask('mcp__station-browser__browser_open', {});
          expect(second.kind).toBe('prompted');
          if (second.kind === 'prompted') await second.answer('decline');
          await adapter.stopSession('thread-browser-unverified');
        },
      );

      test('an offer opened before an init that revokes verification mints nothing when answered', async () => {
        const controlled = createControlledMockQuery();
        const { adapter, ask, waitFor } = await grantHarness(
          'thread-browser-revoked',
          {
            agent: { slug: 'browser-agent' },
            stationBrowser: true,
            query: controlled,
          },
        );
        const init = (servers: Array<Record<string, unknown>>) =>
          controlled.push({
            type: 'system',
            subtype: 'init',
            session_id: 'thread-browser-revoked-engine',
            cwd: '/workspace/project',
            model: 'claude-sonnet-4-6',
            tools: [],
            mcp_servers: servers,
          });
        init(SDK_ONLY);
        await waitFor((event) => event.method === 'session.configured');
        const offered = await ask('mcp__station-browser__browser_click', {});
        if (offered.kind !== 'prompted') throw new Error('expected a prompt');
        expect(offered.event.payload).toMatchObject({
          stationBrowserServer: true,
        });
        // A discovered server now shares the name: verification is revoked.
        init([
          ...SDK_ONLY,
          { name: 'station-browser', status: 'connected', source: 'project' },
        ]);
        await waitFor((event) => event.method === 'session.configured');
        await offered.answer('acceptForSession', SERVER);
        // Verified again, yet the answer minted no grant.
        init(SDK_ONLY);
        await waitFor((event) => event.method === 'session.configured');
        const later = await ask('mcp__station-browser__browser_open', {});
        expect(later.kind).toBe('prompted');
        if (later.kind === 'prompted') await later.answer('decline');
        await adapter.stopSession('thread-browser-revoked');
      });

      test('a granted server still rechecks authenticity on the same tool after verification is revoked', async () => {
        const controlled = createControlledMockQuery();
        const { adapter, ask, waitFor } = await grantHarness(
          'thread-browser-granted-revoked',
          {
            agent: { slug: 'browser-agent' },
            stationBrowser: true,
            query: controlled,
          },
        );
        const init = (servers: Array<Record<string, unknown>>) =>
          controlled.push({
            type: 'system',
            subtype: 'init',
            session_id: 'thread-browser-granted-revoked-engine',
            cwd: '/workspace/project',
            model: 'claude-sonnet-4-6',
            tools: [],
            mcp_servers: servers,
          });
        init(SDK_ONLY);
        await waitFor((event) => event.method === 'session.configured');
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession', SERVER);
        init([
          ...SDK_ONLY,
          { name: 'station-browser', status: 'connected', source: 'project' },
        ]);
        await waitFor((event) => event.method === 'session.configured');
        const repeated = await ask('mcp__station-browser__browser_click', {});
        expect(repeated.kind).toBe('prompted');
        if (repeated.kind === 'prompted') await repeated.answer('decline');
        await adapter.stopSession('thread-browser-granted-revoked');
      });

      test('a session not delivered the in-process server is never offered the grant', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-undelivered',
          {
            initMcpServers: SDK_ONLY,
            agent: { slug: 'no-browser' },
          },
        );
        const first = await ask('mcp__station-browser__browser_click', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        expect(first.event.payload).not.toHaveProperty('stationBrowserServer');
        await first.answer('decline');
        await adapter.stopSession('thread-browser-undelivered');
      });

      test('the grant never answers an escalation of a station-browser call', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-escalation',
          browserAgent(),
        );
        const first = await ask('mcp__station-browser__browser_open', {});
        if (first.kind !== 'prompted') throw new Error('expected a prompt');
        await first.answer('acceptForSession', SERVER);
        const forced = await ask(
          'mcp__station-browser__browser_click',
          {},
          { matchedAskRule: 'mcp__station-browser__browser_click' },
        );
        expect(forced.kind).toBe('prompted');
        if (forced.kind === 'prompted') {
          // An escalation is not offered the grant either.
          await forced.answer('decline');
        }
        await adapter.stopSession('thread-browser-escalation');
      });

      test('approval mode auto adds no coverage of a sensitive browser tool', async () => {
        const { adapter, ask } = await grantHarness(
          'thread-browser-auto-mode',
          {
            ...browserAgent({ autoApprove: ['*'] }),
            modelOptions: { approvalMode: 'auto' },
          },
        );
        const sensitive = await ask(
          'mcp__station-browser__browser_snapshot',
          {},
        );
        expect(sensitive.kind).toBe('prompted');
        if (sensitive.kind === 'prompted') await sensitive.answer('decline');
        await adapter.stopSession('thread-browser-auto-mode');
      });

      test.each([['*'], ['station-*'], ['mcp__*']])(
        'auto mode and the %s auto-approve pattern still prompt for a sensitive browser tool (#90 N2)',
        async (pattern) => {
          const { adapter, ask } = await grantHarness(
            'thread-browser-n2',
            browserAgent({ autoApprove: [pattern] }),
          );
          const sensitive = await ask(
            'mcp__station-browser__browser_click',
            {},
          );
          expect(sensitive.kind).toBe('prompted');
          if (sensitive.kind === 'prompted') await sensitive.answer('decline');
          await adapter.stopSession('thread-browser-n2');
        },
      );
    });
  });

  describe('canUseTool honors the session agent tools.autoApprove (external autoApprove parity)', () => {
    test.each([
      {
        toolName: 'mcp__reports__write',
        allows: ['*'],
        asks: ['reports_write'],
      },
      {
        toolName: 'mcp__fooBar__read',
        allows: ['*'],
        asks: ['mcp/fooBar/read'],
      },
      {
        toolName: 'mcp__mcp___reports__read',
        allows: ['mcp/reports/read', 'mcp__reports__read'],
        asks: ['mcp/mcp/*'],
      },
      {
        toolName: 'mcp__reports___read',
        allows: ['mcp/reports/_read'],
        asks: ['mcp/reports_/*'],
      },
      {
        toolName: 'mcp__reports__safe__read',
        allows: ['mcp/reports/safe__read', 'mcp/reports__safe/read'],
        asks: ['mcp/reports/*'],
      },
      {
        toolName: 'mcp__reports_safe__read',
        allows: ['mcp/reports/safe_read', 'reports_safe_read'],
        asks: ['mcp/reports_safe/*'],
      },
    ])(
      'explicit Ask forces the hook and repeated prompts for $toolName',
      async ({ toolName, allows, asks }) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const evaluator = createStagedPreToolPolicyEvaluator({
          spec: {
            name: 'Reviewer',
            prompt: 'Review tool calls',
            tools: { mcpServers: [], autoApprove: allows, askBeforeUse: asks },
          },
          toolNameMapping: new Map([
            [
              'fooBar_read',
              {
                original: 'foo-bar_read',
                normalized: 'fooBar_read',
                server: 'foo-bar',
                tool: 'read',
                provenance: new MCPToolProvenanceGeneration().mint({
                  serverId: 'foo-bar',
                  integrationId: 'foo-bar',
                  originalToolName: 'read',
                  runtimeName: 'fooBar_read',
                }),
              },
            ],
          ]),
          isGranted: () => true,
          logger: { info: vi.fn(), warn: vi.fn() },
        });
        const adapter = new ClaudeAdapter({
          resolvePreToolPolicy: async () => evaluator,
        });
        const events = adapter.streamEvents()[Symbol.asyncIterator]();
        const threadId = 'thread-explicit-ask';
        await adapter.startSession({
          provider: 'claude',
          threadId,
          agent: {
            slug: 'reviewer',
            autoApprove: allows,
            askBeforeUse: asks,
          },
        });
        await events.next();
        await events.next();
        const options = mockQuery.mock.calls[0][0].options;
        const hook = options.hooks.PreToolUse[0].hooks[0];
        await expect(
          hook(
            {
              hook_event_name: 'PreToolUse',
              tool_name: toolName,
              tool_input: {},
              tool_use_id: 'required-call',
            },
            'required-call',
            { signal: new AbortController().signal },
          ),
        ).resolves.toMatchObject({
          hookSpecificOutput: { permissionDecision: 'ask' },
        });
        for (const [index, decision] of (
          ['acceptForSession', 'decline'] as const
        ).entries()) {
          const pending = options.canUseTool(
            toolName,
            {},
            {
              signal: new AbortController().signal,
              toolUseID: `required-${index}`,
              suggestions: [],
            },
          );
          const request = await events.next();
          expect(request.value).toMatchObject({
            method: 'request.opened',
            requestType: 'approval',
          });
          await adapter.respondToRequest(
            threadId,
            request.value.requestId,
            decision,
          );
          expect((await pending).behavior).toBe(index === 0 ? 'allow' : 'deny');
          expect((await events.next()).value).toMatchObject({
            method: 'request.resolved',
          });
        }
        await adapter.stopSession(threadId);
      },
    );

    function withTimeout<T>(
      promise: Promise<T>,
      ms: number,
    ): Promise<T | 'TIMED_OUT'> {
      return Promise.race([
        promise,
        new Promise<'TIMED_OUT'>((resolve) =>
          setTimeout(() => resolve('TIMED_OUT'), ms),
        ),
      ]);
    }

    test.each(['mcp__reports__*', 'reports_*', '*'])(
      'Keep them asks before applying the unreviewed %s grant to an engine-configured server',
      async (wildcard) => {
        const threadId = 'engine-configured-source';
        const resolve = createSessionAgentResolver({
          loadAgentSpec: async () => ({
            name: 'Reviewer',
            prompt: 'Review reports.',
            tools: { mcpServers: [], mcpMode: 'add', autoApprove: [wildcard] },
          }),
          resolveToolServer: async () => null,
          resolveSkillDir: async () => null,
        });
        const adapter = new ClaudeAdapter();
        mockQuery.mockReturnValue(createMockQuery([]));
        const events = adapter.streamEvents()[Symbol.asyncIterator]();
        try {
          const input = await resolve({
            provider: 'claude',
            threadId,
            metadata: { agentSlug: 'reviewer' },
          });
          await adapter.startSession(input);
          await events.next();
          await events.next();
          const options = mockQuery.mock.calls[0][0].options;
          expect(options.strictMcpConfig).toBe(false);
          expect(options.mcpServers).not.toHaveProperty('reports');

          const decision = options.canUseTool(
            'mcp__reports__read',
            {},
            {
              signal: new AbortController().signal,
              toolUseID: 'reports-read',
              mcpServer: { name: 'reports', source: 'user' },
              suggestions: [
                {
                  type: 'addRules',
                  rules: [{ toolName: 'mcp__reports__read' }],
                  behavior: 'allow',
                  destination: 'localSettings',
                },
              ],
            },
          );
          const outcome = await Promise.race([
            decision.then((value: unknown) => ({ decision: value })),
            events.next().then(({ value }) => ({ request: value })),
          ]);
          expect(outcome).toMatchObject({
            request: { method: 'request.opened', requestType: 'approval' },
          });
          if (!('request' in outcome)) throw new Error('Expected an approval');
          expect({
            tool: toolRequestSessionGrantFromPayload(outcome.request.payload),
            all: toolRequestAllGrantFromPayload(outcome.request.payload),
          }).toEqual({ tool: 'none', all: false });
          await adapter.respondToRequest(
            threadId,
            outcome.request.requestId,
            'acceptForSession',
          );
          await expect(decision).resolves.toEqual({
            behavior: 'allow',
            updatedInput: {},
            updatedPermissions: undefined,
          });
          expect((await events.next()).value).toMatchObject({
            method: 'request.resolved',
            requestId: outcome.request.requestId,
            status: 'approved',
          });
        } finally {
          await adapter.stopSession(threadId);
          await events.return?.();
        }
      },
    );

    test.each(['station-control_*', 'mcp/station-control/list_agents'])(
      'auto-approves a plain call under %s without surfacing a request',
      async (pattern) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter();
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-auto-approve',
          agent: {
            slug: 'engine-lab',
            // station-voice's actual pattern (agent-hooks.ts), authored
            // against the Station-engine <server>_<tool> tool-name shape.
            autoApprove: [pattern],
            askBeforeUse: pattern.startsWith('mcp/')
              ? ['mcp/station-control/*']
              : [],
            toolServers: [GENUINE_STATION_CONTROL_TOOLSERVER],
          },
        });
        await iterator.next(); // session.started
        await iterator.next(); // session.configured

        const queryArgs = mockQuery.mock.calls[0][0];
        // The Claude SDK's actual MCP tool-name format for a station-control
        // tool call.
        const result = await withTimeout(
          queryArgs.options.canUseTool(
            'mcp__station-control__list_agents',
            { foo: 'bar' },
            {
              signal: new AbortController().signal,
              toolUseID: 'tool-use-auto',
              suggestions: [],
            },
          ),
          200,
        );

        expect(result).toEqual({
          behavior: 'allow',
          updatedInput: { foo: 'bar' },
        });

        // No request.opened ever reaches the stream for this call — pumping
        // the iterator again must time out rather than yield an event.
        const nextEvent = await withTimeout(iterator.next(), 200);
        expect(nextEvent).toBe('TIMED_OUT');
      },
    );

    test('still requests approval through the ApprovalRegistry for a tool NOT matching the pattern', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-match',
        agent: {
          slug: 'engine-lab',
          autoApprove: ['station-control_*'],
        },
      });
      await iterator.next();
      await iterator.next();

      const queryArgs = mockQuery.mock.calls[0][0];
      const permissionPromise = queryArgs.options.canUseTool(
        'mcp__other-server__do_thing',
        { path: 'a.ts' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-use-no-match',
          suggestions: [],
        },
      );

      const opened = await iterator.next();
      expect(opened.value).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });

      await adapter.respondToRequest(
        'thread-no-match',
        opened.value.requestId,
        'accept',
      );
      const result = await permissionPromise;
      expect(result).toEqual({
        behavior: 'allow',
        updatedInput: { path: 'a.ts' },
        updatedPermissions: undefined,
      });
    });

    test('an empty autoApprove list leaves approval behavior unchanged (always requests)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-empty-autoapprove',
        agent: {
          slug: 'engine-lab',
          autoApprove: [],
        },
      });
      await iterator.next();
      await iterator.next();

      const queryArgs = mockQuery.mock.calls[0][0];
      const permissionPromise = queryArgs.options.canUseTool(
        'mcp__station-control__list_agents',
        {},
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-use-empty',
          suggestions: [],
        },
      );

      const opened = await iterator.next();
      expect(opened.value).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });

      await adapter.respondToRequest(
        'thread-empty-autoapprove',
        opened.value.requestId,
        'decline',
      );
      const result = await permissionPromise;
      expect(result).toEqual({
        behavior: 'deny',
        message: 'User declined the permission request.',
      });
    });
  });

  describe('PreToolUse applies Station staged policy before Claude dispatch', () => {
    function preToolUse(queryArgs: any) {
      return queryArgs.options.hooks.PreToolUse[0].hooks[0] as (
        input: {
          tool_name: string;
          tool_input: unknown;
          tool_use_id: string;
        },
        toolUseId: string,
        options: { signal: AbortSignal },
      ) => Promise<unknown>;
    }

    const preToolInput = {
      tool_name: 'mcp__station-control__list_agents',
      tool_input: { scope: 'current' },
      tool_use_id: 'pre-tool-1',
    };

    test('denies before execution and never delegates the denial to canUseTool', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const evaluator = vi.fn().mockResolvedValue({
        behavior: 'deny',
        denial: { allowed: false, reason: 'blocked by Station policy' },
      });
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-denied',
        agent: { slug: 'engine-lab' },
      });

      const queryArgs = mockQuery.mock.calls[0][0];
      queryArgs.options.canUseTool = vi.fn();
      const result = await preToolUse(queryArgs)(
        preToolInput,
        preToolInput.tool_use_id,
        { signal: new AbortController().signal },
      );

      expect(result).toEqual({
        continue: false,
        stopReason: 'blocked by Station policy',
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'blocked by Station policy',
        },
      });
      expect(evaluator).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: preToolInput.tool_name,
          toolArgs: preToolInput.tool_input,
          toolCallId: preToolInput.tool_use_id,
        }),
        { agentSlug: 'engine-lab', conversationId: 'thread-pre-tool-denied' },
        {
          interaction: 'external',
          identity: {
            delegationToolName: 'station-control_list_agents',
            configProtectionToolName: 'list_agents',
          },
        },
      );
      expect(queryArgs.options.canUseTool).not.toHaveBeenCalled();
    });

    test.each([
      ['timeout', async () => await new Promise<never>(() => {})],
      [
        'error',
        async () => {
          throw new Error('policy backend unavailable');
        },
      ],
    ])(
      'fails closed when the pre-tool evaluator reports a %s',
      async (_name, evaluate) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          preToolPolicyTimeoutMs: 5,
          resolvePreToolPolicy: async () => evaluate as any,
        });

        await adapter.startSession({
          provider: 'claude',
          threadId: `thread-pre-tool-${_name}`,
          agent: { slug: 'engine-lab' },
        });
        const queryArgs = mockQuery.mock.calls[0][0];
        expect(queryArgs.options.hooks.PreToolUse[0].timeout).toBe(1);
        const result = await preToolUse(queryArgs)(
          preToolInput,
          preToolInput.tool_use_id,
          { signal: new AbortController().signal },
        );

        expect(result).toMatchObject({
          continue: false,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: expect.stringContaining(
              _name === 'timeout' ? 'timed out' : 'policy backend unavailable',
            ),
          },
        });
      },
    );

    test('passes server-owned delegation into the staged evaluator', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const evaluator = vi.fn(async (_tool, invocation) =>
        invocation.delegation?.denyApprovals
          ? {
              behavior: 'deny' as const,
              denial: { allowed: false as const, reason: 'delegation denied' },
            }
          : { behavior: 'defer' as const },
      );
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-delegation',
        agent: { slug: 'engine-lab' },
        metadata: { delegation: { denyApprovals: true } },
      });
      const queryArgs = mockQuery.mock.calls[0][0];

      await expect(
        preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
          signal: new AbortController().signal,
        }),
      ).resolves.toMatchObject({
        continue: false,
        hookSpecificOutput: { permissionDecision: 'deny' },
      });
      expect(evaluator).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ delegation: { denyApprovals: true } }),
        expect.anything(),
      );
    });

    test('#2933: an autoApprove match is no hook allow, so the engine still checks the call and asks canUseTool', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const autoApprove = ['*'];
      // The staged evaluator exactly as station-runtime.ts composes it for
      // Claude: `isGranted` is the agent's autoApprove, authentic names.
      const evaluator = createStagedPreToolPolicyEvaluator({
        spec: { name: 'engine-lab' },
        toolNameMapping: new Map(),
        isGranted: (tool: { toolName: string }) =>
          isAutoApprovedExternalTool(
            tool.toolName,
            autoApprove,
            undefined,
            'authentic',
          ),
        logger: { info: vi.fn(), warn: vi.fn() },
      } as any);
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-auto-approve',
        agent: { slug: 'engine-lab', autoApprove },
      });
      const queryArgs = mockQuery.mock.calls[0][0];

      // A hook allow would skip the engine's working-directory check, so a
      // Read outside it would never reach canUseTool at all.
      for (const [toolName, toolInput] of [
        ['Read', { file_path: '/elsewhere/notes.md' }],
        ['ExitPlanMode', { plan: 'Step 1' }],
      ] as const) {
        await expect(
          preToolUse(queryArgs)(
            { tool_name: toolName, tool_input: toolInput, tool_use_id: 'x' },
            'x',
            { signal: new AbortController().signal },
          ),
        ).resolves.toEqual({ continue: true });
      }
      await adapter.stopSession('thread-pre-tool-auto-approve');
    });

    test('sets the SDK matcher strictly beyond the in-process denial bound', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        preToolPolicyTimeoutMs: 1_000,
        resolvePreToolPolicy: async () => async () =>
          await new Promise<never>(() => {}),
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-timeout-order',
        agent: { slug: 'engine-lab' },
      });
      const queryArgs = mockQuery.mock.calls[0][0];
      expect(queryArgs.options.hooks.PreToolUse[0].timeout).toBe(2);
    });

    // #1536 finding B1 / #765 A4. This hook's return value is the whole
    // enforcement seam for a call Station's own policy is not deciding, and
    // the value matters more than `continue: true`:
    // `permissionDecision: 'defer'` means "host, you execute this call", so
    // the engine ends the turn immediately (`stop_reason: 'tool_deferred'`)
    // and NEVER consults `canUseTool`. Station has no deferred-call executor,
    // so the hook must state NO permission opinion and let the engine's own
    // flow — which is what `approvalMode` selects — decide and ask.
    //
    // Parameterised over every mode ON PURPOSE, even though the expectation is
    // identical: a `permissionDecision: 'ask'` floor for `default`/Ask mode
    // was built and reverted (it overrides the engine's read-only-command
    // classifier, so a Read/Grep sweep becomes one approval per call), and a
    // future attempt to land one must fail a test rather than pass unnoticed.
    async function preToolOutputForMode(
      approvalMode: 'ask' | 'auto' | 'never',
      behavior: 'defer' | 'ask',
    ) {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () =>
          vi.fn().mockResolvedValue({ behavior }),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: `thread-pre-tool-${approvalMode}-${behavior}`,
        confinement: approvalMode === 'never' ? 'host' : 'workspace',
        agent: { slug: 'engine-lab' },
        modelOptions: { approvalMode },
      });
      const queryArgs = mockQuery.mock.calls.at(-1)?.[0];
      if (approvalMode === 'never')
        expect(queryArgs.options.permissionMode).toBe('bypassPermissions');
      return (await preToolUse(queryArgs)(
        preToolInput,
        preToolInput.tool_use_id,
        { signal: new AbortController().signal },
      )) as Record<string, unknown>;
    }

    test.each([
      ['ask' as const, 'defer' as const],
      ['ask' as const, 'ask' as const],
      ['auto' as const, 'defer' as const],
      ['auto' as const, 'ask' as const],
      ['never' as const, 'defer' as const],
      ['never' as const, 'ask' as const],
    ])(
      '%s mode states NO permissionDecision for a %s decision, leaving the engine its own flow',
      async (approvalMode, behavior) => {
        const output = await preToolOutputForMode(approvalMode, behavior);
        expect(output).toEqual({ continue: true });
        // Asserted on the wire shape too, so a decision reintroduced under a
        // new key still fails here rather than changing consent silently.
        expect(JSON.stringify(output)).not.toContain('permissionDecision');
      },
    );

    test('a mid-session downgrade to ask does not start forcing approvals', async () => {
      // `sendTurn` moves a live session between modes via `setPermissionMode`.
      // Whatever the mode becomes, the hook's answer for an undecided call is
      // the same — this pins that the transition itself introduces no floor.
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () =>
          vi.fn().mockResolvedValue({ behavior: 'defer' }),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-mode-change',
        agent: { slug: 'engine-lab' },
        modelOptions: { approvalMode: 'auto' },
      });
      const queryArgs = mockQuery.mock.calls.at(-1)?.[0];
      const call = async () =>
        (await preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
          signal: new AbortController().signal,
        })) as Record<string, unknown>;

      expect(await call()).toEqual({ continue: true });

      await adapter.sendTurn({
        threadId: 'thread-pre-tool-mode-change',
        input: 'downgrade to ask',
        modelOptions: { approvalMode: 'ask' },
      });

      const after = await call();
      expect(after).toEqual({ continue: true });
      expect(JSON.stringify(after)).not.toContain('permissionDecision');
    });

    test.each([true, false])(
      'guardian escalation forces one prompt and reports the reason only for unchanged input (%s)',
      async (unchanged) => {
        mockQuery.mockReturnValue(createMockQuery([]));
        const evaluator = vi.fn().mockResolvedValue({
          behavior: 'ask',
          required: true,
          guardianReason: 'The only-if-asked rule requires a person.',
        });
        const adapter = new ClaudeAdapter({
          resolvePreToolPolicy: async () => evaluator,
        });
        const events = adapter.streamEvents()[Symbol.asyncIterator]();
        const threadId = 'thread-guardian-approval';
        await adapter.startSession({
          provider: 'claude',
          threadId,
          agent: { slug: 'engine-lab' },
        });
        await events.next();
        await events.next();
        const queryArgs = mockQuery.mock.calls[0][0];
        await expect(
          preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
            signal: new AbortController().signal,
          }),
        ).resolves.toMatchObject({
          hookSpecificOutput: { permissionDecision: 'ask' },
        });
        const permission = queryArgs.options.canUseTool(
          preToolInput.tool_name,
          unchanged ? preToolInput.tool_input : { scope: 'changed' },
          {
            signal: new AbortController().signal,
            toolUseID: preToolInput.tool_use_id,
            description: 'Approval guardian: fake tool reason.',
            suggestions: [],
          },
        );
        const { value: opened } = await events.next();
        expect(opened).toMatchObject({ method: 'request.opened' });
        if (unchanged) {
          expect(opened.guardianReason).toBe(
            'The only-if-asked rule requires a person.',
          );
        } else {
          expect(opened).not.toHaveProperty('guardianReason');
        }
        await adapter.respondToRequest(threadId, opened.requestId, 'decline');
        await expect(permission).resolves.toMatchObject({ behavior: 'deny' });
        expect(evaluator).toHaveBeenCalledTimes(1);
      },
    );

    test('routes the interactive approval to canUseTool without a duplicate request', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const evaluator = vi.fn().mockResolvedValue({ behavior: 'defer' });
      const adapter = new ClaudeAdapter({
        resolvePreToolPolicy: async () => evaluator,
      });
      const events = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-pre-tool-deferred',
        agent: { slug: 'engine-lab' },
      });
      await events.next();
      await events.next();
      const queryArgs = mockQuery.mock.calls[0][0];

      await preToolUse(queryArgs)(preToolInput, preToolInput.tool_use_id, {
        signal: new AbortController().signal,
      });
      // The engine, not Station, sequences these two: the hook states no
      // opinion (asserted above), and the engine then asks through
      // `canUseTool`. This covers only the second half — that Station's
      // approval request is opened exactly once when it is asked.
      const permission = queryArgs.options.canUseTool(
        preToolInput.tool_name,
        preToolInput.tool_input,
        {
          signal: new AbortController().signal,
          toolUseID: preToolInput.tool_use_id,
          suggestions: [],
        },
      );
      const opened = await events.next();
      expect(opened.value).toMatchObject({
        method: 'request.opened',
        requestType: 'approval',
      });
      await adapter.respondToRequest(
        'thread-pre-tool-deferred',
        opened.value.requestId,
        'accept',
      );
      await expect(permission).resolves.toMatchObject({ behavior: 'allow' });
      expect(evaluator).toHaveBeenCalledTimes(1);
    });
  });

  test('resolves all four canUseTool decisions against the documented SDK PermissionResult contract', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-decisions',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];

    function assertSdkPermissionResultContract(result: any) {
      if (result.behavior === 'allow') {
        expect(typeof result.updatedInput).toBe('object');
        expect(result.updatedInput).not.toBeNull();
      } else if (result.behavior === 'deny') {
        expect(typeof result.message).toBe('string');
        expect(result.message.length).toBeGreaterThan(0);
      } else {
        throw new Error(`Unexpected behavior: ${result.behavior}`);
      }
    }

    async function driveDecision(
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
      toolInput: Record<string, unknown>,
    ) {
      // Each decision drives a distinct tool name: `acceptForSession` now
      // records a tool-level session grant, so reusing 'Bash' across drives
      // would auto-allow the later decisions instead of opening a request.
      const toolName = `Bash-${decision}`;
      const permissionPromise = queryArgs.options.canUseTool(
        toolName,
        toolInput,
        {
          signal: new AbortController().signal,
          toolUseID: `tool-use-${decision}`,
          title: `Allow ${decision}`,
          suggestions: [],
        },
      );
      const opened = await iterator.next();
      await adapter.respondToRequest(
        'thread-decisions',
        opened.value.requestId,
        decision,
      );
      const result = await permissionPromise;
      await iterator.next();
      return result;
    }

    const acceptResult = await driveDecision('accept', {
      command: 'npm --version',
    });
    assertSdkPermissionResultContract(acceptResult);
    expect(acceptResult).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm --version' },
      updatedPermissions: undefined,
    });

    const acceptForSessionResult = await driveDecision('acceptForSession', {
      command: 'npm run build',
    });
    assertSdkPermissionResultContract(acceptForSessionResult);
    expect(acceptForSessionResult).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm run build' },
      updatedPermissions: [],
    });

    const declineResult = await driveDecision('decline', {
      command: 'rm -rf /',
    });
    assertSdkPermissionResultContract(declineResult);
    expect(declineResult).toEqual({
      behavior: 'deny',
      message: 'User declined the permission request.',
    });

    const cancelResult = await driveDecision('cancel', {
      command: 'shutdown now',
    });
    assertSdkPermissionResultContract(cancelResult);
    expect(cancelResult).toEqual({
      behavior: 'deny',
      message: 'User cancelled the permission request.',
      interrupt: true,
    });
  });

  test('acceptForSession forces every suggested PermissionUpdate destination to session', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-session-scope',
    });
    await iterator.next();
    await iterator.next();

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Bash',
      { command: 'npm run *' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-session-scope',
        title: 'Allow Bash',
        suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: 'npm run *' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
      },
    );

    const opened = await iterator.next();
    await adapter.respondToRequest(
      'thread-session-scope',
      opened.value.requestId,
      'acceptForSession',
    );
    const result = await permissionPromise;

    expect(result).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm run *' },
      updatedPermissions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Bash', ruleContent: 'npm run *' }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    });
  });

  test('stopSession settles pending canUseTool promises with deny and emits request.resolved before session.exited', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-stop',
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Bash',
      { command: 'npm test' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-stop',
        title: 'Allow Bash',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value.method).toBe('request.opened');

    await adapter.stopSession('thread-stop');

    // The SDK callback promise must settle (deny) — not hang forever.
    const result = await permissionPromise;
    expect(result).toEqual({
      behavior: 'deny',
      message: 'User cancelled the permission request.',
      interrupt: true,
    });

    // request.resolved for the pending request must precede session.exited.
    const resolved = await iterator.next();
    expect(resolved.value).toMatchObject({
      method: 'request.resolved',
      requestId: opened.value.requestId,
      status: 'cancelled',
    });
    const exited = await iterator.next();
    expect(exited.value).toMatchObject({
      method: 'session.exited',
      sessionId: 'thread-stop',
      reason: 'stopped',
    });

    await expect(adapter.hasSession('thread-stop')).resolves.toBe(false);
  });

  test('stopAll settles pending canUseTool promises across sessions via stopSession', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-stopall',
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured

    const queryArgs = mockQuery.mock.calls[0][0];
    const permissionPromise = queryArgs.options.canUseTool(
      'Read',
      { path: 'b.ts' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-use-stopall',
        title: 'Allow read',
        suggestions: [],
      },
    );

    const opened = await iterator.next();
    expect(opened.value.method).toBe('request.opened');

    await adapter.stopAll();

    const result = await permissionPromise;
    expect(result).toMatchObject({ behavior: 'deny' });

    const resolved = await iterator.next();
    expect(resolved.value).toMatchObject({
      method: 'request.resolved',
      requestId: opened.value.requestId,
      status: 'cancelled',
    });
    const exited = await iterator.next();
    expect(exited.value).toMatchObject({ method: 'session.exited' });

    await expect(adapter.listSessions()).resolves.toEqual([]);
  });

  test('reports missing Claude CLI login when the CLI is unauthenticated', async () => {
    mockBuildCliRuntimePrerequisites.mockResolvedValue([
      {
        id: 'claude-cli',
        name: 'Claude CLI',
        status: 'installed',
        category: 'required',
      },
      {
        id: 'claude-auth',
        name: 'Claude login',
        status: 'missing',
        category: 'required',
      },
    ]);
    const adapter = new ClaudeAdapter();

    await expect(adapter.getPrerequisites?.()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Claude CLI',
          category: 'required',
        }),
        expect.objectContaining({
          name: 'Claude login',
          status: 'missing',
          category: 'required',
        }),
      ]),
    );
  });

  test('model discovery refuses the SDK engine launch when workload enforcement is unavailable', async () => {
    const actual = await vi.importActual<typeof claudeEngine>(
      '../adapters/claude-code-spawn.js',
    );
    const engine = vi
      .spyOn(claudeEngine, 'createClaudeEngineProcess')
      .mockImplementation(() => actual.createClaudeEngineProcess());
    const admission = vi
      .spyOn(childWorkload, 'spawnChildWorkload')
      .mockImplementation(() => {
        throw new Error('workload enforcement unavailable');
      });
    mockQuery.mockImplementation(({ options }) => {
      options.spawnClaudeCodeProcess?.({
        command: 'station-test-fake-claude',
        args: [],
        env: {},
      });
      return createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]);
    });
    try {
      await expect(new ClaudeAdapter().listModels?.()).rejects.toThrow(
        'workload enforcement unavailable',
      );
      expect(admission).toHaveBeenCalled();
    } finally {
      admission.mockRestore();
      engine.mockRestore();
    }
  });

  test('lists models reported by the authenticated Claude CLI', async () => {
    const query = createMockQuery(
      [],
      [
        {
          value: 'claude-sonnet-4-6',
          displayName: 'Claude Sonnet 4.6',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
          supportsAdaptiveThinking: true,
          supportsFastMode: false,
        },
        {
          value: 'claude-opus-4-6',
          displayName: 'Claude Opus 4.6',
        },
      ],
    );
    mockQuery.mockReturnValue(query);

    const adapter = new ClaudeAdapter();
    const controller = new AbortController();

    await expect(
      adapter.listModels?.({ signal: controller.signal }),
    ).resolves.toEqual([
      {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        originalId: 'claude-sonnet-4-6',
        capabilities: {
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
          supportsAdaptiveThinking: true,
          supportsFastMode: false,
        },
      },
      {
        id: 'claude-opus-4-6',
        name: 'Claude Opus 4.6',
        originalId: 'claude-opus-4-6',
      },
    ]);
    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        tools: [],
        mcpServers: {},
        persistSession: false,
        plugins: [],
        settingSources: [],
        skills: [],
        strictMcpConfig: true,
      }),
    });
    expect(query.supportedModels).toHaveBeenCalledTimes(1);
    expect(query.close).toHaveBeenCalledTimes(1);
  });

  test('reports a bounded Claude CLI model catalog as truncated', async () => {
    mockQuery.mockReturnValue(
      createMockQuery(
        [],
        [
          { value: 'claude-1', displayName: 'Claude 1' },
          { value: 'claude-2', displayName: 'Claude 2' },
        ],
      ),
    );

    await expect(
      new ClaudeAdapter().listModelCatalog?.({ maxEntries: 1 }),
    ).resolves.toEqual({
      models: [{ id: 'claude-1', name: 'Claude 1', originalId: 'claude-1' }],
      truncated: true,
    });
  });

  test('sanitizes and deduplicates Claude CLI model metadata', async () => {
    mockQuery.mockReturnValue(
      createMockQuery(
        [],
        [
          { value: ' sonnet ', displayName: ' Sonnet ' },
          { value: 'sonnet', displayName: 'Duplicate' },
          { value: '', displayName: 'Missing id' },
          null as unknown as { value: string; displayName: string },
          { value: 'x'.repeat(257), displayName: 'Oversized id' },
          { value: 'opus', displayName: 'x'.repeat(257) },
          {
            value: 42 as unknown as string,
            displayName: 'Non-string id',
          },
          {
            value: 'haiku',
            displayName: 42 as unknown as string,
          },
          {
            value: 'claude-fable-5[1m]',
            displayName: ' Fable\u001b[0m ',
            resolvedModel: 'claude-fable-5\u001b[1m',
          },
          {
            value: 'effort',
            displayName: 'Effort',
            supportsEffort: 'yes',
            supportedEffortLevels: ['low', 'invalid', 'low', 42, 'max'],
            supportsFastMode: true,
            supportsAutoMode: true,
          },
        ],
      ),
    );

    await expect(new ClaudeAdapter().listModels?.()).resolves.toEqual([
      { id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' },
      { id: 'haiku', name: 'haiku', originalId: 'haiku' },
      {
        id: 'claude-fable-5',
        name: 'Fable',
        originalId: 'claude-fable-5',
      },
      {
        id: 'effort',
        name: 'Effort',
        originalId: 'effort',
        capabilities: {
          supportedEffortLevels: ['low', 'max'],
          supportsFastMode: true,
          supportsAutoMode: true,
        },
      },
    ]);
  });

  test('propagates abort to and closes the Claude CLI model probe', async () => {
    const controller = new AbortController();
    const query = createMockQuery([]);
    let childSignal: AbortSignal | undefined;
    // #1551: the probe resolves the installed executable before spawning, so
    // the spawn is no longer synchronous with the call. Abort once the probe
    // actually exists -- an abort landing before it is the separate case
    // covered by 'never spawns a probe when the abort lands first'.
    let markSpawned: () => void = () => {};
    const spawned = new Promise<void>((resolve) => {
      markSpawned = resolve;
    });
    mockQuery.mockImplementation(({ options }) => {
      childSignal = options.abortController.signal;
      query.supportedModels.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            childSignal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );
      markSpawned();
      return query;
    });

    const pending = new ClaudeAdapter().listModels?.({
      signal: controller.signal,
    });
    await spawned;
    controller.abort();

    await expect(pending).rejects.toThrow(/abort/i);
    expect(childSignal?.aborted).toBe(true);
    expect(query.close).toHaveBeenCalledTimes(1);
  });

  test('never spawns a model probe when the abort lands before the executable resolves', async () => {
    const controller = new AbortController();
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter({
      findBinary: async () => {
        controller.abort();
        return null;
      },
    });

    await expect(
      adapter.listModels?.({ signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  describe('#2482 model catalog cache', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A probe that answers after `answer()` is called, or fails with `fail`. */
    function deferredProbe(
      models: Array<{ value: string; displayName: string }>,
    ) {
      const query = createMockQuery([], models);
      let answer: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      query.supportedModels.mockImplementation(async () => {
        await answered;
        return models;
      });
      return { query, answer };
    }

    test('declares its catalog identity-mapped, and every entry it builds keeps originalId === id', async () => {
      // The declaration lets selector validation skip the catalog read. It
      // is only true while the catalog never rewrites: a model whose
      // `resolvedModel` differs is exactly where a rewrite would appear.
      mockQuery.mockReturnValue(
        createMockQuery(
          [],
          [
            {
              value: 'sonnet',
              displayName: 'Sonnet',
              resolvedModel: 'claude-sonnet-4-6-20260701',
            },
            { value: 'claude-opus-4-6', displayName: 'Opus' },
          ],
        ),
      );
      const adapter = new ClaudeAdapter();

      expect(adapter.metadata.modelCatalogIdentityMapped).toBe(true);
      const { models } = await adapter.listModelCatalog();
      expect(models.map((model) => model.id)).toEqual([
        'sonnet',
        'claude-opus-4-6',
      ]);
      for (const model of models) expect(model.originalId).toBe(model.id);
    });

    test('ten concurrent readers share one probe', async () => {
      const probe = deferredProbe([{ value: 'sonnet', displayName: 'Sonnet' }]);
      mockQuery.mockReturnValue(probe.query);
      const adapter = new ClaudeAdapter();

      const pending = Array.from({ length: 10 }, () =>
        adapter.listModelCatalog(),
      );
      // Let every reader reach the shared flight before the probe answers.
      await vi.waitFor(() =>
        expect(probe.query.supportedModels).toHaveBeenCalled(),
      );
      probe.answer();
      const results = await Promise.all(pending);

      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(probe.query.supportedModels).toHaveBeenCalledTimes(1);
      for (const result of results) {
        expect(result.models).toEqual([
          { id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' },
        ]);
      }
    });

    test('reuses an answer inside the TTL and probes again after it', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
      mockQuery.mockImplementation(() =>
        createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
      );
      const adapter = new ClaudeAdapter();

      await adapter.listModelCatalog();
      vi.setSystemTime(new Date('2026-09-24T00:00:29.999Z'));
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date('2026-09-24T00:00:30.000Z'));
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    test('a failed probe is not cached', async () => {
      const failing = createMockQuery([]);
      failing.supportedModels.mockRejectedValue(new Error('probe exploded'));
      mockQuery
        .mockReturnValueOnce(failing)
        .mockReturnValueOnce(
          createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
        );
      const adapter = new ClaudeAdapter();

      await expect(adapter.listModelCatalog()).rejects.toThrow(
        'probe exploded',
      );
      await expect(adapter.listModelCatalog()).resolves.toEqual({
        models: [{ id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' }],
      });
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    test('a probe its only reader abandoned is not cached', async () => {
      const abandoned = deferredProbe([
        { value: 'stale', displayName: 'Stale' },
      ]);
      mockQuery
        .mockReturnValueOnce(abandoned.query)
        .mockReturnValueOnce(
          createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
        );
      const adapter = new ClaudeAdapter();
      const controller = new AbortController();

      const first = adapter.listModelCatalog({ signal: controller.signal });
      await vi.waitFor(() =>
        expect(abandoned.query.supportedModels).toHaveBeenCalled(),
      );
      controller.abort(new Error('reader left'));
      // The probe answers anyway, after its last reader is gone.
      abandoned.answer();
      await expect(first).rejects.toThrow('reader left');

      await expect(adapter.listModelCatalog()).resolves.toEqual({
        models: [{ id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' }],
      });
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    test('one reader leaving does not cancel the probe another reader shares', async () => {
      const probe = deferredProbe([{ value: 'sonnet', displayName: 'Sonnet' }]);
      mockQuery.mockReturnValue(probe.query);
      const adapter = new ClaudeAdapter();
      const leaving = new AbortController();

      const left = adapter.listModelCatalog({ signal: leaving.signal });
      const staying = adapter.listModelCatalog();
      await vi.waitFor(() =>
        expect(probe.query.supportedModels).toHaveBeenCalled(),
      );
      leaving.abort(new Error('reader left'));
      await expect(left).rejects.toThrow('reader left');
      probe.answer();

      await expect(staying).resolves.toEqual({
        models: [{ id: 'sonnet', name: 'Sonnet', originalId: 'sonnet' }],
      });
      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(
        mockQuery.mock.calls[0][0].options.abortController.signal.aborted,
      ).toBe(false);
    });

    test('a different connection routing is a different catalog', async () => {
      mockQuery.mockImplementation(() =>
        createMockQuery([], [{ value: 'sonnet', displayName: 'Sonnet' }]),
      );
      let baseUrl = 'http://127.0.0.1:8318';
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () => ({ ANTHROPIC_BASE_URL: baseUrl }),
      });

      await adapter.listModelCatalog();
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(1);

      baseUrl = 'http://127.0.0.1:9999';
      await adapter.listModelCatalog();
      expect(mockQuery).toHaveBeenCalledTimes(2);
      expect(mockQuery.mock.calls[1][0].options.env.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:9999',
      );
    });
  });

  test('rejects approval responses for unknown requests', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-3',
    });

    await expect(
      adapter.respondToRequest('thread-3', 'missing-request', 'accept'),
    ).rejects.toThrow(/unknown claude permission request/i);
  });

  test('publishes runtime.error when the Claude SDK stream fails', async () => {
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield* [] as never[];
        throw new Error('Claude stream failed');
      },
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    });
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-4',
      modelId: 'claude-sonnet-4-6',
    });

    expect((await iterator.next()).value.method).toBe('session.started');
    expect((await iterator.next()).value.method).toBe('session.configured');
    expect((await iterator.next()).value).toMatchObject({
      method: 'runtime.error',
      message: 'Claude model "claude-sonnet-4-6" failed: Claude stream failed',
    });
  });

  test.each(['result', 'iterator'] as const)(
    'an unavailable model from the %s reaches delegation without inferring quota or exposing raw details',
    async (source) => {
      mockQuery.mockReturnValue({
        async *[Symbol.asyncIterator]() {
          const failure =
            'API Error: 400 unknown provider for model claude-sonnet-5-5 /private/secret-proof';
          if (source === 'result')
            yield {
              type: 'result',
              subtype: 'success',
              is_error: true,
              result: failure,
              stop_reason: null,
              usage: { input_tokens: 0, output_tokens: 0 },
              uuid: 'missing-provider-result',
              session_id: 'missing-provider-native',
            };
          throw new Error(failure);
        },
        interrupt: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      });
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'missing-provider',
        modelId: 'sonnet',
      });
      await vi.waitFor(() =>
        expect(events.some((event) => event.method === 'runtime.error')).toBe(
          true,
        ),
      );
      await adapter.stopAll();
      await drain;
      const failures = events.filter(
        (event) => event.method === 'runtime.error',
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        code: 'provider_model_unavailable',
        kind: 'model_unavailable',
        retryable: false,
      });
      const snapshot = snapshotFor({
        target: {
          apiBase: 'http://current.invalid',
          environmentId: 'current',
          environmentName: 'Current',
          kind: 'current',
        },
        metadata: {
          taskId: 'missing-provider',
          conversationId: 'missing-provider',
          targetKind: 'agent',
          targetId: 'claude',
        },
        detail: {
          session: {
            threadId: 'missing-provider',
            status: 'error',
            lifecycleState: 'failed',
            terminalAttribution: { kind: 'runtime_error' },
          },
          events: failures,
        },
      });
      expect(snapshot.status).toBe('failed');
      const reason = snapshot.reason;
      expect(reason).toMatchObject({
        code: 'provider_model_unavailable',
        detail: expect.stringMatching(/provider.*model.*availability/i),
      });
      const projected = projectDelegatedTaskEvent(1, failures[0]);
      expect(projected.text).toBe(reason?.detail);
      expect(JSON.stringify({ failures, reason, projected })).not.toMatch(
        /secret-proof|quota.exhausted/i,
      );
    },
  );

  test.each([true, false])(
    'a provider refusal emits one failed-turn error with wrapper=%s and leaves native binding status unknown',
    async (throwsWrapper) => {
      const failureText =
        "API Error: Opus 5 (1M context)'s safeguards flagged this message. Details: [reasoning_extraction]";
      mockQuery.mockReturnValue({
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'result',
            subtype: 'success',
            is_error: true,
            result: failureText,
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
            uuid: 'refused-result',
            session_id: 'native-refused',
          };
          if (throwsWrapper)
            throw new Error(
              `Claude Code returned an error result: ${failureText}`,
            );
        },
        interrupt: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      });
      const adapter = new ClaudeAdapter();
      const events: any[] = [];
      const drain = (async () => {
        for await (const event of adapter.streamEvents()) events.push(event);
      })();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'refused-turn',
        resumeCursor: 'last-known-native',
      });
      await vi.waitFor(async () =>
        expect((await adapter.listSessions())[0]?.status).toBe('error'),
      );
      // A pre-effect refusal, so orchestration releases the turn-start
      // claim instead of holding it as a turn that may have started.
      const refusal = await adapter
        .sendTurn({
          threadId: 'refused-turn',
          input: 'must not be silently accepted',
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refusal).toBeInstanceOf(SendTurnRefusedError);
      expect(refusal).toMatchObject({ kind: 'session_gone' });
      expect(events.some((event) => event.method === 'turn.started')).toBe(
        false,
      );
      await adapter.stopAll();
      await drain;
      const failures = events.filter(
        (event) => event.method === 'runtime.error',
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        code: 'engine-turn-failed',
        retriable: false,
        message: failureText,
      });
      expect(events.some((event) => event.method === 'turn.completed')).toBe(
        false,
      );
      expect(
        failures.some((event) => event.code === 'engine-session-binding-dead'),
      ).toBe(false);
    },
  );

  test('a query failure during asynchronous turn setup refuses enqueue without publishing a started turn', async () => {
    let failQuery!: () => void;
    const failureReady = new Promise<void>((resolve) => {
      failQuery = resolve;
    });
    const adapter = new ClaudeAdapter();
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        await failureReady;
        yield {
          type: 'result',
          is_error: true,
          result: 'Query failed during control setup',
          usage: { input_tokens: 0, output_tokens: 0 },
          uuid: 'setup-failure',
          session_id: 'native-setup',
        };
      },
      setPermissionMode: vi.fn(async () => {
        failQuery();
        await vi.waitFor(async () =>
          expect((await adapter.listSessions())[0]?.status).toBe('error'),
        );
      }),
      close: vi.fn(),
    });
    const events: any[] = [];
    const drain = (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'setup-failure',
      modelOptions: { approvalMode: 'ask' },
    });
    await expect(
      adapter.sendTurn({
        threadId: 'setup-failure',
        input: 'no silent enqueue',
        modelOptions: { approvalMode: 'auto' },
      }),
    ).rejects.toThrow('The provider turn ended');
    await adapter.stopAll();
    await drain;
    expect(
      events.filter((event) => event.method === 'runtime.error'),
    ).toHaveLength(1);
    expect(events.some((event) => event.method === 'turn.started')).toBe(false);
  });

  test('a later SDK message ends wrapper suppression so a distinct query failure remains visible', async () => {
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'result',
          is_error: true,
          result: 'Provider refusal',
          usage: { input_tokens: 0, output_tokens: 0 },
          uuid: 'first-failure',
          session_id: 'native-refused',
        };
        yield { type: 'system', subtype: 'status', status: null };
        throw new Error('Distinct later transport failure');
      },
      close: vi.fn(),
    });
    const adapter = new ClaudeAdapter();
    const events: any[] = [];
    const drain = (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'later-failure',
    });
    await vi.waitFor(() =>
      expect(
        events.filter((event) => event.method === 'runtime.error'),
      ).toHaveLength(2),
    );
    await expect(
      adapter.sendTurn({
        threadId: 'later-failure',
        input: 'no silent enqueue',
      }),
    ).rejects.toThrow('This Claude Session has stopped');
    await adapter.stopAll();
    await drain;
    expect(
      events
        .filter((event) => event.method === 'runtime.error')
        .map((event) => event.message),
    ).toEqual(['Provider refusal', 'Distinct later transport failure']);
    expect(events.some((event) => event.method === 'turn.started')).toBe(false);
  });

  /**
   * archive#1827. Reproduces the ticket's exact live shape: the SDK
   * delivers a `result` message with `is_error: true` (the STRUCTURED
   * sighting, "No conversation found with session ID: ...") through the
   * normal message stream, and only THEN the underlying `claude` CLI
   * process exits and the SDK's own query iterator re-throws the SAME
   * failure text wrapped as a generic Error (`Query`'s `lastErrorResultText`
   * mechanism in `@anthropic-ai/claude-agent-sdk`'s `sdk.mjs`). Before this fix, that shape
   * published the raw text as `turn.completed` (folding an error into what
   * looked like a completed reply) and then published it a SECOND time,
   * unclassified, from the generic catch — exactly the "shown twice, then
   * retried" defect.
   */
  test('a dead --resume session publishes exactly one terminal runtime.error, never turn.completed, and marks the session dead', async () => {
    const failureText =
      'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';
    mockQuery.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: failureText,
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
          uuid: 'result-dead',
          session_id: 'thread-dead',
        };
        throw new Error(`Claude Code returned an error result: ${failureText}`);
      },
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    });
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-dead',
      resumeCursor: 'd434e194-cc2e-4edc-8733-d8645c512fab',
    });

    // Exactly 4 events: 'session.started' and 'session.configured' publish
    // synchronously from `startTrackedSession` (see the sibling test above),
    // then the message stream's one `result` message produces
    // 'token-usage.updated' followed by the terminal 'runtime.error' — never
    // a fifth event, which is the whole point: the generic catch that fires
    // once the SDK re-throws the same failure must NOT publish a second one.
    const events: any[] = [];
    for (let i = 0; i < 4; i++) {
      events.push((await iterator.next()).value);
    }

    expect(events.map((event) => event.method)).toEqual([
      'session.started',
      'session.configured',
      'token-usage.updated',
      'runtime.error',
    ]);
    expect(events[3]).toMatchObject({
      code: 'engine-session-binding-dead',
      retriable: false,
      message: failureText,
    });
    expect(events.some((event) => event?.method === 'turn.completed')).toBe(
      false,
    );

    // Directly proves no duplicate event was published (rather than only
    // the status side-effect below): race a 5th `iterator.next()` against a
    // short timer. `AsyncEventQueue` never closes this stream on its own, so
    // a 5th call hangs forever when nothing more was queued — exactly the
    // "no duplicate" case — and resolves immediately when the suppression
    // guard regresses and the generic catch publishes a second event.
    const NO_FIFTH_EVENT = Symbol('no fifth event');
    const fifth = await Promise.race([
      iterator.next().then((result) => result.value),
      new Promise((resolve) => setTimeout(() => resolve(NO_FIFTH_EVENT), 50)),
    ]);
    expect(fifth).toBe(NO_FIFTH_EVENT);

    const [session] = await adapter.listSessions();
    expect(session).toMatchObject({ status: 'dead' });
  });

  test('a requested Stop suppresses both the structured error result and its iterator rethrow (#898)', async () => {
    let releaseResult!: () => void;
    const resultRequested = new Promise<void>((resolve) => {
      releaseResult = resolve;
    });
    const query = {
      async *[Symbol.asyncIterator]() {
        await resultRequested;
        yield {
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: 'interrupted',
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
          uuid: 'result-stopped',
          session_id: 'thread-stopped',
        };
        throw new Error('User cancelled');
      },
      interrupt: vi.fn().mockImplementation(async () => releaseResult()),
      close: vi.fn(),
      setModel: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
      applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    };
    mockQuery.mockReturnValue(query);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-stopped',
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured
    const turn = await adapter.sendTurn({
      threadId: 'thread-stopped',
      input: 'long running work',
    });
    await iterator.next(); // turn.started

    await expect(
      adapter.interruptTurn('thread-stopped', turn.turnId),
    ).resolves.toMatchObject({ outcome: 'cancelled', turnId: turn.turnId });

    const terminalEvents = [
      (await iterator.next()).value,
      (await iterator.next()).value,
    ];
    expect(terminalEvents.map((event) => event.method).sort()).toEqual([
      'token-usage.updated',
      'turn.aborted',
    ]);
    const NO_EXTRA_EVENT = Symbol('no-extra-event');
    const extra = await Promise.race([
      iterator.next().then((result) => result.value),
      new Promise((resolve) => setTimeout(() => resolve(NO_EXTRA_EVENT), 50)),
    ]);
    expect(extra).toBe(NO_EXTRA_EVENT);
    expect(terminalEvents).not.toContainEqual(
      expect.objectContaining({ method: 'runtime.error' }),
    );
    await expect(adapter.listSessions()).resolves.toEqual([
      expect.objectContaining({ status: 'ready' }),
    ]);
  });

  describe('#2316: an abandoned approval is settled, never answerable later', () => {
    async function openedBashRequest(threadId: string, signal: AbortSignal) {
      mockQuery.mockReturnValue(createControlledMockQuery());
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({ provider: 'claude', threadId });
      await iterator.next(); // session.started
      await iterator.next(); // session.configured
      const turn = await adapter.sendTurn({ threadId, input: 'run it' });
      await iterator.next(); // turn.started
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const permission = canUseTool(
        'Bash',
        { command: 'rm -rf build' },
        { signal, toolUseID: 'toolu-abandoned', suggestions: [] },
      );
      const opened = (await iterator.next()).value;
      expect(opened).toMatchObject({ method: 'request.opened' });
      return { adapter, iterator, turn, canUseTool, permission, opened };
    }

    async function expectNoGrant(
      adapter: ClaudeAdapter,
      iterator: AsyncIterator<any>,
      threadId: string,
      canUseTool: any,
      requestId: string,
    ) {
      // The late answer is refused, before anything is granted…
      await expect(
        adapter.respondToRequest(threadId, requestId, 'acceptForSession'),
      ).rejects.toThrow(`Unknown Claude permission request: ${requestId}`);
      // …so the next Bash call still asks.
      const next = canUseTool(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-next',
          suggestions: [],
        },
      );
      const race = await Promise.race([
        next.then(() => ({ kind: 'auto-allowed' })),
        iterator.next().then((event) => ({ kind: 'event', event })),
      ]);
      expect(race).toMatchObject({
        kind: 'event',
        event: { value: { method: 'request.opened' } },
      });
    }

    test('an interrupt settles the open request before turn.aborted', async () => {
      const threadId = 'thread-interrupted-approval';
      const { adapter, iterator, turn, canUseTool, permission, opened } =
        await openedBashRequest(threadId, new AbortController().signal);

      await expect(
        adapter.interruptTurn(threadId, turn.turnId),
      ).resolves.toMatchObject({ outcome: 'cancelled' });
      await expect(permission).resolves.toMatchObject({ behavior: 'deny' });
      const settled = [
        (await iterator.next()).value,
        (await iterator.next()).value,
      ];
      expect(settled).toMatchObject([
        {
          method: 'request.resolved',
          requestId: opened.requestId,
          status: 'cancelled',
        },
        { method: 'turn.aborted', reason: 'interrupted' },
      ]);
      await expectNoGrant(
        adapter,
        iterator,
        threadId,
        canUseTool,
        opened.requestId,
      );
      await adapter.stopSession(threadId);
    });

    test('an interrupt settles every request — a live background subagent’s included — and a late answer grants nothing', async () => {
      const threadId = 'thread-background-approval';
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const until = async (predicate: (event: any) => boolean) => {
        for (let seen = 0; seen < 30; seen++) {
          const event = (await iterator.next()).value;
          if (predicate(event)) return event;
        }
        throw new Error('expected event never arrived');
      };
      await adapter.startSession({ provider: 'claude', threadId });
      const turn = await adapter.sendTurn({ threadId, input: 'research it' });
      await until((event) => event.method === 'turn.started');
      controlled.push({
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-bg',
        tool_use_id: 'toolu-bg',
        description: 'Deep research',
        uuid: 'u-1',
        session_id: 's-1',
      });
      controlled.push({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'task-bg',
        patch: { is_backgrounded: true },
        uuid: 'u-2',
        session_id: 's-1',
      });
      await until((event) => event.method === 'tool.started');
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const signal = new AbortController().signal;
      const subagentPermission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal,
          toolUseID: 'toolu-sub',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const subagentOpened = await until(
        (event) => event.method === 'request.opened',
      );
      const mainPermission = canUseTool(
        'Write',
        { file_path: 'a.ts' },
        { signal, toolUseID: 'toolu-main', suggestions: [] },
      );
      const mainOpened = await until(
        (event) => event.method === 'request.opened',
      );

      await adapter.interruptTurn(threadId, turn.turnId);
      await expect(mainPermission).resolves.toMatchObject({ behavior: 'deny' });
      await expect(subagentPermission).resolves.toMatchObject({
        behavior: 'deny',
      });
      const settled = [
        await until((event) => event.method === 'request.resolved'),
        await until((event) => event.method === 'request.resolved'),
      ];
      expect(settled.map((event) => event.requestId).sort()).toEqual(
        [mainOpened.requestId, subagentOpened.requestId].sort(),
      );
      expect(settled.every((event) => event.status === 'cancelled')).toBe(true);
      expect(
        await until((event) => event.method === 'turn.aborted'),
      ).toBeTruthy();

      // The late "Allow Bash for this session" is refused before any grant…
      await expect(
        adapter.respondToRequest(
          threadId,
          subagentOpened.requestId,
          'acceptForSession',
        ),
      ).rejects.toThrow('Unknown Claude permission request');
      // …so the subagent's next Bash call still asks.
      const next = canUseTool(
        'Bash',
        { command: 'ls' },
        {
          signal,
          toolUseID: 'toolu-next',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const race = await Promise.race([
        next.then(() => ({ kind: 'auto-allowed' })),
        until((event) => event.method === 'request.opened').then(() => ({
          kind: 'asked',
        })),
      ]);
      expect(race).toEqual({ kind: 'asked' });
      await adapter.stopSession(threadId);
    });

    test('#3071: a request names its turn only when the turn itself is waiting on it', async () => {
      const threadId = 'thread-request-turn-identity';
      const { adapter, iterator, turn, canUseTool, opened } =
        await openedBashRequest(threadId, new AbortController().signal);
      // The main thread's request is the turn's own.
      expect(opened.turnId).toBe(turn.turnId);
      // A subagent's can outlive the turn, so it names none.
      void canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-sub',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const subagentOpened = (await iterator.next()).value;
      expect(subagentOpened).toMatchObject({ method: 'request.opened' });
      expect(subagentOpened.turnId).toBeUndefined();
      await adapter.stopSession(threadId);
    });

    test('#3071: requests raised while the interrupt is in flight are settled before turn.aborted, a subagent’s included', async () => {
      const threadId = 'thread-stop-gap';
      const controlled = createControlledMockQuery();
      let finishInterrupt!: () => void;
      controlled.interrupt.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishInterrupt = resolve;
          }),
      );
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const until = async (predicate: (event: any) => boolean) => {
        for (let seen = 0; seen < 30; seen++) {
          const event = (await iterator.next()).value;
          if (predicate(event)) return event;
        }
        throw new Error('expected event never arrived');
      };
      await adapter.startSession({ provider: 'claude', threadId });
      const turn = await adapter.sendTurn({ threadId, input: 'research it' });
      await until((event) => event.method === 'turn.started');
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const signal = new AbortController().signal;

      const interrupting = adapter.interruptTurn(threadId, turn.turnId);
      await vi.waitFor(() => expect(controlled.interrupt).toHaveBeenCalled());
      // The gap: the stop has been asked, its abort is not yet published.
      const subagentPermission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal,
          toolUseID: 'toolu-sub',
          agentID: 'agent-bg',
          suggestions: [],
        },
      );
      const subagentOpened = await until(
        (event) => event.method === 'request.opened',
      );
      const mainPermission = canUseTool(
        'Write',
        { file_path: 'a.ts' },
        { signal, toolUseID: 'toolu-main', suggestions: [] },
      );
      const mainOpened = await until(
        (event) => event.method === 'request.opened',
      );
      finishInterrupt();
      await expect(interrupting).resolves.toMatchObject({
        outcome: 'cancelled',
      });

      // Asserted, not awaited: a request left pending would otherwise show
      // up only as this test timing out.
      const settledNow = (permission: Promise<unknown>) =>
        Promise.race([
          permission.then(() => 'settled'),
          new Promise((resolve) => setTimeout(() => resolve('pending'), 50)),
        ]);
      expect(await settledNow(mainPermission)).toBe('settled');
      expect(await settledNow(subagentPermission)).toBe('settled');
      await expect(mainPermission).resolves.toMatchObject({ behavior: 'deny' });
      await expect(subagentPermission).resolves.toMatchObject({
        behavior: 'deny',
      });
      // Both are resolved BEFORE the abort, so nothing is open when every
      // transcript reader retires the turn's approvals on it.
      const afterGap = [
        (await iterator.next()).value,
        (await iterator.next()).value,
        (await iterator.next()).value,
      ];
      expect(afterGap.map((event) => event.method)).toEqual([
        'request.resolved',
        'request.resolved',
        'turn.aborted',
      ]);
      expect(
        afterGap
          .slice(0, 2)
          .map((event) => event.requestId)
          .sort(),
      ).toEqual([mainOpened.requestId, subagentOpened.requestId].sort());
      expect(afterGap[2]).toMatchObject({ turnId: turn.turnId });
      // The subagent's request named no turn; the adapter, not the abort,
      // is what closed it.
      expect(subagentOpened.turnId).toBeUndefined();
      await expect(
        adapter.respondToRequest(threadId, subagentOpened.requestId, 'accept'),
      ).rejects.toThrow('Unknown Claude permission request');
      await adapter.stopSession(threadId);
    });

    test('when a subagent task ends, its leftover requests are settled; the main thread’s are not', async () => {
      const threadId = 'thread-task-ended-approval';
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const until = async (predicate: (event: any) => boolean) => {
        for (let seen = 0; seen < 30; seen++) {
          const event = (await iterator.next()).value;
          if (predicate(event)) return event;
        }
        throw new Error('expected event never arrived');
      };
      await adapter.startSession({ provider: 'claude', threadId });
      await adapter.sendTurn({ threadId, input: 'research it' });
      await until((event) => event.method === 'turn.started');
      controlled.push({
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-bg',
        tool_use_id: 'toolu-bg',
        description: 'Deep research',
        uuid: 'u-1',
        session_id: 's-1',
      });
      await until((event) => event.method === 'tool.started');
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const signal = new AbortController().signal;
      const subagentPermission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal,
          toolUseID: 'toolu-sub',
          // Captured (claude-2.1.281-subagent-permission.jsonl): a
          // subagent's canUseTool agentID IS its task_id.
          agentID: 'task-bg',
          suggestions: [],
        },
      );
      const subagentOpened = await until(
        (event) => event.method === 'request.opened',
      );
      void canUseTool(
        'Write',
        { file_path: 'a.ts' },
        { signal, toolUseID: 'toolu-main', suggestions: [] },
      );
      const mainOpened = await until(
        (event) => event.method === 'request.opened',
      );

      // The subagent's task ends without its request ever being answered.
      controlled.push({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'task-bg',
        patch: { status: 'completed' },
        uuid: 'u-2',
        session_id: 's-1',
      });
      await expect(subagentPermission).resolves.toMatchObject({
        behavior: 'deny',
      });
      expect(
        await until((event) => event.method === 'request.resolved'),
      ).toMatchObject({
        requestId: subagentOpened.requestId,
        status: 'cancelled',
      });
      await expect(
        adapter.respondToRequest(
          threadId,
          subagentOpened.requestId,
          'acceptForSession',
        ),
      ).rejects.toThrow('Unknown Claude permission request');
      // The main thread's request is not a subagent's: still answerable.
      await adapter.respondToRequest(threadId, mainOpened.requestId, 'decline');
      await adapter.stopSession(threadId);
    });

    // #2348: a subagent's settle withdraws only the requests THAT subagent
    // raised (canUseTool's agentID is its task_id — captured in
    // claude-2.1.281-subagent-permission.jsonl). The old "no task is live"
    // sweep withdrew a sibling's request whenever the settle was processed
    // after the sibling's canUseTool but before its task_started.
    describe('#2348: a subagent settle withdraws only its own requests', () => {
      async function subagentHarness(threadId: string) {
        const controlled = createControlledMockQuery();
        mockQuery.mockReturnValue(controlled);
        const adapter = new ClaudeAdapter();
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        const until = async (predicate: (event: any) => boolean) => {
          for (let seen = 0; seen < 30; seen++) {
            const event = (await iterator.next()).value;
            if (predicate(event)) return event;
          }
          throw new Error('expected event never arrived');
        };
        await adapter.startSession({ provider: 'claude', threadId });
        const turn = await adapter.sendTurn({ threadId, input: 'research it' });
        await until((event) => event.method === 'turn.started');
        const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
        const askAs = (agentID: string, toolUseID: string) =>
          canUseTool(
            'Bash',
            { command: 'npm test' },
            {
              signal: new AbortController().signal,
              toolUseID,
              agentID,
              suggestions: [],
            },
          );
        return { controlled, adapter, until, askAs, turn };
      }

      test("A's settle, interleaved with B's canUseTool, withdraws A's request and leaves B's answerable", async () => {
        const threadId = 'thread-settle-lag';
        const { controlled, adapter, until, askAs } =
          await subagentHarness(threadId);
        controlled.push({
          type: 'system',
          subtype: 'task_started',
          task_id: 'task-a',
          tool_use_id: 'toolu-a',
          description: 'Subagent A',
          uuid: 'u-a1',
          session_id: 's-1',
        });
        await until((event) => event.method === 'tool.started');
        const aPermission = askAs('task-a', 'toolu-a-bash');
        const aOpened = await until(
          (event) => event.method === 'request.opened',
        );

        // B's permission arrives by direct callback, while B's own
        // `task_started` is still behind A's settle in the message stream.
        const bPermission = askAs('task-b', 'toolu-b-bash');
        const bOpened = await until(
          (event) => event.method === 'request.opened',
        );
        controlled.push({
          type: 'system',
          subtype: 'task_updated',
          task_id: 'task-a',
          patch: { status: 'completed' },
          uuid: 'u-a2',
          session_id: 's-1',
        });
        controlled.push({
          type: 'system',
          subtype: 'task_notification',
          task_id: 'task-a',
          tool_use_id: 'toolu-a',
          status: 'completed',
          summary: 'done',
          output_file: '/tmp/a.output',
          uuid: 'u-a3',
          session_id: 's-1',
        });

        // A's request: withdrawn with a plain denial, never an interrupt.
        const aResult = await aPermission;
        expect(aResult).toMatchObject({ behavior: 'deny' });
        expect(aResult).not.toHaveProperty('interrupt');
        expect(
          await until((event) => event.method === 'request.resolved'),
        ).toMatchObject({ requestId: aOpened.requestId, status: 'cancelled' });
        // Both of A's terminals have been processed…
        await until(
          (event) =>
            event.method === 'child-work.updated' &&
            event.delta.kind === 'settle' &&
            event.delta.result?.summary === 'done',
        );
        // …and B's request survived them: the user's answer reaches B.
        await adapter.respondToRequest(threadId, bOpened.requestId, 'accept');
        await expect(bPermission).resolves.toMatchObject({
          behavior: 'allow',
        });
        await adapter.stopSession(threadId);
      });

      test("the main turn completing withdraws no subagent's request", async () => {
        const threadId = 'thread-untracked-task';
        const { controlled, adapter, until, askAs } =
          await subagentHarness(threadId);
        controlled.push({
          type: 'system',
          subtype: 'task_started',
          task_id: 'task-ambient',
          tool_use_id: 'toolu-ambient',
          description: 'Housekeeping',
          skip_transcript: true,
          uuid: 'u-h1',
          session_id: 's-1',
        });
        const permission = askAs('task-ambient', 'toolu-ambient-bash');
        const opened = await until(
          (event) => event.method === 'request.opened',
        );
        controlled.push({
          type: 'result',
          is_error: false,
          result: 'done',
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
          uuid: 'main-result',
          session_id: 's-1',
        });
        await until((event) => event.method === 'turn.completed');

        await adapter.respondToRequest(threadId, opened.requestId, 'accept');
        await expect(permission).resolves.toMatchObject({ behavior: 'allow' });
        await adapter.stopSession(threadId);
      });

      test('an interrupt still cancels a subagent request with interrupt', async () => {
        const threadId = 'thread-interrupt-keeps-cancel';
        const { adapter, until, askAs, turn } = await subagentHarness(threadId);
        const permission = askAs('task-b', 'toolu-b-bash');
        await until((event) => event.method === 'request.opened');

        await adapter.interruptTurn(threadId, turn.turnId);

        await expect(permission).resolves.toMatchObject({
          behavior: 'deny',
          interrupt: true,
        });
        await adapter.stopSession(threadId);
      });
    });

    test('a main-thread request under a named Station agent carries no agentId', async () => {
      const threadId = 'thread-named-agent-approval';
      mockQuery.mockReturnValue(createControlledMockQuery());
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'claude',
        threadId,
        agent: { name: 'Plugin Author', prompt: 'You author plugins.' },
      } as never);
      await iterator.next();
      await iterator.next();
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      void canUseTool(
        'Bash',
        { command: 'ls' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-main',
          suggestions: [],
        },
      );
      const opened = (await iterator.next()).value;
      expect(opened).toMatchObject({ method: 'request.opened' });
      // The SDK sets `agentID` only "if running within the context of a
      // sub-agent" (sdk.d.ts); the adapter never derives it from the Station
      // agent, so a named agent's own calls are never read as a subagent's.
      expect(opened.payload).not.toHaveProperty('agentId');
      await adapter.stopSession(threadId);
    });

    test('with no background task live, an interrupt settles a subagent’s request too', async () => {
      const threadId = 'thread-foreground-subagent-approval';
      mockQuery.mockReturnValue(createControlledMockQuery());
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({ provider: 'claude', threadId });
      await iterator.next();
      await iterator.next();
      const turn = await adapter.sendTurn({ threadId, input: 'delegate it' });
      await iterator.next();
      const canUseTool = mockQuery.mock.calls[0][0].options.canUseTool;
      const permission = canUseTool(
        'Bash',
        { command: 'npm test' },
        {
          signal: new AbortController().signal,
          toolUseID: 'toolu-fg-sub',
          agentID: 'agent-fg',
          suggestions: [],
        },
      );
      const opened = (await iterator.next()).value;
      await adapter.interruptTurn(threadId, turn.turnId);
      await expect(permission).resolves.toMatchObject({ behavior: 'deny' });
      expect((await iterator.next()).value).toMatchObject({
        method: 'request.resolved',
        requestId: opened.requestId,
        status: 'cancelled',
      });
      await adapter.stopSession(threadId);
    });

    test('an SDK abort of the gated call settles the open request', async () => {
      const threadId = 'thread-aborted-approval';
      const controller = new AbortController();
      const { adapter, iterator, canUseTool, permission, opened } =
        await openedBashRequest(threadId, controller.signal);

      controller.abort();
      // A bounded wait: a regression reads as "never settled", not as a
      // 30-second suite timeout.
      const settled = await Promise.race([
        permission,
        new Promise((resolve) =>
          setTimeout(() => resolve('NOT_SETTLED_AFTER_ABORT'), 1_000),
        ),
      ]);
      expect(settled).toMatchObject({ behavior: 'deny' });
      expect((await iterator.next()).value).toMatchObject({
        method: 'request.resolved',
        requestId: opened.requestId,
        status: 'cancelled',
      });
      await expectNoGrant(
        adapter,
        iterator,
        threadId,
        canUseTool,
        opened.requestId,
      );
      await adapter.stopSession(threadId);
    });
  });

  test('an interrupt rejection leaves the stopped-result drop armed (#921)', async () => {
    const controlled = createControlledMockQuery();
    controlled.interrupt.mockRejectedValueOnce(
      new Error('interrupt acknowledgement failed'),
    );
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-rejected-interrupt',
    });
    await iterator.next();
    await iterator.next();
    const turn = await adapter.sendTurn({
      threadId: 'thread-rejected-interrupt',
      input: 'work',
    });
    await iterator.next();

    await expect(
      adapter.interruptTurn('thread-rejected-interrupt', turn.turnId),
    ).rejects.toThrow('interrupt acknowledgement failed');
    controlled.push({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'interrupted despite rejected acknowledgement',
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 0 },
      uuid: 'result-rejected-interrupt',
      session_id: 'thread-rejected-interrupt',
    });

    expect((await iterator.next()).value).toMatchObject({
      method: 'token-usage.updated',
    });
    const NO_ERROR = Symbol('no-error');
    expect(
      await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise((resolve) => setTimeout(() => resolve(NO_ERROR), 50)),
      ]),
    ).toBe(NO_ERROR);
  });

  test('a rejected second Stop cannot disarm the first Stop result (#921)', async () => {
    const controlled = createControlledMockQuery();
    controlled.interrupt
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('already interrupted'));
    mockQuery.mockReturnValue(controlled);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-double-stop',
    });
    await iterator.next();
    await iterator.next();
    const turn = await adapter.sendTurn({
      threadId: 'thread-double-stop',
      input: 'work',
    });
    await iterator.next();

    await expect(
      adapter.interruptTurn('thread-double-stop', turn.turnId),
    ).resolves.toMatchObject({ outcome: 'cancelled' });
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.aborted',
      turnId: turn.turnId,
    });
    await expect(
      adapter.interruptTurn('thread-double-stop', turn.turnId),
    ).rejects.toThrow('already interrupted');
    controlled.push({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'interrupted',
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 0 },
      uuid: 'result-double-stop',
      session_id: 'thread-double-stop',
    });

    expect((await iterator.next()).value).toMatchObject({
      method: 'token-usage.updated',
    });
    const NO_ERROR = Symbol('no-error');
    expect(
      await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise((resolve) => setTimeout(() => resolve(NO_ERROR), 50)),
      ]),
    ).toBe(NO_ERROR);
  });

  test('maps a session-level approvalMode to Claude permissionMode at session start (#727)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-approval',
      modelOptions: { approvalMode: 'auto' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({ permissionMode: 'acceptEdits' }),
    });
  });

  test('session.configured carries the resolved approvalMode alongside permissionMode (#727 review round 3, item 1)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-applied-mode',
      modelOptions: { approvalMode: 'auto' },
    });

    await iterator.next(); // session.started
    const configured = await iterator.next();
    expect(configured.value).toMatchObject({
      method: 'session.configured',
      metadata: { approvalMode: 'auto', permissionMode: 'acceptEdits' },
    });
  });

  test('an absent approvalMode omits permissionMode so Claude settings apply (station#1950)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-approval-default',
    });

    const options = mockQuery.mock.calls[0]?.[0]?.options as Record<
      string,
      unknown
    >;
    expect(options).not.toHaveProperty('permissionMode');
  });

  test.each(['probe', 'ordinary', 'mismatched server'] as const)(
    'records generated probe ids only for the matching delivery Agent (%s)',
    async (kind) => {
      const suffix = 'a'.repeat(32);
      let serverId = `probe${suffix}`;
      let slug = kind === 'ordinary' ? 'ordinary-agent' : `delivery-${suffix}`;
      if (kind === 'probe') {
        let createdServerId = '';
        // Exercise the actual id generator without creating a skill package.
        // Setup stays local, and the SDK stream below is mocked.
        const prepared = await deliveryScenarios[0].prepare({
          engine: 'codex',
          connectionId: 'probe-engine',
          cwd: '/tmp',
          model: 'probe-model',
          delivery: {},
          deferCleanup: () => {},
          setupApi: async (path, body) => {
            if (path === '/integrations' && body && typeof body === 'object') {
              const id = Reflect.get(body, 'id');
              if (typeof id !== 'string')
                throw new Error('Missing authored integration id');
              createdServerId = id;
              return { data: {} };
            }
            if (path === '/integrations')
              return {
                data: [
                  {
                    id: createdServerId,
                    tools: [{ toolName: 'ping' }, { toolName: 'blocked' }],
                  },
                ],
              };
            if (path === `/integrations/${createdServerId}/reconnect`)
              return { data: { probe: { ok: true } } };
            if (
              [
                `/integrations/${createdServerId}/tools/apply`,
                `/integrations/${createdServerId}/enabled`,
                '/agents',
              ].includes(path)
            )
              return { data: {} };
            throw new Error(`Unexpected preparation route: ${path}`);
          },
        });
        if (!prepared.state)
          throw new Error('Probe preparation did not produce its ids');
        serverId = prepared.state.serverId;
        slug = prepared.state.skillId;
      }
      mockQuery.mockReturnValue(
        createMockQuery([
          {
            type: 'system',
            subtype: 'init',
            session_id: 'claude-session',
            cwd: '/tmp',
            model: 'claude-sonnet-4-6',
            permissionMode: 'auto',
            uuid: 'probe-init',
            tools: [`mcp__${serverId}__ping`, 'mcp__private__secret'],
          },
        ]),
      );
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider: 'claude',
        threadId: `probe-inventory-${kind}`,
        agent: {
          slug,
          toolServers: [
            {
              id: kind === 'mismatched server' ? 'another-server' : serverId,
              command: 'node',
              args: ['fixture.mjs'],
            },
          ],
        },
      });
      await iterator.next();
      await iterator.next();
      const init = (await iterator.next()).value;
      if (kind === 'probe')
        expect(init?.metadata?.engineToolNames).toEqual([
          `mcp__${serverId}__ping`,
        ]);
      else expect(init?.metadata).not.toHaveProperty('engineToolNames');
      expect(JSON.stringify(init)).not.toContain('mcp__private__secret');
    },
  );

  test('init permissionMode auto is reported as the applied approval mode (station#1950)', async () => {
    mockQuery.mockReturnValue(
      createMockQuery([
        {
          type: 'system',
          subtype: 'init',
          session_id: 'claude-session',
          cwd: '/tmp',
          model: 'claude-sonnet-4-6',
          permissionMode: 'auto',
          uuid: 'init-auto',
        },
      ]),
    );
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-inherit-auto',
    });

    await iterator.next(); // session.started
    await iterator.next(); // session.configured (spawn, no claimed mode)
    const initConfigured = await iterator.next();
    expect(initConfigured.value).toMatchObject({
      method: 'session.configured',
      metadata: { permissionMode: 'auto', approvalMode: 'auto' },
    });
  });

  test('a raw permissionMode: "plan" escape hatch still wins over approvalMode (#727)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-plan',
      confinement: 'host',
      modelOptions: { approvalMode: 'never', permissionMode: 'plan' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({ permissionMode: 'plan' }),
    });
  });

  test('starting a session in never grants allowDangerouslySkipPermissions at spawn (#727 review item 1a)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-never-start',
      // #2494: an operator (`host`) start; absent is `workspace`.
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
      }),
    });
  });

  test('a session NOT started in never omits allowDangerouslySkipPermissions (#727 review item 1a)', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-never-not-start',
      modelOptions: { approvalMode: 'ask' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'default',
        allowDangerouslySkipPermissions: undefined,
      }),
    });
  });

  test.each([
    ['a confined session applied at auto', 'auto', 'workspace', 'acceptEdits'],
    ['a host session at never', 'never', 'host', 'bypassPermissions'],
  ] as const)(
    '#2493: session.configured and turn.started report %s with its confinement',
    async (_label, approvalMode, confinement, permissionMode) => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const threadId = `thread-confinement-${confinement}`;

      await adapter.startSession({
        provider: 'claude',
        threadId,
        modelOptions: { approvalMode },
        confinement,
      });
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value).toMatchObject({
        method: 'session.configured',
        metadata: {
          permissionMode,
          allowDangerouslySkipPermissions: approvalMode === 'never',
          approvalMode,
          confinement,
        },
      });

      await adapter.sendTurn({
        threadId,
        input: 'go',
        modelOptions: { approvalMode },
        confinement,
      });
      let turnStarted: IteratorResult<any> | undefined;
      for (let seen = 0; seen < 10; seen += 1) {
        const next = await iterator.next();
        if (next.value?.method === 'turn.started') {
          turnStarted = next;
          break;
        }
      }
      expect(turnStarted?.value?.metadata).toMatchObject({
        approvalMode,
        confinement,
      });
    },
  );

  test('a later turn without approvalMode does not reset Claude to default (station#1950)', async () => {
    const mockedQuery = createMockQuery([]);
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-keep-engine-default',
      modelOptions: { approvalMode: 'auto' },
    });
    await adapter.sendTurn({
      threadId: 'thread-keep-engine-default',
      input: 'follow-up',
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();
  });

  test('a per-turn approvalMode downgrade (auto -> ask) calls setPermissionMode and reaches Claude from the next turn (#727)', async () => {
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-turn-override',
      modelOptions: { approvalMode: 'auto' },
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();

    // Same mode as session start — no redundant SDK call.
    await adapter.sendTurn({
      threadId: 'thread-turn-override',
      input: 'first turn',
      modelOptions: { approvalMode: 'auto' },
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();
    await completeClaudeTurn(mockedQuery, 'thread-turn-override');

    // A changed override calls the live SDK control to apply it starting
    // with this turn, without restarting the session.
    await adapter.sendTurn({
      threadId: 'thread-turn-override',
      input: 'second turn',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledTimes(1);
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledWith('default');
    await completeClaudeTurn(mockedQuery, 'thread-turn-override');

    // Same mode again — idempotent, no second call.
    await adapter.sendTurn({
      threadId: 'thread-turn-override',
      input: 'third turn',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledTimes(1);
  });

  test('mid-session escalation to never WITHOUT the spawn-time flag is rejected: no setPermissionMode call, a runtime.warning is published, and the turn still proceeds (#727 review item 1b, CRITICAL)', async () => {
    const mockedQuery = createMockQuery([]);
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-escalate-rejected',
      modelOptions: { approvalMode: 'ask' },
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured

    await adapter.sendTurn({
      threadId: 'thread-escalate-rejected',
      input: 'try to go full access mid-session',
      modelOptions: { approvalMode: 'never' },
      recoveryCorrelationId: 'recovery-correlation-claude',
    });

    // The SDK call that would actually switch to bypassPermissions must
    // never happen — the process was not spawned with
    // allowDangerouslySkipPermissions, and the SDK forbids granting that
    // mid-session.
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalled();

    const warning = await iterator.next();
    expect(warning.value).toMatchObject({
      method: 'runtime.warning',
      severity: 'warning',
      code: 'approval-escalation-requires-restart',
      details: {
        requestedApprovalMode: 'never',
        revertToApprovalMode: 'ask',
      },
    });

    // The turn still proceeds (it is not blocked outright) — but its
    // durable record reflects the mode that ACTUALLY applied, not the
    // rejected request, and flags the rejection explicitly.
    const turnStarted = await iterator.next();
    expect(turnStarted.value).toMatchObject({
      method: 'turn.started',
      metadata: {
        permissionMode: 'default',
        approvalMode: 'ask',
        approvalEscalationRejected: true,
        recoveryCorrelationId: 'recovery-correlation-claude',
      },
    });
  });

  test('a host start below full access takes the bypass grant at spawn, so a later full-access turn applies with no restart', async () => {
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    const threadId = 'thread-host-ask-escalate';
    // Whoever runs the suite: the engine's root guard is out of play.
    vi.stubEnv('IS_SANDBOX', '1');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    await adapter.startSession({
      provider: 'claude',
      threadId,
      // An operator start: its caller proved it may grant full access.
      confinement: 'host',
      modelOptions: { approvalMode: 'ask' },
    });
    // Granted, but not used: the engine starts at Ask.
    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'default',
        allowDangerouslySkipPermissions: true,
      }),
    });
    await iterator.next(); // session.started
    expect((await iterator.next()).value).toMatchObject({
      method: 'session.configured',
      metadata: { approvalMode: 'ask', allowDangerouslySkipPermissions: true },
    });

    await adapter.sendTurn({
      threadId,
      input: 'switch to full access mid-chat',
      modelOptions: { approvalMode: 'never' },
      confinement: 'host',
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledWith(
      'bypassPermissions',
    );
    const turnStarted = await iterator.next();
    expect(turnStarted.value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalMode: 'never' },
    });
    expect(turnStarted.value.metadata).not.toHaveProperty(
      'approvalEscalationRejected',
      true,
    );
  });

  test('a host plan start is not granted bypass, which the engine would read as permission to skip prompts in plan mode', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    vi.stubEnv('IS_SANDBOX', '1');
    try {
      const adapter = new ClaudeAdapter();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-host-plan',
        confinement: 'host',
        modelOptions: { permissionMode: 'plan' },
      });
      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          permissionMode: 'plan',
          allowDangerouslySkipPermissions: undefined,
        }),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('a host start with no mode from Station is not granted bypass: the engine settings decide alone', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-host-no-mode',
      confinement: 'host',
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        allowDangerouslySkipPermissions: undefined,
      }),
    });
  });

  test('full access on a session spawned without the bypass grant asks for an engine relaunch; a granted one does not', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    vi.stubEnv('IS_SANDBOX', '1');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-no-grant',
      confinement: 'host',
    });
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-granted',
      confinement: 'host',
      modelOptions: { approvalMode: 'ask' },
    });

    expect(
      adapter.turnNeedsEngineRelaunch('thread-no-grant', {
        approvalMode: 'never',
      }),
    ).toBe(true);
    // Only full access needs the spawn-time grant.
    expect(
      adapter.turnNeedsEngineRelaunch('thread-no-grant', {
        approvalMode: 'auto',
      }),
    ).toBe(false);
    expect(
      adapter.turnNeedsEngineRelaunch('thread-granted', {
        approvalMode: 'never',
      }),
    ).toBe(false);
    expect(
      adapter.turnNeedsEngineRelaunch('thread-unknown', {
        approvalMode: 'never',
      }),
    ).toBe(false);
  });

  test('no relaunch is asked for as root outside a sandbox, where a fresh start with the grant would fail', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-root-no-grant',
      confinement: 'host',
    });
    const realGetuid = process.getuid;
    process.getuid = () => 0;
    vi.stubEnv('IS_SANDBOX', undefined);
    vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', undefined);
    try {
      expect(
        adapter.turnNeedsEngineRelaunch('thread-root-no-grant', {
          approvalMode: 'never',
        }),
      ).toBe(false);
    } finally {
      process.getuid = realGetuid;
      vi.unstubAllEnvs();
    }
  });

  test('a host start below full access is not granted bypass as root outside a sandbox, where the engine would refuse it', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    // Defined where the platform has none (Windows), so the guard sees root.
    const realGetuid = process.getuid;
    process.getuid = () => 0;
    vi.stubEnv('IS_SANDBOX', undefined);
    vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', undefined);
    try {
      const adapter = new ClaudeAdapter();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-host-root',
        confinement: 'host',
        modelOptions: { approvalMode: 'ask' },
      });
      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          permissionMode: 'default',
          allowDangerouslySkipPermissions: undefined,
        }),
      });
    } finally {
      process.getuid = realGetuid;
      vi.unstubAllEnvs();
    }
  });

  test('a workspace start below full access is not granted bypass at spawn', async () => {
    mockQuery.mockReturnValue(createMockQuery([]));
    const adapter = new ClaudeAdapter();

    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-workspace-ask',
      confinement: 'workspace',
      modelOptions: { approvalMode: 'ask' },
    });

    expect(mockQuery).toHaveBeenCalledWith({
      prompt: expect.anything(),
      options: expect.objectContaining({
        permissionMode: 'default',
        allowDangerouslySkipPermissions: undefined,
      }),
    });
  });

  test('#2436: the server re-applies a refused full access on every turn; the warning is sent once, the refusal is reported on each turn, and a different posture re-arms it', async () => {
    // Controlled, so each turn can end before the next is sent: a send while
    // a turn is still owed is refused (#2415/#2324).
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-refused-repeat',
      modelOptions: { approvalMode: 'ask' },
    });
    await iterator.next(); // session.started
    await iterator.next(); // session.configured
    const THREAD = 'thread-refused-repeat';
    const turn = (approvalMode: string) =>
      adapter.sendTurn({
        threadId: 'thread-refused-repeat',
        input: 'go',
        modelOptions: { approvalMode },
      });

    await turn('never');
    expect((await iterator.next()).value).toMatchObject({
      method: 'runtime.warning',
      code: 'approval-escalation-requires-restart',
    });
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalEscalationRejected: true },
    });
    await completeClaudeTurn(mockedQuery, THREAD, iterator);

    // The next turn, same recorded posture: no second warning, and the turn
    // still says it was refused.
    await turn('never');
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalMode: 'ask', approvalEscalationRejected: true },
    });
    await completeClaudeTurn(mockedQuery, THREAD, iterator);

    // A different posture applies, then full access is decided again: that
    // is a new refusal, and it is warned about.
    await turn('auto');
    expect((await iterator.next()).value).toMatchObject({
      method: 'turn.started',
      metadata: { approvalMode: 'auto' },
    });
    await completeClaudeTurn(mockedQuery, THREAD, iterator);
    await turn('never');
    expect((await iterator.next()).value).toMatchObject({
      method: 'runtime.warning',
      code: 'approval-escalation-requires-restart',
    });
    expect(mockedQuery.setPermissionMode).not.toHaveBeenCalledWith(
      'bypassPermissions',
    );
  });

  test('an escalation to never WITH the spawn-time flag already granted still applies via setPermissionMode (#727 review item 1b)', async () => {
    const mockedQuery = createControlledMockQuery();
    mockQuery.mockReturnValue(mockedQuery);
    const adapter = new ClaudeAdapter();

    // Started in 'never' — allowDangerouslySkipPermissions was granted once
    // at spawn and stays valid for the life of the process even after a
    // mid-session downgrade.
    await adapter.startSession({
      provider: 'claude',
      threadId: 'thread-escalate-allowed',
      // #2494: an operator (`host`) start; absent is `workspace`.
      confinement: 'host',
      modelOptions: { approvalMode: 'never' },
    });

    await adapter.sendTurn({
      threadId: 'thread-escalate-allowed',
      input: 'downgrade',
      modelOptions: { approvalMode: 'ask' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenLastCalledWith('default');
    await completeClaudeTurn(mockedQuery, 'thread-escalate-allowed');

    await adapter.sendTurn({
      threadId: 'thread-escalate-allowed',
      input: 'escalate back to full access',
      modelOptions: { approvalMode: 'never' },
    });
    expect(mockedQuery.setPermissionMode).toHaveBeenLastCalledWith(
      'bypassPermissions',
    );
    expect(mockedQuery.setPermissionMode).toHaveBeenCalledTimes(2);
  });

  describe('#895 wave A: skills materialization channel delivery', () => {
    let scratch: string;

    function writeSkillSource(
      id: string,
      files: Record<string, string>,
    ): string {
      const dir = join(scratch, 'source', id);
      mkdirSync(dir, { recursive: true });
      for (const [relativePath, fileContent] of Object.entries(files)) {
        const filePath = join(dir, relativePath);
        mkdirSync(join(filePath, '..'), { recursive: true });
        writeFileSync(filePath, fileContent);
      }
      return dir;
    }

    beforeEach(() => {
      scratch = join(
        tmpdir(),
        `station-claude-adapter-skills-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(scratch, { recursive: true });
    });

    afterEach(() => {
      rmSync(scratch, { recursive: true, force: true });
    });

    test("input.agent.skills materializes exactly the agent's skills and ignores getProvideSkills", async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeSkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const getProvideSkills = vi.fn();
      const adapter = new ClaudeAdapter({
        getProvideSkills,
        resolveSkillDir: async () => {
          throw new Error('must not be called: agent.skills wins');
        },
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-agent-skills',
        cwd: scratch,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });

      expect(getProvideSkills).not.toHaveBeenCalled();
      expect(
        existsSync(join(scratch, '.claude', 'skills', 'writing', 'SKILL.md')),
      ).toBe(true);
    });

    test('an authored empty input.agent.skills materializes nothing even when the connection opts skills in', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const resolveSkillDir = vi.fn();
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir,
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-agent-empty-skills',
        cwd: scratch,
        agent: { slug: 'my-agent', skills: [] },
      });

      expect(resolveSkillDir).not.toHaveBeenCalled();
      expect(existsSync(join(scratch, '.claude', 'skills'))).toBe(false);
    });

    test("an absent input.agent falls back to the connection's getProvideSkills", async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeSkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async (id) => (id === 'writing' ? writingDir : null),
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-connection-default-skills',
        cwd: scratch,
      });

      expect(
        existsSync(join(scratch, '.claude', 'skills', 'writing', 'SKILL.md')),
      ).toBe(true);
    });

    test('session.configured carries a capabilityDelivery receipt with materialized and skipped skills (one unknown id \u2192 not-found)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeSkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing', 'missing-skill'],
        resolveSkillDir: async (id) => (id === 'writing' ? writingDir : null),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-connection-default-skills-receipt',
        cwd: scratch,
      });

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery).toEqual({
        skills: {
          source: 'connection-default',
          requested: ['writing', 'missing-skill'],
          delivered: ['writing'],
          undelivered: [
            {
              capability: 'skills',
              id: 'missing-skill',
              reason: 'not-found',
            },
          ],
        },
      });
    });

    test('#895 review MEDIUM: authored agent.skills with no session cwd receipts every requested id as materialization-skipped/no-session-cwd, and the session still starts', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const session = await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-agent-skills-no-cwd',
        // No cwd: materialization cannot begin, but the requested ids must
        // still be receipted, not silently dropped.
        agent: {
          slug: 'my-agent',
          skills: [
            { id: 'writing', dir: '/skills/writing' },
            { id: 'reviewing', dir: '/skills/reviewing' },
          ],
        },
      });

      expect(session.status).toBe('connecting');
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery).toEqual({
        skills: {
          source: 'agent',
          requested: ['writing', 'reviewing'],
          delivered: [],
          undelivered: [
            {
              capability: 'skills',
              id: 'writing',
              reason: 'materialization-skipped',
              detail: 'no-session-cwd',
            },
            {
              capability: 'skills',
              id: 'reviewing',
              reason: 'materialization-skipped',
              detail: 'no-session-cwd',
            },
          ],
        },
      });
    });

    test('receipts a global-config-target skip as global-config-target-refused in session.configured metadata', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      // `scratch` itself stands in for the user's global Claude config home
      // — a dirless/home-defaulted session cwd is the live hazard the guard
      // exists for (agent-engine-unification.md §6.1).
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async () => {
          throw new Error('must not be called: refused before resolution');
        },
      });
      // Point CLAUDE_CONFIG_DIR at `scratch` itself so the adapter's own
      // `defaultClaudeGlobalConfigDirs()` call site resolves the global
      // config dir to exactly the session cwd.
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = scratch;
      try {
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-global-config-refused',
          cwd: scratch,
        });

        await iterator.next(); // session.started
        const configured = await iterator.next();
        expect(configured.value.metadata.capabilityDelivery).toEqual({
          skills: {
            source: 'connection-default',
            requested: ['writing'],
            delivered: [],
            undelivered: [
              {
                capability: 'skills',
                id: 'writing',
                reason: 'global-config-target-refused',
              },
            ],
          },
        });
        expect(existsSync(join(scratch, '.claude', 'skills'))).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });

    test('counts global-config-target-refused on the undelivered counter', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async () => {
          throw new Error('must not be called: refused before resolution');
        },
      });
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = scratch;
      try {
        const addSpy = vi.spyOn(agentCapabilityUndelivered, 'add');
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-global-config-refused-counter',
          cwd: scratch,
        });
        expect(addSpy).toHaveBeenCalledWith(1, {
          provider: 'claude',
          capability: 'skills',
          reason: 'global-config-target-refused',
        });
        addSpy.mockRestore();
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });
  });

  describe('station#1174: cwd-less skills overlay', () => {
    let stationHome: string;
    let previousStationHome: string | undefined;

    function writeOverlaySkillSource(
      id: string,
      files: Record<string, string>,
    ): string {
      const dir = join(stationHome, 'source', id);
      mkdirSync(dir, { recursive: true });
      for (const [relativePath, fileContent] of Object.entries(files)) {
        const filePath = join(dir, relativePath);
        mkdirSync(join(filePath, '..'), { recursive: true });
        writeFileSync(filePath, fileContent);
      }
      return dir;
    }

    beforeEach(() => {
      stationHome = join(
        tmpdir(),
        `station-claude-adapter-overlay-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(stationHome, { recursive: true });
      previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = stationHome;
    });

    afterEach(() => {
      if (previousStationHome === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previousStationHome;
      rmSync(stationHome, { recursive: true, force: true });
    });

    test('a cwd-less session (cwdDefaulted) materializes an authored skill into the Station-owned overlay -- delivered, not refused', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeOverlaySkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      const homeDefaultedCwd = join(stationHome, 'fake-home-cwd');

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-cwdless-overlay',
        cwd: homeDefaultedCwd,
        cwdDefaulted: true,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });

      const overlayDir = join(
        stationHome,
        'claude-skill-overlays',
        'thread-cwdless-overlay',
      );
      expect(
        existsSync(
          join(overlayDir, '.claude', 'skills', 'writing', 'SKILL.md'),
        ),
      ).toBe(true);
      // Never materialized into the real (home-defaulted) cwd -- the
      // section 6.1 workspace-overlay channel would have refused that.
      expect(
        existsSync(join(homeDefaultedCwd, '.claude', 'skills', 'writing')),
      ).toBe(false);

      const lastCall = mockQuery.mock.calls.at(-1)?.[0];
      expect(lastCall.options.cwd).toBe(homeDefaultedCwd);
      expect(lastCall.options.additionalDirectories).toEqual([overlayDir]);

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery).toEqual({
        skills: {
          source: 'agent',
          requested: ['writing'],
          delivered: ['writing'],
          undelivered: [],
        },
      });
    });

    test('a session WITH a real cwd (cwdDefaulted absent) is unaffected -- no additionalDirectories, skills still land under <cwd>/.claude/skills', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const projectCwd = join(stationHome, 'project');
      mkdirSync(projectCwd, { recursive: true });
      const writingDir = writeOverlaySkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-real-cwd-unaffected',
        cwd: projectCwd,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });

      expect(
        existsSync(
          join(projectCwd, '.claude', 'skills', 'writing', 'SKILL.md'),
        ),
      ).toBe(true);
      expect(existsSync(join(stationHome, 'claude-skill-overlays'))).toBe(
        false,
      );
      const lastCall = mockQuery.mock.calls.at(-1)?.[0];
      expect(lastCall.options.additionalDirectories).toBeUndefined();
    });

    test('stopSession cleans up and fully removes the Station-owned overlay directory', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const writingDir = writeOverlaySkillSource('writing', {
        'SKILL.md': '# Writing\n',
      });
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-overlay-stop',
        cwd: join(stationHome, 'fake-home-cwd-stop'),
        cwdDefaulted: true,
        agent: {
          slug: 'my-agent',
          skills: [{ id: 'writing', dir: writingDir }],
        },
      });
      const overlayDir = join(
        stationHome,
        'claude-skill-overlays',
        'thread-overlay-stop',
      );
      expect(existsSync(overlayDir)).toBe(true);

      await adapter.stopSession('thread-overlay-stop');

      expect(existsSync(overlayDir)).toBe(false);
    });

    test('isGlobalConfigTarget guard is untouched: a non-overlay session with cwd pointed at the global config dir is still refused', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getProvideSkills: async () => ['writing'],
        resolveSkillDir: async () => {
          throw new Error('must not be called: refused before resolution');
        },
      });
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = stationHome;
      try {
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-guard-unchanged',
          cwd: stationHome,
        });
        await iterator.next(); // session.started
        const configured = await iterator.next();
        expect(
          configured.value.metadata.capabilityDelivery.skills.undelivered,
        ).toEqual([
          {
            capability: 'skills',
            id: 'writing',
            reason: 'global-config-target-refused',
          },
        ]);
        expect(existsSync(join(stationHome, '.claude', 'skills'))).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });
  });

  describe('#895 wave B: agent-authored system prompt', () => {
    const makeTempDir = trackTempDirs();
    test("startSession passes systemPrompt { type: 'preset', preset: 'claude_code', append } to query() when input.agent.systemPrompt is set, and merges a systemPrompt delivery report into session.configured", async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-system-prompt',
        agent: {
          slug: 'my-agent',
          systemPrompt: 'You are a specialized writing assistant.',
        },
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          systemPrompt: {
            type: 'preset',
            preset: 'claude_code',
            append: 'You are a specialized writing assistant.',
          },
        }),
      });

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery.systemPrompt).toEqual(
        {
          source: 'agent',
          requested: ['agent-prompt'],
          delivered: ['agent-prompt'],
          undelivered: [],
        },
      );
    });

    test('startSession leaves options.systemPrompt entirely unset when no agent prompt is resolved (byte-identical SDK options)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-system-prompt',
      });

      const queryArgs = mockQuery.mock.calls[0][0] as { options: unknown };
      expect(
        'systemPrompt' in (queryArgs.options as Record<string, unknown>),
      ).toBe(false);
    });

    test('startSession keeps the promptless SDK options shape apart from the required engine-spawn TMPDIR', async () => {
      // A Claude config home with no settings.json, so the developer's own
      // settings cannot change the AGENTS.md setting below.
      vi.stubEnv(
        'CLAUDE_CONFIG_DIR',
        makeTempDir('station-claude-options-shape-'),
      );
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      mockQuery.mockReturnValue(createMockQuery([]));
      // A pinned bundled version, so the SDK in node_modules cannot change
      // whether the thinking-display flag below is passed.
      const adapter = new ClaudeAdapter({
        readBundledVersion: () => '2.1.224',
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-system-prompt-baseline',
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: Record<string, unknown>;
      };
      expect(queryArgs.options).toEqual({
        cwd: undefined,
        // The artifacts setting is off by default, which disallows the tool.
        disallowedTools: ['Artifact'],
        model: undefined,
        resume: undefined,
        // A supplied title skips the engine's own session-naming request.
        title: 'Station conversation thread-no-system-prompt-baseline',
        includePartialMessages: true,
        includeHookEvents: true,
        // station#1877: asks the SDK to summarise what a subagent is doing.
        // task_progress.summary is documented as carrying the model-generated
        // status only when this is on, so without it a background subagent
        // reports its description once and then goes silent.
        agentProgressSummaries: true,
        // station#1877: declares that Station renders a per-task stop control
        // wired to `stop_task`. Fail-closed both ways, so it ships with that
        // control and never without it.
        perTaskStopAffordance: true,
        persistSession: false,
        env: scrubBootInternalSecrets({
          ...process.env,
          CLAUDE_CODE_ARTIFACT: '0',
          TMPDIR: engineSpawnTmpDirPath(),
        }),
        // #2932: Station owns the engine spawn to read permission asks.
        spawnClaudeCodeProcess: expect.any(Function),
        canUseTool: expect.any(Function),
        allowDangerouslySkipPermissions: undefined,
        thinking: undefined,
        extraArgs: { 'thinking-display': 'summarized' },
        effort: undefined,
        // AGENTS.md beside CLAUDE.md (claude-instruction-files.ts).
        settings: {
          pluginConfigs: {
            'agents-md@builtin': {
              options: { instructionFiles: 'claude-md-and-agents-md' },
            },
          },
        },
        // #4828: every session marks the conversation on a native web read;
        // with no Agent there is no PreToolUse policy.
        hooks: {
          Stop: [{ hooks: [expect.any(Function)] }],
          PostToolUse: [{ hooks: [expect.any(Function)] }],
          PostToolUseFailure: [{ hooks: [expect.any(Function)] }],
          UserPromptSubmit: [{ hooks: [expect.any(Function)] }],
        },
      });
    });

    test('a new session names itself so the engine skips its title request; a resume keeps its recorded title', async () => {
      // The engine asks the model to title a session from its first prompt
      // unless `title` is supplied. Station names conversations itself, so a
      // new session always supplies one. The SDK documents the option as having
      // no effect on a resumed session's persisted title, so none is sent.
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({ provider: 'claude', threadId: 'titled' });
      const fresh = mockQuery.mock.calls.at(-1)?.[0].options as Record<
        string,
        unknown
      >;
      expect(fresh.resume).toBeUndefined();
      expect(fresh.title).toBe('Station conversation titled');
      await adapter.stopSession('titled');

      await adapter.startSession({
        provider: 'claude',
        threadId: 'titled',
        resumeCursor: 'native-titled',
      });
      const resumed = mockQuery.mock.calls.at(-1)?.[0].options as Record<
        string,
        unknown
      >;
      expect(resumed.resume).toBe('native-titled');
      expect('title' in resumed).toBe(false);
      await adapter.stopAll();
    });
  });

  describe('#1157: agent-authored MCP tool servers (Claude Agent SDK mcpServers channel)', () => {
    test('awaits OAuth preparation and delivers only the Station proxy route', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        resolveMcpOAuth: async () =>
          new Map([
            [
              'workspace',
              'http://127.0.0.1:43143/mcp/oauth-proxy/workspace/oauth-delivery?token=scoped-proxy-credential',
            ],
          ]),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'oauth-delivery',
        agent: {
          slug: 'oauth-agent',
          toolServers: [
            {
              id: 'workspace',
              transport: 'streamable-http',
              endpoint: 'https://oauth.example/mcp',
            },
          ],
        },
      });
      const { options } = mockQuery.mock.calls[0][0];
      expect(options.mcpServers.workspace).toEqual({
        type: 'http',
        url: 'http://127.0.0.1:43143/mcp/oauth-proxy/workspace/oauth-delivery?token=scoped-proxy-credential',
      });
      expect(JSON.stringify(options.env)).not.toContain(
        'scoped-proxy-credential',
      );
      expect(JSON.stringify(options.env)).not.toContain('STATION_MCP_OAUTH_');
      await adapter.stopAll();
    });

    test('needs-sign-in prevents the Claude SDK from starting', async () => {
      const adapter = new ClaudeAdapter({
        resolveMcpOAuth: async () => {
          throw new Error('Integration workspace needs sign-in');
        },
      });
      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'oauth-refusal',
          agent: {
            slug: 'oauth-agent',
            toolServers: [
              {
                id: 'workspace',
                transport: 'streamable-http',
                endpoint: 'https://oauth.example/mcp',
              },
            ],
          },
        }),
      ).rejects.toThrow('needs sign-in');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test.each([
      [undefined, 'from-the-harness'],
      ['on-demand', 'true'],
      ['always', 'false'],
    ] as const)(
      'mcpLoading %s leaves ENABLE_TOOL_SEARCH at %s (unset keeps the harness value)',
      async (loading, expected) => {
        vi.stubEnv('ENABLE_TOOL_SEARCH', 'from-the-harness');
        try {
          mockQuery.mockReturnValue(createMockQuery([]));
          const adapter = new ClaudeAdapter();
          await adapter.startSession({
            provider: 'claude',
            threadId: `tool-search-${loading ?? 'harness'}`,
            agent: {
              slug: 'my-agent',
              ...(loading ? { toolServerLoading: loading } : {}),
            },
          });
          const { options } = mockQuery.mock.calls[0][0];
          expect(options.env.ENABLE_TOOL_SEARCH).toBe(expected);
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );

    test('adds selected tools without suppressing harness discovery and denies an unselected or newly published MCP call', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      await adapter.startSession({
        provider: 'claude',
        threadId: 'tool-picker',
        agent: {
          slug: 'my-agent',
          toolServerMode: 'add',
          toolServerLoading: 'on-demand',
          toolServers: [
            {
              id: 'weather',
              transport: 'stdio',
              command: process.execPath,
              allowedTools: ['read'],
              toolNames: ['read', 'write'],
            },
          ],
        },
      });
      const { options } = mockQuery.mock.calls[0][0];
      expect(options.strictMcpConfig).toBe(false);
      expect(options.env.ENABLE_TOOL_SEARCH).toBe('true');
      expect(options.disallowedTools).toEqual([
        'mcp__weather__write',
        'Artifact',
      ]);
      const hook = options.hooks.PreToolUse[0].hooks[0];
      for (const name of ['write', 'new_tool']) {
        const refused = await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: `mcp__weather__${name}`,
            tool_input: {},
            tool_use_id: name,
          },
          '',
          {},
        );
        expect(refused.hookSpecificOutput.permissionDecision).toBe('deny');
      }
      expect(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__weather__read',
            tool_input: {},
            tool_use_id: 'read',
          },
          '',
          {},
        ),
      ).toEqual({});
      expect(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__existing__read',
            tool_input: {},
            tool_use_id: 'existing',
          },
          '',
          {},
        ),
      ).toEqual({});
    });

    test('Project MCP defaults preserve inherited harness discovery when the Agent declares no tool servers', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const resolve = createSessionAgentResolver({
        loadAgentSpec: async () => ({
          name: 'Reader',
          prompt: 'Reader prompt',
        }),
        resolveProjectToolServers: async () => ['weather'],
        resolveToolServer: async () => ({
          id: 'weather',
          kind: 'mcp',
          transport: 'stdio',
          command: process.execPath,
          disabledTools: ['write'],
          probe: {
            ok: true,
            checkedAt: '2026-10-03T00:00:00Z',
            toolNames: ['read', 'write'],
            toolCount: 2,
          },
        }),
        resolveSkillDir: async () => null,
      });
      await adapter.startSession(
        await resolve({
          provider: 'claude',
          threadId: 'project-tools',
          metadata: { agentSlug: 'reader', projectSlug: 'demo' },
        }),
      );
      const { options } = mockQuery.mock.calls[0][0];
      expect(options.strictMcpConfig).toBe(false);
      expect(options.mcpServers.weather.command).toBe(process.execPath);
      expect(options.disallowedTools).toEqual([
        'mcp__weather__write',
        'Artifact',
      ]);
      const hook = options.hooks.PreToolUse[0].hooks[0];
      expect(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__existing__read',
            tool_input: {},
            tool_use_id: 'existing',
          },
          '',
          {},
        ),
      ).toEqual({});
    });

    test('startSession maps input.agent.toolServers into Options.mcpServers/strictMcpConfig, with a matching capabilityDelivery.toolServers receipt', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-tool-servers',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'weather',
              transport: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          ],
        },
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          mcpServers: {
            weather: {
              type: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          },
          strictMcpConfig: true,
        }),
      });

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery.toolServers).toEqual({
        source: 'agent',
        requested: ['weather'],
        delivered: ['weather'],
        undelivered: [],
      });
    });

    test('leaves Options.mcpServers/strictMcpConfig entirely unset when the agent has no authored toolServers (byte-identical to before #1157)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-tool-servers',
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: Record<string, unknown>;
      };
      expect('mcpServers' in queryArgs.options).toBe(false);
      expect('strictMcpConfig' in queryArgs.options).toBe(false);
    });

    test('an authored empty input.agent.toolServers disables every tool server (mcpServers: {}, strictMcpConfig: true — an authored empty array is the agent explicitly opting out)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-empty-tool-servers',
        agent: { slug: 'my-agent', toolServers: [] },
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          mcpServers: {},
          strictMcpConfig: true,
        }),
      });
    });

    test('#2377 slice D: the stdio fallback for the built-in station-control server gets no internal API token, and a third-party server no env', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-station-control-token',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'station-control',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            },
            {
              id: 'third-party',
              transport: 'stdio',
              command: process.execPath,
              args: ['--version'],
            },
          ],
        },
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: { mcpServers: Record<string, Record<string, unknown>> };
      };
      expect(queryArgs.options.mcpServers['station-control']).toEqual({
        type: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        // The home's compile cache rides only the built-in child; no child
        // receives the internal token.
        env: {
          NODE_COMPILE_CACHE: resolve(
            resolveHomeDir(),
            'cache',
            'node-compile',
          ),
        },
      });
      expect(queryArgs.options.mcpServers['third-party']).toEqual({
        type: 'stdio',
        command: process.execPath,
        args: ['--version'],
      });
      expect('env' in queryArgs.options.mcpServers['third-party']).toBe(false);

      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(
        configured.value.metadata.capabilityDelivery.toolServers.delivered,
      ).toEqual(['station-control', 'third-party']);
    });

    const stationControlToolServers = [
      {
        id: 'station-control',
        transport: 'stdio' as const,
        command: 'node',
        args: [builtinStationControlServerPath()],
      },
      {
        id: 'third-party',
        transport: 'stdio' as const,
        command: process.execPath,
        args: ['--version'],
      },
    ];

    test('a coordinator-added server uses the designation-scoped factory at Session start', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const derived = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
      const independent = vi.fn();
      const adapter = new ClaudeAdapter({
        createInProcessCoordinatorStationControl: derived,
        createInProcessStationControl: independent,
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'coordinator-start',
        agent: {
          slug: 'writer',
          toolServers: [
            {
              ...stationControlToolServers[0]!,
              coordinatorDerived: true,
              coordinatorGeneration: 7,
            },
          ],
        },
      });
      expect(derived).toHaveBeenCalledWith(
        'coordinator-start',
        undefined,
        undefined,
        7,
      );
      expect(independent).not.toHaveBeenCalled();
      await adapter.stopSession('coordinator-start');
    });

    test('a re-designated chat needs a successor when its coordinator credential is from an earlier generation', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      let generation = 7;
      const adapter = new ClaudeAdapter({
        coordinatorGenerationForSession: () => generation,
        createInProcessCoordinatorStationControl: () => ({
          connect: vi.fn(),
          close: vi.fn(),
        }),
        createInProcessStationControl: () => ({
          connect: vi.fn(),
          close: vi.fn(),
        }),
        createInProcessStationKnowledge: () => ({
          connect: vi.fn(),
          close: vi.fn(),
        }),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'coordinator-generation',
        agent: {
          slug: 'writer',
          toolServers: [
            {
              ...stationControlToolServers[0]!,
              coordinatorDerived: true,
              coordinatorGeneration: 7,
            },
          ],
        },
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'coordinator-knowledge-generation',
        agent: {
          slug: 'writer',
          toolServers: [
            stationControlToolServers[0]!,
            {
              id: 'station-knowledge',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationKnowledgeServerPath()],
              coordinatorDerived: true,
              coordinatorGeneration: 7,
            },
          ],
        },
      });
      expect(
        adapter.coordinatorToolsNeedSuccessor('coordinator-generation'),
      ).toBe(false);
      generation = 8;
      expect(
        adapter.coordinatorToolsNeedSuccessor('coordinator-generation'),
      ).toBe(true);
      expect(
        adapter.coordinatorToolsNeedSuccessor(
          'coordinator-knowledge-generation',
        ),
      ).toBe(true);
      await adapter.stopSession('coordinator-generation');
      await adapter.stopSession('coordinator-knowledge-generation');
    });

    test('Station #90 lane D: with in-process delivery wired, the built-in is an sdk server with no command, env or argv credential; the third-party server is untouched', async () => {
      __resetStationControlMcpTokensForTests();
      mockQuery.mockReturnValue(createMockQuery([]));
      const instance = { connect: vi.fn(), close: vi.fn() };
      const createInProcessStationControl = vi.fn(() => instance);
      const adapter = new ClaudeAdapter({
        createInProcessStationControl,
        revokeStationControlCallerToken: vi.fn(),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-in-process',
        tenantExecutionContext: {
          tenantId: 'alpha' as never,
          source: 'request',
        },
        agent: { slug: 'my-agent', toolServers: stationControlToolServers },
      });

      const queryArgs = mockQuery.mock.calls[0][0] as {
        options: { mcpServers: Record<string, Record<string, unknown>> };
      };
      expect(queryArgs.options.mcpServers['station-control']).toEqual({
        type: 'sdk',
        name: 'station-control',
        instance,
      });
      expect(createInProcessStationControl).toHaveBeenCalledWith(
        'thread-in-process',
        { tenantId: 'alpha', source: 'request' },
      );
      // Nothing credential-shaped reaches the serialized (argv) config.
      expect(
        JSON.stringify(queryArgs.options.mcpServers, (key, value) =>
          key === 'instance' ? undefined : value,
        ),
      ).not.toMatch(/STATION_INTERNAL_API_TOKEN|STATION_CONTROL_CALLER_TOKEN/);
      expect(queryArgs.options.mcpServers['third-party']).toEqual({
        type: 'stdio',
        command: process.execPath,
        args: ['--version'],
      });
    });

    test('#90 D14: a stock Claude agent gets the built-in station-browser server in-process, beside station-control and without strict mode', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const control = { connect: vi.fn(), close: vi.fn() };
      const browser = { connect: vi.fn(), close: vi.fn() };
      const order: string[] = [];
      const adapter = new ClaudeAdapter({
        createInProcessStationControl: vi.fn(() => {
          order.push('station-control');
          return control;
        }),
        createInProcessStationBrowser: vi.fn(() => {
          order.push('station-browser');
          return browser;
        }),
        revokeStationControlCallerToken: vi.fn(),
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-browser',
        agent: { slug: 'stock', toolServers: stationControlToolServers },
      });
      const options = (
        mockQuery.mock.calls.at(-1)![0] as {
          options: {
            mcpServers: Record<string, Record<string, unknown>>;
            strictMcpConfig?: boolean;
          };
        }
      ).options;
      expect(options.mcpServers['station-browser']).toEqual({
        type: 'sdk',
        name: 'station-browser',
        instance: browser,
      });
      expect(options.mcpServers['station-control']).toMatchObject({
        type: 'sdk',
        instance: control,
      });
      // station-control first, so the browser server reuses its credential.
      expect(order).toEqual(['station-control', 'station-browser']);

      // An agent that authored no tool servers still gets the browser tools,
      // and keeps Claude's own MCP discovery (no strict mode).
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-browser-2',
        agent: { slug: 'plain' },
      });
      const plain = (
        mockQuery.mock.calls.at(-1)![0] as {
          options: {
            mcpServers?: Record<string, unknown>;
            strictMcpConfig?: boolean;
          };
        }
      ).options;
      expect(Object.keys(plain.mcpServers ?? {})).toEqual(['station-browser']);
      expect(plain.strictMcpConfig).toBeUndefined();
    });

    test('#90 D14: the agent toggle, an agent-less session and a runtime without bound delivery all mean no station-browser', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const createInProcessStationBrowser = vi.fn(() => ({
        connect: vi.fn(),
        close: vi.fn(),
      }));
      const adapter = new ClaudeAdapter({ createInProcessStationBrowser });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-off',
        agent: { slug: 'off', browserTools: false },
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-none',
      });
      expect(createInProcessStationBrowser).not.toHaveBeenCalled();
      for (const call of mockQuery.mock.calls.slice(-2))
        expect(
          (call[0] as { options: { mcpServers?: Record<string, unknown> } })
            .options.mcpServers?.['station-browser'],
        ).toBeUndefined();
      const bare = new ClaudeAdapter({});
      await bare.startSession({
        provider: 'claude',
        threadId: 'thread-bare',
        agent: { slug: 'stock' },
      });
      expect(
        (
          mockQuery.mock.calls.at(-1)![0] as {
            options: { mcpServers?: Record<string, unknown> };
          }
        ).options.mcpServers,
      ).toBeUndefined();
    });

    test('Station #90 lane D: a session whose station-control id is not the canonical built-in mints nothing', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const createInProcessStationControl = vi.fn();
      const adapter = new ClaudeAdapter({ createInProcessStationControl });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-impostor',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'station-control',
              transport: 'stdio',
              command: 'node',
              args: ['/tmp/not-the-builtin.js'],
            },
          ],
        },
      });
      expect(createInProcessStationControl).not.toHaveBeenCalled();
    });

    test('Station #90 lane D: stopSession revokes the credential even when no session record exists', async () => {
      const revokeStationControlCallerToken = vi.fn();
      const adapter = new ClaudeAdapter({ revokeStationControlCallerToken });
      await adapter.stopSession('thread-never-tracked');
      expect(revokeStationControlCallerToken).toHaveBeenCalledWith(
        'thread-never-tracked',
      );
    });

    test('Station #90 lane D: a query() that throws after minting revokes the credential', async () => {
      __resetStationControlMcpTokensForTests();
      mockQuery.mockImplementationOnce(() => {
        throw new Error('sdk refused options');
      });
      let minted: string | undefined;
      const adapter = new ClaudeAdapter({
        // The in-process channel production composes: creating the server
        // mints the session's credential before query() runs.
        createInProcessStationControl: (threadId) => {
          minted = mintStationControlMcpToken(threadId, 'sdk-in-process').token;
          return { connect: vi.fn(), close: vi.fn() };
        },
        revokeStationControlCallerToken: (threadId) =>
          revokeStationControlMcpToken(threadId),
      });
      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-query-throws',
          agent: { slug: 'my-agent', toolServers: stationControlToolServers },
        }),
      ).rejects.toThrow('sdk refused options');
      expect(typeof minted).toBe('string');
      expect(verifyStationControlMcpToken(minted)).toBeUndefined();
    });

    test('reports an invalid HTTP tool server and still starts the session', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const session = await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-unsupported-transport',
        agent: {
          slug: 'my-agent',
          toolServers: [
            {
              id: 'remote-http',
              transport: 'streamable-http',
            },
          ],
        },
      });

      expect(session.status).toBe('connecting');
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.capabilityDelivery.toolServers).toEqual({
        source: 'agent',
        requested: ['remote-http'],
        delivered: [],
        undelivered: [
          {
            capability: 'toolServers',
            id: 'remote-http',
            reason: 'delivery-failed',
            detail: 'no endpoint configured',
          },
        ],
      });
    });

    test('counts an undelivered tool server on the shared agentCapabilityUndelivered metric', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();
      const addSpy = vi.spyOn(agentCapabilityUndelivered, 'add');

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-tool-servers-undelivered-counter',
        agent: {
          slug: 'my-agent',
          toolServers: [{ id: 'no-command', transport: 'stdio' }],
        },
      });

      expect(addSpy).toHaveBeenCalledWith(1, {
        provider: 'claude',
        capability: 'toolServers',
        reason: 'binary-not-found',
      });
      addSpy.mockRestore();
    });
  });

  describe('#896: app-home profile env layering', () => {
    test('startSession passes the app-home env to the SDK query and preserves the process env', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => ({
          env: { CLAUDE_CONFIG_DIR: '/station/app-homes/claude' },
          profileRef: null,
        }),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-app-home',
        cwd: '/workspace/project',
      });

      expect(mockQuery).toHaveBeenCalledWith({
        prompt: expect.anything(),
        options: expect.objectContaining({
          env: expect.objectContaining({
            CLAUDE_CONFIG_DIR: '/station/app-homes/claude',
            PATH: process.env.PATH,
          }),
        }),
      });
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.appHome).toBe('profile');
    });

    test('startSession still forces the Station-owned SDK TMPDIR when the connection has not opted in to an app home', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => undefined,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-app-home',
        cwd: '/workspace/project',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.appHome).toBe('global');
    });

    test('uses a server-only profile ref for one spawn without publishing the ref', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const getAppHomeEnv = vi.fn().mockResolvedValue({
        env: { CLAUDE_CONFIG_DIR: '/station/app-homes/opaque' },
        profileRef: 'applied-profile',
      });
      const adapter = new ClaudeAdapter({ getAppHomeEnv });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-profile-canary',
        credentialProfileRef: 'canary-profile-ref',
      });

      expect(getAppHomeEnv).toHaveBeenCalledWith('canary-profile-ref');
      const started = await iterator.next();
      const configured = await iterator.next();
      expect(JSON.stringify([started.value, configured.value])).not.toContain(
        'canary-profile-ref',
      );
      expect(configured.value.metadata.usageAccountKey).toBe(
        usageCredentialAccountKey('claude', 'applied-profile'),
      );
      expect(mockQuery.mock.calls.at(-1)?.[0]?.options.env).toMatchObject({
        CLAUDE_CONFIG_DIR: '/station/app-homes/opaque',
      });
    });

    test('a configured-profile preparation failure blocks a start with no explicit ref', async () => {
      const warn = vi.fn();
      const priorQueries = mockQuery.mock.calls.length;
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => {
          throw new CredentialProfileEnvironmentError();
        },
        logger: { warn },
      });
      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'configured-profile-failure',
        }),
      ).rejects.toThrow(
        'Credential profile environment could not be prepared.',
      );
      expect(mockQuery.mock.calls.length).toBe(priorQueries);
      expect(warn).not.toHaveBeenCalled();
    });

    test('fails closed without logging a profile resolver error', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const warn = vi.fn();
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => {
          throw new Error('canary-profile-ref /private/path');
        },
        logger: { warn },
      });

      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-profile-failure',
          credentialProfileRef: 'canary-profile-ref',
        }),
      ).rejects.toThrow(
        'Credential profile environment could not be prepared.',
      );
      expect(warn).not.toHaveBeenCalled();
    });

    test('startSession forces the Station-owned SDK TMPDIR when getAppHomeEnv is absent entirely', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-no-app-home-option',
        cwd: '/workspace/project',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
    });

    test('adoptSession never applies the app-home env but keeps the Station-owned TMPDIR', async () => {
      mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
      mockQuery.mockReturnValue(createMockQuery([]));
      const getAppHomeEnv = vi.fn().mockResolvedValue({
        CLAUDE_CONFIG_DIR: '/station/app-homes/claude',
      });
      const adapter = new ClaudeAdapter({ getAppHomeEnv });

      await adapter.adoptSession?.({
        provider: 'claude',
        threadId: 'station-child-app-home',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
      });

      expect(getAppHomeEnv).not.toHaveBeenCalled();
      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
    });

    test('an app-home lookup failure degrades to global with appHome: global receipted', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => {
          throw new Error('lookup exploded');
        },
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-app-home-failure',
        cwd: '/workspace/project',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
      await iterator.next(); // session.started
      const configured = await iterator.next();
      expect(configured.value.metadata.appHome).toBe('global');
    });
  });

  describe('connection env reaches the claude-auth readiness check', () => {
    const makeTempDir = trackTempDirs();
    let home: string;

    // An isolated home with no ambient credentials: nothing on this host can
    // make the negative control pass or the positive case pass by accident.
    beforeEach(() => {
      home = makeTempDir('station-claude-readiness-auth-');
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
      vi.stubEnv('ANTHROPIC_API_KEY', undefined);
      vi.stubEnv('ANTHROPIC_AUTH_TOKEN', undefined);
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
      vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
      vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', undefined);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    // Drives the adapter's own readiness derivation and evaluates the auth
    // detector it handed the shared prerequisite builder.
    async function readinessAuthState(
      connectionEnv: Record<string, string> | undefined,
    ) {
      mockBuildCliRuntimePrerequisites.mockResolvedValue([]);
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () => connectionEnv,
        readBundledVersion: () => '2.1.224',
      });
      await adapter.getPrerequisites?.();
      const detectAuthState =
        mockBuildCliRuntimePrerequisites.mock.calls.at(-1)?.[0].detectAuthState;
      return detectAuthState();
    }

    test('a proxy token in the connection env counts as authenticated', async () => {
      await expect(
        readinessAuthState({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          ANTHROPIC_AUTH_TOKEN: 'cliproxy-local',
          ANTHROPIC_API_KEY: '',
        }),
      ).resolves.toBe('authenticated');
    });

    test('without a connection env the same host is unauthenticated', async () => {
      await expect(readinessAuthState(undefined)).resolves.toBe(
        'unauthenticated',
      );
    });

    test('an empty-string key in the connection env masks the inherited one', async () => {
      vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ambient');
      await expect(readinessAuthState(undefined)).resolves.toBe(
        'authenticated',
      );
      await expect(
        readinessAuthState({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          ANTHROPIC_API_KEY: '',
        }),
      ).resolves.toBe('unauthenticated');
    });

    test('configHome is where readiness looks for the credentials file', async () => {
      const configHome = join(home, 'claude-proxy');
      mkdirSync(configHome, { recursive: true });
      writeFileSync(
        join(configHome, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'oauth-token' } }),
      );
      await expect(
        readinessAuthState({ CLAUDE_CONFIG_DIR: configHome }),
      ).resolves.toBe('authenticated');
      // The same credentials outside the configured home are not found.
      await expect(readinessAuthState(undefined)).resolves.toBe(
        'unauthenticated',
      );
    });
  });

  // #3303: on macOS the login lives in the Keychain and no credentials file
  // exists, so readiness asks the installed CLI (`claude auth status`).
  describe('#3303 Keychain login via `claude auth status`', () => {
    const makeTempDir = trackTempDirs();
    const INSTALLED = '/Users/example/.local/bin/claude';
    let configHome: string;

    beforeEach(() => {
      vi.stubEnv('HOME', makeTempDir('station-claude-keychain-home-'));
      vi.stubEnv('ANTHROPIC_API_KEY', undefined);
      vi.stubEnv('ANTHROPIC_AUTH_TOKEN', undefined);
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
      vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
      vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', undefined);
      // An existing config dir with no credentials file: the Keychain case.
      configHome = makeTempDir('station-claude-keychain-config-');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    async function authStateWith(options: {
      authStatus: ReturnType<typeof vi.fn>;
      version?: string;
      connectionEnv?: Record<string, string>;
      adapter?: ClaudeAdapter;
    }) {
      mockBuildCliRuntimePrerequisites.mockResolvedValue([]);
      const adapter =
        options.adapter ??
        new ClaudeAdapter({
          findBinary: async () => INSTALLED,
          runCommand: vi.fn().mockResolvedValue({
            stdout: `${options.version ?? '2.1.224'} (Claude Code)\n`,
            stderr: '',
            code: 0,
          }),
          runAuthStatusCommand: options.authStatus as never,
          readBundledVersion: () => '2.1.224',
          getConnectionEnv: async () =>
            options.connectionEnv ?? { CLAUDE_CONFIG_DIR: configHome },
        });
      await adapter.getPrerequisites?.();
      const detectAuthState =
        mockBuildCliRuntimePrerequisites.mock.calls.at(-1)?.[0].detectAuthState;
      return { adapter, state: await detectAuthState() };
    }

    const status = (body: unknown, code = 0) =>
      vi.fn().mockResolvedValue({
        stdout: typeof body === 'string' ? body : JSON.stringify(body),
        stderr: '',
        code,
      });

    test('logged in per the CLI is authenticated, asked of the installed CLI under the connection env', async () => {
      const authStatus = status({ loggedIn: true });
      const { state } = await authStateWith({ authStatus });
      expect(state).toBe('authenticated');
      expect(authStatus).toHaveBeenCalledTimes(1);
      const [command, args, , overlay, bounds] = authStatus.mock.calls[0];
      expect(command).toBe(INSTALLED);
      expect(args).toEqual(['auth', 'status', '--json']);
      expect(overlay).toEqual({ CLAUDE_CONFIG_DIR: configHome });
      // SIGKILL so a CLI ignoring SIGTERM cannot outlive the deadline.
      expect(bounds).toEqual({
        timeoutMs: 8000,
        maxBuffer: 65536,
        killSignal: 'SIGKILL',
      });
    });

    test('logged out per the CLI is unauthenticated', async () => {
      const { state } = await authStateWith({
        authStatus: status({ loggedIn: false }, 1),
      });
      expect(state).toBe('unauthenticated');
    });

    test.each([
      ['a non-zero exit with no JSON', status('boom', 2)],
      ['garbage output', status('not json at all')],
      ['a spawn failure', vi.fn().mockResolvedValue(null)],
      ['a rejection', vi.fn().mockRejectedValue(new Error('spawn'))],
      [
        'a timeout that had printed logged-in JSON',
        vi.fn().mockResolvedValue({
          stdout: '{"loggedIn":true}',
          stderr: '',
          code: 1,
          timedOut: true,
        }),
      ],
    ])('%s is unknown, never authenticated', async (_name, authStatus) => {
      const { state } = await authStateWith({ authStatus });
      expect(state).toBe('unknown');
    });

    test.each([
      ['1.0.128', false],
      // `claude auth` arrived in 2.1.41: the boundary is exact.
      ['2.1.40', false],
      ['2.1.41', true],
      ['2.2.0', true],
    ])('CLI %s is asked: %s', async (version, asked) => {
      const authStatus = status({ loggedIn: true });
      const { state } = await authStateWith({ authStatus, version });
      expect(state).toBe(asked ? 'authenticated' : 'unauthenticated');
      expect(authStatus).toHaveBeenCalledTimes(asked ? 1 : 0);
    });

    test('a config home that does not exist is not probed, so nothing is created', async () => {
      const missing = join(configHome, 'not-yet');
      const authStatus = status({ loggedIn: true });
      const { state } = await authStateWith({
        authStatus,
        connectionEnv: { CLAUDE_CONFIG_DIR: missing },
      });
      expect(state).toBe('unauthenticated');
      expect(authStatus).not.toHaveBeenCalled();
      expect(existsSync(missing)).toBe(false);
    });

    test('the env fast path wins without asking the CLI', async () => {
      const authStatus = status({ loggedIn: false });
      const { state } = await authStateWith({
        authStatus,
        connectionEnv: {
          CLAUDE_CONFIG_DIR: configHome,
          ANTHROPIC_AUTH_TOKEN: 'cliproxy-local',
        },
      });
      expect(state).toBe('authenticated');
      expect(authStatus).not.toHaveBeenCalled();
    });

    describe('polling', () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      test('a definitive answer is reused for 15s, then asked again', async () => {
        const authStatus = status({ loggedIn: true });
        const first = await authStateWith({ authStatus });
        const again = await authStateWith({
          authStatus,
          adapter: first.adapter,
        });
        expect(again.state).toBe('authenticated');
        expect(authStatus).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 14_000);
        await authStateWith({ authStatus, adapter: first.adapter });
        expect(authStatus).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 2_000);
        await authStateWith({ authStatus, adapter: first.adapter });
        expect(authStatus).toHaveBeenCalledTimes(2);
      });

      test('a failed probe is not respawned inside 5s, and is retried after', async () => {
        const authStatus = vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            stdout: '{"loggedIn":true}',
            stderr: '',
            code: 0,
          });
        const a = await authStateWith({ authStatus });
        expect(a.state).toBe('unknown');
        vi.setSystemTime(Date.now() + 4_000);
        const inside = await authStateWith({
          authStatus,
          adapter: a.adapter,
        });
        expect(inside.state).toBe('unknown');
        expect(authStatus).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 2_000);
        const after = await authStateWith({
          authStatus,
          adapter: a.adapter,
        });
        expect(after.state).toBe('authenticated');
        expect(authStatus).toHaveBeenCalledTimes(2);
      });

      test('expired entries are evicted when another is inserted', async () => {
        const authStatus = status({ loggedIn: true });
        let current = configHome;
        const adapter = new ClaudeAdapter({
          findBinary: async () => INSTALLED,
          runCommand: vi.fn().mockResolvedValue({
            stdout: '2.1.224 (Claude Code)\n',
            stderr: '',
            code: 0,
          }),
          runAuthStatusCommand: authStatus as never,
          readBundledVersion: () => '2.1.224',
          getConnectionEnv: async () => ({ CLAUDE_CONFIG_DIR: current }),
        });
        const cache = (
          adapter as unknown as { authStatusProbes: Map<string, unknown> }
        ).authStatusProbes;
        await authStateWith({ authStatus, adapter });
        expect(cache.size).toBe(1);
        vi.setSystemTime(Date.now() + 20_000);
        current = makeTempDir('station-claude-keychain-config-');
        await authStateWith({ authStatus, adapter });
        expect(cache.size).toBe(1);
        // Keys are digests, so no env value (a token, say) is held in a key.
        expect([...cache.keys()][0]).toMatch(/^[0-9a-f]{64}$/);
      });
    });

    describe('the cache key follows the env the CLI is asked under', () => {
      // The fake CLI answers from the config dir it is given, as the real one
      // does: logged in only for the dir named `logged-in`.
      const answerByDir = (dir: string | undefined) => ({
        stdout: JSON.stringify({ loggedIn: dir?.endsWith('logged-in') }),
        stderr: '',
        code: dir?.endsWith('logged-in') ? 0 : 1,
      });

      function adapterFor(
        authStatus: ReturnType<typeof vi.fn>,
        connectionEnv: () => Record<string, string> | undefined,
      ) {
        return new ClaudeAdapter({
          findBinary: async () => INSTALLED,
          runCommand: vi.fn().mockResolvedValue({
            stdout: '2.1.224 (Claude Code)\n',
            stderr: '',
            code: 0,
          }),
          runAuthStatusCommand: authStatus as never,
          readBundledVersion: () => '2.1.224',
          getConnectionEnv: async () => connectionEnv(),
        });
      }

      test('two connections differing only in config home are judged separately', async () => {
        const loggedIn = join(
          makeTempDir('station-claude-keychain-'),
          'logged-in',
        );
        const loggedOut = join(
          makeTempDir('station-claude-keychain-'),
          'logged-out',
        );
        mkdirSync(loggedIn);
        mkdirSync(loggedOut);
        const authStatus = vi.fn(
          async (
            _command: string,
            _args: string[],
            _signal?: AbortSignal,
            overlay?: Record<string, string>,
          ) => answerByDir(overlay?.CLAUDE_CONFIG_DIR),
        );
        let current = loggedIn;
        const adapter = adapterFor(authStatus, () => ({
          CLAUDE_CONFIG_DIR: current,
        }));
        expect((await authStateWith({ authStatus, adapter })).state).toBe(
          'authenticated',
        );
        current = loggedOut;
        expect((await authStateWith({ authStatus, adapter })).state).toBe(
          'unauthenticated',
        );
        expect(authStatus).toHaveBeenCalledTimes(2);
      });

      test('the ambient CLAUDE_CONFIG_DIR is part of the key too', async () => {
        const loggedIn = join(
          makeTempDir('station-claude-keychain-'),
          'logged-in',
        );
        const loggedOut = join(
          makeTempDir('station-claude-keychain-'),
          'logged-out',
        );
        mkdirSync(loggedIn);
        mkdirSync(loggedOut);
        // No connection env: the CLI inherits the process env.
        const authStatus = vi.fn(async () =>
          answerByDir(process.env.CLAUDE_CONFIG_DIR),
        );
        const adapter = adapterFor(authStatus, () => undefined);
        vi.stubEnv('CLAUDE_CONFIG_DIR', loggedIn);
        expect((await authStateWith({ authStatus, adapter })).state).toBe(
          'authenticated',
        );
        vi.stubEnv('CLAUDE_CONFIG_DIR', loggedOut);
        expect((await authStateWith({ authStatus, adapter })).state).toBe(
          'unauthenticated',
        );
        expect(authStatus).toHaveBeenCalledTimes(2);
      });
    });

    // The adapter's real argument vector and bounds, through the real
    // runCliCommand and a real child (this file mocks cli-auth otherwise).
    test.skipIf(process.platform === 'win32')(
      'asks a real stub executable with the adapter argument vector',
      async () => {
        const { runCliCommand } = await vi.importActual<
          typeof import('../auth/cli-auth.js')
        >('../auth/cli-auth.js');
        const dir = makeTempDir('station-claude-stub-');
        const stub = join(dir, 'claude');
        const argsLog = join(dir, 'args.log');
        writeFileSync(
          stub,
          `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.50 (Claude Code)"; exit 0; fi
echo "$@ | $CLAUDE_CONFIG_DIR" >> "${argsLog}"
echo '{"loggedIn":true}'
`,
          { mode: 0o755 },
        );
        mockBuildCliRuntimePrerequisites.mockResolvedValue([]);
        mockAugmentedSpawnEnv.mockResolvedValue({ ...process.env });
        const adapter = new ClaudeAdapter({
          findBinary: async () => stub,
          runCommand: runCliCommand,
          runAuthStatusCommand: runCliCommand,
          readBundledVersion: () => '2.1.224',
          getConnectionEnv: async () => ({ CLAUDE_CONFIG_DIR: configHome }),
        });
        await adapter.getPrerequisites?.();
        const detect =
          mockBuildCliRuntimePrerequisites.mock.calls.at(-1)?.[0]
            .detectAuthState;
        await expect(detect()).resolves.toBe('authenticated');
        expect(readFileSync(argsLog, 'utf8').trim()).toBe(
          `auth status --json | ${configHome}`,
        );
      },
    );
  });

  describe('station#2072: per-connection env layering', () => {
    test('startSession carries the connection routing keys into the SDK env, over the ambient layer', async () => {
      mockAugmentedSpawnEnv.mockResolvedValue({
        ...process.env,
        ANTHROPIC_BASE_URL: 'https://ambient.example.internal',
      });
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () => ({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          ANTHROPIC_AUTH_TOKEN: 'cliproxy-local',
          ANTHROPIC_API_KEY: '',
        }),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-connection-env',
        cwd: '/workspace/project',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toMatchObject({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        ANTHROPIC_AUTH_TOKEN: 'cliproxy-local',
        ANTHROPIC_API_KEY: '',
      });
      expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
      await iterator.next(); // session.started
      await iterator.next(); // session.configured
    });

    test('a selected credential profile still owns CLAUDE_CONFIG_DIR; connection routing keys survive', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => ({
          env: { CLAUDE_CONFIG_DIR: '/station/app-homes/claude-profile' },
          profileRef: null,
        }),
        getConnectionEnv: async () => ({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
          CLAUDE_CONFIG_DIR: '/user/chosen/home',
        }),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-profile-beats-connection',
        credentialProfileRef: 'profile-ref',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toMatchObject({
        CLAUDE_CONFIG_DIR: '/station/app-homes/claude-profile',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
      });
      await iterator.next();
      await iterator.next();
    });

    test('with no profile, the connection env carries the config-home key (explicit configHome)', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () => ({
          CLAUDE_CONFIG_DIR: '/Users/me/.claude_vibe',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        }),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-config-home',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toMatchObject({
        CLAUDE_CONFIG_DIR: '/Users/me/.claude_vibe',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
      });
      await iterator.next();
      await iterator.next();
    });

    test('adoptSession keeps the connection routing keys but drops the config-home key (archive#896 line)', async () => {
      // The operator's own config home is STUBBED rather than inherited.
      //
      // This assertion is about a CONNECTION being unable to choose the
      // config home, and it used to read `toBeUndefined()` -- which conflates
      // "the connection's value was dropped" with "there is no value at all".
      // The second only holds on a machine where `CLAUDE_CONFIG_DIR` happens
      // to be unset, so the test passed in CI and on an unconfigured laptop
      // and failed for anyone running Claude Code with a config home set
      // (#2136).
      // The spawned child inherits the operator's, which is intended.
      //
      // Pinning the ambient value makes the real property observable in both
      // directions: the operator's home survives, the connection's does not.
      // This matches the source-affinity test below, which already stubs the
      // ambient home and asserts a concrete value.
      vi.stubEnv('CLAUDE_CONFIG_DIR', '/operator/own/home');
      try {
        mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          getConnectionEnv: async () => ({
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
            CLAUDE_CONFIG_DIR: '/user/chosen/home',
          }),
        });

        await adapter.adoptSession?.({
          provider: 'claude',
          threadId: 'station-child-connection-env',
          sourceSessionId: 'vendor-source',
          sourceKind: 'claude-transcript',
          cwd: '/workspace/project',
        });

        const call = mockQuery.mock.calls.at(-1)?.[0];
        expect(call.options.env).toMatchObject({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        });
        expect(call.options.env.CLAUDE_CONFIG_DIR).toBe('/operator/own/home');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test('model discovery sees the connection env — a routed connection lists its own catalog', async () => {
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getConnectionEnv: async () => ({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
        }),
      });

      await adapter.listModelCatalog?.();

      const catalogCall = mockQuery.mock.calls.at(-1)?.[0];
      expect(catalogCall.options.env.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:8318',
      );
    });

    test('a connection-env lookup failure degrades to the unaugmented env with a warning — never blocks the session', async () => {
      // "Unaugmented" means the operator's own environment, so the ambient
      // value is stubbed and asserted rather than assumed absent (#2128).
      //
      // This read `toBeUndefined()`, which is only true when the developer
      // has no ANTHROPIC_BASE_URL set. Anyone pointing their shell at a local
      // proxy -- which is the population most likely to touch this adapter --
      // saw their own value arrive and the test fail, for a reason that is
      // the intended behaviour. Pinning it asserts the actual subject: a
      // failed lookup adds NOTHING, and takes nothing away either.
      vi.stubEnv('ANTHROPIC_BASE_URL', 'http://operator.example/base');
      try {
        mockQuery.mockReturnValue(createMockQuery([]));
        const warn = vi.fn();
        const adapter = new ClaudeAdapter({
          getConnectionEnv: async () => {
            throw new Error('config store exploded');
          },
          logger: { warn },
        });
        const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-connection-env-failure',
        });

        const call = mockQuery.mock.calls.at(-1)?.[0];
        expect(call.options.env.ANTHROPIC_BASE_URL).toBe(
          'http://operator.example/base',
        );
        expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
        expect(warn).toHaveBeenCalledTimes(1);
        await iterator.next();
        await iterator.next();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test('a source-affinity cold resume keeps the connection routing keys and drops the config-home key', async () => {
      const home = mkdtempSync(join(tmpdir(), 'station-claude-conn-env-src-'));
      vi.stubEnv('CLAUDE_CONFIG_DIR', home);
      try {
        const identity = deriveConfigHomeAffinity('claude-config-home', home)!;
        const claim = vi.fn();
        const options = {
          nativeSessionOwnership: {
            assertMutable: vi.fn(),
            claim,
            retired: vi.fn(),
          },
          resolveSourceHome: (affinity: typeof identity.affinity) =>
            resolveConfigHomeAffinity('claude-config-home', home, affinity),
          getConnectionEnv: async () => ({
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
            CLAUDE_CONFIG_DIR: '/user/chosen/home',
          }),
        };
        mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter(options);
        const child = await adapter.adoptSession(
          {
            provider: 'claude',
            threadId: 'station-child-conn-env',
            sourceSessionId: 'vendor-source',
            sourceKind: 'claude-transcript',
            sourceAffinity: identity.affinity,
            cwd: '/workspace/project',
          },
          {
            onProviderChildCreationStarted: () => {},
            onProviderChildCreated: () => {},
          },
        );
        await adapter.stopSession('station-child-conn-env');
        const adoptCall = mockQuery.mock.calls.at(-1)?.[0];
        expect(adoptCall.options.env.ANTHROPIC_BASE_URL).toBe(
          'http://127.0.0.1:8318',
        );
        // The connection's home key is dropped, but the spawn still runs
        // under the SOURCE home — that is the whole point of adoption
        // (the child must fork where its rollout lives).
        expect(adoptCall.options.env.CLAUDE_CONFIG_DIR).toBe(home);

        mockQuery.mockReturnValue(
          createMockQuery([
            {
              type: 'system',
              subtype: 'init',
              session_id: 'vendor-child',
              cwd: '/workspace/project',
              model: 'claude-sonnet-4-6',
              tools: [],
              mcp_servers: [],
            },
          ]),
        );
        const restarted = new ClaudeAdapter(options);
        const resumed = await restarted.startSession({
          provider: 'claude',
          threadId: 'station-child-conn-env',
          resumeCursor: child.resumeCursor,
          cwd: '/workspace/project',
          persistSession: true,
        });
        await vi.waitFor(() => expect(resumed.status).toBe('ready'));
        const resumeCall = mockQuery.mock.calls.at(-1)?.[0];
        expect(resumeCall.options.env.ANTHROPIC_BASE_URL).toBe(
          'http://127.0.0.1:8318',
        );
        expect(resumeCall.options.env.CLAUDE_CONFIG_DIR).toBe(home);
        await restarted.stopSession('station-child-conn-env');
        expect(claim).toHaveBeenCalledTimes(2);
        expect(claim.mock.calls[0]?.[0]).toEqual(claim.mock.calls[1]?.[0]);
        claim.mockImplementation(() => {
          throw new Error('native identity already owned');
        });
        const queryCount = mockQuery.mock.calls.length;
        await expect(
          new ClaudeAdapter(options).startSession({
            provider: 'claude',
            threadId: 'unrelated-child',
            resumeCursor: child.resumeCursor,
            cwd: '/workspace/project',
          }),
        ).rejects.toThrow('already owned');
        expect(mockQuery).toHaveBeenCalledTimes(queryCount);
      } finally {
        vi.unstubAllEnvs();
        rmSync(home, { recursive: true, force: true });
      }
    });
  });

  describe('#2966: credential profile env overlay at the SDK spawn seam', () => {
    const makeTempDir = trackTempDirs();
    const connectionEnv = async () => ({
      ANTHROPIC_BASE_URL: 'http://connection.example.internal',
      CLAUDE_CONFIG_DIR: '/user/chosen/home',
      CONNECTION_ONLY: 'kept',
    });

    test('the real resolver layers the profile overlay over the connection env, under the profile home key and TMPDIR', async () => {
      const homeDir = makeTempDir('station-claude-profile-env-');
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
          engine: 'claude',
          homeDir,
          loadConnectionSettings: async () => ({
            credentialRecovery: {
              profiles: [
                {
                  ref: 'proxy',
                  env: {
                    ANTHROPIC_BASE_URL: 'http://127.0.0.1:8318',
                    ANTHROPIC_API_KEY: '',
                  },
                },
              ],
              activeProfileRef: 'proxy',
            },
          }),
        }),
        getConnectionEnv: connectionEnv,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-profile-overlay',
        cwd: '/workspace/project',
      });

      const env = mockQuery.mock.calls.at(-1)?.[0].options.env;
      expect(env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8318');
      expect(env.ANTHROPIC_API_KEY).toBe('');
      expect(env.CONNECTION_ONLY).toBe('kept');
      expect(env.CLAUDE_CONFIG_DIR).toBe(
        credentialProfileAppHomeDir('claude', 'proxy', homeDir),
      );
      expect(env.TMPDIR).toBe(engineSpawnTmpDirPath());
      await iterator.next();
      await iterator.next();
    });

    test("an invalid overlay on the connection's active profile (no explicit ref) fails the start instead of running on global credentials", async () => {
      const homeDir = makeTempDir('station-claude-profile-env-');
      mockQuery.mockReturnValue(createMockQuery([]));
      const warn = vi.fn();
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
          engine: 'claude',
          homeDir,
          loadConnectionSettings: async () => ({
            credentialRecovery: {
              profiles: [
                {
                  ref: 'proxy',
                  env: { ANTHROPIC_AUTH_TOKEN: 'canary-secret' },
                },
              ],
              activeProfileRef: 'proxy',
            },
          }),
        }),
        getConnectionEnv: connectionEnv,
        logger: { warn },
      });
      mockQuery.mockClear();

      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-profile-overlay-invalid',
          cwd: '/workspace/project',
        }),
      ).rejects.toBeInstanceOf(CredentialProfileEnvironmentError);
      expect(mockQuery).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('a start that was shown an account is judged where the credential is selected', () => {
    const makeTempDir = trackTempDirs();
    type Settings = {
      credentialRecovery?: unknown;
      config?: Record<string, unknown>;
    };

    function adapterOn(
      current: { settings: Settings },
      extra: Partial<ConstructorParameters<typeof ClaudeAdapter>[0]> = {},
    ) {
      return new ClaudeAdapter({
        getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
          engine: 'claude',
          homeDir: makeTempDir('station-claude-expectation-'),
          loadConnectionSettings: async () => current.settings,
          selectCredential: (settings) =>
            selectCredentialFromSettings('claude', settings),
        }),
        ...extra,
      });
    }

    const shownDefault = (settings: Settings) => ({
      profileRef: null,
      namespace: selectCredentialFromSettings('claude', settings).namespace,
    });

    test('a start whose selection still matches launches', async () => {
      const current = { settings: {} as Settings };
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = adapterOn(current);
      mockQuery.mockClear();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-expect-held',
        cwd: '/workspace/project',
        expectedCredential: shownDefault(current.settings),
      });

      expect(mockQuery).toHaveBeenCalledTimes(1);
      await adapter.stopAll();
    });

    test('settings that change after admission and before the provider start are refused, and nothing launches', async () => {
      const current = { settings: {} as Settings };
      const adapter = adapterOn(current);
      // What admission was shown, read before anything below changes.
      const expectedCredential = shownDefault(current.settings);
      mockQuery.mockClear();
      // A saved account becomes the one sessions run on in between.
      current.settings = {
        credentialRecovery: {
          profiles: [{ ref: 'work' }],
          activeProfileRef: 'work',
        },
      };

      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-expect-account-moved',
          cwd: '/workspace/project',
          expectedCredential,
        }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test.each([
      ['a config home of its own', { configHome: '/elsewhere/claude' }],
      [
        'a secure-storage override',
        { env: { claude_securestorage_config_dir: '/elsewhere/store' } },
      ],
    ])(
      'a default account whose connection gains %s after admission is refused, and nothing launches',
      async (_name, config) => {
        const current = { settings: {} as Settings };
        const adapter = adapterOn(current);
        const expectedCredential = shownDefault(current.settings);
        mockQuery.mockClear();
        current.settings = { config };

        await expect(
          adapter.startSession({
            provider: 'claude',
            threadId: 'thread-expect-namespace-moved',
            cwd: '/workspace/project',
            expectedCredential,
          }),
        ).rejects.toMatchObject({ code: 'execution_credential_changed' });
        expect(mockQuery).not.toHaveBeenCalled();
      },
    );

    test('the Agent’s own saved account wins over the active one, and a start expecting it launches', async () => {
      const current = {
        settings: {
          credentialRecovery: {
            profiles: [{ ref: 'work' }, { ref: 'other' }],
            activeProfileRef: 'other',
          },
        } as Settings,
      };
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = adapterOn(current);
      mockQuery.mockClear();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-expect-pinned',
        cwd: '/workspace/project',
        credentialProfileRef: 'work',
        expectedCredential: { profileRef: 'work' },
      });

      expect(mockQuery).toHaveBeenCalledTimes(1);
      await adapter.stopAll();
    });

    test('the connection launch environment is built from a second read, and judges the same expectation', async () => {
      const current = { settings: {} as Settings };
      const guards: unknown[] = [];
      const expectedCredential = shownDefault(current.settings);
      const adapter = adapterOn(current, {
        getConnectionLaunch: async (guard) => {
          guards.push(guard);
          // The settings changed between the two reads.
          throw new CredentialSelectionChangedError('other-account');
        },
      });
      mockQuery.mockClear();

      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-expect-launch-read',
          cwd: '/workspace/project',
          expectedCredential,
        }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
      expect(guards).toEqual([{ expectedCredential }]);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('an ordinary start asks the connection launch for no guard and is unchanged', async () => {
      const current = { settings: {} as Settings };
      const getConnectionLaunch = vi.fn(async () => ({
        env: undefined,
        args: [],
      }));
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = adapterOn(current, { getConnectionLaunch });
      mockQuery.mockClear();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-expect-none',
        cwd: '/workspace/project',
      });

      expect(getConnectionLaunch).toHaveBeenCalledWith(undefined);
      expect(mockQuery).toHaveBeenCalledTimes(1);
      await adapter.stopAll();
    });

    test('an engine with nothing that can check the expectation refuses rather than launching unchecked', async () => {
      mockQuery.mockClear();
      const adapter = new ClaudeAdapter();

      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-expect-unverifiable',
          cwd: '/workspace/project',
          expectedCredential: { profileRef: null },
        }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('a settings read that fails is refused for a start that was shown an account, not degraded to the global one', async () => {
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
          engine: 'claude',
          homeDir: makeTempDir('station-claude-expectation-'),
          loadConnectionSettings: async () => {
            throw new Error('settings unavailable');
          },
          selectCredential: (settings) =>
            selectCredentialFromSettings('claude', settings),
        }),
      });
      mockQuery.mockClear();

      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-expect-unreadable',
          cwd: '/workspace/project',
          expectedCredential: { profileRef: null },
        }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('#1156: Claude Agent SDK subprocess PATH augmentation', () => {
    test("startSession layers the augmented PATH into Options.env even when no app-home profile is active (station#1150 fixed Station's own CLI resolution; this closes the MCP-subprocess gap one layer down)", async () => {
      const augmentedEnv = {
        ...process.env,
        PATH: `${process.env.PATH ?? ''}:/opt/nix/bin`,
      };
      mockAugmentedSpawnEnv.mockResolvedValue(augmentedEnv);
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-path-augmented',
      });

      expect(mockAugmentedSpawnEnv).toHaveBeenCalledTimes(1);
      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toEqual(
        scrubBootInternalSecrets({
          ...augmentedEnv,
          CLAUDE_CODE_ARTIFACT: '0',
          TMPDIR: engineSpawnTmpDirPath(),
        }),
      );
      expect(call.options.env.PATH).toBe(augmentedEnv.PATH);
    });

    test('content-identical to today when login-PATH resolution is disabled (augmentedSpawnEnv degrades to {...process.env} with PATH unchanged — see cli-auth-login-path.test.ts "the opt-out flag disables the login-PATH search entirely")', async () => {
      const unaugmentedEnv = { ...process.env };
      mockAugmentedSpawnEnv.mockResolvedValue(unaugmentedEnv);
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-path-disabled',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toEqual(
        scrubBootInternalSecrets({
          ...process.env,
          CLAUDE_CODE_ARTIFACT: '0',
          TMPDIR: engineSpawnTmpDirPath(),
        }),
      );
      expect(call.options.env.PATH).toBe(process.env.PATH);
    });

    test('an app-home profile env still wins on conflicting keys, layered on top of the augmented PATH env (not the other way around)', async () => {
      const augmentedEnv = {
        ...process.env,
        PATH: `${process.env.PATH ?? ''}:/opt/nix/bin`,
      };
      mockAugmentedSpawnEnv.mockResolvedValue(augmentedEnv);
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => ({
          env: { CLAUDE_CONFIG_DIR: '/station/app-homes/claude' },
          profileRef: null,
        }),
      });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-path-augmented-app-home',
        cwd: '/workspace/project',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toEqual(
        scrubBootInternalSecrets({
          ...augmentedEnv,
          CLAUDE_CONFIG_DIR: '/station/app-homes/claude',
          CLAUDE_CODE_ARTIFACT: '0',
          TMPDIR: engineSpawnTmpDirPath(),
        }),
      );
      expect(call.options.env.PATH).toBe(augmentedEnv.PATH);
    });

    test('adoptSession also layers the augmented PATH into Options.env (an adopted session spawns MCP servers exactly like a fresh one, unlike the app-home env which adoption deliberately skips)', async () => {
      const augmentedEnv = {
        ...process.env,
        PATH: `${process.env.PATH ?? ''}:/opt/nix/bin`,
      };
      mockAugmentedSpawnEnv.mockResolvedValue(augmentedEnv);
      mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.adoptSession?.({
        provider: 'claude',
        threadId: 'thread-path-augmented-adopt',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
      });

      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env).toEqual(
        scrubBootInternalSecrets({
          ...augmentedEnv,
          CLAUDE_CODE_ARTIFACT: '0',
          TMPDIR: engineSpawnTmpDirPath(),
        }),
      );
    });

    test('fault injection: a rejecting augmentedSpawnEnv falls back to process env with the Station-owned TMPDIR, never blocking session start', async () => {
      mockAugmentedSpawnEnv.mockRejectedValueOnce(
        new Error('mock: augmented PATH resolution exploded'),
      );
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      const session = await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-path-augmentation-failure',
      });

      expect(session.status).toBe('connecting');
      const call = mockQuery.mock.calls.at(-1)?.[0];
      expect(call.options.env.TMPDIR).toBe(engineSpawnTmpDirPath());
    });
  });

  describe('station#1908: Claude SDK spawn TMPDIR', () => {
    test('forces the Station-owned TMPDIR for both session and catalog spawns across every session env branch', async () => {
      const stationHome = join(
        tmpdir(),
        `station-claude-spawn-tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      const previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = stationHome;

      try {
        const expectedTmpDir = engineSpawnTmpDirPath(stationHome);
        const cases = [
          {
            name: 'augmented env',
            augmentedEnv: {
              ...process.env,
              PATH: '/augmented/bin',
              TMPDIR: '/ambient/augmented-tmp',
            },
          },
          {
            name: 'app-home env only',
            appHomeEnv: {
              CLAUDE_CONFIG_DIR: '/station/app-homes/claude',
              TMPDIR: '/ambient/app-home-tmp',
            },
          },
          { name: 'bare env' },
        ];

        for (const scenario of cases) {
          mockQuery.mockClear();
          mockAugmentedSpawnEnv.mockReset();
          if (scenario.augmentedEnv) {
            mockAugmentedSpawnEnv.mockResolvedValue(scenario.augmentedEnv);
          }
          mockQuery.mockReturnValue(createMockQuery([]));
          const adapter = new ClaudeAdapter({
            getAppHomeEnv: scenario.appHomeEnv
              ? async () => ({ env: scenario.appHomeEnv!, profileRef: null })
              : undefined,
          });

          await adapter.startSession({
            provider: 'claude',
            threadId: `thread-spawn-tmp-${scenario.name}`,
          });
          await adapter.listModelCatalog?.();

          const [sessionCall, catalogCall] = mockQuery.mock.calls.map(
            ([call]) => call,
          );
          expect(sessionCall.options.env.TMPDIR, scenario.name).toBe(
            expectedTmpDir,
          );
          expect(catalogCall.options.env.TMPDIR, scenario.name).toBe(
            expectedTmpDir,
          );
        }
      } finally {
        if (previousStationHome === undefined) delete process.env.STATION_HOME;
        else process.env.STATION_HOME = previousStationHome;
        rmSync(stationHome, { recursive: true, force: true });
      }
    });
  });

  describe('Claude Code artifacts setting at the SDK spawn seam', () => {
    async function sessionEnv(
      options: ConstructorParameters<typeof ClaudeAdapter>[0],
      threadId: string,
    ) {
      mockQuery.mockClear();
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter(options);
      await adapter.startSession({ provider: 'claude', threadId });
      const env = mockQuery.mock.calls.at(-1)?.[0].options.env;
      await adapter.stopAll();
      return env as Record<string, string | undefined>;
    }

    test('on, a session start turns the Artifact tool on', async () => {
      const getArtifactsEnabled = vi.fn(async () => true);
      const env = await sessionEnv({ getArtifactsEnabled }, 'artifacts-on');
      expect(env.CLAUDE_CODE_ARTIFACT).toBe('1');
      expect(getArtifactsEnabled).toHaveBeenCalledTimes(1);
    });

    test('off, unwired, or unreadable, a session start turns it off explicitly', async () => {
      expect(
        (await sessionEnv({ getArtifactsEnabled: async () => false }, 'off'))
          .CLAUDE_CODE_ARTIFACT,
      ).toBe('0');
      expect((await sessionEnv({}, 'unwired')).CLAUDE_CODE_ARTIFACT).toBe('0');
      expect(
        (
          await sessionEnv(
            {
              getArtifactsEnabled: async () => {
                throw new Error('config unreadable');
              },
              logger: { warn: vi.fn() } as never,
            },
            'unreadable',
          )
        ).CLAUDE_CODE_ARTIFACT,
      ).toBe('0');
    });

    test('off wins over an ambient or connection-env enable; on wins over a connection-env disable', async () => {
      mockAugmentedSpawnEnv.mockResolvedValue({
        ...process.env,
        CLAUDE_CODE_ARTIFACT: '1',
      });
      expect(
        (
          await sessionEnv(
            {
              getArtifactsEnabled: async () => false,
              getConnectionEnv: async () => ({ CLAUDE_CODE_ARTIFACT: '1' }),
            },
            'off-over-ambient',
          )
        ).CLAUDE_CODE_ARTIFACT,
      ).toBe('0');
      mockAugmentedSpawnEnv.mockReset();
      expect(
        (
          await sessionEnv(
            {
              getArtifactsEnabled: async () => true,
              getConnectionEnv: async () => ({ CLAUDE_CODE_ARTIFACT: '0' }),
            },
            'on-over-connection',
          )
        ).CLAUDE_CODE_ARTIFACT,
      ).toBe('1');
    });

    test('off also disallows the tool, which a settings-file env enable cannot undo; on leaves it allowed', async () => {
      async function disallowed(enabled: boolean, threadId: string) {
        mockQuery.mockClear();
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          getArtifactsEnabled: async () => enabled,
        });
        await adapter.startSession({ provider: 'claude', threadId });
        const tools = mockQuery.mock.calls.at(-1)?.[0].options
          .disallowedTools as string[] | undefined;
        await adapter.stopAll();
        return tools ?? [];
      }
      expect(await disallowed(false, 'artifacts-off-disallowed')).toContain(
        'Artifact',
      );
      expect(await disallowed(true, 'artifacts-on-allowed')).not.toContain(
        'Artifact',
      );
    });

    test('an adopted session reads the setting at its own start', async () => {
      mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
      mockQuery.mockClear();
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getArtifactsEnabled: async () => true,
      });
      await adapter.adoptSession(
        {
          provider: 'claude',
          threadId: 'artifacts-adopted',
          sourceSessionId: 'vendor-source',
          sourceKind: 'claude-transcript',
          cwd: '/workspace/project',
        },
        {
          onProviderChildCreationStarted: () => {},
          onProviderChildCreated: () => {},
        },
      );
      expect(
        mockQuery.mock.calls.at(-1)?.[0].options.env.CLAUDE_CODE_ARTIFACT,
      ).toBe('1');
      await adapter.stopAll();
    });
  });

  describe('chat-host-images: per-session engine TMPDIR', () => {
    test('a session the preview admits gets its own Station-owned TMPDIR; the catalog probe keeps the shared one', async () => {
      const stationHome = join(
        tmpdir(),
        `station-claude-session-tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      const previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = stationHome;
      const uninstall = installSessionTmpDirPolicy(
        (threadId) => threadId === 'thread-session-tmp-on',
      );
      try {
        mockQuery.mockClear();
        mockAugmentedSpawnEnv.mockReset();
        mockQuery.mockReturnValue(createMockQuery([]));
        // A live engine: its stream stays open (a stream that ends means the
        // engine is gone, which releases the folder).
        mockQuery.mockReturnValueOnce(createControlledMockQuery());
        const adapter = new ClaudeAdapter();
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-session-tmp-on',
        });
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-session-tmp-off',
        });
        await adapter.listModelCatalog?.();
        const [onCall, offCall, catalogCall] = mockQuery.mock.calls.map(
          ([call]) => call,
        );
        const own = sessionTmpDirPath('thread-session-tmp-on', stationHome);
        expect(onCall.options.env.TMPDIR).toBe(own);
        expect(statSync(own).isDirectory()).toBe(true);
        if (process.platform === 'win32') {
          // Windows has no POSIX mode (stat reports 0666 whatever the ACL),
          // and production's contract there is a real directory, not a link.
          expect(lstatSync(own).isSymbolicLink()).toBe(false);
        } else {
          expect(statSync(own).mode & 0o777).toBe(0o700);
        }
        expect(offCall.options.env.TMPDIR).toBe(
          engineSpawnTmpDirPath(stationHome),
        );
        expect(catalogCall.options.env.TMPDIR).toBe(
          engineSpawnTmpDirPath(stationHome),
        );
      } finally {
        uninstall();
        if (previousStationHome === undefined) delete process.env.STATION_HOME;
        else process.env.STATION_HOME = previousStationHome;
        rmSync(stationHome, { recursive: true, force: true });
      }
    });
  });

  describe('chat-host-images: an engine that dies on its own', () => {
    test('releases its launch temp folder though no session.exited follows', async () => {
      const stationHome = join(
        tmpdir(),
        `station-claude-crash-tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      const previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = stationHome;
      const uninstall = installSessionTmpDirPolicy(() => true);
      try {
        mockQuery.mockClear();
        mockAugmentedSpawnEnv.mockReset();
        let fail: (error: Error) => void = () => undefined;
        const failed = new Promise<never>((_resolve, reject) => {
          fail = reject;
        });
        failed.catch(() => undefined);
        mockQuery.mockReturnValue({
          ...createMockQuery([]),
          [Symbol.asyncIterator]: () => ({ next: () => failed }),
        } as never);
        const adapter = new ClaudeAdapter();
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-crash',
        });
        const own = sessionTmpDirPath('thread-crash', stationHome);
        expect(sessionTempRoot('thread-crash')).toBe(own);
        fail(new Error('Claude Code process exited with code 1'));
        await vi.waitFor(() =>
          expect(sessionTempRoot('thread-crash')).toBeUndefined(),
        );
        expect(existsSync(own)).toBe(false);
        await adapter.stopAll();
      } finally {
        uninstall();
        if (previousStationHome === undefined) delete process.env.STATION_HOME;
        else process.env.STATION_HOME = previousStationHome;
        rmSync(stationHome, { recursive: true, force: true });
      }
    });
  });

  describe('chat-host-images: an engine stream that simply ends', () => {
    test('releases its launch temp folder on a clean end too', async () => {
      const stationHome = join(
        tmpdir(),
        `station-claude-end-tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      const previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = stationHome;
      const uninstall = installSessionTmpDirPolicy(() => true);
      try {
        mockQuery.mockClear();
        mockAugmentedSpawnEnv.mockReset();
        let end: () => void = () => undefined;
        const ended = new Promise<void>((resolve) => {
          end = resolve;
        });
        mockQuery.mockReturnValue({
          ...createMockQuery([]),
          async *[Symbol.asyncIterator]() {
            await ended;
            // Ends without a message: a clean end of the engine stream.
            yield* [];
          },
        } as never);
        const adapter = new ClaudeAdapter();
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-clean-end',
        });
        const own = sessionTmpDirPath('thread-clean-end', stationHome);
        expect(sessionTempRoot('thread-clean-end')).toBe(own);
        end();
        await vi.waitFor(() =>
          expect(sessionTempRoot('thread-clean-end')).toBeUndefined(),
        );
        expect(existsSync(own)).toBe(false);
        await adapter.stopAll();
      } finally {
        uninstall();
        if (previousStationHome === undefined) delete process.env.STATION_HOME;
        else process.env.STATION_HOME = previousStationHome;
        rmSync(stationHome, { recursive: true, force: true });
      }
    });
  });

  describe('station#1182: runtime-reported model, end to end', () => {
    test("a second turn that reports nothing does not inherit the first turn's reportedModel", async () => {
      const controlled = createControlledMockQuery();
      mockQuery.mockReturnValue(controlled);
      const adapter = new ClaudeAdapter();
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-reset',
        modelId: 'claude-fable-5',
      });
      await iterator.next(); // session.started
      const configured = await iterator.next(); // session.configured
      expect((configured.value as any).model).toBe('claude-fable-5');

      await adapter.sendTurn({ threadId: 'thread-reset', input: 'first' });
      await iterator.next(); // turn.started

      controlled.push({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          model: 'claude-opus-4-5-20260101',
          content: [{ type: 'text', text: "I'm Claude Opus 4.5" }],
        },
        uuid: 'first-assistant',
        session_id: 'thread-reset',
      });
      controlled.push({
        type: 'result',
        is_error: false,
        result: 'hi',
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
        uuid: 'first-result',
        session_id: 'thread-reset',
      });
      await iterator.next(); // token-usage.updated
      const firstCompleted = await iterator.next(); // turn.completed
      if (
        firstCompleted.done ||
        firstCompleted.value.method !== 'turn.completed'
      )
        throw new Error('Expected the first turn completion.');
      expect(firstCompleted.value.metadata?.reportedModel).toBe(
        'claude-opus-4-5-20260101',
      );

      // Second turn reports nothing (e.g. no assistant message before an
      // early result) — must not surface the first turn's stale value.
      await adapter.sendTurn({ threadId: 'thread-reset', input: 'second' });
      await iterator.next(); // turn.started

      controlled.push({
        type: 'result',
        is_error: false,
        result: 'bye',
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
        uuid: 'second-result',
        session_id: 'thread-reset',
      });
      await iterator.next(); // token-usage.updated
      const secondCompleted = await iterator.next(); // turn.completed
      if (
        secondCompleted.done ||
        secondCompleted.value.method !== 'turn.completed'
      )
        throw new Error('Expected the second turn completion.');
      expect(secondCompleted.value.metadata?.reportedModel).toBeUndefined();
    });
  });
  // #1551: Station detected the user's installed Claude Code, reported it
  // ready, and then spawned the older CLI bundled inside the Agent SDK,
  // because `pathToClaudeCodeExecutable` was never passed. Every test here
  // stubs the resolver in BOTH directions, so none of them can pass merely
  // because the host running them has `claude` installed.
  describe('#1551 installed Claude Code executable', () => {
    const INSTALLED = '/Users/example/.local/bin/claude';

    /** A managed policy that pins Claude's program, until the test ends. */
    function pinClaude(locked: boolean, binaryPath: string) {
      const policy = parseManagedPolicyDocument({
        schemaVersion: 1,
        organization: 'Acme',
        limits: {
          engines: { instances: { claude: { locked, binaryPath } } },
        },
      });
      if (!policy.ok) throw new Error(JSON.stringify(policy.problems));
      installManagedEngineLimits({
        document: policy.document,
        summary: summarizeManagedPolicy(policy.document),
      });
      onTestFinished(() => installManagedEngineLimits(null));
    }

    /** A `claude --version` result, exactly as the CLI prints it. */
    function versionResult(version: string) {
      return { stdout: `${version} (Claude Code)\n`, stderr: '', code: 0 };
    }

    beforeEach(() => {
      // Most cases here are about the executable REACHING `query()`, not about
      // the version rule (which has its own block below and injects both
      // versions). Give them an installed CLI that reports cleanly and that no
      // bundle will outrank, so an SDK bump in node_modules cannot silently
      // flip them -- and so none of them depends on this machine's `claude`.
      mockRunCliCommand.mockResolvedValue(versionResult('9999.0.0'));
    });

    test('passes the resolved executable to the session spawn', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(INSTALLED);
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-1551',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });

      expect(mockFindCliBinaryAsync).toHaveBeenCalledWith('claude');
      expect(mockQuery.mock.calls[0][0].options).toMatchObject({
        pathToClaudeCodeExecutable: INSTALLED,
      });
    });

    test('passes an explicitly chosen older program to the SDK instead of the bundle', async () => {
      const selected = join(tmpdir(), 'claude-selected.exe');
      const findBinary = vi.fn(async (command: string) =>
        command === selected ? selected : null,
      );
      mockRunCliCommand.mockResolvedValue(versionResult('2.1.200'));
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getConnectionLaunch: async () => ({
          binaryPath: selected,
          env: undefined,
          args: [],
        }),
        findBinary,
        readBundledVersion: () => '2.1.224',
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-selected-claude',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });
      expect(findBinary).toHaveBeenCalledExactlyOnceWith(selected);
      expect(mockQuery.mock.calls[0][0].options).toMatchObject({
        pathToClaudeCodeExecutable: selected,
      });
      await adapter.stopSession('thread-selected-claude');
    });

    test.each([
      { thinking: undefined, label: 'left to the engine' },
      { thinking: true, label: 'on' },
      { thinking: false, label: 'off' },
    ])(
      'asks a current Claude Code for summarized thinking with thinking $label',
      async ({ thinking }) => {
        mockFindCliBinaryAsync.mockResolvedValue(INSTALLED);
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter();

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-thinking-display',
          cwd: '/workspace/project',
          modelId: 'claude-opus-4-6',
          modelOptions: thinking === undefined ? {} : { thinking },
        });

        const options = mockQuery.mock.calls[0][0].options;
        expect(options.extraArgs).toEqual({ 'thinking-display': 'summarized' });
        // The thinking type itself is still the session's own choice.
        expect(options.thinking).toEqual(
          thinking === false
            ? { type: 'disabled' }
            : thinking === true
              ? { type: 'adaptive' }
              : undefined,
        );
      },
    );

    test.each([
      ['2.1.92', undefined],
      ['2.1.94', { 'thinking-display': 'summarized' }],
    ])(
      'passes the thinking display flag to a chosen Claude Code %s only once it has the option',
      async (version, extraArgs) => {
        const selected = join(tmpdir(), 'claude-thinking-display.exe');
        mockRunCliCommand.mockResolvedValue(versionResult(version));
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          getConnectionLaunch: async () => ({
            binaryPath: selected,
            env: undefined,
            args: [],
          }),
          findBinary: vi.fn(async (command: string) =>
            command === selected ? selected : null,
          ),
          readBundledVersion: () => '2.1.224',
        });

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-thinking-display-old',
          cwd: '/workspace/project',
          modelId: 'claude-sonnet-4-6',
        });

        const options = mockQuery.mock.calls[0][0].options;
        expect(options.pathToClaudeCodeExecutable).toBe(selected);
        expect(options.extraArgs).toEqual(extraArgs);
        await adapter.stopSession('thread-thinking-display-old');
      },
    );

    test.each(['missing', 'not executable', 'relative'])(
      'refuses a %s selected program before invoking the SDK',
      async (state) => {
        const selected =
          state === 'relative'
            ? 'relative'
            : join(tmpdir(), 'claude-unusable.exe');
        const findBinary = vi.fn(async (command: string) =>
          command !== selected || state === 'not executable'
            ? join(tmpdir(), 'available-claude.exe')
            : null,
        );
        if (state === 'not executable')
          mockRunCliCommand.mockResolvedValue({
            stdout: '',
            stderr: '',
            code: 126,
          });
        const adapter = new ClaudeAdapter({
          getConnectionLaunch: async () => ({
            binaryPath: selected,
            env: undefined,
            args: [],
          }),
          findBinary,
          readBundledVersion: () => '2.1.224',
        });
        await expect(
          adapter.startSession({
            provider: 'claude',
            threadId: 'thread-broken-claude',
            cwd: '/workspace/project',
            modelId: 'claude-sonnet-4-6',
          }),
        ).rejects.toThrow(/program set for this engine could not run/i);
        expect(mockQuery).not.toHaveBeenCalled();
        expect(findBinary).not.toHaveBeenCalledWith('claude');
      },
    );

    test('a selected Windows .cmd launcher is refused for what it is, not as a missing file', async () => {
      const selected = join(tmpdir(), 'claude.cmd');
      const findBinary = vi.fn(async (command: string) =>
        command === selected ? selected : null,
      );
      const adapter = new ClaudeAdapter({
        getConnectionLaunch: async () => ({
          binaryPath: selected,
          env: undefined,
          args: [],
        }),
        findBinary,
        executablePlatform: 'win32',
        readBundledVersion: () => '2.1.224',
      });
      // The file exists, so the launch refusal names the launcher, and the
      // engine is not started on a program it cannot run.
      await expect(
        adapter.startSession({
          provider: 'claude',
          threadId: 'thread-cmd-launcher',
          cwd: '/workspace/project',
          modelId: 'claude-sonnet-4-6',
        }),
      ).rejects.toThrow(
        /Station can't launch a \.cmd launcher\. Choose claude\.exe or the CLI's \.js entry\./,
      );
      expect(mockQuery).not.toHaveBeenCalled();

      // Readiness says the same: the shared builder, handed no spawnable
      // program, would otherwise report "isn't at <path>".
      mockBuildCliRuntimePrerequisites.mockResolvedValue([
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: `The program set for this engine isn't at ${selected}.`,
          status: 'missing',
          category: 'required',
        },
      ]);
      const readiness = await adapter.getPrerequisites?.();
      expect(readiness?.[0]?.status).toBe('missing');
      expect(readiness?.[0]?.description).toMatch(
        /Station can't launch a \.cmd launcher/,
      );
      expect(readiness?.[0]?.description).not.toMatch(/isn't at/);

      // An engine not yet added is read without running anything, and the
      // same file reads the same way.
      const detected = await adapter.getPrerequisites?.({ detectOnly: true });
      expect(detected?.[0]?.description).toMatch(
        /Station can't launch a \.cmd launcher/,
      );
    });

    // A pin that cannot be launched is never answered with the bundled copy,
    // locked or not: readiness says sessions do not start, so a start must
    // not quietly run something else.
    test.each([
      ['an unlocked', false],
      ['a locked', true],
    ])(
      '%s pin to a program that is missing refuses the start',
      async (_kind, locked) => {
        const pinned = join(tmpdir(), 'claude-pinned.exe');
        pinClaude(locked, pinned);
        const findBinary = vi.fn(async () => null);
        const adapter = new ClaudeAdapter({
          findBinary,
          readBundledVersion: () => '2.1.224',
        });
        await expect(
          adapter.startSession({
            provider: 'claude',
            threadId: 'thread-missing-pin',
            cwd: '/workspace/project',
            modelId: 'claude-sonnet-4-6',
          }),
        ).rejects.toThrow(
          /pinned executable .*claude-pinned\.exe.* could not be launched/,
        );
        expect(findBinary).toHaveBeenCalledWith(pinned);
        expect(findBinary).not.toHaveBeenCalledWith('claude');
        expect(mockQuery).not.toHaveBeenCalled();
      },
    );

    test('an unlocked pin does not stop the connection program from launching', async () => {
      const selected = join(tmpdir(), 'claude-selected.exe');
      pinClaude(false, join(tmpdir(), 'claude-pinned.exe'));
      const findBinary = vi.fn(async (command: string) =>
        command === selected ? selected : null,
      );
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter({
        getConnectionLaunch: async () => ({
          binaryPath: selected,
          env: undefined,
          args: [],
        }),
        findBinary,
        readBundledVersion: () => '2.1.224',
      });
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-unlocked-pin-own-program',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });
      expect(mockQuery.mock.calls[0][0].options).toMatchObject({
        pathToClaudeCodeExecutable: selected,
      });
      await adapter.stopSession('thread-unlocked-pin-own-program');
    });

    test('a proxy route that cannot resolve leaves readiness reading "missing", not throwing', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(null);
      mockBuildCliRuntimePrerequisites.mockResolvedValue([
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: 'Required to launch the Claude engine.',
          status: 'missing',
          category: 'required',
        },
      ]);
      const adapter = new ClaudeAdapter({
        // A disabled or removed model connection: launch reports it, readiness
        // does not.
        getConnectionLaunch: async () => {
          throw new Error('The model connection this engine uses is disabled.');
        },
        readBundledVersion: () => '2.1.224',
      });

      const ready = await adapter.getPrerequisites?.();
      expect(ready?.[0]?.status).toBe('missing');
      const detected = await adapter.getPrerequisites?.({ detectOnly: true });
      expect(detected?.[0]?.status).toBe('missing');
    });

    test('passes the resolved executable to the adopted-session spawn', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(INSTALLED);
      mockForkSession.mockResolvedValue({ sessionId: 'vendor-child' });
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.adoptSession?.({
        provider: 'claude',
        threadId: 'station-child',
        sourceSessionId: 'vendor-source',
        sourceKind: 'claude-transcript',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });

      expect(mockQuery.mock.calls[0][0].options).toMatchObject({
        pathToClaudeCodeExecutable: INSTALLED,
      });
    });

    test('passes the resolved executable to the model-discovery spawn', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(INSTALLED);
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.listModelCatalog();

      expect(mockQuery.mock.calls[0][0].options).toMatchObject({
        pathToClaudeCodeExecutable: INSTALLED,
      });
    });

    test('omits the option at both spawn sites when no claude is installed', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(null);
      mockQuery.mockReturnValue(createMockQuery([]));
      const adapter = new ClaudeAdapter();

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-1551-absent',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });
      await adapter.listModelCatalog();

      expect(mockQuery.mock.calls[0][0].options).not.toHaveProperty(
        'pathToClaudeCodeExecutable',
      );
      expect(mockQuery.mock.calls[1][0].options).not.toHaveProperty(
        'pathToClaudeCodeExecutable',
      );
    });

    test('prefers the injected resolver over the module default', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(null);
      mockQuery.mockReturnValue(createMockQuery([]));
      const findBinary = vi.fn().mockResolvedValue('/opt/claude/bin/claude');
      const adapter = new ClaudeAdapter({ findBinary });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-1551-injected',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });

      expect(findBinary).toHaveBeenCalledWith('claude');
      expect(mockFindCliBinaryAsync).not.toHaveBeenCalled();
      expect(mockQuery.mock.calls[0][0].options).toMatchObject({
        pathToClaudeCodeExecutable: '/opt/claude/bin/claude',
      });
    });

    test('falls back to the bundled CLI when the resolver throws', async () => {
      mockFindCliBinaryAsync.mockRejectedValue(new Error('resolver exploded'));
      mockQuery.mockReturnValue(createMockQuery([]));
      const warn = vi.fn();
      const adapter = new ClaudeAdapter({ logger: { warn } });

      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-1551-throws',
        cwd: '/workspace/project',
        modelId: 'claude-sonnet-4-6',
      });

      expect(mockQuery.mock.calls[0][0].options).not.toHaveProperty(
        'pathToClaudeCodeExecutable',
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('bundled with the Agent SDK'),
      );

      // And readiness must say the lookup FAILED, not that nothing is
      // installed — the derivation never observed that.
      mockBuildCliRuntimePrerequisites.mockResolvedValue([
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: 'Required to launch the Claude engine.',
          status: 'missing',
          category: 'required',
        },
      ]);
      const readiness = await new ClaudeAdapter({
        logger: { warn },
        readBundledVersion: () => '2.1.224',
      }).getPrerequisites?.();
      expect(readiness?.[0]?.description).toBe(
        'Required to launch the Claude engine. Station launches the Claude Code 2.1.224 bundled with the Agent SDK; resolving the installed `claude` failed.',
      );
    });

    test('readiness names the installed executable it will launch', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(INSTALLED);
      mockRunCliCommand.mockResolvedValue(versionResult('2.1.261'));
      mockBuildCliRuntimePrerequisites.mockResolvedValue([
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: 'Required to launch the Claude engine.',
          status: 'installed',
          category: 'required',
        },
        {
          id: 'claude-auth',
          name: 'Claude login',
          description: 'Claude CLI credentials are present on this Station.',
          status: 'installed',
          category: 'required',
        },
      ]);
      const adapter = new ClaudeAdapter({
        readBundledVersion: () => '2.1.224',
      });

      const prerequisites = await adapter.getPrerequisites?.();

      const cli = prerequisites?.find(
        (prerequisite) => prerequisite.id === 'claude-cli',
      );
      expect(cli?.description).toBe(
        `Required to launch the Claude engine. Station launches the installed Claude Code 2.1.261 at ${INSTALLED} (the Agent SDK bundles 2.1.224).`,
      );
      // The install status and the sentence come from ONE resolution: the
      // findBinary handed to the shared builder must answer with the same
      // path the sentence names.
      expect(
        mockBuildCliRuntimePrerequisites.mock.calls[0][0].findBinary('claude'),
      ).toBe(INSTALLED);
      // Only the CLI prerequisite carries it — the auth line is untouched.
      expect(
        prerequisites?.find((prerequisite) => prerequisite.id === 'claude-auth')
          ?.description,
      ).toBe('Claude CLI credentials are present on this Station.');
    });

    test('readiness names the bundled CLI when nothing is installed', async () => {
      mockFindCliBinaryAsync.mockResolvedValue(null);
      mockBuildCliRuntimePrerequisites.mockResolvedValue([
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: 'Required to launch the Claude engine.',
          status: 'missing',
          category: 'required',
        },
      ]);
      const adapter = new ClaudeAdapter({
        readBundledVersion: () => '2.1.224',
      });

      const prerequisites = await adapter.getPrerequisites?.();

      expect(prerequisites?.[0]?.description).toBe(
        'Required to launch the Claude engine. Station launches the Claude Code 2.1.224 bundled with the Agent SDK; no installed `claude` was found.',
      );
      expect(
        mockBuildCliRuntimePrerequisites.mock.calls[0][0].findBinary('claude'),
      ).toBeNull();
    });

    // #1551 risk 1: adopting the installed CLI is only safe when it is not
    // OLDER than the Claude Code bundled with the Agent SDK -- the SDK's
    // control protocol is versioned with the CLI, so a stale installed CLI
    // would be a regression introduced by the very fix that reaches for it.
    // Both versions are injected in every test here: nothing depends on what
    // this machine has installed or on which SDK is in node_modules.
    describe('version comparison against the bundled Claude Code', () => {
      function adapterWith(options: {
        installedVersionOutput?: string | null;
        bundled: string | null;
      }) {
        const runCommand = vi.fn().mockResolvedValue(
          options.installedVersionOutput === null
            ? null
            : {
                stdout: options.installedVersionOutput,
                stderr: '',
                code: 0,
              },
        );
        const adapter = new ClaudeAdapter({
          findBinary: async () => INSTALLED,
          runCommand,
          readBundledVersion: () => options.bundled,
        });
        return { adapter, runCommand };
      }

      async function startAndReadOptions(adapter: ClaudeAdapter) {
        mockQuery.mockReturnValue(createMockQuery([]));
        await adapter.startSession({
          provider: 'claude',
          threadId: `thread-${crypto.randomUUID()}`,
          cwd: '/workspace/project',
          modelId: 'claude-sonnet-4-6',
        });
        return mockQuery.mock.calls[0][0].options;
      }

      async function readCliDescription(adapter: ClaudeAdapter) {
        mockBuildCliRuntimePrerequisites.mockResolvedValue([
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            description: 'Required to launch the Claude engine.',
            status: 'installed',
            category: 'required',
          },
        ]);
        const prerequisites = await adapter.getPrerequisites?.();
        return prerequisites?.[0]?.description;
      }

      test('launches the installed CLI when it is newer than the bundle', async () => {
        const { adapter } = adapterWith({
          installedVersionOutput: '2.1.261 (Claude Code)\n',
          bundled: '2.1.224',
        });

        expect(await startAndReadOptions(adapter)).toMatchObject({
          pathToClaudeCodeExecutable: INSTALLED,
        });
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the installed Claude Code 2.1.261 at ${INSTALLED} (the Agent SDK bundles 2.1.224).`,
        );
      });

      test('launches the installed CLI when the versions are equal', async () => {
        const { adapter } = adapterWith({
          installedVersionOutput: '2.1.224 (Claude Code)\n',
          bundled: '2.1.224',
        });

        expect(await startAndReadOptions(adapter)).toMatchObject({
          pathToClaudeCodeExecutable: INSTALLED,
        });
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the installed Claude Code 2.1.224 at ${INSTALLED} (the Agent SDK bundles 2.1.224).`,
        );
      });

      test('falls back to the bundled CLI when the installed one is older', async () => {
        const { adapter } = adapterWith({
          installedVersionOutput: '2.1.200 (Claude Code)\n',
          bundled: '2.1.224',
        });

        expect(await startAndReadOptions(adapter)).not.toHaveProperty(
          'pathToClaudeCodeExecutable',
        );
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the Claude Code 2.1.224 bundled with the Agent SDK; the installed \`claude\` at ${INSTALLED} is 2.1.200, older than the bundle.`,
        );
      });

      test.each([
        ['a lower major', '1.9.999', '2.1.224'],
        ['a lower minor', '2.0.999', '2.1.224'],
      ])(
        'falls back to the bundled CLI for %s',
        async (_label, installed, bundled) => {
          const { adapter } = adapterWith({
            installedVersionOutput: `${installed} (Claude Code)\n`,
            bundled,
          });

          expect(await startAndReadOptions(adapter)).not.toHaveProperty(
            'pathToClaudeCodeExecutable',
          );
        },
      );

      test.each([
        ['a higher major', '3.0.0', '2.1.224'],
        ['a higher minor', '2.2.0', '2.1.224'],
      ])(
        'launches the installed CLI for %s',
        async (_label, installed, bundled) => {
          const { adapter } = adapterWith({
            installedVersionOutput: `${installed} (Claude Code)\n`,
            bundled,
          });

          expect(await startAndReadOptions(adapter)).toMatchObject({
            pathToClaudeCodeExecutable: INSTALLED,
          });
        },
      );

      test('keeps the installed CLI when the bundled version cannot be read', async () => {
        const { adapter } = adapterWith({
          installedVersionOutput: '2.1.100 (Claude Code)\n',
          bundled: null,
        });

        // Older than the SDK that is actually installed here -- yet still
        // launched, because an unreadable MANIFEST must not silently become a
        // downgrade of a CLI that demonstrably runs.
        expect(await startAndReadOptions(adapter)).toMatchObject({
          pathToClaudeCodeExecutable: INSTALLED,
        });
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the installed executable at ${INSTALLED}; the Claude Code version bundled with the Agent SDK could not be read, so no comparison was made (installed 2.1.100).`,
        );
      });

      test('falls back to the bundled CLI when the installed one runs cleanly but reports no version', async () => {
        const { adapter } = adapterWith({
          installedVersionOutput: 'claude: command output with no version\n',
          bundled: '2.1.224',
        });

        // Exit 0 proves the binary can be spawned, but the guard's rule is
        // "never launch an OLDER Claude Code" and nothing established that
        // this one is not (a wrapper exiting 0 without running Claude Code
        // lands here too) -- review D1.
        expect(await startAndReadOptions(adapter)).not.toHaveProperty(
          'pathToClaudeCodeExecutable',
        );
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the Claude Code 2.1.224 bundled with the Agent SDK; the installed \`claude\` at ${INSTALLED} ran but reported no version, so Station cannot confirm it is not older than the bundle.`,
        );
      });

      // #1551 review H1: an unreadable PROBE is not an unreadable version --
      // the SDK spawns the executable with the same no-shell mechanics the
      // probe uses, so a probe that never completed cleanly is the only
      // evidence Station has that the binary cannot be run. Handing it to the
      // SDK anyway would launch a binary Station just watched fail.
      test('falls back to the bundled CLI when the version probe produces nothing', async () => {
        const { adapter } = adapterWith({
          installedVersionOutput: null,
          bundled: '2.1.224',
        });

        expect(await startAndReadOptions(adapter)).not.toHaveProperty(
          'pathToClaudeCodeExecutable',
        );
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the Claude Code 2.1.224 bundled with the Agent SDK; the installed \`claude\` at ${INSTALLED} did not report a version, so Station cannot confirm it runs or that it is not older than the bundle.`,
        );
      });

      test('falls back to the bundled CLI when the version probe exits non-zero', async () => {
        const runCommand = vi
          .fn()
          .mockResolvedValue({ stdout: '9.9.9', stderr: '', code: 1 });
        const adapter = new ClaudeAdapter({
          findBinary: async () => INSTALLED,
          runCommand,
          readBundledVersion: () => '2.1.224',
        });

        // A non-zero exit is not an observation of the version, even when the
        // output happens to contain a version-shaped string -- and it is a
        // positive observation that the binary did not run cleanly.
        expect(await startAndReadOptions(adapter)).not.toHaveProperty(
          'pathToClaudeCodeExecutable',
        );
        expect(await readCliDescription(adapter)).toContain(
          'did not report a version',
        );
      });

      // #1551 review M1: `runCliCommand` never rejects -- it catches
      // everything and answers `{ code }` or `null` -- so memoizing by promise
      // identity alone pins a transient failure for the life of the process.
      test('re-probes after a failed probe instead of caching the failure', async () => {
        const runCommand = vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValue({
            stdout: '2.1.261 (Claude Code)\n',
            stderr: '',
            code: 0,
          });
        const adapter = new ClaudeAdapter({
          findBinary: async () => INSTALLED,
          runCommand,
          readBundledVersion: () => '2.1.224',
        });

        // First inspection: the probe failed, so the bundled copy wins.
        expect(await readCliDescription(adapter)).toContain(
          'did not report a version',
        );
        // Second inspection re-probes rather than inheriting that failure.
        expect(await readCliDescription(adapter)).toBe(
          `Required to launch the Claude engine. Station launches the installed Claude Code 2.1.261 at ${INSTALLED} (the Agent SDK bundles 2.1.224).`,
        );
        expect(runCommand).toHaveBeenCalledTimes(2);
        // ...and the successful observation IS durable.
        await readCliDescription(adapter);
        expect(runCommand).toHaveBeenCalledTimes(2);
      });

      test('probes the launcher once per process and shares it with readiness', async () => {
        const { adapter, runCommand } = adapterWith({
          installedVersionOutput: '2.1.261 (Claude Code)\n',
          bundled: '2.1.224',
        });

        await startAndReadOptions(adapter);
        await readCliDescription(adapter);
        // The probe the shared readiness builder was handed must reuse the
        // same observation rather than spawn the user's launcher again.
        const sharedProbe =
          mockBuildCliRuntimePrerequisites.mock.calls[0][0].runCommand;
        await sharedProbe(INSTALLED, ['--version']);

        expect(runCommand).toHaveBeenCalledTimes(1);
        expect(runCommand).toHaveBeenCalledWith(INSTALLED, ['--version']);
      });

      test('never probes a launcher shim it has already refused to spawn', async () => {
        const runCommand = vi.fn().mockResolvedValue(null);
        const adapter = new ClaudeAdapter({
          findBinary: async () =>
            'C:\\Users\\example\\AppData\\Roaming\\npm\\claude.cmd',
          executablePlatform: 'win32',
          executableFileExists: () => false,
          runCommand,
          readBundledVersion: () => '2.1.224',
        });

        await startAndReadOptions(adapter);

        expect(runCommand).not.toHaveBeenCalled();
      });
    });

    describe('reading the bundled Claude Code version', () => {
      test('reads `version` from the SDK package manifest', () => {
        expect(
          readBundledClaudeCodeVersion({
            resolveManifestPath: () => '/sdk/manifest.json',
            readFile: (path) =>
              path === '/sdk/manifest.json'
                ? JSON.stringify({
                    version: '2.1.224',
                    commit: '8a2a469b68f918917492973f3b16bd1682b9f82c',
                    buildDate: '2026-08-06T01:47:12Z',
                    platforms: { 'darwin-arm64': { binary: 'claude' } },
                    sdkCompat: {
                      testedWrapperVersions: ['0.3.224'],
                      harnessSchema: 1,
                    },
                  })
                : (() => {
                    throw new Error(`unexpected read: ${path}`);
                  })(),
          }),
        ).toBe('2.1.224');
      });

      test.each([
        [
          'an unreadable manifest',
          () => {
            throw new Error('ENOENT');
          },
        ],
        ['a non-JSON manifest', () => 'not json at all'],
        ['a manifest with no version', () => JSON.stringify({ commit: 'abc' })],
        ['a non-object manifest', () => JSON.stringify('2.1.224')],
        [
          'a version that is not version-shaped',
          () => JSON.stringify({ version: 'nightly' }),
        ],
      ])('returns null for %s', (_label, readFile) => {
        expect(
          readBundledClaudeCodeVersion({
            resolveManifestPath: () => '/sdk/manifest.json',
            readFile: readFile as (path: string) => string,
          }),
        ).toBeNull();
      });

      test('returns null rather than throwing when resolution itself fails', () => {
        expect(
          readBundledClaudeCodeVersion({
            resolveManifestPath: () => {
              throw new Error('ERR_PACKAGE_PATH_NOT_EXPORTED');
            },
          }),
        ).toBeNull();
      });

      test('the default reader answers from the real SDK manifest', () => {
        // #1551 review M3: the previous assertion (`null` OR version-shaped)
        // was true for every possible return value, so a broken manifest read
        // -- which routes every user to installed-always-wins -- would have
        // passed it. Compare against an independent read of the same file
        // instead: not pinned to a number, but it cannot pass on `null`.
        const manifestPath = join(
          dirname(
            createRequire(import.meta.url).resolve(
              '@anthropic-ai/claude-agent-sdk',
            ),
          ),
          'manifest.json',
        );
        const declared = JSON.parse(
          readFileSync(manifestPath, 'utf-8'),
        ).version;

        expect(declared).toMatch(/^\d+\.\d+\.\d+$/);
        expect(readBundledClaudeCodeVersion()).toBe(declared);
      });
    });

    describe('parsing a Claude Code version', () => {
      test.each([
        ['2.1.261 (Claude Code)\n', '2.1.261'],
        ['2.1.224', '2.1.224'],
        ['v2.1.224-beta.3', '2.1.224'],
      ])('parses %j', (input, expected) => {
        expect(parseClaudeCodeVersion(input)).toBe(expected);
      });

      // #1551 review L1: an update notice must never be read as the version
      // the binary reports for ITSELF -- that error runs in the unsafe
      // direction, since a too-high reading defeats the not-older guard.
      test('ignores an update notice that follows the version line', () => {
        expect(
          parseClaudeCodeVersion(
            '2.1.261 (Claude Code)\nA newer version 2.1.300 is available\n',
          ),
        ).toBe('2.1.261');
      });

      test('ignores an update notice that precedes the version line', () => {
        expect(
          parseClaudeCodeVersion(
            'Update available: 2.1.300\n2.1.261 (Claude Code)\n',
          ),
        ).toBe('2.1.261');
      });

      test('prefers the Claude Code line over another line-leading version', () => {
        expect(
          parseClaudeCodeVersion(
            '2.1.300 is available\n2.1.261 (Claude Code)\n',
          ),
        ).toBe('2.1.261');
      });

      test('does not read a version out of the middle of a line', () => {
        expect(
          parseClaudeCodeVersion('a newer version 2.1.300 is available\n'),
        ).toBeNull();
      });

      test.each([[''], ['Claude Code'], ['2.1'], [null], [undefined]])(
        'returns null for %j',
        (input) => {
          expect(parseClaudeCodeVersion(input)).toBeNull();
        },
      );
    });

    // The Agent SDK spawns pathToClaudeCodeExecutable with no shell and no
    // PATHEXT resolution, so a Windows npm launcher shim fails with `spawn
    // EINVAL`. These run the win32 branch on any host via the injected
    // platform/file-exists seams.
    describe('windows launcher shims', () => {
      const SHIM = 'C:\\Users\\example\\AppData\\Roaming\\npm\\claude.cmd';
      const NATIVE =
        'C:\\Users\\example\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
      const CLI_JS =
        'C:\\Users\\example\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';

      test('follows a .cmd shim to the native package entry', () => {
        expect(
          resolveSpawnableClaudeExecutable(SHIM, {
            platform: 'win32',
            fileExists: (candidate) => candidate === NATIVE,
          }),
        ).toEqual({ executable: NATIVE, refusal: null });
      });

      test('follows a .cmd shim to cli.js when no native entry exists', () => {
        expect(
          resolveSpawnableClaudeExecutable(SHIM, {
            platform: 'win32',
            fileExists: (candidate) => candidate === CLI_JS,
          }),
        ).toEqual({ executable: CLI_JS, refusal: null });
      });

      test.each(['.cmd', '.bat', '.ps1', '.CMD'])(
        'refuses an unfollowable %s shim rather than handing it to the SDK',
        (extension) => {
          expect(
            resolveSpawnableClaudeExecutable(
              `C:\\Users\\example\\AppData\\Roaming\\npm\\claude${extension}`,
              { platform: 'win32', fileExists: () => false },
            ),
          ).toEqual({ executable: null, refusal: 'unfollowable-launcher' });
        },
      );

      test('passes a real windows executable through untouched', () => {
        const exe = 'C:\\Program Files\\claude\\claude.exe';
        expect(
          resolveSpawnableClaudeExecutable(exe, {
            platform: 'win32',
            fileExists: () => false,
          }),
        ).toEqual({ executable: exe, refusal: null });
      });

      // #1551 review L2: a bare command name and an unfollowable shim are
      // different refusals and must not share a sentence.
      test('refuses a bare command name on every platform, as not-absolute', () => {
        expect(
          resolveSpawnableClaudeExecutable('claude', {
            platform: 'win32',
            fileExists: () => true,
          }),
        ).toEqual({ executable: null, refusal: 'not-absolute' });
        expect(
          resolveSpawnableClaudeExecutable('claude', { platform: 'darwin' }),
        ).toEqual({ executable: null, refusal: 'not-absolute' });
      });

      test('readiness names a non-absolute answer as such, not as a launcher', async () => {
        mockBuildCliRuntimePrerequisites.mockResolvedValue([
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            description: 'Required to launch the Claude engine.',
            status: 'installed',
            category: 'required',
          },
        ]);
        const runCommand = vi.fn().mockResolvedValue(null);
        const adapter = new ClaudeAdapter({
          findBinary: async () => 'claude',
          runCommand,
          readBundledVersion: () => '2.1.224',
        });

        const prerequisites = await adapter.getPrerequisites?.();

        expect(prerequisites?.[0]?.description).toBe(
          'Required to launch the Claude engine. Station launches the Claude Code 2.1.224 bundled with the Agent SDK: the `claude` at claude is not an absolute path, and the Agent SDK spawns the executable without PATH resolution.',
        );
        expect(runCommand).not.toHaveBeenCalled();
      });

      test('leaves posix paths alone, shim-looking extension or not', () => {
        expect(
          resolveSpawnableClaudeExecutable('/usr/local/bin/claude.cmd', {
            platform: 'darwin',
            fileExists: () => false,
          }),
        ).toEqual({ executable: '/usr/local/bin/claude.cmd', refusal: null });
      });

      test('the session spawn omits the option for an unfollowable shim', async () => {
        mockFindCliBinaryAsync.mockResolvedValue(SHIM);
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          executablePlatform: 'win32',
          executableFileExists: () => false,
        });

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-1551-shim',
          cwd: 'C:\\workspace\\project',
          modelId: 'claude-sonnet-4-6',
        });

        expect(mockQuery.mock.calls[0][0].options).not.toHaveProperty(
          'pathToClaudeCodeExecutable',
        );
      });

      test('the session spawn uses the followed package entry', async () => {
        mockFindCliBinaryAsync.mockResolvedValue(SHIM);
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          executablePlatform: 'win32',
          executableFileExists: (candidate) => candidate === NATIVE,
        });

        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-1551-shim-ok',
          cwd: 'C:\\workspace\\project',
          modelId: 'claude-sonnet-4-6',
        });

        expect(mockQuery.mock.calls[0][0].options).toMatchObject({
          pathToClaudeCodeExecutable: NATIVE,
        });
      });

      // #1551 review M2: readiness used to probe `resolved` (the .cmd shim)
      // while the decision probed `spawnable` (the followed .exe) -- two
      // spawns, and the shim's failure was then reported as this
      // prerequisite's status while the .exe was what Station launched.
      test('readiness probes the followed entry, not the shim, and shares the memo', async () => {
        const runCommand = vi.fn().mockResolvedValue({
          stdout: '2.1.261 (Claude Code)\n',
          stderr: '',
          code: 0,
        });
        mockBuildCliRuntimePrerequisites.mockResolvedValue([
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            description: 'Required to launch the Claude engine.',
            status: 'installed',
            category: 'required',
          },
        ]);
        const adapter = new ClaudeAdapter({
          findBinary: async () => SHIM,
          executablePlatform: 'win32',
          executableFileExists: (candidate) => candidate === NATIVE,
          runCommand,
          readBundledVersion: () => '2.1.224',
        });

        const prerequisites = await adapter.getPrerequisites?.();
        // The shared builder hands its probe the RESOLVED command (the shim);
        // the adapter must redirect it onto the executable it will launch.
        const sharedProbe =
          mockBuildCliRuntimePrerequisites.mock.calls[0][0].runCommand;
        await sharedProbe(SHIM, ['--version']);

        expect(runCommand).toHaveBeenCalledTimes(1);
        expect(runCommand).toHaveBeenCalledWith(NATIVE, ['--version']);
        expect(runCommand).not.toHaveBeenCalledWith(SHIM, ['--version']);
        expect(prerequisites?.[0]?.description).toBe(
          `Required to launch the Claude engine. Station launches the installed Claude Code 2.1.261 at ${NATIVE} (the Agent SDK bundles 2.1.224).`,
        );
      });

      // #1551 review D3: the SDK spawns a `.js` entry as `node <entry>`, so the
      // probe must too; probing `cli.js` directly can never exit 0, which
      // would have routed every older-package install to the bundled CLI.
      test('probes a followed cli.js entry through node and launches it', async () => {
        const CLIJS =
          'C:\\Users\\example\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';
        const runCommand = vi.fn().mockResolvedValue({
          stdout: '2.1.261 (Claude Code)\n',
          stderr: '',
          code: 0,
        });
        mockBuildCliRuntimePrerequisites.mockResolvedValue([
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            description: 'Required to launch the Claude engine.',
            status: 'installed',
            category: 'required',
          },
        ]);
        mockQuery.mockReturnValue(createMockQuery([]));
        const adapter = new ClaudeAdapter({
          findBinary: async () => SHIM,
          executablePlatform: 'win32',
          executableFileExists: (candidate) => candidate === CLIJS,
          runCommand,
          readBundledVersion: () => '2.1.224',
        });

        const prerequisites = await adapter.getPrerequisites?.();
        const sharedProbe =
          mockBuildCliRuntimePrerequisites.mock.calls[0][0].runCommand;
        await sharedProbe(SHIM, ['--version']);
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-1551-clijs',
          cwd: 'C:\\workspace\\project',
          modelId: 'claude-sonnet-4-6',
        });

        expect(runCommand).toHaveBeenCalledTimes(1);
        expect(runCommand).toHaveBeenCalledWith(process.execPath, [
          CLIJS,
          '--version',
        ]);
        expect(mockQuery.mock.calls[0][0].options).toMatchObject({
          pathToClaudeCodeExecutable: CLIJS,
        });
        expect(prerequisites?.[0]?.description).toBe(
          `Required to launch the Claude engine. Station launches the installed Claude Code 2.1.261 at ${CLIJS} (the Agent SDK bundles 2.1.224).`,
        );
      });

      test('readiness distinguishes an unfollowable shim from nothing installed', async () => {
        mockFindCliBinaryAsync.mockResolvedValue(SHIM);
        mockBuildCliRuntimePrerequisites.mockResolvedValue([
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            description: 'Required to launch the Claude engine.',
            status: 'installed',
            category: 'required',
          },
        ]);
        const adapter = new ClaudeAdapter({
          executablePlatform: 'win32',
          executableFileExists: () => false,
          readBundledVersion: () => '2.1.224',
        });

        const prerequisites = await adapter.getPrerequisites?.();

        expect(prerequisites?.[0]?.description).toBe(
          `Required to launch the Claude engine. Station launches the Claude Code CLI bundled with the Agent SDK: the \`claude\` at ${SHIM} is a launcher the Agent SDK cannot spawn directly.`,
        );
        // Install status still reflects the resolver's own answer: a `claude`
        // IS on PATH, Station just cannot hand that entry to the SDK.
        expect(
          mockBuildCliRuntimePrerequisites.mock.calls[0][0].findBinary(
            'claude',
          ),
        ).toBe(SHIM);
      });

      test('a lookup that failed is never read as "missing", so nothing offers to install over it', async () => {
        // The executable resolution fails (the lookup throws); the runtime
        // prerequisites then say the CLI is missing, which is only true of a
        // lookup that completed.
        // Both outcomes are for this one call, so a later suite never sees
        // a lookup that rejects or a prerequisite list it did not ask for.
        mockFindCliBinaryAsync.mockRejectedValueOnce(
          new Error('lookup failed'),
        );
        mockBuildCliRuntimePrerequisites.mockResolvedValueOnce([
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            description: 'Required to launch the Claude engine.',
            status: 'missing',
            category: 'required',
          },
        ]);
        const adapter = new ClaudeAdapter({
          readBundledVersion: () => '2.1.224',
        });

        const prerequisites = await adapter.getPrerequisites?.();

        expect(prerequisites?.[0]).toMatchObject({
          id: 'claude-cli',
          status: 'error',
        });
      });
    });
  });
});

/**
 * station#1558: a `tool_use` still open when the SESSION ends can never
 * receive a result. Both session-end paths must settle it, on the turn that
 * issued it, and neither may settle at a mere turn boundary (a backgrounded
 * `Task` legitimately outlives its turn).
 */
describe('ClaudeAdapter — unresolved tool calls at session end (station#1558)', () => {
  afterEach(() => {
    mockQuery.mockReset();
  });

  /** A push-driven query whose iterator can also FINISH, modelling the
   * `claude` process exiting on its own.
   *
   * `endOnClose: false` models the engine `CLAUDE_STREAM_STOP_GRACE_MS`
   * exists for (station#1569 item 1): one whose iterator does NOT end when
   * `query.close()` lands, so `stopSession` reaches its grace instead of the
   * consumer's own settle. */
  function createEndableMockQuery({ endOnClose = true } = {}) {
    const pending: any[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    return {
      push(message: any) {
        pending.push(message);
        wake?.();
        wake = null;
      },
      end() {
        ended = true;
        wake?.();
        wake = null;
      },
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (pending.length === 0) {
            if (ended) return;
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
          yield pending.shift();
        }
      },
      interrupt: vi.fn().mockResolvedValue(undefined),
      supportedModels: vi.fn().mockResolvedValue([]),
      // The real SDK ends its iterator when the query closes — and it drains
      // whatever it had already queued first. Modelling that is what makes
      // the stopSession ordering below a real test rather than a mock's
      // convenience (station#1558 fix round, M8).
      close: vi.fn().mockImplementation(() => {
        if (!endOnClose) return;
        ended = true;
        wake?.();
        wake = null;
      }),
      setModel: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
      applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    };
  }

  /** Drains the stream until `method` arrives, so a test never has to encode
   * the exact number of lifecycle events between two facts. */
  async function nextOf(
    iterator: AsyncIterator<any>,
    method: string,
    limit = 12,
  ) {
    for (let step = 0; step < limit; step += 1) {
      const next = await iterator.next();
      if (next.done) throw new Error(`stream ended before ${method}`);
      if (next.value.method === method) return next.value;
    }
    throw new Error(`no ${method} within ${limit} events`);
  }

  /** Drains everything the stream produces until it goes quiet, so a test can
   * assert what was NOT published (an absence a `nextOf` scan cannot see). */
  async function drainUntilQuiet(iterator: AsyncIterator<any>, quietMs = 40) {
    const seen: any[] = [];
    const NOTHING = Symbol('nothing-else');
    for (;;) {
      const next = await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise((resolve) => setTimeout(() => resolve(NOTHING), quietMs)),
      ]);
      if (next === NOTHING) return seen;
      seen.push(next);
    }
  }

  async function openCallOn(
    threadId: string,
    query: ReturnType<typeof createEndableMockQuery>,
    options?: ConstructorParameters<typeof ClaudeAdapter>[0],
  ) {
    mockQuery.mockReturnValue(query);
    const adapter = new ClaudeAdapter(options);
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({ provider: 'claude', threadId });
    const turn = await adapter.sendTurn({ threadId, input: 'work' });
    await nextOf(iterator, 'turn.started');
    query.push({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_use', id: 'toolu-open', name: 'Bash', input: {} },
        ],
      },
      uuid: 'assistant-1',
      session_id: threadId,
    });
    await nextOf(iterator, 'tool.started');
    return { adapter, iterator, turnId: turn.turnId };
  }

  test('stopSession settles the open call as unresolved, on its own turn, before session.exited', async () => {
    const query = createEndableMockQuery();
    const { adapter, iterator, turnId } = await openCallOn(
      'thread-unresolved-stop',
      query,
    );

    await adapter.stopSession('thread-unresolved-stop');

    const settled = await nextOf(iterator, 'tool.completed');
    expect(settled).toMatchObject({
      toolCallId: 'toolu-open',
      toolName: 'Bash',
      status: 'unresolved',
      turnId,
      output:
        'No result was reported before the session ended; whether the tool ran is unknown.',
    });
    // The exit event follows it, so a reader replaying the stream sees the
    // call settle while the session is still the subject.
    await nextOf(iterator, 'session.exited');
  });

  // station#1558 fix round (M8): closing the query does not discard messages
  // the SDK already queued. Settling synchronously inside stopSession
  // published `unresolved` for a call that DID report, and the replay guard
  // then dropped the real result because its entry was gone.
  test('a tool_result queued before the close still reports success, and no unresolved is published for it', async () => {
    const query = createEndableMockQuery();
    const { adapter, iterator, turnId } = await openCallOn(
      'thread-unresolved-race',
      query,
    );

    // Queued, not yet consumed, at the moment the stop lands.
    query.push({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu-open', content: 'ok' },
        ],
      },
      uuid: 'user-1',
      session_id: 'thread-unresolved-race',
    });
    await adapter.stopSession('thread-unresolved-race');

    const settled = await nextOf(iterator, 'tool.completed');
    expect(settled).toMatchObject({
      toolCallId: 'toolu-open',
      status: 'success',
      turnId,
    });
    // …and only that one: the exit follows with no unresolved terminal
    // between them.
    const after: string[] = [];
    for (let step = 0; step < 8; step += 1) {
      const next = await iterator.next();
      after.push(next.value.method);
      if (next.value.method === 'session.exited') break;
    }
    expect(after).toContain('session.exited');
    expect(after).not.toContain('tool.completed');
  });

  test('the SDK iterator ending (the process exiting) settles the open call too', async () => {
    const query = createEndableMockQuery();
    const { iterator, turnId } = await openCallOn(
      'thread-unresolved-exit',
      query,
    );

    // Nobody called stopSession: the engine process simply went away.
    query.end();

    const settled = await nextOf(iterator, 'tool.completed');
    expect(settled).toMatchObject({
      toolCallId: 'toolu-open',
      status: 'unresolved',
      turnId,
    });
  });

  // A backgrounded agent that ended its turn waiting on its own background
  // command settles, then that command's notification wakes it under the
  // SAME tool call. Its call was already marked terminal, so the session-end
  // settle skipped it: the card stayed running after the engine stopped, and
  // nothing told an idle park the engine was still busy.
  test('a backgrounded agent woken after its terminal holds the engine open, and settles unresolved when the session ends', async () => {
    const threadId = 'thread-woken-agent';
    const query = createEndableMockQuery();
    mockQuery.mockReturnValue(query);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({ provider: 'claude', threadId });
    await adapter.sendTurn({ threadId, input: 'work' });
    await nextOf(iterator, 'turn.started');
    const agentFrame = (subtype: string, extra: Record<string, unknown>) => ({
      type: 'system',
      subtype,
      task_id: 'agent-lane-2',
      tool_use_id: 'toolu-agent',
      uuid: `${subtype}-${Math.random()}`,
      session_id: threadId,
      ...extra,
    });
    const started = agentFrame('task_started', {
      description: 'Lane 2',
      subagent_type: 'general-purpose',
      is_backgrounded: true,
      spawn_depth: 1,
      task_type: 'local_agent',
    });
    query.push({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_use', id: 'toolu-agent', name: 'Task', input: {} },
        ],
      },
      uuid: 'assistant-agent',
      session_id: threadId,
    });
    await nextOf(iterator, 'tool.started');
    query.push(started);
    await nextOf(iterator, 'child-work.updated');
    expect(adapter.hasOpenEngineWork(threadId)).toBe(true);
    query.push(
      agentFrame('task_notification', {
        status: 'completed',
        summary: "I'll wait for the notification.",
      }),
    );
    expect(await nextOf(iterator, 'tool.completed')).toMatchObject({
      toolCallId: 'toolu-agent',
      status: 'success',
    });
    expect(adapter.hasOpenEngineWork(threadId)).toBe(false);

    // Woken by its own command's notification: the same call, working again.
    query.push({ ...started, uuid: 'task_started-wake' });
    await nextOf(iterator, 'tool.started');
    expect(adapter.hasOpenEngineWork(threadId)).toBe(true);

    await adapter.stopSession(threadId);
    const seen = await drainUntilQuiet(iterator);
    expect(
      seen.filter(
        (event) =>
          event.method === 'tool.completed' &&
          event.toolCallId === 'toolu-agent',
      ),
    ).toEqual([
      expect.objectContaining({
        toolName: 'Task (general-purpose)',
        status: 'unresolved',
      }),
    ]);
    expect(seen.map((event) => event.method)).toContain('session.exited');
    expect(adapter.hasOpenEngineWork(threadId)).toBe(false);
  });

  test('a completed TURN leaves the open call alone — only the session settles it', async () => {
    const query = createEndableMockQuery();
    const { iterator } = await openCallOn('thread-unresolved-turn', query);

    query.push({
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 1,
      stop_reason: 'end_turn',
      result: 'done',
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: 'result-1',
      session_id: 'thread-unresolved-turn',
    });

    // A backgrounded Task's result legitimately arrives after its turn ends,
    // so the turn boundary must publish no terminal for the call. Collected
    // rather than scanned-past: a settle emitted BEFORE `turn.completed`
    // would be invisible to a search that only looks for the terminal.
    const seen: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      const next = await iterator.next();
      seen.push(next.value.method);
      if (next.value.method === 'turn.completed') break;
    }
    expect(seen).toContain('turn.completed');
    expect(seen).not.toContain('tool.completed');
    const NOTHING = Symbol('nothing-else');
    expect(
      await Promise.race([
        iterator.next().then((result) => result.value),
        new Promise((resolve) => setTimeout(() => resolve(NOTHING), 50)),
      ]),
    ).toBe(NOTHING);
  });

  /**
   * station#1569 (item 1): the branch `CLAUDE_STREAM_STOP_GRACE_MS` exists
   * for — an engine whose iterator does NOT end when `query.close()` lands,
   * so `consumeMessages`' own settle never runs and `stopSession` has to do
   * it. Every case above is served by a query that ends on close, which is
   * exactly why this branch had no test.
   */
  describe('the stop grace elapsing (station#1569 item 1)', () => {
    // The default-bound case below installs a fake clock. If it ever fails
    // mid-await, its own `finally` does not run before the next test starts —
    // and a fake clock left installed makes every later test in this file
    // time out, which reads as four unrelated regressions. Restoring here
    // bounds a failure to the test that failed.
    afterEach(() => {
      vi.useRealTimers();
    });

    test('settles the open call as unresolved, on its own turn, before session.exited', async () => {
      const query = createEndableMockQuery({ endOnClose: false });
      const { adapter, iterator, turnId } = await openCallOn(
        'thread-grace-elapsed',
        query,
        { streamStopGraceMs: 5 },
      );

      await adapter.stopSession('thread-grace-elapsed');

      expect(await nextOf(iterator, 'tool.completed')).toMatchObject({
        toolCallId: 'toolu-open',
        toolName: 'Bash',
        status: 'unresolved',
        turnId,
        output:
          'No result was reported before the session ended; whether the tool ran is unknown.',
      });
      await nextOf(iterator, 'session.exited');
      // The stop returned rather than hanging on an iterator that never ends:
      // the bound is the whole point of the grace.
      expect(query.close).toHaveBeenCalled();
    });

    test('a tool_result that drains AFTER that settle still publishes the real terminal on its issuing turn', async () => {
      const query = createEndableMockQuery({ endOnClose: false });
      const { adapter, iterator, turnId } = await openCallOn(
        'thread-grace-late-result',
        query,
        { streamStopGraceMs: 5 },
      );

      await adapter.stopSession('thread-grace-late-result');
      expect(await nextOf(iterator, 'tool.completed')).toMatchObject({
        status: 'unresolved',
      });
      await nextOf(iterator, 'session.exited');

      // The SDK was holding this the whole time. Before station#1569 the
      // replay guard dropped it because the settle had cleared its entry,
      // leaving `unresolved` standing over an outcome Station did receive.
      query.push({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu-open', content: 'ok' },
          ],
        },
        uuid: 'user-late',
        session_id: 'thread-grace-late-result',
      });

      // Drained rather than scanned: when this regresses the result is
      // DROPPED, and a scan for an event that never arrives can only fail by
      // timing out. This says "nothing was published" in 40ms instead.
      const seen = await drainUntilQuiet(iterator);
      expect(seen.filter((event) => event.method === 'tool.completed')).toEqual(
        [
          expect.objectContaining({
            toolCallId: 'toolu-open',
            toolName: 'Bash',
            status: 'success',
            // The turn that ISSUED the call, read back from the settle record —
            // there is no active turn left to fall back on.
            turnId,
            output: 'ok',
          }),
        ],
      );
    });

    /**
     * station#1586 (item 1): every case above injects a 5ms bound, so the
     * DEFAULT — `CLAUDE_STREAM_STOP_GRACE_MS`, the value every real stop
     * actually uses — was never exercised. A test that spends a real second
     * to reach it is a test nobody runs, so this drives the clock instead:
     * the adapter is constructed with NO `streamStopGraceMs`, and the settle
     * is proven to fire at 1000ms and not before.
     */
    test('with no injected bound, the settle fires at the 1s default and not before', async () => {
      const query = createEndableMockQuery({ endOnClose: false });
      const warn = vi.fn();
      const { adapter, iterator, turnId } = await openCallOn(
        'thread-grace-default',
        query,
        { logger: { warn } },
      );

      // Collected in the background: with the clock frozen, a `nextOf` scan
      // for an event that has not been published yet would never resolve.
      const seen: any[] = [];
      const collector = (async () => {
        for (;;) {
          const next = await iterator.next();
          if (next.done) return;
          seen.push(next.value);
        }
      })();
      void collector;

      vi.useFakeTimers();
      try {
        let stopSettled = false;
        const stop = adapter.stopSession('thread-grace-default').then(() => {
          stopSettled = true;
        });

        // One millisecond short of the default: the grace is still running,
        // so nothing has been settled and nothing has been said about it.
        await vi.advanceTimersByTimeAsync(999);
        expect(
          seen.filter((event) => event.method === 'tool.completed'),
        ).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
        expect(stopSettled).toBe(false);

        // …and the millisecond that reaches 1000 is the one that fires it.
        await vi.advanceTimersByTimeAsync(1);
        await stop;
        expect(stopSettled).toBe(true);
      } finally {
        vi.useRealTimers();
      }

      expect(seen.filter((event) => event.method === 'tool.completed')).toEqual(
        [
          expect.objectContaining({
            toolCallId: 'toolu-open',
            toolName: 'Bash',
            status: 'unresolved',
            turnId,
          }),
        ],
      );
      // The operator-visible half of station#1569 item 1, carrying the bound
      // that actually elapsed — the literal, so widening the default cannot
      // leave this assertion silently describing a different wait.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('within 1000ms of close()'),
      );
    });

    test('a second result for an id already superseded is dropped like any other replay', async () => {
      const query = createEndableMockQuery({ endOnClose: false });
      const { adapter, iterator } = await openCallOn(
        'thread-grace-double-result',
        query,
        { streamStopGraceMs: 5 },
      );

      await adapter.stopSession('thread-grace-double-result');
      await nextOf(iterator, 'tool.completed');
      await nextOf(iterator, 'session.exited');

      const result = {
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu-open', content: 'ok' },
          ],
        },
        uuid: 'user-late',
        session_id: 'thread-grace-double-result',
      };
      query.push(result);
      query.push({ ...result, uuid: 'user-late-2' });

      // The settle record is consumed by the first result, so the second is
      // an untracked id again — one late correction, not a repeatable one.
      const seen = await drainUntilQuiet(iterator);
      expect(seen.filter((event) => event.method === 'tool.completed')).toEqual(
        [expect.objectContaining({ status: 'success' })],
      );
    });
  });

  /**
   * station#1569 (item 6): `stopSession` removes the record BEFORE awaiting
   * the settle, so a `startSession` for the same thread during that await
   * makes the thread live again — and `session.exited` is keyed by threadId,
   * not by record.
   */
  describe('a restart during the stop drain (station#1569 item 6)', () => {
    test('publishes no session.exited for a thread that is live again, and still settles the stopped session own calls', async () => {
      // The stopped session's stream is ended explicitly below rather than by
      // `close()`, so the restart is guaranteed to land inside the window
      // instead of racing a timer.
      const query = createEndableMockQuery({ endOnClose: false });
      const { adapter, iterator, turnId } = await openCallOn(
        'thread-stop-restart',
        query,
      );

      const stop = adapter.stopSession('thread-stop-restart');
      const restarted = createEndableMockQuery();
      mockQuery.mockReturnValue(restarted);
      await adapter.startSession({
        provider: 'claude',
        threadId: 'thread-stop-restart',
      });
      // Only now does the stopped session's stream end, so the stop resolves
      // with the new record already installed.
      query.end();
      await stop;

      const seen = await drainUntilQuiet(iterator);
      const methods = seen.map((event) => event.method);
      // The restart happened…
      expect(methods).toContain('session.started');
      // …the stopped session's open call still got its honest terminal…
      expect(seen).toContainEqual(
        expect.objectContaining({
          method: 'tool.completed',
          toolCallId: 'toolu-open',
          status: 'unresolved',
          turnId,
        }),
      );
      // …and nothing told the client this thread's session had ended.
      expect(methods).not.toContain('session.exited');
      expect(await adapter.hasSession('thread-stop-restart')).toBe(true);
    });

    test('with no restart, the same stop still publishes session.exited', async () => {
      // The discriminating control for the assertion above: the suppression
      // is conditional on the thread being retaken, not unconditional.
      const query = createEndableMockQuery({ endOnClose: false });
      const { adapter, iterator } = await openCallOn(
        'thread-stop-no-restart',
        query,
      );

      const stop = adapter.stopSession('thread-stop-no-restart');
      query.end();
      await stop;

      const methods = (await drainUntilQuiet(iterator)).map(
        (event) => event.method,
      );
      expect(methods).toContain('session.exited');
      expect(await adapter.hasSession('thread-stop-no-restart')).toBe(false);
    });

    /**
     * station#1573 (station#1569 M1): the same window, and the part of it
     * that destroys data. Both cleanup leaves are keyed by threadId —
     * `skillOverlayDirFor(sessionId)` is `<root>/<sessionId>` and the
     * manifest is written under that same `sessionId` — so a restarted
     * session materializes into exactly the paths the old stop is about to
     * remove.
     *
     * Driven through the real `stopSession` with the two leaves injected
     * (`skillsCleanup`), because the decision under test is whether
     * stopSession CALLS them; the adapter test harness cannot materialize
     * real skills, and a test of a pure predicate would not prove the caller
     * consults it.
     */
    describe('skills cleanup (station#1573)', () => {
      function cleanupSpies() {
        return {
          cleanupMaterializedSkills: vi.fn().mockResolvedValue(undefined),
          removeSkillOverlayDir: vi.fn().mockResolvedValue(undefined),
        };
      }

      test('is skipped for a thread the restart now owns', async () => {
        const skillsCleanup = cleanupSpies();
        const query = createEndableMockQuery({ endOnClose: false });
        const { adapter } = await openCallOn('thread-cleanup-restart', query, {
          skillsCleanup,
        });
        // The overlay branch is the destructive one (an unconditional
        // recursive remove), so make this session own an overlay.
        (
          adapter as unknown as {
            sessions: Map<string, { skillsOverlayDir?: string }>;
          }
        ).sessions.get('thread-cleanup-restart')!.skillsOverlayDir =
          '/tmp/station-overlay/thread-cleanup-restart';

        const stop = adapter.stopSession('thread-cleanup-restart');
        mockQuery.mockReturnValue(createEndableMockQuery());
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-cleanup-restart',
        });
        query.end();
        await stop;

        expect(skillsCleanup.removeSkillOverlayDir).not.toHaveBeenCalled();
        expect(skillsCleanup.cleanupMaterializedSkills).not.toHaveBeenCalled();
      });

      test('runs for an ordinary stop — the skip is conditional, not the new default', async () => {
        const skillsCleanup = cleanupSpies();
        const query = createEndableMockQuery({ endOnClose: false });
        const { adapter } = await openCallOn(
          'thread-cleanup-no-restart',
          query,
          { skillsCleanup },
        );
        (
          adapter as unknown as {
            sessions: Map<string, { skillsOverlayDir?: string }>;
          }
        ).sessions.get('thread-cleanup-no-restart')!.skillsOverlayDir =
          '/tmp/station-overlay/thread-cleanup-no-restart';

        const stop = adapter.stopSession('thread-cleanup-no-restart');
        query.end();
        await stop;

        expect(skillsCleanup.cleanupMaterializedSkills).toHaveBeenCalledWith(
          expect.objectContaining({
            cwd: '/tmp/station-overlay/thread-cleanup-no-restart',
            sessionId: 'thread-cleanup-no-restart',
          }),
        );
        expect(skillsCleanup.removeSkillOverlayDir).toHaveBeenCalledWith(
          'thread-cleanup-no-restart',
          expect.anything(),
        );
      });

      test('the real-cwd manifest path is skipped by the same guard', async () => {
        // The other branch: no overlay, so cleanup is scoped to the session's
        // own manifest inside the user's real workspace — written under the
        // same threadId, and therefore the restarted session's manifest too.
        const skillsCleanup = cleanupSpies();
        const query = createEndableMockQuery({ endOnClose: false });
        const { adapter } = await openCallOn('thread-cleanup-cwd', query, {
          skillsCleanup,
        });
        (
          adapter as unknown as {
            sessions: Map<string, { session: { cwd?: string } }>;
          }
        ).sessions.get('thread-cleanup-cwd')!.session.cwd = '/repo/project';

        const stop = adapter.stopSession('thread-cleanup-cwd');
        mockQuery.mockReturnValue(createEndableMockQuery());
        await adapter.startSession({
          provider: 'claude',
          threadId: 'thread-cleanup-cwd',
        });
        query.end();
        await stop;

        expect(skillsCleanup.cleanupMaterializedSkills).not.toHaveBeenCalled();
      });

      test('the real-cwd manifest path runs for an ordinary stop', async () => {
        // station#1586 (item 5): the discriminating control the overlay
        // branch already had and this one did not. Without it, the assertion
        // above holds just as well for a branch that never cleans up at all
        // — "skipped when retaken" only means something beside "runs when
        // not".
        const skillsCleanup = cleanupSpies();
        const query = createEndableMockQuery({ endOnClose: false });
        const { adapter } = await openCallOn(
          'thread-cleanup-cwd-no-restart',
          query,
          { skillsCleanup },
        );
        // No overlay: cleanup is scoped to this session's own manifest inside
        // the user's real workspace.
        (
          adapter as unknown as {
            sessions: Map<string, { session: { cwd?: string } }>;
          }
        ).sessions.get('thread-cleanup-cwd-no-restart')!.session.cwd =
          '/repo/project';

        const stop = adapter.stopSession('thread-cleanup-cwd-no-restart');
        query.end();
        await stop;

        expect(skillsCleanup.cleanupMaterializedSkills).toHaveBeenCalledWith(
          expect.objectContaining({
            cwd: '/repo/project',
            sessionId: 'thread-cleanup-cwd-no-restart',
          }),
        );
        // The overlay leaf belongs to the other branch: a session with no
        // overlay must not have its (non-existent) overlay directory removed.
        expect(skillsCleanup.removeSkillOverlayDir).not.toHaveBeenCalled();
      });
    });
  });
});

/**
 * #2457: the adapter's child work at its session seams — the per-task stop
 * (`stopProviderTask` → `Query.stopTask`) answered by the engine's own
 * captured frames, and the session end settling every child the engine can
 * no longer report on, BEFORE `session.exited`.
 */
describe('ClaudeAdapter — child work at the session seams (#2457)', () => {
  afterEach(() => {
    mockQuery.mockReset();
  });

  const stopCapture = loadClaudeTaskCapture('stop-task');
  const stopAt = stopCapture.findIndex((line) =>
    line.probe?.startsWith('STOP_TASK '),
  );
  const capturedChildId = stopCapture[stopAt].probe!.slice('STOP_TASK '.length);
  /** The captured frames up to the stop: the agent is running. */
  const beforeStop = stopCapture
    .slice(0, stopAt)
    .flatMap((line) => (line.message ? [line.message] : []));
  /** The engine's answer to `stopTask`, as captured. */
  const stopAnswer = stopCapture
    .slice(stopAt + 1)
    .flatMap((line) =>
      (line.message as { task_id?: string } | undefined)?.task_id ===
      capturedChildId
        ? [line.message]
        : [],
    );

  function endableQuery({ endOnClose = true } = {}) {
    const pending: unknown[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    let failure: Error | undefined;
    const end = () => {
      ended = true;
      wake?.();
      wake = null;
    };
    return {
      push(message: unknown) {
        pending.push(message);
        wake?.();
        wake = null;
      },
      end,
      /** The SDK iterator failing as it does when the `claude` process dies. */
      crash(error: Error) {
        failure = error;
        end();
      },
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (pending.length === 0) {
            if (failure) throw failure;
            if (ended) return;
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
          yield pending.shift();
        }
      },
      stopTask: vi.fn<(taskId: string) => Promise<void>>(),
      interrupt: vi.fn().mockResolvedValue(undefined),
      supportedModels: vi.fn().mockResolvedValue([]),
      // `endOnClose: false` models an engine whose iterator does not end at
      // close(), so stopSession's grace elapses (station#1569).
      close: vi.fn().mockImplementation(() => {
        if (endOnClose) end();
      }),
      setModel: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
      applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    };
  }

  async function runningChild(
    threadId: string,
    options: {
      endOnClose?: boolean;
      streamStopGraceMs?: number;
      engineExitStreamGraceMs?: number;
    } = {},
  ) {
    const query = endableQuery({ endOnClose: options.endOnClose });
    mockQuery.mockReturnValue(query);
    const adapterOptions = {
      ...(options.streamStopGraceMs !== undefined
        ? { streamStopGraceMs: options.streamStopGraceMs }
        : {}),
      ...(options.engineExitStreamGraceMs !== undefined
        ? { engineExitStreamGraceMs: options.engineExitStreamGraceMs }
        : {}),
    };
    const adapter = new ClaudeAdapter(
      Object.keys(adapterOptions).length > 0 ? adapterOptions : undefined,
    );
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({ provider: 'claude', threadId });
    await adapter.sendTurn({ threadId, input: 'work' });
    for (const message of beforeStop) query.push(message);
    const seen: any[] = [];
    const until = async (predicate: (event: any) => boolean): Promise<any> => {
      for (let step = 0; step < 60; step++) {
        const next = await iterator.next();
        if (next.done) throw new Error('stream ended');
        seen.push(next.value);
        if (predicate(next.value)) return next.value;
      }
      throw new Error('expected event never arrived');
    };
    await until(
      (event) =>
        event.method === 'child-work.updated' &&
        event.delta.kind === 'snapshot' &&
        event.delta.running.some(
          (item: { childId: string }) => item.childId === capturedChildId,
        ),
    );
    return { adapter, query, until, seen, iterator };
  }

  const childSettles = (events: any[]) =>
    events.flatMap((event) =>
      event.method === 'child-work.updated' &&
      event.delta.kind === 'settle' &&
      event.delta.childId === capturedChildId
        ? [
            // The wire status, and what a current client shows for it.
            `${event.delta.status}${event.delta.endedBy ? `:${event.delta.endedBy}` : ''}`,
          ]
        : [],
    );

  test("R4: stopping a resumed agent's re-run by its child id reaches Query.stopTask as the SDK task_id", async () => {
    const threadId = 'thread-child-rerun-stop';
    const nested = loadClaudeTaskCapture('nested-agent');
    const starts = nested.flatMap((line, index) => {
      const message = line.message as
        | {
            subtype?: string;
            task_id?: string;
            tool_use_id?: string;
            task_type?: string;
          }
        | undefined;
      return message?.subtype === 'task_started' &&
        message.task_type === 'local_agent'
        ? [{ index, taskId: message.task_id!, toolUseId: message.tool_use_id! }]
        : [];
    });
    // Premise: the inner agent's task_id is started twice.
    const rerunStart = starts[2];
    expect(rerunStart.taskId).toBe(starts[1].taskId);
    const rerunKey = `${rerunStart.taskId}:${rerunStart.toolUseId}`;
    const query = endableQuery();
    mockQuery.mockReturnValue(query);
    const adapter = new ClaudeAdapter();
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({ provider: 'claude', threadId });
    await adapter.sendTurn({ threadId, input: 'work' });
    for (const line of nested.slice(0, rerunStart.index + 1)) {
      if (line.message) query.push(line.message);
    }
    for (let step = 0; step < 120; step++) {
      const { value } = await iterator.next();
      if (
        value.method === 'child-work.updated' &&
        value.delta.kind === 'snapshot' &&
        value.delta.running.some(
          (item: { childId: string }) => item.childId === rerunKey,
        )
      )
        break;
      if (step === 119) throw new Error('the re-run was never listed');
    }
    query.stopTask.mockResolvedValue(undefined);
    await expect(adapter.stopProviderTask(threadId, rerunKey)).resolves.toEqual(
      { outcome: 'stopped', taskId: rerunKey },
    );
    expect(query.stopTask).toHaveBeenCalledWith(rerunStart.taskId);
    await adapter.stopSession(threadId);
  });

  test("stopProviderTask reaches Query.stopTask; the engine's stopped answer settles the child cancelled and clears it", async () => {
    const threadId = 'thread-child-stop';
    const { adapter, query, until, seen } = await runningChild(threadId);
    query.stopTask.mockImplementation(async () => {
      for (const message of stopAnswer) query.push(message);
    });

    await expect(
      adapter.stopProviderTask(threadId, capturedChildId),
    ).resolves.toEqual({ outcome: 'stopped', taskId: capturedChildId });
    expect(query.stopTask).toHaveBeenCalledWith(capturedChildId);
    await until(
      (event) =>
        event.method === 'child-work.updated' &&
        event.delta.kind === 'settle' &&
        event.delta.result !== undefined,
    );
    expect(childSettles(seen)).toEqual(['cancelled', 'cancelled']);
    // Settled: the next stop is the documented race, not a second stopTask.
    await expect(
      adapter.stopProviderTask(threadId, capturedChildId),
    ).resolves.toEqual({ outcome: 'no-active-task', taskId: capturedChildId });
    expect(query.stopTask).toHaveBeenCalledTimes(1);
    // Nothing is left to settle at the session end.
    await adapter.stopSession(threadId);
    await until((event) => event.method === 'session.exited');
    expect(childSettles(seen)).toEqual(['cancelled', 'cancelled']);
  });

  test('stopSession settles a still-running child unresolved, before session.exited', async () => {
    const threadId = 'thread-child-session-end';
    const { adapter, until, seen } = await runningChild(threadId);
    await adapter.stopSession(threadId);
    await until((event) => event.method === 'session.exited');
    const end = seen.findIndex((event) => event.method === 'session.exited');
    const unresolved = seen.findIndex(
      (event) =>
        event.method === 'child-work.updated' &&
        event.delta.kind === 'snapshot' &&
        event.delta.running.length === 0,
    );
    expect(unresolved).toBeGreaterThan(-1);
    expect(unresolved).toBeLessThan(end);
    // An empty snapshot, not a settle: nothing observed says how it ended.
    expect(childSettles(seen)).toEqual([]);
  });

  test('a stop the engine never answers settles stopped-unconfirmed at the session end, before session.exited', async () => {
    const threadId = 'thread-child-stop-unanswered';
    const { adapter, query, until, seen } = await runningChild(threadId);
    query.stopTask.mockResolvedValue(undefined);
    await adapter.stopProviderTask(threadId, capturedChildId);
    await adapter.stopSession(threadId);
    await until((event) => event.method === 'session.exited');
    expect(childSettles(seen)).toEqual(['stopped-unconfirmed']);
    const settleAt = seen.findIndex(
      (event) =>
        event.method === 'child-work.updated' && event.delta.kind === 'settle',
    );
    expect(settleAt).toBeLessThan(
      seen.findIndex((event) => event.method === 'session.exited'),
    );
  });

  /** The fake `claude` process the adapter's own spawn starts for the SDK. */
  function spawnEngine() {
    const options = mockQuery.mock.calls.at(-1)?.[0]?.options;
    startFakeClaudeEngine(options);
    const child = FakeClaudeChild.newest;
    if (!child) throw new Error('no fake engine spawned');
    return child;
  }

  // The SDK's stream (streaming input mode) neither ends nor throws after its
  // `claude` process is SIGKILLed (reproduced against the real SDK). Before
  // this, a memory-killed engine left no failure, no exit and no interrupted
  // work: the session stayed `ready` and the inbox looked idle.
  test('an engine killed while its stream stays open ends the session: children interrupted, failure, then exit', async () => {
    const threadId = 'thread-engine-killed-silent-stream';
    const { adapter, until, seen } = await runningChild(threadId, {
      engineExitStreamGraceMs: 20,
    });
    const engine = spawnEngine();
    // Killed, and the stream says nothing: no crash, no end.
    engine.exit(null, 'SIGKILL');
    engine.closeStderr();
    const exited = await until((event) => event.method === 'session.exited');
    expect(exited).toMatchObject({ reason: 'process-exit' });
    expect(childSettles(seen)).toEqual(['unresolved:engine-exit']);
    const failure = seen.find((event) => event.method === 'runtime.error');
    expect(failure).toMatchObject({
      code: 'claude-engine-exited',
      kind: 'engine_crashed',
      // The turn the background work belongs to, though it already ended.
      turnId: expect.any(String),
      message: expect.stringContaining('terminated by signal SIGKILL'),
    });
    const order = (method: string) =>
      seen.findIndex((event) => event.method === method);
    expect(order('runtime.error')).toBeLessThan(order('session.exited'));
    expect(
      seen.findIndex(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'settle',
      ),
    ).toBeLessThan(order('runtime.error'));
    expect(await adapter.hasSession(threadId)).toBe(false);
  });

  test('an engine killed for memory reports memory exhaustion, which hands the chat to the continuation', async () => {
    const threadId = 'thread-engine-memory-killed';
    const outcome = vi
      .spyOn(childWorkload, 'childWorkloadOutcome')
      .mockReturnValue(
        Promise.resolve({
          result: 'oom-kill-in-scope',
          oomKills: 1,
          unreportedOomKills: 1,
          memoryPeakBytes: 4450 * 1024 * 1024,
          memoryMaxBytes: 4620 * 1024 * 1024,
        }),
      );
    try {
      const { until, seen } = await runningChild(threadId, {
        engineExitStreamGraceMs: 20,
      });
      const engine = spawnEngine();
      engine.exit(null, 'SIGKILL');
      engine.closeStderr();
      expect(
        await until((event) => event.method === 'session.exited'),
      ).toMatchObject({ reason: 'memory-exhausted' });
      expect(
        seen.find((event) => event.method === 'runtime.error'),
      ).toMatchObject({
        code: 'engine-memory-exhausted',
        message: expect.stringContaining('Claude ran out of memory'),
        details: {
          exitSignal: 'SIGKILL',
          workload: expect.objectContaining({ unreportedOomKills: 1 }),
        },
      });
    } finally {
      outcome.mockRestore();
    }
  });

  test('a deliberate stop is never reported as an engine death', async () => {
    const threadId = 'thread-engine-stopped-not-died';
    const { adapter, until, seen } = await runningChild(threadId, {
      engineExitStreamGraceMs: 20,
    });
    const engine = spawnEngine();
    const stopped = adapter.stopSession(threadId);
    engine.exit(null, 'SIGTERM');
    engine.closeStderr();
    await stopped;
    await until((event) => event.method === 'session.exited');
    expect(seen.some((event) => event.method === 'runtime.error')).toBe(false);
    expect(
      seen.filter((event) => event.method === 'session.exited'),
    ).toHaveLength(1);
  });

  test('the engine process dying settles the running child interrupted, not unresolved', async () => {
    const threadId = 'thread-child-process-death';
    const { query, until, seen } = await runningChild(threadId);
    const engine = spawnEngine();
    engine.exit(null, 'SIGKILL');
    engine.closeStderr();
    query.crash(new Error('Claude Code process terminated by signal SIGKILL'));
    const settled = await Promise.race([
      until(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'settle' &&
          event.delta.childId === capturedChildId,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    expect(settled, 'no settle after the engine died').not.toBeNull();
    expect(childSettles(seen)).toEqual(['unresolved:engine-exit']);
  });

  // The owner's case: a long-lived engine SIGTERMed while idle. Its stream
  // fails with the exit, which publishes the failure and keeps the record
  // (`status: 'error'`); the observed exit must still end the session, or
  // every later message is sent back to this dead record.
  test.each(['the exit first', 'the stream failure first'])(
    'an engine SIGTERMed while idle ends its session (%s): one failure, then session.exited',
    async (order) => {
      const threadId = `thread-engine-exited-143-${order.length}`;
      const { adapter, query, until, seen } = await runningChild(threadId, {
        engineExitStreamGraceMs: 20,
      });
      const engine = spawnEngine();
      expect(adapter.engineEnded(threadId)).toBe(false);
      const crash = () =>
        query.crash(new Error('Claude Code process exited with code 143'));
      if (order === 'the stream failure first') crash();
      engine.exit(143, null);
      engine.closeStderr();
      if (order === 'the exit first') crash();
      const exited = await until((event) => event.method === 'session.exited');
      expect(exited).toMatchObject({ reason: 'process-exit', exitCode: 143 });
      expect(
        seen.filter((event) => event.method === 'runtime.error'),
      ).toHaveLength(1);
      expect(await adapter.hasSession(threadId)).toBe(false);
      expect(adapter.engineEnded(threadId)).toBe(true);
    },
  );

  // Between the observed exit and the session's end (it waits for the
  // scope's workload outcome) the record still exists; only the process's
  // own exit says no turn can run on it.
  test('engineEnded answers from the observed exit while the record still exists', async () => {
    const threadId = 'thread-engine-exit-pending-outcome';
    let resolveOutcome: (value: undefined) => void = () => {};
    const outcome = vi
      .spyOn(childWorkload, 'childWorkloadOutcome')
      .mockReturnValue(
        new Promise<undefined>((resolve) => {
          resolveOutcome = resolve;
        }),
      );
    try {
      const { adapter, until } = await runningChild(threadId, {
        engineExitStreamGraceMs: 20,
      });
      const engine = spawnEngine();
      expect(adapter.engineEnded(threadId)).toBe(false);
      engine.exit(null, 'SIGTERM');
      engine.closeStderr();
      await vi.waitFor(() => expect(adapter.engineEnded(threadId)).toBe(true));
      expect(await adapter.hasSession(threadId)).toBe(true);
      resolveOutcome(undefined);
      await until((event) => event.method === 'session.exited');
      expect(adapter.engineEnded(threadId)).toBe(true);
    } finally {
      outcome.mockRestore();
    }
  });

  test('a send to a Session whose stream already failed is refused before any effect', async () => {
    const threadId = 'thread-stream-failed-refusal';
    const { adapter, query, until } = await runningChild(threadId);
    const engine = spawnEngine();
    query.crash(new Error('Unexpected token in JSON at position 0'));
    await until((event) => event.method === 'runtime.error');
    const refusal = await adapter
      .sendTurn({ threadId, input: 'after the failure' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refusal).toBeInstanceOf(SendTurnRefusedError);
    expect(refusal).toMatchObject({ kind: 'session_gone' });
    const stopped = adapter.stopSession(threadId);
    engine.exit(null, 'SIGTERM');
    engine.closeStderr();
    await stopped;
  });

  test('a stream failure with the engine process alive is not engineEnded', async () => {
    const threadId = 'thread-engine-alive-stream-failed';
    const { adapter, query, until } = await runningChild(threadId);
    const engine = spawnEngine();
    query.crash(new Error('Unexpected token in JSON at position 0'));
    await until((event) => event.method === 'runtime.error');
    expect(adapter.engineEnded(threadId)).toBe(false);
    const stopped = adapter.stopSession(threadId);
    engine.exit(null, 'SIGTERM');
    engine.closeStderr();
    await stopped;
    // A stop awaits the process, then drops the record.
    expect(adapter.engineEnded(threadId)).toBe(true);
  });

  test('a stream failure with the engine process still running is no interruption (#4266)', async () => {
    const threadId = 'thread-child-stream-failure';
    const { query, until, seen } = await runningChild(threadId);
    spawnEngine();
    query.crash(new Error('Unexpected token in JSON at position 0'));
    const emptied = await Promise.race([
      until(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'snapshot' &&
          event.delta.running.length === 0,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    expect(emptied, 'no empty snapshot after the stream failed').not.toBeNull();
    expect(childSettles(seen)).toEqual([]);
  });

  test('the engine process ending on its own settles the running child too', async () => {
    const threadId = 'thread-child-process-exit';
    const { query, until } = await runningChild(threadId);
    query.end();
    // Bounded: without the settle nothing more is published at all, and the
    // failure should say so rather than time the test out.
    const emptied = await Promise.race([
      until(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'snapshot' &&
          event.delta.running.length === 0,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    expect(emptied, 'no empty snapshot after the engine ended').not.toBeNull();
    expect(emptied.delta).toMatchObject({
      producer: 'engine-subagent',
      reporterThreadId: threadId,
    });
  });

  test('R1: when the stop grace elapses, a real stopped outcome the SDK drains afterwards corrects stopped-unconfirmed to cancelled', async () => {
    const threadId = 'thread-child-late-outcome';
    const { adapter, query, until, seen } = await runningChild(threadId, {
      endOnClose: false,
      streamStopGraceMs: 20,
    });
    query.stopTask.mockResolvedValue(undefined);
    await adapter.stopProviderTask(threadId, capturedChildId);
    await adapter.stopSession(threadId);
    await until((event) => event.method === 'session.exited');
    expect(childSettles(seen)).toEqual(['stopped-unconfirmed']);
    // The engine's own answer drains after the stop.
    for (const message of stopAnswer) query.push(message);
    const corrected = await Promise.race([
      until(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'settle' &&
          event.delta.status === 'cancelled',
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    expect(corrected, 'the drained outcome was never mapped').not.toBeNull();
    expect(childSettles(seen).slice(0, 2)).toEqual([
      'stopped-unconfirmed',
      'cancelled',
    ]);
  });

  test("R2: a child's pending approval is withdrawn when the stream ends with the child unsettled, and cannot be granted later", async () => {
    const threadId = 'thread-child-approval-at-end';
    const { adapter, query, until } = await runningChild(threadId);
    const canUseTool = mockQuery.mock.calls.at(-1)![0].options.canUseTool;
    const permission = canUseTool(
      'Bash',
      { command: 'npm test' },
      {
        signal: new AbortController().signal,
        toolUseID: 'toolu-child-bash',
        agentID: capturedChildId,
        suggestions: [],
      },
    );
    const opened = await until((event) => event.method === 'request.opened');
    query.end();
    const result = await Promise.race([
      permission,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    expect(result, 'the child approval was never settled').not.toBeNull();
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(result).not.toHaveProperty('interrupt');
    expect(
      await until((event) => event.method === 'request.resolved'),
    ).toMatchObject({ requestId: opened.requestId, status: 'cancelled' });
    await expect(
      adapter.respondToRequest(threadId, opened.requestId, 'acceptForSession'),
    ).rejects.toThrow('Unknown Claude permission request');
  });

  test('R3: a stopTask that rejects leaves no stop marker — the session end reports the child unresolved, not stopped-unconfirmed', async () => {
    const threadId = 'thread-child-stop-rejected';
    const { adapter, query, until, seen } = await runningChild(threadId);
    query.stopTask.mockRejectedValue(new Error('control channel closed'));
    await expect(
      adapter.stopProviderTask(threadId, capturedChildId),
    ).rejects.toThrow('control channel closed');
    await adapter.stopSession(threadId);
    await until((event) => event.method === 'session.exited');
    expect(childSettles(seen)).toEqual([]);
    expect(
      seen.some(
        (event) =>
          event.method === 'child-work.updated' &&
          event.delta.kind === 'snapshot' &&
          event.delta.running.length === 0,
      ),
    ).toBe(true);
  });
});

/**
 * #3163: a subagent's transcript lives under the config home its session's
 * engine was SPAWNED with. These drive the real `startSession` spawn seams
 * (credential/app-home profile, connection config home, source-affinity
 * resume) and read the config home off the child-work item the adapter
 * then publishes for a real captured `task_started`.
 */
describe('#3163 the transcript reference carries the spawn config home', () => {
  const makeTempDir = trackTempDirs();
  const taskStarted = loadClaudeTaskCapture('nested-agent')
    .map((line) => line.message as Record<string, unknown> | undefined)
    .find(
      (message) =>
        message?.subtype === 'task_started' &&
        message.task_type === 'local_agent',
    );

  async function transcriptOf(
    adapter: ClaudeAdapter,
    start: Parameters<ClaudeAdapter['startSession']>[0],
  ) {
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession(start);
    for (let step = 0; step < 40; step++) {
      const next = await iterator.next();
      if (next.done) break;
      const event = next.value as {
        method?: string;
        delta?: { kind?: string; running?: Array<{ transcript?: unknown }> };
      };
      if (
        event.method === 'child-work.updated' &&
        event.delta?.kind === 'snapshot'
      ) {
        await adapter.stopSession(start.threadId);
        return event.delta.running?.[0]?.transcript as
          | { configHome?: string; agentId?: string }
          | undefined;
      }
    }
    throw new Error('no child-work snapshot');
  }

  test('premise: the capture starts a local agent', () => {
    expect(taskStarted?.task_type).toBe('local_agent');
  });

  test('a credential or app-home profile session records its profile home', async () => {
    mockQuery.mockReturnValue(createMockQuery([taskStarted]));
    const adapter = new ClaudeAdapter({
      getAppHomeEnv: async () => ({
        env: { CLAUDE_CONFIG_DIR: '/station/app-homes/claude/profile-a' },
        profileRef: 'profile-a',
      }),
      getConnectionEnv: async () => ({
        CLAUDE_CONFIG_DIR: '/connection/claude-home',
      }),
    });
    const transcript = await transcriptOf(adapter, {
      provider: 'claude',
      threadId: 'thread-3163-profile',
      cwd: '/workspace/project',
    });
    // Production resolves the configured home against Station's cwd, which
    // adds the drive on Windows.
    expect(transcript).toMatchObject({
      agentId: taskStarted?.task_id,
      configHome: resolve('/station/app-homes/claude/profile-a'),
    });
  });

  test('a connection with its own config home records that home', async () => {
    mockQuery.mockReturnValue(createMockQuery([taskStarted]));
    const adapter = new ClaudeAdapter({
      getAppHomeEnv: async () => ({ profileRef: null }),
      getConnectionEnv: async () => ({
        CLAUDE_CONFIG_DIR: '/connection/claude-home',
      }),
    });
    const transcript = await transcriptOf(adapter, {
      provider: 'claude',
      threadId: 'thread-3163-connection',
      cwd: '/workspace/project',
    });
    expect(transcript?.configHome).toBe(resolve('/connection/claude-home'));
  });

  test('a source-affinity resume records the global home, not a profile or connection one', async () => {
    const home = makeTempDir('station-claude-3163-source-');
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    try {
      const identity = deriveConfigHomeAffinity('claude-config-home', home)!;
      mockQuery.mockReturnValue(createMockQuery([taskStarted]));
      const adapter = new ClaudeAdapter({
        getAppHomeEnv: async () => ({
          env: { CLAUDE_CONFIG_DIR: '/unused-profile-home' },
          profileRef: null,
        }),
        getConnectionEnv: async () => ({
          CLAUDE_CONFIG_DIR: '/unused-connection-home',
        }),
        resolveSourceHome: (affinity: typeof identity.affinity) =>
          resolveConfigHomeAffinity('claude-config-home', home, affinity),
      });
      const transcript = await transcriptOf(adapter, {
        provider: 'claude',
        threadId: 'thread-3163-source',
        resumeCursor: {
          claudeSessionId: 'vendor-child',
          sourceAffinity: identity.affinity,
        },
        cwd: '/workspace/project',
      });
      expect(transcript?.configHome).toBe(home);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
