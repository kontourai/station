import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

// Exercise the chip, placement, Station fence, Project binding and reader together.
// The other Project deliberately has a file with the same name.
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {RegionShells} from './src-ui/src/app-shell/RegionShells';
import {LayoutChatPlacementContext} from './src-ui/src/app-shell/chat-placement';
import {ChatMarkdownAnchor} from './src-ui/src/components/chat/ChatMarkdownAnchor';
import {MarkdownLinkContext} from './src-ui/src/components/chat/MarkdownLinkContext';
import {AuthorityPersistenceContext} from './src-ui/src/contexts/AuthorityPersistenceContext';
import {KeyboardShortcutsProvider} from './src-ui/src/contexts/KeyboardShortcutsContext';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {PaneRelationsProvider,usePublishOpenerSelection} from './src-ui/src/contexts/PaneRelationsContext';
import {RegionModelProvider} from './src-ui/src/contexts/RegionModelContext';
const authority = {status:'verified', namespace:'test', observation:{environmentId:'station-a',principal:{kind:'human',id:'owner'},grant:{kind:'operator'}}};
const client = new QueryClient();
window.dock = 'camp';
function Chat() {
  usePublishOpenerSelection('chat-workspace','thread:trail');
  const [ambient,setAmbient]=React.useState(false);
  const [dock,setDock]=React.useState('camp');
  const link = {projectSlug:'camp',projectId:'camp-id',projectRoots:['/work/camp'],dockProjectSlug:dock,
    conversationId:'repair',threadId:'trail',openerLabel:'Repair plan',openPathInMain:null};
  return <div className="app app--with-sidebar">
    <div className="app__main">
      <header className="app-toolbar">Station</header>
      <main className="main-content"><div className="content-view">
        <div style={{padding:'1rem'}}><h2>Repair plan for the junctions</h2>
          <button onClick={()=>{window.dock='orchard';setDock('orchard')}}>Orchard dock</button>
          <button onClick={()=>{window.dock=null;setDock(null)}}>Clear dock</button>
          <button onClick={()=>setAmbient(true)}>Show dock</button>
          <p>Map handout for the north path</p>
          <MarkdownLinkContext.Provider value={link}>
            <p className="message">The <ChatMarkdownAnchor href="/work/camp/trail-notes.md">trail notes</ChatMarkdownAnchor> are ready.</p>
            <p className="message">See the <ChatMarkdownAnchor href="trail-notes.md">relative link</ChatMarkdownAnchor>.</p>
            <p className="message"><ChatMarkdownAnchor href="junction.md">junction</ChatMarkdownAnchor></p>
            <p className="message"><ChatMarkdownAnchor href="gone.md">old map</ChatMarkdownAnchor></p>
            <p className="message">Reviewed in <ChatMarkdownAnchor href="https://github.com/example/camp/pull/12">the bridge change</ChatMarkdownAnchor>.</p>
          </MarkdownLinkContext.Provider>
        </div>
      </div></main>
      <RegionShells chatFilesOnly={!ambient} />
    </div>
  </div>;
}
createRoot(document.getElementById('root')).render(
 <QueryClientProvider client={client}><KeyboardShortcutsProvider><NavigationProvider>
 <AuthorityPersistenceContext.Provider value={authority}><RegionModelProvider><PaneRelationsProvider>
 <LayoutChatPlacementContext.Provider value="center"><Chat/></LayoutChatPlacementContext.Provider>
 </PaneRelationsProvider></RegionModelProvider></AuthorityPersistenceContext.Provider>
 </NavigationProvider></KeyboardShortcutsProvider></QueryClientProvider>);
`;

const data: Plugin = {
  name: 'chat-file-data',
  setup(builder) {
    const sources: Record<string, string> = {
      ProjectsContext: `const projects=[{id:'camp-id',slug:'camp'},{id:'orchard-id',slug:'orchard'}];
       export const useScopedProjectsQuery=()=>({data:projects,isLoading:false,isError:false});
       export const useProjects=()=>({projects,isLoading:false,isConfirmedLoaded:true});export const useProject=()=>({project:undefined,isLoading:false});`,
      ApiBaseContext: `export const useApiBase=()=>({apiBase:'https://station.test'});export const useHostRequestAuthorityScope=()=>null;`,
      useDockProject: `export const useDockProject=()=>({projectSlug:window.dock,projectId:window.dock?window.dock+'-id':null,pending:false});`,
      resolvedWorkspacePaneCatalog: `export const useResolvedWorkspacePaneCatalog=()=>({entries:[]});`,
      PullRequestReviewPanel: `export const PullRequestReviewPanel=({target})=>'Review '+target.ref+' in '+target.project;`,
      'workspace-file-preview': `
       export function useProjectWorkspaceFilePreviewQuery(slug,{path}) {
         return {data:path==='gone.md'?{status:'missing',path}:
          {status:'ready',path,renderKind:'markdown',content:slug==='camp' && path==='junction.md'?'West gate':slug==='camp' && path==='trail-notes.md'?'Follow the blue signs to North Pier.':'Wrong Project',lineCount:1}};
       }
       export const useProjectWorkspaceFileChangesQuery=()=>({data:{state:'unchanged'}});
     `,
    };
    builder.onResolve(
      {
        filter:
          /(?:\/ProjectsContext|\/ApiBaseContext|\/useDockProject|\/resolvedWorkspacePaneCatalog|\/PullRequestReviewPanel|^@kontourai\/station-sdk\/workspace-file-preview)$/,
      },
      async (args) => {
        if (args.pluginData?.original) return;
        const real = await builder.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { original: true },
        });
        return {
          path: real.path,
          namespace: 'chat-file-data',
          pluginData: args.path.split('/').at(-1),
        };
      },
    );
    builder.onLoad({ filter: /.*/, namespace: 'chat-file-data' }, (args) => ({
      contents:
        'export * from ' +
        JSON.stringify(args.path) +
        ';' +
        sources[args.pluginData],
      resolveDir: process.cwd(),
    }));
  },
};

/** Full Chats, pressed as a person does: at the size and with the touch of one. */
const openChats = (width: number) =>
  scrollBrowserFixture(
    fixture,
    [data],
    {
      baseURL: 'https://station.test',
      viewport: { width, height: width === 390 ? 844 : 900 },
      isMobile: width === 390,
      hasTouch: width === 390,
    },
    async (page) => {
      await page.addInitScript(() => {
        window.history.replaceState({}, '', '/chats/repair');
      });
    },
  );

test.each([390, 1440])(
  'a pull request link in full Chats opens where a person sees it at %i',
  async (width) => {
    const phone = width === 390;
    const { page, browser, errors } = await openChats(width);
    try {
      page.setDefaultTimeout(6000);
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      const chip = page.getByRole('link', { name: /example\/camp|bridge/ });
      const review = page.getByText('Review 12 in camp', { exact: true });
      const press = () => (phone ? chip.tap() : chip.click());
      await press();
      await review.waitFor({ state: 'visible' });
      // Nothing lies over it: a press there reaches the review.
      await review.click({ trial: true });
      if (phone) {
        const back = page.getByRole('button', { name: /^Back/ });
        expect(await back.count()).toBe(1);
        await back.click();
        await review.waitFor({ state: 'hidden' });
        await chip.click({ trial: true });
        // The phone's own Back is the same way.
        await press();
        await review.waitFor({ state: 'visible' });
        await page.goBack();
      } else {
        const linkBox = (await chip.boundingBox())!;
        const reviewBox = (await review.boundingBox())!;
        expect(reviewBox.x).toBeGreaterThan(linkBox.x + linkBox.width);
        await page
          .getByRole('button', { name: /^(Hide|Close|Collapse)/ })
          .first()
          .click();
      }
      await review.waitFor({ state: 'hidden' });
      await chip.click({ trial: true });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90000,
);

test.each([
  { width: 1440, first: 'camp' },
  { width: 390, first: 'camp' },
  { width: 1440, first: 'orchard' },
  { width: 390, first: null },
])(
  'chat files are reachable at $width with $first in the dock',
  async ({ width, first }) => {
    const phone = width === 390;
    const { page, browser, errors } = await scrollBrowserFixture(
      fixture,
      [data],
      {
        baseURL: 'https://station.test',
        viewport: { width, height: phone ? 844 : 900 },
        isMobile: phone,
        hasTouch: phone,
      },
      async (page) => {
        await page.addInitScript(() => {
          window.history.replaceState({}, '', '/chats/repair');
        });
      },
    );
    try {
      page.setDefaultTimeout(6000);
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      for (const dock of first === 'camp'
        ? ['camp']
        : [first, first ? null : 'orchard']) {
        if (dock !== 'camp')
          await page
            .getByRole('button', { name: dock ? 'Orchard dock' : 'Clear dock' })
            .click();
        const chip = page.getByRole('link', {
          name: dock === 'orchard' ? 'relative link' : 'trail notes',
        });
        await chip.click();
        const text = page.getByText('Follow the blue signs to North Pier.', {
          exact: true,
        });
        await text.waitFor({ state: 'visible' });
        expect(
          await text.evaluate((el) => {
            const { left, top, width, height } = el.getBoundingClientRect();
            const hit = document.elementFromPoint(
              left + width / 2,
              top + height / 2,
            );
            return hit && el.contains(hit);
          }),
        ).toBe(true);
        await text.click({ trial: true });
        await expect
          .poll(() =>
            text.evaluate((el) =>
              el
                .closest('.workspace-file-preview')
                ?.contains(document.activeElement),
            ),
          )
          .toBe(true);
        const up = page.getByRole('button', { name: 'Up to Repair plan' });
        if (phone) {
          expect(await up.count()).toBe(0);
          expect(await page.locator('.related-pane-strip').count()).toBe(0);
          const more = page.getByRole('button', { name: 'More file actions' });
          await more.click();
          await page.getByText('Preview', { exact: true }).waitFor();
          const keep = page.getByText('Keep open', { exact: true });
          await keep.waitFor();
          if (first === 'camp') {
            await keep.click();
            await keep.waitFor({ state: 'hidden' });
          } else await page.keyboard.press('Escape');
          await page
            .getByRole('button', { name: 'Back to Repair plan' })
            .click();
        } else {
          expect(await up.isVisible()).toBe(true);
          const linkBox = await chip.boundingBox();
          const fileBox = await text.boundingBox();
          expect(fileBox!.x).toBeGreaterThan(linkBox!.x + linkBox!.width);
          await page.keyboard.press('Escape');
        }
        await text.waitFor({ state: 'hidden' });
        await expect
          .poll(() => chip.evaluate((el) => document.activeElement === el))
          .toBe(true);
      }
      const oldMap = page.getByRole('link', { name: 'old map' });
      await oldMap.click();
      const notice = page.getByText('This file is no longer in the Project.');
      await notice.waitFor();
      await expect
        .poll(() => oldMap.evaluate((el) => document.activeElement === el))
        .toBe(true);
      if (phone) {
        const strip = page
          .locator('.attached-notice__strip')
          .filter({ has: notice });
        const box = (await strip.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(
          (await oldMap.boundingBox())!.y,
        );
      }
      if (!phone && first === 'camp') {
        await page
          .getByRole('button', { name: 'Dismiss', exact: true })
          .click();
        await page.getByRole('button', { name: 'Show dock' }).click();
        await page.getByRole('link', { name: 'trail notes' }).click();
        const keep = page.getByRole('button', { name: 'Keep open' });
        await keep.click();
        await keep.waitFor({ state: 'hidden' });
        await page.getByRole('link', { name: 'junction' }).click();
        await page.getByText('West gate', { exact: true }).waitFor();
        const tab = page.getByRole('tab', { name: 'trail-notes.md' });
        await tab.click();
        await page
          .getByText('Follow the blue signs to North Pier.', { exact: true })
          .waitFor();
        expect(await tab.evaluate((el) => document.activeElement === el)).toBe(
          true,
        );
      } else {
        await page.keyboard.press('Escape');
        await notice.waitFor({ state: 'hidden', timeout: 1500 });
        expect(
          await oldMap.evaluate((el) => document.activeElement === el),
        ).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90000,
);
