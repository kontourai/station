import type { Page } from '@playwright/test';

/**
 * Presses ⌘ and the key on macOS, Ctrl and the key elsewhere, the rule of the
 * app's KeyboardShortcutsContext. Dispatched on `window`, because Chromium
 * keeps a really pressed ⌘K for itself on macOS.
 */
export async function dispatchPrimaryShortcut(page: Page, key: string) {
  await page.evaluate((pressed) => {
    const mac = navigator.platform.toUpperCase().includes('MAC');
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: pressed,
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, key);
}
