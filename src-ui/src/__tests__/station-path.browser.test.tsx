import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const SEGMENTS = Array.from(
  { length: 9 },
  (_, index) => `deeply-nested-directory-segment-${index}`,
).join('/');

/** Paths past 200 characters, in the shapes that once ran out of their card (#2799). */
const PATHS = {
  'no spaces': `/private/var/folders/zz/${SEGMENTS}/station-project-home`,
  'with spaces': `/Users/someone/Library/Application Support/${SEGMENTS.replaceAll('-', ' ')}/station project home`,
  'one unbroken segment': `/tmp/${'unbroken'.repeat(28)}`,
  Windows: `C:\\Users\\someone\\${SEGMENTS.replaceAll('/', '\\')}`,
};

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {StationPath} from './src-ui/src/components/StationPath';
createRoot(document.getElementById('root')).render(<>
  {Object.entries(${JSON.stringify(PATHS)}).map(([name, path]) =>
    <div key={name} data-shape={name} style={{inlineSize: '100%'}}><StationPath path={path} stationName="Kontour" /></div>)}
  <p data-sentence="short">In <StationPath path="/work/billing" short /></p>
  <p data-sentence="long">In <StationPath path="/home/casey/code/trail" short /></p>
</>);
`;

test('a long path wraps inside its container and stays whole to read and copy', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [shape, path] of Object.entries(PATHS)) {
        const context = `${shape} at ${width}px`;
        expect(path.length, context).toBeGreaterThan(200);
        const seen = await page
          .locator(`[data-shape="${shape}"] .station-path`)
          .evaluate((node) => {
            const value = node.querySelector('.station-path__value')!;
            const selection = window.getSelection()!;
            selection.selectAllChildren(value);
            const copied = selection.toString();
            selection.removeAllRanges();
            const range = document.createRange();
            range.selectNodeContents(value);
            return {
              copied,
              title: node.getAttribute('title'),
              right: Math.max(
                ...Array.from(range.getClientRects(), (rect) => rect.right),
              ),
              edge: node.parentElement!.getBoundingClientRect().right,
            };
          });
        expect(seen.copied, `${context}: copied text`).toBe(path);
        expect(seen.title, context).toBe(`Kontour: ${path}`);
        expect(seen.right, `${context}: stays inside`).toBeLessThanOrEqual(
          seen.edge + 0.5,
        );
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${width}px: no horizontal overflow`,
      ).toBeLessThanOrEqual(width);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('in a sentence a folder follows the words on their line, however short its path is', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    for (const [length, text] of [
      ['short', 'In /work/billing'],
      ['long', 'In …/code/trail'],
    ]) {
      const sentence = page.locator(`[data-sentence="${length}"]`);
      expect(await sentence.textContent()).toBe(text);
      const { words, folder } = await sentence.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node.firstChild!);
        return {
          words: range.getBoundingClientRect().toJSON() as DOMRect,
          folder: node
            .querySelector('.station-path__value')!
            .getBoundingClientRect()
            .toJSON() as DOMRect,
        };
      });
      expect(folder.left, length).toBeGreaterThanOrEqual(words.right - 1);
      expect(folder.top, length).toBeLessThan(words.bottom);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
