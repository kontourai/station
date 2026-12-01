/**
 * @vitest-environment jsdom
 *
 * The Providers rows in a real engine, where layout is decided: a supported
 * 256-character account label stays inside its column with an ellipsis and
 * leaves every allowance bar and its words on screen at 360 and 390px; and a
 * tap anywhere on a linked row, in its aside included, reaches the row's link
 * while the fix button keeps its own target.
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

const CSS = [
  '../index.css',
  '../views/page-layout.css',
  '../views/providers/ProvidersPage.css',
  '../components/AllowanceMeter.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const LONG_LABEL = 'A'.repeat(256);

const ACCOUNT = (label: string, left: number) => `
  <li class="provider-account">
    <span class="provider-account__name" title="${label}">${label}</span>
    <meter class="allowance-meter" min="0" max="100" value="${left}"></meter>
    <span class="provider-account__left">${left}% left · resets Thu</span>
  </li>`;

const MARKUP = `
<div id="page" style="padding: 16px; box-sizing: border-box">
  <div class="page-group__list" id="card" style="padding: 16px">
    <div class="page-row page-row--linked" id="row">
      <div class="page-row__content">
        <div class="page-row__heading"><div class="page-row__label page-row__label--rich"><a class="inline-link page-row__link" href="#row" id="link">Claude subscription</a></div></div>
        <div class="page-row__description">Signed in through Claude Code</div>
        <ul class="provider-accounts" id="accounts">
          ${ACCOUNT(LONG_LABEL, 62)}
          ${ACCOUNT('Work', 91)}
        </ul>
      </div>
      <div class="page-row__aside" id="aside"><div class="page-row__status" id="status">Signed in</div><span class="page-row__chevron" aria-hidden="true">&gt;</span></div>
    </div>
    <div class="page-row page-row--linked" id="fixrow">
      <div class="page-row__content"><div class="page-row__heading"><div class="page-row__label page-row__label--rich"><a class="inline-link page-row__link" href="#fixrow" id="fixlink">Z.AI</a></div></div></div>
      <div class="page-row__aside"><div class="page-row__status">Check failed</div><div class="page-row__control"><button type="button" id="fix">Update key</button></div></div>
    </div>
  </div>
</div>`;

async function inPage<T>(
  width: number,
  height: number,
  run: () => T,
): Promise<T> {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({
        viewport: { width, height },
        hasTouch: width < 600,
      })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body style="margin:0">${MARKUP}</body></html>`,
    );
    return await page.evaluate(run);
  } finally {
    await browser.close();
  }
}

describe.skipIf(!chromiumAvailable)(
  'a long account label (review finding 6)',
  () => {
    test.each([360, 390])(
      'is cut with an ellipsis and keeps every bar and its words on screen at %ipx',
      async (width) => {
        const result = await inPage(width, 800, () => {
          const grid = document.querySelector('#accounts') as HTMLElement;
          const box = grid.getBoundingClientRect();
          const rows = [...grid.querySelectorAll('.provider-account')];
          const inside = (el: Element) => {
            const r = el.getBoundingClientRect();
            return r.left >= box.left - 1 && r.right <= box.right + 1;
          };
          const name = grid.querySelector(
            '.provider-account__name',
          ) as HTMLElement;
          return {
            overflow: grid.scrollWidth - grid.clientWidth,
            page: document.documentElement.scrollWidth - window.innerWidth,
            meters: rows.map((row) => {
              const meter = row.querySelector('meter') as Element;
              const text = row.querySelector(
                '.provider-account__left',
              ) as Element;
              return {
                meterInside: inside(meter),
                meterWidth: Math.round(meter.getBoundingClientRect().width),
                textInside: inside(text),
                textWidth: Math.round(text.getBoundingClientRect().width),
              };
            }),
            ellipsis: getComputedStyle(name).textOverflow,
            clipped: name.scrollWidth > name.clientWidth,
            title: name.getAttribute('title')?.length,
          };
        });
        expect(result.overflow).toBeLessThanOrEqual(1);
        expect(result.page).toBeLessThanOrEqual(0);
        for (const row of result.meters) {
          expect(row.meterInside).toBe(true);
          expect(row.meterWidth).toBeGreaterThanOrEqual(40);
          expect(row.textInside).toBe(true);
          expect(row.textWidth).toBeGreaterThan(40);
        }
        expect(result.ellipsis).toBe('ellipsis');
        expect(result.clipped).toBe(true);
        expect(result.title).toBe(256);
      },
      60_000,
    );
  },
);

describe.skipIf(!chromiumAvailable)(
  'the whole row is one link target (review finding 7)',
  () => {
    test.each([390, 1440])(
      "a tap on the aside's status or its empty space opens the row, and the fix button stays its own target at %ipx",
      async (width) => {
        const hits = await inPage(width, 900, () => {
          const at = (el: Element, dx = 0.5, dy = 0.5) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(
              r.left + r.width * dx,
              r.top + r.height * dy,
            );
            return {
              id: hit?.id ?? hit?.className ?? null,
              viaLink: Boolean(hit?.closest('.page-row__link')),
              button: Boolean(hit?.closest('button')),
            };
          };
          const aside = document.querySelector('#aside') as Element;
          const asideBox = aside.getBoundingClientRect();
          return {
            status: at(document.querySelector('#status') as Element),
            asideEmpty: at(aside, 0.5, 0.9),
            asideInViewport:
              asideBox.top >= 0 && asideBox.bottom <= window.innerHeight,
            fix: at(document.querySelector('#fix') as Element),
            fixRowLink: at(document.querySelector('#fixlink') as Element),
          };
        });
        expect(hits.asideInViewport).toBe(true);
        expect(hits.status.viaLink).toBe(true);
        expect(hits.asideEmpty.viaLink).toBe(true);
        // The fix button is its own target, not the row link.
        expect(hits.fix.button).toBe(true);
        expect(hits.fix.viaLink).toBe(false);
        expect(hits.fixRowLink.viaLink).toBe(true);
      },
      60_000,
    );
  },
);
