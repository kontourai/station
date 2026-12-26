import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import {
  isProjectRoomUuid,
  PROJECT_ROOM_LIMITS as LIMITS,
  type ProjectRoomActor,
  type ProjectRoomAgentRequest,
  type ProjectRoomChannel,
  type ProjectRoomIdentity,
  type ProjectRoomMention,
  type ProjectRoomMessage,
  parseProjectRoomAgentRequestInput,
  parseProjectRoomAppendInput,
  parseProjectRoomChannel,
  parseProjectRoomDeleteInput,
  parseProjectRoomEditInput,
  parseProjectRoomReactionEmoji,
} from '@kontourai/station-contracts/project-room';
import { parseProjectRoomMessage } from '@kontourai/station-contracts/project-room-browser';
export class ProjectRoomRefusal extends Error {
  constructor(
    readonly code:
      | 'conflict'
      | 'not_found'
      | 'capacity'
      | 'invalid'
      | 'duplicate'
      | 'archived'
      | 'writer_unavailable'
      /** Only a message's own person author may edit or delete it. */
      | 'forbidden'
      /** The room's file store cannot prove its references (#4852). */
      | 'files_unavailable'
      /** The computer Station runs on is almost full. */
      | 'disk_low',
  ) {
    super(`Project room ${code}`);
  }
}
/** Must synchronously reject stale membership/action authority. This store grants none. */
export type ProjectRoomAssertCurrent = () => void;
export function assertSynchronousCurrent(
  assertCurrent: ProjectRoomAssertCurrent,
): void {
  const result: unknown = assertCurrent();
  if (result !== undefined) throw new ProjectRoomRefusal('invalid');
}
export const key = (scope: ProjectMembershipScope) =>
  JSON.stringify([
    scope.stationId,
    scope.localProjectId,
    scope.portableProjectId,
  ]);
export const author = (actor: ProjectRoomActor) =>
  JSON.stringify([actor.kind, actor.id]);
export type Row = Record<string, unknown>;
export function corrupt(): never {
  throw new ProjectRoomRefusal('invalid');
}
function object(value: unknown, keys: string[]): Row {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    corrupt();
  return value as Row;
}
function assertScopeValue(
  value: unknown,
): asserts value is ProjectMembershipScope {
  const v = object(value, [
    'stationId',
    'localProjectId',
    'portableProjectId',
    'localProjectSlug',
  ]);
  for (const k of [
    'stationId',
    'localProjectId',
    'portableProjectId',
    'localProjectSlug',
  ])
    if (
      typeof v[k] !== 'string' ||
      !v[k].trim() ||
      Buffer.byteLength(v[k]) > 512
    )
      corrupt();
}
export function scopeValue(value: unknown): ProjectMembershipScope {
  assertScopeValue(value);
  return value;
}
export function decode<T>(row: Row, parse: (value: unknown) => T): T {
  try {
    return parse(JSON.parse(String(row.record)));
  } catch {
    return corrupt();
  }
}
function assertRequestValue(
  value: unknown,
): asserts value is ProjectRoomAgentRequest {
  const v = object(value, [
    'intentId',
    'text',
    'replyTo',
    'agentId',
    'roomId',
    'requestId',
    'executionCorrelationId',
    'actor',
    'state',
    'sessionId',
    'publishedMessageId',
    'createdAt',
    'updatedAt',
  ]);
  parseProjectRoomAgentRequestInput({
    intentId: v.intentId,
    text: v.text,
    agentId: v.agentId,
    ...(v.replyTo === undefined ? {} : { replyTo: v.replyTo }),
  });
  // The message parser owns the common persisted actor, UUID, text and date schema.
  parseProjectRoomMessage({
    roomId: v.roomId,
    messageId: v.requestId,
    seq: 1,
    actor: v.actor,
    createdAt: v.createdAt,
    intentId: v.intentId,
    text: v.text,
  });
  if (
    !isProjectRoomUuid(v.executionCorrelationId) ||
    typeof v.state !== 'string' ||
    !['reserved', 'started', 'published', 'uncertain', 'cancelled'].includes(
      v.state,
    ) ||
    typeof v.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(v.updatedAt)) ||
    (v.sessionId !== undefined &&
      (typeof v.sessionId !== 'string' ||
        !v.sessionId.trim() ||
        Buffer.byteLength(v.sessionId) > 256)) ||
    (v.publishedMessageId !== undefined &&
      !isProjectRoomUuid(v.publishedMessageId)) ||
    (v.state === 'published') !== (v.publishedMessageId !== undefined)
  )
    corrupt();
}
function requestValue(value: unknown): ProjectRoomAgentRequest {
  assertRequestValue(value);
  return value;
}
/** A `project_rooms` row, checked whole against its SQL identity columns. */
export function storedRoom(row: Row): ProjectRoomIdentity {
  return decode(row, (value) => {
    const v = object(value, ['roomId', 'scope']);
    const scope = scopeValue(v.scope);
    if (
      !isProjectRoomUuid(v.roomId) ||
      v.roomId !== row.room_id ||
      key(scope) !== row.scope_key
    )
      corrupt();
    return { roomId: v.roomId, scope };
  });
}
/** An edit or a delete of one message; the original row is never rewritten. */
export interface StoredRevision {
  roomId: string;
  messageId: string;
  revision: number;
  kind: 'edit' | 'delete';
  text?: string;
  /** The edited text's structured mentions (#4799). */
  mentions?: ProjectRoomMention[];
  actor: ProjectRoomActor;
  intentId: string;
  createdAt: string;
}
export interface StoredReaction {
  roomId: string;
  messageId: string;
  emoji: string;
  actor: ProjectRoomActor;
  createdAt: string;
}
const date = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
/** A channel as stored: the contract shape without the derived `isDefault`. */
export type StoredChannel = Omit<ProjectRoomChannel, 'isDefault'> & {
  scope: ProjectMembershipScope;
};
export function assertActor(actor: ProjectRoomActor) {
  if (
    !actor ||
    !['person', 'agent'].includes(actor.kind) ||
    !actor.id?.trim() ||
    !actor.displayName?.trim() ||
    Buffer.byteLength(actor.id) > 256 ||
    Buffer.byteLength(actor.displayName) > 256
  )
    throw new ProjectRoomRefusal('invalid');
}
export function storedChannel(row: Row): StoredChannel {
  return decode(row, (value) => {
    const v = object(value, [
      'channelId',
      'scope',
      'name',
      'topic',
      'archivedAt',
    ]);
    const { scope: storedScope, ...fields } = v;
    const scope = scopeValue(storedScope);
    const { isDefault: _, ...channel } = parseProjectRoomChannel({
      ...fields,
      isDefault: false,
    });
    if (
      channel.channelId !== row.room_id ||
      channel.name !== row.name ||
      key(scope) !== row.scope_key
    )
      corrupt();
    return { ...channel, scope };
  });
}
export function storedMessage(row: Row): ProjectRoomMessage {
  const value = decode(row, parseProjectRoomMessage);
  assertActor(value.actor);
  // Edits, deletes and reactions are projected, never stored in the row.
  if (
    value.editedAt !== undefined ||
    value.deletedAt !== undefined ||
    value.reactions !== undefined
  )
    corrupt();
  const payload = parseProjectRoomAppendInput({
    intentId: value.intentId,
    text: value.text,
    ...(value.replyTo === undefined ? {} : { replyTo: value.replyTo }),
    ...(value.attachments === undefined
      ? {}
      : { attachments: value.attachments }),
    ...(value.mentions === undefined ? {} : { mentions: value.mentions }),
  });
  if (
    value.roomId !== row.room_id ||
    value.seq !== row.seq ||
    value.seq > LIMITS.messagesPerRoom ||
    value.messageId !== row.message_id ||
    author(value.actor) !== row.author ||
    value.intentId !== row.intent_id ||
    JSON.stringify(payload) !== row.payload
  )
    corrupt();
  return value;
}
export function storedRequest(row: Row): ProjectRoomAgentRequest {
  const value = decode(row, requestValue);
  assertActor(value.actor);
  const payload = parseProjectRoomAgentRequestInput({
    intentId: value.intentId,
    text: value.text,
    agentId: value.agentId,
    ...(value.replyTo === undefined ? {} : { replyTo: value.replyTo }),
  });
  if (
    value.roomId !== row.room_id ||
    value.requestId !== row.request_id ||
    author(value.actor) !== row.author ||
    value.intentId !== row.intent_id ||
    JSON.stringify(payload) !== row.payload
  )
    corrupt();
  return value;
}
export function storedRevision(row: Row): StoredRevision {
  return decode(row, (value) => {
    const v = object(value, [
      'roomId',
      'messageId',
      'revision',
      'kind',
      'text',
      'mentions',
      'actor',
      'intentId',
      'createdAt',
    ]);
    const edit = v.kind === 'edit';
    if (
      (!edit && v.kind !== 'delete') ||
      v.roomId !== row.room_id ||
      v.messageId !== row.message_id ||
      v.revision !== row.revision ||
      !Number.isSafeInteger(v.revision) ||
      (v.revision as number) < 1 ||
      (v.revision as number) > LIMITS.revisionsPerMessage ||
      !isProjectRoomUuid(v.intentId) ||
      v.intentId !== row.intent_id ||
      !date(v.createdAt) ||
      edit !== (v.text !== undefined) ||
      (!edit && v.mentions !== undefined)
    )
      corrupt();
    assertActor(v.actor as ProjectRoomActor);
    if (author(v.actor as ProjectRoomActor) !== row.author) corrupt();
    const edited = edit
      ? parseProjectRoomEditInput({
          intentId: v.intentId,
          text: v.text,
          ...(v.mentions === undefined ? {} : { mentions: v.mentions }),
        })
      : undefined;
    const input =
      edited ?? parseProjectRoomDeleteInput({ intentId: v.intentId });
    if (
      JSON.stringify({ kind: v.kind, messageId: v.messageId, ...input }) !==
      row.payload
    )
      corrupt();
    const actor = v.actor as ProjectRoomActor;
    return {
      roomId: String(v.roomId),
      messageId: String(v.messageId),
      revision: Number(v.revision),
      kind: edited ? 'edit' : 'delete',
      ...(edited ? { text: edited.text } : {}),
      ...(edited?.mentions ? { mentions: edited.mentions } : {}),
      actor: {
        id: actor.id,
        displayName: actor.displayName,
        kind: actor.kind,
      },
      intentId: input.intentId,
      createdAt: String(v.createdAt),
    };
  });
}
export function storedReaction(row: Row): StoredReaction {
  return decode(row, (value) => {
    const v = object(value, [
      'roomId',
      'messageId',
      'emoji',
      'actor',
      'createdAt',
    ]);
    assertActor(v.actor as ProjectRoomActor);
    if (
      v.roomId !== row.room_id ||
      v.messageId !== row.message_id ||
      v.emoji !== row.emoji ||
      parseProjectRoomReactionEmoji(v.emoji) !== row.emoji ||
      author(v.actor as ProjectRoomActor) !== row.author ||
      !date(v.createdAt)
    )
      corrupt();
    const actor = v.actor as ProjectRoomActor;
    return {
      roomId: String(v.roomId),
      messageId: String(v.messageId),
      emoji: String(v.emoji),
      actor: {
        id: actor.id,
        displayName: actor.displayName,
        kind: actor.kind,
      },
      createdAt: String(v.createdAt),
    };
  });
}
