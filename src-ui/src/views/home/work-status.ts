import {
  INTERRUPTION_SENTENCES,
  OWNED_WORK_STATUS_WORDS,
  SESSION_STATUS_WORDS,
} from '@kontourai/station-contracts/session-attention';
import { parseEpochMs } from '../../utils/parseEpochMs';
import { formatDuration } from '../../utils/relativeTime';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import type { HomeWorkItem } from './home-view-model';
import type { WorkAttentionKind, WorkFacts } from './work-facts';

/**
 * THE STATUS LADDER (#3042): one function decides a work item's single
 * status line AND the lane it sits in, so a row, its lane heading and the
 * counts over that lane cannot disagree. `partitionHomeWorkItems` reads the
 * lane from here; the shared inbox row reads the line.
 *
 * Pure and `now`-injected. Two inputs, with different jobs:
 *
 * - THE ITEM decides the rung's family and therefore the lane. That is a
 *   switch on `lifecycleLabel` and `controlMode`, plus the item's armed
 *   `nextWakeUpAt` when a settled turn is waiting to resume: the
 *   label is already the product's one answer to "what state is this in".
 *   In particular "an owed decision outranks running" is decided where the
 *   label is: the shared attention fold (`sessionAttentionDisposition`)
 *   files an awaiting session ahead of an active one even while its turn is
 *   still open, and a chat's pending approval is read before its running
 *   state. This function does not re-decide it.
 * - THE FACTS (`WorkFacts`, derived beside the item) refine the status:
 *   which thing is owed, which tool is running, and which cleanup is in flight. They
 *   also identify a resumable delegation whose completed result has been read.
 *   Its Done status stays intact when it returns to open work. Unknown
 *   cleanup stays visible in the idle lane when nothing is in flight.
 *
 * Rungs, in the order a reader should expect them down an inbox:
 *
 *  needs approval, needs answer, waiting on you, queued to send,
 *  blocked, interrupted                          (Needs you)
 *  failed, stopped                               (finished)
 *  elsewhere                                     (Idle)
 *  N sub-agents, owned cleanup, quiet, running, scheduled (Running)
 *  draft                                         (Drafts)
 *  done                       (finished, or idle after a resumable result is read)
 *  idle, unknown cleanup alone                  (Idle)
 *
 * THE ONLY SOURCE OF STATUS WORDS. Every list, card, sheet, pane, banner and
 * strip that names a conversation's state renders `word` (or `line`) from
 * here; `session-state-word-consistency.test.ts` fails on a synonym written
 * anywhere else. The words are short on purpose: the row corner already
 * carries the time, so an idle row says "Idle" and nothing about when; a
 * reason (why it failed, why nothing here can answer it) is `reason`, read
 * by the hover card and the Details sheet, never printed on the row.
 *
 * NOT ON THE LADDER, because nothing computes it: "a sub-agent needs
 * approval". Child work reports only running/settled per child
 * (`ChildWorkItem.status`); a parent's summary carries no request state for
 * its children. A delegated child that needs approval is its own session and
 * reaches the approval rung through its own row.
 */

export type LiveLaneId = 'needsYou' | 'running' | 'idle';

/** Where the ladder files an item. `finished` covers both finished lanes;
 *  which of the two is the partition's acknowledgement/linger question. */
export type WorkLane = LiveLaneId | 'finished' | 'drafts' | 'external';

export type WorkStatusRung =
  | 'external'
  | WorkAttentionKind
  | 'notSent'
  | 'failed'
  | 'stopped'
  | 'unanswerable'
  | 'childWork'
  | 'scheduled'
  | 'quiet'
  | 'running'
  | 'draft'
  | 'done'
  | 'cutOff'
  | 'idle';

/**
 * The colour discipline for Home/inbox surfaces (archive#1099): colour is
 * reserved for exactly three meanings — act-now, in-motion and broken.
 * Every other state is `neutral`, an unlabelled resting state and not a
 * fourth colour meaning. `caution` is the act-now hue without its urgency:
 * something worth a look that is not owed to the user, so it never pulses.
 */
export type WorkStatusTone =
  | 'attention'
  | 'caution'
  | 'active'
  | 'broken'
  | 'neutral';

export interface WorkStatus {
  rung: WorkStatusRung;
  lane: WorkLane;
  tone: WorkStatusTone;
  /** The status word. Always present: status is never colour-only. */
  word: string;
  /** What the word is about (the running tool, a failure's cause). */
  detail?: string;
  /**
   * The longer form behind the word, for the hover card and the Details
   * sheet: why nothing here can answer, why a run was stopped, where an
   * attached transcript was started. Never on the row itself.
   */
  reason?: string;
  /**
   * Epoch ms the line's ticking duration counts from, only while a turn is
   * open: the turn's start, or for a quiet run the instant it went quiet.
   */
  since?: number;
  /** Start of the observed open turn, including quiet and sub-agent rungs. */
  turnStartedAt?: number;
  childWorkCount?: number;
  /** The whole line as text at `now`. */
  line: string;
}

type Rung = Omit<WorkStatus, 'line'>;

/**
 * The ladder's word for one kind of owed decision, for a surface that marks
 * that decision without a whole row to classify: the transcript's approval
 * marker says the pill's "Needs approval" from here, not from a copy.
 */
export function attentionWord(kind: WorkAttentionKind): string {
  return SESSION_STATUS_WORDS[kind];
}

/**
 * What a chat that needs the person says: what it asks for, the same in every
 * list, in the open chat and in the bell. Without a recorded kind, only that it
 * needs them.
 */
export const askingWord = (kind: WorkAttentionKind = 'waiting'): string =>
  kind === 'waiting' ? WORK_STATUS_WORDS.needsYou : attentionWord(kind);

/** The open requests that ask something; the unsent messages are one more. */
export function openQuestions(facts: WorkFacts | undefined): number {
  return (facts?.openRequests ?? 0) - (facts?.notSent ? 1 : 0);
}

/**
 * What a Task waits on a person for, by how its words end; an agent's name
 * only ever stands in front. `work-status.test.ts` pins them to the board's
 * derivation.
 */
const TASK_ATTENTION: readonly [RegExp, WorkStatusRung][] = [
  [/ approval$/, 'approval'],
  [/ (answer|question)$/i, 'answer'],
  [/ interrupted$/i, 'interrupted'],
  [
    / (blocked|Fix attempts used|Repair didn't start|Repair stopped)$/i,
    'blocked',
  ],
];

/**
 * The rung in the lane the bell gives it (`WorkFacts.openRequests`). A row
 * whose request the bell does not list is at work, or it waits: a Task that is
 * blocked or up for review, a message that goes out by itself, a chat the
 * person put off. It keeps its word, unless that says it needs them.
 */
function rungFor(item: HomeWorkItem, facts: WorkFacts | undefined): Rung {
  const own = ownRungFor(item, facts);
  const requests = facts?.openRequests;
  if (requests === undefined || own.lane === 'external') return own;
  // What the person asked never reached the agent: that comes before how the
  // chat stood, and after anything it asks them.
  if (facts?.notSent && openQuestions(facts) === 0)
    return {
      rung: 'notSent',
      lane: 'needsYou',
      tone: 'broken',
      word: WORK_STATUS_WORDS.notSent,
    };
  if (requests > 0)
    return own.lane === 'needsYou'
      ? own
      : {
          rung: facts?.attention ?? 'waiting',
          lane: 'needsYou',
          tone: 'attention',
          word: askingWord(facts?.attention),
        };
  if (own.lane !== 'needsYou') return own;
  // Cut-off work the person marked done keeps the word, and rests.
  if (own.rung === 'interrupted' && !facts?.activity)
    return { ...own, tone: 'neutral', lane: 'finished', since: undefined };
  const saysNeedsYou =
    own.rung === 'approval' ||
    own.rung === 'answer' ||
    own.word === WORK_STATUS_WORDS.needsYou;
  return {
    ...own,
    ...(saysNeedsYou ? { word: SESSION_STATUS_WORDS.scheduled } : {}),
    tone: own.tone === 'attention' ? 'caution' : own.tone,
    lane: facts?.activity
      ? 'running'
      : own.rung === 'failed'
        ? 'finished'
        : 'idle',
  };
}

function ownRungFor(item: HomeWorkItem, facts: WorkFacts | undefined): Rung {
  if (item.kind === 'task') {
    // The word and the lifecycle are the Tasks board's (`deriveTaskLane`).
    const word = item.kindLabel;
    switch (item.lifecycleLabel) {
      case 'Needs attention':
        // Review waits on a person without a kind of its own.
        return {
          rung:
            TASK_ATTENTION.find(([ending]) => ending.test(word))?.[1] ??
            'waiting',
          lane: 'needsYou',
          tone: 'attention',
          word,
        };
      case 'Failed':
        // The board files a Task whose run broke under Needs you.
        return { rung: 'failed', lane: 'needsYou', tone: 'broken', word };
      case 'Running':
        // The board's Running is an observed run in flight, not a stored
        // "in progress".
        return { rung: 'running', lane: 'running', tone: 'active', word };
      case 'Completed':
        return { rung: 'done', lane: 'finished', tone: 'neutral', word };
      case 'Stopped':
        return { rung: 'stopped', lane: 'finished', tone: 'neutral', word };
      default:
        return { rung: 'idle', lane: 'idle', tone: 'neutral', word };
    }
  }
  if (item.controlMode === 'read-only-attached') {
    // Engine identity does not establish which app started this conversation.
    // The word says only that this Station cannot answer in it.
    return {
      rung: 'external',
      lane: 'external',
      tone: 'neutral',
      word: SESSION_STATUS_WORDS.elsewhere,
      reason: `${item.agentLabel} · Replies unavailable here`,
    };
  }
  if (
    item.nextWakeUpAt &&
    parseEpochMs(item.nextWakeUpAt) !== undefined &&
    (item.lifecycleLabel === 'Completed' || item.lifecycleLabel === 'Recent')
  )
    return {
      rung: 'scheduled',
      lane: 'running',
      tone: 'neutral',
      word: SESSION_STATUS_WORDS.scheduled,
    };
  switch (item.lifecycleLabel) {
    case 'Needs attention': {
      // With no recorded kind (no facts, an older server)
      // something is still owed; it reads as the generic rung.
      const kind = facts?.attention ?? 'waiting';
      return {
        rung: kind,
        lane: 'needsYou',
        tone: 'attention',
        word: askingWord(kind),
        ...(kind === 'interrupted' && facts?.interruptedWork
          ? { reason: INTERRUPTION_SENTENCES[facts.interruptedWork] }
          : {}),
        ...(facts?.attentionStartedAt !== undefined
          ? { since: facts.attentionStartedAt }
          : {}),
      };
    }
    case 'Failed':
      // The one reason that stays on the row: why it broke is what the user
      // needs before anything else.
      return {
        rung: 'failed',
        lane: 'finished',
        tone: 'broken',
        word: WORK_STATUS_WORDS.failed,
        detail:
          typeof item.failureNotice === 'string'
            ? item.failureNotice
            : item.failureNotice?.body,
      };
    case 'Stopped':
      return {
        rung: 'stopped',
        lane: 'finished',
        tone: 'neutral',
        word: WORK_STATUS_WORDS.canceled,
        reason:
          typeof item.failureNotice === 'string'
            ? item.failureNotice
            : item.failureNotice?.body,
      };
    case 'Unanswerable':
      return {
        rung: 'unanswerable',
        lane: 'idle',
        tone: 'neutral',
        word: SESSION_STATUS_WORDS.elsewhere,
        reason: item.unanswerableNotice,
      };
    case 'Running': {
      const activity = facts?.activity;
      const turnStartedAt = parseEpochMs(activity?.turnStartedAt);
      const ownedState = facts?.ownedWorkState;
      if (ownedState && ownedState !== 'running')
        return {
          rung: 'childWork',
          lane:
            ownedState === 'unknown' &&
            !facts?.ownedWorkInFlight &&
            !facts?.activity
              ? 'idle'
              : 'running',
          tone: ownedState === 'unknown' ? 'caution' : 'active',
          word: OWNED_WORK_STATUS_WORDS[ownedState],
          detail:
            ownedState === 'unknown'
              ? facts?.ownedStopReasons?.join(' ')
              : undefined,
        };
      const children = activity?.childWorkCount ?? 0;
      if (children > 0) {
        return {
          rung: 'childWork',
          lane: 'running',
          tone: 'active',
          word: `${children} sub-agent${children === 1 ? '' : 's'}`,
          since: turnStartedAt,
          turnStartedAt,
          childWorkCount: children,
        };
      }
      // The watchdog's own silence marker, never a comparison of
      // `updatedAt` with the clock (see `HomeWorkItem.turnProgress`).
      //
      // Its own rung, in the caution tone, so a silent run is never drawn
      // like a healthy one. The word is the observation itself, not
      // "Stalled": the contract says a quiet run can be expected (a long
      // tool call), so a verdict would claim more than the watchdog
      // computed. The turn is still open and nothing is owed to the user,
      // so the lane stays Running; the tool still running is kept as the
      // detail because it is usually why.
      const silentSince = parseEpochMs(
        item.turnProgress?.progressSilence?.silentSinceEventAt,
      );
      if (silentSince !== undefined) {
        return {
          rung: 'quiet',
          lane: 'running',
          tone: 'caution',
          word: 'Quiet',
          detail: activity?.toolName,
          since: silentSince,
          turnStartedAt,
        };
      }
      return {
        rung: 'running',
        lane: 'running',
        tone: 'active',
        word: WORK_STATUS_WORDS.working,
        detail: activity?.toolName,
        since: turnStartedAt,
        turnStartedAt,
      };
    }
    case 'Draft':
      return {
        rung: 'draft',
        lane: 'drafts',
        tone: 'neutral',
        word: SESSION_STATUS_WORDS.draft,
      };
    case 'Completed':
      // A turn that completed at the engine's output limit is over, but its
      // reply is incomplete: worth a look, never "Done".
      // Either way a read result of a resumable delegation returns to open
      // work, as Done does.
      return {
        ...(facts?.cutOff
          ? {
              rung: 'cutOff' as const,
              tone: 'caution' as const,
              word: WORK_STATUS_WORDS.cutOff,
            }
          : {
              rung: 'done' as const,
              tone: 'neutral' as const,
              word:
                item.delegationEnvironmentKind === 'peer'
                  ? SESSION_STATUS_WORDS.done
                  : WORK_STATUS_WORDS.idle,
            }),
        lane:
          facts?.resumableDelegationResult && item.unread === false
            ? 'idle'
            : 'finished',
      };
    default:
      return {
        rung: 'idle',
        lane: 'idle',
        tone: 'neutral',
        word: WORK_STATUS_WORDS.idle,
      };
  }
}

export function hasUnseenDelegationResult(
  item: HomeWorkItem,
  facts?: WorkFacts,
): boolean {
  return (
    facts?.resumableDelegationResult === true &&
    item.unread === true &&
    item.lifecycleLabel === 'Completed' &&
    rungFor(item, facts).lane === 'finished'
  );
}

/**
 * `facts` are the item's `WorkFacts`, derived beside it; without them the
 * line and lane follow the recorded lifecycle.
 */
export function workStatus(
  item: HomeWorkItem,
  now: number,
  facts?: WorkFacts,
  observationUnavailable = false,
): WorkStatus {
  const known = rungFor(item, facts);
  const rung =
    observationUnavailable || facts?.stationSilent
      ? {
          ...known,
          word: `Last known: ${known.word}`,
          tone: 'neutral' as const,
          since: undefined,
          turnStartedAt: undefined,
        }
      : known;
  const line = [
    rung.word,
    rung.detail,
    rung.since !== undefined ? formatDuration(now - rung.since) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  return { ...rung, line };
}

/**
 * The line without its duration: the word and what it is about. For text
 * that does not tick (a tooltip, a title): a duration frozen at a list's
 * coarse `now` would disagree with the ticking number beside it.
 */
export function workStatusText(status: Pick<WorkStatus, 'word' | 'detail'>) {
  return [status.word, status.detail].filter(Boolean).join(' · ');
}

/**
 * The state beside a row's name, where the column is narrow. A Task's own word
 * names its agent ("Claude Code needs your approval"); the row's mark shows who
 * that is, so here it is said like a chat's.
 */
export function shortWorkWord(
  item: Pick<HomeWorkItem, 'kind'>,
  { rung, word }: Pick<WorkStatus, 'rung' | 'word'>,
): string {
  if (item.kind !== 'task') return word;
  if (rung === 'running') return WORK_STATUS_WORDS.working;
  if (rung === 'approval' || rung === 'answer') return attentionWord(rung);
  return word.replace(/^Task · /, '').replace(/ · nobody working$/, '');
}
