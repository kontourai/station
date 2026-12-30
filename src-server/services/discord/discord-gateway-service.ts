import { randomUUID } from 'node:crypto';
import {
  CHAT_REPLY_MAX_CHUNKS,
  type ChatDeliveryLogEntry,
} from '@kontourai/station-contracts/chat-app';
import type {
  DiscordChannelSessionBinding,
  DiscordGatewayConfiguration,
} from '@kontourai/station-contracts/discord';
import {
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  OWNER_ANSWERS_FIRST_CODE,
} from '@kontourai/station-contracts/orchestration';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import type { StandingAgentChannelOption } from '@kontourai/station-contracts/standing-agents';
import { activityDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import WebSocket from 'ws';
import { discordGatewayEvents } from '../../telemetry/metrics.js';
import { isRecord } from '../../utils/is-record.js';
import type { Logger } from '../../utils/logger.js';
import { ChatAppCore, splitChatText } from '../chat-apps/chat-app-core.js';
import { isOperatorOwner } from '../identity/operator-owner.js';
import { principalKind } from '../identity/principal-kinds.js';
import { canonicalTerminalOutcome } from '../orchestration/canonical-terminal-outcome.js';
import {
  ENGINE_OWNER_ONLY_CODE,
  ENGINE_OWNER_ONLY_REASON,
} from '../orchestration/coding-engine-for-others.js';
import type { StandingAgentsService } from '../orchestration/standing-agents-service.js';
import type { TurnEnd } from './discord-answers.js';
import type { DiscordAuthorizationResult } from './discord-authorization.js';
import { DiscordAuthorizationService } from './discord-authorization.js';
import {
  DiscordGatewayConfigurationError,
  DiscordGatewayConfigurationStore,
  findDiscordChannelSessionBinding,
} from './discord-gateway-config-store.js';
import {
  type DiscordTurnRelay,
  DiscordTurnRelayStore,
} from './discord-turn-relay-store.js';

const DISCORD_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const DISCORD_GUILD_MESSAGES_INTENT = 1 << 9;
/**
 * Close codes after which Discord will refuse every retry until the operator
 * changes the token, intents or shard settings. Reconnecting only burns
 * identify attempts against Discord's rate limit, so the gateway stops (#3908).
 */
const DISCORD_FATAL_CLOSE_CODES: ReadonlyMap<number, string> = new Map([
  [4004, 'authentication failed'],
  [4010, 'invalid shard'],
  [4011, 'sharding required'],
  [4012, 'invalid API version'],
  [4013, 'invalid intents'],
  [4014, 'disallowed intents'],
]);
const DEFAULT_MAX_RECONNECT_DELAY_MS = 60_000;
const channelRef = (guildId: string, channelId: string) => ({
  kind: 'discord',
  id: `${guildId}/${channelId}`,
});

interface GatewaySocket {
  on(
    event: 'open' | 'close' | 'error' | 'message',
    listener: (...args: any[]) => void,
  ): this;
  send(payload: string): void;
  close(): void;
}

interface DiscordGatewayServiceOptions {
  homeDir: string;
  logger: Logger;
  chatApps?: ChatAppCore;
  /**
   * #4519: the managed sentence when the policy allows no remote clients.
   * Discord messages are commands from people off this machine, even over an
   * outbound connection, so the gateway does not connect and its status
   * says why. Configuration is kept; removing the limit restores it.
   */
  managedRefusal?: string;
  socketFactory?: (url: string) => GatewaySocket;
  /** Base delay before the first reconnect; it doubles per failed attempt. */
  reconnectDelayMs?: number;
  /** Upper bound for the exponential reconnect delay. */
  maxReconnectDelayMs?: number;
  /** Jitter source in [0, 1); tests inject a fixed value. */
  random?: () => number;
  onAuthorization?: (result: DiscordAuthorizationResult) => void;
  /**
   * The same foreground orchestration entrypoint used by interactive callers.
   * Runtime composition supplies `continueExecutionTargetMessage`, which
   * resolves the bound Station session's persisted execution target before it
   * enters `executeForegroundMessage`.
   */
  executeForegroundMessage?: (input: {
    conversationId: string;
    message: string;
    userId: string;
    clientTurnId: string;
  }) => Promise<{ providerTurnId: string }>;
  /**
   * Reads the canonical Station transcript projection for one completed turn,
   * from the session that answered.
   */
  readTranscript?: (input: { sessionId: string; turnId: string }) => string;
  /**
   * How a turn of the chat the channel is connected to ended. Without it no
   * answer is sent.
   */
  turnEnd?: (turn: { sessionId: string; turnId: string }) => TurnEnd;
  deliverMessage?: (input: {
    token: string;
    channelId: string;
    content: string;
  }) => Promise<void | { externalMessageId: string }>;
  eventBus?: {
    subscribe(
      listener: (event: {
        event: string;
        data?: Record<string, unknown>;
      }) => void,
    ): () => void;
  };
}

type GatewayEnvelope = {
  op?: unknown;
  d?: unknown;
  s?: unknown;
  t?: unknown;
};

export type DiscordGatewayStatus = {
  state: 'connected' | 'not-configured' | 'unavailable' | 'failed';
  reason: string;
};

function recordGatewayEvent(outcome: string): void {
  try {
    discordGatewayEvents.add(1, { outcome });
  } catch {
    // Metrics must never affect connection or authorization behavior.
  }
}

function gatewayResumeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'wss:' || url.hostname !== 'gateway.discord.gg') {
      return undefined;
    }
    url.searchParams.set('v', '10');
    url.searchParams.set('encoding', 'json');
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Whether a linked identity names a person: the owner by the exact id, or
 * somebody else by theirs. The configuration takes any text. A bare name reads
 * as the owner's in older records, and `station:` as another Station with its
 * own rules, so neither may start anything from a channel.
 */
function namesSomebodyHere(stationIdentity: string): boolean {
  return (
    isOperatorOwner(stationIdentity) ||
    principalKind(stationIdentity) === 'person'
  );
}

const ANSWER_UNFINISHED = "This answer didn't finish. Ask again.";

/**
 * Resumable Discord transport over Station's durable messaging authority.
 * Session writes still enter through the foreground orchestration seam.
 */
export class DiscordGatewayService {
  private readonly configurationStore: DiscordGatewayConfigurationStore;
  private readonly authorization: DiscordAuthorizationService;
  private readonly core: ChatAppCore;
  private readonly socketFactory: (url: string) => GatewaySocket;
  private readonly reconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly random: () => number;
  private reconnectAttempt = 0;
  private fatalClose: { code: number; reason: string } | undefined;
  private readonly relayStore: DiscordTurnRelayStore;
  private readonly dispatchingSessions = new Set<string>();
  private standingAdmission?: StandingAgentsService['channelAdmission'];
  private unsubscribeEvents: (() => void) | undefined;
  private socket: GatewaySocket | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private sessionId: string | undefined;
  private resumeGatewayUrl: string | undefined;
  private sequence: number | undefined;
  private token: string | undefined;
  private gatewayState: 'stopped' | 'connecting' | 'connected' | 'failed' =
    'stopped';

  constructor(private readonly options: DiscordGatewayServiceOptions) {
    this.configurationStore = new DiscordGatewayConfigurationStore(
      options.homeDir,
    );
    this.core = options.chatApps ?? new ChatAppCore(options.homeDir);
    this.authorization = new DiscordAuthorizationService(
      this.configurationStore,
      this.core,
    );
    this.relayStore = new DiscordTurnRelayStore(options.homeDir);
    // CodeQL keys this line's grandfathered js/request-forgery baseline entry
    // (#688) on the text from here through the next line, so keep both as is.
    this.socketFactory = options.socketFactory ?? ((url) => new WebSocket(url));
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1_000;
    this.maxReconnectDelayMs = Math.max(
      this.reconnectDelayMs,
      options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS,
    );
    this.random = options.random ?? Math.random;
  }

  setStandingAgentAdmission(admit: StandingAgentsService['channelAdmission']) {
    this.standingAdmission = admit;
  }

  standingAgentChannels(conversationId: string, userId: string) {
    const config = this.configurationStore.read();
    const binding = config.sessionBindings?.find(
      (row) => row.sessionId === conversationId,
    );
    if (!binding) return [];
    const { guildId, channelId } = binding;
    const state: StandingAgentChannelOption['state'] =
      !config.enabled ||
      !config.token ||
      this.options.managedRefusal ||
      this.core.isBuiltinDisabled('discord')
        ? 'disabled'
        : (config.identities ?? []).some(
              ({ discordUserId, stationIdentity }) =>
                stationIdentity === userId &&
                this.core.readDiscordAuthorization(config, {
                  discordUserId,
                  guildId,
                  channelId,
                  capability: 'turn:start',
                  expectedSessionId: conversationId,
                }).allowed,
            )
          ? 'available'
          : 'unauthorized';
    return [
      {
        ...channelRef(guildId, channelId),
        label: `Discord · ${channelId}`,
        state,
      },
    ];
  }

  private checkStandingAgent(
    config: DiscordGatewayConfiguration,
    binding: DiscordChannelSessionBinding,
    discordUserId: string,
    capability: 'turn:start' | 'transcript:read',
    expectedAgentId?: string,
  ) {
    if (!this.standingAdmission)
      return expectedAgentId
        ? { kind: 'refused' as const }
        : { kind: 'ordinary' as const };
    const authorization =
      config.enabled && config.token && !this.options.managedRefusal
        ? this.core.readDiscordAuthorization(config, {
            discordUserId,
            guildId: binding.guildId,
            channelId: binding.channelId,
            capability,
            expectedSessionId: binding.sessionId,
          })
        : undefined;
    const result = this.standingAdmission(
      binding.sessionId,
      channelRef(binding.guildId, binding.channelId),
      authorization?.allowed ? authorization.stationIdentity : '',
      expectedAgentId,
    );
    if (result.kind !== 'allowed') return result;
    return authorization?.allowed
      ? { ...result, stationIdentity: authorization.stationIdentity }
      : { kind: 'refused' as const };
  }

  start(): void {
    if (!this.stopped && this.socket) return;
    this.stopped = false;
    this.fatalClose = undefined;
    this.reconnectAttempt = 0;
    let configuration: DiscordGatewayConfiguration;
    try {
      configuration = this.configurationStore.read();
    } catch (error) {
      if (error instanceof DiscordGatewayConfigurationError) {
        this.gatewayState = 'failed';
        this.options.logger.warn(
          'Discord gateway configuration is unavailable',
        );
        recordGatewayEvent('policy_unavailable');
        return;
      }
      throw error;
    }
    if (configuration.enabled !== true || !configuration.token) {
      this.gatewayState = 'stopped';
      recordGatewayEvent('disabled');
      return;
    }
    if (this.options.managedRefusal) {
      this.gatewayState = 'stopped';
      this.options.logger.warn(
        'Discord gateway not started: the managed policy allows no remote clients',
      );
      recordGatewayEvent('managed_policy_refused');
      return;
    }
    try {
      const snapshot = JSON.stringify(configuration);
      this.core.importLegacyDiscord(
        configuration,
        () => JSON.stringify(this.configurationStore.read()) === snapshot,
      );
      if (this.core.isBuiltinDisabled('discord')) {
        recordGatewayEvent('disabled');
        return;
      }
    } catch (error) {
      this.options.logger.warn(
        error instanceof Error &&
          error.message ===
            'Legacy Discord import contains unrepresentable configuration'
          ? error.message
          : 'Discord gateway configuration is unavailable',
      );
      recordGatewayEvent('policy_unavailable');
      return;
    }
    this.token = configuration.token;
    this.subscribeToOrchestrationEvents();
    void this.settleRelays();
    this.connect(this.resumeGatewayUrl ?? DISCORD_GATEWAY_URL);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.gatewayState = 'stopped';
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.reconnectTimer = undefined;
    this.heartbeatTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.token = undefined;
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = undefined;
    if (socket) socket.close();
  }

  getGatewayStatus(): DiscordGatewayStatus {
    try {
      const configuration = this.configurationStore.read();
      if (configuration.enabled !== true || !configuration.token)
        return {
          state: 'not-configured',
          reason: 'Discord is not configured or enabled.',
        };
      if (this.options.managedRefusal)
        return { state: 'unavailable', reason: this.options.managedRefusal };
      if (this.token && configuration.token !== this.token)
        return {
          state: 'unavailable',
          reason: 'Discord gateway must restart to apply its configuration.',
        };
    } catch {
      return {
        state: 'failed',
        reason: 'Discord gateway configuration is unavailable.',
      };
    }
    if (this.gatewayState === 'connected')
      return {
        state: 'connected',
        reason:
          'Discord gateway is connected; channel and identity authorization still apply.',
      };
    if (this.fatalClose)
      return {
        state: 'failed',
        reason: `Discord closed the gateway with code ${this.fatalClose.code} (${this.fatalClose.reason}); Station stopped reconnecting. Fix the Discord bot configuration, then restart Station.`,
      };
    if (this.gatewayState === 'failed')
      return { state: 'failed', reason: 'Discord gateway connection failed.' };
    return { state: 'failed', reason: 'Discord gateway is not connected.' };
  }

  private connect(url: string): void {
    // The URL is deliberately constant or server-provided resume state and is
    // never logged: operational logs must not become a second secret store.
    const socket = this.socketFactory(url);
    this.socket = socket;
    this.gatewayState = 'connecting';
    socket.on('open', () => recordGatewayEvent('connected'));
    socket.on('message', (raw) => {
      if (this.socket === socket) {
        try {
          const envelope = JSON.parse(String(raw)) as GatewayEnvelope;
          if (
            envelope.op === 0 &&
            ((envelope.t === 'READY' &&
              isRecord(envelope.d) &&
              typeof envelope.d.session_id === 'string' &&
              envelope.d.session_id.length > 0) ||
              (envelope.t === 'RESUMED' && !!this.sessionId))
          ) {
            this.gatewayState = 'connected';
            this.reconnectAttempt = 0;
          }
        } catch {
          // The message handler owns invalid-envelope diagnostics.
        }
      }
      this.handleMessage(raw);
    });
    socket.on('error', () => {
      if (this.socket === socket) this.gatewayState = 'failed';
      this.options.logger.warn('Discord gateway connection error');
      recordGatewayEvent('connection_error');
    });
    socket.on('close', (code?: unknown) =>
      this.handleClose(socket, typeof code === 'number' ? code : undefined),
    );
  }

  private handleClose(socket: GatewaySocket, code: number | undefined): void {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.gatewayState = this.stopped ? 'stopped' : 'connecting';
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    if (this.stopped) return;
    const fatalReason =
      code === undefined ? undefined : DISCORD_FATAL_CLOSE_CODES.get(code);
    if (code !== undefined && fatalReason) {
      this.gatewayState = 'failed';
      this.fatalClose = { code, reason: fatalReason };
      this.sessionId = undefined;
      this.resumeGatewayUrl = undefined;
      this.sequence = undefined;
      this.options.logger.warn(
        `Discord gateway closed with fatal code ${code} (${fatalReason}); not reconnecting`,
      );
      recordGatewayEvent('fatal_close');
      return;
    }
    recordGatewayEvent('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.stopped)
        this.connect(this.resumeGatewayUrl ?? DISCORD_GATEWAY_URL);
    }, this.nextReconnectDelayMs());
    this.reconnectTimer.unref?.();
  }

  /**
   * Capped exponential backoff with equal jitter: the wait lies between half
   * and all of `base * 2^attempt`, bounded by the cap. A READY or RESUMED
   * dispatch resets the attempt count.
   */
  private nextReconnectDelayMs(): number {
    const ceiling = Math.min(
      this.maxReconnectDelayMs,
      this.reconnectDelayMs * 2 ** Math.min(this.reconnectAttempt, 30),
    );
    this.reconnectAttempt += 1;
    const jitter = Math.min(Math.max(this.random(), 0), 1);
    return Math.round(ceiling / 2 + (ceiling / 2) * jitter);
  }

  private handleMessage(raw: unknown): void {
    let envelope: GatewayEnvelope;
    try {
      envelope = JSON.parse(String(raw)) as GatewayEnvelope;
    } catch {
      this.options.logger.warn('Discord gateway sent an invalid message');
      recordGatewayEvent('invalid_message');
      return;
    }
    if (typeof envelope.s === 'number') this.sequence = envelope.s;
    if (envelope.op === 10) {
      this.handleHello(envelope.d);
      return;
    }
    if (envelope.op === 7) {
      this.socket?.close();
      return;
    }
    if (envelope.op === 9) {
      this.sessionId = undefined;
      this.resumeGatewayUrl = undefined;
      this.sequence = undefined;
      this.socket?.close();
      return;
    }
    if (envelope.t === 'READY') this.rememberReady(envelope.d);
    if (envelope.t === 'MESSAGE_CREATE')
      void this.handleInboundMessage(envelope.d).catch(() => {
        this.options.logger.warn('Discord message handling failed');
        recordGatewayEvent('policy_unavailable');
      });
  }

  private handleHello(payload: unknown): void {
    if (!isRecord(payload) || typeof payload.heartbeat_interval !== 'number') {
      this.options.logger.warn('Discord gateway HELLO was invalid');
      recordGatewayEvent('invalid_hello');
      return;
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(
      () => this.send({ op: 1, d: this.sequence ?? null }),
      payload.heartbeat_interval,
    );
    this.heartbeatTimer.unref?.();
    if (this.sessionId && this.sequence !== undefined) {
      this.send({
        op: 6,
        d: {
          token: this.token,
          session_id: this.sessionId,
          seq: this.sequence,
        },
      });
      return;
    }
    this.send({
      op: 2,
      d: {
        token: this.token,
        intents: DISCORD_GUILD_MESSAGES_INTENT,
        properties: {
          os: process.platform,
          browser: 'station',
          device: 'station',
        },
      },
    });
  }

  private send(payload: unknown): void {
    try {
      this.socket?.send(JSON.stringify(payload));
    } catch {
      this.options.logger.warn('Discord gateway send failed');
      recordGatewayEvent('send_error');
    }
  }

  private rememberReady(payload: unknown): void {
    if (!isRecord(payload)) return;
    if (typeof payload.session_id === 'string')
      this.sessionId = payload.session_id;
    if (typeof payload.resume_gateway_url === 'string') {
      this.resumeGatewayUrl = gatewayResumeUrl(payload.resume_gateway_url);
    }
  }

  private async handleInboundMessage(payload: unknown): Promise<void> {
    if (!isRecord(payload) || !isRecord(payload.author)) return;
    if (
      typeof payload.author.id !== 'string' ||
      typeof payload.guild_id !== 'string' ||
      typeof payload.channel_id !== 'string' ||
      typeof payload.id !== 'string' ||
      typeof payload.content !== 'string' ||
      payload.content.trim().length === 0 ||
      payload.author.bot === true
    ) {
      return;
    }
    let binding: DiscordChannelSessionBinding | undefined;
    let standingAgentId: string | undefined;
    let result: DiscordAuthorizationResult;
    try {
      const config = this.configurationStore.read();
      const current = findDiscordChannelSessionBinding(
        config,
        payload.guild_id,
        payload.channel_id,
      );
      const standing =
        current &&
        this.checkStandingAgent(
          config,
          current,
          payload.author.id,
          'turn:start',
        );
      if (standing?.kind === 'refused') return;
      standingAgentId =
        standing?.kind === 'allowed' ? standing.agentId : undefined;
      result =
        standing?.kind === 'allowed'
          ? { allowed: true, stationIdentity: standing.stationIdentity }
          : this.authorization.authorize({
              discordUserId: payload.author.id,
              guildId: payload.guild_id,
              channelId: payload.channel_id,
              capability: 'turn:start',
            });
      recordGatewayEvent(result.allowed ? 'authorized' : result.reason);
      this.options.onAuthorization?.(result);
      if (!result.allowed || !this.options.executeForegroundMessage) return;
      const retained = this.core.resolveBuiltinBinding({
        app: 'discord',
        externalWorkspaceId: payload.guild_id,
        externalChannelId: payload.channel_id,
      });
      if (
        current &&
        retained?.target.kind === 'conversation' &&
        current.sessionId === retained.target.conversationId
      )
        binding = current;
    } catch {
      recordGatewayEvent('policy_unavailable');
      return;
    }
    if (!binding) {
      recordGatewayEvent('session_unbound');
      this.core.recordDelivery(
        {
          app: 'discord',
          externalWorkspaceId: payload.guild_id,
          externalChannelId: payload.channel_id,
          externalUserId: payload.author.id,
          direction: 'inbound',
          action: 'continue',
        },
        { state: 'refused', reason: 'channel-unbound' },
      );
      await this.deliverAcknowledgement(
        payload.guild_id,
        payload.channel_id,
        'This channel is not bound to a Station session.',
      );
      return;
    }

    // This is intentionally a refusal, not archive#2805's device-local queue. A
    // Discord turn needs fresh remote identity/capability resolution at its
    // own ingress boundary; carrying it through an offline-device queue would
    // blur that decision and permit unbounded channel backlog.
    await this.settleRelays(binding.sessionId);
    if (
      this.dispatchingSessions.has(binding.sessionId) ||
      this.relayStore.hasSession(binding.sessionId)
    ) {
      recordGatewayEvent('turn_busy');
      const refusalId = this.core.recordDelivery(
        {
          app: 'discord',
          externalWorkspaceId: payload.guild_id,
          externalChannelId: payload.channel_id,
          externalUserId: payload.author.id,
          conversationId: binding.sessionId,
          direction: 'inbound',
          action: 'continue',
        },
        { state: 'refused', reason: 'busy' },
      );
      await this.deliverAcknowledgement(
        payload.guild_id,
        payload.channel_id,
        'A Station turn is already running for this channel. Please wait for it to finish.',
        { refusalId },
      );
      return;
    }

    if (!namesSomebodyHere(result.stationIdentity)) {
      recordGatewayEvent('turn_refused');
      await this.deliverAcknowledgement(
        payload.guild_id,
        payload.channel_id,
        'Station does not know the person this Discord account is linked to. Ask the owner to correct the link.',
      );
      return;
    }

    this.dispatchingSessions.add(binding.sessionId);
    try {
      if (
        standingAgentId &&
        this.checkStandingAgent(
          this.configurationStore.read(),
          binding,
          payload.author.id,
          'turn:start',
          standingAgentId,
        ).kind !== 'allowed'
      )
        return;
      const deliveryId = this.core.recordDelivery(
        {
          app: 'discord',
          externalWorkspaceId: payload.guild_id,
          externalChannelId: payload.channel_id,
          externalUserId: payload.author.id,
          conversationId: binding.sessionId,
          direction: 'inbound',
          action: 'continue',
        },
        { state: 'pending' },
      );
      // No await separates the final link/kill-switch recheck from dispatch.
      if (
        !standingAgentId &&
        !this.authorization.authorize({
          discordUserId: payload.author.id,
          guildId: payload.guild_id,
          channelId: payload.channel_id,
          capability: 'turn:start',
        }).allowed
      ) {
        this.core.settleDelivery(deliveryId, {
          state: 'refused',
          reason: 'capability-unavailable',
        });
        return;
      }
      const dispatched = await this.options.executeForegroundMessage({
        conversationId: binding.sessionId,
        message: payload.content,
        userId: result.stationIdentity,
        clientTurnId: `discord:${payload.id}`,
      });
      if (!dispatched.providerTurnId) {
        recordGatewayEvent('turn_indeterminate');
        await this.deliverAcknowledgement(
          payload.guild_id,
          payload.channel_id,
          'Station could not confirm that this turn started. Do not retry automatically.',
        );
        return;
      }
      this.relayStore.add({
        turnId: dispatched.providerTurnId,
        sessionId: binding.sessionId,
        discordUserId: payload.author.id,
        guildId: payload.guild_id,
        channelId: payload.channel_id,
        ...(standingAgentId ? { standingAgentId } : {}),
      });
      this.core.settleDelivery(deliveryId, {
        state: 'delivered',
        externalMessageId: payload.id,
      });
      recordGatewayEvent('turn_started');
      // It may have ended before Station knew that the channel waits for it.
      await this.settleRelays(binding.sessionId);
    } catch (error) {
      // Keep an unknown dispatch pending. A rejection need not prove the
      // provider saw no effect, so this path must never invite automatic replay.
      // The real orchestration seam owns detailed receipts. Do not echo a
      // provider error or inbound content into Discord or logs.
      const indeterminate =
        isRecord(error) &&
        error.code === FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
        error.outcome === 'indeterminate';
      const ownerOnly =
        isRecord(error) &&
        (error.code === ENGINE_OWNER_ONLY_CODE ||
          error.code === OWNER_ANSWERS_FIRST_CODE);
      recordGatewayEvent(indeterminate ? 'turn_indeterminate' : 'turn_refused');
      await this.deliverAcknowledgement(
        payload.guild_id,
        payload.channel_id,
        indeterminate
          ? 'Station could not confirm that this turn started. Do not retry automatically.'
          : ownerOnly
            ? ENGINE_OWNER_ONLY_REASON
            : 'Station could not start this turn.',
      );
    } finally {
      this.dispatchingSessions.delete(binding.sessionId);
    }
  }

  private subscribeToOrchestrationEvents(): void {
    if (this.unsubscribeEvents || !this.options.eventBus) return;
    this.unsubscribeEvents = this.options.eventBus.subscribe((message) => {
      if (message.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = message.data?.event;
      if (
        !isRecord(event) ||
        typeof event.method !== 'string' ||
        typeof event.turnId !== 'string' ||
        !canonicalTerminalOutcome({ ...event, method: event.method })
      )
        return;
      const relay = this.relayStore.findByTurnId(event.turnId);
      // Only a reason to look. Another chat's turn can have the same number, so
      // whether it ended, and what it says, comes from this chat's own record.
      if (relay) void this.settleRelays(relay.sessionId);
    });
  }

  /**
   * Station may have missed how a turn ended: it was off, or the turn ended
   * before Station knew that a channel waits for it. The channel would stay
   * busy for good. So this asks the record, for one chat or for all of them.
   */
  private async settleRelays(sessionId?: string): Promise<void> {
    for (const relay of this.relayStore.list()) {
      if (sessionId !== undefined && relay.sessionId !== sessionId) continue;
      // Another call may have sent it while this one was sending.
      if (!this.relayStore.findByTurnId(relay.turnId)) continue;
      try {
        const end = this.options.turnEnd?.(relay);
        if (end?.kind === 'completed')
          await this.relayTurnCompletion(relay, end.sessionId);
        else if (end?.kind === 'unfinished') await this.dropRelay(relay);
      } catch {
        // Still waiting, as before. The next message asks again.
        this.options.logger.warn('Discord turn relay failed');
        recordGatewayEvent('relay_error');
      }
    }
  }

  private async dropRelay(relay: DiscordTurnRelay): Promise<void> {
    this.relayStore.remove(relay.turnId);
    recordGatewayEvent('relay_unfinished');
    // Only a channel that this chat still answers in hears about it.
    const { allowed } = this.authorization.authorize({
      discordUserId: relay.discordUserId,
      guildId: relay.guildId,
      channelId: relay.channelId,
      capability: 'turn:start',
      expectedSessionId: relay.sessionId,
    });
    if (allowed)
      await this.deliverAcknowledgement(
        relay.guildId,
        relay.channelId,
        ANSWER_UNFINISHED,
      );
  }

  /** `answeredBy` is a session of the relay's own chat. */
  private async relayTurnCompletion(
    relay: DiscordTurnRelay,
    answeredBy: string,
  ): Promise<void> {
    // Consume the relay before authorization reads or delivery. A failed read
    // must release the channel, and a duplicate completion must not send twice.
    this.relayStore.remove(relay.turnId);
    const standingReplyAllowed = () => {
      const admission = this.checkStandingAgent(
        this.configurationStore.read(),
        relay,
        relay.discordUserId,
        'transcript:read',
        relay.standingAgentId,
      );
      return admission.kind !== 'refused';
    };
    if (!standingReplyAllowed()) return;

    // Capability is deliberately re-resolved at delivery time. A user who
    // may start a turn but may not read transcripts gets only the completion
    // acknowledgement, never content from this event projection.
    const transcriptAuthorization = this.authorization.authorize({
      discordUserId: relay.discordUserId,
      guildId: relay.guildId,
      channelId: relay.channelId,
      capability: 'transcript:read',
    });
    if (!transcriptAuthorization.allowed) {
      await this.deliverAcknowledgement(
        relay.guildId,
        relay.channelId,
        `Station completed the turn. View it in Station: ${stationSessionPointer(relay.sessionId)}`,
      );
      recordGatewayEvent('relay_acknowledged');
      return;
    }

    const transcript =
      this.options.readTranscript?.({
        sessionId: answeredBy,
        turnId: relay.turnId,
      }) || 'Station completed the turn.';
    const iterator = splitChatText(transcript, DISCORD_MESSAGE_MAX_CHARS);
    const chunks: string[] = [];
    for (const chunk of iterator) {
      chunks.push(chunk);
      if (chunks.length > CHAT_REPLY_MAX_CHUNKS) break;
    }
    const overflow = chunks.length > CHAT_REPLY_MAX_CHUNKS;
    if (overflow) {
      chunks.length = CHAT_REPLY_MAX_CHUNKS - 1;
      chunks.push(
        `Response continues in Station: ${stationSessionPointer(relay.sessionId)}`,
      );
    }
    const replyId = randomUUID();
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
      const replyChunk: NonNullable<ChatDeliveryLogEntry['replyChunk']> = {
        replyId,
        chunkIndex,
        chunkCount: chunks.length,
        ...(overflow && chunkIndex === chunks.length - 1
          ? { overflow: true }
          : {}),
      };
      const authorization = this.authorization.authorize({
        discordUserId: relay.discordUserId,
        guildId: relay.guildId,
        channelId: relay.channelId,
        capability: 'transcript:read',
        expectedSessionId: relay.sessionId,
        replyChunk,
      });
      if (!authorization.allowed || !standingReplyAllowed()) return;
      const delivered = await this.deliverAcknowledgement(
        relay.guildId,
        relay.channelId,
        chunks[chunkIndex],
        {
          replyChunk,
        },
      );
      if (!delivered) return;
    }
    recordGatewayEvent('relay_delivered');
  }

  private async deliverAcknowledgement(
    guildId: string,
    channelId: string,
    content: string,
    metadata: Pick<ChatDeliveryLogEntry, 'refusalId' | 'replyChunk'> = {},
  ): Promise<boolean> {
    let configuration: DiscordGatewayConfiguration;
    try {
      configuration = this.configurationStore.read();
    } catch {
      return false;
    }
    const token = configuration.token;
    if (!configuration.enabled || !token) return false;
    try {
      return await this.core.deliver(
        {
          app: 'discord',
          externalWorkspaceId: guildId,
          externalChannelId: channelId,
          direction: 'outbound',
          action: 'notify',
          ...metadata,
        },
        () =>
          (this.options.deliverMessage ?? defaultDeliverMessage)({
            token,
            channelId,
            content,
          }),
      );
    } catch {
      this.options.logger.warn('Discord message delivery failed');
      recordGatewayEvent('delivery_error');
      return false;
    }
  }
}

function stationSessionPointer(sessionId: string): string {
  return activityDeepLink({ sessionId });
}

// Discord applies per-route and global rate limits; cap a reply to bound a burst.
const DISCORD_MESSAGE_MAX_CHARS = 2_000;

async function defaultDeliverMessage(input: {
  token: string;
  channelId: string;
  content: string;
}): Promise<{ externalMessageId: string }> {
  const response = await fetch(
    `https://discord.com/api/v10/channels/${encodeURIComponent(input.channelId)}/messages`,
    {
      method: 'POST',
      headers: {
        authorization: `Bot ${input.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ content: input.content }),
    },
  );
  if (!response.ok) throw new Error('Discord message delivery was rejected');
  const receipt: unknown = await response.json();
  if (
    !isRecord(receipt) ||
    typeof receipt.id !== 'string' ||
    !/^[0-9]{17,20}$/u.test(receipt.id)
  )
    throw new Error('Discord delivery receipt is unavailable');
  return { externalMessageId: receipt.id };
}
