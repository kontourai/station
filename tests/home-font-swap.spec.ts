import { expect } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { closeRunSetup } from './helpers/run-setup';
import {
  mockTaskFirstHome,
  openComposerModelPicker,
} from './helpers/task-first-home';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

for (const width of [360, 390, 1440]) {
  const closeLabel = width <= 768 ? 'Done' : 'Close model picker';
  for (const theme of ['light', 'dark'] as const) {
    test(`keeps Home geometry and draft focus through an Arial font swap at ${width}px in ${theme}`, async ({
      page,
    }) => {
      const hasArial = await page.evaluate(async () => {
        const face = new FontFace('Home font prerequisite', 'local("Arial")');
        try {
          await face.load();
          return face.status === 'loaded';
        } catch {
          return false;
        }
      });
      test.skip(
        !hasArial,
        'Requires the local Arial fallback used on Windows.',
      );
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await mockTaskFirstHome(page, { historyCount: 8 });
      await installMockOrchestrationSse(page);
      let releaseFonts = () => {};
      const fontGate = new Promise<void>((resolve) => {
        releaseFonts = resolve;
      });
      let fontRequests = 0;
      await page.route('**/fonts/dm-sans-*.woff2', async (route) => {
        fontRequests += 1;
        await fontGate;
        await route.continue();
      });
      try {
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        const form = page.getByRole('form', { name: 'Start work' });
        const input = form.getByRole('textbox', {
          name: 'What would you like done?',
        });
        const start = form.getByRole('button', { name: 'Start', exact: true });
        const history = page.getByRole('heading', { name: 'Recent work' });
        await expect(input).toBeEditable();
        await expect(history).toBeVisible();
        await expect.poll(() => fontRequests).toBeGreaterThan(0);
        await page.evaluate(async () => {
          await document.fonts.load('400 16px "DM Sans Fallback"');
          await document.fonts.load('500 16px "DM Sans Fallback"');
        });
        expect(
          await page.evaluate(() => document.fonts.check('500 16px "DM Sans"')),
        ).toBe(false);
        const draft = 'Keep this draft';
        await input.pressSequentially(draft);
        await expect(input).toHaveValue(draft);
        await expect(input).toBeFocused();
        await expect(start).toBeEnabled();
        const expectContainedControls = async () => {
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - innerWidth,
            ),
          ).toBeLessThanOrEqual(0);
          if (width >= 768) return;
          for (const control of [
            start,
            form.getByTestId('run-setup-trigger'),
          ]) {
            const bounds = await control.boundingBox();
            expect(bounds).not.toBeNull();
            if (!bounds) throw new Error('Composer control disappeared');
            expect(bounds.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            expect(bounds.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          }
        };
        await expectContainedControls();
        const fallbackPicker = await openComposerModelPicker(page, form);
        await expect(fallbackPicker).toBeVisible();
        await expect(
          fallbackPicker.getByRole('button', {
            name: 'gpt-5.3-codex Codex Runtime · This Station',
            exact: true,
          }),
        ).toBeEnabled();
        await fallbackPicker
          .getByRole('button', { name: closeLabel, exact: true })
          .click();
        await expect(fallbackPicker).toHaveCount(0);
        await closeRunSetup(page);
        await input.click();
        const geometry = async () =>
          Promise.all(
            [form, input, start, history].map((node) => node.boundingBox()),
          );
        const before = await geometry();
        releaseFonts();
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        });
        expect(
          await page.evaluate(() => document.fonts.check('500 16px "DM Sans"')),
        ).toBe(true);
        const after = await geometry();
        for (const [index, previous] of before.entries()) {
          const current = after[index];
          expect(previous).not.toBeNull();
          expect(current).not.toBeNull();
          if (!previous || !current)
            throw new Error('Home control disappeared');
          expect(Math.abs(current.y - previous.y)).toBeLessThan(1);
          expect(Math.abs(current.height - previous.height)).toBeLessThan(1);
        }
        await expectContainedControls();
        await expect(input).toHaveValue(draft);
        await expect(input).toBeFocused();
        await input.press('End');
        await input.pressSequentially(' after loading');
        await expect(input).toHaveValue(`${draft} after loading`);
        const picker = await openComposerModelPicker(page, form);
        await expect(picker).toBeVisible();
        await expect(picker.getByRole('alert')).toContainText(
          'Couldn’t list other Stations',
        );
        await expect(
          picker.getByRole('button', {
            name: 'gpt-5.3-codex Codex Runtime · This Station',
            exact: true,
          }),
        ).toBeEnabled();
        await picker
          .getByRole('button', { name: closeLabel, exact: true })
          .click();
        await expect(picker).toHaveCount(0);
        await closeRunSetup(page);
        await expect(input).toHaveValue(`${draft} after loading`);
      } finally {
        releaseFonts();
      }
    });
  }
}
