import type { ProviderSession } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionLadderWord } from '@kontourai/station-contracts/session-attention';
import { buildOrchestrationSessionSummary } from '../../services/orchestration/orchestration-session-state.js';

/**
 * What the Session's summary says once an adapter has published `events`: the
 * `lastTurnCutOff` field and the status word the ladder gives it. An adapter
 * test uses this to prove an output-limit stop reaches the Session, not only
 * the `turn.completed` event.
 */
export function summarizeAdapterTurns(
  provider: ProviderSession['provider'],
  threadId: string,
  events: readonly CanonicalRuntimeEvent[],
): { lastTurnCutOff: 'max-tokens' | undefined; word: string } {
  const at = events[0]?.createdAt ?? new Date(0).toISOString();
  const summary = buildOrchestrationSessionSummary({
    persisted: {
      provider,
      threadId,
      status: 'ready',
      createdAt: at,
      updatedAt: at,
    },
    answerability: {
      threadAttachment: 'detached',
      providerRegistered: true,
      observedBy: 'test',
      observedAt: at,
    },
    events: [...events],
  });
  return {
    lastTurnCutOff: summary.lastTurnCutOff,
    word: sessionLadderWord(summary),
  };
}
