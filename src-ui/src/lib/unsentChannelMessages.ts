import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type ProjectRoomMessageIntent,
  parseProjectRoomMessageIntent,
} from '@kontourai/station-sdk/project-rooms';
import { outboundRecords } from './outboundQueue';

/**
 * Channel messages that Station has not confirmed, kept beside the chats' own
 * unsent ones until their author sends or discards them. Station takes one
 * `intentId` once, so sending a kept message again can never post it twice.
 */
const STORAGE_KEY = 'station-unsent-channel-messages-v1';
/** A send that a closed window left behind is the person's again after this. */
export const CHANNEL_SEND_MS = 30_000;

export interface UnsentChannelMessage {
  /** The author at their Station: `unsentOwner`. Nobody else is shown it. */
  owner: string;
  projectId: string;
  /** The Project's address: all that is known of it once it can't be opened. */
  slug: string;
  /** Absent for the Project's default channel. */
  channelId?: string;
  /** What the channel was called, for when it is gone. */
  channelName: string;
  message: ProjectRoomMessageIntent;
  createdAt: number;
  /** A window sends it until then, unless it says otherwise before. */
  sendingUntil?: number;
  /** Station turned it down, so sending it again changes nothing by itself. */
  refused?: 'access' | 'other';
}

function isKept(value: unknown): value is UnsentChannelMessage {
  if (typeof value !== 'object' || value === null) return false;
  const kept = value as Partial<UnsentChannelMessage>;
  if (
    typeof kept.owner !== 'string' ||
    typeof kept.projectId !== 'string' ||
    typeof kept.slug !== 'string' ||
    typeof kept.channelName !== 'string' ||
    typeof kept.createdAt !== 'number'
  )
    return false;
  try {
    parseProjectRoomMessageIntent(kept.message);
    return true;
  } catch {
    return false;
  }
}

/** Entries another build wrote and this one cannot read stay as they are. */
const entries = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const isMessage = (value: unknown, owner: string, intentId: string) =>
  isKept(value) && value.owner === owner && value.message.intentId === intentId;

/** Whether it was written in this Project, named by its id or its address. */
export const isInProject = (kept: UnsentChannelMessage, project: string) =>
  kept.projectId === project || kept.slug === project;

/** One author's unsent messages in a Project, the earliest first. */
export async function readUnsentChannelMessages(
  owner: string,
  project: string,
): Promise<UnsentChannelMessage[]> {
  return entries(await outboundRecords.read(STORAGE_KEY))
    .filter(isKept)
    .filter((kept) => kept.owner === owner && isInProject(kept, project))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Adds it, or replaces what is kept under the same `intentId`. */
export const keepUnsentChannelMessage = (kept: UnsentChannelMessage) =>
  outboundRecords.update(STORAGE_KEY, (value) => {
    const list = entries(value);
    const same = (item: unknown) =>
      isMessage(item, kept.owner, kept.message.intentId);
    return list.some(same)
      ? list.map((item) => (same(item) ? kept : item))
      : [...list, kept];
  });

/** What is not there leaves everything as it is: nothing written, nobody told. */
export const dropUnsentChannelMessage = (owner: string, intentId: string) =>
  outboundRecords.update(STORAGE_KEY, (value) => {
    const list = entries(value);
    return list.some((item) => isMessage(item, owner, intentId))
      ? list.filter((item) => !isMessage(item, owner, intentId))
      : value;
  });

export const onUnsentChannelMessages = outboundRecords.subscribe;

/** What a failed send proves: Station said no, or nothing at all. */
export function channelRefusal(
  error: unknown,
): UnsentChannelMessage['refused'] | undefined {
  if (!(error instanceof StationHttpError)) return undefined;
  if ([403, 404, 410].includes(error.status)) return 'access';
  // Signing in again, waiting or a slower pace is all these ask for.
  if ([401, 408, 409, 425, 429].includes(error.status)) return undefined;
  return error.status >= 400 && error.status < 500 ? 'other' : undefined;
}

const OLD_PREFIX = 'station-project-room:';

/**
 * Messages an earlier build kept in this tab under a name that changed with
 * every reload. The ones this person wrote in this Project come over; anybody
 * else's stay, and go with the tab.
 */
export function takeOldUnsentMessages(input: {
  apiBase: string;
  projectId: string;
  slug: string;
  actorId: string;
}): { channelId?: string; message: ProjectRoomMessageIntent; key: string }[] {
  const found = [];
  try {
    for (const key of Object.keys(sessionStorage)) {
      const [, scope, channelId] =
        /^station-project-room:(\[.*?\])(?::channel:([0-9a-f-]+))?$/.exec(
          key,
        ) ?? [];
      if (!key.startsWith(OLD_PREFIX) || !scope) continue;
      try {
        const [apiBase, , projectId, slug] = JSON.parse(scope) as string[];
        const message = parseProjectRoomMessageIntent(
          JSON.parse(sessionStorage.getItem(key) ?? ''),
        );
        if (
          apiBase === input.apiBase &&
          projectId === input.projectId &&
          slug === input.slug &&
          message.expectedProjectId === input.projectId &&
          message.expectedActorId === input.actorId
        )
          found.push({ key, message, ...(channelId ? { channelId } : {}) });
      } catch {
        // Not a message, or one nobody can read any more.
      }
    }
  } catch {
    // Storage refused: there is nothing to take over.
  }
  return found;
}
