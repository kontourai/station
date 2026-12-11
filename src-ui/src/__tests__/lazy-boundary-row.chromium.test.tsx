/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  measureTapAreas,
  tapAreaProblems,
} from '../../../tests/helpers/tap-areas';
import {
  LazyBoundary,
  LazyBoundaryPlacementProvider,
} from '../components/LazyBoundary';

/**
 * A chunk that fails inside the sidebar is one compact row. The state family's
 * glyph failure row owns its narrow layout everywhere (sidebar, drawer, tasks):
 * the glyph leads, the label keeps its words whole on the row's width, and
 * Retry and the overflow sit under it from the label's left edge. That holds in
 * the 216px sidebar and in the 280px phone drawer alike. Measured with the real
 * stylesheet on the markup the real `LazyBoundary` draws.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const css = [
  '../index.css',
  '../components/state/state-family.css',
  '../components/LazyBoundary.css',
  '../components/ActionOverflowMenu.css',
  '../components/header/HeaderMenu.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../../../packages/sdk/src/components/ActionControl.css',
  '../../../packages/sdk/src/components/ErrorState.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

async function failedRowHtml(label: string, surfaceId: string) {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(
      <LazyBoundaryPlacementProvider value="row">
        <LazyBoundary
          load={async () => {
            throw new Error('chunk unavailable');
          }}
          componentProps={{}}
          pending={null}
          surface={{ id: surfaceId, label }}
        />
      </LazyBoundaryPlacementProvider>,
    );
    await screen.findByRole('alert');
    return (document.querySelector('.lazy-boundary__row') as HTMLElement)
      .outerHTML;
  } finally {
    consoleError.mockRestore();
  }
}

describe.skipIf(!chromiumAvailable)('a failed sidebar chunk row', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function measure(width: number, html: string) {
    const phone = width === 280;
    const page = await browser.newPage({
      viewport: phone
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
      hasTouch: phone,
    });
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><style>*{animation:none!important;transition:none!important}</style><div id="host" style="width:${width}px;padding:0 8px;box-sizing:border-box">${html}</div>`,
      );
      const targets = await measureTapAreas(
        page,
        '.lazy-boundary__row .empty__action button',
      );
      expect(targets.targets).toHaveLength(2);
      expect(tapAreaProblems(targets)).toEqual([]);
      return await page.evaluate(() => {
        const row = document.querySelector(
          '.lazy-boundary__row',
        ) as HTMLElement;
        const label = row.querySelector('.empty__label') as HTMLElement;
        const retry = [...row.querySelectorAll('button')].find(
          (button) => button.textContent?.trim() === 'Retry',
        ) as HTMLElement;
        const more = row.querySelector(
          'button[aria-label^="More options"]',
        ) as HTMLElement;
        const lineHeight =
          Number.parseFloat(getComputedStyle(label).lineHeight) ||
          Number.parseFloat(getComputedStyle(label).fontSize) * 1.2;
        const rowBox = row.getBoundingClientRect();
        const box = (el: HTMLElement) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, left: r.left, right: r.right, bottom: r.bottom };
        };
        const retryText = document.createRange();
        retryText.selectNodeContents(retry);
        const overflowStyle = getComputedStyle(more);
        return {
          retryTextLeft: retryText.getBoundingClientRect().left,
          overflowHasBorder:
            parseFloat(overflowStyle.borderInlineStartWidth) > 0 &&
            overflowStyle.borderInlineStartColor !== 'rgba(0, 0, 0, 0)',
          labelLines: Math.round(
            label.getBoundingClientRect().height / lineHeight,
          ),
          label: box(label),
          retry: box(retry),
          more: box(more),
          rowBox: box(row),
          rowHeight: rowBox.height,
        };
      });
    } finally {
      await page.close();
    }
  }

  test('in a 216px sidebar the label is at most two lines, and Retry and the overflow sit under it, inside the row', async () => {
    const html = await failedRowHtml('new chat', 'sidebar-chat');
    cleanup();
    const m = await measure(216, html);
    // The row is laid out at all (a zero-size measurement proves nothing).
    expect(m.rowBox.right - m.rowBox.left).toBeGreaterThan(150);
    expect(m.labelLines).toBeGreaterThanOrEqual(1);
    expect(m.labelLines, 'the label wraps past two lines').toBeLessThanOrEqual(
      2,
    );
    // Under the label, starting at its left edge.
    expect(m.retry.top).toBeGreaterThanOrEqual(m.label.bottom - 1);
    expect(
      Math.abs(m.retryTextLeft - m.label.left),
      JSON.stringify(m),
    ).toBeLessThan(0.5);
    expect(m.overflowHasBorder).toBe(false);
    // Both controls are visible and inside the row.
    for (const control of [m.retry, m.more]) {
      expect(control.right).toBeLessThanOrEqual(m.rowBox.right + 0.5);
      expect(control.bottom).toBeLessThanOrEqual(m.rowBox.bottom + 0.5);
    }
  });

  test('in a 280px phone drawer the label is one line, and Retry and the overflow sit under it from its left edge, inside the row', async () => {
    const html = await failedRowHtml('new chat', 'sidebar-chat');
    cleanup();
    const m = await measure(280, html);
    expect(m.rowBox.right - m.rowBox.left).toBeGreaterThan(200);
    expect(m.labelLines, JSON.stringify(m)).toBe(1);
    expect(m.retry.top, JSON.stringify(m)).toBeGreaterThanOrEqual(
      m.label.bottom - 1,
    );
    expect(
      Math.abs(m.retryTextLeft - m.label.left),
      JSON.stringify(m),
    ).toBeLessThan(0.5);
    expect(m.overflowHasBorder).toBe(false);
    // The overflow is under the label too, on Retry's line, after it.
    expect(m.more.top, JSON.stringify(m)).toBeGreaterThanOrEqual(
      m.label.bottom - 1,
    );
    expect(
      Math.abs(
        (m.more.top + m.more.bottom) / 2 - (m.retry.top + m.retry.bottom) / 2,
      ),
      "the overflow shares Retry's line",
    ).toBeLessThan(2);
    expect(m.more.left).toBeGreaterThanOrEqual(m.retry.right - 0.5);
    for (const control of [m.retry, m.more]) {
      expect(control.right).toBeLessThanOrEqual(m.rowBox.right + 0.5);
      expect(control.bottom).toBeLessThanOrEqual(m.rowBox.bottom + 0.5);
    }
  });
});
