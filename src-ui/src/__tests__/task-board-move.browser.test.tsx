import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
  serveStationFonts,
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
        export const useUpdateTaskStatusMutation = () => ({mutateAsync: () => Promise.reject(new StationHttpError(409, 'refused', {persisted: false, ...(window.refusal ?? {code: 'task_status_locked'})}))});`,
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
    serveStationFonts,
  );
  try {
    await view.page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    // Both the refusal and the action beside it determine what fits.
    await view.page.evaluate(async (asList) => {
      for (const font of ['400 13px "DM Sans"', '500 12px "Hanken Grotesk"'])
        if (!(await document.fonts.load(font)).length) throw Error(font);
      (window as unknown as { show(list: boolean): void }).show(asList);
    }, list);
    await view.page.locator('.task-card').first().waitFor();
    await view.page.evaluate(() => document.fonts.ready);
  } catch (error) {
    await view.browser.close();
    throw error;
  }
  const move = async (title: string) => {
    const card = view.page.locator('.task-card').filter({ hasText: title });
    await card.waitFor();
    await card.locator('.task-card__title').click({ button: 'right' });
    await view.page.getByRole('menuitem', { name: 'Blocked' }).click();
    await card.getByText('Not moved:').waitFor();
    return card;
  };
  return { ...view, move };
}

const NOTICE = '.attached-notice__strip[data-tone]';

// 1040: the narrowest columns the board has.
for (const [width, list, refusal] of [
  [390, false],
  [1040, false],
  // The longest of the short reasons.
  [390, false, { from: 'in_progress', to: 'blocked' }],
  [1040, false, { from: 'in_progress', to: 'blocked' }],
  [1440, false],
  [320, true],
  [390, true],
  [1440, true],
] as const)
  test(`at ${width}px${list ? ' in the list' : ''} a refused move${refusal ? ' of a moved Task' : ''} stands inside its card and moves nothing`, async () => {
    const { page, browser, errors, move } = await openBoard(width, list);
    if (refusal)
      await page.evaluate((details) => {
        (window as unknown as { refusal: unknown }).refusal = {
          code: 'task_status_transition_refused',
          details,
        };
      }, refusal);
    try {
      for (const title of width < 700 && !list
        ? ['Write the notes', 'Repaint the markers']
        : // This one is in progress already.
          refusal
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
        expect(
          await card.locator(NOTICE).getByRole('status').textContent(),
        ).toBe(
          refusal
            ? 'Not moved: now In progress.'
            : 'Not moved: still starting.',
        );
        expect(await stand(), title).toEqual(before);
        const seen = await card.locator(NOTICE).evaluate((strip) => {
          const over = strip.getBoundingClientRect();
          const inside = strip.closest('.task-card')!.getBoundingClientRect();
          const words = strip.querySelector('.attached-notice__text')!;
          const text = document.createRange();
          text.selectNodeContents(words.querySelector('span')!.firstChild!);
          const said = text.getBoundingClientRect();
          return {
            leaves:
              over.bottom > inside.bottom - 1 ||
              over.left < inside.left ||
              over.right > inside.right,
            lines: text.getClientRects().length,
            // Between the lines of text and the border.
            air: Math.min(said.top - over.top, over.bottom - said.bottom) >= 2,
            // No line of the card is half covered.
            sliced: [
              ...strip
                .closest('.task-card')!
                .querySelectorAll('.task-agent-line__updated'),
            ].some((line) => {
              const box = line.getBoundingClientRect();
              return box.bottom > over.top + 1 && box.top < over.top - 1;
            }),
            details: strip.querySelectorAll('button').length,
            cut: words.scrollHeight > words.clientHeight + 6,
            covers: [
              ...document.querySelectorAll(
                '.task-card :is(a, button, .task-card__title)',
              ),
            ]
              .filter((control) => !control.closest('.attached-notice'))
              .filter((control) => {
                const box = control.getBoundingClientRect();
                return (
                  Math.min(box.bottom, over.bottom) -
                    Math.max(box.top, over.top) >
                    0.5 &&
                  Math.min(box.right, over.right) -
                    Math.max(box.left, over.left) >
                    0.5
                );
              })
              .map((control) => control.textContent),
          };
        });
        // There the button leaves room for half of it.
        const narrow =
          width === 1040 &&
          (title === 'Fix the map' ||
            (Boolean(refusal) && title === 'Repaint the markers'));
        expect(seen, title).toEqual({
          leaves: false,
          lines: narrow ? 2 : 1,
          air: true,
          sliced: false,
          cut: false,
          details: 0,
          covers: [],
        });
      }
      // Escape puts away what stands in the card one is in, a press any other.
      await page.locator('.task-card__title').first().press('Escape');
      const left = page.locator(NOTICE);
      for (let count = await left.count(); count; count -= 1)
        await left.first().click();
      expect(await left.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
