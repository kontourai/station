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
  approval: WORK_STATUS_WORDS.approval,
  answer: WORK_STATUS_WORDS.question,
  waiting: WORK_STATUS_WORDS.needsYou,
};

/** A Task's one status, as every view of the Tasks section prints it. */
export interface TaskStatusPresentation {
  /** Empty when the status a person set already says everything. */
  word: string;
  /** What happens on it now, for the status button: long, and short. */
  beside?: { text: string; short: string };
  detail?: string;
  /** A known cause to keep visible alongside "Waiting on you". */
  waitingDetail?: string;
  tone: TaskLaneTone;
  /** The longer form: why it failed, which PR, why nothing can answer. */
  reason?: string;
}

// The column or PR chip already conveys the Task state on these rungs.
function showsOnlyRunActivity(derivation: TaskLaneDerivation) {
  return (
    derivation.rung === 'markedReview' ||
    derivation.rung === 'backlog' ||
    derivation.rung === 'done' ||
    derivation.rung === 'canceled' ||
    (derivation.statusGlyph.startsWith('pr-') &&
      derivation.nextAction.kind !== 'open-task')
  );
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
  const { rung } = derivation;
  const activityOnly = showsOnlyRunActivity(derivation);
  if (activityOnly && !session) {
    return derivation.evidence.sessionId
      ? { word: 'Run status unavailable', tone: 'caution' }
      : { word: '', tone: 'neutral' };
  }
  const run =
    session &&
    (activityOnly ||
      SESSION_RUNGS.has(rung) ||
      (rung === 'finished' &&
        (session.nextWakeUpAt || session.engineStartWait)))
      ? sessionWorkStatus(session, agents, now)
      : undefined;
  // An open turn can still be waiting for its engine. A queued lifecycle
  // alone can also mean a session that never sent a turn.
  if (
    session?.engineStartWait &&
    (run?.rung === 'running' || run?.rung === 'idle' || run?.rung === 'done')
  ) {
    return {
      word: 'Waiting for another engine to start',
      beside: {
        text: 'waiting for another engine to start',
        short: 'waiting for an engine',
      },
      tone: 'neutral',
    };
  }
  // Keep the Task's own outcome for a settled run with no scheduled wake.
  const ladder = rung === 'finished' ? undefined : run;
  const reason = ladder?.reason ?? derivation.reason;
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
  if (run && (activityOnly || run.rung === 'scheduled')) return run;
  const detail = ladder ? ladder.detail : derivation.detail;
  const usageLimit =
    rung === 'failed' &&
    session?.lastEventMethod === 'runtime.error' &&
    session.lastRuntimeErrorUsageLimit;
  const word =
    ladder?.word ??
    TASK_RUN_WORDS[rung] ??
    (rung === 'notStarted' ? '' : derivation.word);
  return {
    word,
    ...(BESIDE_STATUS.has(rung) ? { beside: { text: word, short: word } } : {}),
    ...(detail ? { detail } : {}),
    ...(usageLimit ? { waitingDetail: 'Usage limit reached' } : {}),
    // A quiet run is the ladder's caution; the lane's own tone otherwise.
    tone: ladder && rung === 'running' ? ladder.tone : derivation.tone,
    ...(reason ? { reason } : {}),
  };
}
