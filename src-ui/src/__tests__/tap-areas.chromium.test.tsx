/**
 * @vitest-environment jsdom
 *
 * The tap-area measurement must itself be able to fail. These controls put
 * known layouts in front of it in a real engine: clean ones that must pass, and
 * defects that must fail, each with the message that names it.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  chromiumIsInstalled,
  chromiumRequired,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  measureTapAreas,
  tapAreaProblems,
} from '../../../tests/helpers/tap-areas';

const chromiumAvailable = chromiumIsInstalled(
  resolve(import.meta.dirname, '../../../'),
);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const BASE = `<style>
  html, body { margin: 0; }
  button.box { position: absolute; box-sizing: border-box; width: 44px; height: 44px;
    margin: 0; padding: 0; border: 0; background: #ccc; }
  p { margin: 0; font: 13px/1.5 sans-serif; }
  p a { position: relative; display: inline-flex; align-items: center; min-block-size: 44px;
    min-inline-size: 44px; color: #06c; }
</style>`;
const cell = 'position:absolute;background:#f00;';

async function measure(
  markup: string,
  selector = '.box, p a',
  deviceScaleFactor = 1,
) {
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({
        viewport: { width: 390, height: 600 },
        deviceScaleFactor,
      })
    ).newPage();
    await page.setContent(`${BASE}${markup}`);
    return await measureTapAreas(page, selector);
  } finally {
    await browser.close();
  }
}
async function problemsFor(markup: string, selector = '.box, p a') {
  return tapAreaProblems(await measure(markup, selector)).join('\n');
}
const button = (style: string, id = '') =>
  `<button class="box" ${id ? `id="${id}"` : ''} style="${style}">B</button>`;

describe.skipIf(!chromiumAvailable)(
  'the tap-area measurement, against known layouts (rounded cut-outs and an edge band of at most 0.55px excepted)',
  () => {
    describe('clean layouts pass', () => {
      test('a translated pseudo-element centres a 44px target on a compact button', async () => {
        const measured = await measure(`
          <style>.compact::after { content:""; position:absolute; left:50%; top:50%;
            width:44px; height:44px; transform:translate(-50%,-50%); }</style>
          <button class="box compact" style="left:60px;top:60px;width:30px;height:26px">Go</button>
        `);
        expect(measured.targets[0]?.region).toEqual({
          left: 53,
          right: 97,
          top: 51,
          bottom: 95,
        });
        expect(tapAreaProblems(measured)).toEqual([]);
      });

      test('two separate 44px buttons', async () => {
        expect(
          await problemsFor(
            button('left:40px;top:40px') + button('left:40px;top:92px'),
          ),
        ).toBe('');
      });

      test('a rounded button: its painted shape is the region, the corner cut-outs are not', async () => {
        expect(
          await problemsFor(
            button('left:40px;top:40px;border-radius:22px') +
              button('left:40px;top:92px;border-radius:12px / 6px'),
          ),
        ).toBe('');
      });

      test('fractional edges that Chromium rounds outward or inward', async () => {
        // Edges at 40.25 and 84.55 (rounded out), and a height ending at 84.4
        // (rounded in): hit up to the rounded edge, so the band is not tested.
        expect(
          await problemsFor(button('left:40.25px;top:40.4px;width:44.3px')),
        ).toBe('');
      });

      test('a button whose content is its own descendants', async () => {
        expect(
          await problemsFor(
            '<button class="box" style="left:40px;top:40px"><span style="display:block;width:100%;height:100%"><b style="display:block;width:100%;height:100%">x</b></span></button>',
          ),
        ).toBe('');
      });

      test('an inline link in a wrapped paragraph, once it is positioned', async () => {
        expect(
          await problemsFor(
            '<p><a href="#">Apps</a> finds screens built for one job and manages the ones you added to Station.</p>',
          ),
        ).toBe('');
      });
    });

    describe('defects fail', () => {
      test('a one-pixel overlap at a corner', async () => {
        const problems = await problemsFor(
          button('left:40px;top:40px') + button('left:83px;top:83px'),
        );
        expect(problems).toContain('areas overlap');
        expect(problems).toContain('has another action in front');
      });

      test('an inert element over a button interior', async () => {
        expect(
          await problemsFor(
            `${button('left:40px;top:40px')}<div style="${cell}left:47px;top:47px;width:8px;height:8px"></div>`,
          ),
        ).toContain('hit something that is not the action');
      });

      test('a one-pixel inert hairline through a button', async () => {
        expect(
          await problemsFor(
            `${button('left:40px;top:40px')}<div style="${cell}left:62px;top:40px;width:1px;height:44px"></div>`,
          ),
        ).toContain('hit something that is not the action');
      });

      test('a clipped fractional edge: clip-path inset(0 .5px 0 0) at a fractional left', async () => {
        // Right edge 84.25 rounds inward to 84; the clip removes 83.75 onward,
        // wider than the sub-pixel band, so a point just inside 84 misses.
        expect(
          await problemsFor(
            button('left:40.25px;top:40px;clip-path:inset(0 .5px 0 0)'),
          ),
        ).toContain('hit something that is not the action');
      });

      test.each([
        [
          'right',
          'polygon(0 0, 100% 0, 100% 20%, calc(100% - .4px) 20%, calc(100% - .4px) 80%, 100% 80%, 100% 100%, 0 100%)',
        ],
        [
          'bottom',
          'polygon(0 0, 100% 0, 100% 100%, 80% 100%, 80% calc(100% - .4px), 20% calc(100% - .4px), 20% 100%, 0 100%)',
        ],
        [
          'left',
          'polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 80%, .4px 80%, .4px 20%, 0 20%)',
        ],
        [
          'top',
          'polygon(0 0, 20% 0, 20% .4px, 80% .4px, 80% 0, 100% 0, 100% 100%, 0 100%)',
        ],
      ])(
        'a %s edge notched by 0.4px in its middle, where only the edge probes look',
        async (_edge, clip) => {
          // Whole-pixel box, so nothing is excused: 0.4px of dead edge, away
          // from the corners and from every pixel centre.
          expect(
            await problemsFor(button(`left:40px;top:40px;clip-path:${clip}`)),
          ).toContain('hit something that is not the action');
        },
      );

      test('a clipped whole-pixel edge on an inline link', async () => {
        expect(
          await problemsFor(
            '<p><a href="#" style="clip-path:inset(0 1px 0 0)">Apps</a> finds screens.</p>',
          ),
        ).toContain('hit something that is not the action');
      });

      test('an unselected button at the corner of a selected rounded button', async () => {
        // Only #sel owes a measurement; the small button is still an action in
        // front of it, whatever the selector says.
        const problems = await problemsFor(
          `${button('left:40px;top:40px;border-radius:6px', 'sel')}<button style="position:absolute;left:40px;top:40px;width:5px;height:5px;padding:0;border:0;z-index:1">x</button>`,
          '#sel',
        );
        expect(problems).toContain('has another action in front: x');
      });

      test('a rounded action with an inert cover, and another action underneath', async () => {
        // The cover sits inside the rounded button's painted shape. The tap
        // reaches neither the button nor the one below it, and the message
        // names the action underneath.
        const problems = await problemsFor(
          `${button('left:40px;top:40px', 'under')}${button('left:40px;top:40px;border-radius:22px;z-index:1', 'over')}<div style="${cell}left:58px;top:58px;width:6px;height:6px;z-index:2"></div>`,
          '#over',
        );
        expect(problems).toContain('has another action underneath: B');
      });

      test('an elliptical corner: the radius is resolved on both axes', async () => {
        // border-radius 22px / 1px leaves (40.5, 42.5) painted; a circle of
        // radius 22 would have cut it out.
        expect(
          await problemsFor(
            `${button('left:40px;top:40px;border-radius:22px / 1px')}<div style="${cell}left:40px;top:42px;width:1px;height:1px"></div>`,
          ),
        ).toContain('hit something that is not the action');
      });

      test('a parent pseudo-element over an inline link', async () => {
        const problems = await problemsFor(
          '<style>.wrap{position:relative}.wrap::after{content:"";position:absolute;left:0;top:0;width:44px;height:44px;}</style><p class="wrap"><a href="#">Apps</a> finds screens built for one job.</p>',
        );
        expect(problems).toContain('hit something that is not the action');
      });

      test('an unpositioned inline link in a wrapped paragraph loses its last pixel row and column', async () => {
        // The browser behaviour the landing\'s `position: relative` on its
        // foot-note links removes.
        const problems = await problemsFor(
          '<style>p a { position: static; }</style><p><a href="#">Apps</a> finds screens built for one job and manages the ones you added to Station.</p>',
        );
        expect(problems).toContain('hit something that is not the action');
      });
    });

    // Each of these is a stated limit of the helper, not a pass of the thing it
    // names. They pin the limit, so widening or narrowing it is a visible change.
    describe('documented limits', () => {
      test('limit: an obstruction in a rounded cut-out is not checked, even another action', async () => {
        // A circular button over a square one, a 4x4 inert cover wholly in the
        // circle's cut-out, only #over measured: reported clean by design.
        const problems = await problemsFor(
          `${button('left:40px;top:40px', 'under')}${button('left:40px;top:40px;border-radius:22px;z-index:1', 'over')}<div style="${cell}left:40px;top:40px;width:4px;height:4px;z-index:2"></div>`,
          '#over',
        );
        expect(problems).toBe('');
      });

      test('limit: a clip of .03px at a whole-pixel edge is inside the probe inset and is not seen', async () => {
        expect(
          await problemsFor(
            button('left:40px;top:40px;clip-path:inset(0 .03px 0 0)'),
          ),
        ).toBe('');
      });

      test('limit: the widest unseen strip, .5px at a right edge of 84.49 that rounds inward (the 0.55px bound)', async () => {
        expect(
          await problemsFor(
            button('left:40.49px;top:40px;clip-path:inset(0 .5px 0 0)'),
          ),
        ).toBe('');
      });

      test('beyond the bound is seen: .6px at the same right edge, and 1px at a whole-pixel edge', async () => {
        expect(
          await problemsFor(
            button('left:40.49px;top:40px;clip-path:inset(0 .6px 0 0)'),
          ),
        ).toContain('hit something that is not the action');
        expect(
          await problemsFor(
            button('left:40px;top:40px;clip-path:inset(0 1px 0 0)'),
          ),
        ).toContain('hit something that is not the action');
      });

      test('limit: overlap is by bounding rectangle, so rounded buttons with no painted overlap still report one', async () => {
        // Two 44px circles at (40,40) and (83,83): centres 60.8px apart, radii
        // summing to 44px, so nothing is painted twice. Their rectangles
        // overlap, and that is all that is reported.
        expect(
          await problemsFor(
            button('left:40px;top:40px;border-radius:50%') +
              button('left:83px;top:83px;border-radius:50%'),
          ),
        ).toBe('areas overlap: B / B');
      });
    });

    describe('unsupported forms throw instead of measuring wrongly', () => {
      test('a calc() radius', async () => {
        await expect(
          measure(button('left:40px;top:40px;border-radius:calc(50% - 1px)')),
        ).rejects.toThrow(/unsupported radius "calc\(50% - 1px\)"/);
      });

      test('a device pixel ratio other than 1', async () => {
        await expect(
          measure(button('left:40px;top:40px'), '.box', 2),
        ).rejects.toThrow('unsupported device pixel ratio');
      });

      test('simple px, % and two-value radii are supported', async () => {
        expect(
          await problemsFor(
            button('left:40px;top:40px;border-radius:50%') +
              button('left:40px;top:92px;border-radius:10px 4px / 3px 8px'),
          ),
        ).toBe('');
      });
    });
  },
);
