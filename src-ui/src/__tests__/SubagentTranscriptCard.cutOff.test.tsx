/**
 * @vitest-environment jsdom
 *
 * A child that finished but whose latest reply stopped at the engine's output
 * limit (`cutOff` on a `completed` item) reads "Cut off" with a warning mark,
 * never "Run finished" with a check; a batch counts it apart from the whole
 * ones. The items are fixtures: no producer sends the card a cut-off child
 * yet (a delegate has no card in its parent's transcript, and engine
 * sub-agents do not report the stop).
 */

import { ConnectionsProvider } from '@kontourai/station-connect';
import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test } from 'vitest';
import { SubagentCardsForCalls } from '../components/chat/SubagentTranscriptCard';
import { TranscriptChildrenContext } from '../components/chat/transcript-child-work';
import { CheckGlyph, WarningGlyph } from '../components/icons/Glyph';

const TOOL_CALL = 'call_delegate_1';
const queryClient = new QueryClient();

function Providers({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider client={queryClient}>
      <ConnectionsProvider seedDefault={false}>{children}</ConnectionsProvider>
    </QueryClientProvider>
  );
}

/**
 * A completed child anchored to a spawning tool call, supplied directly to the
 * card. It is the shape of a child a producer would report (`cutOff` rides
 * beside `completed`); no producer sends one today.
 */
function delegate(
  childId: string,
  extra: Partial<ChildWorkItem> = {},
): ChildWorkItem {
  return {
    producer: 'station-delegate',
    reporterThreadId: childId,
    childId,
    status: 'completed',
    parent: { toolCallId: TOOL_CALL, turnId: 'turn-1' },
    title: `Review ${childId}`,
    startedAt: '2026-10-14T14:25:00.000Z',
    endedAt: '2026-10-14T14:26:00.000Z',
    ...extra,
  };
}

const toolPart = {
  type: 'tool-invocation',
  toolCallId: TOOL_CALL,
  toolName: 'delegate',
  state: 'result',
  args: {},
  result: '',
};

function renderChildren(items: ChildWorkItem[]) {
  return render(
    <TranscriptChildrenContext.Provider
      value={
        new Map(
          items.map((item) => [
            item.childId,
            { item, toolAnchor: true, provider: 'claude' },
          ]),
        )
      }
    >
      <SubagentCardsForCalls calls={[{ part: toolPart, index: 0 }]} />
    </TranscriptChildrenContext.Provider>,
    { wrapper: Providers },
  );
}

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe('a delegated task whose latest reply was cut off', () => {
  test('reads Cut off with a warning mark, not Run finished with a check', () => {
    renderChildren([delegate('a', { cutOff: true })]);
    const card = screen.getByTestId('subagent-card');
    expect(card.getAttribute('data-status')).toBe('cut-off');
    expect(within(card).getByText('Cut off')).toBeTruthy();
    expect(within(card).queryByText('Run finished')).toBeNull();
    const status = card.querySelector('.subagent-card__status');
    expect(status?.classList.contains('subagent-card__status--cut-off')).toBe(
      true,
    );
    // The warning mark itself, not any icon: swapping it for the check fails.
    expect(status?.querySelector('svg')?.outerHTML).toBe(
      renderToStaticMarkup(<WarningGlyph />),
    );
    expect(status?.querySelector('svg')?.outerHTML).not.toBe(
      renderToStaticMarkup(<CheckGlyph />),
    );
  });

  test('a delegate that finished whole keeps Run finished and its check', () => {
    renderChildren([delegate('a')]);
    const card = screen.getByTestId('subagent-card');
    expect(card.getAttribute('data-status')).toBe('completed');
    expect(within(card).getByText('Run finished')).toBeTruthy();
    expect(within(card).queryByText('Cut off')).toBeNull();
    expect(card.querySelector('.subagent-card__status svg')?.outerHTML).toBe(
      renderToStaticMarkup(<CheckGlyph />),
    );
  });

  test('a batch counts the cut-off ones apart from the finished ones', () => {
    renderChildren([
      delegate('a', { cutOff: true }),
      delegate('b'),
      delegate('c'),
    ]);
    expect(
      screen.getByRole('button', { name: /3 subagents/ }).textContent,
    ).toContain('1 cut off · 2 finished');
  });
});
