import { expect, type Page } from '@playwright/test';

export type GalleryTheme = 'dark' | 'light';

/** The theme a screen shows: the one its name states, or the run's default. */
export function galleryScreenTheme(
  name: string,
  defaultTheme: GalleryTheme,
): GalleryTheme {
  const stated = /-(dark|light)(?=-|$)/.exec(name)?.[1];
  return stated === 'dark' || stated === 'light' ? stated : defaultTheme;
}

/**
 * The media every screen starts from. All screens share one page, and
 * emulation outlives the screen that set it: a scene that ended with
 * `emulateMedia({ colorScheme: null })` left the browser's own light default,
 * not the configured one, so 82 screens took the theme of whatever ran before
 * them. Called before each screen's own setup, which may still choose another.
 */
export async function resetScreenMedia(
  page: Page,
  media: {
    colorScheme: GalleryTheme;
    reducedMotion: 'reduce' | 'no-preference';
  },
): Promise<void> {
  await page.emulateMedia(media);
}

/** Refuses a photograph in another theme than the screen's own. */
export async function assertScreenTheme(
  page: Page,
  name: string,
  defaultTheme: GalleryTheme,
): Promise<void> {
  await expect(
    page.locator('html'),
    `${name} must be photographed in its own theme, not one an earlier screen left`,
  ).toHaveAttribute('data-theme', galleryScreenTheme(name, defaultTheme));
}
