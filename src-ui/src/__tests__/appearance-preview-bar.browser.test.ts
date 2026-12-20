import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromiumIsInstalled } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { appCss } from './transcript-turn-rail-fixture';

/**
 * The appearance preview bar at the bottom edge of the screen, in Chromium,
 * through the real preview module: where its text and buttons sit relative to
 * the screen edges on a phone, with and without a reported safe-area inset,
 * that it stays two lines of text beside its buttons, and what it says in
 * each state. Set STATION_UI_EVIDENCE_DIR to keep the PNGs.
 */

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const EVIDENCE = process.env.STATION_UI_EVIDENCE_DIR;

const FIXTURE = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { holdDecisionSurface } from '@/lib/custom-appearance/decision-surfaces';
import { cancelCustomAppearancePreview, customAppearancePreviewBar, previewCustomAppearance } from '@/lib/custom-appearance/preview';

function App() {
  return React.createElement('main', { className: 'fixture-page' },
    React.createElement('h1', null, 'Appearance'),
    ...Array.from({ length: 14 }, (_, i) =>
      React.createElement('section', { key: i, className: 'fixture-card', id: i === 0 ? 'probe' : undefined },
        'Background ' + (i + 1))));
}
document.getElementById('root').style.minHeight = '100vh';
createRoot(document.getElementById('root')).render(React.createElement(App));
const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
let release = null;
window.harness = {
  preview: ({ name = 'River valley', label, fromAgent = false, seconds = 20 } = {}) =>
    previewCustomAppearance(
      { version: 1, name, palette: {}, css: '#probe { outline: 1px solid rgb(5, 5, 5); }' },
      { fromAgent, label, seconds, onKeep: () => undefined, onDiscard: () => undefined },
    ),
  cancel: () => cancelCustomAppearancePreview(),
  hold: () => { release = holdDecisionSurface('tool-approval-decision'); },
  release: () => { release?.(); release = null; },
  view: () => {
    const bar = customAppearancePreviewBar();
    if (!bar) return null;
    // Reading the reason re-checks the page, as the bar does four times a second.
    const reason = bar.keepBlockedReason();
    const v = bar.view();
    return {
      title: v.title, note: v.note, blocked: v.blocked, clipped: v.clipped, mode: v.mode,
      focused: v.focused, ring: v.ring,
      reason,
      bar: box(v.bar), text: box(v.text), time: box(v.time), keep: box(v.keep), discard: box(v.discard),
      width: window.innerWidth, height: window.innerHeight,
    };
  },
};
`;

const PAGE_CSS = `
  body { margin: 0; background: var(--k-bg); color: var(--k-text); font-family: var(--k-font-ui); }
  .fixture-page { display: grid; gap: var(--k-space-3); padding: var(--k-space-4); }
  .fixture-card { padding: var(--k-space-5); border: 1px solid var(--k-line); border-radius: var(--k-radius-card); background: var(--k-panel); }
`;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}
interface View {
  title: string;
  note: string;
  blocked: string;
  clipped: boolean;
  mode: string;
  focused: string;
  ring: string;
  reason: string | null;
  bar: Box;
  text: Box;
  time: Box;
  keep: Box;
  discard: Box;
  width: number;
  height: number;
}

/** The title's 20px line and the 18px line under it. */
const TWO_LINES = 38;
const SIDE = 16;
const TOUCH_BOTTOM = 24;
const APPROVAL = 'Answer the approval first.';

async function fixture(options: Parameters<Browser['newPage']>[0]) {
  if (!chromiumIsInstalled(REPO_ROOT))
    throw new Error(
      'Playwright Chromium is not installed in this worktree; install it with `npm run install:playwright`.',
    );
  const made = await scrollBrowserFixture(FIXTURE, [], options);
  // The fixture aborts every request but its own page, so the bar's
  // `/fonts/dm-sans-latin.woff2` never arrives. Linux CI then draws DejaVu
  // Sans, which clips the background names this bar has to show in full.
  const fonts = resolve(import.meta.dirname, '../../public/fonts');
  await made.page.route('**/fonts/*', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    const file = resolve(fonts, name);
    if (!existsSync(file)) return route.abort();
    return route.fulfill({ path: file, contentType: 'font/woff2' });
  });
  await made.page.addStyleTag({ content: appCss() + PAGE_CSS });
  await made.page.waitForFunction(() => 'harness' in window);
  return made;
}

function driver(page: () => Page) {
  const call = <T>(name: string, arg?: unknown) =>
    page().evaluate(
      ([method, value]) =>
        (
          window as unknown as {
            harness: Record<string, (value?: unknown) => unknown>;
          }
        ).harness[method as string]!(value),
      [name, arg] as const,
    ) as Promise<T>;
  const view = async () => {
    await page().evaluate(async () => {
      await document.fonts.load('600 14px "DM Sans"');
      await document.fonts.ready;
    });
    expect(
      await page().evaluate(() => document.fonts.check('600 14px "DM Sans"')),
    ).toBe(true);
    return (await call<View | null>('view'))!;
  };
  return {
    call,
    view,
    /** A PNG in each theme; the bar wears the mode on screen. */
    shot: async (name: string) => {
      for (const theme of ['dark', 'light']) {
        await page().evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);
        await expect.poll(async () => (await view()).mode).toBe(theme);
        if (!EVIDENCE) continue;
        mkdirSync(EVIDENCE, { recursive: true });
        await page().screenshot({
          path: resolve(EVIDENCE, `preview-bar-${name}-${theme}.png`),
          animations: 'disabled',
        });
      }
    },
  };
}

const centre = (part: Box) => (part.top + part.bottom) / 2;

/** Text and both buttons keep `side` from the sides and `bottom` from the bottom edge. */
function expectInside(view: View, side: number, bottom: number) {
  for (const part of [view.text, view.keep, view.discard]) {
    expect(part.width).toBeGreaterThan(0);
    expect(part.left).toBeGreaterThanOrEqual(side);
    expect(part.right).toBeLessThanOrEqual(view.width - side);
    expect(part.bottom).toBeLessThanOrEqual(view.height - bottom);
  }
  // The bar's own background still reaches every edge it is fixed to.
  expect(view.bar.left).toBe(0);
  expect(view.bar.right).toBe(view.width);
  expect(Math.round(view.bar.bottom)).toBe(view.height);
}

/** One row: at most two lines of text, the buttons beside it on its centre line. */
function expectOneRow(view: View, side: number) {
  expect(view.text.height).toBeLessThanOrEqual(TWO_LINES + 1);
  expect(view.text.left).toBe(side);
  expect(view.discard.right).toBe(view.width - side);
  expect(view.keep.top).toBe(view.discard.top);
  expect(view.discard.left - view.keep.right).toBe(8);
  expect(view.keep.left).toBeGreaterThanOrEqual(view.text.right);
  expect(Math.abs(centre(view.keep) - centre(view.text))).toBeLessThanOrEqual(
    1,
  );
}

describe('appearance preview bar on a phone (390px, touch)', () => {
  let browser: Browser;
  let page: Page;
  const { call, view, shot } = driver(() => page);

  beforeAll(async () => {
    ({ browser, page } = await fixture({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    }));
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  test('its text and buttons keep a minimum distance from the bottom and side edges when the browser reports no inset', async () => {
    await call('preview', {
      name: 'Observatory Slate & Copper',
      label: 'River valley',
    });
    const shown = await view();
    expectInside(shown, SIDE, TOUCH_BOTTOM);
    expectOneRow(shown, SIDE);
    expect(shown.keep.height).toBeGreaterThanOrEqual(44);
    expect(shown.discard.height).toBeGreaterThanOrEqual(44);
    expect(shown.keep.bottom).toBe(shown.height - TOUCH_BOTTOM);
    // 12px above the buttons, the buttons, the touch floor, and the hairline.
    expect(shown.bar.height).toBe(12 + 44 + TOUCH_BOTTOM + 1);
    await shot('390-ready');
    await call('cancel');
  });

  test.each([
    'River valley',
    'Beacon coast',
    'Moonlit dunes',
    'My image',
    'Plain',
  ])(
    'it names the background that was picked, “%s”, in full and counts down with no keyboard hint',
    async (label) => {
      await call('preview', { name: 'Observatory Slate & Copper', label });
      const shown = await view();
      expect(shown.title).toBe(`Previewing “${label}”`);
      expect(shown.clipped).toBe(false);
      expect(shown.note).toMatch(/^Reverts in (20|19) s\.$/);
      expect(shown.blocked).toBe('');
      expect(shown.reason).toBeNull();
      expectOneRow(shown, SIDE);
      await call('cancel');
    },
  );

  test('an agent’s proposal says so before its name', async () => {
    await call('preview', { name: 'Harbor', fromAgent: true });
    const shown = await view();
    expect(shown.title).toBe('Agent proposal “Harbor”');
    expect(shown.clipped).toBe(false);
    expectOneRow(shown, SIDE);
    await shot('390-agent');
    await call('cancel');
  });

  test('while an approval is open it says what to do in place of the countdown, and recovers', async () => {
    await call('preview', { name: 'River valley' });
    await call('hold');
    const paused = await view();
    expect(paused.reason).toBe(APPROVAL);
    expect(paused.blocked).toBe(APPROVAL);
    expect(paused.title).toBe('Previewing “River valley”');
    // Still two lines: the instruction takes the countdown's place.
    expectOneRow(paused, SIDE);
    expectInside(paused, SIDE, TOUCH_BOTTOM);
    expect(paused.bar.height).toBe(12 + 44 + TOUCH_BOTTOM + 1);
    await shot('390-approval');
    await call('release');
    const ready = await view();
    expect(ready.reason).toBeNull();
    expect(ready.blocked).toBe('');
    expect(ready.note).toMatch(/^Reverts in \d+ s\.$/);
    expectOneRow(ready, SIDE);
    await call('cancel');
  });

  test('the line across the top drains as the countdown runs', async () => {
    await call('preview', { name: 'River valley', seconds: 4 });
    await page.waitForTimeout(100);
    const early = await view();
    expect(early.time.left).toBe(0);
    expect(Math.abs(early.time.top - early.bar.top)).toBeLessThanOrEqual(1);
    expect(early.time.width).toBeGreaterThan(early.width * 0.7);
    await page.waitForTimeout(2200);
    const late = await view();
    expect(late.time.width).toBeLessThan(early.width * 0.5);
    expect(late.time.width).toBeLessThan(early.time.width);
    await call('cancel');
  });

  test('a long name is cut with an ellipsis, not wrapped, inside the same edges', async () => {
    await call('preview', {
      name: 'Observatory Slate and Copper with a very long descriptive name that keeps going',
      fromAgent: true,
    });
    await call('hold');
    const shown = await view();
    expect(shown.clipped).toBe(true);
    expect(shown.title.startsWith('Agent proposal “Observatory')).toBe(true);
    expectInside(shown, SIDE, TOUCH_BOTTOM);
    expectOneRow(shown, SIDE);
    await shot('390-long');
    await call('release');
    await call('cancel');
  });

  test('a reported safe-area inset is added under the bar’s own padding', async () => {
    const session = await page.context().newCDPSession(page);
    const send = session.send.bind(session) as unknown as (
      method: string,
      params: unknown,
    ) => Promise<unknown>;
    await send('Emulation.setSafeAreaInsetsOverride', {
      insets: { bottom: 34, left: 20, right: 20 },
    });
    try {
      await call('preview', { name: 'River valley' });
      const shown = await view();
      // 12px of padding above a 34px inset; the sides take the larger inset.
      expectInside(shown, 20, 34 + 12);
      expectOneRow(shown, 20);
      expect(shown.keep.bottom).toBe(shown.height - 46);
      await shot('390-inset');
    } finally {
      await call('cancel');
      await send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    }
  });

  test('the Android app’s reported system bars are honoured when they change', async () => {
    await call('preview', { name: 'River valley' });
    expect((await view()).keep.bottom).toBe(844 - TOUCH_BOTTOM);
    await page.evaluate(() => {
      Object.assign(window, {
        StationAndroidInsets: {
          safeArea: () =>
            JSON.stringify({ top: 30, right: 0, bottom: 48, left: 0 }),
        },
      });
      window.dispatchEvent(new Event('station-android-insets'));
    });
    const shown = await view();
    expectInside(shown, SIDE, 48 + 12);
    expect(shown.keep.bottom).toBe(shown.height - 60);
    await page.evaluate(() => {
      delete (window as { StationAndroidInsets?: unknown })
        .StationAndroidInsets;
    });
    await call('cancel');
  });
});

describe('appearance preview bar on a small phone (360px, touch)', () => {
  let browser: Browser;
  let page: Page;
  const { call, view, shot } = driver(() => page);

  beforeAll(async () => {
    ({ browser, page } = await fixture({
      viewport: { width: 360, height: 740 },
      hasTouch: true,
      isMobile: true,
    }));
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  test('it is still one row of two lines, ready and while an approval is open', async () => {
    await call('preview', { name: 'River valley' });
    expectOneRow(await view(), SIDE);
    await call('hold');
    const paused = await view();
    expect(paused.blocked).toBe(APPROVAL);
    expectOneRow(paused, SIDE);
    expectInside(paused, SIDE, TOUCH_BOTTOM);
    await shot('360-approval');
    await call('release');
    await call('cancel');
  });
});

describe('appearance preview bar on a desktop (1440px, keyboard)', () => {
  let browser: Browser;
  let page: Page;
  const { call, view, shot } = driver(() => page);

  beforeAll(async () => {
    ({ browser, page } = await fixture({
      viewport: { width: 1440, height: 900 },
    }));
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  test('it is the same row, with the app’s desktop button height, and offers Escape', async () => {
    await call('preview', { name: 'River valley' });
    const shown = await view();
    expect(shown.note).toMatch(/^Reverts in (20|19) s\. Esc reverts now\.$/);
    expectInside(shown, SIDE, 12);
    expectOneRow(shown, SIDE);
    expect(shown.keep.height).toBe(36);
    // The two lines of text set the height: 12px above and below them.
    expect(shown.bar.height).toBe(12 + TWO_LINES + 12 + 1);
    await shot('1440-ready');
    await call('hold');
    const paused = await view();
    expect(paused.blocked).toBe(APPROVAL);
    expectOneRow(paused, SIDE);
    await shot('1440-approval');
    await call('release');
    await call('cancel');
  });

  test('Tab reaches Keep then Discard, each with a visible focus ring, and nothing is focused before', async () => {
    await call('preview', { name: 'River valley' });
    // Not focused on mount: an Enter meant for the page must not keep it.
    expect((await view()).focused).toBe('');
    await page.keyboard.press('Tab');
    const first = await view();
    expect(first.focused).toBe('keep');
    expect(first.ring).toBe('2px');
    await page.keyboard.press('Tab');
    const second = await view();
    expect(second.focused).toBe('discard');
    expect(second.ring).toBe('2px');
    await shot('1440-focus');
    await call('cancel');
  });
});
