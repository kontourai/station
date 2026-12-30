import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { build } from 'esbuild';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

const root = resolve('.');
let script: string;
let css: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
 import {createRoot} from 'react-dom/client';
 import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
 import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
 import {_setApiBase} from '@kontourai/station-sdk';
 import {openChatsStore} from './src-ui/src/contexts/open-chats-store';
 openChatsStore.registerNavigation({focus:target=>document.body.dataset.chat=JSON.stringify(target)});
 import {ToastProvider} from './src-ui/src/contexts/ToastContext';
 import {AuthorityPersistenceContext} from './src-ui/src/contexts/AuthorityPersistenceContext';
 import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
 import {LazyWorkMap} from './src-ui/src/views/work-follow-up/LazyWorkMap';
 import './src-ui/src/index.css';
 window.scope={apiBase:'http://station.test',authorityKey:'owner',isCurrent:()=>true};
 _setApiBase(window.scope.apiBase);
 setClientCredentialResolver(()=>({origin:window.scope.apiBase,requestAuthority:window.scope}));
 createRoot(document.getElementById('root')).render(
   <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
     <AuthorityPersistenceContext.Provider value={{status:'verified',namespace:'station:owner',observation:null}}>
       <ToastProvider><main><LazyWorkMap slug="app"/></main><NotificationContainer/></ToastProvider>
     </AuthorityPersistenceContext.Provider>
   </QueryClientProvider>
 );
 `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    outdir: 'out',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
    },
    loader: {
      '.woff2': 'dataurl',
      '.woff': 'dataurl',
      '.png': 'dataurl',
      '.svg': 'dataurl',
    },
    plugins: [
      {
        name: 'host',
        setup(builder) {
          builder.onResolve({ filter: /^\// }, (args) =>
            args.path.startsWith('/provider-icons/') ||
            args.path.startsWith('/fonts/') ||
            args.path.startsWith('/favicon')
              ? { path: join(root, 'src-ui/public', args.path.slice(1)) }
              : undefined,
          );
          const ports: Record<string, string> = {
            ApiBaseContext:
              'export const useHostRequestAuthorityScope=()=>window.scope; export const useApiBase=()=>({apiBase:window.scope.apiBase})',
            NavigationContext:
              'export const useNavigationActions=()=>({}); export const useNavigation=()=>({navigate:(path,options)=>document.body.dataset.route=JSON.stringify([path,options])}); export const useNavigationOptional=()=>null; export const isPlainLeftClick=()=>true',
            useSurfaceVisibilityFlags:
              'const flags=new Set(["work-follow-up"]); export const useSurfaceVisibilityFlags=()=>flags; export const useSurfaceVisibility=()=>({flags,previewsLoading:false})',
            useOpenInRegion: 'export const useOpenPullRequestInRegion=()=>null',
          };
          builder.onResolve(
            {
              filter:
                /(ApiBaseContext|NavigationContext|useSurfaceVisibilityFlags|useOpenInRegion)$/,
            },
            (args) => ({
              path: args.path.split('/').at(-1)!,
              namespace: 'port',
            }),
          );
          builder.onLoad({ filter: /.*/, namespace: 'port' }, (args) => ({
            contents: ports[args.path],
            loader: 'js',
          }));
        },
      },
    ],
  });
  script = result.outputFiles.find((f) => f.path.endsWith('.js'))!.text;
  css = result.outputFiles.find((f) => f.path.endsWith('.css'))!.text;
});
for (const width of [390, 1440])
  for (const theme of ['dark', 'light']) {
    test(`Follow-ups at ${width} in ${theme} follows a feature into its room and saves a reminder`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      const at = '2026-12-11T14:00:00.000Z';
      const task = {
        taskId: 'feature',
        taskCreatedAt: at,
        title: 'Restore mobile sign-in',
        status: 'in_progress',
        references: [],
        updatedAt: at,
      };
      const child = {
        ...task,
        taskId: 'ios',
        title: 'Repair iOS session restore',
        tracker: 'github:team/app#42',
        parent: { taskId: 'feature', taskCreatedAt: at },
        status: 'blocked',
      };
      const notes: unknown[] = [];
      const requests: string[] = [];
      await page.route(
        'http://station.test/api/**',
        rejectUnexpectedFixtureRequest,
      );
      await page.route('http://station.test/', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>`,
        }),
      );
      await page.route(
        'http://station.test/api/pull-request-feedback/work-map**',
        (route) => {
          const request = route.request();
          requests.push(request.method());
          if (request.method() === 'POST') {
            const edit = request.postDataJSON();
            expect(edit.source).toEqual({ task: child.parent });
            notes.push({
              ...edit,
              history: [{ ...edit.fields, at, complete: false }],
            });
            return route.fulfill({
              json: { success: true, data: { saved: true } },
            });
          }
          const items = [task, child].map((t) => ({
            key: t.taskId,
            task: t,
            project: 'app',
            chats: [
              {
                id: 'chat',
                sessionId: 'successor',
                project: 'app',
                title: 'Investigate crash',
                state: 'idle',
                agent: 'Scout',
              },
            ],
            pulls:
              t === task
                ? []
                : [
                    {
                      provider: 'github',
                      repository: { owner: 'team', name: 'app' },
                      host: 'github.com',
                      ref: '17',
                      origin: 'explicit',
                      waits: [],
                      snapshot: {
                        title: 'Restore cookies',
                        pullRequestState: 'OPEN',
                        checks: 'failing',
                        observedAt: at,
                      },
                    },
                  ],
            commitments:
              t === task
                ? notes
                : [
                    {
                      id: 'original',
                      source: {
                        sessionId: 'successor',
                        messageId: 'answer-42',
                        turnId: 'turn',
                      },
                      history: [
                        {
                          next: 'Check cookies',
                          owner: 'Me',
                          resume: 'After CI',
                          at,
                          complete: false,
                        },
                      ],
                    },
                  ],
          }));
          return route.fulfill({
            json: {
              success: true,
              data: {
                revision: String(notes.length),
                asOf: at,
                items,
                settings: { revision: 0, alerts: false, digestHour: null },
                feedbackEnabled: true,
              },
            },
          });
        },
      );
      const starts: unknown[] = [];
      await page.route(
        'http://station.test/api/projects/app/work-items',
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                providers: [
                  {
                    available: true,
                    identity: {
                      kind: 'flow-agents-github',
                      id: 'gh',
                      label: 'GitHub',
                    },
                    items: [
                      {
                        id: '53',
                        title: 'Add biometric fallback',
                        workItemRef: 'github:team/app#53',
                        status: 'ready',
                        provider: {
                          kind: 'flow-agents-github',
                          id: 'gh',
                          label: 'GitHub',
                        },
                      },
                    ],
                  },
                ],
              },
            },
          }),
      );
      await page.route(
        'http://station.test/api/tasks/from-work-item',
        (route) => {
          starts.push(route.request().postDataJSON());
          return route.fulfill({
            json: {
              success: true,
              data: {
                task: { id: 'biometric' },
                existing: false,
                briefSaved: false,
              },
            },
          });
        },
      );
      const mount = async () => {
        await page.goto('http://station.test/');
        await page.addStyleTag({ content: `${css}main{padding:12px}` });
        await page.addScriptTag({ content: script });
        await page
          .getByRole('button', { name: 'Follow-ups', exact: true })
          .click();
      };
      await mount();
      const list = page.locator('.work-list');
      await expect(list.getByText('Checks failed')).toBeVisible();
      await expect(list.getByText('0 of 1 subtask done')).toBeVisible();
      expect(requests).toEqual(['GET']);
      await testInfo.attach('list', {
        body: await page.screenshot({ path: testInfo.outputPath('list.png') }),
        contentType: 'image/png',
      });
      await list
        .getByRole('button', { name: /Restore mobile sign-in/ })
        .click();
      await expect(
        page.locator('.work-detail').getByText('0 of 1 subtask done'),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Add follow-up' }).click();
      await page.getByLabel('Next action').fill('Test on a phone');
      await page.getByRole('button', { name: 'Save follow-up' }).click();
      await expect(
        page
          .locator('.work-detail')
          .getByText('Test on a phone', { exact: true }),
      ).toBeVisible();
      await mount();
      await list
        .getByRole('button', { name: /Restore mobile sign-in/ })
        .click();
      const detail = page.locator('.work-detail');
      await expect(
        detail.getByText('Test on a phone', { exact: true }),
      ).toBeVisible();
      const graph = detail.getByRole('region', { name: 'Connected work' });
      await page.getByRole('button', { name: 'Graph' }).click();
      await graph
        .getByRole('button', { name: /Repair iOS session restore.*blocked/ })
        .click();
      await expect(graph.getByText('GitHub · team/app#42')).toBeVisible();
      await expect(graph.getByText('PR · Checks failed')).toBeVisible();
      await expect(
        graph.getByRole('button', {
          name: /Restore mobile sign-in.*Parent Task/,
        }),
      ).toBeVisible();
      await testInfo.attach('graph', {
        body: await page.screenshot({ path: testInfo.outputPath('graph.png') }),
        contentType: 'image/png',
      });
      await page.getByRole('button', { name: 'Graph' }).click();
      await expect(detail.getByText('GitHub · team/app#42')).toBeVisible();
      await detail.getByRole('button', { name: 'Open room' }).click();
      await expect(page.locator('body')).toHaveAttribute(
        'data-route',
        JSON.stringify(['/tasks/ios', { taskView: 'conversation' }]),
      );
      expect(
        await page
          .locator('.work-reader')
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      const bounds = await page.locator('.work-reader').boundingBox();
      expect(bounds?.width).toBeGreaterThan(width === 390 ? 330 : 490);
      const back = await page
        .getByRole('button', { name: 'Back to list' })
        .boundingBox();
      expect(back?.height).toBeLessThan(80);
      await testInfo.attach('detail', {
        body: await page.screenshot({
          path: testInfo.outputPath('detail.png'),
        }),
        contentType: 'image/png',
      });
      await detail.getByRole('button', { name: 'Plan', exact: true }).click();
      await expect(page.locator('body')).toHaveAttribute(
        'data-route',
        JSON.stringify(['/tasks/ios', { taskView: 'plan' }]),
      );
      await detail
        .getByRole('button', { name: 'More follow-up actions' })
        .click();
      await page.getByText('View source', { exact: true }).click();
      expect(
        await page
          .locator('body')
          .evaluate((el) => JSON.parse(el.dataset.chat!)),
      ).toEqual({
        sessionId: 'chat',
        conversationId: 'chat',
        agentSlug: 'Scout',
        projectSlug: 'app',
        threadId: 'successor',
        messageId: 'answer-42',
      });
      await page.getByRole('button', { name: 'Back to list' }).click();
      await page.getByLabel('Find work').fill('unmatched');
      await expect(list.getByText('No matching work')).toBeVisible();
      expect(requests.filter((r) => r === 'POST')).toHaveLength(1);
      const search = page.getByLabel('Find work');
      await expect(search).toBeFocused();
      await search.clear();
      await expect(search).toHaveValue('');
      await expect(
        list.getByRole('button', { name: /Repair iOS session restore/ }),
      ).toBeVisible();
      await page.getByLabel('Group by').selectOption('tracker');
      await expect(list.getByText('Add biometric fallback')).toBeVisible();
      await mount();
      await expect(page.getByLabel('Group by')).toHaveValue('tracker');
      await expect(list.getByText('Add biometric fallback')).toBeVisible();
      expect(starts).toHaveLength(0);
      await list.getByRole('button', { name: 'Start Task' }).click();
      await expect(page.locator('body')).toHaveAttribute(
        'data-route',
        JSON.stringify(['/tasks/biometric', { taskView: 'conversation' }]),
      );
      await expect(
        page.getByText(
          'Task created. Open the linked issue to read the description and comments that couldn’t be copied.',
        ),
      ).toBeVisible();
      expect(starts).toEqual([
        { projectId: 'app', workItemRef: 'github:team/app#53' },
      ]);
    });
  }

for (const width of [320, 390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`Private draft at ${width} in ${theme} previews and saves from an empty Work map`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route(
        'http://station.test/api/**',
        rejectUnexpectedFixtureRequest,
      );
      await page.route('http://station.test/', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>`,
        }),
      );
      const path = 'http://station.test/api/pull-request-feedback/work-map';
      await page.route(path, (route) =>
        route.fulfill({
          json: {
            success: true,
            data: {
              revision: '0',
              items: [],
              asOf: '2026-12-30T00:00:00Z',
              settings: { revision: 0, alerts: false, digestHour: null },
              feedbackEnabled: false,
            },
          },
        }),
      );
      const saves: unknown[] = [];
      await page.route(`${path}/review-draft`, (route) => {
        const request = route.request();
        if (request.method() === 'POST') {
          const edit = request.postDataJSON();
          saves.push(edit);
          return route.fulfill({
            json: {
              success: true,
              data: { current: edit.draft, previous: null, revision: 'one' },
            },
          });
        }
        return route.fulfill({
          json: {
            success: true,
            data: { current: null, previous: null, revision: null },
          },
        });
      });
      await page.goto('http://station.test/');
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });
      await page
        .getByRole('button', { name: 'Follow-ups', exact: true })
        .click();
      await page.getByRole('button', { name: 'Draft review…' }).press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Copy weekly starter' }).click();
      await dialog.getByLabel(/Ranking/).selectOption('oldest-first');
      await dialog.getByLabel(/Reviewer/).selectOption('evidence-review');
      await expect(dialog.getByLabel(/Reviewer/)).toHaveValue(
        'evidence-review',
      );
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath('draft.png') });
      await dialog.getByRole('button', { name: 'Review changes' }).click();
      await expect(
        dialog.getByRole('list').last().getByRole('listitem').first(),
      ).toContainText('Release notes');
      await expect(dialog.getByText(/Blocked since 2026-04-09/)).toBeVisible();
      expect(saves).toHaveLength(0);
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath('review.png') });
      await dialog.getByRole('button', { name: 'Save inactive' }).click();
      await expect(dialog.getByText(/Saved privately/)).toBeVisible();
      expect(saves).toEqual([
        {
          expectedRevision: null,
          draft: {
            order: 'oldest-first',
            scope: 'all',
            trigger: 'weekly',
            coordinator: 'coordinate',
            reviewer: 'evidence-review',
            destination: 'plan',
            presentation: 'compact',
          },
        },
      ]);
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(dialog).toHaveCount(0);
    });
  }
}
