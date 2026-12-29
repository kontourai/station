import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

// Use the real docked pane and phone sheet. Only the authorized session read
// and the shell destination are fixtures. Every mouse, touch and key press
// below goes to a real control.
const fixture = `
import { ConnectionsProvider } from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { ModelNameContext } from '@/contexts/ModelNameContext';
import { activeChatsStore } from '@/contexts/active-chats-store';
import { ChatAgentsSheet } from '@/components/status/ChatAgentsSheet';
import { AgentsWorkspacePane } from '@/workspace-panes/AgentsWorkspacePane';
import { DialogHistoryHostBoundary } from '@/components/DialogHistoryHost';
import '@/components/chat-dock/DockShell.css';
import '@/components/chat/chat.css';
const client = new QueryClient({defaultOptions:{queries:{enabled:false,retry:false}}});
const title='Offline trail maps';
const rootId='atlas';
const startedAt=new Date(Date.now()-92000).toISOString();
const titles=['Set download limit','Save map tiles','Test interrupted saves','Check tile retries','Add elevation profiles','Verify contour intervals','Audit offline search','Sync saved routes','Test airplane mode','Design trail markers','Measure battery use','Fix map rotation','Check route imports'];
const delegates=[0,1,4,7,9,11];
const parent=index=>index===2?'worker-1':index===5?'worker-4':rootId;
const native=(index, name)=>({
  childId:'worker-'+index, title:name, status:'running', producer:'engine-subagent',
  reporterThreadId:parent(index), startedAt, controls:{stop:'provider-task-stop'},
  ...(index===2 ? {
    kindLabel:'general-purpose', model:{id:'claude-sonnet-5-5',source:'subagent-reply'},
    transcript:{kind:'claude-subagent',sessionId:'atlas-tiles',agentId:'worker-2'}
  } : {transcript:{kind:'codex-thread', threadId:'child-'+index}}),
});
const children=threadId=>({
  observability:'reported',observedAt:startedAt,
  running:titles.flatMap((name,index)=>!delegates.includes(index)&&parent(index)===threadId?[native(index,name)]:[]),
  settled:threadId===rootId ? [1,2,3,4,5].map(i=>({
    ...native(20+i,i===1 ? undefined : 'Storage check '+i),
    endedAt:new Date(Date.now()-i*1000).toISOString(),
    ...(i===1 ? {status:'failed',kindLabel:'general-purpose',result:{summary:'No space left for tiles.',source:'tool-return'}} :
      {status:'completed',result:{summary:'Saved the requested tiles.',source:'tool-return'}}),
  })):[],
});
window.sessions=[{threadId:rootId,provider:'codex',displayTitle:title,childWork:{children:children(rootId)}},
  ...delegates.map(index=>{
    const id='worker-'+index;
    return {threadId:id,displayTitle:titles[index],provider:index===1?'claude':'codex',controlMode:'station-owned',
      lifecycleState:index===0?'review_pending':'running',pendingReview:index===0,hasActiveTurn:true,status:'running',answerability:{answerable:true},
      childWork:{asChild:{producer:'station-delegate',childId:id,reporterThreadId:id,
        title:titles[index],status:'running',parent:{taskId:rootId},startedAt,controls:{stop:'delegate-interrupt'}},children:children(id)}};
  }),
];
activeChatsStore.initChat(rootId,{agentSlug:'codex',agentName:'Codex',title,conversationId:rootId});
activeChatsStore.updateChat(rootId,{currentSessionId:rootId,orchestrationProvider:'codex'});
localStorage.setItem('station.agents-pane.scope','all');
function Shell(){
 const [open,setOpen]=useState(false);
 const phone=window.innerWidth<600;
 return <div style={{display:'flex',height:'100dvh',background:'var(--k-bg)'}}>
   <main style={{flex:1,padding:16}}><strong>{title}</strong> <button type="button" onClick={()=>setOpen(true)}>Agents</button></main>
   {open && (phone ? <ChatAgentsSheet chatId={rootId} onClose={()=>setOpen(false)}/> :
     <section aria-label="Agents" style={{width:476,display:'flex',minHeight:0}}><AgentsWorkspacePane chatId={rootId}/></section>)}
 </div>
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
 <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><ToastProvider>
  <DialogHistoryHostBoundary><ModelNameContext.Provider value={id=>id==='claude-sonnet-5-5'?'Claude Sonnet 5.5':id}><Shell/></ModelNameContext.Provider></DialogHistoryHostBoundary>
 </ToastProvider></NavigationProvider></ConnectionsProvider>
</QueryClientProvider>);
`;

test.each([320, 390, 1440])(
  'Agents fits at %i px with the full family and operable controls',
  async (width) => {
    const mobile = width < 600;
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [
        fixtureRequestScope,
        {
          name: 'agents-fixture',
          setup(build) {
            build.onResolve(
              { filter: /^(?:@kontourai\/station-sdk|.*\/useShowSurface)$/ },
              (args) => {
                if (args.pluginData?.real) return;
                return {
                  path: args.path,
                  namespace: 'agent-reads',
                  pluginData: { resolveDir: args.resolveDir },
                };
              },
            );
            build.onLoad(
              { filter: /.*/, namespace: 'agent-reads' },
              async (args) => {
                const resolved = await build.resolve(args.path, {
                  resolveDir: args.pluginData.resolveDir,
                  kind: 'import-statement',
                  pluginData: { real: true },
                });
                return {
                  resolveDir: resolve('.'),
                  contents:
                    'export * from ' +
                    JSON.stringify(resolved.path) +
                    ';' +
                    (args.path.endsWith('useShowSurface')
                      ? 'export const useShowSurface=()=> (id,intent)=>{window.opened={id,intent}};'
                      : 'export const useOrchestrationSessionsQuery=()=>({isSuccess:true,data:window.sessions});'),
                };
              },
            );
          },
        },
      ],
      {
        viewport: { width, height: mobile ? 844 : 900 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: 'reduce',
      },
    );
    try {
      const base = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await base.evaluate((style) => document.head.prepend(style));
      const open = page.getByRole('button', { name: 'Agents', exact: true });
      if (mobile) await open.tap();
      else await open.press('Enter');
      const panel = page.getByRole(mobile ? 'dialog' : 'region', {
        name: 'Agents',
        exact: true,
      });
      const retry = panel.getByRole('button', {
        name: /Open Check tile retries/i,
      });
      await retry.waitFor({ timeout: 5000 });
      expect(await panel.getByRole('tab').count()).toBe(0);
      expect(
        await panel
          .getByRole('button', { name: /Stop Check tile retries/ })
          .count(),
      ).toBe(0);
      const last = panel.getByText('Check route imports', { exact: true });
      expect((await last.boundingBox())!.y).toBeLessThan(mobile ? 820 : 870);
      const target = panel.getByText('Set download limit', { exact: true });
      const nested = panel.getByText('Test interrupted saves', { exact: true });
      expect((await nested.boundingBox())!.x).toBeGreaterThan(
        (await target.boundingBox())!.x,
      );
      if (mobile)
        expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      for (const theme of ['dark', 'light']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        expect(
          await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        const named = panel.getByRole('button', {
          name: /Open Test interrupted saves/,
        });
        expect(await named.textContent()).toMatch(
          /general-purpose.*Claude Sonnet 5\.5/,
        );
        const label = named.getByText('general-purpose', { exact: true });
        expect(
          await label.evaluate(
            (el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth,
          ),
        ).toBe(true);
        expect(
          await panel
            .getByRole('button', { name: 'Stop Test interrupted saves' })
            .isVisible(),
        ).toBe(true);
        for (const [name, expected] of [
          [/Open Set download limit/, '· Codex'],
          [/Open Save map tiles/, '· Claude Code'],
        ] as const) {
          const row = panel.getByRole('button', { name });
          const engine = row.locator('.agent-line__engine');
          expect((await engine.textContent())?.trim()).toBe(expected);
          expect(await engine.isVisible()).toBe(true);
          if (width >= 390)
            expect(
              await engine.evaluate((el) => el.scrollWidth <= el.clientWidth),
            ).toBe(true);
          expect(await row.locator('.agent-line__elapsed').isVisible()).toBe(
            true,
          );
        }
        if (mobile) {
          // The approval row must still leave room for its own Stop button.
          await panel
            .getByRole('button', { name: /Open Set download limit/ })
            .tap({ trial: true });
          const stop = panel.getByRole('button', {
            name: 'Stop Set download limit',
            exact: true,
          });
          await stop.tap({ trial: true });
          const bounds = await stop.boundingBox();
          expect(bounds!.width).toBeGreaterThanOrEqual(44);
          expect(bounds!.height).toBeGreaterThanOrEqual(44);
        }
        const failed = panel.getByRole('button', {
          name: /Open general-purpose/,
        });
        const result = await failed.textContent();
        expect(result?.match(/general-purpose/g)).toHaveLength(1);
        expect(result).toContain('Failed');
        const out = process.env.STATION_AGENTS_PICTURES;
        if (out) {
          mkdirSync(out, { recursive: true });
          await captureSettledScreenshot(
            page,
            resolve(out, `panel-${width}-${theme}.png`),
          );
          await panel
            .getByText('Storage check 3', { exact: true })
            .scrollIntoViewIfNeeded();
          await captureSettledScreenshot(
            page,
            resolve(out, `results-${width}-${theme}.png`),
          );
          await target.scrollIntoViewIfNeeded();
        }
      }
      const more = panel.getByRole('button', { name: /2 older results/i });
      expect(
        await panel.getByText('Storage check 5', { exact: true }).count(),
      ).toBe(0);
      if (mobile) await more.tap();
      else await more.press('Enter');
      await panel.getByText('Storage check 5', { exact: true }).waitFor();
      if (mobile) await retry.tap();
      else await retry.press('Enter');
      expect(
        await page.evaluate(() => Reflect.get(window, 'opened')),
      ).toMatchObject({
        id: 'chat',
        intent: { session: 'atlas', childId: 'worker-3' },
      });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
