import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { closeRunSetup } from './helpers/run-setup';
import {
  mockTaskFirstHome,
  openComposerModelPicker,
} from './helpers/task-first-home';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

for (const width of [360, 390, 1440]) {
  // A phone's picker has Done. On a computer it is a popover, closed by Escape.
  const closePicker = (page: Page, picker: Locator) =>
    width <= 768
      ? picker.getByRole('button', { name: 'Done', exact: true }).click()
      : page.keyboard.press('Escape');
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
            name: 'gpt-5.3-codex',
            exact: true,
          }),
        ).toBeEnabled();
        await closePicker(page, fallbackPicker);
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
            name: 'gpt-5.3-codex',
            exact: true,
          }),
        ).toBeEnabled();
        await closePicker(page, picker);
        await expect(picker).toHaveCount(0);
        await closeRunSetup(page);
        await expect(input).toHaveValue(`${draft} after loading`);
      } finally {
        releaseFonts();
      }
    });
  }
}

// The Project toolbar exercises several controls together during the same
// swap as the page title. Home has only Start.
for (const [path, width, ready] of [
  ['/projects/station', 1440, { role: 'button', name: 'Task' }],
] as const) {
  test(`keeps Project controls in place through the font swap on ${path} at ${width}px`, async ({
    page,
  }) => {
    const hasArial = await page.evaluate(async () => {
      const face = new FontFace('Project font prerequisite', 'local("Arial")');
      try {
        await face.load();
        return face.status === 'loaded';
      } catch {
        return false;
      }
    });
    test.skip(
      !hasArial,
      'Requires the local Arial the interface fallback uses.',
    );
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockTaskFirstHome(page, { historyCount: 8 });
    await installMockOrchestrationSse(page);
    let releaseFonts = () => {};
    const fontGate = new Promise<void>((resolve) => {
      releaseFonts = resolve;
    });
    let fontRequests = 0;
    await page.route(
      /\/fonts\/(dm-sans|jetbrains-mono)-[^/]*\.woff2$/,
      async (route) => {
        fontRequests += 1;
        await fontGate;
        await route.continue();
      },
    );
    try {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(
        page.getByRole(ready.role, { name: ready.name, exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => fontRequests).toBeGreaterThan(0);
      const task = page.getByRole(ready.role, {
        name: ready.name,
        exact: true,
      });
      await expect(task).toHaveCSS('font-family', /^"DM Sans"/);
      // Repeated labels must compare with their own occurrence.
      const projectText = () =>
        page.evaluate(() => {
          const boxes: Array<[string, number, number, number, number]> = [];
          const occurrences = new Map<string, number>();
          for (const node of document.querySelectorAll<HTMLElement>(
            'button, button *, .control, .badge, .page__title, code',
          )) {
            const own = [...node.childNodes]
              .filter((child) => child.nodeType === Node.TEXT_NODE)
              .map((child) => child.textContent ?? '')
              .join('')
              .trim();
            const box = node.getBoundingClientRect();
            if (!own || box.width === 0 || box.height === 0) continue;
            const family = getComputedStyle(node).fontFamily;
            if (!/^"(DM Sans|JetBrains Mono)"/.test(family))
              throw new Error(`${own} uses ${family}`);
            const count = (occurrences.get(own) ?? 0) + 1;
            occurrences.set(own, count);
            boxes.push([
              `${own} #${count}`,
              box.x,
              box.y,
              box.width,
              box.height,
            ]);
          }
          return boxes;
        });
      // Settle on the fallback first: the layout the swap must keep.
      await page.evaluate(async () => {
        for (const font of [
          '500 14px "DM Sans Fallback"',
          '600 14px "DM Sans Fallback"',
          '400 13px "JetBrains Mono Fallback"',
        ])
          await document.fonts.load(font);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
      expect(
        await page.evaluate(() => document.fonts.check('500 14px "DM Sans"')),
      ).toBe(false);
      const before = await projectText();
      expect(before.map(([label]) => label)).toContain('Task #1');
      releaseFonts();
      await page.evaluate(async () => {
        for (const face of [
          '500 14px "DM Sans"',
          '400 13px "JetBrains Mono"',
        ]) {
          if (!(await document.fonts.load(face)).length)
            throw new Error(`Missing font ${face}`);
        }
        await document.fonts.ready;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
      expect(
        await page.evaluate(() => document.fonts.check('500 14px "DM Sans"')),
      ).toBe(true);
      const after = new Map(
        (await projectText()).map(([text, ...box]) => [text, box]),
      );
      // Single glyphs keep some error (Arial is not DM Sans letter by
      // letter), so the fit is held over the run of text, in pixels: an
      // unmatched system-ui fallback moves it over 3%, and its taller line
      // boxes change heights.
      let widthBefore = 0;
      let widthMoved = 0;
      const resized: string[] = [];
      for (const [text, , , previousWidth, previousHeight] of before) {
        const current = after.get(text);
        expect(current, `${text} left the page`).toBeDefined();
        if (!current) continue;
        const [, , currentWidth, currentHeight] = current;
        widthBefore += previousWidth;
        widthMoved += Math.abs(currentWidth - previousWidth);
        if (Math.abs(currentHeight - previousHeight) > 1)
          resized.push(`${text}: ${previousHeight} -> ${currentHeight}`);
      }
      expect.soft(resized).toEqual([]);
      expect(widthMoved / widthBefore).toBeLessThan(0.025);
    } finally {
      releaseFonts();
    }
  });
}
