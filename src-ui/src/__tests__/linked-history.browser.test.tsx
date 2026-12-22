import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect as expectBrowser } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {ConversationHistory} from './src-ui/src/components/chat/ConversationHistory';
  _setApiBase('http://station.test');
  setClientCredentialResolver(() => ({origin:window.location.origin,requestAuthority:window.scope}));
  const root = createRoot(document.getElementById('root'));
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  window.cached = () => client.getQueryCache().getAll().some(q => q.queryKey[3]==='content' && !!q.state.data);
  window.mountHistory = (key) => {
    window.scope={apiBase:window.location.origin, authorityKey:key, isCurrent:()=>key===window.scope.authorityKey};
    root.render(<QueryClientProvider client={client}><ToastProvider>
      <div style={{height:560,display:'flex',maxWidth:700}}><div className="chat-dock__content-area">
        <ConversationHistory sessions={[]} activeSessionId={null}
          agents={[{slug:'station',name:'Station'}]} projects={[]}
          onTitleUpdate={()=>{}} onDelete={()=>{}} onSelect={()=>{}}
          onOpenConversation={()=>{}} onClose={()=>{}} />
      </div></div>
    </ToastProvider></QueryClientProvider>);
  };
  window.mountHistory('first');
`;

test('History offers a scoped read-only link and withdraws visible and cached chats on unlink or a Station switch', async () => {
  let linked = false;
  let supported = true;
  let reads = 0;
  const decisions: unknown[] = [];
  const identity = {
    deviceId: 'phone',
    account: 'me@github',
    environmentId: 'studio',
  };
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    {},
    async (page) => {
      await page.route('http://station.test/api/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === '/api/feature-previews')
          return route.fulfill({
            json: {
              success: true,
              data: [{ id: 'linked-conversation-history', enabled: true }],
            },
          });
        if (url.pathname === '/api/conversations')
          return route.fulfill({
            json: { success: true, data: { items: [], hasMore: false } },
          });
        if (url.pathname === '/api/auth/history-link') {
          if (!supported)
            return route.fulfill({
              status: 404,
              json: { error: 'Unsupported' },
            });
          if (req.method() === 'POST') {
            decisions.push(req.postDataJSON());
            linked = req.postDataJSON().action === 'link';
          }
          return route.fulfill({
            json: {
              state: linked ? 'linked' : 'available',
              stationName: 'Studio',
              deviceName: 'My phone',
              via: 'tailscale',
              decision: {
                ...identity,
                revision: linked ? 'active' : null,
                action: linked ? 'unlink' : 'link',
              },
            },
          });
        }
        if (
          url.pathname === '/api/auth/history-link/conversations' &&
          linked &&
          url.searchParams.get('revision') === 'active'
        ) {
          reads++;
          return route.fulfill({
            json: url.searchParams.has('conversation')
              ? url.searchParams.get('session') === '0'
                ? {
                    messages: [
                      {
                        role: 'user',
                        text: 'What was in the previous release?',
                      },
                    ],
                    next: 1,
                    truncated: false,
                  }
                : {
                    previous: 0,
                    messages: [
                      { role: 'user', text: 'What changed?' },
                      {
                        role: 'assistant',
                        text: 'Only the build configuration changed.',
                      },
                    ],
                    truncated: false,
                  }
              : {
                  conversations: [
                    {
                      id: 'chat',
                      title: 'Release notes',
                      updatedAt: '2026-12-12T12:00:00.000Z',
                    },
                  ],
                },
          });
        }
        return route.abort();
      });
    },
  );
  try {
    const artifacts = resolve('.surface/linked-history');
    await mkdir(artifacts, { recursive: true });
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('Linked history').click();
    const dialog = page.getByRole('dialog');
    await expectBrowser(dialog).toContainText('Studio');
    await expectBrowser(dialog).toContainText('My phone');
    await expectBrowser(dialog).toContainText(identity.account);
    expect(reads).toBe(0);
    const approve = button('Link history on this device');
    await button('Close linked history').focus();
    await page.keyboard.press('Tab');
    await expectBrowser(approve).toBeFocused();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        expect(
          await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await page.screenshot({
          path: resolve(artifacts, `approval-${width}-${theme}.png`),
        });
      }
    }
    await approve.press('Enter');
    await expectBrowser(button('Release notes')).toBeVisible();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        expect(
          await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await page.screenshot({
          path: resolve(artifacts, `history-${width}-${theme}.png`),
        });
      }
    }
    await button('Release notes').click();
    await expectBrowser(dialog).toContainText(
      'Only the build configuration changed.',
    );
    await expectBrowser(
      dialog.getByRole('heading', { name: 'Release notes' }),
    ).toBeVisible();
    await button('Earlier messages').click();
    await expectBrowser(dialog).toContainText(
      'What was in the previous release?',
    );
    await expectBrowser(dialog).not.toContainText(
      'Only the build configuration changed.',
    );
    await button('Later messages').click();
    await expectBrowser(dialog).toContainText(
      'Only the build configuration changed.',
    );
    await button('All linked chats').click();
    await expectBrowser(dialog).not.toContainText(
      'Only the build configuration changed.',
    );
    await button('Release notes').click();
    await expectBrowser(dialog).toContainText(
      'Only the build configuration changed.',
    );
    await expectBrowser(dialog.getByRole('textbox')).toHaveCount(0);
    expect(await page.evaluate('window.cached()')).toBe(true);
    await button('Unlink history').click();
    await expectBrowser(approve).toBeVisible();
    expect(decisions).toEqual([
      { ...identity, revision: null, action: 'link' },
      { ...identity, revision: 'active', action: 'unlink' },
    ]);
    await expect.poll(() => page.evaluate('window.cached()')).toBe(false);
    await approve.click();
    await button('Release notes').click();
    await expectBrowser(dialog).toContainText(
      'Only the build configuration changed.',
    );
    linked = false;
    await expectBrowser(approve).toBeVisible({ timeout: 10000 });
    await expect.poll(() => page.evaluate('window.cached()')).toBe(false);
    await approve.click();
    await button('Release notes').click();
    await expectBrowser(dialog).toContainText(
      'Only the build configuration changed.',
    );
    supported = false;
    await page.evaluate("window.mountHistory('second')");
    await expectBrowser(dialog).toHaveCount(0);
    await expectBrowser(button('Linked history')).toHaveCount(0);
    await expect.poll(() => page.evaluate('window.cached()')).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
