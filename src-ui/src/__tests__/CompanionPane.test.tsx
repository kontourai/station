/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { PluginRegistry } from '../core/PluginRegistry';

const { connection } = vi.hoisted(() => ({
  connection: { apiBase: 'https://studio.example.ts.net:8443' },
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ target: shell.target }),
}));
const shell = vi.hoisted(() => ({ target: 'ios' }));
vi.mock('../contexts/ApiBaseContext', () => ({ useApiBase: () => connection }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({}) }));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationOptional: () => null,
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(apiBase: string, target = 'ios') {
  shell.target = target;
  connection.apiBase = apiBase;
  vi.stubGlobal('location', new URL('tauri://localhost/'));
  const plugin = {
    name: 'closet',
    version: '1.0.0',
    hasBundle: true,
    workspacePanes: [
      {
        version: '1.0',
        id: 'closet',
        name: 'Closet',
        rendererId: 'closet-screen',
        renderer: { kind: 'plugin-component', name: 'closet-screen' },
        companionPort: 8445,
        placement: { supportedRegions: ['primary'] },
        modes: [{ id: 'default' }],
        provenance: { origin: 'plugin', pluginId: 'closet' },
        lifecycle: { stage: 'stable' },
      },
    ],
  };
  const fetchInventory = vi.fn(async () =>
    Response.json({ plugins: [plugin] }),
  );
  vi.stubGlobal('fetch', fetchInventory);
  const registry = new PluginRegistry(
    Promise.resolve({ platform: 'tauri' as const }),
  );
  registry.setApiBase(apiBase, 'paired', {
    allowRemoteBundles: true,
    remoteProfile: true,
  });
  expect(await registry.reload()).toBe('ready');
  const Pane = registry.getTrustedLayout('closet-screen', {
    id: 'closet',
    version: '1.0.0',
    sourceIdentity: { id: 'closet', kind: 'remote', source: 'plugins/closet' },
    provenance: { origin: 'plugin', pluginId: 'closet' },
  });
  if (!Pane) throw Error('Missing installed pane');
  const mounted = render(<Pane />);
  return { registry, fetchInventory, mounted };
}

test('paired native plugin opens only the reviewed companion without shell credentials or a bundle bridge', async () => {
  const { fetchInventory } = await mount('https://studio.example.ts.net:8443');
  const open = await screen.findByRole('button', { name: 'Open app' });
  expect(document.querySelector('iframe')).toBeNull();
  expect(screen.getByText('https://studio.example.ts.net:8445')).toBeTruthy();
  fireEvent.click(open);
  const frame = screen.getByTitle('closet') as HTMLIFrameElement;
  const url = new URL(frame.src);
  expect(url.origin + url.pathname).toBe(
    'https://studio.example.ts.net:8445/station',
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: 'closet-station',
    origin: 'tauri://localhost',
  });
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('sandbox')).toBe(
    'allow-scripts allow-same-origin allow-forms',
  );
  expect(fetchInventory).toHaveBeenCalledTimes(1);
  if (!frame.contentWindow) throw Error('No frame window');
  const post = vi
    .spyOn(frame.contentWindow, 'postMessage')
    .mockImplementation(() => {});
  const ready = (source: Window | null, origin: string, loadId = 1) => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'station-companion-ready', loadId },
          source,
          origin,
        }),
      );
    });
  };
  ready(frame.contentWindow, url.origin);
  expect(frame.hidden).toBe(true);
  fireEvent.load(frame);
  expect(post).toHaveBeenCalledWith(
    { type: 'station-companion-check', loadId: 1 },
    url.origin,
  );
  ready(window, url.origin);
  ready(frame.contentWindow, 'https://other.example.ts.net:8445');
  expect(frame.hidden).toBe(true);
  ready(frame.contentWindow, url.origin);
  expect(frame.hidden).toBe(false);
  fireEvent.load(frame);
  expect(frame.hidden).toBe(true);
  ready(frame.contentWindow, url.origin);
  ready(frame.contentWindow, 'https://other.example.ts.net:8445', 2);
  expect(frame.hidden).toBe(true);
  ready(frame.contentWindow, url.origin, 2);
  expect(frame.hidden).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Close app' }));
  expect(document.querySelector('iframe')).toBeNull();
});
test('a retired registration cannot open a companion', async () => {
  const { registry } = await mount('https://studio.example.ts.net:8443');
  const open = await screen.findByRole('button', { name: 'Open app' });
  await registry.reload();
  fireEvent.click(open);
  expect(document.querySelector('iframe')).toBeNull();
});
test('a selected Station change cannot redirect a reviewed pane', async () => {
  const { registry } = await mount('https://studio.example.ts.net:8443');
  const open = await screen.findByRole('button', { name: 'Open app' });
  registry.setApiBase('https://other.example.ts.net:8443');
  fireEvent.click(open);
  expect(document.querySelector('iframe')).toBeNull();
});
test.each([
  'http://studio.example.ts.net:8443',
  'https://studio.example.ts.net:8445',
  'https://studio.example.ts.net.evil.example',
  'https://127.0.0.1:8443',
])('refuses private pane for %s', async (apiBase) => {
  await mount(apiBase);
  expect(
    await screen.findByText(/Connect to this Station over Tailscale/),
  ).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();
});

test('a navigation that never acknowledges the new page times out and can retry', async () => {
  await mount('https://studio.example.ts.net:8443');
  const open = await screen.findByRole('button', { name: 'Open app' });
  vi.useFakeTimers();
  fireEvent.click(open);
  const frame = screen.getByTitle('closet') as HTMLIFrameElement;
  fireEvent.load(frame);
  fireEvent(
    window,
    new MessageEvent('message', {
      source: frame.contentWindow,
      origin: new URL(frame.src).origin,
      data: { type: 'station-companion-ready', loadId: 1 },
    }),
  );
  expect(frame.hidden).toBe(false);
  fireEvent.load(frame);
  act(() => {
    vi.advanceTimersByTime(14000);
  });
  expect(frame.hidden).toBe(true);
  fireEvent.load(frame);
  act(() => {
    vi.advanceTimersByTime(14999);
  });
  expect(screen.getByTitle('closet')).toBe(frame);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByTitle('closet')).not.toBe(frame);
});

test.each(['macos', 'linux', 'android', 'unknown'])(
  '%s keeps the ordinary bundle renderer on the same Tauri origin',
  async (target) => {
    await mount('https://studio.example.ts.net:8443', target);
    expect(await screen.findByText('Plugin frame unavailable.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open app' })).toBeNull();
  },
);

async function openCompanion() {
  await mount('https://studio.example.ts.net:8443');
  const open = await screen.findByRole('button', { name: 'Open app' });
  vi.useFakeTimers();
  fireEvent.click(open);
  const frame = screen.getByTitle('closet') as HTMLIFrameElement;
  if (!frame.contentWindow) throw Error('No frame window');
  const post = vi
    .spyOn(frame.contentWindow, 'postMessage')
    .mockImplementation(() => {});
  const address = new URL(frame.src).origin;
  function answer(origin = address, loadId = 1, source = frame.contentWindow) {
    fireEvent(
      window,
      new MessageEvent('message', {
        source,
        origin,
        data: { type: 'station-companion-ready', loadId },
      }),
    );
  }
  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }
  fireEvent.load(frame);
  answer();
  expect(frame.hidden).toBe(false);
  post.mockClear();
  return { frame, answer, advance, post, address };
}

test('without another load, silence hides the page and eventually removes it', async () => {
  const { frame, answer, advance, post, address } = await openCompanion();
  advance(2000);
  expect(post).toHaveBeenCalledTimes(2);
  answer('https://foreign.example');
  answer(address, 2);
  answer(address, 1, window);
  advance(1000);
  expect(frame.hidden).toBe(true);
  expect(post).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenLastCalledWith(
    { type: 'station-companion-check', loadId: 1 },
    address,
  );
  advance(14999);
  expect(screen.getByTitle('closet')).toBe(frame);
  advance(1);
  expect(document.querySelector('iframe')).toBeNull();
});

test('a busy companion can resume in the same frame and keep answering until closed', async () => {
  const { frame, answer, advance, post, address } = await openCompanion();
  advance(3000);
  expect(frame.hidden).toBe(true);
  advance(14000);
  answer();
  expect(screen.getByTitle('closet')).toBe(frame);
  post.mockClear();
  for (let i = 1; i <= 20; i++) {
    advance(1000);
    expect(post).toHaveBeenCalledTimes(i);
    expect(post).toHaveBeenLastCalledWith(
      { type: 'station-companion-check', loadId: 1 },
      address,
    );
    answer();
    expect(frame.hidden).toBe(false);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Close app' }));
  advance(5000);
  expect(post).toHaveBeenCalledTimes(20);
});

test('background silence does not count against the page after resuming', async () => {
  const { frame, advance, post } = await openCompanion();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  advance(2000);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  advance(30000);
  expect(post).toHaveBeenCalledTimes(2);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  advance(2000);
  expect(frame.hidden).toBe(false);
  advance(1000);
  expect(frame.hidden).toBe(true);
});
