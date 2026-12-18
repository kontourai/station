import { dirname, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Opt-in component transitions (Appearance > "Page and component
 * transitions"): the real `Dialog` (over `ResponsiveDialogSurface`), the real
 * `AnchoredMenu` and the real toast stack, with the real app stylesheet and
 * the opt-in sheet, in Chromium. The person's choice goes through the real
 * applier (`applyMotionTransitions`, `applyMotion`), and reduced motion
 * through the device (`emulateMedia`) and through Station's own Reduced.
 *
 * The fixture runs under StrictMode, whose replayed effects must not read as a
 * close. The exit tests slow `--motion-fast` so the closing copy is still on screen
 * while the assertions run; the copy's own lifetime follows its animation.
 */
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {Dialog} from './src-ui/src/components/Dialog';
  import {AnchoredMenu} from './src-ui/src/components/AnchoredMenu';
  import {ToastProvider, toastStore} from './src-ui/src/contexts/ToastContext';
  import {NotificationContainer} from './src-ui/src/components/notifications/NotificationContainer';
  import {applyMotion, applyMotionTransitions} from './src-ui/src/lib/display-preferences';
  window.applyPreferences = ({transitions, motion}) => {
    applyMotionTransitions(document.documentElement, transitions);
    applyMotion(document.documentElement, motion);
  };
  window.state = { under: 0, dialogs: 0 };
  window.showToast = (message) => toastStore.show(message, undefined, 60000);
  // Every exit copy ever added, so a test can tell "none was made" from
  // "one came and went".
  window.ghosts = [];
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof HTMLElement && node.dataset.exitGhost) window.ghosts.push(node.dataset.exitGhost);
  }).observe(document.body, { childList: true });
  function App() {
    const [dialog, setDialog] = React.useState(false);
    const [menu, setMenu] = React.useState(false);
    const [suggestions, setSuggestions] = React.useState(false);
    const menuTrigger = React.useRef(null);
    return (
      <ToastProvider stationScope="motion-fixture">
        <main>
          <button id="open-dialog" type="button" onClick={() => { window.state.dialogs += 1; setDialog(true); }}>Open dialog</button>
          <button id="open-menu" ref={menuTrigger} type="button" onClick={() => setMenu(true)}>Open menu</button>
          <button id="open-suggestions" type="button" onClick={() => setSuggestions(true)}>Suggest</button>
          {/* Where the menu opens: a press here during the menu's exit must land. */}
          <button id="under" type="button" style={{position: 'fixed', left: 200, top: 200, width: 160, height: 60}} onClick={() => { window.state.under += 1; }}>Under</button>
        </main>
        {dialog && (
          <Dialog title="Motion check" closeLabel="Close motion check" onClose={() => setDialog(false)}>
            <input aria-label="Dialog field" id="dialog-field" />
            {/* Has its own entrance (index.css); a closing copy must not replay it. */}
            <p className="reveal-once">Arrived content</p>
          </Dialog>
        )}
        {menu && (
          <AnchoredMenu anchorRef={menuTrigger} at={{x: 200, y: 200}} label="Motion menu" onClose={() => setMenu(false)}>
            <button type="button" role="menuitem" style={{display: 'block', width: 160, height: 60}}>Item one</button>
          </AnchoredMenu>
        )}
        {suggestions && (
          <AnchoredMenu anchorRef={menuTrigger} at={{x: 600, y: 200}} role="listbox" label="Suggestions" onClose={() => setSuggestions(false)}>
            <div role="option" aria-selected="false">First suggestion</div>
          </AnchoredMenu>
        )}
        <NotificationContainer />
      </ToastProvider>
    );
  }
  // StrictMode replays every effect on mount; an open must not read as a close.
  createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
`;

/** Re-exports a real module with a few names replaced by fixture-owned ones. */
function override(filter: RegExp, namespace: string, source: string): Plugin {
  return {
    name: namespace,
    setup(build) {
      build.onResolve({ filter }, async (args) => {
        if (args.pluginData?.real) return;
        const real = await build.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          pluginData: { real: true },
        });
        return { path: real.path, namespace };
      });
      build.onLoad({ filter: /.*/, namespace }, (args) => ({
        contents: `export * from ${JSON.stringify(args.path)}; ${source}`,
        loader: 'tsx',
        resolveDir: dirname(args.path),
      }));
    },
  };
}

// The toast stack's only app dependencies outside the store (as in
// toast-lifecycle.test.tsx).
const navigation = override(
  /contexts\/NavigationContext$/,
  'motion-navigation',
  'export const useNavigationActions = () => ({ navigate() {} });',
);
const activeChats = override(
  /contexts\/ActiveChatsContext$/,
  'motion-active-chats',
  'export const useActiveChatIds = () => [];',
);

type Preferences = { transitions: boolean; motion: 'system' | 'reduce' };
type Setting = {
  name: string;
  preferences: Preferences;
  reducedDevice?: boolean;
  animates: boolean;
};

const SETTINGS: Setting[] = [
  {
    name: 'opt-in off',
    preferences: { transitions: false, motion: 'system' },
    animates: false,
  },
  {
    name: 'opt-in on',
    preferences: { transitions: true, motion: 'system' },
    animates: true,
  },
  {
    name: 'opt-in on, device reduced motion',
    preferences: { transitions: true, motion: 'system' },
    reducedDevice: true,
    animates: false,
  },
  {
    name: 'opt-in on, Station Reduced motion',
    preferences: { transitions: true, motion: 'reduce' },
    animates: false,
  },
];

async function start(setting: Setting, { slowExit = false } = {}) {
  const fixtureRun = await scrollBrowserFixture(fixture, [
    navigation,
    activeChats,
  ]);
  const { page } = fixtureRun;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({
    reducedMotion: setting.reducedDevice ? 'reduce' : 'no-preference',
  });
  await page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  await page.addStyleTag({
    content: resolveCssImports(
      resolve('src-ui/src/styles/component-motion.css'),
    ),
  });
  // Long enough for the assertions below to see the closing copy; the copy
  // still leaves when its animation ends.
  if (slowExit)
    await page.addStyleTag({ content: ':root { --motion-fast: 2s; }' });
  await page.evaluate(
    (preferences) =>
      (
        window as unknown as { applyPreferences(p: Preferences): void }
      ).applyPreferences(preferences),
    setting.preferences,
  );
  return fixtureRun;
}

const ghostCount = (page: Page) =>
  page.evaluate(() => document.querySelectorAll('[data-exit-ghost]').length);
const ghostsEverMade = (page: Page) =>
  page.evaluate(() => (window as unknown as { ghosts: string[] }).ghosts);
const animationNames = (page: Page, selector: string) =>
  page.evaluate(
    (selector) =>
      document
        .querySelector(selector)
        ?.getAnimations()
        .map((animation) => (animation as CSSAnimation).animationName) ?? null,
    selector,
  );
const activeId = (page: Page) =>
  page.evaluate(() => document.activeElement?.id ?? null);
/** Two frames, so a ghost scheduled after the close has had its chance. */
const settleFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

for (const setting of SETTINGS) {
  test(`dialog, ${setting.name}: the backdrop ${setting.animates ? 'fades in and the close plays on an inert copy' : 'does not animate and the close leaves no copy'}`, async () => {
    const { page, browser, errors } = await start(setting);
    try {
      await page.getByRole('button', { name: 'Open dialog' }).click();
      await page.getByRole('dialog', { name: 'Motion check' }).waitFor();
      expect(await animationNames(page, '.station-dialog__overlay')).toEqual(
        setting.animates ? ['component-motion-fade-in'] : [],
      );

      await page.keyboard.press('Escape');
      await page
        .getByRole('dialog', { name: 'Motion check' })
        .waitFor({ state: 'detached' });
      await settleFrames(page);
      expect(await ghostsEverMade(page)).toEqual(
        setting.animates ? ['surface'] : [],
      );
      await expect.poll(() => activeId(page)).toBe('open-dialog');
      // A copy leaves on its own when its animation ends.
      await expect.poll(() => ghostCount(page)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`menu, ${setting.name}: the panel ${setting.animates ? 'rises in and its close plays on an inert copy' : 'does not animate and its close leaves no copy'}`, async () => {
    const { page, browser, errors } = await start(setting);
    try {
      await page.getByRole('button', { name: 'Open menu' }).click();
      await page.getByRole('menu', { name: 'Motion menu' }).waitFor();
      expect(await animationNames(page, '.anchored-menu__panel')).toEqual(
        setting.animates ? ['component-motion-rise'] : [],
      );

      await page.keyboard.press('Escape');
      await page
        .getByRole('menu', { name: 'Motion menu' })
        .waitFor({ state: 'detached' });
      await settleFrames(page);
      expect(await ghostsEverMade(page)).toEqual(
        setting.animates ? ['menu'] : [],
      );
      await expect.poll(() => activeId(page)).toBe('open-menu');
      await expect.poll(() => ghostCount(page)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test(`toast, ${setting.name}: a toast ${setting.animates ? 'slides in' : 'appears without a new entrance'}`, async () => {
    const { page, browser, errors } = await start(setting);
    try {
      await page.evaluate(() =>
        (window as unknown as { showToast(m: string): void }).showToast(
          'Motion toast',
        ),
      );
      await page.getByText('Motion toast').waitFor();
      expect(await animationNames(page, '.toast-stack__item')).toEqual(
        setting.animates ? ['component-motion-toast-in'] : [],
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
}

const OPTED_IN = SETTINGS[1];

test('a closing dialog is gone for focus and assistive technology at once: its copy is inert, hidden, takes no press, and a reopen is interactive on top of it', async () => {
  const { page, browser, errors } = await start(OPTED_IN, { slowExit: true });
  try {
    await page.getByRole('button', { name: 'Open dialog' }).click();
    await page.getByRole('dialog', { name: 'Motion check' }).waitFor();
    await page.keyboard.press('Escape');

    // Focus is back on the opener while the copy is still fading.
    await expect.poll(() => activeId(page)).toBe('open-dialog');
    expect(await ghostCount(page)).toBe(1);
    expect(await page.getByRole('dialog').count()).toBe(0);
    const copy = await page.evaluate(() => {
      const ghost = document.querySelector<HTMLElement>('[data-exit-ghost]')!;
      return {
        ariaHidden: ghost.getAttribute('aria-hidden'),
        inert: ghost.inert,
        modal: ghost.querySelectorAll('[aria-modal]').length,
        ids: ghost.querySelectorAll('[id]').length,
        // The panel sinks back; nothing inside replays its own entrance.
        panel: ghost
          .querySelector('.responsive-surface-panel')
          ?.getAnimations()
          .map((animation) => (animation as CSSAnimation).animationName),
        inner: ghost.getAnimations({ subtree: true }).length,
        // The copy covers the viewport; a press on the page must pass it.
        hit: document.elementFromPoint(20, 20)?.closest('[data-exit-ghost]')
          ? 'ghost'
          : 'page',
      };
    });
    expect(copy).toEqual({
      ariaHidden: 'true',
      inert: true,
      modal: 0,
      ids: 0,
      panel: ['component-motion-panel-out'],
      inner: 2,
      hit: 'page',
    });

    // Reopen mid-exit with a real press through the fading copy: Playwright
    // refuses a click another element would intercept.
    await page
      .getByRole('button', { name: 'Open dialog' })
      .click({ timeout: 1_000 });
    await page.getByRole('dialog', { name: 'Motion check' }).waitFor();
    expect(await ghostCount(page)).toBe(1);
    // The reopened dialog takes input while the old copy still fades below.
    await page.getByRole('textbox', { name: 'Dialog field' }).fill('typed');
    expect(
      await page.getByRole('textbox', { name: 'Dialog field' }).inputValue(),
    ).toBe('typed');
    await expect.poll(() => ghostCount(page), { timeout: 5_000 }).toBe(0);
    expect(await page.getByRole('dialog').count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a closing menu returns focus to its trigger at once, and a press where it stood reaches the control underneath', async () => {
  const { page, browser, errors } = await start(OPTED_IN, { slowExit: true });
  try {
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('menu', { name: 'Motion menu' }).waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => activeId(page)).toBe('open-menu');
    expect(await ghostCount(page)).toBe(1);
    expect(await page.getByRole('menu').count()).toBe(0);
    expect(await page.getByRole('menuitem').count()).toBe(0);

    // The copy sits exactly over the Under button; a real press lands on it.
    await page.getByRole('button', { name: 'Under' }).click({ timeout: 1_000 });
    expect(
      await page.evaluate(
        () => (window as unknown as { state: { under: number } }).state.under,
      ),
    ).toBe(1);
    expect(await ghostCount(page)).toBe(1);
    await expect.poll(() => ghostCount(page), { timeout: 5_000 }).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('a suggestion list that follows typing stays still with the opt-in on', async () => {
  const { page, browser, errors } = await start(OPTED_IN);
  try {
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('listbox', { name: 'Suggestions' }).waitFor();
    expect(
      await animationNames(page, '.anchored-menu__panel[role="listbox"]'),
    ).toEqual([]);
    await page.keyboard.press('Escape');
    await page
      .getByRole('listbox', { name: 'Suggestions' })
      .waitFor({ state: 'detached' });
    await settleFrames(page);
    expect(await ghostsEverMade(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
