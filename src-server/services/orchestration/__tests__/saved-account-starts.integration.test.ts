/**
 * #6857: work runs on the account the person picked, however it starts, also
 * when Station itself was started with another login in its environment.
 *
 * The real OrchestrationService, event store, ClaudeAdapter and account lookup;
 * only the vendor SDK and the engine process are stand-ins. What is read is the
 * environment the engine would be started with. Chats, follow-ups, delegated
 * runs and automations share one start in production and differ in what they
 * attach to it; a Station restart brings a chat back on its own path.
 */
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));

vi.mock('../../../providers/adapters/claude-code-spawn.js', async (orig) => {
  const { fakeEngineProcessModule } = await import(
    '../../../providers/__tests__/claude-engine-process-test-utils.js'
  );
  return fakeEngineProcessModule(await orig<any>());
});
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  deleteSession: vi.fn(),
  forkSession: vi.fn(),
  listSessions: vi.fn(),
  query: (args: unknown) => mockQuery(args),
}));
vi.mock('../../../providers/auth/cli-auth.js', () => ({
  buildCliRuntimePrerequisites: vi.fn().mockResolvedValue([]),
  augmentedSpawnEnv: vi.fn().mockResolvedValue(undefined),
  findCliBinaryAsync: vi.fn().mockResolvedValue(null),
  runCliCommand: vi.fn().mockResolvedValue(null),
}));

import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ClaudeAdapter } from '../../../providers/adapters/claude-adapter.js';
import { createCredentialProfileAppHomeEnvResolver } from '../../../providers/app-home/credential-profile-env.js';
import { locateCredentialProfileAppHome } from '../../../providers/app-home/credential-profile-registry.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { createChildDelegationContext } from '../../../runtime/agents/delegation.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { ENGINE_OWNER_ONLY_CODE } from '../coding-engine-for-others.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

/** Every login Station could inherit, each of which Claude would obey first. */
const INHERITED = {
  ANTHROPIC_API_KEY: 'inherited-key',
  ANTHROPIC_AUTH_TOKEN: 'inherited-gateway-token',
  ANTHROPIC_BASE_URL: 'https://inherited-gateway.example.test',
  CLAUDE_CODE_OAUTH_TOKEN: 'inherited-login',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  CLAUDE_CODE_USE_FOUNDRY: '1',
};

const tempDir = trackTempDirs();
let dir: string;
let store: EventStore;
let service: OrchestrationService;

function idleQuery() {
  let end: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  return {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await ended;
        return { done: true as const, value: undefined };
      },
    }),
    close: vi.fn(() => end()),
    interrupt: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn(),
    supportedModels: vi.fn().mockResolvedValue([]),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    mcpServerStatus: vi.fn().mockResolvedValue([]),
  };
}

/** One run of Station over the same home and history. */
function startStation() {
  const adapter = new ClaudeAdapter({
    getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
      engine: 'claude',
      homeDir: join(dir, 'home'),
      // The connection currently uses "personal"; the agent names "work".
      loadConnectionSettings: async () => ({
        credentialRecovery: {
          profiles: [{ ref: 'personal' }, { ref: 'work' }],
          activeProfileRef: 'personal',
        },
      }),
    }),
  });
  store = new EventStore(join(dir, 'o.sqlite'));
  service = new OrchestrationService({
    adapterRegistry: {
      register() {},
      get: (provider: string) => (provider === 'claude' ? adapter : undefined),
      list: () => [adapter],
    } as unknown as IProviderAdapterRegistry,
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
    loadAgentExecutionConfig: async (slug: string) =>
      slug === 'work-agent' ? { credentialProfileRef: 'work' } : {},
    resolveSessionAgent: async (input) =>
      input.metadata?.agentSlug
        ? {
            ...input,
            agent: { slug: String(input.metadata.agentSlug) } as never,
          }
        : input,
  });
}

/** Stations that ended without a clean stop, which would end their chats. */
const crashed: OrchestrationService[] = [];

function crashStation() {
  store.close();
  crashed.push(service);
}

beforeEach(() => {
  dir = tempDir('saved-account-starts-');
  for (const [name, value] of Object.entries(INHERITED))
    vi.stubEnv(name, value);
  mockQuery.mockImplementation(() => idleQuery());
  startStation();
});
afterEach(async () => {
  await service.shutdown();
  store.close();
  // Their store is gone, so only their engines can still be stopped.
  for (const lost of crashed.splice(0))
    await lost.shutdown().catch(() => undefined);
  mockQuery.mockReset();
  vi.unstubAllEnvs();
});

const owner = { userId: LOCAL_OPERATOR_PRINCIPAL_ID };
const start = (
  metadata: Record<string, unknown>,
  {
    resumeCursor,
    ...internal
  }: {
    resumeCursor?: string;
    resourceAdmissionIntent?: 'queued_background';
  } = {},
) =>
  service.dispatch(
    {
      type: 'startSession',
      input: {
        threadId: 'chat',
        provider: 'claude',
        cwd: dir,
        persistSession: true,
        ...(resumeCursor ? { resumeCursor } : {}),
        metadata,
      },
    } as never,
    internal.resourceAdmissionIntent === 'queued_background'
      ? undefined
      : owner,
    internal,
  );
const send = (input: string) =>
  service.dispatch(
    {
      type: 'sendTurn',
      input: { threadId: 'chat', input, clientTurnId: `turn-${input}` },
    } as never,
    owner,
  );

/** The newest engine was started on `account`, and on nothing inherited. */
async function expectNewestEngineOn(account: string) {
  const env = mockQuery.mock.calls.at(-1)![0].options.env as NodeJS.ProcessEnv;
  const { dir: home } = await locateCredentialProfileAppHome(
    'claude',
    account,
    { homeDir: join(dir, 'home') },
  );
  expect(env.CLAUDE_CONFIG_DIR).toBe(home);
  // The rest of Station's environment still arrives.
  expect(env.PATH).toBeTruthy();
  for (const name of Object.keys(INHERITED))
    expect(env[name] || undefined, name).toBeUndefined();
}

const agent = { ...owner, agentSlug: 'work-agent' };

describe('#6857 every way work starts uses the picked account', () => {
  test('a new chat, and a follow-up in it', async () => {
    await start(agent);
    await expectNewestEngineOn('work');
    await send('first');
    // The follow-up stays in the engine that is already on the account.
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('a new chat with an agent that names no account uses the connection’s', async () => {
    await start({ ...owner, agentSlug: 'any-agent' });
    await expectNewestEngineOn('personal');
  });

  test('a follow-up after Station restarted', async () => {
    await start(agent, { resumeCursor: 'native-chat' });
    crashStation();
    startStation();
    service.initialize();
    await send('after-restart');
    expect(mockQuery).toHaveBeenCalledTimes(2);
    await expectNewestEngineOn('work');
  });

  test('a delegated run', async () => {
    await start({
      ...agent,
      delegation: createChildDelegationContext({
        agentSlug: 'parent-agent',
        conversationId: 'parent-chat',
        sessionId: 'parent-session',
      }),
    });
    await expectNewestEngineOn('work');
  });

  test('an automation created by the owner', async () => {
    await start(agent, { resourceAdmissionIntent: 'queued_background' });
    await expectNewestEngineOn('work');
  });

  test('an automation without a recorded creator starts no engine', async () => {
    await expect(
      start(
        { agentSlug: agent.agentSlug },
        { resourceAdmissionIntent: 'queued_background' },
      ),
    ).rejects.toMatchObject({ code: ENGINE_OWNER_ONLY_CODE });
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
