/**
 * @vitest-environment jsdom
 *
 * Home's work line names a running tool in words, but the phrase tables stay
 * out of the first-paint bundle: they load only once a running tool is on
 * screen, and the facts recompute when they land.
 */
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import {
  FOLD_FIXTURES,
  FOLD_SESSION_CREATED_AT,
} from '../../../../../tests/helpers/session-summary-fold-fixtures';
import { buildOrchestrationItems } from '../home-view-model';
import { useWorkFacts } from '../useWorkFacts';

function runningWith(name: string): OrchestrationSessionSummary {
  const summary = FOLD_FIXTURES.runningTool.summary;
  const activity = summary.conversationActivity!;
  const running: OrchestrationSessionSummary = {
    provider: 'claude',
    threadId: 'T',
    status: 'running',
    createdAt: FOLD_SESSION_CREATED_AT,
    updatedAt: '2026-09-30T10:00:02.000Z',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: FOLD_FIXTURES.runningTool.events.length,
    ...summary,
    conversationActivity: {
      ...activity,
      runningTools: activity.runningTools!.map((tool) => ({ ...tool, name })),
    },
  };
  return running;
}

describe('useWorkFacts — the running tool in words', () => {
  test('a running tool loads the phrases and the line is re-derived in words', async () => {
    const sessions = [runningWith('TodoWrite')];
    const items = buildOrchestrationItems(sessions, []);
    const { result } = renderHook(() => useWorkFacts(items, sessions));
    await waitFor(() =>
      expect(result.current.get(items[0]!.id)?.activity?.toolName).toBe(
        'Updating the plan',
      ),
    );
  });
});
