import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The row as CommitChooser draws it, with the shared button and its styles.
const ROW = `
  import {createRoot} from 'react-dom/client';
  import {Button} from './src-ui/src/components/Button';
  createRoot(document.getElementById('root')).render(
    <div className="branch-toolbar__commit">
      <input type="text" className="branch-toolbar__commit-input" aria-label="Commit message" placeholder="Commit message"/>
      <Button variant="primary" size="sm" className="branch-toolbar__commit-btn">Commit 2 files</Button>
    </div>
  );
`;

test.each([
  ['a phone', { width: 320, height: 568 }, true, 44],
  ['a phone', { width: 390, height: 844 }, true, 44],
  // Wide and tall, but still pressed with a finger.
  ['a tablet', { width: 1024, height: 1366 }, true, 44],
  ['a mouse', { width: 1440, height: 900 }, false, 30],
] as const)(
  'the commit message and its button fit %s at %o',
  async (_where, viewport, touch, least) => {
    const { browser, page, errors } = await scrollBrowserFixture(ROW, [], {
      viewport,
      isMobile: touch,
      hasTouch: touch,
    });
    try {
      for (const path of [
        'src-ui/src/index.css',
        'src-ui/src/components/coding-layout/BranchToolbar.css',
      ])
        await page.addStyleTag({ content: resolveCssImports(resolve(path)) });
      const field = page.getByRole('textbox', { name: 'Commit message' });
      const button = page.getByRole('button', { name: 'Commit 2 files' });
      for (const control of [field, button]) {
        const box = (await control.boundingBox())!;
        // Chromium can report 43.999969 for a 44px control.
        expect(box.height).toBeGreaterThanOrEqual(least - 0.01);
        // A mouse keeps the slim row.
        if (!touch) expect(box.height).toBeLessThan(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      }
      // What is drawn there is what a press reaches, edges included.
      expect(
        await button.evaluate((part) => {
          const { left, top, bottom, width } = part.getBoundingClientRect();
          return [top + 2, bottom - 2].every((y) =>
            part.contains(document.elementFromPoint(left + width / 2, y)),
          );
        }),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
