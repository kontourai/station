/**
 * @vitest-environment jsdom
 *
 * The linked row's chevron, in a real engine: every row that opens something
 * shows it, on a phone too. jsdom resolves no media queries, so the row is put
 * into Chromium with the cascade-resolved stylesheet.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { Button } from '../components/Button';
import { PageRow } from '../components/PageRow';
import { Toggle } from '../components/Toggle';
import { NavigationProvider } from '../contexts/NavigationContext';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = [
  '../index.css',
  '../views/page-layout.css',
  '../components/Toggle.css',
  '../views/SettingsView.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

function linkedRow(control?: React.ReactNode) {
  return renderToStaticMarkup(
    <NavigationProvider>
      <PageRow
        id="plain"
        title="Engine"
        to="/engines"
        status="Ready"
        control={control}
      />
    </NavigationProvider>,
  );
}

async function chevronDisplay(width: number): Promise<string> {
  assertNoImportsSurvive(CSS);
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width, height: 800 } })
    ).newPage();
    await page.setContent(
      `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body>${linkedRow()}</body></html>`,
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
      `<!doctype html><html data-theme="light"><head><style>${CSS}</style></head><body>${linkedRow()}</body></html>`,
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
  test.each([390, 1440])(
    'is drawn at %ipx',
    async (width) => {
      expect(await chevronDisplay(width)).not.toBe('none');
    },
    60_000,
  );
});

describe.skipIf(!chromiumAvailable)('a row with an icon', () => {
  const icon = (
    <svg id="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden />
  );
  test.each([
    ['a title that nearly fills the row', 'Browse shared Tasks · Release'],
    [
      'a title of several lines',
      'Browse shared Tasks · Release planning for the autumn launch and everything after it',
    ],
  ])(
    'keeps %s beside its icon, with the tag in the same column',
    async (_name, title) => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({
          viewport: { width: 280, height: 800 },
        });
        const markup = renderToStaticMarkup(
          <NavigationProvider>
            <PageRow
              title={title}
              to="/x"
              icon={icon}
              tag={<span id="tag">Read only</span>}
            />
          </NavigationProvider>,
        );
        await page.setContent(`<style>${CSS}</style>${markup}`);
        const box = async (selector: string) => {
          const found = await page.locator(selector).boundingBox();
          if (!found) throw new Error(`${selector} is not drawn`);
          return found;
        };
        const [glyph, words, tag] = await Promise.all(
          ['#icon', '.page-row__link', '#tag'].map(box),
        );
        expect(glyph.width).toBe(14);
        expect(glyph.x + glyph.width).toBeLessThanOrEqual(words.x);
        // On the first line, however many lines the title takes.
        const lineHeight = await page
          .locator('.page-row__label')
          .evaluate((label) =>
            Number.parseFloat(getComputedStyle(label).lineHeight),
          );
        expect(glyph.y).toBeGreaterThanOrEqual(words.y);
        expect(glyph.y + glyph.height).toBeLessThanOrEqual(
          words.y + lineHeight,
        );
        expect(tag.x).toBeGreaterThanOrEqual(words.x);
        expect(tag.x + tag.width).toBeLessThanOrEqual(280);
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});

describe.skipIf(!chromiumAvailable)('switch inside a linked row', () => {
  test.each([390, 900, 1440])(
    'the track and state word own their clicks at %ipx',
    async (width) => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({
          viewport: { width, height: 800 },
          hasTouch: width < 1000,
        });
        const markup = linkedRow(
          <Toggle
            size="sm"
            label="Enable engine"
            checked
            showStateLabel
            onChange={() => {}}
          />,
        );
        await page.setContent(`<style>${CSS}</style>${markup}`);
        await page.evaluate(() =>
          document.addEventListener('click', (event) => {
            event.preventDefault();
            const action = (event.target as Element).closest('button, a');
            document.body.dataset.actions =
              (document.body.dataset.actions ?? '') + action?.tagName;
          }),
        );
        const track = page.getByRole('switch', { name: 'Enable engine' });
        const box = await track.boundingBox();
        const word = await page.getByText('On', { exact: true }).boundingBox();
        if (!box || !word) throw new Error('Missing engine switch or state');
        await page.mouse.click(box.x + 1, box.y + 1);
        await page.mouse.click(
          word.x + word.width / 2,
          word.y + word.height / 2,
        );
        if (width < 1000) {
          await page.touchscreen.tap(box.x + 1, box.y + 1);
          await page.touchscreen.tap(
            word.x + word.width / 2,
            word.y + word.height / 2,
          );
        }
        await track.press('Space');
        await page.getByRole('link').click();
        expect(await page.locator('body').getAttribute('data-actions')).toBe(
          `${'BUTTON'.repeat(width < 1000 ? 5 : 3)}A`,
        );
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});

describe.skipIf(!chromiumAvailable)('a row with a separate action', () => {
  test.each([390, 1440])(
    'the title and status open details and leave Check now clear at %ipx',
    async (width) => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({
          viewport: { width, height: 800 },
          hasTouch: true,
        });
        const markup = renderToStaticMarkup(
          <PageRow
            title="Station Control"
            onSelect={() => {}}
            status="Not checked yet"
            statusPlacement="label"
            control={<Button size="sm">Check now</Button>}
          />,
        );
        await page.setContent(`<style>${CSS}</style>${markup}`);
        const open = page.getByRole('button', { name: 'Station Control' });
        const check = page.getByRole('button', { name: 'Check now' });
        const geometry = await open.evaluate((button) => {
          if (!(button instanceof HTMLButtonElement))
            throw new Error('Expected a native row selection button');
          const content = button.offsetParent;
          const status = content
            ?.querySelector('.page-row__status')
            ?.getBoundingClientRect();
          if (!content || !status)
            throw new Error('Missing status inside selection target');
          return {
            area: content.getBoundingClientRect().toJSON(),
            statusOpens:
              document.elementFromPoint(
                status.x + status.width / 2,
                status.y + status.height / 2,
              ) === button,
          };
        });
        const action = await check.boundingBox();
        if (!action) throw new Error('Missing check action');
        expect(geometry.area.height).toBeGreaterThanOrEqual(44);
        expect(geometry.statusOpens).toBe(true);
        expect(
          geometry.area.right <= action.x || geometry.area.bottom <= action.y,
        ).toBe(true);
        await page.evaluate(() =>
          document.addEventListener('click', (event) => {
            document.body.dataset.action =
              (event.target as Element).closest('button')?.textContent ?? '';
          }),
        );
        await check.tap();
        await expect(
          page.locator('body').getAttribute('data-action'),
        ).resolves.toBe('Check now');
        await open.tap();
        await expect(
          page.locator('body').getAttribute('data-action'),
        ).resolves.toBe('Station Control');
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});

describe.skipIf(!chromiumAvailable)('a row that opens something', () => {
  test.each([390, 1440])(
    'keeps its button in place and shows the content below it at %ipx',
    async (width) => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({
          viewport: { width, height: 800 },
        });
        const row = (opened?: React.ReactNode) =>
          renderToStaticMarkup(
            <div className="settings__section">
              <PageRow
                title="Everything a report can hold"
                control={<Button>Close</Button>}
                opened={opened}
              />
              <PageRow title="The next row" />
            </div>,
          );
        const place = async (markup: string) => {
          await page.setContent(`<style>${CSS}</style>${markup}`);
          const box = await page.getByRole('button').boundingBox();
          if (!box) throw new Error('The button is not drawn');
          return box;
        };
        const closed = await place(row());
        const open = await place(
          row(<div id="opened" style={{ height: 600 }} />),
        );
        expect(Math.round(open.y)).toBe(Math.round(closed.y));
        expect(Math.round(open.x)).toBe(Math.round(closed.x));
        const content = await page.locator('#opened').boundingBox();
        expect(content?.y).toBeGreaterThanOrEqual(open.y + open.height);
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});
