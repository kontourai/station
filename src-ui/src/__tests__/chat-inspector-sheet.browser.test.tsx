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
    const picker = dialog.getByRole('button', { name: /^Chat inspector, / });
    const close = dialog.getByRole('button', { name: 'Close inspector' });
    await picker.waitFor();
    expect(await dialog.getByRole('tablist').count()).toBe(0);
    await picker.press('Enter');
    const options = page.getByRole('menuitemradio');
    await options.first().waitFor();
    expect(await options.allTextContents()).toEqual([
      'Details',
      'Work',
      'Setup',
      'Usage',
      'Delegated',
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
    const initial = (await close.boundingBox())!;
    const field = (await picker.boundingBox())!;
    expect(field.height).toBeGreaterThanOrEqual(44);
    expect(field.x + field.width).toBeLessThan(initial.x);
    expect(field.y + field.height / 2).toBeCloseTo(
      initial.y + initial.height / 2,
      0,
    );
    for (const label of ['Details', 'Usage', 'Terminal', 'Details']) {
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
    const usage = dialog.getByRole('button', { name: 'View usage' });
    expect((await usage.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await usage.tap();
    expect(await picker.textContent()).toBe('Usage');
    await choose('Details');
    const customize = dialog.getByRole('button', { name: 'Customize' });
    expect((await customize.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await customize.tap();
    const group = dialog.getByRole('group', { name: 'Details sections' });
    const checks = group.getByRole('switch', { name: 'Checks' });
    const move = group.getByRole('button', { name: 'Reorder Checks' });
    for (const control of [checks, move]) {
      const bounds = (await control.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.width).toBeGreaterThanOrEqual(44);
    }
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
    expect(await checks.isChecked()).toBe(true);
    await choose('Usage');
    await choose('Details');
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
