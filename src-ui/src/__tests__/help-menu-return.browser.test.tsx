import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Phone Help returns focus to the drawer's toggle, every time.
 *
 * The sidebar's account menu lives in the phone drawer. Its "Ask Station for
 * help" row closes the drawer (its own button is gone) and asks the header to
 * open Help, naming the drawer's toggle as the control focus comes back to. The
 * header keeps that control with Help's open state and passes it down through
 * the lazy boundary. It used to be read once, in a render initializer, so a
 * Suspense retry of the menu's first render consumed it before the committed
 * menu could capture it, and focus fell to the app root about one time in eight.
 *
 * The real view model, lazy boundary, Help menu and focus helper run in
 * Chromium at 390. The drawer is a stand-in with the same close-then-request
 * order. Each trial is a cold page load and a pointer click, then Escape.
 */
const stubs: Record<string, string> = {
  AuthContext: 'export const useAuth=()=>({user:null});',
  NavigationContext: 'export const useNavigationActions=()=>({navigate(){}});',
  useShowSurface: 'export const useShowSurface=()=>()=>{};',
  ApiBaseContext:
    "export const useApiBase=()=>({apiBase:'http://station.test'});",
  useActiveChatSessions: 'export const useLaunchChat=()=>async()=>undefined;',
  // Expressive motion's lazy route-transition chunk resolves paths too; the
  // bundle inlines it, though nothing here chooses Expressive.
  routing:
    "export const getPathForView=()=>'/'; export const resolveViewFromPath=()=>null;",
  'station-sections': "export const STATION_PATH='/station';",
  // The controller reads the Agent list for its launcher.
  AgentsContext: 'export const useAgents=()=>[];',
};

const plugin: Plugin = {
  name: 'help-menu-return-stubs',
  setup(builder) {
    builder.onResolve({ filter: /./ }, (args) => {
      if (args.path === '@kontourai/station-sdk')
        return { path: 'sdk', namespace: 'help-stubs' };
      const key = args.path.split('/').at(-1) ?? '';
      return key in stubs ? { path: key, namespace: 'help-stubs' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'help-stubs' }, (args) => ({
      contents:
        args.path === 'sdk'
          ? 'export const telemetry={track(){}}; export const useEngineConnectionsQuery=()=>({data:[]});'
          : stubs[args.path],
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

const fixture = (suspendFirstRender: boolean) => `
  import React, {Suspense, use, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {LazyBoundary} from './src-ui/src/components/LazyBoundary';
  import HelpMenuController from './src-ui/src/components/header/HelpMenuController';
  import {HelpMenuSurface} from './src-ui/src/components/header/HelpMenuSurface';
  import {useHeaderViewModel} from './src-ui/src/components/header/useHeaderViewModel';
  import {requestHelpMenu} from './src-ui/src/components/header/helpMenuRequest';

  // A child of the menu's own surface that suspends once, so the surface's first
  // render is thrown away and retried: the case a render-time read of the opener
  // cannot survive.
  // The wait starts when the first render suspends, not at page load, so it is
  // always pending when the menu opens.
  let settled = !${suspendFirstRender};
  let gate = null;
  function SuspendOnce() {
    if (!settled) {
      gate ??= new Promise((done) => setTimeout(() => { settled = true; done(); }, 40));
      use(gate);
    }
    return null;
  }
  const params = new URLSearchParams(location.search);
  const delay = Number(params.get('delay') ?? 0);
  const load = () => new Promise((done) => setTimeout(() => done({
    default: (props) => ${suspendFirstRender}
      ? !props.isOpen ? null : (
        <HelpMenuSurface onClose={props.onClose} returnFocusTarget={props.returnFocusTarget}>
          <SuspendOnce />
          <button type="button" className="menu-row">Ask Station</button>
        </HelpMenuSurface>
      )
      : <HelpMenuController {...props} />,
  }), delay));

  function Drawer({onClose}) {
    return (
      <nav aria-label="Drawer">
        <button type="button" onClick={() => {
          onClose();
          requestHelpMenu(document.querySelector('.app-toolbar__sidebar-toggle'));
        }}>Ask Station for help</button>
      </nav>
    );
  }

  function App() {
    const vm = useHeaderViewModel({agents: [], onNavigate() {}});
    const [drawer, setDrawer] = useState(false);
    return (
      <div className="app" tabIndex={-1}>
        <header>
          <button type="button" className="app-toolbar__sidebar-toggle" aria-label="Toggle menu"
            onClick={() => setDrawer((open) => !open)}>Menu</button>
        </header>
        <main>
          {drawer && <Drawer onClose={() => setDrawer(false)} />}
          <p>Page</p>
        </main>
        <LazyBoundary
          load={load}
          pending={null}
          componentProps={{
            isOpen: vm.showHelp,
            prompts: vm.helpPrompts,
            onClose: vm.closeHelp,
            onSelectPrompt: vm.handleHelpPrompt,
            returnFocusTarget: vm.helpOpener,
            // The controller's chat launch; no trial picks a prompt.
            launch: {
              selectTarget: () => null,
              resolveExecution: () => undefined,
              track() {},
            },
          }}
        />
      </div>
    );
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

const TRIALS = 20;

async function runTrials(suspendFirstRender: boolean) {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture(suspendFirstRender),
    [plugin],
    { hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  );
  page.setDefaultTimeout(8000);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    const landed: string[] = [];
    for (let trial = 0; trial < TRIALS; trial += 1) {
      // A cold load each time, with the menu's chunk arriving after a different
      // wait, so the drawer's close overlaps the load in some trials and not in
      // others.
      await page.goto(`http://station.test/?delay=${(trial * 7) % 60}`);
      await page.getByRole('button', { name: 'Toggle menu' }).tap();
      await page.getByRole('button', { name: 'Ask Station for help' }).tap();
      await page.locator('.app-toolbar__help-menu').waitFor();
      await page.keyboard.press('Escape');
      await page
        .locator('.app-toolbar__help-menu')
        .waitFor({ state: 'detached' });
      await page.evaluate(
        () =>
          new Promise((done) =>
            setTimeout(
              () => requestAnimationFrame(() => requestAnimationFrame(done)),
              150,
            ),
          ),
      );
      landed.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          return `${el?.tagName}:${el?.getAttribute('aria-label') ?? el?.className}`;
        }),
      );
    }
    expect(errors).toEqual([]);
    return landed;
  } finally {
    await browser.close();
  }
}

test('phone Help: twenty cold pointer opens through the drawer each return focus to Toggle menu', async () => {
  const landed = await runTrials(false);
  expect(landed).toEqual(Array(TRIALS).fill('BUTTON:Toggle menu'));
}, 240_000);

test('phone Help: a menu whose first render Suspense throws away still returns focus to Toggle menu', async () => {
  const landed = await runTrials(true);
  expect(landed).toEqual(Array(TRIALS).fill('BUTTON:Toggle menu'));
}, 240_000);
