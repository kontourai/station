/**
 * Where a phone's transcript sits, under a finger.
 *
 * - A folded tool batch the reader taps opens downward: its summary stays
 *   where the finger found it, wherever it sits in its answer's row, and
 *   closing it moves nothing either.
 * - A chat opens at its newest message unless the reader left it scrolled
 *   away from there; then it reopens on their row with Scroll to bottom
 *   showing.
 * - Layout that settles under a resting finger still ends at the newest
 *   message.
 */
import type { Locator, Page } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  DESKTOP,
  distanceFromEnd,
  frames,
  PHONE,
  type TailFixtureOptions,
  tailFixture,
  transcript,
} from './transcript-tail-fixture';

// The chat workspace on a phone, each answer ending in a folded batch of
// tool calls.
const PHONE_CHAT: TailFixtureOptions = {
  touch: true,
  toolCalls: 4,
  chatWorkspace: true,
};
// Rows may re-measure by a fraction of a pixel; a jump is tens to hundreds.
const STILL_PX = 2;

const call = (page: Page, name: string, arg?: unknown) =>
  page.evaluate(
    ([fn, value]) =>
      (window as unknown as Record<string, (v: unknown) => void>)[
        fn as string
      ]!(value),
    [name, arg] as const,
  );

const scrollToBottom = (page: Page) =>
  page.getByRole('button', { name: 'Scroll to bottom' });

const readerAway = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __readerPlace?: { away: boolean } }).__readerPlace
        ?.away ?? false,
  );

async function phoneChat(options: TailFixtureOptions = {}) {
  const fixture = await tailFixture(PHONE, { ...PHONE_CHAT, ...options });
  await fixture.page.locator('.tool-call-batch__summary').last().waitFor();
  await frames(fixture.page, 30);
  await expect
    .poll(() => distanceFromEnd(fixture.page), {
      message: 'opens at the newest message',
    })
    .toBeLessThanOrEqual(1);
  return fixture;
}

/**
 * Marks the batch summary a finger will find: the first or the last one
 * wholly inside the visible transcript.
 */
async function batchInView(page: Page, where: 'first' | 'last') {
  const found = await page.evaluate((place) => {
    const view = document
      .querySelector('.chat-messages')!
      .getBoundingClientRect();
    for (const marked of document.querySelectorAll('[data-under-finger]'))
      marked.removeAttribute('data-under-finger');
    const visible = [
      ...document.querySelectorAll<HTMLElement>('.tool-call-batch__summary'),
    ].filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.top > view.top + 4 && rect.bottom < view.bottom - 4;
    });
    const node = place === 'first' ? visible[0] : visible.at(-1);
    node?.setAttribute('data-under-finger', 'true');
    return Boolean(node);
  }, where);
  expect(found, 'a folded batch in view').toBe(true);
  return page.locator('[data-under-finger]');
}

const topOf = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector('[data-under-finger]')!.getBoundingClientRect()
        .top,
  );

/** How far above the visible transcript the marked batch's row starts. */
const rowStartsAbove = (page: Page) =>
  page.evaluate(() => {
    const view = document
      .querySelector('.chat-messages')!
      .getBoundingClientRect();
    const row = document
      .querySelector('[data-under-finger]')!
      .closest('.chat-message-anchor')!;
    return view.top - row.getBoundingClientRect().top;
  });

/** Records the marked batch's top on every frame until `stop` is called. */
async function watch(page: Page) {
  await page.evaluate(() => {
    const state = { tops: [] as number[], stop: false };
    (window as unknown as { __watch: typeof state }).__watch = state;
    const tick = () => {
      if (state.stop) return;
      const node = document.querySelector('[data-under-finger]');
      state.tops.push(node ? node.getBoundingClientRect().top : Number.NaN);
      requestAnimationFrame(tick);
    };
    tick();
  });
  return async () => {
    const tops = await page.evaluate(() => {
      const state = (
        window as unknown as { __watch: { tops: number[]; stop: boolean } }
      ).__watch;
      state.stop = true;
      // NaN does not survive the trip back as JSON.
      return state.tops.map((top) => (Number.isNaN(top) ? -99_999 : top));
    });
    expect(tops.length, 'frames were sampled').toBeGreaterThan(10);
    return tops;
  };
}

const farthestFrom = (tops: readonly number[], place: number) =>
  Math.max(...tops.map((top) => Math.abs(top - place)));

// A tap ends before the next await. Keep this finger down until the
// change under test has actually rendered, then let Chromium finish the tap.
async function hold(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  return async () => {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await cdp.detach();
  };
}

/** A finger drags the transcript by `yDistance` px (positive: earlier rows).
 *  Linux CI does not turn `synthesizeScrollGesture` into a scroll, so this
 *  uses the same touch-move path as the slow-drag case, which does. */
async function drag(page: Page, yDistance: number) {
  const box = (await transcript(page).boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.3;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y }],
  });
  const steps = 24;
  for (let step = 1; step <= steps; step += 1) {
    // Give the browser a frame to deliver each part of the drag.
    await frames(page, 1);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y + (yDistance * step) / steps }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await cdp.detach();
  // Past the momentum window a lifted finger leaves behind.
  await page.waitForTimeout(1_300);
  await frames(page);
}

/** The first row the reader sees, and where its top sits in the view. */
const readingRow = (page: Page) =>
  page.evaluate(() => {
    const view = document
      .querySelector('.chat-messages')!
      .getBoundingClientRect();
    const row = [
      ...document.querySelectorAll<HTMLElement>('[data-chat-message-key]'),
    ].find((node) => node.getBoundingClientRect().bottom > view.top)!;
    return {
      key: row.dataset.chatMessageKey!,
      offset: row.getBoundingClientRect().top - view.top,
    };
  });

const SIZES = [
  ['a short transcript', 6],
  ['a virtualized transcript', 30],
] as const;

test.each(SIZES)(
  '(phone, %s) a batch opened deep in a long answer stays under the finger, open and closed',
  async (_label, turns) => {
    // Each answer opens with screens of narration, so the batch's row starts
    // far above the view when the batch is at the end.
    const { browser, page, errors } = await phoneChat({ turns, intro: 14 });
    try {
      const batch = await batchInView(page, 'last');
      expect(
        await rowStartsAbove(page),
        'the row starts above the view',
      ).toBeGreaterThan(100);
      const before = await topOf(page);
      const view = await transcript(page).evaluate((el) => el.clientHeight);
      const stop = await watch(page);
      await batch.tap();
      await expect.poll(() => batch.getAttribute('aria-expanded')).toBe('true');
      // The hold takes nothing from the transcript: Scroll to bottom floats
      // over it, and a batch this short does not put the end far enough
      // below to raise it.
      await expect.poll(() => readerAway(page)).toBe(true);
      // Past the reader-interaction grace and any late detail rendering.
      await page.waitForTimeout(1_500);
      expect(await transcript(page).evaluate((el) => el.clientHeight)).toBe(
        view,
      );
      expect(await scrollToBottom(page).count()).toBe(0);
      const opened = await stop();
      expect(
        farthestFrom(opened, before),
        'the summary never left the finger while opening',
      ).toBeLessThanOrEqual(STILL_PX);
      expect(await distanceFromEnd(page), 'it grew downward').toBeGreaterThan(
        100,
      );

      await batch.tap();
      await expect
        .poll(() => batch.getAttribute('aria-expanded'))
        .toBe('false');
      await expect.poll(() => scrollToBottom(page).count()).toBe(0);
      await frames(page, 30);
      expect(
        Math.abs((await topOf(page)) - before),
        'closed, it is where it was',
      ).toBeLessThanOrEqual(STILL_PX);
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('(phone) a batch opened in a long answer stays under the finger while the answer streams on', async () => {
  const { browser, page, errors } = await phoneChat({ turns: 30, intro: 14 });
  try {
    const batch = await batchInView(page, 'last');
    expect(await rowStartsAbove(page)).toBeGreaterThan(100);
    const before = await topOf(page);
    const stop = await watch(page);
    const height = () => transcript(page).evaluate((el) => el.scrollHeight);
    const grow = async () => {
      const start = await height();
      await call(
        page,
        '__streamTail',
        ' and a few more streamed words'.repeat(20),
      );
      await expect.poll(height).toBeGreaterThan(start + 100);
      await frames(page);
    };
    const release = await hold(page, batch);
    await grow();
    expect(await topOf(page), 'while pressed').toBe(before);
    await release();
    await expect.poll(() => batch.getAttribute('aria-expanded')).toBe('true');
    await grow();
    // The opened batch still belongs to the reader after touch momentum.
    await page.waitForTimeout(1_500);
    await grow();
    expect(
      farthestFrom(await stop(), before),
      'the summary never left the finger',
    ).toBeLessThanOrEqual(STILL_PX);
    expect(await readerAway(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each(SIZES)(
  '(phone, %s) a batch opened mid-transcript stays under the finger, open and closed',
  async (_label, turns) => {
    const { browser, page, errors } = await phoneChat({ turns, intro: 6 });
    try {
      await drag(page, 600);
      const away = await distanceFromEnd(page);
      expect(away, 'the reader is mid-transcript').toBeGreaterThan(300);
      await expect.poll(() => readerAway(page)).toBe(true);
      await expect.poll(() => scrollToBottom(page).count()).toBe(1);
      const batch = await batchInView(page, 'first');
      const before = await topOf(page);
      const stop = await watch(page);
      await batch.tap();
      await expect.poll(() => batch.getAttribute('aria-expanded')).toBe('true');
      await page.waitForTimeout(1_500);
      expect(
        farthestFrom(await stop(), before),
        'the summary never left the finger while opening',
      ).toBeLessThanOrEqual(STILL_PX);
      expect(await distanceFromEnd(page)).toBeGreaterThan(away + 100);

      const closing = await watch(page);
      await batch.tap();
      await expect
        .poll(() => batch.getAttribute('aria-expanded'))
        .toBe('false');
      await frames(page, 30);
      expect(
        farthestFrom(await closing(), before),
        'nor while closing',
      ).toBeLessThanOrEqual(STILL_PX);
      expect(await scrollToBottom(page).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('(phone) the keyboard opening leaves a batch the reader opened where it is', async () => {
  const { browser, page, errors } = await phoneChat();
  try {
    await call(page, '__setLayoutHeight', PHONE.height);
    await frames(page);
    const batch = await batchInView(page, 'first');
    await batch.tap();
    await expect.poll(() => batch.getAttribute('aria-expanded')).toBe('true');
    await page.waitForTimeout(1_500);
    const before = await topOf(page);
    // The dock's shell reports its new height as the keyboard takes the
    // bottom of the screen.
    const height = PHONE.height - 280;
    await page.setViewportSize({ width: PHONE.width, height });
    await call(page, '__setLayoutHeight', height);
    await frames(page, 30);
    expect(
      Math.abs((await topOf(page)) - before),
      'the opened batch did not move',
    ).toBeLessThanOrEqual(STILL_PX);
    expect(await batch.getAttribute('aria-expanded')).toBe('true');
    expect(await readerAway(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

async function leaveAndReturn(page: Page) {
  await call(page, '__switchSession');
  await page.locator('[data-chat-session-id="tail-session-2"]').waitFor();
  await frames(page, 30);
  await call(page, '__switchBack');
  await page.locator('[data-chat-session-id="tail-session"]').waitFor();
  await page.locator('.tool-call-batch__summary').last().waitFor();
  // The restore, the composer's line for Scroll to bottom and the
  // virtualizer's measurements all settle within this.
  await page.waitForTimeout(800);
  await frames(page, 30);
}

test.each(SIZES)(
  '(phone, %s) a chat left with a row open at its end reopens at the end and follows it',
  async (_label, turns) => {
    const { browser, page, errors } = await phoneChat({
      turns,
      readerPositions: true,
    });
    try {
      const batch = await batchInView(page, 'last');
      await batch.tap();
      await expect.poll(() => batch.getAttribute('aria-expanded')).toBe('true');
      await page.waitForTimeout(1_200);
      expect(await readerAway(page), 'holding the opened row').toBe(true);

      await leaveAndReturn(page);
      // The row comes back closed, so the place it held is the end again.
      expect(await distanceFromEnd(page), 'at the end').toBeLessThanOrEqual(1);
      expect(await readerAway(page)).toBe(false);
      expect(await scrollToBottom(page).count()).toBe(0);
      await call(page, '__answer', 'A new answer arrives at the tail.');
      await frames(page, 30);
      await expect
        .poll(() => distanceFromEnd(page), {
          message: 'the answer is followed',
        })
        .toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('(phone) a chat left through the Inbox with a row open at its end reopens at the end', async () => {
  const { browser, page, errors } = await phoneChat({ readerPositions: true });
  try {
    const batch = await batchInView(page, 'last');
    await batch.tap();
    await expect.poll(() => batch.getAttribute('aria-expanded')).toBe('true');
    await page.waitForTimeout(1_200);
    expect(await readerAway(page), 'holding the opened row').toBe(true);

    // Back to the Inbox, which covers the reader; another chat is opened
    // from there, then this one again.
    await call(page, '__cover', true);
    await frames(page, 30);
    await call(page, '__switchSession');
    await call(page, '__cover', false);
    await page.locator('[data-chat-session-id="tail-session-2"]').waitFor();
    await frames(page, 30);
    await call(page, '__cover', true);
    await frames(page, 30);
    await call(page, '__switchBack');
    await call(page, '__cover', false);
    await page.locator('[data-chat-session-id="tail-session"]').waitFor();
    await page.locator('.tool-call-batch__summary').last().waitFor();
    await page.waitForTimeout(800);
    await frames(page, 30);

    expect(await distanceFromEnd(page), 'at the end').toBeLessThanOrEqual(1);
    expect(await readerAway(page)).toBe(false);
    expect(await scrollToBottom(page).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each(SIZES)(
  '(phone, %s) a chat left scrolled up reopens on that row with Scroll to bottom',
  async (_label, turns) => {
    const { browser, page, errors } = await phoneChat({
      turns,
      readerPositions: true,
    });
    try {
      await drag(page, 600);
      await expect.poll(() => scrollToBottom(page).count()).toBe(1);
      const before = await readingRow(page);

      await leaveAndReturn(page);
      const after = await readingRow(page);
      expect(after.key, 'the row they were reading').toBe(before.key);
      expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(
        STILL_PX,
      );
      expect(await distanceFromEnd(page)).toBeGreaterThan(300);
      // Away from the end by the reader's choice: the way back is offered.
      await scrollToBottom(page).tap();
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      await expect.poll(() => scrollToBottom(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('leaving during Scroll to bottom reopens at the newest message', async () => {
  const { browser, page, errors } = await phoneChat({
    readerPositions: true,
    reducedMotion: 'no-preference',
    turns: 30,
  });
  try {
    await drag(page, 600);
    const before = await distanceFromEnd(page);
    await scrollToBottom(page).tap();
    await frames(page, 2);
    const remaining = await distanceFromEnd(page);
    expect(remaining).toBeLessThan(before);
    expect(remaining).toBeGreaterThan(STILL_PX);
    await leaveAndReturn(page);
    expect(await distanceFromEnd(page)).toBeLessThanOrEqual(1);
    expect(await readerAway(page)).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/** Grows the newest row by `px` with no input, as late rendering does. */
const lateGrowth = (page: Page, px: number) =>
  page.evaluate((height) => {
    const late = document.createElement('div');
    late.style.height = `${height}px`;
    [...document.querySelectorAll('.chat-message-anchor')].at(-1)!.append(late);
  }, px);

test.each(SIZES)(
  '(phone, %s) rendering that finishes under a resting finger still ends at the newest message',
  async (_label, turns) => {
    const { browser, page, errors } = await phoneChat({ turns });
    try {
      // A finger lands on the newest answer's text and opens nothing.
      const text = page
        .locator('.chat-message-anchor')
        .last()
        .getByText(/^Reply \d+:/);
      const release = await hold(page, text);
      // Nothing arrives after the reader lifts their finger.
      await lateGrowth(page, 240);
      await frames(page);
      expect(
        await distanceFromEnd(page),
        'not moved under the finger',
      ).toBeGreaterThan(200);
      await release();
      await expect
        .poll(() => distanceFromEnd(page), {
          message: 'at the newest message once the touch is over',
          timeout: 5_000,
        })
        .toBeLessThanOrEqual(1);
      expect(await readerAway(page)).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('(phone) what a control in a row opens is not left behind for the end', async () => {
  const { browser, page, errors } = await phoneChat();
  try {
    // A control that shows more of its own row and is no disclosure, as
    // "Show full result" is.
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('.chat-message-anchor')].at(
        -1,
      )!;
      const more = document.createElement('button');
      more.type = 'button';
      more.textContent = 'Show the rest';
      more.style.minHeight = '44px';
      more.addEventListener('click', () => {
        const rest = document.createElement('div');
        rest.style.height = '500px';
        row.append(rest);
      });
      row.append(more);
    });
    await frames(page, 30);
    await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(500);
    const more = page.getByRole('button', { name: 'Show the rest' });
    const before = (await more.boundingBox())!.y;
    await more.tap();
    // Well past the touch: the reader is still looking at what they opened.
    await page.waitForTimeout(2_500);
    expect(
      Math.abs((await more.boundingBox())!.y - before),
      'the control they pressed stays put',
    ).toBeLessThanOrEqual(STILL_PX);
    expect(await distanceFromEnd(page)).toBeGreaterThan(400);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('(phone) a slow drag up from a streaming answer leaves the end and is not pulled back', async () => {
  const { browser, page, errors } = await phoneChat({ turns: 30 });
  try {
    await page.evaluate(() => {
      const w = window as unknown as { __streamTail(text: string): void };
      window.setInterval(
        () => w.__streamTail(' and a few more streamed words'),
        40,
      );
    });
    await page.waitForTimeout(300);
    const box = (await transcript(page).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const x = box.x + box.width / 2;
    const y = box.y + box.height * 0.3;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y }],
    });
    // 240px over about a second, tokens arriving all the while.
    for (let step = 1; step <= 24; step += 1) {
      await page.waitForTimeout(40);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y + step * 10 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await cdp.detach();
    await expect.poll(() => scrollToBottom(page).count()).toBe(1);
    const left = await distanceFromEnd(page);
    expect(left, 'the drag left the end').toBeGreaterThan(150);
    const row = await readingRow(page);
    // The answer streams on; the reader stays on the row they dragged to.
    await page.waitForTimeout(1_500);
    expect(await distanceFromEnd(page)).toBeGreaterThan(left + 100);
    const still = await readingRow(page);
    expect(still.key).toBe(row.key);
    expect(Math.abs(still.offset - row.offset)).toBeLessThanOrEqual(STILL_PX);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

for (const viewport of [PHONE, DESKTOP]) {
  test(`the last line follows streamed text until the reader scrolls away at ${viewport.width}px`, async () => {
    const phone = viewport === PHONE;
    const { browser, page, errors } = await tailFixture(viewport, {
      turns: 30,
      touch: phone,
      chatWorkspace: true,
    });
    try {
      const log = transcript(page);
      const height = () => log.evaluate((el) => el.scrollHeight);
      const stream = async () => {
        const start = await height();
        await call(
          page,
          '__streamTail',
          ' The path continues through the park.'.repeat(45),
        );
        await expect.poll(height).toBeGreaterThan(start + 100);
        await frames(page);
      };
      const checkEnd = async () => {
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
        expect(await scrollToBottom(page).count()).toBe(0);
        expect(await readerAway(page)).toBe(false);
      };
      await log.getByText(/^Reply 30:/).waitFor();
      await frames(page, 30);
      await checkEnd();
      await stream();
      await checkEnd();
      if (phone) await drag(page, 600);
      else {
        await log.hover();
        await page.mouse.wheel(0, -800);
      }
      await expect.poll(() => distanceFromEnd(page)).toBeGreaterThan(300);
      await scrollToBottom(page).waitFor();
      const row = await readingRow(page);
      await stream();
      const after = await readingRow(page);
      expect(after.key).toBe(row.key);
      expect(Math.abs(after.offset - row.offset)).toBeLessThanOrEqual(STILL_PX);
      await scrollToBottom(page).click();
      await checkEnd();
      await stream();
      await checkEnd();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20000);
}

for (const mode of [
  'short touch',
  'long touch',
  'mouse press',
  'mouse selection',
  'touch selection',
  'touch selection interrupted by a context menu',
  'touch interrupted by a context menu',
  'mouse press interrupted by window blur',
]) {
  test(`the last streamed lines arrive during a ${mode}`, async () => {
    const touch = mode.includes('touch');
    const selecting = mode.includes('selection');
    const { page, browser, errors } = await tailFixture(
      touch ? PHONE : DESKTOP,
      {
        turns: 30,
        touch,
        toolCalls: 0,
        chatWorkspace: true,
      },
    );
    try {
      const log = transcript(page);
      await log.getByText(/^Reply 30:/).waitFor();
      await frames(page, 30);
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      const text = log.getByText(/^Reply 29:/);
      const pos = (await text.boundingBox())!;
      const release = touch ? await hold(page, text) : () => page.mouse.up();
      if (touch && selecting) {
        // Headless Chromium has no phone selection handles. Keep the native
        // touch sequence, supply its selection and suppress the fallback tap.
        await text.evaluate((node) => {
          window.getSelection()?.selectAllChildren(node);
          node.addEventListener('touchend', (event) => event.preventDefault(), {
            once: true,
            passive: false,
          });
        });
      }
      if (!touch) {
        await page.mouse.move(pos.x + 8, pos.y + 8);
        await page.mouse.down();
        if (selecting) {
          await page.mouse.move(pos.x + 110, pos.y + 8, { steps: 5 });
          expect(
            await page.evaluate(() => window.getSelection()?.toString()),
          ).toBeTruthy();
        }
      }
      await call(
        page,
        '__streamTail',
        ' The last stretch passes the lake.'.repeat(100),
      );
      await expect.poll(() => distanceFromEnd(page)).toBeGreaterThan(300);
      if (mode === 'long touch') await page.waitForTimeout(10000);
      await frames(page);
      expect((await text.boundingBox())!.y).toBeCloseTo(pos.y, 0);
      if (mode.includes('context menu')) {
        await text.dispatchEvent('contextmenu');
      } else if (mode.includes('blur')) {
        await page.evaluate(() => {
          window.dispatchEvent(new Event('blur'));
        });
      } else {
        await release();
      }
      if (selecting) {
        await scrollToBottom(page).waitFor({ timeout: 5000 });
        await page.waitForTimeout(1250);
        expect((await text.boundingBox())!.y).toBeCloseTo(pos.y, 0);
        expect(
          await page.evaluate(() => window.getSelection()?.toString()),
        ).toBeTruthy();
        if (mode.includes('interrupted')) await release();
        await scrollToBottom(page).click();
      }
      await expect
        .poll(() => distanceFromEnd(page), { timeout: 5000 })
        .toBeLessThanOrEqual(1);
      expect(await scrollToBottom(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20000);
}
