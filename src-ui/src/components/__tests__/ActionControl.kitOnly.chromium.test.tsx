/**
 * @vitest-environment jsdom
 *
 * The published SDK path: a host that loads the kit's token sheet and the
 * package's `action-control.css` and nothing of Station's `--st-*` roles (a
 * pane package, an embedding host). Every variant must stay readable at rest
 * and on hover from the kit tokens alone, in both of the kit's modes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  chromiumIsInstalled,
  chromiumRequired,
} from '../../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  'node_modules/@kontourai/ui/tokens/tokens.css',
  'packages/sdk/src/components/ActionControl.css',
]
  .map((path) => readFileSync(resolve(REPO_ROOT, path), 'utf8'))
  .join('\n');

const VARIANTS = ['primary', 'secondary', 'ghost', 'danger', 'link'] as const;

describe.skipIf(!chromiumAvailable)(
  'ActionControl with kit tokens alone, in a real engine',
  () => {
    test.each(['light', 'dark'] as const)(
      'every variant holds 4.5:1 at rest and on hover (%s)',
      async (mode) => {
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.setContent(
            `<!doctype html><html data-theme="${mode}"><head><style>${CSS}
              .button { transition: none !important; }
              body { margin: 0; padding: 24px; background: var(--k-panel); }
            </style></head><body>${VARIANTS.map(
              (variant) =>
                `<p><button class="button button--${variant}" id="${variant}">Label</button></p>`,
            ).join('')}</body></html>`,
          );
          // The host loads no role layer: prove it, or this tests nothing.
          expect(
            await page.evaluate(() =>
              getComputedStyle(document.documentElement)
                .getPropertyValue('--st-danger-ink')
                .trim(),
            ),
          ).toBe('');
          const measure = (id: string) =>
            page.locator(`#${id}`).evaluate((element) => {
              const ctx = Object.assign(document.createElement('canvas'), {
                width: 1,
                height: 1,
              }).getContext('2d', {
                willReadFrequently: true,
              }) as CanvasRenderingContext2D;
              const paint = (...layers: string[]) => {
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
              const style = getComputedStyle(element);
              const behind = paint(
                getComputedStyle(document.body).backgroundColor,
                style.backgroundColor,
              );
              const ink = paint(style.color);
              const [x, y] = [lum(ink), lum(behind)];
              return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
            });
          for (const variant of VARIANTS) {
            await page.mouse.move(600, 600);
            expect(
              await measure(variant),
              `${mode} ${variant} at rest`,
            ).toBeGreaterThanOrEqual(4.5);
            await page.locator(`#${variant}`).hover();
            expect(
              await measure(variant),
              `${mode} ${variant} on hover`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  },
);
