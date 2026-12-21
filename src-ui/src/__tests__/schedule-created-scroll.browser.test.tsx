import { resolve } from 'node:path';
import { expect as expectBrowser } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * A new automation's row comes into view after the create dialog closes, on a
 * phone, and the opener keeps focus.
 *
 * The opener sits at the top of the scrolling page, as the page's New automation
 * button does, so handing focus back to it scrolls the page up. The row is below
 * the fold (twelve tall rows above it), so only a real scroll
 * can bring it into view. The dialog is the real `Dialog` bottom sheet, which
 * hands focus back to its opener a frame after it closes; that focus can scroll
 * the page back up, so a scroll made while the dialog was still open (or in the
 * frame the focus returns) is undone. The real hook runs against the real
 * dialog in Chromium at 390x844 on a touch page, for each order the Station's
 * answers can arrive in: the row listed before the dialog closes, in the same
 * tick, and after.
 */
const fixture = `
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { Dialog } from './src-ui/src/components/Dialog';
  import { useScrollIntoViewWhenSettled } from './src-ui/src/views/schedule/useScrollIntoViewWhenSettled';

  const base = Array.from({ length: 12 }, (_, i) => 'job-' + i);

  function App() {
    const [names, setNames] = useState(base);
    const [created, setCreated] = useState();
    const [open, setOpen] = useState(false);
    const mode = new URLSearchParams(location.search).get('order');
    useScrollIntoViewWhenSettled(created ? 'row-' + created : undefined);
    const create = () => {
      const add = () => { setNames((all) => [...all, 'made']); setCreated('made'); };
      if (mode === 'before-close') { add(); }
      else if (mode === 'same-tick') { add(); setOpen(false); }
      else { setOpen(false); setTimeout(add, 300); }
    };
    return (
      <div className="app">
        <main className="main-content">
          <div className="content-view">
            <header><button type="button" onClick={() => setOpen(true)}>New automation</button></header>
            <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
              {names.map((name) => (
                <li key={name} id={'row-' + name} style={{ height: 120, flex: '0 0 auto', borderBottom: '1px solid #888' }}>{name}</li>
              ))}
            </ul>
          </div>
        </main>
        <Dialog open={open} title="New automation" closeLabel="Close" onClose={() => setOpen(false)}>
          <button type="button" onClick={create}>Create</button>
        </Dialog>
      </div>
    );
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

for (const order of ['before-close', 'same-tick', 'after-close']) {
  test(`phone: a new row below the fold is in view after the dialog closes (${order}), and the opener has focus`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
    });
    page.setDefaultTimeout(8000);
    try {
      if (order === 'before-close') await page.clock.install();
      const stylesheet = resolveCssImports(resolve('src-ui/src/index.css'));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`http://station.test/?order=${order}`);
      await page.addStyleTag({ content: stylesheet });
      const opener = page.getByRole('button', { name: 'New automation' });
      await opener.tap();
      const dialog = page.getByRole('dialog', { name: 'New automation' });
      await dialog.waitFor();
      // The row to come is below the fold: only a scroll can show it.
      expect(
        await page.evaluate(
          () =>
            document.getElementById('row-job-11')!.getBoundingClientRect()
              .bottom,
        ),
      ).toBeGreaterThan(844);
      await dialog.getByRole('button', { name: 'Create' }).tap();
      const made = page.locator('#row-made');
      if (order === 'before-close') {
        await made.waitFor({ state: 'attached' });
        // Keep the sheet open through the former 300-frame limit.
        await page.clock.runFor(5200);
        await expectBrowser(dialog).toBeVisible();
        expect(
          await page
            .locator('.content-view')
            .evaluate((view) => view.scrollTop),
        ).toBe(0);
        await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
      }
      await dialog.waitFor({ state: 'detached' });
      await made.waitFor();
      // The viewport and returned focus must agree in the same sample.
      await expectBrowser(async () => {
        const settled = await page.evaluate(() => {
          const row = document
            .getElementById('row-made')!
            .getBoundingClientRect();
          const active = document.activeElement;
          return {
            top: row.top,
            bottom: row.bottom,
            innerHeight,
            scrolled: document.querySelector('.content-view')!.scrollTop,
            focused: `${active?.tagName}:${active?.textContent}`,
          };
        });
        expect(settled.top, JSON.stringify(settled)).toBeGreaterThanOrEqual(0);
        // Flush with the bottom edge, give or take a sub-pixel border.
        expect(settled.bottom, JSON.stringify(settled)).toBeLessThanOrEqual(
          settled.innerHeight + 1,
        );
        expect(settled.scrolled).toBeGreaterThan(0);
        expect(settled.focused).toBe('BUTTON:New automation');
      }).toPass({ timeout: 8000 });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}
