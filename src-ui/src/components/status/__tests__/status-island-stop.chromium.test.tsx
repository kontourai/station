/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  backgroundPaint,
  contrastRatio,
} from '../../../../../tests/helpers/color-contrast';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { ConversationStopControl } from '../../conversation/ConversationStopControl';
import { ChatStatusPill } from '../ChatStatusPill';

vi.mock('../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => null,
}));

/**
 * The live composer mounts Stop in the status island (`stopControl` on
 * `ChatStatusPill`, drawn by `ConversationBody`), not in the composer's own
 * capsule. So the one danger fill has to be proved on that owner: the rendered
 * island with the real `ConversationStopControl`, the real app stylesheet and
 * the real status stylesheet. At rest it draws the danger fill and its on-fill
 * ink (a phone has no hover); on hover it draws the darker danger fill.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');
const css = [
  '../../../index.css',
  '../../control-surfaces.css',
  '../live-status.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)('the status island Stop', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let html = '';
  beforeAll(async () => {
    browser = await chromium.launch();
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatStatusPill
          status={undefined}
          stopControl={<ConversationStopControl onCancel={() => {}} />}
        />
      </QueryClientProvider>,
    );
    html = view.container.innerHTML;
    cleanup();
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`rests on the danger fill and hovers to the darker one, at 4.5:1, in the ${theme} theme`, async () => {
      const page = await browser.newPage({
        viewport: { width: 600, height: 300 },
      });
      try {
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><style>${css}</style><style>*{animation:none!important;transition:none!important}</style></head><body style="padding:24px;background:var(--bg-primary)"><div class="chat-input">${html}</div><i id="fill" style="background:var(--st-danger-fill)"></i><i id="fill-hover" style="background:var(--st-danger-fill-hover)"></i></body></html>`,
        );
        const stop = page.locator(
          '.chat-status-pill__island button.chat-input__stop-btn',
        );
        expect(await stop.count()).toBe(1);
        const island = page.locator('.chat-status-pill__island');
        const paintOf = (selector: string) =>
          page.evaluate(
            (target) =>
              getComputedStyle(document.querySelector(target) as Element)
                .backgroundColor,
            selector,
          );
        const dangerFill = await paintOf('#fill');
        const dangerFillHover = await paintOf('#fill-hover');
        // The tokens resolve to two different, painted colours (an undefined
        // token would leave both transparent and match anything).
        expect(dangerFill).not.toBe(dangerFillHover);
        expect((await backgroundPaint(page.locator('#fill'))).alpha).toBe(1);

        await page.mouse.move(2000, 2000);
        const rest = await backgroundPaint(stop);
        expect(rest.alpha, `rest fill ${rest.color}`).toBe(1);
        // The danger fill, and not the island's neutral one it used to wear.
        expect(rest.color).toBe(dangerFill);
        expect(rest.color).not.toBe((await backgroundPaint(island)).color);
        const opacityOf = () =>
          stop.evaluate((element) => getComputedStyle(element).opacity);
        expect(await opacityOf()).toBe('1');
        expect(
          await contrastRatio(stop),
          `Stop at rest in ${theme}`,
        ).toBeGreaterThanOrEqual(4.5);

        await stop.hover();
        await page.waitForFunction(() =>
          document
            .querySelector('button.chat-input__stop-btn')
            ?.matches(':hover'),
        );
        const hovered = await backgroundPaint(stop);
        expect(hovered.alpha, `hover fill ${hovered.color}`).toBe(1);
        expect(hovered.color).toBe(dangerFillHover);
        // Mounted inside the composer, where the app mounts it: the
        // composer's buttons fade to 0.8 on hover, and Stop must not.
        expect(await opacityOf()).toBe('1');
        expect(
          await contrastRatio(stop),
          `Stop on hover in ${theme}`,
        ).toBeGreaterThanOrEqual(4.5);
      } finally {
        await page.close();
      }
    });
  }
});
