import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * "The bottom panel opens here", said once after the closed bar was hidden. It
 * hung under the button and lay over half of the page's own buttons. The real
 * notice with the real styles, in the toolbar's own markup.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {announcePanelBarHidden} from './src-ui/src/components/header/PanelBarNotice';
  import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
  import {usePanelNotice} from './src-ui/src/regions/panel-marks';
  const Regions = () => (
    <fieldset className="app-toolbar__regions">
      <legend>Regions</legend>
      <button type="button" className="app-toolbar__region-btn" aria-label="Bottom region" />
      <button type="button" className="app-toolbar__region-btn" aria-label="Right region" />
      {usePanelNotice()}
    </fieldset>
  );
  window.show = (station) => {
    createRoot(document.getElementById('root')).render(
      <KeyboardShortcutsProvider>
        <header className="app-toolbar">
          <div className="app-toolbar__spacer" />
          <button type="button" style={{inlineSize: 270, flex: 'none'}}>Search</button>
          <div className="app-toolbar__actions">
            <button type="button" className="app-toolbar__icon-btn app-toolbar__conn">{station}</button>
            <button type="button" className="app-toolbar__icon-btn" aria-label="Notifications" onClick={() => { window.bell = (window.bell ?? 0) + 1; }}>N</button>
          </div>
          <Regions />
        </header>
        <main style={{position: 'absolute', insetBlockStart: 48}}>Page</main>
      </KeyboardShortcutsProvider>,
    );
  };
  window.announce = announcePanelBarHidden;
`;

type Fixture = { show: (station: string) => void; announce: () => void };

test('the note about the hidden bar stands beside its button, over whole controls only, and goes by itself', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.setViewportSize({ width: 1000, height: 600 });
    await page.addStyleTag({
      content: [
        'src-ui/src/index.css',
        'src-ui/src/components/control-surfaces.css',
        'src-ui/src/components/state/AttachedNotice.css',
      ]
        .map((path) => resolveCssImports(resolve(path)))
        .join('\n'),
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // A short name leaves the note less room than it needs, a long one more.
    for (const station of ['Studio', 'The big computer upstairs']) {
      await page.evaluate(
        (name) => (window as unknown as Fixture).show(name),
        station,
      );
      const strip = page.locator('.attached-notice__strip[data-tone]');
      await page.getByText('Page', { exact: true }).waitFor();
      await page.evaluate(() => (window as unknown as Fixture).announce());
      await page.getByText('The bottom panel opens here').waitFor();
      const seen = await strip.evaluate((element) => {
        const box = (target: Element) => {
          const { left, right, top, bottom } = target.getBoundingClientRect();
          return { left, right, top, bottom };
        };
        const note = box(element);
        return {
          note,
          clipped: element.scrollWidth > element.clientWidth,
          toolbar: box(document.querySelector('.app-toolbar')!),
          button: box(document.querySelector('[aria-label="Bottom region"]')!),
          half: [...document.querySelectorAll('.app-toolbar button')]
            .filter((control) => {
              const { left, right } = box(control);
              const free = right <= note.left + 1 || left >= note.right - 1;
              const whole = left >= note.left - 1 && right <= note.right + 1;
              return !free && !whole;
            })
            .map((control) => control.textContent),
        };
      });
      expect(seen.half, station).toEqual([]);
      expect(seen.clipped, station).toBe(false);
      // Right beside its button, and in the toolbar's row: the page is free.
      const gap = seen.button.left - seen.note.right;
      expect(gap, station).toBeGreaterThanOrEqual(0);
      expect(gap, station).toBeLessThanOrEqual(8);
      expect(seen.note.top, station).toBeGreaterThanOrEqual(seen.toolbar.top);
      expect(seen.note.bottom, station).toBeLessThanOrEqual(
        seen.toolbar.bottom,
      );
      // The bell lies under it. A press on the note only takes the note away;
      // the next one rings.
      const bell = (await page
        .getByRole('button', { name: 'Notifications' })
        .boundingBox())!;
      expect(bell.x, station).toBeGreaterThan(seen.note.left);
      const press = () =>
        page.mouse.click(bell.x + bell.width / 2, bell.y + bell.height / 2);
      const rung = () =>
        page.evaluate(() => (window as unknown as { bell?: number }).bell ?? 0);
      const before = await rung();
      await press();
      await strip.waitFor({ state: 'detached', timeout: 1000 });
      expect(await rung(), station).toBe(before);
      await press();
      expect(await rung(), station).toBe(before + 1);
      await page.evaluate(() => {
        document
          .getElementById('root')!
          .replaceWith(
            Object.assign(document.createElement('div'), { id: 'root' }),
          );
      });
    }
    // Untouched, it is gone after four seconds.
    await page.evaluate(() => (window as unknown as Fixture).show('Studio'));
    await page.getByText('Page', { exact: true }).waitFor();
    await page.evaluate(() => (window as unknown as Fixture).announce());
    const words = page.getByText('The bottom panel opens here');
    await words.waitFor();
    await words.waitFor({ state: 'detached', timeout: 5000 });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);
