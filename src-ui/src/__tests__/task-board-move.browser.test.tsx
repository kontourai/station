import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/** The real board; only what it reads and writes at the Station is given. */
const station: Plugin = {
  name: 'board-station',
  setup(builder) {
    builder.onResolve({ filter: /^@kontourai\/station-sdk$/ }, async (args) => {
      if (args.pluginData?.real) return;
      const real = await builder.resolve(args.path, {
        resolveDir: args.resolveDir,
        kind: args.kind,
        pluginData: { real: true },
      });
      return { path: real.path, namespace: 'board-station' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'board-station' }, (args) => ({
      resolveDir: resolve(import.meta.dirname),
      contents: `
        export * from ${JSON.stringify(args.path)};
        import {StationHttpError} from '@kontourai/station-sdk/client';
        const read = (data) => ({data, isSuccess: true, isPending: false, isLoading: false, isError: false, error: null, refetch: async () => ({data})});
        export const useFeaturePreviewsQuery = () => read([]);
        export const useOrchestrationSessionsQuery = () => read([]);
        export const useOrchestrationSessionActivityQuery = () => read(undefined);
        export const useTaskPullRequestFactsQuery = () => read(window.facts);
        export const useUpdateTaskStatusMutation = () => ({mutateAsync: () => Promise.reject(new StationHttpError(409, 'locked', {code: 'task_status_locked', persisted: false}))});`,
    }));
  },
};
const fixture = `
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ProjectTaskBoard} from './src-ui/src/components/ProjectTaskBoard';
  import {useTaskBoardModel} from './src-ui/src/views/project-page/useTaskBoardModel';
  window.scope = {apiBase: 'http://station.test', authorityKey: 'a', isCurrent: () => true};
  const day = 86400000, ago = (days) => new Date(Date.now() - days * day).toISOString();
  const task = (id, title, more) => ({id, projectId: 'demo', title, description: '', status: 'todo', priority: 'normal', createdBy: 'user', createdAt: ago(9), updatedAt: ago(5), ...more});
  const tasks = [
    task('plain', 'Write the notes'), task('next', 'Check the build'),
    task('agent', 'Repaint the markers', {agentId: 'trail-writer'}), task('last', 'Count the markers'),
    task('done', 'Fix the map', {status: 'in_progress'}), task('after', 'Print the map', {status: 'in_progress'}),
  ];
  window.facts = {observedAt: ago(0), tasks: Object.fromEntries(tasks.map((one) => [one.id, {taskCreatedAt: one.createdAt, pullRequests: one.id === 'done' ? [{provider: 'github', host: 'github.com', repository: {owner: 'acme', name: 'app'}, ref: '7', url: 'https://github.com/acme/app/pull/7', observedAt: ago(0), status: {state: 'current', pullRequestState: 'MERGED', mergeability: 'unknown'}}] : []}]))};
  function Board() {
    const model = useTaskBoardModel({projectSlug: 'demo', tasks, tasksSettled: true, agents: [], readPullRequests: true, live: false});
    if (model.status === 'loading') return <p>loading</p>;
    return <ProjectTaskBoard {...model} list={window.list} tasks={new Map(tasks.map((one) => [one.id, one]))} settled onOpenTask={() => {}} onOpenPullRequest={() => {}} onAction={() => {}} />;
  }
  window.show = (list) => { window.list = list; createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><main style={{padding: 16}}><Board /></main></QueryClientProvider>); };
`;

export async function openBoard(width: number, list = false) {
  const view = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope, station],
    {
      viewport: { width, height: 900 },
      hasTouch: width < 1000,
      reducedMotion: 'reduce',
    },
  );
  await view.page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await view.page.evaluate(
    (asList) =>
      (window as unknown as { show(list: boolean): void }).show(asList),
    list,
  );
  const move = async (title: string) => {
    const card = view.page.locator('.task-card').filter({ hasText: title });
    await card.waitFor();
    await card.locator('.task-card__title').click({ button: 'right' });
    await view.page.getByRole('menuitem', { name: 'Blocked' }).click();
    await card.getByText('Not moved').waitFor();
    return card;
  };
  return { ...view, move };
}

for (const width of [390, 1440])
  test(`at ${width}px a refused move stands in the card's own line and moves no card`, async () => {
    const { page, browser, errors, move } = await openBoard(width);
    try {
      for (const title of width === 390
        ? ['Write the notes', 'Repaint the markers']
        : ['Write the notes', 'Repaint the markers', 'Fix the map']) {
        const card = page.locator('.task-card').filter({ hasText: title });
        await card.waitFor();
        const stand = () =>
          page
            .locator('.task-card')
            .evaluateAll((cards) =>
              cards.map((one) => Math.round(one.getBoundingClientRect().top)),
            );
        const before = await stand();
        await move(title);
        expect(await stand(), title).toEqual(before);
        expect(await card.textContent()).toContain(
          'This Task is still starting.',
        );
        // In the card's line there is nothing to put away.
        expect(
          await card.getByRole('button', { name: 'Dismiss' }).count(),
        ).toBe(0);
        const covered = await card
          .locator('.attached-notice__strip[data-tone]')
          .evaluate((strip) => {
            const over = strip.getBoundingClientRect();
            return [...document.querySelectorAll('.task-card :is(a, button)')]
              .filter((control) => !control.closest('.attached-notice'))
              .filter((control) => {
                const box = control.getBoundingClientRect();
                return (
                  Math.min(box.bottom, over.bottom) -
                    Math.max(box.top, over.top) >
                    1.5 &&
                  Math.min(box.right, over.right) -
                    Math.max(box.left, over.left) >
                    1.5
                );
              })
              .map((control) => control.textContent);
          });
        expect(covered, title).toEqual([]);
        // Nor is it cut off by the column, also under its last card.
        expect(
          await card
            .locator('.attached-notice__strip[data-tone]')
            .evaluate((strip) => {
              const column = strip.closest('.project-task-board__cards')!;
              return column.scrollHeight - column.clientHeight;
            }),
          title,
        ).toBe(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
