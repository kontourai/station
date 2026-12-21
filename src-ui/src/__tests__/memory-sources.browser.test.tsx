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
    import {ContextInjectionDisclosure} from './src-ui/src/components/chat/ContextInjectionDisclosure';
    // The app header loads the shared phone field sizes. This fixture mounts the panel alone.
    import './src-ui/src/components/control-surfaces.css';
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
    window.mount = () => createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <main className="page page--full">
          <div style={{maxWidth:840}}><NavigationProvider><SearchPanel /></NavigationProvider></div>
          <div id="agent" style={{maxWidth:350}}>
            <StandingAgentInspector scope={scope} agent={agent} peers={[]} onDirty={()=>{}} onDelete={()=>{}} />
          </div>
          <div style={{maxWidth:350}}><NavigationProvider>
            <ContextInjectionDisclosure contextInjection={{
              memoryBrief:{entries:2,approxTokens:32},
              knowledge:{sources:['guide.md'],chunkCount:1,omittedSources:0,approxTokens:46},
            }}/>
          </NavigationProvider></div>
        </main>
      </QueryClientProvider>);
  `);
  try {
    await page.addStyleTag({
      content: ['../index.css', '../components/control-surfaces.css']
        .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
        .join('\n'),
    });
    const rootId = 'root:project-atlas';
    await page.route('**/api/knowledge/capabilities', (route) =>
      route.fulfill({
        json: { success: true, data: { canManageSources: true } },
      }),
    );
    const sources = [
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
    ];
    let connected = false;
    await page.route('**/api/knowledge/roots', (route) => {
      if (route.request().method() === 'POST') {
        connected = true;
        return route.fulfill({ json: { success: true, data: sources[1] } });
      }
      return route.fulfill({
        json: { success: true, data: connected ? sources : [] },
      });
    });
    const excerpt =
      'Review prerequisites before a release. Verify approvals, the recovery plan and rollback ticket ATLAS-1187 before release.';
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
              excerpt,
            },
          ],
        },
      }),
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
    const create = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        request.url().endsWith('/api/knowledge/roots'),
    );
    await page.getByRole('button', { name: 'Start notes' }).click();
    expect((await create).postDataJSON()).toEqual({
      scope: { kind: 'personal' },
      adapterId: 'kit-default-store',
    });
    await setup.waitFor({ state: 'hidden' });
    const add = page
      .locator('#agent')
      .getByRole('button', { name: 'Add note' });
    const search = page.getByRole('searchbox');
    const personalAdd = page
      .getByRole('region', { name: 'Search sources' })
      .getByRole('button', { name: 'Add note' });
    const picker = page.getByLabel('Knowledge source');
    const methodPicker = page.getByLabel('Search method');
    expect(await picker.locator('option:checked').textContent()).toBe(
      'All sources (2)',
    );
    expect(await methodPicker.inputValue()).toBe('local');
    for (const width of [320, 390, 550, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const scale of ['0.9', '1.25', '1']) {
        await page.evaluate((scale) => {
          document.documentElement.dataset.density =
            scale === '1' ? 'comfortable' : 'compact';
          document.documentElement.style.setProperty('--st-font-scale', scale);
        }, scale);
        await personalAdd.click({ trial: true });
        const action = (await personalAdd.boundingBox())!;
        expect(action.y).toBe((await search.boundingBox())!.y);
        expect(action.height).toBeGreaterThanOrEqual(44);
        expect(action.x + action.width).toBeLessThanOrEqual(width);
        expect((await picker.boundingBox())!.y).toBe(
          (await methodPicker.boundingBox())!.y,
        );
        if (width <= 390) {
          expect(
            await search.evaluate((el) =>
              parseFloat(getComputedStyle(el).fontSize),
            ),
          ).toBeGreaterThanOrEqual(16);
        }
        const available = await picker.evaluate((el) => {
          const style = getComputedStyle(el);
          const canvas = document.createElement('canvas').getContext('2d')!;
          canvas.font = style.font;
          return (
            el.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight) -
            canvas.measureText(
              (el as HTMLSelectElement).selectedOptions[0].text,
            ).width
          );
        });
        expect(
          available,
          `source label at ${width}px × ${scale}`,
        ).toBeGreaterThanOrEqual(0);
      }
    }
    const openGraph = page.getByRole('button', { name: 'Graph', exact: true });
    const graph = page.getByRole('region', { name: 'Source graph' });
    const graphSource = graph.getByLabel('Graph source');
    const titles = [
      'Launch checklist',
      'Rollback plan',
      'On-call rota',
      'Design review',
      'Release notes',
      'Support handoff',
      'Operations',
    ];
    const nodes = titles.map((title, i) => ({
      id: `n${i}`,
      title,
      agent: 'station.personal-notes',
      updatedAt: '2026-12-01T12:00:00Z',
      type: 'raw',
      category: 'notes',
    }));
    const edges = [
      { source: 'n0', target: 'n1', kind: 'related' },
      { source: 'n2', target: 'n0', kind: 'source', label: 'Schedule' },
    ];
    const reads: string[] = [];
    await page.route('**/api/knowledge/roots/*/graph*', (route) => {
      const url = new URL(route.request().url());
      reads.push(url.searchParams.get('expectedRegistrationId') ?? '');
      return route.fulfill({
        json: {
          success: true,
          data: {
            nodes,
            edges,
            partial: reads.length === 3,
            edgesTruncated: reads.length === 3,
            registrationId: 'personal-revision',
          },
        },
      });
    });
    await page.route('**/api/knowledge/roots/*/records', (route) => {
      const note = route.request().postDataJSON();
      const record = { ...note, id: 'saved', agent: note.provenance.agent };
      if (nodes.length > titles.length)
        return route.fulfill({
          json: { success: true, data: { ...record, id: 'outside' } },
        });
      nodes.push(record);
      edges.push({
        source: 'saved',
        target: note.links[0].target_id,
        kind: note.links[0].kind,
      });
      return route.fulfill({ json: { success: true, data: record } });
    });
    await search.fill('keep this query');
    await openGraph.press('Enter');
    await graph.getByRole('button', { name: /Personal Station notes/ }).click();
    const launch = graph.getByRole('button', { name: /Launch checklist/ });
    await launch.waitFor();
    expect(reads).toEqual(['personal-revision']);
    await graph.getByRole('button', { name: 'Next nodes' }).click();
    await graph.getByText('Support handoff').waitFor();
    await graph.getByRole('button', { name: 'Previous nodes' }).click();
    const find = graph.getByRole('searchbox');
    await find.fill('on-call');
    expect(await launch.count()).toBe(0);
    await find.fill('');
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        document.body.dataset.theme = theme;
      }, theme);
      for (const width of [320, 390, 840]) {
        await page.setViewportSize({ width, height: 900 });
        const header = (await graph
          .getByRole('heading', { name: 'Source graph' })
          .boundingBox())!;
        const toggle = (await graph
          .getByRole('button', { name: 'Search', exact: true })
          .boundingBox())!;
        expect(
          Math.abs(header.y + header.height / 2 - toggle.y - toggle.height / 2),
        ).toBeLessThan(2);
        await launch.click({ trial: true });
        expect(
          await graph.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await graph.screenshot({
          path: resolve(`.surface/memory-sources/graph-${theme}-${width}.png`),
        });
        await launch.press('Enter');
        const linked = graph.getByRole('button', { name: 'Add linked note' });
        await linked.click({ trial: true });
        for (const item of [
          linked,
          graph.getByRole('button', { name: /Rollback plan Links to/ }),
          graph.getByRole('button', {
            name: /On-call rota Source for · Schedule/,
          }),
        ]) {
          const box = (await item.boundingBox())!;
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        await graph.screenshot({
          path: resolve(`.surface/memory-sources/links-${theme}-${width}.png`),
        });
        await graph.getByRole('button', { name: 'All records' }).click();
      }
    }
    await launch.click();
    await graph.getByRole('button', { name: /Rollback plan/ }).press('Enter');
    await graph.getByText('1 link', { exact: true }).waitFor();
    await graph.getByRole('button', { name: 'Add linked note' }).click();
    expect(await graphSource.isDisabled()).toBe(true);
    expect(
      await graph
        .getByRole('button', { name: 'Search', exact: true })
        .isDisabled(),
    ).toBe(true);
    await graph.getByLabel('Title', { exact: true }).fill('Revert steps');
    await graph
      .getByLabel('Note', { exact: true })
      .fill('See the rollback owner.');
    const posted = page.waitForRequest('**/api/knowledge/roots/*/records');
    await graph.getByRole('button', { name: 'Save note' }).click();
    expect((await posted).postDataJSON()).toMatchObject({
      expectedRegistrationId: 'personal-revision',
      links: [{ target_id: 'n1', kind: 'related' }],
    });
    await graph.getByText('Revert steps', { exact: true }).waitFor();
    await graph
      .getByRole('button', { name: /Rollback plan Links to/ })
      .waitFor();
    expect(reads).toEqual(['personal-revision', 'personal-revision']);
    await graph.getByRole('button', { name: 'Add linked note' }).click();
    await graph.getByLabel('Title', { exact: true }).fill('Extra note');
    await graph
      .getByLabel('Note', { exact: true })
      .fill('Beyond the scan limit.');
    await graph.getByRole('button', { name: 'Save note' }).click();
    await graph.getByText('Note saved outside the current graph.').waitFor();
    await graph
      .getByText(/Partial graph · Showing the first 3 links/)
      .waitFor();
    await graphSource.selectOption({
      label: 'atlas · Release notes and rollout checklists',
    });
    await graph.getByText("Couldn't load graph").waitFor();
    expect(await graph.getByText('Revert steps').count()).toBe(0);
    expect(reads.at(-1)).toBe('project-revision');
    await graph.getByRole('button', { name: 'Search', exact: true }).click();
    expect(await search.inputValue()).toBe('keep this query');
    await picker.selectOption({ label: 'All sources (2)' });
    await picker.selectOption({ label: 'Personal' });
    await methodPicker.selectOption('hybrid');
    await page.getByText('Your query goes to the search model.').waitFor();
    await picker.selectOption({
      label: 'atlas · Release notes and rollout checklists',
    });
    await personalAdd.waitFor({ state: 'hidden' });
    await picker.selectOption({ label: 'All sources (2)' });
    expect(await methodPicker.inputValue()).toBe('local');
    await search.fill('atlas-1187');
    const submitted = page.waitForRequest('**/api/knowledge/index/search');
    await search.press('Enter');
    expect((await submitted).postDataJSON()).toEqual({
      query: 'atlas-1187',
      rootIds: [rootId, 'root:personal'],
      localRegistrationId: ['project-revision', 'personal-revision'],
      topK: 10,
    });
    const result = page
      .locator('summary')
      .filter({ hasText: 'Deployment checklist' });
    await result.waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const preview = result.locator('p');
      expect(await preview.getByText(/Review prerequisites/).isVisible()).toBe(
        false,
      );
      const line = (await preview.boundingBox())!;
      const match = (await preview.locator('mark').boundingBox())!;
      expect(match.x + match.width).toBeLessThanOrEqual(line.x + line.width);
      expect(line.height).toBeLessThan(match.height * 2);
      expect(line.x + line.width).toBeLessThanOrEqual(width);
    }
    const context = page.getByRole('button', {
      name: /Added context · 2 items.*Private memory.*Project sources/,
    });
    await page.setViewportSize({ width: 320, height: 1100 });
    await context.press('Enter');
    const controls = page.getByRole('group', { name: 'Context controls' });
    for (const name of ['Manage memories', 'Search sources']) {
      const link = controls.getByRole('button', { name });
      await link.click({ trial: true });
      const box = (await link.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    await context.press('Space');
    expect(await controls.count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 1100 });
    await page.screenshot({
      path: resolve('.surface/memory-sources/compact-390.png'),
    });
    await result.press('Enter');
    expect(await result.getByText(/Review prerequisites/).isVisible()).toBe(
      true,
    );
    expect(await result.locator('p').textContent()).toBe(excerpt);
    expect(await page.locator('summary').textContent()).toContain(
      'atlas · Release notes and rollout checklists',
    );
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
          personalAdd,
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
