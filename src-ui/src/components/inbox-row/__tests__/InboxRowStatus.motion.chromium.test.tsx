/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { StatusChip } from '../../StatusChip';
import { InboxRowStatusGlyph } from '../InboxRowStatus';

/**
 * A data-animate attribute proves nothing about motion: the orbit moves only if
 * the real stylesheet resolves its keyframes and tokens. So the Working mark is
 * drawn in Chromium with the app and status stylesheets, and its transform is
 * sampled twice: a row and a chip that say Working must actually turn, a Done
 * mark in a list stays still, and the device's reduced-motion request stops it.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');
const css = [
  '../../../index.css',
  '../../status/live-status.css',
  '../InboxRow.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)('the Working mark in lists', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let html = '';
  beforeAll(async () => {
    browser = await chromium.launch();
    const view = render(
      <>
        <span id="row-working">
          <InboxRowStatusGlyph status={{ rung: 'running', word: 'Working' }} />
        </span>
        <span id="row-done">
          <InboxRowStatusGlyph status={{ rung: 'done', word: 'Done' }} />
        </span>
        <span id="chip-working">
          <StatusChip workStatus="Working">Working</StatusChip>
        </span>
      </>,
    );
    html = view.container.innerHTML;
    cleanup();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function sample(reducedMotion: 'reduce' | 'no-preference') {
    const page = await browser.newPage({ reducedMotion });
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head><body>${html}</body></html>`,
    );
    const read = () =>
      page.evaluate(() =>
        Object.fromEntries(
          ['#row-working', '#chip-working'].map((id) => {
            const orbit = document.querySelector(
              `${id} .live-status-glyph__orbit`,
            ) as Element;
            const style = getComputedStyle(orbit);
            return [
              id,
              {
                name: style.animationName,
                transform: style.transform,
                running: orbit.getAnimations().length,
              },
            ];
          }),
        ),
      );
    const first = await read();
    await page.waitForTimeout(300);
    const second = await read();
    const done = await page.evaluate(
      () =>
        (
          document.querySelector('#row-done .live-status-glyph') as Element
        ).getAnimations({ subtree: true }).length,
    );
    await page.close();
    return { first, second, done };
  }

  test('a Working row and chip turn while a Done row stays still', async () => {
    const { first, second, done } = await sample('no-preference');
    for (const id of ['#row-working', '#chip-working']) {
      expect(first[id].name, id).toBe('live-status-orbit');
      expect(first[id].running, id).toBe(1);
      expect(second[id].transform, id).not.toBe(first[id].transform);
    }
    expect(done).toBe(0);
  });

  test("the device's reduced-motion request stops the orbit", async () => {
    // The global reduce rule collapses the loop to one 0.01ms iteration, so
    // after the first frame nothing is animating and the orbit is at rest.
    const { second } = await sample('reduce');
    for (const id of ['#row-working', '#chip-working']) {
      expect(second[id].name, id).toBe('live-status-orbit');
      expect(second[id].running, id).toBe(0);
      expect(second[id].transform, id).toBe('none');
    }
  });
});
