import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {ProposedChangeDetail} from './src-ui/src/components/review/ProposedChangeDetail';
  const base = {
    id: 'one', sessionId: 's', projectId: 'p', status: 'pending', contentKind: 'code',
    sourceRuntime: 'Codex', createdAt: new Date().toISOString(),
  };
  const kept = Array.from({length: 60}, (_, line) => 'const kept' + line + ' = 1;');
  const change = {...base, path: 'src/rank.ts', changeType: 'modify',
    baseSnapshot: {content: ['const weight = 1;', ...kept, ''].join('\\n')},
    proposedSnapshot: {content: ['const weight = 2;', ...kept, 'const boost = 3;', ''].join('\\n')}};
  createRoot(document.getElementById('root')).render(
    <ProposedChangeDetail change={change} pending={false}
      onApprove={() => {}} onReject={() => {}} />,
  );
`;

test('a proposed change marks the lines it adds and removes', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(fixture);
  try {
    const removed = page.locator('[data-line-type="change-deletion"]');
    const added = page.locator('[data-line-type="change-addition"]');
    await removed.filter({ hasText: 'const weight = 1;' }).waitFor();
    expect(await added.filter({ hasText: 'const weight = 2;' }).count()).toBe(
      1,
    );
    expect(await added.filter({ hasText: 'const boost = 3;' }).count()).toBe(1);
    // A line both texts share is not marked as either.
    const kept = { hasText: 'const kept0 = 1;' };
    expect(await removed.filter(kept).count()).toBe(0);
    expect(await added.filter(kept).count()).toBe(0);
    expect(await page.locator('.diff-stat').textContent()).toBe('+2 −1 lines');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

const missingNewline = `
  import { createRoot } from 'react-dom/client';
  import FileComparison from './src-ui/src/components/coding-layout/FileComparison';

  createRoot(document.getElementById('root')).render(
    <main>
      <FileComparison path="currency.txt" before="USD" after="EUR" />
      <FileComparison path="total.txt" before={'10\\nUSD'} after={'12\\nUSD'} />
    </main>
  );
`;

test('the missing newline note stays legible on removed, added and unchanged lines', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(missingNewline);
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      for (const type of ['change-deletion', 'change-addition', 'context']) {
        await page
          .locator(`[data-no-newline][data-line-type="${type}"]`)
          .getByText('No newline at end of file', { exact: true })
          .waitFor();
      }
      const violations = await getBlockingAccessibilityViolations(
        page,
        'file-comparison',
        'main',
      );
      expect(
        violations.flatMap(({ nodes }) =>
          nodes.map((node) => node.failureSummary),
        ),
        theme,
      ).toEqual([]);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90_000);
