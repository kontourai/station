/**
 * Owner decision RD-1 for chats: the operator stays a chat's owner whichever
 * device sends to it, but the agent's powers come from the device that sent
 * the work. A turn a paired device without owner standing sent never runs
 * with the operator's elevated agent powers (the bound-operator decision the
 * station-control authority guard makes, which operator-only tools,
 * Computer access and the operator's browser profile all read); a turn the
 * operator sends from a standard device gets them back.
 *
 * Real composition: a real `EventStore` and `OrchestrationService` driving a
 * scripted engine, the production caller-record resolver over that service,
 * and the production authority guard deciding each call. The engine asks
 * from inside its own turn, as a station-control tool does, with a minted
 * per-session token; a restart is a new service over the same store.
 */
import { join } from 'node:path';
import {
  CLIENT_ORIGIN_VERSION,
  type ClientOrigin,
  UNKNOWN_CLIENT_REPORTED_ORIGIN,
} from '@kontourai/station-contracts/client-origin';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  CLIENT_ORIGIN_STANDING_METADATA_KEY,
  type ProviderSendTurnInput,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../__test-utils__/scripted-continuity-adapter.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  createStationControlCallerRecordResolver,
  resolveStationControlCallerForRequest,
  stationControlCallerRecordSources,
} from '../../runtime/mcp/station-control-caller.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import { registerStationControlRequestRun } from '../../runtime/mcp/station-control-request-runs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../services/orchestration/session-agent-resolution.js';
import {
  decodePayload,
  inboxEntryClientOrigin,
  storableInboxPayload,
  type ThreadInboxPayload,
} from '../../services/orchestration/thread-inbox.js';
import { STATION_CONTROL_CALLER_TOKEN_HEADER } from '../../tools/station-control-shared.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../runtime-request-security.js';
import { createStationControlAuthorityGuard } from '../station-control-authority-guard.js';
import { stationControlRequestAuthority } from '../station-control-request-authority.js';
import { __resetStationServerSelfAttestationForTests } from '../station-server-scope.js';

const OPERATOR = LOCAL_OPERATOR_PRINCIPAL_ID;
const makeTempDir = trackTempDirs();

const origin = (actor: ClientOrigin['actor']): ClientOrigin => ({
  version: CLIENT_ORIGIN_VERSION,
  actor,
  reported: UNKNOWN_CLIENT_REPORTED_ORIGIN,
});
/** What `resolveClientOriginForRequest` stamps for each sender. */
const FROM = {
  kitchenTablet: origin({
    kind: 'device',
    deviceId: 'kitchen-tablet',
    standing: 'narrowed',
  }),
  laptop: origin({ kind: 'device', deviceId: 'laptop' }),
  host: origin({ kind: 'operator' }),
  /** The operator in person through a passkey session in a browser. */
  passkey: origin({ kind: 'operator', via: 'passkey', deviceId: 'browser' }),
  station: origin({ kind: 'internal' }),
};

type Powers = { elevated: boolean; owner: string | undefined };

/**
 * The engine asks, from inside each turn, what its tool calls may do; and
 * again when it is given new words for a running turn or one of its children.
 */
class AskingEngine extends TerminalHandoffAdapter {
  readonly asked: Powers[] = [];
  /** The next turn keeps running, so it can be steered. */
  holdNext = false;
  constructor(
    private readonly ask: (threadId: string) => Promise<Powers>,
    steering = false,
  ) {
    super('claude');
    // A steering engine, as Claude Code declares itself.
    if (steering)
      Object.assign(this, {
        metadata: { ...this.metadata, durability: STEERING_ENGINE_DURABILITY },
      });
  }
  override async sendTurn(input: ProviderSendTurnInput) {
    this.asked.push(await this.ask(input.threadId));
    if (!this.holdNext) return super.sendTurn(input);
    this.holdNext = false;
    this.turns.push(input);
    const turnId = `held-turn-${this.turns.length}`;
    this.events.push({
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      invocationId: input.invocationId,
      createdAt: new Date().toISOString(),
      eventId: `${turnId}:started`,
      method: 'turn.started',
      prompt: input.input,
    });
    return { threadId: input.threadId, turnId };
  }
  async steerTurn(threadId: string, input: string, turnId: string) {
    this.asked.push(await this.ask(threadId));
    // As the Claude Code adapter records a steer it took.
    this.events.push({
      eventId: `${turnId}:steer-${this.asked.length}`,
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      turnId,
      method: 'turn.started',
      prompt: input,
      inputKind: 'steer',
    });
  }
  async steerChildWork(
    threadId: string,
    _childId: string,
    turnId: string,
    _input: string,
  ) {
    this.asked.push(await this.ask(threadId));
    return { outcome: 'steered' as const, turnId };
  }
}

function composition(home: string, store: EventStore, steering = false) {
  let service!: OrchestrationService;
  const resolveRecord = createStationControlCallerRecordResolver(
    stationControlCallerRecordSources({
      get orchestrationService() {
        return service;
      },
      getProject: () => {
        throw new Error('no Projects here');
      },
      coordinatorEnabled: () => false,
    } as Parameters<typeof stationControlCallerRecordSources>[0]),
  );
  // The production guard and caller re-derivation: what every
  // station-control tool call passes before any route.
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'internal',
      credential: 'internal-token',
      authority: undefined,
      source: 'bearer',
    } as never);
    await next();
  });
  app.use(
    '*',
    createStationControlAuthorityGuard({
      resolveCaller: (request) =>
        resolveStationControlCallerForRequest(request, resolveRecord),
      isOperatorPrincipal: (id) => id === OPERATOR,
    }),
  );
  app.get('/api/projects', (c) => {
    const authority = stationControlRequestAuthority(c.req.raw);
    return c.json({
      elevated: authority?.kind === 'caller' && authority.boundOperator,
      owner:
        authority?.kind === 'caller'
          ? authority.caller.principal?.id
          : undefined,
    } satisfies Powers);
  });
  const ask = async (threadId: string): Promise<Powers> => {
    const token = mintStationControlMcpToken(threadId, 'sdk-in-process').token;
    const response = await app.request('/api/projects', {
      headers: { [STATION_CONTROL_CALLER_TOKEN_HEADER]: token },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as Powers;
  };
  const engine = new AskingEngine(ask, steering);
  service = new OrchestrationService({
    eventStore: store,
    eventBus: new EventBus(),
    adapterRegistry: continuityRegistry([engine]),
    logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
    resolveSessionAgent: createSessionAgentResolver({
      loadAgentSpec: async (slug) => ({
        name: slug,
        prompt: `Instructions for ${slug}`,
        skills: [],
        tools: { mcpServers: [] },
      }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    }),
  } as never);
  return { service, engine, ask, home };
}

describe('RD-1: a chat’s agent has the powers of the device that sent the work', () => {
  const closers: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
    __resetStationControlMcpTokensForTests();
    __resetStationServerSelfAttestationForTests();
  });

  function open(home: string, steering = false) {
    const store = new EventStore(join(home, 'events.sqlite'));
    const world = composition(home, store, steering);
    closers.push(() => {
      store.close();
    });
    closers.push(() => world.service.shutdown());
    return { store, ...world };
  }

  async function start(
    world: ReturnType<typeof open>,
    threadId: string,
    clientOrigin: ClientOrigin,
    ownerAttribution?: 'verified-narrowed',
  ) {
    await world.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'claude',
          cwd: world.home,
          metadata: { agentSlug: 'claude' },
        },
      },
      {
        userId: OPERATOR,
        clientOrigin,
        ...(ownerAttribution ? { ownerAttribution } : {}),
      },
      {
        conversationIdentity: {
          conversationId: threadId,
          environmentId: 'local-environment',
        },
      },
    );
    // The owner record a real start stamps from the authenticated caller.
    world.store.appendEvent({
      eventId: `${threadId}:owner`,
      provider: 'claude',
      threadId,
      createdAt: new Date().toISOString(),
      method: 'session.configured',
      sessionId: threadId,
      metadata: { userId: OPERATOR, agentSlug: 'claude' },
    } as CanonicalRuntimeEvent);
  }

  async function send(
    world: ReturnType<typeof open>,
    threadId: string,
    clientOrigin: ClientOrigin,
  ): Promise<Powers> {
    const before = world.engine.asked.length;
    await world.service.dispatch(
      { type: 'sendTurn', input: { threadId, input: 'work' } },
      { userId: OPERATOR, clientOrigin },
    );
    expect(world.engine.asked).toHaveLength(before + 1);
    // Each turn runs to its end before the next is sent.
    const turnId = `claude-handoff-turn-${world.engine.turns.length}`;
    await expect
      .poll(
        () =>
          world.store
            .listSessionProjectionEvents(threadId)
            .some(
              (event) =>
                event.payload.method === 'turn.completed' &&
                (event.payload as { turnId?: string }).turnId === turnId,
            ),
        { timeout: 10_000 },
      )
      .toBe(true);
    return world.engine.asked.at(-1)!;
  }

  test('a host chat: a turn from a narrowed device runs without the operator’s powers, and the next standard turn has them again', async () => {
    const world = open(makeTempDir('narrowed-turn-'));
    await start(world, 'host-chat', FROM.host);
    expect(await send(world, 'host-chat', FROM.host)).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
    // The operator stays the owner; only the powers narrow.
    expect(await send(world, 'host-chat', FROM.kitchenTablet)).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
    // And the turn's recorded start says so, for a restart to read.
    expect(world.store.turnStandingNarrowed('host-chat')).toBe(true);
    // Station's own send (a retry, a resumed or delegated result) keeps
    // the standing before it.
    expect(await send(world, 'host-chat', FROM.station)).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
    // Between turns too: the recorded start decides it.
    expect(await world.ask('host-chat')).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
    expect(await send(world, 'host-chat', FROM.laptop)).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
    expect(world.store.turnStandingNarrowed('host-chat')).toBe(false);
  });

  test('the operator writing from a passkey session after a narrowed turn has full powers again', async () => {
    const world = open(makeTempDir('narrowed-passkey-'));
    await start(world, 'tablet-chat', FROM.kitchenTablet);
    expect(
      (await send(world, 'tablet-chat', FROM.kitchenTablet)).elevated,
    ).toBe(false);
    expect(await send(world, 'tablet-chat', FROM.passkey)).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
  });

  test('a chat started on a narrowed device gets full powers when the operator sends from a standard device', async () => {
    const world = open(makeTempDir('narrowed-start-'));
    await start(world, 'tablet-chat', FROM.kitchenTablet);
    expect(await send(world, 'tablet-chat', FROM.kitchenTablet)).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
    expect(await send(world, 'tablet-chat', FROM.host)).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
  });

  test('after a restart the recorded standing still decides, and a queued entry runs with the standing it was queued with', async () => {
    const home = makeTempDir('narrowed-restart-');
    const first = open(home);
    await start(first, 'host-chat', FROM.host);
    expect((await send(first, 'host-chat', FROM.host)).elevated).toBe(true);
    // Queued from the tablet while the host's turn ran: what the inbox
    // persists (its own encoding), never run before the restart.
    const queued = JSON.stringify({
      message: 'then this',
      actor: { userId: OPERATOR },
      clientOrigin: FROM.kitchenTablet,
    } satisfies ThreadInboxPayload);
    // A scheduled run its narrowed creator set up, queued the same way.
    const scheduled = JSON.stringify({
      message: 'the nightly run',
      actor: { userId: OPERATOR, standing: 'narrowed' },
    } satisfies ThreadInboxPayload);
    await first.service.shutdown();
    first.store.close();
    closers.length = 0;

    const second = open(home);
    // Nothing narrowed ran yet: the host's standing stands.
    expect(await second.ask('host-chat')).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
    // The engine comes back for the chat, as a restart's respawn does.
    await second.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: 'host-chat',
          provider: 'claude',
          cwd: home,
          metadata: { agentSlug: 'claude' },
        },
      },
      {
        userId: OPERATOR,
        clientOrigin: FROM.station,
        ownerAttribution: 'verified-bound',
      },
      {
        conversationIdentity: {
          conversationId: 'host-chat',
          environmentId: 'local-environment',
        },
      },
    );
    for (const entry of [queued, scheduled]) {
      // The placement's own reading of the persisted entry.
      const payload = decodePayload(entry)!;
      expect(
        await send(second, 'host-chat', inboxEntryClientOrigin(payload)),
      ).toEqual({ elevated: false, owner: OPERATOR });
      expect((await send(second, 'host-chat', FROM.host)).elevated).toBe(true);
    }
  });

  // Going back a version must never make a stored record unreadable: main's
  // `isClientOrigin` (origin/main at f30627821e) accepts a device actor of
  // exactly `kind` and `deviceId`, and every other actor of `kind` alone.
  // The standing is kept beside the origin and still decides after a restart.
  test('stored origins keep the shape main reads, and the standing kept beside them still decides', async () => {
    const mainAccepts = (value: unknown) => {
      const actor = (value as { actor?: Record<string, unknown> })?.actor;
      if (!actor) return false;
      const keys = Object.keys(actor).sort();
      return actor.kind === 'device'
        ? keys.join() === 'deviceId,kind'
        : keys.join() === 'kind';
    };
    const home = makeTempDir('narrowed-stored-shape-');
    const first = open(home);
    await start(first, 'shape-chat', FROM.host);
    expect((await send(first, 'shape-chat', FROM.passkey)).elevated).toBe(true);
    expect((await send(first, 'shape-chat', FROM.kitchenTablet)).elevated).toBe(
      false,
    );
    // Every stored event that carries an origin, as stored (the projection
    // rows hold the stored payload): the start and both turns.
    const stored = first.store
      .listSessionProjectionEvents('shape-chat')
      .map((row) => row.payload)
      .filter((event) => (event as { clientOrigin?: unknown }).clientOrigin);
    expect(
      stored.filter((event) => event.method === 'turn.started'),
    ).toHaveLength(2);
    for (const event of stored)
      expect(
        mainAccepts((event as { clientOrigin?: unknown }).clientOrigin),
        JSON.stringify((event as { clientOrigin?: unknown }).clientOrigin),
      ).toBe(true);
    expect(JSON.stringify(stored)).toContain(
      `"${CLIENT_ORIGIN_STANDING_METADATA_KEY}":{"standing":"narrowed"}`,
    );
    // A queued entry from the tablet is stored the same way and still sends
    // narrowed.
    const queued = storableInboxPayload({
      message: 'then this',
      actor: { userId: OPERATOR },
      clientOrigin: FROM.kitchenTablet,
    } satisfies ThreadInboxPayload);
    expect(mainAccepts(queued.clientOrigin)).toBe(true);
    expect(inboxEntryClientOrigin(queued).actor).toEqual({
      kind: 'device',
      deviceId: 'kitchen-tablet',
      standing: 'narrowed',
    });
    await first.service.shutdown();
    first.store.close();
    closers.length = 0;

    // After a restart the latest stored turn, from the tablet, still decides.
    const second = open(home);
    expect(await second.ask('shape-chat')).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
  });

  // Whatever the place of the mark: words a limited device puts into work the
  // operator started from their computer take the operator's powers from it
  // before the engine has them, and a restart does not give them back.
  test('a steer, a child’s steer and a queued message from a limited device narrow running work before the engine has them, and after a restart', async () => {
    const home = makeTempDir('narrowed-running-work-');
    const first = open(home, true);
    /** The operator's long turn from their computer, still running. */
    const hostTurn = async (threadId: string) => {
      await start(first, threadId, FROM.host);
      first.engine.holdNext = true;
      await first.service.dispatch(
        { type: 'sendTurn', input: { threadId, input: 'long work' } },
        { userId: OPERATOR, clientOrigin: FROM.host },
      );
      await expect
        .poll(
          () =>
            (
              first.store.latestEventByMethod(threadId, 'turn.started')
                ?.payload as { turnId?: string } | undefined
            )?.turnId,
        )
        .toMatch(/^held-turn-/);
      expect(first.engine.asked.at(-1)).toEqual({
        elevated: true,
        owner: OPERATOR,
      });
    };
    const narrowed = { elevated: false, owner: OPERATOR };

    await hostTurn('steered-chat');
    expect(
      await first.service.dispatch(
        {
          type: 'steerTurn',
          threadId: 'steered-chat',
          input: 'and this',
          clientInputId: 'tablet-steer',
        },
        { userId: OPERATOR, clientOrigin: FROM.kitchenTablet },
      ),
    ).toMatchObject({ outcome: 'steered' });
    // The engine is given the steer in a turn already without the powers.
    expect(first.engine.asked.at(-1)).toEqual(narrowed);
    expect(await first.ask('steered-chat')).toEqual(narrowed);

    await hostTurn('child-chat');
    expect(
      await first.service.dispatch(
        {
          type: 'steerChildWork',
          threadId: 'child-chat',
          childId: 'researcher',
          turnId: 'researcher-turn',
          input: 'look elsewhere',
          clientInputId: 'tablet-child-steer',
        },
        {
          userId: OPERATOR,
          clientOrigin: FROM.kitchenTablet,
          requestCurrent: () => true,
        },
      ),
    ).toMatchObject({ outcome: 'steered' });
    // The child's Station tools answer through its parent chat's caller.
    expect(first.engine.asked.at(-1)).toEqual(narrowed);
    expect(await first.ask('child-chat')).toEqual(narrowed);

    await start(first, 'queued-chat', FROM.host);
    expect((await send(first, 'queued-chat', FROM.host)).elevated).toBe(true);
    // Queued from the tablet, as the inbox stores it.
    const queued = JSON.stringify(
      storableInboxPayload({
        message: 'then this',
        actor: { userId: OPERATOR },
        clientOrigin: FROM.kitchenTablet,
      } satisfies ThreadInboxPayload),
    );
    await first.service.shutdown();
    first.store.close();
    closers.length = 0;

    // After a restart: what a resumed or re-sent turn's tools get is still
    // narrowed, and the queued message still runs narrowed.
    const second = open(home, true);
    expect(await second.ask('steered-chat')).toEqual(narrowed);
    expect(await second.ask('child-chat')).toEqual(narrowed);
    // The engine comes back for the queued chat, as a restart's respawn does.
    await second.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: 'queued-chat',
          provider: 'claude',
          cwd: home,
          metadata: { agentSlug: 'claude' },
        },
      },
      {
        userId: OPERATOR,
        clientOrigin: FROM.station,
        ownerAttribution: 'verified-bound',
      },
      {
        conversationIdentity: {
          conversationId: 'queued-chat',
          environmentId: 'local-environment',
        },
      },
    );
    expect(
      await send(
        second,
        'queued-chat',
        inboxEntryClientOrigin(decodePayload(queued)!),
      ),
    ).toEqual(narrowed);
  });

  test('work an agent started from a narrowed turn stays narrowed for its life, even when the operator sends to it', async () => {
    const world = open(makeTempDir('narrowed-child-'));
    // What `resolveDispatchActor` vouches for a child started by an agent
    // whose own turn was narrowed.
    await start(world, 'child', FROM.station, 'verified-narrowed');
    expect(await send(world, 'child', FROM.station)).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
    expect(await send(world, 'child', FROM.host)).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
  });

  test('a run outside any session (an invoke, a job, a voice session) has the powers of the device it came from', async () => {
    const world = open(makeTempDir('narrowed-run-'));
    const run = (narrowed: boolean, principalId = OPERATOR) =>
      registerStationControlRequestRun({
        principalId,
        ...(narrowed ? { narrowed: true as const } : {}),
      });
    expect(await world.ask(run(false))).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
    expect(await world.ask(run(true))).toEqual({
      elevated: false,
      owner: OPERATOR,
    });
  });

  test('records from before the standing existed behave as on main: an operator chat keeps its powers', async () => {
    const home = makeTempDir('narrowed-legacy-');
    const world = open(home);
    await start(world, 'old-chat', FROM.host);
    // A turn recorded before the stamp: a device origin with no standing.
    world.store.appendEvent({
      eventId: 'old-chat:old-turn',
      provider: 'claude',
      threadId: 'old-chat',
      turnId: 'old-turn',
      createdAt: new Date().toISOString(),
      method: 'turn.started',
      prompt: 'old',
      clientOrigin: origin({ kind: 'device', deviceId: 'old-phone' }),
    } as CanonicalRuntimeEvent);
    expect(await world.ask('old-chat')).toEqual({
      elevated: true,
      owner: OPERATOR,
    });
  });
});
