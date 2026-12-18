import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../__tests__/scroll-browser-fixture';
import colorThemes from '../../lib/color-theme-index.generated.json';

// Supply the desktop command transport only. The dialog, adapter, focus
// handling, navigation guards and retry behavior run in the real renderer.
const fixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { DesktopSetup } from './src-ui/src/components/first-run/DesktopSetup';
  import { navigationStore } from './src-ui/src/contexts/navigation-store';
  const calls = [];
  let pending;
  const unregister = navigationStore.registerNavigationGuard(Symbol('draft'), next => {pending = next;});
  window.allow = () => { unregister(); pending(); };
  window.calls = calls;
  window.__TAURI_INTERNALS__ = {
    invoke: async (command, { action }) => {
      if (command !== 'desktop_setup') throw Error('unexpected command');
      calls.push(action);
      if (action === 'skip') return 'skipped';
      if (action === 'disable') return 'disabled';
      if (action === 'enable') return 'welcome';
      if (action === 'install' && calls.filter(a => a === 'install').length === 1) {
        throw 'Connect to the internet and try again.';
      }
      if (action === 'install' || action === 'restart') return 'ready';
      throw Error('unexpected action');
    }
  };
  function App() {
    const [state, set] = useState('welcome');
    const [open, show] = useState(true);
    const [firstRun, welcome] = useState(true);
    return open ? <DesktopSetup state={state} firstRun={firstRun}
      onChange={set} onClose={()=>{show(false);welcome(false);}}
      onConnect={()=>{calls.push('connect');show(false);}} />
      : <button onClick={()=>show(true)}>Add Station</button>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

test.each(
  [390, 1440].flatMap((width) =>
    (['light', 'dark'] as const).map((theme) => ({ width, theme })),
  ),
)(
  'desktop setup at $width px in $theme mode supports skip, retry and guarded restart',
  async ({ width, theme }) => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width, height: 844 },
      hasTouch: width === 390,
    });
    const out = process.env.STATION_SETUP_SCREENSHOTS;
    page.setDefaultTimeout(6000);
    try {
      const css = resolveCssImports(
        resolve(import.meta.dirname, '../../index.css'),
      );
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const local = button('Set up on this computer');

      await page.emulateMedia({
        colorScheme: theme,
        reducedMotion: 'reduce',
      });
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);
      await page.addStyleTag({ content: css });
      await local.waitFor();
      const dialog = page.getByRole('dialog');
      const namedDialog = (name: string) =>
        page.getByRole('dialog', { name, exact: true });
      await namedDialog('Welcome to Station').waitFor();
      expect(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
      ).toBe(true);
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      for (const control of [
        local,
        button('Connect to a Station'),
        button('Skip for now'),
      ]) {
        await control.click({ trial: true });
        const box = await control.boundingBox();
        expect(box).toBeTruthy();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      async function capture(step: string) {
        if (!out) return;
        await mkdir(out, { recursive: true });
        await page.screenshot({
          path: join(out, `${step}-${width}-${theme}.png`),
          animations: 'disabled',
        });
      }
      await page.mouse.move(2, 2);
      const backdrop = page.locator(
        '.desktop-setup-welcome > [inert] .station-landscape',
      );
      await backdrop.waitFor();
      await capture('welcome');
      await page.setViewportSize({ width, height: 490 });
      await page.locator('.desktop-setup--short').waitFor();
      await local.click({ trial: true });
      await button('Skip for now').click({ trial: true });
      await capture('short');
      await page.setViewportSize({ width, height: 844 });
      await page
        .locator('.desktop-setup--short')
        .waitFor({ state: 'detached' });
      await page.mouse.click(2, 2);
      expect(await local.isVisible()).toBe(true);
      if (width === 1440) {
        const ridge = page.locator(
          '.station-landscape path[fill="var(--ridge)"]',
        );
        const before = await ridge.evaluate((el) => getComputedStyle(el).fill);
        for (const [name, family] of Object.entries(colorThemes.families)) {
          const content = await readFile(
            resolve(
              import.meta.dirname,
              '../../../public/color-themes',
              `${name}.css`,
            ),
            'utf8',
          );
          await page.addStyleTag({ content });
          await page.evaluate(
            ({ name, family }) => {
              Object.assign(document.documentElement.dataset, {
                colorTheme: name,
                colorThemeFlavor: family.defaultDarkFlavor,
                colorThemeAccent: family.defaultAccent,
              });
            },
            { name, family },
          );
          expect(
            await ridge.evaluate((el) => getComputedStyle(el).fill),
          ).not.toBe(before);
          await capture(name);
        }
        await page.evaluate(() => {
          delete document.documentElement.dataset.colorTheme;
          delete document.documentElement.dataset.colorThemeFlavor;
          delete document.documentElement.dataset.colorThemeAccent;
        });
      }
      await page.emulateMedia({ forcedColors: 'active' });
      expect(await page.locator('.station-landscape').isVisible()).toBe(false);
      await local.click({ trial: true });
      await page.emulateMedia({ forcedColors: 'none' });

      await dialog.focus();
      await page.keyboard.press('Tab');
      expect(await local.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      await page.evaluate(() => {
        document.documentElement.dataset.density = 'compact';
        document.documentElement.style.setProperty('--st-font-scale', '1.25');
      });
      await capture('large');
      expect(
        await local.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
      ).toBe(true);
      await button('Skip for now').click();
      await button('Add Station').click();
      await namedDialog('Add a Station').waitFor();
      expect(await page.locator('.station-landscape').count()).toBe(0);
      const toggle = page.getByRole('switch');
      await toggle.click();
      await local.waitFor({ state: 'hidden' });
      await toggle.click();
      await local.click();
      await page.getByText('Connect to the internet and try again.').waitFor();
      await capture('retry');
      await local.click();
      await namedDialog('Your local Station is ready').waitFor();
      await button('Restart Station').waitFor();
      await capture('ready');
      await button('Restart Station').click();
      const calls = () => page.evaluate(() => Reflect.get(window, 'calls'));
      expect(await calls()).toEqual([
        'skip',
        'disable',
        'enable',
        'install',
        'install',
      ]);
      await page.evaluate(() => Reflect.get(window, 'allow')());
      await page.waitForFunction(() =>
        Reflect.get(window, 'calls').includes('restart'),
      );
      expect(await calls()).toEqual([
        'skip',
        'disable',
        'enable',
        'install',
        'install',
        'restart',
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);

// The same dialog when the shell found a Station already running on this
// computer: the running Station replaces local install, a refusal is shown
// as a state, and a second click connects.
const runningFixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { DesktopSetup } from './src-ui/src/components/first-run/DesktopSetup';
  const calls = [];
  window.calls = calls;
  function App() {
    const [open, show] = useState(true);
    return open ? <DesktopSetup state="welcome" firstRun={true} localSetup={false}
      localService={{ state: 'available' }}
      onUseLocalService={async () => {
        calls.push('use');
        if (calls.length === 1) throw 'The Station on this computer is no longer running. Run “station service start” in a terminal, then try again.';
        show(false);
      }}
      onChange={() => calls.push('change')} onClose={() => { calls.push('close'); show(false); }}
      onConnect={() => calls.push('connect')} /> : <p>Connected</p>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

// Desktop only: the shell commands behind this choice do not exist in the
// iOS and Android apps, so the narrow case is a narrow desktop window, not a
// phone.
test.each([480, 1200])(
  'the running Station is the first choice in a %i px desktop window and connects after a refusal',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      runningFixture,
      [],
      { viewport: { width, height: 800 } },
    );
    const out = process.env.STATION_SETUP_SCREENSHOTS;
    page.setDefaultTimeout(6000);
    try {
      const css = resolveCssImports(
        resolve(import.meta.dirname, '../../index.css'),
      );
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addStyleTag({ content: css });
      const use = page.getByRole('button', {
        name: 'Use the Station already running on this computer',
        exact: true,
      });
      await use.waitFor();
      expect(
        await page
          .getByRole('button', { name: 'Set up on this computer', exact: true })
          .count(),
      ).toBe(0);
      const box = await use.boundingBox();
      expect(box).toBeTruthy();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(
        await use.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
      ).toBe(true);
      if (out) {
        await mkdir(out, { recursive: true });
        await page.screenshot({
          path: join(out, `running-window-${width}.png`),
          animations: 'disabled',
        });
      }
      await use.click();
      await page
        .getByText(
          'The Station on this computer is no longer running. Run “station service start” in a terminal, then try again.',
        )
        .waitFor();
      if (out)
        await page.screenshot({
          path: join(out, `running-refused-window-${width}.png`),
          animations: 'disabled',
        });
      await use.click();
      await page.getByText('Connected').waitFor();
      expect(await page.evaluate(() => Reflect.get(window, 'calls'))).toEqual([
        'use',
        'use',
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
