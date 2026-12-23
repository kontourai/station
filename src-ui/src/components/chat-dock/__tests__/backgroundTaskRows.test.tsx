// @vitest-environment jsdom

/**
 * The background-task card (`TaskRow`) the Agents pane lists for a chat's
 * tool calls and delegates — the row the retired Background tasks sheet
 * used to host. Rendered directly, the way its callers do: one shared
 * elapsed clock, and an outcome chip only for a settled card.
 *
 * The store-backed cases drive the REAL handlers into the REAL stores and
 * read them through the real `useChatBackgroundTasks`; only the SDK's
 * queries and mutations are stubbed.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { StationConnection } from '../../../connections/station-connection';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import type { BackgroundTaskEntry } from '../../../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../../../contexts/child-work-global-store';
import { handleOrchestrationEvent } from '../../../hooks/orchestration/eventHandlers';
import { applyOrchestrationSnapshot } from '../../../hooks/orchestration/snapshotHandlers';
import { useChatBackgroundTasks } from '../../../hooks/useBackgroundTasks';
import { useElapsedClock } from '../../../hooks/useElapsedClock';
import { formatDateTime } from '../../../utils/relativeTime';
import type { SessionIconAgent } from '../../../utils/sessionDisplay';
import { conversationConnection } from '../../conversation/__tests__/fixtures';
import { WarningGlyph } from '../../icons/Glyph';

const useOrchestrationSessionQuery = vi.fn();
const useOrchestrationSessionActivityQuery = vi.fn();
const interruptTask = vi.fn();
const stopProviderTask = vi.fn();
const useInterruptDelegatedTaskMutation = vi.fn();
const useStopProviderTaskMutation = vi.fn();
vi.mock('@kontourai/station-sdk', () => ({
  useOrchestrationSessionActivityQuery: (...args: unknown[]) =>
    useOrchestrationSessionActivityQuery(...args),
  useOrchestrationSessionQuery: (...args: unknown[]) =>
    useOrchestrationSessionQuery(...args),
  useInterruptDelegatedTaskMutation: (...args: unknown[]) =>
    useInterruptDelegatedTaskMutation(...args),
  useStopProviderTaskMutation: (...args: unknown[]) =>
    useStopProviderTaskMutation(...args),
}));

import { backgroundTaskElapsedMs, TaskRow } from '../backgroundTaskRows';

const agents: SessionIconAgent[] = [];

function runningEntry(
  overrides: Partial<BackgroundTaskEntry> = {},
): BackgroundTaskEntry {
  return {
    id: 'call-1',
    kind: 'tool',
    source: 'tool-event',
    chatThreadId: 'chat-1',
    title: 'Run tests',
    startedAt: Date.now(),
    state: 'running',
    ...overrides,
  };
}

function finishedEntry(
  overrides: Partial<BackgroundTaskEntry> = {},
): BackgroundTaskEntry {
  return {
    id: 'call-2',
    kind: 'agent',
    source: 'delegate-session',
    chatThreadId: 'chat-1',
    title: 'Investigate flaky test',
    startedAt: Date.now() - 60_000,
    endedAt: Date.now(),
    state: 'completed',
    ...overrides,
  };
}

/** The callers' list: one shared clock; a settled card carries its outcome. */
function Rows({
  running = [],
  finished = [],
  station,
  onOpenTranscript,
}: {
  running?: BackgroundTaskEntry[];
  finished?: BackgroundTaskEntry[];
  station?: StationConnection;
  onOpenTranscript: (threadId: string, title?: string) => void;
}) {
  const now = useElapsedClock();
  return (
    <ul>
      {running.map((entry) => (
        <TaskRow
          key={entry.id}
          entry={entry}
          station={station}
          agents={agents}
          elapsedMs={backgroundTaskElapsedMs(entry, now)}
          onOpenTranscript={onOpenTranscript}
        />
      ))}
      {finished.map((entry) => (
        <TaskRow
          key={entry.id}
          entry={entry}
          station={station}
          agents={agents}
          elapsedMs={backgroundTaskElapsedMs(entry, now)}
          outcomeChip={entry.state}
          onOpenTranscript={onOpenTranscript}
        />
      ))}
    </ul>
  );
}

function renderRows(view: {
  running?: BackgroundTaskEntry[];
  finished?: BackgroundTaskEntry[];
  station?: StationConnection;
}) {
  const onOpenTranscript = vi.fn();
  const result = render(<Rows {...view} onOpenTranscript={onOpenTranscript} />);
  return { ...result, onOpenTranscript };
}

function idleMutations() {
  useInterruptDelegatedTaskMutation.mockReturnValue({
    mutate: interruptTask,
    isPending: false,
    isSuccess: false,
    isError: false,
  });
  useStopProviderTaskMutation.mockReturnValue({
    mutate: stopProviderTask,
    isPending: false,
    isSuccess: false,
    isError: false,
  });
}

beforeEach(() => {
  agents.length = 0;
  interruptTask.mockReset();
  stopProviderTask.mockReset();
  useOrchestrationSessionQuery.mockReset();
  useOrchestrationSessionQuery.mockReturnValue({ data: undefined });
  // The activity window mirrors the persisted detail, numbered as a window.
  useOrchestrationSessionActivityQuery.mockReset();
  useOrchestrationSessionActivityQuery.mockImplementation(() => {
    const detail = useOrchestrationSessionQuery();
    return {
      refetch: vi.fn(),
      data: detail.data && {
        session: detail.data.session,
        events: detail.data.events.map((event: unknown, index: number) => ({
          sequence: index + 1,
          event,
        })),
      },
    };
  });
  idleMutations();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TaskRow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-29T00:01:05.000Z'));
  });

  test('elapsed time renders in duration words and ticks forward with the shared 1s timer', () => {
    renderRows({
      running: [
        runningEntry({ startedAt: Date.parse('2026-07-29T00:00:00.000Z') }),
      ],
    });
    expect(screen.getByText('Tool · 1m 5s')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText('Tool · 1m 7s')).not.toBeNull();
  });

  test('a settled agent card is chipped "Run finished", not "Completed"', () => {
    const { container } = renderRows({ finished: [finishedEntry()] });
    // An agent card's completed turn reads as child-work rows do: the run
    // finished, which is not a claim that the work succeeded.
    const chip = container.querySelector('.work-status');
    expect(chip?.textContent).toBe('Run finished');
    expect(chip?.classList.contains('status-pill--neutral')).toBe(true);
    expect(screen.queryByText('Completed')).toBeNull();
  });

  // The dock's chip for a delegate whose latest reply stopped at the output
  // limit: the word and the warning mark every other surface gives it.
  test('a settled agent card whose reply was cut off is chipped "Cut off" with the warning mark', () => {
    const { container } = renderRows({
      finished: [
        finishedEntry({ id: 'call-cut', cutOff: true }),
        finishedEntry({ id: 'call-whole' }),
      ],
    });
    const chips = [...container.querySelectorAll('.work-status')];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'Cut off',
      'Run finished',
    ]);
    expect(chips[0]?.classList.contains('status-pill--caution')).toBe(true);
    const marks = container.querySelectorAll(
      '.work-status [data-kind="cut-off"]',
    );
    expect(marks).toHaveLength(1);
    expect(marks[0]?.querySelector('svg')?.outerHTML).toBe(
      renderToStaticMarkup(<WarningGlyph />),
    );
  });

  test('a settled tool card reads "Idle"; a running card carries no chip', () => {
    const { container } = renderRows({
      running: [runningEntry()],
      finished: [finishedEntry({ id: 'call-9', kind: 'tool' })],
    });
    const chips = [...container.querySelectorAll('.work-status')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['Idle']);
  });

  // station#1558: an entry whose session ended before its tool reported must
  // not borrow "Stopped" (nobody asked it to stop) or "Failed" (nothing
  // observed a failure).
  test('an unresolved entry is chipped "No result", not Stopped or Failed', () => {
    renderRows({ finished: [finishedEntry({ state: 'unresolved' })] });
    expect(screen.getByText('No result')).not.toBeNull();
    expect(screen.queryByText('Stopped')).toBeNull();
    expect(screen.queryByText('Failed')).toBeNull();
  });

  /**
   * The collapsed row clips its title to one line and shows no times, so a
   * row with no progress text and no transcript still opens onto its full
   * title, status and timing. Restoring the old "no detail → disabled row"
   * gate fails the click; dropping the facts list fails the reads.
   */
  test('a row with no detail still expands onto its full title, tool and timing', () => {
    const title =
      'CI failures and merges for every open pull request in the release queue';
    const startedAt = Date.parse('2026-07-29T00:00:05.000Z');
    const endedAt = Date.parse('2026-07-29T00:01:00.000Z');
    renderRows({
      running: [
        runningEntry({
          title: 'Run tests',
          toolName: 'local_bash',
          toolInput: 'pnpm vitest run',
        }),
      ],
      finished: [
        finishedEntry({
          title,
          delegationTitle: 'Release queue sweep',
          latestTool: 'local_bash',
          detail: undefined,
          startedAt,
          endedAt,
          state: 'failed',
        }),
      ],
    });
    const facts = (row: HTMLElement) => {
      fireEvent.click(row);
      expect(row.getAttribute('aria-expanded')).toBe('true');
      const list = row
        .closest('li')
        ?.querySelector('.background-tasks-sheet__facts');
      expect(list).not.toBeNull();
      return Object.fromEntries(
        [...(list as Element).querySelectorAll('dt')].map((dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      );
    };

    const runningRow = screen.getByRole('button', { name: /Run tests/ });
    expect(runningRow.hasAttribute('disabled')).toBe(false);
    expect(facts(runningRow)).toMatchObject({
      Task: 'Run tests',
      Tool: 'local_bash',
      Input: 'pnpm vitest run',
      Status: 'Working',
    });

    const finished = facts(
      screen.getByRole('button', { name: new RegExp(title) }),
    );
    expect(finished).toMatchObject({
      Task: title,
      Delegation: 'Release queue sweep',
      'Latest tool': 'local_bash',
      Started: formatDateTime(startedAt),
      Ended: formatDateTime(endedAt),
    });
    expect(finished.Started).not.toBe(finished.Ended);
    // The outcome is already the row's chip.
    expect(finished.Status).toBeUndefined();
  });

  test('a running entry with detail expands on click to reveal it', () => {
    renderRows({
      running: [runningEntry({ detail: 'Executing vitest run…' })],
    });
    expect(screen.queryByText('Executing vitest run…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Run tests/ }));
    expect(screen.getByText('Executing vitest run…')).not.toBeNull();
  });

  test('a running delegate exposes stop and transcript controls', () => {
    const { onOpenTranscript } = renderRows({
      running: [
        runningEntry({
          id: 'task:delegate-1',
          kind: 'agent',
          source: 'delegate-session',
          delegateThreadId: 'task:delegate-1',
          stop: { kind: 'delegate-interrupt' },
        }),
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(interruptTask).toHaveBeenCalledWith({ taskId: 'task:delegate-1' });
    expect(stopProviderTask).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(onOpenTranscript).toHaveBeenCalledWith(
      'task:delegate-1',
      'Run tests',
    );
  });

  test('a row with a chat opens it on a tap; on a peer it expands and explains', () => {
    const onOpen = vi.fn();
    const delegate = runningEntry({
      id: 'task:delegate-1',
      kind: 'agent',
      source: 'delegate-session',
      delegateThreadId: 'task:delegate-1',
      stop: { kind: 'delegate-interrupt' },
    });
    const { unmount } = render(
      <ul>
        <TaskRow
          entry={delegate}
          agents={agents}
          elapsedMs={undefined}
          onOpenTranscript={vi.fn()}
          onOpen={onOpen}
        />
      </ul>,
    );
    const open = screen.getByRole('button', { name: 'Open Run tests' });
    expect(open.hasAttribute('aria-expanded')).toBe(false);
    // The row is the way in, so no second "Open chat"; Stop stays.
    expect(screen.queryByRole('button', { name: 'Open chat' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledOnce();
    unmount();

    render(
      <ul>
        <TaskRow
          entry={delegate}
          agents={agents}
          station={conversationConnection('relay')}
          elapsedMs={undefined}
          onOpenTranscript={vi.fn()}
          onOpen={onOpen}
        />
      </ul>,
    );
    expect(screen.queryByRole('button', { name: 'Open Run tests' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(
      (screen.getByRole('button', { name: 'Open chat' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  test('a settled delegate keeps its transcript but offers no Stop', () => {
    renderRows({
      finished: [
        finishedEntry({
          id: 'task:delegate-done',
          delegateThreadId: 'task:delegate-done',
          stop: { kind: 'delegate-interrupt' },
        }),
      ],
    });
    expect(screen.getByRole('button', { name: 'Open chat' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  test.each(['running', 'completed'] as const)(
    '%s delegate retains its own configured artwork and recorded engine',
    (state) => {
      agents.push(
        { name: 'Owl', slug: 'owl', icon: '/owl.png' },
        { name: 'Parent', slug: 'parent', icon: '/parent.png' },
      );
      useOrchestrationSessionQuery.mockReturnValue({
        data: {
          session: {
            threadId: 'task:owl',
            provider: 'codex',
            assignedAgentSlug: 'parent',
            delegation: { targetId: 'owl' },
          },
          events: [],
        },
      });
      const entry = runningEntry({
        id: 'task:owl',
        kind: 'agent',
        source: 'delegate-session',
        delegateThreadId: 'task:owl',
        state,
      });
      renderRows(
        state === 'running' ? { running: [entry] } : { finished: [entry] },
      );
      expect(
        screen
          .getByRole('img', { name: 'Owl · Codex' })
          .querySelector('img')
          ?.getAttribute('src'),
      ).toBe('/owl.png');
      expect(document.querySelector('img[src="/parent.png"]')).toBeNull();
      expect(
        document.querySelector('.child-work-identity__engine'),
      ).not.toBeNull();
    },
  );

  test('delegate usage is derived from the canonical persisted event stream', () => {
    const persisted = {
      data: {
        events: [
          {
            method: 'turn.started',
            provider: 'claude-code',
            threadId: 'task:delegate-2',
            createdAt: '2026-07-29T00:00:20.000Z',
            turnId: 'turn-1',
            prompt: 'Audit the release workflow',
          },
          {
            method: 'tool.started',
            provider: 'claude-code',
            threadId: 'task:delegate-2',
            createdAt: '2026-07-29T00:00:20.100Z',
            turnId: 'turn-1',
            itemId: 'own-tool',
            toolCallId: 'own-tool',
            toolName: 'Read',
            arguments: {},
          },
          {
            method: 'tool.started',
            provider: 'claude-code',
            threadId: 'another-child',
            createdAt: '2026-07-29T00:00:20.200Z',
            turnId: 'turn-1',
            itemId: 'other-tool',
            toolCallId: 'other-tool',
            toolName: 'WrongChildTool',
            arguments: {},
          },
          {
            method: 'token-usage.updated',
            provider: 'claude-code',
            threadId: 'task:delegate-2',
            createdAt: '2026-07-29T00:00:30.000Z',
            promptTokens: 120,
            completionTokens: 30,
            totalTokens: 150,
          },
          {
            method: 'tool.completed',
            provider: 'claude-code',
            threadId: 'task:delegate-2',
            createdAt: '2026-07-29T00:00:40.000Z',
            toolCallId: 'tool-1',
            toolName: 'shell',
            status: 'success',
          },
        ],
      },
    };
    useOrchestrationSessionQuery.mockReturnValue(persisted);
    useOrchestrationSessionActivityQuery.mockReturnValue({
      data: {
        session: { threadId: 'task:delegate-2', provider: 'claude' },
        events: persisted.data.events.slice(0, 3).map((event, index) => ({
          sequence: index + 1,
          event,
        })),
      },
    });
    renderRows({
      running: [
        runningEntry({
          id: 'task:delegate-2',
          kind: 'agent',
          source: 'delegate-session',
          delegateThreadId: 'task:delegate-2',
        }),
      ],
    });

    expect(
      screen.getByText('Read', { selector: '.child-work-activity__name' }),
    ).toBeTruthy();
    expect(screen.queryByText('WrongChildTool')).toBeNull();
    expect(screen.queryByText('150 tokens · 1 tool use')).toBeNull();
    const usageRead = () =>
      useOrchestrationSessionQuery.mock.calls.some(
        ([threadId, config]) =>
          threadId === 'task:delegate-2' && config?.enabled,
      );
    // Lifetime usage is read only once the row is opened.
    expect(usageRead()).toBe(false);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(usageRead()).toBe(true);
    expect(screen.getByText('150 tokens · 1 tool use')).not.toBeNull();
    expect(screen.queryByText('Audit the release workflow')).toBeNull();
    expect(
      screen.getByText('Run tests', {
        selector: '.background-tasks-sheet__title',
      }),
    ).not.toBeNull();
  });

  // archive#4196: "N tokens" must not present a cache-exclusive figure as
  // the task's tokens when the provider's declared inclusivity ('disjoint'
  // — claude) backs including cache.
  test('delegate usage includes cache tokens when the provider declares disjoint inclusivity', () => {
    useOrchestrationSessionQuery.mockReturnValue({
      data: {
        events: [
          {
            method: 'token-usage.updated',
            provider: 'claude',
            threadId: 'task:delegate-3',
            createdAt: '2026-08-25T00:00:30.000Z',
            promptTokens: 120,
            completionTokens: 30,
            totalTokens: 150,
            cacheReadTokens: 9000,
            cacheWriteTokens: 400,
          },
          {
            method: 'tool.completed',
            provider: 'claude',
            threadId: 'task:delegate-3',
            createdAt: '2026-08-25T00:00:40.000Z',
            toolCallId: 'tool-1',
            toolName: 'shell',
            status: 'success',
          },
        ],
      },
    });
    renderRows({
      running: [
        runningEntry({
          id: 'task:delegate-3',
          kind: 'agent',
          source: 'delegate-session',
          delegateThreadId: 'task:delegate-3',
        }),
      ],
    });

    // 150 + 9,000 + 400 — the pre-fix line said "150 tokens" while the
    // session had put 9,520 prompt-side tokens in front of the model.
    expect(screen.queryByText('9,550 tokens · 1 tool use')).toBeNull();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByText('9,550 tokens · 1 tool use')).not.toBeNull();
  });

  test("delegate usage keeps an 'unverified' provider's own total unsummed", () => {
    useOrchestrationSessionQuery.mockReturnValue({
      data: {
        events: [
          {
            method: 'token-usage.updated',
            provider: 'codex',
            threadId: 'task:delegate-4',
            createdAt: '2026-08-25T00:00:30.000Z',
            promptTokens: 22,
            completionTokens: 13,
            totalTokens: 35,
            cacheReadTokens: 4,
          },
          {
            method: 'tool.completed',
            provider: 'codex',
            threadId: 'task:delegate-4',
            createdAt: '2026-08-25T00:00:40.000Z',
            toolCallId: 'tool-1',
            toolName: 'shell',
            status: 'success',
          },
        ],
      },
    });
    renderRows({
      running: [
        runningEntry({
          id: 'task:delegate-4',
          kind: 'agent',
          source: 'delegate-session',
          delegateThreadId: 'task:delegate-4',
        }),
      ],
    });

    // Codex's inclusivity is 'unverified': 35 + 4 could double-count, so
    // the provider's own total stands.
    expect(screen.queryByText('35 tokens · 1 tool use')).toBeNull();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByText('35 tokens · 1 tool use')).not.toBeNull();
  });
});

test('on a peer Station a card reads that Station and never invokes host-only child controls', () => {
  useOrchestrationSessionActivityQuery.mockReturnValue({ data: undefined });
  const station = conversationConnection('relay');
  const { onOpenTranscript } = renderRows({
    station,
    running: [
      runningEntry({
        id: 'peer-child',
        kind: 'agent',
        source: 'delegate-session',
        delegateThreadId: 'peer-child',
        stop: { kind: 'delegate-interrupt' },
      }),
      runningEntry({
        id: 'peer-subagent',
        kind: 'agent',
        source: 'provider-task',
        title: 'Peer subagent',
        sessionThreadId: 'peer-exec',
        stop: { kind: 'provider-task-stop' },
      }),
    ],
  });
  expect(screen.getAllByText('Receiver')).toHaveLength(2);
  const stops = screen.getAllByRole('button', { name: 'Stop' });
  expect(stops).toHaveLength(2);
  for (const stop of stops) {
    expect(stop.hasAttribute('disabled')).toBe(true);
    expect(stop.getAttribute('title')).toBe(
      'Open on Receiver to stop this work',
    );
    fireEvent.click(stop);
  }
  expect(interruptTask).not.toHaveBeenCalled();
  expect(stopProviderTask).not.toHaveBeenCalled();
  const open = screen.getByRole('button', { name: 'Open chat' });
  expect(open.hasAttribute('disabled')).toBe(true);
  fireEvent.click(open);
  expect(onOpenTranscript).not.toHaveBeenCalled();
  expect(useOrchestrationSessionActivityQuery).toHaveBeenCalledWith(
    'peer-child',
    station.targetApiBase,
    expect.objectContaining({
      readTarget: expect.objectContaining({
        targetApiBase: station.targetApiBase,
      }),
    }),
  );
});

test('on the current host a provider subagent card stops through its own task seam', () => {
  renderRows({
    station: conversationConnection('host'),
    running: [
      runningEntry({
        id: 'sub-1',
        kind: 'agent',
        source: 'provider-task',
        title: 'Host subagent',
        sessionThreadId: 'exec-host',
        stop: { kind: 'provider-task-stop' },
      }),
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(stopProviderTask).toHaveBeenCalledWith({
    threadId: 'exec-host',
    taskId: 'sub-1',
  });
  expect(interruptTask).not.toHaveBeenCalled();
});

/**
 * #2459: a per-task Stop exists only where the CHILD carried a stop seam.
 * Since #2458 Codex subagents reach the chat's `backgroundTasks` through the
 * same child-work path as Claude's, and the store used to derive a Stop from
 * the reporting session alone — offering a Codex child a Stop wired to
 * nothing.
 */
const STORE_CHAT = 'exec-2459-stop';
const STORE_API = 'http://station.test';

/** The chat's cards as the stores select them, rendered as callers do. */
function StoreRows() {
  const { running, finished } = useChatBackgroundTasks(STORE_CHAT, STORE_API);
  return (
    <Rows running={running} finished={finished} onOpenTranscript={vi.fn()} />
  );
}

describe('cards from the real stores', () => {
  const CHAT = STORE_CHAT;
  const API = STORE_API;

  beforeEach(() => {
    childWorkGlobalStore.reset();
    activeChatsStore.removeChat(CHAT);
    activeChatsStore.initChat(CHAT, {
      agentSlug: 'agent',
      agentName: 'Agent',
      title: 'Stop seams',
    });
  });

  afterEach(() => {
    activeChatsStore.removeChat(CHAT);
  });

  test('a Claude child — whose legacy translator carries the seam — keeps its Stop', () => {
    activeChatsStore.updateChat(CHAT, { orchestrationProvider: 'claude' });
    handleOrchestrationEvent(API, {
      eventId: 'evt-claude-1',
      provider: 'claude',
      threadId: CHAT,
      createdAt: '2026-09-24T00:00:00.000Z',
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/registry',
      payload: {
        active: [
          { taskId: 'task-1', description: 'Investigate', backgrounded: true },
        ],
      },
    });
    expect(activeChatsStore.getSnapshot()[CHAT]?.backgroundTasks).toMatchObject(
      [{ taskId: 'task-1', stop: 'provider-task-stop' }],
    );
    render(<StoreRows />);
    expect(screen.getByText('Investigate')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopProviderTask).toHaveBeenCalledWith({
      threadId: CHAT,
      taskId: 'task-1',
    });
  });

  test('a Codex child — which carries no seam — has no Stop, and shows its own tool, not its parent’s', () => {
    useOrchestrationSessionQuery.mockReturnValue({
      data: {
        session: { threadId: CHAT, provider: 'codex' },
        events: [
          {
            eventId: 'parent-start',
            provider: 'codex',
            threadId: CHAT,
            createdAt: '2026-09-24T00:00:00.000Z',
            method: 'turn.started',
            turnId: 'parent-turn',
            prompt: 'Parent request',
          },
          {
            eventId: 'parent-tool',
            provider: 'codex',
            threadId: CHAT,
            createdAt: '2026-09-24T00:00:01.000Z',
            method: 'tool.started',
            turnId: 'parent-turn',
            itemId: 'parent-tool',
            toolCallId: 'parent-tool',
            toolName: 'WrongParentTool',
            arguments: {},
          },
          {
            eventId: 'parent-usage',
            provider: 'codex',
            threadId: CHAT,
            createdAt: '2026-09-24T00:00:02.000Z',
            method: 'token-usage.updated',
            totalTokens: 999,
          },
        ],
      },
    });
    activeChatsStore.updateChat(CHAT, { orchestrationProvider: 'codex' });
    handleOrchestrationEvent(API, {
      eventId: 'evt-codex-1',
      provider: 'codex',
      threadId: CHAT,
      createdAt: '2026-09-24T00:00:00.000Z',
      method: 'child-work.updated',
      delta: {
        kind: 'upsert',
        item: {
          producer: 'engine-subagent',
          reporterThreadId: CHAT,
          childId: 'codex-child-1',
          status: 'running',
          title: 'Survey the repo',
          latestTool: 'Read',
          progress: 'Reading the source',
        },
      },
    });
    // It is listed — the chat's affordance counts it — but carries no stop.
    expect(activeChatsStore.getSnapshot()[CHAT]?.backgroundTasks).toEqual([
      expect.objectContaining({ taskId: 'codex-child-1' }),
    ]);
    expect(
      activeChatsStore.getSnapshot()[CHAT]?.backgroundTasks?.[0]?.stop,
    ).toBeUndefined();

    render(<StoreRows />);
    // The reporter supplies engine identity, never its tools or usage.
    expect(screen.getByRole('img', { name: 'Codex' })).toBeTruthy();
    expect(screen.queryByText('Parent request')).toBeNull();
    expect(screen.queryByText('WrongParentTool')).toBeNull();
    expect(
      screen.getByText('Read', { selector: '.child-work-activity__name' }),
    ).toBeTruthy();
    expect(screen.getByText('Reading the source')).toBeTruthy();
    expect(screen.getByText('Survey the repo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Survey the repo/ }));
    expect(screen.queryByText(/999 tokens/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  // The live order: the delegate's terminal event reaches the registry before
  // its session summary does. The chip reads Cut off from either, and a later
  // reply that finishes whole reads Run finished again.
  test('a delegate whose live terminal event stopped at the output limit is chipped Cut off, then Run finished after a whole reply', () => {
    const delegate = 'cut-off-delegate';
    const live = (fields: Record<string, unknown>) =>
      handleOrchestrationEvent(API, {
        provider: 'claude',
        threadId: delegate,
        createdAt: '2026-10-30T00:00:00.000Z',
        ...fields,
      } as never);
    live({
      eventId: 'cut-start',
      method: 'session.started',
      sessionId: delegate,
      metadata: { taskId: delegate, parentTaskId: CHAT },
    });
    live({
      eventId: 'cut-t1',
      method: 'turn.started',
      turnId: 't1',
      prompt: 'go',
    });
    live({
      eventId: 'cut-t1-done',
      method: 'turn.completed',
      turnId: 't1',
      finishReason: 'max-tokens',
    });
    const view = render(<StoreRows />);
    const chips = () =>
      [...view.container.querySelectorAll('.work-status')].map(
        (chip) => chip.textContent,
      );
    expect(chips()).toEqual(['Cut off']);
    expect(
      view.container.querySelectorAll('.work-status [data-kind="cut-off"]'),
    ).toHaveLength(1);

    view.unmount();
    live({
      eventId: 'cut-t2',
      method: 'turn.started',
      turnId: 't2',
      prompt: 'again',
    });
    live({
      eventId: 'cut-t2-done',
      method: 'turn.completed',
      turnId: 't2',
      finishReason: 'stop',
    });
    const after = render(<StoreRows />);
    expect(
      [...after.container.querySelectorAll('.work-status')].map(
        (chip) => chip.textContent,
      ),
    ).toEqual(['Run finished']);
    expect(
      after.container.querySelectorAll('.work-status [data-kind="cut-off"]'),
    ).toHaveLength(0);
  });

  test('a missing delegate is retained as uncertain recent activity rather than a finished result', () => {
    handleOrchestrationEvent(API, {
      eventId: 'missing-session-start',
      provider: 'claude',
      threadId: 'missing-child',
      sessionId: 'missing-child',
      createdAt: '2026-10-30T00:00:00.000Z',
      method: 'session.started',
      metadata: { taskId: 'missing-child', parentTaskId: CHAT },
    });
    applyOrchestrationSnapshot({ sessions: [] }, { apiBase: API });
    const { container } = render(<StoreRows />);
    const chips = [...container.querySelectorAll('.work-status')];
    // Settled (a chip), never still running, and never "Run finished".
    expect(chips.map((chip) => chip.textContent)).toEqual(['No result']);
    expect(screen.queryByText('Run finished')).toBeNull();
  });
});
