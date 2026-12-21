/**
 * @vitest-environment jsdom
 *
 * #6019: the plugin registry learns that the active Station is a
 * host-enrolled one on this computer through the shell's real bootstrap. The
 * real `useApiBase` derives `pinnedConnection` from the active connection's
 * credential reference; only the connection store and the registry
 * singleton are stand-ins.
 */

import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PluginRegistryGate } from '../components/registry/PluginRegistryGate';

const mocks = vi.hoisted(() => ({
  apiBase: 'https://127.0.0.1:43125',
  activeConnection: {
    id: 'this-computer',
    credentialState: 'saved',
    credentialRef: { kind: 'station-bearer', id: 'host-enrolled:abc' },
  } as {
    id: string;
    credentialState: string;
    credentialRef?: { kind: string; id: string };
    ownerId?: string;
  },
  setApiBase: vi.fn(),
  reload: vi.fn(async () => 'ready'),
  // useSyncExternalStore needs the same snapshot object between changes.
  status: { state: 'ready', failedPluginNames: [] as readonly string[] },
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    apiBase: mocks.apiBase,
    activeConnection: mocks.activeConnection,
    setApiBase: vi.fn(),
    resetToDefault: vi.fn(),
    isCustom: false,
    credentialProvider: undefined,
    markCredentialRequired: vi.fn(),
  }),
  useConnectionStatus: () => ({ status: 'connected' }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock('../core/PluginRegistry', () => ({
  pluginRegistry: {
    getLoadStatus: () => mocks.status,
    reload: mocks.reload,
    retryUnavailableInventory: vi.fn(),
    setApiBase: mocks.setApiBase,
    subscribe: () => () => undefined,
  },
}));

function lastOptions() {
  const calls = mocks.setApiBase.mock.calls;
  return calls[calls.length - 1];
}

describe('PluginRegistryGate pinned bootstrap', () => {
  beforeEach(() => {
    mocks.setApiBase.mockReset();
    mocks.reload.mockClear();
  });
  afterEach(() => cleanup());

  test('a host-enrolled active Station reaches the registry as pinned local', async () => {
    mocks.apiBase = 'https://127.0.0.1:43125';
    mocks.activeConnection = {
      id: 'this-computer',
      credentialState: 'saved',
      credentialRef: { kind: 'station-bearer', id: 'host-enrolled:abc' },
    };
    render(
      <PluginRegistryGate>
        <main>shell</main>
      </PluginRegistryGate>,
    );
    await waitFor(() => expect(mocks.setApiBase).toHaveBeenCalled());
    expect(lastOptions()).toEqual([
      'https://127.0.0.1:43125',
      'this-computer:https://127.0.0.1:43125:saved',
      { allowRemoteBundles: false, remoteProfile: true, pinnedLocal: true },
    ]);
  });

  test.each([
    ['paired:abc', 'https://127.0.0.1:43125'],
    ['local-grant:abc', 'http://127.0.0.1:3141'],
  ])(
    'a %s credential never reaches the registry as pinned',
    async (id, apiBase) => {
      mocks.apiBase = apiBase;
      mocks.activeConnection = {
        id: 'other',
        credentialState: 'saved',
        credentialRef: { kind: 'station-bearer', id },
      };
      render(
        <PluginRegistryGate>
          <main>shell</main>
        </PluginRegistryGate>,
      );
      await waitFor(() => expect(mocks.setApiBase).toHaveBeenCalled());
      expect(lastOptions()?.[2]).toMatchObject({ pinnedLocal: false });
    },
  );

  test('switching from a pinned to an ordinary Station on the same port clears the flag', async () => {
    mocks.apiBase = 'https://127.0.0.1:43125';
    mocks.activeConnection = {
      id: 'this-computer',
      credentialState: 'saved',
      credentialRef: { kind: 'station-bearer', id: 'host-enrolled:abc' },
    };
    const view = render(
      <PluginRegistryGate>
        <main>shell</main>
      </PluginRegistryGate>,
    );
    await waitFor(() =>
      expect(lastOptions()?.[2]).toMatchObject({ pinnedLocal: true }),
    );
    mocks.activeConnection = {
      id: 'remote',
      credentialState: 'saved',
      credentialRef: { kind: 'station-bearer', id: 'paired:xyz' },
    };
    view.rerender(
      <PluginRegistryGate>
        <main>shell</main>
      </PluginRegistryGate>,
    );
    await waitFor(() =>
      expect(lastOptions()?.[2]).toMatchObject({ pinnedLocal: false }),
    );
    // A different connection key, so the registry starts a new generation.
    expect(lastOptions()?.[1]).toBe('remote:https://127.0.0.1:43125:saved');
  });
});
