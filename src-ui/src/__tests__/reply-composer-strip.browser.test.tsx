/**
 * The reply composer's box is the composer and nothing else. An idle chat has
 * nothing above its draft; a status reaches up into room the transcript had
 * already kept, so the draft and the transcript's rows stay where they were;
 * a placeholder never sets the draft's height; and Scroll to bottom keeps one
 * place, the transcript's trailing corner on the status row's line, taking
 * none of the composer's room.
 *
 * The real ChatMessageList, ChatInputArea, ChatStatusPill and stylesheets in
 * Chromium, as the status-row tests have them. An appearance paints the
 * composer surface here, as a person's own can, so the PNGs show its box.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  DESKTOP,
  frames,
  PHONE,
  pill,
  rowTop,
  SMALL_PHONE,
  setStatus,
  settledAtTail,
  THEMES,
  tailFixture,
  transcript,
} from './transcript-tail-fixture';

const OUT = resolve('.kontourai/reply-composer-strip');
mkdirSync(OUT, { recursive: true });

// What the appearance hooks let a person set on the composer surface.
const PAINTED_COMPOSER =
  '[data-surface="composer"] { background-color: var(--k-panel) !important; border-radius: 16px; }';

const WIDTHS = [
  ['1440', DESKTOP],
  ['390', PHONE],
] as const;

type Box = { x: number; y: number; width: number; height: number };

async function box(page: Page, selector: string): Promise<Box> {
  const found = await page.locator(selector).first().boundingBox();
  expect(found, selector).not.toBeNull();
  return found!;
}

/** The bottom of the transcript's last content, its end's kept room aside. */
function lastContentBottom(page: Page) {
  return transcript(page).evaluate((log) => {
    const children = [...log.children].filter(
      (child) =>
        !child.matches('.chat-messages__status-room') &&
        child.getBoundingClientRect().height > 0,
    );
    return children.at(-1)!.getBoundingClientRect().bottom;
  });
}

async function readerLeavesTheEnd(page: Page) {
  const log = (await transcript(page).boundingBox())!;
  await page.mouse.move(log.x + log.width / 2, log.y + log.height / 2);
  await page.mouse.wheel(0, -300);
  await page.getByRole('button', { name: 'Scroll to bottom' }).waitFor();
  await frames(page);
}

/** The draft's box and whether its text, or its placeholder, overflows it. */
function draft(page: Page) {
  return page.locator('.chat-input textarea').evaluate((element) => {
    const field = element as HTMLTextAreaElement;
    const style = getComputedStyle(field);
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
      height: field.getBoundingClientRect().height,
      overflows: field.scrollHeight > field.clientHeight,
      placeholder: field.placeholder,
      placeholderWidth: canvas.measureText(field.placeholder).width,
      room:
        field.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight),
    };
  });
}

for (const [width, viewport] of WIDTHS) {
  for (const theme of THEMES) {
    const name = `(${width}, ${theme})`;
    const shot = (page: Page, state: string) =>
      page.screenshot({ path: `${OUT}/${width}-${theme}-${state}.png` });

    test(`${name} an idle composer's box is its draft, and a status reaches only into room the transcript kept`, async () => {
      const { browser, page, errors } = await tailFixture(viewport, {
        theme,
        chatWorkspace: true,
      });
      try {
        await settledAtTail(page);
        await page.addStyleTag({ content: PAINTED_COMPOSER });
        await frames(page);

        const idle = {
          composer: await box(page, '.chat-dock__body > .chat-input'),
          capsule: await box(page, '.chat-input__capsule'),
          log: await box(page, '.chat-messages'),
          row: await rowTop(page),
        };
        // Nothing of the composer above its draft: no band to paint.
        expect(idle.capsule.y - idle.composer.y, 'idle').toBeLessThanOrEqual(
          0.5,
        );
        expect(idle.composer.y).toBeGreaterThanOrEqual(
          idle.log.y + idle.log.height - 0.5,
        );
        await shot(page, 'idle');

        await setStatus(page, 'working');
        const working = {
          composer: await box(page, '.chat-dock__body > .chat-input'),
          capsule: await box(page, '.chat-input__capsule'),
          log: await box(page, '.chat-messages'),
          pill: (await pill(page, 'working').boundingBox())!,
        };
        // The draft and the transcript are where they were.
        expect(working.capsule).toEqual(idle.capsule);
        expect(working.log).toEqual(idle.log);
        expect(await rowTop(page)).toBeCloseTo(idle.row, 0);
        expect(working.pill.y + working.pill.height).toBeLessThanOrEqual(
          working.capsule.y + 0.5,
        );
        // What the composer paints over holds no message.
        expect(await lastContentBottom(page)).toBeLessThanOrEqual(
          Math.min(working.composer.y, working.pill.y) + 0.5,
        );
        if (width === '390') {
          // A phone's composer holds the status in its own frame.
          expect(working.composer.y).toBeLessThanOrEqual(working.pill.y);
          expect(working.composer.x).toBeLessThanOrEqual(working.pill.x);
        }
        await shot(page, 'working');

        await setStatus(page);
        expect(await box(page, '.chat-dock__body > .chat-input')).toEqual(
          idle.composer,
        );
        expect(await box(page, '.chat-messages')).toEqual(idle.log);
        expect(await rowTop(page)).toBeCloseTo(idle.row, 0);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    test(`${name} Scroll to bottom keeps the transcript's trailing corner, alone and beside a status, and takes no room from the composer`, async () => {
      const { browser, page, errors } = await tailFixture(viewport, {
        theme,
        chatWorkspace: true,
      });
      try {
        await settledAtTail(page);
        await page.addStyleTag({ content: PAINTED_COMPOSER });
        await frames(page);
        const idle = {
          composer: await box(page, '.chat-dock__body > .chat-input'),
          log: await box(page, '.chat-messages'),
        };
        await readerLeavesTheEnd(page);
        const button = page.getByRole('button', { name: 'Scroll to bottom' });
        // The floating status row's trailing edge: its box less its own
        // inline padding, where the row keeps the control's place.
        const trailingEdge = () =>
          page.locator('.chat-input__meta').evaluate((row) => {
            const style = getComputedStyle(row);
            return (
              row.getBoundingClientRect().right -
              Number.parseFloat(style.paddingRight)
            );
          });

        const alone = (await button.boundingBox())!;
        const log = await box(page, '.chat-messages');
        const capsule = await box(page, '.chat-input__capsule');
        // It took nothing: the transcript and the composer are as they were.
        expect(log).toEqual(idle.log);
        expect(await box(page, '.chat-dock__body > .chat-input')).toEqual(
          idle.composer,
        );
        expect(alone.y, 'inside the transcript').toBeGreaterThanOrEqual(log.y);
        expect(alone.y + alone.height).toBeLessThanOrEqual(
          log.y + log.height + 0.5,
        );
        expect(alone.y + alone.height).toBeLessThanOrEqual(capsule.y + 0.5);
        if (width === '390') {
          expect(alone.width).toBeGreaterThanOrEqual(44);
          expect(alone.height).toBeGreaterThanOrEqual(44);
        }
        await shot(page, 'reading');

        await setStatus(page, 'catching-up');
        const beside = (await button.boundingBox())!;
        const status = (await pill(page, 'catching-up').boundingBox())!;
        expect(beside, 'where it was').toEqual(alone);
        // Its gap past the row's trailing edge, on the status's centre line.
        expect(beside.x - (await trailingEdge())).toBeCloseTo(8, 0);
        expect(status.x + status.width).toBeLessThanOrEqual(beside.x);
        expect(status.y + status.height / 2).toBeCloseTo(
          beside.y + beside.height / 2,
          0,
        );
        expect(await box(page, '.chat-messages')).toEqual(idle.log);
        // A press at its centre reaches it.
        expect(
          await page.evaluate(
            ({ x, y }) =>
              document
                .elementFromPoint(x, y)
                ?.closest('.chat-scroll-to-bottom') !== null,
            { x: beside.x + beside.width / 2, y: beside.y + beside.height / 2 },
          ),
        ).toBe(true);

        // Reached from the keyboard, it shows a focus ring.
        await page.locator('.chat-input textarea').focus();
        for (let step = 0; step < 6; step += 1) {
          await page.keyboard.press('Shift+Tab');
          if (await button.evaluate((element) => element.matches(':focus')))
            break;
        }
        const ring = await button.evaluate((element) => {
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
        await shot(page, 'reading-status-focus');
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  }
}

for (const [width, viewport] of [...WIDTHS, ['320', SMALL_PHONE] as const]) {
  test(`(${width}) the placeholder is one whole line and does not set the draft's height`, async () => {
    const { browser, page, errors } = await tailFixture(viewport, {
      chatWorkspace: true,
    });
    try {
      await settledAtTail(page);
      const shipped = await draft(page);
      expect(shipped.placeholder).toMatch(/^Write a message/);
      // The words Station ships fit the field at this width.
      expect(shipped.placeholderWidth).toBeLessThanOrEqual(shipped.room);
      expect(shipped.overflows).toBe(false);

      // A sentence too long for any field: a wait or a refusal reads so.
      const long =
        'This conversation continues from its original workspace — start a new chat to work here, or draft a follow-up while this turn finishes… '.repeat(
          3,
        );
      const remeasure = async (step: number) => {
        await page.setViewportSize({
          width: viewport.width - step,
          height: viewport.height,
        });
        await frames(page);
      };
      await page
        .locator('.chat-input textarea')
        .evaluate(
          (field, text) => field.setAttribute('placeholder', text),
          long,
        );
      await remeasure(4);
      const hint = await draft(page);
      expect(hint.placeholderWidth).toBeGreaterThan(hint.room);
      expect(hint.height, 'a long hint leaves the height').toBe(shipped.height);
      // Kept to its line: nothing of it lies under the field's edge.
      expect(hint.overflows).toBe(false);
      await page.screenshot({ path: `${OUT}/${width}-long-placeholder.png` });

      // Where an engine wraps the hint anyway, the draft still is not sized
      // by it.
      await page.addStyleTag({
        content:
          '.chat-input textarea::placeholder { white-space: normal !important; }',
      });
      await remeasure(8);
      expect((await draft(page)).height, 'a wrapping hint').toBe(
        shipped.height,
      );

      if (width !== '1440') {
        // A phone's draft rests at one line while the reader is away.
        await page.addStyleTag({
          content:
            '.chat-input textarea::placeholder { white-space: nowrap !important; }',
        });
        await readerLeavesTheEnd(page);
        const resting = await draft(page);
        expect(resting.overflows).toBe(false);
        expect(resting.height).toBeLessThanOrEqual(shipped.height);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}
