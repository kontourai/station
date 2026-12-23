/**
 * #3047 in Chromium, live: the workbench of a contributed stack layout past
 * its wide fold (the built-in Coding layout is retired), with a host that
 * closes a tool the way LayoutStackHost does (the URL's pane is cleared, then
 * the document drops the pane).
 *
 * - Closing the tool beside Chat leaves the side panel open with the launcher:
 *   exactly the layout's tools, as full-width 44px rows inside the panel.
 * - A launcher pick works by pointer and by keyboard (Tab to a tool, Enter).
 * - The launcher's Close hides the panel.
 * - The active rail item shows its label, inside the rail's width; inactive
 *   items are icon-only. A file preview's launcher row says its whole path.
 */
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const occupants: Plugin = {
  name: 'coding-launcher-occupants',
  setup(builder) {
    const modules: Record<string, string> = {
      ChatDock: `export const ChatWorkspacePane=()=> <div style={{padding:16}}><h2>Build the workspace</h2><textarea aria-label="Message" /></div>;`,
      KeyboardShortcutsContext:
        'export const useKeyboardShortcuts=()=>({isMac:false}); export const getShortcutContext=()=>false;',
      useKeyboardShortcut: 'export const useKeyboardShortcut=()=>{};',
      useShowSurface: 'export const useShowSurface=()=>()=>{};',
    };
    builder.onResolve({ filter: /./ }, (args) => {
      const key = args.path.split('/').at(-1)!;
      return key in modules ? { path: key, namespace: 'occupants' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'occupants' }, (args) => ({
      contents: modules[args.path],
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

const fixture = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {navigationStore} from './src-ui/src/contexts/navigation-store';
import {CodingWorkbench} from './src-ui/src/components/coding-layout/CodingWorkbench';
import {useCodingStackSelection,resolveCodingStackLocation} from './src-ui/src/components/coding-layout/codingStackPage';
import {createWorkspaceCodingFileBrowserPaneInstance,createWorkspaceCodingDiffPaneInstance} from '@kontourai/station-contracts/workspace-coding-panels';
import {createFilePreviewPaneInstance} from './src-ui/src/workspace-panes/filePreviewPaneInstance';
const files=createWorkspaceCodingFileBrowserPaneInstance('demo');
const diff=createWorkspaceCodingDiffPaneInstance('demo');
const preview=createFilePreviewPaneInstance({version:'1.0',projectSlug:'demo',path:'docs/guide/notes.md',wrap:true},'demo','e'.repeat(32));
const scope={kind:'project',projectId:'demo',layoutId:'coding'};
const label=i=>i===files?'Files':i===diff?'Diff':'notes.md';
navigationStore.navigate('/projects/demo/layouts/coding');
function App(){
  const [held,setHeld]=useState([files,diff,preview]);
  const selection=useCodingStackSelection();
  const remove=()=>{const id=selection.pane;navigationStore.updateParams({pane:null,paneScope:null});setTimeout(()=>setHeld(h=>h.filter(i=>i.instanceId!==id)),0);};
  return <div style={{height:'100dvh',display:'flex',flexDirection:'column'}}><CodingWorkbench projectId="demo" projectSlug="demo" stackName="Coding" drillInOrder={[]} centerChat wide location={resolveCodingStackLocation(scope,held,selection.pane,selection.paneScope)} scope={scope} instances={held} hostDocument={()=>null} paneLabel={label} paneDetail={i=>i===preview?'docs/guide/notes.md':null} hostOpen={null} onOpenCatalog={()=>{}}><div style={{padding:16}}><p>Tool content</p><button type="button" onClick={remove}>Remove this tool</button></div></CodingWorkbench></div>;
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><NavigationProvider><App/></NavigationProvider></QueryClientProvider>);
`;

for (const theme of ['light', 'dark']) {
  test(`the side panel with no tool in it, in ${theme}`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [occupants],
      { viewport: { width: 1440, height: 900 } },
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(
          resolve(import.meta.dirname, '../index.css'),
        ),
      });
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      const rail = page.getByRole('navigation', { name: 'Views' });
      const side = page.locator('.coding-workbench__page--drill-in');
      const launcher = side.locator('.coding-workbench__launcher');
      await rail.waitFor();

      // The active rail item shows its label; the others are icons.
      await rail.getByRole('button', { name: 'Diff' }).click();
      await side.getByRole('heading', { name: 'Diff' }).waitFor();
      const labels = await rail.evaluate((nav) =>
        [...nav.querySelectorAll<HTMLElement>('[data-rail-item]')].map(
          (item) => {
            const label = item.querySelector(
              '.coding-workbench__rail-label',
            ) as HTMLElement;
            const box = label.getBoundingClientRect();
            const itemBox = item.getBoundingClientRect();
            return {
              name: item.getAttribute('aria-label'),
              shown: getComputedStyle(label).display !== 'none',
              inside:
                box.width > 0 &&
                box.left >= itemBox.left &&
                box.right <= itemBox.right &&
                box.bottom <= itemBox.bottom,
              itemWidth: itemBox.width,
            };
          },
        ),
      );
      expect(labels.map((item) => [item.name, item.shown])).toEqual([
        ['Files', false],
        ['Diff', true],
        ['notes.md', false],
      ]);
      expect(labels[1]!.inside).toBe(true);
      for (const item of labels) expect(item.itemWidth).toBe(44);

      // Closing the tool beside Chat: the panel stays, with the launcher.
      await side.getByRole('button', { name: 'Remove this tool' }).click();
      await side.getByRole('heading', { name: 'Tools' }).waitFor();
      expect(await side.getAttribute('data-active')).toBe('true');
      expect(new URL(page.url()).searchParams.get('pane')).toBeNull();
      const rows = await launcher.evaluate((list) => {
        const panel = list.getBoundingClientRect();
        return [...list.querySelectorAll<HTMLElement>('button')].map(
          (button) => {
            const box = button.getBoundingClientRect();
            return {
              name: button.getAttribute('aria-label'),
              title: button.getAttribute('title'),
              height: box.height,
              inside: box.left >= panel.left && box.right <= panel.right,
              fills: box.width >= panel.width - 2 * 16,
            };
          },
        );
      });
      expect(rows.map((row) => row.name)).toEqual(['Files', 'notes.md']);
      expect(rows.map((row) => row.title)).toEqual([
        null,
        'docs/guide/notes.md',
      ]);
      for (const row of rows) {
        expect(row.height).toBeGreaterThanOrEqual(44);
        expect(row.inside).toBe(true);
        expect(row.fills).toBe(true);
      }
      // No tool's own body shows under the launcher.
      expect(await side.getByText('Tool content').isVisible()).toBe(false);

      // A pick by pointer opens that tool beside Chat.
      await launcher.getByRole('button', { name: 'Files' }).click();
      await side.getByRole('heading', { name: 'Files' }).waitFor();
      expect(await launcher.count()).toBe(0);

      // Closed by keyboard: focus lands on the panel's name, Tab reaches the
      // tools after the head's Close, and Enter opens one, with focus in that panel.
      await side.getByRole('button', { name: 'Remove this tool' }).focus();
      await page.keyboard.press('Enter');
      const tools = side.getByRole('heading', { name: 'Tools' });
      await tools.waitFor();
      await expect
        .poll(() =>
          tools.evaluate((heading) => heading === document.activeElement),
        )
        .toBe(true);
      expect(
        await launcher
          .locator('button')
          .evaluateAll((buttons) => buttons.map((b) => b.ariaLabel)),
      ).toEqual(['notes.md']);
      // The head's Close, then the tools, in reading order.
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.ariaLabel)).toBe(
        'Close Tools',
      );
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.ariaLabel)).toBe(
        'notes.md',
      );
      await page.keyboard.press('Enter');
      const opened = side.getByRole('heading', { name: 'notes.md' });
      await opened.waitFor();
      await expect
        .poll(() =>
          opened.evaluate((heading) => heading === document.activeElement),
        )
        .toBe(true);

      // Back to the launcher, then its Close hides the panel.
      await side.getByRole('button', { name: 'Remove this tool' }).click();
      await tools.waitFor();
      await side.getByRole('button', { name: 'Close Tools' }).click();
      await expect.poll(() => side.getAttribute('data-active')).toBe('false');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}
