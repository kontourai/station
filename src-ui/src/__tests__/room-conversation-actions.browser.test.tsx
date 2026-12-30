import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The production RoomConversation on a touch phone (390px, coarse pointer, no
// hover): every message with actions must reach them without a long press,
// by touch, keyboard and assistive tech (#4810 gallery delta).
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
const authors = ['Ana Ruiz', 'Ben Ode', 'Scout'];
const rows = Array.from({length: 6}, (_, index) => ({
  id: 'm' + index,
  kind: 'message',
  author: {id: 'a' + (index % 3), label: authors[index % 3], agent: index % 3 === 2},
  at: new Date(Date.UTC(2026, 10, 3, 9, index * 10)).toISOString(),
  text: 'Message ' + index,
  // The last message's only action is disabled, as during a pending send.
  actions: <button type="button" className="button" disabled={index === 5} aria-label={'Reply to ' + authors[index % 3]}>Reply</button>,
}));
createRoot(document.getElementById('root')).render(
  <div style={{height: 700, display: 'flex', flexDirection: 'column'}}>
    <RoomConversation label="Conversation" regionLabel="Messages in #general" rows={rows} />
  </div>);
`;

const TOUCH_PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
};

test('on a touch phone each message has a visible, named, 44px More actions button that opens its actions (#4810 gallery delta 1)', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    TOUCH_PHONE,
  );
  try {
    await page.getByRole('list', { name: 'Conversation' }).waitFor();
    // A phone layout viewport, not the 980px desktop fallback.
    expect(await page.evaluate(() => window.innerWidth)).toBe(390);
    // Each message's actions are reachable without a long press.
    const more = page.getByRole('button', { name: /^More actions for / });
    expect(await more.count()).toBe(6);
    // One author's messages are told apart by their time.
    const first = page
      .getByRole('button', { name: /^More actions for Ana Ruiz's message at / })
      .first();
    const names = await more.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('aria-label')),
    );
    expect(new Set(names).size).toBe(6);
    expect(await first.getAttribute('aria-expanded')).toBe('false');
    const size = await first.boundingBox();
    // The gallery hit-target audit's own floor (sub-pixel layout rounds).
    expect(size!.width).toBeGreaterThanOrEqual(43.5);
    expect(size!.height).toBeGreaterThanOrEqual(43.5);
    // Closed actions are not in the accessibility tree.
    expect(await page.getByRole('button', { name: /^Reply to / }).count()).toBe(
      0,
    );

    // Keyboard: from the scroll region, Tab reaches the first More button.
    await page.locator('.room-conversation__scroller').focus();
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-label'),
      ),
    ).toBe(await first.getAttribute('aria-label'));

    // Opening moves focus into the actions; the controls relation resolves.
    await page.keyboard.press('Enter');
    expect(await first.getAttribute('aria-expanded')).toBe('true');
    const controls = await first.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    const reply = page.getByRole('button', { name: 'Reply to Ana Ruiz' });
    await expect.poll(() => reply.count()).toBe(1);
    expect(
      await page.evaluate(
        (id) => document.getElementById(id!)?.contains(document.activeElement),
        controls,
      ),
    ).toBe(true);
    const replyBox = await reply.boundingBox();
    expect(replyBox!.height).toBeGreaterThanOrEqual(43.5);

    // Escape closes and returns focus to the button.
    await page.keyboard.press('Escape');
    expect(await first.getAttribute('aria-expanded')).toBe('false');
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-label'),
      ),
    ).toBe(await first.getAttribute('aria-label'));

    // Touch: tap opens; a tap outside closes and returns focus to the button.
    await first.tap();
    await expect.poll(() => reply.count()).toBe(1);
    await page.getByText('Message 3').tap();
    expect(await first.getAttribute('aria-expanded')).toBe('false');
    expect(await reply.count()).toBe(0);
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-label'),
      ),
    ).toBe(await first.getAttribute('aria-label'));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('the focusable scroll area is a named region around the message list (#4810 gallery delta 2)', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    TOUCH_PHONE,
  );
  try {
    await page.getByRole('list', { name: 'Conversation' }).waitFor();
    // A phone layout viewport, not the 980px desktop fallback.
    expect(await page.evaluate(() => window.innerWidth)).toBe(390);
    const region = page.getByRole('region', { name: 'Messages in #general' });
    expect(await region.count()).toBe(1);
    // The scroll region keeps the list inside it.
    expect(
      await region.getByRole('list', { name: 'Conversation' }).count(),
    ).toBe(1);

    expect(
      await page
        .locator('.room-conversation__scroller')
        .evaluate((element) => element.tabIndex),
    ).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Escape closes More actions from its trigger, and focus stays on the trigger when no action is enabled (#4810 gallery delta 2, finding 2)', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    TOUCH_PHONE,
  );
  const active = () =>
    page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  try {
    await page.getByRole('list', { name: 'Conversation' }).waitFor();
    expect(await page.evaluate(() => window.innerWidth)).toBe(390);
    const more = page.getByRole('button', { name: /^More actions for / });
    const first = more.first();
    const name = await first.getAttribute('aria-label');

    // Open, step back from the first action to the trigger, then Escape.
    await page.locator('.room-conversation__scroller').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    expect(await first.getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('Shift+Tab');
    expect(await active()).toBe(name);
    await page.keyboard.press('Escape');
    expect(await first.getAttribute('aria-expanded')).toBe('false');
    expect(await active()).toBe(name);

    // The only action is disabled: focus has nowhere to go inside, so it
    // stays on the trigger, and Escape from there still closes.
    const last = more.nth(5);
    const lastName = await last.getAttribute('aria-label');
    await last.focus();
    await page.keyboard.press('Enter');
    expect(await last.getAttribute('aria-expanded')).toBe('true');
    expect(await active()).toBe(lastName);
    await page.keyboard.press('Escape');
    expect(await last.getAttribute('aria-expanded')).toBe('false');
    expect(await active()).toBe(lastName);

    // A long press on that message opens it too; with nothing enabled to
    // focus, focus goes to its More button, where Escape closes it.
    await page.locator('.room-conversation__scroller').focus();
    expect(await active()).toBe('Messages in #general');
    const box = (await page.getByText('Message 5').boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + 4, y: box.y + box.height / 2 }],
    });
    await expect.poll(() => last.getAttribute('aria-expanded')).toBe('true');
    expect(await active()).toBe(lastName);
    await page.keyboard.press('Escape');
    expect(await last.getAttribute('aria-expanded')).toBe('false');
    expect(await active()).toBe(lastName);
    // CDP's synthetic release is a tap whatever its length, unlike a real
    // long press, so the finger lifts only after the assertions.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('room clocks, titles and action names follow changes to browser locale and time zone', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
import {createRoot} from 'react-dom/client';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
const rows = [30, 31].map(minute => ({
  id: String(minute), kind: 'message', text: 'Hello',
  author: {id: 'ana', label: 'Ana', agent: false},
  at: new Date(Date.UTC(2026, 10, 3, 9, minute)).toISOString(),
  actions: <button>Reply</button>,
}));
createRoot(document.getElementById('root')).render(
  <RoomConversation label="Conversation" rows={rows} />);
`,
    [],
    TOUCH_PHONE,
  );
  try {
    const session = await page.context().newCDPSession(page);
    const more = page.getByRole('button', { name: /^More actions/ }).last();
    for (const [locale, timezoneId, clock, gutter] of [
      ['en_US', 'America/Denver', '2:30 AM', '2:31'],
      ['en_US', 'Asia/Tokyo', '6:30 PM', '6:31'],
      ['de_DE', 'Asia/Tokyo', '18:30', '18:31'],
    ] as const) {
      await session.send('Emulation.setLocaleOverride', { locale });
      await session.send('Emulation.setTimezoneOverride', { timezoneId });
      // Opening actions rerenders the same rows and reveals the stacked time.
      await more.tap();
      const stacked = page.locator('.room-row__gutter-time');
      await stacked.waitFor();
      expect(await page.locator('.room-row__time').textContent()).toBe(clock);
      expect(await stacked.textContent()).toBe(gutter);
      // Use the browser's own locale data. Node's ICU may space the same
      // date differently even when the browser rendered it correctly.
      const expected = await page.evaluate(() => {
        const at = new Date('2026-11-03T09:31:00Z');
        const time = { hour: 'numeric', minute: '2-digit' } as const;
        return {
          instant: at.toISOString(),
          short: at.toLocaleTimeString([], time),
          full: at.toLocaleString([], {
            ...time,
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          }),
        };
      });
      expect(await stacked.getAttribute('datetime')).toBe(expected.instant);
      expect(await stacked.getAttribute('title')).toBe(expected.full);
      expect(await more.getAttribute('aria-label')).toBe(
        `More actions for Ana's message at ${expected.short}`,
      );
      await page.keyboard.press('Escape');
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
