import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  loadStationFonts,
  scrollBrowserFixture,
  serveStationFonts,
} from '../../../../src-ui/src/__tests__/scroll-browser-fixture.js';
import { resolveCssImports } from '../../../../tests/helpers/css-cascade-fixture.js';
import { taskHandoffFixture } from './helpers/task-handoff-fixture.js';

test('Task Details hands off a dispatch and explains why a link alone cannot start one', async () => {
  const f = await taskHandoffFixture();
  const dispatched = await f.dispatch();
  const missing = await f.unassigned();
  const linked = await f.unassigned(true);
  const tasks = [dispatched, missing, linked].map(
    ({ task: { id, createdAt, projectId } }) => ({ id, createdAt, projectId }),
  );
  const { page, browser, errors } = await scrollBrowserFixture(
    `
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {_setApiBase} from '@kontourai/station-sdk';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {useSurfaceVisibility} from './src-ui/src/hooks/useSurfaceVisibilityFlags';
    import {TaskSupervisionPanel} from './src-ui/src/views/task-workspace/TaskSupervisionPanel';
    import {applyTextSize} from './src-ui/src/lib/font-preferences';
    import './src-ui/src/components/control-surfaces.css';
    import './src-ui/src/views/TaskWorkspaceView.css';
    const authority={apiBase:location.origin,authorityKey:'operator',isCurrent:()=>true};
    _setApiBase(location.origin);
    setClientCredentialResolver(()=>({origin:location.origin,requestAuthority:authority}));
    document.documentElement.dataset.density='compact';
    applyTextSize(document.documentElement,125);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const root=createRoot(document.getElementById('root'));
    const tasks=${JSON.stringify(tasks)};
    function Details({task}) {
      const {flags,previewsLoading}=useSurfaceVisibility();
      return <main className="task-workspace__body" data-task={task.id}
        data-previews={previewsLoading?'loading':['coordinator-session','project-supervision'].filter(x=>flags.has(x)).join(' ')}
        style={{width:'100%',maxWidth:720,marginInline:'auto',overflow:'visible'}}>
        <TaskSupervisionPanel projectSlug={task.projectId} projectId={task.projectId} taskId={task.id} taskCreatedAt={task.createdAt} authority={authority}/>
      </main>;
    }
    window.showTask=index=>root.render(<QueryClientProvider client={client}>
      <NavigationProvider><Details task={tasks[index]}/></NavigationProvider>
    </QueryClientProvider>);
    window.refreshPreviews=()=>client.invalidateQueries({queryKey:['feature-previews']});
    window.showTask(0);
  `,
    [],
    { hasTouch: true, baseURL: 'https://station.test' },
    async (page) => {
      await serveStationFonts(page);
      await page.route('**/api/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (
          url.pathname !== '/api/feature-previews' &&
          !tasks.some(
            (task) => url.pathname === '/api/tasks/' + task.id + '/supervision',
          )
        )
          return route.abort();
        const response = await f.request(
          url.pathname + url.search,
          req.method(),
          req.postData() ? req.postDataJSON() : undefined,
        );
        await route.fulfill({
          status: response.status,
          contentType: 'application/json',
          body: await response.text(),
        });
      });
    },
  );
  try {
    page.setDefaultTimeout(6000);
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.evaluate(
      "document.head.prepend([...document.querySelectorAll('style')].at(-1))",
    );
    await loadStationFonts(page);
    const panel = page.getByRole('region', { name: 'Finish while I’m away' });
    const limits = panel.getByRole('button', { name: 'Set limits' });
    await panel.getByText('Checkout lead', { exact: true }).waitFor();
    await panel.getByText('Release coordinator', { exact: true }).waitFor();
    expect(await limits.isEnabled()).toBe(true);
    await limits.click();
    await page.getByRole('button', { name: 'Start handoff' }).click();
    const stop = page.getByRole('button', { name: 'Stop follow-ups' });
    await stop.waitFor();
    expect((await dispatched.read()).intent).toMatchObject({
      state: 'active',
      generation: 1,
    });
    await stop.click();
    await page.getByRole('button', { name: 'New handoff' }).waitFor();
    expect((await dispatched.read()).intent).toMatchObject({
      state: 'cancelled',
      generation: 2,
    });

    for (const [index, item] of [
      [1, missing],
      [2, linked],
    ] as const) {
      await page.evaluate('window.showTask(' + index + ')');
      await page.locator('main[data-task="' + item.task.id + '"]').waitFor();
      const notice = panel.getByText(
        'Handoff requires a Task started with Dispatch.',
        { exact: true },
      );
      await notice.waitFor();
      expect(await limits.isDisabled()).toBe(true);
      expect((await item.read()).intent).toBeNull();
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        for (const theme of ['light', 'dark']) {
          await page.evaluate(
            `document.documentElement.dataset.theme = '${theme}'`,
          );
          const layout = await page.evaluate(`(async () => {
            await document.fonts.ready;
            const el = document.querySelector('.task-away');
            const heading = el.querySelector('h4');
            const goal = el.querySelector('.task-away__plan > strong');
            const notice = el.querySelector(':scope > p');
            const button = el.querySelector('button');
            const edge = heading.getBoundingClientRect().left;
            const family = getComputedStyle(document.body).fontFamily;
            const bodySize = getComputedStyle(el).fontSize;
            return {
              fits: el.scrollWidth <= el.clientWidth,
              aligned: [goal, notice, button].every(node =>
                Math.abs(node.getBoundingClientRect().left - edge) < 1
              ),
              sharedFont: [heading, goal, notice, button].every(node =>
                getComputedStyle(node).fontFamily === family
              ),
              bodySize: [goal, notice].every(node =>
                getComputedStyle(node).fontSize === bodySize
              ),
            };
          })()`);
          expect(layout).toEqual({
            fits: true,
            aligned: true,
            sharedFont: true,
            bodySize: true,
          });
          for (const element of [notice, limits]) {
            const box = await element.boundingBox();
            if (!box) throw new Error('Missing visible handoff control');
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width);
            if (width < 400 && element === limits)
              expect(box.height).toBeGreaterThanOrEqual(44);
          }
        }
      }
    }
    // Observe a resolved flag set in the same React render, so even a failed
    // preview read cannot accidentally satisfy the hidden-panel assertion.
    for (const [off, on] of [
      ['coordinator-session', 'project-supervision'],
      ['project-supervision', 'coordinator-session'],
    ] as const) {
      await f.previews.setEnabled(off, false);
      await page.evaluate('window.refreshPreviews()');
      await page
        .locator('main[data-previews="' + on + '"]')
        .waitFor({ state: 'attached' });
      expect(
        await page.getByRole('region', { name: 'Project supervision' }).count(),
      ).toBe(0);
      await f.previews.setEnabled(off, true);
      await page.evaluate('window.refreshPreviews()');
      await limits.waitFor();
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
