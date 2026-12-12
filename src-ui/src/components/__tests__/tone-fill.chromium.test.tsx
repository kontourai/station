/**
 * @vitest-environment jsdom
 *
 * Contrast on a tone's soft fill, in both themes, in a real engine: jsdom
 * resolves no colour mixing, so the callout and the pill are put into Chromium
 * with the cascade-resolved app stylesheet and each fill is composited over
 * what is really behind it.
 */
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

const CSS = ['../../index.css', '../PageCallout.css', '../StatusChip.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div id="panel" style="background: var(--k-panel); padding: 16px">
  <section class="page-callout page-callout--warning page-callout--filled" id="warn"><div class="page-callout__text"><h2 class="page-callout__title">3 things need you</h2><div class="page-callout__body">Cursor couldn't start.</div></div></section>
  <section class="page-callout page-callout--positive page-callout--filled" id="pos"><div class="page-callout__text"><h2 class="page-callout__title">Ready to go.</h2><div class="page-callout__body">You can start a chat now.</div></div></section>
  <section class="page-callout page-callout--info" id="plain"><div class="page-callout__text"><p class="page-callout__title">Info</p><div class="page-callout__body">Body sentence.</div></div></section>
  <span class="status-pill status-pill--neutral" id="neutral"><span class="status-pill__dot"></span>Off</span>
  <span class="status-pill status-pill--positive" id="positive"><span class="status-pill__dot"></span>Signed in</span>
  <span class="status-pill status-pill--caution" id="caution"><span class="status-pill__dot"></span>Needs you</span>
  <span class="status-pill status-pill--negative" id="negative"><span class="status-pill__dot"></span>Check failed</span>
</div>`;

describe.skipIf(!chromiumAvailable)(
  'tone fills in a real engine, in both themes',
  () => {
    test.each(['light', 'dark'] as const)(
      'a callout body holds 4.5:1 on its soft fill with no border, and the neutral pill is visible (%s)',
      async (theme) => {
        assertNoImportsSurvive(CSS);
        const browser = await chromium.launch();
        try {
          const page = await (
            await browser.newContext({ viewport: { width: 800, height: 600 } })
          ).newPage();
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
          );
          const result = await page.evaluate(() => {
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
            const chain = (element: Element) => {
              const layers: string[] = [];
              for (
                let node: Element | null = element;
                node;
                node = node.parentElement
              ) {
                const bg = getComputedStyle(node).backgroundColor;
                if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent')
                  layers.unshift(bg);
              }
              return layers;
            };
            const text = (selector: string) => {
              const element = document.querySelector(selector) as Element;
              const behind = paint(chain(element));
              const ink = paint([
                ...chain(element),
                getComputedStyle(element).color,
              ]);
              return ratio(ink, behind);
            };
            const panel = paint(
              chain(document.querySelector('#panel') as Element),
            );
            const fill = (selector: string) =>
              ratio(
                paint(chain(document.querySelector(selector) as Element)),
                panel,
              );
            return {
              warnBody: text('#warn .page-callout__body'),
              posBody: text('#pos .page-callout__body'),
              plainBody: text('#plain .page-callout__body'),
              plainBorder: getComputedStyle(
                document.querySelector('#plain') as Element,
              ).borderTopWidth,
              warnBorder: getComputedStyle(
                document.querySelector('#warn') as Element,
              ).borderTopWidth,
              neutralFill: fill('#neutral'),
              positiveFill: fill('#positive'),
              neutralText: text('#neutral'),
              negativeFill: fill('#negative'),
              negativeBackground: getComputedStyle(
                document.querySelector('#negative') as Element,
              ).backgroundColor,
              cautionBackground: getComputedStyle(
                document.querySelector('#caution') as Element,
              ).backgroundColor,
              negativeDot: getComputedStyle(
                document.querySelector(
                  '#negative .status-pill__dot',
                ) as Element,
              ).backgroundColor,
              cautionDot: getComputedStyle(
                document.querySelector('#caution .status-pill__dot') as Element,
              ).backgroundColor,
              negativeText: text('#negative'),
            };
          });
          expect(result.warnBody, 'warning fill body').toBeGreaterThanOrEqual(
            4.5,
          );
          expect(result.posBody, 'positive fill body').toBeGreaterThanOrEqual(
            4.5,
          );
          // The neutral pill reads as a pill: its fill is as visible as most of
          // the positive one (1.2 to 1.3), not the 1.04 to 1.08 of a flat panel.
          expect(result.neutralFill, 'neutral pill fill').toBeGreaterThan(1.15);
          expect(
            result.neutralText,
            'neutral pill text',
          ).toBeGreaterThanOrEqual(4.5);
          expect(result.positiveFill).toBeGreaterThan(1.15);
          // Red has stopped working, and is not amber: its own fill and dot.
          expect(result.negativeBackground).not.toBe(result.cautionBackground);
          expect(result.negativeDot).not.toBe(result.cautionDot);
          // A visible fill, and ink that holds 4.5:1.
          expect(result.negativeFill, 'negative pill fill').toBeGreaterThan(
            1.15,
          );
          expect(
            result.negativeText,
            'negative pill text',
          ).toBeGreaterThanOrEqual(4.5);
          // Every callout is a soft fill with no border, and its body holds the
          // same 4.5:1, whether or not the caller passes `filled`.
          expect(result.plainBody, 'info fill body').toBeGreaterThanOrEqual(
            4.5,
          );
          expect(result.plainBorder).toBe('0px');
          expect(result.warnBorder).toBe('0px');
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  },
);
