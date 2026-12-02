import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const preview: Plugin = {
  name: 'file-preview-read',
  setup(builder) {
    const modules: Record<string, string> = {
      'workspace-file-preview': `export const useProjectWorkspaceFilePreviewQuery=()=>({isLoading:false,isError:false,data:{path:'notes.txt',status:'ready',renderKind:'text',lineRange:window.returnedStart===undefined?undefined:{start:window.returnedStart,end:window.returnedStart+199},content:Array.from({length:200},(_,index)=>'Line '+(index+1)+(window.longLines?' column'.repeat(80):'')).join('\\n')}});
        export const useProjectWorkspaceFileChangesQuery=()=>({data:{state:'unchanged',base:'HEAD'}});
        export const isRepositoryBusyError=()=>false;export const isWorkspaceFilePreviewImageDataUrl=()=>false;export const WORKSPACE_FILE_PREVIEW_MAX_BYTES=524288;export const downloadProjectWorkspaceFilePreview=()=>{};`,
      NavigationContext:
        'export const useNavigation=()=>({navigate(){},selectedProjectLayout:"coding"});',
      CodingFilesContextProvider:
        'export const useCodingFilesContext=()=>({addFile(){},has(){return false},removeFile(){}});',
      resolvedWorkspacePaneCatalog:
        'export const useResolvedWorkspacePaneCatalog=()=>({entries:[]});',
      'highlight-client': 'export const tokenizeCode=()=>new Promise(()=>{});',
      FilePreviewChanges: 'export const FilePreviewChanges=()=>null;',
    };
    builder.onResolve({ filter: /./ }, (args) => {
      const key = args.path.split('/').at(-1)!;
      // The contract parser stays real; only the SDK read is supplied here.
      return key in modules &&
        !args.path.startsWith('@kontourai/station-contracts')
        ? { path: key, namespace: 'preview' }
        : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'preview' }, (args) => ({
      contents: modules[args.path],
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

test.each(
  [
    { width: 390, height: 844, hasTouch: true },
    { width: 1440, height: 900, hasTouch: false },
  ].flatMap((viewport) =>
    ['light', 'dark'].flatMap((theme) =>
      [true, false].map((wrap) => ({ ...viewport, theme, wrap })),
    ),
  ),
)(
  'Go to line keeps focus visible inside the file scrollers at $width pixels in $theme (wrap: $wrap)',
  async ({ width, height, hasTouch, theme, wrap }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {FilePreviewPane} from './src-ui/src/workspace-panes/FilePreviewPane';
    window.longLines = ${!wrap};
    function App(){
      return <><div id="outer" style={{height:400,flexShrink:0,overflow:'auto'}}><div style={{paddingTop:80,paddingBottom:500}}><div style={{height:260,display:'flex',flexDirection:'column'}}><FilePreviewPane projectSlug="demo" stateKey="file-goto" state={{version:'1.0',projectSlug:'demo',path:'notes.txt',wrap:${wrap}}}/></div></div></div><div style={{height:1000,flexShrink:0}}/></>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `,
      [preview],
      { viewport: { width, height }, hasTouch },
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
      const output = resolve('.kontourai/file-line-scroll');
      mkdirSync(output, { recursive: true });
      await page.mouse.move(width - 4, height - 4);
      await page.mouse.wheel(0, 40);
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
      if (!wrap) {
        const horizontalOffset = await page
          .locator('pre')
          .evaluate((element) => {
            element.scrollLeft = 180;
            return element.scrollLeft;
          });
        expect(horizontalOffset).toBeGreaterThan(0);
      }
      await page.getByRole('button', { name: 'More file actions' }).click();
      await page.getByRole('menuitem', { name: 'Go to line…' }).click();
      await page.getByLabel('Line', { exact: true }).fill('180');
      await page.screenshot({
        path: resolve(output, `${width}-${theme}-${wrap}-input.png`),
      });
      const before = await page.evaluate(() => ({
        outer: document.querySelector('#outer')!.scrollTop,
        page: window.scrollY,
      }));
      expect(before.page).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Go', exact: true }).click();
      await expect
        .poll(() => page.getByRole('form', { name: 'Go to line' }).count())
        .toBe(0);
      expect(
        await page
          .getByRole('link', { name: 'Link to line 180' })
          .evaluate((element) => document.activeElement === element),
      ).toBe(true);
      const geometry = await page.evaluate(() => {
        const surface = document.querySelector<HTMLElement>(
          '[data-station-performance-surface="workspace-file-preview"]',
        )!;
        const row = document.querySelector<HTMLElement>('[data-line="180"]')!;
        const code = row.closest('pre')!;
        const link = row.querySelector('a')!;
        const outer = document.querySelector('#outer')!;
        return {
          outer: document.querySelector('#outer')!.scrollTop,
          page: window.scrollY,
          top: surface.scrollTop,
          focusLeft:
            link.getBoundingClientRect().left -
            code.getBoundingClientRect().left -
            code.clientLeft,
          focusRight:
            link.getBoundingClientRect().right -
            code.getBoundingClientRect().left -
            code.clientLeft -
            code.clientWidth,
          focusTop:
            link.getBoundingClientRect().top -
            Math.max(
              surface.getBoundingClientRect().top,
              outer.getBoundingClientRect().top,
              0,
            ),
          focusBottom:
            link.getBoundingClientRect().bottom -
            Math.min(
              surface.getBoundingClientRect().bottom,
              outer.getBoundingClientRect().bottom,
              window.innerHeight,
            ),
          center:
            row.getBoundingClientRect().top +
            row.getBoundingClientRect().height / 2 -
            surface.getBoundingClientRect().top -
            surface.clientHeight / 2,
        };
      });
      expect(errors).toEqual([]);
      expect(geometry.top).toBeGreaterThan(0);
      expect(Math.abs(geometry.center)).toBeLessThanOrEqual(2);
      expect(geometry.outer).toBe(before.outer);
      expect(geometry.page).toBe(before.page);
      expect(geometry.focusLeft).toBeGreaterThanOrEqual(0);
      expect(geometry.focusRight).toBeLessThanOrEqual(1);
      expect(geometry.focusTop).toBeGreaterThanOrEqual(0);
      expect(geometry.focusBottom).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: resolve(output, `${width}-${theme}-${wrap}-jump.png`),
      });
    } finally {
      await browser.close();
    }
  },
);

test.each([
  { authority: 'request', requested: 150, responseStart: undefined },
  { authority: 'response', requested: 350, responseStart: 250 },
])(
  'reveals the $authority-owned line before paint without scrolling ancestors',
  async ({ requested, responseStart }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
    import React, {useState,useLayoutEffect} from 'react';
    import {createRoot} from 'react-dom/client';
    import {FilePreviewPane} from './src-ui/src/workspace-panes/FilePreviewPane';
    window.returnedStart = ${responseStart ?? 'undefined'};
    function App(){
      const [open,setOpen]=useState(false);
      useLayoutEffect(()=>{if(open){const surface=document.querySelector('[data-station-performance-surface="workspace-file-preview"]');window.firstTop=surface.scrollTop;}},[open]);
      return <><button onClick={()=>setOpen(true)}>Open line</button><div id="outer" style={{height:300,overflow:'auto'}}><div style={{paddingTop:180,paddingBottom:500}}>{open&&<div style={{height:260,display:'flex',flexDirection:'column'}}><FilePreviewPane projectSlug="demo" stateKey="file-reveal" state={{version:'1.0',projectSlug:'demo',path:'notes.txt',lineRange:{start:${requested},end:${requested}},wrap:true}}/></div>}</div></div></>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `,
      [preview],
    );
    try {
      await page
        .getByRole('button', { name: 'Open line', exact: true })
        .click();
      expect(errors).toEqual([]);
      const geometry = await page.evaluate((line) => {
        const surface = document.querySelector<HTMLElement>(
          '[data-station-performance-surface="workspace-file-preview"]',
        )!;
        const row = document.querySelector<HTMLElement>(
          `[data-line="${line}"]`,
        )!;
        return {
          outer: document.querySelector('#outer')!.scrollTop,
          top: surface.scrollTop,
          rowTop:
            row.getBoundingClientRect().top -
            surface.getBoundingClientRect().top,
          rowBottom:
            row.getBoundingClientRect().bottom -
            surface.getBoundingClientRect().top,
          viewport: surface.clientHeight,
          center:
            row.getBoundingClientRect().top +
            row.getBoundingClientRect().height / 2 -
            surface.getBoundingClientRect().top -
            surface.clientHeight / 2,
        };
      }, responseStart ?? requested);
      expect(geometry.outer).toBe(0);
      if (responseStart === undefined) {
        expect(Math.abs(geometry.center)).toBeLessThanOrEqual(2);
        expect(await page.evaluate('window.firstTop')).toBeGreaterThan(0);
        expect(geometry.top).toBeGreaterThan(0);
      } else {
        // Both targets exist: a wrong preference for requested line 350
        // would scroll the response's first line 250 out of view.
        expect(geometry.top).toBe(0);
        expect(await page.evaluate('window.firstTop')).toBe(0);
        expect(geometry.rowTop).toBeGreaterThanOrEqual(0);
        expect(geometry.rowBottom).toBeLessThanOrEqual(geometry.viewport);
      }
    } finally {
      await browser.close();
    }
  },
);
