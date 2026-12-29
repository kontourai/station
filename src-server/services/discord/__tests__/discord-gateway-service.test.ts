import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscordGatewayConfiguration } from '@kontourai/station-contracts/discord';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { activityDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createStandingAgentRoutes } from '../../../routes/orchestration/standing-agents.js';
import { ChatAppCore } from '../../chat-apps/chat-app-core.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { EngineOwnerOnlyError } from '../../orchestration/coding-engine-for-others.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { StandingAgentsService } from '../../orchestration/standing-agents-service.js';
import { discordAnswers } from '../discord-answers.js';
import {
  type DiscordAuthorizationRequest,
  DiscordAuthorizationService,
} from '../discord-authorization.js';
import { DiscordGatewayConfigurationStore } from '../discord-gateway-config-store.js';
import { DiscordGatewayService } from '../discord-gateway-service.js';

class FakeSocket {
  readonly sent: string[] = [];
  private readonly listeners = new Map<
    string,
    Array<(...args: any[]) => void>
  >();

  on(event: string, listener: (...args: any[]) => void): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(): void {
    this.emit('close');
  }

  emit(event: string, ...args: any[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

class FakeEventBus {
  private readonly completed = new Set<string>();
  /** What Station's record says, for a chat with one session. */
  readonly turnEnd = ({
    sessionId,
    turnId,
  }: {
    sessionId: string;
    turnId: string;
  }) =>
    this.completed.has(`${sessionId} ${turnId}`)
      ? ({ kind: 'completed', sessionId } as const)
      : ({ kind: 'open' } as const);
  private listener:
    | ((event: { event: string; data?: Record<string, unknown> }) => void)
    | undefined;

  subscribe(
    listener: (event: {
      event: string;
      data?: Record<string, unknown>;
    }) => void,
  ): () => void {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }

  emitTurnCompleted(
    turnId: string,
    threadId: string,
    outputText: string,
  ): void {
    this.completed.add(`${threadId} ${turnId}`);
    this.listener?.({
      event: SERVER_EVENTS.ORCHESTRATION_EVENT,
      data: {
        event: {
          method: 'turn.completed',
          turnId,
          threadId,
          outputText,
          eventId: `event-${turnId}`,
          provider: 'test',
          createdAt: '2026-08-16T00:00:00.000Z',
        },
      },
    });
  }
}

const silentLogger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: () => silentLogger,
  setLevel: vi.fn(),
  getLevel: () => 'info' as const,
};

const HOME_DIRECTORIES: string[] = [];

function home(): string {
  const directory = mkdtempSync(join(tmpdir(), 'station-discord-gateway-'));
  HOME_DIRECTORIES.push(directory);
  return directory;
}

function configuration(
  overrides: Partial<DiscordGatewayConfiguration> = {},
): DiscordGatewayConfiguration {
  return {
    schemaVersion: 1,
    guilds: [{ guildId: '1'.repeat(18), channelIds: ['2'.repeat(18)] }],
    identities: [],
    ...overrides,
  };
}

function request(
  capability: DiscordAuthorizationRequest['capability'],
): DiscordAuthorizationRequest {
  return {
    discordUserId: '3'.repeat(18),
    guildId: '1'.repeat(18),
    channelId: '2'.repeat(18),
    capability,
  };
}

function emitMessage(
  socket: FakeSocket,
  overrides: Record<string, unknown> = {},
): void {
  socket.emit(
    'message',
    JSON.stringify({
      op: 0,
      t: 'MESSAGE_CREATE',
      d: {
        id: 'message-a',
        content: 'hello Station',
        author: { id: '3'.repeat(18) },
        guild_id: '1'.repeat(18),
        channel_id: '2'.repeat(18),
        ...overrides,
      },
    }),
  );
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  for (const directory of HOME_DIRECTORIES.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  vi.clearAllMocks();
});

describe('Discord authorization', () => {
  test('refuses an unmapped identity differently from a mapped identity without permission', () => {
    const store = new DiscordGatewayConfigurationStore(home());
    store.write(
      configuration({
        identities: [
          {
            discordUserId: '4'.repeat(18),
            stationIdentity: 'human:local:operator',
          },
        ],
      }),
    );
    const authorization = new DiscordAuthorizationService(store);

    expect(authorization.authorize(request('turn:start'))).toEqual({
      allowed: false,
      reason: 'unmapped_identity',
    });
    expect(
      authorization.authorize({
        ...request('turn:start'),
        discordUserId: '4'.repeat(18),
      }),
    ).toEqual({ allowed: false, reason: 'not_permitted' });
  });

  test('reads the mapping on every request so revocation is immediate', () => {
    const store = new DiscordGatewayConfigurationStore(home());
    store.write(
      configuration({
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
          },
        ],
      }),
    );
    const authorization = new DiscordAuthorizationService(store);

    expect(authorization.authorize(request('turn:start'))).toEqual({
      allowed: true,
      stationIdentity: 'human:local:operator',
    });

    store.write(
      configuration({
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
            revokedAt: '2026-08-16T00:00:00.000Z',
          },
        ],
      }),
    );

    expect(authorization.authorize(request('turn:start'))).toEqual({
      allowed: false,
      reason: 'unmapped_identity',
    });
  });

  test('keeps all four capabilities separate and grants nothing by default', () => {
    const store = new DiscordGatewayConfigurationStore(home());
    store.write(
      configuration({
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
          },
          {
            discordUserId: '5'.repeat(18),
            stationIdentity: 'empty-station-user',
          },
        ],
      }),
    );
    const authorization = new DiscordAuthorizationService(store);

    expect(authorization.authorize(request('turn:start')).allowed).toBe(true);
    for (const capability of [
      'turn:stop',
      'transcript:read',
      'project-files:read',
    ] as const) {
      expect(authorization.authorize(request(capability))).toEqual({
        allowed: false,
        reason: 'not_permitted',
      });
    }
    expect(
      authorization.authorize({
        ...request('turn:start'),
        discordUserId: '5'.repeat(18),
      }),
    ).toEqual({ allowed: false, reason: 'not_permitted' });
  });

  test('requires both the project-files capability and an explicit project scope', () => {
    const store = new DiscordGatewayConfigurationStore(home());
    store.write(
      configuration({
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['project-files:read'],
            projectFileProjects: ['project-a'],
          },
        ],
      }),
    );
    const authorization = new DiscordAuthorizationService(store);

    expect(
      authorization.authorize({
        ...request('project-files:read'),
        projectSlug: 'project-a',
      }),
    ).toEqual({ allowed: true, stationIdentity: 'human:local:operator' });
    expect(
      authorization.authorize({
        ...request('project-files:read'),
        projectSlug: 'project-b',
      }),
    ).toEqual({ allowed: false, reason: 'not_permitted' });
  });
});

describe('DiscordGatewayService', () => {
  test('under a managed policy without remote clients, an enabled gateway does not connect and its status gives the managed sentence (#4519)', () => {
    const directory = home();
    new DiscordGatewayConfigurationStore(directory).write(
      configuration({
        enabled: true,
        token: 'test-token',
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
          },
        ],
      }),
    );
    const refusal =
      "Acme's policy manages remote access: only this computer can connect to Station. Contact your administrator for help.";
    const sockets: FakeSocket[] = [];
    const executeForegroundMessage = vi.fn();
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      managedRefusal: refusal,
      executeForegroundMessage,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });

    service.start();

    // No gateway connection means no inbound message can be dispatched.
    expect(sockets).toHaveLength(0);
    expect(executeForegroundMessage).not.toHaveBeenCalled();
    expect(service.getGatewayStatus()).toEqual({
      state: 'unavailable',
      reason: refusal,
    });
    // The same configuration connects without the limit.
    const unmanaged = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    unmanaged.start();
    expect(sockets).toHaveLength(1);
    void unmanaged.stop();
  });

  test('does not open an outbound connection unless configuration explicitly enables it', () => {
    const sockets: FakeSocket[] = [];
    const service = new DiscordGatewayService({
      homeDir: home(),
      logger: silentLogger,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });

    service.start();

    expect(sockets).toHaveLength(0);
    expect(service.getGatewayStatus()).toEqual({
      state: 'not-configured',
      reason: 'Discord is not configured or enabled.',
    });
  });

  test('uses the configured gateway ingress to authorize a message and resumes after reconnect', async () => {
    vi.useFakeTimers();
    const directory = home();
    const configurationStore = new DiscordGatewayConfigurationStore(directory);
    configurationStore.write(
      configuration({
        enabled: true,
        token: 'test-token',
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
          },
        ],
      }),
    );
    const sockets: FakeSocket[] = [];
    const authorizations: unknown[] = [];
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      reconnectDelayMs: 5,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onAuthorization: (result) => authorizations.push(result),
    });

    service.start();
    const first = sockets[0];
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });
    first.emit('open');
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });
    first.emit('message', JSON.stringify({ op: 0, t: 'RESUMED', d: {} }));
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });
    first.emit(
      'message',
      JSON.stringify({ op: 0, t: 'READY', d: { session_id: '' } }),
    );
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });
    first.emit(
      'message',
      JSON.stringify({ op: 10, d: { heartbeat_interval: 1_000 } }),
    );
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });
    expect(JSON.parse(first.sent[0])).toMatchObject({ op: 2 });
    first.emit(
      'message',
      JSON.stringify({
        op: 0,
        s: 7,
        t: 'READY',
        d: {
          session_id: 'gateway-session',
          resume_gateway_url: 'wss://gateway.discord.gg',
        },
      }),
    );
    expect(service.getGatewayStatus()).toMatchObject({ state: 'connected' });
    emitMessage(first);
    await settle();
    expect(authorizations).toEqual([
      { allowed: true, stationIdentity: 'human:local:operator' },
    ]);

    configurationStore.write(
      configuration({
        enabled: true,
        token: 'test-token',
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
            revokedAt: '2026-08-16T00:00:00.000Z',
          },
        ],
      }),
    );
    emitMessage(first, { id: 'message-b' });
    await settle();
    expect(authorizations).toEqual([
      { allowed: true, stationIdentity: 'human:local:operator' },
      { allowed: false, reason: 'unmapped_identity' },
    ]);

    first.close();
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });
    await vi.advanceTimersByTimeAsync(5);
    const second = sockets[1];
    second.emit(
      'message',
      JSON.stringify({ op: 10, d: { heartbeat_interval: 1_000 } }),
    );
    expect(JSON.parse(second.sent[0])).toMatchObject({
      op: 6,
      d: { session_id: 'gateway-session', seq: 7 },
    });
    second.emit('message', JSON.stringify({ op: 0, t: 'RESUMED', d: {} }));
    expect(service.getGatewayStatus()).toMatchObject({ state: 'connected' });
    second.emit('error');
    expect(service.getGatewayStatus()).toMatchObject({ state: 'failed' });

    second.emit('message', JSON.stringify({ op: 9, d: false }));
    await vi.advanceTimersByTimeAsync(5);
    const third = sockets[2];
    third.emit(
      'message',
      JSON.stringify({ op: 10, d: { heartbeat_interval: 1_000 } }),
    );
    expect(JSON.parse(third.sent[0])).toMatchObject({ op: 2 });

    await service.stop();
    expect(service.getGatewayStatus().state).not.toBe('connected');
  });

  function reconnectingGateway(options: {
    reconnectDelayMs: number;
    maxReconnectDelayMs?: number;
    random: () => number;
  }) {
    const directory = home();
    new DiscordGatewayConfigurationStore(directory).write(
      configuration({ enabled: true, token: 'test-token' }),
    );
    const sockets: FakeSocket[] = [];
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      ...options,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    return { service, sockets };
  }

  test.each([4004, 4010, 4011, 4012, 4013, 4014])(
    'stops reconnecting and reports why after fatal close code %i',
    async (code) => {
      vi.useFakeTimers();
      const { service, sockets } = reconnectingGateway({
        reconnectDelayMs: 5,
        random: () => 1,
      });
      service.start();
      sockets[0].emit('close', code);
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(sockets).toHaveLength(1);
      expect(service.getGatewayStatus()).toEqual({
        state: 'failed',
        reason: expect.stringContaining(
          `Discord closed the gateway with code ${code}`,
        ),
      });
      expect(service.getGatewayStatus().reason).toContain(
        'Station stopped reconnecting',
      );
      expect(silentLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`fatal code ${code}`),
      );

      // An explicit restart is the operator's retry; it clears the fatal state.
      await service.stop();
      service.start();
      expect(sockets).toHaveLength(2);
      expect(service.getGatewayStatus().reason).not.toContain(
        'stopped reconnecting',
      );
      await service.stop();
    },
  );

  test('backs off exponentially up to the cap on retryable closes and resets after READY', async () => {
    vi.useFakeTimers();
    const { service, sockets } = reconnectingGateway({
      reconnectDelayMs: 100,
      maxReconnectDelayMs: 400,
      random: () => 1,
    });
    service.start();

    // Retryable close codes (abnormal closure, Discord's unknown error) keep
    // reconnecting, each wait twice the last until the cap.
    const expectedDelays = [100, 200, 400, 400];
    for (const [index, delay] of expectedDelays.entries()) {
      sockets[index].emit('close', index % 2 === 0 ? 1006 : 4000);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets).toHaveLength(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(index + 2);
    }

    sockets[4].emit(
      'message',
      JSON.stringify({ op: 0, t: 'READY', d: { session_id: 'gateway-a' } }),
    );
    expect(service.getGatewayStatus()).toMatchObject({ state: 'connected' });
    sockets[4].emit('close', 1006);
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(6);
    await service.stop();
  });

  test('jitters each reconnect wait between half and all of its backoff step', async () => {
    vi.useFakeTimers();
    const { service, sockets } = reconnectingGateway({
      reconnectDelayMs: 100,
      maxReconnectDelayMs: 400,
      random: () => 0,
    });
    service.start();
    sockets[0].emit('close', 1006);
    await vi.advanceTimersByTimeAsync(49);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    sockets[1].emit('close', 1006);
    await vi.advanceTimersByTimeAsync(99);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);
    await service.stop();
  });

  test('starts only mapped, granted channel-bound turns and records the real dispatch handle for relay', async () => {
    const directory = home();
    new DiscordGatewayConfigurationStore(directory).write(
      configuration({
        enabled: true,
        token: 'test-token',
        sessionBindings: [
          {
            guildId: '1'.repeat(18),
            channelId: '2'.repeat(18),
            sessionId: 'session-a',
          },
        ],
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
          },
          {
            discordUserId: '6'.repeat(18),
            stationIdentity: 'station-ungranted',
          },
        ],
      }),
    );
    const sockets: FakeSocket[] = [];
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      providerTurnId: 'turn-a',
    });
    const delivered: string[] = [];
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      executeForegroundMessage,
      deliverMessage: async ({ content }) => {
        delivered.push(content);
      },
    });

    service.start();
    emitMessage(sockets[0]);
    await settle();
    emitMessage(sockets[0], {
      id: 'message-unmapped',
      author: { id: 'unknown' },
    });
    emitMessage(sockets[0], {
      id: 'message-ungranted',
      author: { id: '6'.repeat(18) },
    });
    await settle();

    expect(executeForegroundMessage).toHaveBeenCalledTimes(1);
    expect(executeForegroundMessage).toHaveBeenCalledWith({
      conversationId: 'session-a',
      message: 'hello Station',
      userId: 'human:local:operator',
      clientTurnId: 'discord:message-a',
    });
    expect(delivered).toEqual([]);
    await service.stop();
  });

  test.each([
    [
      'indeterminate',
      {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
        message: 'private provider detail',
      },
      'Station could not confirm that this turn started. Do not retry automatically.',
    ],
    [
      'refused',
      new Error('private provider detail'),
      'Station could not start this turn.',
    ],
    [
      'owner-only',
      new EngineOwnerOnlyError(),
      "This agent works on the owner's computer and can't be used by others yet.",
    ],
  ])(
    'acknowledges %s dispatch without exposing content or errors',
    async (_kind, failure, expected) => {
      const directory = home();
      new DiscordGatewayConfigurationStore(directory).write(
        configuration({
          enabled: true,
          token: 'test-token',
          sessionBindings: [
            {
              guildId: '1'.repeat(18),
              channelId: '2'.repeat(18),
              sessionId: 'session-a',
            },
          ],
          identities: [
            {
              discordUserId: '3'.repeat(18),
              stationIdentity: 'human:local:operator',
              capabilities: ['turn:start'],
            },
          ],
        }),
      );
      const socket = new FakeSocket();
      const delivered: string[] = [];
      const executeForegroundMessage = vi.fn().mockRejectedValue(failure);
      const service = new DiscordGatewayService({
        homeDir: directory,
        logger: silentLogger,
        socketFactory: () => socket,
        executeForegroundMessage,
        deliverMessage: async ({ content }) => {
          delivered.push(content);
        },
      });
      service.start();
      emitMessage(socket);
      await settle();
      expect(executeForegroundMessage).toHaveBeenCalledTimes(1);
      expect(delivered).toEqual([expected]);
      await service.stop();
    },
  );

  test.each([
    ['the owner by the exact id', 'human:local:operator', true],
    ['another person', 'human:local-account:guest', true],
    ['a bare name', 'operator', false],
    ['the owner in other letters', 'Human:Local:Operator', false],
    ['the owner with a space', ' human:local:operator', false],
    ['another Station', 'station:0f4c', false],
    ['Station itself', 'service:scheduler', false],
  ])(
    'a Discord account linked to %s starts a turn only for a person',
    async (_who, stationIdentity, starts) => {
      const directory = home();
      new DiscordGatewayConfigurationStore(directory).write(
        configuration({
          enabled: true,
          token: 'test-token',
          sessionBindings: [
            {
              guildId: '1'.repeat(18),
              channelId: '2'.repeat(18),
              sessionId: 'session-a',
            },
          ],
          identities: [
            {
              discordUserId: '3'.repeat(18),
              stationIdentity,
              capabilities: ['turn:start'],
            },
          ],
        }),
      );
      const socket = new FakeSocket();
      const delivered: string[] = [];
      const executeForegroundMessage = vi
        .fn()
        .mockResolvedValue({ providerTurnId: 'turn-a' });
      const service = new DiscordGatewayService({
        homeDir: directory,
        logger: silentLogger,
        socketFactory: () => socket,
        executeForegroundMessage,
        deliverMessage: async ({ content }) => {
          delivered.push(content);
        },
      });
      service.start();
      emitMessage(socket);
      await settle();
      expect(executeForegroundMessage).toHaveBeenCalledTimes(starts ? 1 : 0);
      // An id that isn't even well formed is no link: like any unlinked
      // account's, its message gets no answer.
      expect(delivered).toEqual(
        starts || stationIdentity.startsWith(' ')
          ? []
          : [
              'Station does not know the person this Discord account is linked to. Ask the owner to correct the link.',
            ],
      );
      await service.stop();
    },
  );

  test('re-resolves revocation on the next message and retains the Station-persisted binding across reconnect', async () => {
    vi.useFakeTimers();
    const directory = home();
    const store = new DiscordGatewayConfigurationStore(directory);
    const base = configuration({
      enabled: true,
      token: 'test-token',
      sessionBindings: [
        {
          guildId: '1'.repeat(18),
          channelId: '2'.repeat(18),
          sessionId: 'session-a',
        },
      ],
      identities: [
        {
          discordUserId: '3'.repeat(18),
          stationIdentity: 'human:local:operator',
          capabilities: ['turn:start'],
        },
      ],
    });
    store.write(base);
    const sockets: FakeSocket[] = [];
    const eventBus = new FakeEventBus();
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      providerTurnId: 'turn-a',
    });
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      reconnectDelayMs: 5,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      executeForegroundMessage,
      eventBus,
      turnEnd: eventBus.turnEnd,
      deliverMessage: async () => {},
    });

    service.start();
    emitMessage(sockets[0]);
    await settle();
    eventBus.emitTurnCompleted('turn-a', 'session-a', 'completed');
    await settle();
    sockets[0].close();
    await vi.advanceTimersByTimeAsync(5);
    emitMessage(sockets[1], { id: 'message-after-reconnect' });
    await settle();
    expect(executeForegroundMessage.mock.calls[0]?.[0].conversationId).toBe(
      'session-a',
    );
    expect(executeForegroundMessage.mock.calls[1]?.[0].conversationId).toBe(
      'session-a',
    );
    expect(executeForegroundMessage).toHaveBeenCalledTimes(2);

    store.write(
      configuration({
        ...base,
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
            revokedAt: '2026-08-16T00:00:00.000Z',
          },
        ],
      }),
    );
    emitMessage(sockets[1], { id: 'message-revoked' });
    await settle();
    expect(executeForegroundMessage).toHaveBeenCalledTimes(2);
    await service.stop();
  });

  test('projects only an acknowledgement without transcript-read, through the completion event relay', async () => {
    const directory = home();
    new DiscordGatewayConfigurationStore(directory).write(
      configuration({
        enabled: true,
        token: 'test-token',
        sessionBindings: [
          {
            guildId: '1'.repeat(18),
            channelId: '2'.repeat(18),
            sessionId: 'session-a',
          },
        ],
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start'],
          },
        ],
      }),
    );
    const sockets: FakeSocket[] = [];
    const eventBus = new FakeEventBus();
    const delivered: string[] = [];
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      eventBus,
      turnEnd: eventBus.turnEnd,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      executeForegroundMessage: async () => ({ providerTurnId: 'turn-a' }),
      readTranscript: () => 'private transcript content',
      deliverMessage: async ({ content }) => {
        delivered.push(content);
      },
    });

    service.start();
    emitMessage(sockets[0]);
    await settle();
    eventBus.emitTurnCompleted(
      'turn-a',
      'session-a',
      'private transcript content',
    );
    await settle();

    expect(delivered).toEqual([
      `Station completed the turn. View it in Station: ${activityDeepLink({ sessionId: 'session-a' })}`,
    ]);
    expect(delivered.join('\n')).not.toContain('private transcript content');
    await service.stop();
  });

  test('delivers complete chunks and refuses concurrent channel turns without using the device-local queue', async () => {
    const directory = home();
    new DiscordGatewayConfigurationStore(directory).write(
      configuration({
        enabled: true,
        token: 'test-token',
        sessionBindings: [
          {
            guildId: '1'.repeat(18),
            channelId: '2'.repeat(18),
            sessionId: 'session-a',
          },
        ],
        identities: [
          {
            discordUserId: '3'.repeat(18),
            stationIdentity: 'human:local:operator',
            capabilities: ['turn:start', 'transcript:read'],
          },
        ],
      }),
    );
    const sockets: FakeSocket[] = [];
    const eventBus = new FakeEventBus();
    const delivered: string[] = [];
    let resolveDispatch:
      | ((value: { providerTurnId: string }) => void)
      | undefined;
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      eventBus,
      turnEnd: eventBus.turnEnd,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      executeForegroundMessage: () =>
        new Promise((resolve) => {
          resolveDispatch = resolve;
        }),
      readTranscript: () => `${'A complete sentence. '.repeat(200)}`,
      deliverMessage: async ({ content }) => {
        delivered.push(content);
        return { externalMessageId: '8'.repeat(18) };
      },
    });

    service.start();
    emitMessage(sockets[0]);
    await settle();
    emitMessage(sockets[0], { id: 'message-concurrent' });
    await settle();
    expect(delivered).toEqual([
      'A Station turn is already running for this channel. Please wait for it to finish.',
    ]);

    resolveDispatch?.({ providerTurnId: 'turn-a' });
    await settle();
    eventBus.emitTurnCompleted('turn-a', 'session-a', 'ignored event output');
    await settle();
    await settle();
    expect(delivered).toHaveLength(4);
    expect(delivered.slice(1).join('')).toBe(
      'A complete sentence. '.repeat(200),
    );
    expect(delivered.slice(1).every((chunk) => chunk.length <= 2_000)).toBe(
      true,
    );
    await service.stop();
  });
});

test('Reach from requires a bound, enabled channel and linked owner for Discord delivery', async () => {
  const directory = home();
  const { guildId, channelId, discordUserId } = request('turn:start');
  const conversationId = 'standing-agent-home';
  const userId = 'human:local:owner';
  const channel = { kind: 'discord', id: `${guildId}/${channelId}` };
  const settings = new DiscordGatewayConfigurationStore(directory);
  settings.write(
    configuration({
      enabled: true,
      token: 'test-discord-token',
      sessionBindings: [{ guildId, channelId, sessionId: conversationId }],
      identities: [
        {
          discordUserId,
          stationIdentity: userId,
          capabilities: ['turn:start', 'transcript:read'],
        },
        {
          discordUserId: '4'.repeat(18),
          stationIdentity: 'human:local:other',
          capabilities: ['turn:start'],
        },
      ],
    }),
  );
  const core = new ChatAppCore(directory);
  const socket = new FakeSocket();
  const bus = new FakeEventBus();
  const executeForegroundMessage = vi
    .fn(async () => ({ providerTurnId: 'reached-turn' }))
    .mockResolvedValueOnce({
      providerTurnId: 'turn-with-unavailable-admission',
    })
    .mockResolvedValueOnce({ providerTurnId: 'turn-in-original-project' });
  const deliverMessage = vi.fn(async () => ({
    externalMessageId: 'discord-reply',
  }));
  const gateway = new DiscordGatewayService({
    homeDir: directory,
    logger: silentLogger,
    socketFactory: () => socket,
    eventBus: bus,
    turnEnd: bus.turnEnd,
    executeForegroundMessage,
    deliverMessage,
    readTranscript: () => 'The requested summary.',
  });
  const registry = new FeaturePreviewRegistry(directory, silentLogger);
  const preview = registry.bind({
    id: 'standing-agents',
    label: 'Standing Agents',
    description: 'Standing Agent test.',
  });
  let projectId = 'original-project';
  const service = new StandingAgentsService({
    homeDir: directory,
    enabled: () =>
      preview.select({ enabled: () => true, disabled: () => false }),
    scheduler: () => undefined,
    peers: () => [],
    homeProject: (chat, owner) =>
      chat === conversationId && owner === userId ? projectId : undefined,
    chatHasFullAccess: () => false,
    channels: (chat, owner) => gateway.standingAgentChannels(chat, owner),
    start: async () => {
      throw new Error('Existing home chat');
    },
  });
  const admission = vi.fn(service.channelAdmission.bind(service));
  gateway.setStandingAgentAdmission(admission);
  const routes = new Hono().route(
    '/',
    createStandingAgentRoutes({
      preview,
      service,
      logger: silentLogger,
      person: () => ({
        userId,
        mayRead: () => true,
        mayMutate: (chat) => chat === conversationId,
      }),
      operator: (req) => req.headers.get('x-test-operator') === 'yes',
    }),
  );
  const change = (
    path: string,
    method: string,
    body: object,
    operator = true,
  ) =>
    routes.request(path, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-test-operator': operator ? 'yes' : 'no',
      },
      body: JSON.stringify(body),
    });
  const logged = () => core.deliveryLog();
  const kill = (disabled: boolean) =>
    core.setKillSwitch(
      {
        app: 'discord',
        disabled,
        updatedByPrincipalId: userId,
        updatedAt: new Date().toISOString(),
      },
      () => true,
    );
  await registry.setEnabled('standing-agents', true);
  const created = await change('/', 'POST', {
    name: 'Reachable Agent',
    agentSlug: 'station',
    instructions: '',
    host: { kind: 'local' },
    conversationId,
  });
  expect(created.status).toBe(201);
  const {
    data: { id },
  } = (await created.json()) as { data: { id: string } };
  const path = `/${id}/channels`;

  gateway.start();
  try {
    emitMessage(socket);
    await settle();
    expect(logged()).toEqual([]);
    expect(executeForegroundMessage).not.toHaveBeenCalled();
    expect((await change(path, 'POST', channel, false)).status).toBe(403);
    expect(
      (await change(path, 'POST', { ...channel, id: 'unknown' })).status,
    ).toBe(403);
    kill(true);
    const disabled = await change(path, 'POST', channel);
    expect(disabled.status).toBe(403);
    expect(await disabled.json()).toMatchObject({ code: 'channel_disabled' });
    expect(service.read(userId, id).channels).toEqual([]);
    expect(service.channelKnowledgeScope(conversationId)).toBeUndefined();

    kill(false);
    expect((await change(path, 'POST', channel)).status).toBe(200);
    emitMessage(socket, { author: { id: '4'.repeat(18) } });
    await settle();
    await registry.setEnabled('standing-agents', false);
    expect(service.channelKnowledgeScope(conversationId)).toEqual({
      projectId: 'original-project',
    });
    emitMessage(socket);
    await settle();
    await registry.setEnabled('standing-agents', true);
    kill(true);
    emitMessage(socket);
    await settle();
    expect(executeForegroundMessage).not.toHaveBeenCalled();
    expect(logged()).toEqual([]);
    expect(deliverMessage).not.toHaveBeenCalled();

    kill(false);
    emitMessage(socket);
    await vi.waitFor(() =>
      expect(logged()).toMatchObject([{ outcome: { state: 'delivered' } }]),
    );
    expect(executeForegroundMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        conversationId,
        userId,
        message: 'hello Station',
      }),
    );
    admission.mockImplementationOnce(() => {
      throw new Error('Standing Agent admission temporarily unavailable');
    });
    bus.emitTurnCompleted(
      'turn-with-unavailable-admission',
      conversationId,
      'The requested summary.',
    );
    await settle();
    expect(deliverMessage).not.toHaveBeenCalled();
    emitMessage(socket, { id: 'after-admission-recovers' });
    await settle();
    expect(executeForegroundMessage).toHaveBeenCalledTimes(2);
    expect(logged()).toMatchObject([
      { outcome: { state: 'delivered' } },
      { outcome: { state: 'delivered' } },
    ]);
    projectId = 'replacement-project';
    bus.emitTurnCompleted(
      'turn-in-original-project',
      conversationId,
      'The requested summary.',
    );
    emitMessage(socket, { id: 'after-project-changes' });
    await settle();
    expect(executeForegroundMessage).toHaveBeenCalledTimes(2);
    expect(deliverMessage).not.toHaveBeenCalled();
    expect(logged()).toHaveLength(2);

    projectId = 'original-project';
    emitMessage(socket, { id: 'original-project-restored' });
    await settle();
    expect(executeForegroundMessage).toHaveBeenCalledTimes(3);
    expect((await change(path, 'DELETE', channel)).status).toBe(200);
    expect(service.channelKnowledgeScope(conversationId)).toBeUndefined();
    bus.emitTurnCompleted(
      'reached-turn',
      conversationId,
      'The requested summary.',
    );
    emitMessage(socket, { id: 'after-unbind' });
    await settle();
    expect(executeForegroundMessage).toHaveBeenCalledTimes(3);
    expect(deliverMessage).not.toHaveBeenCalled();
    expect(logged()).toHaveLength(3);
  } finally {
    await gateway.stop();
  }
});

// Registered after the folders' clean-up, so it runs before they go.
const toClose: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of toClose.splice(0)) await close();
});

/**
 * A channel's chat with Station's own records and readers: `chat` went on in
 * `chat-next`, as after an engine that ended. Only the socket is a stand-in.
 */
function recordedChat() {
  const directory = home();
  new DiscordGatewayConfigurationStore(directory).write(
    configuration({
      enabled: true,
      token: 'test-token',
      sessionBindings: [
        {
          guildId: '1'.repeat(18),
          channelId: '2'.repeat(18),
          sessionId: 'chat',
        },
      ],
      identities: [
        {
          discordUserId: '3'.repeat(18),
          stationIdentity: 'human:local:operator',
          capabilities: ['turn:start', 'transcript:read'],
        },
      ],
    }),
  );
  const store = new EventStore(join(directory, 'events.sqlite'));
  const chats = new OrchestrationService({
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  } as never);
  let second = 0;
  const append = (threadId: string, event: Record<string, unknown>) =>
    store.appendEvent({
      eventId: `event-${++second}`,
      threadId,
      provider: 'claude',
      createdAt: new Date(1_800_000_000_000 + second * 1000).toISOString(),
      ...event,
    } as never);
  const begin = (threadId: string) => {
    const at = new Date(1_800_000_000_000).toISOString();
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt: at,
      updatedAt: at,
    });
    append(threadId, {
      method: 'session.started',
      sessionId: threadId,
      metadata: { userId: 'human:local:operator' },
    });
  };
  begin('chat');
  store.reserveNextConversationSession({
    conversationId: 'chat',
    predecessorSessionId: 'chat',
    proposedSessionId: 'chat-next',
    createdAt: new Date(1_800_000_000_000).toISOString(),
  });
  begin('chat-next');
  begin('another-chat');
  const turn = (
    threadId: string,
    turnId: string,
    end: 'turn.completed' | 'turn.aborted' | undefined,
    words = '',
  ) => {
    append(threadId, { method: 'turn.started', turnId, prompt: 'hello' });
    if (words)
      append(threadId, {
        method: 'content.text-delta',
        turnId,
        itemId: `${turnId}-text`,
        delta: words,
      });
    if (end)
      append(threadId, {
        method: end,
        turnId,
        ...(end === 'turn.completed'
          ? { outputText: words, finishReason: 'stop' }
          : { reason: 'stopped' }),
      });
  };
  toClose.push(async () => {
    await chats.shutdown();
    store.close();
  });
  const eventBus = new FakeEventBus();
  const delivered: string[] = [];
  let sends = 0;
  /** What the engine has done by the time the send returns. */
  let meanwhile: (turnId: string) => void = () => {};
  const open = () => {
    const sockets: FakeSocket[] = [];
    const service = new DiscordGatewayService({
      homeDir: directory,
      logger: silentLogger,
      eventBus,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      executeForegroundMessage: async () => {
        const providerTurnId = `turn-${++sends}`;
        meanwhile(providerTurnId);
        return { providerTurnId };
      },
      ...discordAnswers(store, chats),
      deliverMessage: async ({ content }) => {
        delivered.push(content);
        return { externalMessageId: '8'.repeat(18) };
      },
    });
    service.start();
    toClose.unshift(() => service.stop());
    return {
      service,
      say: (id: string) => emitMessage(sockets[0], { id }),
    };
  };
  return {
    ...{ append, turn, eventBus, delivered, open },
    during: (act: (turnId: string) => void) => {
      meanwhile = act;
    },
    sends: () => sends,
  };
}

describe('the answer a channel waits for', () => {
  test('is the one of the session that wrote it, when the chat went on in another', async () => {
    const chat = recordedChat();
    const { say } = chat.open();
    say('message-1');
    await vi.waitFor(() => expect(chat.sends()).toBe(1));
    chat.turn(
      'chat-next',
      'turn-1',
      'turn.completed',
      'The ferry leaves at 8.',
    );
    chat.eventBus.emitTurnCompleted('turn-1', 'chat-next', '');
    await vi.waitFor(() =>
      expect(chat.delivered).toEqual(['The ferry leaves at 8.']),
    );
  });

  test('is never the one of another chat whose turn has the same number', async () => {
    const chat = recordedChat();
    const { say } = chat.open();
    say('message-1');
    await vi.waitFor(() => expect(chat.sends()).toBe(1));
    chat.turn('another-chat', 'turn-1', 'turn.completed', 'Not for here.');
    chat.eventBus.emitTurnCompleted('turn-1', 'another-chat', 'Not for here.');
    await settle();
    expect(chat.delivered).toEqual([]);
    chat.turn('chat-next', 'turn-1', 'turn.completed', 'The ferry is late.');
    chat.eventBus.emitTurnCompleted('turn-1', 'chat-next', '');
    await vi.waitFor(() =>
      expect(chat.delivered).toEqual(['The ferry is late.']),
    );
  });

  test.each(['before', 'after'] as const)(
    'arrives when it ended %s Station knew that the channel waits, and the next message runs',
    async (when) => {
      const chat = recordedChat();
      const { say } = chat.open();
      const answer = (turnId: string) =>
        chat.turn('chat-next', turnId, 'turn.completed', `Answer ${turnId}`);
      // Nobody tells the gateway: its record is all it has.
      if (when === 'before') chat.during(answer);
      say('message-1');
      await vi.waitFor(() => expect(chat.sends()).toBe(1));
      if (when === 'after') answer('turn-1');
      else
        await vi.waitFor(() =>
          expect(chat.delivered).toEqual(['Answer turn-1']),
        );
      say('message-2');
      await vi.waitFor(() => expect(chat.sends()).toBe(2));
      expect(chat.delivered[0]).toBe('Answer turn-1');
      expect(chat.delivered.join()).not.toContain('already running');
    },
  );

  test('one that Station missed while it was off arrives when it starts, and only once', async () => {
    const chat = recordedChat();
    const before = chat.open();
    before.say('message-1');
    await vi.waitFor(() => expect(chat.sends()).toBe(1));
    await before.service.stop();
    chat.turn(
      'chat-next',
      'turn-1',
      'turn.completed',
      'The ferry leaves at 8.',
    );
    chat.open();
    await vi.waitFor(() =>
      expect(chat.delivered).toEqual(['The ferry leaves at 8.']),
    );
    chat.eventBus.emitTurnCompleted('turn-1', 'chat-next', '');
    await settle();
    expect(chat.delivered).toHaveLength(1);
  });

  test('one that never comes is said so, and the channel is free again; an open one keeps it busy', async () => {
    const chat = recordedChat();
    const { say } = chat.open();
    say('message-1');
    await vi.waitFor(() => expect(chat.sends()).toBe(1));
    chat.turn('chat-next', 'turn-1', undefined);
    // Codex goes on by itself after this one.
    chat.append('chat-next', {
      provider: 'codex',
      method: 'runtime.error',
      turnId: 'turn-1',
      message: 'Reconnecting',
      retriable: true,
    });
    say('message-2');
    await vi.waitFor(() =>
      expect(chat.delivered).toEqual([
        'A Station turn is already running for this channel. Please wait for it to finish.',
      ]),
    );
    chat.turn('chat-next', 'turn-1', 'turn.aborted');
    say('message-3');
    await vi.waitFor(() => expect(chat.sends()).toBe(2));
    expect(chat.delivered.slice(1)).toEqual([
      "This answer didn't finish. Ask again.",
    ]);
  });
});
