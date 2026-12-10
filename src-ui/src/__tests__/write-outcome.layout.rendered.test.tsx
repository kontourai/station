/**
 * @vitest-environment jsdom
 *
 * A write's chip beside its control, laid out by the real stylesheet in
 * Chromium: the chip leads a dialog footer (Cancel and the primary button stay
 * together on one line at 390px), and its action keeps the same drawn size in
 * a Settings row as everywhere else.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { Button } from '../components/Button';
import { ResponsiveSurfaceActions } from '../components/ResponsiveDialogSurface';
import { WriteOutcome } from '../components/WriteOutcome';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
const css = (relative: string) => resolveCssImports(resolve(HERE, relative));
const STYLES = [
  css('../index.css'),
  css('../components/WriteOutcome.css'),
  css('../components/StatusChip.css'),
  css('../views/page-layout.css'),
  css('../views/SettingsView.css'),
].join('\n');

afterEach(cleanup);

describe.skipIf(!chromiumAvailable)('write outcome layout', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function open(markup: string, width: number) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
    });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html data-theme="light"><head><style>${STYLES}</style></head><body style="margin:0">${markup}</body></html>`,
    );
    return { tab, close: () => context.close() };
  }

  const footer = () =>
    render(
      <div className="station-dialog" style={{ width: '100%' }}>
        <ResponsiveSurfaceActions className="station-dialog__footer">
          <WriteOutcome
            lead
            id="schedule-create-outcome"
            state={{ kind: 'unconfirmed' }}
            onCheck={() => undefined}
          />
          <Button variant="secondary">Cancel</Button>
          <Button variant="primary">Create automation</Button>
        </ResponsiveSurfaceActions>
      </div>,
    ).container.innerHTML;

  const boxes = (tab: import('@playwright/test').Page) =>
    tab.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)!;
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const buttons = [
        ...document.querySelectorAll('.station-dialog__footer > button'),
      ];
      const rects = buttons.map((button) => button.getBoundingClientRect());
      const footerElement = document.querySelector<HTMLElement>(
        '.station-dialog__footer',
      )!;
      const padding = parseFloat(getComputedStyle(footerElement).paddingLeft);
      return {
        chip: box('#schedule-create-outcome'),
        footerLeft: footerElement.getBoundingClientRect().left + padding,
        cancel: rects[0]!,
        create: rects[1]!,
        chipIsFooterChild:
          document.getElementById('schedule-create-outcome')!.parentElement ===
          footerElement,
      };
    });

  test('at 390px the chip has its own line and Cancel and Create automation stay together under it', async () => {
    const { tab, close } = await open(footer(), 390);
    const layout = await boxes(tab);
    await close();
    expect(layout.chipIsFooterChild).toBe(true);
    // One line for the two buttons.
    expect(Math.abs(layout.cancel.top - layout.create.top)).toBeLessThan(2);
    // The chip sits above them, and starts where the footer's content does.
    expect(layout.chip.bottom).toBeLessThanOrEqual(layout.cancel.top + 1);
    expect(Math.abs(layout.chip.left - layout.footerLeft)).toBeLessThan(2);
  });

  test('at 1440px the chip leads the footer and the buttons end it, on one line', async () => {
    const { tab, close } = await open(footer(), 1440);
    const layout = await boxes(tab);
    await close();
    expect(Math.abs(layout.chip.left - layout.footerLeft)).toBeLessThan(2);
    expect(layout.create.left).toBeGreaterThan(layout.chip.right);
    expect(Math.abs(layout.cancel.top - layout.create.top)).toBeLessThan(2);
  });

  test('the chip’s action has one drawn size: in a Settings row it equals the footer’s and a small button’s', async () => {
    const row = render(
      <div className="settings__section">
        <div className="page-row">
          <div className="page-row__aside">
            <div className="page-row__outcome">
              <WriteOutcome
                state={{ kind: 'unconfirmed' }}
                onCheck={() => undefined}
              />
            </div>
          </div>
        </div>
      </div>,
    ).container.innerHTML;
    const small = render(
      <div id="small">
        <Button size="sm" variant="ghost" tone="link">
          Small
        </Button>
      </div>,
    ).container.innerHTML;
    const { tab, close } = await open(
      `<div id="a">${row}</div><div id="b">${footer()}</div>${small}`,
      1440,
    );
    const sizes = await tab.evaluate(() => {
      const size = (selector: string) =>
        getComputedStyle(document.querySelector<HTMLElement>(selector)!)
          .fontSize;
      return {
        settings: size('#a .write-outcome > button'),
        footer: size('#b .write-outcome > button'),
        small: size('#small button'),
      };
    });
    await close();
    expect(sizes.settings).toBe(sizes.footer);
    expect(sizes.settings).toBe(sizes.small);
  });
});
