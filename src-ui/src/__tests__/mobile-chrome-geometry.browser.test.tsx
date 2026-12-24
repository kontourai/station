import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Phone chrome geometry from the Duo audit, measured in Chromium against the
 * real cascade (`index.css` plus each owner's own stylesheet) — layout that
 * jsdom cannot see.
 *
 * - The notifications sheet ends at the VISIBLE viewport's bottom edge. The
 *   browser's `visualViewport` is shortened the way iOS Safari's floating
 *   toolbar shortens it, and the document inset is published by the real
 *   `installVisualViewportInset` from the real shared store.
 * - The real `ComposerChoice` chips, captions shown as in a chat's composer,
 *   fit "Muse Code" and "Model" in that composer's 372px row on a 390px
 *   phone instead of cutting them to "Muse Co…" and "Model & eff…".
 * - A Station chip on a phone is the dot and the chevron at the 44px floor:
 *   the name stays out of the row (it is in the accessible name), so no
 *   Station name can widen the header. Only a state a phone says in words
 *   ("Can't connect", "Busy") shows its word.
 * - The app toolbar stays at the top of the visible area when it starts
 *   below the layout viewport's top, as when iOS scrolls the page to the
 *   field the software keyboard types into (`visualViewport.offsetTop`).
 *   Over a scene it is then solid, and a page that is a chat follows it.
 */
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {installVisualViewportInset} from './src-ui/src/hooks/useMobileVisualViewport';
import {ComposerChoice} from './src-ui/src/components/ComposerChoice';
import {ResponsiveDialogSurface} from './src-ui/src/components/ResponsiveDialogSurface';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import './src-ui/src/components/notifications/NotificationHistory.css';
import './src-ui/src/components/chat/chat.css';
import './src-ui/src/components/control-surfaces.css';

const viewport = new EventTarget();
window.__toolbar = 0;
Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - window.__toolbar });
window.__offsetTop = 0;
Object.defineProperty(viewport, 'offsetTop', { get: () => window.__offsetTop });
Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
window.__setToolbar = (px) => { window.__toolbar = px; viewport.dispatchEvent(new Event('resize')); };
window.__setOffsetTop = (px) => { window.__offsetTop = px; viewport.dispatchEvent(new Event('scroll')); };
installVisualViewportInset(window);

const icon = <span className="composer-choice__icon"><svg width="24" height="24"/></span>;
createRoot(document.getElementById('root')).render(<>
  <div className="app" style={{height: 844}}>
    <div className="app__main" style={{height: 844}}>
      <header className="app-toolbar" data-testid="app-toolbar">Station</header>
    </div>
  </div>
  <DialogHistoryHostBoundary>
    <ResponsiveDialogSurface onClose={()=>{}} ariaLabel="Notifications" layer="dialog" overlayClassName="notification-history-overlay responsive-sheet" panelClassName="notification-history notification-history--sheet">
      <div style={{height: 120}}>All caught up</div>
    </ResponsiveDialogSurface>
  </DialogHistoryHostBoundary>
  <div className="composer-choices" style={{width: 372}} data-testid="chips">
    <ComposerChoice aria-label="Agent" caption="Agent" icon={icon} value="Muse Code"/>
    <ComposerChoice aria-label="Agent & model" caption="Muse Code" value="Model" valueClassName="chat-input__model-name"/>
    <ComposerChoice aria-label="Approval" caption="Approval" value="Default"/>
  </div>
  <div className="app-toolbar__actions">
    <button type="button" data-testid="conn-ok" className="app-toolbar__icon-btn app-toolbar__conn app-toolbar__conn--connected app-toolbar__conn--compact">
      <span className="conn-dot"/><span className="app-toolbar__conn-label">Kontour</span>
    </button>
    <button type="button" data-testid="conn-alert" className="app-toolbar__icon-btn app-toolbar__conn app-toolbar__conn--error">
      <span className="conn-dot"/><span className="app-toolbar__conn-label">Kontour</span><span className="app-toolbar__conn-state">Needs access</span>
    </button>
    <button type="button" data-testid="conn-said" className="app-toolbar__icon-btn app-toolbar__conn app-toolbar__conn--error">
      <span className="conn-dot"/><span className="app-toolbar__conn-label">Kontour</span><span className="app-toolbar__conn-state app-toolbar__conn-state--said">Can't connect</span>
    </button>
  </div>
</>);
`;

test('phone chrome stands clear of the browser toolbar and keeps its names', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await page
      .getByRole('dialog', { name: 'Notifications' })
      .waitFor({ timeout: 10_000 })
      .catch(() => {
        throw new Error(`fixture did not mount: ${errors.join('; ')}`);
      });
    const sheet = page.getByRole('dialog', { name: 'Notifications' });
    await sheet.evaluate(async (element) => {
      await Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      );
    });
    const sheetBottom = () =>
      sheet.evaluate((element) => element.getBoundingClientRect().bottom);

    // iOS Safari's floating toolbar: the visual viewport ends 80px early.
    const TOOLBAR = 80;
    await page.evaluate((px) => window.__setToolbar(px), TOOLBAR);
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue(
            '--visual-viewport-bottom-inset',
          ),
        ),
      )
      .toBe(`${TOOLBAR}px`);
    await expect.poll(sheetBottom).toBe(844 - TOOLBAR);

    // No toolbar: the sheet docks to the bottom edge itself.
    await page.evaluate(() => window.__setToolbar(0));
    await expect.poll(sheetBottom).toBe(844);

    const values = await page.getByTestId('chips').evaluate((row) =>
      [...row.querySelectorAll('.composer-choice__value')].map((value) => ({
        text: value.textContent,
        clipped: value.scrollWidth > value.clientWidth,
      })),
    );
    expect(values).toEqual([
      { text: 'Muse Code', clipped: false },
      { text: 'Model', clipped: false },
      { text: 'Default', clipped: false },
    ]);

    // The chip is the dot and the chevron: the Station's name is not drawn on a
    // phone, whatever its length, and the chip keeps the 44px touch floor.
    const label = await page.getByTestId('conn-ok').evaluate((button) => {
      const name = button.querySelector('.app-toolbar__conn-label');
      const box = button.getBoundingClientRect();
      return {
        nameDrawn: Boolean(name && name.getClientRects().length > 0),
        height: box.height,
        atLeastFloor: box.width >= 44,
      };
    });
    expect(label).toEqual({ nameDrawn: false, height: 44, atLeastFloor: true });
    // A state a phone does not say stays the 44px dot: its remedy is in the
    // accessible name and the chooser. One it says shows the whole word.
    const chip = (testId: string) =>
      page.getByTestId(testId).evaluate((button) => {
        const drawn = (selector: string) => {
          const part = button.querySelector(selector);
          return Boolean(part && part.getClientRects().length > 0);
        };
        const state = button.querySelector('.app-toolbar__conn-state');
        return {
          atFloor: button.getBoundingClientRect().width === 44,
          nameDrawn: drawn('.app-toolbar__conn-label'),
          stateDrawn: drawn('.app-toolbar__conn-state'),
          cut: Boolean(state && state.scrollWidth > state.clientWidth),
        };
      });
    expect(await chip('conn-alert')).toEqual({
      atFloor: true,
      nameDrawn: false,
      stateDrawn: false,
      cut: false,
    });
    expect(await chip('conn-said')).toEqual({
      atFloor: false,
      nameDrawn: false,
      stateDrawn: true,
      cut: false,
    });

    // iOS with the keyboard open: the visible area starts 396px down the
    // layout viewport, which the sticky toolbar is placed against. The
    // toolbar moves with it rather than staying above the screen.
    const toolbarTop = () =>
      page
        .getByTestId('app-toolbar')
        .evaluate((element) => element.getBoundingClientRect().top);
    expect(await toolbarTop()).toBe(0);
    await page.evaluate(() => window.__setOffsetTop(396));
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue(
            '--visual-viewport-top',
          ),
        ),
      )
      .toBe('396px');
    await expect.poll(toolbarTop).toBe(396);
    await page.evaluate(() => window.__setOffsetTop(0));
    await expect.poll(toolbarTop).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/** The shell's own chain above a chat page, over the default scene. */
const chatPageFixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {installVisualViewportInset} from './src-ui/src/hooks/useMobileVisualViewport';
import {setActiveCustomAppearance} from './src-ui/src/lib/custom-appearance/controller';
import './src-ui/src/components/chat/chat.css';
import './src-ui/src/app-shell/route-transition.css';

const viewport = new EventTarget();
Object.assign(viewport, {height: 844, offsetTop: 0, scale: 1});
Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
window.__moveViewport = (next) => { Object.assign(viewport, next); viewport.dispatchEvent(new Event('scroll')); };
installVisualViewportInset(window);
setActiveCustomAppearance({version: 1, name: 'Scene', palette: {}, css: '', visual: {landscape: 0.65}});

const chat = <section id="chat-workspace-pane" className="chat-dock chat-workspace-pane chat-workspace-pane--fullscreen" data-testid="chat">
  <header style={{height: 52}}>Checkout flow</header>
</section>;
function Shell() {
  const [singlePane, setSinglePane] = React.useState(false);
  window.__setSinglePane = setSinglePane;
  return <div className="app" style={{height: 844}}>
    <div className="app__main" style={{height: 844}}>
      <header className="app-toolbar" data-testid="app-toolbar">Station</header>
      <main className="main-content">
        <div className="content-view">
          <div className="route-transition route-transition--fill">
            {singlePane ? <div data-workspace-pane-route="" style={{height: '100%'}}>{chat}</div> : chat}
          </div>
        </div>
      </main>
    </div>
  </div>;
}
createRoot(document.getElementById('root')).render(<Shell/>);
`;

test('a chat page and a solid toolbar follow the area the iOS keyboard leaves visible', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    chatPageFixture,
    [],
    { reducedMotion: 'reduce' },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const chat = page.getByTestId('chat');
    await chat.waitFor({ timeout: 10_000 }).catch(() => {
      throw new Error(`fixture did not mount: ${errors.join('; ')}`);
    });
    const read = () =>
      page.evaluate(() => {
        const box = (id: string) =>
          document
            .querySelector(`[data-testid="${id}"]`)!
            .getBoundingClientRect();
        const bar = box('app-toolbar');
        const pane = box('chat');
        const color = getComputedStyle(
          document.querySelector('[data-testid="app-toolbar"]')!,
        ).backgroundColor;
        return {
          barTop: bar.top,
          chatBelowBar: pane.top - bar.bottom,
          chatBottom: pane.bottom,
          barIsSolid: !/rgba\(.*, 0(\.\d+)?\)|transparent/.test(color),
        };
      });
    const atRest = {
      barTop: 0,
      chatBelowBar: 0,
      chatBottom: 844,
      barIsSolid: false,
    };
    await expect.poll(read).toEqual(atRest);

    // The keyboard: the visible area is the lower 514px. The chat's header
    // stays under the bar and its message box stays at the bottom edge.
    await page.evaluate(() =>
      window.__moveViewport({ height: 514, offsetTop: 330 }),
    );
    await expect
      .poll(read)
      .toEqual({ ...atRest, barTop: 330, barIsSolid: true });

    // Pinched in and panned to the end: the bar is solid, the page stays.
    await page.evaluate(() =>
      window.__moveViewport({ height: 422, offsetTop: 422, scale: 2 }),
    );
    await expect.poll(read).toEqual({
      ...atRest,
      barTop: 422,
      chatBelowBar: -422,
      barIsSolid: true,
    });

    // The single-pane page scrolls a chat taller than the screen: it stays.
    await page.evaluate(() => {
      window.__setSinglePane(true);
      window.__moveViewport({ height: 514, offsetTop: 330, scale: 1 });
    });
    await expect.poll(read).toEqual({
      ...atRest,
      barTop: 330,
      chatBelowBar: -330,
      barIsSolid: true,
    });

    await page.evaluate(() => {
      window.__setSinglePane(false);
      window.__moveViewport({ height: 844, offsetTop: 0 });
    });
    await expect.poll(read).toEqual(atRest);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

declare global {
  interface Window {
    __setToolbar(px: number): void;
    __setOffsetTop(px: number): void;
    __moveViewport(next: {
      height: number;
      offsetTop: number;
      scale?: number;
    }): void;
    __setSinglePane(on: boolean): void;
  }
}
