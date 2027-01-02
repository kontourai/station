/**
 * @vitest-environment jsdom
 *
 * Render the automation page's real status chip and styles in Chromium.
 * The list stylesheet also loads here because its phone grid rules must
 * leave the title's status readable at either viewport.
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
  '../components/StatusChip.css',
  '../components/status/live-status.css',
  '../views/schedule/automation-page.css',
  '../views/schedule/automations-list.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

function page(
  theme: 'light' | 'dark',
  status: AutomationStatus,
  waiting: boolean,
): string {
  const pill = renderToStaticMarkup(
    <AutomationStatusPill status={status} waiting={waiting} />,
  );
  return `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${css}</style></head><body>
    <h1>Daily repo digest${pill}</h1>
    <i id="space-2" style="display:block;width:var(--k-space-2)"></i>
    <i id="gap" style="display:block;width:calc(var(--k-space-1) * 1.5)"></i>
    <i id="positive" style="color:var(--st-success)">x</i>
    <i id="accent" style="color:var(--accent-primary)">x</i>
    <i id="positive-ink" style="color:var(--st-success-ink)">x</i>
  </body></html>`;
}

async function measure(pg: Page) {
  return pg.evaluate(() => {
    const pill = document.querySelector(
      '.automation-page__state',
    ) as HTMLElement;
    const dot = pill.querySelector('[aria-hidden=true]') as Element;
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
      fontSize: Number.parseFloat(style.fontSize),
      space2: px('space-2'),
      expectedGap: px('gap'),
      positiveInk: getComputedStyle(document.getElementById('positive-ink')!)
        .color,
      positive: getComputedStyle(document.getElementById('positive')!).color,
      accent: getComputedStyle(document.getElementById('accent')!).color,
      mark: dot.getAttribute('data-kind'),
      markColor: dotStyle.color,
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
      waiting = false,
    ) {
      const pg = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await pg.setContent(page(theme, status, waiting));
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
          expect(m.gap).toBe(m.expectedGap);
          expect(m.color).toBe(m.positiveInk);
          expect(m.fontSize).toBeGreaterThanOrEqual(11);
          // The list's phone rule must not reach the pill: both sides match.
          expect(m.paddingLeft).toBe(m.space2);
          expect(m.paddingRight).toBe(m.space2);
          // Active draws the filled success dot.
          expect(m.dotBorderStyle).toBe('none');
          expect(m.dotBackground).toBe(m.positive);
        });

        test(`what waits for the person takes the accent and the "!" (${theme}, ${width}px)`, async () => {
          for (const m of [
            await measured(theme, 'Needs a decision', width),
            await measured(theme, 'Running', width, true),
          ]) {
            expect(m.mark).toBe('needs-you');
            expect(m.markColor).toBe(m.accent);
            expect(m.paddingLeft).toBe(m.paddingRight);
          }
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
          expect(paused.color).not.toBe(paused.positiveInk);
          expect(missed.color).not.toBe(missed.positiveInk);
          // The pill keeps the same side padding at every width and status.
          expect(paused.paddingLeft).toBe(paused.paddingRight);
          expect(missed.paddingLeft).toBe(missed.paddingRight);
        });
      }
    }
  },
);
