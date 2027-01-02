/**
 * Authority model v2 (RD-7): the one table of event kinds a live stream held
 * to Project roles may carry, for both streams that relay them: the general
 * `/events` stream and the Session stream `/api/orchestration/events`. Each
 * entry names the filter its stream applies per reader and says why the
 * kind is safe under it. A kind that is not here is dropped for such a
 * stream; the operator's streams are not held to this table.
 *
 * Approvals, notifications and navigation are not here: on `/events` they are
 * the operator's (navigation for good; approvals and notifications until a
 * per-record audience lands and adds its entries here).
 */
import {
  SERVER_EVENT_BROADCAST_SAFETY,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';

export type PersonStream = 'events' | 'orchestration-events';

export interface PersonStreamKind {
  readonly stream: PersonStream;
  readonly matches: (kind: string) => boolean;
  /** Where the stream decides each record for the reader. */
  readonly filter: string;
  readonly reason: string;
}

const named =
  (...kinds: readonly string[]) =>
  (kind: string) =>
    kinds.includes(kind);

export const PERSON_STREAM_KINDS: readonly PersonStreamKind[] = [
  {
    stream: 'events',
    matches: (kind) =>
      SERVER_EVENT_BROADCAST_SAFETY[
        kind as keyof typeof SERVER_EVENT_BROADCAST_SAFETY
      ] === 'broadcast',
    filter: 'none: every reader gets it',
    reason:
      'Ambient facts about this Station that name no one’s work, by their declared broadcast safety.',
  },
  {
    stream: 'events',
    matches: (kind) => kind.startsWith('plugins:'),
    filter: 'canReadPluginEvent: the reader’s own app projection',
    reason: 'Apps, as the reader may see them.',
  },
  {
    stream: 'events',
    matches: named(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT),
    filter: 'canReadPluginDraftEvent: per reader',
    reason: 'Project app drafts the reader may see.',
  },
  {
    stream: 'events',
    matches: named(
      SERVER_EVENTS.ANSWER_ASSESSMENT_UPDATED,
      SERVER_EVENTS.ANSWER_NARRATIVE_UPDATED,
    ),
    filter:
      'canReadAnswerAssessmentEvent / canReadAnswerNarrativeEvent: the Session',
    reason: 'Answers in a Session the reader may read.',
  },
  {
    stream: 'orchestration-events',
    matches: named(
      SERVER_EVENTS.ORCHESTRATION_EVENT,
      SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
      SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION,
    ),
    filter: 'canUserReadSession: the record’s Session',
    reason: 'Events of a Session the reader may read.',
  },
  {
    stream: 'orchestration-events',
    matches: named(
      SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED,
      SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED,
    ),
    filter: 'canRead captured by the producer for that Session’s readers',
    reason: 'A Session list or start change the reader may read.',
  },
  {
    stream: 'orchestration-events',
    matches: named(SERVER_EVENTS.ORCHESTRATION_INBOX_CHANGED),
    filter: 'canUserReadConversation: the conversation',
    reason: 'A conversation the reader may read.',
  },
  {
    stream: 'orchestration-events',
    matches: named(SERVER_EVENTS.READ_MARKERS_CHANGED),
    filter: 'personKey: the reader’s own key only',
    reason: 'The reader’s own read markers.',
  },
];

/** Whether a stream held to Project roles may carry this kind at all. */
export function personStreamCarries(
  stream: PersonStream,
  kind: string,
): boolean {
  return PERSON_STREAM_KINDS.some(
    (entry) => entry.stream === stream && entry.matches(kind),
  );
}
