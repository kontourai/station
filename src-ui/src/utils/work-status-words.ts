import { SESSION_STATUS_WORDS } from '@kontourai/station-contracts/session-attention';
import { TASK_OVERVIEW_GROUP_LABELS } from '@kontourai/station-contracts/task-overview';

export const WORK_STATUS_WORDS = {
  working: TASK_OVERVIEW_GROUP_LABELS.working,
  /** Lists, their count, and what waits without saying for what. */
  needsYou: 'Needs you',
  approval: SESSION_STATUS_WORDS.approval,
  question: SESSION_STATUS_WORDS.answer,
  idle: SESSION_STATUS_WORDS.idle,
  archived: 'Archived',
  canceled: 'Canceled',
  failed: SESSION_STATUS_WORDS.failed,
  cutOff: SESSION_STATUS_WORDS.cutOff,
  notSent: 'Not sent',
  interrupted: SESSION_STATUS_WORDS.interrupted,
} as const;
