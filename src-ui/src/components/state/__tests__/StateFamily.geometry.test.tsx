/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import {
  measureTapAreas,
  tapAreaProblems,
} from '../../../../../tests/helpers/tap-areas';
import { Button } from '../../Button';
import { WarningGlyph } from '../../icons/Glyph';
import { ErrorState } from '../ErrorState';
import { FilteredEmpty } from '../FilteredEmpty';
import { HeldReadNote, ReadFailure } from '../ReadFailure';

/**
 * What jsdom cannot compute, measured in Chromium with the real stylesheets:
 *
 * - Retry, Refresh and Show all have a 44px hit area at both widths.
 * - The sidebar's glyph mark is one rule in the family: the leading mark is
 *   `--st-icon` wide with no badge fill, in the danger ink.
 * - Both forms of the rail's failed-Projects mark (the button that retries
 *   and the mark that cannot) draw the same glyph, at `--st-icon` in
 *   `--st-danger-ink`, whatever the ghost button's own ink and font size.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');
const css = [
  '../../../index.css',
  '../state-family.css',
  '../../project-sidebar/ProjectSidebar.css',
  '../../../../../packages/sdk/src/components/ActionControl.css',
  '../../../../../packages/sdk/src/components/ErrorState.css',
  '../../refresh/ListRefresh.css',
  '../../../views/HomeView.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
const failure = {
  retrying: false,
  retryable: true,
  detail: 'The Station refused this query.',
  held: false,
};

function markup() {
  const view = render(
    <div className="sidebar__body" style={{ width: 216 }}>
      <div data-case="sidebar">
        <ReadFailure
          thing="projects"
          mark="glyph"
          failure={failure}
          onRetry={() => {}}
        />
      </div>
      <div data-case="dock">
        <ErrorState
          variant="compact"
          title="Couldn't refresh the chats."
          onRetry={() => {}}
        />
      </div>
      <div data-case="held">
        <HeldReadNote since={0} failed onRefresh={() => {}} />
      </div>
      <div data-case="filtered">
        <FilteredEmpty
          query="archive"
          clearLabel="Show all"
          onClear={() => {}}
        />
      </div>
      <div data-case="rail-button">
        <Button
          variant="ghost"
          size="sm"
          className="sidebar__projects-failed-rail"
          aria-label="Couldn't load projects. Retry"
        >
          <WarningGlyph />
        </Button>
      </div>
      {/* The project conversation list inside the sidebar is narrower than
          the sidebar's own body: live, it left the label 67px. */}
      <div data-case="sidebar-tasks" style={{ width: 176 }}>
        <ErrorState
          variant="compact"
          mark="glyph"
          title="Couldn't load task rooms"
          onRetry={() => {}}
        />
      </div>
      <div data-case="rail-mark">
        <span
          role="img"
          className="sidebar__projects-failed-rail"
          aria-label="Couldn't load projects"
        >
          <WarningGlyph />
        </span>
      </div>
    </div>,
  );
  return view.container.innerHTML;
}

describe.skipIf(!chromiumAvailable)('state family geometry', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(cleanup);

  async function open(width: number) {
    const html = markup();
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 844 : 900 },
      hasTouch: width === 390,
    });
    await page.setContent(
      `<!doctype html><style>${css}</style><div style="padding:24px">${html}</div>`,
    );
    return page;
  }

  test.each([1440, 390])(
    'state actions are reachable across a 44px hit area at %ipx',
    async (width) => {
      const page = await open(width);
      try {
        for (const [scope, name] of [
          ['sidebar', 'Retry'],
          ['dock', 'Retry'],
          ['held', 'Refresh'],
          ['filtered', 'Show all'],
          ['sidebar-tasks', 'Retry'],
        ] as const) {
          const taps = await measureTapAreas(
            page,
            `[data-case="${scope}"] button`,
          );
          expect(taps.targets.map((target) => target.name)).toEqual([name]);
          expect(tapAreaProblems(taps), scope).toEqual([]);
        }
      } finally {
        await page.close();
      }
    },
  );

  test('on a desktop the same controls are exactly the small control height', async () => {
    const page = await open(1440);
    try {
      // The SDK small button's own minimum (--st-control-h-sm), not a
      // shrunken control and not a phone-sized one: 26px at the default density.
      const small = await page.evaluate(() => {
        const probe = document.createElement('i');
        probe.style.cssText =
          'height:var(--st-control-h-sm);position:absolute;visibility:hidden';
        document.body.appendChild(probe);
        return Math.round(probe.getBoundingClientRect().height);
      });
      expect(small).toBeGreaterThan(0);
      const heights: Record<string, number> = {};
      for (const [scope, label] of [
        ['sidebar', 'Retry'],
        ['dock', 'Retry'],
        ['held', 'Refresh'],
      ] as const) {
        const box = await page
          .locator(`[data-case="${scope}"]`)
          .getByRole('button', { name: label, exact: true })
          .boundingBox();
        heights[scope] = Math.round(box?.height ?? 0);
      }
      expect(heights).toEqual({ sidebar: small, dock: small, held: small });
    } finally {
      await page.close();
    }
  });

  test("in the sidebar's narrowest list a failure's words stay whole: two lines at most, Retry under them", async () => {
    const page = await open(1440);
    try {
      const measured = await page.evaluate(() => {
        const row = document.querySelector(
          '[data-case="sidebar-tasks"] .empty',
        ) as HTMLElement;
        const label = row.querySelector('.empty__label') as HTMLElement;
        const retry = row.querySelector('button') as HTMLElement;
        const lineHeight = Number.parseFloat(
          getComputedStyle(label).lineHeight,
        );
        // Each rendered line's first characters: a line starting "n't" is a
        // word split in two.
        const text = label.firstChild as Text;
        const range = document.createRange();
        const starts: string[] = [];
        let lastTop = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < text.length; i += 1) {
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          const top = range.getBoundingClientRect().top;
          if (top > lastTop + 1) {
            starts.push(text.data.slice(i, i + 3));
            lastTop = top;
          }
        }
        const rowBox = row.getBoundingClientRect();
        const retryBox = retry.getBoundingClientRect();
        const labelBox = label.getBoundingClientRect();
        range.selectNodeContents(retry);
        return {
          retryIndent: range.getBoundingClientRect().left - labelBox.left,
          retryUnder: retryBox.top >= labelBox.bottom - 0.5,
          lines: Math.round(label.getBoundingClientRect().height / lineHeight),
          starts,
          retryInside:
            retryBox.left >= rowBox.left - 0.5 &&
            retryBox.right <= rowBox.right + 0.5,
        };
      });
      expect(measured.lines).toBeLessThanOrEqual(2);
      expect(measured.starts.some((start) => start.startsWith("n't"))).toBe(
        false,
      );
      expect(measured.retryInside).toBe(true);
      expect(measured.retryUnder).toBe(true);
      expect(Math.abs(measured.retryIndent)).toBeLessThan(0.5);
    } finally {
      await page.close();
    }
  });

  test('a sidebar failure shows its detail between the label and Retry', async () => {
    const page = await open(390);
    try {
      const sidebar = page.locator('[data-case="sidebar"]');
      const detail = sidebar.getByText('The Station refused this query.', {
        exact: true,
      });
      expect(await detail.isVisible()).toBe(true);
      const detailBox = await detail.boundingBox();
      const label = await sidebar
        .getByText("Couldn't load projects")
        .boundingBox();
      const retry = await sidebar
        .getByRole('button', { name: 'Retry' })
        .boundingBox();
      expect(detailBox!.x).toBeCloseTo(label!.x);
      expect(detailBox!.y).toBeGreaterThanOrEqual(
        label!.y + label!.height - 0.5,
      );
      expect(retry!.y).toBeGreaterThanOrEqual(
        detailBox!.y + detailBox!.height - 0.5,
      );
    } finally {
      await page.close();
    }
  });

  test('the sidebar failure row is a bare danger mark at --st-icon, no badge fill', async () => {
    const page = await open(1440);
    try {
      const measured = await page.evaluate(() => {
        const root = document.documentElement;
        const probe = document.createElement('i');
        probe.style.cssText =
          'width:var(--st-icon);color:var(--st-danger-ink);position:absolute';
        document.body.appendChild(probe);
        const want = getComputedStyle(probe);
        const icon = document.querySelector(
          '[data-case="sidebar"] .empty__icon',
        ) as HTMLElement;
        const glyph = icon.querySelector('svg') as SVGElement;
        const got = getComputedStyle(icon);
        const inkOf = getComputedStyle(glyph);
        return {
          iconWidth: got.width,
          iconHeight: got.height,
          wantWidth: want.width,
          fill: got.backgroundColor,
          ink: inkOf.color,
          wantInk: want.color,
          stRoot: getComputedStyle(root).getPropertyValue('--st-icon'),
        };
      });
      expect(measured.iconWidth).toBe(measured.wantWidth);
      expect(measured.iconHeight).toBe(measured.wantWidth);
      expect(measured.fill).toBe('rgba(0, 0, 0, 0)');
      expect(measured.ink).toBe(measured.wantInk);
    } finally {
      await page.close();
    }
  });

  test('both rail forms draw the same glyph at --st-icon in --st-danger-ink', async () => {
    const page = await open(1440);
    try {
      const measured = await page.evaluate(() => {
        const probe = document.createElement('i');
        probe.style.cssText =
          'width:var(--st-icon);color:var(--st-danger-ink);position:absolute';
        document.body.appendChild(probe);
        const want = getComputedStyle(probe);
        const read = (scope: string) => {
          const glyph = document.querySelector(
            `[data-case="${scope}"] svg`,
          ) as SVGElement;
          const box = glyph.getBoundingClientRect();
          return {
            width: Math.round(box.width),
            height: Math.round(box.height),
            ink: getComputedStyle(glyph).color,
          };
        };
        return {
          want: { width: Math.round(parseFloat(want.width)), ink: want.color },
          button: read('rail-button'),
          mark: read('rail-mark'),
        };
      });
      for (const form of [measured.button, measured.mark]) {
        expect(form.width).toBe(measured.want.width);
        expect(form.height).toBe(measured.want.width);
        expect(form.ink).toBe(measured.want.ink);
      }
    } finally {
      await page.close();
    }
  });

  test("Home's refresh status sits just before its button, not mid-header", async () => {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 600 },
    });
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><div style="width:900px"><div class="home-view__section-heading"><h2>Recent work</h2><span class="list-refresh__status">Refreshing recent work…</span><button type="button">Refresh</button></div></div>`,
      );
      const gap = await page.evaluate(() => {
        const status = document.querySelector(
          '.list-refresh__status',
        ) as HTMLElement;
        const button = document.querySelector('button') as HTMLElement;
        return Math.round(
          button.getBoundingClientRect().left -
            status.getBoundingClientRect().right,
        );
      });
      // The heading's own gap (16px), not a free-floating space in the middle.
      expect(gap).toBeLessThanOrEqual(24);
    } finally {
      await page.close();
    }
  });
  test('Recent work keeps its title and status on one line each, on the narrowest phone', async () => {
    const page = await browser.newPage({
      viewport: { width: 320, height: 600 },
    });
    try {
      // The widest status the list shows, in the real markup, beside the 44px
      // actions box, in the 288px a 320px phone leaves a section.
      await page.setContent(
        `<!doctype html><style>${css}</style><div style="width:288px"><div class="home-view__section-heading"><h2 id="t">Recent work</h2><div class="list-refresh__status"><div class="list-refresh__pill"><svg width="14" height="14"></svg><span id="s">Waiting for connection</span></div></div><span class="list-refresh__actions"><button type="button">Refresh</button></span></div></div>`,
      );
      const lines = await page.evaluate(() => {
        const linesOf = (id: string) => {
          const el = document.getElementById(id) as HTMLElement;
          const probe = el.cloneNode(true) as HTMLElement;
          probe.textContent = 'x';
          probe.removeAttribute('id');
          el.parentElement?.append(probe);
          const one = probe.getBoundingClientRect().height;
          probe.remove();
          return Math.round(el.getBoundingClientRect().height / one);
        };
        return { title: linesOf('t'), status: linesOf('s') };
      });
      expect(lines.title, 'the title wrapped').toBe(1);
      expect(lines.status, 'the status wrapped').toBe(1);
    } finally {
      await page.close();
    }
  });
  test('the held note leads with a 14px mark, in the note ink', async () => {
    const page = await browser.newPage({
      viewport: { width: 400, height: 300 },
    });
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><div style="width:216px"><div class="held-read-note" data-offline="true"><span class="held-read-note__glyph"><svg width="1em" height="1em" viewBox="0 0 16 16" stroke="currentColor"></svg></span><span class="held-read-note__time">Offline · from 4:52 PM</span></div></div>`,
      );
      const measured = await page.evaluate(() => {
        const svg = document.querySelector('svg') as SVGElement;
        const note = document.querySelector('.held-read-note') as HTMLElement;
        const box = svg.getBoundingClientRect();
        return {
          width: Math.round(box.width),
          height: Math.round(box.height),
          ink: getComputedStyle(svg).color,
          noteInk: getComputedStyle(note).color,
          small: parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue(
              '--st-icon-sm',
            ),
          ),
        };
      });
      expect(measured.small).toBe(14);
      expect(measured.width).toBe(14);
      expect(measured.height).toBe(14);
      expect(measured.ink).toBe(measured.noteInk);
    } finally {
      await page.close();
    }
  });
});
