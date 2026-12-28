import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The production RoomConversation in Chromium, inside a fixed-height chat
// column. `window.room` adds rows at either end the way a room's history
// does: new messages after the newest, older history before the oldest.
const fixture = (initial: number) => `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
const at = (index) => new Date(Date.UTC(2026, 10, 3, 9, 0) + index * 7 * 60000).toISOString();
const row = (index) => ({
  id: 'm' + index,
  kind: 'message',
  author: {id: index % 3 ? 'ana' : 'scout', label: index % 3 ? 'Ana Ruiz' : 'Scout', agent: !(index % 3)},
  at: at(index),
  text: 'Message ' + index + (index % 4 ? '' : ' with a longer body that wraps onto a second line in a phone-width column.'),
});
function Harness() {
  const [range, setRange] = useState({first: 1000, last: 1000 + ${initial} - 1});
  window.room = {
    append: (count) => setRange((r) => ({...r, last: r.last + count})),
    prepend: (count) => setRange((r) => ({...r, first: r.first - count})),
  };
  const rows = [];
  for (let index = range.first; index <= range.last; index += 1) rows.push(row(index));
  return <div style={{height: 600, display: 'flex', flexDirection: 'column'}}>
    <RoomConversation label="Conversation" rows={rows} hasOlder onLoadOlder={() => {}} />
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;

const scroller = (page: Page) => page.locator('.room-conversation__scroller');
const distanceFromEnd = (page: Page) =>
  scroller(page).evaluate(
    (element) =>
      element.scrollHeight - element.scrollTop - element.clientHeight,
  );
/** The first row the reader can see and its offset from the top. */
const readerRow = (page: Page) =>
  scroller(page).evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const node = [
      ...element.querySelectorAll<HTMLElement>('[data-chat-message-key]'),
    ].find((candidate) => candidate.getBoundingClientRect().bottom > top + 1);
    return node
      ? {
          id: node.dataset.chatMessageKey,
          offset: Math.round(node.getBoundingClientRect().top - top),
        }
      : null;
  });
/** The rows that carry a New marker, by message id. */
const unreadMarkers = (page: Page) =>
  scroller(page).evaluate((element) =>
    [...element.querySelectorAll('.room-divider--unread')].map(
      (marker) =>
        marker.closest<HTMLElement>('[data-chat-message-key]')?.dataset
          .chatMessageKey,
    ),
  );
const call = (page: Page, method: 'append' | 'prepend', count: number) =>
  page.evaluate(
    ([name, value]) =>
      (
        window as unknown as {
          room: Record<string, (count: number) => void>;
        }
      ).room[name]!(value),
    [method, count] as const,
  );
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

test.each([
  { mode: 'every row rendered', initial: 40 },
  { mode: 'virtualized', initial: 200 },
])(
  'follows the newest message until the reader scrolls up, then holds their place and counts new ones ($mode)',
  async ({ initial }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture(initial),
    );
    try {
      // The room's line height and spacing come from the shell. Browser
      // defaults give fractional rows that scrollTop rounds on a prepend.
      const shell = await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await shell.evaluate((style) => document.head.prepend(style));
      await scroller(page).waitFor();
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);

      // Following: a new message keeps the end in view.
      await call(page, 'append', 2);
      await settle(page);
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);

      // The reader scrolls up with the wheel.
      const box = await scroller(page).boundingBox();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.wheel(0, -900);
      await expect.poll(() => distanceFromEnd(page)).toBeGreaterThan(400);
      await settle(page);
      const before = await readerRow(page);
      expect(before).not.toBeNull();

      // New messages arrive: the reader does not move; the count shows.
      await call(page, 'append', 3);
      await settle(page);
      expect(await readerRow(page)).toEqual(before);
      await page
        .getByRole('button', { name: '3 new messages', exact: true })
        .waitFor();

      // Older history loads above: the reader still does not move.
      await call(page, 'prepend', 30);
      await settle(page);
      await settle(page);
      expect(await readerRow(page)).toEqual(before);

      // Momentum: a scroll long after the last input still moves the
      // reader's place, so the next arrival keeps them where they ended up.
      await page.waitForTimeout(1000);
      await scroller(page).evaluate((element) => {
        element.scrollTop -= 150;
      });
      await settle(page);
      const drifted = await readerRow(page);
      expect(drifted).not.toEqual(before);
      await call(page, 'append', 1);
      await settle(page);
      await settle(page);
      expect(await readerRow(page)).toEqual(drifted);

      // Jump to latest returns to the end and clears the count.
      await page
        .getByRole('button', { name: '4 new messages', exact: true })
        .click();
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      await expect
        .poll(() => page.getByRole('button', { name: /new message/ }).count())
        .toBe(0);
      // Reading to the end retires the old New marker (#4810 review 5).
      await expect.poll(() => unreadMarkers(page)).toEqual([]);

      // A second away-and-back cycle marks only its own first arrival.
      const lastBefore = 1000 + initial - 1 + 2 + 3 + 1;
      await page.mouse.wheel(0, -300);
      await expect.poll(() => distanceFromEnd(page)).toBeGreaterThan(100);
      await settle(page);
      await call(page, 'append', 2);
      await settle(page);
      await page
        .getByRole('button', { name: '2 new messages', exact: true })
        .waitFor();
      await expect
        .poll(() => unreadMarkers(page))
        .toEqual([`m${lastBefore + 1}`]);
      await page
        .getByRole('button', { name: '2 new messages', exact: true })
        .click();
      await expect.poll(() => unreadMarkers(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

const olderFixture = (initial: number) => `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
const row = (index) => ({
  id: 'm' + index,
  kind: 'message',
  author: {id: index % 3 ? 'ana' : 'scout', label: index % 3 ? 'Ana Ruiz' : 'Scout', agent: !(index % 3)},
  at: new Date(Date.UTC(2026, 10, 3, 9, 0) + index * 7 * 60000).toISOString(),
  text: 'Message ' + index,
});
function Harness() {
  const [first, setFirst] = useState(1000);
  const [last, setLast] = useState(1000 + ${initial} - 1);
  const [loading, setLoading] = useState(false);
  window.room = {append: (count) => setLast((value) => value + count)};
  const rows = [];
  for (let index = first; index <= last; index += 1) rows.push(row(index));
  return <div style={{height: 600, display: 'flex', flexDirection: 'column'}}>
    <RoomConversation label="Conversation" rows={rows} hasOlder loadingOlder={loading} onLoadOlder={() => {
      setLoading(true);
      setTimeout(() => { setFirst((value) => value - 50); setLoading(false); }, 100);
    }} />
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
const older = (page: Page) =>
  page.getByRole('button', { name: 'Load earlier messages', exact: true });
const loaded = (page: Page, id: string) =>
  scroller(page).evaluate(
    (element, key) =>
      element.querySelector(`[data-chat-message-key="${key}"]`) !== null,
    id,
  );

// A screen reader moves the focus, or presses, without a key or pointer event
// in the list. That is still a reader who left the newest message.
test.each([
  { mode: 'every row rendered', initial: 40, how: 'focus' },
  { mode: 'virtualized', initial: 200, how: 'focus' },
  { mode: 'every row rendered', initial: 40, how: 'press' },
  { mode: 'virtualized', initial: 200, how: 'press' },
])(
  'loading earlier messages without a key keeps the reader there ($mode, $how)',
  async ({ initial, how }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      olderFixture(initial),
    );
    try {
      await scroller(page).waitFor();
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      if (how === 'focus') {
        await older(page).focus();
        // Longer than the list remembers a key or pointer press.
        await page.waitForTimeout(1000);
        expect(await loaded(page, 'm1000')).toBe(true);
        expect(await distanceFromEnd(page)).toBeGreaterThan(400);
      }
      await older(page).evaluate((button: HTMLElement) => {
        button.scrollIntoView();
        button.click();
      });
      await expect.poll(() => loaded(page, 'm999')).toBe(true);
      await settle(page);
      expect((await readerRow(page))!.id).toMatch(/^m9\d\d$/);
      expect(await distanceFromEnd(page)).toBeGreaterThan(400);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('a short room keeps following the newest message when the focus passes the button', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(olderFixture(3));
  try {
    await scroller(page).waitFor();
    await older(page).focus();
    await call(page, 'append', 30);
    await settle(page);
    await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// #4799: a notification opens the room at one message. The list brings it
// into view and keeps it there while the room keeps changing (live arrivals,
// a reconciling re-read), instead of following the newest message.
const focusFixture = `
import React, {useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
const at = (index) => new Date(Date.UTC(2026, 10, 3, 9, 0) + index * 7 * 60000).toISOString();
const row = (index) => ({
  id: 'm' + index,
  kind: 'message',
  author: {id: index % 3 ? 'ana' : 'scout', label: index % 3 ? 'Ana Ruiz' : 'Scout', agent: !(index % 3)},
  at: at(index),
  text: 'Message ' + index,
});
function Harness() {
  // The newest window first; the room pages back to the message after.
  const [loaded, setLoaded] = useState(false);
  const [first, setFirst] = useState(1010);
  const [last, setLast] = useState(1039);
  const [version, setVersion] = useState(0);
  window.room = {
    append: (count) => setLast((value) => value + count),
    prepend: (count) => setFirst((value) => value - count),
    reread: () => setVersion((value) => value + 1),
    load: () => setLoaded(true),
    // The message arrives, a reconciling re-read briefly drops it, and it
    // returns, all before the next frame.
    // The message loads, and the list's own scroll to the end (made as the
    // rows arrived) is delivered after the list focused the message.
    lateScroll: () => {
      flushSync(() => setFirst(1000));
      document.querySelector('.room-conversation__scroller').dispatchEvent(new Event('scroll'));
    },
    flicker: () => {
      setFirst(1000);
      setTimeout(() => setFirst(1010), 0);
      setTimeout(() => setFirst(1000), 4);
    },
  };
  const rows = [];
  // The room renders its loading state before any history arrives.
  for (let index = first; loaded && index <= last; index += 1)
    rows.push({...row(index), text: row(index).text + (version ? '' : '')});
  return <div style={{height: 600, display: 'flex', flexDirection: 'column'}}>
    <RoomConversation label="Conversation" rows={rows} loading={!loaded} focusId="m1005" />
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;

test('the list scroll that lands after a notification focus does not resume following the newest message', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(focusFixture);
  const inView = () =>
    scroller(page).evaluate((element) => {
      const target = element.querySelector<HTMLElement>(
        '[data-chat-message-key="m1005"]',
      );
      if (!target) return 'missing';
      const box = element.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      return row.bottom > box.top && row.top < box.bottom ? 'in view' : 'out';
    });
  try {
    await scroller(page).waitFor();
    await settle(page);
    await page.evaluate(() =>
      (window as unknown as { room: { load(): void } }).room.load(),
    );
    await settle(page);
    await page.evaluate(() =>
      (window as unknown as { room: { lateScroll(): void } }).room.lateScroll(),
    );
    await settle(page);
    await expect.poll(inView).toBe('in view');
    // The room keeps changing: a live arrival must not pull the list away.
    await call(page, 'append', 2);
    await settle(page);
    await settle(page);
    expect(await inView()).toBe('in view');
    await page
      .getByRole('button', { name: /new message/ })
      .waitFor({ timeout: 2000 });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a message that flickers out of the rows as it loads is still brought into view, and its mark clears', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(focusFixture);
  const inView = () =>
    scroller(page).evaluate((element) => {
      const target = element.querySelector<HTMLElement>(
        '[data-chat-message-key="m1005"]',
      );
      if (!target) return 'missing';
      const box = element.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      return row.bottom > box.top && row.top < box.bottom ? 'in view' : 'out';
    });
  try {
    await scroller(page).waitFor();
    await settle(page);
    await page.evaluate(() =>
      (window as unknown as { room: { load(): void } }).room.load(),
    );
    await settle(page);
    await page.evaluate(() =>
      (window as unknown as { room: { flicker(): void } }).room.flicker(),
    );
    await settle(page);
    await expect.poll(inView).toBe('in view');
    // The mark is a moment, not a state: it clears.
    await expect
      .poll(() => page.locator('.room-row--focused').count(), {
        timeout: 5000,
      })
      .toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a message a notification opens is brought into view and stays there as the room changes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(focusFixture);
  const inView = () =>
    scroller(page).evaluate((element) => {
      const target = element.querySelector<HTMLElement>(
        '[data-chat-message-key="m1005"]',
      );
      if (!target) return 'missing';
      const box = element.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      return row.bottom > box.top && row.top < box.bottom ? 'in view' : 'out';
    });
  try {
    await scroller(page).waitFor();
    await settle(page);
    await page.evaluate(() =>
      (window as unknown as { room: { load(): void } }).room.load(),
    );
    await settle(page);
    // Not loaded yet: the list follows the newest window meanwhile.
    expect(await inView()).toBe('missing');
    await settle(page);
    await call(page, 'prepend', 10);
    await settle(page);
    await expect.poll(inView).toBe('in view');
    await expect.poll(() => page.locator('.room-row--focused').count()).toBe(1);
    // The room keeps changing after it opened: arrivals and a re-read.
    await call(page, 'append', 3);
    await settle(page);
    await page.evaluate(() =>
      (window as unknown as { room: { reread(): void } }).room.reread(),
    );
    await settle(page);
    await settle(page);
    expect(await inView()).toBe('in view');
    // It does not jump back to the newest message on its own.
    expect(await distanceFromEnd(page)).toBeGreaterThan(400);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
