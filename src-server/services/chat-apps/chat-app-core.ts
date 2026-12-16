import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type BuiltinChatAppId,
  type ChatAppId,
  type ChatAppKillSwitch,
  type ChatChannelBinding,
  type ChatDeliveryLogEntry,
  type ChatDeliveryOutcome,
  type ChatDiscordImport,
  importLegacyDiscordConfiguration,
  parseChatAppId,
  parseChatAppKillSwitch,
  parseChatChannelBinding,
  parseChatDeliveryLogEntry,
} from '@kontourai/station-contracts/chat-app';
import type {
  DiscordCapability,
  DiscordGatewayConfiguration,
} from '@kontourai/station-contracts/discord';
import { createLogger } from '../../utils/logger.js';
import {
  findDiscordChannelSessionBinding,
  isDiscordGatewayConfiguration,
} from '../discord/discord-gateway-config-store.js';
import { type ReviewedTaskSource, selectBuzzReply } from './buzz-thread.js';
import { ChatAppStore, readChatRecord } from './chat-app-store.js';
import {
  ChatChannelAdapterRegistry,
  type ChatChannelDeliveryContext,
} from './chat-channel-adapter-registry.js';
import { ChatIdentityLinks } from './chat-identity-links.js';

export interface LegacyDiscordRequest {
  discordUserId: string;
  guildId: string;
  channelId: string;
  capability: DiscordCapability;
  projectSlug?: string;
  expectedSessionId?: string;
  replyChunk?: ChatDeliveryLogEntry['replyChunk'];
}

export type LegacyDiscordAuthorization =
  | { allowed: true; stationIdentity: string }
  | {
      allowed: false;
      reason:
        | 'outside_allowed_scope'
        | 'unmapped_identity'
        | 'not_permitted'
        | 'policy_unavailable'
        | 'app_disabled';
    };

type SendChatMessage = () => Promise<void | { externalMessageId: string }>;
type DiscordImportPolicy = Pick<ChatDiscordImport, 'enabled' | 'guilds'>;
type ChatChannelDestination = Pick<
  ChatChannelBinding,
  'app' | 'externalWorkspaceId' | 'externalChannelId' | 'externalThreadId'
>;

const logger = createLogger({ name: 'chat-app-core' });
const snowflake = (id: string) => /^[0-9]{17,20}$/.test(id);

export interface DiscordImportResult {
  imported: boolean;
  unreachable: {
    identities: number;
    guilds: number;
    channels: number;
    bindings: number;
  };
}

export class ChatAppCore {
  private readonly store: ChatAppStore;
  private readonly adapters: ChatChannelAdapterRegistry;
  readonly links: ChatIdentityLinks;

  constructor(homeDir: string, adapters = new ChatChannelAdapterRegistry()) {
    this.adapters = adapters;
    this.store = new ChatAppStore(homeDir);
    this.links = new ChatIdentityLinks(this.store, this.adapters, (db, app) =>
      this.customAdapterDisabledIn(db, app),
    );
  }

  importLegacyDiscord(
    configuration: DiscordGatewayConfiguration,
    beforeCommit: () => boolean,
  ): DiscordImportResult {
    if (!isDiscordGatewayConfiguration(configuration))
      throw new Error('Invalid legacy Discord policy');
    const result = this.store.transaction((db): DiscordImportResult => {
      const unreachable = {
        identities: 0,
        guilds: 0,
        channels: 0,
        bindings: 0,
      };
      if (this.discordImportIn(db)) return { imported: false, unreachable };
      const identities = (configuration.identities ?? []).filter((entry) => {
        if (snowflake(entry.discordUserId)) return true;
        unreachable.identities++;
        return false;
      });
      const guilds = (configuration.guilds ?? []).flatMap((entry) => {
        if (!snowflake(entry.guildId)) {
          unreachable.guilds++;
          return [];
        }
        const channelIds = (entry.channelIds ?? []).filter((id) => {
          if (snowflake(id)) return true;
          unreachable.channels++;
          return false;
        });
        return [{ ...entry, channelIds }];
      });
      const sessionBindings = (configuration.sessionBindings ?? []).filter(
        (entry) => {
          if (snowflake(entry.guildId) && snowflake(entry.channelId))
            return true;
          unreachable.bindings++;
          return false;
        },
      );
      const importedAt = new Date().toISOString();
      const imported = importLegacyDiscordConfiguration(
        { ...configuration, identities, guilds, sessionBindings },
        importedAt,
      );
      if (!imported)
        throw new Error(
          'Legacy Discord import contains unrepresentable configuration',
        );
      const seen = new Set<string>();
      for (const link of imported.links) {
        // V1 resolves the FIRST matching mapping, including a revoked first row.
        if (seen.has(link.externalUserId)) continue;
        seen.add(link.externalUserId);
        if (
          this.links.lookupIn(db, 'discord', link.externalUserId).state ===
          'unlinked'
        )
          this.links.appendIn(db, link);
      }
      for (const binding of imported.bindings) {
        if (!this.resolveBindingIn(db, binding))
          this.appendBindingIn(db, binding);
      }
      db.prepare(
        'INSERT INTO chat_app_imports(app, imported_at, record) VALUES (?,?,?)',
      ).run(
        'discord',
        importedAt,
        JSON.stringify({ enabled: imported.enabled, guilds: imported.guilds }),
      );
      return { imported: true, unreachable };
    }, beforeCommit);
    if (
      result.imported &&
      Object.values(result.unreachable).some((count) => count > 0)
    )
      logger.warn(
        'Legacy Discord import set aside unreachable identifiers',
        result.unreachable,
      );
    return result;
  }

  private discordImportIn(db: DatabaseSync): DiscordImportPolicy | undefined {
    return readChatRecord<DiscordImportPolicy>(
      db
        .prepare("SELECT record FROM chat_app_imports WHERE app='discord'")
        .get(),
    );
  }

  authorizeDiscord(
    configuration: DiscordGatewayConfiguration,
    request: LegacyDiscordRequest,
    beforeCommit: () => boolean,
  ): LegacyDiscordAuthorization {
    this.importLegacyDiscord(configuration, beforeCommit);
    return this.store.transaction(
      (db) => this.discordAuthorizationIn(db, configuration, request, true),
      beforeCommit,
    );
  }

  readDiscordAuthorization(
    configuration: DiscordGatewayConfiguration,
    request: LegacyDiscordRequest,
  ): LegacyDiscordAuthorization {
    return this.store.read((db) =>
      this.discordAuthorizationIn(db, configuration, request, false),
    );
  }

  private discordAuthorizationIn(
    db: DatabaseSync,
    configuration: DiscordGatewayConfiguration,
    request: LegacyDiscordRequest,
    recordRefusals: boolean,
  ): LegacyDiscordAuthorization {
    const refuse = (
      reason: Extract<LegacyDiscordAuthorization, { allowed: false }>['reason'],
      logReason: Extract<ChatDeliveryOutcome, { state: 'refused' }>['reason'],
    ): LegacyDiscordAuthorization => {
      if (recordRefusals)
        this.appendDeliveryIn(db, {
          id: randomUUID(),
          app: 'discord',
          externalWorkspaceId: request.guildId,
          externalChannelId: request.channelId,
          externalUserId: request.discordUserId,
          direction:
            request.capability === 'transcript:read' ? 'outbound' : 'inbound',
          action:
            request.capability === 'transcript:read' ||
            request.capability === 'project-files:read'
              ? 'notify'
              : 'continue',
          ...(request.expectedSessionId
            ? { conversationId: request.expectedSessionId }
            : {}),
          ...(request.replyChunk ? { replyChunk: request.replyChunk } : {}),
          outcome: { state: 'refused', reason: logReason },
          createdAt: new Date().toISOString(),
        });
      return { allowed: false, reason };
    };
    if (this.killSwitchIn(db, 'discord')?.disabled)
      return refuse('app_disabled', 'app-disabled');
    const imported = this.discordImportIn(db);
    const allowedIn = (guilds: DiscordImportPolicy['guilds']) =>
      guilds.some(
        (scope) =>
          scope.guildId === request.guildId &&
          scope.channelIds.includes(request.channelId),
      );
    const currentGuilds = (configuration.guilds ?? []).map((scope) => ({
      guildId: scope.guildId,
      channelIds: scope.channelIds ?? [],
    }));
    if (!imported || !allowedIn(imported.guilds) || !allowedIn(currentGuilds))
      return refuse('outside_allowed_scope', 'channel-unbound');
    if (request.expectedSessionId) {
      const currentBinding = findDiscordChannelSessionBinding(
        configuration,
        request.guildId,
        request.channelId,
      );
      const retained = this.resolveBindingIn(db, {
        app: 'discord',
        externalWorkspaceId: request.guildId,
        externalChannelId: request.channelId,
      });
      if (
        currentBinding?.sessionId !== request.expectedSessionId ||
        retained?.target.kind !== 'conversation' ||
        retained.target.conversationId !== request.expectedSessionId
      )
        return refuse('outside_allowed_scope', 'channel-unbound');
    }
    const lookup = this.links.lookupIn(db, 'discord', request.discordUserId);
    if (lookup.state === 'unlinked')
      return refuse('unmapped_identity', 'unlinked-sender');
    if (lookup.state === 'revoked')
      return refuse('unmapped_identity', 'link-revoked');
    const legacy = lookup.link.provenance;
    const current = configuration.identities?.find(
      (mapping) => mapping.discordUserId === request.discordUserId,
    );
    if (!current) return refuse('unmapped_identity', 'unlinked-sender');
    if (current.revokedAt !== undefined)
      return refuse('unmapped_identity', 'link-revoked');
    // A newly linked principal needs current Project membership admission in
    // the later start/approve lanes; it cannot inherit a v1 user's grants.
    if (!legacy || current.stationIdentity !== legacy.stationIdentity)
      return refuse('not_permitted', 'capability-unavailable');
    if (
      !legacy.capabilities.includes(request.capability) ||
      !current.capabilities?.includes(request.capability)
    )
      return refuse('not_permitted', 'capability-unavailable');
    if (
      request.capability === 'project-files:read' &&
      (!request.projectSlug ||
        !legacy.projectFileProjects.includes(request.projectSlug) ||
        !current.projectFileProjects?.includes(request.projectSlug))
    )
      return refuse('not_permitted', 'capability-unavailable');
    return { allowed: true, stationIdentity: legacy.stationIdentity };
  }

  resolveBuiltinBinding(
    destination: ChatChannelDestination & { app: BuiltinChatAppId },
  ): ChatChannelBinding | undefined {
    if (!this.adapters.isBuiltin(destination.app)) return undefined;
    return this.store.read((db) => this.resolveBindingIn(db, destination));
  }

  async resolveBinding(
    input: ChatChannelDestination,
  ): Promise<ChatChannelBinding | undefined> {
    const destination = { ...input };
    const admission = await this.adapters.admit(destination.app);
    if (!admission?.isCurrent()) return undefined;
    return this.store.read((db) => this.resolveBindingIn(db, destination));
  }

  private resolveBindingIn(
    db: DatabaseSync,
    input: ChatChannelDestination,
  ): ChatChannelBinding | undefined {
    const read = (threadId: string) =>
      readChatRecord<ChatChannelBinding>(
        db
          .prepare(
            'SELECT record FROM chat_channel_bindings WHERE app=? AND workspace_id=? AND channel_id=? AND thread_id=? ORDER BY sequence DESC LIMIT 1',
          )
          .get(
            input.app,
            input.externalWorkspaceId,
            input.externalChannelId,
            threadId,
          ),
      );
    return (
      (input.externalThreadId ? read(input.externalThreadId) : undefined) ??
      read('')
    );
  }

  private appendBindingIn(db: DatabaseSync, binding: ChatChannelBinding): void {
    db.prepare(
      'INSERT INTO chat_channel_bindings(app, workspace_id, channel_id, thread_id, record) VALUES (?,?,?,?,?)',
    ).run(
      binding.app,
      binding.externalWorkspaceId,
      binding.externalChannelId,
      binding.externalThreadId ?? '',
      JSON.stringify(binding),
    );
  }

  // UNWIRED(#4143): lane 3C supplies current operator authority for management writes.
  async bind(
    binding: ChatChannelBinding,
    beforeCommit: () => boolean,
  ): Promise<void> {
    const parsed = parseChatChannelBinding(binding);
    if (!parsed || parsed.provenance)
      throw new Error('Invalid channel binding');
    const admission = await this.adapters.admit(parsed.app);
    if (!admission) throw new Error('Invalid channel binding');
    this.store.transaction(
      (db) => {
        if (this.customAdapterDisabledIn(db, parsed.app))
          throw new Error('Chat app is unavailable');
        this.appendBindingIn(db, parsed);
      },
      () => beforeCommit() && admission.isCurrent(),
    );
  }

  private killSwitchIn(
    db: DatabaseSync,
    app: ChatAppId,
  ): ChatAppKillSwitch | undefined {
    const record = readChatRecord<unknown>(
      db
        .prepare(
          'SELECT record FROM chat_app_kill_switches WHERE app=? ORDER BY sequence DESC LIMIT 1',
        )
        .get(app),
    );
    if (record === undefined) return undefined;
    const parsed = parseChatAppKillSwitch(record);
    if (!parsed || parsed.app !== app)
      throw new Error('Chat app kill switch is unavailable');
    return parsed;
  }

  private customAdapterDisabledIn(db: DatabaseSync, app: ChatAppId): boolean {
    if (this.adapters.isBuiltin(app)) return false;
    try {
      return this.killSwitchIn(db, app)?.disabled === true;
    } catch {
      return true;
    }
  }

  isBuiltinDisabled(app: BuiltinChatAppId): boolean {
    return this.store.read(
      (db) => this.killSwitchIn(db, app)?.disabled === true,
    );
  }

  async isDisabled(app: ChatAppId): Promise<boolean> {
    const admission = await this.adapters.admit(app);
    return (
      !admission?.isCurrent() ||
      this.store.read((db) =>
        !this.adapters.isBuiltin(app)
          ? this.customAdapterDisabledIn(db, app)
          : this.killSwitchIn(db, app)?.disabled === true,
      )
    );
  }

  // UNWIRED(#4143): lane 3C supplies current operator authority for management writes.
  setKillSwitch(value: ChatAppKillSwitch, beforeCommit: () => boolean): void {
    const parsed = parseChatAppKillSwitch(value);
    if (!parsed || !this.adapters.isConfigured(parsed.app))
      throw new Error('Invalid chat app kill switch');
    this.store.transaction((db) => {
      db.prepare(
        'INSERT INTO chat_app_kill_switches(app, record) VALUES (?,?)',
      ).run(parsed.app, JSON.stringify(parsed));
    }, beforeCommit);
  }

  private appendDeliveryIn(
    db: DatabaseSync,
    entry: ChatDeliveryLogEntry,
  ): void {
    db.prepare('INSERT INTO chat_delivery_log(id, record) VALUES (?,?)').run(
      entry.id,
      JSON.stringify(entry),
    );
  }

  recordDelivery(
    context: ChatChannelDeliveryContext,
    outcome: ChatDeliveryOutcome,
  ): string {
    const entry = {
      ...context,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      outcome,
    };
    this.store.transaction(
      (db) => this.appendDeliveryIn(db, entry),
      () => true,
    );
    return entry.id;
  }

  settleDelivery(
    id: string,
    outcome: Exclude<ChatDeliveryOutcome, { state: 'pending' }>,
  ): void {
    this.store.transaction(
      (db) => {
        const entry = readChatRecord<ChatDeliveryLogEntry>(
          db
            .prepare(
              'SELECT record FROM chat_delivery_log WHERE id=? ORDER BY sequence DESC LIMIT 1',
            )
            .get(id),
        );
        if (!entry || entry.outcome.state !== 'pending')
          throw new Error('Chat delivery is not pending');
        this.appendDeliveryIn(db, { ...entry, outcome });
      },
      () => true,
    );
  }

  // UNWIRED(#4146): retained receipts feed the later owner-authenticated log view.
  deliveryLog(limit = 100): ChatDeliveryLogEntry[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw new Error('Invalid log limit');
    return this.store.read((db) =>
      db
        .prepare(
          'SELECT record FROM chat_delivery_log WHERE sequence IN (SELECT MAX(sequence) FROM chat_delivery_log GROUP BY id) ORDER BY sequence DESC LIMIT ?',
        )
        .all(limit)
        .map((row) => {
          const record = readChatRecord<ChatDeliveryLogEntry>(row);
          if (!record) throw new Error('Chat delivery is unavailable');
          return record;
        }),
    );
  }

  // UNWIRED(#6403): a live host must verify the audience and present this review to the operator.
  async reviewBuzzTask(
    app: ChatAppId,
    readSource: () => ReviewedTaskSource | undefined,
  ) {
    const initial = await this.adapters.admit(app);
    if (!initial?.readBuzzThread) return;
    const selection = selectBuzzReply(
      app,
      initial.readBuzzThread(),
      readSource(),
    );
    if (!selection) return;
    const { review, entry } = selection;
    const authority = (db: DatabaseSync) => {
      if (this.customAdapterDisabledIn(db, app)) return;
      const link = this.links.lookupIn(db, app, review.externalUserId);
      const binding = parseChatChannelBinding(this.resolveBindingIn(db, entry));
      if (
        link.state !== 'linked' ||
        link.link.principalId !== review.principalId ||
        !binding ||
        binding.externalThreadId !== review.externalThreadId ||
        binding.app !== app ||
        binding.externalWorkspaceId !== review.externalWorkspaceId ||
        binding.externalChannelId !== review.externalChannelId ||
        binding.target.kind !== 'project' ||
        binding.target.projectId !== review.projectId ||
        binding.boundByPrincipalId !== review.principalId
      )
        return;
      return JSON.stringify([link.link.linkedAt, binding.id, binding.boundAt]);
    };
    const reviewedAuthority = this.store.read(authority);
    if (!reviewedAuthority || !initial.isCurrent()) return;

    const confirm = async (): Promise<ChatDeliveryOutcome> => {
      const admission = await this.adapters.admit(app);
      if (!admission?.readBuzzThread)
        return { state: 'refused', reason: 'not-connected' };
      const current = selectBuzzReply(
        app,
        admission.readBuzzThread(),
        readSource(),
      );
      if (
        !current ||
        current.session !== selection.session ||
        JSON.stringify(current.review) !== JSON.stringify(review)
      )
        return { state: 'refused', reason: 'policy-unavailable' };
      // Reserve before enqueue, in the same write transaction as the final
      // authority check. Even a crash before settlement leaves a replay fence.
      const refusal = this.store.transaction((db) => {
        if (authority(db) !== reviewedAuthority) return 'policy-unavailable';
        if (
          db
            .prepare('SELECT 1 FROM chat_delivery_log WHERE id=? LIMIT 1')
            .get(entry.id)
        )
          return 'duplicate-delivery';
        this.appendDeliveryIn(db, current.entry);
      }, admission.isCurrent);
      if (refusal) {
        const outcome = { state: 'refused', reason: refusal } as const;
        this.recordDelivery(entry, outcome);
        return outcome;
      }
      let outcome: Exclude<ChatDeliveryOutcome, { state: 'pending' }>;
      try {
        outcome = await current.send();
      } catch {
        // A transport exception cannot prove that no enqueue took place.
        outcome = { state: 'unconfirmed' };
      }
      this.settleDelivery(entry.id, outcome);
      return outcome;
    };
    return Object.freeze({ review, confirm });
  }

  async deliver(
    input: ChatChannelDeliveryContext,
    message: string | SendChatMessage,
  ): Promise<boolean> {
    const context = { ...input };
    if (!parseChatAppId(context.app) || context.taskRevision !== undefined)
      return false;
    const builtin = this.adapters.isBuiltin(context.app);
    const admission = builtin
      ? undefined
      : await this.adapters.admit(context.app);
    const sender = admission?.send;
    const entry: ChatDeliveryLogEntry = {
      ...context,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      outcome: { state: 'pending' },
    };
    if (!builtin && !parseChatDeliveryLogEntry(entry)) return false;
    const refuse = (reason: 'not-connected' | 'invalid-message') => {
      this.recordDelivery(context, { state: 'refused', reason });
      return false;
    };
    if (!builtin && !sender) return refuse('not-connected');
    let send: SendChatMessage;
    if (sender) {
      if (typeof message !== 'string' || context.direction !== 'outbound')
        return refuse('invalid-message');
      const { externalWorkspaceId, externalChannelId, externalThreadId } =
        context;
      send = () =>
        sender(
          { externalWorkspaceId, externalChannelId, externalThreadId },
          message,
        );
    } else {
      if (typeof message !== 'function') return refuse('invalid-message');
      send = message;
    }
    this.store.transaction(
      (db) => this.appendDeliveryIn(db, entry),
      () => true,
    );
    const disabled = this.store.read((db) =>
      sender
        ? this.customAdapterDisabledIn(db, context.app)
        : this.killSwitchIn(db, context.app)?.disabled === true,
    );
    if (disabled) {
      this.settleDelivery(entry.id, {
        state: 'refused',
        reason: 'app-disabled',
      });
      return false;
    }
    if (sender) {
      const target = this.store.read((db) => {
        try {
          return parseChatChannelBinding(this.resolveBindingIn(db, context))
            ?.target;
        } catch {
          return undefined;
        }
      });
      const matchesTarget =
        target?.kind === 'project'
          ? target.projectId === context.projectId
          : target?.kind === 'conversation' &&
            target.conversationId === context.conversationId;
      if (!matchesTarget) {
        this.settleDelivery(entry.id, {
          state: 'refused',
          reason: 'channel-unbound',
        });
        return false;
      }
      if (!admission?.isCurrent()) {
        this.settleDelivery(entry.id, {
          state: 'refused',
          reason: 'not-connected',
        });
        return false;
      }
    }
    let outcome:
      | Extract<ChatDeliveryOutcome, { state: 'delivered' }>
      | undefined;
    try {
      const receipt = await send();
      if (receipt)
        outcome = {
          state: 'delivered',
          externalMessageId: receipt.externalMessageId,
        };
      if (
        sender &&
        (!outcome || !parseChatDeliveryLogEntry({ ...entry, outcome }))
      )
        throw new Error('Invalid chat channel adapter receipt');
    } catch {
      this.settleDelivery(entry.id, {
        state: 'failed',
        reason: 'transport-delivery-failed',
      });
      throw new Error('Chat message delivery failed');
    }
    // An injected/older transport may acknowledge without a provider message
    // id. Retain pending/unknown custody instead of inventing delivery proof.
    if (outcome) this.settleDelivery(entry.id, outcome);
    return Boolean(outcome);
  }
}

function codePointBoundary(text: string, end: number): number {
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff &&
    text.charCodeAt(end) >= 0xdc00 &&
    text.charCodeAt(end) <= 0xdfff
  )
    return end - 1;
  return end;
}

/** Limits are UTF-16 units, as on Discord; chunks join back to the exact input. */
export function* splitChatText(text: string, limit: number): Generator<string> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Invalid chat text limit');
  let chunk = '';
  const segments = new Intl.Segmenter('en', {
    granularity: 'grapheme',
  }).segment(text);
  for (const { segment } of segments) {
    if (chunk.length + segment.length <= limit) {
      chunk += segment;
      continue;
    }
    if (chunk) {
      yield chunk;
      chunk = '';
    }
    let offset = 0;
    while (segment.length - offset > limit) {
      const end = codePointBoundary(segment, offset + limit);
      if (end === offset)
        throw new Error('Chat text limit cannot contain a code point');
      yield segment.slice(offset, end);
      offset = end;
    }
    chunk = segment.slice(offset);
  }
  if (chunk) yield chunk;
}
