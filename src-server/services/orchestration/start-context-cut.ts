import { STATION_CONFINEMENT_RECORD_METADATA_KEY } from '@kontourai/station-contracts/execution-confinement';
import {
  PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY,
  STATION_INSTRUCTIONS_TURN_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';

/**
 * Station's own notes on an event that somebody outside reads. Every other
 * `station…` note stays inside, so a new one does too until it is added here
 * with its reader.
 */
const NOTES_THAT_GO_OUT: ReadonlySet<string> = new Set([
  // A Station that sent a Task here shows how it is confined.
  STATION_CONFINEMENT_RECORD_METADATA_KEY,
  // The details of an answer show what the turn was given: sizes, never text.
  PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY,
  STATION_INSTRUCTIONS_TURN_METADATA_KEY,
]);

const staysInside = (key: string) =>
  /^station[A-Z]/.test(key) && !NOTES_THAT_GO_OUT.has(key);

/**
 * An event as it leaves Station, to anybody: a browser, another Station, a
 * command line. What a chat started from stays behind: the Project's
 * instructions, the titles of its memory notes and the Task's brief. Only the
 * engine and a later session of the same chat need them, and both read the
 * store.
 *
 * The stored event stays as it is. Every route and stream that sends events
 * goes through here, so a record from an earlier version, or of a chat that
 * belongs to an invited person, can't carry them out either.
 */
export function withoutStartContext(
  event: CanonicalRuntimeEvent,
): CanonicalRuntimeEvent {
  const metadata = (event as { metadata?: Record<string, unknown> }).metadata;
  if (!metadata || !Object.keys(metadata).some(staysInside)) return event;
  return {
    ...event,
    metadata: Object.fromEntries(
      Object.entries(metadata).filter(([key]) => !staysInside(key)),
    ),
  } as CanonicalRuntimeEvent;
}

/** Every event of a window as it leaves; the window itself stays as it is. */
export function windowWithoutStartContext<
  W extends { events: readonly { event: CanonicalRuntimeEvent }[] } | null,
>(window: W): W {
  if (!window) return window;
  return {
    ...window,
    events: window.events.map((entry) => ({
      ...entry,
      event: withoutStartContext(entry.event),
    })),
  };
}

/** A whole value that is a place on the computer, not text that mentions one. */
const isFolder = (value: unknown) =>
  typeof value === 'string' &&
  /^(?:\/[^/\s]+\/|~[\\/]|[A-Za-z]:[\\/]|\\\\)/.test(value);

/**
 * Fields for words: a chat's title can be a path, because somebody's first
 * message was one. Words are never cut, whatever they say.
 */
const WORDS =
  /^(?:title|label|text|name|message|reason|prompt|summary|description)$|[a-z](?:Title|Label|Text|Name|Message|Reason|Prompt|Summary|Description)$/;

/** The same facts without the places in them, however deep. */
function withoutFolders(value: unknown): unknown {
  if (Array.isArray(value))
    return value.filter((item) => !isFolder(item)).map(withoutFolders);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, item]) => key !== 'cwd' && (WORDS.test(key) || !isFolder(item)),
      )
      .map(([key, item]) => [key, withoutFolders(item)]),
  );
}

/**
 * A chat as somebody other than the Station's owner reads it: without the
 * folder it runs in, which is the owner's and often names them.
 */
export const sessionWithoutFolder = <S extends object>(session: S): S =>
  withoutFolders(session) as S;

/**
 * An event for the same reader. Only the events in which Station itself says
 * how the chat runs: what people and agents wrote, and the tools they used,
 * stays as it is and may still name a folder.
 */
export function eventWithoutFolder(
  event: CanonicalRuntimeEvent,
): CanonicalRuntimeEvent {
  return event.method === 'session.started' ||
    event.method === 'session.configured'
    ? (withoutFolders(event) as CanonicalRuntimeEvent)
    : event;
}

/**
 * A frame of the live stream for the same reader; `data` is its JSON. Every
 * kind of frame is cut, because more than one carries the list of chats. Only
 * an event keeps what was written in it.
 */
export function frameWithoutFolder(kind: string, data: string): string {
  if (kind !== SERVER_EVENTS.ORCHESTRATION_EVENT)
    return JSON.stringify(withoutFolders(JSON.parse(data)));
  // Most events are an answer being written; they are passed on unread.
  if (!/"method":"session\.(?:started|configured)"/.test(data)) return data;
  const { event, ...rest } = JSON.parse(data);
  return JSON.stringify({
    ...(withoutFolders(rest) as object),
    event: eventWithoutFolder(event),
  });
}
