/**
 * Scroll to bottom is an overlay in the transcript's bottom trailing corner:
 * showing or hiding it changes no other box and no scroll position, it shows
 * only once the end is far below a reader who left it, and it keeps one
 * place, on the floating status row's centre line.
 *
 * The real ChatMessageList, ChatInputArea, ChatStatusPill and stylesheets in
 * Chromium. Set `SCROLL_TO_BOTTOM_SHOTS` to a prefix to write each state's
 * PNG under `.kontourai/scroll-to-bottom/`.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { scrollToBottomShowDistance } from '../components/chat/ScrollToBottomButton';
import {
  DESKTOP,
  distanceFromEnd,
  frames,
  PHONE,
  pill,
  type StatusKind,
  setNextTurn,
  setNotice,
  setStatus,
  type TailFixtureOptions,
  THEMES,
  tailFixture,
  transcript,
} from './transcript-tail-fixture';

const OUT = resolve('.kontourai/scroll-to-bottom');
const SHOTS = process.env.SCROLL_TO_BOTTOM_SHOTS;
if (SHOTS) mkdirSync(OUT, { recursive: true });

type Box = { x: number; y: number; width: number; height: number };
type Viewport = { width: number; height: number };

const SURFACES: ReadonlyArray<readonly [string, Viewport, TailFixtureOptions]> =
  [
    ['390 touch dock', PHONE, { touch: true }],
    ['390 touch chat workspace', PHONE, { touch: true, chatWorkspace: true }],
    ['1440 dock', DESKTOP, {}],
  ];

const call = (page: Page, name: string, arg?: unknown) =>
  page.evaluate(
    ([fn, value]) =>
      (window as unknown as Record<string, (v: unknown) => void>)[
        fn as string
      ]!(value),
    [name, arg] as const,
  );

/** The control as a reader has it: not counted while it fades out. */
const button = (page: Page) =>
  page.getByRole('button', { name: 'Scroll to bottom' });

const readerAway = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __readerPlace?: { away: boolean } }).__readerPlace
        ?.away ?? false,
  );

async function box(page: Page, selector: string): Promise<Box> {
  const found = await page.locator(selector).first().boundingBox();
  expect(found, selector).not.toBeNull();
  return found!;
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

const centreY = (rect: Box) => rect.y + rect.height / 2;

async function opened(viewport: Viewport, options: TailFixtureOptions) {
  const fixture = await tailFixture(viewport, options);
  const { page } = fixture;
  await page.locator('[data-chat-message-key]').last().waitFor();
  await frames(page, 30);
  await wheel(page, 100_000);
  await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
  // Past the wheel's input grace, so later growth is not the reader's.
  await page.waitForTimeout(450);
  await frames(page);
  return fixture;
}

/** The reader wheels the transcript by `deltaY` px (negative: earlier rows). */
async function wheel(page: Page, deltaY: number) {
  const log = (await transcript(page).boundingBox())!;
  await page.mouse.move(log.x + log.width / 2, log.y + log.height / 3);
  await page.mouse.wheel(0, deltaY);
  await frames(page);
}

/** The reader ends `distance` px from the end, by their own wheel. */
async function wheelTo(page: Page, distance: number) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const away = await distanceFromEnd(page);
    if (Math.abs(away - distance) < 1) break;
    await wheel(page, away - distance);
  }
  expect(await distanceFromEnd(page)).toBeCloseTo(distance, 0);
  // Past the wheel's input grace.
  await page.waitForTimeout(450);
  await frames(page);
}

/** What showing or hiding the control must leave alone. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const rect = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const log = document.querySelector('.chat-messages')!;
    const rows = [...log.querySelectorAll('[data-chat-message-key]')];
    return {
      clientHeight: log.clientHeight,
      scrollTop: log.scrollTop,
      transcript: rect(log),
      lastRowTop: rows.at(-1)!.getBoundingClientRect().top,
      composer: rect(document.querySelector('.chat-dock__body > .chat-input')!),
      capsule: rect(document.querySelector('.chat-input__capsule')!),
    };
  });

/** Content settling late under the newest answer, with no input of anyone's. */
const growTail = (page: Page, height: number) =>
  page.evaluate((px) => {
    const late = document.createElement('div');
    late.dataset.lateGrowth = 'true';
    late.style.height = `${px}px`;
    [...document.querySelectorAll('.chat-message-anchor')].at(-1)!.append(late);
  }, height);
const shrinkTail = (page: Page) =>
  page.evaluate(() => document.querySelector('[data-late-growth]')?.remove());

/**
 * Whether the control is in the page on each frame until `stop()`: a flash
 * is a frame that has it.
 */
async function watchControl(page: Page) {
  await page.evaluate(() => {
    const state = { seen: [] as boolean[], stop: false };
    (window as unknown as { __control: typeof state }).__control = state;
    const tick = () => {
      if (state.stop) return;
      state.seen.push(
        document.querySelector('.chat-scroll-to-bottom') !== null,
      );
      requestAnimationFrame(tick);
    };
    tick();
  });
  return async () => {
    const seen = await page.evaluate(() => {
      const state = (
        window as unknown as { __control: { seen: boolean[]; stop: boolean } }
      ).__control;
      state.stop = true;
      return state.seen;
    });
    expect(seen.length, 'frames were sampled').toBeGreaterThan(10);
    return seen;
  };
}

const showDistance = async (page: Page) =>
  scrollToBottomShowDistance(
    await transcript(page).evaluate((element) => element.clientHeight),
  );

async function shot(page: Page, name: string) {
  if (SHOTS)
    await page.screenshot({
      path: `${OUT}/${SHOTS}-${name.replaceAll(' ', '-')}.png`,
    });
}

/** The keyboard takes the bottom of the screen, as the dock's shell reports. */
async function openKeyboard(page: Page, viewport: Viewport) {
  const height = viewport.height - 336;
  await page.setViewportSize({ width: viewport.width, height });
  await call(page, '__setLayoutHeight', height);
  await page.locator('.chat-input textarea').focus();
  await frames(page, 30);
}

for (const [surface, viewport, options] of SURFACES) {
  const touch = options.touch === true;
  for (const theme of THEMES) {
    const name = `(${surface}, ${theme})`;
    const file = `${surface}-${theme}`;

    test(`${name} showing and hiding it leaves the transcript, its rows and the composer where they were, to the pixel`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
      });
      try {
        await shot(page, `${file}-end`);
        // Away, and near enough that it is not shown.
        await wheelTo(page, 100);
        expect(await readerAway(page)).toBe(true);
        expect(await button(page).count()).toBe(0);
        const hidden = await layout(page);
        await shot(page, `${file}-near`);

        // The end moves far below with no input: it shows, and nothing else
        // changes.
        await growTail(page, 400);
        await button(page).waitFor();
        await frames(page);
        expect(await layout(page), 'shown').toEqual(hidden);

        // And back: it goes, and nothing else changes.
        await shrinkTail(page);
        await expect.poll(() => button(page).count()).toBe(0);
        await page.locator('.chat-scroll-to-bottom').waitFor({
          state: 'detached',
        });
        await frames(page);
        expect(await layout(page), 'hidden again').toEqual(hidden);

        // The reader's own scroll past the threshold moves the transcript by
        // that scroll and nothing more.
        const show = await showDistance(page);
        const steps = Math.ceil(show - 100) + 20;
        await wheel(page, -steps);
        await button(page).waitFor();
        await frames(page);
        const shown = await layout(page);
        expect(shown.scrollTop).toBe(hidden.scrollTop - steps);
        expect(shown.lastRowTop).toBeCloseTo(hidden.lastRowTop + steps, 5);
        expect({ ...shown, scrollTop: 0, lastRowTop: 0 }).toEqual({
          ...hidden,
          scrollTop: 0,
          lastRowTop: 0,
        });
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} it shows past a third of the view below the reader, and goes once they are back within half of that`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
      });
      try {
        const show = await showDistance(page);
        expect(show).toBeGreaterThanOrEqual(160);
        // A nudge off the end leaves the reader away, with no control.
        await wheelTo(page, 40);
        expect(await readerAway(page)).toBe(true);
        expect(await button(page).count()).toBe(0);
        // Just short of the threshold: still none.
        await wheelTo(page, Math.floor(show) - 4);
        expect(await button(page).count()).toBe(0);
        // Just past it: shown.
        await wheelTo(page, Math.ceil(show) + 4);
        await expect.poll(() => button(page).count()).toBe(1);
        // Back under the threshold it stays, so rows re-measuring around the
        // threshold cannot blink it.
        await wheelTo(page, Math.ceil(show / 2) + 4);
        expect(await button(page).count()).toBe(1);
        // Within half of it: gone, with the reader still away.
        await wheelTo(page, Math.floor(show / 2) - 4);
        await expect.poll(() => button(page).count()).toBe(0);
        expect(await readerAway(page)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} at the end, nothing that happens there shows it for a frame`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
        toolCalls: 4,
      });
      try {
        const stop = await watchControl(page);
        // A status appearing, changing and leaving.
        for (const kind of ['working', 'catching-up'] as const)
          await setStatus(page, kind);
        await setStatus(page);
        // Layout settling late under the newest answer.
        await growTail(page, 400);
        await frames(page, 30);
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
        await shrinkTail(page);
        await frames(page, 30);
        // A folded tool row at the end, opened and closed.
        const batch = page.locator('.tool-call-batch__summary').last();
        if (touch) await batch.tap();
        else await batch.click();
        await expect
          .poll(() => batch.getAttribute('aria-expanded'))
          .toBe('true');
        await page.waitForTimeout(1_500);
        expect(await readerAway(page), 'the row is held').toBe(true);
        expect(await distanceFromEnd(page)).toBeGreaterThan(40);
        await shot(page, `${file}-held-row-at-end`);
        if (touch) await batch.tap();
        else await batch.click();
        await expect
          .poll(() => batch.getAttribute('aria-expanded'))
          .toBe('false');
        await frames(page, 30);
        // The keyboard opening.
        await openKeyboard(page, viewport);
        await shot(page, `${file}-keyboard-at-end`);
        const seen = await stop();
        expect(seen.filter(Boolean).length, 'frames that had the control').toBe(
          0,
        );
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} a row held open at the end raises nothing, however much it opens, until a reply grows far below it`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
      });
      try {
        const row = transcript(page)
          .getByRole('button', { name: /Ran ls/ })
          .last();
        const before = (await row.boundingBox())!.y;
        const rest = await layout(page);
        const stop = await watchControl(page);
        if (touch) await row.tap();
        else await row.click();
        await expect.poll(() => row.getAttribute('aria-expanded')).toBe('true');
        await page.waitForTimeout(1_500);
        // What the row opened keeps rendering: screens of output.
        await row.evaluate((toggle) => {
          const late = document.createElement('div');
          late.style.height = '600px';
          toggle.closest('.chat-message-anchor')!.append(late);
        });
        await frames(page, 30);
        expect(await readerAway(page), 'the row is held').toBe(true);
        expect(await distanceFromEnd(page)).toBeGreaterThan(
          await showDistance(page),
        );
        // All of it the reader's own: the end with a row open.
        expect(
          (await stop()).filter(Boolean).length,
          'frames that had the control',
        ).toBe(0);
        await shot(page, `${file}-held-row-far`);

        // A reply arrives and grows under the held row: now the end is far
        // below for a reason that is not theirs, and it shows.
        await call(
          page,
          '__answer',
          `A new answer. ${'More of the answer. '.repeat(120)}`,
        );
        await button(page).waitFor();
        await frames(page);
        const held = await layout(page);
        expect((await row.boundingBox())!.y, 'the held row').toBeCloseTo(
          before,
          0,
        );
        expect(held.clientHeight).toBe(rest.clientHeight);
        expect(held.scrollTop).toBe(rest.scrollTop);
        expect(held.transcript).toEqual(rest.transcript);
        expect(held.composer).toEqual(rest.composer);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} a reply arriving while the reader is away keeps it, and raises it for one who was near`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
      });
      try {
        // Near the end, with no control: a reply puts the end far below.
        await wheelTo(page, 100);
        expect(await button(page).count()).toBe(0);
        const reading = await layout(page);
        await call(page, '__appendTurn');
        await call(
          page,
          '__streamTail',
          ` ${'More of the answer. '.repeat(80)}`,
        );
        await button(page).waitFor();
        await frames(page);
        const after = await layout(page);
        expect(after.scrollTop, 'the reader stays put').toBe(reading.scrollTop);
        expect(after.clientHeight).toBe(reading.clientHeight);
        expect(after.composer).toEqual(reading.composer);

        // Shown, and another reply arrives: it is there on every frame.
        const stop = await watchControl(page);
        await call(page, '__answer', 'And one more answer after that.');
        await frames(page, 30);
        const seen = await stop();
        expect(seen.every(Boolean), 'shown throughout').toBe(true);

        // The keyboard opening leaves it shown too.
        const typing = await watchControl(page);
        await openKeyboard(page, viewport);
        expect((await typing()).every(Boolean), 'through the keyboard').toBe(
          true,
        );
        await shot(page, `${file}-away-keyboard`);
        // Over the transcript, not the draft the reader is typing.
        const control = (await button(page).boundingBox())!;
        const capsule = await box(page, '.chat-input__capsule');
        expect(control.y + control.height).toBeLessThanOrEqual(capsule.y);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} it keeps one place: the trailing gutter, one gap above the composer, on a status's centre line, over nothing but the transcript`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
      });
      try {
        // Where the fixture has only prose under that corner: over a row's
        // own control it steps aside, which has its own test below.
        await wheelTo(page, 500);
        await button(page).waitFor();
        await frames(page);
        const log = await box(page, '.chat-messages');
        const gutter = Math.min(20, Math.max(12, viewport.width * 0.04));
        const size = touch ? 44 : 32;
        const row = touch ? 54 : 34;
        const alone = (await button(page).boundingBox())!;
        expect(alone.width).toBe(size);
        expect(alone.height).toBe(size);
        expect(alone.x + alone.width, 'trailing gutter').toBeCloseTo(
          log.x + log.width - gutter,
          1,
        );
        expect(alone.y + alone.height, 'above the composer').toBeCloseTo(
          log.y + log.height - 4 - (row - size) / 2,
          1,
        );
        // Inside the transcript's box, and what a press there reaches.
        expect(alone.y).toBeGreaterThanOrEqual(log.y);
        const reached = () =>
          page.evaluate(
            ({ x, y }) =>
              document
                .elementFromPoint(x, y)
                ?.closest('.chat-scroll-to-bottom') !== null,
            { x: alone.x + alone.width / 2, y: alone.y + alone.height / 2 },
          );
        expect(await reached()).toBe(true);
        await shot(page, `${file}-away`);

        for (const kind of [
          'working',
          'catching-up',
          'unavailable',
        ] as const satisfies readonly StatusKind[]) {
          await setStatus(page, kind);
          const beside = (await button(page).boundingBox())!;
          expect(beside, `${kind}: where it was`).toEqual(alone);
          const island = await box(page, '.chat-status-pill__island');
          const status = (await pill(page, kind).boundingBox())!;
          expect(centreY(status), `${kind}: one centre line`).toBeCloseTo(
            centreY(beside),
            0,
          );
          expect(
            island.x + island.width,
            `${kind}: the status is left of it`,
          ).toBeLessThanOrEqual(beside.x - 8 + 0.5);
          expect(overlaps(beside, island)).toBe(false);
          expect(
            overlaps(beside, await box(page, '.chat-input__capsule')),
            `${kind}: clear of the draft`,
          ).toBe(false);
          expect(await reached(), `${kind}: still pressable`).toBe(true);
          await shot(page, `${file}-away-${kind}`);
        }
        await setStatus(page);
        expect((await button(page).boundingBox())!).toEqual(alone);

        // The turn rail and its steps, where the surface has them.
        for (const part of await page
          .locator(
            '.transcript-turn-rail, .transcript-turn-rail__step:not([aria-disabled])',
          )
          .all()) {
          const rail = await part.boundingBox();
          if (rail && rail.width > 0)
            expect(overlaps(alone, rail), 'clear of the turn rail').toBe(false);
        }
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} it has its own surface, a visible focus ring and its name, and reduced motion takes its fade`, async () => {
      const { browser, page, errors } = await opened(viewport, {
        ...options,
        theme,
      });
      try {
        await wheelTo(page, 600);
        const control = button(page);
        await control.waitFor();
        expect(await control.getAttribute('aria-label')).toBe(
          'Scroll to bottom',
        );
        const look = await control.evaluate((element) => {
          const style = getComputedStyle(element);
          const channels = (colour: string) =>
            (colour.match(/[\d.]+/g) ?? []).map(Number);
          const luminance = ([r, g, b]: number[]) => {
            const linear = (value: number) => {
              const c = value / 255;
              return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            };
            return (
              0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!)
            );
          };
          const surface = channels(style.backgroundColor);
          const ink = channels(style.color);
          const [light, dark] = [luminance(surface), luminance(ink)].sort(
            (a, b) => b - a,
          );
          return {
            opaque: surface.length === 3 || surface[3] === 1,
            contrast: (light! + 0.05) / (dark! + 0.05),
            elevated: style.boxShadow !== 'none',
            bordered: Number.parseFloat(style.borderTopWidth) >= 1,
            duration: Number.parseFloat(style.animationDuration),
            exit: Number.parseFloat(style.transitionDuration),
          };
        });
        expect(look.opaque, 'a surface of its own').toBe(true);
        expect(look.contrast, 'its arrow on that surface').toBeGreaterThan(4.5);
        expect(look.elevated).toBe(true);
        expect(look.bordered).toBe(true);
        // Reduced motion (the fixture's default) leaves no fade to watch.
        expect(look.duration).toBeLessThan(0.001);
        expect(look.exit).toBeLessThan(0.001);

        await control.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        const ring = await control.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            focused: element.matches(':focus-visible'),
            style: style.outlineStyle,
            width: Number.parseFloat(style.outlineWidth),
          };
        });
        expect(ring.focused).toBe(true);
        expect(ring.style).not.toBe('none');
        expect(ring.width).toBeGreaterThanOrEqual(2);
        await shot(page, `${file}-away-focus`);

        // Pressed, it reaches the end and leaves, focus staying in the chat.
        if (touch) await control.tap();
        else await control.click();
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
        await expect.poll(() => button(page).count()).toBe(0);
        expect(await readerAway(page)).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  }
}

test('(390 touch) with motion allowed it fades and scales in, and stays to fade out before it leaves', async () => {
  const { browser, page, errors } = await opened(PHONE, {
    touch: true,
    reducedMotion: 'no-preference',
  });
  try {
    await wheelTo(page, 100);
    await growTail(page, 600);
    const control = page.locator('.chat-scroll-to-bottom');
    await control.waitFor();
    const entering = await control.evaluate((element) =>
      element.getAnimations().map((animation) => ({
        name: (animation as CSSAnimation).animationName,
        duration: animation.effect?.getComputedTiming().duration,
      })),
    );
    // On the fast motion token, whatever the kit sets it to.
    const fast = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.transitionDuration = 'var(--motion-fast)';
      document.body.append(probe);
      const value = getComputedStyle(probe).transitionDuration;
      probe.remove();
      return Number.parseFloat(value) * (value.endsWith('ms') ? 1 : 1000);
    });
    expect(fast).toBeGreaterThan(0);
    expect(entering).toEqual([
      { name: 'chat-scroll-to-bottom-in', duration: fast },
    ]);
    await expect
      .poll(() =>
        control.evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe('1');

    await shrinkTail(page);
    // Leaving: out of the reader's and the keyboard's reach at once, in the
    // page until its fade is over.
    await expect.poll(() => button(page).count()).toBe(0);
    const leaving = await control.evaluate((element) => ({
      leaving: element.hasAttribute('data-leaving'),
      hidden: element.getAttribute('aria-hidden'),
      tabIndex: (element as HTMLElement).tabIndex,
      pressable: getComputedStyle(element).pointerEvents,
    }));
    expect(leaving).toEqual({
      leaving: true,
      hidden: 'true',
      tabIndex: -1,
      pressable: 'none',
    });
    await control.waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each(['recovery', 'queued', 'wait'] as const)(
  '(390 touch) a %s card above the composer is never under it',
  async (notice) => {
    const { browser, page, errors } = await opened(PHONE, { touch: true });
    try {
      await wheelTo(page, 600);
      await button(page).waitFor();
      await setNotice(page, notice);
      const selector = {
        recovery: '.conversation-open-recovery',
        queued: '.queued-messages-presence',
        wait: '.session-history-controls',
      }[notice];
      const card = await page
        .locator(`.chat-dock__body > ${selector}`)
        .first()
        .boundingBox();
      expect(card, selector).not.toBeNull();
      const log = await box(page, '.chat-messages');
      const control = (await button(page).boundingBox())!;
      expect(overlaps(control, card!)).toBe(false);
      expect(control.y + control.height).toBeLessThanOrEqual(card!.y);
      // The same place in the transcript's corner.
      expect(control.y + control.height).toBeCloseTo(
        log.y + log.height - 4 - (54 - 44) / 2,
        1,
      );
      await shot(page, `390-touch-dock-dark-away-${notice}-card`);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([
  ['390 touch', PHONE, { touch: true }],
  ['1440', DESKTOP, {}],
] as const)(
  '(%s) a status row kept in the composer is below it, not under it',
  async (_label, viewport, options) => {
    const { browser, page, errors } = await opened(viewport, options);
    try {
      // This measures the corner itself: no transcript control may come
      // under it and lift it while the rows move.
      await page.addStyleTag({
        content:
          '.chat-messages :is(button, [role="button"], summary, a[href]) { visibility: hidden !important }',
      });
      await wheelTo(page, 600);
      await button(page).waitFor();
      const alone = (await button(page).boundingBox())!;
      const floating = await box(page, '.chat-messages');
      const lift = floating.y + floating.height - (alone.y + alone.height);
      // A next-turn notice has no surface: the row stays in the composer.
      await setNextTurn(page, true);
      await setStatus(page, 'working');
      const row = await box(page, '.chat-input__meta');
      const log = await box(page, '.chat-messages');
      const control = (await button(page).boundingBox())!;
      expect(row.y, 'the row is the composer’s').toBeGreaterThanOrEqual(
        log.y + log.height - 0.5,
      );
      expect(overlaps(control, row)).toBe(false);
      expect(
        overlaps(control, (await pill(page, 'working').boundingBox())!),
      ).toBe(false);
      // The same place in the transcript's corner as with no row.
      expect(log.y + log.height - (control.y + control.height)).toBeCloseTo(
        lift,
        1,
      );
      expect(control.x).toBe(alone.x);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('(1440, classic scrollbars) it is clear of the transcript’s scrollbar', async () => {
  const { browser, page, errors } = await opened(DESKTOP, {
    classicScrollbars: true,
  });
  try {
    await wheelTo(page, 600);
    await button(page).waitFor();
    const control = (await button(page).boundingBox())!;
    const content = await transcript(page).evaluate((element) => ({
      right: element.getBoundingClientRect().left + element.clientWidth,
      scrollbar: (element as HTMLElement).offsetWidth - element.clientWidth,
    }));
    expect(content.scrollbar).toBeGreaterThan(0);
    expect(control.x + control.width).toBeLessThanOrEqual(content.right);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('(390 touch) a composer that paints its frame over the status band does not paint over it', async () => {
  const { browser, page, errors } = await opened(PHONE, { touch: true });
  try {
    // Only prose under the corner here; see the step-aside test below.
    await wheelTo(page, 500);
    await button(page).waitFor();
    // What the appearance hooks let a person set on the composer surface.
    await page.addStyleTag({
      content:
        '[data-surface="composer"] { background-color: rgb(200, 0, 200) !important; }',
    });
    await setStatus(page, 'working');
    const control = (await button(page).boundingBox())!;
    const composer = await box(page, '.chat-dock__body > .chat-input');
    expect(composer.y, 'the composer reaches over the band').toBeLessThan(
      control.y,
    );
    // Painted above that frame: hiding it changes the pixels there.
    const clip = {
      x: control.x,
      y: control.y,
      width: control.width,
      height: control.height,
    };
    const shown = await page.screenshot({ clip });
    await page.addStyleTag({
      content: '.chat-scroll-to-bottom { visibility: hidden !important; }',
    });
    const covered = await page.screenshot({ clip });
    expect(shown.equals(covered), 'the frame does not paint over it').toBe(
      false,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('(390 touch) a menu the composer opens over that corner covers it', async () => {
  const { browser, page, errors } = await opened(PHONE, { touch: true });
  try {
    await wheelTo(page, 600);
    await button(page).waitFor();
    const control = (await button(page).boundingBox())!;
    // Where ComposerAnchoredPopup puts the composer's own menus (mentions,
    // commands, a status's details): fixed, one layer above the dock, inside
    // the composer.
    const topmost = await page.evaluate((rect) => {
      const menu = document.createElement('div');
      menu.dataset.menuProbe = 'true';
      Object.assign(menu.style, {
        position: 'fixed',
        zIndex: 'calc(var(--layer-dock, 9200) + 1)',
        left: `${rect.x - 40}px`,
        top: `${rect.y - 40}px`,
        width: `${rect.width + 60}px`,
        height: `${rect.height + 60}px`,
        background: 'var(--k-panel)',
      });
      document.querySelector('.chat-input__capsule')!.append(menu);
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      return hit === menu;
    }, control);
    expect(topmost).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/**
 * A control in a row of the transcript, as a code block's Copy is: in the
 * row's own flow, so it scrolls with it. Returns after the reader's wheel has
 * brought its top edge to `top` in the window.
 */
async function rowControlAt(
  page: Page,
  top: number,
  style: Record<string, string>,
) {
  const delta = await page.evaluate(
    ([edge, css]) => {
      const log = document.querySelector('.chat-messages')!;
      const view = log.getBoundingClientRect();
      document.querySelector('[data-row-control]')?.parentElement?.remove();
      // The first row the reader can bring to the bottom corner, so that
      // they are still far from the end with it there.
      const row = [...log.querySelectorAll('.chat-message-anchor')].find(
        (anchor) =>
          anchor.getBoundingClientRect().bottom - view.top + log.scrollTop >
          log.clientHeight,
      );
      if (!row) throw new Error('no row below the first screen');
      const line = document.createElement('div');
      Object.assign(line.style, {
        display: 'flex',
        justifyContent: 'flex-end',
        height: '44px',
      });
      const control = document.createElement('button');
      control.type = 'button';
      control.textContent = 'Copy';
      control.dataset.rowControl = 'true';
      Object.assign(control.style, { height: '44px', padding: '0' }, css);
      control.addEventListener('click', () => {
        control.dataset.pressed = 'true';
      });
      line.append(control);
      row.append(line);
      return control.getBoundingClientRect().top - (edge as number);
    },
    [top, style] as const,
  );
  await wheel(page, delta);
  // Past the wheel's input grace.
  await page.waitForTimeout(450);
  await frames(page);
}

// On a phone the reading column runs to the transcript's trailing gutter, so
// a row's trailing control ends where the button hangs. A wide window's
// column ends short of that gutter.
test.each([
  ['390 touch dock', PHONE, { touch: true }],
  [
    '390 touch chat workspace',
    PHONE,
    { touch: true, chatWorkspace: true, reducedMotion: 'no-preference' },
  ],
] as const)(
  '(%s) it rises above a control of the transcript under its corner, still offered, and settles once that control has scrolled clear',
  async (_name, viewport, options) => {
    const { browser, page, errors } = await opened(viewport, options);
    try {
      // Only the control this test places can be under the corner: the
      // fixture's own row controls keep their room and take no press.
      await page.addStyleTag({
        content:
          '.chat-messages :is(button, [role="button"], summary, a[href]):not([data-row-control]) { visibility: hidden !important }',
      });
      // From the start of the transcript, as far from the end as it goes.
      await wheel(page, -100_000);
      await page.waitForTimeout(450);
      await button(page).waitFor();
      await frames(page);
      const place = await box(page, '.chat-scroll-to-bottom');
      const yielding = () =>
        page.locator('.chat-scroll-to-bottom').getAttribute('data-yielding');
      const lifted = () =>
        page.locator('.chat-scroll-to-bottom').getAttribute('data-lifted');
      const opacity = () =>
        page
          .locator('.chat-scroll-to-bottom')
          .evaluate((element) => getComputedStyle(element).opacity);
      expect(await yielding()).toBeNull();
      expect(await lifted()).toBeNull();

      // A row's trailing control comes under it: 70px wide, ending at the
      // row's trailing edge, as a code block's Copy does.
      await rowControlAt(page, place.y - 4, { width: '70px' });
      const copy = await box(page, '[data-row-control]');
      expect(overlaps(copy, place), 'the control is under the corner').toBe(
        true,
      );
      await expect.poll(lifted).toBe('true');
      // Still the reader's way back: shown, named, and above the control.
      expect(await yielding()).toBeNull();
      await expect.poll(opacity).toBe('1');
      expect(await button(page).count()).toBe(1);
      await expect
        .poll(async () => (await box(page, '.chat-scroll-to-bottom')).y)
        .toBeLessThanOrEqual(copy.y - place.height);
      await button(page).evaluate(async (element) => {
        await Promise.all(
          element.getAnimations().map((motion) => motion.finished),
        );
      });
      const risen = await box(page, '.chat-scroll-to-bottom');
      await frames(page, 6);
      expect(await box(page, '.chat-scroll-to-bottom')).toEqual(risen);
      expect(risen.x, 'it rises straight up').toBe(place.x);
      expect(overlaps(copy, risen), 'it has left the control').toBe(false);
      // The whole of the control's target is its own.
      const owned = await page.evaluate(() => {
        const control = document.querySelector('[data-row-control]')!;
        const rect = control.getBoundingClientRect();
        // Inside its rounded corners.
        const points = [
          [rect.left + 6, rect.top + 6],
          [rect.right - 6, rect.top + 6],
          [rect.left + 6, rect.bottom - 6],
          [rect.right - 6, rect.bottom - 6],
          [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2],
        ];
        return points
          .map(([x, y]) => document.elementFromPoint(x, y))
          .filter((hit) => hit !== control)
          .map((hit) => `${hit?.tagName}.${hit?.className}`);
      });
      expect(owned).toEqual([]);
      // Pressed where the button used to stand over it: its trailing end.
      await page
        .locator('[data-row-control]')
        .click({ position: { x: copy.width - 6, y: copy.height / 2 } });
      expect(
        await page.locator('[data-row-control]').getAttribute('data-pressed'),
      ).toBe('true');
      expect(await distanceFromEnd(page)).toBeGreaterThan(
        scrollToBottomShowDistance(viewport.height),
      );

      // Scrolled clear of the corner: back, and it takes the press again.
      await wheel(page, place.height + 60);
      await frames(page);
      expect(
        overlaps(await box(page, '[data-row-control]'), place),
        'the control has left the corner',
      ).toBe(false);
      await expect.poll(lifted).toBeNull();
      expect(await yielding()).toBeNull();
      await expect.poll(opacity).toBe('1');
      await expect
        .poll(async () => (await box(page, '.chat-scroll-to-bottom')).y)
        .toBe(place.y);

      // A control as wide as the row loses a corner of its target to the
      // button and keeps the rest: the button stays.
      await rowControlAt(page, place.y - 4, { width: '100%' });
      expect(
        overlaps(await box(page, '[data-row-control]'), place),
        'the wide control is under the corner',
      ).toBe(true);
      await frames(page, 4);
      expect(await yielding()).toBeNull();
      expect(await lifted()).toBeNull();
      expect(await opacity()).toBe('1');
      await button(page).click();
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
