import type {
  AutomationAction,
  AutomationPollStream,
  AutomationPollStreamReason,
  AutomationRefusalReason,
  AutomationRuleChatRefusal,
  AutomationStartFailure,
  AutomationSuppressionReason,
  AutomationUnknownResult,
} from '@kontourai/station-contracts/automation';
import { DOCKER_REPAIRS_ON_WINDOWS } from '@kontourai/station-contracts/isolated-repair';
import type { SemanticTone } from '@kontourai/ui/react';

/**
 * #5869: the one place the Automations settings turn a typed automation
 * value into words. Each table is typed over its contract's whole list, so
 * a new reason fails the build until it has words here.
 */

/**
 * A dispatch action's approval posture in a few words, the same on its rule's
 * row and on a Task it started. An omitted mode is `ask`, as the runtime
 * reads it; only `connection-default` leaves approval to the Agent.
 */
export function automationApprovalWords(
  action: AutomationAction,
): string | undefined {
  if (action.kind !== 'dispatch-task') return undefined;
  // #5869: a rule in steps runs in text only: there is nothing to approve.
  if (action.steps) return 'Answers in text, no tools';
  if (action.approvalMode === 'auto') return 'Approves its own tool calls';
  if (action.approvalMode === 'connection-default')
    return "Agent's own approval settings";
  return 'Asks before acting';
}

/** The action a rule names, whether it is live or only observing. */
export const AUTOMATION_ACTION_LABELS: Readonly<
  Record<AutomationAction['kind'], string>
> = {
  'dispatch-task': 'Start a Task',
  'isolated-repair': 'Isolated repair',
  'post-to-thread': 'Post to a chat',
};

/** A source's stream, as its row names it. */
export const AUTOMATION_STREAM_LABELS: Readonly<
  Record<AutomationPollStream, string>
> = {
  workflow_run: 'Workflow runs',
  issue: 'New issues',
  pull_request: 'New pull requests',
};

/** Why a delivery was refused, suppressed or failed to start. */
const AUTOMATION_DELIVERY_REASON_WORDS: Readonly<
  Record<
    | AutomationRefusalReason
    | AutomationSuppressionReason
    | AutomationStartFailure
    | AutomationUnknownResult,
    string
  >
> = {
  disabled: 'Source or rule is off',
  unknown_source: 'Unknown source',
  revoked_source: 'Source was revoked',
  invalid_signature: 'Signature did not match',
  wrong_repository: 'Wrong repository',
  stale_event: 'Too old to act on',
  malformed_request: 'Unreadable event',
  rate_limited: 'Too many deliveries',
  policy_unavailable: 'Rules could not be read',
  policy_changed: 'Rule changed before it started',
  project_unavailable: 'Project not found',
  admission_refused: 'Station couldn’t place the Task',
  clock_behind: 'Dated far after this Station’s clock',
  no_turn: 'Didn’t get a turn in the chat',
  docker_repairs_on_windows: DOCKER_REPAIRS_ON_WINDOWS,
  'episode-active': 'Episode already running',
  'episode-exhausted': 'Episode used every attempt',
  'episode-indeterminate': 'An earlier attempt’s result is unknown',
  'rate-limited': 'Hourly start limit reached',
  'rule-active-limit': 'Rule already running',
  'concurrency-limit': 'Station is at its run limit',
  'step-wait-limit': 'Too many runs waiting for an answer',
  'agent-option-unsupported': 'Agent can’t take this approval setting',
  'agent-own-approval-required': 'Agent uses its own approval settings',
  'task-not-canceled': 'Task could not be canceled',
  'untrusted-marks-unavailable': 'Chat could not be marked untrusted',
  'repair-not-started': 'Repair stopped before anything ran',
  'repair-result-unknown': 'Repair stopped while running, result unknown',
};

/** Reasons that are always told in words: a person set the repair up here. */
export const REPAIR_DELIVERY_REASONS: ReadonlySet<string> = new Set([
  'repair-not-started',
  'repair-result-unknown',
]);

/** Why a rule that writes in a chat writes nothing there now. */
export const AUTOMATION_CHAT_REFUSAL_WORDS: Readonly<
  Record<AutomationRuleChatRefusal, string>
> = {
  'chat-missing': 'Writes nothing: the chat no longer exists.',
  'chat-not-owners': 'Writes nothing: the chat isn’t yours.',
  'chat-unknown':
    'Writes nothing right now: Station can’t tell whose chat this is.',
};

/** A delivery reason's words, or the reason itself if it is unknown here. */
export function deliveryReasonWords(reason: string): string {
  return (
    (AUTOMATION_DELIVERY_REASON_WORDS as Readonly<Record<string, string>>)[
      reason
    ] ?? reason
  );
}

export type StreamStateWords = Readonly<{
  label: string;
  tone: SemanticTone;
  /** One sentence on what it means and what helps, when there is one. */
  detail?: string;
}>;

/** A stream's last look that was not complete, in words. */
export const AUTOMATION_STREAM_REASON_WORDS: Readonly<
  Record<AutomationPollStreamReason, StreamStateWords>
> = {
  unauthorized: {
    label: 'Credential refused',
    tone: 'negative',
    detail: 'GitHub refused the source’s credential. Replace the credential.',
  },
  credential_unresolved: {
    label: 'No credential',
    tone: 'negative',
    detail:
      'Station couldn’t read the source’s credential. Check its saved secret.',
  },
  not_found: {
    label: 'Not found',
    tone: 'negative',
    detail: 'GitHub found no such repository, or this credential can’t see it.',
  },
  forbidden: {
    label: 'No access',
    tone: 'negative',
    detail:
      'The credential can’t read this repository’s issues or pull requests. Give it read access.',
  },
  rate_limited: {
    label: 'Rate limited',
    tone: 'caution',
    detail:
      'GitHub’s request allowance is used up. Station looks again after it resets.',
  },
  unavailable: {
    label: 'Unavailable',
    // Station tries again by itself; nothing waits on a person.
    tone: 'caution',
    detail:
      'GitHub couldn’t be reached or answered with an error. Station tries again.',
  },
  incomplete: {
    label: 'Behind',
    tone: 'caution',
    detail:
      'The last look ended before the newest item. The next look goes on.',
  },
  not_yet: {
    label: 'Waiting',
    tone: 'neutral',
    detail:
      'A new item is dated after this Station’s clock. It waits for the clock.',
  },
  clock_behind: {
    label: 'Clock behind',
    tone: 'caution',
    detail:
      'This Station’s clock is behind. Items dated far ahead were passed; set the clock.',
  },
  invalid_cursor: {
    label: 'Stopped',
    tone: 'negative',
    detail: 'Its saved place can’t be read. Start it again from now to go on.',
  },
  repository_changed: {
    label: 'Stopped',
    tone: 'negative',
    detail: 'The repository was replaced. Start it again from now to go on.',
  },
};

/** A stream that is not looked at now, or has not been looked at yet. */
export const AUTOMATION_STREAM_IDLE_WORDS = {
  sourceOff: { label: 'Off', tone: 'neutral', detail: 'The source is off.' },
  noRule: { label: 'No rule', tone: 'neutral' },
  firstLook: {
    label: 'First look soon',
    tone: 'neutral',
    detail: 'Station hasn’t looked yet. The first look sets where it starts.',
  },
  working: { label: 'Working', tone: 'positive' },
} as const satisfies Record<string, StreamStateWords>;

/** "Behind by 40 items", when an incomplete look knows how far. */
export function behindWords(behind: number | undefined): string | undefined {
  if (behind === undefined) return undefined;
  return `Behind by ${behind} item${behind === 1 ? '' : 's'}.`;
}
