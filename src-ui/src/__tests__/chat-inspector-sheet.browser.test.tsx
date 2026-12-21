import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ChatInspectorPanel} from './src-ui/src/components/coding-layout/ChatCodingInspectorPanel';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  function Inspector(){
    const [tab, setTab] = useState('details');
    const [open, setOpen] = useState(true);
    return open && <ChatInspectorPanel id="inspect" tab={tab} chatWorkspace canOpenWork
      onSelect={setTab} details={{workspace:{projectName:'Station'},gitStatus:{isRepo:true,branch:'feature/phone',changes:[]}}}
      data={{conversationId:'',apiBase:'',engine:'codex',provider:'codex',agent:'Codex',model:'GPT-5',where:'Studio',effort:'High',since:'2026-12-01T12:00:00Z'}}
      onClearPatch={()=>{}} project={null} inline={false} anchorRef={{current:null}} onClose={()=>setOpen(false)} />;
  }
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={client}><ConnectionsProvider defaultUrl={location.origin}><DialogHistoryHostBoundary><Inspector/></DialogHistoryHostBoundary></ConnectionsProvider></QueryClientProvider>);
`;

test('the phone inspector keeps its picker and close target clear of system bars while switching sections', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 390, height: 640 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => {
      document.head.prepend(style);
      document.documentElement.style.cssText =
        '--safe-top:56px;--safe-bottom:32px;--safe-right:12px;--safe-left:12px;--st-font-scale:1.25';
    });
    const dialog = page.getByRole('dialog', { name: 'This chat' });
    const picker = dialog.getByRole('combobox', { name: 'Chat inspector' });
    const close = dialog.getByRole('button', { name: 'Close inspector' });
    await picker.waitFor();
    expect(await dialog.getByRole('tablist').count()).toBe(0);
    expect(await picker.locator('option').allTextContents()).toEqual([
      'Details',
      'Work',
      'Setup',
      'Usage',
      'Delegated',
      'Files',
      'Changes',
      'Terminal',
    ]);
    const initial = (await close.boundingBox())!;
    const field = (await picker.boundingBox())!;
    expect(field.height).toBeGreaterThanOrEqual(44);
    expect(field.x + field.width).toBeLessThan(initial.x);
    expect(field.y + field.height / 2).toBeCloseTo(
      initial.y + initial.height / 2,
      0,
    );
    for (const label of ['Details', 'Usage', 'Terminal', 'Details']) {
      await picker.selectOption({ label });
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
    const checks = group.getByRole('checkbox', { name: 'Checks' });
    const move = group.getByRole('button', { name: 'Move Checks up' });
    for (const control of [checks, move]) {
      const bounds = (await control.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.width).toBeGreaterThanOrEqual(44);
    }
    await checks.tap();
    await move.tap();
    await picker.selectOption({ label: 'Usage' });
    await picker.selectOption({ label: 'Details' });
    await dialog.getByRole('region', { name: 'Checks' }).waitFor();
    expect(
      await dialog.getByRole('heading', { level: 3 }).allTextContents(),
    ).toEqual(['Now running', 'Lineage', 'Checks', 'Usage']);
    await close.tap();
    await dialog.waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
