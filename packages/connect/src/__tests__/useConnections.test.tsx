/**
 * React integration tests for ConnectionsProvider / useConnections.
 * Uses jsdom + @testing-library/react so no browser needed.
 */
// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import type { SavedConnection, StorageAdapter } from '../core/types';
import {
  ConnectionsProvider,
  useConnections,
} from '../react/ConnectionsContext';
import { requestAuthorityScopeFromCredentialEvidence } from '../react/request-authority';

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

function makeStore(_defaultUrl = 'http://localhost:3141') {
  return new ConnectionStore({ storage: memoryAdapter() });
}

function wrapper(store: ConnectionStore) {
  return ({ children }: { children: React.ReactNode }) => (
    <ConnectionsProvider store={store} defaultUrl="http://localhost:3141">
      {children}
    </ConnectionsProvider>
  );
}

describe('useConnections', () => {
  it('captures live scope without reading a secret or its dispatch generation', () => {
    const store = makeStore();
    const a = store.add('A', 'https://a.test');
    const b = store.add('B', 'https://b.test');
    store.setCredential(a.id, 'a-secret');
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    const read = vi.spyOn(store, 'getCredential');
    const generation = vi.spyOn(store, 'credentialGeneration');
    const scope = result.current.captureRequestAuthority();
    if (!scope) throw new Error('missing active authority');
    expect(read).not.toHaveBeenCalled();
    expect(generation).not.toHaveBeenCalled();
    expect(scope).not.toHaveProperty('credential');
    expect(scope).not.toHaveProperty('generation');
    const issued = result.current.captureCredentialEvidence();
    expect(issued).toEqual({
      ...scope,
      generation: expect.any(Number),
      credential: 'a-secret',
    });
    expect(read).toHaveBeenCalledWith(a.id);
    expect(generation).toHaveBeenCalledWith(a.id);
    act(() => {
      store.setCredential(a.id, 'rotated');
      expect(result.current.isCredentialEvidenceCurrent(scope)).toBe(false);
      store.setActive(b.id);
      expect(result.current.captureRequestAuthority()?.connectionId).toBe(b.id);
    });
  });

  it('keeps profile leases independent of selection and fences rotation, rebind and removal', async () => {
    const store = makeStore();
    const a = store.add('A', 'https://a.test');
    const b = store.add('B', 'https://b.test');
    store.setCredential(a.id, 'a-secret');
    store.setCredential(b.id, 'b-secret');
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    const active = result.current.captureCredentialEvidence();
    const captured = result.current.captureCredentialEvidenceForConnection(
      b.id,
    );
    if (!captured || !active) throw new Error('missing evidence');
    expect(captured.credential).toBe('b-secret');
    await act(() => result.current.setActiveConnection(b.id));
    expect(result.current.isCredentialEvidenceCurrent(active)).toBe(false);
    expect(result.current.isConnectionCredentialEvidenceCurrent(captured)).toBe(
      true,
    );
    act(() => store.setCredential(a.id, 'a-new'));
    expect(result.current.isConnectionCredentialEvidenceCurrent(captured)).toBe(
      true,
    );
    act(() => store.setCredential(b.id, 'b-new'));
    expect(result.current.isConnectionCredentialEvidenceCurrent(captured)).toBe(
      false,
    );
    const rotated = result.current.captureCredentialEvidenceForConnection(b.id);
    if (!rotated) throw new Error('missing rotated evidence');
    act(() => store.update(b.id, { url: 'https://b-new.test' }));
    expect(result.current.isConnectionCredentialEvidenceCurrent(rotated)).toBe(
      false,
    );
    const rebound = result.current.captureCredentialEvidenceForConnection(b.id);
    if (!rebound) throw new Error('missing rebound evidence');
    act(() => store.remove(b.id));
    expect(result.current.isConnectionCredentialEvidenceCurrent(rebound)).toBe(
      false,
    );
    expect(
      result.current.captureCredentialEvidenceForConnection(b.id),
    ).toBeNull();
  });

  it('distinguishes same-origin profiles without selecting either one', () => {
    const store = makeStore();
    const a = store.add('A', 'https://same.test');
    store.setInjectedConnection({
      id: 'B',
      name: 'B',
      url: a.url,
      source: 'cli-base',
    });
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    act(() =>
      store.setInjectedConnection({
        id: 'B',
        name: 'B',
        url: a.url,
        source: 'cli-base',
      }),
    );
    const first = result.current.captureCredentialEvidenceForConnection(a.id);
    const second = result.current.captureCredentialEvidenceForConnection('B');
    if (!first || !second) throw new Error('missing profiles');
    expect(first.origin).toBe(second.origin);
    expect(
      requestAuthorityScopeFromCredentialEvidence(first).authorityKey,
    ).not.toBe(
      requestAuthorityScopeFromCredentialEvidence(second).authorityKey,
    );
    expect(result.current.isConnectionCredentialEvidenceCurrent(first)).toBe(
      true,
    );
    expect(result.current.isConnectionCredentialEvidenceCurrent(second)).toBe(
      true,
    );
  });
  it('keeps same-origin connections in distinct live authority snapshots', async () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    let connectionA = '';
    const connectionB = 'injected-same-origin-b';
    act(() => {
      connectionA = result.current.addConnection('A', 'https://same.test').id;
      store.setInjectedConnection({
        id: connectionB,
        name: 'B',
        url: 'https://same.test',
        source: 'cli-base',
      });
      result.current.setCredential(connectionA, 'private-a');
    });
    await act(async () => {
      await result.current.setActiveConnection(connectionA);
    });
    const evidenceA = result.current.captureCredentialEvidence();
    if (!evidenceA) throw new Error('missing A evidence');
    expect(result.current.isCredentialEvidenceCurrent(evidenceA)).toBe(true);
    expect(requestAuthorityScopeFromCredentialEvidence(evidenceA)).toEqual({
      apiBase: 'https://same.test',
      authorityKey: JSON.stringify([
        connectionA,
        evidenceA.activationEpoch,
        evidenceA.authorityGeneration,
        evidenceA.credentialState,
      ]),
    });
    expect(
      JSON.stringify(requestAuthorityScopeFromCredentialEvidence(evidenceA)),
    ).not.toContain('private-a');

    act(() => {
      result.current.removeCredential(connectionA);
    });
    expect(result.current.isCredentialEvidenceCurrent(evidenceA)).toBe(false);
    act(() => {
      result.current.setCredential(connectionA, 'private-a-recovered');
    });
    const recoveredEvidenceA = result.current.captureCredentialEvidence();
    expect(recoveredEvidenceA).toBeTruthy();
    expect(
      result.current.isCredentialEvidenceCurrent(recoveredEvidenceA!),
    ).toBe(true);
    expect(recoveredEvidenceA?.authorityGeneration).toBeGreaterThan(
      evidenceA.authorityGeneration,
    );

    await act(async () => {
      await result.current.setActiveConnection(connectionB);
    });
    expect(
      result.current.isCredentialEvidenceCurrent(recoveredEvidenceA!),
    ).toBe(false);
    const evidenceB = result.current.captureCredentialEvidence();
    expect(evidenceB?.activationEpoch).not.toBe(
      recoveredEvidenceA?.activationEpoch,
    );
    expect(new URL(evidenceB?.origin ?? '').origin).toBe(
      new URL(evidenceA.origin).origin,
    );
    expect(evidenceB?.connectionId).toBe(connectionB);
    expect(requestAuthorityScopeFromCredentialEvidence(evidenceB!)).not.toEqual(
      requestAuthorityScopeFromCredentialEvidence(recoveredEvidenceA!),
    );

    await act(async () => {
      await result.current.setActiveConnection(connectionA);
    });
    const returnedEvidenceA = result.current.captureCredentialEvidence();
    expect(returnedEvidenceA?.connectionId).toBe(connectionA);
    expect(returnedEvidenceA?.activationEpoch).not.toBe(
      recoveredEvidenceA?.activationEpoch,
    );
    expect(
      requestAuthorityScopeFromCredentialEvidence(returnedEvidenceA!),
    ).not.toEqual(
      requestAuthorityScopeFromCredentialEvidence(recoveredEvidenceA!),
    );
  });

  it('starts with empty connections when store is empty', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    expect(result.current.connections).toHaveLength(0);
    expect(result.current.activeConnection).toBeNull();
    expect(result.current.apiBase).toBe('http://localhost:3141');
  });

  it('addConnection() appears in connections and activates it', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });

    act(() => {
      result.current.addConnection('Home', 'http://192.168.1.10:3141');
    });

    expect(result.current.connections).toHaveLength(1);
    expect(result.current.activeConnection?.url).toBe(
      'http://192.168.1.10:3141',
    );
    expect(result.current.apiBase).toBe('http://192.168.1.10:3141');
  });

  it('removeConnection() removes from list', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });

    act(() => {
      result.current.addConnection('A', 'http://a:3141');
      result.current.addConnection('B', 'http://b:3141');
    });

    const idToRemove = result.current.connections[0].id;
    act(() => {
      result.current.removeConnection(idToRemove);
    });

    expect(result.current.connections).toHaveLength(1);
    expect(result.current.connections[0].name).toBe('B');
  });

  it('setActiveConnection() switches apiBase', async () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });

    let idB = '';
    act(() => {
      result.current.addConnection('A', 'http://a:3141');
      idB = result.current.addConnection('B', 'http://b:3141').id;
    });

    await act(async () => {
      await result.current.setActiveConnection(idB!);
    });

    expect(result.current.apiBase).toBe('http://b:3141');
    expect(result.current.isCustom).toBe(true);
  });

  it('awaits host credential preparation before publishing an active connection', async () => {
    const store = makeStore();
    let releasePreparation: (() => void) | undefined;
    const prepareActiveConnection = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releasePreparation = resolve;
        }),
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }) => (
        <ConnectionsProvider
          store={store}
          defaultUrl="http://localhost:3141"
          prepareActiveConnection={prepareActiveConnection}
        >
          {children}
        </ConnectionsProvider>
      ),
    });

    let idB = '';
    act(() => {
      result.current.addConnection('A', 'http://a:3141');
      idB = result.current.addConnection('B', 'http://b:3141').id;
    });

    const selection = result.current.setActiveConnection(idB!);
    expect(prepareActiveConnection).toHaveBeenCalledWith(
      idB,
      expect.objectContaining({ id: idB }),
      expect.any(Number),
      expect.any(Function),
    );
    expect(result.current.activeConnection?.id).not.toBe(idB);

    await act(async () => {
      releasePreparation?.();
      await selection;
    });
    expect(result.current.activeConnection?.id).toBe(idB);
  });

  it('does not let an older TURN update cancel a newer selection still preparing', async () => {
    const store = makeStore();
    let releaseB: (() => void) | undefined;
    const prepareActiveConnection = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseB = resolve;
        }),
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }) => (
        <ConnectionsProvider
          store={store}
          defaultUrl="http://localhost:3141"
          prepareActiveConnection={prepareActiveConnection}
        >
          {children}
        </ConnectionsProvider>
      ),
    });
    let idA = '';
    let idB = '';
    act(() => {
      idA = result.current.addConnection('A', 'http://a:3141').id;
      idB = result.current.addConnection('B', 'http://b:3141').id;
    });
    expect(result.current.activeConnection?.id).toBe(idA);
    const turnWriteSelection = result.current.captureSelectionIntent();
    let selectingB!: Promise<void>;
    act(() => {
      selectingB = result.current.setActiveConnection(idB);
    });
    expect(result.current.activeConnection?.id).toBe(idA);

    let reconnected = true;
    await act(async () => {
      reconnected = await result.current.reconnectActiveIfSelectionCurrent(
        idA,
        turnWriteSelection,
      );
    });
    expect(reconnected).toBe(false);
    expect(prepareActiveConnection).toHaveBeenCalledTimes(1);

    await act(async () => {
      releaseB?.();
      await selectingB;
    });
    expect(result.current.activeConnection?.id).toBe(idB);
  });

  it('does not allow setApiBase or resetToDefault to select a broker route', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    act(() => {
      result.current.addBrokerRoute({
        name: 'Broker Station',
        applicationOrigin: 'https://station.example.test',
        brokerRoute: {
          brokerOrigin: 'https://broker.example.test',
          scope: {
            stationId: 'station_00000001',
            enrollmentId: 'enroll_00000001',
            routingGeneration: 1,
            browserOrigin: window.location.origin,
          },
        },
      });
    });
    expect(result.current.activeConnection).toBeNull();
    expect(() =>
      act(() => result.current.setApiBase('https://station.example.test')),
    ).toThrow(/prepared/);

    act(() => result.current.resetToDefault());
    expect(result.current.activeConnection?.brokerRoute).toBeUndefined();
  });

  it('only publishes the latest asynchronously prepared connection', async () => {
    const store = makeStore();
    const pending = new Map<string, { epoch: number; resolve(): void }>();
    const retired: Array<{ id: string; epoch?: number }> = [];
    const prepareActiveConnection = vi.fn(
      (id: string, _connection: SavedConnection | undefined, epoch: number) =>
        new Promise<void>((resolve) => pending.set(id, { epoch, resolve })),
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }) => (
        <ConnectionsProvider
          store={store}
          defaultUrl="http://localhost:3141"
          prepareActiveConnection={prepareActiveConnection}
          retirePreparedConnection={(id, epoch) => retired.push({ id, epoch })}
        >
          {children}
        </ConnectionsProvider>
      ),
    });

    let firstId = '';
    let secondId = '';
    act(() => {
      firstId = result.current.addBrokerRoute({
        name: 'Broker A',
        applicationOrigin: 'https://station-a.example.test',
        brokerRoute: {
          brokerOrigin: 'https://broker.example.test',
          scope: {
            stationId: 'station_00000001',
            enrollmentId: 'enroll_00000001',
            routingGeneration: 1,
            browserOrigin: window.location.origin,
          },
        },
      }).id;
      secondId = result.current.addBrokerRoute({
        name: 'Broker B',
        applicationOrigin: 'https://station-b.example.test',
        brokerRoute: {
          brokerOrigin: 'https://broker.example.test',
          scope: {
            stationId: 'station_00000002',
            enrollmentId: 'enroll_00000002',
            routingGeneration: 1,
            browserOrigin: window.location.origin,
          },
        },
      }).id;
    });

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.setActiveConnection(firstId);
      second = result.current.setActiveConnection(secondId);
    });
    const firstPending = pending.get(firstId)!;
    const secondPending = pending.get(secondId)!;
    expect(firstPending.epoch).toBeLessThan(secondPending.epoch);

    await act(async () => {
      secondPending.resolve();
      await second;
    });
    await act(async () => {
      firstPending.resolve();
      await first;
    });

    expect(result.current.activeConnection?.id).toBe(secondId);
    expect(retired).toContainEqual({ id: firstId, epoch: firstPending.epoch });
  });

  it('lets a preparation owner preserve the active route after its subject changes', async () => {
    const store = makeStore();
    const pending = new Map<
      string,
      { epoch: number; current(): boolean; resolve(): void }
    >();
    const retired: Array<{ id: string; epoch?: number }> = [];
    const prepareActiveConnection = vi.fn(
      (
        id: string,
        _connection: SavedConnection | undefined,
        epoch: number,
        isSelectionCurrent: () => boolean,
      ) =>
        new Promise<void>((resolve) =>
          pending.set(id, { epoch, current: isSelectionCurrent, resolve }),
        ),
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }) => (
        <ConnectionsProvider
          store={store}
          defaultUrl="http://localhost:3141"
          prepareActiveConnection={prepareActiveConnection}
          retirePreparedConnection={(id, epoch) => retired.push({ id, epoch })}
        >
          {children}
        </ConnectionsProvider>
      ),
    });
    let directId = '';
    let routeId = '';
    act(() => {
      directId = result.current.addConnection(
        'Direct A',
        'https://station-a.example',
      ).id;
      routeId = result.current.addBrokerRoute({
        name: 'Broker B',
        applicationOrigin: 'https://station-b.example',
        brokerRoute: {
          brokerOrigin: 'https://broker.example.test',
          scope: {
            stationId: 'station_00000002',
            enrollmentId: 'enroll_00000002',
            routingGeneration: 1,
            browserOrigin: window.location.origin,
          },
        },
      }).id;
    });
    expect(result.current.activeConnection?.id).toBe(directId);

    let selection!: Promise<void>;
    act(() => {
      selection = result.current.setActiveConnection(routeId);
    });
    const prep = pending.get(routeId)!;
    expect(prep.current()).toBe(true);

    act(() =>
      result.current.updateConnection(directId, { name: 'Direct A renamed' }),
    );
    expect(prep.current()).toBe(false);
    await act(async () => {
      prep.resolve();
      await selection;
    });

    expect(result.current.activeConnection?.id).toBe(directId);
    expect(retired).toContainEqual({ id: routeId, epoch: prep.epoch });
  });

  it('setApiBase() upserts by URL', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });

    act(() => {
      result.current.setApiBase('http://new-server:3141');
    });

    expect(result.current.connections).toHaveLength(1);
    expect(result.current.apiBase).toBe('http://new-server:3141');

    // Calling again with the same URL should not create a duplicate
    act(() => {
      result.current.setApiBase('http://new-server:3141');
    });
    expect(result.current.connections).toHaveLength(1);
  });

  it('resetToDefault() switches back to defaultUrl', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });

    act(() => {
      result.current.addConnection('Custom', 'http://custom:3141');
    });
    act(() => {
      result.current.resetToDefault();
    });

    expect(result.current.apiBase).toBe('http://localhost:3141');
    expect(result.current.isCustom).toBe(false);
  });

  it('updateConnection() reflects new name in connections list', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });

    act(() => {
      result.current.addConnection('Old Name', 'http://a:3141');
    });

    const id = result.current.connections[0].id;
    act(() => {
      result.current.updateConnection(id, { name: 'New Name' });
    });

    expect(result.current.connections[0].name).toBe('New Name');
  });
});

describe('useConnections — isCustom', () => {
  it('isCustom is false when using default URL', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    act(() => {
      result.current.addConnection('Default', 'http://localhost:3141');
    });
    expect(result.current.isCustom).toBe(false);
  });

  it('isCustom is true when using a different URL', () => {
    const store = makeStore();
    const { result } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    act(() => {
      result.current.addConnection('Remote', 'http://192.168.1.5:3141');
    });
    expect(result.current.isCustom).toBe(true);
  });
});

describe('ConnectionsProvider — makeDefaultStore self-heal (#198)', () => {
  it('moves legacy local credentials into session storage and removes the local copy', async () => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: 'default-1',
          name: 'Default',
          url: 'https://station.example.test',
        },
      ]),
    );
    localStorage.setItem(
      'station-connect-connections-credentials',
      JSON.stringify({ 'connection:default-1': 'legacy-secret' }),
    );

    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider defaultUrl="https://station.example.test">
          {children}
        </ConnectionsProvider>
      ),
    });

    expect(
      localStorage.getItem('station-connect-connections-credentials'),
    ).toBeNull();
    expect(
      sessionStorage.getItem('station-connect-connections-credentials'),
    ).toContain('legacy-secret');
    expect(
      result.current.getConnectionCredential(result.current.connections[0].id),
    ).toBe('legacy-secret');
  });

  it('corrects a stale persisted "Default" connection URL to the new defaultUrl on next load', async () => {
    // Simulate a prior session persisted at an old origin (e.g. localhost),
    // then loading the app from a different origin (e.g. after moving to a
    // LAN/tailnet host) with no explicit override configured.
    localStorage.clear();
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        { id: 'default-1', name: 'Default', url: 'http://localhost:3141' },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', 'default-1');

    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider defaultUrl="http://192.168.1.42:3010">
          {children}
        </ConnectionsProvider>
      ),
    });

    expect(result.current.apiBase).toBe('http://192.168.1.42:3010');
    expect(result.current.isCustom).toBe(false);
    expect(result.current.connections).toHaveLength(1);
    expect(result.current.connections[0].name).toBe('Default');
    expect(result.current.connections[0].url).toBe('http://192.168.1.42:3010');
  });

  it('leaves a genuinely custom (non-Default) persisted connection untouched when defaultUrl changes', async () => {
    localStorage.clear();
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        { id: 'default-1', name: 'Default', url: 'http://localhost:3141' },
        { id: 'custom-1', name: 'My server', url: 'http://custom-host:9999' },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', 'custom-1');

    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider defaultUrl="http://192.168.1.42:3010">
          {children}
        </ConnectionsProvider>
      ),
    });

    // The active custom connection still wins (override behavior)...
    expect(result.current.apiBase).toBe('http://custom-host:9999');
    expect(result.current.isCustom).toBe(true);
    // ...but the stale "Default" entry was still healed to the new origin
    // so resetToDefault() lands on the current same-origin value, not a
    // stale localhost URL.
    const healedDefault = result.current.connections.find(
      (c) => c.name === 'Default',
    );
    expect(healedDefault?.url).toBe('http://192.168.1.42:3010');
  });
});

describe('ConnectionsProvider — seedDefault matrix (D4)', () => {
  it('seeds an origin Default connection by default (seedDefault omitted)', async () => {
    localStorage.clear();
    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider defaultUrl="http://localhost:3141">
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(result.current.connections).toHaveLength(1);
    expect(result.current.connections[0].name).toBe('Default');
    expect(result.current.apiBase).toBe('http://localhost:3141');
  });

  it('does not seed a Default over a stored list it cannot parse', async () => {
    localStorage.clear();
    const unparseable = '{"formatVersion":9,"rows":[{"name":"Office"}]}';
    localStorage.setItem('station-connect-connections', unparseable);
    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider defaultUrl="http://localhost:3141">
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(result.current.connections).toHaveLength(0);
    // The same-origin Station stays reachable without a saved profile.
    expect(result.current.apiBase).toBe('http://localhost:3141');
    expect(localStorage.getItem('station-connect-connections')).toBe(
      unparseable,
    );
  });

  it('keeps the readable saved connections, and the row it cannot read, at load', async () => {
    localStorage.clear();
    const unreadable = {
      id: 'broker-1',
      name: 'Relay',
      url: 'https://app.example.com',
      brokerRoute: {
        brokerOrigin: 'https://broker.example.com',
        scope: {
          stationId: 'station-12345',
          enrollmentId: 'enroll-12345',
          routingGeneration: 1,
          browserOrigin: 'https://ui.example.com',
          extra: 1,
        },
      },
    };
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        { id: 'office-1', name: 'Office', url: 'https://office.example.com' },
        unreadable,
        { id: 'default-1', name: 'Default', url: 'http://localhost:3141' },
      ]),
    );
    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider defaultUrl="http://192.168.1.42:3010">
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(result.current.connections.map((item) => item.name)).toEqual([
      'Office',
      'Default',
    ]);
    // Load-time healing wrote the list; the unreadable row survived it.
    const persisted = JSON.parse(
      localStorage.getItem('station-connect-connections') ?? '[]',
    );
    expect(persisted).toHaveLength(3);
    expect(persisted[1]).toEqual(unreadable);
    expect(persisted[2].url).toBe('http://192.168.1.42:3010');
  });

  it('skips origin default seeding when seedDefault is false', async () => {
    localStorage.clear();
    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider
          defaultUrl="http://127.0.0.1:3142"
          seedDefault={false}
        >
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(result.current.connections).toHaveLength(0);
    expect(result.current.activeConnection).toBeNull();
    // apiBase falls back to defaultUrl when nothing is active.
    expect(result.current.apiBase).toBe('http://127.0.0.1:3142');
  });

  it('still runs legacy single-URL migration when seedDefault is false', async () => {
    localStorage.clear();
    localStorage.setItem('project-station-api-base', 'http://legacy-host:3141');
    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider
          defaultUrl="http://127.0.0.1:3142"
          seedDefault={false}
        >
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(result.current.connections).toHaveLength(1);
    expect(result.current.connections[0].url).toBe('http://legacy-host:3141');
  });
});

describe('ConnectionsProvider — injected connection (R1)', () => {
  it('exposes a host-injected connection and resolves it as active without a saved connection', async () => {
    localStorage.clear();
    vi.resetModules();
    const { ConnectionsProvider, useConnections } = await import(
      '../react/ConnectionsContext'
    );
    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider
          defaultUrl="http://127.0.0.1:3142"
          seedDefault={false}
          injectedConnection={{
            id: 'managed-loopback',
            name: 'Station on this device',
            url: 'http://127.0.0.1:3142',
            source: 'managed-loopback',
          }}
        >
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(result.current.connections).toHaveLength(1);
    expect(result.current.activeConnection?.id).toBe('managed-loopback');
    expect(result.current.apiBase).toBe('http://127.0.0.1:3142');
    // Never persisted to storage.
    expect(localStorage.getItem('station-connect-connections')).toBeNull();
  });

  it('keeps an explicit saved selection ahead of a CLI connection override', async () => {
    const storage = memoryAdapter();
    const store = new ConnectionStore({ storage });
    const saved = store.add(
      'Explicit Station',
      'https://explicit.example.test',
    );
    store.setActive(saved.id);

    const { result } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider
          store={store}
          seedDefault={false}
          injectedConnection={{
            id: 'cli-base',
            name: 'CLI Station',
            url: 'https://cli.example.test:8442',
            source: 'cli-base',
          }}
        >
          {children}
        </ConnectionsProvider>
      ),
    });

    expect(result.current.activeConnection?.id).toBe(saved.id);
    expect(result.current.apiBase).toBe('https://explicit.example.test');
    expect(result.current.connections.map(({ id }) => id)).toEqual([
      'cli-base',
      saved.id,
    ]);
  });
});

describe('ConnectionsProvider — nativeShell signal (station#1286)', () => {
  it('exposes an explicit nativeShell prop through the context, defaulting to false', () => {
    const store = makeStore();
    const { result: withoutProp } = renderHook(() => useConnections(), {
      wrapper: wrapper(store),
    });
    expect(withoutProp.current.nativeShell).toBe(false);

    const { result: withProp } = renderHook(() => useConnections(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider
          store={store}
          defaultUrl="http://localhost:3141"
          nativeShell
        >
          {children}
        </ConnectionsProvider>
      ),
    });
    expect(withProp.current.nativeShell).toBe(true);
  });

  it('falls back to the inline Tauri-runtime-marker detector when the prop is omitted', () => {
    const store = makeStore();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      const { result } = renderHook(() => useConnections(), {
        wrapper: wrapper(store),
      });
      expect(result.current.nativeShell).toBe(true);
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });
});
