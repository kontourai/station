import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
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
  import {NavigationProvider, useNavigation} from './src-ui/src/contexts/NavigationContext';
  import {PreviewProvider} from './src-ui/src/contexts/PreviewContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {useChatStatusPill} from './src-ui/src/components/chat-dock/useChatStatusPill';
  import {InboxPage} from './src-ui/src/pages/inbox/InboxPage';
  window.scope = { apiBase: location.origin, authorityKey: 'a', isCurrent: () => true };
  setClientCredentialResolver(() => ({ origin: location.origin, credential: 'fixture', requestAuthority: window.scope }));
  window.client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const session = { id: 'chat-1', agentSlug: 'docs', agentName: 'Docs', messages: [], status: 'sending', orchestrationStatus: 'awaiting-approval', pendingApprovals: ['req-1'] };
  function Chat() {
    const { pill } = useChatStatusPill({ activeSession: session, streamStatus: undefined, turnLive: true, enabled: true });
    return <main style={{padding: 24}}>{pill}</main>;
  }
  function Page() {
    const pathname = useNavigation((state) => state.pathname);
    return pathname === '/inbox' ? <InboxPage onNavigate={() => {}} /> : <Chat />;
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
) {
  let reads = 0;
  const phone = width < 600;
  const opened = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope, noWork],
    { viewport: { width, height }, hasTouch: phone, isMobile: phone },
    async (page) => {
      await page.route(
        /station\.test\/(api|notifications|scheduler|agents|projects|config)/,
        (route) => {
          const { pathname } = new URL(route.request().url());
          if (!pathname.endsWith('/attention'))
            return route.fulfill({ json: { success: true, data: [] } });
          reads += 1;
          const items = read(reads);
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
  await page
    .getByRole('button', { name: 'Needs approval · Review' })
    .click({ timeout: 20_000 });
  await page.waitForURL(/\/inbox\?/);
  return { ...opened, reads: () => reads };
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
