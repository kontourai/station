import {
  isTaskRoomAttachments,
  type TaskRoomAttachment,
} from '@kontourai/station-contracts/project-task-room';
import type { TaskRoomWorkInput } from '@kontourai/station-contracts/task-room-work';
import { isRecord } from '../utils/isRecord';

const KEY = 'station-task-room-draft-recovery-v1';
const MAX_ENTRIES = 20;
const MAX_STORAGE_LENGTH = 512_000;

export interface TaskRoomDraftRecovery {
  owner: string;
  draft: string;
  recipient?: { id: string; name: string };
  leadingPerson?: string;
  includeBrief: boolean;
  reviewedBriefDigest?: string;
  unconfirmed?: TaskRoomWorkInput;
  unconfirmedMessage?: {
    proposalId: string;
    text: string;
    occurredAt: string;
    attachments?: TaskRoomAttachment[];
  };
  /** Uploaded files that go with the next send. */
  attachments?: TaskRoomAttachment[];
  /**
   * The number this text got at the first press on Send. Sent again unchanged,
   * it keeps it, so whatever may still arrive runs once.
   */
  request?: {
    operationId: string;
    text: string;
    agentId?: string;
    /** It has yet to leave the window; `files` go when that is reloaded. */
    going?: 'text' | 'files';
  };
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function input(value: unknown): value is TaskRoomWorkInput {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) =>
      [
        'operationId',
        'agentId',
        'prompt',
        'context',
        'attachments',
        'startInBusyFolder',
      ].includes(key),
    ) &&
    (value.startInBusyFolder === undefined ||
      value.startInBusyFolder === true) &&
    text(value.operationId, 160) &&
    !!value.operationId.trim() &&
    text(value.agentId, 160) &&
    !!value.agentId.trim() &&
    (value.attachments === undefined ||
      isTaskRoomAttachments(value.attachments)) &&
    text(value.prompt, 12_000) &&
    !!value.prompt.trim() &&
    (value.context === undefined ||
      (isRecord(value.context) &&
        Object.keys(value.context).length === 2 &&
        value.context.version === 'station.task-room-context/v1' &&
        typeof value.context.digest === 'string' &&
        /^[0-9a-f]{64}$/.test(value.context.digest)))
  );
}

function requestMatchesDraft(
  draft: string,
  recipient: Record<string, unknown>,
  request: TaskRoomWorkInput,
): boolean {
  if (
    draft.trim() === request.prompt ||
    (!draft.trim() &&
      request.prompt === 'See attached files.' &&
      !!request.attachments?.length)
  )
    return true;
  const mention = /^@([^\s]+)\s+([\s\S]+)$/.exec(draft.trim());
  if (!mention || mention[2].trim() !== request.prompt) return false;
  return [request.agentId, recipient.name].some(
    (name) =>
      typeof name === 'string' &&
      name.toLowerCase() === mention[1].toLowerCase(),
  );
}

function entry(value: unknown): value is TaskRoomDraftRecovery {
  return (
    isRecord(value) &&
    text(value.owner, 16_000) &&
    !!value.owner &&
    text(value.draft, 20_000) &&
    (value.attachments === undefined ||
      isTaskRoomAttachments(value.attachments)) &&
    typeof value.includeBrief === 'boolean' &&
    (value.request === undefined ||
      (isRecord(value.request) &&
        text(value.request.operationId, 160) &&
        !!value.request.operationId.trim() &&
        text(value.request.text, 20_000) &&
        (value.request.agentId === undefined ||
          text(value.request.agentId, 160)) &&
        (value.request.going === undefined ||
          value.request.going === 'text' ||
          value.request.going === 'files'))) &&
    (value.reviewedBriefDigest === undefined ||
      (typeof value.reviewedBriefDigest === 'string' &&
        /^[0-9a-f]{64}$/.test(value.reviewedBriefDigest))) &&
    (value.leadingPerson === undefined || text(value.leadingPerson, 512)) &&
    (value.recipient === undefined ||
      (isRecord(value.recipient) &&
        text(value.recipient.id, 160) &&
        !!value.recipient.id.trim() &&
        text(value.recipient.name, 512))) &&
    (value.unconfirmedMessage === undefined ||
      (isRecord(value.unconfirmedMessage) &&
        Object.keys(value.unconfirmedMessage).every((key) =>
          ['proposalId', 'text', 'occurredAt', 'attachments'].includes(key),
        ) &&
        (value.unconfirmedMessage.attachments === undefined ||
          isTaskRoomAttachments(value.unconfirmedMessage.attachments)) &&
        text(value.unconfirmedMessage.proposalId, 160) &&
        !!value.unconfirmedMessage.proposalId.trim() &&
        text(value.unconfirmedMessage.occurredAt, 64) &&
        Number.isFinite(Date.parse(value.unconfirmedMessage.occurredAt)) &&
        text(value.unconfirmedMessage.text, 20_000) &&
        (value.unconfirmedMessage.text === value.draft.trim() ||
          (!value.draft.trim() &&
            value.unconfirmedMessage.text === 'Attached files' &&
            !!value.unconfirmedMessage.attachments?.length)) &&
        value.recipient === undefined &&
        value.unconfirmed === undefined)) &&
    (value.unconfirmed === undefined ||
      (input(value.unconfirmed) &&
        isRecord(value.recipient) &&
        value.recipient.id === value.unconfirmed.agentId &&
        requestMatchesDraft(value.draft, value.recipient, value.unconfirmed)))
  );
}

function read(): TaskRoomDraftRecovery[] {
  const bytes = window.sessionStorage.getItem(KEY);
  if (bytes === null) return [];
  if (bytes.length > MAX_STORAGE_LENGTH)
    throw new Error('Recovery storage exceeds its limit');
  const parsed: unknown = JSON.parse(bytes);
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.entries) ||
    parsed.entries.length > MAX_ENTRIES ||
    !parsed.entries.every(entry) ||
    new Set(parsed.entries.map((saved) => saved.owner)).size !==
      parsed.entries.length
  )
    throw new Error('Recovery storage is unreadable');
  return parsed.entries;
}

export function readTaskRoomDraft(
  owner: string,
): TaskRoomDraftRecovery | undefined {
  return read().find((saved) => saved.owner === owner);
}

/** No eviction: capacity or quota refusal must not erase an uncertain operation. */
export function saveTaskRoomDraft(
  saved: TaskRoomDraftRecovery,
  expected: TaskRoomDraftRecovery | undefined,
): TaskRoomDraftRecovery | undefined {
  if (!entry(saved)) throw new Error('Draft cannot be saved for recovery');
  const current = read();
  if (
    JSON.stringify(current.find((item) => item.owner === saved.owner)) !==
    JSON.stringify(expected)
  )
    throw new Error('Another view changed the saved draft');
  const entries = current.filter((item) => item.owner !== saved.owner);
  if (
    saved.draft ||
    saved.recipient ||
    saved.attachments?.length ||
    saved.unconfirmed ||
    saved.unconfirmedMessage
  )
    entries.push(saved);
  if (entries.length > MAX_ENTRIES) throw new Error('Recovery storage is full');
  const bytes = JSON.stringify({ version: 1, entries });
  if (bytes.length > MAX_STORAGE_LENGTH)
    throw new Error('Recovery storage is full');
  window.sessionStorage.setItem(KEY, bytes);
  return entries.find((item) => item.owner === saved.owner);
}

export function removeTaskRoomDraft(
  owner: string,
  expected: TaskRoomDraftRecovery | undefined,
): void {
  const current = read();
  if (
    JSON.stringify(current.find((item) => item.owner === owner)) !==
    JSON.stringify(expected)
  )
    throw new Error('Another view changed the saved draft');
  const entries = current.filter((item) => item.owner !== owner);
  window.sessionStorage.setItem(KEY, JSON.stringify({ version: 1, entries }));
}
