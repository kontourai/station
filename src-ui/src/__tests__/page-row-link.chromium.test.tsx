/**
 * @vitest-environment jsdom
 *
 * The linked row's chevron, in a real engine: it is drawn on a desktop row with
 * no fix and gone on a phone, where the whole row taps. jsdom resolves no
 * media queries, so the row is put into Chromium with the cascade-resolved
 * stylesheet.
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

const CSS = ['../index.css', '../views/page-layout.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const MARKUP = `
<div id="list" style="width: 100%">
  <div class="page-row page-row--linked" id="plain">
    <div class="page-row__content"><div class="page-row__heading"><div class="page-row__label page-row__label--rich"><a class="inline-link page-row__link" href="#">Fine</a></div></div></div>
    <div class="page-row__aside"><div class="page-row__status">Ready</div><span class="page-row__chevron" aria-hidden="true">&gt;</span></div>
  </div>
</div>`;

async function chevronDisplay(width: number): Promise<string> {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width, height: 800 } })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
    );
    return await page.evaluate(
      () =>
        getComputedStyle(
          document.querySelector('#plain .page-row__chevron') as Element,
        ).display,
    );
  } finally {
    await browser.close();
  }
}

async function focusRing(): Promise<{ link: string; row: string }> {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width: 1440, height: 800 } })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body>${MARKUP}</body></html>`,
    );
    await page.keyboard.press('Tab');
    return await page.evaluate(() => {
      const link = document.querySelector('#plain .page-row__link') as Element;
      return {
        link: getComputedStyle(link).outlineStyle,
        row: getComputedStyle(link, '::after').outlineStyle,
      };
    });
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)('the linked row focus ring', () => {
  test('is drawn around the whole row, and not a second time on the title words', async () => {
    const ring = await focusRing();
    expect(ring.row).not.toBe('none');
    expect(ring.link).toBe('none');
  }, 60_000);
});

describe.skipIf(!chromiumAvailable)('the linked row chevron', () => {
  test('is drawn on desktop', async () => {
    expect(await chevronDisplay(1440)).not.toBe('none');
  }, 60_000);

  test('is not drawn on a phone', async () => {
    expect(await chevronDisplay(390)).toBe('none');
  }, 60_000);
});
