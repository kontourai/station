import {
  isTaskRoomAttachments,
  type TaskRoomAttachment,
} from '@kontourai/station-contracts/project-task-room';
import type { TaskRoomWorkInput } from '@kontourai/station-contracts/task-room-work';
import {
  draftAwaitsPerson,
  draftStorage,
  joinDraftText,
  setAsideKeyPrefix,
  waitingDraftKeys,
} from '../lib/personalDraft';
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
      ['operationId', 'agentId', 'prompt', 'context', 'attachments'].includes(
        key,
      ),
    ) &&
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

/** `owner` is a `personalDraftKey`, which decides where its entry is kept. */
function read(owner: string): TaskRoomDraftRecovery[] {
  const bytes = draftStorage(owner).getItem(KEY);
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

function readTaskRoomDraft(owner: string): TaskRoomDraftRecovery | undefined {
  return read(owner).find((saved) => saved.owner === owner);
}

/** All or nothing: a refusal leaves every entry as it was. */
function write(owner: string, entries: TaskRoomDraftRecovery[]): void {
  if (!entries.every(entry)) throw new Error('Draft cannot be saved');
  if (entries.length > MAX_ENTRIES) throw new Error('Recovery storage is full');
  const bytes = JSON.stringify({ version: 1, entries });
  if (bytes.length > MAX_STORAGE_LENGTH)
    throw new Error('Recovery storage is full');
  draftStorage(owner).setItem(KEY, bytes);
}

/** No eviction: capacity or quota refusal must not erase an uncertain operation. */
export function saveTaskRoomDraft(
  saved: TaskRoomDraftRecovery,
  expected: TaskRoomDraftRecovery | undefined,
): TaskRoomDraftRecovery | undefined {
  if (!entry(saved)) throw new Error('Draft cannot be saved for recovery');
  const current = read(saved.owner);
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
  write(saved.owner, entries);
  return entries.find((item) => item.owner === saved.owner);
}

export function removeTaskRoomDraft(
  owner: string,
  expected: TaskRoomDraftRecovery | undefined,
): void {
  const current = read(owner);
  if (
    JSON.stringify(current.find((item) => item.owner === owner)) !==
    JSON.stringify(expected)
  )
    throw new Error('Another view changed the saved draft');
  const entries = current.filter((item) => item.owner !== owner);
  draftStorage(owner).setItem(KEY, JSON.stringify({ version: 1, entries }));
}

const uncertain = (saved: TaskRoomDraftRecovery) =>
  !!saved.unconfirmed || !!saved.unconfirmedMessage;

/** The entry this page last moved to each person, exactly as it was saved. */
const movedHere = new Map<string, string>();

/**
 * The draft to open with. `onPage` means this page's own typing: it goes back
 * into the composer as it was, where an earlier visit's draft is offered.
 *
 * Words typed before the person was confirmed move to that person here, always
 * into the tab's storage and always under their name. If they already had a
 * draft, both are kept: as one message when they are going to the same place.
 * Otherwise one is set aside and opens when the other is done with: the earlier
 * one, or the later one while an unanswered send must first be settled.
 * Repeating this moves nothing twice.
 */
export function openTaskRoomDraft(owner: string): {
  saved?: TaskRoomDraftRecovery;
  onPage: boolean;
} {
  const saved = readTaskRoomDraft(owner);
  if (draftAwaitsPerson(owner)) return { saved, onPage: !!saved };
  for (const waiting of waitingDraftKeys(owner)) {
    const typed = readTaskRoomDraft(waiting);
    if (!typed) continue;
    try {
      claim(owner, typed);
    } catch {
      // Storage refused, so nothing moved. Show the words all the same.
      return saved
        ? { saved, onPage: false }
        : { saved: { ...typed, owner }, onPage: true };
    }
    removeTaskRoomDraft(waiting, typed);
  }
  if (!readTaskRoomDraft(owner)) openSetAside(owner);
  const opened = readTaskRoomDraft(owner);
  return {
    saved: opened,
    onPage: !!opened && movedHere.get(owner) === JSON.stringify(opened),
  };
}

/** Saves what was typed on this page under its writer, beside what they had. */
function claim(owner: string, typed: TaskRoomDraftRecovery): void {
  const mine = { ...typed, owner };
  const entries = read(owner);
  const saved = entries.find((item) => item.owner === owner);
  const others = entries.filter((item) => item.owner !== owner);
  const joined = saved && {
    ...mine,
    leadingPerson: (saved.draft ? saved : typed).leadingPerson,
    draft: joinDraftText(saved.draft, typed.draft),
  };
  if (!saved) write(owner, [...others, mine]);
  else if (uncertain(saved)) {
    // The answer still owed comes first, so the page's words wait beside it.
    write(owner, [...entries, { ...mine, owner: nextAside(owner, entries) }]);
    return;
  } else if (
    joined &&
    !uncertain(typed) &&
    saved.recipient?.id === typed.recipient?.id &&
    entry(joined)
  )
    write(owner, [...others, joined]);
  else
    write(owner, [
      ...others,
      { ...saved, owner: nextAside(owner, entries) },
      mine,
    ]);
  movedHere.set(owner, JSON.stringify(readTaskRoomDraft(owner)));
}

/** The composer is free: the person's oldest draft set aside opens in it. */
function openSetAside(owner: string): void {
  const prefix = setAsideKeyPrefix(owner);
  const entries = read(owner);
  const aside = prefix && entries.find((item) => item.owner.startsWith(prefix));
  if (!aside) return;
  const mine = { ...aside, owner };
  write(owner, [...entries.filter((item) => item !== aside), mine]);
  movedHere.set(owner, JSON.stringify(mine));
}

function nextAside(owner: string, entries: TaskRoomDraftRecovery[]): string {
  const prefix = setAsideKeyPrefix(owner);
  if (!prefix) throw new Error('Only a confirmed person sets a draft aside');
  let number = 0;
  while (entries.some((item) => item.owner === `${prefix}${number}]`)) number++;
  return `${prefix}${number}]`;
}
