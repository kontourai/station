/**
 * @vitest-environment node
 *
 * The browser specs' shared contrast helper must read a translucent
 * `color-mix(in oklab, …, transparent)` fill the way the engine paints it:
 * Chromium reports that fill as `oklab(… / a)`, and a helper that throws on it
 * (or drops the alpha) stops every spec that measures a state chip, a danger
 * hover or a tinted row.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  backgroundPaint,
  contrastRatio,
} from '../../../tests/helpers/color-contrast';
import {
  chromiumIsInstalled,
  chromiumRequired,
} from '../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

describe.skipIf(!chromiumAvailable)(
  'color-contrast helper, in a real engine',
  () => {
    test('an oklab() and an oklch() fill keep their alpha and composite over the surface', async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.setContent(`<body style="margin:0;background:#ffffff">
        <div style="background:#e6e9ef;padding:8px">
          <span id="lab" style="display:inline-block;padding:4px;color:#5a1020;
            background:color-mix(in oklab, #c83b3b 13%, transparent)">Label</span>
          <span id="lch" style="display:inline-block;padding:4px;color:#5a1020;
            background:oklch(0.62 0.12 25 / 0.13)">Label</span>
          <span id="plain" style="display:inline-block;padding:4px;color:#5a1020">Label</span>
        </div></body>`);
        // What the engine paints, read back from pixels it composited itself.
        const painted = (id: string) =>
          page.evaluate((target) => {
            const element = document.getElementById(target) as HTMLElement;
            const ctx = document.createElement('canvas').getContext('2d', {
              willReadFrequently: true,
            }) as CanvasRenderingContext2D;
            const layers = [
              getComputedStyle(element.parentElement as HTMLElement)
                .backgroundColor,
              getComputedStyle(element).backgroundColor,
            ];
            ctx.canvas.width = ctx.canvas.height = 1;
            for (const color of layers) {
              ctx.fillStyle = color;
              ctx.fillRect(0, 0, 1, 1);
            }
            const ink = document.createElement('canvas').getContext('2d', {
              willReadFrequently: true,
            }) as CanvasRenderingContext2D;
            ink.canvas.width = ink.canvas.height = 1;
            ink.fillStyle = getComputedStyle(element).color;
            ink.fillRect(0, 0, 1, 1);
            const lin = (c: number) => {
              const v = c / 255;
              return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            };
            const lum = (d: Uint8ClampedArray) =>
              0.2126 * lin(d[0]!) + 0.7152 * lin(d[1]!) + 0.0722 * lin(d[2]!);
            const a = lum(ctx.getImageData(0, 0, 1, 1).data);
            const b = lum(ink.getImageData(0, 0, 1, 1).data);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          }, id);
        for (const id of ['lab', 'lch', 'plain']) {
          const measured = await contrastRatio(page.locator(`#${id}`));
          // Within 2%: the canvas composites in 8-bit steps, the helper in floats.
          const expected = await painted(id);
          expect(Math.abs(measured - expected) / expected, id).toBeLessThan(
            0.02,
          );
        }
        // The alpha survives: a 13% tint is not read as opaque.
        const paint = await backgroundPaint(page.locator('#lab'));
        expect(paint.color).toMatch(/^oklab\(/);
        expect(paint.alpha).toBeCloseTo(0.13, 2);
      } finally {
        await browser.close();
      }
    }, 60_000);
  },
);
