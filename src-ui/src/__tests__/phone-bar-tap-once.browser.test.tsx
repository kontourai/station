import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * One tap on a phone chat bar does one thing, with Chromium's own touch
 * input.
 *
 * The defect: tapping Back to chats in an open chat showed the Chats list
 * and then opened the Open chat dialog over it. The bar's drag gesture
 * (`useChatDockVerticalDrag`) answers a tap by clicking the control itself,
 * and that click swapped the open chat's bar for the list. Chromium then
 * dispatched the tap's own click at whatever was under the finger by then.
 * While the list's bar is still loading, that click lands on the pending bar.
 * The list's tools come with the bar and never stand in the list meanwhile, so
 * its rows stay where they are.
 *
 * Real: the gesture hook with the options `useDockShellChrome` gives a
 * phone's bar, `ChatWorkspaceHeader`, `ChatDockMobileHeader` behind
 * `LazyBoundary`, `MobileInboxPanel` with its tools and rows, every
 * stylesheet, and the touch sequence (`Input.dispatchTouchEvent`), from which
 * Chromium makes the click.
 *
 * A stand-in: `ChatDock`'s choice between the two bars and its pending bar
 * (copied from it; the real one needs the whole provider stack), when the
 * list's bar finishes loading (held until released, as a slow connection
 * holds it), and what Search chats and a chat's row open (counters).
 */
const fixture = `
import React, { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import '@/components/chat/chat.css';
import '@/components/chat-dock/DockShell.css';
import '@/components/chat-dock/ChildChatNavigation.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from '@/app-shell/chat-workspace-preview';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { LazyBoundary } from '@/components/LazyBoundary';
import { ChatWorkspaceHeader } from '@/components/chat-dock/ChatWorkspaceHeader';
import { ChatDockMobileHeader } from '@/components/chat-dock/ChatDockMobileHeader';
import { MobileInboxPanel } from '@/components/chat-dock/MobileInboxPanel';
import { useChatDockVerticalDrag } from '@/hooks/useChatDockVerticalDrag';

const noop = () => {};
const inboxTrigger = createRef();
const paletteAnchor = createRef();
const detailsTrigger = createRef();
window.counts = { searches: 0, opens: 0, transcript: 0 };

// The list's bar arrives when the test lets it, as its chunk does.
let releaseBar;
const barChunk = new Promise((done) => { releaseBar = done; });
window.releaseBar = () => releaseBar({ default: ChatDockMobileHeader });
const loadBar = () => barChunk;

const rows = [
  // A chat open in this browser: its row focuses that chat.
  { id: 'saved', kind: 'orchestration', kindLabel: 'Conversation', title: 'Review the inbox',
    chatSessionId: 'chat-1', projectSlug: 'station', projectLabel: 'Station', agentSlug: 'codex', agentLabel: 'Codex',
    provider: 'codex', modelLabel: 'GPT', updatedAt: Date.now(), lifecycleLabel: 'Running' },
];

function Dock() {
  const [list, setList] = React.useState(false);
  const [tools, setTools] = React.useState(null);
  // What \`useDockShellChrome\` passes for a phone's bar.
  const drag = useChatDockVerticalDrag({
    mode: 'mobile-snap', toolbarHeight: 52, collapsedHeight: 53,
    ignoreInteractiveTargets: true, dragInteractiveTargets: true,
    onSnap: noop, onCommitHeight: noop, onLiveHeight: noop, onDragStateChange: noop,
  });
  const chrome = {
    canMaximize: true, isDockMaximized: true, isDockOpen: true,
    availableDockSlotPlacements: ['bottom'], effectiveDockSlotPlacement: 'bottom',
    toggleDockMaximize: noop, setRegionOpen: noop,
    onHeaderDragPointerDown: drag.onPointerDown,
    onHeaderDragClickCapture: drag.onClickCapture,
  };
  const openChat = () => { window.counts.opens++; setList(false); };
  return (
    <div className="app app--with-sidebar" style={{ height: '100dvh' }}>
      <div className="app__main app__main--mobile-dock-fullscreen">
        <header className="app-toolbar"><span>Station</span></header>
        <main className="main-content" style={{ flex: 1 }} />
        <section id="chat-dock" data-region="bottom" aria-label="Dock"
          className="chat-dock is-maximized chat-dock--bottom"
          style={{
            '--chat-visual-viewport-height': window.innerHeight + 'px',
            '--chat-visual-viewport-top': '0px',
            '--chat-visual-viewport-bottom': '0px',
            height: 'calc(var(--chat-visual-viewport-height) - var(--app-toolbar-total-height))',
          }}>
          {list ? (
            <LazyBoundary load={loadBar}
              pending={<div className="chat-dock__header chat-dock__mobile-header" aria-hidden="true" />}
              componentProps={{
                inboxActive: true, inboxToolsHostRef: setTools, hasConversation: true,
                showDrawerToggle: false, showConnection: false, sessionTitle: 'Review the inbox',
                agentIdentity: null, activeCount: 0, unreadCount: 0, inboxTriggerRef: inboxTrigger,
                onToggleInbox: () => setList(false), onToggleSidebar: noop,
                onDragPointerDown: drag.onPointerDown, onDragClickCapture: drag.onClickCapture,
                dockToggle: { state: 'open', onExpand: noop, onCollapse: noop },
                extentToggle: { maximized: true, onToggle: noop }, onNewChat: noop,
                overflow: { onOpenConversation: noop, onOpenChatSettings: noop, onOpenProject: null,
                  openProjectName: null, onOpenProfile: noop, onOpenAppSettings: noop,
                  onCollapseDock: noop, onExpandDock: noop, onRestoreDock: noop, isDockMaximized: true },
              }} />
          ) : (
            <ChatWorkspaceHeader chrome={chrome} title="Review the inbox" meta="Codex · GPT"
              isMobile fullscreen={false} paletteAnchor={paletteAnchor}
              inbox={{ column: false, open: false, needsYou: 0, working: 0, unread: 0,
                trigger: inboxTrigger, onToggle: () => setList(true) }}
              details={{ open: false, trigger: detailsTrigger, onOpen: noop }}
              showing="chat" onNewChat={noop}
              actions={[{ key: 'rename', label: 'Rename', onSelect: noop }]} />
          )}
          <div className="chat-dock__workspace">
            <MobileInboxPanel open={list} toolsHost={tools} tasks={rows}
              triggerRef={inboxTrigger} onClose={() => setList(false)} agents={[]}
              activeChatSessionId={null} openChatSessionIds={[]}
              onOpenSearchPalette={() => { window.counts.searches++; }}
              onFocusChat={openChat} onOpenSession={openChat}
              onOpenConversation={() => { openChat(); return true; }} />
            <div className="chat-dock__reader" hidden={list} inert={list}>
              <button type="button" data-testid="transcript" style={{ flex: 1 }}
                onClick={() => { window.counts.transcript++; }}>
                Transcript
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}>
    <KeyboardShortcutsProvider><NavigationProvider><ToastProvider>
      <ChatWorkspacePreviewContext.Provider value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true }}>
        <Dock />
      </ChatWorkspacePreviewContext.Provider>
    </ToastProvider></NavigationProvider></KeyboardShortcutsProvider>
  </QueryClientProvider>);
`;

interface Counts {
  searches: number;
  opens: number;
  transcript: number;
}

interface GestureClick {
  /** The control Chromium dispatched the tap's own click at. */
  control: string | null;
}

async function mount() {
  const mounted = await scrollBrowserFixture(
    fixture,
    // The Chats list reads remote detail through the host's scope; none here.
    [fixtureRequestScope],
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    async (page) => {
      // First at the window, so it sees every click Chromium dispatches,
      // including one a later listener stops.
      await page.addInitScript(() => {
        const clicks: GestureClick[] = [];
        Reflect.set(window, 'gestureClicks', clicks);
        window.addEventListener(
          'click',
          (event) => {
            if (!event.isTrusted) return;
            const control =
              event.target instanceof Element
                ? event.target.closest('button, a')
                : null;
            clicks.push({
              control:
                control?.getAttribute('aria-label') ??
                control?.textContent ??
                null,
            });
          },
          true,
        );
      });
    },
  );
  await mounted.page.addStyleTag({
    content:
      resolveCssImports(resolve(import.meta.dirname, '../index.css')) +
      resolveCssImports(
        resolve(import.meta.dirname, '../components/control-surfaces.css'),
      ),
  });
  // The app's cascade order: the entry sheets first, component sheets after.
  await mounted.page.evaluate(() =>
    document.head.append(document.head.querySelector('style')!),
  );
  await button(mounted.page, 'Back to chats').waitFor();
  await mounted.page.evaluate(() => document.fonts.ready);
  return mounted;
}

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });

const counts = (page: Page) =>
  page.evaluate(() => Reflect.get(window, 'counts') as Counts);

/**
 * A finger down and up at the control's centre, then Chromium's own click
 * for that tap: the wait is for the click, so nothing is read before it.
 */
async function tap(page: Page, control: Locator) {
  const before = await page.evaluate(
    () => (Reflect.get(window, 'gestureClicks') as GestureClick[]).length,
  );
  const box = (await control.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.touchscreen.tap(point.x, point.y);
  await page.waitForFunction(
    (count) =>
      (Reflect.get(window, 'gestureClicks') as GestureClick[]).length > count,
    before,
  );
  const click = await page.evaluate(
    () => (Reflect.get(window, 'gestureClicks') as GestureClick[]).at(-1)!,
  );
  return { point, click };
}

test('at 390px a tap on Back to chats shows the Chats list and opens nothing over it', async () => {
  const { browser, page, errors } = await mount();
  try {
    const list = page.getByRole('region', { name: 'Chats', exact: true });
    await expect.poll(() => list.isVisible()).toBe(false);

    const { point, click } = await tap(page, button(page, 'Back to chats'));

    await expect.poll(() => list.isVisible()).toBe(true);
    const row = list.locator('.inbox-row__open');
    const before = await row.boundingBox();
    expect(await button(page, 'Search chats').count()).toBe(0);
    // The pending list bar holds its height, so the tap's click lands there.
    expect(
      await page.evaluate(
        ({ x, y }) =>
          document
            .elementFromPoint(x, y)
            ?.closest('.chat-dock__mobile-header') !== null,
        point,
      ),
    ).toBe(true);
    expect(click.control).toBeNull();
    expect(await counts(page)).toEqual({
      searches: 0,
      opens: 0,
      transcript: 0,
    });

    // The list's bar arrives; the list is still all the tap did.
    await page.evaluate(() =>
      (Reflect.get(window, 'releaseBar') as () => void)(),
    );
    await button(page, 'Collapse chat').waitFor();
    await expect
      .poll(() => button(page, 'Search chats').isVisible())
      .toBe(true);
    await expect.poll(() => list.isVisible()).toBe(true);
    // The bar brought the tools, and no row moved for them.
    expect(await row.boundingBox()).toEqual(before);
    expect(await counts(page)).toEqual({
      searches: 0,
      opens: 0,
      transcript: 0,
    });

    // The person's own next tap on that control is theirs.
    await tap(page, button(page, 'Search chats'));
    expect((await counts(page)).searches).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('at 390px a tap on a chat in the list opens it once and touches nothing in it', async () => {
  const { browser, page, errors } = await mount();
  try {
    await tap(page, button(page, 'Back to chats'));
    await page.evaluate(() =>
      (Reflect.get(window, 'releaseBar') as () => void)(),
    );
    await button(page, 'Collapse chat').waitFor();
    const list = page.getByRole('region', { name: 'Chats', exact: true });

    const { point, click } = await tap(
      page,
      list
        .locator('.inbox-row__open')
        .and(list.getByRole('button', { name: /\bReview the inbox\b/ })),
    );

    await expect.poll(() => list.isVisible()).toBe(false);
    await button(page, 'Back to chats').waitFor();
    // The row took the tap's click; the transcript now under the finger did
    // not.
    expect(click.control).toContain('Review the inbox');
    expect(
      await page.evaluate(
        ({ x, y }) =>
          document
            .elementFromPoint(x, y)
            ?.closest('button')
            ?.getAttribute('data-testid'),
        point,
      ),
    ).toBe('transcript');
    expect(await counts(page)).toEqual({
      searches: 0,
      opens: 1,
      transcript: 0,
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
