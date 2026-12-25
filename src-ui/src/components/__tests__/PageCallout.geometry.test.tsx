/**
 * @vitest-environment jsdom
 *
 * Where a callout's action stands, in Chromium: beside the text while there is
 * room, below it on a phone, and then in line with the text above it rather
 * than under the icon.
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
} from '../../../../tests/helpers/css-cascade-fixture';
import { Button } from '../Button';
import { PageCallout } from '../PageCallout';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const CSS = ['../../index.css', '../PageCallout.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(CSS);

const link = (
  <Button variant="ghost" tone="link">
    Use its own chat
  </Button>
);
const button = <Button>Run now</Button>;

function page(action: typeof link, icon?: null): string {
  const callout = renderToStaticMarkup(
    <PageCallout
      calloutId="measured"
      tone="error"
      ariaLabel="Why it stopped"
      title="Stopped: it wanted to use “Write” from notes, and nobody was there to allow it."
      {...(icon === null ? { icon } : {})}
      action={action}
    >
      In its own chat, it can ask you.
    </PageCallout>,
  );
  return `<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${CSS}</style></head><body><div style="padding:16px">${callout}</div></body></html>`;
}

describe.skipIf(!chromiumAvailable)('a callout’s action, measured', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function measure(html: string, width: number) {
    const pg = await browser.newPage({ viewport: { width, height: 600 } });
    try {
      await pg.setContent(html);
      return await pg.evaluate(() => {
        const box = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        // The words themselves, not the box around them.
        const words = document.createRange();
        words.selectNodeContents(document.querySelector('button')!);
        const action = words.getBoundingClientRect();
        const callout = box('.page-callout');
        return {
          textStart: Math.round(box('.page-callout__text').left),
          textEnd: Math.round(box('.page-callout__text').bottom),
          actionStart: Math.round(action.left),
          actionTop: Math.round(action.top),
          buttonStart: Math.round(box('button').left),
          touchHeight: Math.round(box('button').height),
          toTheEnd: Math.round(callout.right - action.right),
        };
      });
    } finally {
      await pg.close();
    }
  }

  test('below the text on a phone, a link starts where the text starts', async () => {
    const at = await measure(page(link), 390);
    expect(at.actionTop).toBeGreaterThanOrEqual(at.textEnd);
    expect(at.actionStart).toBe(at.textStart);
    // Easy to hit, without a second gap above it.
    expect(at.touchHeight).toBeGreaterThanOrEqual(44);
    expect(at.actionTop - at.textEnd).toBeLessThanOrEqual(16);
  });

  test('so does a button, by its edge, and an action without an icon above it', async () => {
    const boxed = await measure(page(button), 390);
    expect(boxed.actionTop).toBeGreaterThanOrEqual(boxed.textEnd);
    expect(boxed.buttonStart).toBe(boxed.textStart);
    const plain = await measure(page(link, null), 390);
    expect(plain.actionStart).toBe(plain.textStart);
  });

  test('beside the text on a desktop, a link ends where the callout’s content ends', async () => {
    const at = await measure(page(link), 1440);
    expect(at.actionTop).toBeLessThan(at.textEnd);
    expect(at.actionStart).toBeGreaterThan(at.textStart);
    expect(at.toTheEnd).toBe(12);
  });
});
