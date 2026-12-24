import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * Holding a chat on a phone selects that chat, and only that chat.
 *
 * The defect: the hold starts a selection while the finger is still down. The
 * list then changed under it (New chat and Browse all conversations left, the
 * selection bar arrived, long titles wrapped beside their new box), so the
 * platform's own long press, and the click when the finger lifted, landed on
 * another row and selected that one as well. The next press on Mark done then
 * put away a chat nobody chose.
 *
 * Real: the list's bar, `MobileInboxPanel` with its rows and selection bar,
 * every stylesheet, and Chromium's own touch input, from which it makes the
 * long press and the click. A stand-in: the host's word that Tasks which ask
 * something have a card of their own.
 */
const fixture = `
import React, { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import '@/components/chat/chat.css';
import '@/components/chat-dock/DockShell.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from '@/app-shell/chat-workspace-preview';
import { ChatDockMobileHeader } from '@/components/chat-dock/ChatDockMobileHeader';
import { MobileInboxPanel } from '@/components/chat-dock/MobileInboxPanel';

const noop = () => {};
const inboxTrigger = createRef();
const now = Date.now();
window.opened = [];
// A Task whose question can be answered in the list: a card with buttons, and
// a plain row while choosing.
const tasks = [0].map((index) => ({
  id: 'task-' + index, kind: 'task', kindLabel: 'Durable Task', title: 'Task ' + index + ' asks something',
  projectSlug: 'station', projectLabel: 'Station', agentSlug: 'codex', agentLabel: 'Codex',
  modelLabel: 'GPT', updatedAt: now, lifecycleLabel: 'Needs attention',
}));
const facts = new Map(tasks.map((task) => [task.id, {
  taskOpenQuestionCount: 1,
  taskAttention: { kind: 'question', createdAt: new Date(now).toISOString() },
}]));
// Every third title is just short enough for its line until a box takes some
// of the room.
const rows = [...tasks, ...Array.from({ length: 24 }, (_, index) => ({
  id: 'chat-' + index, chatSessionId: 'chat-' + index, conversationId: 'chat-' + index,
  kind: 'chat', kindLabel: 'Direct chat',
  title: 'Chat ' + index + (index % 3 ? ' notes' : ' plan the release and check it again'),
  projectSlug: 'station', projectLabel: 'Station', agentSlug: 'codex', agentLabel: 'Codex',
  provider: 'codex', modelLabel: 'GPT', updatedAt: now - index * 60_000,
  lifecycleLabel: index < 6 ? 'Running' : 'Ready',
}))];

function Dock() {
  const [tools, setTools] = React.useState(null);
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
          <ChatDockMobileHeader inboxActive inboxToolsHostRef={setTools} hasConversation={false}
            showDrawerToggle={false} showConnection={false} sessionTitle="" agentIdentity={null}
            activeCount={0} unreadCount={0} inboxTriggerRef={inboxTrigger}
            onToggleInbox={noop} onToggleSidebar={noop} onDragPointerDown={noop} onDragClickCapture={noop}
            dockToggle={{ state: 'open', onExpand: noop, onCollapse: noop }}
            extentToggle={{ maximized: true, onToggle: noop }} onNewChat={noop}
            overflow={{ onOpenConversation: noop, onOpenChatSettings: noop, onOpenProject: null,
              openProjectName: null, onOpenProfile: noop, onOpenAppSettings: noop,
              onCollapseDock: noop, onExpandDock: noop, onRestoreDock: noop, isDockMaximized: true }} />
          <div className="chat-dock__workspace">
            <MobileInboxPanel open toolsHost={tools} tasks={rows} workFacts={facts} now={now}
              triggerRef={inboxTrigger} onClose={noop} agents={[]}
              activeChatSessionId={null} openChatSessionIds={[]}
              onNewChat={noop} onOpenHistory={noop} onOpenSearchPalette={noop}
              onFocusChat={(id) => window.opened.push(id)} onOpenSession={(id) => window.opened.push(id)}
              onOpenConversation={() => { window.opened.push('conversation'); return true; }} />
          </div>
        </section>
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}>
    <KeyboardShortcutsProvider><NavigationProvider><ToastProvider>
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: location.hash === '#workspace' }}>
        <Dock />
      </ChatWorkspacePreviewContext.Provider>
    </ToastProvider></NavigationProvider></KeyboardShortcutsProvider>
  </QueryClientProvider>);
`;

const taskCards: Plugin = {
  name: 'task-cards',
  setup(builder) {
    builder.onResolve(
      { filter: /\/useConversationWorkState$/ },
      async (args) => {
        if (args.pluginData?.real) return;
        const real = await builder.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { real: true },
        });
        return { path: real.path, namespace: 'task-cards' };
      },
    );
    builder.onLoad({ filter: /.*/, namespace: 'task-cards' }, (args) => ({
      contents: `import { useConversationWorkState as real } from ${JSON.stringify(args.path)};
        export * from ${JSON.stringify(args.path)};
        export const useConversationWorkState = () => ({ ...real(), taskInboxScope: 'host' });`,
      loader: 'tsx',
      resolveDir: import.meta.dirname,
    }));
  },
};

type Mounted = Awaited<ReturnType<typeof scrollBrowserFixture>>;

async function mount(chatWorkspace: boolean): Promise<Mounted> {
  const mounted = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope, taskCards],
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    async (page) => {
      if (chatWorkspace)
        await page.addInitScript(() => {
          location.hash = 'workspace';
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
  await mounted.page.locator('.inbox-row__open').first().waitFor();
  await mounted.page.evaluate(() => document.fonts.ready);
  return mounted;
}

/** Each chat's name and top edge, as drawn. */
const chatTops = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.inbox-row__open')].flatMap((row) => {
      const name = /Chat \d+/.exec(row.textContent ?? '')?.[0];
      return name
        ? [{ name, top: Math.round(row.getBoundingClientRect().top) }]
        : [];
    }),
  );

const chosen = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.inbox-row__open[aria-pressed="true"]')].map(
      (row) => /(?:Chat|Task) \d+/.exec(row.textContent ?? '')![0],
    ),
  );

type Place = 'first' | 'middle' | 'last';

/** A chat wholly in view, with the point just inside its top edge. */
const chatInView = (page: Page, where: Place) =>
  page.evaluate((place) => {
    const list = document
      .querySelector('.mobile-inbox__list')!
      .getBoundingClientRect();
    const whole = [...document.querySelectorAll('.inbox-row__open')].flatMap(
      (row) => {
        const name = /Chat \d+/.exec(row.textContent ?? '')?.[0];
        const box = row.getBoundingClientRect();
        return name && box.top >= list.top && box.bottom <= list.bottom
          ? [{ name, x: box.left + box.width / 2, y: box.top + 6 }]
          : [];
      },
    );
    return whole[
      place === 'first'
        ? 0
        : place === 'last'
          ? whole.length - 1
          : Math.floor(whole.length / 2)
    ]!;
  }, where);

describe.each([
  { rows: 'standard', chatWorkspace: false },
  { rows: 'Chat Workspace', chatWorkspace: true },
])('$rows rows at 390px', ({ chatWorkspace }) => {
  let mounted: Mounted;
  beforeAll(async () => {
    mounted = await mount(chatWorkspace);
  }, 60_000);
  afterAll(async () => {
    await mounted?.browser.close();
  });

  test('a Task that asks something has its card, and long titles fit one line', async () => {
    // What makes the cases below able to fail.
    const { page } = mounted;
    expect(
      await page.getByRole('button', { name: 'View question' }).count(),
    ).toBeGreaterThan(0);
    expect(
      await page
        .locator('.mobile-inbox__list')
        .evaluate((list) => list.scrollHeight > 2 * list.clientHeight),
    ).toBe(true);
  });

  test('the bar draws its icons at one size and colour on one line', async () => {
    const { page } = mounted;
    const exit = page.getByRole('button', { name: 'Exit selection' });
    if (await exit.count()) await exit.click();
    const drawn = () =>
      page.getByTestId('chat-dock-mobile-header').evaluate((bar) =>
        [...bar.querySelectorAll('button')].map((control) => {
          const drawing = control.querySelector('svg');
          const box = drawing?.getBoundingClientRect();
          return {
            name: control.getAttribute('aria-label'),
            drawn: box && {
              width: box.width,
              height: box.height,
              middle: box.top + box.height / 2,
              // Set in a line of text, it would follow that font's baseline.
              display: getComputedStyle(drawing!).display,
              colour: getComputedStyle(drawing!).color,
            },
          };
        }),
      );
    expect((await drawn()).map(({ name }) => name)).toEqual([
      'Collapse chat',
      'Search chats',
      'Filter chats',
      'Actions for Chats',
      'Restore chat size',
    ]);
    // A control's colour fades in.
    await expect
      .poll(async () => {
        const [first, ...rest] = await drawn();
        return rest
          .filter(
            (icon) =>
              JSON.stringify(icon.drawn) !== JSON.stringify(first!.drawn),
          )
          .map(({ name }) => name);
      })
      .toEqual([]);
  });

  test.each(
    (['top', 'middle', 'end'] as const).flatMap((scrolled) =>
      (['first', 'middle', 'last'] as const).map((row) => ({ scrolled, row })),
    ),
  )(
    'with the list at its $scrolled, holding the $row chat in view selects it alone and moves nothing',
    async ({ scrolled, row }) => {
      const { page, errors } = mounted;
      const exit = page.getByRole('button', { name: 'Exit selection' });
      if (await exit.count()) await exit.click();
      await page
        .locator('.mobile-inbox__list')
        .evaluate((list: HTMLElement, place) => {
          const room = list.scrollHeight - list.clientHeight;
          list.scrollTop =
            place === 'top' ? 0 : place === 'end' ? room : room / 2;
        }, scrolled);
      const type = (title: string) =>
        page.locator(title).evaluate((element) => {
          const { fontSize, fontWeight, color } = getComputedStyle(element);
          return { fontSize, fontWeight, color };
        });
      const title = await type('.chat-dock__mobile-title-text');
      const held = await chatInView(page, row);
      const before = await chatTops(page);
      const touch = await page.context().newCDPSession(page);

      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: held.x, y: held.y }],
      });
      await expect.poll(() => chosen(page)).toContain(held.name);
      // The platform's own long press follows ours by a few frames.
      await page.waitForTimeout(400);
      expect(await chosen(page), 'while the finger is down').toEqual([
        held.name,
      ]);
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
      await page.waitForTimeout(200);
      expect(await chosen(page), 'once the finger lifts').toEqual([held.name]);
      expect(await type('.mobile-inbox__selection-heading strong')).toEqual(
        title,
      );
      expect(await chatTops(page), 'no chat moved').toEqual(before);

      // The person's next tap is theirs, at once.
      const other = await chatInView(
        page,
        row === 'first' ? 'middle' : 'first',
      );
      await page.touchscreen.tap(other.x, other.y);
      await expect
        .poll(async () => (await chosen(page)).sort())
        .toEqual([held.name, other.name].sort());
      // The held row was touched first, and looks like the other chosen one.
      const looks = await page.evaluate(() =>
        [
          ...document.querySelectorAll('.inbox-row__open[aria-pressed="true"]'),
        ].map((open) =>
          [open.closest('.inbox-row')!, open].map((part) => {
            const { backgroundColor, borderTopColor } = getComputedStyle(part);
            return { backgroundColor, borderTopColor };
          }),
        ),
      );
      expect(looks[0]).toEqual(looks[1]);
      expect(looks[0]![1]!.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');

      await exit.click();
      await exit.waitFor({ state: 'detached' });
      expect(await chatTops(page), 'nor when choosing ends').toEqual(before);
      expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual(
        [],
      );
      expect(errors).toEqual([]);
    },
  );
});
