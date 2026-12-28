import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/** The rows are real; every write behind them fails. */
const STAND_INS: Record<string, string> = {
  '@kontourai/station-sdk': `
    import {useState} from 'react';
    const fails = () => { const [error, setError] = useState(null); return {isPending: false, error, mutate: () => setError(new TypeError('Failed to fetch')), mutateAsync: () => Promise.reject(new Error('Feedback history is full. Delete feedback to continue.'))}; };
    export const useRegistryLayoutActionMutation = fails;
    export const useSaveFeedbackRatingMutation = fails;
    export const useDeleteFeedbackRatingMutation = fails;
    export const useFeedbackRatingsQuery = () => ({data: [], refetch() {}});`,
  '../views/plugin-management/usePluginManagementAuthority':
    'export const usePluginManagementAuthority = () => true;',
};
const host: Plugin = {
  name: 'row-answers-host',
  setup(builder) {
    builder.onResolve({ filter: /./ }, ({ path, importer }) =>
      /\/(?:TurnOnLayout|MessageRating)\.tsx$/.test(importer) &&
      path in STAND_INS
        ? { path, namespace: 'row-answers-host' }
        : undefined,
    );
    builder.onLoad(
      { filter: /.*/, namespace: 'row-answers-host' },
      ({ path }) => ({
        contents: STAND_INS[path],
        resolveDir: resolve(import.meta.dirname),
      }),
    );
  },
};
const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {Button} from './src-ui/src/components/Button';
  import {MessageActionBar} from './src-ui/src/components/chat/MessageActionBar';
  import {MessageRating} from './src-ui/src/components/chat/message-bubble/MessageRating';
  import {AttachedNotice} from './src-ui/src/components/state/AttachedNotice';
  import {TaskMoveNotice} from './src-ui/src/views/task-workspace/useTaskStatusMove';
  import {TurnOnLayout} from './src-ui/src/workspace-panes/TurnOnLayout';
  const phone = innerWidth < 700 ? '' : undefined;
  const refused = {kind: 'refused', said: 'This Task is still starting.', brief: 'still starting.', retryable: true};
  function Card({title, button}) {
    const [state, setState] = useState({kind: 'idle'});
    const write = {state, check: async () => {}, retry: async () => {}, reset: () => setState({kind: 'idle'})};
    return <li><article className="task-card"><a className="task-card__title" href="#x">{title}</a>
      <div className="task-card__footer"><TaskMoveNotice write={write}><p className="task-card__meta"><span>2 hours ago</span></p></TaskMoveNotice>
        {button ? <span className="task-card__action"><Button size="sm" onClick={() => setState(refused)}>Mark done</Button></span> : null}</div>
      <a href="#move" className="sr-only" onClick={() => setState(refused)}>Move</a></article></li>;
  }
  function Push() {
    const [failed, setFailed] = useState(false);
    return <div className="branch-toolbar"><div className="branch-toolbar__unpushed">
      <AttachedNotice notice={failed ? {tone: 'warning', text: 'Not pushed', detail: 'Station can’t be reached.'} : null}>2 commits not pushed</AttachedNotice>
      <Button variant="primary" size="sm" onClick={() => setFailed(true)}>Push</Button></div><button className="button">3 files changed</button></div>;
  }
  const board = (name, button) => <div data-place={name} className="project-task-board" data-phone={phone} style={{marginTop: 24, maxWidth: phone === undefined ? 240 : undefined}}>
    <ul className="project-task-board__cards"><Card title="Write the notes" button={button} /><Card title="Check the build" button={button} /></ul></div>;
  const signature = <fieldset className="message-action-bar__meta"><span>Requested Big Pickle</span><span>12 s</span></fieldset>;
  window.show = () => createRoot(document.getElementById('root')).render(<main style={{padding: 16}}>
    {board('card with a button', true)}
    {board('card moved from its menu', false)}
    {board('card with a button, moved from its menu', true)}
    <div data-place="push" style={{marginTop: 24}}><Push /></div>
    <div data-place="turn on" style={{marginTop: 24}}>
      <TurnOnLayout layout={{id: 'board', name: 'Board'}}><p>It comes with the layout Board.</p></TurnOnLayout>
      <TurnOnLayout layout={{id: 'notes', name: 'Notes'}}><p>It comes with the layout Notes.</p></TurnOnLayout></div>
    <div data-place="rating" style={{marginTop: 24}}><MessageActionBar copy={{label: 'Copy', onSelect() {}}}>
      <MessageRating conversationId="c" messageIndex={1} messagePreview="x" agentSlug="a">{signature}</MessageRating></MessageActionBar><button className="button">Next message</button></div>
  </main>);
`;

for (const width of [320, 390, 1440])
  test(`at ${width}px a row says in its own line that its action failed`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(
      fixture,
      [host],
      {
        viewport: { width, height: 1400 },
        hasTouch: width < 1000,
        reducedMotion: 'reduce',
      },
    );
    try {
      for (const sheet of [
        'index.css',
        'components/ProjectTaskBoard.css',
        'components/coding-layout/BranchToolbar.css',
      ])
        await page.addStyleTag({
          content: resolveCssImports(resolve('src-ui/src', sheet)),
        });
      await page.evaluate(() => (window as unknown as { show(): void }).show());
      const stand = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-place] :is(a, button)')]
            .filter((control) => !control.closest('.attached-notice__strip'))
            .filter((control) => !control.matches('.sr-only'))
            .map((control) => {
              const box = control.getBoundingClientRect();
              return [box.x, box.y, box.width, box.height].map(Math.round);
            }),
        );
      for (const [place, press, says] of [
        ['card with a button', 'Mark done', 'Not moved'],
        ['card moved from its menu', 'Move', 'Not moved'],
        ['card with a button, moved from its menu', 'Move', 'Not moved'],
        ['push', 'Push', 'Not pushed'],
        ['turn on', 'Turn on Board', 'Board wasn’t turned on.'],
        ['rating', 'Good response', 'Rating not saved.'],
      ] as const) {
        const row = page.locator(`[data-place="${place}"]`);
        const before = await stand();
        await row
          .getByText(press, { exact: true })
          .or(row.getByRole('button', { name: press, exact: true }))
          .first()
          .dispatchEvent('click');
        const strip = row.locator('.attached-notice__strip[data-tone]');
        await strip.getByText(says).waitFor();
        expect(await stand(), place).toEqual(before);
        const seen = await strip.evaluate((element) => {
          const over = element.getBoundingClientRect();
          const words = element.querySelector('.attached-notice__text')!;
          const first = words.querySelector('span')!.firstChild!;
          const all = first.textContent ?? '';
          const range = document.createRange();
          range.setStart(first, 0);
          range.setEnd(first, all.indexOf('.') + 1 || all.length);
          return {
            // What happened is readable without a press.
            whole:
              range.getBoundingClientRect().bottom <=
              words.getBoundingClientRect().bottom + 1,
            covers: [
              ...document.querySelectorAll('[data-place] :is(a, button)'),
            ]
              .filter(
                (control) => !control.closest('.attached-notice, .sr-only'),
              )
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
              .map((control) => control.textContent),
          };
        });
        expect(seen, place).toEqual({ whole: true, covers: [] });
        // On a phone it stays inside its own card.
        if (width === 390 && place.startsWith('card with a button'))
          expect(
            await strip.evaluate(
              (element) =>
                element.getBoundingClientRect().bottom <=
                element.closest('.task-card')!.getBoundingClientRect().bottom,
            ),
          ).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

for (const width of [390, 1440])
  test(`at ${width}px the last row of a dialog has room for its answer`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(
      `
      import {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
      import {AppViewPickerSurface} from './src-ui/src/components/app-views/AppViewPickerSurface';
      import {AppViewRow} from './src-ui/src/components/app-views/AppViewRow';
      function Picker() {
        const [notice, setNotice] = useState(null);
        return <AppViewPickerSurface title="Add Notes to a project" closeLabel="Close" onClose={() => {}}>
          <AppViewRow name="Dispatch" state="Add" notice={notice}
            onClick={() => setNotice({tone: 'warning', text: 'Not added: This setting is managed by your organization.'})} />
        </AppViewPickerSurface>;
      }
      window.show = () => createRoot(document.getElementById('root')).render(
        <QueryClientProvider client={new QueryClient()}><Picker /></QueryClientProvider>);`,
      [],
      {
        viewport: { width, height: 700 },
        hasTouch: width < 1000,
        reducedMotion: 'reduce',
      },
    );
    try {
      for (const sheet of ['index.css', 'components/control-surfaces.css'])
        await page.addStyleTag({
          content: resolveCssImports(resolve('src-ui/src', sheet)),
        });
      await page.evaluate(() => (window as unknown as { show(): void }).show());
      const add = page.getByRole('button', { name: 'Add' });
      await add.waitFor();
      // The dialog finds its place a moment after it opens.
      await page.waitForTimeout(400);
      const before = await add.boundingBox();
      await add.click();
      await page.getByText('Not added:').waitFor();
      expect(await add.boundingBox()).toEqual(before);
      const strip = await page
        .locator('.attached-notice__strip[data-tone]')
        .boundingBox();
      expect((strip?.y ?? 0) - before!.y - before!.height).toBeCloseTo(4, 0);
      // Nothing of it is cut off, and the dialog doesn't start to scroll.
      expect(
        await page
          .locator('.station-dialog__body')
          .evaluate((body) => body.scrollHeight - body.clientHeight),
      ).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
