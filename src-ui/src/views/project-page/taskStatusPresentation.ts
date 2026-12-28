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
  const ladder =
    session && SESSION_RUNGS.has(derivation.rung)
      ? sessionWorkStatus(session, agents, now)
      : undefined;
  const runWord = TASK_RUN_WORDS[derivation.rung];
  const running = derivation.rung === 'running';
  const reason = ladder?.reason ?? derivation.reason;
  const activityOnly = showsOnlyRunActivity(derivation);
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
  return {
    word:
      ladder?.word ??
      agent?.word ??
      runWord ??
      (activityOnly ? 'Not started' : derivation.word),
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
