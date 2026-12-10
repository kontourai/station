// @vitest-environment jsdom
/**
 * #6116: `onActiveConnectionSelected` tells a host a person's switch from the
 * connection settling by itself, synchronously, before the selecting caller
 * resumes, so a caller that switches and then navigates lands after
 * whatever the host restores for the switch.
 */
import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import type { StorageAdapter } from '../core/types';
import {
  ConnectionsProvider,
  useConnections,
} from '../react/ConnectionsContext';

function memoryAdapter(): StorageAdapter {
  const s: Record<string, string> = {};
  return {
    get: (k) => s[k] ?? null,
    set: (k, v) => {
      s[k] = v;
    },
    remove: (k) => {
      delete s[k];
    },
  };
}

function mount() {
  const store = new ConnectionStore({ storage: memoryAdapter() });
  const a = store.add('A', 'https://a.example.test');
  const b = store.add('B', 'https://b.example.test');
  store.setActive(a.id);
  const log: string[] = [];
  const captured: { value?: ReturnType<typeof useConnections> } = {};
  function Probe() {
    captured.value = useConnections();
    return null;
  }
  render(
    <ConnectionsProvider
      store={store}
      defaultUrl="https://a.example.test"
      onActiveConnectionSelected={({ previousId, id }) =>
        log.push(`selected ${previousId}->${id}`)
      }
    >
      <Probe />
    </ConnectionsProvider>,
  );
  return { store, a, b, log, context: () => captured.value! };
}

describe('onActiveConnectionSelected', () => {
  it('reports a selection as it commits, before the selecting caller resumes', async () => {
    const { a, b, log, context } = mount();
    await act(async () => {
      await context().setActiveConnection(b.id);
      log.push('caller resumed');
    });
    expect(log).toEqual([`selected ${a.id}->${b.id}`, 'caller resumed']);
  });

  it('is silent for a selection of the connection already active', async () => {
    const { a, log, context } = mount();
    await act(async () => {
      await context().setActiveConnection(a.id);
    });
    expect(log).toEqual([]);
  });

  it('reports setApiBase and resetToDefault, which select too', () => {
    const { a, b, log, context } = mount();
    act(() => context().setApiBase('https://b.example.test'));
    act(() => context().resetToDefault());
    expect(log).toEqual([
      `selected ${a.id}->${b.id}`,
      `selected ${b.id}->${a.id}`,
    ]);
  });

  it('is silent when the store settles on another connection by itself', () => {
    const { store, a, b, log, context } = mount();
    act(() => context().removeConnection(a.id));
    expect(store.getActive()?.id).toBe(b.id);
    act(() =>
      store.setInjectedConnection({
        id: 'managed-loopback',
        name: 'Station on this device',
        url: 'http://127.0.0.1:4555',
        source: 'managed-loopback',
        status: 'running',
      }),
    );
    expect(log).toEqual([]);
  });
});
