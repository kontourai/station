import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { expect, mergeTests } from '@playwright/test';
import { build } from 'esbuild';
import { test as authenticated } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { installPluginWithConsent } from './helpers/install-plugin';
import { writePreviewFixture } from './helpers/preview-write';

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
    test(`Private draft at ${width} in ${theme} rechecks a missing suggestion and saves without loading Tasks`, async ({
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
      let checks = 0;
      await page.route(
        (url) => url.href === `${path}?projection=review-selection`,
        (route) => {
          expect(route.request().method()).toBe('GET');
          checks++;
          return route.fulfill({ json: { success: true, data: null } });
        },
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
        .getByRole('button', { name: 'More review actions' })
        .press('Enter');
      await page
        .getByRole('menuitem', { name: 'Draft review…' })
        .press('Enter');
      const dialog = page.getByRole('dialog');
      expect(checks).toBe(0);
      await dialog.getByRole('button', { name: 'Check suggestion' }).click();
      const recheck = dialog.getByRole('button', {
        name: 'No suggestion · Recheck',
      });
      await recheck.click();
      await expect(recheck).toBeEnabled();
      expect(checks).toBe(2);
      await dialog.getByRole('button', { name: 'When, On request' }).click();
      await page.getByRole('menuitemradio', { name: 'Weekly' }).click();
      await dialog
        .getByRole('button', { name: 'Ranking, Choose later' })
        .click();
      await page
        .getByRole('menuitemradio', { name: 'Oldest block first' })
        .click();
      await dialog
        .getByRole('button', { name: 'Reviewer, No reviewer' })
        .click();
      await page
        .getByRole('menuitemradio', { name: 'Evidence review Skill' })
        .click();
      await expect(
        dialog.getByRole('button', { name: 'Reviewer, Evidence review Skill' }),
      ).toBeVisible();
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath('draft.png') });
      await dialog.getByRole('button', { name: 'Review changes' }).click();
      const heading = dialog.getByRole('heading', {
        name: 'Changes',
        exact: true,
      });
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(heading).toBeFocused();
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
            coordinator: 'none',
            reviewer: 'evidence-review',
            destination: 'chat',
            presentation: 'compact',
          },
        },
      ]);
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(dialog).toHaveCount(0);
    });
  }
}

const managed = mergeTests(authenticated, test);
managed(
  'inactive review survives reload and restore without new jobs or grants',
  async ({ page, authenticatedRequest: api }, testInfo) => {
    managed.setTimeout(120_000);
    const home = process.env.STATION_E2E_HOME ?? '';
    if (!home || !isAbsolute(home) || process.env.STATION_E2E_RUNNER !== '1')
      throw new Error('Requires a runner-owned temporary Station.');
    const path = join(home, 'work-review-draft.json');
    const files = [path, `${path}.previous`];
    expect(files.filter(existsSync)).toEqual([]);
    const base = resolveE2EApiBase();
    const url = `${base}/api/feature-previews`;
    const previews = await api.get(url);
    expect(previews.status()).toBe(200);
    const offered: { id: string; enabled: boolean }[] = (await previews.json())
      .data;
    const preview = offered.find((p) => p.id === 'work-follow-up');
    if (!preview) throw new Error('Work map unavailable.');
    async function setEnabled(enabled: boolean) {
      const response = await writePreviewFixture(() =>
        api.put(`${url}/work-follow-up`, { data: { enabled } }),
      );
      expect(response.status(), await response.text()).toBe(200);
    }
    async function effects() {
      const jobs = await api.get(`${base}/scheduler/jobs`);
      expect(jobs.status()).toBe(200);
      const rows: { name: string; enabled: boolean }[] = (await jobs.json())
        .data;
      const grants = [
        'config/delegation-grants.json',
        'security/autopilot-grants.json',
        'security/unattended-tool-grants.json',
        'plugin-grants.json',
      ];
      return {
        jobs: rows.map(({ name, enabled }) => [name, enabled]).sort(),
        grants: grants.map((file) => {
          const source = join(home, file);
          return existsSync(source)
            ? createHash('sha256').update(readFileSync(source)).digest('hex')
            : null;
        }),
      };
    }
    const dialog = page.getByRole('dialog');
    const open = async () => {
      const trigger = page.getByRole('button', { name: 'More review actions' });
      await expect(trigger).toBeVisible({ timeout: 30_000 });
      await trigger.click();
      await page.getByRole('menuitem', { name: 'Draft review…' }).click();
    };
    async function save(width: number) {
      await dialog.getByRole('button', { name: 'Review changes' }).click();
      await expect(dialog.getByText(/Saving starts no work/)).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`preview-${width}.png`),
      });
      await dialog.getByRole('button', { name: 'Save inactive' }).click();
      await expect(dialog.getByText(/Saved privately/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(dialog).toHaveCount(0);
    }
    try {
      if (!preview.enabled) await setEnabled(true);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/tasks');
      await open();
      await dialog.getByRole('button', { name: 'Check suggestion' }).click();
      await expect(dialog.getByText('What can I unblock?')).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: 'Ranking, Choose later' }),
      ).toBeVisible();
      await dialog.getByRole('button', { name: 'Copy ranking' }).click();
      await dialog.getByRole('button', { name: 'When, On request' }).click();
      await page.getByRole('menuitemradio', { name: 'Weekly' }).click();
      const before = await effects();
      await save(1440);
      expect(existsSync(path)).toBe(true);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await open();
      await dialog.getByRole('button', { name: 'When, Weekly' }).click();
      await page.getByRole('menuitemradio', { name: 'Mondays' }).click();
      await save(390);
      await page.setViewportSize({ width: 320, height: 800 });
      await open();
      await expect(
        dialog.getByRole('button', { name: 'When, Mondays' }),
      ).toBeVisible();
      await dialog
        .getByRole('button', { name: 'Restore previous draft' })
        .click();
      await expect(
        dialog.getByRole('button', { name: 'When, Weekly' }),
      ).toBeVisible();
      await save(320);
      const result = await api.get(
        `${base}/api/pull-request-feedback/work-map/review-draft`,
      );
      expect(result.status()).toBe(200);
      expect((await result.json()).data).toMatchObject({
        current: {
          trigger: 'weekly',
          order: 'downstream-impact',
          coordinator: 'none',
          reviewer: 'none',
          destination: 'chat',
        },
        previous: { trigger: 'monday' },
      });
      expect(await effects()).toEqual(before);
    } finally {
      for (const file of files) rmSync(file, { force: true });
      if (!preview.enabled) await setEnabled(false);
    }
  },
);

managed(
  'blocked Task review saves a private view, opens a separate installed pane and survives removal',
  async ({ page, authenticatedRequest: api }, testInfo) => {
    managed.setTimeout(180_000);
    const base = resolveE2EApiBase();
    const project = `review-${Date.now()}`;
    const title = 'Verify public research citations';
    const previewUrl = `${base}/api/feature-previews`;
    const previews = await api.get(previewUrl);
    expect(previews.ok()).toBeTruthy();
    const { data: offered }: { data: { id: string; enabled: boolean }[] } =
      await previews.json();
    async function set(id: string, enabled: boolean) {
      const response = await writePreviewFixture(() =>
        api.put(`${previewUrl}/${id}`, { data: { enabled } }),
      );
      expect(response.status(), await response.text()).toBe(200);
    }
    const changed: string[] = [];
    let taskId: string | undefined;
    let appSlug: string | undefined;
    let savedSlug: string | undefined;
    let installed = false;
    let created = false;
    const plugin = 'review-companion';
    const uninstall = async () => {
      const response = await api.delete(
        `${base}/api/registry/plugins/${plugin}`,
      );
      expect(response.ok(), await response.text()).toBeTruthy();
      installed = false;
    };
    try {
      for (const id of ['work-follow-up', 'pane-apps']) {
        const preview = offered.find((item) => item.id === id);
        expect(preview).toBeDefined();
        if (!preview?.enabled) {
          await set(id, true);
          changed.push(id);
        }
      }
      const result = await installPluginWithConsent(
        base,
        resolve('tests/fixtures/review-companion'),
      );
      expect(result.success).toBe(true);
      installed = true;
      const added = await api.post(`${base}/api/me/layouts/from-plugin-pane`, {
        data: { plugin, paneId: 'pane:plugin%3Areview-companion:notes' },
      });
      expect(added.status(), await added.text()).toBe(201);
      const app = (await added.json()).data;
      appSlug = app.slug;
      const projectResponse = await api.post(`${base}/api/projects`, {
        data: { slug: project, name: 'Research' },
      });
      expect(projectResponse.status()).toBe(201);
      created = true;
      const task = await api.post(`${base}/api/tasks`, {
        data: { projectId: project, title },
      });
      expect(task.status()).toBe(201);
      taskId = (await task.json()).data.id;
      const blocked = await api.patch(`${base}/api/tasks/${taskId}/status`, {
        data: { status: 'blocked' },
      });
      expect(blocked.status(), await blocked.text()).toBe(200);
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto(`/tasks?project=${project}`);
      const trigger = page.getByRole('button', {
        name: 'Review blocked Tasks…',
      });
      await expect(trigger).toBeVisible({ timeout: 30_000 });
      await trigger.press('Enter');
      const review = page.getByRole('dialog', { name: 'Review blocked Tasks' });
      await expect(
        review.getByRole('button', { name: `Open Task ${title}` }),
      ).toBeVisible();
      await expect(
        review.getByRole('heading', { name: 'What can I unblock?' }),
      ).toBeVisible();
      const ranking = review.getByRole('button', { name: /^Ranking,/ });
      await expect(ranking).toHaveAccessibleName('Ranking, Most chats waiting');
      await review.getByText(/Suggested by Kontour/).click();
      await expect(review.getByText(/unblock · sha256:/)).toBeVisible();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await expect(ranking).toBeVisible();
        expect(
          await review.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        await page.screenshot({
          path: testInfo.outputPath(`suggestion-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1440, height: 960 });
      await ranking.press('Enter');
      await page
        .getByRole('menuitemradio', { name: 'Oldest wait first' })
        .click();
      const presentation = review.getByRole('button', {
        name: /^Presentation,/,
      });
      await presentation.press('Enter');
      await page.keyboard.press('g');
      const grouped = page.getByRole('menuitemradio', {
        name: 'Grouped by rank',
      });
      await expect(grouped).toBeFocused();
      await grouped.press('Enter');
      await expect(presentation).toHaveAccessibleName(
        'Presentation, Grouped by rank',
      );
      await expect(review.getByText(/Wait time unknown/)).toBeVisible();
      await review.getByRole('button', { name: /^Separate app,/ }).click();
      await page.getByRole('menuitemradio', { name: app.name }).click();
      await review.getByRole('button', { name: 'Save as my view' }).click();
      await review
        .getByRole('textbox', { name: 'View name' })
        .fill('My research');
      const [save] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            new URL(r.url()).pathname === '/api/me/layouts',
        ),
        review.getByRole('button', { name: 'Save privately' }).click(),
      ]);
      expect(save.status()).toBe(201);
      const saved = (await save.json()).data;
      savedSlug = saved.slug;
      expect(saved.subject).toEqual({ kind: 'project', projectSlug: project });
      expect(JSON.stringify(saved)).not.toContain(title);
      await review.getByRole('button', { name: 'Open saved view' }).click();
      await expect(page).toHaveURL(new RegExp(`/boards/${saved.slug}$`));
      const work = page.getByRole('region', { name: project });
      await expect(
        work.getByRole('button', { name: `Open Task ${title}` }),
      ).toBeVisible();
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(
          page.getByRole('button', { name: 'Presentation, Grouped by rank' }),
        ).toBeVisible();
        await expect(work.getByText(/Wait time unknown/)).toBeVisible();
        expect(
          await work.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        await page.screenshot({
          path: testInfo.outputPath(`saved-${width}.png`),
        });
      }
      await page.getByRole('button', { name: 'Open app', exact: true }).click();
      await expect(
        page
          .getByRole('region', { name: 'Review checklist' })
          .getByText(/^Chat dock (open|closed)$/),
      ).toBeVisible({ timeout: 20_000 });
      await uninstall();
      await page.goto(`/boards/${saved.slug}`);
      await expect(work.getByText(/Wait reason unknown/)).toBeVisible();
      await expect(page.getByText(/App unavailable/)).toBeVisible();
      await work.getByRole('button', { name: `Open Task ${title}` }).click();
      await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}[?]`));
    } finally {
      if (savedSlug)
        expect
          .soft((await api.delete(`${base}/api/me/layouts/${savedSlug}`)).ok())
          .toBeTruthy();
      if (appSlug)
        expect
          .soft([200, 404])
          .toContain(
            (await api.delete(`${base}/api/me/layouts/${appSlug}`)).status(),
          );
      if (installed) await uninstall();
      if (taskId)
        expect
          .soft(
            (
              await api.patch(`${base}/api/tasks/${taskId}/status`, {
                data: { status: 'canceled' },
              })
            ).ok(),
          )
          .toBeTruthy();
      if (created)
        expect
          .soft((await api.delete(`${base}/api/projects/${project}`)).ok())
          .toBeTruthy();
      for (const id of changed.reverse()) await set(id, false);
    }
  },
);
