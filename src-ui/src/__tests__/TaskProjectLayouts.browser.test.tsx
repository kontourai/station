import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const app = `
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { ConnectionsProvider } from '@kontourai/station-connect';
  import { deriveTaskLane, partitionTaskLanes } from '@kontourai/station-contracts/task-lane';
  import { ProjectTaskBoard } from './src-ui/src/components/ProjectTaskBoard';
  import { PageFrame } from './src-ui/src/components/page-frame';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import { TaskRoomHeader } from './src-ui/src/views/task-workspace/TaskRoomPage';
  import './src-ui/src/views/TaskWorkspaceView.css';
  import './src-ui/src/views/project-page/ProjectTasksSection.css';
  const task = {
    id: 'fixture-task', projectId: 'fixture-project', title: 'Review the release checklist',
    description: '', createdBy: 'operator', priority: 'normal', status: 'review',
    createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
  };
  const derived = deriveTaskLane({task, session: undefined, pullRequests: []});
  document.addEventListener('mount-task-layout-fixture', () => {
    createRoot(document.getElementById('root')).render(
    <ConnectionsProvider seedDefault={false}><NavigationProvider><QueryClientProvider client={new QueryClient()}>
      <PageFrame spec={{ title: 'Task', className: 'page-frame--workspace', body: 'fill' }} routeIdentity="fixture-task">
        <TaskRoomHeader task={task} projectId={task.projectId} projectSlug="fixture" derivation={derived} onDetails={() => {}} />
        <ProjectTaskBoard
          partition={partitionTaskLanes([derived])}
          derivations={new Map([[task.id, derived]])}
          presentations={new Map()}
          tasks={new Map([[task.id, task]])}
          selectedLane="in_review"
          settled
          onAction={() => {}}
          onOpenTask={() => {}}
        />
      </PageFrame>
    </QueryClientProvider></NavigationProvider></ConnectionsProvider>,
    );
  }, { once: true });
`;

test('on a phone the status and actions meet the touch floor and the selected lane fits', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    app,
    [
      {
        name: 'task-layout-read-fixtures',
        setup(builder) {
          const stubs: Record<string, string> = {
            ProjectTaskSharingControl:
              'export const ProjectTaskSharingControl = () => <div className="task-room-share"><button className="button" type="button">Share</button></div>;',
            ProjectTaskRoomPresence:
              'export const ProjectTaskRoomPresence = () => null;',
          };
          builder.onResolve(
            {
              filter: /(?:ProjectTaskSharingControl|ProjectTaskRoomPresence)$/,
            },
            (args) => ({
              path: args.path.split('/').at(-1) ?? '',
              namespace: 'task-layout-read-fixtures',
            }),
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
    { hasTouch: true, isMobile: true },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.evaluate(() => {
      document.dispatchEvent(new Event('mount-task-layout-fixture'));
    });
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
    expect(statusBox?.width).toBeGreaterThan(160);
    expect(shareBox?.y).toBe(statusBox?.y);
    expect(actionsBox?.y).toBe(statusBox?.y);
    expect(actionsBox?.width).toBeGreaterThanOrEqual(44);
    await expect
      .poll(() =>
        page
          .getByRole('button', { name: 'In review 1' })
          .getAttribute('aria-pressed'),
      )
      .toBe('true');
    const lane = page.getByRole('region', { name: 'In review', exact: true });
    expect((await lane.boundingBox())?.width).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: 'Done 0' }).click();
    expect(
      await page
        .getByRole('region', { name: 'Done', exact: true })
        .getByText('Nothing here')
        .isVisible(),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
