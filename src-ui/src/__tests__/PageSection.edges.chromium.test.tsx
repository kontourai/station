/**
 * @vitest-environment jsdom
 *
 * A card's title and what stands under it share one left edge, and a command in
 * the header ends where the rows end. jsdom computes no layout, so the real
 * components are measured in Chromium with the cascade-resolved stylesheets.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { PageRow } from '../components/PageRow';
import { PageSection } from '../components/PageSection';
import { Empty, ErrorState } from '../components/state';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../views/page-layout.css',
  '../components/state/state-family.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const LONG =
  'Quarterly planning review for the mobile checkout and payments flow';

function cards() {
  const { container, unmount } = render(
    <>
      <PageSection title={LONG} actions={<button type="button">Change</button>}>
        <PageRow title="Folder" control={<button type="button">Open</button>} />
      </PageSection>
      <PageSection title="Library">
        <Empty variant="compact" label="This Library is empty" />
      </PageSection>
      <PageSection title="Projects">
        <ErrorState variant="compact" title="Could not load Projects" />
      </PageSection>
    </>,
  );
  const html = container.innerHTML;
  unmount();
  cleanup();
  return html;
}

describe.skipIf(!chromiumIsInstalled(REPO_ROOT))('the edges of a card', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  test.each([390, 1440])(
    'cards in a column stand 16 px apart, and rows bring their own height, at %ipx',
    async (width) => {
      const { container, unmount } = render(
        <div className="page-columns">
          <div className="page-columns__main">
            <PageSection
              title="In progress"
              bodyClassName="page-section__body--rows"
            >
              <div style={{ blockSize: 44 }}>One row</div>
            </PageSection>
            <div className="card-stack">
              <PageSection title="Recent chats">Text</PageSection>
              <PageSection title="Views">Text</PageSection>
            </div>
          </div>
        </div>,
      );
      const html = container.innerHTML;
      unmount();
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.setContent(
          `<!doctype html><style>${css}</style><body style="margin:0;padding:16px">${html}</body>`,
        );
        const cards = await page.$$eval('.page-section', (all) =>
          all.map((card) => {
            const box = card.getBoundingClientRect();
            const body = card.querySelector('.page-section__body');
            return {
              top: box.top,
              bottom: box.bottom,
              body: body?.getBoundingClientRect().height ?? 0,
            };
          }),
        );
        expect(cards).toHaveLength(3);
        expect(cards[1].top - cards[0].bottom).toBeCloseTo(16, 0);
        expect(cards[2].top - cards[1].bottom).toBeCloseTo(16, 0);
        // 44px of row and 4px at each end, not the card's padding twice.
        expect(cards[0].body).toBeCloseTo(52, 0);
      } finally {
        await page.close();
      }
    },
  );

  test.each([
    { width: 390, density: 'comfortable' },
    { width: 1440, density: 'comfortable' },
    { width: 1440, density: 'compact' },
  ])(
    'title, rows and empty lists share them at $width px ($density)',
    async ({ width, density }) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.setContent(
          `<!doctype html><html data-density="${density}"><style>${css}</style><body style="margin:0;padding:16px">${cards()}</body></html>`,
        );
        const edges = await page.evaluate(() =>
          Array.from(document.querySelectorAll('.page-section'), (card) => {
            const box = card.getBoundingClientRect();
            const text = (selector: string) => {
              const el = card.querySelector(selector);
              if (!el) return null;
              const range = document.createRange();
              range.selectNodeContents(el);
              return Math.round(range.getBoundingClientRect().left - box.left);
            };
            const right = (selector: string) => {
              const el = card.querySelector(selector);
              return el
                ? Math.round(box.right - el.getBoundingClientRect().right)
                : null;
            };
            return {
              title: text('.page-section__title'),
              content:
                text('.page-row__title') ??
                text('.empty__label') ??
                text('.empty'),
              icon: card.querySelector('.empty__icon')
                ? Math.round(
                    (
                      card.querySelector('.empty__icon') as Element
                    ).getBoundingClientRect().left - box.left,
                  )
                : null,
              action: right('.page-section__actions'),
              control: right('.page-row__control'),
            };
          }),
        );
        const [rows, empty, failed] = edges;
        expect(rows.title).toBeGreaterThanOrEqual(12);
        expect(rows.content).toBe(rows.title);
        expect(empty.title).toBe(rows.title);
        expect(empty.content).toBe(rows.title);
        expect(failed.icon).toBe(rows.title);
        if (width > 390) expect(rows.action).toBe(rows.control);
      } finally {
        await page.close();
      }
    },
  );
});

test.skipIf(chromiumIsInstalled(REPO_ROOT))(
  'the edges of a card: Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed, so the edges of a card could not be measured: a missing precondition, not a passing check. Run `npm run install:playwright`.',
    );
  },
);
