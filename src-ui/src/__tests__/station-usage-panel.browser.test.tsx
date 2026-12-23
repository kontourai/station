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
import { StationUsagePanel } from './src-ui/src/components/usage-stats/StationUsagePanel';
import { setShowEstimatedCosts } from './src-ui/src/lib/cost-formatting';
import './src-ui/src/pages/ProfilePage.css';
import './src-ui/src/pages/AccountWorkspace.css';

window.scope = { apiBase: location.origin, authorityKey: 'local', isCurrent: () => true };
setClientCredentialResolver(() => ({ origin: location.origin, requestAuthority: window.scope }));
setShowEstimatedCosts(true);
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <main style={{ padding: 16, width: '100%', maxWidth: 944, marginInline: 'auto' }}>
      <div className="account-workspace">
        <StationUsagePanel explorer initiallyExpanded />
      </div>
    </main>
  </QueryClientProvider>
);`;
const provider = 'Research-and-documentation-provider-with-an-extended-name';
const data = {
  lifetime: {
    totalMessages: 3,
    totalConversations: 2,
    totalInputTokens: 10690000,
    totalOutputTokens: 0,
    totalCost: 0,
    reportedCostUsd: 0,
    estimatedCostUsd: 0.0051,
    uniqueAgents: [],
  },
  byAgent: {},
  byDate: {},
  byModel: {},
  byProvider: {
    [provider]: {
      messages: 2,
      inputTokens: 10690000,
      outputTokens: 0,
      cacheReadTokens: 42,
      cacheWriteTokens: 0,
      tokenReports: { input: 2, output: 2, cacheRead: 2, cacheWrite: 1 },
      reportedCostUsd: 0,
      estimatedCostUsd: 0.0051,
      cost: 0,
    },
    codex: { messages: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
  },
  byPrincipal: {},
};
test('operator breakdown keeps long provider names, complete numbers and controls in narrow and wide panes', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    { hasTouch: true, viewport: { width: 390, height: 844 } },
    async (page) => {
      await page.route('**/api/analytics/station-usage*', (route) =>
        route.fulfill({
          json: {
            success: true,
            data,
            scope: { kind: 'station', stationId: 'local' },
          },
        }),
      );
    },
  );
  try {
    const style = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await style.evaluate((element) => document.head.prepend(element));
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('Tokens & costs').tap();
    const table = page.getByRole('table', { name: 'Tokens & costs' });
    await browserExpect(
      table.getByText('No tokens or costs reported'),
    ).toBeVisible();
    await browserExpect(table.getByText('$0.0000')).toBeVisible();
    await browserExpect(table.getByText('$0.0051 est.')).toBeVisible();
    const breakdown = button('Breakdown, Provider / engine');
    await browserExpect(breakdown.locator('.choice-caret')).toHaveCount(1);
    for (const width of [320, 390, 612, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['dark', 'light']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.density = 'compact';
          document.documentElement.style.setProperty('--st-font-scale', '1.25');
        }, theme);
        const overflow = await page
          .locator('.station-usage')
          .evaluate((panel) => {
            const bounds = panel.getBoundingClientRect();
            return Array.from(
              panel.querySelectorAll('button, input, tbody th, tbody td'),
            )
              .filter((element) => {
                const rect = element.getBoundingClientRect();
                return (
                  rect.left < bounds.left - 1 ||
                  rect.right > bounds.right + 1 ||
                  element.scrollWidth > element.clientWidth + 1 ||
                  (element.matches('button,input') && rect.height < 44)
                );
              })
              .map((element) => element.outerHTML);
          });
        expect(overflow).toEqual([]);
        expect(
          await table
            .getByText('10,690,000', { exact: true })
            .evaluate((element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              return range.getClientRects().length;
            }),
        ).toBe(1);
        const heading = await page
          .getByRole('heading', { name: 'This Station' })
          .boundingBox();
        const toggle = await button('Hide overview').boundingBox();
        expect(toggle!.x).toBeGreaterThan(heading!.x);
        expect(toggle!.y).toBeLessThan(heading!.y + heading!.height);
      }
    }
    await page.getByRole('searchbox').fill('codex');
    await browserExpect(table.getByText(provider)).toHaveCount(0);
    await button('Codex 1').tap();
    await browserExpect(page.getByRole('tooltip')).toContainText(
      'Input not reported · Output not reported',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
