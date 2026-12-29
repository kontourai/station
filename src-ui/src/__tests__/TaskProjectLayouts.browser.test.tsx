import { basename, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const branch =
  'station/task/task-96c7d1de-2534-4224-a1df-e6c7a18c6372-bd903e4e';

const app = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { ConnectionsProvider } from '@kontourai/station-connect';
  import { deriveTaskLane, partitionTaskBoard } from '@kontourai/station-contracts/task-lane';
  import { ProjectTaskBoard } from './src-ui/src/components/ProjectTaskBoard';
  import { PageSection } from './src-ui/src/components/PageSection';
  import { PageFrame } from './src-ui/src/components/page-frame';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import { TaskRoomHeader, TaskRoomRail } from './src-ui/src/views/task-workspace/TaskRoomPage';
  import { setStreamConnectionState } from './src-ui/src/hooks/orchestration/streamConnectionState';
  import './src-ui/src/views/TaskWorkspaceView.css';
  import './src-ui/src/views/project-page/ProjectTasksSection.css';
  window.stream = setStreamConnectionState;
  const task = {
    id: 'fixture-task', projectId: 'fixture-project', title: 'Review the release checklist',
    description: '', createdBy: 'operator', priority: 'normal', status: 'review',
    taskWorktree: { path: '/fixture/worktree', branch: '${branch}' },
    createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
  };
  const pr = {
    provider: 'github', host: 'github.com', repository: {owner: 'fixture', name: 'release'},
    ref: '12', url: 'https://example.test/pull/12', observedAt: task.updatedAt,
    status: {state: 'current', pullRequestState: 'OPEN', readiness: 'clean', mergeability: 'mergeable'},
  };
  const derived = deriveTaskLane({task, session: undefined, pullRequests: [pr]});
  const presentations = new Map();
  const tasks = new Map([[task.id, task]]);
  const partition = partitionTaskBoard([derived]);
  const delivery = new Map([['fixture-session', [{
    chatSessionId: 'fixture-chat', clientTurnId: 'fixture-turn', createdAt: task.updatedAt,
  }]]]);
  const withDelivery = { ...derived, evidence: { ...derived.evidence, sessionId: 'fixture-session' } };
  function FixtureBody() {
    const [list, setList] = useState(false);
    return <>
      <TaskRoomHeader task={task} projectId={task.projectId} projectSlug="fixture" derivation={derived} onDetails={() => {}} />
      <TaskRoomRail task={task} onBrief={() => {}} />
      <PageSection title="Activity">No activity yet.</PageSection>
      <button type="button" onClick={() => setList(!list)}>{list ? 'Show Board' : 'Show List'}</button>
      <ProjectTaskBoard
        partition={partition}
        derivations={new Map([[task.id, withDelivery]])}
        presentations={presentations}
        tasks={tasks}
        delivery={delivery}
        list={list}
        selectedLane="in_review"
        settled
        onAction={() => {}}
        onOpenTask={() => {}}
        onOpenPullRequest={() => {}}
      />
    </>;
  }
  document.addEventListener('mount-task-layout-fixture', () => {
    createRoot(document.getElementById('root')).render(
    <ConnectionsProvider seedDefault={false}><NavigationProvider><QueryClientProvider client={new QueryClient()}>
      <PageFrame spec={{ title: 'Task', className: 'page-frame--workspace', body: 'fill' }} routeIdentity="fixture-task">
        <FixtureBody />
      </PageFrame>
    </QueryClientProvider></NavigationProvider></ConnectionsProvider>,
    );
  }, { once: true });
`;

async function taskLayoutPage(width = 390) {
  const { browser, page, errors } = await scrollBrowserFixture(
    app,
    [
      {
        name: 'task-layout-read-fixtures',
        setup(builder) {
          builder.onResolve(
            { filter: /\/contexts\/ApiBaseContext$/ },
            (args) =>
              basename(args.importer) === 'ProjectTaskSharingControl.tsx'
                ? {
                    path: 'share-authority',
                    namespace: 'task-layout-read-fixtures',
                  }
                : undefined,
          );
          const stubs: Record<string, string> = {
            'share-authority': `
              const authority = { apiBase: location.origin, authorityKey: 'fixture-operator', isCurrent: () => true };
              export const useHostRequestAuthorityScope = () => authority;
            `,
            'project-access': `
              const unavailable = { data: { enable: 'unavailable' } };
              export const useProjectAccess = () => ({ query: {} });
              export const useProjectSharingEnablement = () => unavailable;
              export const projectAccessRefusal = () => undefined;
            `,
            'project-shared-tasks': `
              import { StationHttpError } from '@kontourai/station-sdk/client';
              export const getProjectSharedTaskPublication = async () => { throw new StationHttpError(404, 'Task sharing unavailable'); };
              export const shareProjectTask = async () => { throw new Error('Unexpected Share write'); };
              export const unshareProjectTask = shareProjectTask;
            `,
            ProjectTaskRoomPresence:
              'export const ProjectTaskRoomPresence = () => null;',
            ProjectTaskRoomContext: `
              import { useSyncExternalStore } from 'react';
              const room = { presenceError: "Others can't see that you're here.", retryPresence: () => { window.retried = true; } };
              const subscribe = (listen) => { addEventListener('presence', listen); return () => removeEventListener('presence', listen); };
              export const useProjectTaskRoomContext = () => useSyncExternalStore(subscribe, () => window.refused ? room : null);
            `,
            'project-task-rooms': `
              export const useProjectTaskRoomDocumentQuery = () => ({
                data: { kind: 'snapshot', text: '# Goal\\nPrepare the release.\\n\\n## Done when\\n- [ ] Keep the release checklist' },
              });
              export const usePlanProjectTaskRoomEditMutation = () => ({});
              export const useSubmitProjectTaskRoomBatchMutation = () => ({});
              export const refetchAuthoritativeProjectTaskRoomDocument = () => {};
            `,
          };
          builder.onResolve(
            {
              filter:
                /(?:ProjectTaskRoomPresence|ProjectTaskRoomContext|@kontourai\/station-sdk\/(?:project-task-rooms|project-access|project-shared-tasks))$/,
            },
            (args) => {
              const name = args.path.split('/').at(-1) ?? '';
              if (
                (name === 'project-access' ||
                  name === 'project-shared-tasks') &&
                basename(args.importer) !== 'ProjectTaskSharingControl.tsx'
              )
                return;
              if (
                name === 'ProjectTaskRoomContext' &&
                ![
                  'ProjectTaskRoomPresenceNotice.tsx',
                  'TaskRoomPage.tsx',
                ].includes(basename(args.importer))
              )
                return;
              if (
                name === 'project-task-rooms' &&
                basename(args.importer) !== 'TaskRoomPage.tsx'
              )
                return;
              return { path: name, namespace: 'task-layout-read-fixtures' };
            },
          );
          builder.onLoad(
            { filter: /.*/, namespace: 'task-layout-read-fixtures' },
            (args) => ({
              contents: stubs[args.path],
              loader: 'tsx',
              resolveDir: process.cwd(),
            }),
          );
        },
      },
    ],
    { hasTouch: true, isMobile: true, viewport: { width, height: 844 } },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.evaluate(() => {
      document.dispatchEvent(new Event('mount-task-layout-fixture'));
    });
    return { browser, page, errors };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function expectAppLink(page: Page, name: string) {
  const style = await page
    .getByRole('link', { name, exact: true })
    .evaluate((link) => {
      const reference = document.createElement('span');
      reference.style.color = 'var(--k-action)';
      reference.style.fontSize = 'var(--k-text-sm)';
      link.parentElement?.append(reference);
      const expected = getComputedStyle(reference);
      const actual = getComputedStyle(link);
      const values = [
        actual.color,
        actual.fontSize,
        expected.color,
        expected.fontSize,
      ];
      reference.remove();
      return values;
    });
  expect(style.slice(0, 2)).toEqual(style.slice(2));
}

test('the worktree branch fits in the Board card at phone and desktop widths', async () => {
  const { browser, page, errors } = await taskLayoutPage();
  try {
    const lane = page.getByRole('region', { name: 'In review', exact: true });
    await lane.getByText(branch, { exact: true }).waitFor();
    const out = process.env.STATION_TASK_HEADER_SCREENSHOTS;
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      // The media query changes the layout before the selected lane scrolls
      // into place. Its branch is in the DOM throughout that transition.
      const layout = width === 1440 ? 'board' : 'swipe';
      await page
        .locator(`.project-task-board[data-layout="${layout}"]`)
        .waitFor();
      if (layout === 'board') {
        const headings = await page
          .locator(
            '.project-task-board__lane-header, .project-task-board__shelf > button',
          )
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const style = getComputedStyle(node);
              return [style.fontSize, style.fontWeight];
            }),
          );
        expect(headings).toHaveLength(7);
        expect(headings).toEqual(Array(7).fill(headings[0]));
      }
      if (width === 320) {
        await page.evaluate(() => {
          document.documentElement.dataset.density = 'compact';
          document.documentElement.style.setProperty('--st-font-scale', '1.25');
        });
      }
      if (layout === 'swipe') {
        await expect
          .poll(() =>
            lane.evaluate((section) => {
              const box = section.getBoundingClientRect();
              return box.left >= 0 && box.right <= window.innerWidth;
            }),
          )
          .toBe(true);
      }
      if (out) {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((mode) => {
            document.documentElement.dataset.theme = mode;
          }, theme);
          await captureSettledScreenshot(page, `${out}/${width}-${theme}.png`);
        }
      }
      for (const [name, surface] of Object.entries({ lane })) {
        const label = surface.getByText(branch, { exact: true });
        const row = await surface.boundingBox();
        if (!row) throw new Error(`Missing ${name} at ${width}px`);
        const bounds = await label.evaluate((tag) => {
          const range = document.createRange();
          range.selectNodeContents(tag);
          const text = range.getBoundingClientRect();
          const box = tag.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            textFits:
              text.left >= box.left &&
              text.right <= box.right &&
              text.top >= box.top &&
              text.bottom <= box.bottom,
          };
        });
        const context = `${name} at ${width}px`;
        expect
          .soft(bounds.left, context)
          .toBeGreaterThanOrEqual(Math.max(row.x, 0));
        expect
          .soft(bounds.right, context)
          .toBeLessThanOrEqual(Math.min(row.x + row.width, width));
        expect.soft(bounds.textFits, context).toBe(true);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('on a phone the status and actions meet the touch floor and the selected lane fits', async () => {
  const { browser, page, errors } = await taskLayoutPage();
  try {
    const status = page.getByRole('button', {
      name: 'Status: In review. Change status',
    });
    await expect.poll(async () => errors[0] ?? (await status.count())).toBe(1);
    const [statusBox, shareBox, actionsBox] = await Promise.all([
      status.boundingBox(),
      page.getByRole('button', { name: 'Share' }).boundingBox(),
      page.getByRole('button', { name: 'Task actions' }).boundingBox(),
    ]);
    expect(statusBox?.height).toBeGreaterThanOrEqual(44);
    // As wide as its words, all of them readable. The title needs the rest.
    expect(statusBox?.width).toBeGreaterThanOrEqual(44);
    expect(statusBox?.width).toBeLessThan(160);
    expect(
      await status.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect(shareBox?.y).toBe(statusBox?.y);
    expect(actionsBox?.y).toBe(statusBox?.y);
    expect(actionsBox?.width).toBeGreaterThanOrEqual(44);
    const pullRequest = page
      .getByRole('region', { name: 'In review', exact: true })
      .getByRole('button', { name: 'PR #12 · Ready to merge' });
    const pullRequestBox = await pullRequest.boundingBox();
    expect(pullRequestBox?.height).toBeGreaterThanOrEqual(44);
    expect(pullRequestBox?.width).toBeGreaterThanOrEqual(44);
    expect(
      await pullRequest.evaluate(
        (button) => getComputedStyle(button).borderTopWidth,
      ),
    ).toBe('0px');
    await expect
      .poll(() =>
        page
          .getByRole('button', { name: 'In review · 1' })
          .getAttribute('aria-pressed'),
      )
      .toBe('true');
    const lane = page.getByRole('region', { name: 'In review', exact: true });
    expect((await lane.boundingBox())?.width).toBeLessThanOrEqual(390);
    const lanePicker = page.getByRole('group', { name: 'Task lanes' });
    const pickerLeft = (await lanePicker.boundingBox())?.x;
    await page.getByRole('button', { name: 'Done · 0' }).click();
    expect(
      await page
        .getByRole('region', { name: 'Done', exact: true })
        .getByText('Nothing here')
        .isVisible(),
    ).toBe(true);
    expect((await lanePicker.boundingBox())?.x).toBe(pickerLeft);
    const checklistRow = page.locator('label', {
      hasText: 'Keep the release checklist',
    });
    expect((await checklistRow.boundingBox())?.height).toBeGreaterThanOrEqual(
      44,
    );

    await page.getByRole('button', { name: 'Show List' }).click();
    const list = page.locator('.project-task-board[data-layout="list"]');
    const listTargets = [
      list.getByRole('link', {
        name: 'Open Task: Review the release checklist',
      }),
      list.getByRole('button', { name: 'PR #12 · Ready to merge' }),
      list.getByRole('button', {
        name: 'Check delivery in Review the release checklist',
      }),
      list.getByRole('button', { name: /Blocked · 0/ }),
    ];
    for (const target of listTargets) {
      expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await expectAppLink(page, 'Open Task: Review the release checklist');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a refused presence sits below the Task controls without moving them', async () => {
  const { browser, page, errors } = await taskLayoutPage();
  try {
    const controls = [
      page.getByRole('button', {
        name: 'Status: In review. Change status',
      }),
      page.getByRole('button', { name: 'Share', exact: true }),
      page.getByRole('button', { name: 'Task actions' }),
    ];
    await controls[0].waitFor();
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      // React swaps the header's layout just after the resize.
      await page
        .locator(
          width > 768
            ? '.task-room-header-controls:not([data-phone])'
            : '.task-room-header-controls[data-phone]',
        )
        .waitFor();
      const boxes = () =>
        Promise.all(controls.map((control) => control.boundingBox()));
      // Where it is. What is still loading there has its own height.
      const below = async () => {
        const box = await page
          .locator('.task-room-header-notices ~ *')
          .first()
          .boundingBox();
        return box && { x: box.x, y: box.y, width: box.width };
      };
      const before = await boxes();
      const belowBefore = await below();
      await page.evaluate(
        'window.refused = true; dispatchEvent(new Event("presence"))',
      );
      const alert = page.locator('.task-room-presence-notice [data-tone]');
      await alert.getByText("Others can't see that you're here.").waitFor();
      expect(await boxes(), `${width}px: controls stay put`).toEqual(before);
      expect(await below(), `${width}px: the page stays put`).toEqual(
        belowBefore,
      );
      const notice = (await alert.boundingBox())!;
      for (const box of before)
        expect(notice.y, `${width}px: below the controls`).toBeGreaterThan(
          box!.y + box!.height - 1,
        );
      expect(notice.x + notice.width).toBeLessThanOrEqual(width);
      const retry = alert.getByRole('button', { name: 'Try now' });
      expect(
        Math.round((await retry.boundingBox())!.height),
      ).toBeGreaterThanOrEqual(44);
      await controls[2].focus();
      await page.keyboard.press('Tab');
      expect(
        await retry.evaluate((node) => node === document.activeElement),
        `${width}px: Try now follows the controls`,
      ).toBe(true);
      await page.keyboard.press('Enter');
      expect(await page.evaluate('window.retried')).toBe(true);
      await page.evaluate(
        'window.refused = false; window.retried = false; dispatchEvent(new Event("presence"))',
      );
      await alert.waitFor({ state: 'detached' });
      expect(await boxes()).toEqual(before);

      // Live updates fall behind, then are current again.
      await page.evaluate(
        "window.stream('', 'caught-up', 1); window.stream('', 'interrupted', 2); window.stream('', 'receiving', 3)",
      );
      const behind = page.locator('.task-room-stream-notice [data-tone]');
      await behind.getByText('Catching up…').waitFor();
      expect(await below(), `${width}px: the page stays put`).toEqual(
        belowBefore,
      );
      expect(await boxes()).toEqual(before);
      const box = (await behind.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      // One line high, below every control, and a press goes through it.
      expect(box.height, `${width}px: one line`).toBeLessThan(40);
      for (const control of before)
        expect(box.y).toBeGreaterThan(control!.y + control!.height - 1);
      expect(
        await behind.evaluate((node) => getComputedStyle(node).pointerEvents),
      ).toBe('none');
      const shots = process.env.TASK_NOTICE_SHOTS;
      if (shots)
        await captureSettledScreenshot(page, `${shots}/${width}-behind.png`);
      // Both at once: the one with a next step, and nothing over its button.
      await page.evaluate(
        'window.refused = true; dispatchEvent(new Event("presence"))',
      );
      await alert.waitFor();
      expect(await behind.count()).toBe(0);
      if (shots)
        await captureSettledScreenshot(page, `${shots}/${width}-presence.png`);
      await page.evaluate(
        'window.refused = false; dispatchEvent(new Event("presence"))',
      );
      await behind.waitFor();
      await page.evaluate("window.stream('', 'caught-up')");
      await behind.waitFor({ state: 'detached', timeout: 15_000 });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('the Share reason stays inside 390 px without resizing the Task header', async () => {
  const { browser, page, errors } = await taskLayoutPage();
  try {
    const share = page.getByRole('button', { name: 'Share', exact: true });
    const header = page.locator('.task-room-header-controls');
    const reason = page.getByRole('group', {
      name: 'Why sharing is unavailable',
    });
    await share.waitFor();
    const before = await header.boundingBox();
    expect(before).not.toBeNull();
    expect(await reason.count()).toBe(0);
    await share.focus();
    await reason.getByText("Sharing isn't available from here.").waitFor();
    const box = await reason.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect((await header.boundingBox())?.height).toBe(before?.height);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    const settings = reason.getByRole('link', { name: 'Sharing settings' });
    expect(await settings.getAttribute('href')).toBe(
      '/settings?view=system&highlight=project-sharing',
    );
    await expectAppLink(page, 'Sharing settings');
    await page.keyboard.press('Tab');
    expect(
      await settings.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await reason.waitFor({ state: 'hidden' });
    expect(
      await share.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('phone lane counts stay readable and Done opens by touch and keyboard', async () => {
  const { browser, page, errors } = await taskLayoutPage(360);
  try {
    const picker = page.getByRole('group', { name: 'Task lanes' });
    await picker.waitFor();
    const layout = await picker.getByRole('button').evaluateAll((options) =>
      options.map((option) => {
        const button = option.getBoundingClientRect();
        const [label, count] = Array.from(option.children, (child) =>
          child.getBoundingClientRect(),
        );
        return {
          left: button.left,
          right: button.right,
          top: button.top,
          bottom: button.bottom,
          labelRight: label.right,
          countLeft: count.left,
          countRight: count.right,
        };
      }),
    );
    expect(layout).toHaveLength(4);
    for (const [index, item] of layout.entries()) {
      expect(item.labelRight).toBeLessThan(item.countLeft);
      expect(item.countRight).toBeLessThan(item.right);
      for (const previous of layout.slice(0, index)) {
        expect(item.top >= previous.bottom || item.left >= previous.right).toBe(
          true,
        );
      }
    }
    const done = picker.getByRole('button', { name: 'Done · 0' });
    await done.tap();
    const underlined = await picker.getByRole('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const style = getComputedStyle(button);
        return (
          Number.parseFloat(style.borderBottomWidth) > 0 &&
          style.borderBottomColor !== 'rgba(0, 0, 0, 0)'
        );
      }),
    );
    expect(underlined).toEqual([false, false, false, true]);
    const doneLane = page.getByRole('region', { name: 'Done', exact: true });
    await expect
      .poll(() =>
        doneLane.evaluate((lane) => {
          const rect = lane.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth;
        }),
      )
      .toBe(true);
    expect(await doneLane.getByText('Nothing here').isVisible()).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    const first = picker.getByRole('button', { name: 'To do · 0' });
    await first.tap();
    expect(
      await picker.evaluate((strip) => strip.scrollWidth - strip.clientWidth),
    ).toBeLessThanOrEqual(1);
    await picker.getByRole('button', { name: 'In review · 1' }).focus();
    await page.keyboard.press('Tab');
    expect(
      await done.evaluate((button) => button === document.activeElement),
    ).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(() => done.getAttribute('aria-pressed')).toBe('true');

    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 700 });
      await expect
        .poll(() =>
          done.evaluate((button) => {
            const rect = button.getBoundingClientRect();
            const strip = button.closest('fieldset')!.getBoundingClientRect();
            const style = getComputedStyle(button);
            const ring =
              Number.parseFloat(style.outlineWidth) +
              Number.parseFloat(style.outlineOffset);
            return (
              button === document.activeElement &&
              ring > 0 &&
              rect.right + ring <= strip.right &&
              rect.bottom + ring <= strip.bottom &&
              button.contains(
                document.elementFromPoint(
                  rect.right - 4,
                  rect.top + rect.height / 2,
                ),
              )
            );
          }),
        )
        .toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('the goal stands on the page itself, and its links start where its words do', async () => {
  const { browser, page, errors } = await taskLayoutPage(1440);
  try {
    const text = page.getByText('Prepare the release.', { exact: true });
    await text.waitFor();
    expect(
      await text.evaluate((goal) => goal.closest('[data-page-section]')),
    ).toBeNull();
    // Still a heading for whoever goes from heading to heading.
    expect(
      await page.getByRole('heading', { name: 'Goal', exact: true }).count(),
    ).toBe(1);
    expect(await page.getByText('0 of 1', { exact: true }).count()).toBe(1);
    const edit = page.getByRole('button', { name: 'Edit plan' });
    const start = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    };
    expect(
      Math.abs((await edit.evaluate(start)) - (await text.evaluate(start))),
    ).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
