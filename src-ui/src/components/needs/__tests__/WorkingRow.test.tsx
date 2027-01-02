// @vitest-environment jsdom

import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildHomeWorkItems } from '../../../views/home/home-view-model';
import { buildWorkFacts } from '../../../views/home/work-facts';
import { WorkingRow } from '../WorkingRow';

const activity = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useOrchestrationSessionActivityQuery: activity,
}));

const AT = '2026-11-12T12:00:00.000Z';
const SESSION: OrchestrationSessionSummary = {
  provider: 'acp',
  threadId: 'thread-1',
  status: 'running',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  createdAt: AT,
  updatedAt: AT,
  isLoaded: true,
  isPersisted: true,
  eventCount: 4,
  lifecycleState: 'running',
  hasActiveTurn: true,
};
const plan = (...statuses: string[]) => ({
  session: { lifecycleState: 'running' },
  events: [
    { sequence: 1, event: { method: 'turn.started', turnId: 'turn-1' } },
    {
      sequence: 2,
      event: {
        method: 'plan.updated',
        turnId: 'turn-1',
        entries: statuses.map((status, index) => ({
          content: `Step ${index + 1}`,
          status,
        })),
      },
    },
  ],
});

async function renderRow(
  kind?: 'remote-session',
  conversationActivity?: OrchestrationSessionSummary['conversationActivity'],
) {
  const session = { ...SESSION, conversationActivity };
  const [item] = buildHomeWorkItems({
    chats: {},
    agents: [],
    sessions: [session],
  });
  const view = render(
    <ul>
      <WorkingRow
        item={{ ...item, ...(kind && { kind }), stableId: item.id }}
        now={Date.parse(AT)}
        facts={buildWorkFacts({ items: [item], sessions: [session] }).get(
          item.id,
        )}
        onOpen={() => {}}
      />
    </ul>,
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  return view;
}

describe('how far a running agent is with its plan', () => {
  beforeEach(() => void activity.mockReset());
  afterEach(cleanup);

  test('is a count and a bar, named in words, and keeps refreshing', async () => {
    activity.mockReturnValue({
      data: plan('completed', 'completed', 'in_progress', 'pending'),
    });
    await renderRow();
    const line = screen.getByRole('img', {
      name: 'Agent-reported plan: 2 of 4 steps done',
    });
    expect(line.textContent).toBe('2/4');
    // The tooltip says what the two numbers are, so 2 is not taken for a step.
    expect(line.title).toMatch(/2 of 4 steps done/);
    expect(
      line.querySelector<HTMLElement>('.task-plan-progress__fill')?.style.width,
    ).toBe('50%');
    // Beside the row's own control, never a second one inside it.
    expect(line.closest('button, a')).toBeNull();
    expect(activity).toHaveBeenCalledWith(
      'thread-1',
      undefined,
      expect.objectContaining({ enabled: true, refetchInterval: 5_000 }),
    );
  });

  test('stands under how long it has been running', async () => {
    activity.mockReturnValue({ data: plan('completed', 'pending') });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(AT) });
    try {
      const { container } = await renderRow(undefined, {
        conversationId: 'thread-1',
        currentThreadId: 'thread-1',
        asOfSequence: 4,
        openTurn: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          startedAt: '2026-11-12T11:56:00.000Z',
        },
      });
      expect(container.querySelector('.need-row__aside')?.textContent).toMatch(
        /^for 4m.*1\/2$/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('is absent without a plan', async () => {
    activity.mockReturnValue({ data: plan() });
    await renderRow();
    expect(activity).toHaveBeenCalled();
    expect(screen.queryByRole('img', { name: /plan/ })).toBeNull();
  });

  test("is not read for another Station's chat", async () => {
    activity.mockReturnValue({ data: plan('completed') });
    await renderRow('remote-session');
    expect(activity).not.toHaveBeenCalled();
    expect(screen.queryByRole('img', { name: /plan/ })).toBeNull();
  });
});
