import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { expect as expectBrowser } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import React, {useEffect, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {useConnections} from '@kontourai/station-connect';
  import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
  import {StationConnectionsProvider} from './src-ui/src/connections/StationConnectionsContext';
  import {ToastProvider} from './src-ui/src/contexts/ToastContext';
  import {NavigationProvider, navigationStore} from './src-ui/src/contexts/NavigationContext';
  import {activeChatsStore} from './src-ui/src/contexts/active-chats-store';
  import {useChatListSources} from './src-ui/src/components/chat-dock/useChatListSources';
  import {useChatDockActiveChatSync} from './src-ui/src/components/chat-dock/useChatDockActiveChatSync';
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  window.cached = (title) => client.getQueryCache().getAll().some(q =>
    q.queryKey[0] === 'conversation-inventory' && JSON.stringify(q.state.data)?.includes(title));
  // Explicitly distinct profiles keep their own credential references. The usual
  // browser pairing flow merges alternative addresses for one environment.
  window.host = 'host';
  window.targets = ['Studio','Guest'];
  localStorage.setItem('station-connect-connections-active',window.host);
  localStorage.setItem('station-connect-connections', JSON.stringify([
    {id:window.host,name:'Laptop',url:location.origin,environmentId:'host'},
    ...window.targets.map(id=>({id,name:id,url:'https://studio.test',environmentId:'studio',
      credentialRef:{credentialVersion:1,kind:'connection',id}}))
  ]));
  function Sources(){
    const sources = useChatListSources({open:true, onOpenSession:()=>{}});
    return <>{sources.actions.map(a=><button key={a.key} type="button" onClick={a.onSelect}>{a.label}</button>)}{sources.dialog}</>;
  }
  function History(){
    const api = useConnections();
    window.api = api;
    const [project, changeProject] = useState(true);
    const [mounted, showHistory] = useState(false);
    window.changeProject = changeProject;
    useEffect(() => {
      for (const id of [window.host,...window.targets]) api.setCredential(id,id);

      window.draft = () => activeChatsStore.getSnapshot().draft?.input;
      window.makeDraft = () => activeChatsStore.initChat('draft',{agentSlug:'assistant',agentName:'Assistant',input:'Half written'});
      window.finishFirstSend = () => activeChatsStore.updateChat('draft',{conversationId:'local-chat'});
      window.hidden = (value) => {
        Object.defineProperty(document,'hidden',{configurable:true,value});
        document.dispatchEvent(new Event('visibilitychange'));
      };
      window.rememberProject = async () => {
        await api.setActiveConnection('Studio');
        navigationStore.navigate('/projects/previous',{surface:'chat',session:'old'});
        await api.setActiveConnection(window.host);
      };
      window.block = () => navigationStore.registerNavigationGuard(Symbol(), (yes,no) => {
        window.pending = {yes, no};
      });
      showHistory(true);
    }, []);
    const location = React.useSyncExternalStore(navigationStore.subscribe, navigationStore.getSnapshot);
    useChatDockActiveChatSync({
      activeChat: location.activeChat, agentCatalogKey:'assistant', agentsLoaded:true,
      sessions:[], apiBase:api.apiBase,
      setActiveSessionId:()=>{}, updateParams:(p)=>navigationStore.updateParams(p),
      showSurface:()=>{}, openConversation:(id,slug)=>{window.opened=[api.activeConnection.name,id,slug]; return true;}
    });
    if(!mounted) return null;
    return <div style={{height:560,display:'flex',maxWidth:700}}><div className="chat-dock__content-area">
      {project ? 'Demo' : <Sources />}
    </div></div>;
  }
  createRoot(document.getElementById('root')).render(<ApiBaseProvider>
    <QueryClientProvider client={client}><NavigationProvider><ToastProvider>
      <StationConnectionsProvider><History /></StationConnectionsProvider>
    </ToastProvider></NavigationProvider></QueryClientProvider>
  </ApiBaseProvider>);
`;

test('Global History browses only the chosen sign-in and guards the switch before opening its chat', async () => {
  let principal = 'original';
  let granted = true;
  const reads: string[] = [];
  const opens: string[] = [];
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    {},
    async (page) => {
      await page.route('**/api/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const headers = {
          'access-control-allow-origin': 'http://station.test',
          'access-control-allow-credentials': 'true',
          'access-control-allow-headers':
            req.headers()['access-control-request-headers'] ?? '*',
        };
        if (req.method() === 'OPTIONS')
          return route.fulfill({ headers, status: 204 });
        const profile = req.headers().authorization?.slice(7);
        const ok = (data: unknown) =>
          route.fulfill({ headers, json: { success: true, data } });
        if (url.pathname === '/api/feature-previews')
          return ok([{ id: 'station-fleet-dashboard', enabled: true }]);
        if (
          url.host === 'station.test' &&
          url.pathname === '/api/conversations'
        )
          return ok({ items: [], hasMore: false });
        if (url.pathname === '/api/auth/authority')
          return route.fulfill({
            headers,
            json: {
              schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
              environmentId: 'studio',
              principal: {
                kind: 'human',
                id: humanPrincipal('test', principal, principal).id,
              },
              grant: {
                kind: 'device',
                deviceId: profile,
                grantedScopes: granted ? ['orchestration:read'] : [],
              },
            },
          });
        if (url.pathname === '/api/conversations') {
          reads.push(`${url.host} ${profile}`);
          if (principal === 'empty')
            return ok({
              items: [],
              hasMore: false,
              fileHistoryAvailable: false,
            });
          const chat = {
            id: 'shared-id',
            source: 'runtime',
            agentSlug: 'assistant',
            title:
              profile === 'Studio'
                ? principal === 'after-resume'
                  ? 'New account chat'
                  : 'Release notes'
                : 'Guest checklist',
            updatedAt: '2026-12-12T09:00:00.000Z',
            environmentId: 'studio',
          };
          if (url.searchParams.get('cursor') === 'older')
            return ok({
              items: [{ ...chat, id: 'older-chat', title: 'Earlier review' }],
              hasMore: false,
              fileHistoryAvailable: true,
            });
          const more =
            url.searchParams.get('source') === 'runtime' &&
            principal === 'original' &&
            profile === 'Studio';
          return ok({
            items: [
              chat,
              {
                ...chat,
                id: 'other',
                title: 'Another host',
                environmentId: 'other',
              },
              { ...chat, id: 'store', title: 'File history', source: 'store' },
            ],
            hasMore: more,
            nextCursor: more ? 'older' : undefined,
            fileHistoryAvailable: true,
          });
        }
        if (url.pathname === '/api/conversations/shared-id') {
          opens.push(`${url.host} ${profile}`);
          return ok({ id: 'shared-id', agentSlug: 'assistant' });
        }
        return route.abort();
      });
    },
  );
  try {
    const artifacts = resolve('.surface/station-history');
    await mkdir(artifacts, { recursive: true });
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const select = page.getByRole('combobox', { name: 'Station' });
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    // The chosen Station's chats open over the choice.
    const dialog = page.getByRole('dialog').last();
    // Only the choice is left when the chosen Station's chats close.
    const onlyTheChoice = async () => {
      await expectBrowser(page.getByRole('dialog')).toHaveCount(1);
      await expectBrowser(select).toBeVisible();
    };
    const choose = async (index: number) =>
      select.selectOption(
        await page.evaluate<string>(`window.targets[${index}]`),
      );
    const cached = (title: string) =>
      page.evaluate<boolean>(`window.cached('${title}')`);
    await expectBrowser(page.getByText('Demo', { exact: true })).toBeVisible();
    await expectBrowser(select).toHaveCount(0);
    await page.evaluate('window.rememberProject()');
    await page.evaluate('window.makeDraft()');
    await page.evaluate('window.changeProject(false)');
    await button('Chats on another Station…').click();
    await expectBrowser(select).toBeVisible();
    expect(reads).toEqual([]);
    await choose(0);
    await expectBrowser(button('Release notes')).toBeVisible();
    await expectBrowser(dialog).not.toContainText('Another host');
    await expectBrowser(dialog).not.toContainText('File history');
    expect(reads).toEqual(['studio.test Studio']);
    await button('Close Station history').focus();
    await page.keyboard.press('Tab');
    await expectBrowser(button('Release notes')).toBeFocused();
    await button('Older chats').click();
    await expectBrowser(button('Earlier review')).toBeVisible();
    await expectBrowser(button('Release notes')).toBeVisible();
    await expectBrowser(button('Older chats')).toHaveCount(0);
    expect(reads).toEqual(['studio.test Studio', 'studio.test Studio']);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        expect(
          await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await page.screenshot({
          path: resolve(artifacts, `station-${width}-${theme}.png`),
        });
      }
    }
    expect(await cached('Release notes')).toBe(true);
    await page.evaluate('window.hidden(true)');
    await expectBrowser(dialog).not.toContainText('Release notes');
    await expect.poll(() => cached('Release notes')).toBe(false);
    await expect.poll(() => cached('Earlier review')).toBe(false);
    principal = 'after-resume';
    await page.evaluate('window.hidden(false)');
    await expectBrowser(button('New account chat')).toBeVisible();
    await expectBrowser(dialog).not.toContainText('Release notes');
    principal = 'original';
    await page.keyboard.press('Escape');
    await onlyTheChoice();
    await expect.poll(() => cached('New account chat')).toBe(false);
    principal = 'empty';
    await choose(0);
    await expectBrowser(dialog).toContainText(
      'You have no recent chats on Studio',
    );
    await expectBrowser(dialog).not.toContainText('New account chat');
    await page.keyboard.press('Escape');
    await onlyTheChoice();
    principal = 'original';
    await choose(0);
    await expectBrowser(button('Release notes')).toBeVisible();
    await page.evaluate(
      'window.api.markCredentialRequired(window.host, window.host)',
    );
    await expectBrowser(dialog).toHaveCount(0);
    await expect.poll(() => cached('Release notes')).toBe(false);
    await page.evaluate("window.api.setCredential(window.host, 'host')");
    // The question went with that sign-in; it is asked again.
    await button('Chats on another Station…').click();
    await choose(1);
    await expectBrowser(button('Guest checklist')).toBeVisible();
    await expectBrowser(dialog).not.toContainText('Release notes');
    expect(reads.at(-1)).toBe('studio.test Guest');
    await page.evaluate('window.api.removeCredential(window.targets[1])');
    await onlyTheChoice();
    await expect.poll(() => cached('Guest checklist')).toBe(false);
    granted = false;
    const before = reads.length;
    await choose(0);
    await expectBrowser(dialog).toContainText("Couldn't verify history access");
    expect(reads).toHaveLength(before);
    granted = true;
    await button('Retry').click();
    await expectBrowser(button('Release notes')).toBeVisible();
    await button('Release notes').click();
    await expectBrowser(dialog).toContainText('Finish your unsent draft');
    expect(await page.evaluate('window.draft()')).toBe('Half written');
    await page.evaluate('window.finishFirstSend()');
    await page.evaluate('window.removeGuard = window.block()');
    await button('Release notes').click();
    expect(await page.evaluate('window.api.activeConnection.name')).toBe(
      'Laptop',
    );
    await page.evaluate('window.pending.no()');
    await expectBrowser(button('Release notes')).toBeVisible();
    expect(await page.evaluate('window.draft()')).toBe('Half written');
    await button('Release notes').click();
    principal = 'changed';
    await page.evaluate('window.pending.yes()');
    await expectBrowser(dialog).toContainText("Couldn't verify history access");
    expect(await page.evaluate('window.api.activeConnection.name')).toBe(
      'Laptop',
    );
    expect(opens).toEqual([]);
    await page.evaluate('window.removeGuard()');
    await button('Retry').click();
    await button('Release notes').click();
    await expect
      .poll(() => page.evaluate('window.opened'))
      .toEqual(['Studio', 'shared-id', 'assistant']);
    expect(opens).toEqual(['studio.test Studio']);
    expect(new URL(page.url()).pathname).toBe('/');
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
      chat: 'shared-id',
      dock: 'open',
    });
    await page.evaluate('window.api.setActiveConnection(window.host)');
    expect(await page.evaluate('window.draft()')).toBe('Half written');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
