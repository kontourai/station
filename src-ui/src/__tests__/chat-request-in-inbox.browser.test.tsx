import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * A chat says "Needs approval · Review" and its card can't be brought on
 * screen: the press leads to that request's row in the Inbox, which has the
 * focus. Real status pill, real address, real Inbox page; only the Station's
 * answers are stand-ins. Set STATION_UI_EVIDENCE_DIR to keep the PNGs.
 */
const EVIDENCE = process.env.STATION_UI_EVIDENCE_DIR;

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {setClientCredentialResolver} from '@kontourai/station-sdk';
  import {ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW} from './src-ui/src/app-shell/chat-workspace-preview';
  import {navigationStore, NavigationProvider, useNavigation} from './src-ui/src/contexts/NavigationContext';
  import {PreviewProvider} from './src-ui/src/contexts/PreviewContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {resolveViewFromPath} from './src-ui/src/app-shell/routing';
  import {ConversationConnectionProvider} from './src-ui/src/components/conversation/ConversationConnectionContext';
  import {ChatPaneFileDropBoundary} from './src-ui/src/components/chat-dock/ChatPaneFileDropBoundary';
  import {useChatStatusPill} from './src-ui/src/components/chat-dock/useChatStatusPill';
  import {InboxPage} from './src-ui/src/pages/inbox/InboxPage';
  window.scope = { apiBase: location.origin, authorityKey: 'a', isCurrent: () => true };
  setClientCredentialResolver(() => ({ origin: location.origin, credential: 'fixture', requestAuthority: window.scope }));
  window.client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const session = { id: 'chat-1', agentSlug: 'docs', agentName: 'Docs', messages: [], status: 'sending', orchestrationStatus: 'awaiting-approval', pendingApprovals: ['req-1'] };
  function Chat({id, answered = false}) {
    const activeSession = !id ? session : answered
      ? {...session, conversationId: id, pendingApprovals: [], orchestrationStatus: 'idle'}
      : {...session, conversationId: id};
    const { pill } = useChatStatusPill({
      activeSession, streamStatus: undefined, turnLive: !answered, enabled: true,
      apiBase: id ? location.origin : undefined,
    });
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => setReady(true), []);
    return <main style={{padding: 24}}>
      {answered && <><button type="button">Chat details</button><textarea aria-label="Message" /></>}
      {pill}
      {ready && <span>Ready</span>}
    </main>;
  }
  function Standalone({id}) {
    const [waiting, setWaiting] = React.useState(window.returning);
    React.useLayoutEffect(() => {
      const finish = () => setWaiting(false);
      window.addEventListener('chat-loaded', finish);
      return () => window.removeEventListener('chat-loaded', finish);
    }, []);
    if (waiting) return <p>Opening chat</p>;
    const requestScope = window.otherAuthority ? {...window.scope, authorityKey: 'b'} : window.scope;
    return <ChatPaneFileDropBoundary id="chat-workspace-pane" standaloneChatId={id}
      enabled={false} onActivity={() => {}} onFocusWithinChange={() => {}}
      reportError={() => {}} resetKey={id} selectFiles={async () => {}}>
      <ConversationConnectionProvider value={{apiBase: location.origin, requestScope}}>
        <Chat id={window.otherChat ? 'conv-2' : id} answered={window.answered} />
      </ConversationConnectionProvider>
    </ChatPaneFileDropBoundary>;
  }
  window.router = navigationStore;
  function Page() {
    const pathname = useNavigation((state) => state.pathname);
    if (pathname === '/inbox') return <InboxPage onNavigate={() => {}} />;
    const view = resolveViewFromPath(pathname);
    if (view.type === 'chats' && view.chatId) return <Standalone id={view.chatId} />;
    return <Chat />;
  }
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={window.client}><ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><PreviewProvider><ToastProvider>
      <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true}}><Page /></ChatWorkspacePreviewContext.Provider>
    </ToastProvider></PreviewProvider></NavigationProvider></ConnectionsProvider></QueryClientProvider>);
`;

const noWork: Plugin = {
  name: 'no-work',
  setup(build) {
    build.onResolve({ filter: /\/useHomeViewModel$/ }, () => ({
      path: 'home',
      namespace: 'no-work',
    }));
    build.onLoad({ filter: /.*/, namespace: 'no-work' }, () => ({
      contents:
        'export const useHomeViewModel = () => ({ workItems: [], workFacts: new Map(), continueWork() {} });',
      loader: 'ts',
    }));
  },
};

const at = '2026-12-27T08:00:00.000Z';
const request = (
  requestId: string,
  title: string,
  extra: Record<string, unknown> = {},
) => ({
  id: `approval:${requestId}`,
  kind: 'approval',
  title,
  createdAt: at,
  updatedAt: at,
  sessionId: 'chat-1',
  openHref: '/?chat=chat-1',
  requestReference: {
    threadId: 'chat-1',
    requestId,
    requestEventId: `event-${requestId}`,
  },
  source: {
    notificationId: `notice-${requestId}`,
    notificationSource: 'approval-inbox',
  },
  actions: [],
  ...extra,
});
const OTHER = request('req-0', 'Tool call awaiting approval: Read');
const ASKED = request('req-1', 'Tool call awaiting approval: Bash');
const OVER = "That request isn't waiting in this Inbox.";

async function pressReview(
  [width, height]: readonly [number, number],
  read: (count: number) => unknown[],
  standalone = false,
) {
  let reads = 0;
  const phone = width < 600;
  const commands: unknown[] = [];
  let release!: () => void;
  const refresh = new Promise<void>((resolve) => {
    release = resolve;
  });
  const opened = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope, noWork],
    { viewport: { width, height }, hasTouch: phone, isMobile: phone },
    async (page) => {
      await page.route(
        /station\.test\/(api|notifications|scheduler|agents|projects|config)/,
        async (route) => {
          const { pathname } = new URL(route.request().url());
          if (standalone && pathname.endsWith('/chat-1/requests/req-1')) {
            const reference = ASKED.requestReference;
            const data = commands.length
              ? { state: 'resolved', reference, message: 'Already answered.' }
              : {
                  state: 'open',
                  reference,
                  requestType: 'permission',
                  provider: 'codex',
                  title: ASKED.title,
                  openedAt: at,
                  toolName: 'shell_exec',
                  decisionBody: 'ls',
                  allowedDecisions: approvalDecisions({
                    singleCallApproval: true,
                  }),
                  canRespond: true,
                  answerability: { answerable: true },
                };
            return route.fulfill({ json: { success: true, data } });
          }
          if (standalone && pathname === '/api/orchestration/commands') {
            commands.push(route.request().postDataJSON());
            return route.fulfill({
              json: {
                success: true,
                receipt: {
                  commandType: 'respondToRequest',
                  commandId: 'accept-req-1',
                  status: 'accepted',
                  threadId: 'chat-1',
                  createdAt: at,
                },
              },
            });
          }
          if (!pathname.endsWith('/attention'))
            return route.fulfill({ json: { success: true, data: [] } });
          if (commands.length) await refresh;
          reads += 1;
          const items = commands.length ? [] : read(reads);
          return route.fulfill({
            json: {
              success: true,
              data: { items, pendingCount: items.length },
            },
          });
        },
      );
    },
  );
  const { page } = opened;
  await page.addStyleTag({
    content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
  });
  if (standalone) {
    await page.evaluate(() => {
      const { router } = window as FixtureWindow;
      router.navigate('/chats/conv-1?project=dev');
    });
    await page.locator('#chat-workspace-pane').waitFor();
  }
  await page
    .getByRole('button', { name: 'Needs approval · Review' })
    .click({ timeout: 20_000 });
  await page.waitForURL(/\/inbox\?/);
  return { ...opened, commands, release, reads: () => reads };
}

const SIZES = [
  [390, 844],
  [1440, 900],
] as const;

for (const size of SIZES) {
  test(`${size[0]}: Review leads to the request's row, focused, when its card can't be shown`, async () => {
    const { page, browser, errors } = await pressReview(size, () => [
      OTHER,
      ASKED,
    ]);
    try {
      const row = page.getByTestId('attention-item').filter({
        hasText: 'Bash',
      });
      await expect
        .poll(() =>
          row.evaluate((element) => element === document.activeElement),
        )
        .toBe(true);
      await expect
        .poll(() =>
          row.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return box.top >= 0 && box.top < window.innerHeight;
          }),
        )
        .toBe(true);
      const params = new URL(page.url()).searchParams;
      expect(params.get('request')).toBe('req-1');
      expect(params.get('thread')).toBe('chat-1');
      expect(await page.getByText(OVER).count()).toBe(0);
      if (EVIDENCE) {
        mkdirSync(EVIDENCE, { recursive: true });
        await page.screenshot({
          path: resolve(EVIDENCE, `chat-request-${size[0]}.png`),
          animations: 'disabled',
        });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}

test('an answered request leaves one quiet sentence above the list, not an empty page', async () => {
  const { page, browser, reads } = await pressReview(SIZES[0], () => [OTHER]);
  try {
    await page.getByText(OVER).waitFor();
    expect(await page.getByText(OVER).getAttribute('role')).toBe('status');
    // Said only after the list was read again.
    expect(reads()).toBeGreaterThanOrEqual(2);
    expect(await page.getByTestId('attention-item').count()).toBe(1);
    await page.getByRole('heading', { name: 'Finished' }).waitFor();
  } finally {
    await browser.close();
  }
}, 60_000);

test('a request newer than the list is read again, never called over', async () => {
  const { page, browser } = await pressReview(SIZES[0], (count) =>
    count === 1 ? [OTHER] : [OTHER, ASKED],
  );
  try {
    const row = page.getByTestId('attention-item').filter({ hasText: 'Bash' });
    await expect
      .poll(() => row.evaluate((element) => element === document.activeElement))
      .toBe(true);
    expect(await page.getByText(OVER).count()).toBe(0);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a request whose alert was dismissed still shows, and once it is answered nothing is said above it', async () => {
  let answered = false;
  const { page, browser } = await pressReview(SIZES[0], () =>
    answered ? [OTHER] : [OTHER, { ...ASKED, acknowledgedAt: at }],
  );
  try {
    const row = page.getByTestId('attention-item').filter({ hasText: 'Bash' });
    await expect
      .poll(() => row.evaluate((element) => element === document.activeElement))
      .toBe(true);
    // As at the bell, only the other one is counted.
    expect(
      await page.getByRole('heading', { name: /^Needs you/ }).textContent(),
    ).toMatch(/1$/);
    answered = true;
    const next = page.waitForResponse(/\/attention/);
    await page.evaluate(() =>
      (
        window as unknown as {
          client: { invalidateQueries(): Promise<void> };
        }
      ).client.invalidateQueries(),
    );
    await next;
    await page.waitForTimeout(300);
    expect(await page.getByText(OVER).count()).toBe(0);
  } finally {
    await browser.close();
  }
}, 60_000);

type FixtureWindow = typeof window & {
  returning: boolean;
  answered: boolean;
  otherChat: boolean;
  otherAuthority: boolean;
  router: typeof import('../contexts/navigation-store').navigationStore;
};

test('Back after Allow once starts Tab inside the original chat', async () => {
  const { page, browser, errors, commands, release } = await pressReview(
    SIZES[0],
    () => [ASKED],
    true,
  );
  try {
    const row = page.getByTestId('attention-item');
    await page.locator('[data-testid="attention-item"]:focus').waitFor();
    const allow = row.getByRole('button', { name: 'Allow once' });
    // As in the application journey, the receipt arrives before the list refresh.
    try {
      await allow.click();
      await row.getByText('Allowed once.').waitFor();
      await allow.waitFor({ state: 'detached' });
    } finally {
      release();
    }
    expect(commands).toEqual([
      expect.objectContaining({
        type: 'respondToRequest',
        threadId: 'chat-1',
        requestId: 'req-1',
        expectedRequestEventId: 'event-req-1',
        decision: 'accept',
      }),
    ]);
    await page.evaluate(() => {
      const state = window as FixtureWindow;
      state.answered = true;
      state.returning = true;
    });
    await page.goBack();
    await page.getByText('Opening chat', { exact: true }).waitFor();
    await row.waitFor({ state: 'detached' });
    await page.evaluate(() => window.dispatchEvent(new Event('chat-loaded')));
    await page.getByText('Ready', { exact: true }).waitFor();
    expect(new URL(page.url()).search).toBe('?project=dev');
    expect(
      await page.evaluate(() =>
        document.activeElement === document.body
          ? 'body'
          : document.activeElement?.id,
      ),
    ).toBe('chat-workspace-pane');
    await page.keyboard.press('Tab');
    expect(
      await page.locator('#chat-workspace-pane button:focus').count(),
    ).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('Back without answering focuses only the original, unclaimed chat', async () => {
  const { page, browser, errors } = await pressReview(
    SIZES[0],
    () => [ASKED],
    true,
  );
  try {
    // Revisit the first entry once. Each later trip starts with a fresh Review.
    for (const action of [
      'back',
      'repeat',
      'pointer',
      'key',
      'modal',
      'claimed focus',
      'another chat',
      'another authority',
      'same URL push',
      'replaced Inbox',
      'guard',
    ]) {
      if (action === 'repeat') {
        await page.goForward();
      } else if (action !== 'back') {
        await page.evaluate(() => {
          const state = window as FixtureWindow;
          state.returning = false;
          state.otherChat = false;
          state.otherAuthority = false;
          state.router.navigate('/chats/conv-1?project=dev');
        });
        await page
          .locator('#chat-workspace-pane')
          .getByRole('button', { name: 'Needs approval · Review' })
          .click();
      }
      await page.locator('[data-testid="attention-item"]:focus').waitFor();
      await page.evaluate((scenario) => {
        const state = window as FixtureWindow;
        state.returning = true;
        state.otherChat = scenario === 'another chat';
        state.otherAuthority = scenario === 'another authority';
        if (scenario === 'replaced Inbox')
          state.router.navigate('/inbox?request=other', undefined, {
            replace: true,
          });
        if (scenario === 'same URL push')
          state.router.navigate('/chats/conv-1?project=dev');
        if (scenario === 'guard') {
          const release = state.router.registerNavigationGuard(Symbol(), () => {
            release();
            document.body.dataset.stayed = 'yes';
          });
        }
      }, action);
      if (action !== 'same URL push') await page.goBack();
      if (action === 'guard') {
        await page.locator('body[data-stayed="yes"]').waitFor();
        expect(new URL(page.url()).pathname).toBe('/inbox');
        expect(await page.locator('#chat-workspace-pane').count()).toBe(0);
        await page.goBack();
      }
      await page.getByText('Opening chat', { exact: true }).waitFor();
      // Let the row's queued return-focus frame run. A replaced entry
      // can already have lost its row before the page unmounts.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      if (action === 'pointer') await page.getByText('Opening chat').click();
      if (action === 'key') await page.keyboard.press('ArrowDown');
      const before = await page.evaluate((scenario) => {
        if (scenario === 'modal') {
          const modal = document.createElement('div');
          modal.setAttribute('role', 'dialog');
          modal.setAttribute('aria-modal', 'true');
          modal.id = 'cover';
          document.body.append(modal);
        }
        if (scenario === 'claimed focus') {
          const button = document.createElement('button');
          button.id = 'cover';
          button.textContent = 'Elsewhere';
          document.body.append(button);
          button.focus();
        }
        const active = document.activeElement;
        window.dispatchEvent(new Event('chat-loaded'));
        return active === document.body ? 'body' : active?.id;
      }, action);
      await page.getByText('Ready', { exact: true }).waitFor();
      const focus = await page.evaluate(() =>
        document.activeElement === document.body
          ? 'body'
          : document.activeElement?.id,
      );
      await page
        .locator('#chat-workspace-pane')
        .getByRole('button', { name: 'Needs approval · Review' })
        .waitFor();
      if (action === 'back' || action === 'guard') {
        if (action === 'back') expect(before).toBe('root');
        expect(new URL(page.url()).search).toBe('?project=dev');
        expect(focus, action).toBe('chat-workspace-pane');
        await page.keyboard.press('Tab');
        expect(
          await page.locator('#chat-workspace-pane button:focus').count(),
        ).toBe(1);
      } else {
        if (action === 'claimed focus') expect(before).toBe('cover');
        else expect(['root', 'body'], action).toContain(before);
        expect(focus, action).toBe(before);
        if (action !== 'modal' && action !== 'claimed focus') {
          await page.keyboard.press('Tab');
          expect(
            await page.locator('#chat-workspace-pane :focus').count(),
            action,
          ).toBe(1);
        }
      }
      if (action === 'back') continue;
      await page.evaluate(() => {
        document.getElementById('cover')?.remove();
        (window as FixtureWindow).router.navigate('/');
      });
      await page.locator('#chat-workspace-pane').waitFor({ state: 'hidden' });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
