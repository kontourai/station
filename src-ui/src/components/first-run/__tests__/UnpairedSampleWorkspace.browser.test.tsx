import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {UnpairedSampleWorkspace} from './src-ui/src/components/first-run/UnpairedSampleWorkspace';
  createRoot(document.getElementById('root')).render(
    <UnpairedSampleWorkspace tour={false} onConnect={() => document.body.dataset.connected='true'}/>
  );
`;

test('the phone sample keeps Connect, navigation and the last decision inside the safe area', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => {
      document.head.prepend(style);
      document.documentElement.style.cssText =
        '--safe-top:52px;--safe-bottom:30px;--safe-left:8px;--safe-right:8px;--st-font-scale:1.25';
    });
    const workspace = page.getByTestId('unpaired-sample-workspace');
    const connect = page.getByRole('button', { name: 'Connect your Station' });
    const decision = page.getByRole('button', { name: 'Approve sample draft' });
    await connect.waitFor();
    for (const [width, height] of [
      [844, 390],
      [390, 844],
      [320, 600],
    ] as const) {
      await page.setViewportSize({ width, height });
      await workspace.evaluate((el) => {
        el.scrollTop = 0;
      });
      expect(await workspace.boundingBox()).toEqual({
        x: 8,
        y: 52,
        width: width - 16,
        height: height - 82,
      });
      expect(
        await workspace.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0);
      expect((await connect.boundingBox())?.y).toBeGreaterThanOrEqual(52);
      // A small phone should show the exchange before the sample controls.
      if (height > width) {
        const files = page.getByRole('button', { name: 'Read 4 files' });
        await files.waitFor();
        const bounds = await files.boundingBox();
        if (!bounds) throw new Error('Missing tool history');
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(height - 30);
      }
      await workspace.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const controls = await page
        .getByRole('navigation')
        .getByRole('button')
        .evaluateAll((buttons) =>
          buttons.map((button) => {
            const { top, height } = button.getBoundingClientRect();
            return { top, height };
          }),
        );
      expect(controls).toHaveLength(3);
      expect(new Set(controls.map(({ top }) => top)).size).toBe(1);
      for (const control of controls)
        expect(control.height).toBeGreaterThanOrEqual(44);
      const box = await decision.boundingBox();
      if (!box) throw new Error('Missing sample decision');
      expect(box.y).toBeGreaterThanOrEqual(52);
      expect(box.y + box.height).toBeLessThanOrEqual(height - 30);
    }
    await page.getByRole('button', { name: 'Schedule', exact: true }).tap();
    await page.getByRole('heading', { name: 'Run schedule' }).waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
    await page.getByRole('button', { name: 'Customize', exact: true }).tap();
    await page.getByRole('button', { name: 'Open sample inbox' }).tap();
    await page.getByRole('button', { name: 'Tour', exact: true }).tap();
    const dialog = page.getByRole('dialog');
    for (const action of ['Next', 'Next', 'Done']) {
      await dialog.getByRole('button', { name: action }).waitFor();
      const panel = await dialog.boundingBox();
      if (!panel) throw new Error('Missing sample tour');
      expect(panel.y).toBeGreaterThanOrEqual(52);
      expect(panel.y + panel.height).toBeLessThanOrEqual(570);
      expect(
        await dialog.evaluate((el) => getComputedStyle(el).backgroundColor),
      ).not.toBe('rgba(0, 0, 0, 0)');
      await dialog.getByRole('button', { name: action }).tap();
    }
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Review', exact: true }).tap();
    await decision.tap();
    await page
      .getByText('Sample decision recorded. Nothing was shared.')
      .waitFor();
    await connect.tap();
    expect(await page.locator('body').getAttribute('data-connected')).toBe(
      'true',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
