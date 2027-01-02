import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * The dock's bars and the notice above them, measured in Chromium against the
 * real cascade.
 *
 * Real: the three bars that head Chat (`ChatWorkspaceHeader`,
 * `ChatDockMobileHeader`, which is also a phone's minimised bar, and
 * `ChatDockHeader`), the menus they open, the phone's Chats list
 * (`MobileInboxPanel`, empty, whose tools it draws into the bar), the toast
 * stack (`NotificationContainer` with a toast raised through the store), the
 * dock's grab handle, the Project and page headers behind a maximized dock,
 * and every stylesheet.
 *
 * A stand-in: the shell around them (`App.tsx`'s `.app__main` and its
 * full-screen class, `DockShell`'s root, classes and inline height), and what
 * `ChatDock` tells each bar about its pane, including which rows its menu has
 * in each state. The real shell needs the whole provider stack, so a change
 * to those class names or to that wiring is not seen here;
 * `dockChromeActions.test.ts` and each bar's own test pin the rule.
 */
const TITLE =
  'Can you help me clean up my station chat inbox.. any outstanding work can be resumed';
const IDENTITY = 'Codex · GPT 6.3 Astra';
const NOTICE = "Couldn't add Station tools.";

const fixture = `
import React, { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import '@/components/chat/chat.css';
import '@/components/chat-dock/DockShell.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext';
import { ToastProvider, toastStore } from '@/contexts/ToastContext';
import { NotificationContainer } from '@/components/notifications/NotificationContainer';
import { PageFrame, PageFrameActions } from '@/components/page-frame/PageFrame';
import { ProjectFrame } from '@/views/project-page/ProjectFrame';
import { ChatWorkspaceHeader } from '@/components/chat-dock/ChatWorkspaceHeader';
import { ChatDockMobileHeader } from '@/components/chat-dock/ChatDockMobileHeader';
import { ChatDockActiveIdentity } from '@/components/chat-dock/ChatDockActiveIdentity';
import { ChatDockHeader } from '@/components/chat-dock/ChatDockHeader';
import { ChatDockResizeHandle } from '@/components/chat-dock/ChatDockResizeHandle';
import { MobileInboxPanel } from '@/components/chat-dock/MobileInboxPanel';
import { deriveDockSlotGeometry } from '@/hooks/dock-slot-geometry';
import { reportRegionClearance } from '@/regions/region-clearance';

const phone = window.matchMedia('(max-width: 768px)').matches;
const noop = () => {};
const inboxTrigger = createRef();
const paletteAnchor = createRef();
const detailsTrigger = createRef();
const tasksTrigger = createRef();
const panes = [
  { id: 'chat', title: 'Chat', selected: true },
  { id: 'terminal', title: 'Terminal', selected: false },
];
// What ChatDock lists without a chat: the region's other pane.
const paneRows = [{ key: 'switch-pane-terminal', group: 'dock', label: 'Switch to Terminal', onSelect: noop }];

// On a computer the Chat workspace bar is inside the region's own bar
// (RegionChromeBar's root, by class); a phone's dock holds it directly.
function RegionBar({ full, children }) {
  return phone ? children : (
    <div className={'chat-dock__header region-chrome' + (full ? ' is-maximized' : '')}>{children}</div>
  );
}

function Shell() {
  const [scene, setScene] = React.useState({
    bar: 'workspace', dock: 'full', showing: 'chat', needsYou: 0, unread: 0, working: 0,
    workingHere: false, bare: false, region: 'bottom', height: 420,
  });
  const [inboxTools, setInboxTools] = React.useState(null);
  window.setScene = (next) => setScene((current) => ({ ...current, ...next }));
  const collapsed = scene.dock === 'collapsed';
  const full = scene.dock === 'full';
  const chat = scene.showing === 'chat';
  const title = chat ? ${JSON.stringify(TITLE)} : scene.showing === 'start' ? 'New chat' : 'Chat';
  const scope = scene.scope;
  const chrome = {
    canMaximize: true, isDockMaximized: full, isDockOpen: !collapsed,
    availableDockSlotPlacements: ['bottom'], effectiveDockSlotPlacement: 'bottom',
    toggleDockMaximize: noop, setRegionOpen: noop,
    onHeaderDragPointerDown: noop, onHeaderDragClickCapture: noop,
  };
  // As ChatDock chooses: a phone's minimised bar and its Chats list are the
  // dock's own bar whichever bar an open chat has.
  const bar = phone && (collapsed || scene.showing === 'inbox') ? 'dock' : scene.bar;
  const side = scene.region !== 'bottom';
  // The clearance writer, as DockShell reports its placement and height.
  React.useLayoutEffect(() => {
    reportRegionClearance(scene.region, deriveDockSlotGeometry({
      placement: scene.region, isOpen: !collapsed, height: scene.height, width: 400,
      closedSize: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-closed-size')),
    }));
    return () => reportRegionClearance(scene.region, null);
  });
  return (
    <div className="app app--with-sidebar" style={{ height: '100dvh' }}>
      <div className={'app__main' + (phone && full ? ' app__main--mobile-dock-fullscreen' : '')}>
        <header className="app-toolbar" data-testid="toolbar"><span>Station</span></header>
        <main className="main-content" style={{ flex: 1 }}>
          <div className="content-view">
            {scene.covered === 'project' ? (
              <ProjectFrame member project={{ id: 'p1', slug: 'dev', name: 'Dev' }}>
                <div>Overview</div>
              </ProjectFrame>
            ) : scene.covered === 'actions' ? (
              <PageFrame spec={{ title: 'Release check' }} routeIdentity="automation">
                <PageFrameActions><button className="button button--small">Pause</button></PageFrameActions>
              </PageFrame>
            ) : <h1>Home</h1>}
          </div>
        </main>
        <section id="chat-dock" data-testid="dock" data-region={scene.region} aria-label="Dock"
          className={['chat-dock', collapsed ? 'is-collapsed' : '', full ? 'is-maximized' : '', 'chat-dock--' + scene.region].join(' ')}
          style={{
            '--chat-visual-viewport-height': window.innerHeight + 'px',
            '--chat-visual-viewport-top': '0px',
            '--chat-visual-viewport-bottom': '0px',
            height: side ? undefined
              : collapsed ? 'calc(var(--chat-dock-header-height) + var(--safe-bottom, 0px))'
              : full ? 'calc(var(--chat-visual-viewport-height) - var(--app-toolbar-total-height))'
              : scene.height + 'px',
          }}>
          <ChatDockResizeHandle mode={phone ? 'mobile-snap' : 'desktop-free'}
            snap={collapsed ? 'collapsed' : full ? 'full' : 'half'} currentHeight={420}
            toolbarHeight={52} collapsedHeight={53} onSnap={noop} onCommitHeight={noop}
            onLiveHeight={noop} onDragStateChange={noop} />
          {bar === 'workspace' ? (
            <RegionBar full={full}><ChatWorkspaceHeader chrome={chrome} scope={scope} title={title}
              meta={chat ? ${JSON.stringify(IDENTITY)} : undefined} isMobile={phone} fullscreen={false}
              paletteAnchor={paletteAnchor}
              inbox={{ column: false, open: false, needsYou: scene.needsYou, othersNeedYou: scene.needsYou, working: scene.working,
                workingHere: scene.workingHere,
                unread: scene.unread, trigger: inboxTrigger, onToggle: noop }}
              details={chat ? { open: false, trigger: detailsTrigger, onOpen: noop } : undefined}
              codingLayout={chat ? { label: 'Open in Coding', onSelect: noop } : undefined}
              changes={chat ? { count: 2, open: false, onOpen: noop } : undefined}
              showing={scene.showing} onNewChat={noop}
              actions={scene.bare ? [] : chat ? [{ key: 'rename', label: 'Rename', onSelect: noop }] : paneRows} /></RegionBar>
          ) : bar === 'classic' ? (
            <ChatDockHeader regionVisible={!collapsed}
              chatIdentity={scope ? <ChatDockActiveIdentity session={{ id:'test-chat',title, agentName:'Codex',agentSlug:'codex' }} scope={scope} onClose={noop} /> : <span className="chat-dock__active-identity-title">{title}</span>}
              chatControls={{ sessions: [], unreadCount: scene.unread, focusSession: noop,
                onNewChat: noop, showing: scene.showing, onOpenDetails: noop }}
              workspaceControls={collapsed ? undefined : {
                showInboxToggle: true, isInboxOpen: false, onToggleInbox: noop,
                backgroundTasksTriggerRef: tasksTrigger, backgroundTasksRunningCount: 0,
                isBackgroundTasksOpen: false, onToggleBackgroundTasks: noop,
                onOpenConversation: noop, onNewChat: noop }} />
          ) : (
            <ChatDockMobileHeader showDrawerToggle={false} showConnection={false}
              hasConversation={scene.showing !== 'none'}
              draftOpen={scene.showing === 'start'}
              inboxActive={scene.showing === 'inbox'}
              scope={scope} sessionTitle={title}
              agentIdentity={chat ? { name: 'Codex', slug: 'codex' } : null}
              identityLine={chat ? ${JSON.stringify(IDENTITY)} : undefined}
              othersNeedYou={scene.needsYou} activeCount={scene.working} activeChatWorking={scene.workingHere}
              unreadCount={scene.unread} inboxToolsHostRef={setInboxTools}
              inboxTriggerRef={inboxTrigger} onToggleInbox={noop} onToggleSidebar={noop}
              onDragPointerDown={noop} onDragClickCapture={noop}
              dockToggle={{ state: collapsed ? 'collapsed' : 'open', onExpand: noop, onCollapse: noop }}
              extentToggle={{ maximized: full, onToggle: noop }}
              onNewChat={noop}
              overflow={{ onOpenConversation: noop, onOpenChatSettings: noop, onOpenProject: null,
                openProjectName: null, onOpenProfile: noop, onOpenAppSettings: noop,
                regionPanes: panes, onSelectRegionPane: noop,
                onCollapseDock: noop, onExpandDock: noop, onRestoreDock: noop, isDockMaximized: full }} />
          )}
          <div className="chat-dock__workspace" data-testid="workspace" hidden={collapsed}>
            {phone && scene.showing === 'inbox' ? (
              <MobileInboxPanel open={!collapsed} tasks={[]} toolsHost={inboxTools}
                triggerRef={inboxTrigger} onClose={noop} agents={[]}
                activeChatSessionId={null} openChatSessionIds={[]} onFocusChat={noop}
                onOpenConversation={() => true} onOpenSession={noop} />
            ) : (
              <div className="chat-messages" data-surface="transcript" style={{ flex: 1, padding: 16 }}>
                {Array.from({ length: 12 }, (_, index) => <p key={index}>Reply line {index + 1} of the transcript.</p>)}
              </div>
            )}
          </div>
        </section>
      </div>
      <NotificationContainer />
    </div>
  );
}
// A stack of notices, each its own: more than fit above a dock dragged high.
window.raiseMany = (count) => {
  for (let index = 0; index < count; index += 1) {
    const id = toastStore.show('Notice ' + (index + 1) + ': the export finished, its file is ready to open, and the three reports it names were saved beside it in the project folder.', undefined, 0);
    toastStore.pause(id, 'focus', true);
  }
};
window.raise = () => {
  const id = toastStore.show(${JSON.stringify(NOTICE)}, undefined, 0);
  toastStore.pause(id, 'focus', true);
};
// As turnAttentionNotifications raises it, held open as a reader would.
window.raiseTurn = () => {
  const id = toastStore.showTurnActivity({
    sessionId: 'elsewhere', message: 'Shop helper finished',
    conversationTitle: 'Bread order', failed: false, onNavigate: noop,
  });
  toastStore.pause(id, 'focus', true);
};
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}>
    <KeyboardShortcutsProvider><NavigationProvider><ToastProvider>
      <Shell />
    </ToastProvider></NavigationProvider></KeyboardShortcutsProvider>
  </QueryClientProvider>);
`;

const out = resolve('.surface/phone-chat-polish/chat-header');
const THEMES = ['dark', 'light'] as const;

async function mount(width: number) {
  const phone = width < 768;
  const mounted = await scrollBrowserFixture(
    fixture,
    // The Chats list reads remote detail through the host's scope; none here.
    [fixtureRequestScope],
    phone
      ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true }
      : { viewport: { width, height: 900 } },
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
  await mounted.page.getByTestId('dock').waitFor();
  await mounted.page.evaluate(() => document.fonts.ready);
  mkdirSync(out, { recursive: true });
  return mounted;
}

async function scene(page: Page, next: Record<string, unknown>) {
  await page.evaluate((value) => window.setScene(value), next);
  // Two frames: React's commit, then the layout it produces. Then the dock's
  // own size transition, so every box is measured and drawn at rest.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        // A working chat's ring turns for as long as it works.
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
}

/** The whole screen, and a native-size strip of the bar (and any notice). */
async function capture(page: Page, name: string) {
  const viewport = page.viewportSize()!;
  // The bar at rest: no control drawn focused or hovered after a menu was
  // opened from it. The pointer goes to the app toolbar's bare middle, in two
  // steps so the page sees it move.
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.mouse.move(viewport.width / 2, 20);
  await page.mouse.move(viewport.width / 2, 26, { steps: 3 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => done(null))),
  );
  await page.screenshot({ path: `${out}/${name}.png` });
  const strip = await page.evaluate(() => {
    const bar =
      document.querySelector('.chat-workspace-header') ??
      document.querySelector('.chat-dock__mobile-header') ??
      document.querySelector('.chat-dock__header');
    const card = document.querySelector('[data-testid="toast-card"]');
    const boxes = [bar, card]
      .filter((element): element is Element => element !== null)
      .map((element) => element.getBoundingClientRect());
    return {
      top: Math.min(...boxes.map((box) => box.top)),
      bottom: Math.max(...boxes.map((box) => box.bottom)),
    };
  });
  const y = Math.max(0, strip.top - 20);
  await page.screenshot({
    path: `${out}/strip-${name}.png`,
    clip: {
      x: 0,
      y,
      width: viewport.width,
      height: Math.min(viewport.height, strip.bottom + 20) - y,
    },
  });
}

/** Every box the bar draws, in viewport pixels. */
function measure(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null | undefined) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
        middle: (rect.top + rect.bottom) / 2,
      };
    };
    const bar =
      document.querySelector('.chat-workspace-header') ??
      document.querySelector('.chat-dock__mobile-header') ??
      document.querySelector('.chat-dock__header');
    const back = bar?.querySelector('.chats-back');
    const actions = [
      ...(bar?.querySelectorAll(
        '.chat-workspace-header__actions button, .chat-dock__mobile-actions button, .chat-dock__header-actions button',
      ) ?? []),
    ].filter((button) => button.getClientRects().length > 0);
    const type = (selector: string) => {
      const line = bar?.querySelector(selector);
      if (!line) return null;
      const style = getComputedStyle(line);
      return [style.fontSize, style.fontWeight, style.lineHeight, style.color];
    };
    const titleLine = bar?.querySelector(
      '.chat-workspace-header__title > span, .chat-dock__mobile-title',
    );
    const lines = [
      ...(bar?.querySelectorAll(
        '.chat-workspace-header__title > *, .chat-dock__mobile-identity-lines > span',
      ) ?? []),
    ].map((line) => line.textContent);
    const card = document.querySelector('[data-testid="toast-card"]');
    const titleBox = box(
      bar?.querySelector(
        '.chat-workspace-header__title, .chat-dock__mobile-identity-lines',
      ),
    );
    const backBox = box(back);
    const at = (x: number, y: number) => document.elementFromPoint(x, y);
    const mark = back?.querySelector('.chats-mark');
    // Colours as the browser paints them, whichever notation it computes.
    const painted = (color: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const luminance = ([red, green, blue]: number[]) =>
      [red, green, blue]
        .map((channel) => channel / 255)
        .map((channel) =>
          channel <= 0.03928
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4,
        )
        .reduce(
          (sum, channel, index) =>
            sum + channel * [0.2126, 0.7152, 0.0722][index],
          0,
        );
    // The mark against the first opaque fill behind it.
    const markContrast = () => {
      if (!mark) return null;
      const drawn = getComputedStyle(mark, '::before');
      const kind = mark.getAttribute('data-mark');
      const fill = painted(
        kind === 'working'
          ? getComputedStyle(mark).color
          : kind === 'unread'
            ? drawn.borderTopColor
            : drawn.backgroundColor,
      );
      if (fill[3] !== 255) return 1;
      for (let under = mark.parentElement; under; under = under.parentElement) {
        const ground = painted(getComputedStyle(under).backgroundColor);
        if (ground[3] !== 255) continue;
        const [light, dark] = [luminance(fill), luminance(ground)].sort(
          (a, b) => b - a,
        );
        return (light + 0.05) / (dark + 0.05);
      }
      return null;
    };
    return {
      bar: box(bar),
      toolbar: box(document.querySelector('[data-testid="toolbar"]')),
      back: backBox,
      arrow: box(back?.querySelector('svg')),
      arrowBox: box(back?.querySelector('.chats-back__glyph')),
      // The mark, which one it is, its colour, and what the button says.
      mark: box(mark),
      markKind: mark?.getAttribute('data-mark') ?? null,
      markText: mark?.textContent ?? null,
      markContrast: markContrast(),
      marks: back?.querySelectorAll('.chats-mark').length ?? 0,
      backSays:
        document.getElementById(back?.getAttribute('aria-describedby') ?? '')
          ?.textContent ?? null,
      // In the document's order, which is the order focus takes them in.
      actions: actions.map((button) => {
        const rect = button.getBoundingClientRect();
        const hit = at(
          (rect.left + rect.right) / 2,
          (rect.top + rect.bottom) / 2,
        );
        return {
          name: button.getAttribute('aria-label'),
          glyph: box(button.querySelector('svg'))?.width ?? null,
          // A tap in the middle of the control lands on the control.
          hit: hit !== null && button.contains(hit),
          ...box(button)!,
        };
      }),
      title: titleBox,
      // Where the title's own text starts, whichever box pads it.
      titleStart: box(titleLine)?.left,
      titleText: titleLine?.textContent?.trim(),
      lines,
      titleType: type(
        '.chat-workspace-header__title > span, .chat-dock__mobile-title',
      ),
      lineType: type(
        '.chat-workspace-header__title > small, .chat-dock__mobile-eyebrow',
      ),
      card: box(card),
      cardOpacity: card ? getComputedStyle(card).opacity : null,
      cardFill: card ? getComputedStyle(card).backgroundColor : null,
      cardMessage: card?.querySelector('.toast-card__message')?.textContent,
      // Hit testing: what a tap in the middle of the title and of Back lands on.
      titleOwner: titleBox
        ? Boolean(
            at(titleBox.left + 24, titleBox.middle)?.closest(
              '.chat-workspace-header, .chat-dock__mobile-header',
            ),
          )
        : null,
      backOwner: backBox
        ? Boolean(at(backBox.left + 22, backBox.middle)?.closest('.chats-back'))
        : null,
      // What the notice's top edge adds under the toolbar, resolved: a
      // bottom dock's rule is a step that is 0px with room above the bar.
      clearance: (() => {
        const probe = document.createElement('div');
        probe.style.cssText =
          'position: fixed; height: var(--notice-chat-bar-clearance, 0px)';
        document.body.append(probe);
        const height = probe.getBoundingClientRect().height;
        probe.remove();
        return height;
      })(),
    };
  });
}

type Measured = Awaited<ReturnType<typeof measure>>;
const names = (m: Measured) => m.actions.map((action) => action.name);

/** What must hold for a phone bar's controls in every state. */
function expectPhoneControls(m: Measured, label: string, most = 3) {
  // Each a 44px target on the bar's centre line that takes its own tap,
  // flush together in the order the document has them, the last one at the
  // bar's gutter.
  expect(m.actions.length, label).toBeLessThanOrEqual(most);
  m.actions.forEach((action, index) => {
    const at = `${label} ${action.name}`;
    expect(action.width, at).toBe(44);
    expect(action.height, at).toBe(44);
    expect(action.hit, at).toBe(true);
    expect(Math.abs(action.middle - m.actions[0].middle), at).toBeLessThan(
      0.75,
    );
    if (index > 0) expect(action.left, at).toBe(m.actions[index - 1].right);
  });
  expect(m.actions.at(-1)!.right, label).toBe(382);
}

/** Where a control stands in its bar: its box, measured from the bar's top. */
function place(m: Measured, control: RegExp) {
  const action = m.actions.find((entry) => control.test(entry.name ?? ''));
  return (
    action && {
      left: action.left,
      right: action.right,
      width: action.width,
      height: action.height,
      fromBarTop: Math.round((action.top - m.bar!.top) * 100) / 100,
    }
  );
}

/** Open a bar's menu as a person does and return the rows it lists. */
async function menuRows(page: Page, name: string, shot?: string) {
  await page.getByRole('button', { name, exact: true }).click();
  const menu = page.getByRole('dialog', { name });
  const rows = menu.locator('[role^="menuitem"]');
  await rows.first().waitFor();
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  );
  if (shot) await page.screenshot({ path: `${out}/${shot}.png` });
  const listed = (await rows.allTextContents()).map((row) => row.trim());
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  return listed;
}

/** One PNG of the named strips, each at native size under its name. */
async function contactSheet(
  browser: Browser,
  width: number,
  strips: string[],
  name: string,
) {
  const page = await browser.newPage({ viewport: { width, height: 600 } });
  const rows = strips.map((strip) => {
    const png = readFileSync(`${out}/strip-${strip}.png`).toString('base64');
    return `<p>${strip}</p><img src="data:image/png;base64,${png}">`;
  });
  await page.setContent(
    `<body style="margin:0;background:#f0f">${rows.join('')}<style>
      p{margin:0;padding:2px 8px;font:11px/14px ui-monospace,monospace;color:#fff;background:#000}
      img{display:block;margin-bottom:4px}</style></body>`,
  );
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  await page.close();
}

// The agreed rule, one row each: what a phone shows beside the title, left
// to right. MENU is the bar's own menu; LIST is what the Chats list draws
// into the bar (search, filter and its own menu). A `bare` row is a pane
// with nothing for the Chat workspace menu to list; the dock's sheet always
// has Details, so its menu stays.
const LIST = ['Search chats', 'Filter chats', 'Actions for Chats'];
const ROWS: [
  name: string,
  dock: 'collapsed' | 'half' | 'full',
  showing: 'chat' | 'inbox' | 'start' | 'none',
  expected: string[],
  bare?: true,
][] = [
  ['collapsed-none', 'collapsed', 'none', ['New chat', 'Full screen chat']],
  ['collapsed-inbox', 'collapsed', 'inbox', ['New chat', 'Full screen chat']],
  ['collapsed-chat', 'collapsed', 'chat', ['New chat', 'Full screen chat']],
  ['half-chat', 'half', 'chat', ['MENU', 'New chat', 'Full screen chat']],
  ['full-chat', 'full', 'chat', ['MENU', 'New chat', 'Restore chat size']],
  ['half-inbox', 'half', 'inbox', [...LIST, 'Full screen chat']],
  ['full-inbox', 'full', 'inbox', [...LIST, 'Restore chat size']],
  ['half-start', 'half', 'start', ['MENU', 'Full screen chat']],
  ['full-start', 'full', 'start', ['MENU', 'Restore chat size']],
  ['full-start-bare', 'full', 'start', ['MENU', 'Restore chat size'], true],
  ['full-none', 'full', 'none', ['MENU', 'New chat', 'Restore chat size']],
  [
    'full-none-bare',
    'full',
    'none',
    ['MENU', 'New chat', 'Restore chat size'],
    true,
  ],
];

test.each([320, 390, 1440])(
  'the Project takes priority over the model for chats with the same title at %ipx',
  async (width) => {
    const { browser, page, errors } = await mount(width);
    try {
      for (const theme of THEMES) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        for (const bar of width === 1440
          ? ['workspace', 'classic']
          : ['workspace', 'dock']) {
          for (const project of [
            'Station engineering and product planning review',
            'No project',
          ]) {
            const scope = {
              project,
              station: 'Studio',
              agent: 'Codex',
              model: 'GPT 6.3 Astra',
              provider: 'Provider A',
              access: 'Ask first',
            };
            await scene(page, {
              bar,
              scope,
              covered: 'project',
              showing: 'chat',
              dock: 'full',
            });
            const trigger = page.getByRole('button', {
              name: `Chat scope, ${project}`,
            });
            const label = trigger.getByText(project, { exact: true });
            const geometry = await label.evaluate((node) => {
              const box = node.getBoundingClientRect();
              const parent = node.closest('button')!.getBoundingClientRect();
              return {
                width: box.width,
                within:
                  box.left >= parent.left &&
                  box.right <= parent.right &&
                  box.bottom <= parent.bottom + 1,
                truncated: node.scrollWidth > node.clientWidth + 1,
              };
            });
            expect(geometry.within).toBe(true);
            expect(geometry.width).toBeGreaterThan(50);
            if (project === 'No project')
              expect(geometry.truncated).toBe(false);
            await capture(
              page,
              `scope-${width}-${bar}-${theme}-${project === 'No project' ? 'none' : 'long'}`,
            );
            if (width === 1440) await trigger.click();
            else await trigger.tap();
            const dialog = page.getByRole('dialog', { name: 'Chat scope' });
            await dialog.waitFor();
            for (const value of Object.values(scope)) {
              expect(
                await dialog.getByText(value, { exact: true }).isVisible(),
              ).toBe(true);
            }
            expect(
              await dialog.evaluate(
                (element) => element.scrollWidth <= element.clientWidth + 1,
              ),
            ).toBe(true);
            await dialog
              .getByRole('button', { name: 'Close chat scope' })
              .click();
            await dialog.waitFor({ state: 'hidden' });
          }
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90_000,
);

test('at 390px every state of the dock shows the same controls in the same places in both phone bars', async () => {
  const { browser, page, errors } = await mount(390);
  try {
    for (const theme of THEMES) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const bar of ['workspace', 'dock'] as const) {
        const menu = bar === 'workspace' ? 'More' : 'Chat actions';
        const seen = new Map<string, Measured>();
        for (const [name, dock, showing, expected, bare = false] of ROWS) {
          await scene(page, {
            bar,
            dock,
            showing,
            bare,
            needsYou: 0,
            unread: 0,
            working: 0,
          });
          const m = await measure(page);
          const label = `${theme} ${bar} ${name}`;
          seen.set(name, m);
          await capture(page, `row-${name}-${bar}-390-${theme}`);
          // A phone's minimised bar and its Chats list are the dock's bar
          // whichever bar an open chat has, and that bar's sheet always has
          // a row.
          const emptyMenu = bare && bar === 'workspace' && showing !== 'inbox';
          const drawn = expected
            .filter((control) => control !== 'MENU' || !emptyMenu)
            .map((control) => (control === 'MENU' ? menu : control));
          expect(names(m), label).toEqual(drawn);
          expectPhoneControls(m, label, showing === 'inbox' ? 4 : 3);
          // The open list says "Chats" at the left, its controls at the right.
          if (showing === 'inbox' && dock !== 'collapsed') {
            expect(m.titleText, label).toBe('Chats');
            expect(m.titleStart, label).toBeLessThan(64);
            expect(m.actions[0]!.left, label).toBeGreaterThan(195);
          }

          // A menu on the bar lists something: opened as a person opens it,
          // it is never empty. From a draft it reaches what needs no chat.
          if (!drawn.includes(menu)) continue;
          const rows = await menuRows(
            page,
            menu,
            name === 'full-start'
              ? `menu-start-${bar}-390-${theme}`
              : undefined,
          );
          expect(rows.length, label).toBeGreaterThan(0);
          if (showing === 'start' && !bare) {
            expect(rows, label).toContain('Switch to Terminal');
            if (bar === 'dock') expect(rows, label).toContain('Details');
          }
        }
        await contactSheet(
          browser,
          390,
          ROWS.map(([name]) => `row-${name}-${bar}-390-${theme}`),
          `sheet-rows-${bar}-390-${theme}`,
        );

        // The corner is the size control in every state, in one box: it does
        // not move when the dock collapses, opens, fills the screen, or
        // swaps a chat for the Chats list or a draft. New chat stands beside
        // it in one box wherever it shows; the menu and the list's tools
        // come and go on the far side.
        const size = place(seen.get('full-chat')!, /Full screen|Restore/)!;
        const newChat = place(seen.get('full-chat')!, /^New chat$/)!;
        expect(size.right, `${theme} ${bar}`).toBe(382);
        expect(newChat.right, `${theme} ${bar}`).toBe(size.left);
        for (const [name, m] of seen) {
          const label = `${theme} ${bar} ${name}`;
          expect(m.actions.at(-1)!.name, label).toMatch(/Full screen|Restore/);
          expect(place(m, /Full screen|Restore/), label).toEqual(size);
          if (names(m).includes('New chat'))
            expect(place(m, /^New chat$/), label).toEqual(newChat);
        }

        // Focus takes the controls left to right, as they are drawn.
        await scene(page, { bar, dock: 'full', showing: 'chat', bare: false });
        const drawn = names(seen.get('full-chat')!);
        await page
          .getByRole('button', { name: drawn[0]!, exact: true })
          .focus();
        const focused: (string | null)[] = [];
        for (const _ of drawn) {
          focused.push(
            await page.evaluate(
              () => document.activeElement?.getAttribute('aria-label') ?? null,
            ),
          );
          await page.keyboard.press('Tab');
        }
        expect(focused, `${theme} ${bar} focus`).toEqual(drawn);

        // A collapsed bar names the Chats list in one place, with or without
        // a chat behind the list.
        expect(seen.get('collapsed-inbox')!.titleStart, `${theme} ${bar}`).toBe(
          seen.get('collapsed-none')!.titleStart,
        );
        // The three glyphs are one size.
        const glyphs = seen
          .get('full-chat')!
          .actions.map((action) => action.glyph)
          .filter((glyph): glyph is number => glyph !== null);
        expect(new Set(glyphs).size, `${theme} ${bar} glyphs`).toBe(1);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);

test.each([390, 1440])(
  'at %ipx a maximized Chat clears only the visible bar on a short screen',
  async (width) => {
    const { browser, page, errors } = await mount(width);
    try {
      const height = width === 390 ? 480 : 540;
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.raise());
      await page.getByTestId('toast-card').waitFor();
      await scene(page, { dock: 'full' });
      const home = await measure(page);
      if (width === 390) {
        // Supply the short dock's edge independently of the shell's media rule.
        await page.evaluate((bottom) => {
          document.documentElement.style.setProperty(
            '--notice-chat-edge',
            bottom + 'px',
          );
        }, home.bar!.bottom);
      }
      const expectedTop = width === 390 ? home.bar!.bottom + 8 : home.card!.top;
      for (const covered of ['project', 'actions']) {
        await scene(page, { covered });
        const header =
          covered === 'project'
            ? '.project-frame__bar'
            : '.page__actions button';
        await page.locator(header).waitFor({ state: 'attached' });
        const m = await measure(page);
        expect(m.card!.top, covered).toBe(expectedTop);
        expect(m.card!.top, covered).toBeGreaterThanOrEqual(m.bar!.bottom);
        expect(m.card!.bottom, covered).toBeLessThan(height);
        expect(m.actions.length, covered).toBeGreaterThan(0);
        expect(
          m.actions.every((action) => action.hit),
          covered,
        ).toBe(true);
      }
      const dismiss = page.getByRole('button', {
        name: 'Dismiss notification',
      });
      if (width === 390) await dismiss.tap();
      else await dismiss.click();
      await page.getByTestId('toast-card').waitFor({ state: 'detached' });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);

test.each([320, 360, 390])(
  'at %ipx a finished chat is told over the top bar, but under the bar of an open chat',
  async (width) => {
    const { browser, page, errors } = await mount(width);
    try {
      for (const bar of ['workspace', 'dock'] as const) {
        await scene(page, { bar, dock: 'full', showing: 'chat' });
        await page.evaluate(() => window.raiseTurn());
        await page.getByTestId('toast-card').waitFor();
        const open = await measure(page);
        await capture(page, `turn-${bar}-${width}`);
        expect(open.card!.top, bar).toBeGreaterThanOrEqual(open.bar!.bottom);
        expect(open.card!.bottom, bar).toBeLessThan(844 / 3);
        expect(open.backOwner, bar).toBe(true);
        expect(open.actions.length, bar).toBeGreaterThan(0);
        expect(
          open.actions.every((action) => action.hit),
          bar,
        ).toBe(true);

        await scene(page, { dock: 'collapsed' });
        const home = await measure(page);
        await capture(page, `turn-home-${bar}-${width}`);
        expect(home.card!.top, bar).toBeLessThan(home.toolbar!.bottom);
        expect(home.card!.bottom, bar).toBeLessThanOrEqual(
          home.toolbar!.bottom + 12,
        );
        await page.getByRole('button', { name: 'Dismiss notification' }).tap();
        await page.getByTestId('toast-card').waitFor({ state: 'detached' });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);

test('at 390px a notice stands under a full-screen chat bar, and the bar keeps one aligned mark', async () => {
  const { browser, page, errors } = await mount(390);
  try {
    for (const theme of THEMES) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      const bars: Measured[] = [];
      for (const bar of ['workspace', 'dock'] as const) {
        const label = `${theme} ${bar}`;
        // The chat on screen working, and no other: no mark on Back, and
        // nothing said, since its own status is in front of the person.
        await scene(page, {
          bar,
          dock: 'full',
          showing: 'chat',
          needsYou: 0,
          unread: 0,
          working: 1,
          workingHere: true,
        });
        const quiet = await measure(page);
        expect(quiet.marks, label).toBe(0);
        expect(quiet.backSays, label).toBeNull();
        await capture(page, `bar-${bar}-390-${theme}`);

        // Another chat working behind this one: a working row's ring alone, on
        // the arrow's centre line, and in words.
        await scene(page, { working: 2 });
        const working = await measure(page);
        await capture(page, `bar-working-${bar}-390-${theme}`);
        expect(working.marks, label).toBe(1);
        expect(working.markKind, label).toBe('working');
        expect(working.backSays, label).toBe('1 other chat working');
        expect(
          Math.abs(working.mark!.middle - working.arrow!.middle),
          label,
        ).toBeLessThan(0.75);
        expect(working.mark!.left, label).toBeGreaterThan(working.arrow!.right);
        expect(working.mark!.right, label).toBeLessThanOrEqual(
          working.back!.right,
        );
        // Seen against the bar: 3:1, the floor for a mark that is not text.
        expect(working.markContrast, label).toBeGreaterThanOrEqual(3);
        // The arrow does not move for it.
        expect(working.arrow!.left, label).toBe(quiet.arrow!.left);

        // Replies not read yet, and nothing else: the empty ring.
        await scene(page, { working: 0, unread: 12 });
        const unread = await measure(page);
        await capture(page, `bar-unread-${bar}-390-${theme}`);
        expect(unread.markKind, label).toBe('unread');
        expect(unread.backSays, label).toBe('12 other chats have new replies');
        expect(unread.markContrast, label).toBeGreaterThanOrEqual(3);
        expect(unread.mark, label).toEqual(working.mark);

        // One that needs the person comes before both. No number is drawn.
        await scene(page, { needsYou: 2, working: 2 });
        await page.evaluate(() => window.raise());
        await page.getByTestId('toast-card').waitFor();
        const m = await measure(page);
        bars.push(m);
        await capture(page, `notice-${bar}-390-${theme}`);

        // The notice: a bar's height and 8px under the toolbar, which is 8px
        // under a bar that stands flush against the toolbar and never over
        // one; 8px in from each side; opaque; and saying what failed.
        expect(m.cardMessage, label).toBe(NOTICE);
        expect(m.card!.top, label).toBe(m.toolbar!.bottom + m.bar!.height + 8);
        expect(m.card!.top, label).toBeGreaterThanOrEqual(m.bar!.bottom);
        expect(m.card!.left, label).toBe(8);
        expect(m.card!.right, label).toBe(382);
        expect(m.cardOpacity, label).toBe('1');
        // Any colour, and no share of what is behind it (`/ alpha`, `rgba`).
        expect(m.cardFill, label).toMatch(/^(rgb|oklab|color)\([^/]+\)$/);
        expect(m.titleOwner, label).toBe(true);
        expect(m.backOwner, label).toBe(true);

        // Back: a 44px arrow box that does not move when the mark arrives,
        // and one mark on the arrow's centre line inside the button.
        expect(m.back!.height, label).toBe(44);
        expect(m.arrowBox!.width, label).toBe(44);
        expect(m.arrow!.left, label).toBe(quiet.arrow!.left);
        expect(m.marks, label).toBe(1);
        expect(m.markKind, label).toBe('needs-you');
        expect(m.markText, label).toBe('');
        expect(m.markContrast, label).toBeGreaterThanOrEqual(3);
        expect(m.backSays, label).toBe(
          '2 other chats need you, 1 working, 12 have new replies',
        );
        // The three marks stand in one place, so the title never moves
        // between them.
        expect(m.mark, label).toEqual(working.mark);
        expect(m.titleStart, label).toBe(working.titleStart);

        // Title and its line share the arrow's centre line and say the same
        // two things in both bars.
        expect(Math.abs(m.title!.middle - m.back!.middle), label).toBeLessThan(
          1.5,
        );
        expect(
          Math.abs(m.back!.middle - m.actions[0].middle),
          label,
        ).toBeLessThan(0.75);
        expect(m.lines, label).toEqual([TITLE, IDENTITY]);

        await page
          .getByRole('button', { name: 'Dismiss notification' })
          .click();
        await page.getByTestId('toast-card').waitFor({ state: 'detached' });
      }

      // One bar in two components: every control and line in the same place
      // at the same size, so opening or minimising a chat moves nothing.
      const [workspace, dock] = bars;
      const places = (m: Measured) => ({
        bar: [m.bar!.top, m.bar!.bottom],
        back: [m.back!.left, m.back!.right, m.back!.top],
        arrow: [m.arrow!.left, m.arrow!.right],
        mark: [m.mark!.left, m.mark!.right, m.mark!.top],
        title: m.titleStart,
        actions: m.actions.map((action) => [
          action.left,
          action.right,
          action.top,
        ]),
        titleType: m.titleType,
        lineType: m.lineType,
      });
      expect(places(workspace), theme).toEqual(places(dock));

      // The minimised bar: the same mark on Back and the same line.
      await scene(page, { bar: 'dock', dock: 'collapsed' });
      const mini = await measure(page);
      await capture(page, `minimised-unread-390-${theme}`);
      expect(mini.mark!.left, theme).toBe(dock.mark!.left);
      expect(mini.markKind, theme).toBe('needs-you');
      expect(mini.lines, theme).toEqual([TITLE, IDENTITY]);
      expect(mini.back!.left, theme).toBe(dock.back!.left);
      expect(mini.titleStart, theme).toBe(dock.titleStart);
      expect(mini.lineType, theme).toEqual(dock.lineType);
      // No chat bar under the toolbar: the notice keeps its place there.
      expect(mini.clearance, theme).toBe(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);

test('at 1440px the dock bars follow the same rule and the notice keeps its place under the toolbar', async () => {
  const { browser, page, errors } = await mount(1440);
  try {
    for (const theme of THEMES) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      // The Chat workspace bar: Open in Coding and the changes count first,
      // then the three in order, then Hide chat at the dock's edge.
      for (const [name, dock, showing, expected] of [
        [
          'chat',
          'half',
          'chat',
          [
            'Open in Coding',
            'Changes: 2 files',
            'New chat',
            'Full screen chat',
            'More',
            'Hide chat',
          ],
        ],
        ['start', 'half', 'start', ['Full screen chat', 'More', 'Hide chat']],
        // Nothing for the menu to list: no More, and no button in its place.
        ['start-bare', 'half', 'start', ['Full screen chat', 'Hide chat']],
        [
          'none-bare',
          'half',
          'none',
          ['New chat', 'Full screen chat', 'Hide chat'],
        ],
        [
          'collapsed',
          'collapsed',
          'chat',
          [
            'Open in Coding',
            'Changes: 2 files',
            'New chat',
            'Full screen chat',
            'More',
            'Show chat',
          ],
        ],
      ] as const) {
        await scene(page, {
          bar: 'workspace',
          dock,
          showing,
          bare: name.endsWith('-bare'),
          unread: 2,
        });
        const m = await measure(page);
        await capture(page, `desktop-workspace-${name}-1440-${theme}`);
        expect(names(m), `${theme} workspace ${name}`).toEqual(expected);
        // Reading order on a computer: each control right of the one before.
        m.actions.forEach((action, index) => {
          if (index > 0)
            expect(action.left, `${theme} workspace ${name}`).toBeGreaterThan(
              m.actions[index - 1].left,
            );
        });
        // The wider bar keeps its own toggle and badges, not the phone mark.
        expect(m.back, theme).toBeNull();
      }

      // The classic dock bar places New chat; the region bar owns the size
      // control and this bar's menu holds the region's commands.
      for (const [name, dock, showing, newChat] of [
        ['chat', 'half', 'chat', true],
        ['start', 'half', 'start', false],
        ['collapsed', 'collapsed', 'chat', true],
      ] as const) {
        await scene(page, { bar: 'classic', dock, showing, unread: 0 });
        await page
          .getByRole('button', {
            name: /^More dock actions|^Open chat details/,
          })
          .first()
          .waitFor();
        if (newChat)
          await page.getByRole('button', { name: 'New chat' }).waitFor();
        const m = await measure(page);
        await capture(page, `desktop-classic-${name}-1440-${theme}`);
        expect(names(m).includes('New chat'), `${theme} classic ${name}`).toBe(
          newChat,
        );
        if (newChat)
          expect(names(m)[0], `${theme} classic ${name}`).toBe('New chat');
      }

      await contactSheet(
        browser,
        1440,
        [
          ...['chat', 'start', 'start-bare', 'none-bare', 'collapsed'].map(
            (name) => `desktop-workspace-${name}-1440-${theme}`,
          ),
          ...['chat', 'start', 'collapsed'].map(
            (name) => `desktop-classic-${name}-1440-${theme}`,
          ),
        ],
        `sheet-desktop-1440-${theme}`,
      );

      await scene(page, {
        bar: 'workspace',
        dock: 'half',
        showing: 'chat',
        bare: false,
      });
      await page.evaluate(() => window.raise());
      await page.getByTestId('toast-card').waitFor();
      const noticed = await measure(page);
      await capture(page, `desktop-notice-1440-${theme}`);
      expect(noticed.clearance, theme).toBe(0);
      expect(noticed.card!.top - noticed.toolbar!.bottom, theme).toBe(8);
      await page.getByRole('button', { name: 'Dismiss notification' }).click();
      await page.getByTestId('toast-card').waitFor({ state: 'detached' });

      // Full screen, either bar stands under the toolbar where the notice
      // did: the notice starts under it, on none of its controls.
      for (const bar of ['workspace', 'classic'] as const) {
        const label = `${theme} ${bar} full screen`;
        await scene(page, {
          bar,
          dock: 'full',
          showing: 'chat',
          bare: false,
          unread: 0,
        });
        await page.evaluate(() => window.raise());
        await page.getByTestId('toast-card').waitFor();
        const full = await measure(page);
        await capture(page, `desktop-notice-full-${bar}-1440-${theme}`);
        // The bar is where the notice stood: 8px under the toolbar.
        expect(full.bar!.top, label).toBeLessThan(full.toolbar!.bottom + 8);
        expect(full.bar!.bottom, label).toBeGreaterThan(
          full.toolbar!.bottom + 8,
        );
        expect(full.card!.top, label).toBeGreaterThanOrEqual(full.bar!.bottom);
        expect(full.actions.length, label).toBeGreaterThan(1);
        for (const action of full.actions)
          expect(
            action.bottom <= full.card!.top || action.left >= full.card!.right,
            `${label}: ${action.name} is clear of the notice`,
          ).toBe(true);
        // A tap in the middle of each control still lands on it.
        expect(
          full.actions.every((action) => action.hit),
          label,
        ).toBe(true);
        await page
          .getByRole('button', { name: 'Dismiss notification' })
          .click();
        await page.getByTestId('toast-card').waitFor({ state: 'detached' });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/** Each bar control a notice card (or the stack's overflow row) lies over. */
function coveredBarControls(page: Page) {
  return page.evaluate(() => {
    const stack = document
      .querySelector('.notification-container')!
      .getBoundingClientRect();
    const bar = document.querySelector(
      '#chat-dock :is(.chat-workspace-header, .chat-dock__mobile-header, .chat-dock__header)',
    )!;
    const notices = [
      ...document.querySelectorAll(
        '.notification-container :is([data-testid="toast-card"], .notification-container__overflow)',
      ),
    ].map((notice) => {
      // What of it shows: the stack scrolls what it cannot hold.
      const box = notice.getBoundingClientRect();
      return {
        whole: box.top >= stack.top - 0.5 && box.bottom <= stack.bottom + 0.5,
        left: Math.max(box.left, stack.left),
        right: Math.min(box.right, stack.right),
        top: Math.max(box.top, stack.top),
        bottom: Math.min(box.bottom, stack.bottom),
      };
    });
    const covered = [...bar.querySelectorAll('button, a, [role="button"]')]
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return (
          box.width > 0 &&
          notices.some(
            (notice) =>
              notice.left < box.right &&
              notice.right > box.left &&
              notice.top < box.bottom &&
              notice.bottom > box.top,
          )
        );
      })
      .map(
        (control) => control.getAttribute('aria-label') ?? control.textContent,
      );
    return {
      covered,
      notices: notices.length,
      // A notice that shows whole: the stack is not squeezed to nothing.
      whole: notices.filter((notice) => notice.whole).length,
      stackBottom: Math.round(stack.bottom),
      stackTop: Math.round(stack.top),
      // The furthest the stack may grow: its top plus its resolved cap.
      stackReach: Math.round(
        stack.top +
          Number.parseFloat(
            getComputedStyle(document.querySelector('.notification-container')!)
              .maxHeight,
          ),
      ),
      barTop: Math.round(bar.getBoundingClientRect().top),
      barBottom: Math.round(bar.getBoundingClientRect().bottom),
    };
  });
}

test.each([
  [1440, 900],
  [390, 844],
] as const)(
  'at %ix%i a stack of notices never covers a dock bar’s controls, in any placement or height',
  async (width, _height) => {
    const { browser, page, errors } = await mount(width);
    try {
      await page.evaluate(() => window.raiseMany(8));
      await page.getByTestId('toast-card').first().waitFor();
      const placements: [string, Record<string, unknown>, number?][] = [
        ['collapsed', { region: 'bottom', dock: 'collapsed' }],
        ['half open', { region: 'bottom', dock: 'half', height: 420 }],
        // A Project page's bar under the toolbar moves the stack's top down
        // (`--notification-project-bar-edge`, ProjectFrame.tsx); the room
        // above the dock starts there too.
        [
          'half open under a Project bar',
          { region: 'bottom', dock: 'half', height: 420 },
          width > 768 ? 96 : 140,
        ],
        // A page's actions header moves the stack's top down too
        // (`--notification-header-height`, NotificationContainer.css).
        [
          'half open under a page’s actions',
          { region: 'bottom', dock: 'half', height: 420, covered: 'actions' },
        ],
        // On a computer, as high as the page's floor lets the dock go.
        ...(width > 768
          ? ([
              [
                'at the page floor under a Project bar',
                { region: 'bottom', dock: 'half', height: 720 },
                96,
              ],
            ] as [string, Record<string, unknown>, number?][])
          : []),
        // Dragged to within 40px of the toolbar.
        ['dragged high', { region: 'bottom', dock: 'half', height: 760 }],
        ['full screen', { region: 'bottom', dock: 'full' }],
        ...(width > 768
          ? ([
              ['right', { region: 'right', dock: 'half' }],
              ['left', { region: 'left', dock: 'half' }],
            ] as [string, Record<string, unknown>, number?][])
          : []),
      ];
      for (const [name, next, projectBarEdge] of placements) {
        await page.evaluate((edge) => {
          const root = document.documentElement.style;
          if (edge === undefined)
            root.removeProperty('--notification-project-bar-edge');
          else root.setProperty('--notification-project-bar-edge', `${edge}px`);
        }, projectBarEdge);
        await scene(page, { showing: 'chat', covered: 'none', ...next });
        if (next.covered === 'actions')
          await page.locator('.page__actions button').waitFor();
        const found = await coveredBarControls(page);
        expect(found.notices, name).toBeGreaterThan(1);
        expect(
          found.whole,
          `${name}: ${JSON.stringify(found)}`,
        ).toBeGreaterThan(0);
        expect(found.covered, `${name}: ${JSON.stringify(found)}`).toEqual([]);
        if (projectBarEdge !== undefined || next.covered) {
          // However many notices arrive, the room the stack may fill ends
          // above the dock's bar, or the stack starts under it.
          expect(
            found.stackReach <= found.barTop + 0.5 ||
              found.stackTop >= found.barBottom - 0.5,
            `${name}: ${JSON.stringify(found)}`,
          ).toBe(true);
        }
        await page.screenshot({
          path: resolve(out, `notices-${name.replace(/ /g, '-')}-${width}.png`),
        });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);

declare global {
  interface Window {
    setScene(next: Record<string, unknown>): void;
    raise(): void;
    raiseTurn(): void;
    raiseMany(count: number): void;
  }
}
