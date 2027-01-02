/** @vitest-environment jsdom */

import { resolve } from 'node:path';
import { type Browser, chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';

vi.mock('../../../platform/PlatformProfileContext', () => ({
  nativeProfileRepository: () => ({ saveRelayRouteProfile: vi.fn() }),
}));
vi.mock(
  '@kontourai/station-connect/connection-trust',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@kontourai/station-connect/connection-trust')
    >()),
    openDeviceConnectionTrustStore: async () => ({
      read: vi.fn().mockResolvedValue(null),
      close: vi.fn(),
    }),
  }),
);

import { RelayRouteProfileDialog } from '../RelayRouteProfileDialog';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const css = [
  // The app's own order (main.tsx).
  '../../../components/editor-controls.css',
  '../../../index.css',
  '../../../../../packages/sdk/src/components/ActionControl.css',
  '../ComputersSection.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

describe.skipIf(!chromiumIsInstalled(REPO_ROOT))('the fields of a form', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser?.close());

  const open = async (html: string, width: number) => {
    const page = await browser.newPage({ viewport: { width, height: 1400 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><body style="margin:0">${html}</body>`,
    );
    return page;
  };

  test.each([390, 1440])(
    'stand 16px apart in the form for a Station’s connection at %ipx',
    async (width) => {
      const { unmount } = render(
        <QueryClientProvider client={new QueryClient()}>
          <RelayRouteProfileDialog onClose={vi.fn()} />
        </QueryClientProvider>,
      );
      const form = document.querySelector('.station-dialog__body')!;
      const html = `<div class="native-relay-setup">${form.innerHTML}</div>`;
      unmount();
      const page = await open(html, width);
      try {
        const gaps = await page.$$eval('details > .editor-field', (fields) =>
          fields.slice(1).map((field, index) => {
            const before = fields[index]!;
            const last = before.lastElementChild!.getBoundingClientRect();
            return field.getBoundingClientRect().top - last.bottom;
          }),
        );
        expect(gaps).toHaveLength(3);
        for (const gap of gaps) expect(gap).toBeCloseTo(16, 0);
      } finally {
        await page.close();
      }
    },
  );

  test('keep a checkbox beside its words, and take only the gap of a grid', async () => {
    const page = await open(
      `<label class="editor-field editor-field--row"><input type="checkbox"><span id="words">Create an account</span></label>
       <div class="content-stack"><label class="editor-field" id="a"><input class="editor-input"></label><label class="editor-field" id="b"><input class="editor-input"></label></div>`,
      390,
    );
    try {
      const seen = await page.evaluate(() => {
        const box = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        const tick = box('input[type=checkbox]');
        const words = box('#words');
        const grid = document.querySelector('.content-stack')!;
        return {
          besides: words.left >= tick.right && words.top < tick.bottom,
          between: box('#b').top - box('#a').bottom,
          gap: Number.parseFloat(getComputedStyle(grid).rowGap),
        };
      });
      expect(seen.besides).toBe(true);
      expect(seen.between).toBeCloseTo(seen.gap, 0);
    } finally {
      await page.close();
    }
  });

  test('a button that removes something is read in the Station setup as everywhere', async () => {
    const button = '<button class="button button--danger">Revoke</button>';
    const page = await open(
      `${button}<div class="native-relay-setup">${button}</div>`,
      390,
    );
    try {
      const [everywhere, setup] = await page.$$eval('button', (buttons) =>
        buttons.map((own) => {
          const { color, backgroundColor } = getComputedStyle(own);
          return { color, backgroundColor };
        }),
      );
      expect(everywhere!.color).not.toBe(everywhere!.backgroundColor);
      expect(setup).toEqual(everywhere);
    } finally {
      await page.close();
    }
  });
});
