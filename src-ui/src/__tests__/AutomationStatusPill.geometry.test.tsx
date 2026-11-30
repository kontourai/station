/**
 * @vitest-environment jsdom
 *
 * The automation page's status pill, measured in a real render.
 *
 * jsdom computes no layout and no cascade, so this renders the real
 * component to markup, puts it into Chromium with the page's and the list's
 * stylesheets resolved exactly as the app loads them (the list's last, which
 * is the order that once let its phone rule reach the pill), and asserts what
 * the browser computes: the pill's layout, its Active colour, its even
 * padding, and the dot each status draws. A later rule that overrode any of
 * these fails here, whatever spelling it used.
 */

import { resolve } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { AutomationStatusPill } from '../views/schedule/AutomationStatusPill';
import type { AutomationStatus } from '../views/schedule/automationRow';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../views/schedule/automation-page.css',
  '../views/schedule/automations-list.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

function page(theme: 'light' | 'dark', status: AutomationStatus): string {
  const pill = renderToStaticMarkup(<AutomationStatusPill status={status} />);
  return `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${css}</style></head><body>
    <h1>Daily repo digest${pill}</h1>
    <i id="space-2" style="display:block;width:var(--k-space-2)"></i>
    <i id="space-3" style="display:block;width:var(--k-space-3)"></i>
    <i id="positive" style="color:var(--k-positive)">x</i>
  </body></html>`;
}

async function measure(pg: Page) {
  return pg.evaluate(() => {
    const pill = document.querySelector('.automation-pill') as HTMLElement;
    const dot = pill.querySelector('.automations-row__status-dot') as Element;
    const style = getComputedStyle(pill);
    const dotStyle = getComputedStyle(dot);
    const px = (id: string) =>
      `${document.getElementById(id)!.getBoundingClientRect().width}px`;
    return {
      display: style.display,
      alignItems: style.alignItems,
      gap: style.columnGap,
      color: style.color,
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      width: pill.getBoundingClientRect().width,
      space2: px('space-2'),
      space3: px('space-3'),
      positive: getComputedStyle(document.getElementById('positive')!).color,
      dotBorderStyle: dotStyle.borderTopStyle,
      dotBackground: dotStyle.backgroundColor,
    };
  });
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// A run that requires a browser must fail without one, never skip to green.
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

describe.skipIf(!chromiumAvailable)(
  'the automation status pill, measured',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function measured(
      theme: 'light' | 'dark',
      status: AutomationStatus,
      width: number,
    ) {
      const pg = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await pg.setContent(page(theme, status));
        return await measure(pg);
      } finally {
        await pg.close();
      }
    }

    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1440, 390]) {
        test(`Active is an inline-flex pill with its gap, green text and even padding (${theme}, ${width}px)`, async () => {
          const m = await measured(theme, 'Active', width);
          expect(m.display).toBe('inline-flex');
          expect(m.alignItems).toBe('center');
          expect(m.gap).toBe(m.space2);
          expect(m.color).toBe(m.positive);
          // The list's phone rule must not reach the pill: both sides match.
          expect(m.paddingLeft).toBe(m.space3);
          expect(m.paddingRight).toBe(m.space3);
          // The dot is the list's filled green dot.
          expect(m.dotBorderStyle).toBe('none');
          expect(m.dotBackground).toBe(m.positive);
        });

        test(`Paused draws a solid ring and Missed a dashed one (${theme}, ${width}px)`, async () => {
          const paused = await measured(theme, 'Paused', width);
          const missed = await measured(theme, 'Missed', width);
          expect(paused.dotBorderStyle).toBe('solid');
          expect(missed.dotBorderStyle).toBe('dashed');
          // Rings, not filled dots: transparent inside, and never the green.
          for (const m of [paused, missed]) {
            expect(m.dotBackground).toBe('rgba(0, 0, 0, 0)');
            expect(m.dotBackground).not.toBe(m.positive);
          }
          // Neither is green: only Active takes the colour.
          expect(paused.color).not.toBe(paused.positive);
          expect(missed.color).not.toBe(missed.positive);
          // The pill keeps the same side padding at every width and status.
          expect(paused.paddingLeft).toBe(paused.paddingRight);
          expect(missed.paddingLeft).toBe(missed.paddingRight);
        });
      }
    }
  },
);
