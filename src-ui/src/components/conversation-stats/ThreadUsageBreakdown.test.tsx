/** @vitest-environment jsdom */

import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import type { UsageReceipt } from '@kontourai/station-contracts/usage-rollup';
import { buildThreadUsageTree } from '@kontourai/station-shared/thread-usage-tree';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { setShowEstimatedCosts } from '../../lib/cost-formatting';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { ConversationStatsModal } from './ConversationStatsModal';

function receipt(id: string, fields: Partial<UsageReceipt>): UsageReceipt {
  return {
    id,
    stationId: 'local',
    provider: 'claude',
    observedAt: '2026-09-23T00:00:00.000Z',
    pricing: { status: 'unpriced' },
    ...fields,
  };
}

const subagent: ChildWorkItem = {
  producer: 'engine-subagent',
  reporterThreadId: 'conv',
  childId: 'agent-1',
  status: 'completed',
  depth: 1,
  title: 'Search the repo',
  kindLabel: 'general-purpose',
  usage: { totalTokens: 41_108, toolUses: 3, durationMs: 65_000 },
};

/** A Claude conversation with a subagent and a Codex delegate. */
const tree = buildThreadUsageTree({
  conversationId: 'conv',
  provider: 'claude',
  receipts: [
    receipt('t1', { inputTokens: 1_000, outputTokens: 200 }),
    receipt('c1', { reportedCost: { amount: 0.25, currency: 'USD' } }),
  ],
  subagents: [{ item: subagent, provider: 'claude' }],
  delegates: [
    {
      location: 'local',
      item: {
        producer: 'station-delegate',
        reporterThreadId: 'task-1',
        childId: 'task-1',
        status: 'completed',
        title: 'Review the diff',
      },
      provider: 'codex',
      source: {
        conversationId: 'task-1',
        provider: 'codex',
        receipts: [
          receipt('t2', {
            provider: 'codex',
            inputTokens: 300,
            outputTokens: 50,
            estimatedCost: {
              amount: 2,
              currency: 'EUR',
              pricingSnapshotId: 'snap',
            },
          }),
        ],
        subagents: [],
        delegates: [],
      },
    },
  ],
});

function renderModal(usageTree = tree) {
  return render(
    <ConversationStatsModal
      isVisible
      isLoading={false}
      onToggle={vi.fn()}
      stats={{
        modelId: 'claude-sonnet-4-5',
        conversationId: 'conv',
        turns: 1,
        toolCalls: 0,
        measurement: { source: 'station-memory' },
      }}
      usageTree={usageTree}
    />,
  );
}

describe('conversation usage breakdown in the stats dialog', () => {
  test('shows the total, says it is partial and why, and keeps cost currencies apart', () => {
    renderModal();
    const section = screen.getByRole('region', { name: 'Usage with children' });
    // 1,200 own + 350 delegate; the Claude subagent's figure is not added.
    expect(within(section).getByText('1,550')).toBeTruthy();
    // Claude counts uncached input and Codex's convention isn't established:
    // the dialog says so instead of claiming they differ.
    expect(section.textContent).toContain(
      'Cached input rules are unclear for Claude Code, Codex.',
    );
    expect(section.textContent).not.toContain('mixes both methods');
    expect(section.textContent).toContain('$0.2500');
    expect(section.textContent).toContain('2.0000 EUR est.');
    expect(within(section).getByText('Partial')).toBeTruthy();
    // One cause: the Claude subagent's tokens. Its cost is in the parent's,
    // and the delegate is counted whole, so the cost is complete.
    const reasons = within(section)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/^Tokens not counted: Claude Code/);
  });

  test('distinguishes hidden estimates from an unreported amount', () => {
    const previous =
      deviceSettingsStore.get('replySignature').estimates ?? true;
    try {
      setShowEstimatedCosts(false);
      renderModal(
        buildThreadUsageTree({
          conversationId: 'conv',
          receipts: [
            receipt('estimate', {
              estimatedCost: {
                currency: 'EUR',
                amount: 2,
                pricingSnapshotId: 'snap',
              },
            }),
          ],
          subagents: [{ item: subagent, provider: 'claude' }],
          delegates: [],
        }),
      );
      const usage = within(
        screen.getByRole('region', { name: 'Usage with children' }),
      );
      fireEvent.click(usage.getByRole('button', { name: 'Breakdown (2)' }));
      expect(usage.getAllByText('Estimates hidden')).toHaveLength(2);
      expect(usage.queryByText(/EUR/)).toBeNull();
      act(() => setShowEstimatedCosts(true));
      expect(usage.getAllByText(/2.0000 EUR est./)).toHaveLength(2);
      expect(usage.queryByText('Estimates hidden')).toBeNull();
    } finally {
      act(() => setShowEstimatedCosts(previous));
    }
  });

  test('names the paired Station on its task without adding unreported usage', () => {
    renderModal(
      buildThreadUsageTree({
        conversationId: 'conv',
        receipts: [receipt('t1', { inputTokens: 42 })],
        subagents: [],
        delegates: [
          {
            location: 'paired-station',
            stationName: 'Workshop',
            item: {
              producer: 'station-delegate',
              reporterThreadId: 'peer-1',
              childId: 'peer-1',
              status: 'completed',
              title: 'Review the diff',
            },
          },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Breakdown (2)' }));
    const row = screen.getByText('Workshop').closest('li');
    expect(row?.textContent).toContain('Review the diff');
    expect(row?.textContent).toContain('Usage excluded');
    expect(
      within(
        screen.getByRole('region', { name: 'Usage with children' }),
      ).getByText('42'),
    ).toBeTruthy();
    expect(screen.getByText('Partial')).toBeTruthy();
  });

  test('expands into own turns, then each child nested, with its status in plain words', () => {
    renderModal();
    const toggle = screen.getByRole('button', { name: 'Breakdown (3)' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const rows = within(
      screen.getByRole('region', { name: 'Usage with children' }),
    )
      .getAllByRole('listitem')
      .filter((item) => item.classList.contains('thread-usage-breakdown__row'));
    expect(rows.map((row) => row.getAttribute('data-kind'))).toEqual([
      'conversation',
      'engine-subagent',
      'station-delegate',
    ]);
    expect(rows[0].textContent).toContain('This chat');
    expect(rows[0].textContent).toContain(
      '1,200 input + output tokens · $0.2500',
    );
    expect(rows[1].textContent).toContain('Subagent: Search the repo');
    expect(rows[1].textContent).toContain(
      'Last request only · 41,108 tokens · 3 tool uses · 1m 5s',
    );
    expect(rows[1].textContent).toContain(
      'Tokens excluded, cost counted in parent.',
    );
    expect(rows[1].style.getPropertyValue('--thread-usage-level')).toBe('1');
    expect(rows[2].textContent).toContain('Delegated task: Review the diff');
    expect(rows[2].textContent).toContain('Usage counted.');
  });
});
