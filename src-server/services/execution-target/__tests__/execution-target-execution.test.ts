import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { STATION_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  AGENTS_REFRESHING_CODE,
  environmentId,
} from '@kontourai/station-contracts/execution-target';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { PERSON_AUTHORED_TURN_REQUIRED_CODE } from '../../../providers/adapter-shape.js';
import { execGitSync } from '../../../utils/git-exec.js';
import {
  CreateRequestClaims,
  runForegroundCreateClaim,
} from '../../orchestration/create-request-claims.js';
import { WorktreeProvisioningService } from '../../projects/worktree-provisioning-service.js';
import {
  createConversationHandoffIntent,
  type ExecutionTargetExecutionDependencies,
  executeForegroundMessage,
  ForegroundMessageIndeterminateError,
  ForegroundMessageTurnIdentityUnavailableError,
} from '../execution-target-execution.js';
import { CATALOG_REFRESHING_REASON } from '../execution-target-resolver.js';
import {
  remainingStartMs,
  START_REMAINING_HEADER,
  startWaitHeaders,
  withStartDeadline,
} from '../start-deadline.js';

function createRepo() {
  const path = mkdtempSync(join(tmpdir(), 'station-execution-worktree-'));
  execGitSync(['init'], { cwd: path, stdio: 'pipe' });
  execGitSync(['config', 'user.email', 'test@example.com'], {
    cwd: path,
    stdio: 'pipe',
  });
  execGitSync(['config', 'user.name', 'Station Test'], {
    cwd: path,
    stdio: 'pipe',
  });
  writeFileSync(join(path, 'README.md'), '# test\n');
  execGitSync(['add', 'README.md'], { cwd: path, stdio: 'pipe' });
  execGitSync(['commit', '-m', 'initial'], { cwd: path, stdio: 'pipe' });
  return path;
}

function dependencies(): ExecutionTargetExecutionDependencies {
  return {
    resolveEnvironmentAccess: async () => ({
      apiBase: 'http://127.0.0.1:43141',
      environmentId: 'environment-kontour',
      environmentName: 'Kontour',
      kind: 'current',
      requestOptions: { headers: { Authorization: 'Bearer private' } },
    }),
    getAgent: async () => ({ slug: 'station', available: true }),
    getConnection: vi.fn(),
    getProject: vi.fn(),
    getProviderAdapter: vi.fn(
      () =>
        ({
          provider: 'station-agent',
          metadata: {
            modelLaunch: {
              defaultAtStart: 'engine-selected',
              omissionAtResume: 'engine-selected',
              omissionPerTurn: 'engine-selected',
              overrideAtStart: true,
              overrideAtResume: true,
              overridePerTurn: true,
            },
          },
        }) as any,
    ),
    readInitialConversationContext: async () => undefined,
    readSessionBinding: vi.fn(async () => null),
    startSession: vi.fn(async () => undefined),
    sendTurn: vi.fn(async () => ({ turnId: 'provider-turn-1' })),
    createConversationId: () => 'conversation:test',
  };
}

const makeCreateHome = trackTempDirs();

describe('executeForegroundMessage', () => {
  /**
   * How long to wait for a question about the Agents. It ends as soon as the
   * question comes; one second, the default, is too short where a claim is
   * taken on a slow disk first.
   */
  const SOON = { timeout: 10_000 };
  /** Its Agents are being read again until `done` is called. */
  function whileAgentsAreReadAgain() {
    const deps = dependencies();
    const read = deps.getAgent;
    let reading = true;
    const getAgent = vi.fn<typeof read>(async (...asked) =>
      reading
        ? {
            slug: 'station',
            available: false,
            unavailableReason: CATALOG_REFRESHING_REASON,
          }
        : read(...asked),
    );
    return {
      deps: { ...deps, getAgent },
      getAgent,
      done: () => {
        reading = false;
      },
    };
  }
  const hello = {
    target: {
      environment: { kind: 'current' as const },
      agent: agentId('station'),
    },
    message: 'Hello',
    clientTurnId: 'first-message',
    userId: 'person',
  };

  test.each([
    ['the first message of a new chat', {}],
    ['a follow-up', { conversationId: 'conversation:known' }],
  ])(
    '%s waits while Station reads its Agents again, and goes out once',
    async (_which, message) => {
      const { deps, getAgent, done } = whileAgentsAreReadAgain();
      const sent = executeForegroundMessage({ ...hello, ...message }, deps);
      await vi.waitFor(
        () => expect(getAgent.mock.calls.length).toBeGreaterThan(2),
        SOON,
      );
      expect(deps.readSessionBinding).not.toHaveBeenCalled();
      expect(deps.startSession).not.toHaveBeenCalled();
      done();
      await expect(sent).resolves.toMatchObject({
        providerTurnId: 'provider-turn-1',
      });
      expect(deps.startSession).toHaveBeenCalledTimes(1);
      expect(deps.sendTurn).toHaveBeenCalledTimes(1);
    },
  );

  test('leaving during the first Assistant lookup ends only that start', async () => {
    const deps = dependencies();
    const page = new AbortController();
    let release!: () => void;
    const lookup = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = deps.getAgent;
    const getAgent = vi.fn<typeof read>(async (...args) => {
      await lookup;
      return read(...args);
    });
    const sent = executeForegroundMessage(
      { ...hello, joinWaitSignal: page.signal },
      { ...deps, getAgent },
    );
    try {
      await vi.waitFor(() => expect(getAgent).toHaveBeenCalledOnce(), SOON);
      page.abort(new Error('Page left'));
      await expect(sent).rejects.toThrow('Page left');
      expect(deps.readSessionBinding).not.toHaveBeenCalled();
      expect(deps.startSession).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    } finally {
      release();
    }
    await expect(
      executeForegroundMessage(hello, { ...deps, getAgent }),
    ).resolves.toMatchObject({
      providerTurnId: 'provider-turn-1',
    });
    expect(deps.sendTurn).toHaveBeenCalledOnce();
  });

  test('nothing is sent when its sender goes away during that wait', async () => {
    const { deps, getAgent, done } = whileAgentsAreReadAgain();
    const page = new AbortController();
    const sent = executeForegroundMessage(
      { ...hello, joinWaitSignal: page.signal },
      deps,
    );
    const refused = expect(sent).rejects.toThrow();
    await vi.waitFor(() => expect(getAgent).toHaveBeenCalled(), SOON);
    page.abort();
    done();
    await refused;
    const asked = getAgent.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getAgent).toHaveBeenCalledTimes(asked);
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test.each([
    ['its page was reloaded', true],
    ['its page only lost sight of it', false],
  ])(
    'the same message sent again goes out once: %s',
    async (_why, firstLeaves) => {
      const { deps, getAgent, done } = whileAgentsAreReadAgain();
      const claims = new CreateRequestClaims(makeCreateHome('agents-read-'));
      const page = new AbortController();
      const send = (signal?: AbortSignal) =>
        runForegroundCreateClaim(
          claims,
          { ...hello, ...(signal ? { joinWaitSignal: signal } : {}) },
          sessionReadAuthorityFromRequest('person', undefined, undefined),
          { message: hello.message },
          (input) => executeForegroundMessage(input, deps),
          async () => false,
        );
      const first = send(page.signal).catch((error: unknown) => error);
      await vi.waitFor(() => expect(getAgent).toHaveBeenCalled(), SOON);
      if (firstLeaves) page.abort();
      const second = send();
      await vi.waitFor(
        () => expect(getAgent.mock.calls.length).toBeGreaterThan(2),
        SOON,
      );
      done();
      const sent = await second;
      expect(sent).toMatchObject({ providerTurnId: 'provider-turn-1' });
      if (firstLeaves) expect(await first).toBeInstanceOf(Error);
      else expect(await first).toEqual(sent);
      expect(deps.startSession).toHaveBeenCalledTimes(1);
      expect(deps.sendTurn).toHaveBeenCalledTimes(1);
    },
  );

  test('the wait ends with the reason, before a proxy in between gives up', async () => {
    const { deps } = whileAgentsAreReadAgain();
    const now = Date.now;
    let later = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + later);
    try {
      const sent = executeForegroundMessage(hello, deps);
      const refused = expect(sent).rejects.toMatchObject({
        code: AGENTS_REFRESHING_CODE,
      });
      later = 29_000;
      await refused;
      expect(deps.sendTurn).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  test('resolving the Agent and starting the Session spend the same allowance as the turn', async () => {
    const deps = dependencies();
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const getAgent = deps.getAgent;
    deps.getAgent = async (...args) => {
      now += 16_000;
      return getAgent(...args);
    };
    const waits: number[] = [];
    deps.startSession = async () => {
      waits.push(remainingStartMs());
      now += 7_000;
      return undefined;
    };
    deps.sendTurn = async () => {
      waits.push(Number(startWaitHeaders()[START_REMAINING_HEADER]));
      return { turnId: 'sent' };
    };
    try {
      await expect(
        withStartDeadline(() => executeForegroundMessage(hello, deps), '24000'),
      ).resolves.toMatchObject({ providerTurnId: 'sent' });
      expect(waits).toEqual([8_000, 1_000]);
      expect(remainingStartMs()).toBe(25_000);
    } finally {
      clock.mockRestore();
    }
  });

  test('any other reason is still told at once', async () => {
    const { deps, getAgent } = whileAgentsAreReadAgain();
    getAgent.mockResolvedValue({
      slug: 'station',
      available: false,
      unavailableReason: 'It is turned off.',
    });
    await expect(executeForegroundMessage(hello, deps)).rejects.toThrow(
      'It is turned off.',
    );
    expect(getAgent).toHaveBeenCalledTimes(1);
  });

  test.each([
    {
      name: 'missing local allowlist',
      required: { allowedTools: ['repo_read'] },
      recorded: {},
      accepted: false,
    },
    {
      name: 'retained local allowlist',
      required: { allowedTools: ['repo_read'] },
      recorded: { allowedTools: ['repo_read'] },
      accepted: true,
    },
    {
      name: 'missing blocked tool without an allowlist',
      required: { blockedTools: ['repo_write'] },
      recorded: {},
      accepted: false,
    },
    {
      name: 'retained blocked tool without an allowlist',
      required: { blockedTools: ['repo_write'] },
      recorded: { blockedTools: ['repo_write'] },
      accepted: true,
    },
    {
      name: 'stronger deny-all without an allowlist',
      required: { blockedTools: ['repo_write'] },
      recorded: { blockedTools: ['*'] },
      accepted: true,
    },
    {
      name: 'missing approval denial without an allowlist',
      required: { denyApprovals: true },
      recorded: { denyApprovals: false },
      accepted: false,
    },
    {
      name: 'retained approval denial without an allowlist',
      required: { denyApprovals: true },
      recorded: { denyApprovals: true },
      accepted: true,
    },
  ])(
    'Session reuse preserves $name',
    async ({ required, recorded, accepted }) => {
      const deps = dependencies();
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
        userId: 'owner',
      }));
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'active-child',
        startRequired: false,
      }));
      const lineage = {
        mode: 'isolated-child' as const,
        depth: 1,
        maxDepth: 2,
        parentAgentSlug: agentId('parent'),
        rootAgentSlug: agentId('root'),
      };
      deps.readSessionStartMetadata = vi.fn(() => ({
        delegation: { ...lineage, ...recorded },
      }));
      const sending = executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'Retain the original restrictions',
          userId: 'owner',
          delegation: { ...lineage, ...required },
        },
        deps,
      );
      if (accepted) {
        await sending;
        expect(deps.sendTurn).toHaveBeenCalledTimes(1);
      } else {
        await expect(sending).rejects.toMatchObject({
          code: 'delegation_lineage_unavailable',
        });
        expect(deps.sendTurn).not.toHaveBeenCalled();
      }
      expect(deps.startSession).not.toHaveBeenCalled();
    },
  );

  test('Session reuse retains the requested restrictions across target-resolution awaits', async () => {
    const deps = dependencies();
    const delegation = {
      mode: 'isolated-child' as const,
      depth: 1,
      maxDepth: 2,
      parentAgentSlug: agentId('parent'),
      rootAgentSlug: agentId('root'),
      blockedTools: ['repo_write'],
      denyApprovals: true,
    };
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      userId: 'owner',
    }));
    deps.resolveConversationSession = vi.fn(async () => {
      delegation.blockedTools.length = 0;
      delegation.denyApprovals = false;
      return { sessionId: 'active-child', startRequired: false };
    });
    deps.readSessionStartMetadata = vi.fn(() => ({
      delegation: { ...delegation, blockedTools: [], denyApprovals: false },
    }));
    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'Use the policy captured before the await',
          userId: 'owner',
          delegation,
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: 'delegation_lineage_unavailable' });
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('the credential a first send was shown rides the provider start, and an ordinary start carries none', async () => {
    const deps = dependencies();
    deps.getAgent = async () => ({
      slug: 'station',
      available: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    });
    deps.getConnection = async () => ({
      id: 'claude',
      name: 'claude',
      kind: 'agent',
      type: 'claude',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      config: { provider: 'claude' },
      prerequisites: [],
    });
    const namespace = 'b'.repeat(32);
    deps.readCredentialSelection = vi.fn(async () => ({
      activeProfileRef: null,
      namespace,
    }));
    const target = {
      environment: { kind: 'current' as const },
      agent: agentId('station'),
    };

    await executeForegroundMessage(
      {
        target: {
          ...target,
          expectedCredential: { profileRef: null, namespace },
        },
        message: 'Held until sign-in',
        userId: 'owner',
      },
      deps,
    );
    expect(deps.startSession).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        expectedCredential: { profileRef: null, namespace },
      }),
    );
    // Not a field the engine, a receipt or an event records.
    const [, started] = vi.mocked(deps.startSession).mock.calls.at(-1) ?? [];
    expect(JSON.stringify(started?.metadata)).not.toContain(namespace);

    await executeForegroundMessage(
      { target, message: 'An ordinary start', userId: 'owner' },
      deps,
    );
    expect(
      vi.mocked(deps.startSession).mock.calls.at(-1)?.[1],
    ).not.toHaveProperty('expectedCredential');
  });

  test.each(['claude', 'station-agent'])(
    'inherited constraints refuse %s before any work starts',
    async (provider) => {
      const deps = dependencies();
      deps.getAgent = async () => ({
        slug: 'station',
        available: true,
        execution: { agentConnectionId: engineConnectionId(provider) },
      });
      deps.getConnection = async () => ({
        id: provider,
        name: provider,
        kind: 'agent',
        type: provider,
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        config: { provider },
        prerequisites: [],
      });
      const input = {
        target: {
          environment: { kind: 'current' as const },
          agent: agentId('station'),
        },
        message: 'Remain restricted',
        userId: 'owner',
        delegation: {
          mode: 'isolated-child' as const,
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: agentId('parent'),
          rootAgentSlug: agentId('root'),
          toolAllowlistConstraints: [['github_*']],
        },
      };
      await expect(executeForegroundMessage(input, deps)).rejects.toMatchObject(
        { code: 'delegation_lineage_unavailable' },
      );
      expect(deps.readSessionBinding).not.toHaveBeenCalled();
      expect(deps.startSession).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
      await executeForegroundMessage({ ...input, delegation: undefined }, deps);
      expect(deps.startSession).toHaveBeenCalledTimes(1);
      expect(deps.sendTurn).toHaveBeenCalledTimes(1);
    },
  );

  test.each(
    [
      { blockedTools: ['repo_write'] },
      { denyApprovals: true },
      { allowedTools: ['repo_read'] },
    ].flatMap((policy) => [
      { policy, legacy: false },
      { policy, legacy: true },
    ]),
  )(
    'a durable create key retains policy %j across ledger reopen',
    async ({ policy, legacy }) => {
      const home = makeCreateHome('foreground-policy-identity-');
      const deps = dependencies();
      const request = {
        userId: 'test-user',
        clientTurnId: 'policy-create-key',
        message: 'Keep the original policy',
        target: {
          environment: { kind: 'current' as const },
          agent: agentId('station'),
        },
        delegation: {
          mode: 'isolated-child' as const,
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: agentId('parent'),
          rootAgentSlug: agentId('root'),
          ...policy,
        },
      };
      const intent = { message: request.message, target: request.target };
      const create = (delegation: AgentDelegationContext) =>
        runForegroundCreateClaim(
          new CreateRequestClaims(home),
          { ...request, delegation },
          sessionReadAuthorityFromRequest('test-user', undefined, undefined),
          intent,
          (input) => executeForegroundMessage(input, deps),
          async () => true,
        );
      if (legacy) {
        // Before policy identity was retained, this is the durable intent written
        // by the foreground create caller. Never turn its mismatch into a resend.
        await new CreateRequestClaims(home).run(
          {
            kind: 'foreground',
            principal: undefined,
            authority: sessionReadAuthorityFromRequest(
              'test-user',
              undefined,
              undefined,
            ),
            requestKey: request.clientTurnId,
            intent,
            hasSessionStartRecord: async () => true,
          },
          (conversationId) =>
            executeForegroundMessage({ ...request, conversationId }, deps),
        );
        await expect(create(request.delegation)).rejects.toMatchObject({
          code: 'create_request_conflict',
        });
      } else {
        const first = await create(request.delegation);
        expect(await create(request.delegation)).toEqual(first);
      }
      const weaker = {
        ...request.delegation,
        blockedTools: undefined,
        denyApprovals: undefined,
        allowedTools: undefined,
      };
      if (!legacy)
        await expect(create(weaker)).rejects.toMatchObject({
          code: 'create_request_conflict',
        });
      expect(deps.startSession).toHaveBeenCalledTimes(1);
      expect(deps.sendTurn).toHaveBeenCalledTimes(1);
    },
  );

  test('durably marks a claimed foreground create before the real session-start port', async () => {
    const home = makeCreateHome('foreground-create-mark-');
    const deps = dependencies();
    deps.startSession = vi.fn(async (_access, start) => {
      const rows = JSON.parse(
        readFileSync(join(home, 'create-request-claims.json'), 'utf8'),
      ).claims;
      expect(Object.values(rows)).toEqual([
        expect.objectContaining({
          sessionId: start.threadId,
          starting: true,
        }),
      ]);
      return undefined;
    });
    const receipt = await new CreateRequestClaims(home).run(
      {
        kind: 'foreground',
        principal: undefined,
        authority: sessionReadAuthorityFromRequest(
          'test-user',
          undefined,
          undefined,
        ),
        requestKey: 'first-key',
        intent: { message: 'first' },
        hasSessionStartRecord: () => false,
      },
      (conversationId) =>
        executeForegroundMessage(
          {
            userId: 'test-user',
            conversationId,
            clientTurnId: 'first-key',
            message: 'first',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
            },
          },
          deps,
        ),
    );
    expect(receipt).toMatchObject({ providerTurnId: 'provider-turn-1' });
    expect(deps.startSession).toHaveBeenCalledTimes(1);
  });

  test.each(['station-memory', 'seed'] as const)(
    'context carriage follows the declared %s ownership instead of the provider name',
    async (history) => {
      const deps = dependencies();
      const adapter = deps.getProviderAdapter('station-agent')!;
      deps.getProviderAdapter = () => ({
        ...adapter,
        metadata: {
          ...adapter.metadata,
          durability: {
            ...STATION_ENGINE_DURABILITY,
            contextCarriage: {
              ...STATION_ENGINE_DURABILITY.contextCarriage,
              history,
            },
          },
        },
      });
      deps.nativeMemoryOwnsTranscript = true;
      deps.readSessionBinding = async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
        userId: 'test-user',
      });
      deps.resolveConversationSession = async () => ({
        sessionId: 'conversation:test',
        startRequired: false,
        transcriptSeed: 'authorized prior transcript',
      });
      await executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'continue',
        },
        deps,
      );
      expect(vi.mocked(deps.sendTurn).mock.calls[0][1].ambientContext).toBe(
        history === 'station-memory'
          ? undefined
          : 'authorized prior transcript',
      );
    },
  );

  test('carries a prompt origin to the authorized local turn and refuses a remote target', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      userId: 'test-user',
    }));
    const input = {
      userId: 'test-user',
      target: {
        environment: { kind: 'current' as const },
        agent: agentId('station'),
      },
      conversationId: 'conversation:test',
      message: 'MCP prompt',
      mcpPromptOrigin: { serverId: 'mail', name: 'summarize', untrusted: true },
    };
    await executeForegroundMessage(input, deps);
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ mcpPromptOrigin: input.mcpPromptOrigin }),
    );
    deps.resolveEnvironmentAccess = async () =>
      ({
        apiBase: 'https://remote.example',
        environmentId: 'remote',
        environmentName: 'Remote',
        kind: 'remote',
        requestOptions: {},
      }) as any;
    await expect(executeForegroundMessage(input, deps)).rejects.toThrow(
      /cannot be safely carried to another Station/,
    );
  });
  // #4162: `resolution` names the Agent's binding at send time. Only a send
  // that started its Session may let a client read it as that Session's
  // engine; a turn sent to a running Session (possibly on an older engine)
  // must not claim it.
  describe('sessionStarted', () => {
    const send = (deps: ReturnType<typeof dependencies>) =>
      executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'hello',
        },
        deps,
      );
    const bound = (deps: ReturnType<typeof dependencies>) => {
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
      }));
      return deps;
    };

    test('marks a new conversation as started', async () => {
      const handle = await send(dependencies());
      expect(handle.sessionStarted).toBe(true);
    });

    test('marks a successor Session as started', async () => {
      const deps = bound(dependencies());
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:test:successor',
        startRequired: true,
      }));
      const handle = await send(deps);
      expect(handle.sessionId).toBe('conversation:test:successor');
      expect(handle.sessionStarted).toBe(true);
    });

    test('leaves a turn sent to a running Session unmarked', async () => {
      const deps = bound(dependencies());
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:test',
        startRequired: false,
      }));
      const handle = await send(deps);
      expect(handle.sessionId).toBe('conversation:test');
      expect(handle).not.toHaveProperty('sessionStarted');
    });
  });

  test('keyed foreground owns raw intent before target authorization awaits', async () => {
    const deps = dependencies();
    deps.getAgent = async () => ({
      slug: 'station',
      available: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    });
    deps.getConnection = async () => ({
      id: 'claude',
      name: 'Claude',
      kind: 'agent',
      type: 'claude',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      config: { provider: 'claude' },
      prerequisites: [],
    });
    const original = {
      target: {
        environment: { kind: 'current' as const },
        agent: agentId('station'),
        model: { override: 'model-a', options: { effort: 'low' } },
      },
      skillExperience: {
        identity: {
          pluginId: 'visual-skill-experience',
          pluginVersion: '1.0.0',
          experienceId: 'inspect',
          incarnation: 'install-a',
          materialization: 'materialization-a',
          contentDigest: `sha256:${'a'.repeat(64)}`,
          definitionDigest: 'b'.repeat(64),
        },
        inputs: { prompt: 'skill A' },
        attachmentInputs: { source: [0] },
      },
      message: ' A ',
      ambientContext: 'context A',
      userId: 'owner',
      clientTurnId: 'K',
      attachments: [
        {
          kind: 'file' as const,
          name: 'note.txt',
          mimeType: 'text/plain' as const,
          size: 1,
          dataUrl: 'data:text/plain;base64,QQ==',
        },
      ],
    };
    const retry = structuredClone(original);
    let entered!: () => void;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resolveAccess = deps.resolveEnvironmentAccess;
    deps.resolveEnvironmentAccess = async (...args) => {
      entered();
      await held;
      return resolveAccess(...args);
    };
    const pending = executeForegroundMessage(original, deps);
    await reached;
    original.target.model.override = 'model-b';
    original.target.model.options.effort = 'high';
    original.skillExperience.inputs.prompt = 'skill B';
    original.skillExperience.attachmentInputs.source[0] = 1;
    original.message = 'B';
    original.ambientContext = 'context B';
    original.attachments[0].dataUrl = 'data:text/plain;base64,Qg==';
    release();
    await pending;
    expect(deps.sendTurn).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        input: 'A',
        modelId: 'model-a',
        modelOptions: { effort: 'low' },
        ambientContext: 'context A',
        attachments: retry.attachments,
      }),
      expect.anything(),
    );
    const firstDigest = vi.mocked(deps.sendTurn).mock.calls[0][2]
      ?.submissionDigest;
    await executeForegroundMessage(retry, deps);
    expect(vi.mocked(deps.sendTurn).mock.calls[1][2]?.submissionDigest).toBe(
      firstDigest,
    );
    expect(original.message).toBe('B');
  });

  test('a request-bound sharing decision permits a paired continuation and rejects an unrelated caller', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      userId: 'phone-owner',
    }));
    deps.canContinueConversation = vi.fn(
      (_access, id, userId) =>
        id === 'conversation:shared' && userId === 'desktop-reader',
    );
    await executeForegroundMessage(
      {
        target: { environment: { kind: 'current' }, agent: agentId('station') },
        conversationId: 'conversation:shared',
        message: 'Continue from my other device',
        userId: 'desktop-reader',
      },
      deps,
    );
    expect(deps.sendTurn).toHaveBeenCalledOnce();
    expect(deps.canContinueConversation).toHaveBeenCalledOnce();
    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:shared',
          message: 'Unrelated device',
          userId: 'stranger',
        },
        deps,
      ),
    ).rejects.toThrow('belongs to a different Environment');
    expect(deps.sendTurn).toHaveBeenCalledOnce();
  });
  test('handoff retry after an accepted boundary start sends once without starting another successor', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));
    deps.prepareConversationHandoff = vi.fn(async () => ({
      outcome: 'existing' as const,
      marker: {
        predecessorSessionId: 'conversation:test',
        sessionId: 'conversation:test:handoff-child',
        targetAgentId: 'station',
        targetEnvironmentId: 'environment-kontour',
      },
      carried: [],
      reset: [],
      transcriptSeed: 'authorized transcript seed',
      contextBoundary: {
        boundaryId: 'handoff-boundary',
        conversationId: 'conversation:test',
        predecessorSessionId: 'conversation:test',
        successorSessionId: 'conversation:test:handoff-child',
        policy: 'continue-from-history' as const,
        status: 'consumed' as const,
        actorId: 'user-a',
        createdAt: '2026-08-25T00:00:00.000Z',
        priorTranscriptInjected: true,
        omitted: [],
        preserved: [],
        retryable: false,
      },
    }));
    deps.readConversationHandoffEffect = vi.fn(async () => null);

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'continue exactly once',
          handoffIntent: createConversationHandoffIntent('handoff-key'),
        },
        deps,
      ),
    ).resolves.toMatchObject({
      sessionId: 'conversation:test:handoff-child',
      providerTurnId: 'provider-turn-1',
      handoff: { outcome: 'existing' },
    });
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:test:handoff-child',
        ambientContext: 'authorized transcript seed',
      }),
      expect.anything(),
    );
  });

  test('consumes an empty boundary from its accepted cold-start receipt before the separate turn', async () => {
    const deps = dependencies();
    const order: string[] = [];
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:test:empty-child',
      startRequired: true,
      contextBoundary: {
        boundaryId: 'boundary-empty',
        conversationId: 'conversation:test',
        predecessorSessionId: 'conversation:test',
        successorSessionId: 'conversation:test:empty-child',
        policy: 'empty-next-cold-start' as const,
        status: 'reserved' as const,
        actorId: 'user-a',
        createdAt: '2026-08-25T00:00:00.000Z',
        priorTranscriptInjected: false,
        omitted: [],
        preserved: [],
        retryable: true,
      },
    }));
    deps.claimConversationContextBoundaryColdStart = vi.fn(
      (_access, _boundaryId, commandId) => order.push(`claim:${commandId}`),
    );
    deps.startSession = vi.fn(async (_access, input) => {
      const contextBoundary = input.metadata?.contextBoundary;
      if (
        !contextBoundary ||
        typeof contextBoundary !== 'object' ||
        typeof (contextBoundary as { startCommandId?: unknown })
          .startCommandId !== 'string'
      ) {
        throw new Error('missing test start command');
      }
      const commandId = (contextBoundary as { startCommandId: string })
        .startCommandId;
      order.push(`start:${commandId}`);
      return { commandId, sessionId: input.threadId };
    });
    deps.consumeConversationContextBoundary = vi.fn(
      (_access, _boundaryId, commandId) => order.push(`consume:${commandId}`),
    );
    deps.sendTurn = vi.fn(async () => {
      order.push('turn');
      throw new Error('turn rejected after start');
    });

    await expect(
      executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'new empty context',
        },
        deps,
      ),
    ).rejects.toThrow('turn rejected after start');

    expect(order).toHaveLength(4);
    expect(order[0]?.replace('claim:', '')).toBe(
      order[1]?.replace('start:', ''),
    );
    expect(order[1]?.replace('start:', '')).toBe(
      order[2]?.replace('consume:', ''),
    );
    expect(order[3]).toBe('turn');
  });

  describe('retiring a never-used predecessor after a model change', () => {
    function restartDependencies() {
      const deps = dependencies();
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
      }));
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:test:successor',
        startRequired: true,
        retirePredecessorSessionId: 'conversation:test',
      }));
      return deps;
    }
    const send = (deps: ReturnType<typeof dependencies>) =>
      executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'hello',
        },
        deps,
      );

    test('records a coordinator tools restart on the successor start', async () => {
      const deps = restartDependencies();
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:test:successor',
        startRequired: true,
        coordinatorToolsRestart: true,
      }));
      await send(deps);
      expect(deps.startSession).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          threadId: 'conversation:test:successor',
          metadata: expect.objectContaining({ coordinatorToolsRestart: true }),
        }),
      );
    });

    test('stops the predecessor only after the successor has started', async () => {
      const deps = restartDependencies();
      const order: string[] = [];
      deps.startSession = vi.fn(async (_access, input) => {
        order.push(`start:${input.threadId}`);
        return undefined as never;
      });
      deps.retireSession = vi.fn(async (_access, sessionId) => {
        order.push(`retire:${sessionId}`);
      });
      await send(deps);
      await vi.waitFor(() =>
        expect(order).toEqual([
          'start:conversation:test:successor',
          'retire:conversation:test',
        ]),
      );
    });

    test('a stop that never settles does not delay the send', async () => {
      const deps = restartDependencies();
      deps.retireSession = vi.fn(() => new Promise<void>(() => {}));
      await send(deps);
      expect(deps.retireSession).toHaveBeenCalledOnce();
      expect(deps.sendTurn).toHaveBeenCalledOnce();
    });

    test('a failed successor start stops nothing', async () => {
      const deps = restartDependencies();
      deps.startSession = vi.fn(async () => {
        throw new Error('engine would not start');
      });
      deps.retireSession = vi.fn(async () => undefined);
      await expect(send(deps)).rejects.toThrow('engine would not start');
      expect(deps.retireSession).not.toHaveBeenCalled();
    });

    test('a failed stop does not fail the send', async () => {
      const deps = restartDependencies();
      deps.retireSession = vi.fn(async () => {
        throw new Error('stop timed out');
      });
      deps.warn = vi.fn();
      await send(deps);
      expect(deps.sendTurn).toHaveBeenCalledOnce();
      await vi.waitFor(() =>
        expect(deps.warn).toHaveBeenCalledWith(
          expect.stringContaining('stop timed out'),
          expect.anything(),
        ),
      );
      expect(deps.retireSession).toHaveBeenCalledOnce();
    });

    test('a continuation that names no predecessor stops nothing', async () => {
      const deps = restartDependencies();
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:test:successor',
        startRequired: true,
      }));
      deps.retireSession = vi.fn(async () => undefined);
      await send(deps);
      expect(deps.retireSession).not.toHaveBeenCalled();
    });
  });

  test('fences a claimed boundary when accepted-start settlement is indeterminate', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:test:fenced-child',
      startRequired: true,
      contextBoundary: {
        boundaryId: 'boundary-fenced',
        conversationId: 'conversation:test',
        predecessorSessionId: 'conversation:test',
        successorSessionId: 'conversation:test:fenced-child',
        policy: 'empty-next-cold-start' as const,
        status: 'reserved' as const,
        actorId: 'user-a',
        createdAt: '2026-08-25T00:00:00.000Z',
        priorTranscriptInjected: false,
        omitted: [],
        preserved: [],
        retryable: true,
      },
    }));
    deps.startSession = vi.fn(async (_access, input) => {
      const contextBoundary = input.metadata?.contextBoundary;
      if (
        !contextBoundary ||
        typeof contextBoundary !== 'object' ||
        typeof (contextBoundary as { startCommandId?: unknown })
          .startCommandId !== 'string'
      ) {
        throw new Error('missing test start command');
      }
      return {
        commandId: (contextBoundary as { startCommandId: string })
          .startCommandId,
        sessionId: input.threadId,
      };
    });
    deps.consumeConversationContextBoundary = vi.fn(() => {
      throw new Error('store write result unavailable');
    });
    const release = vi.fn();
    deps.releaseConversationContextBoundaryFailedClaim = release;

    await expect(
      executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          conversationId: 'conversation:test',
          message: 'do not release a possible consume',
        },
        deps,
      ),
    ).rejects.toBeInstanceOf(ForegroundMessageIndeterminateError);
    expect(release).toHaveBeenCalledWith(
      expect.anything(),
      'boundary-fenced',
      true,
    );
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test.each(['explicit saved', 'project-default saved'])(
    '%s target refuses staged bytes before hydrate or send',
    async () => {
      const deps = dependencies();
      deps.resolveEnvironmentAccess = vi.fn(async () => ({
        apiBase: 'http://remote.example.test',
        environmentId: 'environment-remote',
        environmentName: 'Remote',
        kind: 'peer' as const,
      }));
      const resolveAttachments = vi.fn(() => []);

      await expect(
        executeForegroundMessage(
          {
            // The route normalizes both an explicit selection and a project's
            // saved default to this same resolved saved Environment shape.
            target: {
              environment: {
                kind: 'saved',
                id: environmentId('environment-remote'),
              },
              agent: agentId('station'),
            },
            message: 'never cross hosts',
            resolveAttachments,
          },
          deps,
        ),
      ).rejects.toThrow('cannot be sent to another Station');
      expect(resolveAttachments).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    },
  );

  test('#3568: a key some Session already started is answered from it, and its staged attachments are bound to that turn', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));
    deps.inspectConversationTurnKey = vi.fn(() => ({
      outcome: 'started' as const,
      sessionId: 'conversation:test:child-1',
      turnId: 'provider-turn-earlier',
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:test:child-2',
      startRequired: true,
    }));
    const resolveAttachments = vi.fn(() => []);

    const handle = await executeForegroundMessage(
      {
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        conversationId: 'conversation:test',
        clientTurnId: 'client-turn-9',
        message: 'with a file',
        resolveAttachments,
      },
      deps,
    );

    expect(handle).toMatchObject({
      sessionId: 'conversation:test:child-1',
      providerTurnId: 'provider-turn-earlier',
    });
    // The route accepts the staged references under the binding this sets.
    expect(resolveAttachments).toHaveBeenCalledWith({
      threadId: 'conversation:test:child-1',
      clientTurnId: 'client-turn-9',
    });
    expect(deps.resolveConversationSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('hydrates staged bytes only after continuation resolves its actual child session', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:test:child-2',
      startRequired: false,
    }));
    const resolveAttachments = vi.fn(() => []);

    await executeForegroundMessage(
      {
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        conversationId: 'conversation:test',
        clientTurnId: 'client-turn-9',
        message: 'inspect this',
        expectedInputRequest: {
          threadId: 'conversation:test:child-2',
          requestId: 'input-a',
          requestEventId: 'opened-a',
        },
        resolveAttachments,
      },
      deps,
    );

    expect(resolveAttachments).toHaveBeenCalledWith({
      threadId: 'conversation:test:child-2',
      clientTurnId: 'client-turn-9',
    });
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:test:child-2',
        expectedInputRequest: {
          threadId: 'conversation:test:child-2',
          requestId: 'input-a',
          requestEventId: 'opened-a',
        },
      }),
      expect.anything(),
    );
  });

  test('a private first send cannot fall back to a normal turn if the mode cannot be recorded', async () => {
    const deps = dependencies();
    const initializeChatMemory = vi.fn(() => {
      throw new Error('Settings unavailable');
    });
    await expect(
      executeForegroundMessage(
        {
          message: 'go',
          userId: 'owner',
          personAuthored: true,
          personChatStart: true,
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          initialChatMemoryMode: 'temporary',
          initializeChatMemory,
        },
        deps,
      ),
    ).rejects.toThrow('Settings unavailable');
    expect(initializeChatMemory).toHaveBeenCalledWith('conversation:test');
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test("#3290: a carried approval pick names the engine connection, which decides an ACP thread's approval control", async () => {
    const deps = dependencies();
    deps.getAgent = vi.fn(async (_access, id) => ({
      slug: id,
      available: true,
      execution: { agentConnectionId: engineConnectionId('my-opencode') },
    }));
    deps.getConnection = vi.fn(async () => ({
      id: 'my-opencode',
      name: 'OpenCode',
      kind: 'agent' as const,
      type: 'acp',
      enabled: true,
      status: 'ready' as const,
      capabilities: ['agent-runtime' as const, 'acp' as const],
      config: {},
      prerequisites: [],
    }));
    const recordApprovalMode = vi.fn(() => undefined);
    await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('builder'),
        },
        message: 'Go',
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: null,
      },
      { ...deps, recordApprovalMode },
    );
    expect(recordApprovalMode).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        provider: 'acp',
        connectionId: 'my-opencode',
        approvalMode: 'ask',
      }),
    );
  });

  test('binds the handoff digest to resolved option values, not their key order', async () => {
    const deps = dependencies();
    deps.getAgent = vi.fn(async (_access, id) => ({
      slug: id,
      available: true,
      execution: { agentConnectionId: engineConnectionId('codex') },
    }));
    deps.getConnection = vi.fn(async () => ({
      id: 'codex',
      name: 'codex',
      kind: 'agent' as const,
      type: 'codex',
      enabled: true,
      status: 'ready' as const,
      capabilities: ['agent-runtime' as const],
      config: { provider: 'codex' },
      prerequisites: [],
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'agent-a',
    }));
    deps.prepareConversationHandoff = vi.fn(async (_access, _input) => ({
      marker: {
        predecessorSessionId: 'conversation:test',
        sessionId: 'conversation:test:session:b',
        targetAgentId: 'agent-b',
        targetEnvironmentId: 'environment-kontour',
      },
      transcriptSeed: 'prior transcript',
      outcome: 'created' as const,
      carried: ['authorizedTranscript'],
      reset: ['providerNativeCursor'],
    }));
    const handoffWith = (options: Record<string, unknown>) =>
      executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' as const },
            agent: agentId('agent-b'),
            model: { options },
          },
          conversationId: 'conversation:test',
          message: 'Continue with B',
          handoffIntent: createConversationHandoffIntent('handoff-1'),
        },
        deps,
      );

    await handoffWith({ effort: 'high', fastMode: true });
    await handoffWith({ fastMode: true, effort: 'high' });
    await handoffWith({ effort: 'low', fastMode: true });

    const [first, reordered, changed] = vi
      .mocked(deps.prepareConversationHandoff!)
      .mock.calls.map(([, input]) => input.messageDigest);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(reordered).toBe(first);
    expect(changed).not.toBe(first);
  });
  test('a staged handoff with an indeterminate earlier effect cannot repeat the provider start', async () => {
    const deps = dependencies();
    deps.getAgent = vi.fn(async (_access, id) => ({
      slug: id,
      available: true,
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'agent-a',
    }));
    const sessionId = 'conversation:test:session:b';
    deps.prepareConversationHandoff = vi.fn(async () => ({
      marker: {
        predecessorSessionId: 'conversation:test',
        sessionId,
        targetAgentId: 'agent-b',
        targetEnvironmentId: 'environment-kontour',
      },
      outcome: 'existing' as const,
      carried: ['authorizedTranscript'],
      reset: ['providerNativeCursor'],
    }));
    deps.readConversationHandoffEffect = vi.fn(async () => ({
      marker: { sessionId },
      status: 'indeterminate' as const,
    }));
    await expect(
      executeForegroundMessage(
        {
          userId: 'test-user',
          conversationId: 'conversation:test',
          message: 'First turn',
          target: {
            environment: { kind: 'current' },
            agent: agentId('agent-b'),
            expectedEngine: { kind: 'station' },
          },
          handoffIntent: createConversationHandoffIntent('handoff-key', {
            expectedCurrentSessionId: 'conversation:test',
            contextPolicy: 'continue-from-history',
          }),
        },
        deps,
      ),
    ).rejects.toMatchObject({ outcome: 'indeterminate' });
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('retries an accepted handoff with one stable provider-turn claim', async () => {
    const deps = dependencies();
    deps.getAgent = vi.fn(async (_access, id) => ({
      slug: id,
      available: true,
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'agent-a',
    }));
    deps.prepareConversationHandoff = vi.fn(async (_access, _input) => ({
      marker: {
        predecessorSessionId: 'conversation:test',
        sessionId: 'conversation:test:session:b',
        targetAgentId: 'agent-b',
        targetEnvironmentId: 'environment-kontour',
      },
      transcriptSeed: 'prior transcript',
      outcome: 'created' as const,
      carried: ['authorizedTranscript'],
      reset: ['providerNativeCursor'],
    }));
    const effects = new Map<string, string>();
    deps.sendTurn = vi.fn(async (_access, input) => {
      const key = input.clientTurnId!;
      if (!effects.has(key)) effects.set(key, 'provider-turn-b');
      return { turnId: effects.get(key)! };
    });
    const request = {
      userId: 'test-user',
      target: {
        environment: { kind: 'current' as const },
        agent: agentId('agent-b'),
      },
      conversationId: 'conversation:test',
      message: 'Continue with B',
      handoffIntent: createConversationHandoffIntent('handoff-1'),
    };
    const first = await executeForegroundMessage(request, deps);
    const replay = await executeForegroundMessage(request, deps);
    expect(replay.providerTurnId).toBe(first.providerTurnId);
    expect(effects).toHaveLength(1);
    expect(vi.mocked(deps.sendTurn).mock.calls[0]![1].clientTurnId).toBe(
      vi.mocked(deps.sendTurn).mock.calls[1]![1].clientTurnId,
    );
    expect(deps.prepareConversationHandoff).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ messageDigest: expect.any(String) }),
    );
  });
  test('treats a local provider response without terminal identity as indeterminate', async () => {
    const deps = dependencies();
    deps.sendTurn = vi.fn(async () => ({ turnId: '' }));

    await expect(
      executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: { kind: 'directory', cwd: '/repo' },
          },
          message: 'Do not accept without terminal evidence',
        },
        deps,
      ),
    ).rejects.toBeInstanceOf(ForegroundMessageTurnIdentityUnavailableError);
  });

  test('dispatches through the resolved Environment and returns only public Agent identity', async () => {
    const deps = dependencies();
    const clientOrigin = {
      version: 1 as const,
      actor: { kind: 'device' as const, deviceId: 'device-terra' },
      reported: {
        version: 1 as const,
        surface: 'web' as const,
        build: '2026.8.23',
      },
    };
    const result = await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        message: 'Inspect the checkout',
        ambientContext: '[Timezone: America/Denver]',
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 3,
            dataUrl: 'data:image/png;base64,YWJj',
          },
        ],
        clientTurnId: 'client-turn-1',
        clientOrigin,
      },
      deps,
    );

    expect(deps.startSession).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'environment-kontour' }),
      expect.objectContaining({
        threadId: 'conversation:test',
        provider: 'station-agent',
        // #765 A1: a durable conversation's Session keeps its native engine
        // transcript, so continuation children can genuinely `--resume` it.
        // Only `ephemeral` turns opt out (asserted separately below).
        persistSession: true,
        metadata: expect.objectContaining({
          agentId: 'station',
          agentSlug: 'station',
          targetKind: 'agent',
          targetId: 'station',
          environmentId: 'environment-kontour',
        }),
      }),
      { pendingStartClientTurnId: 'client-turn-1' },
    );
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:test',
        input: 'Inspect the checkout',
        ambientContext: '[Timezone: America/Denver]',
        attachments: [expect.objectContaining({ name: 'screen.png' })],
        clientTurnId: 'client-turn-1',
      }),
      expect.objectContaining({ clientOrigin }),
    );
    expect(result).toMatchObject({
      conversationId: 'conversation:test',
      sessionId: 'conversation:test',
      providerTurnId: 'provider-turn-1',
      target: { kind: 'agent', id: 'station' },
      resolution: {
        environmentId: 'environment-kontour',
        agentId: 'station',
      },
    });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(JSON.stringify(result)).not.toContain('apiBase');
  });

  // #765 A1: the deliberate opt-OUT half of the persistence contract — a
  // machine-triggered ephemeral turn must still start its session with
  // `persistSession: false`, never inherit the durable-conversation default.
  test('an ephemeral turn keeps its no-transcript posture (persistSession: false)', async () => {
    const deps = dependencies();
    await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        message: 'machine-triggered probe',
        ephemeral: true,
      },
      deps,
    );
    expect(deps.startSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ persistSession: false }),
    );
  });

  // A server-side starter (a scheduled automation's dedicated chat) names the
  // conversation it creates. The title rides the start-title metadata the
  // history projections already read; it is not a delegation.
  test('a start title is stamped on the start as its start-title metadata, and is not a delegation', async () => {
    const deps = dependencies();
    await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        message: '[Station] This is a run of the automation "Weekly digest".',
        startTitle: 'Weekly digest',
      },
      deps,
    );
    const start = vi.mocked(deps.startSession).mock.calls[0]?.[1];
    expect(start?.metadata).toMatchObject({ delegationTitle: 'Weekly digest' });
    expect(start?.metadata).not.toHaveProperty('delegation');

    const untitled = dependencies();
    await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        message: 'An ordinary chat',
      },
      untitled,
    );
    expect(
      vi.mocked(untitled.startSession).mock.calls[0]?.[1]?.metadata,
    ).not.toHaveProperty('delegationTitle');
  });

  test('continues an existing conversation without starting a second session', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));

    await executeForegroundMessage(
      {
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
        },
        message: 'Continue',
        conversationId: 'conversation:existing',
      },
      deps,
    );

    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ threadId: 'conversation:existing' }),
      undefined,
    );
  });

  test.each([
    {
      name: 'Agent',
      binding: { environmentId: 'environment-kontour', agentId: 'other-agent' },
      input: {},
      error: 'different Environment, Agent, or Station user',
    },
    {
      name: 'Environment',
      binding: { environmentId: 'another-environment', agentId: 'station' },
      input: {},
      error: 'different Environment, Agent, or Station user',
    },
    {
      name: 'user',
      binding: {
        environmentId: 'environment-kontour',
        agentId: 'station',
        userId: 'owner-a',
      },
      input: { userId: 'owner-b' },
      error: 'different Environment, Agent, or Station user',
    },
    {
      name: 'workspace',
      binding: {
        environmentId: 'environment-kontour',
        agentId: 'station',
        cwd: '/durable/workspace',
      },
      input: {},
      error: 'different workspace directory',
    },
  ])(
    'refuses a mismatched $name before reserving a child Session',
    async ({ binding, input, error }) => {
      const deps = dependencies();
      const resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:existing:session:1',
        startRequired: true,
      }));
      deps.readSessionBinding = vi.fn(async () => binding);
      deps.resolveConversationSession = resolveConversationSession;

      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              ...(binding.cwd
                ? {
                    workspace: {
                      kind: 'directory' as const,
                      cwd: '/other/workspace',
                    },
                  }
                : {}),
            },
            message: 'Must not mutate lineage',
            conversationId: 'conversation:existing',
            ...input,
          },
          deps,
        ),
      ).rejects.toThrow(error);
      expect(resolveConversationSession).not.toHaveBeenCalled();
      expect(deps.startSession).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    },
  );

  test('starts a reserved child from the durable directory binding, never the current route', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      cwd: '/durable/original-workspace',
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:existing:session:1',
      startRequired: true,
    }));

    const result = await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
          // The resumed route deliberately supplies no workspace. The child
          // must still use the persisted directory rather than defaulting an
          // engine process to its current/home directory.
        },
        message: 'Second question',
        conversationId: 'conversation:existing',
      },
      deps,
    );

    expect(deps.startSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:existing:session:1',
        cwd: '/durable/original-workspace',
        metadata: expect.objectContaining({
          conversationId: 'conversation:existing',
        }),
      }),
    );
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:existing:session:1',
      }),
      undefined,
    );
    expect(result).toMatchObject({
      conversationId: 'conversation:existing',
      sessionId: 'conversation:existing:session:1',
      resolution: {
        workspace: { kind: 'directory', cwd: '/durable/original-workspace' },
      },
    });
  });

  test.each(
    [undefined, 'native-cursor'].flatMap((resumeCursor) =>
      [undefined, 'explicit-new-model'].map((override) => ({
        resumeCursor,
        override,
      })),
    ),
  )(
    'continuation preserves the observed model unless overridden (%j)',
    async ({ resumeCursor, override }) => {
      const deps = dependencies();
      deps.getAgent = async () => ({
        slug: 'station',
        available: true,
        execution: { modelId: 'agent-default-sonnet' },
      });
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
      }));
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:cursor:child',
        startRequired: true,
        ...(resumeCursor
          ? { resumeCursor }
          : { transcriptSeed: 'Earlier context' }),
        resumeModel: 'observed-opus',
      }));
      await executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            ...(override ? { model: { override } } : {}),
          },
          conversationId: 'conversation:cursor',
          message: 'Continue',
        },
        deps,
      );
      expect(deps.startSession).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          modelId: override ?? 'observed-opus',
          ...(resumeCursor ? { resumeCursor } : {}),
        }),
      );
    },
  );

  // A fresh or successor session records `userId` as its owner; without one
  // it would be readable by no caller, so the start is refused outright,
  // before any engine start.
  test.each([
    ['a fresh', false],
    ['a successor', true],
  ] as const)(
    '%s start with no userId is refused and starts no session',
    async (_label, successor) => {
      const deps = dependencies();
      const recordApprovalMode = vi.fn(() => undefined);
      if (successor) {
        deps.readSessionBinding = vi.fn(async () => ({
          environmentId: 'environment-kontour',
          agentId: 'station',
        }));
        deps.resolveConversationSession = vi.fn(async () => ({
          sessionId: 'conversation:ownerless:session:1',
          startRequired: true,
          resumeCursor: { nativeSession: 'carry' },
        }));
      }
      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
            },
            message: 'Nobody owns this',
            // A carried approval pick: its receipt must not be written for
            // a start that is refused.
            setApprovalMode: 'ask',
            setApprovalModeBasedOn: null,
            ...(successor ? { conversationId: 'conversation:ownerless' } : {}),
          },
          { ...deps, recordApprovalMode },
        ),
      ).rejects.toThrow('A session start requires the principal it belongs to');
      expect(recordApprovalMode).not.toHaveBeenCalled();
      expect(deps.startSession).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    },
  );

  test.each([undefined, 'require-match'] as const)(
    'uses a server-owned predecessor cursor with declared identity enforcement %s',
    async (resumeIdentity) => {
      const deps = dependencies();
      const adapter = deps.getProviderAdapter('station')!;
      adapter.metadata.continuity = {
        resume: 'same-session',
        fork: 'none',
        rewind: 'none',
        ...(resumeIdentity ? { resumeIdentity } : {}),
      };
      deps.getProviderAdapter = () => adapter;
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
      }));
      deps.resolveConversationSession = vi.fn(async () => ({
        sessionId: 'conversation:cursor:session:1',
        startRequired: true,
        resumeCursor: { nativeSession: 'carry-turn-one' },
      }));

      await executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          message: 'What was the token?',
          conversationId: 'conversation:cursor',
        },
        deps,
      );

      expect(deps.startSession).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          threadId: 'conversation:cursor:session:1',
          resumeCursor: { nativeSession: 'carry-turn-one' },
        }),
      );
      expect(vi.mocked(deps.sendTurn).mock.calls[0]?.[1]).not.toHaveProperty(
        'ambientContext',
      );
      expect(
        vi.mocked(deps.startSession).mock.calls[0]?.[1]
          .requireNativeResumeIdentity,
      ).toBe(resumeIdentity ? true : undefined);
    },
  );

  test('seeds the next child turn deterministically when no native cursor exists', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:seed:session:1',
      startRequired: true,
      transcriptSeed:
        'Prior conversation transcript (context only): the answer token is amber-42.',
    }));

    await executeForegroundMessage(
      {
        userId: 'test-user',
        target: { environment: { kind: 'current' }, agent: agentId('station') },
        message: 'Repeat the token from the first answer.',
        conversationId: 'conversation:seed',
      },
      deps,
    );

    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:seed:session:1',
        ambientContext: expect.stringContaining('amber-42'),
      }),
      undefined,
    );
  });

  test('a Project-only reply reuses the owned worktree for a child even with a shared default', async () => {
    const repoPath = createRepo();
    const deps = dependencies();
    const service = new WorktreeProvisioningService();
    const worktree = await service.provision({
      repoPath,
      threadId: 'conversation:existing',
      providerKind: 'station-agent',
      isolation: { mode: 'worktree' },
    });
    if (!worktree) throw new Error('The test worktree was not provisioned.');
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'shared' as const,
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      projectSlug: 'original-project',
      cwd: worktree.path,
      workspaceIsolation: { mode: 'worktree' as const },
      worktree,
    }));
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:existing:session:1',
      startRequired: true,
    }));
    deps.provisionWorktree = vi.fn(async () => {
      throw new Error('must not provision a second worktree');
    });

    try {
      await executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: {
              kind: 'project',
              projectSlug: 'original-project',
            },
          },
          message: 'Continue in the owned checkout',
          conversationId: 'conversation:existing',
        },
        deps,
      );

      expect(deps.provisionWorktree).not.toHaveBeenCalled();
      expect(deps.startSession).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          cwd: worktree.path,
          workspaceIsolation: { mode: 'worktree' },
          metadata: expect.objectContaining({
            conversationId: 'conversation:existing',
            projectSlug: 'original-project',
            worktree,
          }),
        }),
      );
    } finally {
      await service.discardUnstarted(worktree);
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('refuses a conversation bound to an unavailable engine-default alias with the catalog reason (#3027)', async () => {
    // archive#3027 clean break: the symmetric authored-spec gate marks every
    // spec-less engine default `available: false`, and an EXISTING
    // alias-bound conversation refuses on its next turn with the same
    // user-visible reason — a deliberate refusal carrying the enable remedy,
    // never a crash further down the send path.
    const reason =
      "Agent 'codex' has no authored Agent definition, so Station cannot start new sessions or continue existing conversations with it. Enable this engine by creating an Agent for it — new chats will run as that Agent; existing conversations stay readable.";
    const deps = dependencies();
    deps.getAgent = async () => ({
      slug: 'codex',
      available: false,
      unavailableReason: reason,
    });
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'codex',
    }));

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('codex'),
          },
          message: 'Continue this legacy alias thread',
          conversationId: 'conversation:legacy-codex',
        },
        deps,
      ),
    ).rejects.toThrow(reason);

    // The refusal happens at target resolution: nothing starts, nothing is
    // sent, and no other refusal path is disturbed.
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('forwards the resolved project workspace isolation when starting a thread', async () => {
    const repoPath = createRepo();
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));

    try {
      await executeForegroundMessage(
        {
          userId: 'test-user',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: {
              kind: 'project',
              projectSlug: 'station',
              workspaceIsolation: { mode: 'worktree' },
            },
          },
          message: 'Start isolated work',
        },
        deps,
      );

      const startInput = vi.mocked(deps.startSession).mock.calls[0]?.[1];
      expect(startInput?.cwd).not.toBe(repoPath);
      expect(startInput?.cwd && existsSync(startInput.cwd)).toBe(true);
      expect(startInput).toEqual(
        expect.objectContaining({ workspaceIsolation: { mode: 'worktree' } }),
      );
      const worktree = startInput?.metadata?.worktree as
        | WorktreeSessionMetadata
        | undefined;
      expect(worktree).toEqual(
        expect.objectContaining({
          path: startInput?.cwd,
          repoPath: realpathSync(repoPath),
          baseRef: 'HEAD',
          baseCommit: execGitSync(['rev-parse', 'HEAD'], {
            cwd: repoPath,
            encoding: 'utf8',
            stdio: 'pipe',
          })
            .toString()
            .trim(),
        }),
      );
      await new WorktreeProvisioningService().cleanup({
        metadata: worktree!,
        terminalState: 'completed',
      });
    } finally {
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('keeps a shared project session in its checkout', async () => {
    const deps = dependencies();
    const checkout = realpathSync(
      makeCreateHome('foreground-shared-checkout-'),
    );
    deps.getProject = vi.fn(async () => ({
      workingDirectory: checkout,
      defaultWorkspaceIsolation: 'shared' as const,
    }));

    await executeForegroundMessage(
      {
        userId: 'test-user',
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
          workspace: { kind: 'project', projectSlug: 'station' },
        },
        message: 'Start shared work',
      },
      deps,
    );

    expect(deps.startSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ cwd: checkout }),
    );
  });

  test('continues a tilde-configured project conversation on a second turn', async () => {
    // THE archive#3147 regression, and the shape nothing covered. Projects
    // store their working directory tilde-literal — `~/.station/projects/
    // <slug>/project.json` holds `~/dev/...` verbatim — while the session cwd
    // persisted at turn 1 is the EXPANDED form. The resolver was the one
    // consumer in the tree that did not expand, so this guard compared
    // '/home/me/dev/x' against '~/dev/x' and refused every follow-up turn
    // with "this conversation belongs to a different workspace directory".
    //
    // Every conversation in a tilde-configured project was single-turn. The
    // two existing continuation tests both use a binding with NO cwd, so they
    // return early at the unbound branch and never reach this comparison.
    const home = process.env.HOME ?? '/root';
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: '~/dev/station',
      defaultWorkspaceIsolation: 'shared' as const,
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      // What turn 1 actually persisted: expanded and resolved.
      cwd: `${home}/dev/station`,
      workspaceIsolation: { mode: 'shared' as const },
    }));

    await executeForegroundMessage(
      {
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
          workspace: { kind: 'project', projectSlug: 'station' },
        },
        message: 'Second turn',
        conversationId: 'conversation:existing',
      },
      deps,
    );

    // Continued, not restarted — and not refused.
    expect(deps.sendTurn).toHaveBeenCalled();
    expect(deps.startSession).not.toHaveBeenCalled();
  });

  test('refuses an already-invalid worktree project with its project and configured directory', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-execution-nonrepo-'));
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: directory,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));

    try {
      await expect(
        executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'legacy-project' },
            },
            message: 'Start isolated work',
          },
          deps,
        ),
      ).rejects.toThrow(
        `Project 'legacy-project' cannot use worktree isolation: configured working directory '${directory}' is not inside a Git working tree`,
      );
      expect(deps.startSession).not.toHaveBeenCalled();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('surfaces worktree provisioning failures instead of using the shared checkout', async () => {
    const repoPath = createRepo();
    writeFileSync(join(repoPath, 'dirty.txt'), 'dirty\n');
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));

    try {
      await expect(
        executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'station' },
            },
            message: 'Start isolated work',
          },
          deps,
        ),
      ).rejects.toThrow(
        'Cannot provision isolated worktree from a dirty repository',
      );
      expect(deps.startSession).not.toHaveBeenCalled();
    } finally {
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('cleans a provisioned worktree when session start fails, then propagates the error', async () => {
    const repoPath = createRepo();
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));
    deps.startSession = vi.fn(async () => {
      throw new Error('provider start failed');
    });

    try {
      await expect(
        executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'station' },
            },
            message: 'Start isolated work',
          },
          deps,
        ),
      ).rejects.toThrow('provider start failed');
      const startInput = vi.mocked(deps.startSession).mock.calls[0]?.[1];
      expect(startInput?.cwd && existsSync(startInput.cwd)).toBe(false);
    } finally {
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('keeps a provisioned worktree when local start is indeterminate and does not send a turn', async () => {
    const repoPath = createRepo();
    const deps = dependencies();
    const worktree: WorktreeSessionMetadata = {
      mode: 'worktree',
      repoPath,
      path: '/repo-worktrees/conversation-uncertain-local',
      branch: 'station/session/conversation-uncertain-local',
      baseRef: 'HEAD',
      cleanupPolicy: 'cleanup',
      preserveOnFailure: false,
      createdAt: '2026-08-13T00:00:00.000Z',
    };
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));
    deps.provisionWorktree = vi.fn(async () => worktree);
    deps.finalizeWorktree = vi.fn(async () => 'removed' as const);
    const error = new ForegroundMessageIndeterminateError(
      {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
        receipt: {
          commandId: 'command-uncertain-local',
          threadId: 'conversation:test',
          commandType: 'startSession',
          status: 'accepted',
          createdAt: '2026-08-13T00:00:00.000Z',
        },
        receiptStatus: 'unavailable',
        session: {
          threadId: 'conversation:test',
          provider: 'station-agent',
          status: 'ready',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:00:00.000Z',
        },
      },
      'Session may already be running; do not retry automatically.',
    );
    deps.startSession = vi.fn(async () => {
      throw error;
    });

    try {
      await expect(
        executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: {
                kind: 'project',
                projectSlug: 'station',
                workspaceIsolation: { mode: 'worktree' },
              },
            },
            message: 'Start safely',
          },
          deps,
        ),
      ).rejects.toBe(error);
      expect(deps.finalizeWorktree).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    } finally {
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('keeps a provisioned worktree for serialized remote indeterminacy and does not send a turn', async () => {
    const repoPath = createRepo();
    const deps = dependencies();
    const worktree: WorktreeSessionMetadata = {
      mode: 'worktree',
      repoPath,
      path: '/repo-worktrees/conversation-uncertain-remote',
      branch: 'station/session/conversation-uncertain-remote',
      baseRef: 'HEAD',
      cleanupPolicy: 'cleanup',
      preserveOnFailure: false,
      createdAt: '2026-08-13T00:00:00.000Z',
    };
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));
    deps.provisionWorktree = vi.fn(async () => worktree);
    deps.finalizeWorktree = vi.fn(async () => 'removed' as const);
    const remoteError = Object.assign(
      new Error('Remote Station reports an uncertain foreground start.'),
      {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate' as const,
      },
    );
    deps.startSession = vi.fn(async () => {
      throw remoteError;
    });

    try {
      await expect(
        executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: {
                kind: 'project',
                projectSlug: 'station',
                workspaceIsolation: { mode: 'worktree' },
              },
            },
            message: 'Start safely',
          },
          deps,
        ),
      ).rejects.toBe(remoteError);
      expect(deps.finalizeWorktree).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    } finally {
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('loudly records a leaked worktree when start-failure compensation also fails', async () => {
    const repoPath = createRepo();
    const deps = dependencies();
    const worktree: WorktreeSessionMetadata = {
      mode: 'worktree',
      repoPath,
      path: '/repo-worktrees/conversation-test',
      branch: 'station/session/conversation-test',
      baseRef: 'HEAD',
      cleanupPolicy: 'cleanup',
      preserveOnFailure: false,
      createdAt: '2026-08-10T00:00:00.000Z',
    };
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));
    deps.provisionWorktree = vi.fn(async () => worktree);
    deps.startSession = vi.fn(async () => {
      throw new Error('provider start failed');
    });
    deps.finalizeWorktree = vi.fn(async () => {
      throw new Error('cleanup unavailable');
    });
    deps.warn = vi.fn();

    try {
      await expect(
        executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'station' },
            },
            message: 'Start isolated work',
          },
          deps,
        ),
      ).rejects.toThrow(/provider start failed.*LEAKED WORKTREE/);
      expect(deps.warn).toHaveBeenCalledWith(
        expect.stringContaining(worktree.path),
        expect.objectContaining({
          worktreePath: worktree.path,
          worktreeBranch: worktree.branch,
          worktreeRepoPath: worktree.repoPath,
        }),
      );
    } finally {
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  // #5957: a conversation that can be opened again keeps its worktree when its
  // Session exits; a hidden one-shot start (a webhook delivery) does not, or
  // every delivery would leave a worktree nobody can see.
  test.each([
    [
      'a conversation that can be continued',
      false,
      { cleanupOnCompletion: false },
    ],
    ['an ephemeral start', true, undefined],
  ] as const)(
    '%s provisions its worktree with the matching exit policy',
    async (_name, ephemeral, policy) => {
      const repoPath = createRepo();
      const deps = dependencies();
      deps.getProject = vi.fn(async () => ({
        workingDirectory: repoPath,
        defaultWorkspaceIsolation: 'worktree' as const,
      }));
      deps.provisionWorktree = vi.fn(async () => ({
        mode: 'worktree' as const,
        repoPath,
        path: '/repo-worktrees/conversation-exit-policy',
        branch: 'station/session/conversation-exit-policy',
        baseRef: 'HEAD',
        cleanupPolicy: 'preserve' as const,
        preserveOnFailure: true,
        createdAt: '2026-08-10T00:00:00.000Z',
      }));
      try {
        await executeForegroundMessage(
          {
            userId: 'test-user',
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'station' },
            },
            message: 'Start isolated work',
            ...(ephemeral ? { ephemeral: true } : {}),
          },
          deps,
        );
        const isolation = vi.mocked(deps.provisionWorktree).mock.calls[0]?.[0]
          .isolation;
        expect(isolation?.mode).toBe('worktree');
        expect(isolation?.policy).toEqual(policy);
      } finally {
        rmSync(repoPath, { recursive: true, force: true });
      }
    },
  );

  test('rejects a mismatched worktree continuation and keeps its persisted isolation after a project toggle', async () => {
    const repoPath = createRepo();
    const service = new WorktreeProvisioningService();
    const worktree = await service.provision({
      repoPath,
      threadId: 'continuation',
      providerKind: 'station-agent',
      isolation: { mode: 'worktree' },
    });
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: repoPath,
      defaultWorkspaceIsolation: 'worktree' as const,
    }));
    try {
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
        projectSlug: 'station',
        cwd: repoPath,
        workspaceIsolation: { mode: 'worktree' as const },
        worktree: worktree!,
      }));
      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: {
                kind: 'project',
                projectSlug: 'station',
                workspaceIsolation: { mode: 'worktree' },
              },
            },
            message: 'Continue',
            conversationId: 'conversation:continuation',
          },
          deps,
        ),
      ).rejects.toMatchObject({
        code: 'continuation_workspace_worktree_moved',
        message:
          "This conversation's worktree has moved and cannot be resumed.",
      });
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
        projectSlug: 'station',
        cwd: worktree!.path,
        workspaceIsolation: { mode: 'worktree' as const },
        worktree: worktree!,
      }));
      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'station' },
            },
            message: 'Continue',
            conversationId: 'conversation:continuation',
          },
          deps,
        ),
      ).resolves.toMatchObject({
        resolution: {
          workspace: {
            kind: 'project',
            projectSlug: 'station',
            cwd: repoPath,
            workspaceIsolation: { mode: 'worktree' },
          },
        },
      });
      deps.getProject = vi.fn(async () => ({
        workingDirectory: repoPath,
        defaultWorkspaceIsolation: 'shared' as const,
      }));
      const reply = {
        target: {
          environment: { kind: 'current' as const },
          agent: agentId('station'),
          workspace: { kind: 'project' as const, projectSlug: 'station' },
        },
        message: 'Continue',
        conversationId: 'conversation:continuation',
      };
      await expect(
        executeForegroundMessage(reply, deps),
      ).resolves.toMatchObject({
        resolution: {
          workspace: {
            cwd: repoPath,
            workspaceIsolation: { mode: 'worktree' },
          },
        },
      });
      expect(deps.sendTurn).toHaveBeenCalledTimes(2);
      await expect(
        executeForegroundMessage(
          {
            ...reply,
            target: {
              ...reply.target,
              workspace: {
                ...reply.target.workspace,
                workspaceIsolation: { mode: 'shared' },
              },
            },
          },
          deps,
        ),
      ).rejects.toThrow('different workspace isolation');
      expect(deps.sendTurn).toHaveBeenCalledTimes(2);
      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: {
                kind: 'project',
                projectSlug: 'station',
                workspaceIsolation: { mode: 'worktree' },
              },
            },
            message: 'Continue',
            conversationId: 'conversation:continuation',
          },
          deps,
        ),
      ).resolves.toBeDefined();
    } finally {
      await service.cleanup({
        metadata: worktree!,
        terminalState: 'completed',
      });
      rmSync(repoPath, { recursive: true, force: true });
    }
  });

  test('does not resume a shared-origin session after the project changes to worktree isolation', async () => {
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: '/srv/station',
      defaultWorkspaceIsolation: 'worktree' as const,
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      cwd: '/srv/station',
      workspaceIsolation: { mode: 'shared' as const },
    }));
    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: { kind: 'project', projectSlug: 'station' },
          },
          message: 'Continue',
          conversationId: 'conversation:shared',
        },
        deps,
      ),
    ).rejects.toThrow('different workspace isolation');
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('fails closed for a project continuation with unknown legacy isolation', async () => {
    const deps = dependencies();
    deps.getProject = vi.fn(async () => ({
      workingDirectory: '/srv/station',
      defaultWorkspaceIsolation: 'shared' as const,
    }));
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      cwd: '/srv/station',
    }));
    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: { kind: 'project', projectSlug: 'station' },
          },
          message: 'Continue',
          conversationId: 'conversation:legacy',
        },
        deps,
      ),
    ).rejects.toThrow('no verified workspace isolation');
  });

  test('applies a model override to the next turn of a bound conversation', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));

    await executeForegroundMessage(
      {
        target: {
          environment: { kind: 'current' },
          agent: agentId('station'),
          model: { override: 'gpt-5.6-terra' },
        },
        message: 'Continue with this model',
        conversationId: 'conversation:model-switch',
      },
      deps,
    );

    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:model-switch',
        modelId: 'gpt-5.6-terra',
      }),
      undefined,
    );
  });

  test('rejects continuation when the persisted Agent binding differs', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'codex',
      userId: 'operator-a',
    }));

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          message: 'Continue',
          conversationId: 'conversation:other-agent',
          userId: 'operator-a',
        },
        deps,
      ),
    ).rejects.toThrow(
      'belongs to a different Environment, Agent, or Station user',
    );
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('rejects a reused conversation whose persisted cwd differs from the resolved workspace', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      cwd: '/srv/secret',
    }));

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: { kind: 'directory', cwd: '/srv/station' },
          },
          message: 'Continue in the verified workspace',
          conversationId: 'conversation:wrong-cwd',
        },
        deps,
      ),
    ).rejects.toMatchObject({
      code: 'continuation_workspace_direct_mismatch',
      message: 'This conversation belongs to a different workspace directory.',
    });
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test.each([
    [
      'is resumed without its project context',
      {
        cwd: '/srv/station-worktree',
        workspaceIsolation: { mode: 'worktree' as const },
        worktree: {
          path: '/srv/station-worktree',
          repoPath: '/srv/station',
        } as WorktreeSessionMetadata,
      },
      undefined,
      'continuation_workspace_project_context_missing',
      'This conversation must be resumed from its original project.',
    ],
    [
      'has a deleted worktree',
      {
        cwd: '/definitely-gone/station-worktree',
        workspaceIsolation: { mode: 'worktree' as const },
        worktree: {
          path: '/definitely-gone/station-worktree',
          repoPath: process.cwd(),
        } as WorktreeSessionMetadata,
      },
      { kind: 'project' as const, projectSlug: 'station' },
      'continuation_workspace_worktree_gone',
      "This conversation's worktree is gone and cannot be resumed.",
    ],
    [
      'belongs to a different project',
      {
        cwd: process.cwd(),
        workspaceIsolation: { mode: 'worktree' as const },
        worktree: {
          path: process.cwd(),
          repoPath: process.cwd(),
        } as WorktreeSessionMetadata,
      },
      { kind: 'project' as const, projectSlug: 'other' },
      'continuation_workspace_different_project',
      'This conversation belongs to a different project.',
    ],
  ])(
    'fails closed when a worktree continuation %s',
    async (_reason, partialBinding, workspace, code, message) => {
      const deps = dependencies();
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'station',
        projectSlug: 'station',
        ...partialBinding,
      }));
      deps.getProject = vi.fn(async (_access, slug) => ({
        workingDirectory: slug === 'other' ? '/tmp' : process.cwd(),
        defaultWorkspaceIsolation: 'worktree' as const,
      }));

      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              ...(workspace ? { workspace } : {}),
            },
            message: 'Continue',
            conversationId: `conversation:${code}`,
          },
          deps,
        ),
      ).rejects.toMatchObject({ code, message });
      expect(deps.startSession).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    },
  );

  test('fails closed when a worktree path has moved', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'station-worktree-moved-'));
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      projectSlug: 'station',
      cwd: process.cwd(),
      workspaceIsolation: { mode: 'worktree' as const },
      worktree: {
        path: worktreePath,
        repoPath: process.cwd(),
      } as WorktreeSessionMetadata,
    }));
    deps.getProject = vi.fn(async () => ({
      workingDirectory: process.cwd(),
      defaultWorkspaceIsolation: 'worktree' as const,
    }));

    try {
      await expect(
        executeForegroundMessage(
          {
            target: {
              environment: { kind: 'current' },
              agent: agentId('station'),
              workspace: { kind: 'project', projectSlug: 'station' },
            },
            message: 'Continue',
            conversationId: 'conversation:moved-worktree',
          },
          deps,
        ),
      ).rejects.toMatchObject({
        code: 'continuation_workspace_worktree_moved',
        message:
          "This conversation's worktree has moved and cannot be resumed.",
      });
      expect(deps.startSession).not.toHaveBeenCalled();
      expect(deps.sendTurn).not.toHaveBeenCalled();
    } finally {
      rmSync(worktreePath, { recursive: true, force: true });
    }
  });

  test.each(['new', 'continued'] as const)(
    'refuses a %s worktree that aliases the Project checkout',
    async (kind) => {
      const repoPath = createRepo();
      const path = join(repoPath, '..', `${basename(repoPath)}-primary-alias`);
      symlinkSync(repoPath, path, 'junction');
      try {
        const deps = dependencies();
        const worktree: WorktreeSessionMetadata = {
          mode: 'worktree',
          path,
          repoPath,
          branch: 'station/session/primary-alias',
          baseRef: 'HEAD',
          cleanupPolicy: 'cleanup',
          preserveOnFailure: false,
          createdAt: '2026-08-24T00:00:00.000Z',
        };
        deps.getProject = vi.fn(async () => ({
          workingDirectory: repoPath,
          defaultWorkspaceIsolation: 'worktree' as const,
        }));
        if (kind === 'continued')
          deps.readSessionBinding = vi.fn(async () => ({
            environmentId: 'environment-kontour',
            agentId: 'station',
            projectSlug: 'station',
            cwd: path,
            workspaceIsolation: { mode: 'worktree' as const },
            worktree,
          }));
        deps.provisionWorktree = vi.fn(async () => worktree);
        deps.finalizeWorktree = vi.fn(async () => 'removed' as const);
        await expect(
          executeForegroundMessage(
            {
              userId: 'test-user',
              message: 'Use isolation',
              target: {
                environment: { kind: 'current' },
                agent: agentId('station'),
                workspace: { kind: 'project', projectSlug: 'station' },
              },
              ...(kind === 'continued'
                ? { conversationId: 'conversation:aliased' }
                : {}),
            },
            deps,
          ),
        ).rejects.toMatchObject({ code: 'worktree_unavailable' });
        expect(deps.startSession).not.toHaveBeenCalled();
        expect(deps.sendTurn).not.toHaveBeenCalled();
      } finally {
        rmSync(path, { force: true });
        rmSync(repoPath, { recursive: true, force: true });
      }
    },
  );

  test('fails closed when a worktree binding uses a non-canonical path', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      projectSlug: 'station',
      cwd: `${process.cwd()}/.`,
      workspaceIsolation: { mode: 'worktree' as const },
      worktree: {
        path: process.cwd(),
        repoPath: process.cwd(),
      } as WorktreeSessionMetadata,
    }));
    deps.getProject = vi.fn(async () => ({
      workingDirectory: process.cwd(),
      defaultWorkspaceIsolation: 'worktree' as const,
    }));

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: { kind: 'project', projectSlug: 'station' },
          },
          message: 'Continue',
          conversationId: 'conversation:corrupt-worktree-binding',
        },
        deps,
      ),
    ).rejects.toMatchObject({
      code: 'continuation_workspace_corrupt_worktree_binding',
      message: 'This conversation has a corrupt worktree binding.',
    });
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  // UX audit T3: a conversation that was NEVER bound to a workspace is not the
  // same refusal as one bound somewhere else. It used to surface as an untyped
  // `Error` (project workspace) or as `continuation_workspace_direct_mismatch`
  // (directory workspace) — both of which read as "belongs elsewhere", which
  // is what got the queued follow-up that triggered it destroyed.
  test('names an unbound conversation continued into a workspace as unbound, not misplaced', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
    }));

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
            workspace: { kind: 'directory', cwd: '/srv/station' },
          },
          message: 'a follow-up that must survive this refusal',
          conversationId: 'conversation:never-bound',
        },
        deps,
      ),
    ).rejects.toMatchObject({
      code: 'continuation_workspace_unbound',
    });
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).not.toHaveBeenCalled();
  });

  test('preserves a direct conversation workspace when a follow-up omits context', async () => {
    const deps = dependencies();
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'station',
      cwd: '/Users/me',
    }));

    await expect(
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
          message: 'Second turn after rehydration',
          conversationId: 'conversation:global-first-turn',
        },
        deps,
      ),
    ).resolves.toBeDefined();
    expect(deps.startSession).not.toHaveBeenCalled();
    expect(deps.sendTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: 'conversation:global-first-turn',
        input: 'Second turn after rehydration',
      }),
      undefined,
    );
  });

  describe("an engine that takes only a person's own chat", () => {
    function personOnly(repoPath: string) {
      const deps = dependencies();
      const adapter = deps.getProviderAdapter('station-agent')!;
      deps.getProviderAdapter = () => ({
        ...adapter,
        metadata: { ...adapter.metadata, turnAuthorship: 'person-only' },
      });
      deps.getProject = vi.fn(async () => ({
        workingDirectory: repoPath,
        defaultWorkspaceIsolation: 'worktree' as const,
      }));
      deps.provisionWorktree = vi.fn(async () => {
        throw new Error('provisioned');
      });
      const recordApprovalMode = vi.fn(() => undefined);
      return { deps: { ...deps, recordApprovalMode }, recordApprovalMode };
    }
    const dispatchInput = {
      userId: 'test-user',
      target: {
        environment: { kind: 'current' as const },
        agent: agentId('station'),
        workspace: {
          kind: 'project' as const,
          projectSlug: 'station',
          workspaceIsolation: { mode: 'worktree' as const },
        },
      },
      message: 'Fix the flaky test',
      setApprovalMode: 'default' as never,
      setApprovalModeBasedOn: null,
    };

    test.each([
      ['a delegated or dispatched start (neither mark)', {}],
      [
        'a person-typed message that a delegation starts',
        { personAuthored: true as const },
      ],
      [
        'a person start whose message the person did not type',
        { personChatStart: true as const },
      ],
    ])(
      '%s is refused before an approval receipt, a worktree or the engine',
      async (_label, marks) => {
        const repoPath = createRepo();
        try {
          const { deps, recordApprovalMode } = personOnly(repoPath);
          await expect(
            executeForegroundMessage({ ...dispatchInput, ...marks }, deps),
          ).rejects.toMatchObject({ code: PERSON_AUTHORED_TURN_REQUIRED_CODE });
          expect(recordApprovalMode).not.toHaveBeenCalled();
          expect(deps.provisionWorktree).not.toHaveBeenCalled();
          expect(deps.startSession).not.toHaveBeenCalled();
          expect(deps.sendTurn).not.toHaveBeenCalled();
        } finally {
          rmSync(repoPath, { recursive: true, force: true });
        }
      },
    );

    test('a follow-up the person did not type is refused on an existing conversation', async () => {
      const repoPath = createRepo();
      try {
        const { deps } = personOnly(repoPath);
        deps.readSessionBinding = vi.fn(async () => ({
          environmentId: 'environment-kontour',
          agentId: 'station',
          userId: 'test-user',
        }));
        await expect(
          executeForegroundMessage(
            {
              userId: 'test-user',
              conversationId: 'conversation:test',
              target: {
                environment: { kind: 'current' },
                agent: agentId('station'),
              },
              message: 'push this off the machine',
            },
            deps,
          ),
        ).rejects.toMatchObject({ code: PERSON_AUTHORED_TURN_REQUIRED_CODE });
        expect(deps.sendTurn).not.toHaveBeenCalled();
      } finally {
        rmSync(repoPath, { recursive: true, force: true });
      }
    });

    test("a person's own chat start goes on to provision its worktree", async () => {
      const repoPath = createRepo();
      try {
        const { deps, recordApprovalMode } = personOnly(repoPath);
        await expect(
          executeForegroundMessage(
            { ...dispatchInput, personChatStart: true, personAuthored: true },
            deps,
          ),
        ).rejects.toThrow('provisioned');
        expect(recordApprovalMode).toHaveBeenCalled();
        expect(deps.provisionWorktree).toHaveBeenCalledTimes(1);
      } finally {
        rmSync(repoPath, { recursive: true, force: true });
      }
    });
  });
});

describe('ruling R2: a conversation keeps the provider it started with', () => {
  /**
   * An OpenCode ACP connection as the connection projection reports it:
   * `config.provider` names the ACP-backed engine that claims it now (the
   * `opencode-native-engine` preview on), or is absent (preview off).
   */
  function openCodeDeps(projected: 'opencode' | undefined) {
    const deps = dependencies();
    deps.getAgent = vi.fn(async (_access, id) => ({
      slug: id,
      available: true,
      execution: { agentConnectionId: engineConnectionId('opencode') },
    }));
    deps.getConnection = vi.fn(async (_access, id) => ({
      id: String(id),
      name: 'OpenCode',
      kind: 'agent' as const,
      type: 'acp',
      enabled: true,
      status: 'ready' as const,
      capabilities: ['agent-runtime' as const, 'acp' as const],
      config: projected ? { engineId: projected, provider: projected } : {},
      prerequisites: [],
    }));
    const providers: string[] = [];
    deps.startSession = vi.fn(async (_access, start) => {
      providers.push(start.provider);
      return undefined;
    });
    deps.resolveConversationSession = vi.fn(async () => ({
      sessionId: 'conversation:test:child-2',
      startRequired: true,
    }));
    return { deps, providers };
  }

  const send = (
    deps: ExecutionTargetExecutionDependencies,
    conversationId?: string,
  ) =>
    executeForegroundMessage(
      {
        userId: 'test-user',
        ...(conversationId ? { conversationId } : {}),
        target: { environment: { kind: 'current' }, agent: agentId('builder') },
        message: 'Go',
      },
      deps,
    );

  test('a new chat starts on the provider the connection projects', async () => {
    const on = openCodeDeps('opencode');
    await send(on.deps);
    expect(on.providers).toEqual(['opencode']);
    const off = openCodeDeps(undefined);
    await send(off.deps);
    expect(off.providers).toEqual(['acp']);
  });

  test.each([
    ['acp', 'opencode'],
    ['opencode', undefined],
  ] as const)(
    'a chat on %s stays there when the connection now projects %s',
    async (stored, projected) => {
      const { deps, providers } = openCodeDeps(projected);
      deps.readSessionBinding = vi.fn(async () => ({
        environmentId: 'environment-kontour',
        agentId: 'builder',
        connectionId: 'opencode',
        provider: stored,
      }));
      await send(deps, 'conversation:test');
      expect(deps.resolveConversationSession).toHaveBeenCalledWith(
        expect.anything(),
        'conversation:test',
        expect.objectContaining({ provider: stored }),
      );
      // The successor session starts on the stored provider too.
      expect(providers).toEqual([stored]);
    },
  );

  test('another connection is a real change of engine and resolves as before', async () => {
    const { deps, providers } = openCodeDeps('opencode');
    deps.readSessionBinding = vi.fn(async () => ({
      environmentId: 'environment-kontour',
      agentId: 'builder',
      connectionId: 'kiro',
      provider: 'acp',
    }));
    await send(deps, 'conversation:test');
    expect(providers).toEqual(['opencode']);
  });
});
