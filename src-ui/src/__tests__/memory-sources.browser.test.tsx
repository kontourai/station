import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

test('source results and Standing Agent notes fit narrow panes with keyboard and pointer controls', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {KnowledgeSearchPanel,useKnowledgeSources} from './src-ui/src/views/KnowledgeSearchPanel';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import './src-ui/src/views/KnowledgeConnectionView.css';
    import {StandingAgentInspector} from './src-ui/src/views/standing-agents/StandingAgentInspector';
    import './src-ui/src/views/standing-agents/standing-agents.css';
    import './src-ui/src/views/editor-layout.css';
    import './src-ui/src/components/editor-controls.css';
    const scope = {apiBase:location.origin,authorityKey:'owner',isCurrent:()=>true};
    function SearchPanel() {
      return <KnowledgeSearchPanel sources={useKnowledgeSources(scope)} indexReady />;
    }
    setClientCredentialResolver(()=>({origin:scope.apiBase,requestAuthority:scope}));
    const agent={id:'morning',name:'Morning brief',agentSlug:'station',host:{kind:'local'},
      instructions:'Summarize overnight changes.',memory:[],home:{started:false},channels:[]};
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    window.refresh = () => client.invalidateQueries();
    window.mount = () => createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <main className="page page--full">
          <div style={{maxWidth:840}}><NavigationProvider><SearchPanel /></NavigationProvider></div>
          <div style={{maxWidth:350}}>
            <StandingAgentInspector scope={scope} agent={agent} peers={[]} onDirty={()=>{}} onDelete={()=>{}} />
          </div>
        </main>
      </QueryClientProvider>);
  `);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const rootId = 'root:project-atlas';
    await page.route('**/api/knowledge/roots', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              id: rootId,
              scope: { kind: 'project', projectSlug: 'atlas' },
              registrationId: 'project-revision',
              displayName: 'Release notes and rollout checklists',
              adapterId: 'kit-default-store',
              storeRoot: '/atlas',
              createdAt: '2026-01-01T00:00:00Z',
            },
            {
              id: 'root:personal',
              scope: { kind: 'personal' },
              registrationId: 'personal-revision',
              displayName: 'Personal',
              adapterId: 'kit-default-store',
              storeRoot: '/notes',
              createdAt: '2026-01-01T00:00:00Z',
            },
          ],
        },
      }),
    );
    await page.route('**/api/knowledge/index/search', (route) =>
      route.fulfill({
        json: {
          success: true,
          index: { mode: 'local' },
          data: [
            {
              rootId,
              recordId: 'rollback-steps',
              title: 'Deployment checklist',
              excerpt: 'Check rollback ticket ATLAS-1187 before release.',
            },
          ],
        },
      }),
    );
    await page.route(
      '**/api/knowledge/roots',
      (route) => route.fulfill({ json: { success: true, data: [] } }),
      { times: 1 },
    );
    await page.evaluate(() => (window as unknown as { mount(): void }).mount());
    const setup = page.getByRole('link', { name: 'Connect a source' });
    const heading = page.getByRole('heading', { name: 'Search sources' });
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await setup.click({ trial: true });
      const title = (await heading.boundingBox())!;
      const link = (await setup.boundingBox())!;
      expect(link.x).toBeGreaterThan(title.x + title.width);
      expect(
        Math.abs(link.y + link.height / 2 - title.y - title.height / 2),
      ).toBeLessThan(2);
      expect(link.x + link.width).toBeLessThanOrEqual(width);
      if (width <= 390) expect(link.height).toBeGreaterThanOrEqual(44);
    }
    await page.evaluate(() =>
      (window as unknown as { refresh(): Promise<void> }).refresh(),
    );
    await setup.waitFor({ state: 'hidden' });
    const add = page.getByRole('button', { name: 'Add note' });
    const search = page.getByRole('searchbox');
    const personalAdd = page
      .getByRole('search', { name: 'Search this source' })
      .getByRole('button', { name: 'Add note' });
    await page.getByLabel('Search method').selectOption('indexed');
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await personalAdd.click({ trial: true });
      const action = (await personalAdd.boundingBox())!;
      expect(action.y).toBe((await search.boundingBox())!.y);
      expect(action.height).toBeGreaterThanOrEqual(44);
      expect(action.x + action.width).toBeLessThanOrEqual(width);
    }
    await page.getByLabel('Knowledge source').selectOption({
      label: 'atlas · Release notes and rollout checklists',
    });
    await personalAdd.waitFor({ state: 'hidden' });
    await search.fill('atlas-1187');
    await search.press('Enter');
    await page.getByText('Deployment checklist').click();
    const sourceIds = page.getByRole('button', { name: 'Source IDs' });
    expect(await page.getByText('rollback-steps').count()).toBe(0);
    await sourceIds.click();
    await page.getByText('rollback-steps').waitFor();
    await sourceIds.click();
    await add.click();
    const note = page.getByRole('textbox', {
      name: 'Memory note 1',
      exact: true,
    });
    expect(await note.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await note.fill('Summaries use Mountain time.');
    for (const theme of ['dark', 'light']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        document.body.dataset.theme = value;
      }, theme);
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1100 });
        const title = (await page
          .getByRole('heading', { name: 'Memory', exact: true })
          .boundingBox())!;
        const button = (await add.boundingBox())!;
        expect(button.x).toBeGreaterThan(title.x + title.width);
        expect(
          Math.abs(button.y + button.height / 2 - title.y - title.height / 2),
        ).toBeLessThan(2);
        const method = (await page.getByLabel('Search method').boundingBox())!;
        const input = (await search.boundingBox())!;
        const source = (await page
          .getByLabel('Knowledge source')
          .boundingBox())!;
        expect(method.y).toBe(source.y);
        expect((await page.locator('summary').boundingBox())!.x).toBe(source.x);
        if (width === 1440) expect(source.y).toBe(input.y);
        for (const item of [
          add,
          note,
          page.getByRole('button', { name: 'Remove memory note 1' }),
          search,
          page.getByLabel('Search method'),
          page.getByLabel('Knowledge source'),
          page.getByRole('button', { name: 'Copy citation' }),
          sourceIds,
        ]) {
          const box = (await item.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          if (width === 390)
            expect(box.height, item.toString()).toBeGreaterThanOrEqual(44);
          await item.click({ trial: true });
        }
        await note.focus();
        await page.screenshot({
          path: resolve(`.surface/memory-sources/${theme}-${width}.png`),
        });
      }
    }
    await page.getByRole('button', { name: 'Remove memory note 1' }).click();
    expect(await add.evaluate((el) => document.activeElement === el)).toBe(
      true,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
