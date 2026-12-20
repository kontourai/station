/**
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { ToolCallBatch } from '../components/chat/ToolCallBatch';
import { ToolCallDisplay } from '../components/chat/ToolCallDisplay';
import {
  splitToolCallRuns,
  type ToolCallLike,
  type ToolCallRun,
} from '../components/chat/tool-call-runs';
import { backgroundTasksStore } from '../contexts/background-tasks-store';

function runFor(parts: ToolCallLike[]): ToolCallRun {
  const [block] = splitToolCallRuns(parts);
  if (block?.type !== 'tool-call-run') {
    throw new Error('expected a tool-call run');
  }
  return block;
}

// The production renderer, so expanded calls are real transcript rows.
const renderCall = (part: ToolCallLike, index: number) => (
  <ToolCallDisplay key={index} toolCall={part as never} />
);

const command = (
  id: string,
  state: string,
  extra: Partial<ToolCallLike> = {},
): ToolCallLike => ({
  type: 'tool-invocation',
  toolCallId: id,
  toolName: 'Bash',
  args: { command: `step ${id}` },
  state,
  ...(state === 'completed' ? { result: 'ok' } : {}),
  ...extra,
});

const summaryButton = () =>
  document.querySelector('button.tool-call-batch__summary') as HTMLElement;
const childRows = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '.tool-call-batch__slot[data-open="true"] .tool-call-batch__child:not(.tool-call-batch__child--leaving)',
    ),
  ].filter((row) => row.dataset.toolCallId);

afterEach(() => {
  vi.useRealTimers();
});

function renderOpenedBatch(parts: ToolCallLike[], previewEnabled: boolean) {
  const { container } = render(
    <ChatWorkspacePreviewContext.Provider
      value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: previewEnabled }}
    >
      <ToolCallBatch run={runFor(parts)} renderCall={renderCall} />
    </ChatWorkspacePreviewContext.Provider>,
  );
  fireEvent.click(summaryButton());
  return container;
}

describe('ToolCallBatch — live child rows', () => {
  test('the preview shows the live start and distinguishes unknown outcomes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const startedAt = '2026-10-20T11:59:55.000Z';
    renderOpenedBatch(
      [
        command('a', 'outcome-unknown', { startedAt }),
        command('b', 'running', { startedAt }),
        command('c', 'call', { startedAt }),
      ],
      true,
    );
    const start = summaryButton().querySelector(
      `time[datetime="${startedAt}"]`,
    );
    expect(start?.textContent).toMatch(/^started \S/);
    expect(summaryButton().textContent).toContain('1 unknown outcome');
    expect(summaryButton().textContent).toContain('1 with no result');
    expect(screen.getByText('Outcome unknown')).toBeTruthy();
    expect(screen.getByText('No result recorded')).toBeTruthy();
  });

  test('a running batch is a stable summary plus one highlighted row per running call', () => {
    render(
      <ToolCallBatch
        run={runFor([
          command('a', 'completed'),
          command('b', 'completed'),
          command('c', 'completed'),
          command('d', 'running'),
        ])}
        renderCall={renderCall}
      />,
    );
    expect(summaryButton().textContent).toContain('4 commands · 3 done');
    // Nothing is past tense until every call settled.
    expect(summaryButton().textContent).not.toContain('Ran');
    const rows = childRows();
    expect(rows.map((row) => row.dataset.toolCallId)).toEqual(['d']);
    const label = rows[0]!.querySelector('.tool-call__label');
    expect(label?.textContent).toBe('Running step d');
    expect(label?.className).toContain('tool-call__label--active');
    // The highlight says it is running: the row spends its width on what
    // runs, and the verb stays for screen readers and the tooltip.
    const visible = [...(label?.childNodes ?? [])]
      .filter(
        (node) =>
          !(node instanceof HTMLElement && node.classList.contains('sr-only')),
      )
      .map((node) => node.textContent)
      .join('');
    expect(visible).toBe('step d');
    expect(label?.querySelector('.sr-only')?.textContent).toBe('Running ');
    expect(label?.getAttribute('title')).toBe('Running step d');
    // The summary itself is not a call and does not animate.
    expect(
      summaryButton().querySelector('.tool-call__label--active'),
    ).toBeNull();
  });

  test('a reconnect snapshot corrects the running count before the transcript catches up', () => {
    const createdAt = '2026-11-25T02:55:00.000Z';
    const threadId = 'codex-reconnect';
    const turnId = 'turn-1';
    for (const toolCallId of ['a', 'b']) {
      backgroundTasksStore.ingest({
        eventId: `start-${toolCallId}`,
        provider: 'codex',
        method: 'tool.started',
        threadId,
        turnId,
        createdAt,
        itemId: toolCallId,
        toolCallId,
        toolName: 'Bash',
      });
    }
    try {
      render(
        <ToolCallBatch
          run={runFor([command('a', 'call'), command('b', 'running')])}
          renderCall={renderCall}
        />,
      );
      expect(summaryButton().textContent).toContain('2 running');

      act(() =>
        backgroundTasksStore.reconcileSnapshot({
          sessions: [
            {
              provider: 'codex',
              threadId,
              status: 'running',
              hasActiveTurn: true,
              conversationActivity: {
                conversationId: threadId,
                asOfSequence: 4,
                openTurn: { threadId, turnId, startedAt: createdAt },
                runningTools: [
                  { name: 'Bash', callId: 'b', startedAt: createdAt },
                ],
                lastTool: {
                  name: 'Bash',
                  callId: 'a',
                  outcome: 'success',
                  completedAt: '2026-11-25T02:55:01.000Z',
                },
              },
            },
          ],
        }),
      );
      expect(summaryButton().textContent).toContain('1 running');
      expect(childRows().map((row) => row.dataset.toolCallId)).toEqual(['b']);
    } finally {
      act(() => backgroundTasksStore.reset());
    }
  });

  test('shows at most two running calls, then how many more', () => {
    render(
      <ToolCallBatch
        run={runFor([
          command('a', 'running'),
          command('b', 'running'),
          command('c', 'running'),
          command('d', 'running'),
        ])}
        renderCall={renderCall}
      />,
    );
    expect(childRows().map((row) => row.dataset.toolCallId)).toEqual([
      'a',
      'b',
    ]);
    for (const row of childRows()) {
      expect(row.querySelector('.tool-call__label--active')).not.toBeNull();
    }
    expect(screen.getByText('+2 more')).toBeTruthy();
  });

  test('a failure badge shows while siblings still run', () => {
    render(
      <ToolCallBatch
        run={runFor([
          command('a', 'error', { error: 'exit 1' }),
          command('b', 'running'),
        ])}
        renderCall={renderCall}
      />,
    );
    expect(screen.getByText('1 failed')).toBeTruthy();
    expect(childRows().map((row) => row.dataset.toolCallId)).toEqual(['b']);
  });

  test('the next command crossfades into the same slot; the summary keeps its words', () => {
    const view = render(
      <ToolCallBatch
        run={runFor([command('a', 'running'), command('b', 'call')])}
        renderCall={renderCall}
      />,
    );
    view.rerender(
      <ToolCallBatch
        run={runFor([command('a', 'completed'), command('b', 'running')])}
        renderCall={renderCall}
      />,
    );
    expect(summaryButton().textContent).toContain('2 commands · 1 done');
    const slot = document.querySelector('.tool-call-batch__slot')!;
    expect(slot.getAttribute('data-open')).toBe('true');
    const leaving = slot.querySelector('.tool-call-batch__child--leaving');
    const entering = slot.querySelector('.tool-call-batch__child--entering');
    expect(leaving?.getAttribute('aria-hidden')).toBe('true');
    expect(leaving?.querySelector('.tool-call__label--active')).toBeNull();
    expect(entering?.getAttribute('data-tool-call-id')).toBe('b');
    // The outgoing row is removed when its fade ends. jsdom has no
    // AnimationEvent, so React listens for the prefixed name there.
    fireEvent(leaving!, new Event('webkitAnimationEnd', { bubbles: true }));
    expect(slot.querySelector('.tool-call-batch__child--leaving')).toBeNull();
  });

  test('a slot that closes mid-crossfade leaves no ghost under its next call (a → c fast → closed → d)', () => {
    const view = render(
      <ToolCallBatch
        run={runFor([command('a', 'running'), command('c', 'call')])}
        renderCall={renderCall}
      />,
    );
    // c replaces a before a's fade ends: a is the outgoing row.
    view.rerender(
      <ToolCallBatch
        run={runFor([command('a', 'completed'), command('c', 'running')])}
        renderCall={renderCall}
      />,
    );
    expect(
      document
        .querySelector('.tool-call-batch__child--leaving')
        ?.getAttribute('data-tool-call-id'),
    ).toBe('a');
    // The slot closes before that fade ended (its animationend never fires).
    view.rerender(
      <ToolCallBatch
        run={runFor([command('a', 'completed'), command('c', 'completed')])}
        renderCall={renderCall}
      />,
    );
    // The next call arrives in the same slot.
    view.rerender(
      <ToolCallBatch
        run={runFor([
          command('a', 'completed'),
          command('c', 'completed'),
          command('d', 'running'),
        ])}
        renderCall={renderCall}
      />,
    );
    const slot = document.querySelector('.tool-call-batch__slot')!;
    expect(slot.getAttribute('data-open')).toBe('true');
    expect(slot.querySelector('.tool-call-batch__child--leaving')).toBeNull();
    expect(
      [...slot.querySelectorAll('.tool-call-batch__child')].map((row) =>
        row.getAttribute('data-tool-call-id'),
      ),
    ).toEqual(['d']);
  });

  test('a single running call shows its elapsed time after ten seconds too', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    render(
      <ToolCallDisplay
        toolCall={
          command('solo', 'running', {
            startedAt: '2026-10-20T11:59:45.000Z',
          }) as never
        }
      />,
    );
    expect(document.querySelector('.tool-call__elapsed')?.textContent).toBe(
      '15s',
    );
  });

  test('a settled batch reads in the past tense and its live rows close', () => {
    const view = render(
      <ToolCallBatch
        run={runFor([command('a', 'completed'), command('b', 'running')])}
        renderCall={renderCall}
      />,
    );
    view.rerender(
      <ToolCallBatch
        run={runFor([command('a', 'completed'), command('b', 'completed')])}
        renderCall={renderCall}
      />,
    );
    expect(summaryButton().textContent).toContain('Ran 2 commands');
    expect(summaryButton().textContent).not.toContain('done');
    expect(
      document.querySelectorAll('.tool-call-batch__slot[data-open="true"]'),
    ).toHaveLength(0);
    // The closing slot keeps its last row for the height transition, but it
    // is hidden and no longer animates.
    expect(document.querySelector('.tool-call__label--active')).toBeNull();
    expect(
      document
        .querySelector('.tool-call-batch__slot')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  test.each([true, false])(
    'every running call is highlighted in the opened list (preview enabled: %s)',
    (previewEnabled) => {
      const list = renderOpenedBatch(
        [
          command('a', 'completed'),
          command('b', 'running'),
          command('c', 'running'),
        ],
        previewEnabled,
      );
      const active = list.querySelectorAll('.tool-call__label--active');
      expect([...active].map((label) => label.textContent)).toEqual([
        'Running step b',
        'Running step c',
      ]);
    },
  );

  test.each([true, false])(
    'opening a running group keeps older calls reachable (preview enabled: %s)',
    (previewEnabled) => {
      const list = renderOpenedBatch(
        [
          command('a', 'completed'),
          command('live', 'running'),
          command('b', 'completed'),
          command('c', 'completed'),
          command('d', 'completed'),
        ],
        previewEnabled,
      );
      const labels = () =>
        [...list.querySelectorAll('.tool-call__label')].map(
          (label) => label.textContent,
        );

      if (!previewEnabled) {
        expect(labels()).toEqual([
          'Ran step a',
          'Running step live',
          'Ran step b',
          'Ran step c',
          'Ran step d',
        ]);
        expect(
          screen.queryByRole('button', { name: /Show.*earlier/ }),
        ).toBeNull();
        return;
      }
      expect(labels()).toEqual([
        'Ran step c',
        'Ran step d',
        'Running step live',
      ]);
      fireEvent.click(
        screen.getByRole('button', { name: 'Show 2 earlier calls' }),
      );
      expect(labels()).toEqual([
        'Ran step a',
        'Ran step b',
        'Ran step c',
        'Ran step d',
        'Running step live',
      ]);
      fireEvent.click(
        screen.getByRole('button', { name: 'Hide 2 earlier calls' }),
      );
      expect(screen.queryByText('Ran step a')).toBeNull();
    },
  );

  test('a running row shows its elapsed time only after ten seconds', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    render(
      <ToolCallBatch
        run={runFor([
          command('a', 'running', {
            startedAt: '2026-10-20T11:59:57.000Z',
          }),
          command('b', 'running', {
            startedAt: '2026-10-20T11:59:30.000Z',
          }),
        ])}
        renderCall={renderCall}
      />,
    );
    const elapsed = (id: string) =>
      document
        .querySelector(`.tool-call-batch__child[data-tool-call-id="${id}"]`)
        ?.querySelector('.tool-call__elapsed')?.textContent ?? null;
    // Under ten seconds the column is already there, empty, so the time
    // appearing does not widen the row.
    expect(elapsed('a')).toBe('');
    expect(elapsed('b')).toBe('30s');
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(elapsed('a')).toBe('11s');
    expect(elapsed('b')).toBe('38s');
  });
});
