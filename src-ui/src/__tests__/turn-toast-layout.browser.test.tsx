import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The production toast overlay with a real agent-turn toast raised through
// the store, the way `turnAttentionNotifications` raises it.
const fixture = `
import React, {useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {ToastProvider, toastStore} from './src-ui/src/contexts/ToastContext';
import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
function Raise() {
  useEffect(() => {
    const id = toastStore.showTurnActivity({
      sessionId: 'chat-background',
      message: 'Connection qualification (Station) finished',
      conversationTitle: 'Queued message',
      detail: 'Renamed loginUser to signIn across the module and its tests.',
      failed: false,
      onNavigate: () => {},
    });
    // Held open, as a reader holding it would: measuring both themes at two
    // widths outlasts its five seconds on a loaded runner.
    toastStore.pause(id, 'focus', true);
  }, []);
  return null;
}
createRoot(document.getElementById('root')).render(
  <NavigationProvider><ToastProvider><Raise/><NotificationContainer/></ToastProvider></NavigationProvider>);
`;

// #4396: at 412px the card was 392x176 at the top of the screen.
test('a finished chat is one short notice at every width, over the top bar on a phone', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const measure = async (width: number) => {
      await page.setViewportSize({ width, height: 915 });
      const card = page.getByTestId('toast-card');
      await card.waitFor();
      return card.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const visible = (selector: string) => {
          const node = element.querySelector(selector);
          return Boolean(node && node.getClientRects().length > 0);
        };
        const open = [...element.querySelectorAll('button')].find(
          (button) => button.textContent === 'Open',
        );
        const dismiss = element.querySelector('.toast-card__dismiss');
        const message = element.querySelector('.toast-card__text');
        if (!message) throw new Error('Missing turn outcome');
        return {
          top: box.top,
          width: box.width,
          height: box.height,
          eyebrow: visible('.toast-card__eyebrow'),
          message: visible('.toast-card__message'),
          outcomeFits:
            message.scrollWidth <= message.clientWidth &&
            message.scrollHeight <= message.clientHeight,
          title: visible('.toast-card__conversation'),
          openHeight: open?.getBoundingClientRect().height ?? 0,
          dismissWidth: dismiss?.getBoundingClientRect().width ?? 0,
        };
      });
    };

    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      const narrow = await measure(390);
      expect(narrow.outcomeFits, theme).toBe(true);
      expect(narrow.height, theme).toBeLessThanOrEqual(72);
      const phone = await measure(412);
      expect(phone.height, theme).toBeLessThanOrEqual(72);
      expect(phone.message && phone.title, theme).toBe(true);
      expect(phone.eyebrow, theme).toBe(false);
      // Its controls keep the 44px touch floor.
      expect(phone.openHeight, theme).toBeGreaterThanOrEqual(44);
      expect(phone.dismissWidth, theme).toBeGreaterThanOrEqual(44);

      const desktop = await measure(1280);
      expect(desktop.message && desktop.title, theme).toBe(true);
      expect(desktop.eyebrow, theme).toBe(false);
      // Two lines for the outcome at most, one for the chat, as on a phone:
      // how wide the words are depends on the system's font.
      expect(desktop.height, theme).toBeLessThanOrEqual(72);
      // Under the desktop's top bar, on the phone's.
      expect(desktop.top, theme).toBeGreaterThanOrEqual(46);
      expect(phone.top, theme).toBeLessThan(10);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
