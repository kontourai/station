import { resolve } from 'node:path';
import { MatchNumberField } from '@kontourai/station-connect';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';

const root = resolve(import.meta.dirname, '../../../../..');
const css = [
  'src-ui/src/index.css',
  'packages/connect/src/react/RequestedAccess.css',
  'packages/connect/src/react/SegmentedCodeField.css',
]
  .map((file) => resolveCssImports(resolve(root, file)))
  .join('\n');
assertNoImportsSurvive(css);

const chromiumAvailable = chromiumIsInstalled(root);
test.skipIf(chromiumAvailable || !chromiumRequired())(
  'Chromium is installed where this lane requires it',
  () => {
    throw new Error('This lane requires the pinned Playwright Chromium.');
  },
);

describe.skipIf(!chromiumAvailable)('matching number field layout', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  test.each([
    { theme: 'dark', width: 390, height: 844, touch: true },
    { theme: 'light', width: 390, height: 844, touch: true },
    { theme: 'dark', width: 1440, height: 900, touch: false },
    { theme: 'light', width: 1440, height: 900, touch: false },
  ] as const)(
    'six entry cells fit in one row ($theme, $width px)',
    async ({ theme, width, height, touch }) => {
      const markup = renderToStaticMarkup(
        <MatchNumberField
          deviceName="Phone · Safari"
          value=""
          error={null}
          onChange={() => {}}
          onError={() => {}}
          inputRef={null}
        />,
      );
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: touch,
        isMobile: touch,
      });
      try {
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main style="padding:24px">${markup}</main></body></html>`,
        );
        const field = page.getByRole('textbox', {
          name: 'Number shown on Phone · Safari',
        });
        const fieldSize = await field.boundingBox();
        expect(fieldSize?.width).toBeCloseTo(touch ? 300 : 276);
        const boxes = await page
          .locator('.pairing-code-field__cell')
          .evaluateAll((cells) =>
            cells.map((cell) => {
              const { x, y, width, height } = cell.getBoundingClientRect();
              return { x, y, width, height };
            }),
          );
        expect(boxes).toHaveLength(6);
        for (const box of boxes) {
          expect(box.y).toBe(boxes[0]?.y);
          expect(box.width).toBeCloseTo(touch ? 44 : 40);
          expect(box.height).toBe(touch ? 52 : 48);
          expect(box.x + box.width).toBeLessThan(width);
        }
        const third = boxes[2]!;
        const fourth = boxes[3]!;
        const first = boxes[0]!;
        const second = boxes[1]!;
        expect(fourth.x - (third.x + third.width)).toBeGreaterThan(
          second.x - (first.x + first.width),
        );
        expect(
          await field.evaluate((element) =>
            Number.parseFloat(getComputedStyle(element).fontSize),
          ),
        ).toBeGreaterThanOrEqual(16);
      } finally {
        await page.close();
      }
    },
    120_000,
  );
});
