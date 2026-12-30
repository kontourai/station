import { dirname, resolve } from 'node:path';
import {
  expect as expectBrowser,
  type Locator,
  type Page,
} from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * The dock's toolbar has no room for words. While the list refreshed, its
 * status read "Refreshing chats…" at full length: the desktop search field
 * collapsed to an empty 26px box beside it, and on a phone the header's
 * "Chats" title truncated to "C.". The status is now the glyph alone, with the
 * words kept for screen readers and the tooltip.
 *
 * This mounts the real panels and the real stylesheets in Chromium:
 * - 1440: the real `ChatDockInboxPanel`. The search field is the same width
 *   refreshing as idle.
 * - 390: the real `MobileInboxPanel`, its tools rendered through `toolsHost`
 *   into a stand-in for the dock's header (the header's own markup and class
 *   names, without the connection and project providers it needs). The title
 *   never truncates while the list refreshes.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW} from './src-ui/src/app-shell/chat-workspace-preview';
  import {ChatDockInboxPanel} from './src-ui/src/components/chat-dock/ChatDockInboxPanel';
  import {MobileInboxPanel} from './src-ui/src/components/chat-dock/MobileInboxPanel';
  import {useListRefresh} from './src-ui/src/components/refresh/ListRefresh';
  import {deviceSettingsStore} from './src-ui/src/lib/device-settings-store';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  const items = [
    {id:'saved', kind:'orchestration', kindLabel:'Conversation', title:'Review the inbox', projectSlug:'station', projectLabel:'Station', agentSlug:'codex', agentLabel:'Codex', provider:'codex', modelLabel:'GPT', updatedAt:Date.now(), lifecycleLabel:'Running'},
  ];
  function useControlledRefresh() {
    return useListRefresh({
      scope: 'screen',
      refresh: () => new Promise((resolve) => { window.finishRefresh = resolve; }),
    });
  }
  function Desktop({ held, ...props }) {
    const rows = held ? [...items, {
      ...items[0], id:'remote', kind:'remote-session', title:'Remote approval',
      environmentId:'remote-station', environmentLabel:'Build server', lifecycleLabel:'Needs attention',
    }] : items;
    const refresh = useControlledRefresh();
    window.startRefresh = () => refresh.run();
    return (
      <div style={{width: props.maxWidth ?? 340}}>
        <ChatDockInboxPanel {...props} items={rows}
          sync={{failed: held, heldSince: held ? Date.now() : undefined, pending: false, updating: false, refresh}} />
      </div>
    );
  }
  function Phone(props) {
    const refresh = useControlledRefresh();
    const [host, setHost] = React.useState(null);
    window.startRefresh = () => refresh.run();
    return (
      <>
        <div className="chat-dock__header chat-dock__mobile-header" data-testid="header">
          <div className="chat-dock__mobile-leading">
            <button type="button" className="app-toolbar__icon-btn chat-dock__mobile-header-icon" aria-label="Toggle menu">M</button>
          </div>
          <div className="chat-dock__mobile-identity">
            <span className="chat-dock__mobile-identity-lines">
              <span className="chat-dock__mobile-title chat-dock__mobile-title-text">Chats</span>
            </span>
          </div>
          <div className="chat-dock__mobile-actions">
            <div className="chat-dock__mobile-inbox-tools" ref={setHost} />
            <button type="button" className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-extent" aria-label="Full screen chat">E</button>
          </div>
        </div>
        {host && <MobileInboxPanel {...props} open tasks={items} toolsHost={host}
          triggerRef={React.createRef()} onClose={() => {}} refresh={refresh} />}
      </>
    );
  }
  window.mount = ({mobile, maxWidth, held}) => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    const props = {
      agents: [{slug:'codex', name:'Codex', engineId:'codex'}],
      activeChatSessionId: null, openChatSessionIds: [],
      onFocusChat: () => {}, onOpenConversation: () => true, onOpenSession: () => {},
    };
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><NavigationProvider><KeyboardShortcutsProvider><ToastProvider>
        {mobile ? <Phone {...props} /> : (
          <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: maxWidth !== undefined}}>
            <Desktop {...props} held={held} maxWidth={maxWidth} onNewChat={() => {}} />
          </ChatWorkspacePreviewContext.Provider>
        )}
      </ToastProvider></KeyboardShortcutsProvider></NavigationProvider></QueryClientProvider>,
    );
  };
`;

// The inbox reads remote detail through the host's request scope; none here.
const scopeStub: Plugin = {
  name: 'dock-toolbar-no-remote-detail-reads',
  setup(build) {
    build.onResolve({ filter: /ApiBaseContext$/ }, async (args) => {
      if (args.pluginData?.real) return;
      const real = await build.resolve(args.path, {
        resolveDir: args.resolveDir,
        kind: args.kind,
        pluginData: { real: true },
      });
      return { path: real.path, namespace: 'toolbar-scope-stub' };
    });
    build.onLoad({ filter: /.*/, namespace: 'toolbar-scope-stub' }, (args) => ({
      contents: `export * from ${JSON.stringify(args.path)}; export const useHostRequestAuthorityScope = () => null;`,
      loader: 'tsx',
      resolveDir: dirname(args.path),
    }));
  },
};

async function open(
  width: number,
  height: number,
  mobile: boolean,
  maxWidth?: number,
  held = false,
) {
  const fixtureResult = await scrollBrowserFixture(
    fixture,
    [scopeStub],
    mobile ? { hasTouch: true, isMobile: true } : {},
  );
  const { page } = fixtureResult;
  await page.setViewportSize({ width, height });
  await page.addStyleTag({
    content: [
      'src-ui/src/index.css',
      'src-ui/src/components/control-surfaces.css',
      // The header's own layout: without it the stand-in title has nothing
      // that could truncate.
      'src-ui/src/components/chat-dock/ChatDockHeader.css',
    ]
      .map((path) => resolveCssImports(resolve(path)))
      .join('\n'),
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(
    (options) => {
      (
        window as unknown as {
          mount: (options: {
            mobile: boolean;
            maxWidth?: number;
            held: boolean;
          }) => void;
        }
      ).mount(options);
    },
    { mobile, maxWidth, held },
  );
  await page
    .getByRole('button')
    .filter({ has: page.getByText('Review the inbox', { exact: true }) })
    .waitFor();
  return fixtureResult;
}

// The text of `element` that has a box on the page: a screen-reader-only span
// is in the DOM and has none.
const visibleTextOf = (element: Locator) =>
  element.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const visible: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent?.trim() || !parent) continue;
      const box = parent.getBoundingClientRect();
      if (box.width > 1 && box.height > 1) visible.push(node.textContent);
    }
    return visible;
  });

const startRefresh = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { startRefresh: () => void }).startRefresh(),
  );

test('1440: the dock search field is the same width while the list refreshes, and the status is a glyph with its words kept for screen readers', async () => {
  const { page, browser, errors } = await open(1440, 900, false);
  try {
    const search = page.getByRole('searchbox', { name: 'Search chats' });
    const idle = (await search.boundingBox())?.width ?? 0;
    expect(idle).toBeGreaterThan(80);

    await startRefresh(page);
    const pill = page.locator('.list-refresh__pill');
    await pill.waitFor();
    expect((await search.boundingBox())?.width).toBe(idle);

    // One glyph: the label is in the DOM for assistive technology and the
    // tooltip, and no text node of the pill is visible.
    await expectBrowser(pill).toHaveAttribute('title', 'Refreshing chats…');
    await expectBrowser(pill).toHaveText('Refreshing chats…');
    const visibleText = await visibleTextOf(pill);
    expect(visibleText).toEqual([]);
    expect(
      (await pill.boundingBox())?.width ?? Number.POSITIVE_INFINITY,
    ).toBeLessThanOrEqual(20);
    await expectBrowser(page.locator('.list-refresh__status')).toHaveAttribute(
      'aria-live',
      'polite',
    );

    await page.evaluate(() =>
      (window as unknown as { finishRefresh: () => void }).finishRefresh(),
    );
    await expectBrowser(pill).toHaveAttribute('title', 'Updated');
    expect((await search.boundingBox())?.width).toBe(idle);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);

/** The bar's boxes, and what its New chat button says, at one width. */
async function bar(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const found = document.querySelector(selector);
      if (!found?.getClientRects().length) return null;
      const { x, y, width, height } = found.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    };
    return {
      bar: box('.chat-list-bar')!,
      field: box('.chat-list-bar__field')!,
      create: box('.chat-list-bar__new')!,
      heading: box('.chat-dock-inbox__section-header')!,
      row: box('.inbox-row')!,
      typing: box('.chat-list-bar__field > input')!,
      word: (
        document.querySelector('.chat-list-bar__new') as HTMLElement
      ).innerText.trim(),
    };
  });
}

test('the bar stays one line at every width, and a filter moves nothing', async () => {
  const { page, browser, errors } = await open(1440, 900, false, 560);
  try {
    const edge = page.getByRole('separator', { name: 'Resize chats column' });
    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    const words: string[] = [];
    for (const [key, width] of [
      ['Home', 240],
      ['End', 560],
    ] as const) {
      await edge.press(key);
      await expectBrowser(edge).toHaveAttribute('aria-valuenow', `${width}`);
      const plain = await bar(page);
      words.push(plain.word);
      expect(plain.bar[3], `${width}: one line`).toBeLessThan(60);
      expect(plain.field[1]).toBe(plain.create[1]);
      expect(plain.field[3]).toBe(plain.create[3]);
      // One left and one right edge for the bar and the rows' cards.
      expect(plain.row[0], `${width}: left edge`).toBe(plain.field[0]);
      expect(plain.row[0]! + plain.row[2]!, `${width}: right edge`).toBe(
        plain.create[0]! + plain.create[2]!,
      );
      expect(plain.typing[2], `${width}: room to type`).toBeGreaterThan(70);

      await page.getByRole('button', { name: 'Filter chats' }).click();
      await page
        .getByRole('menuitemradio', { name: 'This Station', exact: true })
        .click();
      await page.getByRole('button', { name: 'Show all chats' }).waitFor();
      const filtered = await bar(page);
      for (const part of ['bar', 'field', 'create', 'heading'] as const)
        expect(filtered[part], `${width}: ${part}`).toEqual(plain[part]);
      expect(
        filtered.typing[2],
        `${width}: room to type beside the chip`,
      ).toBeGreaterThan(40);
      await page.getByRole('button', { name: 'Show all chats' }).click();
      await page
        .getByRole('button', { name: 'Filter chats', exact: true })
        .waitFor();
    }
    // The plus alone when narrow, the words when there is room.
    expect(words).toEqual(['', 'New chat']);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);

test('the narrowest Chats column keeps Refresh and the hidden chat count reachable', async () => {
  const { page, browser, errors } = await open(1440, 900, false, 560, true);
  try {
    await page
      .getByRole('separator', { name: 'Resize chats column' })
      .press('Home');
    await page.getByRole('button', { name: 'Filter chats' }).click();
    await page
      .getByRole('menuitemradio', { name: 'This Station', exact: true })
      .click();
    const show = page.getByRole('button', {
      name: /1 more needs you outside this filter/,
    });
    await show.waitFor({ timeout: 5000 });
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    const evidence = process.env.STATION_UI_EVIDENCE_DIR;
    if (evidence)
      await page.locator('.chat-dock-inbox').screenshot({
        path: `${evidence}/filtered-chats-240.png`,
      });
    const showBox = await show.boundingBox();
    const refreshBox = await refresh.boundingBox();
    expect(showBox).toBeTruthy();
    expect(refreshBox).toBeTruthy();
    expect(
      showBox!.x + showBox!.width <= refreshBox!.x ||
        showBox!.y + showBox!.height <= refreshBox!.y,
    ).toBe(true);
    await refresh.click({ trial: true, timeout: 3000 });
    await show.click({ trial: true, timeout: 3000 });
    const list = page.locator('.chat-dock-inbox__scroll');
    expect(await list.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);

test('390: the Chats title does not truncate while the list refreshes', async () => {
  const { page, browser, errors } = await open(390, 844, true);
  try {
    const title = page.locator('.chat-dock__mobile-title-text');
    const fits = () =>
      title.evaluate((element) => ({
        scroll: element.scrollWidth,
        client: element.clientWidth,
        text: element.textContent,
      }));
    const before = await fits();
    expect(before.scroll).toBeLessThanOrEqual(before.client);

    await startRefresh(page);
    const pill = page.locator('.list-refresh__pill');
    await pill.waitFor();
    await expectBrowser(pill).toHaveText('Refreshing chats…');
    // The words are for screen readers: nothing of the pill is drawn as text.
    expect(await visibleTextOf(pill)).toEqual([]);
    // The title never gives ground to the tools beside it.
    expect(
      await page
        .locator('.chat-dock__mobile-identity')
        .evaluate((element) => getComputedStyle(element).flexShrink),
    ).toBe('0');
    const during = await fits();
    expect(during.text).toBe('Chats');
    expect(during.scroll).toBeLessThanOrEqual(during.client);
    // The header does not spill past the viewport either.
    const spill = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(spill).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);
