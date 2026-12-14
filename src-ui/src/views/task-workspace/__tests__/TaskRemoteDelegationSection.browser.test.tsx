import { resolve } from 'node:path';
import type { TaskRemoteDelegations } from '@kontourai/station-contracts/task-graph';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

const resourceId = 'git.example/acme/customer-onboarding-and-reporting';
const history: TaskRemoteDelegations = {
  more: false,
  attempts: [
    {
      attemptId: 'review',
      environmentId: 'studio',
      runnerName: 'Studio',
      evidence: {
        state: 'accepted',
        taskId: 'review-task',
        turnId: 'review-turn',
        workspaceRevision: {
          resourceId,
          scheme: 'git-commit',
          value: 'a'.repeat(64),
          checkedAt: '2026-12-11T15:30:00.000Z',
        },
      },
    },
  ],
};

const reads: Record<string, string> = {
  'station-sdk': `export const useTaskRemoteDelegationsQuery = () => ({data: ${JSON.stringify(history)}})`,
  ApiBaseContext:
    "export const useHostRequestAuthorityScope = () => ({apiBase: 'http://station.test', authorityKey: 'operator', isCurrent: () => true})",
  useSurfaceVisibilityFlags:
    "export const useSurfaceVisibilityFlags = () => new Set(['peer-delegation-recovery'])",
};

const plugin: Plugin = {
  name: 'runner-history',
  setup(builder) {
    builder.onResolve(
      { filter: /\/(station-sdk|ApiBaseContext|useSurfaceVisibilityFlags)$/ },
      ({ path }) => ({
        path: path.slice(path.lastIndexOf('/') + 1),
        namespace: 'runner-history',
      }),
    );
    builder.onLoad(
      { filter: /.*/, namespace: 'runner-history' },
      ({ path }) => ({ contents: reads[path] }),
    );
  },
};

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {TaskRemoteDelegationSection} from './src-ui/src/views/task-workspace/TaskRemoteDelegationSection';
  import './src-ui/src/views/TaskWorkspaceView.css';
  const task = {id:'review', sessionId:'lead', createdAt:'2026-12-11T15:30:00.000Z'};
  createRoot(document.getElementById('root')).render(
    <main className="task-workspace" style={{maxWidth:840, padding:16}}>
      <TaskRemoteDelegationSection task={task} />
    </main>
  );
`;

test('runner evidence keeps the resource left and status right with tap and keyboard disclosures', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [plugin],
    { hasTouch: true },
  );
  try {
    const style = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await style.evaluate((element) => document.head.prepend(element));
    const panel = page.getByRole('region', { name: 'Remote delegations' });
    const runner = panel.locator('summary').filter({ hasText: 'Studio' });
    const ids = panel.getByText('Run IDs');
    const turn = panel.getByText('review-turn');
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await runner.evaluate((e) => e.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(44);
      if (width === 320) await runner.tap();
      else await runner.press('Enter');
      const resource = panel.getByText(resourceId);
      await resource.waitFor();
      const bounds = await resource.evaluate((element) => {
        const heading = element.closest('header')!.getBoundingClientRect();
        return { left: heading.left, right: heading.right };
      });
      expect(
        await resource.evaluate((e) => e.getBoundingClientRect().left),
      ).toBeCloseTo(bounds.left, 0);
      expect(
        await panel
          .getByText('Matched')
          .evaluate((e) => e.getBoundingClientRect().right),
      ).toBeCloseTo(bounds.right, 0);
      expect(await turn.isVisible()).toBe(false);
      expect(
        await ids.evaluate((e) => e.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(44);
      if (width === 320) await ids.tap();
      else await ids.press('Enter');
      expect(await turn.isVisible()).toBe(true);
      expect(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
        true,
      );
      await ids.press('Enter');
      await runner.press('Enter');
      expect(await resource.isVisible()).toBe(false);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
