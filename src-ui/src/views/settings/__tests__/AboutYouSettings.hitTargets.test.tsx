/**
 * @vitest-environment jsdom
 *
 * The 44px touch rule for the radio choices the Gallery found 13px wide on a
 * phone: Settings › About you's two questions and the usage-sharing card's
 * three choices. Both draw the choice as a tile and share `ChoiceTile.css`, so
 * the whole tile is the press target, not the native dot.
 *
 * jsdom computes no layout, so this renders the real components, puts their
 * markup into Chromium with the cascade-resolved stylesheets, and runs the
 * Gallery's own hit-target audit (`tests/helpers/hit-target-audit.ts`) at the
 * Gallery's phone widths.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../../../tests/helpers/hit-target-audit';
import {
  authorityFor,
  installFakeStations,
  newStation,
  removeFakeStations,
  world,
} from './aboutYouFixture';

vi.mock('../../../contexts/ApiBaseContext', async () => {
  const { world } = await import('./aboutYouFixture');
  return { useHostRequestAuthorityScope: () => world.active };
});

import {
  SHARING_LABELS,
  UsageSharingChoices,
} from '../../../components/UsageSharingChoices';
import { AboutYouSettings } from '../AboutYouSettings';
import { resetAboutYouWritesForTests } from '../about-you-writes';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const css = [
  '../../../index.css',
  '../AboutYouSettings.css',
  '../../../../../packages/sdk/src/components/ChoiceTile.css',
  '../../../components/UsageTelemetryDisclosure.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

beforeEach(async () => {
  resetAboutYouWritesForTests();
  installFakeStations();
  world.active = authorityFor(await newStation('http://station.test'));
});
afterEach(() => {
  cleanup();
  removeFakeStations();
});

/** About you's two questions, loaded, and the usage-sharing card's choices. */
async function choicesMarkup(): Promise<string> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { container, unmount } = render(
    <QueryClientProvider client={client}>
      <div className="about-you-host">
        <AboutYouSettings />
      </div>
      <section data-testid="usage-sharing-card-choices">
        <UsageSharingChoices
          firstRun
          card
          value="lite"
          onChange={() => {}}
          detailedAvailable
        />
      </section>
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      (screen.getByRole('radio', { name: 'Researcher' }) as HTMLInputElement)
        .disabled,
    ).toBe(false),
  );
  expect(screen.getByRole('radio', { name: SHARING_LABELS.lite })).toBeTruthy();
  const html = container.innerHTML;
  unmount();
  return html;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'radio choices that were 13px on a phone, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    test.each([{ width: 320 }, { width: 390 }])(
      'every radio is a 44px target and none overlaps another ($width)',
      async ({ width }) => {
        const markup = await choicesMarkup();
        const context = await browser.newContext({
          viewport: { width, height: 900 },
        });
        try {
          const page = await context.newPage();
          await page.setContent(
            `<style>${css}</style><div id="root">${markup}</div>`,
          );
          // The anti-inert guard: 8 About you answers and 3 sharing choices.
          expect(await page.locator('input[type=radio]').count()).toBe(11);
          const audit = (await page.evaluate(
            HIT_TARGET_AUDIT,
          )) as HitTargetAudit;
          expect(
            audit.smallTargets.filter((target) =>
              target.anchor.includes('input[type=radio]'),
            ),
          ).toEqual([]);
          expect(
            audit.overlapPairs.filter(
              (pair) =>
                pair.firstAnchor.includes('radio') ||
                pair.secondAnchor.includes('radio'),
            ),
          ).toEqual([]);
          // A press on the tile's words lands on its radio.
          const label = page.locator('.about-you__option', {
            hasText: 'Researcher',
          });
          const box = (await label.boundingBox())!;
          const hit = await page.evaluate(
            ({ x, y }) =>
              (document.elementFromPoint(x, y) as HTMLInputElement).type,
            { x: box.x + box.width - 4, y: box.y + box.height / 2 },
          );
          expect(hit).toBe('radio');
        } finally {
          await context.close();
        }
      },
      120_000,
    );

    test('in forced colours the chosen tile still shows its mark', async () => {
      const markup = await choicesMarkup();
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        forcedColors: 'active',
      });
      try {
        const page = await context.newPage();
        await page.setContent(
          `<style>${css}</style><div id="root">${markup}</div>`,
        );
        // One tile, drawn chosen and then unchosen. Forced colours repaint
        // backgrounds and borders, so without its own rule the chosen tile
        // paints exactly like an unchosen one (computed styles still differ;
        // only the painted pixels show it).
        const sharing = page.getByTestId('usage-sharing-card-choices');
        const tile = sharing.locator('.choice-tile').first();
        const choose = (index: number) =>
          sharing
            .locator('.choice-tile > input')
            .nth(index)
            .evaluate((input) => {
              (input as HTMLInputElement).checked = true;
            });
        await choose(0);
        const chosen = await tile.screenshot({ animations: 'disabled' });
        await choose(1);
        const unchosen = await tile.screenshot({ animations: 'disabled' });
        expect(chosen.equals(unchosen)).toBe(false);
      } finally {
        await context.close();
      }
    }, 120_000);

    test('on a desktop window the tile is the target too, with its own mark', async () => {
      const markup = await choicesMarkup();
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const page = await context.newPage();
        await page.setContent(
          `<style>${css}</style><div id="root">${markup}</div>`,
        );
        const dot = (await page
          .locator('.about-you__option input')
          .first()
          .boundingBox())!;
        const tile = (await page
          .locator('.about-you__option')
          .first()
          .boundingBox())!;
        // The tile is the target on a desktop window too, with its own mark.
        expect(dot.width).toBeGreaterThanOrEqual(tile.width);
        expect(
          await page
            .locator('.about-you__option input')
            .first()
            .evaluate((input) => getComputedStyle(input).opacity),
        ).toBe('0');
      } finally {
        await context.close();
      }
    }, 120_000);
  },
);
