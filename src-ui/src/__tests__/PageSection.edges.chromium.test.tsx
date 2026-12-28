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
import type { ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { Count } from '../components/Count';
import { PageRow } from '../components/PageRow';
import { PageSection } from '../components/PageSection';
import { Empty, ErrorState } from '../components/state';
import { NavigationProvider } from '../contexts/NavigationContext';
import { CustomizeDetailTitle } from '../views/customize/CustomizeDetailTitle';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/page-frame/page-frame.css',
  // Before the host's rules, as a lazy page can load them.
  '../../../packages/sdk/src/components/ErrorState.css',
  '../views/page-layout.css',
  '../components/state/state-family.css',
  '../components/Count.css',
  '../views/customize/CustomizeDetailTitle.css',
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
    'cards in a column stand 16 px apart at %ipx',
    async (width) => {
      const { container, unmount } = render(
        <div className="page-columns">
          <div className="page-columns__main">
            <PageSection title="In progress">Text</PageSection>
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
            const { top, bottom } = card.getBoundingClientRect();
            return { top, bottom };
          }),
        );
        expect(cards).toHaveLength(3);
        expect(cards[1].top - cards[0].bottom).toBeCloseTo(16, 0);
        expect(cards[2].top - cards[1].bottom).toBeCloseTo(16, 0);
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
                text('.page-row__label') ??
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

  test.each([390, 1440])(
    'an empty button place keeps no gap, and a row that opens shows its arrow beside the text at %ipx',
    async (width) => {
      const { container, unmount } = render(
        <NavigationProvider>
          <div className="page__header">
            <div className="page__header-text">
              <h1 className="page__title">Engines</h1>
            </div>
            <div className="page__actions" />
          </div>
          <PageSection title="This Station">
            <PageRow
              title="People"
              description="Who may come in"
              to="/station"
            />
          </PageSection>
        </NavigationProvider>,
      );
      const html = container.innerHTML;
      unmount();
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.setContent(
          `<!doctype html><style>${css}</style><body style="margin:0;padding:16px">${html}</body>`,
        );
        const measured = await page.evaluate(() => {
          const box = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          const row = box('.page-row');
          const content = box('.page-row__content');
          return {
            header: box('.page__header').height - box('.page__title').height,
            arrow: box('.page-row__chevron'),
            glyph: box('.page-row__chevron > svg'),
            outside: Math.max(
              ...['.page-section', '.page-row', '.page-row__aside'].map(
                (selector) => {
                  const element = document.querySelector(selector)!;
                  return element.scrollWidth - element.clientWidth;
                },
              ),
            ),
            content,
            row,
            above: content.top - row.top,
            below: row.bottom - content.bottom,
          };
        });
        expect(measured.header).toBeCloseTo(0, 0);
        expect(measured.below).toBeCloseTo(measured.above, 0);
        expect(measured.arrow.width).toBeGreaterThan(0);
        expect(measured.arrow.left).toBeGreaterThan(measured.content.right - 1);
        // The drawing keeps 4 px free inside its box, and ends where the row
        // ends. The free edge is cut off, so nothing lies outside the row.
        expect(measured.glyph.right - 4).toBeCloseTo(measured.row.right, 0);
        expect(measured.arrow.right).toBeCloseTo(measured.row.right, 0);
        expect(measured.outside).toBe(0);
      } finally {
        await page.close();
      }
    },
  );

  test.each([320, 390, 1440])(
    'every card’s title stands at one height, whatever its header holds, at %ipx',
    async (width) => {
      const button = (label: string, small = false) => (
        <button
          type="button"
          className={`button button--secondary button--${small ? 'small' : 'md'}`}
        >
          {label}
        </button>
      );
      const text = 'Checked today';
      // Whatever sets the height: the shared button, a link, a page's own rule.
      const kinds: [string, ReactNode][] = [
        ...[20, 26, 32, 38, 44].map((height): [string, ReactNode] => [
          `${height} px`,
          <button
            key={height}
            type="button"
            style={{ boxSizing: 'border-box', height, minHeight: 0 }}
          >
            Go
          </button>,
        ]),
        [
          'a link',
          <a key="link" href="#go">
            Go
          </a>,
        ],
        [
          'a tall link',
          <a key="tall" href="#go" style={{ lineHeight: '44px' }}>
            Go
          </a>,
        ],
        ['a count', <Count key="count" value={3} />],
        [
          'two of 44 px',
          <>
            <button type="button" style={{ height: 44 }}>
              A
            </button>
            <button type="button" style={{ height: 44 }}>
              B
            </button>
          </>,
        ],
      ];
      const { container, unmount } = render(
        <>
          <PageSection title="Alone">Text</PageSection>
          <PageSection title="Text" description={text}>
            Text
          </PageSection>
          <PageSection title="Small button" actions={button('Add', true)}>
            Text
          </PageSection>
          <PageSection title="Button" actions={button('Check again')}>
            Text
          </PageSection>
          <PageSection
            title="Two"
            description={text}
            actions={
              <>
                {button('Check again')}
                {button('Fix with an agent')}
              </>
            }
          >
            Text
          </PageSection>
          <PageSection title={LONG} actions={button('Change')}>
            Text
          </PageSection>
          {kinds.flatMap(([kind, actions]) =>
            [undefined, text].map((description) => (
              <PageSection
                key={`${kind} ${description}`}
                title="Kind"
                description={description}
                actions={actions}
              >
                {kind}
              </PageSection>
            )),
          )}
        </>,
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
            const title = card.querySelector('.page-section__title') as Element;
            const range = document.createRange();
            range.selectNodeContents(title);
            const line = range.getClientRects()[0];
            const button = card
              .querySelector(
                '.page-section__actions :is(button, a, .count-pill)',
              )
              ?.getBoundingClientRect();
            return {
              kind: card.textContent,
              title: line.top - card.getBoundingClientRect().top,
              inside:
                !button || button.top > card.getBoundingClientRect().top + 1,
              // A button that found no room beside the title stands under it.
              off:
                button && button.top < line.bottom
                  ? Math.abs(
                      (button.top + button.bottom) / 2 -
                        (line.top + line.bottom) / 2,
                    )
                  : 0,
            };
          }),
        );
        expect(cards).toHaveLength(6 + 2 * kinds.length);
        for (const card of cards) {
          expect(card.title, card.kind!).toBeCloseTo(cards[0].title, 0);
          expect(card.off, card.kind!).toBeLessThanOrEqual(1);
          expect(card.inside, card.kind!).toBe(true);
        }
      } finally {
        await page.close();
      }
    },
  );

  test.each([390, 1440])(
    'a heading that is only a text stands as far from the card’s top as from its line at %ipx',
    async (width) => {
      const { container, unmount } = render(
        <PageSection description="What a new chat starts with.">
          Text
        </PageSection>,
      );
      const html = container.innerHTML;
      unmount();
      const page = await browser.newPage({ viewport: { width, height: 400 } });
      try {
        await page.setContent(
          `<!doctype html><style>${css}</style><body style="margin:0;padding:16px">${html}</body>`,
        );
        const { above, below } = await page.evaluate(() => {
          const box = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          const header = box('.page-section__header');
          const text = box('.page-section__description');
          return {
            above: text.top - header.top,
            below: header.bottom - text.bottom,
          };
        });
        expect(above).toBeGreaterThanOrEqual(15);
        // The line itself is 1 px of the header.
        expect(Math.abs(above - below)).toBeLessThanOrEqual(1.5);
      } finally {
        await page.close();
      }
    },
  );

  test.each([320, 390, 1440])(
    'a page’s title stands beside its icon, however long it is, at %ipx',
    async (width) => {
      const titles = ['Codex', 'Choose the invoice numbering scheme', LONG];
      // Long enough that it never fits beside a name on a phone.
      const state = 'Waiting for somebody to sign in again';
      const { container, unmount } = render(
        <>
          {titles.map((name) => (
            <h1 key={name} className="page__title">
              <CustomizeDetailTitle
                icon={<svg width="16" height="16" />}
                name={name}
                status={<span className="state">{state}</span>}
              />
            </h1>
          ))}
        </>,
      );
      const html = container.innerHTML;
      unmount();
      const page = await browser.newPage({ viewport: { width, height: 600 } });
      try {
        await page.setContent(
          `<!doctype html><style>${css}</style><body style="margin:0;padding:16px">${html}</body>`,
        );
        const measured = await page.$$eval('.page__title', (all) =>
          all.map((title) => {
            const text = title.querySelector('.customize-detail-title__text')!;
            const words = document.createRange();
            words.selectNodeContents(text.firstChild!);
            const line = words.getClientRects()[0];
            const box = (selector: string) =>
              title.querySelector(selector)!.getBoundingClientRect();
            const icon = box('.customize-detail-title__tile');
            return {
              icon: icon.width,
              between: line.left - icon.right,
              middle:
                (line.top + line.bottom) / 2 - (icon.top + icon.bottom) / 2,
              right: text.getBoundingClientRect().right,
            };
          }),
        );
        expect(measured).toHaveLength(titles.length);
        for (const [index, title] of measured.entries()) {
          expect(title.icon, titles[index]).toBe(measured[0].icon);
          expect(title.between, titles[index]).toBeCloseTo(12, 0);
          expect(Math.abs(title.middle), titles[index]).toBeLessThanOrEqual(1);
          expect(title.right, titles[index]).toBeLessThanOrEqual(width - 16);
        }
      } finally {
        await page.close();
      }
    },
  );

  test('an error’s mark stands on the danger tint, whichever stylesheet comes last', async () => {
    const { container, unmount } = render(
      <>
        <ErrorState variant="compact" title="Could not clone" />
        <i style={{ background: 'var(--st-danger-soft)' }} />
      </>,
    );
    const html = container.innerHTML;
    unmount();
    const page = await browser.newPage();
    try {
      await page.setContent(`<!doctype html><style>${css}</style>${html}`);
      const [mark, tint] = await page.$$eval('.empty__icon, body > i', (all) =>
        all.map((el) => getComputedStyle(el).backgroundColor),
      );
      expect(mark).toBe(tint);
    } finally {
      await page.close();
    }
  });
});

test.skipIf(chromiumIsInstalled(REPO_ROOT))(
  'the edges of a card: Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed, so the edges of a card could not be measured: a missing precondition, not a passing check. Run `npm run install:playwright`.',
    );
  },
);
