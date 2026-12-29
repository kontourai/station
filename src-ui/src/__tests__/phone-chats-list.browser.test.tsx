import { mkdir } from 'node:fs/promises';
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
 * list then changed under it (New chat left, the selection bar arrived, long titles wrapped beside their new box), so the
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
import { setClientCredentialResolver } from '@kontourai/station-sdk';
import '@/components/chat/chat.css';
import '@/components/chat-dock/DockShell.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from '@/app-shell/chat-workspace-preview';
import { ChatDockMobileHeader } from '@/components/chat-dock/ChatDockMobileHeader';
import { MobileInboxPanel } from '@/components/chat-dock/MobileInboxPanel';

setClientCredentialResolver(() => ({ origin: location.origin, requestAuthority: window.scope }));
const noop = () => {};
const inboxTrigger = createRef();
const now = Date.now();
window.opened = [];
// A Task whose question can be answered in the list: a card with buttons,
// which rest while choosing.
const tasks = [0].map((index) => ({
  id: 'task-' + index, kind: 'task', kindLabel: 'Task · Question', title: 'Task ' + index + ' asks something',
  projectSlug: 'station', projectLabel: 'Station', agentSlug: 'codex', agentLabel: 'Codex',
  modelLabel: 'GPT', updatedAt: now, lifecycleLabel: 'Needs attention',
}));
const facts = new Map(tasks.map((task) => [task.id, {
  taskOpenQuestionCount: 1,
  taskAttention: { kind: 'question', createdAt: new Date(now).toISOString() },
}]));
// Every third title is just short enough for its line until a box takes some
// of the room.
// One page of its own: a Task with a question and a chat that wants to run a
// command, among ordinary chats.
const ordinary = { kind: 'chat', kindLabel: 'Direct chat', projectSlug: 'harbour', projectLabel: 'Harbour guide',
  agentSlug: 'codex', agentLabel: 'Codex', provider: 'codex', modelLabel: 'GPT', lifecycleLabel: 'Ready' };
const asking = [
  { ...tasks[0], title: 'Choose the cover picture', projectSlug: 'harbour', projectLabel: 'Harbour guide' },
  { ...ordinary, id: 'approval', kind: 'orchestration', kindLabel: 'Conversation', orchestrationThreadId: 'approval-thread',
    conversationId: 'approval', title: 'Update the ferry times', updatedAt: now - 120_000, lifecycleLabel: 'Needs attention' },
  ...['Tide tables', 'Map the coastal path', 'Museum opening hours'].map((title, index) => ({
    ...ordinary, id: 'plain-' + index, chatSessionId: 'plain-' + index, conversationId: 'plain-' + index, title,
    updatedAt: now - (index + 3) * 60_000,
  })),
];
facts.set('approval', { attention: 'approval' });
const rows = window.asking ? asking : [...tasks, ...Array.from({ length: 32 }, (_, index) => ({
  id: 'chat-' + index, chatSessionId: 'chat-' + index, conversationId: 'chat-' + index,
  kind: 'chat', kindLabel: 'Direct chat',
  title: 'Chat ' + index + (index % 3 ? ' notes' : ' plan the release and check it again'),
  projectSlug: 'station', projectLabel: 'Station', agentSlug: 'codex', agentLabel: 'Codex',
  provider: 'codex', modelLabel: 'GPT', updatedAt: now - index * 60_000,
  lifecycleLabel: index < 12 ? 'Running' : 'Ready',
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
              onNewChat={() => window.opened.push('new chat')} onOpenSearchPalette={noop}
              onFocusChat={(id) => window.opened.push(id)} onOpenSession={(id) => window.opened.push(id)}
              onOpenConversation={() => { window.opened.push('conversation'); return true; }} />
          </div>
        </section>
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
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

async function mount(
  chatWorkspace: boolean,
  beforeNavigate?: (page: Page) => Promise<void>,
): Promise<Mounted> {
  const mounted = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope, taskCards],
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    async (page) => {
      // A longer duration can wrap a row, and then the rows below it move.
      await page.clock.setFixedTime('2026-12-23T10:00:00.000Z');
      if (chatWorkspace)
        await page.addInitScript(() => {
          location.hash = 'workspace';
        });
      await beforeNavigate?.(page);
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

/** How far the selection bar lies over this chat's row, as a held one is. */
const underBar = (page: Page, name: string) =>
  page.evaluate((title) => {
    const row = [...document.querySelectorAll('.inbox-row__open')]
      .find((open) => /Chat \d+/.exec(open.textContent ?? '')?.[0] === title)!
      .closest('.inbox-row')!;
    const bar = document.querySelector('.mobile-inbox-selection')!;
    return Math.max(
      0,
      Math.ceil(
        row.getBoundingClientRect().bottom - bar.getBoundingClientRect().top,
      ),
    );
  }, name);

/** Every chat this much higher, as after the list scrolled by it. */
const higherBy = (rows: { name: string; top: number }[], by: number) =>
  rows.map(({ name, top }) => ({ name, top: top - by }));

const scrollTo = (page: Page, scrolled: 'top' | 'middle' | 'end') =>
  page.locator('.mobile-inbox__list').evaluate((list: HTMLElement, place) => {
    const room = list.scrollHeight - list.clientHeight;
    list.scrollTop = place === 'top' ? 0 : place === 'end' ? room : room / 2;
  }, scrolled);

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
      await scrollTo(page, scrolled);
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
      expect(await chatTops(page), 'under the finger').toEqual(before);
      const covered = await underBar(page, held.name);
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
      await page.waitForTimeout(200);
      expect(await chosen(page), 'once the finger lifts').toEqual([held.name]);
      expect(await type('.mobile-inbox__selection-heading strong')).toEqual(
        title,
      );
      // Nothing moves, unless the bar would hide the very row that was held.
      expect(await underBar(page, held.name), 'the held chat shows').toBe(0);
      const settled = await chatTops(page);
      expect(settled, 'by no more than that').toEqual(
        higherBy(before, covered),
      );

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
      // The list scrolled by whole pixels; its own end can lie between two.
      const ended = await chatTops(page);
      expect(ended.map(({ name }) => name)).toEqual(
        settled.map(({ name }) => name),
      );
      for (const [index, { name, top }] of ended.entries())
        expect(
          Math.abs(top - settled[index]!.top),
          `${name}, nor when choosing ends`,
        ).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual(
        [],
      );
      expect(errors).toEqual([]);
    },
  );

  test('a chat held in New chat’s strip is chosen, shown, and nothing under the finger is pressed', async () => {
    const { page, errors } = mounted;
    const exit = page.getByRole('button', { name: 'Exit selection' });
    if (await exit.count()) await exit.click();
    await page.evaluate(() => Reflect.set(window, 'opened', []));
    await scrollTo(page, 'middle');
    const newChat = (await page
      .locator('.mobile-inbox__new-chat')
      .boundingBox())!;
    // Level with the button's middle and beside it.
    const point = { x: newChat.x / 2, y: newChat.y + newChat.height / 2 };
    const name = await page.evaluate(({ x, y }) => {
      const row = document.elementFromPoint(x, y)?.closest('.inbox-row__open');
      return /Chat \d+/.exec(row?.textContent ?? '')?.[0];
    }, point);
    expect(name, 'a chat lies in the strip').toBeTruthy();
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point],
    });
    await expect.poll(() => chosen(page)).toEqual([name]);
    // The bar is under the finger now: what makes this case able to fail.
    const bar = (await page.locator('.mobile-inbox-selection').boundingBox())!;
    expect(bar.y).toBeLessThan(point.y);
    await page.waitForTimeout(400);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect.poll(() => underBar(page, name!)).toBe(0);
    // The lift pressed nothing in the bar: the chat is still chosen, there.
    expect(await chosen(page)).toEqual([name]);
    expect((await chatTops(page)).map((row) => row.name)).toContain(name);
    await exit.click();
    await exit.waitFor({ state: 'detached' });
    expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual(
      [],
    );
    expect(errors).toEqual([]);
  });

  test('a chat whose pressed part is redrawn under the finger is still shown after the lift', async () => {
    const { page } = mounted;
    const exit = page.getByRole('button', { name: 'Exit selection' });
    if (await exit.count()) await exit.click();
    await scrollTo(page, 'middle');
    const newChat = (await page
      .locator('.mobile-inbox__new-chat')
      .boundingBox())!;
    const point = { x: newChat.x / 2, y: newChat.y + newChat.height / 2 };
    // The finger goes down on an element of its own, which then leaves.
    const name = await page.evaluate(({ x, y }) => {
      const row = document.elementFromPoint(x, y)!.closest('.inbox-row__open')!;
      const pressed = document.createElement('span');
      pressed.id = 'pressed';
      pressed.style.cssText = 'position:absolute;inset:0';
      row.append(pressed);
      return /Chat \d+/.exec(row.textContent ?? '')![0];
    }, point);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point],
    });
    await expect.poll(() => chosen(page)).toEqual([name]);
    expect(await underBar(page, name)).toBeGreaterThan(0);
    await page.evaluate(() => document.getElementById('pressed')!.remove());
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect.poll(() => underBar(page, name)).toBe(0);
    await exit.click();
    await exit.waitFor({ state: 'detached' });
  });

  test('a bar taller than New chat’s strip shows the held last chat, and leaving puts it back', async () => {
    const { page } = mounted;
    const exit = page.getByRole('button', { name: 'Exit selection' });
    if (await exit.count()) await exit.click();
    // Its controls on two lines, as large text makes them.
    const taller = await page.addStyleTag({
      content: '.mobile-inbox-selection { min-height: 168px !important; }',
    });
    await scrollTo(page, 'end');
    const held = await chatInView(page, 'last');
    const before = await chatTops(page);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: held.x, y: held.y }],
    });
    await expect.poll(() => chosen(page)).toEqual([held.name]);
    expect(await underBar(page, held.name)).toBeGreaterThan(0);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect.poll(() => underBar(page, held.name)).toBe(0);
    await exit.click();
    await exit.waitFor({ state: 'detached' });
    expect(await chatTops(page)).toEqual(before);
    await taller.evaluate((style) => (style as Element).remove());
  });

  test('a press at New chat’s edge is New chat’s, and one just past it never is', async () => {
    const { page } = mounted;
    const exit = page.getByRole('button', { name: 'Exit selection' });
    if (await exit.count()) await exit.click();
    await scrollTo(page, 'middle');
    const box = (await page.locator('.mobile-inbox__new-chat').boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const pressedAt = async (x: number, y: number) => {
      await page.evaluate(() => Reflect.set(window, 'opened', []));
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(100);
      return page.evaluate(
        () => (Reflect.get(window, 'opened') as string[]).join() || 'nothing',
      );
    };
    // Its straight edges; the corners are round.
    for (const [x, y] of [
      [box.x + 3, middle.y],
      [box.x + box.width - 3, middle.y],
      [middle.x, box.y + 3],
      [middle.x, box.y + box.height - 3],
    ])
      expect(await pressedAt(x!, y!), `inside ${x},${y}`).toBe('new chat');
    for (const [x, y] of [
      [box.x - 4, middle.y],
      [middle.x, box.y - 4],
    ])
      expect(await pressedAt(x!, y!), `outside ${x},${y}`).not.toContain(
        'new chat',
      );
  });

  test('the last chat comes clear of New chat', async () => {
    const { page } = mounted;
    const exit = page.getByRole('button', { name: 'Exit selection' });
    if (await exit.count()) await exit.click();
    await scrollTo(page, 'end');
    const { last, button } = await page.evaluate(() => ({
      last: [...document.querySelectorAll('.inbox-row')]
        .at(-1)!
        .getBoundingClientRect().bottom,
      button: document
        .querySelector('.mobile-inbox__new-chat')!
        .getBoundingClientRect().top,
    }));
    expect(last).toBeLessThanOrEqual(button);
  });
});

test('while choosing, a question and an approval rest where they are; afterwards both can be answered, and no row moved', async () => {
  const reference = {
    threadId: 'approval-thread',
    requestId: 'pending',
    requestEventId: 'pending-opened',
  };
  let answers = 0;
  const { browser, page, errors } = await mount(true, async (page) => {
    await page.addInitScript(() => {
      Reflect.set(window, 'asking', true);
      Reflect.set(window, 'scope', {
        apiBase: location.origin,
        authorityKey: 'phone',
        isCurrent: () => true,
      });
    });
    const answer = (url: string | RegExp, data: unknown) =>
      page.route(url, (route) =>
        route.fulfill({ json: { success: true, data } }),
      );
    await answer(/\/api\/attention(?:\?.*)?$/, {
      items: [{ kind: 'approval', requestReference: reference }],
    });
    await answer(/\/requests\/pending(?:\?.*)?$/, {
      state: 'open',
      reference,
      requestType: 'permission',
      provider: 'codex',
      title: 'Run a command',
      toolName: 'Shell',
      body: 'node scripts/ferry-times.mjs --season=winter',
      openedAt: '2026-12-23T09:58:00.000Z',
      answerability: { answerable: true },
      canRespond: true,
      allowedDecisions: [
        {
          id: 'allow-once',
          label: 'Allow once',
          effect: 'allow',
          scope: 'once',
          decision: 'accept',
        },
        {
          id: 'deny',
          label: 'Deny',
          effect: 'deny',
          scope: 'once',
          decision: 'decline',
        },
      ],
    });
    await page.route('**/api/orchestration/commands', (route) => {
      answers += 1;
      return route.fulfill({ json: { success: true } });
    });
  });
  try {
    const row = (id: string) => page.locator(`[data-row-key="${id}"]`);
    const question = row('task-0').getByRole('button', {
      name: 'View question',
    });
    const review = row('approval').getByRole('button', { name: 'Review' });
    await question.waitFor();
    // Unfolded, the request shows the buttons that decide it.
    await review.click();
    const allow = row('approval').locator('button', { hasText: 'Allow once' });
    await allow.waitFor();
    const places = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll('[data-row-key], [data-row-key] button'),
        ].flatMap((part) => {
          if (part.matches('.inbox-row__open')) return [];
          const { top, height } = part.getBoundingClientRect();
          // The buttons a swipe uncovers are folded away until then.
          if (!height) return [];
          return [
            [
              part.getAttribute('data-row-key') ?? part.textContent,
              Math.round(top),
              Math.round(height),
            ],
          ];
        }),
      );
    const before = await places();
    /** A colour on its way to another is neither. */
    const settled = () =>
      page.evaluate(() => {
        for (const change of document.getAnimations())
          if (change instanceof CSSTransition) change.finish();
      });
    const fills = async () => {
      await settled();
      return Promise.all(
        [
          row('task-0').locator('button', { hasText: 'View question' }),
          allow,
        ].map((button) =>
          button.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          ),
        ),
      );
    };
    const active = await fills();

    await page.getByRole('button', { name: 'Actions for Chats' }).click();
    await page.getByRole('menuitem', { name: 'Select conversations' }).click();
    const exit = page.getByRole('button', { name: 'Exit selection' });
    await exit.waitFor();

    // A press where the button was chooses the row and answers nothing.
    const pressOn = async (button: ReturnType<typeof row>) => {
      const box = (await button.boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };
    const pressed = (id: string) =>
      row(id).locator('.inbox-row__open').getAttribute('aria-pressed');
    const pictures = resolve('.surface/phone-chats-list');
    await mkdir(pictures, { recursive: true });
    const wear = (theme: string | undefined) =>
      page.evaluate((value) => {
        if (value === undefined) delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = value;
      }, theme);
    const worn = await page.evaluate(
      () => document.documentElement.dataset.theme,
    );
    const picture = async (name: string) => {
      for (const theme of ['light', 'dark']) {
        await wear(theme);
        await settled();
        await page.screenshot({ path: `${pictures}/${name}-${theme}.png` });
      }
      await wear(worn);
    };
    await pressOn(allow);
    await expect.poll(() => pressed('approval')).toBe('true');
    // One chosen, one not, both at rest.
    await picture('choosing');
    // Nothing left a row, so nothing below moved and no room stands empty.
    expect(await places()).toEqual(before);
    // They no longer look like buttons to press, and nobody can press them.
    for (const [index, fill] of (await fills()).entries())
      expect(fill).not.toBe(active[index]);
    for (const button of [question, allow])
      expect(
        await button.evaluate((part) => Boolean(part.closest('[inert]'))),
      ).toBe(true);
    const middle = async (part: ReturnType<typeof row>) => {
      const { y, height } = (await part.boundingBox())!;
      return y + height / 2;
    };
    for (const id of ['task-0', 'approval']) {
      const open = row(id).locator('.inbox-row__open');
      // The box stands beside the name, not at the top of a tall row.
      const mark = open.locator('.inbox-row__selection-mark');
      expect(
        Math.abs((await middle(mark)) - (await middle(open))),
        id,
      ).toBeLessThanOrEqual(1);
    }

    await pressOn(
      row('task-0').locator('button', { hasText: 'View question' }),
    );
    await expect.poll(() => pressed('task-0')).toBe('true');
    const tray = page.locator('.mobile-inbox-selection');
    expect(
      await tray.getByRole('button', { name: 'Mark done' }).isDisabled(),
    ).toBe(true);
    expect(await tray.getByRole('status').textContent()).toBe(
      'A selected Task still needs you.',
    );
    await picture('both-chosen');
    // Chosen, both look the same: the whole row has the colour, as wide as the
    // other's, the box stands at one place, and no menu stands beside them.
    const looks = (id: string) =>
      row(id).evaluate((part) => {
        const { left, width } = part.getBoundingClientRect();
        const mark = part.querySelector('.inbox-row__selection-mark')!;
        return {
          left,
          width,
          mark: mark.getBoundingClientRect().left,
          fill: getComputedStyle(part).backgroundColor,
          // “Snooze” may open one; a bare ⋯ beside the row may not.
          menus: part.querySelectorAll('.inbox-row__actions').length,
        };
      });
    const chosenChat = await looks('approval');
    expect(chosenChat.menus).toBe(0);
    expect(await looks('task-0')).toEqual(chosenChat);
    expect(chosenChat.fill).not.toBe((await looks('plain-0')).fill);
    expect(answers).toBe(0);
    expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual(
      [],
    );

    await exit.click();
    await exit.waitFor({ state: 'detached' });
    await picture('afterwards');
    expect(await places(), 'nor when choosing ends').toEqual(before);
    expect(await fills()).toEqual(active);
    await question.click();
    // One that has just moved under the finger takes no press for a moment.
    const shut = () => allow.getAttribute('aria-disabled');
    // Half a second after the last move; a slow machine draws moves late.
    const opens = () => expect.poll(shut, { timeout: 5_000 }).toBeNull();
    await opens();
    await page.evaluate(() => {
      const first = document.querySelector<HTMLElement>('[data-row-key]')!;
      first.style.marginTop = '24px';
    });
    await expect.poll(shut).toBe('true');
    await allow.dispatchEvent('click');
    expect(answers).toBe(0);
    await opens();
    await allow.click();
    await expect.poll(() => answers).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
