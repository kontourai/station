import {
  shownTaskWorkNow,
  type TaskBoardDerivation,
  type TaskLaneDerivation,
  type TaskLaneTone,
  taskWorkNowWords,
} from '@kontourai/station-contracts/task-lane';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import type { AgentSummary } from '../../types';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { sessionWorkStatus } from '../sessions/sessions-lane-model';

/** Rungs whose words come from the run itself, refined by the ladder. */
const SESSION_RUNGS: ReadonlySet<TaskLaneDerivation['rung']> = new Set([
  'approval',
  'answer',
  'interrupted',
  'blocked',
  'waiting',
  'failed',
  'running',
  'elsewhere',
]);

/** About the Task itself, and not said by its status. */
const BESIDE_STATUS: ReadonlySet<TaskLaneDerivation['rung']> = new Set([
  'taskQuestion',
  'failed',
  'fixAttemptsUsed',
  'runUnknown',
]);

const TASK_RUN_WORDS: Partial<Record<TaskLaneDerivation['rung'], string>> = {
  running: WORK_STATUS_WORDS.working,
  approval: WORK_STATUS_WORDS.needsYou,
  answer: WORK_STATUS_WORDS.needsYou,
  waiting: WORK_STATUS_WORDS.needsYou,
  taskQuestion: WORK_STATUS_WORDS.needsYou,
};

/** A Task's one status, as every view of the Tasks section prints it. */
export interface TaskStatusPresentation {
  /** Empty when the status a person set already says everything. */
  word: string;
  /** What happens on it now, for the status button: long, and short. */
  beside?: { text: string; short: string };
  detail?: string;
  tone: TaskLaneTone;
  /** The longer form: why it failed, which PR, why nothing can answer. */
  reason?: string;
}

/**
 * The single place a Task's status words are chosen, for the board card and
 * the list badge alike. The lane is always the derivation's; on the run's
 * own rungs the words are the status ladder's (`sessionWorkStatus`), which
 * knows the running tool, sub-agents and a failure's cause.
 */
export function taskStatusPresentation(
  derivation: TaskLaneDerivation & Pick<TaskBoardDerivation, 'now'>,
  session: OrchestrationSessionSummary | undefined,
  agents: AgentSummary[],
  now: number,
  agentName?: string,
): TaskStatusPresentation {
  const ladder =
    session && SESSION_RUNGS.has(derivation.rung)
      ? sessionWorkStatus(session, agents, now)
      : undefined;
  const runWord = TASK_RUN_WORDS[derivation.rung];
  const running = derivation.rung === 'running';
  const reason = ladder?.reason ?? derivation.reason;
  const activityOnly =
    derivation.rung === 'markedReview' ||
    derivation.rung === 'backlog' ||
    derivation.rung === 'done' ||
    derivation.rung === 'canceled' ||
    (derivation.statusGlyph.startsWith('pr-') &&
      derivation.nextAction.kind !== 'open-task');
  const working = shownTaskWorkNow(derivation);
  if (working) {
    const words = taskWorkNowWords(working, agentName);
    const line = working.kind === 'nobody' ? words.short : words.text;
    // The ladder adds what the run is doing, or what it asks.
    const doing = working.kind === 'working' ? ladder?.detail : undefined;
    return {
      word: line,
      beside: words,
      ...(doing ? { detail: doing } : {}),
      tone:
        working.kind === 'answer'
          ? 'attention'
          : working.kind === 'working'
            ? (ladder?.tone ?? 'active')
            : 'neutral',
      ...(reason ? { reason } : {}),
    };
  }
  if (activityOnly && derivation.evidence.sessionId && !session) {
    return { word: 'Run status unavailable', tone: 'caution' };
  }
  const agent =
    activityOnly && session
      ? sessionWorkStatus(session, agents, now)
      : undefined;
  const detail = ladder
    ? ladder.detail
    : activityOnly
      ? agent?.detail
      : derivation.detail;
  const word =
    ladder?.word ??
    agent?.word ??
    runWord ??
    (activityOnly || derivation.rung === 'notStarted' ? '' : derivation.word);
  return {
    word,
    ...(BESIDE_STATUS.has(derivation.rung)
      ? { beside: { text: word, short: word } }
      : {}),
    ...(detail ? { detail } : {}),
    // A quiet run is the ladder's caution; the lane's own tone otherwise.
    tone:
      ladder && running
        ? ladder.tone
        : activityOnly
          ? (agent?.tone ?? 'neutral')
          : derivation.tone,
    ...(reason ? { reason } : {}),
  };
}

export const TASK_TONE = {
  attention: { badge: 'caution' },
  caution: { badge: 'caution' },
  active: { badge: 'active' },
  positive: { badge: 'positive' },
  broken: { badge: 'negative' },
  neutral: { badge: 'neutral' },
} as const satisfies Record<TaskLaneTone, { badge: string }>;
