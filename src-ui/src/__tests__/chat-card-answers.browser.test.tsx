import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { expectNothingMoves } from '../../../tests/helpers/no-movement';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/** The real card; only its Station and its page are stand-ins. */
const STAND_INS: Record<string, string> = {
  '@kontourai/station-sdk': `
    export class StationHttpError extends Error {}
    export const taskQueries = {sessionRelations: () => ({queryKey: ['r']}), list: () => ({queryKey: ['t']})};
    export const useQueryClient = () => ({});
    export const useSessionRelationsQuery = () => ({data: {links: []}, error: window.linksFail ? new Error('no') : null, dataUpdatedAt: 1, refetch() {}});
    export const useCreateTaskMutation = () => ({isPending: false, mutateAsync: () => Promise.reject(new Error('Failed to fetch'))});`,
  '../../contexts/NavigationContext':
    'export const useNavigation = () => ({navigate() {}});',
  '../../contexts/ProjectsContext':
    'export const useProjects = () => ({projects: []});',
  '../../contexts/active-chats-store':
    'export const activeChatsStore = {getSnapshot: () => ({}), updateChat() {}};',
  '../../hooks/useSurfaceVisibilityFlags':
    "export const useSurfaceVisibilityFlags = () => new Set(['github-issue-import']);",
};
const cardHost: Plugin = {
  name: 'task-card-host',
  setup(builder) {
    builder.onResolve({ filter: /./ }, ({ path, importer }) =>
      importer.endsWith('/TaskProposalCard.tsx') && path in STAND_INS
        ? { path, namespace: 'task-card-host' }
        : undefined,
    );
    builder.onLoad(
      { filter: /.*/, namespace: 'task-card-host' },
      ({ path }) => ({ contents: STAND_INS[path] }),
    );
  },
};
const fixture = `
  import {createRoot} from 'react-dom/client';
  import {TaskProposalCard} from './src-ui/src/components/chat/TaskProposalCard';
  const proposal = {title: 'Repaint the trail markers', goal: 'Make the forks easy to follow.',
    doneWhen: ['Check all four junctions', 'Photograph the new arrows'], firstStep: 'Count faded markers.'};
  window.show = () => createRoot(document.getElementById('root')).render(<main style={{padding: 16}}>
    <p>Here is a proposed task.</p>
    <TaskProposalCard proposal={proposal} sessionId="s" turnId="t" projectId="trail" />
    <button className="button">Copy</button><p>The next message</p>
  </main>);
`;

for (const width of [320, 390, 1440])
  test(`at ${width}px a Task that wasn’t created says so in the card and moves nothing`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(
      fixture,
      [cardHost],
      {
        viewport: { width, height: 900 },
        hasTouch: width < 1000,
        reducedMotion: 'reduce',
      },
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.evaluate(() => (window as unknown as { show(): void }).show());
      const create = page.getByRole('button', { name: 'Create Task' });
      const later = page.getByRole('button', { name: 'Not now' });
      await create.waitFor();
      // The proposal's own text is set a moment after the card.
      await expect
        .poll(() => page.locator('.task-proposal .task-markdown').count())
        .toBe(4);
      const before = [await later.boundingBox(), await create.boundingBox()];
      await expectNothingMoves(page, {
        control: page.locator('.task-proposal__foot'),
        action: () => create.click(),
        message: page.getByText('Couldn’t confirm whether the Task'),
      });
      const after = [await later.boundingBox(), await create.boundingBox()];
      expect(after).toEqual(before);
      const strip = await page
        .locator('.attached-notice__strip[data-tone]')
        .boundingBox();
      for (const button of after)
        if (strip && button && strip.x + strip.width > button.x)
          expect(strip.y + strip.height).toBeLessThanOrEqual(button.y + 0.5);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
