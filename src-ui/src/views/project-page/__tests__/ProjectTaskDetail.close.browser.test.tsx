import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import {
  measureTapAreas,
  tapAreaProblems,
} from '../../../../../tests/helpers/tap-areas';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

/**
 * Close details is a 30px icon button on a computer and takes the 44px touch
 * floor on a phone, as the Home card's close does. The real detail pane and the
 * real stylesheet run in Chromium; the pane's sharing control and workflow line
 * are not what is measured, so they are stand-ins.
 */
const stubs: Record<string, string> = {
  NavigationContext: 'export const useNavigation=()=>({navigate(){}});',
  ProjectTaskSharingControl: 'export const ProjectTaskSharingControl=()=>null;',
  WorkflowStatusLine: 'export const WorkflowStatusLine=()=>null;',
};
const plugin: Plugin = {
  name: 'task-detail-close-stubs',
  setup(builder) {
    builder.onResolve({ filter: /./ }, (args) => {
      const key = args.path.split('/').at(-1) ?? '';
      return key in stubs ? { path: key, namespace: 'close-stubs' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'close-stubs' }, (args) => ({
      contents: stubs[args.path],
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {LocalTaskDetail} from './src-ui/src/views/project-page/ProjectTaskDetail';
  const task = {
    id: 't1', projectId: 'p1', title: 'Draft the release notes', description: '', priority: 'normal',
    status: 'todo', createdBy: 'user', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  };
  createRoot(document.getElementById('root')).render(
    <div className="project-page__task-detail" style={{maxWidth: 520, padding: 16}}>
      <LocalTaskDetail task={task} slug="demo" claim={undefined} claimActor={undefined}
        workflowMatch={undefined} links={[]} dispatchPending={false} onDispatch={() => {}} onCloseDetails={() => {}} />
    </div>,
  );
`;

async function closeSize(width: number, height: number, touch: boolean) {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [plugin],
    touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {},
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.setViewportSize({ width, height });
    const button = page.getByRole('button', { name: 'Close details' });
    await button.waitFor();
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const box = await button.boundingBox();
    // The size comes from the pane's own `--icon-button-size`, not from a global
    // control rule that happens to reach the same number: read the token.
    const token = await button.evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--icon-button-size').trim(),
    );
    expect(errors).toEqual([]);
    return { width: box?.width ?? 0, height: box?.height ?? 0, token };
  } finally {
    await browser.close();
  }
}

test('Close details measures at least 44 by 44 on a phone', async () => {
  const size = await closeSize(390, 844, true);
  expect(size.width).toBeGreaterThanOrEqual(44);
  expect(size.height).toBeGreaterThanOrEqual(44);
  expect(size.token).toMatch(/^max\(30px,\s*44px\)$/);
}, 60_000);

test('Close details measures 30 by 30 on a computer', async () => {
  const size = await closeSize(1440, 900, false);
  expect(size.width).toBe(30);
  expect(size.height).toBe(30);
  expect(size.token).toMatch(/^max\(30px,\s*0px\)$/);
}, 60_000);

test.each([1440, 390])(
  'Choose agent has a reachable 44px hit area at %ipx',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture,
      [plugin],
      { hasTouch: width === 390 },
    );
    try {
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.getByRole('button', { name: 'Choose agent' }).waitFor();
      const taps = await measureTapAreas(page, '.task-detail__reason button');
      expect(taps.targets.map((target) => target.name)).toEqual([
        'Choose agent',
      ]);
      expect(tapAreaProblems(taps)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
