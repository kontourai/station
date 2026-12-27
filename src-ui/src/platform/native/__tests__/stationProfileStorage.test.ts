import type { SavedConnection } from '@kontourai/station-connect';
import {
  ConnectionStore,
  type StorageAdapter,
} from '@kontourai/station-connect';
import type {
  StationProfile,
  StationProfileStore,
} from '@kontourai/station-contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  NativeStationProfileStorage,
  savedConnectionFromStationProfile,
} from '../stationProfileStorage';

const hostRef = (id: string) => ({
  kind: 'station-bearer' as const,
  id,
});
const CLIENT_INSTANCE_ID = '11111111-1111-4111-8111-111111111111';

function memoryStorage(initial: Record<string, string> = {}): StorageAdapter {
  const values = new Map(Object.entries(initial));
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key),
  };
}

function legacyConnectionSelectionStorage(input: {
  name: string;
  url: string;
  environmentId?: string;
}): StorageAdapter {
  const storage = memoryStorage();
  const legacyStore = new ConnectionStore({ storage, locks: null });
  const connection = legacyStore.add(input.name, input.url);
  if (input.environmentId) {
    legacyStore.reconcileHandshake(connection.id, {
      environmentId: input.environmentId,
      authentication: { scheme: 'bearer', protocolVersion: 1 },
    });
  }
  legacyStore.setActive(connection.id);
  return storage;
}

const PROFILE_STORE = {
  schemaVersion: 1,
  revision: 0,
  defaultProfile: 'kontour',
  projectProfiles: {},
  profiles: [
    {
      schemaVersion: 1,
      name: 'kontour',
      endpoint: 'http://127.0.0.1:3141',
      credentialRef: { kind: 'station-bearer', id: 'kontour-token' },
      environmentId: 'environment-kontour',
      setupSource: 'local',
      configurationState: 'configured',
      createdAt: 1,
      updatedAt: 2,
    },
    {
      schemaVersion: 1,
      name: 'station.kontourai.io',
      endpoint: 'https://station.kontourai.io',
      credentialRef: { kind: 'station-bearer', id: 'hosted-token' },
      setupSource: 'hosted',
      configurationState: 'requires-auth',
      createdAt: 1,
      updatedAt: 2,
    },
  ],
} as const;

function storageWithProfileStore(
  profileStore: unknown = PROFILE_STORE,
  clientSelectionStorage: StorageAdapter = memoryStorage(),
  routeRefresh?: () => unknown,
) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const bridge = {
    async invoke<T>(
      command: string,
      args?: Record<string, unknown>,
    ): Promise<T> {
      calls.push([command, args]);
      if (command === 'station_profile_refresh_routes' && routeRefresh)
        return (await routeRefresh()) as T;
      return (
        command === 'station_profile_store_read'
          ? JSON.stringify(profileStore)
          : command === 'station_profile_authorize_active'
            ? {
                bindingId: '11111111-1111-4111-8111-111111111111',
                exactOrigin: (
                  profileStore as StationProfileStore
                ).profiles.find((profile) => profile.name === args?.profileName)
                  ?.endpoint,
              }
            : undefined
      ) as T;
    },
  };
  return {
    calls,
    storage: new NativeStationProfileStorage(
      bridge,
      clientSelectionStorage,
      true,
    ),
  };
}

function storageWithKeyring(
  options: {
    initialStore?: StationProfileStore;
    clientSelectionStorage?: StorageAdapter;
    failProfileWrite?: boolean;
    failProfileWriteOnce?: boolean;
    /** Authorize only what the host would: a configured Station with a credential. */
    hostRules?: boolean;
    failOldReferenceDelete?: boolean;
    conflictOnceBeforeWrite?: (
      store: StationProfileStore,
    ) => StationProfileStore;
    conflictOnceBeforeConfiguredWrite?: (
      store: StationProfileStore,
    ) => StationProfileStore;
  } = {},
) {
  let store = structuredClone(
    options.initialStore ?? PROFILE_STORE,
  ) as unknown as StationProfileStore;
  let injectedConflict = false;
  let injectedConfiguredConflict = false;
  let failedWriteOnce = false;
  const credentials = new Map<string, string>([
    ['station-bearer:kontour-token', 'old-token'],
  ]);
  const calls: string[] = [];
  // The host's active binding, as station_profile_authorize_active sets it.
  let activeProfileName: string | undefined;
  // Credentials the host has observed: it records those of configured
  // profiles when it reads the store (observe_configured_profile_bindings).
  const observed = new Set<string>();
  const observe = () => {
    for (const profile of store.profiles)
      if (profile.configurationState === 'configured' && profile.credentialRef)
        observed.add(
          `${profile.credentialRef.kind}:${profile.credentialRef.id}`,
        );
  };
  const bridge = {
    async invoke<T>(
      command: string,
      args?: Record<string, unknown>,
    ): Promise<T> {
      calls.push(command);
      if (command === 'station_profile_store_read') {
        observe();
        return store as T;
      }
      if (command === 'station_profile_authorize_active') {
        const target = store.profiles.find(
          (profile) => profile.name === args?.profileName,
        );
        if (
          options.hostRules &&
          (target?.configurationState !== 'configured' || !target.credentialRef)
        )
          throw new Error('not a configured host-observed credential');
        activeProfileName = args?.profileName as string;
        return {
          bindingId: '11111111-1111-4111-8111-111111111111',
          exactOrigin: store.profiles.find(
            (profile) => profile.name === args?.profileName,
          )?.endpoint,
        } as T;
      }
      if (command === 'credential_vault_commit_pairing') {
        const handle = args?.handle as string;
        const referenceId =
          handle === 'handle-rotated'
            ? 'rotated-token-ref'
            : `host-ref-${handle.replace(/^handle-/, '')}`;
        const active = store.profiles.find(
          (profile) => profile.credentialRef?.id === referenceId,
        );
        const reference = active?.credentialRef;
        if (!reference) throw new Error('active Station has no credential');
        credentials.set(
          `${reference.kind}:${reference.id}`,
          `host-owned:${handle}`,
        );
        return undefined as T;
      }
      if (command === 'credential_vault_delete') {
        // Like the host: resolves the active Station through the store, so
        // the profile must still be there, and clears the active binding.
        const active = store.profiles.find(
          (profile) => profile.name === activeProfileName,
        );
        if (!active?.credentialRef)
          throw new Error('Station has no host-authorized active Station');
        credentials.delete(
          `${active.credentialRef.kind}:${active.credentialRef.id}`,
        );
        activeProfileName = undefined;
        return undefined as T;
      }
      if (command === 'credential_vault_delete_unreferenced') {
        const reference = args?.reference as { kind: string; id: string };
        // Like the host: never deletes a credential a profile still owns.
        if (
          store.profiles.some(
            (profile) =>
              profile.credentialRef?.kind === reference.kind &&
              profile.credentialRef?.id === reference.id,
          )
        )
          throw new Error(
            'refusing to delete a credential still owned by a saved Station',
          );
        if (
          options.failOldReferenceDelete &&
          reference.id === 'kontour-token'
        ) {
          throw new Error('keyring delete denied');
        }
        credentials.delete(`${reference.kind}:${reference.id}`);
        return undefined as T;
      }
      if (command === 'station_profile_store_write') {
        if (options.failProfileWrite) throw new Error('disk full');
        if (options.failProfileWriteOnce && !failedWriteOnce) {
          failedWriteOnce = true;
          throw new Error('disk full');
        }
        if (!injectedConflict && options.conflictOnceBeforeWrite) {
          injectedConflict = true;
          store = options.conflictOnceBeforeWrite(store);
          throw new Error('saved Station revision conflict');
        }
        if (args?.expectedRevision !== store.revision) {
          throw new Error('saved Station revision conflict');
        }
        const next = JSON.parse(args?.contents as string);
        // Like the host (renderer_store_references_are_authorized): a write
        // may not keep a credential reference it never observed.
        if (
          options.hostRules &&
          next.profiles.some(
            (profile: StationProfile) =>
              profile.credentialRef &&
              !observed.has(
                `${profile.credentialRef.kind}:${profile.credentialRef.id}`,
              ),
          )
        )
          throw new Error(
            'Station renderer writes cannot add an unobserved credential reference',
          );
        if (
          !injectedConfiguredConflict &&
          options.conflictOnceBeforeConfiguredWrite &&
          next.profiles.some(
            (profile: StationProfile) =>
              profile.configurationState === 'configured',
          ) &&
          store.profiles.some(
            (profile) => profile.configurationState === 'requires-auth',
          )
        ) {
          injectedConfiguredConflict = true;
          store = options.conflictOnceBeforeConfiguredWrite(store);
          throw new Error('saved Station revision conflict');
        }
        if (next.revision !== store.revision + 1) {
          throw new Error('invalid next revision');
        }
        store = next;
        // Like the host: a write that removes the active profile clears the
        // active binding.
        if (
          !store.profiles.some((profile) => profile.name === activeProfileName)
        )
          activeProfileName = undefined;
        return undefined as T;
      }
      return undefined as T;
    },
  };
  return {
    calls,
    credentials,
    activeProfile: () => activeProfileName,
    currentStore: () => store,
    replaceStore: (next: StationProfileStore) => {
      store = next;
    },
    storage: new NativeStationProfileStorage(
      bridge,
      options.clientSelectionStorage ?? memoryStorage(),
      true,
    ),
  };
}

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

describe('NativeStationProfileStorage', () => {
  describe('pendingLocalSelfProvisionProfileName (station#1715)', () => {
    it('returns undefined for a default Station with no localService, even with a working credential', async () => {
      // PROFILE_STORE's "kontour" carries a credentialRef AND
      // configurationState "configured" but no `localService` at all — not
      // a local-service install, so there is nothing for
      // `station_local_self_provision` to do regardless of credential state.
      const { storage } = storageWithProfileStore();
      await storage.hydrate();

      expect(storage.pendingLocalSelfProvisionProfileName()).toBeUndefined();
    });

    /**
     * archive#1818 — THE regression this test
     * exists to catch. Before this fix, a profile carrying BOTH
     * `credentialRef` AND `configurationState: 'configured'` short-circuited
     * here to `undefined`, on the theory those two RECORDED fields mean
     * "already durably provisioned". That is exactly the shape a Station is
     * left in after a nightly bundle swap re-signs the app and the macOS
     * keychain ACL bound to the previous signature refuses every read of
     * the credential — the fields never change, so the old short-circuit
     * silently prevented `station_local_self_provision` (and therefore
     * `read_credential_for_eligibility`'s keychain read-back,
     * `src-desktop/src/lib.rs`) from EVER running again for a stranded
     * profile. This process cannot read the OS keychain itself to tell a
     * merely-recorded credential from a genuinely usable one, so it must
     * not pre-empt that decision — it now returns the name unconditionally
     * whenever the Station is a local-service install, and leaves
     * usability entirely to the Rust command.
     */
    it('returns the default Station name even when credentialRef and configured are already set (station#1818)', async () => {
      const strandedLikeHealthy = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      strandedLikeHealthy.profiles[0] = {
        ...strandedLikeHealthy.profiles[0],
        // Exactly the shape a stranded post-bundle-swap Station is left in:
        // both fields present and "healthy"-looking, credential unreadable.
        credentialRef: { kind: 'station-bearer', id: 'kontour-token' },
        configurationState: 'configured',
        localService: {
          instanceId: 'inst',
          baseDir: '/home/station',
          serverPort: 3141,
          uiPort: 3000,
        },
      };
      const { storage } = storageWithProfileStore(strandedLikeHealthy);
      await storage.hydrate();

      expect(storage.pendingLocalSelfProvisionProfileName()).toBe('kontour');
    });

    // archive#1715 LIVE-BOOT REGRESSION (the bug this test would have
    // caught): `station setup local`
    // (packages/cli/src/commands/setup-command.ts) writes a fresh local
    // profile with configurationState "configured" and NO credentialRef at
    // all — the CLI itself never needed one. The original implementation
    // treated "configured" alone as "already done" and returned undefined
    // here, so the boot-time effect never fired on any real installation.
    // Every earlier version of this fixture used configurationState
    // "unconfigured" for the positive case, a shape `station setup local`
    // never actually produces — which is exactly how 69 green
    // OnboardingGate tests (and this file) missed a real-machine no-op.
    it('returns the default Station name for a real fresh local install (configured, no credentialRef)', async () => {
      const pending = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      pending.profiles[0] = {
        ...pending.profiles[0],
        credentialRef: undefined,
        environmentId: undefined,
        // The REAL state a fresh `station setup local` install is in.
        configurationState: 'configured',
        localService: {
          instanceId: 'inst',
          baseDir: '/home/station',
          serverPort: 3141,
          uiPort: 3000,
        },
      };
      const { storage } = storageWithProfileStore(pending);
      await storage.hydrate();

      expect(storage.pendingLocalSelfProvisionProfileName()).toBe('kontour');
    });

    it('returns the default Station name for an interrupted attempt stranded at requires-auth', async () => {
      const stranded = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      stranded.profiles[0] = {
        ...stranded.profiles[0],
        // A credentialRef exists (a previous attempt got partway through)
        // but the profile never reached "configured" — never trusted on
        // its own, so this must still be eligible for a retry rather than
        // silently stuck forever.
        configurationState: 'requires-auth',
        localService: {
          instanceId: 'inst',
          baseDir: '/home/station',
          serverPort: 3141,
          uiPort: 3000,
        },
      };
      const { storage } = storageWithProfileStore(stranded);
      await storage.hydrate();

      expect(storage.pendingLocalSelfProvisionProfileName()).toBe('kontour');
    });

    it('returns undefined for a stranded requires-auth local Station that is not the default', async () => {
      const notDefault = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      notDefault.defaultProfile = 'station.kontourai.io';
      notDefault.profiles[0] = {
        ...notDefault.profiles[0],
        credentialRef: undefined,
        configurationState: 'unconfigured',
        localService: {
          instanceId: 'inst',
          baseDir: '/home/station',
          serverPort: 3141,
          uiPort: 3000,
        },
      };
      const { storage } = storageWithProfileStore(notDefault);
      await storage.hydrate();

      // The default Station ("station.kontourai.io") has no localService at
      // all, so this is undefined even though ANOTHER profile qualifies —
      // this command only ever targets the default Station.
      expect(storage.pendingLocalSelfProvisionProfileName()).toBeUndefined();
    });

    it('returns undefined for a remote Station with no local service', async () => {
      const remoteDefault = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      remoteDefault.defaultProfile = 'station.kontourai.io';
      const { storage } = storageWithProfileStore(remoteDefault);
      await storage.hydrate();

      expect(storage.pendingLocalSelfProvisionProfileName()).toBeUndefined();
    });

    it('does not target a paired profile merely because it shares a local-service shape', async () => {
      const paired = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      paired.profiles[0] = {
        ...paired.profiles[0],
        setupSource: 'paired',
        localService: {
          instanceId: 'foreign-service',
          baseDir: '/another/station',
          serverPort: 3141,
          uiPort: 3000,
        },
      };
      const { storage } = storageWithProfileStore(paired);
      await storage.hydrate();

      expect(storage.pendingLocalSelfProvisionProfileName()).toBeUndefined();
    });
  });

  it('exposes only the selected Station credential to the webview vault', async () => {
    const { storage } = storageWithProfileStore();
    await storage.hydrate();

    expect(storage.credentialEntries()).toEqual([
      {
        key: 'environment:kontour-token',
        profileName: 'kontour',
        reference: { kind: 'station-bearer', id: 'kontour-token' },
      },
    ]);
  });

  it('authorizes a transient selected Station without mutating the CLI default', async () => {
    const { calls, storage } = storageWithProfileStore();
    await storage.hydrate();

    await expect(
      storage.authorizeActiveConnection('station-profile:station.kontourai.io'),
    ).resolves.toBe(true);

    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'station.kontourai.io' },
    ]);
    expect(calls.map(([command]) => command)).not.toContain(
      'station_profile_store_write',
    );
    expect(storage.credentialEntries()).toEqual([
      {
        key: 'connection:hosted-token',
        profileName: 'station.kontourai.io',
        reference: { kind: 'station-bearer', id: 'hosted-token' },
      },
    ]);
  });

  it('preserves a process-local selection across shared metadata refreshes', async () => {
    const { currentStore, replaceStore, storage } = storageWithKeyring();
    await storage.hydrate();
    expect(storage.selectProfileForProcess('station.kontourai.io')).toBe(
      'station-profile:station.kontourai.io',
    );

    const changed = structuredClone(currentStore());
    changed.revision += 1;
    changed.profiles[0] = { ...changed.profiles[0], updatedAt: 7 };
    replaceStore(changed);
    await expect(storage.refresh()).resolves.toBe(true);

    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:station.kontourai.io',
    );
    expect(currentStore().defaultProfile).toBe('kontour');
    expect(storage.pendingLocalSelfProvisionProfileName()).toBeUndefined();
  });

  it('targets the process-selected local owner rather than the shared default', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.defaultProfile = 'station.kontourai.io';
    shared.profiles[0] = {
      ...shared.profiles[0],
      localService: {
        instanceId: 'desktop-sidecar-beta',
        baseDir: '/home/station/instances/beta',
        serverPort: 28141,
        uiPort: 28000,
      },
    };
    const { storage } = storageWithProfileStore(shared);
    await storage.hydrate();
    expect(storage.pendingLocalSelfProvisionProfileName()).toBeUndefined();

    expect(storage.selectProfileForProcess('kontour')).toBe(
      'station-profile:kontour',
    );
    expect(storage.pendingLocalSelfProvisionProfileName()).toBe('kontour');
  });

  it('selects each matching bundled channel profile instead of an inherited shared default', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.defaultProfile = 'kontour';
    shared.profiles[0] = {
      ...shared.profiles[0],
      localService: {
        instanceId: 'desktop-sidecar-stable',
        baseDir: '/home/station/instances/stable',
        serverPort: 18141,
        uiPort: 18000,
      },
    };
    for (const [channel, serverPort, uiPort] of [
      ['beta', 28141, 28000],
      ['nightly', 38141, 38000],
    ] as const) {
      shared.profiles.push({
        schemaVersion: 1,
        name: `${channel}-local`,
        endpoint: `http://127.0.0.1:${serverPort}`,
        credentialRef: hostRef(`${channel}-token`),
        environmentId: `environment-${channel}`,
        localService: {
          instanceId: `desktop-sidecar-${channel}`,
          baseDir: `/home/station/instances/${channel}`,
          serverPort,
          uiPort,
        },
        setupSource: 'local',
        configurationState: 'configured',
        createdAt: 1,
        updatedAt: 2,
      });
    }
    const { calls, storage } = storageWithProfileStore(shared);
    await storage.hydrate();

    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:kontour',
    );
    for (const profileName of ['kontour', 'beta-local', 'nightly-local']) {
      expect(storage.selectProfileForProcess(profileName)).toBe(
        `station-profile:${profileName}`,
      );
    }
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:beta-local',
    );
    await expect(
      storage.authorizeActiveConnection('station-profile:beta-local'),
    ).resolves.toBe(true);

    expect(shared.defaultProfile).toBe('kontour');
    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'beta-local' },
    ]);
    expect(calls).not.toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'kontour' },
    ]);
  });

  it('migrates an inherited legacy local pointer to the packaged channel owner without credential access', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles[0] = {
      ...shared.profiles[0],
      name: 'stable-local',
      localService: {
        instanceId: 'desktop-sidecar-stable',
        baseDir: '/home/station/instances/stable',
        serverPort: 18141,
        uiPort: 18000,
      },
    };
    shared.defaultProfile = 'stable-local';
    shared.profiles.push({
      schemaVersion: 1,
      name: 'beta-local',
      endpoint: 'http://127.0.0.1:28141',
      credentialRef: hostRef('beta-token'),
      environmentId: 'environment-beta',
      localService: {
        instanceId: 'desktop-sidecar-beta',
        baseDir: '/home/station/instances/beta',
        serverPort: 28141,
        uiPort: 28000,
      },
      setupSource: 'local',
      configurationState: 'configured',
      createdAt: 1,
      updatedAt: 2,
    });
    const selectionStorage = legacyConnectionSelectionStorage({
      name: 'Stable legacy',
      url: 'http://127.0.0.1:3141',
      environmentId: 'environment-kontour',
    });
    const { calls, storage } = storageWithProfileStore(
      shared,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:beta-local',
    );
    expect(
      selectionStorage.get('station-connect-connections-active'),
    ).toBeNull();
    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(shared.defaultProfile).toBe('stable-local');
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('does not promote a legacy shared remote default to explicit client intent', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.defaultProfile = 'station.kontourai.io';
    const selectionStorage = legacyConnectionSelectionStorage({
      name: 'Shared remote default',
      url: 'https://station.kontourai.io',
    });
    const { calls, storage } = storageWithProfileStore(
      shared,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('kontour')).toBe(
      'station-profile:kontour',
    );
    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('migrates a legacy non-default foreign selection without reading its pairing credential', async () => {
    const selectionStorage = legacyConnectionSelectionStorage({
      name: 'Chosen remote',
      url: 'https://station.kontourai.io',
    });
    const { calls, storage } = storageWithProfileStore(
      PROFILE_STORE,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('kontour')).toBe(
      'station-profile:station.kontourai.io',
    );
    expect(
      JSON.parse(
        selectionStorage.get('station-native-profile-selection-v1') ?? '{}',
      ),
    ).toEqual({
      schemaVersion: 1,
      connectionId: 'station-profile:station.kontourai.io',
    });
    expect(
      selectionStorage.get('station-connect-connections-active'),
    ).toBeNull();
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('restores a versioned explicit foreign selection and clears it when the profile disappears', async () => {
    const selectionStorage = memoryStorage({
      'station-native-profile-selection-v1': JSON.stringify({
        schemaVersion: 1,
        connectionId: 'station-profile:station.kontourai.io',
      }),
    });
    const { currentStore, replaceStore, storage } = storageWithKeyring({
      clientSelectionStorage: selectionStorage,
    });

    await storage.hydrate();
    expect(storage.selectProfileForProcess('kontour')).toBe(
      'station-profile:station.kontourai.io',
    );

    const withoutRemote = structuredClone(currentStore());
    withoutRemote.revision += 1;
    withoutRemote.profiles = withoutRemote.profiles.filter(
      (profile) => profile.name !== 'station.kontourai.io',
    );
    replaceStore(withoutRemote);
    await storage.refresh();

    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:kontour',
    );
  });

  it('rejects a persisted local marker so Beta still selects only its native owner', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles[0] = {
      ...shared.profiles[0],
      name: 'stable-local',
      localService: {
        instanceId: 'desktop-sidecar-stable',
        baseDir: '/home/station/instances/stable',
        serverPort: 18141,
        uiPort: 18000,
      },
    };
    shared.defaultProfile = 'stable-local';
    shared.profiles.push({
      schemaVersion: 1,
      name: 'beta-local',
      endpoint: 'http://127.0.0.1:28141',
      credentialRef: hostRef('beta-token'),
      environmentId: 'environment-beta',
      localService: {
        instanceId: 'desktop-sidecar-beta',
        baseDir: '/home/station/instances/beta',
        serverPort: 28141,
        uiPort: 28000,
      },
      setupSource: 'local',
      configurationState: 'configured',
      createdAt: 1,
      updatedAt: 2,
    });
    const selectionStorage = memoryStorage({
      'station-native-profile-selection-v1': JSON.stringify({
        schemaVersion: 1,
        connectionId: 'station-profile:stable-local',
      }),
    });
    const { calls, storage } = storageWithProfileStore(
      shared,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:beta-local',
    );
    await storage.authorizeActiveConnection('station-profile:beta-local');

    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'beta-local' },
    ]);
    expect(calls).not.toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'stable-local' },
    ]);
  });

  it('collapses a random legacy loopback selection to its packaged Beta owner', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles.push(
      {
        schemaVersion: 1,
        name: 'beta-local',
        endpoint: 'http://127.0.0.1:28141',
        credentialRef: hostRef('beta-token'),
        environmentId: 'environment-beta',
        localService: {
          instanceId: 'desktop-sidecar-beta',
          baseDir: '/home/station/instances/beta',
          serverPort: 28141,
          uiPort: 28000,
        },
        setupSource: 'local',
        configurationState: 'configured',
        createdAt: 1,
        updatedAt: 2,
      },
      // This is the physical migration shape: an old renderer-generated id
      // has no localService marker, but points at the exact packaged sidecar.
      {
        schemaVersion: 1,
        name: 'local-2',
        endpoint: 'http://127.0.0.1:28141',
        setupSource: 'paired',
        configurationState: 'requires-auth',
        createdAt: 1,
        updatedAt: 2,
      },
    );
    const selectionStorage = memoryStorage({
      'station-native-profile-selection-v1': JSON.stringify({
        schemaVersion: 1,
        connectionId: 'station-profile:local-2',
      }),
    });
    const { calls, storage } = storageWithProfileStore(
      shared,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:beta-local',
    );
    const connections = new ConnectionStore({ storage, locks: null });
    expect(connections.getActive()).toMatchObject({
      id: 'station-profile:beta-local',
      url: 'http://127.0.0.1:28141',
      credentialState: 'saved',
      ownerId: 'desktop-sidecar-beta',
    });
    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('removes a deleted legacy marker and ConnectionStore record before selecting the native owner', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles.push({
      schemaVersion: 1,
      name: 'beta-local',
      endpoint: 'http://127.0.0.1:28141',
      credentialRef: hostRef('beta-token'),
      environmentId: 'environment-beta',
      localService: {
        instanceId: 'desktop-sidecar-beta',
        baseDir: '/home/station/instances/beta',
        serverPort: 28141,
        uiPort: 28000,
      },
      setupSource: 'local',
      configurationState: 'configured',
      createdAt: 1,
      updatedAt: 2,
    });
    const selectionStorage = legacyConnectionSelectionStorage({
      name: 'Old local two',
      url: 'http://127.0.0.1:28141',
    });
    selectionStorage.set(
      'station-native-profile-selection-v1',
      JSON.stringify({
        schemaVersion: 1,
        connectionId: 'station-profile:local-2',
      }),
    );
    const { calls, storage } = storageWithProfileStore(
      shared,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:beta-local',
    );
    const connections = new ConnectionStore({ storage, locks: null });
    expect(connections.getActive()).toMatchObject({
      id: 'station-profile:beta-local',
      url: 'http://127.0.0.1:28141',
      credentialState: 'saved',
      ownerId: 'desktop-sidecar-beta',
    });
    expect(connections.getAll()).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'station-profile:local-2' }),
      ]),
    );
    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(
      selectionStorage.get('station-connect-connections-active'),
    ).toBeNull();
    expect(selectionStorage.get('station-connect-connections')).toBeNull();
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('preserves an explicit different-endpoint loopback selection over Beta', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles.push(
      {
        schemaVersion: 1,
        name: 'beta-local',
        endpoint: 'http://127.0.0.1:28141',
        credentialRef: hostRef('beta-token'),
        environmentId: 'environment-beta',
        localService: {
          instanceId: 'desktop-sidecar-beta',
          baseDir: '/home/station/instances/beta',
          serverPort: 28141,
          uiPort: 28000,
        },
        setupSource: 'local',
        configurationState: 'configured',
        createdAt: 1,
        updatedAt: 2,
      },
      {
        schemaVersion: 1,
        name: 'foreign-forward',
        endpoint: 'http://127.0.0.1:39141',
        setupSource: 'paired',
        configurationState: 'requires-auth',
        createdAt: 1,
        updatedAt: 2,
      },
    );
    const selectionStorage = memoryStorage({
      'station-native-profile-selection-v1': JSON.stringify({
        schemaVersion: 1,
        connectionId: 'station-profile:foreign-forward',
      }),
    });
    const { storage } = storageWithProfileStore(shared, selectionStorage);

    await storage.hydrate();
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:foreign-forward',
    );
    expect(
      JSON.parse(
        selectionStorage.get('station-native-profile-selection-v1') ?? '{}',
      ),
    ).toEqual({
      schemaVersion: 1,
      connectionId: 'station-profile:foreign-forward',
    });
  });

  it('clears a malformed marker without promoting otherwise valid legacy remote state', async () => {
    const selectionStorage = legacyConnectionSelectionStorage({
      name: 'Chosen remote',
      url: 'https://station.kontourai.io',
    });
    selectionStorage.set(
      'station-native-profile-selection-v1',
      JSON.stringify({
        schemaVersion: 1,
        connectionId: 'station-profile:station.kontourai.io',
        unexpected: true,
      }),
    );
    const { calls, storage } = storageWithProfileStore(
      PROFILE_STORE,
      selectionStorage,
    );

    await storage.hydrate();
    expect(storage.selectProfileForProcess('kontour')).toBe(
      'station-profile:kontour',
    );
    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('keeps selection-provenance migration disabled when a repository opts out', async () => {
    const selectionStorage = legacyConnectionSelectionStorage({
      name: 'Chosen remote',
      url: 'https://station.kontourai.io',
    });
    const legacyActive = selectionStorage.get(
      'station-connect-connections-active',
    );
    const calls: string[] = [];
    const storage = new NativeStationProfileStorage(
      {
        async invoke<T>(command: string): Promise<T> {
          calls.push(command);
          return (
            command === 'station_profile_store_read'
              ? PROFILE_STORE
              : {
                  bindingId: CLIENT_INSTANCE_ID,
                  exactOrigin: 'https://station.kontourai.io',
                }
          ) as T;
        },
      },
      selectionStorage,
      false,
    );

    await storage.hydrate();
    await storage.authorizeActiveConnection(
      'station-profile:station.kontourai.io',
      true,
    );

    expect(selectionStorage.get('station-connect-connections-active')).toBe(
      legacyActive,
    );
    expect(
      selectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();
    expect(calls).toEqual([
      'station_profile_store_read',
      'station_profile_authorize_active',
    ]);
  });

  it('preserves an explicit process choice over automatic bundled channel selection', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles.push({
      schemaVersion: 1,
      name: 'beta-local',
      endpoint: 'http://127.0.0.1:28141',
      credentialRef: hostRef('beta-token'),
      environmentId: 'environment-beta',
      localService: {
        instanceId: 'desktop-sidecar-beta',
        baseDir: '/home/station/instances/beta',
        serverPort: 28141,
        uiPort: 28000,
      },
      setupSource: 'local',
      configurationState: 'configured',
      createdAt: 1,
      updatedAt: 2,
    });
    const { calls, storage } = storageWithProfileStore(shared);
    await storage.hydrate();
    await expect(
      storage.authorizeActiveConnection(
        'station-profile:station.kontourai.io',
        true,
      ),
    ).resolves.toBe(true);

    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:station.kontourai.io',
    );
    expect(shared.defaultProfile).toBe('kontour');
    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'station.kontourai.io' },
    ]);
    expect(calls).not.toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'beta-local' },
    ]);
  });

  it('retains an explicit credential-recovery selection without reading another channel keyring entry', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles.push(
      {
        schemaVersion: 1,
        name: 'recovery-needed',
        endpoint: 'https://recovery.example.test',
        setupSource: 'paired',
        configurationState: 'requires-auth',
        createdAt: 1,
        updatedAt: 2,
      },
      {
        schemaVersion: 1,
        name: 'beta-local',
        endpoint: 'http://127.0.0.1:28141',
        credentialRef: hostRef('beta-token'),
        environmentId: 'environment-beta',
        localService: {
          instanceId: 'desktop-sidecar-beta',
          baseDir: '/home/station/instances/beta',
          serverPort: 28141,
          uiPort: 28000,
        },
        setupSource: 'local',
        configurationState: 'configured',
        createdAt: 1,
        updatedAt: 2,
      },
    );
    const { calls, storage } = storageWithProfileStore(shared);
    await storage.hydrate();

    await expect(
      storage.authorizeActiveConnection(
        'station-profile:recovery-needed',
        true,
      ),
    ).resolves.toBe(false);

    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:recovery-needed',
    );
    expect(calls.map(([command]) => command)).toEqual([
      'station_profile_store_read',
    ]);
  });

  it('does not mistake a routine ConnectionStore write for explicit selection', async () => {
    const shared = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    shared.profiles.push({
      schemaVersion: 1,
      name: 'beta-local',
      endpoint: 'http://127.0.0.1:28141',
      credentialRef: hostRef('beta-token'),
      environmentId: 'environment-beta',
      localService: {
        instanceId: 'desktop-sidecar-beta',
        baseDir: '/home/station/instances/beta',
        serverPort: 28141,
        uiPort: 28000,
      },
      setupSource: 'local',
      configurationState: 'configured',
      createdAt: 1,
      updatedAt: 2,
    });
    const { calls, storage } = storageWithProfileStore(shared);
    await storage.hydrate();
    const connections = new ConnectionStore({ storage });

    connections.update('station-profile:kontour', { name: 'Stable renamed' });
    expect(storage.selectProfileForProcess('beta-local')).toBe(
      'station-profile:beta-local',
    );
    await storage.authorizeActiveConnection('station-profile:beta-local');

    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'beta-local' },
    ]);
    expect(calls).not.toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'kontour' },
    ]);
  });

  it('retains an explicit process choice through refresh and drops it when its profile is removed', async () => {
    const { currentStore, replaceStore, storage } = storageWithKeyring();
    await storage.hydrate();
    await expect(
      storage.authorizeActiveConnection(
        'station-profile:station.kontourai.io',
        true,
      ),
    ).resolves.toBe(true);

    const changed = structuredClone(currentStore());
    changed.revision += 1;
    changed.profiles[0] = { ...changed.profiles[0], updatedAt: 3 };
    replaceStore(changed);
    await expect(storage.refresh()).resolves.toBe(true);
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:station.kontourai.io',
    );

    const withoutExplicit = structuredClone(currentStore());
    withoutExplicit.revision += 1;
    withoutExplicit.profiles = withoutExplicit.profiles.filter(
      (profile) => profile.name !== 'station.kontourai.io',
    );
    replaceStore(withoutExplicit);
    await expect(storage.refresh()).resolves.toBe(true);
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:kontour',
    );
  });

  it('retains a native request binding only for its exact authorized connection and base', async () => {
    const { storage } = storageWithProfileStore();
    await storage.hydrate();
    const connectionId = 'station-profile:station.kontourai.io';
    await expect(storage.authorizeActiveConnection(connectionId)).resolves.toBe(
      true,
    );
    expect(
      storage.captureNativeRequestBinding(
        connectionId,
        'https://station.kontourai.io',
      ),
    ).toEqual({
      bindingId: '11111111-1111-4111-8111-111111111111',
      exactOrigin: 'https://station.kontourai.io',
    });
    expect(
      storage.captureNativeRequestBinding(connectionId, 'https://other.test'),
    ).toBeNull();
  });

  it('projects host-approved HTTPS routes without changing the canonical profile or exposing credentials', async () => {
    const receipt = {
      bindingId: CLIENT_INSTANCE_ID,
      exactOrigin: 'http://127.0.0.1:3141',
      authorizedOrigins: ['https://kontour.example.test'],
      expiresAtMs: Date.now() + 600_000,
    };
    const { storage, calls } = storageWithProfileStore(
      PROFILE_STORE,
      memoryStorage(),
      () => receipt,
    );
    await storage.hydrate();
    await storage.authorizeDefaultProfile();
    const connections = new ConnectionStore({ storage, locks: null });
    const changed = vi.fn(() => connections.reload());
    storage.subscribeRelayRouteProfiles(changed);
    await storage.refreshNativeRoutes('station-profile:kontour');
    expect(changed).toHaveBeenCalledOnce();
    expect(
      connections.getActive()?.endpoints.map((endpoint) => endpoint.url),
    ).toEqual(['https://kontour.example.test', 'http://127.0.0.1:3141']);
    expect(connections.getActive()?.url).toBe('http://127.0.0.1:3141');
    connections.recordEndpointSuccess(
      'station-profile:kontour',
      'https://kontour.example.test',
      undefined,
      undefined,
      undefined,
      connections.getActive()?.selectedEndpointId,
    );
    expect(connections.getActive()?.url).toBe('https://kontour.example.test');
    expect(
      storage.captureNativeRequestBinding(
        'station-profile:kontour',
        'https://kontour.example.test',
      ),
    ).toEqual({
      bindingId: CLIENT_INSTANCE_ID,
      exactOrigin: 'https://kontour.example.test',
    });
    expect(
      calls.filter(([command]) => command === 'station_profile_refresh_routes'),
    ).toEqual([
      ['station_profile_refresh_routes', { bindingId: CLIENT_INSTANCE_ID }],
    ]);
    expect(
      calls.every(([command]) =>
        [
          'station_profile_store_read',
          'station_profile_authorize_active',
          'station_profile_refresh_routes',
        ].includes(command),
      ),
    ).toBe(true);
    const reopened = storageWithProfileStore(PROFILE_STORE).storage;
    await reopened.hydrate();
    expect(
      new ConnectionStore({ storage: reopened, locks: null }).getActive()
        ?.endpoints,
    ).toHaveLength(1);
    expect(PROFILE_STORE.profiles[0].endpoint).toBe('http://127.0.0.1:3141');
  });

  it('expires alternate request bindings while retaining canonical local recovery', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const { storage } = storageWithProfileStore(
        PROFILE_STORE,
        memoryStorage(),
        () => ({
          bindingId: CLIENT_INSTANCE_ID,
          exactOrigin: 'http://127.0.0.1:3141',
          authorizedOrigins: ['https://kontour.example.test'],
          expiresAtMs: now + 600_000,
        }),
      );
      await storage.hydrate();
      await storage.authorizeDefaultProfile();
      await storage.refreshNativeRoutes('station-profile:kontour');
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'https://kontour.example.test',
        ),
      ).not.toBeNull();
      clock.mockReturnValue(now + 600_000);
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'https://kontour.example.test',
        ),
      ).toBeNull();
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'http://127.0.0.1:3141',
        ),
      ).not.toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    { authorizedOrigins: ['http://other.test'] },
    { authorizedOrigins: ['https://other.test/path'] },
    { authorizedOrigins: ['https://user:secret@other.test'] },
    { authorizedOrigins: ['https://127.0.0.1'] },
    { authorizedOrigins: ['https://other.test:0'] },
    { authorizedOrigins: ['https://other.test', 'https://other.test'] },
    { authorizedOrigins: 'https://other.test' },
    { authorizedOrigins: [42] },
    {
      authorizedOrigins: Array.from(
        { length: 17 },
        (_, index) => `https://route-${index}.test`,
      ),
    },
    { exactOrigin: 'https://other.test' },
    { bindingId: 'different-binding' },
    { expiresAtMs: 0 },
    { expiresAtMs: Number.MAX_SAFE_INTEGER },
    { unexpected: true },
  ])(
    'rejects malformed host receipt %j and withdraws earlier alternates',
    async (invalid) => {
      const receipt = {
        bindingId: CLIENT_INSTANCE_ID,
        exactOrigin: 'http://127.0.0.1:3141',
        authorizedOrigins: ['https://kontour.example.test'],
        expiresAtMs: Date.now() + 600_000,
      };
      const refresh = vi
        .fn()
        .mockReturnValueOnce(receipt)
        .mockReturnValueOnce({ ...receipt, ...invalid });
      const { storage } = storageWithProfileStore(
        PROFILE_STORE,
        memoryStorage(),
        refresh,
      );
      await storage.hydrate();
      await storage.authorizeDefaultProfile();
      await storage.refreshNativeRoutes('station-profile:kontour');
      await expect(
        storage.refreshNativeRoutes('station-profile:kontour'),
      ).rejects.toThrow('invalid_native_route_receipt');
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'https://kontour.example.test',
        ),
      ).toBeNull();
      expect(
        new ConnectionStore({ storage, locks: null }).getActive()?.endpoints,
      ).toHaveLength(1);
    },
  );

  it('discards a route refresh that finishes after a profile is reauthorized', async () => {
    let release: ((value: unknown) => void) | undefined;
    const { storage } = storageWithProfileStore(
      PROFILE_STORE,
      memoryStorage(),
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await storage.hydrate();
    await storage.authorizeDefaultProfile();
    const pending = storage.refreshNativeRoutes('station-profile:kontour');
    await storage.authorizeDefaultProfile();
    release?.({
      bindingId: CLIENT_INSTANCE_ID,
      exactOrigin: 'http://127.0.0.1:3141',
      authorizedOrigins: ['https://kontour.example.test'],
      expiresAtMs: Date.now() + 600_000,
    });
    await pending;
    expect(
      storage.captureNativeRequestBinding(
        'station-profile:kontour',
        'https://kontour.example.test',
      ),
    ).toBeNull();
    expect(
      new ConnectionStore({ storage, locks: null }).getActive()?.endpoints,
    ).toHaveLength(1);
  });

  it.each(['selection', 'credential', 'environment', 'endpoint'] as const)(
    'retires alternate bindings after a %s change',
    async (change) => {
      const profileStore: StationProfileStore = {
        ...PROFILE_STORE,
        profiles: PROFILE_STORE.profiles.map((profile) => ({ ...profile })),
      };
      const { storage } = storageWithProfileStore(
        profileStore,
        memoryStorage(),
        () => ({
          bindingId: CLIENT_INSTANCE_ID,
          exactOrigin: 'http://127.0.0.1:3141',
          authorizedOrigins: ['https://kontour.example.test'],
          expiresAtMs: Date.now() + 600_000,
        }),
      );
      await storage.hydrate();
      await storage.authorizeDefaultProfile();
      await storage.refreshNativeRoutes('station-profile:kontour');
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'https://kontour.example.test',
        ),
      ).not.toBeNull();
      if (change === 'selection')
        storage.set(
          'station-connect-connections-active',
          'station-profile:station.kontourai.io',
        );
      else {
        if (change === 'credential')
          profileStore.profiles[0].credentialRef = hostRef('replacement-token');
        if (change === 'environment')
          profileStore.profiles[0].environmentId = 'replacement-environment';
        if (change === 'endpoint')
          profileStore.profiles[0].endpoint = 'http://127.0.0.1:3774';
        profileStore.revision += 1;
        await storage.refresh();
      }
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'https://kontour.example.test',
        ),
      ).toBeNull();
      expect(
        storage.captureNativeRequestBinding(
          'station-profile:kontour',
          'http://127.0.0.1:3141',
        ),
      ).toBeNull();
    },
  );

  it('preserves a retained native request binding through harmless metadata refresh but clears an authority change', async () => {
    const { currentStore, replaceStore, storage } = storageWithKeyring();
    await storage.hydrate();
    const connectionId = 'station-profile:kontour';
    await storage.authorizeActiveConnection(connectionId);
    expect(
      storage.captureNativeRequestBinding(
        connectionId,
        'http://127.0.0.1:3141',
      ),
    ).toBeTruthy();
    const changed = structuredClone(currentStore());
    changed.revision += 1;
    changed.profiles[0] = { ...changed.profiles[0], updatedAt: 3 };
    replaceStore(changed);
    await expect(storage.refresh()).resolves.toBe(true);
    expect(
      storage.captureNativeRequestBinding(
        connectionId,
        'http://127.0.0.1:3141',
      ),
    ).toBeTruthy();

    const authorityChanged = structuredClone(currentStore());
    authorityChanged.revision += 1;
    authorityChanged.profiles[0] = {
      ...authorityChanged.profiles[0],
      environmentId: 'replacement-environment',
    };
    replaceStore(authorityChanged);
    await expect(storage.refresh()).resolves.toBe(true);
    expect(
      storage.captureNativeRequestBinding(
        connectionId,
        'http://127.0.0.1:3141',
      ),
    ).toBeNull();
  });

  it('re-authorizes the hydrated default Station for a new native process', async () => {
    const { calls, storage } = storageWithProfileStore();
    await storage.hydrate();

    await expect(storage.authorizeDefaultProfile()).resolves.toBe(true);

    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'kontour' },
    ]);
  });

  it('reopens a client-selected Station after a new native process without changing the shared default', async () => {
    const clientSelectionStorage = memoryStorage();
    const first = storageWithProfileStore(
      PROFILE_STORE,
      clientSelectionStorage,
    );
    await first.storage.hydrate();
    await first.storage.authorizeActiveConnection(
      'station-profile:station.kontourai.io',
      true,
    );

    const restarted = storageWithProfileStore(
      PROFILE_STORE,
      clientSelectionStorage,
    );
    await restarted.storage.hydrate();
    await expect(restarted.storage.authorizeRememberedProfile()).resolves.toBe(
      true,
    );
    expect(restarted.calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'station.kontourai.io' },
    ]);
    expect(PROFILE_STORE.defaultProfile).toBe('kontour');
  });

  it('falls back to the shared default when the client has no saved choice', async () => {
    const { calls, storage } = storageWithProfileStore();
    await storage.hydrate();
    await expect(storage.authorizeRememberedProfile()).resolves.toBe(true);
    expect(calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'kontour' },
    ]);
  });

  it('forgets a prior client choice when this device opens the shared default', async () => {
    const clientSelectionStorage = memoryStorage();
    const { storage } = storageWithProfileStore(
      PROFILE_STORE,
      clientSelectionStorage,
    );
    await storage.hydrate();
    await storage.authorizeActiveConnection(
      'station-profile:station.kontourai.io',
      true,
    );
    await storage.authorizeDefaultProfile(true);
    expect(
      clientSelectionStorage.get('station-native-profile-selection-v1'),
    ).toBeNull();

    const restarted = storageWithProfileStore(
      PROFILE_STORE,
      clientSelectionStorage,
    );
    await restarted.storage.hydrate();
    await restarted.storage.authorizeRememberedProfile();
    expect(restarted.calls).toContainEqual([
      'station_profile_authorize_active',
      { profileName: 'kontour' },
    ]);
  });

  it('refuses credential-bearing profiles that would send a bearer over remote HTTP', async () => {
    const insecure = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    insecure.profiles[1] = {
      ...insecure.profiles[1],
      endpoint: 'http://station.kontourai.io',
    };
    insecure.defaultProfile = 'station.kontourai.io';
    const { storage } = storageWithProfileStore(insecure);

    await expect(storage.hydrate()).rejects.toThrow('non-loopback HTTP');
  });

  it('hydrates SavedConnection rows and the CLI-selected default from shared metadata', async () => {
    const { storage } = storageWithProfileStore();
    await storage.hydrate();

    const connections = JSON.parse(
      storage.get('station-connect-connections') ?? '[]',
    );
    expect(connections).toHaveLength(2);
    expect(connections[0]).toMatchObject({
      id: 'station-profile:kontour',
      name: 'kontour',
      url: 'http://127.0.0.1:3141',
      environmentId: 'environment-kontour',
      credentialRef: { kind: 'environment', id: 'kontour-token' },
    });
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:kontour',
    );
  });

  it('does not turn a temporary connection selection into the shared default', async () => {
    const { calls, storage } = storageWithProfileStore();
    await storage.hydrate();

    storage.set(
      'station-connect-connections-active',
      'station-profile:station.kontourai.io',
    );

    expect(calls).toHaveLength(1);
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:station.kontourai.io',
    );
    expect(storage.credentialEntries()).toEqual([
      {
        key: 'connection:hosted-token',
        profileName: 'station.kontourai.io',
        reference: { kind: 'station-bearer', id: 'hosted-token' },
      },
    ]);
  });

  it('refreshes the connection and default projection after an out-of-band CLI profile change', async () => {
    const { calls, replaceStore, storage } = storageWithKeyring();
    await storage.hydrate();
    const connections = new ConnectionStore({ storage });
    expect(connections.getAll()).toHaveLength(2);
    calls.length = 0;

    replaceStore({
      ...PROFILE_STORE,
      revision: 1,
      defaultProfile: 'station.kontourai.io',
      profiles: [PROFILE_STORE.profiles[1]],
    });

    await expect(storage.refresh()).resolves.toBe(true);
    connections.reload();
    expect(
      JSON.parse(storage.get('station-connect-connections') ?? '[]'),
    ).toEqual([
      expect.objectContaining({ id: 'station-profile:station.kontourai.io' }),
    ]);
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:station.kontourai.io',
    );
    expect(connections.getAll()).toEqual([
      expect.objectContaining({ id: 'station-profile:station.kontourai.io' }),
    ]);
    expect(connections.getActive()).toMatchObject({
      id: 'station-profile:station.kontourai.io',
    });
    // A CLI metadata change must not rehydrate or rewrite keyring entries.
    expect(calls).toEqual(['station_profile_store_read']);
  });

  it('retains the last known-good projection when a later profile read fails', async () => {
    let readCount = 0;
    const storage = new NativeStationProfileStorage({
      async invoke<T>(command: string): Promise<T> {
        if (command !== 'station_profile_store_read') return undefined as T;
        readCount += 1;
        if (readCount === 1) return PROFILE_STORE as T;
        throw new Error('profiles.json unavailable');
      },
    });
    await storage.hydrate();

    await expect(storage.refresh()).rejects.toThrow(
      'profiles.json unavailable',
    );
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:kontour',
    );
    expect(
      JSON.parse(storage.get('station-connect-connections') ?? '[]'),
    ).toHaveLength(2);
  });

  it('persists a Station rename with its selection and project references while retaining credentials', async () => {
    const initial = structuredClone(
      PROFILE_STORE,
    ) as unknown as StationProfileStore;
    initial.projectProfiles = { '/project': 'kontour' };
    const { storage, currentStore, calls } = storageWithKeyring({
      initialStore: initial,
    });
    await storage.hydrate();
    await storage.authorizeActiveConnection('station-profile:kontour');
    await storage.updateProfile({
      connectionId: 'station-profile:kontour',
      expected: { name: 'kontour', url: initial.profiles[0].endpoint },
      name: 'desktop',
      url: initial.profiles[0].endpoint,
    });
    expect(currentStore().profiles[0]).toMatchObject({
      name: 'desktop',
      credentialRef: initial.profiles[0].credentialRef,
    });
    expect(currentStore().defaultProfile).toBe('desktop');
    expect(currentStore().projectProfiles['/project']).toBe('desktop');
    expect(storage.get('station-connect-connections-active')).toBe(
      'station-profile:desktop',
    );
    expect(calls).not.toContain('credential_vault_commit_pairing');
    expect(calls).not.toContain('credential_vault_delete_unreferenced');
    expect(
      storage.captureNativeRequestBinding(
        'station-profile:desktop',
        initial.profiles[0].endpoint,
      ),
    ).not.toBeNull();
    await storage.refresh();
    expect(new ConnectionStore({ storage }).getAll()[0].name).toBe('desktop');
  });

  it('persists an edited address without transferring credentials to that origin', async () => {
    const { storage, currentStore, credentials } = storageWithKeyring();
    await storage.hydrate();
    await storage.updateProfile({
      connectionId: 'station-profile:kontour',
      expected: { name: 'kontour', url: PROFILE_STORE.profiles[0].endpoint },
      name: 'kontour',
      url: 'https://new.example.test:8443',
    });
    expect(currentStore().profiles[0]).toMatchObject({
      endpoint: 'https://new.example.test:8443',
      configurationState: 'unconfigured',
    });
    expect(currentStore().profiles[0].credentialRef).toBeUndefined();
    expect(currentStore().profiles[0].environmentId).toBeUndefined();
    expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
    await storage.refresh();
    expect(new ConnectionStore({ storage }).getActive()?.url).toBe(
      'https://new.example.test:8443',
    );
  });

  it('retries an unrelated profile revision but refuses a conflicting target edit', async () => {
    const { storage, currentStore } = storageWithKeyring({
      conflictOnceBeforeWrite: (current) => ({
        ...current,
        revision: current.revision + 1,
        profiles: current.profiles.map((profile, index) =>
          index === 1 ? { ...profile, name: 'changed-elsewhere' } : profile,
        ),
      }),
    });
    await storage.hydrate();
    const edit = {
      connectionId: 'station-profile:kontour',
      expected: { name: 'kontour', url: PROFILE_STORE.profiles[0].endpoint },
      name: 'desktop',
      url: PROFILE_STORE.profiles[0].endpoint,
    };
    await storage.updateProfile(edit);
    expect(currentStore().profiles[1].name).toBe('changed-elsewhere');
    expect(currentStore().profiles[0].name).toBe('desktop');
    const next = { ...edit, connectionId: 'station-profile:desktop' };
    await expect(storage.updateProfile(next)).rejects.toThrow(
      'changed while you were editing',
    );
    expect(currentStore().revision).toBe(2);
  });

  describe('forgetting a saved Station (#2525)', () => {
    const KONTOUR = 'station-profile:kontour';
    const HOSTED = 'station-profile:station.kontourai.io';
    // Both Stations configured, as a store the host has observed would be,
    // and the fake held to the host's authorization rule.
    const forgetStore = () => {
      const store = structuredClone(
        PROFILE_STORE,
      ) as unknown as StationProfileStore;
      store.profiles[1] = {
        ...store.profiles[1],
        configurationState: 'configured',
        environmentId: 'environment-hosted',
      };
      return store;
    };
    const keyring = (options: Parameters<typeof storageWithKeyring>[0] = {}) =>
      storageWithKeyring({
        hostRules: true,
        ...options,
        initialStore: options.initialStore ?? forgetStore(),
      });
    const expectedFor = (index: number) => ({
      name: PROFILE_STORE.profiles[index].name,
      url: PROFILE_STORE.profiles[index].endpoint,
    });

    it('removes a Station that is not active, then deletes its now-unused credential', async () => {
      const { storage, currentStore, credentials, calls } = keyring();
      credentials.set('station-bearer:hosted-token', 'hosted');
      await storage.hydrate();
      await storage.removeProfile({
        connectionId: HOSTED,
        expected: expectedFor(1),
      });
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'kontour',
      ]);
      expect(currentStore().defaultProfile).toBe('kontour');
      expect(credentials.has('station-bearer:hosted-token')).toBe(false);
      expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
      expect(calls).not.toContain('credential_vault_delete');
      expect(calls.lastIndexOf('station_profile_store_write')).toBeLessThan(
        calls.indexOf('credential_vault_delete_unreferenced'),
      );
      await storage.refresh();
      expect(
        new ConnectionStore({ storage }).getAll().map((c) => c.id),
      ).toEqual([KONTOUR]);
    });

    it('clears the CLI default and project mappings that named it', async () => {
      const initial = forgetStore();
      initial.projectProfiles = {
        '/project': 'kontour',
        '/other': 'station.kontourai.io',
      };
      const { storage, currentStore, credentials } = keyring({
        initialStore: initial,
      });
      await storage.hydrate();
      await storage.removeProfile({
        connectionId: KONTOUR,
        expected: expectedFor(0),
      });
      expect(currentStore().defaultProfile).toBeNull();
      expect(currentStore().projectProfiles).toEqual({
        '/other': 'station.kontourai.io',
      });
      expect(credentials.has('station-bearer:kontour-token')).toBe(false);
    });

    it('forgets the active Station like any other, then switches to the default', async () => {
      const initial = forgetStore();
      initial.defaultProfile = 'station.kontourai.io';
      const { storage, currentStore, credentials, calls, activeProfile } =
        keyring({ initialStore: initial });
      await storage.hydrate();
      await storage.authorizeActiveConnection(KONTOUR, true);
      expect(activeProfile()).toBe('kontour');
      calls.length = 0;
      await storage.removeProfile({
        connectionId: KONTOUR,
        expected: expectedFor(0),
      });
      // `credential_vault_delete` takes no argument and deletes whatever the
      // host has active, so it must never be how a named Station is forgotten.
      expect(calls).not.toContain('credential_vault_delete');
      expect(calls.indexOf('station_profile_store_write')).toBeLessThan(
        calls.indexOf('credential_vault_delete_unreferenced'),
      );
      expect(credentials.has('station-bearer:kontour-token')).toBe(false);
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'station.kontourai.io',
      ]);
      expect(storage.get('station-connect-connections-active')).toBe(HOSTED);
      expect(activeProfile()).toBe('station.kontourai.io');
    });

    it('selects the next Station for this session when the forgotten one was also the default', async () => {
      const { storage, currentStore, activeProfile } = keyring();
      await storage.hydrate();
      await storage.authorizeActiveConnection(KONTOUR, true);
      await storage.removeProfile({
        connectionId: KONTOUR,
        expected: expectedFor(0),
      });
      expect(currentStore().defaultProfile).toBeNull();
      expect(storage.get('station-connect-connections-active')).toBe(HOSTED);
      expect(activeProfile()).toBe('station.kontourai.io');
    });

    it('changes nothing when the write fails, so forgetting again finishes the job', async () => {
      const { storage, currentStore, credentials, activeProfile } = keyring({
        failProfileWriteOnce: true,
      });
      await storage.hydrate();
      await storage.authorizeActiveConnection(KONTOUR, true);
      await expect(
        storage.removeProfile({
          connectionId: KONTOUR,
          expected: expectedFor(0),
        }),
      ).rejects.toThrow('disk full');
      expect(currentStore().profiles).toHaveLength(2);
      expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
      expect(activeProfile()).toBe('kontour');
      await storage.removeProfile({
        connectionId: KONTOUR,
        expected: expectedFor(0),
      });
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'station.kontourai.io',
      ]);
      expect(credentials.has('station-bearer:kontour-token')).toBe(false);
    });

    it('keeps a credential another saved Station still uses', async () => {
      const initial = forgetStore();
      initial.profiles = [
        ...initial.profiles,
        {
          ...initial.profiles[0],
          name: 'kontour-alias',
          setupSource: 'manual',
        },
      ];
      const { storage, currentStore, credentials, calls } = keyring({
        initialStore: initial,
      });
      await storage.hydrate();
      await storage.authorizeActiveConnection(KONTOUR, true);
      await storage.removeProfile({
        connectionId: KONTOUR,
        expected: expectedFor(0),
      });
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'station.kontourai.io',
        'kontour-alias',
      ]);
      expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
      expect(calls).not.toContain('credential_vault_delete');
      expect(calls).not.toContain('credential_vault_delete_unreferenced');
    });

    it('forgets a Station that is not active without touching a credential it shares', async () => {
      const initial = forgetStore();
      initial.profiles = [
        ...initial.profiles,
        {
          ...initial.profiles[0],
          name: 'kontour-alias',
          setupSource: 'manual',
        },
      ];
      const { storage, currentStore, credentials, calls } = keyring({
        initialStore: initial,
      });
      await storage.hydrate();
      await storage.removeProfile({
        connectionId: 'station-profile:kontour-alias',
        expected: {
          name: 'kontour-alias',
          url: PROFILE_STORE.profiles[0].endpoint,
        },
      });
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'kontour',
        'station.kontourai.io',
      ]);
      expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
      expect(calls).not.toContain('credential_vault_delete_unreferenced');
    });

    it("refuses a Station that changed since the user confirmed, and this app's own Station", async () => {
      const initial = forgetStore();
      initial.profiles[0] = {
        ...initial.profiles[0],
        localService: {
          instanceId: 'inst',
          baseDir: '/home/station',
          serverPort: 3141,
          uiPort: 3000,
        },
      };
      const { storage, currentStore, credentials, calls } = keyring({
        initialStore: initial,
      });
      await storage.hydrate();
      // Boot names this app's own Station through the native owner resolver.
      storage.selectProfileForProcess('kontour');
      await storage.authorizeActiveConnection(HOSTED, true);
      calls.length = 0;
      await expect(
        storage.removeProfile({
          connectionId: HOSTED,
          expected: { ...expectedFor(1), url: 'https://elsewhere.test' },
        }),
      ).rejects.toThrow('changed while you were confirming');
      // Refused before anything changed, even for the active Station.
      expect(calls).toEqual(['station_profile_store_read']);
      await expect(
        storage.removeProfile({
          connectionId: KONTOUR,
          expected: expectedFor(0),
        }),
      ).rejects.toThrow("This app's own Station cannot be forgotten");
      expect(currentStore().profiles).toHaveLength(2);
      expect(currentStore().revision).toBe(0);
      expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
    });

    it("forgets another local service's Station, keeping only this app's own", async () => {
      // A desktop that has run several channels and dev instances: each left
      // a local-service profile in the shared store, and a stale duplicate
      // can claim this app's own service identity.
      const service = (
        instanceId: string,
        serverPort: number,
        baseDir = `/home/station/${instanceId}`,
      ) => ({
        instanceId,
        baseDir,
        serverPort,
        uiPort: serverPort + 1,
      });
      const local = (
        name: string,
        port: number,
        instanceId: string,
        baseDir?: string,
      ) => ({
        schemaVersion: 1 as const,
        name,
        endpoint: `http://127.0.0.1:${port}`,
        localService: service(instanceId, port, baseDir),
        setupSource: 'local' as const,
        configurationState: 'configured' as const,
        createdAt: 1,
        updatedAt: 2,
      });
      const initial = forgetStore();
      initial.profiles.push(
        local('nightly-local', 38141, 'desktop-sidecar-nightly'),
        local('local', 38141, 'desktop-sidecar-nightly', '/tmp/station-proof'),
        local('nightly-renamed', 38141, 'desktop-sidecar-nightly'),
        local('local-3', 39293, 'desktop-sidecar-dev-old'),
      );
      const { storage, currentStore } = keyring({ initialStore: initial });
      await storage.hydrate();
      const forget = (name: string) => {
        const profile = currentStore().profiles.find((p) => p.name === name)!;
        return storage.removeProfile({
          connectionId: `station-profile:${name}`,
          expected: { name, url: profile.endpoint },
        });
      };

      // Until boot names this app's own Station, any of them might be it.
      await expect(forget('local-3')).rejects.toThrow("This app's own Station");
      expect(storage.canRemoveProfile('station-profile:local-3')).toBe(false);
      expect(storage.canRemoveProfile(HOSTED)).toBe(true);
      storage.selectProfileForProcess('nightly-local');
      // The UI asks the same question before offering Forget.
      expect(storage.canRemoveProfile('station-profile:local-3')).toBe(true);
      expect(storage.canRemoveProfile('station-profile:nightly-local')).toBe(
        false,
      );
      expect(storage.canRemoveProfile('station-profile:missing')).toBe(false);

      await forget('local-3');
      // Same service identity as nightly-local, but a different home.
      await forget('local');
      await expect(forget('nightly-local')).rejects.toThrow(
        "This app's own Station",
      );
      // A copy under another name, as a CLI rename leaves, is still this
      // app's own by its service identity.
      await expect(forget('nightly-renamed')).rejects.toThrow(
        "This app's own Station",
      );
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'kontour',
        'station.kontourai.io',
        'nightly-local',
        'nightly-renamed',
      ]);
    });

    it('selects a fallback the host cannot authorize without calling it a failure', async () => {
      // Reachable state: the fallback was configured when the app read the
      // store (so the host observed its credential), then the CLI marked it
      // as needing sign-in again.
      const { storage, activeProfile, currentStore, replaceStore } = keyring();
      await storage.hydrate();
      await storage.authorizeActiveConnection(KONTOUR, true);
      replaceStore({
        ...currentStore(),
        profiles: currentStore().profiles.map((profile) =>
          profile.name === 'station.kontourai.io'
            ? { ...profile, configurationState: 'requires-auth' }
            : profile,
        ),
      });
      await storage.removeProfile({
        connectionId: KONTOUR,
        expected: expectedFor(0),
      });
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'station.kontourai.io',
      ]);
      expect(storage.get('station-connect-connections-active')).toBe(HOSTED);
      expect(activeProfile()).toBeUndefined();
    });

    it('surfaces the host refusing the write while another Station holds an unobserved credential', async () => {
      // The original fixture: the other Station needs sign-in, so the host
      // never observed its credential and refuses any write that keeps it.
      const { storage, currentStore } = storageWithKeyring({
        hostRules: true,
      });
      await storage.hydrate();
      await expect(
        storage.removeProfile({
          connectionId: KONTOUR,
          expected: expectedFor(0),
        }),
      ).rejects.toThrow('unobserved credential reference');
      expect(currentStore().profiles).toHaveLength(2);
    });

    it('keeps the fallback to this session and still switches when the credential delete fails', async () => {
      const selection = memoryStorage();
      const { storage, activeProfile } = keyring({
        clientSelectionStorage: selection,
        failOldReferenceDelete: true,
      });
      await storage.hydrate();
      await storage.authorizeActiveConnection(KONTOUR, true);
      await expect(
        storage.removeProfile({
          connectionId: KONTOUR,
          expected: expectedFor(0),
        }),
      ).rejects.toThrow(
        'Station forgotten, but its saved credential could not be deleted (keyring delete denied).',
      );
      expect(activeProfile()).toBe('station.kontourai.io');
      expect(selection.get('station-native-profile-selection-v1')).toBeNull();
    });
  });

  it('writes the shared default only through the explicit action', async () => {
    const { calls, storage } = storageWithProfileStore();
    await storage.hydrate();

    await storage.makeDefault('station-profile:station.kontourai.io');

    expect(calls.at(-1)).toEqual([
      'station_profile_store_write',
      {
        contents: expect.stringContaining(
          '"defaultProfile": "station.kontourai.io"',
        ),
        expectedRevision: 0,
      },
    ]);
  });

  it('refuses corrupt metadata rather than substituting browser-local Stations', async () => {
    const { storage } = storageWithProfileStore({ nope: true });
    await expect(storage.hydrate()).rejects.toThrow('corrupt, unsupported');
  });

  it('persists the exact approved HTTP origin with its native credential reference', async () => {
    const endpoint = 'http://station.example.test';
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === `station-http-development:${endpoint}` ? 'allowed' : null,
    });
    try {
      const { currentStore, storage } = storageWithKeyring();
      await storage.hydrate();
      await storage.commitVerifiedPairing({
        connectionId: 'station-profile:kontour',
        name: 'kontour',
        endpoint,
        credentialHandle: 'handle-refreshed',
        nextCredentialRef: hostRef('host-ref-refreshed'),
        clientInstanceId: CLIENT_INSTANCE_ID,
        handshake: {
          environmentId: 'environment-confirmed',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        },
      });
      expect(currentStore().profiles[0]).toMatchObject({
        endpoint,
        developmentHttpOrigin: endpoint,
        configurationState: 'configured',
      });
      expect(
        savedConnectionFromStationProfile(currentStore().profiles[0]).url,
      ).toBe(endpoint);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects non-loopback HTTP before writing a pairing credential', async () => {
    const { calls, storage } = storageWithKeyring();
    await storage.hydrate();

    await expect(
      storage.commitVerifiedPairing({
        connectionId: 'temporary-desktop-connection',
        name: 'unsafe-http',
        endpoint: 'http://station.example.test',
        credential: 'never-write',
        clientInstanceId: CLIENT_INSTANCE_ID,
        handshake: {
          environmentId: 'environment-unsafe',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        },
      }),
    ).rejects.toThrow('HTTPS or strict loopback HTTP');
    expect(calls).not.toContain('credential_vault_commit_pairing');
  });

  it('keeps credential material out of the connection projection', () => {
    const connection = savedConnectionFromStationProfile(
      PROFILE_STORE.profiles[0],
    );
    expect(JSON.stringify(connection)).not.toContain('credential-value');
    expect(connection.credentialRef).toEqual({
      credentialVersion: 1,
      kind: 'environment',
      id: 'kontour-token',
    });
    expect(connection.hostOwnedCredential).toBe(true);
  });

  it('projects a channel-owned local service identity without tagging same-origin paired profiles', () => {
    const local = {
      ...PROFILE_STORE.profiles[0],
      localService: {
        instanceId: 'desktop-sidecar-nightly',
        baseDir: '/Users/test/.station-nightly',
        serverPort: 38141,
        uiPort: 38000,
      },
    } satisfies StationProfile;
    const paired = {
      ...local,
      name: 'paired-at-loopback',
      setupSource: 'paired' as const,
    } satisfies StationProfile;

    expect(savedConnectionFromStationProfile(local)).toMatchObject({
      ownerId: 'desktop-sidecar-nightly',
    });
    expect(savedConnectionFromStationProfile(paired).ownerId).toBeUndefined();
  });

  it('restores a saved host-owned profile after authenticated recovery', async () => {
    const profileStore = JSON.parse(
      JSON.stringify(PROFILE_STORE),
    ) as StationProfileStore;
    profileStore.profiles[0].endpoint = 'https://station.example.test:8444';
    const { storage } = storageWithProfileStore(profileStore);
    await storage.hydrate();

    const connections = new ConnectionStore({ storage });
    const paired = connections.getActive();
    expect(paired).toMatchObject({
      id: 'station-profile:kontour',
      credentialState: 'saved',
      hostOwnedCredential: true,
    });

    expect(connections.getAll()).toHaveLength(2);
    expect(connections.getAll()[0].id).toBe('station-profile:kontour');
    expect(connections.getActive()?.id).toBe('station-profile:kontour');

    connections.recordEndpointFailure(paired!.id, 'unreachable');
    connections.markCredentialRequired(
      paired!.id,
      undefined,
      connections.credentialGeneration(paired!.id),
    );
    connections.recordAuthenticatedSuccess(
      paired!.id,
      'https://station.example.test:8444/api/system/status',
      connections.credentialGeneration(paired!.id),
    );
    expect(connections.getActive()).toMatchObject({
      id: paired!.id,
      credentialState: 'saved',
    });
    expect(connections.getActive()?.lastError).toBeUndefined();
  });

  it('persists a profile only from a verified pairing identity', async () => {
    const { currentStore, storage } = storageWithKeyring();
    await storage.hydrate();

    const connectionId = await storage.commitVerifiedPairing({
      connectionId: 'station-profile:kontour',
      name: 'kontour',
      endpoint: 'http://127.0.0.1:3141',
      credentialHandle: 'handle-refreshed',
      nextCredentialRef: hostRef('host-ref-refreshed'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-confirmed',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });

    expect(currentStore().profiles[0]).toMatchObject({
      environmentId: 'environment-confirmed',
      setupSource: 'paired',
      configurationState: 'configured',
      credentialRef: {
        kind: 'station-bearer',
        id: 'host-ref-refreshed',
      },
    });
    expect(connectionId).toBe('station-profile:kontour');
  });

  it('keeps the selected Station and its native binding when pairing a different Station', async () => {
    const { activeProfile, currentStore, storage } = storageWithKeyring();
    await storage.hydrate();
    await storage.authorizeActiveConnection('station-profile:kontour');
    const binding = storage.captureNativeRequestBinding(
      'station-profile:kontour',
      PROFILE_STORE.profiles[0].endpoint,
    );
    expect(binding).not.toBeNull();

    await storage.commitVerifiedPairing({
      connectionId: 'temporary-desktop-connection',
      name: 'Other Station',
      endpoint: 'https://other.example',
      credentialHandle: 'handle-other',
      nextCredentialRef: hostRef('host-ref-other'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-other',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });

    expect(currentStore().defaultProfile).toBe('kontour');
    expect(activeProfile()).toBe('kontour');
    expect(
      storage.captureNativeRequestBinding(
        'station-profile:kontour',
        PROFILE_STORE.profiles[0].endpoint,
      ),
    ).toEqual(binding);
    expect(
      storage.captureNativeRequestBinding(
        'station-profile:other-station',
        'https://other.example',
      ),
    ).toBeNull();
  });

  it('atomically selects the first paired Station and retains the exact client instance for cold authorization', async () => {
    const empty: StationProfileStore = {
      schemaVersion: 1,
      revision: 0,
      defaultProfile: null,
      profiles: [],
      projectProfiles: {},
    };
    const { calls, currentStore, storage } = storageWithKeyring({
      initialStore: empty,
      conflictOnceBeforeConfiguredWrite: (store) => ({
        ...store,
        revision: store.revision + 1,
        projectProfiles: { mobile: store.profiles[0].name },
      }),
    });
    await storage.hydrate();

    await storage.commitVerifiedPairing({
      connectionId: 'mobile-build-default-stable',
      name: 'Station stable',
      endpoint: 'https://station.example.test:8441',
      credentialHandle: 'handle-first-mobile',
      nextCredentialRef: hostRef('host-ref-first-mobile'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-stable',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });

    expect(currentStore()).toMatchObject({
      revision: 3,
      defaultProfile: 'station-stable',
      projectProfiles: { mobile: 'station-stable' },
      profiles: [
        {
          name: 'station-stable',
          configurationState: 'configured',
          clientInstanceId: CLIENT_INSTANCE_ID,
        },
      ],
    });
    await storage.hydrate();
    expect(await storage.authorizeDefaultProfile()).toBe(true);
    expect(calls.slice(-2)).toEqual([
      'station_profile_store_read',
      'station_profile_authorize_active',
    ]);
  });

  it('creates a collision-safe saved Station and first keyring reference from verified identity', async () => {
    const { credentials, currentStore, storage } = storageWithKeyring();
    await storage.hydrate();

    const connectionId = await storage.commitVerifiedPairing({
      connectionId: 'temporary-desktop-connection',
      name: 'Kontour',
      endpoint: 'https://desktop-kontour.example',
      credentialHandle: 'handle-hosted',
      nextCredentialRef: hostRef('host-ref-hosted'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-hosted',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });

    expect(currentStore().profiles.at(-1)).toMatchObject({
      name: 'kontour-2',
      endpoint: 'https://desktop-kontour.example',
      credentialRef: {
        kind: 'station-bearer',
        id: 'host-ref-hosted',
      },
      environmentId: 'environment-hosted',
    });
    expect(
      [...credentials.entries()].some(
        ([key, value]) =>
          key === 'station-bearer:host-ref-hosted' &&
          value === 'host-owned:handle-hosted',
      ),
    ).toBe(true);
    expect(connectionId).toBe('station-profile:kontour-2');
  });

  it('switches a second paired runtime to its persisted profile before identity, credential, and active updates', async () => {
    const { storage } = storageWithKeyring();
    await storage.hydrate();
    const store = new ConnectionStore({
      storage,
      credentialStorage: memoryAdapter(),
    });

    const firstTemporary = store.add(
      'Temporary first pairing',
      'https://desktop-one.example',
    );
    const firstId = await storage.commitVerifiedPairing({
      connectionId: firstTemporary.id,
      name: 'Desktop',
      endpoint: 'https://desktop-one.example',
      credentialHandle: 'handle-first',
      nextCredentialRef: hostRef('host-ref-first'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-desktop-one',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });
    expect(firstId).toBe('station-profile:desktop');
    expect(
      store.reconcileHandshake(firstId, {
        environmentId: 'environment-desktop-one',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      }),
    ).toMatchObject({
      id: firstId,
      credentialRef: { id: 'host-ref-first' },
    });
    store.setCredential(firstId, 'first-pairing-token');

    const secondTemporary = store.add(
      'Temporary second pairing',
      'https://desktop-two.example',
    );
    const secondId = await storage.commitVerifiedPairing({
      connectionId: secondTemporary.id,
      name: 'Desktop',
      endpoint: 'https://desktop-two.example',
      credentialHandle: 'handle-second',
      nextCredentialRef: hostRef('host-ref-second'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-desktop-two',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });
    expect(secondId).toBe('station-profile:desktop-2');
    expect(
      store.reconcileHandshake(secondId, {
        environmentId: 'environment-desktop-two',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      }),
    ).toMatchObject({ id: secondId });
    store.setCredential(secondId, 'second-pairing-token');
    store.setActive(secondId);

    expect(store.getActive()?.id).toBe(secondId);
    expect(store.getCredential(firstId)).toBe('first-pairing-token');
    expect(store.getCredential(secondId)).toBe('second-pairing-token');
    expect(store.getAll().map((connection) => connection.id)).toContain(
      secondId,
    );
    expect(store.getAll().map((connection) => connection.id)).not.toContain(
      secondTemporary.id,
    );
  });

  it('does not write a new keyring value when pending metadata cannot persist', async () => {
    const { credentials, storage } = storageWithKeyring({
      failProfileWrite: true,
    });
    await storage.hydrate();

    await expect(
      storage.commitVerifiedPairing({
        connectionId: 'station-profile:kontour',
        name: 'kontour',
        endpoint: 'http://127.0.0.1:3141',
        credentialHandle: 'handle-rotated',
        nextCredentialRef: hostRef('host-ref-rotated'),
        clientInstanceId: CLIENT_INSTANCE_ID,
        handshake: {
          environmentId: 'environment-confirmed',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        },
      }),
    ).rejects.toThrow('metadata was not saved');

    expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
  });

  it('does not leave a new profile or keyring account behind when creation cannot persist', async () => {
    const { credentials, currentStore, storage } = storageWithKeyring({
      failProfileWrite: true,
    });
    await storage.hydrate();

    await expect(
      storage.commitVerifiedPairing({
        connectionId: 'temporary-desktop-connection',
        name: 'home-media',
        endpoint: 'https://home-media.example',
        credentialHandle: 'handle-new',
        nextCredentialRef: hostRef('host-ref-new'),
        clientInstanceId: CLIENT_INSTANCE_ID,
        handshake: {
          environmentId: 'environment-home-media',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        },
      }),
    ).rejects.toThrow('metadata was not saved');

    expect(currentStore().profiles).toHaveLength(PROFILE_STORE.profiles.length);
    expect(credentials.has('station-bearer:environment-home-media')).toBe(
      false,
    );
  });

  it('reports cleanup failure after the new profile and keyring value are durable', async () => {
    const { credentials, currentStore, storage } = storageWithKeyring({
      failOldReferenceDelete: true,
    });
    await storage.hydrate();

    await expect(
      storage.commitVerifiedPairing({
        connectionId: 'station-profile:kontour',
        name: 'kontour',
        endpoint: 'http://127.0.0.1:3141',
        credentialHandle: 'handle-rotated',
        nextCredentialRef: { kind: 'station-bearer', id: 'rotated-token-ref' },
        clientInstanceId: CLIENT_INSTANCE_ID,
        handshake: {
          environmentId: 'environment-confirmed',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        },
      }),
    ).rejects.toThrow('unreferenced prior credential could not be removed');

    expect(currentStore().profiles[0]).toMatchObject({
      environmentId: 'environment-confirmed',
      credentialRef: { kind: 'station-bearer', id: 'rotated-token-ref' },
    });
    expect(credentials.get('station-bearer:kontour-token')).toBe('old-token');
    expect(credentials.get('station-bearer:rotated-token-ref')).toBe(
      'host-owned:handle-rotated',
    );
  });

  it('re-reads and merges an out-of-band CLI update after a CAS conflict', async () => {
    const { currentStore, storage } = storageWithKeyring({
      conflictOnceBeforeWrite: (store) => ({
        ...store,
        revision: store.revision + 1,
        defaultProfile: 'station.kontourai.io',
      }),
    });
    await storage.hydrate();

    await storage.commitVerifiedPairing({
      connectionId: 'station-profile:kontour',
      name: 'kontour',
      endpoint: 'http://127.0.0.1:3141',
      credentialHandle: 'handle-refreshed',
      nextCredentialRef: hostRef('host-ref-refreshed'),
      clientInstanceId: CLIENT_INSTANCE_ID,
      handshake: {
        environmentId: 'environment-confirmed',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      },
    });

    expect(currentStore()).toMatchObject({
      revision: 3,
      defaultProfile: 'station.kontourai.io',
    });
    expect(currentStore().profiles[0]).toMatchObject({
      environmentId: 'environment-confirmed',
    });
  });

  describe('secret-free relay route profiles (#2388)', () => {
    const relayInput = {
      name: 'home relay',
      endpoint: 'https://home-station.example',
      relayRoute: {
        brokerOrigin: 'https://broker.example',
        stationId: '11111111-1111-4111-8111-111111111111',
        enrollmentId: '22222222-2222-4222-8222-222222222222',
      },
    };

    it('projects a selectable native broker reference without browser Origin, secrets or direct HTTP', async () => {
      const { storage } = storageWithKeyring();
      await storage.hydrate();
      const changed = vi.fn();
      storage.subscribeRelayRouteProfiles(changed);

      const connectionId = await storage.saveRelayRouteProfile(relayInput);
      const profile = storage.getRelayRouteProfiles()[0];
      expect(connectionId).toBe('station-profile:home relay');
      expect(profile).toMatchObject({
        name: 'home relay',
        endpoint: 'https://home-station.example',
        configurationState: 'unconfigured',
        relayRoute: relayInput.relayRoute,
      });
      expect(profile.clientInstanceId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(storage.getRelayRouteProfiles()).toHaveLength(1);
      expect(changed).toHaveBeenCalled();
      expect(
        JSON.parse(storage.get('station-connect-connections') ?? '[]').map(
          (connection: { id: string }) => connection.id,
        ),
      ).toContain(connectionId);
      expect(() => savedConnectionFromStationProfile(profile)).toThrow(
        'host store revision',
      );
      const projected = JSON.parse(
        storage.get('station-connect-connections') ?? '[]',
      ).find((connection: SavedConnection) => connection.id === connectionId);
      expect(projected.nativeBrokerRoute).toMatchObject({
        routeVersion: 1,
        profileName: profile.name,
        brokerOrigin: relayInput.relayRoute.brokerOrigin,
      });
      expect(projected.nativeBrokerRoute.profileRevision).toBeGreaterThan(0);
      expect(projected.accessMethods[0].kind).toBe('native-broker');
      expect(projected.brokerRoute).toBeUndefined();
      expect(JSON.stringify(projected)).not.toContain('browserOrigin');
      expect(storage.get('station-connect-connections-active')).toBe(
        'station-profile:kontour',
      );
      expect(storage.selectProfileForProcess('home relay')).toBe(connectionId);
      expect(await storage.authorizeActiveConnection(connectionId, true)).toBe(
        false,
      );
      await expect(storage.makeDefault(connectionId)).rejects.toThrow(
        'Only a direct shared saved Station',
      );
    });

    it('edits and removes by exact profile revision while rejecting embedded trust keys', async () => {
      const { currentStore, storage } = storageWithKeyring();
      await storage.hydrate();
      const connectionId = await storage.saveRelayRouteProfile(relayInput);
      const original = storage.getRelayRouteProfiles()[0];

      const updatedId = await storage.saveRelayRouteProfile({
        ...relayInput,
        connectionId,
        expectedUpdatedAt: original.updatedAt,
        name: 'home relay edited',
        endpoint: 'https://home-v2.example',
      });
      expect(updatedId).toBe('station-profile:home relay edited');
      expect(currentStore().profiles.at(-1)).toMatchObject({
        name: 'home relay edited',
        endpoint: 'https://home-v2.example',
        relayRoute: relayInput.relayRoute,
        configurationState: 'unconfigured',
      });
      expect(currentStore().profiles.at(-1)?.clientInstanceId).toBe(
        original.clientInstanceId,
      );
      await expect(
        storage.saveRelayRouteProfile({
          ...relayInput,
          connectionId: updatedId,
          expectedUpdatedAt: storage.getRelayRouteProfiles()[0].updatedAt,
          relayRoute: {
            ...relayInput.relayRoute,
            signingKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
          } as typeof relayInput.relayRoute,
        }),
      ).rejects.toThrow('accept only broker origin');

      const edited = storage.getRelayRouteProfiles()[0];
      await storage.removeRelayRouteProfile(updatedId, edited.updatedAt);
      expect(storage.getRelayRouteProfiles()).toEqual([]);
      expect(currentStore().profiles.map((profile) => profile.name)).toEqual([
        'kontour',
        'station.kontourai.io',
      ]);
      await expect(
        storage.removeRelayRouteProfile(updatedId, edited.updatedAt),
      ).rejects.toThrow('changed; reopen it and retry');
    });

    it('keeps direct pairing from converting an inert relay route into an HTTP profile', async () => {
      const { currentStore, storage } = storageWithKeyring();
      await storage.hydrate();
      const connectionId = await storage.saveRelayRouteProfile(relayInput);

      await storage.commitVerifiedPairing({
        connectionId,
        name: relayInput.name,
        endpoint: relayInput.endpoint,
        credentialHandle: 'handle-direct-pairing',
        nextCredentialRef: hostRef('host-ref-direct-pairing'),
        clientInstanceId: CLIENT_INSTANCE_ID,
        handshake: {
          environmentId: '33333333-3333-4333-8333-333333333333',
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        },
      });

      expect(
        currentStore().profiles.find(
          (profile) => profile.name === relayInput.name,
        ),
      ).toMatchObject({
        endpoint: relayInput.endpoint,
        configurationState: 'unconfigured',
        relayRoute: relayInput.relayRoute,
      });
      expect(
        currentStore().profiles.find(
          (profile) =>
            profile.environmentId === '33333333-3333-4333-8333-333333333333',
        ),
      ).toMatchObject({
        setupSource: 'paired',
        configurationState: 'configured',
      });
    });

    it('refuses public insecure broker origins and stale edits', async () => {
      const { storage } = storageWithKeyring();
      await storage.hydrate();
      await expect(
        storage.saveRelayRouteProfile({
          ...relayInput,
          relayRoute: {
            ...relayInput.relayRoute,
            brokerOrigin: 'http://broker.example',
          },
        }),
      ).rejects.toThrow('HTTPS or strict loopback HTTP');
      const connectionId = await storage.saveRelayRouteProfile(relayInput);
      await expect(
        storage.saveRelayRouteProfile({
          ...relayInput,
          connectionId,
          expectedUpdatedAt: 0,
        }),
      ).rejects.toThrow('changed; reopen it and retry');
    });
  });

  describe('hasSavedProfiles', () => {
    it('is false before hydration and true once a store with profiles loads', async () => {
      const { storage } = storageWithProfileStore();
      expect(storage.hasSavedProfiles()).toBe(false);
      await storage.hydrate();
      expect(storage.hasSavedProfiles()).toBe(true);
    });

    it('stays false for a hydrated store with no profiles', async () => {
      const { storage } = storageWithProfileStore({
        schemaVersion: 1,
        revision: 0,
        defaultProfile: null,
        projectProfiles: {},
        profiles: [],
      });
      await storage.hydrate();
      expect(storage.hasSavedProfiles()).toBe(false);
    });
  });
});
