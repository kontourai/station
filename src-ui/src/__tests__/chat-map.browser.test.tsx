import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const remoteTitle =
  'Lab calibration for the high-resolution spectrometer with reference sample SPECTRUM_2026_12_28_NORTH_OBSERVATORY_CONTROL';
const fixture = `
import React, {useState,createRef} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {ConnectionsProvider} from '@kontourai/station-connect';
import {setClientCredentialResolver} from '@kontourai/station-sdk';
import {NavigationProvider} from '@/contexts/NavigationContext';
import {ToastProvider} from '@/contexts/ToastContext';
import {KeyboardShortcutsProvider} from '@/contexts/KeyboardShortcutsContext';
import {ChatWorkspacePreviewContext,DEFAULT_CHAT_WORKSPACE_PREVIEW} from '@/app-shell/chat-workspace-preview';
import {ChatsSplit} from '@/components/chat-dock/ChatsSplit';
import {MobileInboxPanel} from '@/components/chat-dock/MobileInboxPanel';
import {ChatDockMobileHeader} from '@/components/chat-dock/ChatDockMobileHeader';
import '@/components/chat/chat.css';
import '@/components/chat-dock/DockShell.css';
import '@/components/chat-dock/ChatDockInboxPanel.css';

setClientCredentialResolver(()=>({origin:location.origin, requestAuthority:window.scope}));
const now = Date.now();
const noop = ()=>{};
const trigger = createRef();
const phone = innerWidth < 600;
const names = ['Offline trail maps','Save map tiles','Set download limit','Tune alerts','Compare forecasts'];
const projects = ['Atlas','Beacon','Tide','Coast','Grove'];
const rows = Array.from({length:98},(_,i)=>{
  const id='chat-'+i;
  const project=projects[i<3 ? 0 : 1+(i-3)%4];
  return {id,chatSessionId:id,conversationId:id,orchestrationThreadId:id,kind:'chat',kindLabel:'Direct chat',
    title:names[i] ?? 'Check route '+i,projectSlug:project.toLowerCase(),projectLabel:project,
    agentSlug:'codex',agentLabel:'Codex',provider:'codex',modelLabel:'GPT',updatedAt:now-i*1000,
    lifecycleLabel:i===2?'Needs attention':i<12?'Running':'Ready'};
});
const sessions = rows.map(({id},i)=>({
  threadId:id,childWork:{
    asChild: i===1||i===2 ? {producer:'station-delegate',childId:id,reporterThreadId:id,parent:{taskId:'chat-0'}} : undefined,
    children: i===1 ? {observability:'reported',running:[{
      producer:'engine-subagent',reporterThreadId:id,childId:'resume',title:'Check partial tiles',
      parent:{taskId:'retry'},depth:2,status:'running'},{
      producer:'engine-subagent',reporterThreadId:id,childId:'retry',title:'Test interrupted saves',kindLabel:'general-purpose',
      transcript:{kind:'codex-thread',threadId:'retry'},status:'running'}]} : undefined
  },
}));
const lab = {environmentId:'lab',environmentName:'Lab Mac'};
const remote = {id:'remote:lab:chat-1',environmentId:'lab',environmentLabel:'Lab Mac',
  kind:'remote-session',kindLabel:'Remote session',title:${JSON.stringify(remoteTitle)},projectSlug:'lab',projectLabel:'Optics',
  agentLabel:'Claude Code',modelLabel:'Sonnet',updatedAt:now,lifecycleLabel:'Running'};
const hidden = {threadId:'not-in-list',childWork:{children:{observability:'reported',
  running:[{producer:'engine-subagent',reporterThreadId:'not-in-list',childId:'other',title:'Not shared',status:'running'}]}}};
function App(){
 const [tools,setTools] = useState(null);
 const [changed,setChanged] = useState(false);
 window.settle=()=>setChanged(true);
 const [state,setState]=useState('cold');
 window.setPeer=setState;
 const connected=state==='live';
 const mapSource = {sessions:[...sessions,hidden],openAgent:(...args)=>{window.opened=args;},
   inventory:{authority:'viewer',readAt:now-240000,error:state==='failed'?new Error('403'):null,data:{
     environments:connected ? [{...lab,sessions:[{threadId:'chat-1'}]}]:[],authenticationRequired:[],
     unavailable:connected?[]:[{...lab,offline:true}]}}};
 const local = changed ? rows.map((row,i)=>i===2 ? {...row,lifecycleLabel:'Completed'}:row).reverse() : rows;
 const items=connected ? [...local,remote]:local;
 const shared={workFacts:changed?new Map():new Map([['chat-2',{attention:'approval'}]]), mapSource, now,
   activeChatSessionId:null,openChatSessionIds:rows.map(r=>r.id),onFocusChat:noop,onCloseChat:noop,onOpenSession:noop,
   agents:[],onOpenConversation:()=>true, onNewChat:noop,status:{statusFilter:'All statuses',setStatusFilter:noop}};
 return <div className="app" style={{height:'100dvh'}}>
   <section className="chat-dock chat-dock--bottom is-maximized" style={{height:'100dvh',width:'100vw',display:'flex',flexDirection:'column'}}>
     {phone && <ChatDockMobileHeader inboxActive inboxToolsHostRef={setTools} hasConversation={false}
       showDrawerToggle={false} showConnection={false} sessionTitle="" agentIdentity={null}
       activeCount={0} unreadCount={0} inboxTriggerRef={trigger}
       onToggleInbox={noop} onToggleSidebar={noop} onDragPointerDown={noop} onDragClickCapture={noop}
       dockToggle={{state:'open',onExpand:noop,onCollapse:noop}} extentToggle={{maximized:true,onToggle:noop}} onNewChat={noop}
       overflow={{onOpenConversation:noop,onOpenChatSettings:noop,onOpenProject:null,openProjectName:null,
        onOpenProfile:noop,onOpenAppSettings:noop,onCollapseDock:noop,onExpandDock:noop,onRestoreDock:noop,isDockMaximized:true}}/>}
     <div className="chat-dock__workspace">
       {phone ? <MobileInboxPanel {...shared} open toolsHost={tools} tasks={items} triggerRef={trigger} onClose={noop}/> :
        <><ChatsSplit {...shared} items={items}/><div className="chat-dock__reader">Reader</div></>}
     </div>
   </section>
 </div>
}
createRoot(document.getElementById('root')).render(
 <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
  <ConnectionsProvider defaultUrl={location.origin}><KeyboardShortcutsProvider><NavigationProvider><ToastProvider>
   <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW,enabled:true}}><App/></ChatWorkspacePreviewContext.Provider>
  </ToastProvider></NavigationProvider></KeyboardShortcutsProvider></ConnectionsProvider>
 </QueryClientProvider>);
`;

test.each([320, 390, 1440])(
  'Chats map at %i px opens 100 nodes in under a second and keeps their places',
  async (width) => {
    const phone = width < 600;
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [fixtureRequestScope],
      {
        viewport: { width, height: phone ? 844 : 900 },
        isMobile: phone,
        hasTouch: phone,
        reducedMotion: 'reduce',
      },
    );
    try {
      const base = await page.addStyleTag({
        content:
          resolveCssImports(resolve('src-ui/src/index.css')) +
          resolveCssImports(
            resolve('src-ui/src/components/control-surfaces.css'),
          ),
      });
      await base.evaluate((style) => document.head.prepend(style));
      const choice = page.getByRole('radio', { name: 'Map', exact: true });
      await choice.waitFor({ state: 'attached', timeout: 5000 });
      expect(await page.locator('.chat-map').count()).toBe(0);
      const widthAvailable = await choice.evaluate(
        (el) => el.closest('label')!.getBoundingClientRect().right,
      );
      expect(widthAvailable).toBeLessThanOrEqual(width);
      if (!phone) {
        const bar = page.locator('.chat-list-bar');
        const search = bar.getByRole('searchbox', { name: 'Search chats' });
        const create = bar.getByRole('button', { name: 'New chat' });
        expect(await create.getAttribute('title')).toBe('New chat');
        expect((await create.boundingBox())!.width).toBeGreaterThanOrEqual(36);
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          expect(
            await search.evaluate((field) => {
              if (!(field instanceof HTMLInputElement))
                throw new Error('Missing search field');
              const context = document
                .createElement('canvas')
                .getContext('2d')!;
              context.font = getComputedStyle(field).font;
              return (
                context.measureText(field.placeholder).width <=
                field.clientWidth
              );
            }),
          ).toBe(true);
          const out = process.env.STATION_AGENTS_PICTURES;
          if (out) {
            mkdirSync(out, { recursive: true });
            await captureSettledScreenshot(
              page,
              resolve(out, `list-340-${theme}.png`),
            );
          }
        }
      }
      const elapsed = await choice.evaluate(async (el) => {
        const start = performance.now();
        if (!(el instanceof HTMLInputElement))
          throw new Error('Expected the Map radio input');
        el.click();
        while (
          !document.querySelector('.chat-map__agent') &&
          performance.now() - start < 3000
        )
          await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return performance.now() - start;
      });
      expect(elapsed).toBeLessThan(1000);
      const child = page.getByRole('button', {
        name: /Test interrupted saves/,
      });
      await child.waitFor({ timeout: 3000 });
      const rows = page.locator('.chat-map__node');
      expect(await rows.count()).toBeLessThan(100);
      expect(await rows.locator('.chat-row, .chat-row__right').count()).toBe(0);
      const positions = () =>
        rows.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { x, y } = node.getBoundingClientRect();
            return [node.querySelector('strong')?.textContent, x, y];
          }),
        );
      const before = await positions();
      const parent = page
        .getByRole('button', { name: /Save map tiles/ })
        .first();
      expect((await child.boundingBox())!.x).toBeGreaterThan(
        (await parent.boundingBox())!.x,
      );
      const grandchild = page.getByRole('button', {
        name: /Check partial tiles/,
      });
      expect((await grandchild.boundingBox())!.x).toBeGreaterThan(
        (await child.boundingBox())!.x,
      );
      const approval = page.locator('.chat-map__node[data-state="waiting"]');
      expect(await approval.textContent()).toContain('Set download limit');
      expect(await page.getByText('Lab Mac', { exact: true }).count()).toBe(1);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        expect(
          await page
            .locator('.chat-map')
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        const role = child.getByText('general-purpose', { exact: true });
        expect(await role.count()).toBe(1);
        expect(
          await role.evaluate(
            (el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth,
          ),
        ).toBe(true);
        const out = process.env.STATION_AGENTS_PICTURES;
        if (out) {
          mkdirSync(out, { recursive: true });
          await captureSettledScreenshot(
            page,
            resolve(out, `map-${width}-${theme}.png`),
          );
        }
      }
      await page.evaluate(() => Reflect.get(window, 'settle')());
      await approval.waitFor({ state: 'detached', timeout: 3000 });
      expect(await positions()).toEqual(before);
      expect(await page.getByText('Not shared').count()).toBe(0);
      const peer = (state: string) =>
        page.evaluate((value) => Reflect.get(window, 'setPeer')(value), state);
      await peer('live');
      const project = page.getByRole('button', { name: /Optics/ });
      await project.waitFor({ timeout: 3000 });
      if ((await project.getAttribute('aria-expanded')) === 'false')
        await project.click();
      const live = page
        .getByRole('button', { name: /Lab calibration/ })
        .first();
      await live.waitFor({ timeout: 3000 });
      expect(await child.count()).toBe(1);
      await peer('offline');
      const stale = page.locator('.chat-map__offline');
      const title = stale.getByText(remoteTitle, { exact: true });
      await title.waitFor({ timeout: 3000 });
      expect(await stale.textContent()).toContain('Offline · last seen');
      expect(await stale.getByRole('button').count()).toBe(0);
      await stale.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        const out = process.env.STATION_AGENTS_PICTURES;
        if (out)
          await captureSettledScreenshot(
            page,
            resolve(out, `offline-${width}-${theme}.png`),
          );
        // Leave room for the outside marker even when a long title wraps.
        expect
          .soft(
            await title.evaluate((el) => {
              const inset =
                el.getBoundingClientRect().left -
                el.closest('ul')!.getBoundingClientRect().left;
              return inset >= Number.parseFloat(getComputedStyle(el).fontSize);
            }),
          )
          .toBe(true);
        expect(
          await stale.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      }
      await peer('failed');
      await stale.waitFor({ state: 'detached', timeout: 3000 });
      expect(await page.getByText(remoteTitle).count()).toBe(0);
      if (phone) await child.tap();
      else {
        await child.press('Enter');
        const detail = page.getByRole('complementary', {
          name: 'Test interrupted saves',
        });
        await detail.press('Escape');
        await detail.waitFor({ state: 'detached', timeout: 3000 });
        expect(
          await child.evaluate((el) => document.activeElement === el),
        ).toBe(true);
        await child.press('Enter');
        await detail
          .getByRole('button', { name: 'Open transcript' })
          .press('Enter');
      }
      expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual([
        'chat-1',
        'retry',
        'Test interrupted saves',
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60000,
);
