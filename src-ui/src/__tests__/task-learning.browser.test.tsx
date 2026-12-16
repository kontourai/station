import { resolve } from 'node:path';
import type { TaskLearningPromotion } from '@kontourai/station-contracts/task-memory';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

test('a completed Task shows the full destination and keeps edits when a store disappears or reconnects', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {_setApiBase} from '@kontourai/station-sdk';
    import {TaskLearningPanel} from './src-ui/src/views/task-workspace/TaskLearningPanel';
    import './src-ui/src/views/TaskWorkspaceView.css';
    _setApiBase(location.origin);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    window.refreshLessons=()=>client.invalidateQueries();
    window.mount=()=>createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <main className="task-workspace page" style={{maxWidth:825}}>
          <div className="task-room-panel">
            <TaskLearningPanel taskId="task-1" projectSlug="atlas"/>
          </div>
        </main>
      </QueryClientProvider>);
  `);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const first = {
      rootId: 'root:first',
      registrationId: 'first',
      displayName: 'Release checklists',
    };
    const second = {
      rootId: 'root:second',
      registrationId: 'second',
      displayName: 'Operations playbooks and notes from the release team',
    };
    let stores = [first, second];
    let readFailure: 503 | 404 | undefined;
    const refused: TaskLearningPromotion[] = [];
    const sent: TaskLearningPromotion[] = [];
    const routePath = '/api/tasks/task-1/room/memory/learning';
    await page.route('**/api/**', (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === routePath && request.method() === 'GET') {
        if (readFailure)
          return route.fulfill({
            status: readFailure,
            json: { success: false, error: 'Could not load lessons' },
          });
        const review = sent.length
          ? {
              state: 'promoted',
              rootId: sent[0]!.rootId,
              knowledgeRecordId: 'lesson',
            }
          : { state: 'open' };
        return route.fulfill({
          json: {
            success: true,
            data: {
              version: 1,
              taskId: 'task-1',
              projectSlug: 'atlas',
              offered: true,
              stores,
              candidates: [
                {
                  record: {
                    key: 'storage-engine',
                    kind: 'decision',
                    version: 1,
                    text: 'Use SQLite for the release queue.',
                  },
                  knowledgeRecordId: 'lesson',
                  review,
                },
              ],
            },
          },
        });
      }
      if (path === `${routePath}/promote` && request.method() === 'POST') {
        const body = request.postDataJSON();
        if (
          !stores.some(
            (store) => store.registrationId === body.expectedRegistrationId,
          )
        ) {
          refused.push(body);
          return route.fulfill({
            status: 409,
            json: { success: false, code: 'task_learning_store_changed' },
          });
        }
        sent.push(body);
        return route.fulfill({
          status: 201,
          json: {
            success: true,
            data: {
              status: 'promoted',
              rootId: body.rootId,
              record: { id: 'lesson', title: body.title },
            },
          },
        });
      }
      errors.push(path);
      return route.abort();
    });
    await page.evaluate(() => (window as unknown as { mount(): void }).mount());
    const refresh = () =>
      page.evaluate(() =>
        (
          window as unknown as { refreshLessons(): Promise<void> }
        ).refreshLessons(),
      );
    const begin = page.getByRole('button', { name: 'Promote…' });
    await begin.click();
    const text = page.getByLabel('What the Project should keep');
    const cancel = page.getByRole('button', { name: 'Cancel' });
    const discard = page.getByRole('dialog', { name: 'Unsaved Changes' });
    await text.fill('Discard this draft.');
    await cancel.click();
    await discard.getByRole('button', { name: 'Discard' }).click();
    await begin.click();
    expect(await text.inputValue()).toBe('Use SQLite for the release queue.');
    expect(sent).toEqual([]);
    const edit = 'One SQLite transaction per release.';
    await text.fill(edit);
    const choice = page.getByRole('radio', { name: first.displayName });
    await choice.focus();
    await page.keyboard.press('ArrowDown');
    const selected = page.getByRole('radio', { name: second.displayName });
    expect(await selected.isChecked()).toBe(true);
    const submit = page.getByRole('button', { name: 'Promote', exact: true });
    await page
      .getByRole('radiogroup', { name: 'Knowledge store · atlas' })
      .waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((v) => {
        document.documentElement.dataset.theme = v;
        document.body.dataset.theme = v;
      }, theme);
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 810 });
        for (const target of [
          page.getByLabel('Title', { exact: true }),
          text,
          choice.locator('..'),
          selected.locator('..'),
          submit,
          page.getByRole('button', { name: 'Cancel' }),
        ]) {
          await target.click({ trial: true });
          // A trial press also starts the primary button's scale feedback.
          await target.evaluate(async (element) => {
            await new Promise(requestAnimationFrame);
            await Promise.allSettled(
              element.getAnimations().map((animation) => animation.finished),
            );
          });
          const box = (await target.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          if (width === 390) expect(box.height).toBeGreaterThanOrEqual(44);
        }
        const label = page.getByText(second.displayName, { exact: true });
        expect(
          await label.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight,
          ),
        ).toBe(true);
        await selected.focus();
        await page.screenshot({
          path: resolve(`.surface/task-learning/${theme}-${width}.png`),
        });
      }
    }
    stores = [first];
    readFailure = 503;
    const title = page.getByLabel('Title', { exact: true });
    await title.fill('Run the release queue');
    await submit.click();
    const retry = page.getByRole('button', { name: 'Retry' });
    await retry.waitFor();
    expect(refused).toMatchObject([{ expectedRegistrationId: 'second' }]);
    expect(await text.count()).toBe(1);
    expect(await text.inputValue()).toBe(edit);
    expect(await title.inputValue()).toBe('Run the release queue');
    expect(await submit.isDisabled()).toBe(true);
    expect(await choice.isDisabled()).toBe(true);
    await cancel.click();
    await discard.getByRole('button', { name: 'Cancel' }).click();
    await discard.waitFor({ state: 'hidden' });
    expect(await text.inputValue()).toBe(edit);
    readFailure = undefined;
    await retry.click();
    await retry.waitFor({ state: 'hidden' });
    const changed = page.getByText(/Destination changed/);
    await changed.waitFor();
    expect(await submit.isDisabled()).toBe(true);
    await choice.check();
    await changed.waitFor({ state: 'hidden' });
    stores = [{ ...first, registrationId: 'reconnected' }];
    await refresh();
    await changed.waitFor();
    expect(await choice.isChecked()).toBe(false);
    expect(await submit.isDisabled()).toBe(true);
    expect(await text.inputValue()).toBe(edit);
    expect(sent).toEqual([]);
    await choice.check();
    await submit.click();
    await page.getByText('Reviewed (1)').click();
    await page.getByText('Promoted to Release checklists').waitFor();
    expect(sent).toEqual([
      {
        kind: 'decision',
        key: 'storage-engine',
        version: 1,
        title: 'Run the release queue',
        text: edit,
        rootId: first.rootId,
        expectedRegistrationId: 'reconnected',
      },
    ]);
    readFailure = 404;
    await refresh();
    await retry.waitFor();
    expect(await page.getByText('Reviewed (1)').count()).toBe(0);
    expect(await page.getByText('atlas', { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
