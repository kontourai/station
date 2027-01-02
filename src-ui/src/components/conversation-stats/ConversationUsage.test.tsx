/** @vitest-environment jsdom */
import type { ThreadUsageTree } from '@kontourai/station-contracts/thread-usage-tree';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { setShowEstimatedCosts } from '../../lib/cost-formatting';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { ConversationUsage } from './ConversationUsage';

afterEach(() => deviceSettingsStore.reset('chatUsageView'));

test('chat Usage exposes the same cache split and child totals in the chart and tables', () => {
  const tree: ThreadUsageTree = {
    conversationId: 'chat',
    nodeCount: 4,
    root: {
      kind: 'conversation',
      id: 'chat',
      depth: 0,
      own: { totalTokens: 350 },
      children: [
        {
          kind: 'engine-subagent',
          id: 'explore',
          title: 'Explore',
          depth: 1,
          own: { totalTokens: 150 },
          relation: {
            tokens: 'added',
            cost: 'not-reported',
            reason: 'Measured beyond the parent',
          },
          children: [],
        },
        {
          kind: 'station-delegate',
          id: 'own-chat',
          title: 'Review',
          depth: 1,
          own: { totalTokens: 110 },
          relation: {
            tokens: 'not-reported',
            cost: 'not-reported',
            reason: 'Separate chat',
          },
          children: [],
        },
        {
          kind: 'station-delegate',
          location: 'paired-station',
          stationName: 'Studio',
          id: 'build',
          title: 'Build',
          depth: 1,
          relation: {
            tokens: 'not-reported',
            cost: 'not-reported',
            reason: 'Usage recorded on the paired Station',
          },
          children: [],
        },
      ],
    },
    total: {
      tokens: { totalTokens: 500, complete: false },
      cost: { complete: false },
      partialReasons: ['One delegate ran in its own chat'],
    },
  };
  render(
    <ConversationUsage
      stats={{
        modelId: 'sonnet',
        measurement: { source: 'engine-events', provider: 'claude' },
        turns: 2,
        toolCalls: 7,
        inputTokens: 100,
        outputTokens: 200,
        cacheReadTokens: 400,
        cacheWriteTokens: 75,
        totalTokens: 300,
      }}
      tree={tree}
      retryTree={() => {}}
    />,
  );
  expect(screen.getByText('775')).toBeTruthy();
  expect(screen.getByText('175')).toBeTruthy();
  const remote = screen.getByRole('button', {
    name: 'Studio · Build On Studio',
  });
  fireEvent.mouseEnter(remote);
  expect(screen.getByRole('tooltip').textContent).toContain(
    'On Studio · Studio · Build · Usage recorded on the paired Station',
  );
  fireEvent.mouseLeave(remote);
  const bar = screen.getByRole('button', {
    name: 'Explore · subagent 150 tokens',
  });
  const first = screen.getByRole('button', { name: /^This chat/ });
  act(() => first.focus());
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(bar);
  fireEvent.keyDown(bar, { key: 'Escape' });
  const tooltip = '150 tokens · Explore · subagent · Of this chat 30%';
  fireEvent.mouseEnter(bar);
  expect(screen.getByRole('tooltip').textContent).toBe(tooltip);
  fireEvent.mouseLeave(bar);
  expect(screen.queryByRole('tooltip')).toBeNull();
  act(() => {
    first.focus();
    bar.focus();
  });
  expect(screen.getByRole('tooltip').textContent).toBe(tooltip);
  fireEvent.keyDown(bar, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Table' }));
  expect(deviceSettingsStore.get('chatUsageView')).toBe('table');
  const split = screen.getByRole('table', { name: 'Token split' });
  expect(
    within(split).getByRole('row', { name: 'Input uncached 100 New input' }),
  ).toBeTruthy();
  expect(
    within(split).getByRole('row', { name: 'Cache write 75 New input' }),
  ).toBeTruthy();
  expect(
    within(split).getByRole('row', { name: 'Total 775 775' }),
  ).toBeTruthy();
  const agents = screen.getByRole('table', { name: 'Usage by agent' });
  expect(
    within(agents).getByRole('row', {
      name: 'Studio · Build On Studio No, own chat',
    }),
  ).toBeTruthy();
  expect(
    within(agents).getByRole('row', { name: /Explore .* 150 Yes/ }),
  ).toBeTruthy();
  expect(
    within(agents).getByRole('row', { name: /Review .* 110 No, own chat/ }),
  ).toBeTruthy();
});

test('engine changes keep each engine’s own cache-inclusive interpretation', () => {
  render(
    <ConversationUsage
      stats={{
        modelId: 'codex',
        turns: 4,
        toolCalls: 0,
        measurement: { source: 'engine-events', provider: 'codex' },
        engines: [
          {
            provider: 'claude',
            turns: 2,
            toolCalls: 0,
            totalTokens: 25,
            cacheReadTokens: 220,
            cacheWriteTokens: 20,
          },
          {
            provider: 'codex',
            turns: 2,
            toolCalls: 0,
            totalTokens: 790,
            cacheReadTokens: 500,
          },
        ],
      }}
      retryTree={() => {}}
    />,
  );
  const table = within(screen.getByRole('table', { name: 'Tokens by engine' }));
  // Main's Turns column stays: each engine's turns beside its tokens.
  expect(table.getByRole('row', { name: 'Claude Code 2 265' })).toBeTruthy();
  expect(table.getByRole('row', { name: 'Codex 2 790' })).toBeTruthy();
  expect(screen.getByText('Reported by engine')).toBeTruthy();
  expect(screen.queryByText('1,055')).toBeNull();
});

test.each([undefined, 0])(
  'keeps missing tokens and measured zero distinct (%s)',
  (totalTokens) => {
    render(
      <ConversationUsage
        stats={{ modelId: 'fixture', turns: 2, toolCalls: 0, totalTokens }}
        retryTree={() => {}}
      />,
    );
    expect(screen.getByText('Tokens').nextElementSibling?.textContent).toBe(
      totalTokens === undefined ? 'Not reported' : '0',
    );
    expect(screen.getByText('Turns').nextElementSibling?.textContent).toBe('2');
  },
);

test('More retains engine-reported units without converting them to dollars', () => {
  render(
    <ConversationUsage
      stats={{
        modelId: 'fixture',
        turns: 2,
        toolCalls: 0,
        reportedCosts: [{ unit: 'credit', amount: 0.0745 }],
        measurement: { source: 'engine-events', provider: 'acp' },
      }}
      retryTree={() => {}}
    />,
  );
  const more = screen.getByText('More').closest('details')!;
  expect(more.open).toBe(false);
  expect(within(more).getByText('0.0745 credits')).toBeTruthy();
  expect(screen.queryByText(/\$0\.0745/)).toBeNull();
});

test('a subscription’s API-equivalent estimate is in More', () => {
  render(
    <ConversationUsage
      accountKind="subscription"
      stats={{
        modelId: 'fixture',
        turns: 2,
        toolCalls: 0,
        estimatedCost: 0.96,
        measurement: { source: 'engine-events', provider: 'claude' },
      }}
      retryTree={() => {}}
    />,
  );
  const more = screen.getByText('More').closest('details')!;
  expect(more.open).toBe(false);
  expect(within(more).getByText('$0.9600 est.')).toBeTruthy();
  expect(within(more).getByText('API-equivalent, not a bill.')).toBeTruthy();
});

test('an unverified cache convention has no segmented aggregate', () => {
  render(
    <ConversationUsage
      stats={{
        modelId: 'fixture',
        turns: 1,
        toolCalls: 0,
        inputTokens: 100,
        outputTokens: 25,
        cacheReadTokens: 30,
        cacheWriteTokens: 5,
        totalTokens: 125,
        measurement: { source: 'engine-events', provider: 'acp' },
      }}
      retryTree={() => {}}
    />,
  );
  // The figures share a scale in the chart; the table names each one.
  fireEvent.click(screen.getByRole('button', { name: 'Table' }));
  const split = screen.getByRole('table', { name: 'Token split' });
  expect(
    within(split).getByRole('row', { name: 'Input 100 Includes cache usage' }),
  ).toBeTruthy();
  expect(
    within(split).getByRole('row', { name: 'Cache read 30 Reused from cache' }),
  ).toBeTruthy();
  // The engine's own total, never the segments added up (100+25+30+5).
  expect(within(split).getByRole('row', { name: /^Total 125\b/ })).toBeTruthy();
  expect(screen.queryByText('160')).toBeNull();
});

test('Codex cache reads share a scale with input without increasing the reported total', () => {
  render(
    <ConversationUsage
      stats={{
        modelId: 'codex',
        turns: 20,
        toolCalls: 855,
        measurement: { source: 'engine-events', provider: 'codex' },
        inputTokens: 174188950,
        outputTokens: 320048,
        cacheReadTokens: 168660141,
        totalTokens: 174508998,
      }}
      retryTree={() => {}}
    />,
  );
  const input = screen.getByRole('meter', { name: 'Input' });
  const cache = screen.getByRole('meter', { name: 'Cache read' });
  expect(input.getAttribute('max')).toBe('174188950');
  expect(cache.getAttribute('max')).toBe(input.getAttribute('max'));
  expect(cache.getAttribute('value')).toBe('168660141');
  expect(screen.queryByRole('meter', { name: 'Cache write' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Table' }));
  expect(
    screen.getByRole('row', { name: /^Total 174,508,998\b/ }),
  ).toBeTruthy();
  // Cache reads are part of input: never added on top (343,169,139).
  expect(screen.queryByText('343,169,139')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Chart' }));
  expect(screen.getAllByRole('meter')).toHaveLength(3);
});

test('a single reporter in a mixed chat never supplies a chat-wide split or average', () => {
  render(
    <ConversationUsage
      stats={{
        modelId: '',
        turns: 3,
        toolCalls: 0,
        measurement: { source: 'engine-events', provider: 'codex' },
        totalTokens: 25,
        inputTokens: 20,
        outputTokens: 5,
        engines: [
          {
            provider: 'claude',
            turns: 2,
            toolCalls: 0,
            totalTokens: 25,
            cacheReadTokens: 220,
            cacheWriteTokens: 20,
          },
          { provider: 'codex', turns: 1, toolCalls: 0 },
        ],
      }}
      retryTree={() => {}}
    />,
  );
  const table = within(screen.getByRole('table', { name: 'Tokens by engine' }));
  expect(table.getByRole('row', { name: 'Claude Code 2 265' })).toBeTruthy();
  expect(table.getByRole('row', { name: 'Codex 1 Not reported' })).toBeTruthy();
  expect(screen.queryByText('Tokens per turn')).toBeNull();
  expect(screen.queryByText('New input')).toBeNull();
});

test('hidden estimates stay distinct from zero reported cost in the chat summary', () => {
  const previous = deviceSettingsStore.get('replySignature').estimates ?? true;
  const stats = { modelId: 'sonnet', turns: 2, toolCalls: 0, estimatedCost: 0 };
  try {
    setShowEstimatedCosts(false);
    const { rerender } = render(
      <ConversationUsage stats={stats} retryTree={() => {}} />,
    );
    expect(screen.getByText('Cost').nextElementSibling?.textContent).toBe(
      'Estimates hidden',
    );
    expect(screen.queryByText('Cost per turn')).toBeNull();
    rerender(
      <ConversationUsage
        stats={{
          ...stats,
          measurement: { source: 'engine-events', provider: 'codex' },
        }}
        retryTree={() => {}}
      />,
    );
    expect(screen.getByText('Cost').nextElementSibling?.textContent).toBe(
      '$0.0000',
    );
    expect(
      screen.getByText('Cost per turn').nextElementSibling?.textContent,
    ).toBe('$0.0000');
  } finally {
    act(() => setShowEstimatedCosts(previous));
  }
});
