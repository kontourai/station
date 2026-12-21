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
  function Desktop(props) {
    const refresh = useControlledRefresh();
    window.startRefresh = () => refresh.run();
    return (
      <div style={{width: props.maxWidth ?? 340}}>
        <ChatDockInboxPanel {...props} items={items} onOpenHistory={() => {}}
          sync={{failed: false, pending: false, updating: false, refresh}} />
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
  window.mount = ({mobile, maxWidth}) => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    const props = {
      agents: [{slug:'codex', name:'Codex', engineId:'codex'}],
      activeChatSessionId: null, openChatSessionIds: [],
      onFocusChat: () => {}, onOpenConversation: () => true, onOpenSession: () => {},
    };
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><NavigationProvider><ToastProvider>
        {mobile ? <Phone {...props} /> : (
          <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: maxWidth !== undefined}}>
            <Desktop {...props} maxWidth={maxWidth} onNewChat={() => {}} />
          </ChatWorkspacePreviewContext.Provider>
        )}
      </ToastProvider></NavigationProvider></QueryClientProvider>,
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
          mount: (options: { mobile: boolean; maxWidth?: number }) => void;
        }
      ).mount(options);
    },
    { mobile, maxWidth },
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

test('keyboard resizing gives search a separate line only in a narrow dock', async () => {
  const { page, browser, errors } = await open(1440, 900, false, 560);
  try {
    const edge = page.getByRole('separator', { name: 'Resize chats column' });
    const search = page.getByRole('searchbox', { name: 'Search chats' });
    const scope = page.getByRole('combobox', { name: 'Scope for Chats' });
    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    await edge.press('Home');
    await expectBrowser(edge).toHaveAttribute('aria-valuenow', '240');
    await expectBrowser(
      page.getByRole('button', { name: 'Row details' }),
    ).toBeVisible();
    const label = await scope.evaluate((select: HTMLSelectElement) => {
      const style = getComputedStyle(select);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = style.font;
      const text = select.selectedOptions[0]!.text;
      return {
        text,
        available:
          select.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        required: context.measureText(text).width,
      };
    });
    expect(label.text).toBe('All work');
    expect(label.available).toBeGreaterThanOrEqual(label.required);
    const narrow = await search.boundingBox();
    expect(narrow!.width).toBeGreaterThan(180);
    expect(narrow!.y + narrow!.height).toBeLessThanOrEqual(
      (await scope.boundingBox())!.y,
    );
    await edge.press('End');
    await expectBrowser(edge).toHaveAttribute('aria-valuenow', '560');
    const wide = await search.boundingBox();
    const beside = await scope.boundingBox();
    expect(wide!.x + wide!.width).toBeLessThanOrEqual(beside!.x);
    expect(wide!.y + wide!.height / 2).toBeCloseTo(
      beside!.y + beside!.height / 2,
      0,
    );
    await expectBrowser(edge).toBeFocused();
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
