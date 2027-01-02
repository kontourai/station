// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InboxRow } from '../components/chat-dock/ChatDockInboxRows';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { WorkspaceChatRow } from '../components/chat-dock/WorkspaceChatRows';
import { ConversationStopControl } from '../components/conversation/ConversationStopControl';
import type { HomeWorkItem } from '../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../views/home/work-facts';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOW = Date.parse('2026-08-18T12:00:00Z');

function workItem(overrides: Partial<HomeWorkItem> = {}): HomeWorkItem {
  return {
    id: 'chat:shared',
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: 'Shared row title',
    projectLabel: 'Shared project',
    agentLabel: 'Claude Code',
    modelLabel: 'Sonnet',
    updatedAt: NOW - 60_000,
    lifecycleLabel: 'Running',
    chatSessionId: 'shared',
    ...overrides,
  };
}

function renderSheetHost(item: HomeWorkItem, workFacts?: WorkFactsById) {
  return renderWithIsolatedConnections(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MobileInboxPanel
        open
        tasks={[item]}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        now={NOW}
        workFacts={workFacts}
      />
    </QueryClientProvider>,
  );
}

function StopJourney({
  item,
  turnStartedAt,
}: {
  item: HomeWorkItem;
  turnStartedAt: string;
}) {
  const [stopping, setStopping] = useState(false);
  const workFacts: WorkFactsById = new Map([
    [
      item.id,
      {
        activity: { turnStartedAt },
        ownedWorkState: stopping ? 'stopping' : 'running',
      },
    ],
  ]);
  return (
    <>
      <ConversationStopControl onCancel={() => setStopping(true)} />
      <WorkspaceChatRow
        item={item}
        now={NOW}
        snoozed={false}
        onActivate={vi.fn()}
        workFacts={workFacts}
      />
    </>
  );
}

describe('work row timing', () => {
  const isoMinutesAgo = (minutes: number) =>
    new Date(NOW - minutes * 60_000).toISOString();

  const renderChatsRow = (item: HomeWorkItem, workFacts?: WorkFactsById) =>
    render(
      <WorkspaceChatRow
        item={item}
        now={NOW}
        snoozed={false}
        onActivate={vi.fn()}
        workFacts={workFacts}
      />,
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([0, 2])(
    'ticks from the turn start with %i sub-agents',
    (childWorkCount) => {
      const item = workItem({ updatedAt: NOW - 500 });
      const turnStartedAt = new Date(NOW - 779_000).toISOString();
      renderChatsRow(
        item,
        new Map([[item.id, { activity: { turnStartedAt, childWorkCount } }]]),
      );

      const name = /Shared row title/;
      const row = screen.getByRole('button', {
        name,
        description: 'Running for 12 minutes',
      });
      expect(within(row).getByText('12m')).not.toBeNull();

      act(() => vi.advanceTimersByTime(1000));
      expect(within(row).getByText('13m')).not.toBeNull();
      expect(
        screen.getByRole('button', {
          name,
          description: 'Running for 13 minutes',
        }),
      ).toBe(row);
    },
  );

  it('omits the duration when the host has no recorded turn start', () => {
    renderChatsRow(workItem({ updatedAt: NOW - 500 }));

    const row = screen.getByRole('button', {
      name: /Shared row title.*Working/,
      description: '',
    });
    expect(within(row).queryByText(/^(?:just )?now$/)).toBeNull();
  });

  it.each<[string, WorkFacts]>([
    ['Working', {}],
    ['Stopping', { ownedWorkState: 'stopping' }],
  ])(
    'shows no recency for %s in mobile Chats: work has not ended',
    (status, facts) => {
      const item = workItem({ updatedAt: NOW - 500 });
      renderSheetHost(item, new Map([[item.id, facts]]));

      const row = screen.getByRole('button', {
        name: new RegExp(`Shared row title.*${status}`),
        description: '',
      });
      expect(within(row).queryByText('now')).toBeNull();
    },
  );

  it.each([
    [66_000, '1m', '1 minute'],
    [5_649_000, '1h 34m', '1 hour 34 minutes'],
  ] as const)(
    'shows compact running time in mobile Chats after %i ms',
    (ms, visible, spoken) => {
      const item = workItem();
      const activity = { turnStartedAt: new Date(NOW - ms).toISOString() };
      renderSheetHost(item, new Map([[item.id, { activity }]]));

      const row = screen.getByRole('button', {
        name: /Shared row title.*Working/,
        description: `Running for ${spoken}`,
      });
      expect(within(row).getByText(visible)).toBeTruthy();
    },
  );

  it.each([
    ['waiting-on-peer', 'Waiting on another Station process'],
    ['unknown', 'Unknown'],
  ] as const)(
    'describes the %s row without running elapsed time',
    (ownedWorkState, word) => {
      const item = workItem();
      const activity = { turnStartedAt: isoMinutesAgo(12) };
      renderChatsRow(item, new Map([[item.id, { activity, ownedWorkState }]]));

      const row = screen.getByRole('button', {
        name: new RegExp(`Shared row title.*${word}`),
        description: '',
      });
      expect(within(row).queryByText('12m')).toBeNull();
    },
  );

  it('drops the running announcement when the host reports Stopping after Stop', async () => {
    render(<StopJourney item={workItem()} turnStartedAt={isoMinutesAgo(12)} />);
    const row = screen.getByRole('button', {
      name: /Shared row title.*Working/,
      description: 'Running for 12 minutes',
    });

    await act(async () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Stop the current turn' }),
      ),
    );

    expect(
      screen.getByRole('button', {
        name: /Shared row title.*Stopping/,
        description: '',
      }),
    ).toBe(row);
    expect(within(row).queryByText('12m')).toBeNull();
  });

  it.each([
    [0, 'now', 'just now'],
    [5 * 60_000, '5m', '5m ago'],
  ] as const)(
    'announces the last update once on a mobile Inbox row aged %i ms',
    (age, visible, spoken) => {
      renderSheetHost(
        workItem({ lifecycleLabel: 'Ready', updatedAt: NOW - age }),
      );
      const row = screen.getByRole('button', {
        // The agent is named after the time, at the end of the row's first line.
        name: new RegExp(`^Shared row title.*Idle ${spoken} Claude Code$`),
      });
      const clock = within(row).getByText(visible, { exact: true });
      expect(clock.getAttribute('aria-hidden')).toBe('true');
    },
  );

  it.each(['mobile Inbox', 'desktop Inbox'])(
    'shows recency for sub-agent work with no open turn in %s (#6137)',
    (surface) => {
      const item = workItem({ updatedAt: NOW - 3 * 60_000 });
      const fact = { activity: { childWorkCount: 2 } };
      if (surface === 'mobile Inbox')
        renderSheetHost(item, new Map([[item.id, fact]]));
      else
        render(
          <InboxRow
            item={item}
            now={NOW}
            facts={fact}
            isCurrent={false}
            isSnoozed={false}
            onActivate={vi.fn()}
          />,
        );

      const row = screen.getByRole('button', {
        name: /Shared row title.*2 sub-agents/,
      });
      // One compact form on both devices: never "3m ago" (#6137).
      expect(row.querySelector('.inbox-row__time')?.textContent).toBe('3m');
    },
  );

  it.each(['Chats', 'mobile Inbox', 'desktop Inbox'])(
    'shows elapsed and quiet time in %s',
    (surface) => {
      const item = workItem({
        updatedAt: NOW - 500,
        turnProgress: {
          lastProgressEventAt: isoMinutesAgo(5),
          progressSilence: {
            detectedAt: new Date(NOW).toISOString(),
            silentSinceEventAt: isoMinutesAgo(5),
            windowMs: 300_000,
            provider: 'claude',
          },
        },
      });
      const fact = { activity: { turnStartedAt: isoMinutesAgo(34) } };
      const facts = new Map([[item.id, fact]]);
      if (surface === 'Chats') renderChatsRow(item, facts);
      else if (surface === 'mobile Inbox') renderSheetHost(item, facts);
      else
        render(
          <InboxRow
            item={item}
            now={NOW}
            facts={fact}
            isCurrent={false}
            isSnoozed={false}
            onActivate={vi.fn()}
          />,
        );

      const row = screen.getByRole('button', {
        name: /Shared row title/,
        description: 'Running for 34 minutes, quiet for 5 minutes',
      });
      if (surface !== 'mobile Inbox') {
        expect(within(row).getByText('34m · quiet 5m')).not.toBeNull();
        return;
      }
      // A list's row says it once: how long it has been quiet.
      expect(row.querySelector('.chat-row__timing')?.textContent).toMatch(
        /^Quiet · 5m/,
      );
      expect(within(row).queryByText(/34m/)).toBeNull();
    },
  );

  it('keeps relative last activity for idle chats', () => {
    const item = workItem({
      lifecycleLabel: 'Ready',
      updatedAt: NOW - 420_000,
    });
    renderChatsRow(
      item,
      new Map([[item.id, { activity: { turnStartedAt: isoMinutesAgo(34) } }]]),
    );

    const row = screen.getByRole('button', {
      name: /Shared row title.*Idle/,
      description: '',
    });
    expect(within(row).getByText('7m')).not.toBeNull();
  });
});
