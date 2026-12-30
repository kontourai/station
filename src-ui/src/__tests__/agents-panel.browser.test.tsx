import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

// Use the real docked pane and phone sheet. Only the authorized session read
// and the shell destination are fixtures. Every mouse, touch and key press
// below goes to a real control.
const fixture = (workspace: boolean) => `
import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from '@/app-shell/chat-workspace-preview';
import { peerRecordSummary } from '@/__tests__/fixtures/peer-delegation-record';
import { projectDelegateChildWork } from '@kontourai/station-contracts/child-work';
import { ConnectionsProvider } from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { ModelNameContext } from '@/contexts/ModelNameContext';
import { activeChatsStore } from '@/contexts/active-chats-store';
import { openChatsStore } from '@/contexts/open-chats-store';
import { ChatAgentsSheet } from '@/components/status/ChatAgentsSheet';
import { AgentsWorkspacePane } from '@/workspace-panes/AgentsWorkspacePane';
import { DialogHistoryHostBoundary } from '@/components/DialogHistoryHost';
import '@/components/chat-dock/DockShell.css';
import '@/components/chat/chat.css';
const client = new QueryClient({defaultOptions:{queries:{enabled:false,retry:false}}});
const title='Offline trail maps';
const rootId='atlas';
window.focusedChats=[];
openChatsStore.registerNavigation({focus:target=>window.focusedChats.push(target)});
const startedAt=new Date(Date.now()-92000).toISOString();
const start=index=>new Date(Date.parse(startedAt)-index*73000).toISOString();
const titles=['Set download limit','Save map tiles','Test interrupted saves','Check tile retries','Add elevation profiles','Verify contour intervals','Audit offline search','Sync saved routes','Test airplane mode','Design trail markers','Measure battery use','Fix map rotation','Check route imports'];
const delegates=[0,1,4,7,9,11];
const parent=index=>index===2?'worker-1':index===5?'worker-4':rootId;
const native=(index, name)=>({
  childId:'worker-'+index, title:name, status:'running', producer:'engine-subagent',
  reporterThreadId:parent(index), startedAt:start(index), ...(index===6 ? {} : {controls:{stop:'provider-task-stop'}}),
  ...(index===2 ? {
    kindLabel:'general-purpose', model:{id:'claude-sonnet-5-5',source:'subagent-reply'},
    transcript:{kind:'claude-subagent',sessionId:'atlas-tiles',agentId:'worker-2'}
  } : {transcript:{kind:'codex-thread', threadId:'child-'+index}}),
});
const children=threadId=>({
  observability:'reported',observedAt:startedAt,
  running:titles.flatMap((name,index)=>!delegates.includes(index)&&parent(index)===threadId?[native(index,name)]:[]),
  settled:threadId===rootId ? [5,3,4,2,1].map(i=>({
    ...native(20+i,i===1 ? undefined : 'Storage check '+i),
    endedAt:new Date(Date.now()-(i-1)*180000-1000).toISOString(),
    ...(i===2 ? {model:{id:'Custom model with a long name for offline map analysis',source:'child-thread'}} : {}),
    ...(i===1 ? {status:'failed',kindLabel:'general-purpose',result:{summary:'No space left for tiles.',source:'tool-return'}} :
      {status:'completed',result:{summary:'Saved the requested tiles.',source:'tool-return'}}),
  })):[],
});
window.sessions=[{threadId:rootId,provider:'codex',model:'parent-only',displayTitle:title,childWork:{children:children(rootId)}},
  ...delegates.map(index=>{
    const id='worker-'+index;
    return {threadId:id,displayTitle:titles[index],provider:index===1?'claude':'codex',
      ...(index===0 ? {model:'gpt-5.4',effectiveModel:'gpt-5.4',reportedModel:'gemini-3-pro'} :
        index===1 ? {reportedModel:' ',model:'gpt-5.4'} : {}),controlMode:'station-owned',
      lifecycleState:index===0?'review_pending':'running',pendingReview:index===0,hasActiveTurn:true,status:'running',answerability:{answerable:true},
      childWork:{asChild:{producer:'station-delegate',childId:id,reporterThreadId:id,
        title:titles[index],status:'running',parent:{taskId:rootId},startedAt:start(index),controls:{stop:'delegate-interrupt'}},children:children(id)}};
  }),
];
activeChatsStore.initChat(rootId,{agentSlug:'codex',agentName:'Codex',title,conversationId:rootId});
activeChatsStore.updateChat(rootId,{currentSessionId:rootId,orchestrationProvider:'codex'});
localStorage.setItem('station.agents-pane.scope','all');
function Shell(){
 const [open,setOpen]=useState(false);
 const [remote,setRemote]=useState(false);
 window.showRemote=()=>{
   const receipt=(index,name,title,finished=false)=>{
     const sample=peerRecordSummary();
     const session={...sample,threadId:'peer-delegation:'+index,model:'synthetic-model',
       hasActiveTurn:!finished,lifecycleState:finished?'completed':'running',createdAt:startedAt,
       delegation:{...sample.delegation,taskId:'task:'+index,parentTaskId:rootId,environmentName:name,title}};
     const facts=finished ? {endedAt:new Date(Date.parse(startedAt)+18000).toISOString()} : {};
     return {...session,childWork:{asChild:projectDelegateChildWork(session,facts)}};
   };
   const [root,local,ssh,other]=window.sessions;
   window.sessions=[
     {...root,delegation:{environmentKind:'ssh',environmentName:'Root only'},childWork:undefined},
     {...local,delegation:{environmentKind:'current',environmentName:'Do not show'}},
     receipt(1,'Studio Mac','Review trail conditions'),
     {...ssh,delegation:{environmentKind:'ssh',environmentName:'  Build server  '}},
     receipt(2,'https://station.invalid/api','Check storage',true),
     {...other,delegation:{environmentKind:'ssh',environmentName:'  '},childWork:{asChild:other.childWork.asChild}},
   ];
   setRemote(true);
   setOpen(true);
 };
 const [inspect,setInspect]=useState(false);
 window.showInspector=()=>setInspect(true);
 if(inspect)return <div style={{maxWidth:476}}><AgentsWorkspacePane runningFor={rootId}/></div>;
 const phone=window.innerWidth<600;
 return <div key={remote?"remote":"local"} style={{display:'flex',height:'100dvh',background:'var(--k-bg)'}}>
   <main style={{flex:1,padding:16}}><strong>{title}</strong> <button type="button" onClick={()=>setOpen(true)}>Agents</button></main>
   {open && (phone ? <ChatAgentsSheet chatId={rootId} onClose={()=>setOpen(false)}/> :
     <section aria-label="Agents" style={{width:476,display:'flex',minHeight:0}}><AgentsWorkspacePane chatId={rootId}/></section>)}
 </div>
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
 <ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><ToastProvider>
  <ChatWorkspacePreviewContext.Provider value={{...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled:${workspace}}}>
  <DialogHistoryHostBoundary><ModelNameContext.Provider value={id=>id==='claude-sonnet-5-5'?'Claude Sonnet 5.5':id==='gemini-3-pro'?'Gemini 3 Pro':id==='gpt-5.4'?'GPT 5.4':id}><Shell/></ModelNameContext.Provider></DialogHistoryHostBoundary>
  </ChatWorkspacePreviewContext.Provider>
 </ToastProvider></NavigationProvider></ConnectionsProvider>
</QueryClientProvider>);
`;

test.each(
  [320, 390, 1440].flatMap((width) =>
    [false, true].map((workspace) => ({ width, workspace })),
  ),
)(
  'Agents fits at $width px with Chat workspace $workspace and operable controls',
  async ({ width, workspace }) => {
    const prefix = workspace ? 'workspace-' : '';
    const mobile = width < 600;
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture(workspace),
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
                      : 'export const useOrchestrationSessionsQuery=()=>({isSuccess:true,data:window.sessions});export const useAgentsQuery=()=>({data:[{slug:"codex",name:"Local namesake",engineId:"codex"}]});'),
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
      serveStationFonts,
    );
    try {
      // The brand sheet uses a local mask for Gemini. The fixture blocks all
      // requests except its bundle unless we serve that bundled asset here.
      await page.route('**/provider-icons/gemini.svg', (route) =>
        route.fulfill({
          path: resolve('src-ui/public/provider-icons/gemini.svg'),
          contentType: 'image/svg+xml',
        }),
      );
      const base = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await base.evaluate((style) => document.head.prepend(style));
      for (const family of ['DM Sans', 'Hanken Grotesk']) {
        expect(
          await page.evaluate(async (name) => {
            const faces = await document.fonts.load(
              `600 16px "${name}"`,
              'Agents',
            );
            return (
              faces.length > 0 &&
              faces.every(
                (face) =>
                  face.status === 'loaded' &&
                  face.family.replaceAll('"', '') === name,
              )
            );
          }, family),
          family,
        ).toBe(true);
      }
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
      const active = panel.getByRole('button', {
        name: /Active · 13.*1 needs you/,
      });
      const finished = panel.getByRole('button', {
        name: /Finished · 5.*1 failed/,
      });
      await active.waitFor();
      expect(await finished.count()).toBe(1);
      const resultTitles = panel
        .getByRole('list', { name: 'Finished agents in this chat' })
        .locator('.agent-line__heading strong');
      expect(await resultTitles.allTextContents()).toEqual([
        'general-purpose',
        'Storage check 2',
        'Storage check 3',
      ]);
      if (mobile) {
        expect((await active.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await active.tap();
      } else await active.press('Enter');
      expect(await retry.isVisible()).toBe(false);
      expect(await finished.isVisible()).toBe(true);
      const ended = panel.getByRole('button', { name: /Open general-purpose/ });
      expect(await ended.locator('.agent-line__elapsed').textContent()).toMatch(
        /^Ended (just now|1m ago)$/,
      );
      expect(await ended.getAttribute('title')).toMatch(
        /Started .+ · Ended .+ · Ran for/,
      );
      const details = ended.locator('.agent-line__details');
      if (mobile) {
        const box = (await ended.boundingBox())!;
        const client = await page.context().newCDPSession(page);
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [
            { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          ],
        });
        await details.waitFor({ timeout: 3000 });
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
        });
        await client.detach();
      } else await ended.click({ button: 'right' });
      expect(await details.textContent()).toBe(
        await ended.getAttribute('aria-description'),
      );
      expect(
        await page.evaluate(() => Reflect.get(window, 'opened')),
      ).toBeUndefined();
      expect(await ended.locator('[data-kind="failed"]').isVisible()).toBe(
        true,
      );
      await active.focus();
      expect(await details.count()).toBe(0);
      if (mobile) await active.tap();
      else await active.press('Enter');
      await retry.waitFor();
      expect(await retry.getAttribute('title')).toContain('Started ');

      expect(
        await panel
          .getByRole('button', { name: /Stop Check tile retries/ })
          .count(),
      ).toBe(0);
      expect(await retry.getByText('Linked', { exact: true }).isVisible()).toBe(
        true,
      );
      expect(
        await panel
          .getByText(
            'Stopping a linked sub-agent would also stop its parent’s turn.',
          )
          .count(),
      ).toBe(1);
      const withoutStop = panel.getByRole('button', {
        name: /Open Audit offline search/,
      });
      expect(await withoutStop.getByText('No separate Stop').isVisible()).toBe(
        true,
      );
      expect(await withoutStop.getByText('Linked').count()).toBe(0);
      expect(
        await panel
          .getByRole('button', { name: /Stop Audit offline search/ })
          .count(),
      ).toBe(0);
      const last = panel.getByText('Check route imports', { exact: true });
      const listViewport = panel.locator(
        mobile ? '.chat-agents-sheet__body' : '.agents-pane',
      );
      // A visible node can still be clipped by the sheet. Measure the rows
      // and the rendered titles in the actual scroll area on both sides of a scroll.
      const measure = () =>
        listViewport.evaluate((list) => {
          const bounds = list.getBoundingClientRect();
          const top = Math.max(0, bounds.top);
          const bottom = Math.min(innerHeight, bounds.bottom);
          const inside = (box: DOMRect) =>
            box.height > 0 &&
            box.width > 0 &&
            box.top >= top &&
            box.bottom <= bottom &&
            box.left >= Math.max(0, bounds.left) &&
            box.right <= Math.min(innerWidth, bounds.right);
          const rows = [
            ...list.querySelectorAll('.agent-line[data-status="running"]'),
          ];
          const titles = rows.flatMap((row) => {
            const title = row.querySelector('.agent-line__heading strong')!;
            const range = document.createRange();
            range.selectNodeContents(title);
            const box = range.getBoundingClientRect();
            return inside(box) &&
              row.contains(
                document.elementFromPoint(
                  box.left + box.width / 2,
                  box.top + box.height / 2,
                ),
              )
              ? [title.textContent]
              : [];
          });
          return {
            titles,
            full: rows.filter((row) => inside(row.getBoundingClientRect()))
              .length,
            total: rows.length,
            fold: bottom,
            height: bottom - top,
            x: list.scrollLeft,
            y: list.scrollTop,
          };
        });
      const initial = await measure();
      expect(initial.total).toBe(13);
      expect(initial.y).toBe(0);
      expect(initial.x).toBe(0);
      if (mobile) expect.soft(initial.full).toBeGreaterThanOrEqual(9);
      expect
        .soft(
          (await last.boundingBox())!.y,
          'Position of the thirteenth running title',
        )
        .toBeLessThan(mobile ? initial.fold + initial.height / 4 : 870);
      await last.scrollIntoViewIfNeeded();
      const reached = await measure();
      expect(reached.x).toBe(0);
      if (mobile) expect(reached.y).toBeGreaterThan(initial.y);
      expect(reached.titles).toContain('Check route imports');
      expect(new Set([...initial.titles, ...reached.titles]).size).toBe(13);
      await listViewport.evaluate((list) =>
        list.scrollTo({ top: 0, behavior: 'instant' }),
      );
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
        const delegated = panel.getByRole('button', {
          name: /Open Set download limit.*Delegated chat.*Codex.*Gemini 3 Pro/,
        });
        const glyph = (await named
          .locator('.agent-line__glyph')
          .boundingBox())!;
        const parentGlyph = (await panel
          .getByRole('button', { name: /Open Save map tiles/ })
          .locator('.agent-line__glyph')
          .boundingBox())!;
        expect(glyph.x).toBeGreaterThan(parentGlyph.x);
        expect(glyph.x + glyph.width).toBeLessThan(
          (await nested.boundingBox())!.x,
        );
        expect(
          await named
            .locator('.agent-line__glyph')
            .evaluate(
              (el) => getComputedStyle(el, '::before').borderInlineStartStyle,
            ),
        ).toBe('solid');
        const state = (await delegated
          .locator('.agent-line__state')
          .boundingBox())!;
        const kind = (await delegated
          .locator('.agent-line__kind')
          .boundingBox())!;
        const route = (await delegated
          .locator('.agent-line__route')
          .boundingBox())!;
        if (mobile) {
          expect(kind.width).toBeLessThanOrEqual(1);
          expect(route.y).toBeGreaterThanOrEqual(state.y + state.height);
          expect(await delegated.getByText('Needs approval').isVisible()).toBe(
            true,
          );
          await expect(retry.getAttribute('title')).resolves.toContain(
            'Sub-agent',
          );
          expect(
            await retry
              .locator('.live-status-glyph[data-kind="working"]')
              .isVisible(),
          ).toBe(true);
          expect(
            await delegated
              .locator('.agent-line__timing .live-status-glyph')
              .count(),
          ).toBe(0);
          const hierarchy = await retry.evaluate((button) => {
            const size = (selector: string) =>
              Number.parseFloat(
                getComputedStyle(button.querySelector(selector)!).fontSize,
              );
            return size('strong') - size('.agent-line__meta');
          });
          expect(hierarchy).toBeGreaterThanOrEqual(2);
        } else {
          expect(kind.x).toBeGreaterThan(state.x + state.width);
          expect(route.y).toBeGreaterThanOrEqual(kind.y + kind.height);
        }
        const engineMark = delegated.locator(
          '.agent-line__engine [data-brand-key="codex"] svg',
        );
        await engineMark.waitFor({ timeout: 3000 });
        for (const [button, brand, label] of [
          [delegated, 'gemini', 'Gemini 3 Pro'],
          [named, undefined, 'Claude Sonnet 5.5'],
          [
            panel.getByRole('button', { name: /Open Save map tiles/ }),
            'codex',
            'Configured · GPT 5.4',
          ],
        ] as const) {
          const model = button.getByText(label, { exact: true });
          expect(
            await model
              .locator(
                brand
                  ? `[data-brand-key="${brand}"] :is(svg, .brand-icon__mask)`
                  : '.brand-icon:not([data-brand-key]) svg',
              )
              .isVisible(),
          ).toBe(true);
          expect(
            await model.evaluate((el) => el.scrollWidth <= el.clientWidth),
          ).toBe(true);
        }
        expect(await delegated.textContent()).not.toMatch(/Configured|GPT 5.4/);
        expect(await panel.getByText(/parent-only/).count()).toBe(0);
        expect(await retry.locator('.agent-line__model').count()).toBe(0);
        expect(
          await panel
            .getByRole('button', { name: /Open Add elevation profiles/ })
            .locator('.agent-line__model')
            .count(),
        ).toBe(0);
        const longModel = panel.getByText(
          'Custom model with a long name for offline map analysis',
          { exact: true },
        );
        const dimensions = await longModel.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return {
            fits:
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight,
            lines:
              box.height / Number.parseFloat(getComputedStyle(el).lineHeight),
          };
        });
        expect(dimensions.fits).toBe(true);
        if (mobile) expect(dimensions.lines).toBeGreaterThan(1);
        const stops = await Promise.all(
          [
            'Set download limit',
            'Save map tiles',
            'Test interrupted saves',
          ].map((title) =>
            panel
              .getByRole('button', { name: `Stop ${title}`, exact: true })
              .boundingBox(),
          ),
        );
        expect(
          stops.every(
            (box) =>
              box &&
              box.x === stops[0]?.x &&
              (!mobile || (box.width >= 44 && box.height >= 44)),
          ),
        ).toBe(true);
        const misses = await panel.locator('.agent-line').evaluateAll(
          (rows, touch) =>
            rows.flatMap((row) => {
              const bounds = row.getBoundingClientRect();
              const open = row.querySelector('.agent-line__open')!;
              const target = open.getBoundingClientRect();
              const inset = Number.parseFloat(
                getComputedStyle(open).paddingInlineStart,
              );
              const time = row.querySelector('.agent-line__elapsed')!;
              const range = document.createRange();
              range.selectNodeContents(time);
              const text = range.getBoundingClientRect();
              const control = row.querySelector('.chat-input__stop-btn');
              const stop = control?.getBoundingClientRect();
              const ring = control && getComputedStyle(control);
              const insetRing =
                !ring ||
                (ring.outlineStyle === 'solid' &&
                  -Number.parseFloat(ring.outlineOffset) -
                    Number.parseFloat(ring.outlineWidth) >=
                    4);
              const action =
                stop ??
                row
                  .querySelector('.agent-line__action')
                  ?.getBoundingClientRect();
              const aligned = Math.abs(bounds.right - inset - text.right) < 1;
              const body = row.querySelector('.agent-line__body')!;
              const inside = [...body.querySelectorAll('*')].every(
                (part) =>
                  part.getBoundingClientRect().right <=
                  body.getBoundingClientRect().right + 1,
              );
              const separate =
                inside &&
                (!action || text.bottom <= action.top + 1) &&
                (!stop || target.right <= stop.left);
              const tap =
                !touch ||
                (target.height >= 44 &&
                  target.width >= 44 &&
                  (!stop || (stop.width >= 44 && stop.height >= 44)));
              return aligned && separate && insetRing && tap
                ? []
                : [
                    {
                      title: row.querySelector('strong')?.textContent,
                      aligned,
                      separate,
                      insetRing,
                      tap,
                      inset,
                      offset: bounds.right - text.right,
                    },
                  ];
            }),
          mobile,
        );
        expect.soft(misses).toEqual([]);
        if (mobile) {
          const padding = await delegated.evaluate(
            (el) => getComputedStyle(el).paddingBlockStart,
          );
          expect(Number.parseFloat(padding)).toBeGreaterThanOrEqual(6);
        }
        const openBox = (await delegated.boundingBox())!;
        const insets = await delegated.evaluate((el) => {
          const css = getComputedStyle(el);
          return [
            css.paddingLeft,
            css.paddingRight,
            css.paddingTop,
            css.paddingBottom,
          ];
        });
        expect(insets[0]).toBe(insets[1]);
        expect(insets[2]).toBe(insets[3]);
        expect(openBox.x).toBe((await retry.boundingBox())!.x);
        expect((await target.boundingBox())!.x).toBe(
          (await last.boundingBox())!.x,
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
          [/Open Set download limit/, 'Codex'],
          [/Open Save map tiles/, 'Claude Code'],
        ] as const) {
          const row = panel.getByRole('button', { name });
          const engine = row.locator('.agent-line__engine');
          expect((await engine.textContent())?.trim()).toBe(expected);
          expect(await engine.isVisible()).toBe(true);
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
        expect(result).not.toMatch(/No separate Stop|Linked/);
        expect(await named.textContent()).not.toMatch(
          /No separate Stop|Linked/,
        );
        expect(await delegated.textContent()).not.toMatch(
          /No separate Stop|Linked/,
        );
        const out = process.env.STATION_AGENTS_PICTURES;
        if (out) {
          mkdirSync(out, { recursive: true });
          await captureSettledScreenshot(
            page,
            resolve(out, `${prefix}panel-${width}-${theme}.png`),
          );
          await panel
            .getByText('Storage check 3', { exact: true })
            .scrollIntoViewIfNeeded();
          await captureSettledScreenshot(
            page,
            resolve(out, `${prefix}results-${width}-${theme}.png`),
          );
          await target.scrollIntoViewIfNeeded();
        }
      }
      const stopTask = panel.getByRole('button', {
        name: 'Stop Set download limit',
        exact: true,
      });
      if (mobile) await stopTask.tap();
      else await stopTask.press('Enter');
      const confirm = page.getByRole('alertdialog');
      await confirm
        .getByText(/Stop “Set download limit” and its delegated work/)
        .waitFor();
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      await confirm.waitFor({ state: 'hidden' });
      const more = panel.getByRole('button', { name: /2 older results/i });
      expect(
        await panel.getByText('Storage check 5', { exact: true }).count(),
      ).toBe(0);
      if (mobile) await more.tap();
      else await more.press('Enter');
      await panel.getByText('Storage check 5', { exact: true }).waitFor();
      expect(await resultTitles.allTextContents()).toEqual([
        'general-purpose',
        'Storage check 2',
        'Storage check 3',
        'Storage check 4',
        'Storage check 5',
      ]);
      if (mobile) await retry.tap();
      else await retry.press('Enter');
      expect(
        await page.evaluate(() => Reflect.get(window, 'opened')),
      ).toMatchObject({
        id: 'chat',
        intent: { session: 'atlas', childId: 'worker-3' },
      });
      await page.evaluate(() => Reflect.get(window, 'showRemote')());
      const peer = panel.getByRole('button', {
        name: /Open Review trail conditions/,
      });
      await peer.waitFor({ timeout: 4000 });
      const remoteRow = (name: RegExp) => panel.getByRole('button', { name });
      const computer = (name: RegExp) =>
        remoteRow(name).locator('.station-run-label bdi');
      expect(await peer.textContent()).toContain('Delegated task');
      expect(await peer.textContent()).toContain('Can’t stop here');
      const finishedPeer = remoteRow(/Open Check storage/);
      expect(await finishedPeer.textContent()).toContain('Run finished');
      expect(await finishedPeer.textContent()).toContain('Delegated task');
      expect(await finishedPeer.textContent()).not.toMatch(
        /Working|stop|Linked|Codex|Local namesake|synthetic-model|station-agent|peer-delegation:/i,
      );
      expect(
        await panel.getByRole('button', { name: /Stop Check storage/ }).count(),
      ).toBe(0);
      expect(await peer.textContent()).not.toMatch(
        /Codex|Local namesake|synthetic-model|station-agent|peer-delegation:/i,
      );
      expect(
        await peer.locator('.agent-line__engine,.agent-line__model').count(),
      ).toBe(0);
      expect(
        await panel
          .getByRole('button', { name: /Stop Review trail conditions/ })
          .count(),
      ).toBe(0);
      expect(
        await panel.getByText(/stopping a linked sub-agent/i).count(),
      ).toBe(0);
      expect(await panel.textContent()).not.toMatch(
        /Root only|Do not show|station\.invalid|environment-peer/,
      );
      expect(await computer(/Open Set download limit/).count()).toBe(0);
      for (const [name, label] of [
        [/Open Review trail conditions/, 'Studio Mac'],
        [/Open Check storage/, 'Paired Station'],
        [/Open Save map tiles/, 'Build server'],
        [/Open Test interrupted saves/, 'Build server'],
        [/Open Add elevation profiles/, 'Another Station'],
      ] as const) {
        expect(await computer(name).textContent()).toBe(label);
        expect(
          await remoteRow(name).locator('.station-run-label > svg').isVisible(),
        ).toBe(true);
      }
      expect(
        await panel
          .getByRole('button', { name: 'Stop Save map tiles' })
          .isEnabled(),
      ).toBe(true);
      const out = process.env.STATION_AGENTS_PICTURES;
      if (out)
        for (const theme of ['dark', 'light']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          await captureSettledScreenshot(
            page,
            resolve(out, `${prefix}remote-${width}-${theme}.png`),
          );
        }
      if (mobile) await peer.tap();
      else await peer.press('Enter');
      expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual({
        id: 'chat',
        intent: { session: 'peer-delegation:1' },
      });
      expect(
        await page.evaluate(() => Reflect.get(window, 'focusedChats')),
      ).toEqual([]);
      await page.evaluate(() => {
        Reflect.deleteProperty(window, 'opened');
        Reflect.get(window, 'showInspector')();
      });
      const inspector = page.getByRole('list', {
        name: 'Running background tasks',
      });
      await inspector
        .getByText('Studio Mac', { exact: true })
        .waitFor({ timeout: 3000 });
      expect(
        await inspector
          .getByText('Can’t stop here', { exact: true })
          .isVisible(),
      ).toBe(true);
      const clocks = await inspector.evaluate(
        (list, cards) =>
          ['Review trail conditions', 'Save map tiles'].map((title) => {
            const work = [...list.children].find((entry) =>
              entry.textContent?.includes(title),
            );
            const clock = work?.querySelector(
              cards
                ? '.subagent-card__elapsed'
                : '.child-work-row__status small',
            );
            if (!clock) throw new Error(`Missing time for ${title}`);
            return clock.getBoundingClientRect().right;
          }),
        workspace,
      );
      expect(Math.abs(clocks[0] - clocks[1])).toBeLessThan(1);
      const stop = inspector.getByRole('button', {
        name: 'Stop Save map tiles',
      });
      expect((await stop.boundingBox())!.width).toBeGreaterThanOrEqual(44);
      if (mobile) await stop.tap({ trial: true });
      else await stop.click({ trial: true });
      expect(
        await inspector
          .getByRole('button', { name: 'Open chat', exact: true })
          .count(),
      ).toBe(0);
      if (workspace) {
        const save = inspector.getByRole('button', {
          name: /^Open .*Save map tiles/,
        });
        const tapHeight = await save.evaluate((button) => {
          const header = button.parentElement;
          if (!header) throw new Error('Missing work row');
          return header.clientHeight - button.clientHeight;
        });
        expect(tapHeight).toBe(0);
        const details = inspector.getByRole('button', {
          name: 'Details for Review trail conditions',
        });
        expect((await details.boundingBox())!.width).toBeGreaterThanOrEqual(44);
        if (mobile) await details.tap();
        else await details.press('Enter');
        expect(await details.getAttribute('aria-expanded')).toBe('true');
        expect(
          await page.evaluate(() => Reflect.get(window, 'opened')),
        ).toBeUndefined();
      }
      const openWork = inspector.getByRole('button', {
        name: /^Open .*Review trail conditions/,
      });
      if (mobile) await openWork.tap();
      else await openWork.press('Enter');
      expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toEqual({
        id: 'chat',
        intent: { session: 'peer-delegation:1' },
      });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
