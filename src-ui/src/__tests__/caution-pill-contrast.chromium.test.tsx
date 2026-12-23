/**
 * @vitest-environment jsdom
 *
 * #5781: why the caution state chip (and the SDK pill's warning, which paints
 * the same pair through `--warning-bg` / `--warning-text`) keeps its darker
 * caution ink instead of the kit caution the Home and dock rows use. Measured
 * in Chromium from the real stylesheets and composited over the page, the
 * panel and the raised panel, because jsdom resolves no colour mixing: the kit
 * caution as text on the soft caution fill falls under 4.5:1 on the light
 * page, so moving the chip onto it would fail WCAG 1.4.3 there. The chip's
 * own ink holds 4.5:1 everywhere. If a kit or token change lifts the light
 * page ratio to 4.5:1, this test fails and the chip can move to the kit
 * caution.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = ['../index.css', '../components/StatusChip.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const SURFACES = ['--k-bg', '--k-panel', '--k-panel-raised'] as const;
type Ratios = Record<(typeof SURFACES)[number], number>;

/** Text-on-fill ratios for the chip as drawn and with the kit caution word. */
async function measure(
  mode: 'light' | 'dark',
): Promise<{ chip: Ratios; kitCaution: Ratios; pill: Ratios }> {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<!doctype html><html data-theme="${mode}"><head><style>${CSS}</style></head><body>
        <div id="surface">
          <span id="chip" class="status-pill status-pill--caution">Cut off</span>
          <span id="kit" class="status-pill status-pill--caution" style="color: var(--k-caution)">Cut off</span>
          <span id="pill" style="background: var(--warning-bg); color: var(--warning-text)">Cut off</span>
        </div>
      </body></html>`,
    );
    const ratios = await page.evaluate(
      (surfaces: string[]) => {
        const ctx = Object.assign(document.createElement('canvas'), {
          width: 1,
          height: 1,
        }).getContext('2d', {
          willReadFrequently: true,
        }) as CanvasRenderingContext2D;
        const paint = (layers: string[]) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const color of layers) {
            ctx.fillStyle = '#000';
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
          }
          return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const lin = (c: number) => {
          const v = c / 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        const lum = ([r, g, b]: number[]) =>
          0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
        const ratio = (a: number[], b: number[]) => {
          const x = lum(a);
          const y = lum(b);
          return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        };
        const surface = document.getElementById('surface') as HTMLElement;
        const rate = (id: string) => {
          const element = document.getElementById(id) as HTMLElement;
          const out: Record<string, number> = {};
          for (const token of surfaces) {
            surface.style.background = `var(${token})`;
            const behind = getComputedStyle(surface).backgroundColor;
            const style = getComputedStyle(element);
            const fill = paint([behind, style.backgroundColor]);
            const ink = paint([behind, style.backgroundColor, style.color]);
            out[token] = Math.round(ratio(ink, fill) * 100) / 100;
          }
          return out;
        };
        return {
          chip: rate('chip'),
          kitCaution: rate('kit'),
          pill: rate('pill'),
        };
      },
      [...SURFACES],
    );
    return ratios as { chip: Ratios; kitCaution: Ratios; pill: Ratios };
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)('the caution chip’s word colour', () => {
  test('the kit caution on the soft caution fill measures under 4.5:1 on the light page, so the chip keeps its own ink', async () => {
    const { chip, kitCaution, pill } = await measure('light');
    // Measured in Chromium 160 (kit light): 4.45 page, 4.85 panel, 4.68 raised.
    expect(kitCaution['--k-bg']).toBeCloseTo(4.45, 1);
    expect(kitCaution['--k-bg']).toBeLessThan(4.5);
    expect(kitCaution['--k-panel']).toBeCloseTo(4.85, 1);
    expect(kitCaution['--k-panel-raised']).toBeCloseTo(4.68, 1);
    for (const surface of SURFACES) {
      expect({ surface, chip: chip[surface] >= 4.5 }).toEqual({
        surface,
        chip: true,
      });
      // The SDK pill's warning paints the chip's own pair.
      expect(pill[surface]).toBe(chip[surface]);
    }
  }, 60_000);

  test('in the dark theme the kit caution clears 4.5:1 everywhere, and the chip’s ink still does too', async () => {
    const { chip, kitCaution, pill } = await measure('dark');
    // Measured in Chromium 160 (kit dark): 8.12 page, 7.31 panel, 6.66 raised.
    expect(kitCaution['--k-bg']).toBeCloseTo(8.12, 1);
    expect(kitCaution['--k-panel']).toBeCloseTo(7.31, 1);
    expect(kitCaution['--k-panel-raised']).toBeCloseTo(6.66, 1);
    for (const surface of SURFACES) {
      expect(chip[surface]).toBeGreaterThanOrEqual(4.5);
      expect(pill[surface]).toBe(chip[surface]);
    }
  }, 60_000);
});
