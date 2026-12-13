import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// Query fixtures exercise production controls and layout, without claiming API persistence.
const fixtures: Plugin = {
  name: 'project-settings-data',
  setup(builder) {
    const modules: Record<string, string> = {
      '@kontourai/station-sdk': `
        export const telemetry={track:()=>{}}; export const layoutCatalogErrorReason=()=>undefined;
        const project={id:'demo-id',slug:'demo',name:'Demo project',workingDirectory:'/home/developer/projects/station',description:'A workspace for product development'};
        const agents=[{slug:'builder',name:'Builder'},{slug:'reviewer',name:'Reviewer'}];
        const query=data=>({data,isLoading:false,isError:false,refetch:()=>{}});
        const mutation=()=>({isPending:false,isError:false,mutate:()=>{},mutateAsync:async()=>project});
        export const useUpdateProjectMutation=mutation,useDeleteProjectMutation=mutation,
          useKnowledgeBulkDeleteMutation=mutation,useKnowledgeDeleteMutation=mutation,
          useKnowledgeSaveMutation=mutation,useKnowledgeScanMutation=mutation,
          useMigratePreIndexKnowledgeMutation=mutation,useApplyProjectLayoutMutation=mutation,
          useDeleteProjectLayoutMutation=mutation,useProjectLifecycleMutation=mutation,
          useSetProjectPullRequestWatchMutation=mutation;
        export const usePatchNotificationPreferencesMutation=()=>({
          ...mutation(),mutateAsync:async({perProject})=>{
            document.documentElement.dataset.fixtureNotification=perProject['demo-id'];
          },
        });
        export const useNotificationPreferencesQuery=()=>query({perProject:{}});
        export const useBoardAvailabilityQuery=()=>query(undefined);
        export const useProjectDeletionPreviewQuery=()=>query(undefined);
        export const usePullRequestContextQuery=()=>query({available:false,reason:'The project has no repository connection.'});
        export const useProjectIconCandidatesQuery=()=>query([]),useModelConnectionsQuery=()=>query([]),
          useEngineConnectionsQuery=()=>query([]),useAgentsQuery=()=>query(agents),
          useProjectLayoutsQuery=()=>query([{id:'code',slug:'code',name:'Coding',type:'coding'}]),
          useAvailableProjectLayoutsQuery=()=>query([]),useKnowledgeDocsQuery=()=>query([{id:'readme',filename:'README.md',chunkCount:4}]),
          useKnowledgeStatusQuery=()=>query({totalChunks:4,documentCount:1}),
          useIntegrationsQuery=()=>query([]),useKnowledgeRootsQuery=()=>query([]),
          useFeaturePreviewsQuery=()=>query([{id:'stale-project-checkout',enabled:true},{id:'project-overview',enabled:true},{id:'project-coordination',enabled:true}]);
        // #4518: the managed policy read every approval picker imports
        // (ManagedPolicyContext); this host has none.
        export const useManagedPolicyStatusQuery=()=>query({state:'none'});
      `,
      ConfigContext:
        'export const useConfig=()=>({defaultApprovalMode:"ask"});',
      ApiBaseContext:
        'export const useHostRequestAuthorityScope=()=>({apiBase:"http://station.test",authorityKey:"fixture"}); export const useApiBase=()=>({apiBase:"http://station.test"});',
      ProjectsContext: `const project={id:'demo-id',slug:'demo',name:'Demo project',workingDirectory:'/home/developer/projects/station',description:'A workspace for product development'}; export const useScopedProjectQuery=()=>({data:project}); export const useScopedProjectChatDefaultsQuery=()=>({data:undefined}); export const useScopedProjectCheckoutFreshnessQuery=()=>({data:{version:'station.project-checkout-freshness/v1',status:'stale',staleBecause:['commits'],thresholds:{commits:50,days:3},branch:'main',upstream:'origin/main',behind:183,ahead:0,upstreamFetchedAt:new Date(Date.now()-2*86400000).toISOString(),updateCommand:'git -C /home/developer/projects/station pull --ff-only',checkedAt:new Date().toISOString()},error:null,isFetching:false,refetch:async()=>{}});`,
      AgentsContext: 'export const useAgents=()=>[];',
      useShowSurface: 'export const useShowSurface=()=>()=>{};',
      useDevicePresentation:
        'export const useDevicePresentation=()=>({hostName:"Kontour",deviceClass:"desktop"});',
      useKeyboardShortcut: 'export const useKeyboardShortcut=()=>{};',
      PathAutocomplete: `import React from 'react';export const PathAutocomplete=({id,value,onChange,className})=><input id={id} className={className} value={value} onChange={e=>onChange(e.target.value)}/>;`,
      ModelSelector: `import React from 'react';export const ModelSelector=({value,disabled})=><input aria-label="Default model" value={value} disabled={disabled} readOnly/>;`,
      EnvironmentPicker: `import React from 'react';export const EnvironmentPicker=()=> <p>Current Station</p>;`,
      ProjectSourcesSection: `import React from 'react';export const ProjectSourcesSection=()=> <section id="section-resources" className="page-section"><h2>Sources</h2><p>Source administration is covered by its own tests.</p></section>;`,
      AccessSection: `import React from 'react';export const AccessSection=()=> <section id="section-access" className="page-section"><h2>People and access</h2></section>;`,
      ProjectSchedulesSection: `import React from 'react';export const ProjectSchedulesSection=()=> <section id="section-schedules" className="page-section"><h2>Schedules</h2><p>Project schedules are covered by their own tests.</p></section>;`,
    };
    builder.onResolve({ filter: /./ }, (args) => {
      const key =
        args.path in modules ? args.path : args.path.split('/').at(-1)!;
      return key in modules
        ? { path: key, namespace: 'settings-fixtures' }
        : undefined;
    });
    builder.onLoad(
      { filter: /.*/, namespace: 'settings-fixtures' },
      (args) => ({
        contents: modules[args.path],
        loader: 'tsx',
        resolveDir: process.cwd(),
      }),
    );
  },
};

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
createRoot(document.getElementById('root')).render(<NavigationProvider><DialogHistoryHostBoundary><div style={{position:'fixed',inset:0,height:'calc(100dvh - 72px)',display:'flex',flexDirection:'column',overflow:'visible','--dock-bottom-clearance':'72px'}}><ProjectSettingsView slug="demo"/></div></DialogHistoryHostBoundary></NavigationProvider>);
`;

test('phone Memory keeps its header in place while the last note scrolls above the dock', async () => {
  const memoryFixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
    import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
    setClientCredentialResolver(() => ({
      origin: 'http://station.test',
      requestAuthority: {
        apiBase: 'http://station.test',
        authorityKey: 'fixture',
        isCurrent: () => true,
      },
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <NavigationProvider>
          <DialogHistoryHostBoundary>
            <main className="main-content" style={{ height: '100dvh', '--dock-slot-size': '53px' }}>
              <div className="content-view">
                <div className="route-transition"><ProjectSettingsView slug="demo" /></div>
              </div>
              <div data-testid="fixture-dock" style={{
                position: 'fixed', inset: 'auto 0 0', height: 'var(--dock-bottom-clearance)', zIndex: 9200,
              }}>Inbox</div>
            </main>
          </DialogHistoryHostBoundary>
        </NavigationProvider>
      </QueryClientProvider>
    );
  `;
  const { browser, page, errors } = await scrollBrowserFixture(
    memoryFixture,
    [fixtures],
    {
      viewport: { width: 390, height: 680 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    },
    async (browserPage) => {
      await browserPage.route(
        'http://station.test/api/projects/demo/memory',
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                notes: ['First note', 'Second note', 'Third note'].map(
                  (title, index) => ({
                    id: String(index),
                    title,
                    updatedAt: '2026-11-17T00:00:00Z',
                    updatedBy: { kind: 'person', label: 'Project owner' },
                  }),
                ),
              },
            },
          }),
      );
    },
  );
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(resolve(import.meta.dirname, '../index.css')) +
        resolveCssImports(
          resolve(import.meta.dirname, '../app-shell/route-transition.css'),
        ),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    await page
      .getByLabel('Project settings section', { exact: true })
      .selectOption('memory');
    const edit = page.getByRole('button', { name: 'Edit note: Third note' });
    const remove = page.getByRole('button', {
      name: 'Delete note: Third note',
    });
    await edit.waitFor();
    const heading = page.getByRole('heading', {
      name: 'Demo project',
      exact: true,
    });
    const pane = page.locator('.project-settings__body');
    const dock = page.getByTestId('fixture-dock');
    const dockTop = (await dock.boundingBox())!.y;
    const headingTop = (await heading.boundingBox())!.y;
    const paneBox = (await pane.boundingBox())!;
    expect(paneBox.y + paneBox.height).toBeLessThanOrEqual(dockTop);
    const hittableAboveDock = (control: typeof edit) =>
      control.evaluate((element, boundary) => {
        const { left, top, width, height, bottom } =
          element.getBoundingClientRect();
        return (
          bottom <= boundary &&
          element.contains(
            document.elementFromPoint(left + width / 2, top + height / 2),
          )
        );
      }, dockTop);
    await pane.hover();
    await page.mouse.wheel(0, 1000);
    await expect.poll(() => hittableAboveDock(edit)).toBe(true);
    expect(await hittableAboveDock(remove)).toBe(true);
    expect((await heading.boundingBox())!.y).toBeCloseTo(headingTop, 0);
    await page.mouse.wheel(0, -1000);
    await expect
      .poll(() => pane.evaluate((element) => element.scrollTop))
      .toBe(0);
    await page
      .getByRole('button', { name: 'Delete note: Second note' })
      .focus();
    await page.keyboard.press('Tab');
    expect(
      await edit.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    expect(await hittableAboveDock(edit)).toBe(true);
    await page.keyboard.press('Tab');
    expect(
      await remove.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    expect(await hittableAboveDock(remove)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('project settings remain usable above the dock at phone and desktop widths in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    fixtures,
  ]);
  page.setDefaultTimeout(5000);
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    await page.addStyleTag({
      content:
        'html,body,#root{height:100%;margin:0;overflow:hidden}*,*::before,*::after{box-sizing:border-box}',
    });
    const out = resolve('.kontourai/project-settings-audit');
    mkdirSync(out, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('workspace');
        else
          await page
            .getByRole('link', { name: 'Workspace', exact: true })
            .click();
        await page
          .locator('#section-workspace')
          .evaluate((element) => element.focus({ preventScroll: true }));
        expect(
          await page.getByRole('textbox', { name: 'Name *' }).count(),
        ).toBe(0);
        // Before any animation settles: the previous pass ended on Danger
        // zone, and a fading fill read as a second selected tab.
        expect(
          await page
            .getByRole('link', {
              name: 'Danger zone',
              exact: true,
              includeHidden: true,
            })
            .evaluate((element) => getComputedStyle(element).backgroundColor),
        ).toBe('rgba(0, 0, 0, 0)');
        // The stale checkout warning renders in the Workspace section.
        await page
          .locator('#section-workspace')
          .getByTestId('project-checkout-stale')
          .waitFor();
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        await page.locator('.project-settings__body').evaluate((element) => {
          element.scrollTop = 0;
          for (
            let parent = element.parentElement;
            parent;
            parent = parent.parentElement
          )
            parent.scrollTop = 0;
        });
        await page.mouse.move(0, 0);
        await page.evaluate(() =>
          Promise.all(
            document.getAnimations().map((animation) => animation.finished),
          ),
        );
        const nav = page.getByRole('navigation', {
          name: 'Project settings sections',
          includeHidden: true,
        });
        expect(await nav.locator('[aria-current="location"]').count()).toBe(1);
        expect(
          await nav
            .getByRole('link', {
              name: 'Workspace',
              exact: true,
              includeHidden: true,
            })
            .getAttribute('aria-current'),
        ).toBe('location');
        const leafLines = await page
          .locator('.project-settings__identity-path .station-path__value')
          .last()
          .evaluate((element) => {
            const walker = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
            );
            let last: Node | null = null;
            while (walker.nextNode()) last = walker.currentNode;
            if (!last?.textContent?.endsWith('station'))
              throw new Error('Expected fixture path leaf');
            const range = document.createRange();
            range.setStart(last, last.textContent.length - 7);
            range.setEnd(last, last.textContent.length);
            return new Set(Array.from(range.getClientRects(), (rect) => rect.y))
              .size;
          });
        expect(leafLines).toBe(1);
        await page.screenshot({ path: `${out}/${width}-${theme}.png` });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const windowScroll = await page.evaluate(() => window.scrollY);
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('basic-info');
        else
          await page
            .getByRole('link', { name: 'Basic info', exact: true })
            .click();
        expect(await page.evaluate(() => window.scrollY)).toBe(windowScroll);
        expect(await page.locator('#section-workspace').isVisible()).toBe(
          false,
        );
        const name = page.getByRole('textbox', { name: 'Name *' });
        const save = page.getByRole('button', {
          name: 'Save',
          exact: true,
        });
        const header = page.locator('.detail-header');
        const cleanHeader = await header.boundingBox();
        expect(await save.isVisible()).toBe(false);
        await name.fill('Unsaved project title');
        await save.waitFor();
        expect((await header.boundingBox())?.height).toBe(cleanHeader?.height);
        const icon = await page
          .getByRole('button', { name: 'Choose project icon' })
          .boundingBox();
        expect(icon!.width).toBeGreaterThanOrEqual(44);
        expect(icon!.height).toBeGreaterThanOrEqual(44);
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('agents');
        else
          await page.getByRole('link', { name: 'Agents', exact: true }).click();
        expect(await name.isVisible()).toBe(false);
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('overview');
        else
          await page
            .getByRole('link', {
              name: 'Overview and notifications',
              exact: true,
            })
            .click();
        await page
          .getByRole('combobox', { name: 'Notify me', exact: true })
          .selectOption('all');
        expect(
          await page.locator('html').getAttribute('data-fixture-notification'),
        ).toBe('all');
        expect(await save.isVisible()).toBe(true);
        await page.getByRole('button', { name: 'Back to project' }).click();
        const discardDraft = page.getByRole('dialog', {
          name: 'Unsaved Changes',
        });
        await discardDraft.getByRole('button', { name: 'Cancel' }).click();
        expect(await save.isVisible()).toBe(true);

        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('basic-info');
        else
          await page
            .getByRole('link', { name: 'Basic info', exact: true })
            .click();
        expect(await name.inputValue()).toBe('Unsaved project title');
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('agents');
        else
          await page.getByRole('link', { name: 'Agents', exact: true }).click();
        const agent = page.getByRole('checkbox', {
          name: /Make Builder available/,
        });
        await page.locator('label[for="project-agent-builder"]').click();
        expect(await agent.isChecked()).toBe(false);
        await page.locator('label[for="project-agent-builder"]').click();
        await save.press('Enter');
        await save.waitFor({ state: 'hidden' });
        expect(
          await page
            .getByRole('button', { name: 'Back to project' })
            .evaluate((element) => element === document.activeElement),
        ).toBe(true);
        await page.screenshot({ path: `${out}/agents-${width}-${theme}.png` });
        for (const [key, sectionName, labels] of [
          [
            'overview',
            'Overview and notifications',
            [
              ['Resolve idle Tasks', /Moves an Idle Task to Resolved/],
              ['Notify me', /Nothing is sent to a device/],
            ],
          ],
          [
            'new-chat',
            'New chats',
            [
              [
                'Starting model',
                /AI model above|Agent’s own model|starting model/,
              ],
              ['Starting approval mode', /approval mode below/],
              ['Set approval mode', /Full access requires permission/],
            ],
          ],
        ] as const) {
          if (width <= 768)
            await page
              .getByLabel('Project settings section', { exact: true })
              .selectOption(key);
          else
            await page
              .getByRole('link', { name: sectionName, exact: true })
              .click();

          for (const [label, hint] of labels) {
            const choice = page.getByRole('combobox', {
              name: label,
              exact: true,
            });
            await page
              .locator('label')
              .filter({ hasText: new RegExp(`^${label}$`) })
              .click();
            expect(
              await choice.evaluate(
                (element) => document.activeElement === element,
              ),
            ).toBe(true);
            expect(
              await choice.evaluate((element) => {
                const id = element.getAttribute('aria-describedby');
                const description = id ? document.getElementById(id) : null;
                return description?.textContent;
              }),
            ).toMatch(hint);
            await choice.scrollIntoViewIfNeeded();
            const measure = () =>
              choice.evaluate((element) => {
                const box = element.getBoundingClientRect();
                const chevron =
                  element.nextElementSibling?.getBoundingClientRect();
                if (!chevron) throw new Error('Expected an inset chevron');
                return {
                  appearance: getComputedStyle(element).appearance,
                  start: chevron.left - box.left,
                  end: box.right - chevron.right,
                  width: chevron.width,
                  hits44: [-21, 21].every(
                    (offset) =>
                      document.elementFromPoint(
                        box.x + box.width / 2,
                        box.y + box.height / 2 + offset,
                      ) === element,
                  ),
                };
              });
            const ltr = await measure();
            expect(ltr.appearance).toBe('none');
            expect(ltr.end).toBeGreaterThan(8);
            expect(ltr.width).toBeGreaterThan(8);
            if (width <= 768) expect(ltr.hits44).toBe(true);
            await page.evaluate(() => {
              document.documentElement.dir = 'rtl';
            });
            expect((await measure()).start).toBeCloseTo(ltr.end, 0);
            await page.evaluate(() => {
              document.documentElement.dir = '';
            });
          }
        }

        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('danger');
        else
          await page
            .getByRole('link', { name: 'Danger zone', exact: true })
            .click();
        const remove = page.getByRole('button', {
          name: 'Delete Project',
          exact: true,
        });
        await page.locator('.project-settings__body').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        const bounds = await remove.boundingBox();
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(900 - 72);
        await page.screenshot({ path: `${out}/danger-${width}-${theme}.png` });
        await remove.click();
        await page
          .getByRole('alertdialog', { name: 'Delete Project' })
          .waitFor();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      }
    }
    expect(errors).toEqual([]);
  } catch (error) {
    await page.screenshot({
      path: resolve('.kontourai/project-settings-audit/failure.png'),
    });
    throw error;
  } finally {
    await browser.close();
  }
}, 60000);

test('account conflict recovery is legible at phone and desktop widths in both themes', async () => {
  const accountFixture = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { AccountIdentityConflict } from './src-ui/src/components/AccountIdentityConflict';
    createRoot(document.getElementById('root')).render(<main style={{padding:'24px'}}><AccountIdentityConflict apiBase="http://station.test" onRecovered={()=>{}} /></main>);
  `;
  const accountMocks: Plugin = {
    name: 'account-conflict-fixture',
    setup(builder) {
      builder.onResolve(
        {
          filter: /^@kontourai\/station-sdk\/(account-authentication|client)$/,
        },
        (args) => ({ path: args.path, namespace: 'account-fixture' }),
      );
      builder.onLoad(
        { filter: /.*/, namespace: 'account-fixture' },
        (args) => ({
          loader: 'js',
          contents: args.path.endsWith('/client')
            ? 'export class StationHttpError extends Error {}; export const envelopeReasons = () => [];'
            : 'export async function runAccountOperation() {}',
        }),
      );
    },
  };
  const { browser, page, errors } = await scrollBrowserFixture(accountFixture, [
    accountMocks,
  ]);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const out = resolve('.kontourai/account-conflict-visual');
    mkdirSync(out, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const button = page.getByRole('button', {
          name: 'Sign out of account',
        });
        await button.evaluate(async (element) => {
          await Promise.all(
            element
              .getAnimations()
              .map((animation) => animation.finished.catch(() => undefined)),
          );
        });
        expect(await button.isVisible()).toBe(true);
        expect(
          await page
            .getByText(
              'This browser is signed in to a Station account. Sign out of that account to use owner controls.',
            )
            .isVisible(),
        ).toBe(true);
        await page.screenshot({ path: `${out}/${theme}-${width}.png` });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('invitation setup and its created link remain usable at both widths and themes', async () => {
  const invitationFixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {humanPrincipal} from '@kontourai/station-contracts/principal';
    import {PROJECT_MEMBER_ROLES,PROJECT_MEMBERSHIP_VERSION} from '@kontourai/station-contracts/project-membership';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {AccessSection} from './src-ui/src/views/project-settings/AccessSection';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    const owner=humanPrincipal('deployment','owner','Station owner');
    const at='2026-11-02T12:00:00.000Z';
    const invitation={id:'invite-one',recipientEmail:null,role:'viewer',actions:['view'],invitedBy:owner,status:'pending',expiresAt:'2026-11-09T12:00:00.000Z',createdAt:at};
    const view={version:PROJECT_MEMBERSHIP_VERSION,actingPrincipal:owner,invitationOrigin:'http://127.0.0.1:45678',scope:{stationId:'station-one',localProjectId:'one',localProjectSlug:'example',portableProjectId:'prj_one'},members:[{principal:owner,role:'owner',actions:PROJECT_MEMBER_ROLES.owner,status:'active',revision:1,grantedBy:owner,updatedAt:at}],invitations:[invitation]};
    setClientCredentialResolver(()=>({origin:'http://station.test',requestAuthority:{apiBase:'http://station.test',authorityKey:'fixture',isCurrent:()=>true}}));
    window.fetch=async(input,init)=>{
      const path=new URL(String(input),'http://station.test').pathname;
      if(path==='/api/projects/example/access') return Response.json({success:true,data:view});
      if(path==='/api/projects/example/access/invitations' && init?.method==='POST') {
        const requested=JSON.parse(init.body);
        return Response.json({success:true,data:{token:'k'.repeat(43),invitation:{...invitation,recipientEmail:requested.email,role:requested.role,actions:PROJECT_MEMBER_ROLES[requested.role],expiresAt:requested.expiresAt}}});
      }
      throw new Error('Unexpected invitation fixture request: '+path);
    };
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><NavigationProvider><main style={{maxWidth:'1000px',margin:'auto',padding:'16px'}}><AccessSection slug="example" projectId="one"/></main></NavigationProvider></QueryClientProvider>);
  `;
  const authorityFixture: Plugin = {
    name: 'invitation-authority-fixture',
    setup(builder) {
      builder.onResolve({ filter: /ApiBaseContext$/ }, () => ({
        path: 'ApiBaseContext',
        namespace: 'invitation-authority',
      }));
      builder.onLoad(
        { filter: /.*/, namespace: 'invitation-authority' },
        () => ({
          loader: 'js',
          contents:
            "export const useHostRequestAuthorityScope=()=>({apiBase:'http://station.test',authorityKey:'fixture',isCurrent:()=>true});",
        }),
      );
    },
  };
  const { browser, page, errors } = await scrollBrowserFixture(
    invitationFixture,
    [authorityFixture],
  );
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    const out = resolve('.kontourai/invitation-journey-audit');
    mkdirSync(out, { recursive: true });
    page.setDefaultTimeout(5000);
    try {
      await page.getByRole('button', { name: 'Create invitation' }).click();
      await page
        .getByRole('region', { name: 'Share this invitation' })
        .waitFor();
    } catch (cause) {
      await page.screenshot({
        path: `${out}/render-failed.png`,
        fullPage: true,
      });
      throw new Error(
        `Invitation fixture did not reach creation: ${JSON.stringify(errors)}; ${await page.locator('body').innerText()}`,
        { cause },
      );
    }
    await page
      .locator('summary')
      .filter({ hasText: 'Invitation link' })
      .click();
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        expect(
          await page
            .getByText(/This address only works on this computer/)
            .isVisible(),
        ).toBe(true);
        const copy = await page
          .getByRole('button', { name: 'Copy invitation', exact: true })
          .boundingBox();
        expect(copy!.height).toBeGreaterThanOrEqual(44);
        for (const name of [
          'Sharing setup',
          'Review browser requests',
          'Feature previews',
        ]) {
          const action = await page
            .getByRole('button', { name, exact: true })
            .boundingBox();
          expect(action!.height).toBeGreaterThanOrEqual(44);
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: `${out}/${width}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
    await page
      .getByRole('button', { name: 'Review browser requests', exact: true })
      .click();
    expect(new URL(page.url()).pathname).toBe('/notifications');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
