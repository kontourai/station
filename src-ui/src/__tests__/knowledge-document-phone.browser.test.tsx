import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const contents = `
  import { createRoot } from 'react-dom/client';
  import { ProjectKnowledgeDocGroup } from './src-ui/src/views/project-page/ProjectKnowledgeDocGroup';
  import './src-ui/src/views/ProjectPage.css';
  const record = action => () => document.body.dataset.last = action;
  createRoot(document.getElementById('root')).render(
    <ProjectKnowledgeDocGroup title="Documents" icon={null}
      docs={[{id:'a', filename:'December-planning-and-release-dependencies.md', chunkCount:2}]}
      open allSelected={false} selectedDocs={new Set()}
      onToggleOpen={record('toggle')} onToggleAll={record('all')}
      onToggleDoc={record('select')} onDeleteDoc={record('remove')} onViewDoc={record('open')} />
  );
`;

test('phone document selection fills the target without opening or removing the file', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(contents, [], {
    isMobile: true,
    hasTouch: true,
    viewport: { width: 320, height: 844 },
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const all = page.getByRole('checkbox', {
      name: 'Select all files in Documents',
    });
    const file = page.getByRole('checkbox', {
      name: 'Select December-planning-and-release-dependencies.md',
    });
    await file.waitFor();
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    expect(audit.count).toBe(5);
    expect(audit.smallTargets).toEqual([]);
    expect(audit.overlaps).toEqual([]);
    for (const [control, action] of [
      [all, 'all'],
      [file, 'select'],
    ] as const) {
      const box = await control.boundingBox();
      if (!box) throw new Error('Missing document selection control');
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      await page.touchscreen.tap(box.x + 2, box.y + box.height / 2);
      expect(await page.locator('body').getAttribute('data-last')).toBe(action);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
