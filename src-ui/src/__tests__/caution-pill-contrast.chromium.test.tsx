/**
 * @vitest-environment jsdom
 *
 * #5781: the caution state chip draws its word in the kit caution the Home and
 * dock rows use, so "Cut off" has one warning colour. Measured in Chromium from
 * the real stylesheets and composited over the page, the panel and the raised
 * panel, because jsdom resolves no colour mixing: the kit caution as text on
 * the soft caution fill clears WCAG 1.4.3's 4.5:1 on every light and dark
 * surface. The SDK pill's warning keeps its own pair (`--warning-bg` /
 * `--warning-text`, which colours other surfaces too) and holds 4.5:1 as well.
 * If a kit or token change takes the kit caution under 4.5:1 anywhere, this
 * test fails before the chip does.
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
  test('on the light page the chip draws the kit caution, which clears 4.5:1 on the soft caution fill', async () => {
    const { chip, kitCaution, pill } = await measure('light');
    // Measured in Chromium (kit light): 5.05 page, 5.55 panel, 5.30 raised.
    expect(kitCaution['--k-bg']).toBeCloseTo(5.05, 1);
    expect(kitCaution['--k-panel']).toBeCloseTo(5.55, 1);
    expect(kitCaution['--k-panel-raised']).toBeCloseTo(5.3, 1);
    for (const surface of SURFACES) {
      expect(kitCaution[surface]).toBeGreaterThanOrEqual(4.5);
      // The chip is the kit caution word, not a darker ink of its own.
      expect({ surface, chip: chip[surface] }).toEqual({
        surface,
        chip: kitCaution[surface],
      });
      expect(pill[surface]).toBeGreaterThanOrEqual(4.5);
    }
  }, 60_000);

  test('in the dark theme the chip draws the kit caution too, and both it and the SDK pill clear 4.5:1', async () => {
    const { chip, kitCaution, pill } = await measure('dark');
    // Measured in Chromium (kit dark): 8.12 page, 7.31 panel, 6.66 raised.
    expect(kitCaution['--k-bg']).toBeCloseTo(8.12, 1);
    expect(kitCaution['--k-panel']).toBeCloseTo(7.31, 1);
    expect(kitCaution['--k-panel-raised']).toBeCloseTo(6.66, 1);
    for (const surface of SURFACES) {
      expect(chip[surface]).toBe(kitCaution[surface]);
      expect(pill[surface]).toBeGreaterThanOrEqual(4.5);
    }
  }, 60_000);
});
