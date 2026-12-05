/**
 * @vitest-environment jsdom
 *
 * The engine page's layout, in a real engine at both widths: jsdom resolves no
 * layout, so the shared columns, the Runs through controls and the Advanced
 * disclosure are put into Chromium with the cascade-resolved app stylesheet and
 * measured. Desktop puts Details beside the main column; a phone stacks it
 * under, with nothing scrolling sideways and every target 44px tall.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../../../index.css',
  '../../page-layout.css',
  '../EngineRunsThrough.css',
  '../EnginePage.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div class="engine-page" id="page">
  <div class="page-columns" id="columns">
    <div class="page-columns__main" id="main">
      <section class="page-section engine-runs-through" id="runs">
        <div class="page-section__header"><div class="page-section__heading"><h2 class="page-section__title">Runs through</h2></div></div>
        <div class="page-section__body">
          <div class="engine-runs-through__controls" id="controls">
            <div><label class="editor-label" for="p">Provider</label><select id="p" class="editor-input"><option>Claude Code's own</option></select></div>
            <div><label class="editor-label" for="a">Account</label><select id="a" class="editor-input"><option>Personal Max</option></select></div>
          </div>
        </div>
      </section>
      <div class="provider-detail__advanced"><details id="advanced"><summary id="summary">Advanced</summary></details></div>
    </div>
    <aside class="page-columns__aside" id="aside">
      <section class="page-section" id="details">
        <div class="page-section__header"><div class="page-section__heading"><h2 class="page-section__title">Details</h2></div></div>
        <div class="page-section__body"><dl class="page-facts"><dt>Sign-in</dt><dd>Claude Code's own, on this computer</dd><dt>Models</dt><dd>3 · live</dd></dl></div>
      </section>
    </aside>
  </div>
</div>`;

async function measure(width: number, height: number) {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width, height } })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
    );
    return await page.evaluate(() => {
      const box = (selector: string) =>
        (
          document.querySelector(selector) as HTMLElement
        ).getBoundingClientRect();
      const main = box('#main');
      const aside = box('#aside');
      const controls = Array.from(
        document.querySelectorAll('#controls > div'),
      ).map((element) => element.getBoundingClientRect());
      return {
        sideBySide: aside.left >= main.right - 1 && aside.top < main.bottom,
        stacked: aside.top >= main.bottom - 1,
        asideWidth: aside.width,
        mainLeft: main.left,
        sidewaysScroll:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        selectsStack: controls[1].top >= controls[0].bottom - 1,
        selectsShareARow: Math.abs(controls[1].top - controls[0].top) < 2,
        summaryHeight: box('#summary').height,
        labelSize: parseFloat(
          getComputedStyle(document.querySelector('label') as Element).fontSize,
        ),
        labelTransform: getComputedStyle(
          document.querySelector('label') as Element,
        ).textTransform,
      };
    });
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)(
  'the engine page layout in a real engine',
  () => {
    test('at 1440px Details sits beside the main column, the selects share a row, and labels are sentence case', async () => {
      const desktop = await measure(1440, 900);
      expect(desktop.sideBySide).toBe(true);
      expect(desktop.asideWidth).toBeLessThanOrEqual(24 * 16 + 1);
      expect(desktop.selectsShareARow).toBe(true);
      expect(desktop.sidewaysScroll).toBe(false);
      // Not the kit's uppercase mono field label.
      expect(desktop.labelTransform).toBe('none');
    });

    test('at 390px the columns stack with Details under, the selects stack, nothing scrolls sideways and Advanced is a 44px target', async () => {
      const phone = await measure(390, 844);
      expect(phone.stacked).toBe(true);
      expect(phone.sideBySide).toBe(false);
      expect(phone.selectsStack).toBe(true);
      expect(phone.sidewaysScroll).toBe(false);
      expect(phone.summaryHeight).toBeGreaterThanOrEqual(44);
      // The cards start at the header's own edge, not 40px in.
      expect(phone.mainLeft).toBeLessThanOrEqual(16);
      expect(phone.labelSize).toBeGreaterThanOrEqual(12);
    });
  },
);
