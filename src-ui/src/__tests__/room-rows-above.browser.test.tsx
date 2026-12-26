import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  act,
  DOCK,
  measureRoom,
  openRoomAt,
  PHONE,
  type RoomRows,
  SIZES,
  settle,
} from './room-page-fixture';

// Rows appear above an open room: the web offline and update rows over the
// app, a Station notice over the route, a held Project's banner on its page.
// The room gives up exactly their height, so its message box stays whole above
// the dock, and takes it back when they leave.

const STATION = 'This device needs approval before it can use this Station.';
const ROWS: [string, RoomRows, RoomRows][] = [
  ['Offline', { offline: true }, { offline: false }],
  ['Reload to update', { update: true }, { update: false }],
  ['Review Station', { station: STATION }, { station: '' }],
  ['paused Project', { paused: true }, { paused: false }],
];
const cases = SIZES.flatMap((size) =>
  [
    { dock: 'closed', height: DOCK },
    { dock: 'half open', height: 380 },
    { dock: 'full', height: size.height - 52 },
  ].map((dock) => ({ size, width: size.width, ...dock })),
);

const field = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const setRows = async (page: Page, rows: RoomRows) => {
  await act(page, 'rows', rows);
  await settle(page);
};
const taps = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { taps: { sent: number; dock: number } }).taps,
  );

/** Tap the exact middle of Send, wherever it is, as a finger would. */
async function tapSend(page: Page) {
  const box = (await page
    .getByRole('button', { name: 'Send', exact: true })
    .boundingBox())!;
  const before = await taps(page);
  const middle = [box.x + box.width / 2, box.y + box.height / 2] as const;
  if ((await page.evaluate(() => window.innerWidth)) === PHONE.width)
    await page.touchscreen.tap(...middle);
  else await page.mouse.click(...middle);
  await settle(page);
  const after = await taps(page);
  return { sent: after.sent - before.sent, dock: after.dock - before.dock };
}
const SENT = { sent: 1, dock: 0 };

test.each(cases)(
  'each row that appears and leaves keeps the message box whole ($width px, dock $dock)',
  async ({ size, dock, height }) => {
    const { browser, page, errors } = await openRoomAt(size);
    try {
      await field(page).fill('Hello');
      const before = await measureRoom(page);
      expect(before).toMatchObject({ gapBelow: DOCK, barEdgeOff: 0 });
      for (const [name, appear, leave] of ROWS) {
        await act(page, 'dock', height);
        await settle(page);
        // Opening the dock leaves the room behind it as it was.
        expect(await measureRoom(page), `dock ${dock}`).toMatchObject({
          height: before.height,
          gapBelow: DOCK,
        });
        await setRows(page, appear);
        expect(await measureRoom(page), `${name}, dock ${dock}`).toMatchObject({
          gapBelow: DOCK,
          barEdgeOff: 0,
        });
        await act(page, 'dock', DOCK);
        await settle(page);
        const shown = await measureRoom(page);
        expect(shown, `${name}, dock closed`).toMatchObject({
          gapBelow: DOCK,
          pageScrolls: false,
        });
        expect(shown.height, `${name} takes room`).toBeLessThan(before.height);
        expect(await tapSend(page), `Send under ${name}`).toEqual(SENT);
        await act(page, 'dock', height);
        await setRows(page, leave);
        await act(page, 'dock', DOCK);
        await settle(page);
        expect(await measureRoom(page), `${name} gone`).toEqual(before);
      }
      expect(await tapSend(page)).toEqual(SENT);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);

test('the phone keyboard opening and closing keeps the newest message in view', async () => {
  const { browser, page, errors } = await openRoomAt(PHONE);
  try {
    const fromEnd = () =>
      page
        .locator('.room-conversation__scroller')
        .evaluate(
          (list) => list.scrollHeight - list.scrollTop - list.clientHeight,
        );
    await field(page).focus();
    for (const height of [300, 0]) {
      await act(page, 'keyboard', height);
      await settle(page);
      expect(await fromEnd(), `keyboard ${height}px`).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('with the phone keyboard open there is no empty page under the room to scroll into', async () => {
  const { browser, page, errors } = await openRoomAt(PHONE);
  try {
    await field(page).focus();
    const outlet = page.locator('.content-view');
    const boxBottom = () =>
      page.evaluate(
        () =>
          document.querySelector('.room-composer')!.getBoundingClientRect()
            .bottom,
      );
    await act(page, 'keyboard', 300);
    await settle(page);
    const onKeyboard = await boxBottom();
    // What a browser does to reveal the focused box.
    await outlet.evaluate((element) => element.scrollBy(0, 400));
    await settle(page);
    expect(await outlet.evaluate((element) => element.scrollTop)).toBe(0);
    expect(await boxBottom()).toBe(onKeyboard);
    expect(onKeyboard).toBeGreaterThan(PHONE.height - 300 - 16);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each(['keyboard', 'iosKeyboard'] as const)(
  'someone reading older messages is not pulled down when the phone keyboard opens or closes (%s)',
  async (keyboard) => {
    const { browser, page, errors } = await openRoomAt(PHONE);
    try {
      const list = page.locator('.room-conversation__scroller');
      await list.hover();
      await page.mouse.wheel(0, -700);
      await settle(page);
      const place = () =>
        list.evaluate((element) => {
          const top = element.getBoundingClientRect().top;
          const first = [
            ...element.querySelectorAll<HTMLElement>('[data-chat-message-key]'),
          ].find((row) => row.getBoundingClientRect().bottom > top + 1)!;
          return [
            first.dataset.chatMessageKey,
            Math.round(first.getBoundingClientRect().top - top),
          ];
        });
      const reading = await place();
      expect(reading[0]).not.toBe('m39');
      expect(
        await list.evaluate(
          (element) =>
            element.scrollHeight - element.scrollTop - element.clientHeight,
        ),
      ).toBeGreaterThan(300);
      await field(page).focus();
      for (const height of [300, 0]) {
        await act(page, keyboard, height);
        await settle(page);
        expect(await place(), `${keyboard} ${height}px`).toEqual(reading);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('a row that appears while the phone keyboard is open keeps the message box on the keyboard', async () => {
  const { browser, page, errors } = await openRoomAt(PHONE);
  try {
    await field(page).fill('Hello');
    const closed = await measureRoom(page);
    await act(page, 'keyboard', 300);
    await settle(page);
    const boxBottom = () =>
      page.evaluate(
        () =>
          document.querySelector('.room-composer')!.getBoundingClientRect()
            .bottom,
      );
    const onKeyboard = await boxBottom();
    expect(onKeyboard).toBeLessThanOrEqual(PHONE.height - 300);
    for (const [name, appear, leave] of ROWS) {
      await setRows(page, appear);
      expect(await boxBottom(), `${name} shown`).toBe(onKeyboard);
      await setRows(page, leave);
      expect(await boxBottom(), `${name} gone`).toBe(onKeyboard);
    }
    await setRows(page, { station: STATION });
    await act(page, 'keyboard', 0);
    await settle(page);
    expect(await measureRoom(page), 'keyboard closed').toMatchObject({
      gapBelow: DOCK,
      pageScrolls: false,
    });
    expect(await tapSend(page)).toEqual(SENT);
    await setRows(page, { station: '' });
    expect(await measureRoom(page)).toEqual(closed);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a row that appears while an iPhone’s keyboard is open takes only its own height', async () => {
  const { browser, page, errors } = await openRoomAt(PHONE);
  try {
    await field(page).fill('Hello');
    const closed = await measureRoom(page);
    await act(page, 'iosKeyboard', 330);
    await settle(page);
    expect(await page.evaluate(() => window.innerHeight)).toBe(
      PHONE.height - 330,
    );
    expect(await measureRoom(page), 'keyboard open').toEqual(closed);
    for (const [name, appear, leave] of ROWS) {
      await setRows(page, appear);
      expect(await measureRoom(page), `${name} shown`).toMatchObject({
        gapBelow: DOCK,
        pageScrolls: false,
      });
      await setRows(page, leave);
      expect(await measureRoom(page), `${name} gone`).toEqual(closed);
    }
    await setRows(page, { station: STATION });
    await act(page, 'iosKeyboard', 0);
    await settle(page);
    expect((await measureRoom(page)).gapBelow, 'keyboard closed').toBe(DOCK);
    expect(await tapSend(page)).toEqual(SENT);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test.each(SIZES)(
  'several rows at once, a longer sentence and a larger text size are each followed ($width px)',
  async (size) => {
    const { browser, page, errors } = await openRoomAt(size);
    try {
      await field(page).fill('Hello');
      const before = await measureRoom(page);
      let last = before.height;
      const expectWhole = async (step: string, smaller: boolean) => {
        const now = await measureRoom(page);
        // A row of scaled text can end on part of a pixel; the room rounds down.
        expect(Math.floor(now.gapBelow), step).toBe(DOCK);
        expect(now.pageScrolls, step).toBe(false);
        expect(Math.abs(now.barEdgeOff), step).toBeLessThan(0.01);
        if (smaller) expect(now.height, step).toBeLessThan(last);
        last = now.height;
      };
      await setRows(page, { offline: true, update: true, station: STATION });
      await expectWhole('three rows', true);
      // Enough lines at this width to outgrow the row's 44px button.
      const wraps = size === PHONE ? 2 : 12;
      await setRows(page, { station: `${STATION} `.repeat(wraps).trim() });
      await expectWhole('a longer sentence', true);
      await act(page, 'text', 1.5);
      await settle(page);
      await expectWhole('larger text', true);
      expect(await tapSend(page)).toEqual(SENT);
      await act(page, 'text', 1);
      await setRows(page, { offline: false, update: false, station: '' });
      expect(await measureRoom(page)).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);

test.each(SIZES)(
  'rows leave typed text, the cursor and the reader’s place alone ($width px)',
  async (size) => {
    const { browser, page, errors } = await openRoomAt(size);
    try {
      await field(page).fill('Half a thought');
      await field(page).evaluate((element) =>
        (element as HTMLTextAreaElement).setSelectionRange(2, 6),
      );
      const typed = () =>
        page.evaluate(() => {
          const active = document.activeElement as HTMLTextAreaElement;
          return [active.value, active.selectionStart, active.selectionEnd];
        });
      const list = () =>
        page.locator('.room-conversation__scroller').evaluate((element) => {
          const top = element.getBoundingClientRect().top;
          const first = [
            ...element.querySelectorAll<HTMLElement>('[data-chat-message-key]'),
          ].find((row) => row.getBoundingClientRect().bottom > top + 1)!;
          return {
            first: first.dataset.chatMessageKey,
            offset: Math.round(first.getBoundingClientRect().top - top),
            fromEnd: Math.round(
              element.scrollHeight - element.scrollTop - element.clientHeight,
            ),
          };
        });
      const everyRow = async (check: (step: string) => Promise<void>) => {
        for (const [name, appear, leave] of ROWS) {
          await setRows(page, appear);
          await check(`${name} shown`);
          await setRows(page, leave);
          await check(`${name} gone`);
        }
      };

      // At the newest message, the list stays at the newest message.
      expect((await list()).fromEnd).toBeLessThanOrEqual(1);
      await everyRow(async (step) => {
        expect(await typed(), step).toEqual(['Half a thought', 2, 6]);
        expect((await list()).fromEnd, step).toBeLessThanOrEqual(1);
      });

      // Reading older messages, the same message stays first in view.
      await page.locator('.room-conversation__scroller').hover();
      await page.mouse.wheel(0, -700);
      await settle(page);
      const reading = await list();
      expect(reading.fromEnd).toBeGreaterThan(300);
      await everyRow(async (step) => {
        const now = await list();
        expect([now.first, now.offset], step).toEqual([
          reading.first,
          reading.offset,
        ]);
        expect(await typed(), step).toEqual(['Half a thought', 2, 6]);
      });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
