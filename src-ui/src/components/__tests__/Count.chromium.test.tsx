/**
 * @vitest-environment jsdom
 *
 * The Count looks as Chromium paints them from the real stylesheets, on
 * the three surfaces a count sits on (page, panel, raised panel), in the kit's
 * two modes and in the colour themes that rate lowest. jsdom resolves no colour
 * mixing, so the pill's tint is composited over what is really behind it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const THEMES_DIR = resolve(REPO_ROOT, 'src-ui/public/color-themes');
const CSS = [
  resolveCssImports(resolve(import.meta.dirname, '../../index.css')),
  resolveCssImports(resolve(import.meta.dirname, '../Count.css')),
  ...['catppuccin', 'gruvbox', 'rose-pine', 'tokyo-night'].map((family) =>
    readFileSync(resolve(THEMES_DIR, `${family}.css`), 'utf8'),
  ),
].join('\n');

/** The lowest-rated light flavors, and one dark one, plus the kit's own modes. */
const SCENARIOS = [
  { name: 'kit light', mode: 'light' },
  { name: 'kit dark', mode: 'dark' },
  {
    name: 'Catppuccin Latte',
    mode: 'light',
    family: 'catppuccin',
    flavor: 'latte',
  },
  {
    name: 'Rosé Pine Dawn',
    mode: 'light',
    family: 'rose-pine',
    flavor: 'dawn',
  },
  { name: 'Gruvbox light', mode: 'light', family: 'gruvbox', flavor: 'light' },
  {
    name: 'Tokyo Night Day',
    mode: 'light',
    family: 'tokyo-night',
    flavor: 'day',
  },
  {
    name: 'Tokyo Night Night',
    mode: 'dark',
    family: 'tokyo-night',
    flavor: 'night',
  },
] as const;

describe.skipIf(!chromiumAvailable)('Count in a real engine', () => {
  test.each(SCENARIOS)(
    'every look holds 4.5:1 on the page, panel and raised panel, and the quiet one has no fill ($name)',
    async (scenario) => {
      assertNoImportsSurvive(CSS);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.setContent(
          `<!doctype html><html><head><style>${CSS}</style></head><body>
            <div id="surface"><span class="count-pill" id="pill">12</span>
            <span class="count-pill count-pill--attention" id="attention">3</span>
            <span class="count-pill count-pill--danger" id="danger">3</span>
            <span class="count-pill count-pill--quiet" id="quiet">12</span></div>
          </body></html>`,
        );
        const result = await page.evaluate((s) => {
          const root = document.documentElement;
          root.dataset.theme = s.mode;
          if ('family' in s) {
            root.dataset.colorTheme = s.family;
            root.dataset.colorThemeFlavor = s.flavor;
          }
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
            0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
          const ratio = (a: number[], b: number[]) => {
            const x = lum(a);
            const y = lum(b);
            return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
          };
          const surface = document.getElementById('surface') as HTMLElement;
          const ratios: Record<string, number> = {};
          for (const token of ['--k-bg', '--k-panel', '--k-panel-raised']) {
            surface.style.background = `var(${token})`;
            const behind = getComputedStyle(surface).backgroundColor;
            for (const id of ['pill', 'attention', 'danger', 'quiet']) {
              const style = getComputedStyle(
                document.getElementById(id) as HTMLElement,
              );
              const under = paint([behind, style.backgroundColor]);
              ratios[`${id} on ${token}`] = ratio(paint([style.color]), under);
            }
          }
          const quiet = getComputedStyle(
            document.getElementById('quiet') as HTMLElement,
          );
          return {
            ratios,
            quietBackground: quiet.backgroundColor,
            quietSize: quiet.fontSize,
            quietWeight: quiet.fontWeight,
          };
        }, scenario);
        for (const [label, value] of Object.entries(result.ratios))
          expect(value, `${scenario.name}: ${label}`).toBeGreaterThanOrEqual(
            4.5,
          );
        // Quiet is a plain numeral: no fill, the 12px meta size, regular weight.
        expect(result.quietBackground).toBe('rgba(0, 0, 0, 0)');
        expect(result.quietSize).toBe('12px');
        expect(result.quietWeight).toBe('400');
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});
