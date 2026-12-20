/**
 * A code block taller than the reading page repeats its actions under it.
 * That bar is decided before the block's first paint (a layout effect), so it
 * never appears a frame later and pushes the transcript under it. Mounted
 * with `flushSync`, a layout effect's update is applied before the call
 * returns, while a passive effect's waits for a later task: checking right
 * after the mount tells the two apart without timing.
 *
 * Like the turn-rail tests, a local run without worktree browsers exports
 * PLAYWRIGHT_BROWSERS_PATH.
 */
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from './scroll-browser-fixture';
import { shellStubs } from './transcript-turn-rail-fixture';

test('a tall code block has its repeated actions in its first frame', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    `
    import React from 'react';
    import {flushSync} from 'react-dom';
    import {createRoot} from 'react-dom/client';
    import {CodeBlockFrame} from './src-ui/src/components/chat/CodeBlockFrame';
    const code = Array.from({length: 120}, (_, i) => 'line ' + i).join('\\n');
    const root = createRoot(document.getElementById('root'));
    flushSync(() => root.render(<CodeBlockFrame lang="txt" code={code} html={null}/>));
    window.__copyBarsAtMount = document.querySelectorAll('.code-block-frame button[title="Copy code"]').length;
  `,
    [shellStubs],
  );
  try {
    await page.waitForFunction(() => '__copyBarsAtMount' in window);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __copyBarsAtMount: number })
            .__copyBarsAtMount,
      ),
    ).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
