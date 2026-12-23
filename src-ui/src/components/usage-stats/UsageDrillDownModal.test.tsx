/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { UsageDrillDownModal } from './UsageDrillDownModal';

function renderModel(
  modelStats: Record<string, unknown>,
  id = 'model',
  models: Record<string, unknown>[] = [],
) {
  return render(
    <UsageDrillDownModal
      agents={[]}
      id={id}
      models={models}
      onClose={vi.fn()}
      type="model"
      usageStats={{ byAgent: {}, byModel: { [id]: modelStats } }}
    />,
  );
}

function statValue(label: string): string | undefined {
  const card = screen.getByText(label).parentElement;
  return card?.querySelector('.usage-stat-value')?.textContent ?? undefined;
}

describe('UsageDrillDownModal — cache-honest model usage (station#4196)', () => {
  test('renders the 212x known answer as an explicitly backed prompt total', () => {
    renderModel({
      messages: 3,
      inputTokens: 135,
      outputTokens: 600,
      cost: 0.012,
      cacheReadTokens: 18_400,
      cacheWriteTokens: 10_100,
      cacheProvider: 'claude',
      cacheInclusivity: 'disjoint',
      cacheProviderAttribution: 'single',
    });

    expect(statValue('Input tokens (uncached)')).toBe('135');
    expect(statValue('Cache read tokens')).toBe('18,400');
    expect(statValue('Cache write tokens')).toBe('10,100');
    expect(statValue('Prompt total')).toBe('28,635');
  });

  test('shows an unverified provider cache component without inventing a prompt sum', () => {
    renderModel({
      messages: 1,
      inputTokens: 3_000,
      outputTokens: 500,
      cost: 0,
      cacheReadTokens: 900,
      cacheProvider: 'codex',
      cacheInclusivity: 'unverified',
      cacheProviderAttribution: 'single',
    });

    expect(statValue('Input tokens')).toBe('3,000');
    expect(statValue('Cache read tokens')).toBe('900');
    expect(screen.queryByText('Prompt total')).toBeNull();
    expect(screen.queryByText('Prompt total/turn')).toBeNull();
    expect(screen.queryByText('Input tokens (uncached)')).toBeNull();
  });

  test('keeps indeterminate-provider components visible but refuses prompt totals and the uncached qualifier', () => {
    renderModel({
      messages: 3,
      inputTokens: 150,
      outputTokens: 603,
      cost: 0,
      cacheReadTokens: 18_400,
      cacheWriteTokens: 10_100,
      cacheProviderAttribution: 'indeterminate',
    });

    expect(statValue('Input tokens')).toBe('150');
    expect(statValue('Cache read tokens')).toBe('18,400');
    expect(statValue('Cache write tokens')).toBe('10,100');
    expect(screen.queryByText('Input tokens (uncached)')).toBeNull();
    expect(screen.queryByText('Prompt total')).toBeNull();
    expect(screen.queryByText('Prompt total/turn')).toBeNull();
  });

  test('renders a reported cache zero but leaves an absent cache component unrendered', () => {
    renderModel({
      messages: 1,
      inputTokens: 10,
      outputTokens: 1,
      cost: 0,
      cacheReadTokens: 0,
      cacheProvider: 'claude',
      cacheInclusivity: 'disjoint',
      cacheProviderAttribution: 'single',
    });

    expect(statValue('Cache read tokens')).toBe('0');
    expect(screen.queryByText('Cache write tokens')).toBeNull();
  });
});

test.each([undefined, 0])(
  'model details distinguish missing token/cost measurements from reported zero (%s)',
  (reported) => {
    renderModel({
      messages: 1,
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
      reportedCostUsd: reported,
      tokenReports: {
        input: reported === undefined ? 0 : 1,
        output: reported === undefined ? 0 : 1,
      },
    });
    expect(statValue('Recorded cost')).toBe(
      reported === undefined ? 'Not reported' : '$0.00',
    );
    expect(statValue('Input tokens')).toBe(
      reported === undefined ? 'Not reported' : '0',
    );
    expect(statValue('Output tokens')).toBe(
      reported === undefined ? 'Not reported' : '0',
    );
    expect(screen.queryByText('Avg Cost/Turn')).toBeNull();
  },
);

test('cache-only observations do not invent an uncached input or prompt total', () => {
  renderModel({
    messages: 1,
    inputTokens: 0,
    outputTokens: 0,
    cost: 0,
    cacheReadTokens: 25,
    tokenReports: { input: 0, output: 0, cacheRead: 1, cacheWrite: 0 },
    cacheProvider: 'claude',
    cacheInclusivity: 'disjoint',
    cacheProviderAttribution: 'single',
  });
  expect(statValue('Input tokens (uncached)')).toBe('Not reported');
  expect(statValue('Cache read tokens')).toBe('25');
  expect(screen.queryByText('Prompt total')).toBeNull();
});

test('model details distinguish an explicit zero rate from a missing rate and sub-cent spend', () => {
  renderModel(
    { messages: 1, inputTokens: 1, outputTokens: 1, reportedCostUsd: 0.0012 },
    'model',
    [{ id: 'model', name: 'Model', inputCostPer1kTokens: 0 }],
  );
  expect(statValue('Recorded cost')).toBe('$0.0012');
  expect(screen.getByText('Input rate').parentElement?.textContent).toContain(
    '$0.0000 per 1K tokens',
  );
  expect(screen.queryByText('Output rate')).toBeNull();
});
