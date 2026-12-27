/**
 * @vitest-environment jsdom
 *
 * Buttons and selects in rows line up. The rule that makes a button in a row
 * big enough for a finger used to hold on the desktop too, so "Delete…" was
 * 44px high and tightly set directly under a "Change" of 32px. jsdom resolves
 * neither media queries nor the cascade, so the real stylesheets and the real
 * markup are put into Chromium at both widths.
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
/** What a page's own stylesheet might bring along, after the shared ones. */
const OWN_STYLE =
  '.my-page__action { min-height: 26px; padding: 0.5rem 1rem; }';

const row = (id: string, control: string, classes = '') =>
  `<div class="page-row ${classes}" id="${id}"><div class="page-row__content"><div class="page-row__label">A row</div></div><div class="page-row__aside"><div class="page-row__control">${control}</div></div></div>`;
const button = (classes: string) =>
  `<button type="button" class="button button--secondary ${classes}">Delete…</button>`;

const MARKUP = `<section class="page-section"><div class="page-section__body">
${row('plain', button(''))}
${row('small', button('button--small'))}
${row('own-style', button('my-page__action'))}
${row('beside', button(''), 'page-row--control-inline')}
${row('beside-small', button('button--small'), 'page-row--control-inline')}
${row('select', '<div class="select"><select class="control control--select"><option>Ask first</option></select></div>')}
</div></section>`;
const ROWS = [
  'plain',
  'small',
  'own-style',
  'beside',
  'beside-small',
  'select',
] as const;

async function measure(width: number, finger = false) {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      ...(finger ? { hasTouch: true, isMobile: true } : {}),
    });
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}${OWN_STYLE}</style></head><body>${MARKUP}</body></html>`,
    );
    return await page.evaluate(
      (ids) =>
        ids.map((id) => {
          const root = document.getElementById(id)!;
          const control = root.querySelector('button, select')!;
          const box = control.getBoundingClientRect();
          const label = root
            .querySelector('.page-row__label')!
            .getBoundingClientRect();
          return {
            id,
            height: box.height,
            inset: getComputedStyle(control).paddingInlineStart,
            beside: box.top < label.bottom,
          };
        }),
      [...ROWS],
    );
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)('buttons in rows', () => {
  test('on a desktop they all have one height and one inset', async () => {
    const rows = await measure(1440);
    expect(rows.map(({ id, height }) => [id, height])).toEqual(
      ROWS.map((id) => [id, 32]),
    );
    expect(new Set(rows.map(({ inset }) => inset))).toEqual(new Set(['12px']));
  });

  test.each([320, 390, 1440])(
    'a finger has 44px on a touch screen %i px wide',
    async (width) => {
      for (const { id, height } of await measure(width, true))
        expect(height, id).toBeGreaterThanOrEqual(44);
    },
  );

  test('on a phone they are big enough to press, and stay beside their line where asked', async () => {
    const rows = await measure(390);
    for (const { id, height } of rows)
      expect(height, id).toBeGreaterThanOrEqual(44);
    expect(rows.filter(({ beside }) => beside).map(({ id }) => id)).toEqual([
      'beside',
      'beside-small',
    ]);
  });
});
