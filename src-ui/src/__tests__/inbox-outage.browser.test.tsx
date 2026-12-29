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
 * No card moves when the Station can't be reached, nor when it is back, and a
 * tap in the moment of its return answers nothing. Real Inbox page, real
 * stylesheet; only the Station's answers are stand-ins.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {setClientCredentialResolver} from '@kontourai/station-sdk';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {PreviewProvider} from './src-ui/src/contexts/PreviewContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {publishStationReachability} from './src-ui/src/hooks/useOwnFailure';
  import {InboxPage} from './src-ui/src/pages/inbox/InboxPage';
  window.scope = { apiBase: location.origin, authorityKey: 'a', isCurrent: () => true };
  setClientCredentialResolver(() => ({ origin: location.origin, credential: 'fixture', requestAuthority: window.scope }));
  window.outage = (offline) => publishStationReachability(!offline, undefined, offline);
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><PreviewProvider><ToastProvider>
      <InboxPage onNavigate={() => {}} />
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
const reference = (chat: string, request: string) => ({
  threadId: chat,
  requestId: request,
  requestEventId: `open-${request}`,
});
const approval = (chat: string, id: string) => ({
  id: `approval:${id}`,
  kind: 'approval',
  title: 'Run a command',
  createdAt: at,
  updatedAt: at,
  sessionId: chat,
  openHref: `/?chat=${chat}`,
  requestReference: reference(chat, id),
  source: { notificationId: id, notificationSource: 'approval-inbox' },
  actions: [],
});
const items = [
  {
    id: 'needs_input:bread',
    kind: 'needs_input',
    title: 'Which bakery should get the early van?',
    createdAt: at,
    updatedAt: at,
    sessionId: 'bread',
    source: { threadId: 'bread' },
    openHref: '/?chat=bread',
    requestType: 'input',
    inputReference: reference('bread', 'question'),
  },
  approval('ferry', 'build'),
  approval('ferry', 'copy'),
  approval('hours', 'look'),
];
const COMMANDS: Record<string, string> = {
  build: 'npm run build\nnpm run check\nnpm run pack',
  copy: 'rsync -a dist/ web:/srv/harbour/ferry-times/',
  look: 'git diff --stat main',
};

test.each([
  [390, 844],
  [1440, 900],
] as const)(
  '%s: an outage moves no card, and a tap as it ends answers nothing',
  async (width, height) => {
    const phone = width < 600;
    const sent: string[] = [];
    let hold: Promise<void> | undefined;
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [fixtureRequestScope, noWork],
      { viewport: { width, height }, hasTouch: phone, isMobile: phone },
      async (target) => {
        await target.route(
          /station\.test\/(api|notifications|scheduler|agents|projects|config)/,
          async (route) => {
            const request = route.request();
            const { pathname } = new URL(request.url());
            const reply = (data: unknown, extra: object = {}) =>
              route.fulfill({ json: { success: true, data, ...extra } });
            if (request.method() === 'POST') {
              if (pathname.endsWith('/commands')) {
                const body = request.postDataJSON();
                sent.push(`${body.decision} ${body.requestId}`);
              }
              return reply(null, {
                receipt: {
                  status: 'accepted',
                  commandType: 'respondToRequest',
                  commandId: 'c',
                  threadId: request.postDataJSON()?.threadId,
                  createdAt: at,
                },
              });
            }
            if (pathname.endsWith('/attention'))
              return reply({ items, pendingCount: 4, needsYouCount: 3 });
            const asked = pathname.match(/\/([^/]+)\/requests\/([^/]+)$/);
            if (asked) {
              await hold;
              return reply({
                state: 'open',
                reference: reference(asked[1]!, asked[2]!),
                requestType: 'approval',
                allowedDecisions: approvalDecisions({}),
                provider: 'codex',
                title: 'Run a command',
                decisionBody: COMMANDS[asked[2]!],
                openedAt: at,
                canRespond: true,
                answerability: { answerable: true },
              });
            }
            if (pathname.includes('/input-requests/')) {
              await hold;
              return reply({
                state: 'open',
                reference: reference('bread', 'question'),
                provider: 'claude',
                engineId: 'claude',
                agentId: 'shop',
                conversationId: 'bread',
                capabilities: [],
              });
            }
            return reply([]);
          },
        );
      },
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.setViewportSize({ width, height: 1500 });
      const allows = page.getByRole('button', { name: 'Allow once' });
      await expect.poll(() => allows.count(), { timeout: 20_000 }).toBe(3);
      const box = page.locator('textarea:enabled');
      await box.fill('The one at the market square');
      await page.waitForTimeout(700);
      const outage = (offline: boolean) =>
        page.evaluate(
          (on) =>
            (window as unknown as { outage(o: boolean): void }).outage(on),
          offline,
        );
      /** Where every card, and every button's room, stands. */
      const places = () =>
        page
          .locator(
            '.chat-needs, .attention-item, .while-away, textarea, .inbox-page__heading',
          )
          .evaluateAll((parts) =>
            parts.map((part) => {
              const {
                x,
                y,
                width: w,
                height: h,
              } = part.getBoundingClientRect();
              return [x, y, w, h].map((n) => Math.round(n * 10) / 10).join(' ');
            }),
          );
      const before = await places();
      const target = (await allows.nth(1).boundingBox())!;
      const tap = () => {
        const x = target.x + target.width / 2;
        const y = target.y + target.height / 2;
        return phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
      };

      await outage(true);
      const words = page.getByText('Answer when Station is back');
      await words.first().waitFor();
      expect(await words.count()).toBe(4);
      expect(await allows.count()).toBe(0);
      expect(await places()).toEqual(before);
      await tap();
      expect(await box.inputValue()).toBe('The one at the market square');

      // Back, and what is asked is still being read.
      let read = () => {};
      hold = new Promise((done) => {
        read = done;
      });
      await outage(false);
      await page.waitForTimeout(100);
      expect(await places()).toEqual(before);
      expect(await allows.count()).toBe(0);
      await tap();

      read();
      await expect.poll(() => allows.count()).toBe(3);
      await tap();
      expect(await places()).toEqual(before);
      await page.waitForTimeout(700);
      expect(sent).toEqual([]);

      await tap();
      await expect.poll(() => sent).toEqual(['accept copy']);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
