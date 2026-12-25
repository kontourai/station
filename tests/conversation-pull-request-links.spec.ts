/** Production link and stack views; exact provider HTTP is the fixture boundary. */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, type Route } from '@playwright/test';
import { build } from 'esbuild';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from './helpers/hit-target-audit';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let script = '';
let paneScript = '';
let stylesheet = '';
let paneStylesheet = '';
test.beforeAll(async () => {
  // The whole Diff pane body — git rows, Changes view, Pull requests view —
  // with fixture contexts, for the phone hit-target audit.
  const pane = await build({
    stdin: {
      resolveDir: ROOT,
      loader: 'tsx',
      contents: `
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';import {createRoot} from 'react-dom/client';import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {CodingDiffPaneBody} from './src-ui/src/components/coding-layout/CodingDiffPaneBody';
import {setClientCredentialResolver} from '@kontourai/station-sdk/client';import {_setApiBase} from '@kontourai/station-sdk';
_setApiBase('http://station.test');
window.scope={apiBase:'http://station.test',authorityKey:'pane-owner',isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:window.scope.apiBase,requestAuthority:window.scope}));
createRoot(document.getElementById('root')).render(<NavigationProvider><QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><CodingDiffPaneBody projectSlug="repo" workingDir="/repo"/></QueryClientProvider></NavigationProvider>);
`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
      'import.meta.env.MODE': '"production"',
      'import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE': 'false',
      'import.meta.env.PROD': 'true',
    },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'pane-fixtures',
        setup(b) {
          b.onResolve(
            {
              filter:
                /(ApiBaseContext|DeviceSettingsContext|ActiveChatsContext)$/,
            },
            (a) => ({ path: a.path.split('/').at(-1), namespace: 'fixture' }),
          );
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({
            loader: 'js',
            contents: (
              {
                ApiBaseContext:
                  'export const useHostRequestAuthorityScope=()=>window.scope;export const useApiBase=()=>({apiBase:window.scope.apiBase,credentialState:"ready"});',
                DeviceSettingsContext:
                  "export const useDeviceSettings=()=>({diffStyle:'unified',diffWrap:true});export const useDeviceSettingsActions=()=>({setDeviceSetting:()=>{}});",
                ActiveChatsContext:
                  "const chats={'agent:1':{input:'',conversationId:'conv-1'}};export const activeChatsStore={getSnapshot:()=>chats,getChatKeyForExecutionSession:(id)=>chats[id]?id:Object.keys(chats).find((k)=>chats[k].conversationId===id)};export const useActiveChatActions=()=>({getDraft:()=>'',setDraft:()=>{},updateChat:()=>{}});",
              } as Record<string, string>
            )[a.path],
          }));
        },
      },
    ],
  });
  paneScript = pane.outputFiles[0].text;
  const paneStyles = await build({
    stdin: {
      contents:
        '@import "./src-ui/src/index.css";@import "./src-ui/src/components/editor-controls.css";@import "./src-ui/src/components/IconButton.css";@import "./src-ui/src/components/ActionOverflowMenu.css";@import "./src-ui/src/components/header/HeaderMenu.css";@import "./src-ui/src/components/chat/chat.css";@import "./src-ui/src/components/StatusChip.css";@import "./src-ui/src/components/AnchoredMenu.css";@import "./src-ui/src/components/pull-requests/PullRequestRow.css";@import "./src-ui/src/components/pull-requests/LinkPullRequestField.css";@import "./src-ui/src/components/coding-layout/CodingDiffPaneBody.css";@import "./src-ui/src/components/coding-layout/BranchToolbar.css";@import "./src-ui/src/components/coding-layout/DiffPanel.css";@import "./src-ui/src/components/SplitPaneLayout.css";@import "./src-ui/src/components/coding-layout/PullRequestsPanel.css";@import "./src-ui/src/components/StatusSummary.css";@import "./src-ui/src/views/page-layout.css";@import "./src-ui/src/components/coding-layout/PullRequestReviewPanel.css";@import "./src-ui/src/components/coding-layout/PullRequestDependencyStacks.css";@import "./src-ui/src/components/coding-layout/CodingWorkbench.css";',
      resolveDir: ROOT,
      loader: 'css',
    },
    bundle: true,
    write: false,
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
    plugins: [
      {
        name: 'public-assets',
        setup(builder) {
          builder.onResolve({ filter: /^\/(fonts\/|favicon)/ }, (args) => ({
            path: join(ROOT, 'src-ui/public', args.path.slice(1)),
          }));
        },
      },
    ],
  });
  paneStylesheet = paneStyles.outputFiles[0].text;

  const result = await build({
    stdin: {
      resolveDir: ROOT,
      loader: 'tsx',
      contents: `
import {createRoot} from 'react-dom/client';import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {ConversationPullRequestLinks} from './src-ui/src/components/pull-requests/ConversationPullRequestLinks';
import {PullRequestDependencyStacks} from './src-ui/src/components/coding-layout/PullRequestDependencyStacks';
import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
window.scope={apiBase:'http://station.test',authorityKey:'link-owner',isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:window.scope.apiBase,requestAuthority:window.scope}));
const request=(ref,sourceBranch,targetBranch)=>({provider:'github',host:'forge.test',repository:{owner:'team',name:'repo'},ref,nativeId:ref,url:'https://forge.test/team/repo/pull/'+ref,title:'Change '+ref,body:null,state:ref==='3'?'DRAFT':'OPEN',author:{login:'author'},sourceBranch,targetBranch,headSha:ref.repeat(40),commits:1,reviewStatus:'NONE',comments:0,mergeability:'unknown'});
const derived=[{...request('2','layer-2','layer-1'),source:'branch-derived',observedAt:'2026-09-12T00:00:00Z',status:{state:'current',title:'Change 2',pullRequestState:'OPEN',head:'2'.repeat(40)}},{provider:'github',host:'two.test',repository:{owner:'another',name:'repo'},ref:'17',source:'task-declared',observedAt:'2026-09-12T00:00:00Z',status:{state:'unavailable',reason:'Provider permission expired'}}];
function App(){return <main><ConversationPullRequestLinks conversationId="conversation-1" suggested={{provider:'github',host:'forge.test',repository:{owner:'team',name:'repo'}}} derived={derived}/><PullRequestDependencyStacks pullRequests={[request('3','layer-3','layer-2'),request('1','layer-1','main'),request('2','layer-2','layer-1')]} observedAt="2026-09-12T00:00:00Z" onOpen={pr=>{window.opened=pr.ref;}}/></main>}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><App/></QueryClientProvider>);
`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
    },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'current-station',
        setup(builder) {
          builder.onResolve({ filter: /ApiBaseContext$/ }, () => ({
            path: 'authority',
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            loader: 'js',
            contents:
              'export const useHostRequestAuthorityScope=()=>window.scope;',
          }));
        },
      },
    ],
  });
  script = result.outputFiles[0].text;
  // The rows and icons carry 44px hit areas as pseudo-elements that reach
  // past their 28–30px boxes; a pane gives them its 12px gutter, and so does
  // this mount, or the bare <main> would report a horizontal overflow the
  // product never shows.
  const styles = await build({
    stdin: {
      contents:
        '@import "./src-ui/src/index.css";@import "./src-ui/src/components/IconButton.css";@import "./src-ui/src/components/ActionOverflowMenu.css";@import "./src-ui/src/components/header/HeaderMenu.css";@import "./src-ui/src/components/StatusChip.css";@import "./src-ui/src/components/AnchoredMenu.css";@import "./src-ui/src/components/pull-requests/PullRequestRow.css";@import "./src-ui/src/components/pull-requests/LinkPullRequestField.css";@import "./src-ui/src/components/pull-requests/ConversationPullRequestLinks.css";@import "./src-ui/src/components/coding-layout/PullRequestDependencyStacks.css";main{padding:0 12px;box-sizing:border-box}',
      resolveDir: ROOT,
      loader: 'css',
    },
    bundle: true,
    write: false,
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
    plugins: [
      {
        name: 'public-assets',
        setup(builder) {
          builder.onResolve({ filter: /^\/(fonts\/|favicon)/ }, (args) => ({
            path: join(ROOT, 'src-ui/public', args.path.slice(1)),
          }));
        },
      },
    ],
  });
  stylesheet = styles.outputFiles[0].text;
});

async function mount(page: Page) {
  const explicit = [
    {
      provider: 'github',
      host: 'one.test',
      repository: { owner: 'team', name: 'repo' },
      ref: '17',
      source: 'explicit',
      linkedAt: '2026-09-12T00:00:00Z',
      linkedBy: 'operator',
      observedAt: '2026-09-12T00:00:00Z',
      status: {
        state: 'current',
        title: 'First exact link',
        pullRequestState: 'OPEN',
        head: 'a'.repeat(40),
      },
    },
    {
      provider: 'github',
      host: 'two.test',
      repository: { owner: 'another', name: 'repo' },
      ref: '17',
      source: 'explicit',
      linkedAt: '2026-09-12T00:00:00Z',
      linkedBy: 'operator',
      observedAt: '2026-09-12T00:00:00Z',
      status: {
        state: 'unavailable',
        reason: 'Provider permission expired',
      },
    },
  ];
  const mutations: Array<{ method: string; body: unknown }> = [];
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route('http://station.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
    }),
  );
  await page.route(
    'http://station.test/api/conversation-pull-requests/conversation-1',
    (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              conversationId: 'conversation-1',
              observedAt: '2026-09-12T00:00:00Z',
              links: explicit,
            },
          }),
        });
      const body = route.request().postDataJSON();
      mutations.push({ method: route.request().method(), body });
      if (route.request().method() === 'DELETE')
        explicit.splice(
          explicit.findIndex(
            (link) =>
              link.host === body.host &&
              link.repository.owner === body.repository.owner &&
              link.ref === body.ref,
          ),
          1,
        );
      return route.fulfill({
        status: route.request().method() === 'POST' ? 201 : 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { conversationId: 'conversation-1' },
        }),
      });
    },
  );
  await page.goto('http://station.test/');
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: script });
  await expect(
    page.getByRole('heading', { name: 'Linked pull requests' }),
  ).toBeVisible();
  return mutations;
}

test('keeps same-number links distinct and shows explicit, derived and Task provenance', async ({
  page,
}, testInfo) => {
  const mutations = await mount(page);
  await expect(page.getByText('one.test/team/repo #17')).toBeVisible();
  await expect(page.getByText('two.test/another/repo #17')).toHaveCount(2);
  await expect(
    page.getByText("from this Task's branch", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('from a Task', { exact: true })).toBeVisible();
  await expect(page.getByText(/permission expired/).first()).toBeVisible();
  // The explicit link's Unlink is in its row menu; the Task-declared link
  // of the same number has none.
  const second = page
    .getByRole('listitem')
    .filter({ hasText: 'two.test/another/repo #17' })
    .filter({ hasText: 'linked' });
  await second
    .getByRole('button', { name: 'More actions for two.test/another/repo #17' })
    .click();
  await page.getByRole('menuitem', { name: 'Unlink' }).click();
  await expect(page.getByText('two.test/another/repo #17')).toHaveCount(1);
  await expect(page.getByText('from a Task', { exact: true })).toBeVisible();
  // No refresh or link button is labelled on the bar; the field is behind +.
  await expect(page.getByRole('button', { name: 'Refresh' })).toHaveText('');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Link a pull request' }).click();
  await expect(
    page.getByRole('textbox', { name: 'Pull request' }),
  ).toBeVisible();
  expect(mutations).toMatchObject([
    {
      method: 'DELETE',
      body: {
        host: 'two.test',
        repository: { owner: 'another', name: 'repo' },
        ref: '17',
      },
    },
  ]);
  await page.screenshot({
    path: testInfo.outputPath('conversation-links.png'),
  });
});

test('orders a provider branch stack in a narrow pane without changing checkout', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  const stack = page.getByRole('region', { name: 'Pull request stacks' });
  await expect(
    stack.getByRole('button', { name: /#1 Change 1/ }),
  ).toBeVisible();
  const titles = await stack
    .locator('.pull-request-stacks__title')
    .allTextContents();
  // The number is the identity; no separate ordinal repeats the list order.
  expect(titles).toEqual(['#1 Change 1', '#2 Change 2', '#3 Change 3']);
  await expect(stack.locator('ol li').first()).toHaveText(
    '#1 Change 1layer-1 → main',
  );
  // A compact two-line row: its branches tight under the title, every row
  // on one left edge, and the first row close under the Stacked label.
  const geometry = await stack.evaluate((section) => {
    const box = (element: Element | null) => {
      if (!element) throw new Error('missing stack element');
      return element.getBoundingClientRect();
    };
    const rows = [...section.querySelectorAll('ol li')].map((row) => ({
      left: box(row.querySelector('.pull-request-stacks__title')).left,
      titleBottom: box(row.querySelector('.pull-request-stacks__title')).bottom,
      branchesTop: box(row.querySelector('.pull-request-stacks__branches')).top,
      branchesLeft: box(row.querySelector('.pull-request-stacks__branches'))
        .left,
    }));
    return {
      label: box(section.querySelector('.pull-request-stacks__label')),
      firstTitleTop: box(section.querySelector('.pull-request-stacks__title'))
        .top,
      rows,
    };
  });
  expect(geometry.rows).toHaveLength(3);
  for (const row of geometry.rows) {
    expect(row.branchesTop - row.titleBottom).toBeGreaterThanOrEqual(0);
    expect(row.branchesTop - row.titleBottom).toBeLessThanOrEqual(4.5);
    expect(Math.abs(row.left - geometry.label.left)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(row.branchesLeft - row.left)).toBeLessThanOrEqual(0.5);
  }
  expect(geometry.firstTitleTop - geometry.label.bottom).toBeGreaterThanOrEqual(
    0,
  );
  expect(geometry.firstTitleTop - geometry.label.bottom).toBeLessThanOrEqual(
    12,
  );
  await stack.getByRole('button', { name: /#2 Change 2/ }).click();
  expect(await page.evaluate(() => Reflect.get(window, 'opened'))).toBe('2');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: testInfo.outputPath('dependency-stack-phone.png'),
  });
});

const PANE_PATCH = `diff --git a/src/server.ts b/src/server.ts
index 1111111..2222222 100644
--- a/src/server.ts
+++ b/src/server.ts
@@ -1,3 +1,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 4;
`;
const panePullRequest = (over: Record<string, unknown> = {}) => ({
  provider: 'github',
  host: 'github.com',
  ref: '42',
  nativeId: '42',
  url: 'https://github.com/lantern/lantern/pull/42',
  repository: { owner: 'lantern', name: 'lantern' },
  title: 'Report uptime from the health endpoint',
  body: null,
  state: 'OPEN',
  author: { login: 'casey' },
  sourceBranch: 'feat/health-details',
  targetBranch: 'main',
  commits: 2,
  reviewStatus: 'CHANGES_REQUESTED',
  comments: 2,
  mergeability: 'mergeable',
  ...over,
});
const paneEnvelope = (data: unknown) => ({
  success: true,
  data: {
    available: true,
    effectiveCapabilities: {
      list: true,
      detail: true,
      open: true,
      comment: true,
      approve: true,
      merge: true,
      autoMerge: true,
    },
    effectiveMergeMethods: ['squash', 'merge'],
    mergeMethodsSource: 'repository',
    data,
  },
});

/**
 * The Diff pane body at a width, with a dirty tree and two pull requests.
 * `workbench`: inside the Coding workbench's root, with the attributes the
 * workbench sets on a phone (`data-mobile`, `data-touch`) or none on a
 * computer, which is what its sheet reads to size the pane's head rows.
 */
async function mountPane(
  page: Page,
  workspace = false,
  workbench?: 'phone' | 'computer',
) {
  const json = (route: Route, body: unknown) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route('http://station.test/api/feature-previews', (route) =>
    route.request().method() === 'GET'
      ? json(route, {
          success: true,
          data: workspace
            ? [{ id: 'pull-request-workspace', enabled: true }]
            : [],
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('http://station.test/?chat=conv-1', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">${
        workbench
          ? `<div class="coding-workbench"${workbench === 'phone' ? ' data-mobile="true" data-touch="true"' : ''}>`
          : ''
      }<div id="root" style="height:100vh;display:flex;flex-direction:column;overflow:hidden"></div>${
        workbench ? '</div>' : ''
      }</body></html>`,
    }),
  );
  await page.route('**/api/coding/repos**', (r) =>
    json(r, {
      success: true,
      data: {
        workspace: '/repo',
        workspaceIsRepo: true,
        repos: [
          {
            root: '/repo',
            name: 'repo',
            relativePath: '.',
            branch: 'feat/health-details',
          },
        ],
      },
    }),
  );
  await page.route('**/api/coding/git/status**', (r) =>
    json(r, {
      success: true,
      data: {
        isRepo: true,
        branch: 'feat/health-details',
        changes: ['M src/server.ts'],
        staged: 0,
        unstaged: 1,
        untracked: 0,
        lastCommit: null,
        ahead: 2,
        behind: 0,
        remote: 'present',
      },
    }),
  );
  await page.route('**/api/coding/git/branches**', (r) =>
    json(r, {
      success: true,
      data: [
        { name: 'main', sha: 'aaaaaaa', date: '1 day ago', current: false },
        {
          name: 'feat/health-details',
          sha: 'bbbbbbb',
          date: 'now',
          current: true,
        },
      ],
    }),
  );
  await page.route('**/api/coding/git/diff**', (r) =>
    json(r, { success: true, data: PANE_PATCH }),
  );
  await page.route('**/api/projects/repo/diff-comments**', (r) =>
    json(r, { success: true, data: [] }),
  );
  await page.route('**/api/pull-requests/context**', (r) =>
    json(r, {
      success: true,
      data: {
        available: true,
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'lantern', name: 'lantern' },
        branch: 'feat/health-details',
      },
    }),
  );
  await page.route(
    /\/api\/pull-requests\/github\/github\.com\/lantern\/lantern\?/,
    (r) =>
      json(
        r,
        paneEnvelope([
          panePullRequest(workspace ? { snapshot: { checks: 'failing' } } : {}),
          panePullRequest({
            ref: '40',
            nativeId: '40',
            title: 'Dashboard subtitle',
            sourceBranch: 'feat/subtitle',
            reviewStatus: 'APPROVED',
            mergeability: 'conflicting',
            url: 'https://github.com/lantern/lantern/pull/40',
          }),
        ]),
      ),
  );
  await page.route('**/api/conversation-pull-requests/**', (r) =>
    json(r, {
      success: true,
      data: {
        conversationId: 'conv-1',
        observedAt: '2026-10-01T00:00:00Z',
        links: [],
      },
    }),
  );
  await page.goto('http://station.test/?chat=conv-1');
  await page.addStyleTag({ content: paneStylesheet });
  await page.addScriptTag({ content: paneScript });
  await expect(page.getByRole('button', { name: 'Wrap lines' })).toBeVisible();
}

test('at phone width every Diff pane control has a 44px target of its own, in both views', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mountPane(page);
  // Changes: git rows, the branch line, the toolbar, the file toggles.
  await expect(
    page.getByRole('button', { name: /Open pull request #42/ }),
  ).toBeVisible();
  const changes = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
  expect(changes.count).toBeGreaterThan(8);
  expect(changes.unreachable).toEqual([]);
  expect(changes.small).toEqual([]);
  expect(changes.overlaps).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('pane-changes-390.png') });
  // Pull requests: the filter, the icons, the open link field, the rows.
  await page.getByRole('button', { name: 'Pull requests' }).click();
  await expect(
    page.getByRole('button', { name: 'Dashboard subtitle' }),
  ).toBeVisible();
  // Each row's metadata is its author's login; both fixture rows share one.
  await expect(page.getByText('casey', { exact: true })).toHaveCount(2);
  // The commit row belongs to Changes alone.
  await expect(page.getByLabel('Commit message')).toHaveCount(0);
  await page.getByRole('button', { name: 'Link a pull request' }).click();
  await expect(
    page.getByRole('textbox', { name: 'Pull request' }),
  ).toBeVisible();
  const pulls = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
  expect(pulls.count).toBeGreaterThan(8);
  expect(pulls.unreachable).toEqual([]);
  expect(pulls.small).toEqual([]);
  expect(pulls.overlaps).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('pane-pulls-390.png') });
});

/** A head row's box and its controls' boxes, type and glyph sizes. */
async function readHeadRow(page: Page, selector: string) {
  return page.locator(selector).evaluate((row) => {
    const style = getComputedStyle(row);
    const controls = [
      ...row.querySelectorAll<HTMLElement>(
        'button:not([role="menuitem"]):not([role="menuitemradio"])',
      ),
    ]
      .filter((control) => control.getBoundingClientRect().width > 0)
      .map((control) => {
        const box = control.getBoundingClientRect();
        const glyph = control.querySelector(':scope > svg:not(.choice-caret)');
        const text = [...control.childNodes].some(
          (node) => node.nodeType === 3 && node.textContent?.trim(),
        )
          ? control
          : control.querySelector('span');
        return {
          name: control.getAttribute('aria-label') || control.textContent,
          width: box.width,
          height: box.height,
          glyph: glyph ? glyph.getBoundingClientRect().width : null,
          type: text?.textContent?.trim()
            ? getComputedStyle(text).fontSize
            : null,
        };
      });
    return {
      height: row.getBoundingClientRect().height,
      gap: style.columnGap,
      controls,
    };
  });
}

for (const [workbench, width, size, glyph] of [
  ['phone', 390, 44, 14],
  ['computer', 1440, 28, 16],
] as const) {
  test(`in the Coding workbench on a ${workbench} the Diff pane's git row and its pull request bar are the pane head's row`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mountPane(page, false, workbench);
    // The pane head (CodingWorkbench.css): a 44px row, 4px between controls,
    // the head's 14px type, and its control and glyph size, 44px and 14px on
    // a phone, 28px and 16px on a computer.
    const gitRow = await readHeadRow(page, '.branch-toolbar__row');
    // One head row, or on a phone two when the branch moves below the view
    // switch: each line is the head's 44px.
    expect(workbench === 'phone' ? [44, 88] : [44]).toContain(gitRow.height);
    const branch = gitRow.controls.find((control) =>
      control.name?.startsWith('Current branch:'),
    );
    const push = gitRow.controls.find((control) =>
      control.name?.startsWith('Push'),
    );
    expect(branch).toMatchObject({ height: size, glyph, type: '14px' });
    expect(push).toMatchObject({ height: size, glyph });
    for (const segment of ['Changes', 'Pull requests'])
      expect(
        gitRow.controls.find((control) => control.name === segment)?.type,
      ).toBe('14px');
    expect(
      await page
        .locator('.branch-toolbar__scope')
        .evaluate((scope) => getComputedStyle(scope).columnGap),
    ).toBe('4px');

    await page.getByRole('button', { name: 'Pull requests' }).click();
    await expect(
      page.getByRole('button', { name: 'Dashboard subtitle' }),
    ).toBeVisible();
    const bar = await readHeadRow(page, '.pull-requests-panel__bar');
    expect(bar.height).toBe(44);
    for (const icon of ['Link a pull request', 'Refresh'])
      expect(
        bar.controls.find((control) => control.name === icon),
      ).toMatchObject({ width: size, height: size, glyph });
    for (const state of ['Open', 'Merged', 'Closed', 'All'])
      expect(bar.controls.find((control) => control.name === state)?.type).toBe(
        '14px',
      );
    expect(
      await page
        .locator('.pull-requests-panel__tools')
        .evaluate((tools) => getComputedStyle(tools).columnGap),
    ).toBe('4px');
    // The rows keep the head's 8px gutter: their first control starts where
    // the head's does.
    const left = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => element.getBoundingClientRect().left);
    expect(await left('.coding-diff-pane__switch')).toBe(8);
    expect(await left('.pull-requests-panel__filter')).toBe(8);
    if (workbench === 'phone') {
      // 44px controls that touch rather than reach past each other.
      const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
      expect(audit.unreachable).toEqual([]);
      expect(audit.small).toEqual([]);
      expect(audit.overlaps).toEqual([]);
    }
  });
}

for (const width of [320, 390, 1440]) {
  for (const theme of ['dark', 'light'] as const) {
    test(`PR workspace opens failed checks before files at ${width} in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      const reads: string[] = [];
      await mountPane(page, true);
      await page.route(
        '**/api/pull-requests/github/github.com/lantern/lantern/42/review?**',
        (route) => {
          const params = new URL(route.request().url()).searchParams;
          const part = params.get('part');
          if (
            params.get('job') === '123' &&
            params.get('head') === 'a'.repeat(40) &&
            part === 'checks'
          ) {
            const page = Number(params.get('page'));
            reads.push(`job-${page}`);
            return route.fulfill({
              json: paneEnvelope({
                headSha: 'a'.repeat(40),
                jobId: '123',
                page,
                failedSteps: ['Run tests'],
                earlier: page === 0,
                log:
                  page === 0
                    ? width === 320
                      ? `Assertion failed at ${'longpath'.repeat(10)}/health.test.ts:24`
                      : 'Assertion failed at health.test.ts:24'
                    : 'Starting tests',
              }),
            });
          }
          if (
            route.request().method() !== 'GET' ||
            (part !== 'checks' && part !== 'files')
          )
            return rejectUnexpectedFixtureRequest(route);
          reads.push(part);
          return route.fulfill({
            json: paneEnvelope({
              part,
              pullRequest: panePullRequest(),
              headSha: 'a'.repeat(40),
              baseSha: 'b'.repeat(40),
              observedAt: new Date().toISOString(),
              discussion: [],
              discussionPartial: true,
              ...(part === 'checks'
                ? {
                    checks: {
                      state: 'available',
                      partial: false,
                      checks: [
                        {
                          name: 'Unit tests',
                          jobId: '123',
                          state: 'failure',
                          required: true,
                          excerpt: 'Expected uptime to be positive',
                        },
                        {
                          name: 'Package',
                          state: 'pending',
                          blockedBy: ['Unit tests'],
                        },
                        { name: 'Lint', state: 'success' },
                      ],
                    },
                  }
                : {}),
              diff:
                part === 'files'
                  ? {
                      state: 'available',
                      patch: PANE_PATCH,
                      completeness: 'provider-output',
                    }
                  : { state: 'unavailable', reason: 'Open Files' },
            }),
          });
        },
      );
      await page.evaluate(
        (mode) => document.documentElement.setAttribute('data-theme', mode),
        theme,
      );
      if (width === 320) {
        await page.evaluate(() =>
          document.documentElement.style.setProperty('--st-font-scale', '1.25'),
        );
      }
      await page.getByRole('button', { name: 'Pull requests' }).click();
      const filter = page.getByRole('group', { name: 'Pull request state' });
      await expect(
        filter.getByRole('button', { name: 'Open', pressed: true }),
      ).toBeVisible();
      const row = page.getByRole('button', {
        name: /Report uptime from the health endpoint, Open/,
      });
      await expect(row).toBeVisible();
      const filterRows = await filter
        .getByRole('button')
        .evaluateAll(
          (buttons) =>
            new Set(buttons.map((b) => b.getBoundingClientRect().top)).size,
        );
      expect(filterRows).toBe(1);
      for (const text of [
        'Report uptime from the health endpoint',
        'casey',
        'feat/health-details → main',
      ]) {
        const fact = row.getByText(text, { exact: true });
        await expect(fact).toBeVisible();
        expect(
          await fact.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      await page.screenshot({
        path: testInfo.outputPath(`list-${width}-${theme}.png`),
      });
      await row.click();
      const review = page.getByRole('region', { name: 'Pull request review' });
      await expect(
        review.getByRole('tabpanel', { name: 'Checks' }),
      ).toBeVisible();
      await expect(row).toBeVisible({ visible: width > 800 });
      // Agent feedback is off here, so Head review is not offered as a tab.
      await expect(review.getByRole('tab')).toHaveText([
        'Conversation',
        'Files',
        'Checks',
        'Guide',
      ]);
      expect(reads).toEqual(['checks']);
      await page.screenshot({
        path: testInfo.outputPath(`folded-${width}-${theme}.png`),
      });
      const disclosure = review
        .locator('summary')
        .filter({ hasText: 'Details' });
      await disclosure.press('Enter');
      await expect(disclosure).toBeFocused();
      // Paint containment on the check can cut off both sides of the ring.
      const ring = await disclosure.evaluate((el) => {
        const check = el.closest('li');
        if (!check) throw new Error('No check for the disclosure');
        const style = getComputedStyle(el);
        const width = parseFloat(style.outlineWidth);
        const extent = width + parseFloat(style.outlineOffset);
        const row = check.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          width,
          clipped:
            getComputedStyle(check).contentVisibility === 'auto' &&
            (box.left - extent < row.left || box.right + extent > row.right),
        };
      });
      expect(ring.width).toBeGreaterThan(0);
      expect(ring.clipped).toBe(false);
      await expect(
        review.getByText('Expected uptime to be positive'),
      ).toBeVisible();
      await expect(review.getByText(/Waiting on Unit tests/)).toBeVisible();
      await expect(
        review.getByText(/Assertion failed at .*health\.test\.ts:24/),
      ).toBeVisible();
      expect(reads).toEqual(['checks', 'job-0']);
      if (width <= 390) {
        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        expect(audit.unreachable).toEqual([]);
        expect(audit.small).toEqual([]);
        expect(audit.overlaps).toEqual([]);
      }
      expect(
        await review.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: testInfo.outputPath(`checks-${width}-${theme}.png`),
        animations: 'disabled',
      });
      const earlier = review.getByRole('button', { name: 'Earlier output' });
      await earlier.scrollIntoViewIfNeeded();
      const log = review.locator('pre');
      expect(
        await log.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      const outputBox = (await log.boundingBox())!;
      const earlierBox = (await earlier.boundingBox())!;
      expect(
        earlierBox.y - outputBox.y - outputBox.height,
      ).toBeGreaterThanOrEqual(8);
      expect(
        Math.abs(
          earlierBox.x + earlierBox.width - outputBox.x - outputBox.width,
        ),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: testInfo.outputPath(`output-${width}-${theme}.png`),
      });
      await earlier.click();
      await expect(review.getByText('Starting tests')).toBeVisible();
      await review.getByRole('tab', { name: 'Files' }).click();
      await expect(
        review.getByRole('heading', { name: 'Changed files' }),
      ).toBeVisible();
      expect(reads).toEqual(['checks', 'job-0', 'job-1', 'files']);
      await review
        .getByRole('button', { name: 'Back to pull requests' })
        .click();
      await expect(row).toBeFocused();
    });
  }
}

for (const width of [390, 1440]) {
  for (const theme of ['dark', 'light'] as const) {
    test(`with the PR workspace and agent feedback off, a review is the legacy whole pane at ${width} in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      const reads: string[] = [];
      // The catalog answers no enabled preview, so neither the workspace nor
      // pull request agent feedback is on; any feedback or job read would be
      // an unmodeled request and fail the fixture audit.
      await mountPane(page);
      await page.route(
        '**/api/pull-requests/github/github.com/lantern/lantern/42/review?**',
        (route) => {
          const params = new URL(route.request().url()).searchParams;
          if (
            route.request().method() !== 'GET' ||
            params.has('part') ||
            params.has('job')
          )
            return rejectUnexpectedFixtureRequest(route);
          reads.push('full');
          return route.fulfill({
            json: paneEnvelope({
              pullRequest: panePullRequest(),
              headSha: 'a'.repeat(40),
              baseSha: 'b'.repeat(40),
              observedAt: new Date().toISOString(),
              discussion: [],
              discussionPartial: false,
              checks: {
                state: 'available',
                partial: false,
                // The server strips job ids while the preview is off.
                checks: [
                  {
                    name: 'Unit tests',
                    state: 'failure',
                    required: true,
                    excerpt: 'Expected uptime to be positive',
                  },
                  { name: 'Lint', state: 'success' },
                ],
              },
              diff: {
                state: 'available',
                patch: PANE_PATCH,
                completeness: 'provider-output',
              },
            }),
          });
        },
      );
      await page.evaluate(
        (mode) => document.documentElement.setAttribute('data-theme', mode),
        theme,
      );
      await page.getByRole('button', { name: 'Pull requests' }).click();
      await expect(
        page.getByRole('searchbox', { name: 'Search loaded pull requests' }),
      ).toHaveCount(0);
      const row = page.getByRole('button', {
        name: 'Report uptime from the health endpoint',
        exact: true,
      });
      await row.click();
      const review = page.getByRole('region', { name: 'Pull request review' });
      await expect(
        review.getByRole('tabpanel', { name: 'Review' }),
      ).toBeVisible();
      await expect(review.getByRole('tab')).toHaveText(['Review', 'Guide']);
      // One page: checks, their forge excerpt and the changed files together.
      await expect(review.getByText('Unit tests')).toBeVisible();
      await review.getByText('Details', { exact: true }).click();
      await expect(
        review.getByText('Expected uptime to be positive'),
      ).toBeVisible();
      await expect(
        review.getByRole('heading', { name: 'Changed files' }),
      ).toBeVisible();
      // The whole pane: the list does not stay beside the review at any width.
      await expect(row).toHaveCount(0);
      expect(reads).toEqual(['full']);
      if (width === 390) {
        const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
        expect(audit.unreachable).toEqual([]);
        expect(audit.small).toEqual([]);
        expect(audit.overlaps).toEqual([]);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      expect(
        await review.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: testInfo.outputPath(`legacy-review-${width}-${theme}.png`),
      });
      await review
        .getByRole('button', { name: 'Back to pull requests' })
        .click();
      await expect(row).toBeFocused();
      expect(reads).toEqual(['full']);
    });
  }
}
