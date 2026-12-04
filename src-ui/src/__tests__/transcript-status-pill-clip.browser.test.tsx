/**
 * The phone composer clips what overflows it, so the status pill that floats
 * over the transcript's end has to sit inside the composer's own box: a clip
 * that reached past its box by `overflow-clip-margin` drew the same picture but
 * left the pill outside the box that clips it, where the Gallery's hit-target
 * audit reads it as cut off (`hit-target:unreachable:button.chat-status-pill`,
 * the Agents sheet screens at 390).
 *
 * The real ChatInputArea, ChatStatusPill and stylesheets in Chromium, as the
 * status-row tests have them. The audit is the Gallery's own.
 */
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import {
  pill,
  setStatus,
  settledAtTail,
  THEMES,
  tailFixture,
  VIEWPORTS,
} from './transcript-tail-fixture';

const PHONES = VIEWPORTS.filter(([width]) => width !== '1440');

type Box = { top: number; bottom: number; left: number; right: number };

async function boxes(page: Page) {
  return page.evaluate(() => {
    const rect = (element: Element | null): Box | null => {
      if (!element) return null;
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const composer = document.querySelector('.chat-dock__body > .chat-input');
    const style = composer ? getComputedStyle(composer) : null;
    return {
      floats: document
        .querySelector('.chat-dock__body')
        ?.hasAttribute('data-status-floats'),
      composer: rect(composer),
      capsule: rect(document.querySelector('.chat-input__capsule')),
      pill: rect(document.querySelector('[data-chat-status-pill]')),
      overflow: style?.overflowY,
      clipMargin: style?.overflowClipMargin,
    };
  });
}

for (const [width, viewport] of PHONES) {
  for (const theme of THEMES) {
    const name = `(${width}, ${theme})`;

    test(`${name} the floating status pill sits inside the composer box that clips it`, async () => {
      const { browser, page, errors } = await tailFixture(viewport, { theme });
      try {
        await settledAtTail(page);
        await setStatus(page, 'working');
        const found = await boxes(page);
        expect(found.floats, 'the row floats over the transcript').toBe(true);
        expect(found.overflow, 'the composer still clips').toBe('clip');
        // No clip margin to reach past the box: the box holds the pill itself.
        expect(found.clipMargin).toBe('0px');
        const { composer, pill: shown, capsule } = found;
        expect(composer && shown && capsule).toBeTruthy();
        expect(shown!.top).toBeGreaterThanOrEqual(composer!.top);
        expect(shown!.bottom).toBeLessThanOrEqual(composer!.bottom);
        expect(shown!.left).toBeGreaterThanOrEqual(composer!.left);
        expect(shown!.right).toBeLessThanOrEqual(composer!.right);
        // It floats where it did: its bottom edge a gap above the draft.
        expect(shown!.bottom).toBeLessThanOrEqual(capsule!.top);
        expect(capsule!.top - shown!.bottom).toBeLessThanOrEqual(16);

        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        expect(
          audit.unreachableTargets.filter((target) => !target.offCanvas),
        ).toEqual([]);
        // And a press at its centre lands on it.
        const centre = (await pill(page, 'working').boundingBox())!;
        expect(
          await page.evaluate(
            ({ x, y }) =>
              document
                .elementFromPoint(x, y)
                ?.closest('[data-chat-status-pill]') !== null,
            { x: centre.x + centre.width / 2, y: centre.y + centre.height / 2 },
          ),
        ).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  }
}
