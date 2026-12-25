/**
 * @vitest-environment jsdom
 *
 * The choice "Where results go" with a chat's name in it, in Chromium: a chat
 * is often named by its whole first message, and on a phone the form must not
 * slide sideways for it.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { ChatName } from '../components/scheduler/ChatName';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/Segmented.css',
  '../components/scheduler/ChatName.css',
  '../views/ScheduleView.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const NAME =
  'When are we open between Christmas and New Year, and which days does the bakery next door take our deliveries?';

function page(name: string): string {
  const form = renderToStaticMarkup(
    <section className="schedule__field" id="field">
      <fieldset className="segmented" id="choice">
        <button type="button" className="segmented__option">
          Its own chat
        </button>
        <button
          type="button"
          className="segmented__option"
          aria-pressed="true"
          id="chat"
        >
          <ChatName name={name} />
        </button>
      </fieldset>
      <span className="schedule__field-hint">
        Each run is a message in this chat.
      </span>
    </section>,
  );
  return `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${css}</style></head><body><div style="padding:0 24px">${form}</div></body></html>`;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
// A run that requires a browser must fail without one, never skip to green.
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

describe.skipIf(!chromiumAvailable)(
  'where results go, with a chat’s name',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    test.each([
      ['a long name on a phone', NAME, 390],
      ['a long name on a narrow phone', NAME, 320],
      ['a long name on a desktop', NAME, 1440],
      ['a short name on a phone', 'Opening hours', 390],
    ])('%s stays inside the form', async (_label, name, width) => {
      const pg = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await pg.setContent(page(name));
        const box = await pg.evaluate(() => {
          const right = (id: string) =>
            document.getElementById(id)!.getBoundingClientRect().right;
          const text = document.querySelector('.chat-name__text')!;
          const mark = document
            .querySelector('.chat-name')!
            .getBoundingClientRect();
          return {
            field: right('field'),
            choice: right('choice'),
            chat: right('chat'),
            closingMark: mark.right,
            textWidth: text.getBoundingClientRect().width,
          };
        });
        expect(box.choice).toBeLessThanOrEqual(box.field + 0.5);
        expect(box.chat).toBeLessThanOrEqual(box.choice);
        // The closing quotation mark stays, and some of the name with it.
        expect(box.closingMark).toBeLessThanOrEqual(box.chat);
        expect(box.textWidth).toBeGreaterThan(60);
      } finally {
        await pg.close();
      }
    });
  },
);
