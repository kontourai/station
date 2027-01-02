import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';

/** A whole Session as Station lists it, with what a test cares about. */
export const sessionSummary = (
  facts: Partial<OrchestrationSessionSummary> & { threadId: string },
): OrchestrationSessionSummary => ({
  provider: 'claude',
  status: 'ready',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  isLoaded: true,
  isPersisted: true,
  eventCount: 0,
  ...facts,
});
