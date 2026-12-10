import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Phone New project, opened from the drawer's "+", returns focus to the menu
 * button when it closes.
 *
 * The drawer closes with the press, so the row that opened the form is gone
 * before the dialog mounts and the dialog has no opener to capture. The row
 * names the header's menu button first; the route finds it when it ends. The
 * real route and the real `Dialog` (the bottom sheet, its own Escape and focus
 * trap) run in Chromium at 390 on a touch page. The form's own fields are a
 * stand-in, because they need the project APIs; the drawer is a stand-in with
 * the same name-then-close order as the sidebar's "+".
 */
const plugin: Plugin = {
  name: 'new-project-phone-return-stubs',
  setup(builder) {
    builder.onResolve({ filter: /modals\/NewProjectModal$/ }, () => ({
      path: 'new-project-modal',
      namespace: 'new-project-stub',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'new-project-stub' }, () => ({
      contents: `
        import { Dialog } from '${resolve('src-ui/src/components/Dialog').replaceAll('\\', '/')}';
        export const NewProjectModal = ({ onClose }) => (
          <Dialog title="New project" closeLabel="Close new project" onClose={onClose}>
            <input aria-label="Project name" />
          </Dialog>
        );
      `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

const fixture = `
  import React, { Suspense, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { ProjectAdminRoute } from './src-ui/src/app-shell/ProjectAdminRoute';
  import {
    MOBILE_NAVIGATION_RETURN_KEY,
    rememberOpener,
  } from './src-ui/src/hooks/sectionFocusIntent';

  function App() {
    const [onForm, setOnForm] = useState(location.pathname === '/projects/new');
    const [drawer, setDrawer] = useState(false);
    return (
      <div className="app" tabIndex={-1}>
        <header>
          <button type="button" className="app-toolbar__sidebar-toggle" aria-label="Toggle menu"
            data-return-key={MOBILE_NAVIGATION_RETURN_KEY}
            onClick={() => setDrawer((open) => !open)}>Menu</button>
        </header>
        <main>
          {onForm ? (
            <Suspense fallback={null}>
              <ProjectAdminRoute route={{ type: 'project-new' }} onReturnToOutlet={() => setOnForm(false)} />
            </Suspense>
          ) : (
            <>
              {drawer && (
                <nav aria-label="Drawer">
                  <button type="button" aria-label="New Project" onClick={() => {
                    rememberOpener(MOBILE_NAVIGATION_RETURN_KEY);
                    setDrawer(false);
                    history.pushState(null, '', '/projects/new');
                    setOnForm(true);
                  }}>+</button>
                </nav>
              )}
              <p>Page</p>
            </>
          )}
        </main>
      </div>
    );
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

const TRIALS = 8;

test('phone New project from the drawer returns focus to the menu button on Escape, every time', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [plugin],
    { hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  );
  page.setDefaultTimeout(8000);
  try {
    const stylesheet = resolveCssImports(resolve('src-ui/src/index.css'));
    await page.setViewportSize({ width: 390, height: 844 });
    const landed: string[] = [];
    for (let trial = 0; trial < TRIALS; trial += 1) {
      // A load drops the style tag, so every trial adds it again.
      await page.goto('http://station.test/');
      await page.addStyleTag({ content: stylesheet });
      await page.getByRole('button', { name: 'Toggle menu' }).tap();
      await page.getByRole('button', { name: 'New Project' }).tap();
      const dialog = page.getByRole('dialog', { name: 'New project' });
      await dialog.waitFor();
      // It is the phone's bottom sheet: the real dialog on a real phone width.
      const sheet = await dialog.evaluate((node) => {
        const overlay = node.closest('.responsive-surface-overlay');
        return {
          bottom: node.getBoundingClientRect().bottom,
          dataSheet: overlay?.hasAttribute('data-sheet') ?? null,
          overlayPosition: overlay ? getComputedStyle(overlay).position : null,
          innerWidth,
        };
      });
      // Resting on the bottom edge, give or take the sheet's own half pixel.
      expect(sheet.bottom, JSON.stringify(sheet)).toBeGreaterThan(842);
      expect(sheet.bottom, JSON.stringify(sheet)).toBeLessThan(845);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await page.evaluate(
        () =>
          new Promise((done) =>
            setTimeout(
              () => requestAnimationFrame(() => requestAnimationFrame(done)),
              150,
            ),
          ),
      );
      landed.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          return `${el?.tagName}:${el?.getAttribute('aria-label') ?? el?.className}`;
        }),
      );
    }
    expect(errors).toEqual([]);
    expect(landed).toEqual(Array(TRIALS).fill('BUTTON:Toggle menu'));
  } finally {
    await browser.close();
  }
}, 240_000);
