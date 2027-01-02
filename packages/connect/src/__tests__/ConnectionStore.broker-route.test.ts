import { describe, expect, it } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import type { StorageAdapter } from '../core/types';

function memoryAdapter(): StorageAdapter {
  const values: Record<string, string> = {};
  return {
    get: (key) => values[key] ?? null,
    set: (key, value) => {
      values[key] = value;
    },
    remove: (key) => {
      delete values[key];
    },
  };
}

const route = {
  brokerOrigin: 'https://broker.example.test',
  scope: {
    stationId: 'station_00000001',
    enrollmentId: 'enroll_00000001',
    routingGeneration: 3,
    browserOrigin: 'https://client.example.test',
  },
};

describe('ConnectionStore broker-only routes', () => {
  const native = {
    id: 'station-profile:relay',
    name: 'Relay',
    url: 'https://station.example.test',
    nativeBrokerRoute: {
      routeVersion: 1,
      profileName: 'Relay',
      profileRevision: 7,
      brokerOrigin: route.brokerOrigin,
      stationId: route.scope.stationId,
      enrollmentId: route.scope.enrollmentId,
    },
  };

  it.each(['alone', 'with a stopped local Station', 'after removal'])(
    'leaves a saved native route available but inactive %s',
    (scenario) => {
      const storage = memoryAdapter();
      storage.set('stations', JSON.stringify([native]));
      const store = new ConnectionStore({ storage, storageKey: 'stations' });
      if (scenario === 'with a stopped local Station') {
        store.setInjectedConnection({
          id: 'managed-loopback',
          name: 'Station on this device',
          source: 'managed-loopback',
          status: 'stopped',
        });
      } else if (scenario === 'after removal') {
        const direct = store.add('Direct', 'https://direct.example.test');
        expect(store.getActive()?.id).toBe(direct.id);
        store.remove(direct.id);
        expect(storage.get('stations-active')).toBeNull();
      }
      expect(store.getAll()).toContainEqual(expect.objectContaining(native));
      expect(store.getActive()).toBeNull();
    },
  );

  it('adds a direct Station separately when a native route shares its address', () => {
    const storage = memoryAdapter();
    storage.set('stations', JSON.stringify([native]));
    const store = new ConnectionStore({ storage, storageKey: 'stations' });
    const direct = store.add('Direct', native.url);
    expect(direct.nativeBrokerRoute).toBeUndefined();
    expect(store.getActive()?.id).toBe(direct.id);
    expect(store.getAll()).toHaveLength(2);
  });

  it('persists secret-free route metadata without creating a direct endpoint or selecting it', () => {
    const storage = memoryAdapter();
    const store = new ConnectionStore({ storage });
    const direct = store.add('Direct', 'https://station.example.test');
    const broker = store.addBrokerRoute({
      name: 'Station over broker',
      applicationOrigin: 'https://station.example.test',
      brokerRoute: route,
    });

    expect(store.getActive()?.id).toBe(direct.id);
    expect(broker.brokerRoute).toEqual(route);
    expect(broker.url).toBe('https://station.example.test');
    expect(broker.endpoints).toEqual([]);
    expect(broker.accessMethods).toEqual([]);
    expect(broker.credentialState).toBe('required');
    expect(JSON.stringify(broker)).not.toMatch(/secret|credential-value/i);
    expect(store.setActive(broker.id)).toBe(false);
    expect(store.getActive()?.id).toBe(direct.id);

    const reloaded = new ConnectionStore({ storage });
    expect(
      reloaded.getAll().find((item) => item.id === broker.id)?.brokerRoute,
    ).toEqual(route);
    expect(reloaded.getActive()?.brokerRoute).toBeUndefined();
  });

  it('refuses to reuse one invitation scope for another Station application origin', () => {
    const store = new ConnectionStore({ storage: memoryAdapter() });
    store.addBrokerRoute({
      name: 'Station A',
      applicationOrigin: 'https://station-a.example.test',
      brokerRoute: route,
    });
    expect(() =>
      store.addBrokerRoute({
        name: 'Station B',
        applicationOrigin: 'https://station-b.example.test',
        brokerRoute: route,
      }),
    ).toThrow(/different Station application origin/);
  });

  it('persists broker reachability without creating a direct endpoint or inferring Device auth', () => {
    const storage = memoryAdapter();
    const store = new ConnectionStore({ storage });
    const connection = store.addBrokerRoute({
      name: 'Station over broker',
      applicationOrigin: 'https://station.example.test',
      brokerRoute: route,
    });

    store.recordBrokerRouteSuccess(connection.id, 1234, 'boot-broker');

    const reloaded = new ConnectionStore({ storage });
    const saved = reloaded.getAll()[0]!;
    expect(saved.endpoints).toEqual([]);
    expect(saved.accessMethods).toEqual([]);
    expect(saved.lastConnected).toBe(1234);
    expect(saved.lastSuccessAt).toBe(1234);
    expect(saved.lastBootId).toBe('boot-broker');
    expect(saved.credentialState).toBe('required');
  });
});
