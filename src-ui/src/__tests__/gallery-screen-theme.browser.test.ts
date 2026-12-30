import { readFileSync } from 'node:fs';
import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { engineCheckScreens } from '../../../tests/helpers/engine-check-gallery';
import { assertGalleryBrandMarks } from '../../../tests/helpers/gallery-brand-marks';
import {
  assertScreenTheme,
  galleryScreenTheme,
  resetScreenMedia,
} from '../../../tests/helpers/gallery-screen-theme';
import { hubSetupScreens } from '../../../tests/helpers/hub-setup-gallery';

// Every Gallery screen shares one page, so what a screen sets outlives it.
// These run the capture's per-screen steps in a real Chromium against a page
// that follows the system theme, as Station does without a saved choice.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const APP = `data:text/html,${encodeURIComponent(
  `<!doctype html><html><body><script>
     document.documentElement.dataset.theme =
       matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
   </script></body></html>`,
)}`;

type Scene = {
  name: string;
  beforeGoto?: (page: Page) => Promise<void>;
  cleanup?: (page: Page) => Promise<void>;
};
// The shape of the project scenes that leaked: null restores the browser's own
// light default, not the context's.
const lightScene: Scene = {
  name: 'project-brief-light-mobile',
  beforeGoto: (page) => page.emulateMedia({ colorScheme: 'light' }),
  cleanup: (page) => page.emulateMedia({ colorScheme: null }),
};

/** The theme each scene is photographed in, on one page, in order. */
async function capture(scenes: Scene[], { reset = resetScreenMedia } = {}) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  const themes: Record<string, string | null> = {};
  try {
    for (const scene of scenes) {
      await reset(page, {
        colorScheme: 'dark',
        reducedMotion: 'no-preference',
      });
      await scene.beforeGoto?.(page);
      await page.goto(APP);
      await assertScreenTheme(page, scene.name, 'dark');
      themes[scene.name] = await page
        .locator('html')
        .getAttribute('data-theme');
      await scene.cleanup?.(page);
    }
  } finally {
    await context.close();
  }
  return themes;
}

describe('a Gallery screen keeps its own theme', () => {
  it('shows a screen the same alone and after a light one', async () => {
    const alone = await capture([{ name: 'home' }]);
    const after = await capture([lightScene, { name: 'home' }]);
    expect(alone.home).toBe('dark');
    expect(after).toEqual({ [lightScene.name]: 'light', home: alone.home });
  });

  it('refuses the photograph when an earlier screen theme does leak', async () => {
    // What the capture did before: only reduced motion was set again.
    const reset = (page: Page) =>
      page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(
      capture([lightScene, { name: 'home' }], { reset }),
    ).rejects.toThrow(/home must be photographed in its own theme/);
  }, 20_000);

  it('names the capture theme of each hub and engine scene', () => {
    const screens = [...hubSetupScreens(), ...engineCheckScreens()];
    expect(screens.length).toBeGreaterThan(0);
    for (const screen of screens) {
      const opposite = screen.captureTheme === 'light' ? 'dark' : 'light';
      expect(galleryScreenTheme(screen.name, opposite), screen.name).toBe(
        screen.captureTheme,
      );
    }
  });

  it('reads the theme a name states, and only as a whole word', () => {
    expect(galleryScreenTheme('room-empty-light-mobile', 'dark')).toBe('light');
    expect(galleryScreenTheme('child-chat-dark-1440', 'light')).toBe('dark');
    expect(galleryScreenTheme('home', 'dark')).toBe('dark');
    expect(galleryScreenTheme('highlight-lightbox', 'dark')).toBe('dark');
  });

  it('is what the capture runs: reset before each scene, check before each photo', () => {
    const spec = readFileSync('tests/screenshots.spec.ts', 'utf8');
    const loop = spec.slice(spec.indexOf('capture: async (photo) => {'));
    const at = (text: string) => {
      expect(loop, text).toContain(text);
      return loop.indexOf(text);
    };
    expect(at('await resetScreenMedia(page, {')).toBeLessThan(
      at('await screen.beforeGoto(page);'),
    );
    expect(
      at('await assertScreenTheme(page, screen.name, defaultTheme);'),
    ).toBeLessThan(at('await photo();'));
  });
});

it('requires a matching, decodable asset for a masked Gallery mark', async () => {
  const page = await browser.newPage();
  const origin = 'https://gallery.invalid';
  try {
    await page.route(`${origin}/`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<span class="brand-icon" data-brand-key="gemini"><span class="brand-icon__mask"></span></span>',
      }),
    );
    await page.route(`${origin}/provider-icons/gemini.svg`, (route) =>
      route.fulfill({ path: 'src-ui/public/provider-icons/gemini.svg' }),
    );
    await page.route(`${origin}/provider-icons/broken.svg`, (route) =>
      route.fulfill({ contentType: 'image/svg+xml', body: 'invalid' }),
    );
    await page.goto(origin);
    await expect(assertGalleryBrandMarks(page)).rejects.toThrow(/brand mask/);
    await page.addStyleTag({
      content:
        '.brand-icon__mask { mask-image: url(/provider-icons/gemini.svg) }',
    });
    await assertGalleryBrandMarks(page);
    await page.locator('.brand-icon').evaluate((mark) => {
      mark.setAttribute('data-brand-key', 'broken');
    });
    await expect(assertGalleryBrandMarks(page)).rejects.toThrow(/brand mask/);
    await page.addStyleTag({
      content:
        '.brand-icon__mask { mask-image: url(/provider-icons/broken.svg) }',
    });
    await expect(assertGalleryBrandMarks(page)).rejects.toThrow(/decode/i);
  } finally {
    await page.close();
  }
});
