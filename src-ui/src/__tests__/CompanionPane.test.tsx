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
vi.mock('../contexts/ApiBaseContext', () => ({ useApiBase: () => connection }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({}) }));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationOptional: () => null,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(apiBase: string) {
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
  const ready = (source: Window | null, origin: string) => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: 'station-companion-ready',
          source,
          origin,
        }),
      );
    });
  };
  ready(window, url.origin);
  ready(frame.contentWindow, 'https://other.example.ts.net:8445');
  expect(frame.hidden).toBe(true);
  ready(frame.contentWindow, url.origin);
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
