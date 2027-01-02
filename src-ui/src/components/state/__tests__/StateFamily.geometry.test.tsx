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
import { Button } from '../../Button';
import { HeldReadNote } from '../AttachedNotice';
import { Empty } from '../Empty';
import { ErrorState } from '../ErrorState';
import { ReadFailure } from '../ReadFailure';

/**
 * What jsdom cannot compute, measured in Chromium with the real stylesheets:
 *
 * - On a phone the family's one action (Retry, in a list row and in the
 *   dock) and the held note's Refresh are 44px targets; on a desktop they
 *   keep the compact control.
 * - The sidebar's glyph mark is one rule in the family: the leading mark is
 *   `--st-icon` wide with no badge fill, in the danger ink.
 * - Both forms of the rail's failed-read mark (the button that retries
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
  detail: undefined,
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
      <div data-case="plain">
        <ErrorState
          variant="compact"
          title="Couldn't load rules"
          action={<button type="button">Retry</button>}
        />
      </div>
      <div data-case="tap-target">
        <Empty
          variant="compact"
          label="No chats yet"
          action={<Button className="tap-target">Start a chat</Button>}
        />
      </div>
      <div data-case="surface">
        <Empty
          variant="compact"
          label="Nothing here"
          action={<button type="button">Its own height</button>}
        />
      </div>
      <div data-case="warning">
        <ErrorState
          variant="compact"
          title="Station couldn't record this start."
          description="A different Windows account owns the file."
          action={
            <details>
              <summary>Details</summary>
              Rename the file named in the startup message, then restart
              Station.
            </details>
          }
        />
      </div>
      <div data-case="held">
        <HeldReadNote since={0} failed onRefresh={() => {}} />
      </div>
      <div data-case="rail-button" style={{ width: 40 }}>
        <ReadFailure
          thing="apps"
          mark="rail"
          failure={failure}
          onRetry={() => {}}
        />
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
      <div data-case="rail-pending" style={{ width: 40 }}>
        <ReadFailure
          thing="apps"
          mark="rail"
          failure={{ ...failure, retrying: true }}
          onRetry={() => {}}
        />
      </div>
      <div data-case="rail-mark" style={{ width: 40 }}>
        <ReadFailure
          thing="apps"
          mark="rail"
          failure={{ ...failure, retryable: false }}
          onRetry={() => {}}
        />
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
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><div style="padding:8px">${html}</div>`,
    );
    return page;
  }

  test('on a 390px phone Retry (row and dock) and the held Refresh are 44px targets', async () => {
    const page = await open(390);
    try {
      for (const [name, scope, label] of [
        ['sidebar Retry', 'sidebar', 'Retry'],
        ['dock Retry', 'dock', 'Retry'],
        ['a plain Retry', 'plain', 'Retry'],
        ['held Refresh', 'held', 'Refresh'],
      ] as const) {
        const box = await page
          .locator(`[data-case="${scope}"]`)
          .getByRole('button', { name: label, exact: true })
          .boundingBox();
        expect.soft(box?.width, name).toBeGreaterThanOrEqual(44);
        expect.soft(box?.height, name).toBeGreaterThanOrEqual(44);
      }
    } finally {
      await page.close();
    }
  });

  test('opening Details keeps a narrow warning readable', async () => {
    const page = await open(320);
    try {
      const warning = page.locator('[data-case="warning"]');
      const title = warning.getByText("Station couldn't record this start.");
      await warning.locator('summary').click();
      await warning.locator('details[open]').waitFor();
      const lines = await title.evaluate(
        (element) =>
          element.getBoundingClientRect().height /
          parseFloat(getComputedStyle(element).lineHeight),
      );
      expect(lines).toBeLessThanOrEqual(3);
      expect(
        await warning.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    } finally {
      await page.close();
    }
  });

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

  test('the slot never makes a button smaller than it asks, or its surface asks, to be', async () => {
    const page = await open(1440);
    try {
      await page.addStyleTag({
        content: '[data-case="surface"] button { min-height: 44px }',
      });
      for (const [scope, label] of [
        ['tap-target', 'Start a chat'],
        ['surface', 'Its own height'],
      ] as const) {
        const box = await page
          .locator(`[data-case="${scope}"]`)
          .getByRole('button', { name: label, exact: true })
          .boundingBox();
        expect.soft(box?.height, scope).toBeGreaterThanOrEqual(44);
      }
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
        return {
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

  test('a failed read fits the icon rail as one centred mark, also while it retries', async () => {
    const page = await open(1440);
    try {
      const boxes = await page.evaluate(() =>
        ['rail-button', 'rail-pending', 'rail-mark'].map((scope) => {
          const rail = document.querySelector(
            `[data-case="${scope}"]`,
          ) as HTMLElement;
          const box = rail.getBoundingClientRect();
          const glyph = (
            rail.querySelector('svg') as SVGElement
          ).getBoundingClientRect();
          return {
            offCentre: Math.abs(
              glyph.left + glyph.width / 2 - (box.left + box.width / 2),
            ),
            text: rail.textContent,
            height: box.height,
            overflow: rail.scrollWidth - rail.clientWidth,
          };
        }),
      );
      for (const box of boxes) {
        expect(box.text).toBe('');
        expect(box.overflow).toBe(0);
        expect(box.offCentre).toBeLessThanOrEqual(1);
        expect(box.height).toBeLessThanOrEqual(44);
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
        `<!doctype html><style>${css}</style><div style="width:288px"><div class="home-view__section-heading"><h2 id="t">Recent work</h2><div class="list-refresh__status"><div class="list-refresh__pill"><svg width="14" height="14"></svg><span id="s">Waiting for connection</span></div></div><span style="display:inline-flex;inline-size:44px;block-size:44px"><button type="button">Refresh</button></span></div></div>`,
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
  test.each([
    { width: 320, shows: ['time', 'refresh'] },
    { width: 180, shows: ['refresh'] },
    { width: 110, shows: [] },
  ])(
    'in a heading of $width px the age gives way first, whole, and no line grows',
    async ({ width, shows }) => {
      const page = await browser.newPage({
        viewport: { width: 400, height: 300 },
      });
      try {
        const heading = (note: string) =>
          `<div class="heading" style="display:flex;align-items:center;width:${width}px"><span class="title" style="flex:none;width:100px">Projects</span>${note}</div>`;
        await page.setContent(
          `<!doctype html><style>${css}</style>${heading('')}${heading(
            '<div class="held-read-note"><span class="held-read-note__time">As of 4:52 PM<span> ·</span></span><button type="button" class="button button--ghost button--sm">Refresh</button></div>',
          )}`,
        );
        const seen = await page.evaluate(() => {
          const note = document.querySelector('.held-read-note') as HTMLElement;
          const box = note.getBoundingClientRect();
          // What of a part lies inside the note's one line, 0 to 1.
          const part = (selector: string) => {
            const own = note.querySelector(selector)?.getBoundingClientRect();
            if (!own) return -1;
            const height =
              Math.min(own.bottom, box.bottom) - Math.max(own.top, box.top);
            return Math.max(0, Math.round((height / own.height) * 100) / 100);
          };
          const [plain, held] = [...document.querySelectorAll('.heading')].map(
            (row) => row.getBoundingClientRect().height,
          );
          const title = note.previousElementSibling as HTMLElement;
          return {
            time: part('.held-read-note__time'),
            refresh: part('button'),
            titleWidth: title.getBoundingClientRect().width,
            grows: held - plain,
            readOut: note.textContent,
          };
        });
        expect(seen).toEqual({
          time: shows.includes('time') ? 1 : 0,
          refresh: shows.includes('refresh') ? 1 : 0,
          titleWidth: 100,
          grows: 0,
          readOut: 'As of 4:52 PM ·Refresh',
        });
      } finally {
        await page.close();
      }
    },
  );
});
