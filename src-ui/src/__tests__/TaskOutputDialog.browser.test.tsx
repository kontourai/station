import { resolve } from 'node:path';
import { expect as browserExpect } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  fixtureRequestScope,
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

const title = 'QuarterlyResultsForTheRegionalOperationsReview.txt';
const createdAt = '2026-08-24T12:00:00.000Z';
const output = {
  schemaVersion: 1,
  id: 'report',
  taskId: 'task',
  projectId: 'project',
  title,
  createdAt,
  source: { kind: 'workspace-file', relativePath: title },
  materialization: {
    kind: 'snapshot',
    fileName: title,
    mediaType: 'text/plain',
    byteLength: 12,
    digest: `sha256:${'a'.repeat(64)}`,
    contentAvailable: true,
  },
};

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {TaskOutputsSection} from './src-ui/src/views/task-workspace/TaskOutputsSection';
  _setApiBase(location.origin);
  window.scope = {apiBase:location.origin,authorityKey:'fixture',isCurrent:()=>true};
  setClientCredentialResolver(()=>({origin:location.origin,requestAuthority:window.scope}));
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <main className="task-workspace" style={{height:'100dvh', overflow:'auto'}}>
          <div style={{padding:'32vh 16px 100vh',maxWidth:720,margin:'auto'}}>
            <TaskOutputsSection task={{id:'task',createdAt:'${createdAt}'}} promotion={null} onPromotionSettled={()=>{}} />
          </div>
        </main>
      </NavigationProvider>
    </QueryClientProvider>
  );
`;

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [320, 568],
]) {
  test(`Task output confirmation stays over the scrolled workspace at ${width}px`, async () => {
    const phone = width < 768;
    const requests: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { page, browser, errors } = await scrollBrowserFixture(
      fixture,
      [fixtureRequestScope],
      { viewport: { width, height }, hasTouch: phone, reducedMotion: 'reduce' },
      async (page) => {
        await serveStationFonts(page);
        await page.route(
          'http://station.test/api/tasks/task/outputs',
          (route) => route.fulfill({ json: { success: true, data: [output] } }),
        );
        await page.route('http://station.test/api/feature-previews', (route) =>
          route.fulfill({ json: { success: true, data: [] } }),
        );
        await page.route(
          'http://station.test/api/tasks/task/outputs/report',
          async (route) => {
            requests.push(route.request().method());
            await pending;
            await route.fulfill({
              status: 409,
              json: { success: false, error: 'Still in use' },
            });
          },
        );
      },
    );
    try {
      await page.addStyleTag({
        content: [
          'index.css',
          'components/editor-controls.css',
          'views/TaskWorkspaceView.css',
        ]
          .map((path) => resolveCssImports(resolve('src-ui/src', path)))
          .join('\n'),
      });
      const trigger = page.getByRole('button', {
        name: `Delete output ${title}`,
      });
      await browserExpect(trigger).toBeVisible();
      const workspace = page.getByRole('main');
      await workspace.evaluate((el) => {
        el.scrollTop = 110;
      });
      await page.evaluate(() => document.fonts.ready);
      // Focusing a portaled input below the shell used to scroll the entire document.
      const shell = () =>
        workspace.evaluate((el) => [
          el.scrollTop,
          el.getBoundingClientRect().top,
          window.scrollY,
        ]);
      const before = await shell();
      expect(before[0]).toBe(110);
      if (phone) await trigger.tap();
      else await trigger.click();
      const dialog = page.getByRole('alertdialog', {
        name: `Delete “${title}”?`,
      });
      const field = dialog.getByRole('textbox', {
        name: `Confirm deletion of ${title}`,
      });
      await browserExpect(field).toBeFocused();
      await browserExpect(dialog).toHaveAccessibleDescription(/exact title/);
      const overlay = await dialog.evaluate((el) =>
        el.parentElement?.getBoundingClientRect().toJSON(),
      );
      expect(overlay).toMatchObject({ x: 0, y: 0, width, height });
      expect(await shell()).toEqual(before);
      const panel = await dialog.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((motion) => motion.finished));
        return el.getBoundingClientRect().toJSON();
      });
      expect(panel.top).toBeGreaterThan(0);
      expect(panel.left + panel.width / 2).toBeCloseTo(width / 2, 0);
      if (phone) expect(panel.bottom).toBeCloseTo(height, 0);
      else expect(panel.top + panel.height / 2).toBeCloseTo(height / 2, 0);

      const cancel = dialog.getByRole('button', { name: /Cancel/ });
      const remove = dialog.getByRole('button', { name: `Delete ${title}` });
      await field.fill(`${title} `);
      await browserExpect(remove).toBeDisabled();
      await field.fill(title);
      const positions = () =>
        Promise.all(
          [field, cancel, remove].map((control) => control.boundingBox()),
        );
      const ready = await positions();
      await remove.click();
      for (const control of [field, cancel, remove])
        await browserExpect(control).toBeDisabled();
      await page.keyboard.press('Escape');
      await browserExpect(dialog).toBeVisible();
      release();
      const refusal = dialog.getByRole('status');
      await browserExpect(refusal).toContainText('Couldn’t delete');
      await browserExpect(refusal).toBeInViewport({ ratio: 1 });
      expect(await positions()).toEqual(ready);
      expect(
        await refusal.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const shots = process.env.STATION_TASK_OUTPUT_SCREENSHOTS;
      if (shots)
        await captureSettledScreenshot(page, `${shots}/refusal-${width}.png`);
      await browserExpect(field).toHaveValue(title);
      await browserExpect(remove).toBeEnabled();
      await cancel.click();
      await browserExpect(trigger).toBeFocused();
      expect(await shell()).toEqual(before);
      expect(requests).toEqual(['DELETE']);
      expect(errors).toEqual([]);
    } finally {
      release();
      await browser.close();
    }
  }, 60000);
}
