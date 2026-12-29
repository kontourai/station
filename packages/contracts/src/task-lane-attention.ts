import type { TaskLaneRung } from './task-lane.js';

export const WAITING_ON_YOU_RUNGS: ReadonlySet<TaskLaneRung> =
  new Set<TaskLaneRung>([
    'approval',
    'answer',
    'interrupted',
    'blocked',
    'waiting',
    'taskQuestion',
    'failed',
    'markedBlocked',
    'repairStopped',
  ]);
