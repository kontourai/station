// @vitest-environment jsdom

/**
 * #90 D9: the float's pill controls are 44px touch targets, measured in a
 * real Chromium against the real cascade (`index.css`, then this chunk's
 * `FloatOverChat.css`), not read out of the stylesheet. jsdom lays nothing
 * out, so a stylesheet read cannot see a later `max-height`, a `transform` or
 * a `zoom` on the same rule, a global rule that outranks it, or an ancestor
 * that scales the pill; a measured box does.
 *
 * The markup is the real component's: `FloatOverChat` renders in jsdom with
 * the pill opened, and that DOM is what Chromium styles. Each control is
 * measured at rest and while hovered, focused and pressed, at a phone and a
 * desktop viewport. State selectors this markup never enters stay with the
 * same-sheet scan in `FloatOverChat.test.tsx`.
 */

import { resolve } from 'node:path';
import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { resolveCssImports } from '../../../../tests/helpers/css-cascade-fixture';
import { MIN_TOUCH_TARGET_PX } from '../../../../tests/helpers/touch-target';

vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({ settings: {} }),
}));
vi.mock('../../contexts/useOpenInRegion', () => ({
  useOpenBrowserSessionInRegion: () => () => {},
  describeOpenInRegionRefusal: (reason: string) => reason,
}));
// An agent holds control, so the pill carries every one of its controls
// (Take control only renders when the person can claim).
vi.mock('../../live-surface/LiveSurfaceCanvas', () => ({
  LiveSurfaceCanvas: (props: { onControlState?: (state: unknown) => void }) => {
    const { onControlState } = props;
    useEffect(() => {
      onControlState?.({
        status: 'live',
        tone: 'agent',
        claimControl: async () => {},
        immersive: false,
        enterImmersive: () => {},
      });
    }, [onControlState]);
    return <div data-testid="float-canvas" />;
  },
}));

import FloatOverChat from '../FloatOverChat';
import { resetFloatStoreForTests } from '../floatStore';

// The pill is the shared `.live-surface-controls`, styled by the live
// view's sheet (loaded with the canvas chunk the float mounts).
const css = [
  '../../index.css',
  '../../live-surface/LiveSurfaceCanvas.css',
  '../FloatOverChat.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');

const SESSION: BrowserSessionView = {
  browserSessionId: 'bs_0f8f7c1e-9a41-4f2b-9d4a-2b8b1c0e5a77',
  projectId: 'p-alpha',
  projectSlug: 'alpha',
  principalKey: 'operator',
  reach: 'operator',
  threadId: 'conversation-1',
  url: 'https://example.com/path',
  viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  generation: 1,
  state: 'live',
  createdAt: '2026-09-22T12:00:00.000Z',
  updatedAt: '2026-09-22T12:00:00.000Z',
  history: { entries: [], total: 0 },
  activity: {
    agentDriven: true,
    lastDriver: { kind: 'agent', sessionId: 'agent-session-1' },
  },
  surfaceId: 'browser:0f8f7c1e-9a41-4f2b-9d4a-2b8b1c0e5a77:g1',
};

const COMPOSER_HEIGHT = 120;

function rect(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** The open pill's DOM, as the real component renders it over a chat body. */
async function openPillMarkup(chat: {
  width: number;
  height: number;
}): Promise<string> {
  const area = document.createElement('div');
  document.body.appendChild(area);
  area.getBoundingClientRect = () => rect(0, 0, chat.width, chat.height);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains('float-over-chat__anchor')
        ? rect(0, chat.height - COMPOSER_HEIGHT, chat.width, 0)
        : rect(0, 0, 0, 0);
    },
  );
  const transport = vi.fn(async (input: unknown) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/browser/projects/alpha/access')
      return Response.json({
        success: true,
        data: {
          projectId: 'p-alpha',
          role: 'operator',
          principalKey: 'operator',
          operator: true,
          browser: 'ready',
        },
      });
    if (url.pathname === '/api/browser/sessions')
      return Response.json({
        success: true,
        data: [{ ...SESSION, serverNow: new Date().toISOString() }],
      });
    return Response.json({ success: false }, { status: 404 });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <FloatOverChat
        session={{
          id: 'tab-1',
          conversationId: 'conversation-1',
          projectSlug: 'alpha',
        }}
        transport={transport as never}
      />
    </QueryClientProvider>,
    { container: area },
  );
  await screen.findByTestId('float-canvas');
  fireEvent.click(
    screen.getByRole('button', { name: /^Floating browser controls/ }),
  );
  await screen.findByRole('toolbar', { name: 'Floating browser' });
  const markup = area.innerHTML;
  client.clear();
  return markup;
}

let browser: Awaited<ReturnType<typeof chromium.launch>>;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetFloatStoreForTests();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

// The chat body fills a phone's width; on a desktop it is the dock's column.
test.each([
  { viewport: { width: 390, height: 844 }, chat: { width: 390, height: 700 } },
  { viewport: { width: 1280, height: 800 }, chat: { width: 900, height: 700 } },
])(
  'every pill control renders at least 44x44 at rest, hovered, focused and pressed, at $viewport.width px',
  async ({ viewport, chat }) => {
    const markup = await openPillMarkup(chat);
    const failures: string[] = [];
    const page = await browser.newPage({ viewport });
    try {
      await page.setContent(
        `<!doctype html><html><head><style>${css}</style></head><body>` +
          `<div style="position:relative;width:${chat.width}px;height:${chat.height}px">${markup}</div>` +
          '</body></html>',
      );
      const controls = page
        .getByRole('toolbar', { name: 'Floating browser' })
        .getByRole('button');
      const names: string[] = [];
      for (const control of await controls.all())
        names.push(
          (await control.getAttribute('aria-label')) ??
            (await control.innerText()).trim(),
        );
      // The exact set: a control added later is measured, not skipped.
      expect(names).toEqual([
        'Move floating browser. Arrow keys move it; Shift and an arrow key resize it.',
        'Take control',
        'Full screen',
        'Open in Browser pane',
        'Match my viewport',
        'Make floating window smaller',
        'Make floating window larger',
        'Minimize floating browser',
        'End browser session for everyone',
        'Close floating browser',
      ]);
      const measure = async (state: string) => {
        for (const [index, control] of (await controls.all()).entries()) {
          const box = await control.boundingBox();
          const label = `${state}: ${names[index]}`;
          if (box === null) failures.push(`${label}: not rendered`);
          else if (
            box.width < MIN_TOUCH_TARGET_PX ||
            box.height < MIN_TOUCH_TARGET_PX
          )
            failures.push(`${label}: ${box.width}x${box.height}`);
        }
      };
      await measure('at rest');
      for (const [index, control] of (await controls.all()).entries()) {
        // The raw pointer, not `locator.hover()`: a control that shrinks under
        // the pointer never settles, and its actionability wait would time out
        // instead of reporting the size.
        await control.scrollIntoViewIfNeeded();
        const box = await control.boundingBox();
        if (box === null) continue;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        // A pointer that lands elsewhere (off screen, under another element)
        // would measure the resting state and call it hovered.
        expect(
          await control.evaluate(
            (element, [px, py]) =>
              element.contains(document.elementFromPoint(px, py)),
            [x, y],
          ),
          names[index],
        ).toBe(true);
        await page.mouse.move(x, y);
        await measure(`hovering "${names[index]}"`);
        await control.focus();
        await measure(`focusing "${names[index]}"`);
        await page.mouse.down();
        await measure(`pressing "${names[index]}"`);
        await page.mouse.up();
      }
    } finally {
      await page.close();
    }
    expect(failures).toEqual([]);
  },
  120_000,
);

// The revealed chrome must leave the picture mostly visible: one row of
// controls over the player's top edge, never a caption row stacked on it.
test.each([
  {
    theme: 'dark',
    viewport: { width: 390, height: 844 },
    chat: { width: 390, height: 700 },
  },
  {
    theme: 'light',
    viewport: { width: 390, height: 844 },
    chat: { width: 390, height: 700 },
  },
  {
    theme: 'dark',
    viewport: { width: 1440, height: 900 },
    chat: { width: 900, height: 700 },
  },
])(
  'the open pill is one row of controls over the picture ($theme, $viewport.width px)',
  async ({ theme, viewport, chat }) => {
    const markup = await openPillMarkup(chat);
    const page = await browser.newPage({ viewport });
    try {
      await page.setContent(
        `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head><body>` +
          `<div style="position:relative;width:${chat.width}px;height:${chat.height}px">${markup}</div>` +
          '</body></html>',
      );
      const geometry = await page.evaluate(() => {
        const box = (element: Element) => element.getBoundingClientRect();
        const pill = document.querySelector('.float-over-chat__pill')!;
        const player = document.querySelector('.float-over-chat__player')!;
        const controls = [...pill.querySelectorAll('button')].map(
          (button) => box(button).height,
        );
        return {
          pill: box(pill).height,
          tallestControl: Math.max(...controls),
          player: box(player).height,
          status: pill.querySelector('.float-over-chat__pill-status')
            ? box(pill.querySelector('.float-over-chat__pill-status')!)
            : null,
        };
      });
      // One row: no taller than its tallest control plus the pill's own
      // padding and border.
      expect(geometry.pill).toBeLessThanOrEqual(geometry.tallestControl + 8);
      expect(geometry.pill).toBeLessThan(geometry.player / 3);
      // Who is in control is still shown, as a mark in that row.
      expect(geometry.status?.width).toBeGreaterThan(0);
      const evidence = process.env.STATION_UI_EVIDENCE_DIR;
      if (evidence) {
        // A picture behind the chrome, so the screenshot shows what it covers.
        await page.addStyleTag({
          content:
            '[data-testid="float-canvas"]{position:absolute;inset:0;background:linear-gradient(135deg,#3a7bd5,#00d2ff 50%,#f7971e)}',
        });
        await page.locator('.float-over-chat__player').screenshot({
          path: `${evidence}/float-pill-${theme}-${viewport.width}.png`,
        });
      }
    } finally {
      await page.close();
    }
  },
  120_000,
);
