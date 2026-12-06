import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * A menu that mounts open inside its dialog, in the same commit, stays open and
 * focused, and Escape then closes the menu first and the dialog second.
 *
 * jsdom sends a key straight to the menu item, so it cannot see what a browser
 * does while the dialog is entered: the SDK trap hides everything outside the
 * dialog (`inert`), the menu's portal root sits outside it, and a browser takes
 * focus out of an inert subtree, which closed the menu before any key. The
 * production trap, the production shell surface and the production menu hook run
 * in Chromium, and each close callback is counted.
 */
const fixture = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {createPortal} from 'react-dom';
  import {useDialogFocusTrap} from './packages/sdk/src/components/useDialogFocusTrap';
  import {ResponsiveDialogSurface} from './src-ui/src/components/ResponsiveDialogSurface';
  import {useMenuFocus} from './src-ui/src/hooks/useMenuFocus';

  const counts = { menu: 0, dialog: 0 };
  window.counts = counts;
  const kind = new URLSearchParams(location.search).get('parent');

  function Menu({onClose}) {
    const ref = useRef(null);
    useMenuFocus(true, () => { counts.menu += 1; onClose(); }, ref);
    return createPortal(
      <div ref={ref} tabIndex={-1} role="menu" aria-label="Row menu">
        <button type="button" role="menuitem">Rename</button>
      </div>,
      document.body,
    );
  }

  function SdkParent() {
    const ref = useDialogFocusTrap({ active: true, onEscape: () => { counts.dialog += 1; } });
    const [menu, setMenu] = useState(true);
    return (
      <div ref={ref} role="dialog" aria-label="Parent" aria-modal="true">
        <button type="button">Parent action</button>
        {menu ? <Menu onClose={() => setMenu(false)} /> : null}
      </div>
    );
  }

  function ShellParent() {
    const [menu, setMenu] = useState(true);
    return (
      <ResponsiveDialogSurface layer="dialog" ariaLabel="Parent" onClose={() => { counts.dialog += 1; }}>
        <button type="button">Parent action</button>
        {menu ? <Menu onClose={() => setMenu(false)} /> : null}
      </ResponsiveDialogSurface>
    );
  }

  createRoot(document.getElementById('root')).render(
    <>
      <button type="button" id="behind">Behind the dialog</button>
      {kind === 'sdk' ? <SdkParent /> : <ShellParent />}
    </>,
  );
`;

type Counts = { menu: number; dialog: number };
const counts = (page: import('@playwright/test').Page) =>
  page.evaluate(() => ({
    ...(window as unknown as { counts: Counts }).counts,
  }));

for (const parent of ['shell', 'sdk'] as const) {
  test(`${parent} dialog: a menu that mounts open with it stays open and focused, the first Escape closes it once, the second closes the dialog`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture);
    page.setDefaultTimeout(8000);
    try {
      await page.goto(`http://station.test/?parent=${parent}`);
      const menu = page.getByRole('menu', { name: 'Row menu' });
      await menu.waitFor();
      // Let focus settle: the trap's entry focus runs on a timer, and a browser
      // moves focus out of an inert subtree on its own schedule.
      await page.waitForTimeout(800);

      expect(await menu.count(), 'the menu is still open').toBe(1);
      expect(
        await page.evaluate(() =>
          Boolean(document.activeElement?.closest('[role="menu"]')),
        ),
        'focus is in the menu',
      ).toBe(true);
      expect(await counts(page)).toEqual({ menu: 0, dialog: 0 });

      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      expect(await menu.count(), 'the first Escape closed the menu').toBe(0);
      // Exactly one close for the menu (focus leaving with it does not ask
      // again), and the dialog stays.
      expect(await counts(page)).toEqual({ menu: 1, dialog: 0 });

      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      expect(await counts(page)).toEqual({ menu: 1, dialog: 1 });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}
