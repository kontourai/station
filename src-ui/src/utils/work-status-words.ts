import { SESSION_STATUS_WORDS } from '@kontourai/station-contracts/session-attention';

export const WORK_STATUS_WORDS = {
  working: SESSION_STATUS_WORDS.working,
  needsYou: 'Needs you',
  idle: SESSION_STATUS_WORDS.idle,
  archived: 'Archived',
  failed: SESSION_STATUS_WORDS.failed,
  cutOff: SESSION_STATUS_WORDS.cutOff,
} as const;
