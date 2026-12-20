import {
  REGION_HOST_WARM_TIMEOUT_MS,
  warmRegionHostImports,
} from '../../workspace-panes/__tests__/warmRegionHostImports';
/** @vitest-environment jsdom */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createRef, useEffect } from 'react';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../tests/helpers/css-cascade-fixture';
import { KeyboardShortcutsProvider } from '../../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../../contexts/NavigationContext';
import {
  RegionModelProvider,
  useRegionModel,
} from '../../contexts/RegionModelContext';
import type { DockShellChrome } from '../../hooks/useDockShellChrome';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { RegionShells } from '../RegionShells';

/**
 * The Chat chunk is held until the test releases it, so the dock is measured
 * while "Loading Chat" stands in and again once Chat has settled. The settled
 * pane is the real `ChatWorkspaceHeader`, portaled into the real
 * `RegionChromeBar`'s slot as the chunk does in production, with no body while
 * the dock is collapsed (the chat pane renders its body only while shown).
 */
const chatChunk = vi.hoisted(() => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release: () => release() };
});

// The region host's own import graph names ChatDock statically, so the chunk
// RegionShells loads is held at its loader rather than at the module.
vi.mock('../builtinViewLoaders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../builtinViewLoaders')>()),
  loadBuiltinChat: async () => {
    await chatChunk.gate;
    return import('../../components/chat-dock/ChatDock');
  },
}));

vi.mock('../../components/chat-dock/ChatDock', async () => {
  const { ChatWorkspaceHeader } = await import(
    '../../components/chat-dock/ChatWorkspaceHeader'
  );
  function SettledChatPane({ chrome }: { chrome: DockShellChrome }) {
    return (
      <>
        <ChatWorkspaceHeader
          chrome={chrome}
          title="Release notes"
          isMobile={false}
          fullscreen={false}
          paletteAnchor={createRef()}
          actions={[]}
        />
        {chrome.isDockOpen ? (
          <div className="chat-dock__body" data-testid="chat-body" />
        ) : null}
      </>
    );
  }
  return {
    ChatDock: () => null,
    ChatWorkspacePane: () => null,
    renderAmbientChatPane: (
      _instance: unknown,
      _onRequestAuth: unknown,
      chrome: DockShellChrome,
    ) => <SettledChatPane chrome={chrome} />,
  };
});
vi.mock('../../workspace-panes/AgentsWorkspacePane', () => ({
  AgentsWorkspacePane: () => <div data-testid="sessions-view" />,
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [],
    isLoading: false,
    isConfirmedLoaded: true,
  }),
  useProject: () => ({ project: undefined, isLoading: false }),
}));

const HERE = dirname(fileURLToPath(import.meta.url));

let model: ReturnType<typeof useRegionModel> | null = null;

function Probe() {
  const value = useRegionModel();
  useEffect(() => {
    model = value;
  }, [value]);
  return null;
}

beforeAll(warmRegionHostImports, REGION_HOST_WARM_TIMEOUT_MS);

beforeEach(() => {
  model = null;
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 1440,
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState({}, '', '/');
});

// #5771: the placeholder was taller than the settled collapsed dock, so the
// page's scroll viewport grew when Chat arrived and a page scrolled to its
// end moved by the difference.
test('a collapsed Chat dock is as tall while Chat loads as once it settles, so a scrolled page does not move', async () => {
  if (!chromiumIsInstalled(resolve(HERE, '../../../../'))) {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the dock ' +
        'could not be measured. Install it with `npm run install:playwright` ' +
        'and re-run.',
    );
  }
  render(
    <KeyboardShortcutsProvider>
      <NavigationProvider>
        <RegionModelProvider>
          <Probe />
          {/* The settled pane below renders the Chat workspace header, which
              App shows only with the preview on, and App marks the shell
              with data-chat-workspace then. */}
          <div className="app app--with-sidebar" data-chat-workspace>
            <div className="app__main">
              <main className="main-content">
                <div className="content-view">
                  <div style={{ flex: 'none', height: '300vh' }} />
                </div>
              </main>
              <RegionShells />
            </div>
          </div>
        </RegionModelProvider>
      </NavigationProvider>
    </KeyboardShortcutsProvider>,
  );
  await waitFor(() => expect(model).not.toBeNull());
  act(() => model?.placeSurface('chat', 'bottom'));
  act(() => model?.setRegion('bottom', { visible: false }));
  await waitFor(() =>
    expect(model?.regions.bottom).toMatchObject({
      occupant: 'chat',
      visible: false,
    }),
  );
  const loading = await screen.findByRole('status', { name: 'Loading Chat' });
  const shell = loading.closest('.chat-dock');
  expect(shell?.getAttribute('data-region')).toBe('bottom');
  await waitFor(() => expect(shell?.className).toContain('is-collapsed'));
  const pending = document.body.innerHTML;

  chatChunk.release();
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await screen.findByRole('button', { name: 'Show chat' });
  expect(screen.queryByRole('status', { name: 'Loading Chat' })).toBeNull();
  expect(shell?.className).toContain('is-collapsed');
  const settled = document.body.innerHTML;

  // The shell's stylesheet is eager; the header's arrives with the chunk.
  const shellCss = resolveCssImports(resolve(HERE, '../../index.css'));
  const settledCss = [
    shellCss,
    resolveCssImports(
      resolve(HERE, '../../components/chat-dock/ChatWorkspaceHeader.css'),
    ),
  ].join('\n');
  assertNoImportsSurvive(settledCss);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 700 },
    });
    const measure = async (markup: string, css: string) => {
      await page.setContent(
        `<!doctype html><html><head><style>${css}</style></head><body style="margin:0">${markup}</body></html>`,
      );
      return page.evaluate(() => {
        const dock = document.querySelector<HTMLElement>(
          '.chat-dock[data-region="bottom"]',
        );
        const view = document.querySelector<HTMLElement>('.content-view');
        if (!dock || !view) throw new Error('shell not serialized');
        view.scrollTop = view.scrollHeight;
        return {
          dock: dock.getBoundingClientRect().height,
          viewport: view.clientHeight,
          scrollTop: view.scrollTop,
        };
      });
    };
    const before = await measure(pending, shellCss);
    const after = await measure(settled, settledCss);
    expect(after.dock).toBeGreaterThan(0);
    expect(Math.abs(before.dock - after.dock)).toBeLessThanOrEqual(0.5);
    expect(before.viewport).toBe(after.viewport);
    expect(before.scrollTop).toBe(after.scrollTop);
  } finally {
    await browser.close();
  }
});
