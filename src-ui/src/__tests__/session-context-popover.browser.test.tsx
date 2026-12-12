/**
 * #3888: the session context card's collapsed-chip popover
 * (SessionContextSheet) opens on whichever side of the chip has more room,
 * as measured by ResponsiveDialogSurface (`data-anchor-side`), and caps itself
 * to that room. Real component and stylesheets in Chromium, with the chip
 * where a dock's header puts it: near the top of an 820px window (a tall or
 * maximized dock) and low in it (a bottom dock).
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const ROOT = resolve(import.meta.dirname, '../../..');
/** The app cascade, then the popover's own sheet, in the app's order. */
function appCss(): string {
  const css = [
    'src-ui/src/index.css',
    'src-ui/src/components/chat-dock/SessionContextChip.css',
    'src-ui/src/components/chat-dock/SessionContextCard.css',
  ]
    .map((path) => resolveCssImports(resolve(ROOT, path)))
    .join('\n');
  assertNoImportsSurvive(css);
  return css;
}

const VIEWPORT = { width: 1280, height: 820 };

async function popoverFixture(
  state: 'worktree' | 'no-worktree' | 'older-host' = 'worktree',
) {
  let worktreeReads = 0;
  const fixture = await scrollBrowserFixture(
    `
    import React, {useEffect, useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {SessionContextSheet} from './src-ui/src/components/chat-dock/SessionContextSheet';
    import {useSessionWorktreeFacts} from './src-ui/src/components/chat-dock/useSessionWorktree';
    import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    const client = new QueryClient({defaultOptions: {queries: {retry: false, enabled: false}}});
    function App() {
      const chip = useRef(null);
      const [top, setTop] = useState(null);
      const [open, setOpen] = useState(false);
      const worktreeFacts = useSessionWorktreeFacts('fixture-chat').data;
      useEffect(() => { window.__placeChip = (y) => setTop(y); }, []);
      return <>
        {top !== null && <button ref={chip} type="button" className="session-context-chip" aria-haspopup="dialog" aria-expanded={open}
          style={{position: 'fixed', top, right: 240}} onClick={() => setOpen(true)}>Working</button>}
        {open && <SessionContextSheet
          anchorRef={chip}
          returnFocusTarget={chip.current}
          onClose={() => setOpen(false)}
          workspace={{projectName: 'station', directory: '/Users/dev/src/station', action: {label: 'Open in Coding', onSelect() {}}}}
          gitStatus={{isRepo: true, branch: 'fix/session-surfaces', changes: ['a.ts', 'b.ts', 'c.ts'], staged: 0, unstaged: 3, untracked: 0, ahead: 2, behind: 0, lastCommit: null}}
          onOpenChanges={() => {}}
          status={{text: 'Working · 2m', tone: 'active'}}
          backgroundTasksRunning={2}
          onOpenBackgroundTasks={() => {}}
          pendingMessages={1}
          conversationId="fixture-chat"
          worktreeFacts={worktreeFacts}
          inventory={{onOpen() {}}}
        />}
      </>;
    }
    document.documentElement.dataset.theme = 'dark';
    createRoot(document.getElementById('root')).render(
      <ApiBaseProvider>
        <QueryClientProvider client={client}>
          <NavigationProvider><App/></NavigationProvider>
        </QueryClientProvider>
      </ApiBaseProvider>
    );
  `,
    [],
    {},
    async (page) => {
      await page.route(
        '**/sessions/fixture-chat/worktree-settlement',
        (route) => {
          worktreeReads += 1;
          return state !== 'older-host'
            ? route.fulfill({
                json: {
                  success: true,
                  data: {
                    settlement: null,
                    worktree:
                      state === 'worktree'
                        ? {
                            path: '/workspace/station-worktrees/fixture-chat',
                            branch: 'station/session/fixture-chat',
                            baseRef: 'main',
                            createdAt: '2026-11-01T00:00:00Z',
                          }
                        : null,
                  },
                },
              })
            : route.fulfill({ status: 404, body: 'Not found' });
        },
      );
    },
  );
  await fixture.page.setViewportSize(VIEWPORT);
  await fixture.page.addStyleTag({ content: appCss() });
  return { ...fixture, worktreeReads: () => worktreeReads };
}

async function openAt(page: Page, chipTop: number, hasWorktree = false) {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __placeChip?: unknown }).__placeChip ===
      'function',
  );
  await page.evaluate((y) => {
    (window as unknown as { __placeChip(y: number): void }).__placeChip(y);
  }, chipTop);
  await page.getByRole('button', { name: 'Working' }).click();
  const panel = page.locator('.session-context-sheet-panel');
  await panel.waitFor();
  if (hasWorktree)
    await panel.getByRole('button', { name: 'Discard worktree' }).waitFor();
  // The surface measures the chip after mount; let placement settle.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  return page.evaluate(() => {
    const chip = document
      .querySelector('.session-context-chip')!
      .getBoundingClientRect();
    const panel = document.querySelector<HTMLElement>(
      '.session-context-sheet-panel',
    )!;
    const rect = panel.getBoundingClientRect();
    return {
      side: document
        .querySelector('.session-context-sheet-overlay')!
        .getAttribute('data-anchor-side'),
      chipTop: chip.top,
      chipBottom: chip.bottom,
      top: rect.top,
      bottom: rect.bottom,
      scrolls: panel.scrollHeight > panel.clientHeight + 1,
      viewport: window.innerHeight,
    };
  });
}

test('a chip low in the window (a bottom dock) opens its popover upward, unscrolled', async () => {
  const { browser, page, errors } = await popoverFixture();
  try {
    // Enough room above the chip for the worktree row as well.
    const placed = await openAt(page, 560, true);
    expect(placed.side).toBe('above');
    expect(placed.bottom).toBeLessThanOrEqual(placed.chipTop);
    expect(placed.top).toBeGreaterThanOrEqual(0);
    expect(placed.scrolls).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each(['no-worktree', 'older-host'] as const)(
  'Details opens repeatedly without another worktree request (%s)',
  async (state) => {
    const { browser, page, errors, worktreeReads } =
      await popoverFixture(state);
    try {
      await expect.poll(worktreeReads).toBe(1);
      await openAt(page, 60);
      await page.getByRole('button', { name: 'Close chat context' }).click();
      await page
        .getByRole('dialog', { name: 'This chat' })
        .waitFor({ state: 'hidden' });
      await openAt(page, 60);
      expect(
        await page.getByRole('button', { name: 'Discard worktree' }).count(),
      ).toBe(0);
      expect(worktreeReads()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('a chip near the top of the window opens its popover downward, inside the viewport', async () => {
  const { browser, page, errors } = await popoverFixture();
  try {
    const placed = await openAt(page, 60, true);
    expect(placed.side).toBe('below');
    expect(placed.top).toBeGreaterThanOrEqual(placed.chipBottom);
    expect(placed.bottom).toBeLessThanOrEqual(placed.viewport);
    expect(placed.scrolls).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
