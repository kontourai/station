import type {
  TaskLaneDerivation,
  TaskLaneTone,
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

const TASK_RUN_WORDS: Partial<Record<TaskLaneDerivation['rung'], string>> = {
  running: WORK_STATUS_WORDS.working,
  approval: WORK_STATUS_WORDS.needsYou,
  answer: WORK_STATUS_WORDS.needsYou,
  waiting: WORK_STATUS_WORDS.needsYou,
  taskQuestion: WORK_STATUS_WORDS.needsYou,
};

/** A Task's one status, as every view of the Tasks section prints it. */
export interface TaskStatusPresentation {
  word: string;
  detail?: string;
  /** A known cause to keep visible alongside "Waiting on you". */
  waitingDetail?: string;
  tone: TaskLaneTone;
  /** The longer form: why it failed, which PR, why nothing can answer. */
  reason?: string;
}

// The column or PR chip already conveys the Task state on these rungs.
export function showsOnlyRunActivity(derivation: TaskLaneDerivation) {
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
  derivation: TaskLaneDerivation,
  session: OrchestrationSessionSummary | undefined,
  agents: AgentSummary[],
  now: number,
): TaskStatusPresentation {
  const { rung } = derivation;
  const activityOnly = showsOnlyRunActivity(derivation);
  if (activityOnly && !session) {
    return derivation.evidence.sessionId
      ? { word: 'Run status unavailable', tone: 'caution' }
      : { word: 'Not started', tone: 'neutral' };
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
    return { word: 'Waiting for another engine to start', tone: 'neutral' };
  }
  if (run && (activityOnly || run.rung === 'scheduled')) return run;
  // Keep the Task's own outcome for a settled run with no scheduled wake.
  const ladder = rung === 'finished' ? undefined : run;
  const reason = ladder?.reason ?? derivation.reason;
  const detail = ladder ? ladder.detail : derivation.detail;
  const usageLimit =
    rung === 'failed' &&
    session?.lastEventMethod === 'runtime.error' &&
    session.lastRuntimeErrorUsageLimit;
  return {
    word: ladder?.word ?? TASK_RUN_WORDS[rung] ?? derivation.word,
    ...(detail ? { detail } : {}),
    ...(usageLimit ? { waitingDetail: 'Usage limit reached' } : {}),
    // A quiet run is the ladder's caution; the lane's own tone otherwise.
    tone: ladder && rung === 'running' ? ladder.tone : derivation.tone,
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
