import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const fixture = `
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ChatInspectorPanel} from './src-ui/src/components/coding-layout/ChatCodingInspectorPanel';
  import {ChatDetailsCustomize, ChatDetailsNow, ChatDetailsOverview} from './src-ui/src/components/coding-layout/ChatDetailsInspectorBlocks';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  import {ApiBaseProvider} from './src-ui/src/contexts/ApiBaseContext';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  function Inspector({desktop=false}){
    const [tab, setTab] = useState('details');
    const [open, setOpen] = useState(true);
    // The inspector's Details is the chat's one Details, built from the same
    // blocks ChatDock gives it; Work is opened as a route to it would.
    const data = {conversationId:desktop?'demo':'',accountScope:desktop?{}:undefined,apiBase:'',engine:'codex',provider:'codex',agent:'Codex',model:'GPT-5',where:'Studio',effort:'High'};
    const card = {workspace:{projectName:'Station'},gitStatus:{isRepo:true,branch:'feature/phone',changes:[]},backgroundTasksRunning:0,conversationId:desktop?'demo':null};
    const none = () => {};
    const details = {...card, details:{redesigned:true, target:{intent:{section:'work'},revision:1},
      now:<ChatDetailsNow data={data} details={card} onOpenChanges={none} onOpenFiles={none}/>,
      overview:<ChatDetailsOverview data={data} details={card} onOpenUsage={none} onOpenChanges={none} onOpenFiles={none}/>,
      customize:<ChatDetailsCustomize/>}};
    return open && <ChatInspectorPanel id="inspect" tab={tab} chatWorkspace
      onSelect={setTab} details={details}
      onClearPatch={()=>{}} project={desktop?{slug:'station',workingDir:'/src/station'}:null} inline={desktop===true} anchorRef={{current:null}} onClose={()=>setOpen(false)} />;
  }
  function mount(content) {
  createRoot(document.getElementById('root')).render(
    <ApiBaseProvider><QueryClientProvider client={client}><ConnectionsProvider defaultUrl={location.origin}><NavigationProvider><DialogHistoryHostBoundary>{content}</DialogHistoryHostBoundary></NavigationProvider></ConnectionsProvider></QueryClientProvider></ApiBaseProvider>);
  }
`;

test('the phone inspector keeps its picker and close target clear of system bars while switching sections', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `${fixture}mount(<Inspector/>);`,
    [],
    {
      viewport: { width: 390, height: 640 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
    },
  );
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => {
      document.head.prepend(style);
      document.documentElement.style.cssText =
        '--safe-top:56px;--safe-bottom:32px;--safe-right:12px;--safe-left:12px;--st-font-scale:1.25';
    });
    const dialog = page.getByRole('dialog', { name: 'Details' });
    const picker = dialog.getByRole('button', { name: /^Chat inspector, / });
    const close = dialog.getByRole('button', { name: 'Close inspector' });
    await picker.waitFor();
    expect(await dialog.getByRole('tablist').count()).toBe(0);
    await picker.press('Enter');
    const options = page.getByRole('menuitemradio');
    await options.first().waitFor();
    // Setup, Usage and Work are sections of Details, not views of their own.
    expect(await options.allTextContents()).toEqual([
      'Details',
      'Files',
      'Changes',
      'Terminal',
    ]);
    const bounds = (await page
      .getByRole('menu', { name: /^Chat inspector/ })
      .boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(12);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390 - 12);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(640 - 32);
    await page.keyboard.press('Escape');
    await options.first().waitFor({ state: 'hidden' });
    expect(await picker.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    async function choose(label: string) {
      await picker.tap();
      await page
        .getByRole('menuitemradio', { name: label, exact: true })
        .tap({ timeout: 4000 });
    }
    // The sheet travels 16 px as it opens; measure where it comes to rest.
    await expect
      .poll(() => dialog.evaluate((sheet) => sheet.getAnimations().length))
      .toBe(0);
    const initial = (await close.boundingBox())!;
    const field = (await picker.boundingBox())!;
    expect(field.height).toBeGreaterThanOrEqual(44);
    expect(field.x + field.width).toBeLessThan(initial.x);
    expect(field.y + field.height / 2).toBeCloseTo(
      initial.y + initial.height / 2,
      0,
    );
    for (const label of ['Details', 'Files', 'Terminal', 'Details']) {
      await choose(label);
      const panel = dialog
        .getByRole('region', { name: label, exact: true })
        .first();
      await panel.waitFor();
      const box = (await panel.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(640 - 32);
      const target = (await close.boundingBox())!;
      expect(target).toEqual(initial);
      expect(target.y).toBeGreaterThanOrEqual(56);
      expect(target.x + target.width).toBeLessThanOrEqual(390 - 12);
      expect(target.height).toBeGreaterThanOrEqual(44);
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    const customize = dialog.getByRole('button', { name: 'Customize' });
    expect((await customize.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await customize.tap();
    const group = dialog.getByRole('group', { name: 'Details sections' });
    const checks = group.getByRole('switch', { name: 'Checks' });
    const move = group.getByRole('button', { name: 'Reorder Usage' });
    for (const control of [checks, move]) {
      const bounds = (await control.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.width).toBeGreaterThanOrEqual(44);
    }
    expect(await checks.isChecked()).toBe(true);
    await checks.tap();
    await group.scrollIntoViewIfNeeded();
    const grips = group.getByRole('button');
    const order = () =>
      grips.evaluateAll((elements) =>
        elements.map((el) => el.getAttribute('aria-label')),
      );
    const point = async (index: number) => {
      const box = (await grips.nth(index).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const original = await order();
    const start = await point(3);
    const end = await point(0);
    const cdp = await page.context().newCDPSession(page);
    for (const type of ['touchCancel', 'touchEnd'] as const) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [start],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ ...end, y: end.y - 6 }],
      });
      await group.locator('[data-drop="top"]').waitFor({ timeout: 3000 });
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [] });
      if (type === 'touchCancel') expect(await order()).toEqual(original);
    }
    expect(await order()).toEqual([original[3], ...original.slice(0, 3)]);
    await page.mouse.move(end.x, end.y);
    await page.mouse.down();
    await page.mouse.move(start.x, start.y + 6, { steps: 6 });
    await page.mouse.up();
    expect(await order()).toEqual(original);
    await move.tap();
    await group.getByRole('button', { name: 'Move to position 3' }).tap();
    expect(await checks.isChecked()).toBe(false);
    // The hidden block stays hidden once the view is left and reopened.
    await choose('Files');
    await choose('Details');
    expect(await dialog.getByRole('region', { name: 'Checks' }).count()).toBe(
      0,
    );
    expect(
      await dialog.getByRole('region', { name: 'Where it came from' }).count(),
    ).toBe(0);
    await close.tap();
    await dialog.waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);

const desktopFixture = `
  import './src-ui/src/components/chat-dock/ChildChatNavigation.css';
  import './src-ui/src/components/SplitPaneLayout.css';
  import FloatOverChat from './src-ui/src/float-over-chat/FloatOverChat';
  import {requestFloat, useFloatHostAvailable} from './src-ui/src/float-over-chat/floatStore';
  import {useEffect} from 'react';
  const sessionId = '00000001-aaaa-4bbb-8ccc-dddddddddddd';
  const device = {hostId:'ssh-0123456789ab',platform:'ios',name:'Test phone',deviceId:'5A1C2E3F-0B1D-4C6E-8F9A-0123456789AB',surfaceId:'device:ios:'+sessionId};
  const transport = async url => {
    if(String(url).includes('/hosts/')) return Response.json({success:true,data:{sessions:[{...device,sessionId,runtime:'iOS',openedAt:'2026-12-01T12:00:00Z'}]}});
    if(String(url).includes('/frames')) return new Response(new ReadableStream());
    return Response.json({success:false}, {status:404});
  };
  function Desktop(){
    const ready = useFloatHostAvailable();
    useEffect(()=>{if(ready) requestFloat({...device,kind:'device',projectSlug:'station'})},[ready]);
    return <div className="chat-dock__workspace" style={{width:'100vw',height:'100vh'}}>
      <div className="chat-dock__reader"><div className="split-pane-companion split-pane-companion--inspection chat-dock__conversation-surface"><div className="split-pane-companion__main"><div className="chat-dock__content-area"><div className="chat-dock__body">
        <article style={{flex:1}}/>
        <FloatOverChat session={{id:'demo',conversationId:'demo',projectSlug:'station'}} transport={transport}/>
        <div style={{height:150}}/>
      </div></div></div></div></div>
      <Inspector desktop/>
    </div>
  }
  client.setQueryData(['orchestration-conversation-usage-tree','','demo'],{total:{tokens:{totalTokens:13246,complete:true},cost:{reportedCost:[{currency:'USD',amount:0.34}],estimatedCost:[],complete:true}}});
  client.setQueryData(['conversation-pull-request-links',undefined,undefined,'demo'],{links:[
    {provider:'github',host:'github.com',repository:{owner:'atlas',name:'app'},ref:'57',status:{state:'current',pullRequestState:'OPEN',checks:'passing',title:'Keep draft changes on reconnect',url:'https://github.com/atlas/app/pull/57',changedFiles:2,additions:59,deletions:3}},
    {provider:'gitlab',host:'gitlab.com',repository:{owner:'atlas',name:'services'},ref:'42',status:{state:'current',pullRequestState:'OPEN',checks:'pending',title:'Refresh the device list',url:'https://gitlab.com/atlas/services/-/merge_requests/42'}},
  ]});
  mount(<Desktop/>);
`;

test('desktop stacks linked changes and the floating phone, then restores the same player when Details closes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture + desktopFixture,
    [fixtureRequestScope],
    { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' },
  );
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const player = page.getByRole('region', {
      name: 'Floating device: Test phone',
    });
    const card = page.locator('.chat-inspector[data-summary]');
    await player.waitFor({ timeout: 5000 });
    const handle = await player.elementHandle();
    await page.getByRole('link', { name: /Keep draft changes/ }).waitFor();
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1180, height: 760 },
    ]) {
      await page.setViewportSize(size);
      const box = (await card.boundingBox())!;
      const phone = (await player.boundingBox())!;
      expect(phone.x + phone.width).toBeCloseTo(box.x + box.width, 0);
      expect(phone.y).toBeGreaterThan(box.y + box.height);
      expect(phone.y + phone.height).toBeLessThan(size.height);
      expect(
        await card.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    await page.getByRole('button', { name: 'Customize' }).click();
    await page.getByRole('switch', { name: 'Usage' }).waitFor();
    const phone = (await player.boundingBox())!;
    const x = phone.x + phone.width / 2;
    const y = phone.y + phone.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 20, y);
    expect(await player.boundingBox()).toEqual(phone);
    await page.mouse.move(400, 300, { steps: 8 });
    await page.mouse.up();
    const moved = (await player.boundingBox())!;
    expect(moved.x + moved.width / 2).toBeCloseTo(400, 0);
    expect(moved.y + moved.height / 2).toBeCloseTo(300, 0);
    await page.getByRole('button', { name: 'Close inspector' }).click();
    await card.waitFor({ state: 'detached' });
    expect(
      await player.evaluate((el, previous) => el === previous, handle),
    ).toBe(true);
    expect(await player.evaluate((el) => getComputedStyle(el).position)).toBe(
      'absolute',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
