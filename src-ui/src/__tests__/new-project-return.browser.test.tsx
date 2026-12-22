import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { fixtures } from './project-settings-fixtures';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * New project, opened while Views settings is on screen and cancelled, ends
 * with focus on the control that opened it.
 *
 * The form is a route: it replaces the settings page, and cancelling travels
 * back, which mounts the settings view anew. A settings view that has just
 * mounted on a section moves focus to that section, and that used to take focus
 * from the opener the dialog was returning it to. The real route, the real
 * settings view and the real dialog surface (in route mode) run in Chromium; the
 * form's body is a stand-in, since its fields are not what is measured.
 */
const formStub: Plugin = {
  name: 'new-project-form-stub',
  setup(builder) {
    builder.onResolve({ filter: /NewProjectModal$/ }, () => ({
      path: 'NewProjectModal',
      namespace: 'form-stub',
    }));
    // The page's URL has to be set before the navigation store is created, which
    // happens when its module is first evaluated: imports run before the code
    // that follows them, so this is a module imported first.
    builder.onResolve({ filter: /^start-on-views$/ }, () => ({
      path: 'start-on-views',
      namespace: 'form-stub',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'form-stub' }, (args) => ({
      contents:
        args.path === 'start-on-views'
          ? "history.replaceState(null, '', '/projects/demo/settings?section=views');"
          : `
        import React from 'react';
        import {ResponsiveDialogSurface} from '${resolve('src-ui/src/components/ResponsiveDialogSurface').replaceAll('\\', '/')}';
        export function NewProjectModal({isOpen, onClose}) {
          if (!isOpen) return null;
          return (
            <ResponsiveDialogSurface layer="dialog" historyMode="route" onClose={onClose} ariaLabel="New project">
              <p>New project</p>
              <button type="button">Create project</button>
            </ResponsiveDialogSurface>
          );
        }`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

const fixture = `
  import 'start-on-views';
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
  import React, {Suspense, useEffect, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  import {navigationStore} from './src-ui/src/contexts/navigation-store';
  import {ProjectAdminRoute} from './src-ui/src/app-shell/ProjectAdminRoute';

  function App() {
    const [path, setPath] = useState(location.pathname);
    useEffect(() => {
      const sync = () => setPath(location.pathname);
      window.addEventListener('popstate', sync);
      return () => window.removeEventListener('popstate', sync);
    }, []);
    return (
      <>
        <aside>
          <button type="button" id="new-project" data-new-project-trigger
            onClick={() => navigationStore.navigate('/projects/new')}>New project</button>
        </aside>
        <main style={{position:'fixed', inset:0, left:160, display:'flex', flexDirection:'column'}}>
          <Suspense fallback={null}>
            {path === '/projects/new'
              ? <ProjectAdminRoute route={{type:'project-new'}} onReturnToOutlet={() => {}} />
              : <ProjectAdminRoute route={{type:'project-edit', slug:'demo'}} onReturnToOutlet={() => {}} />}
          </Suspense>
        </main>
      </>
    );
  }
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider><DialogHistoryHostBoundary><App /></DialogHistoryHostBoundary></NavigationProvider>
    </QueryClientProvider>,
  );
`;

const describeActive = () =>
  document.activeElement
    ? `${document.activeElement.tagName}#${document.activeElement.id}`
    : 'none';

test('New project cancelled from Views settings returns focus to its opener; choosing a section still takes focus', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtures, formStub],
    {},
  );
  page.setDefaultTimeout(8000);
  try {
    const base = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await base.evaluate((element) => document.head.prepend(element));
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            setTimeout(
              () => requestAnimationFrame(() => requestAnimationFrame(done)),
              300,
            ),
          ),
      );
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        await page.locator('#section-views').waitFor();
        await settle();
        const opener = page.locator('#new-project');
        await opener.focus();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: 'New project' });
        await dialog.waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await page.locator('#section-views').waitFor();
        await settle();
        expect(
          await page.evaluate(describeActive),
          `${width}px ${theme}: after Escape`,
        ).toBe('BUTTON#new-project');
        expect(new URL(page.url()).pathname).toBe('/projects/demo/settings');
      }
    }

    // Ordinary navigation keeps section focus: choosing another section moves
    // focus to it, whether or not a New project was just cancelled.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('link', { name: 'Workspace', exact: true }).click();
    await settle();
    expect(await page.evaluate(describeActive)).toBe('H2#section-workspace');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 120_000);

test('after New project is cancelled from Views, an immediate Back to Workspace and Forward to Views each take section focus', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtures, formStub],
    {},
  );
  page.setDefaultTimeout(8000);
  try {
    const base = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await base.evaluate((element) => document.head.prepend(element));
    await page.setViewportSize({ width: 1440, height: 900 });
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            setTimeout(
              () => requestAnimationFrame(() => requestAnimationFrame(done)),
              250,
            ),
          ),
      );
    // History: Views (loaded), Workspace, Views, then the form on top.
    await page.locator('#section-views').waitFor();
    await page.getByRole('link', { name: 'Workspace', exact: true }).click();
    await page.locator('#section-workspace').waitFor();
    await page.getByRole('link', { name: 'Views', exact: true }).click();
    await page.locator('#section-views').waitFor();
    await settle();

    await page.locator('#new-project').focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New project' });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    // No settle: Back follows the return at once, the way a person who is quick
    // (or a script) would.
    await page.locator('#section-views').waitFor();
    await page.goBack();
    await page.locator('#section-workspace').waitFor();
    await settle();
    expect(await page.evaluate(describeActive), 'after Back').toBe(
      'H2#section-workspace',
    );
    await page.goForward();
    await page.locator('#section-views').waitFor();
    await settle();
    expect(await page.evaluate(describeActive), 'after Forward').toBe(
      'H2#section-views',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 120_000);
