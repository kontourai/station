import { resolve } from 'node:path';
import { expect as browserExpect } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const fixture = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { UsageRollupPanel } from './src-ui/src/components/usage-stats/UsageRollupPanel';
window.scope = { apiBase: location.origin, authorityKey: 'local', isCurrent: () => true };
setClientCredentialResolver(() => ({ origin: location.origin, requestAuthority: window.scope }));
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
    <main style={{padding:16,maxWidth:920,marginInline:'auto',width:'100%'}}><UsageRollupPanel /></main>
  </QueryClientProvider>
);`;

test('Usage compares the selected period and group, keeping missing values and every row accessible on phones', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    { viewport: { width: 390, height: 844 }, hasTouch: true },
    async (page) => {
      await page.route('**/api/analytics/usage-rollup?*', (route) => {
        const query = new URL(route.request().url()).searchParams;
        const group = query.get('groupBy');
        const rows =
          group === 'provider'
            ? [
                {
                  key: 'provider:claude',
                  inputTokens: query.get('days') === '7' ? 30 : 120,
                  outputTokens: 12,
                },
                { key: 'provider:codex', outputTokens: 0 },
                { key: 'provider:acp' },
              ]
            : Array.from({ length: 7 }, (_, i) => ({
                key: `model:LongModelIdentifierWithoutBreaks-${i}`,
                inputTokens: i + 1,
                cacheReadTokens: i === 0 ? 0 : undefined,
                reportedCostBuckets: [
                  { currency: 'USD', amount: 0 },
                  { currency: 'EUR', amount: 12.25 },
                ],
                estimatedCost: {
                  amount: 1,
                  currency: 'USD',
                  pricingSnapshotId:
                    'station.bedrock-model-catalog:us-west-2:long-price-snapshot-identifier',
                },
              }));
        return route.fulfill({
          json: {
            success: true,
            data: {
              coverage: [
                {
                  state: 'partial',
                  stationId: 'Studio',
                  observedTurnCount: 4,
                  usageReportedTurnCount: 3,
                  observedThrough: '2026-12-21T11:42:00Z',
                  window: {
                    from:
                      query.get('days') === '7' ? '2026-12-15' : '2026-12-08',
                    to: '2026-12-21',
                  },
                },
              ],
              rows,
              taskOutcomes: [],
              receipts: [],
            },
          },
        });
      });
    },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await browserExpect(
      button('Claude Code 132 tokens').locator('.brand-icon svg'),
    ).toBeVisible();
    await page.getByRole('radio', { name: '7 days' }).tap();
    await browserExpect(button('Claude Code 42 tokens')).toBeVisible();
    await button('Coverage incomplete').tap();
    const coverage = page.getByRole('dialog', { name: 'Source coverage' });
    const meter = coverage.getByRole('meter', {
      name: 'Turns reported by Studio',
    });
    await browserExpect(meter).toBeVisible();
    await browserExpect(meter).toHaveJSProperty('value', 3);
    await browserExpect(meter).toHaveJSProperty('max', 4);
    await browserExpect(coverage.locator('time')).not.toContainText('T11:42');
    expect(
      await coverage.evaluate(
        (panel) => panel.scrollWidth <= panel.clientWidth,
      ),
    ).toBe(true);
    await button('Close source coverage').tap();
    await button('Claude Code 42 tokens').tap();
    await browserExpect(page.getByRole('tooltip')).toContainText(
      'Input 30 · Output 12',
    );
    await button('Codex 0 tokens').tap();
    await browserExpect(page.getByRole('tooltip')).toContainText(
      'Input not reported · Output 0',
    );
    await button('Tokens & costs').tap();
    const estimateSwitch = page.getByRole('switch', {
      name: 'Show estimated costs',
    });
    if (!(await estimateSwitch.isChecked())) await estimateSwitch.tap();
    await browserExpect(
      page.getByText(/Estimates need matching rates/),
    ).toBeVisible();
    await browserExpect(
      page.getByRole('columnheader', { name: 'Estimate' }),
    ).toHaveCount(0);
    await browserExpect(page.getByText('Not configured')).toHaveCount(0);
    await browserExpect(
      page.getByText(/No engine reported cost/),
    ).toBeVisible();
    await browserExpect(page.getByRole('columnheader')).toHaveText([
      'Provider',
      'Input',
      'Output',
    ]);
    await estimateSwitch.tap();
    await browserExpect(
      page.getByText(/Estimates need matching rates/),
    ).toHaveCount(0);
    await button('Tokens & costs').tap();
    await button('Group, Provider').tap();
    await page.getByRole('menuitemradio', { name: 'Model' }).tap();
    const chart = page.getByRole('list', { name: 'Reported tokens by model' });
    await browserExpect(chart.getByRole('button')).toHaveCount(5);
    await browserExpect(chart.getByRole('button').first()).toHaveAccessibleName(
      'LongModelIdentifierWithoutBreaks 6 7 tokens',
    );
    await browserExpect(page.getByRole('table')).toHaveCount(0);
    await button('Tokens & costs').tap();
    const table = page.getByRole('table', { name: 'Tokens & costs' });
    await browserExpect(table.getByRole('rowheader')).toHaveCount(5);
    await browserExpect(
      table.getByRole('columnheader', { name: 'Cache read' }),
    ).toBeVisible();
    const next = button('Next rows in Tokens & costs');
    await next.tap();
    await browserExpect(table.getByRole('rowheader')).toHaveCount(2);
    await browserExpect(table.getByRole('rowheader').last()).toContainText(
      'LongModelIdentifierWithoutBreaks 6',
    );
    // The exact ID, for a bill: by tap, and by keyboard.
    const exact = button('More about LongModelIdentifierWithoutBreaks 6');
    const hint = page.getByRole('tooltip');
    await exact.tap();
    await browserExpect(hint).toHaveText(
      'Model ID: LongModelIdentifierWithoutBreaks-6',
    );
    expect(
      await hint.evaluate((tip) => tip.scrollWidth <= tip.clientWidth),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await browserExpect(hint).toHaveCount(0);
    await exact.press('Enter');
    await browserExpect(hint).toBeVisible();
    await page.keyboard.press('Escape');
    await browserExpect(next).toBeDisabled();
    await button('Previous rows in Tokens & costs').press('Enter');
    await browserExpect(table.getByRole('rowheader').first()).toContainText(
      'LongModelIdentifierWithoutBreaks 0',
    );
    const estimates = page.getByRole('switch', {
      name: 'Show estimated costs',
    });
    const column = table.getByRole('columnheader', { name: 'Estimate' });
    const wasOn = await estimates.isChecked();
    await estimates.tap();
    await browserExpect(column).toHaveCount(wasOn ? 0 : 1);
    await estimates.tap();
    await browserExpect(column).toHaveCount(wasOn ? 1 : 0);
    if (!wasOn) await estimates.tap();
    await browserExpect(
      table.getByRole('cell', { name: 'Mixed: 0.0000 USD, 12.2500 EUR' }),
    ).toHaveCount(5);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['dark', 'light']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.density = 'compact';
          document.documentElement.style.setProperty('--st-font-scale', '1.25');
        }, theme);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        const row = table.getByRole('row').nth(1);
        const costLabel = row.locator('[data-label="Reported cost"]');
        if (width < 768) await browserExpect(costLabel).toBeVisible();
        else await browserExpect(costLabel).toBeHidden();
        expect(
          await table.evaluate((table) =>
            [...table.querySelectorAll('tbody th, tbody td')].every((cell) => {
              const rect = cell.getBoundingClientRect();
              return (
                rect.left >= 0 &&
                rect.right <= window.innerWidth &&
                cell.scrollWidth <= cell.clientWidth + 1
              );
            }),
          ),
        ).toBe(true);
        expect(
          await chart
            .getByRole('button')
            .evaluateAll((buttons) =>
              buttons.every(
                (b) =>
                  b.scrollWidth <= b.clientWidth + 1 &&
                  b.getBoundingClientRect().height >= 44,
              ),
            ),
        ).toBe(true);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
