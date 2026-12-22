import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect as expectBrowser } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

// The real launcher, SDK and query cache against an intercepted Station. The
// server's side of the refusal is proven in
// src-server/routes/orchestration/__tests__/ssh-dispatch-precondition.routes.test.ts.
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {DelegationLauncher} from './src-ui/src/components/chat-dock/DelegationLauncher';
  const scope={apiBase:window.location.origin,authorityKey:'studio-owner',isCurrent:()=>window.scope===scope};
  window.scope=scope;
  window.started=[];
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(()=>({origin:window.location.origin,requestAuthority:scope}));
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider>
        <DelegationLauncher isOpen routingExpanded apiBase={scope.apiBase}
          initialEnvironmentId="environment-studio" onClose={()=>{}}
          onDelegated={(task)=>window.started.push(task.taskId)} />
      </NavigationProvider></ConnectionsProvider>
    </QueryClientProvider>);
`;

const entry = (id: string, folder: string) => ({
  profile: {
    schemaVersion: 1,
    id,
    name: 'Studio',
    hostAlias: 'studio',
    remoteProjectPath: folder,
    remotePort: 3141,
    launchMode: 'attach',
    environmentId: 'environment-studio',
    hostIdentity: 'host-studio',
    remoteHome: '/home/user',
    verifiedProjectPath: folder,
    workerProtocolVersion: 1,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    lastConnectedAt: '2026-12-22T00:00:00.000Z',
  },
  state: { phase: 'idle' },
});

test('an SSH entry replaced after the last check starts nothing, keeps the draft and needs a new choice', async () => {
  let saved = entry('entry-reviewed', '/srv/reviewed');
  const launches: Array<Record<string, any>> = [];
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    {},
    async (page) => {
      await page.route('http://station.test/api/**', async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const success = (data: unknown) =>
          route.fulfill({ json: { success: true, data } });
        if (pathname === '/api/environments/ssh') return success([saved]);
        if (pathname === '/api/environments/peers') return success([]);
        if (pathname === '/api/orchestration/delegations/options')
          return success({
            environment: {
              id: 'environment-studio',
              name: 'Studio',
              kind: 'ssh',
            },
            targets: [
              {
                kind: 'agent',
                id: 'planner',
                name: 'Planner',
                ready: true,
                executionReady: true,
              },
            ],
          });
        if (pathname === '/api/orchestration/delegations') {
          const body = request.postDataJSON();
          launches.push(body);
          if (
            body.expectedSshProfileId === saved.profile.id &&
            launches.length > 1
          )
            return success({
              taskId: 'task:remote',
              conversationId: 'task:remote',
              sessionId: 'task:remote',
              currentSessionId: 'task:remote',
              status: 'dispatched',
              environment: {
                id: 'environment-studio',
                name: 'Studio',
                kind: 'ssh',
              },
              target: { kind: 'agent', id: 'planner' },
            });
          // Another client swaps the entry between the reread and this answer.
          saved = entry('entry-replacement', '/srv/other');
          return route.fulfill({
            status: 403,
            json: {
              success: false,
              code: 'receiver_execution_authority_changed',
              error: 'Portable execution authority changed before forwarding.',
            },
          });
        }
        return route.abort();
      });
    },
  );
  try {
    const artifacts = resolve('.surface/ssh-launch-precondition');
    await mkdir(artifacts, { recursive: true });
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const task = page.getByRole('textbox', { name: 'Task', exact: true });
    const delegate = page.getByRole('button', {
      name: 'Delegate',
      exact: true,
    });
    const station = page.getByRole('combobox', {
      name: 'Station',
      exact: true,
    });
    const notice = page.getByText('This destination could not be confirmed.');
    await task.fill('Review the intended checkout');
    await expectBrowser(delegate).toBeEnabled();
    await delegate.click();

    await expectBrowser(notice).toBeVisible();
    await expectBrowser(
      page.getByText(/Your draft is saved here/),
    ).toBeVisible();
    await expectBrowser(page.getByText(/accept this message/)).toHaveCount(0);
    await expectBrowser(task).toHaveValue('Review the intended checkout');
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      expectedSshProfileId: 'entry-reviewed',
      target: { environment: { kind: 'saved', id: 'environment-studio' } },
    });
    // A folder would need coding:exec, which a paired device may not hold.
    expect(launches[0]!.target).not.toHaveProperty('workspace');

    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['dark', 'light']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await notice.scrollIntoViewIfNeeded();
        await expectBrowser(notice).toBeInViewport();
        expect(
          await page
            .getByRole('dialog')
            .evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1),
        ).toBe(true);
        await captureSettledScreenshot(
          page,
          resolve(artifacts, `refused-${width}-${theme}.png`),
        );
      }
    }

    // Trying again rereads the entry, finds the replacement and stays here.
    await delegate.click();
    await expectBrowser(delegate).toBeDisabled();
    await expectBrowser(notice).toBeVisible();
    expect(launches).toHaveLength(1);

    await station.selectOption('current');
    await expectBrowser(notice).toHaveCount(0);
    await station.selectOption('environment-studio');
    await expectBrowser(task).toHaveValue('Review the intended checkout');
    await delegate.click();
    await expect
      .poll(() => page.evaluate('window.started'))
      .toEqual(['task:remote']);
    expect(launches.map((body) => body.expectedSshProfileId)).toEqual([
      'entry-reviewed',
      'entry-replacement',
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
