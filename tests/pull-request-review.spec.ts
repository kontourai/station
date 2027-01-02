/** Production review panel, diff renderer, SDK and confirmation; provider HTTP is the fixture boundary. */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PullRequestReviewSnapshot } from '@kontourai/station-contracts/pull-request-provider';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from './helpers/hit-target-audit';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let script = '',
  stylesheet = '';
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: ROOT,
      loader: 'tsx',
      contents: `
 import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';import {createRoot} from 'react-dom/client';import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
 import {PullRequestReviewPanel} from './src-ui/src/components/coding-layout/PullRequestReviewPanel';
 import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
 window.scope={apiBase:'http://station.test',authorityKey:'review-owner',isCurrent:()=>true};
 window.chatDraft='Existing chat draft';window.drafts={};
 setClientCredentialResolver(()=>({origin:window.scope.apiBase,requestAuthority:window.scope}));
 const target={provider:new URL(location.href).searchParams.get('forge'),host:'forge.test',owner:'team',repository:'repo',ref:'17',project:'project'};
 createRoot(document.getElementById('root')).render(<NavigationProvider><QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><PullRequestReviewPanel target={target} onBack={()=>{document.title='Back to list';}}/></QueryClientProvider></NavigationProvider>);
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
        name: 'host-and-view-settings',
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
                  'export const useHostRequestAuthorityScope=()=>window.scope;export const useApiBase=()=>({apiBase:window.scope.apiBase});',
                DeviceSettingsContext:
                  "export const useDeviceSettings=()=>({diffStyle:'unified',diffWrap:true});export const useDeviceSettingsActions=()=>({setDeviceSetting:()=>{}});",
                // The navigation names the open chat by its CONVERSATION id;
                // the store keys it by SESSION id and resolves one to the
                // other (design audit D2). The draft is kept under the key
                // the pane writes, so the test sees which key it chose.
                ActiveChatsContext:
                  "const state={input:'Existing chat draft',conversationId:'conv-1'};const chats={'agent:1':state};export const activeChatsStore={getSnapshot:()=>chats,getChatKeyForExecutionSession:(id)=>chats[id]?id:Object.keys(chats).find((key)=>chats[key].conversationId===id)};export const useActiveChatActions=()=>({getDraft:(id)=>window.drafts[id]??'',setDraft:(id,value)=>{window.drafts[id]=value;window.chatDraft=value;state.input=value;},updateChat:(id,value)=>Object.assign(chats[id]??{},value)});",
              } as Record<string, string>
            )[a.path],
          }));
        },
      },
    ],
  });
  script = result.outputFiles[0].text;
  // The script build drops CSS imports, so every stylesheet the panel's
  // components import for themselves is listed here; `Tabs` owns
  // `views/page-layout.css`, including its 44px phone tab height.
  const styles = await build({
    stdin: {
      contents:
        '@import "./src-ui/src/index.css";@import "./src-ui/src/views/page-layout.css";@import "./src-ui/src/components/IconButton.css";@import "./src-ui/src/components/ActionRow.css";@import "./src-ui/src/components/ResponsiveDialogSurface.css";@import "./src-ui/src/components/ActionOverflowMenu.css";@import "./src-ui/src/components/header/HeaderMenu.css";@import "./src-ui/src/components/StatusChip.css";@import "./src-ui/src/components/AnchoredMenu.css";@import "./src-ui/src/components/state/state-family.css";@import "./packages/sdk/src/components/ErrorState.css";@import "./src-ui/src/components/coding-layout/PullRequestReviewPanel.css";@import "./src-ui/src/components/coding-layout/DiffPanel.css";@import "./src-ui/src/components/chat/chat.css";',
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

const HEAD = 'a'.repeat(40),
  NEXT = 'c'.repeat(40);
const caps = {
  list: true,
  detail: true,
  open: true,
  comment: true,
  approve: true,
  merge: true,
  autoMerge: true,
};
async function mount(page: Page, forge: 'github' | 'gitlab', lost = false) {
  let head = HEAD,
    state = 'OPEN';
  let first = true;
  const writes: Array<Record<string, unknown>> = [];
  const discussion: PullRequestReviewSnapshot['discussion'] = [];
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route('http://station.test/?*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
    }),
  );
  const envelope = (data: unknown) => ({
    success: true,
    data: {
      available: true,
      effectiveCapabilities: caps,
      effectiveMergeMethods: ['merge', 'squash'],
      mergeMethodsSource: 'repository',
      data,
    },
  });
  await page.route(
    /http:\/\/station.test\/api\/pull-requests\/[^/]+\/forge.test\/team\/repo\/17\/review\?/,
    (r) => {
      if (r.request().method() === 'GET') {
        const data: PullRequestReviewSnapshot = {
          pullRequest: {
            provider: forge,
            host: 'forge.test',
            repository: { owner: 'team', name: 'repo' },
            ref: '17',
            nativeId: '17',
            url: 'https://forge.test/team/repo/pull/17',
            title: 'Handle an empty selection',
            body: 'Preserve the existing document.',
            state,
            author: { login: 'author' },
            sourceBranch: 'fix',
            targetBranch: 'main',
            commits: 1,
            reviewStatus: 'NONE',
            comments: discussion.length,
            mergeability: 'mergeable',
          },
          headSha: head,
          baseSha: 'b'.repeat(40),
          observedAt: '2026-09-10T00:00:00Z',
          diff: {
            state: 'available',
            completeness: 'provider-output',
            patch:
              'diff --git a/answer.ts b/answer.ts\n--- a/answer.ts\n+++ b/answer.ts\n@@ -1 +1 @@\n-const answer = 1;\n+const answer = 2;\n',
          },
          discussion: [...discussion],
          discussionPartial: false,
          checks: {
            state: 'available',
            partial: false,
            checks: [
              {
                name: 'Windows PR portable floor',
                state: 'failure',
                group: 'PR: Windows',
                url: 'https://forge.test/team/repo/actions/runs/3/job/4',
              },
              { name: 'Dependency review', state: 'failure', group: 'CI' },
              { name: 'CodeQL JavaScript and TypeScript', state: 'pending' },
              { name: 'fast-checks', state: 'success', group: 'CI' },
              { name: 'gallery', state: 'skipped' },
            ],
          },
        };
        return r.fulfill({
          contentType: 'application/json',
          body: JSON.stringify(envelope(data)),
        });
      }
      const input = r.request().postDataJSON();
      writes.push(input);
      if (input.expectedHeadSha !== head)
        return r.fulfill({
          contentType: 'application/json',
          body: JSON.stringify(
            envelope({
              status: 'refused',
              reason:
                'The pull request head changed. Refresh and review the new revision.',
            }),
          ),
        });
      if (input.action === 'comment')
        discussion.push({
          id: String(writes.length),
          author: 'operator',
          body: input.body,
          kind: 'comment',
          createdAt: '2026-09-10T00:01:00Z',
        });
      if (lost && first) {
        first = false;
        return r.abort('connectionreset');
      }
      return r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(
          envelope({
            status: 'confirmed',
            nativeId: 'review-1',
            actor: 'operator',
            ...(forge === 'github' || input.action === 'approve'
              ? { headSha: head }
              : {}),
          }),
        ),
      });
    },
  );
  await page.route(
    /http:\/\/station.test\/api\/pull-requests\/[^/]+\/forge.test\/team\/repo\/17\/merge\?/,
    (r) => {
      const input = r.request().postDataJSON();
      writes.push(input);
      if (input.expectedHeadSha !== head)
        return r.fulfill({
          contentType: 'application/json',
          body: JSON.stringify(
            envelope({ status: 'refused', reason: 'Head changed' }),
          ),
        });
      state = 'MERGED';
      return r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(envelope({ status: 'merged' })),
      });
    },
  );
  await page.goto(`http://station.test/?forge=${forge}&chat=conv-1`);
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: script });
  await expect(
    page.getByRole('heading', { name: 'Handle an empty selection' }),
  ).toBeVisible();
  return {
    writes,
    changeHead: () => {
      head = NEXT;
    },
  };
}
test('review diff, comment, approve and merge the exact displayed head', async ({
  page,
}, testInfo) => {
  const fixture = await mount(page, 'github');
  await expect(
    page.getByText('answer.ts', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText('const answer = 2;', { exact: false }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add to chat', exact: true }).click();
  await expect(page.locator('.pull-request-review__status--live')).toHaveText(
    'Added to draft',
  );
  // One line, under the chat's store key (not the navigation's id).
  expect(await page.evaluate(() => Reflect.get(window, 'drafts'))).toEqual({
    'agent:1': `Existing chat draft\n\nReview team/repo #17 at ${HEAD}: https://forge.test/team/repo/pull/17`,
  });
  await page
    .getByRole('textbox', { name: 'Comment', exact: true })
    .fill('Reviewed the empty selection.');
  await page.getByRole('button', { name: 'Post comment', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Post review comment' });
  await expect(dialog).toContainText(HEAD);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath('confirm-comment.png'),
    animations: 'disabled',
  });
  await dialog
    .getByRole('button', { name: 'Post comment', exact: true })
    .click();
  await expect(
    page.getByRole('textbox', { name: 'Comment', exact: true }),
  ).toHaveValue('');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Approve pull request' });
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Confirmed by operator' }),
  ).toBeVisible();
  // Merge is one menu: the method is a choice, the command follows.
  await expect(
    page.getByRole('button', { name: 'Merge inspected head' }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Merge options' }).click();
  await page.getByRole('menuitemradio', { name: 'Squash and merge' }).click();
  await page.getByRole('button', { name: 'Merge options' }).click();
  await page.getByRole('menuitem', { name: 'Merge now' }).click();
  dialog = page.getByRole('dialog', { name: 'Merge pull request' });
  await expect(dialog).toContainText(HEAD);
  await expect(dialog).toContainText('with squash and merge');
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('Merged.', { exact: true })).toBeVisible();
  expect(fixture.writes.at(-1)).toMatchObject({ method: 'squash' });
  expect(fixture.writes.map((x) => x.expectedHeadSha)).toEqual([
    HEAD,
    HEAD,
    HEAD,
  ]);
  await page.screenshot({ path: testInfo.outputPath('review-merged.png') });
});
test('a lost comment acknowledgement retains the draft and a changed head is refused', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mount(page, 'gitlab', true);
  await page.evaluate(() =>
    document.documentElement.setAttribute('data-theme', 'light'),
  );
  await page
    .getByRole('textbox', { name: 'Comment', exact: true })
    .fill('Keep this draft.');
  await page.getByRole('button', { name: 'Post comment', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Post review comment' })
    .getByRole('button', { name: 'Post comment', exact: true })
    .click();
  await expect(
    page.getByRole('textbox', { name: 'Comment', exact: true }),
  ).toHaveValue('Keep this draft.');
  await expect(
    page.getByRole('button', { name: 'Post comment', exact: true }),
  ).toBeDisabled();
  expect(fixture.writes).toHaveLength(1);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(
    page.getByText('Keep this draft.', { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Review again', exact: true }).click();
  fixture.changeHead();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const approval = page.getByRole('dialog', {
    name: 'Approve merge request',
    exact: true,
  });
  await expect(approval).toContainText(HEAD);
  const confirm = approval.getByRole('button', {
    name: 'Approve',
    exact: true,
  });
  await confirm.click();
  const refusal = page.getByRole('alert').filter({ hasText: 'Change refused' });
  const explanation = refusal.getByText(
    'The pull request head changed. Refresh and review the new revision.',
    { exact: true },
  );
  await expect(explanation).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole('textbox', { name: 'Comment', exact: true }),
  ).toHaveValue('Keep this draft.');
  await page.screenshot({
    path: testInfo.outputPath('review-refused-phone.png'),
  });
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Post comment' }),
  ).toBeDisabled();
  const refresh = refusal.getByRole('button', { name: 'Refresh review' });
  await expect(refresh).toBeInViewport({ ratio: 1 });
  // Station's error row, not the kit's dashed card.
  await expect(refusal.locator('.empty')).toHaveCSS('border-top-width', '0px');
  const explanationBox = (await explanation.boundingBox())!;
  const refreshBox = (await refresh.boundingBox())!;
  expect(refreshBox.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(refreshBox.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  expect(explanationBox.x + explanationBox.width).toBeLessThanOrEqual(
    refreshBox.x,
  );
  for (const part of [refusal, explanation, refresh]) {
    expect(
      await part.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  // The row may break a word anywhere, so a squeezed column would split one.
  expect(
    await explanation.evaluate((el) => {
      const text = el.firstChild as Text;
      return [...text.data.matchAll(/\S+/g)]
        .filter((word) => {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          return range.getClientRects().length > 1;
        })
        .map((word) => word[0]);
    }),
  ).toEqual([]);
  await refresh.click();
  await expect(
    page.getByRole('heading', { name: 'Handle an empty selection' }),
  ).toBeFocused();
  await expect(
    page.getByRole('textbox', { name: 'Comment', exact: true }),
  ).toHaveValue('Keep this draft.');
  await approve.click();
  await expect(approval).toContainText(NEXT);
  await approval.getByRole('button', { name: 'Cancel' }).click();
  await expect(approval).toBeHidden();
  expect(fixture.writes).toHaveLength(2);
  await approve.click();
  await expect(approval).toContainText(NEXT);
  await confirm.click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: `Confirmed by operator for ${NEXT}.` }),
  ).toBeVisible();
  expect(fixture.writes).toMatchObject([
    { action: 'comment', expectedHeadSha: HEAD, body: 'Keep this draft.' },
    { action: 'approve', expectedHeadSha: HEAD },
    { action: 'approve', expectedHeadSha: NEXT },
  ]);
});

/**
 * The pane at a side panel's width and at phone width: nothing runs past the
 * edge, the bar's actions stay on screen, and one failing check goes to the
 * chat on its own. The 440px case mounts the pane inside a container of that
 * width, as the Coding layout's side panel does.
 */
for (const [label, width, panel] of [
  ['a 440px side panel', 1440, 440],
  ['a 320px side panel', 1440, 320],
  ['a 390px phone', 390, null],
] as const) {
  test(`fits ${label}: bar, head and checks inside the width; one check goes to the chat`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await mount(page, 'github');
    if (panel) {
      // The side panel: a container of the panel's width at the left edge,
      // so an edge the pane runs past is an edge the assertions can see.
      await page.evaluate((w) => {
        const root = document.getElementById('root') as HTMLElement;
        root.style.width = `${w}px`;
        root.style.overflow = 'hidden';
      }, panel);
    }
    const limit = panel ?? width;
    const right = async (name: string) => {
      const box = await page
        .getByRole('button', { name })
        .first()
        .boundingBox();
      if (!box) throw new Error(`${name} has no box`);
      return box.x + box.width;
    };
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    for (const name of ['Add to chat', 'Refresh', 'Open in browser']) {
      expect(await right(name)).toBeLessThanOrEqual(limit + 0.5);
    }
    // The repository and its tools share one row. The title can use the
    // full text column below it, even with four buttons in a 320px side
    // panel: the bar reaches 8px past that column on each side, to the pane
    // head's 8px gutter.
    const bar = page.getByRole('group', { name: 'Pull request tools' });
    const barBox = (await bar.boundingBox())!;
    const title = page.getByRole('heading', {
      name: 'Handle an empty selection',
    });
    const titleBox = (await title.boundingBox())!;
    expect(titleBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
    expect(titleBox.x - barBox.x).toBeCloseTo(8, 0);
    expect(titleBox.width).toBeGreaterThanOrEqual(barBox.width - 16 - 1);
    expect(barBox.height).toBeLessThanOrEqual(45);
    for (const name of [
      'Back to pull requests',
      'Add to chat',
      'Refresh',
      'Open in browser',
    ]) {
      const box = (await page.getByRole('button', { name }).boundingBox())!;
      const centre = box.y + box.height / 2;
      expect(centre).toBeGreaterThanOrEqual(barBox.y);
      expect(centre).toBeLessThanOrEqual(barBox.y + barBox.height);
    }
    // The head's chips wrap rather than overflow.
    const meta = page.locator('.pull-request-review__meta').first();
    expect((await meta.boundingBox())!.width).toBeLessThanOrEqual(limit);
    if (!panel) {
      // A phone: every control a finger can reach is at least 44px both
      // ways and shares no pixel with a neighbour's target.
      const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
      expect(audit.count).toBeGreaterThan(8);
      expect(audit.unreachable).toEqual([]);
      expect(audit.small).toEqual([]);
      expect(audit.overlaps).toEqual([]);
    }
    // Failures first and open; each row's add-to-chat is reachable.
    const failing = page.locator('[data-check-state="failure"]').first();
    await failing.hover();
    await failing
      .getByRole('button', { name: 'Add Windows PR portable floor to chat' })
      .click();
    await expect(page.locator('.pull-request-review__status--live')).toHaveText(
      'Added to draft',
    );
    expect(await page.evaluate(() => Reflect.get(window, 'drafts'))).toEqual({
      'agent:1':
        'Existing chat draft\n\nCheck "Windows PR portable floor" failed on team/repo #17: https://forge.test/team/repo/actions/runs/3/job/4',
    });
    // Posting a comment and approving the head are separate decisions.
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true });
    const post = page.getByRole('button', { name: 'Post comment' });
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    await approve.scrollIntoViewIfNeeded();
    const fieldBox = (await comment.boundingBox())!;
    const postBox = (await post.boundingBox())!;
    const approveBox = (await approve.boundingBox())!;
    expect(postBox.y - fieldBox.y - fieldBox.height).toBeGreaterThanOrEqual(8);
    expect(approveBox.y - postBox.y - postBox.height).toBeGreaterThanOrEqual(
      12,
    );
    for (const action of [postBox, approveBox]) {
      expect(
        Math.abs(action.x + action.width - fieldBox.x - fieldBox.width),
      ).toBeLessThanOrEqual(1);
    }
    await page.screenshot({
      path: testInfo.outputPath(`discussion-${panel ?? width}.png`),
    });
    // The merge menu opens inside the viewport.
    await page
      .getByRole('button', { name: 'Merge options' })
      .scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Merge options' }).click();
    const menu = page.getByRole('menu', { name: 'Merge options' });
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
    await page.screenshot({
      path: testInfo.outputPath(`review-${panel ?? width}.png`),
    });
  });
}

test.describe('Review confirmation at large text', () => {
  test.use({ hasTouch: true });
  for (const [width, theme] of [
    [320, 'light'],
    [390, 'dark'],
  ] as const) {
    test(`keeps the full revision readable and cancels without a write at ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      const fixture = await mount(page, 'github');
      await page.evaluate((mode) => {
        document.documentElement.setAttribute('data-theme', mode);
        document.documentElement.style.setProperty('--st-font-scale', '1.25');
      }, theme);
      const review = page.getByRole('region', { name: 'Pull request review' });
      await expect(
        review.getByRole('heading', { name: 'Handle an empty selection' }),
      ).toBeVisible();
      const approve = review.getByRole('button', {
        name: 'Approve',
        exact: true,
      });
      // The finished review: the diff drawn, the bar's tools ready.
      await expect(approve).toBeEnabled();
      await expect(
        review.getByRole('button', { name: 'Refresh' }),
      ).toBeEnabled();
      await expect(review.getByText('Preparing changed files')).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`large-review-${width}.png`),
      });
      expect(
        await review.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await approve.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath(`large-review-${width}-decision.png`),
      });
      await approve.tap();
      const dialog = page.getByRole('dialog', { name: 'Approve pull request' });
      await expect(
        dialog.getByRole('button', { name: 'Cancel' }),
      ).toBeFocused();
      await expect(dialog.getByText(HEAD, { exact: true })).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(
        dialog.getByRole('button', { name: 'Approve', exact: true }),
      ).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(
        dialog.getByRole('button', { name: 'Cancel' }),
      ).toBeFocused();
      await page.screenshot({
        path: testInfo.outputPath(`large-confirm-${width}.png`),
        animations: 'disabled',
      });
      expect(
        await dialog.evaluate((el) =>
          Math.max(
            ...[el, ...el.querySelectorAll('div,p,code')].map(
              (child) => child.scrollWidth - child.clientWidth,
            ),
          ),
        ),
      ).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(approve).toBeFocused();
      expect(fixture.writes).toEqual([]);
    });
  }
});
