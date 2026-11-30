/**
 * @vitest-environment jsdom
 *
 * The tap-area measurement must itself be able to fail. These controls put
 * known defects in front of it in a real engine: a one-pixel overlap at a
 * corner, and an inert element laid over a button's interior. A clean pair, and
 * a pair of rounded buttons whose corners show the page behind, must pass.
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
  button { position: absolute; box-sizing: border-box; width: 44px; height: 44px;
    margin: 0; padding: 0; border: 0; background: #ccc; }
</style>`;

async function problemsFor(markup: string) {
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width: 390, height: 600 } })
    ).newPage();
    await page.setContent(`${BASE}${markup}`);
    return tapAreaProblems(await measureTapAreas(page, 'button'));
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)(
  'the tap-area measurement, against known layouts',
  () => {
    test('two separate 44px buttons pass', async () => {
      expect(
        await problemsFor(
          '<button style="left:40px;top:40px">One</button><button style="left:40px;top:92px">Two</button>',
        ),
      ).toEqual([]);
    });

    test('rounded corners that show the page behind are allowed', async () => {
      expect(
        await problemsFor(
          '<button style="left:40px;top:40px;border-radius:22px">One</button><button style="left:40px;top:92px;border-radius:12px">Two</button>',
        ),
      ).toEqual([]);
    });

    test('a one-pixel overlap at a corner fails', async () => {
      const problems = await problemsFor(
        '<button style="left:40px;top:40px">One</button><button style="left:83px;top:83px">Two</button>',
      );
      expect(problems.join('\n')).toContain('areas overlap: One / Two');
      expect(problems.join('\n')).toContain('go to another action');
    });

    test('an inert element over a button interior fails', async () => {
      const problems = await problemsFor(
        '<button style="left:40px;top:40px">One</button><div style="position:absolute;left:47px;top:47px;width:8px;height:8px;background:#f00"></div>',
      );
      expect(problems.join('\n')).toContain('hit something inert');
    });

    test('a one-pixel inert hairline through a button fails', async () => {
      // Sampling every few pixels would step over it.
      const problems = await problemsFor(
        '<button style="left:40px;top:40px">One</button><div style="position:absolute;left:62px;top:40px;width:1px;height:44px;background:#f00"></div>',
      );
      expect(problems.join('\n')).toContain('hit something inert');
    });

    test('a rounded corner with another action underneath fails', async () => {
      // The top button's corner shows the page behind it, but a second button
      // sits there: a tap in that corner reaches the second one.
      const problems = await problemsFor(
        '<button style="left:40px;top:40px">Under</button><button style="left:40px;top:40px;border-radius:22px;background:#999;z-index:1;pointer-events:none">Over</button>',
      );
      expect(problems.length).toBeGreaterThan(0);
    });
  },
);
