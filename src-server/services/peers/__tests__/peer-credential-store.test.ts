import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureStationHomeSchemaSync,
  readStationHomeSchemaVersion,
  STATION_HOME_SCHEMA_VERSION,
} from '@kontourai/station-shared/station-home-schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  PeerCredentialStore,
  type PeerCredentialStoreOptions,
} from '../peer-credential-store.js';

const homes: string[] = [];

function home(): string {
  const value = mkdtempSync(join(tmpdir(), 'station-peer-credentials-'));
  homes.push(value);
  return value;
}

function input(environmentId: string) {
  return {
    environmentId,
    apiBase: `https://${environmentId}.example.test`,
    scope: 'orchestration:read',
    credential: `credential-for-${environmentId}-0123456789abcdef`,
  };
}

function storedPeerFile(root: string): string {
  return join(root, 'security', 'peer-credentials.json');
}

async function corruptStoredPeer(
  root: string,
  mutate: (peer: Record<string, unknown>) => void,
): Promise<string> {
  const store = new PeerCredentialStore(root);
  await store.upsert(input('environment-existing'));
  const file = storedPeerFile(root);
  const document = JSON.parse(readFileSync(file, 'utf8')) as {
    peers: Array<Record<string, unknown>>;
  };
  mutate(document.peers[0]!);
  const bytes = `${JSON.stringify(document)}\n`;
  writeFileSync(file, bytes, 'utf8');
  return bytes;
}

afterEach(() => {
  for (const value of homes.splice(0)) {
    rmSync(value, { recursive: true, force: true });
  }
});

describe('PeerCredentialStore (station#1123 slice 2)', () => {
  test.skipIf(process.platform === 'win32')(
    'reopens the peer store after a migration with home, directory and file modes preserved',
    async () => {
      const root = home();
      ensureStationHomeSchemaSync(root);
      const peer = input('environment-migration');
      const before = new PeerCredentialStore(root);
      await before.upsert(peer);

      const dataDir = join(root, 'data');
      const nested = join(dataDir, 'nested');
      const file = join(nested, 'example');
      mkdirSync(nested, { recursive: true });
      chmodSync(dataDir, 0o750);
      chmodSync(nested, 0o710);
      writeFileSync(file, 'keep', { mode: 0o640 });
      const outside = home();
      chmodSync(outside, 0o751);
      symlinkSync(outside, join(root, 'outside-link'));

      const paths = [
        '',
        'security',
        'security/peer-credentials.json',
        'data',
        'data/nested',
        'data/nested/example',
      ];
      const modes = () =>
        paths.map((path) => lstatSync(join(root, path)).mode & 0o777);
      const expectedModes = modes();
      const targetVersion = STATION_HOME_SCHEMA_VERSION + 1;
      ensureStationHomeSchemaSync(root, {
        targetVersion,
        migrations: [
          { fromVersion: STATION_HOME_SCHEMA_VERSION, migrate: () => {} },
        ],
      });

      expect(readStationHomeSchemaVersion(root)).toBe(targetVersion);
      expect(
        new PeerCredentialStore(root).get(peer.environmentId),
      ).toMatchObject(peer);
      expect(modes()).toEqual(expectedModes);
      expect(lstatSync(join(root, 'outside-link')).isSymbolicLink()).toBe(true);
      expect(lstatSync(outside).mode & 0o777).toBe(0o751);
    },
  );

  test('the last peer cannot be removed and re-added under a reviewed revision, even after restart and clock rollback', async () => {
    const root = home();
    const peer = input('studio');
    const first = await new PeerCredentialStore(root).upsert(peer);
    const file = storedPeerFile(root);
    // An existing store can predate the document-level revision.
    const old = JSON.parse(readFileSync(file, 'utf8'));
    delete old.lastUpdatedAt;
    writeFileSync(file, JSON.stringify(old));
    const remover = new PeerCredentialStore(root);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(first.updatedAt);
    try {
      expect(await remover.remove(peer.environmentId)).toBe(true);
      expect(readFileSync(file, 'utf8')).not.toContain(peer.environmentId);
      const sameTick = await new PeerCredentialStore(root).upsert(peer);
      expect(sameTick.updatedAt).toBeGreaterThan(first.updatedAt);
      expect(await remover.remove(peer.environmentId)).toBe(true);
      clock.mockReturnValue(first.updatedAt - 60_000);
      const later = await new PeerCredentialStore(root).upsert(peer);
      expect(later.updatedAt).toBeGreaterThan(sameTick.updatedAt);
      expect(remover.list()).toEqual([later]);
    } finally {
      clock.mockRestore();
    }
  });

  test('round-trips a peer credential atomically with private file/directory permissions', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);

    const record = await store.upsert({
      environmentId: 'environment-peer-b',
      apiBase: 'https://box-b.example.test:3141',
      scope: 'orchestration:read orchestration:operate',
      credential: 'peer-bearer-credential-0123456789abcdef',
      label: 'box-b',
    });

    expect(record).toEqual({
      environmentId: 'environment-peer-b',
      apiBase: 'https://box-b.example.test:3141',
      scope: 'orchestration:read orchestration:operate',
      label: 'box-b',
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    });
    // The secret never appears in the returned summary.
    expect(record).not.toHaveProperty('credential');

    const file = join(root, 'security', 'peer-credentials.json');
    // The secret is stored in plaintext; only the private file mode protects it.
    expect(readFileSync(file, 'utf8')).toContain(
      'peer-bearer-credential-0123456789abcdef',
    );
    if (process.platform !== 'win32') {
      expect(lstatSync(file).mode & 0o777).toBe(0o600);
      expect(lstatSync(join(root, 'security')).mode & 0o777).toBe(0o700);
    }

    // A fresh store instance (simulating a process restart) reads the same
    // record back, list() still redacted, get() still returns the secret.
    const reopened = new PeerCredentialStore(root);
    expect(reopened.list()).toEqual([record]);
    expect(reopened.get('environment-peer-b')).toEqual({
      ...record,
      credential: 'peer-bearer-credential-0123456789abcdef',
    });
    expect(reopened.get('environment-does-not-exist')).toBeNull();
  });

  test('normalizes a padded new label before it is persisted', async () => {
    const root = home();
    const record = await new PeerCredentialStore(root).upsert({
      ...input('environment-peer-b'),
      label: '  peer b  ',
    });

    expect(record.label).toBe('peer b');
    expect(readFileSync(storedPeerFile(root), 'utf8')).toContain(
      '"label":"peer b"',
    );
  });

  test('list() never includes the credential even across multiple peers', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    await store.upsert({
      environmentId: 'environment-a',
      apiBase: 'https://a.example.test',
      scope: 'orchestration:read',
      credential: 'credential-for-a-0123456789abcdef',
    });
    await store.upsert({
      environmentId: 'environment-b',
      apiBase: 'https://b.example.test',
      scope: 'orchestration:read orchestration:operate',
      credential: 'credential-for-b-0123456789abcdef',
    });

    const listed = store.list();
    expect(listed).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toMatch(/credential-for-(a|b)/);
  });

  test('upsert on an existing environmentId replaces the record and preserves createdAt', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    const first = await store.upsert({
      environmentId: 'environment-peer-b',
      apiBase: 'https://box-b.example.test',
      scope: 'orchestration:read',
      credential: 'first-credential-0123456789abcdef',
    });
    const second = await store.upsert({
      environmentId: 'environment-peer-b',
      apiBase: 'https://box-b.example.test:4000',
      scope: 'orchestration:read orchestration:operate',
      credential: 'second-credential-0123456789abcdef',
      label: 'box-b (renamed)',
    });

    expect(store.list()).toHaveLength(1);
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.apiBase).toBe('https://box-b.example.test:4000');
    expect(second.scope).toBe('orchestration:read orchestration:operate');
    expect(second.label).toBe('box-b (renamed)');
    expect(store.get('environment-peer-b')?.credential).toBe(
      'second-credential-0123456789abcdef',
    );
  });

  test('remove() deletes an existing record and is idempotent-honest about it', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    await store.upsert({
      environmentId: 'environment-peer-b',
      apiBase: 'https://box-b.example.test',
      scope: 'orchestration:read',
      credential: 'credential-0123456789abcdef',
    });

    expect(await store.remove('environment-peer-b')).toBe(true);
    expect(store.list()).toEqual([]);
    expect(await store.remove('environment-peer-b')).toBe(false);
  });

  test.each([
    ['returns false', () => false],
    [
      'throws',
      () => {
        throw new Error('revoked');
      },
    ],
  ])(
    'rejects an authorizer that %s under the mutation lock without changing peer bytes',
    async (_label, authorize) => {
      const root = home();
      const store = new PeerCredentialStore(root);
      await store.upsert(input('environment-existing'));
      const file = storedPeerFile(root);
      const before = readFileSync(file, 'utf8');

      await expect(
        store.upsert(input('environment-new'), authorize),
      ).rejects.toThrow('Peer credential mutation is not authorized');
      await expect(
        store.remove('environment-existing', authorize),
      ).rejects.toThrow('Peer credential mutation is not authorized');

      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(
        new PeerCredentialStore(root).get('environment-existing'),
      ).not.toBeNull();
      expect(new PeerCredentialStore(root).get('environment-new')).toBeNull();
    },
  );

  test.each([
    ['false', false],
    ['null', null],
  ])(
    'rejects an explicitly supplied non-function %s guard without persisting a peer',
    async (_label, authorize) => {
      const root = home();
      const store = new PeerCredentialStore(root);

      await expect(
        store.upsert(
          input('environment-not-authorized'),
          authorize as unknown as () => boolean,
        ),
      ).rejects.toThrow('Peer credential mutation is not authorized');

      expect(store.list()).toEqual([]);
      expect(existsSync(storedPeerFile(root))).toBe(false);
    },
  );

  test('re-reads under the mutation lock so a stale upsert cannot restore a removed credential', async () => {
    const root = home();
    const original = new PeerCredentialStore(root);
    await original.upsert(input('environment-removed'));
    const remover = new PeerCredentialStore(root);
    let secondMutationStarted = false;
    const stale = new PeerCredentialStore(root, {
      acquireMutationLock: async () => {
        if (!secondMutationStarted) {
          secondMutationStarted = true;
          expect(await remover.remove('environment-removed')).toBe(true);
        }
        return () => {};
      },
    });

    await stale.upsert(input('environment-new'));

    const reopened = new PeerCredentialStore(root);
    expect(reopened.get('environment-removed')).toBeNull();
    expect(reopened.list().map((record) => record.environmentId)).toEqual([
      'environment-new',
    ]);
  });

  test('retains distinct peer credentials when two mutations begin from the same earlier document', async () => {
    const root = home();
    const second = new PeerCredentialStore(root);
    let secondMutationStarted = false;
    const first = new PeerCredentialStore(root, {
      acquireMutationLock: async () => {
        if (!secondMutationStarted) {
          secondMutationStarted = true;
          await second.upsert(input('environment-second'));
        }
        return () => {};
      },
    });

    await first.upsert(input('environment-first'));

    expect(
      new PeerCredentialStore(root)
        .list()
        .map((record) => record.environmentId)
        .sort(),
    ).toEqual(['environment-first', 'environment-second']);
  });

  test('refuses an unavailable mutation lock without changing an existing credential document', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    await store.upsert(input('environment-existing'));
    const file = join(root, 'security', 'peer-credentials.json');
    const before = readFileSync(file, 'utf8');
    const locked = new PeerCredentialStore(root, {
      acquireMutationLock: (() => {
        throw new Error('peer-credential mutation lock is held');
      }) satisfies NonNullable<
        PeerCredentialStoreOptions['acquireMutationLock']
      >,
    });

    await expect(locked.upsert(input('environment-new'))).rejects.toThrow(
      'peer-credential mutation lock is held',
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  test('fails loudly on corrupt bytes and never replaces them during a mutation', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    const file = join(root, 'security', 'peer-credentials.json');
    const corrupt = '{ unreadable';
    // The store only looks here, and makes no folder for that.
    mkdirSync(join(root, 'security'), { mode: 0o700 });
    writeFileSync(file, corrupt, 'utf8');

    await expect(store.upsert(input('environment-new'))).rejects.toThrow();
    expect(readFileSync(file, 'utf8')).toBe(corrupt);
    expect(existsSync(`${file}.mutation`)).toBe(false);
  });

  test.each([
    [
      'missing createdAt',
      (peer: Record<string, unknown>) => delete peer.createdAt,
    ],
    [
      'string updatedAt',
      (peer: Record<string, unknown>) => {
        peer.updatedAt = 'not-a-number';
      },
    ],
    [
      'null timestamp, the JSON representation of non-finite values',
      (peer: Record<string, unknown>) => {
        peer.createdAt = null;
      },
    ],
    ['missing label', (peer: Record<string, unknown>) => delete peer.label],
    [
      'padded label',
      (peer: Record<string, unknown>) => {
        peer.label = ' peer label ';
      },
    ],
    [
      'padded environmentId',
      (peer: Record<string, unknown>) => {
        peer.environmentId = ' environment-existing ';
      },
    ],
    [
      'noncanonical apiBase',
      (peer: Record<string, unknown>) => {
        peer.apiBase = 'https://environment-existing.example.test/';
      },
    ],
  ])(
    'rejects persisted records with %s without rewriting their bytes',
    async (_label, mutate) => {
      const root = home();
      const bytes = await corruptStoredPeer(root, mutate);
      const file = storedPeerFile(root);

      expect(() => new PeerCredentialStore(root)).toThrow();
      expect(readFileSync(file, 'utf8')).toBe(bytes);
    },
  );

  test.each(['NaN', 'Infinity'])(
    'rejects invalid JSON non-finite timestamp literal %s without mutation',
    async (literal) => {
      const root = home();
      const original = await corruptStoredPeer(root, (peer) => {
        peer.createdAt = 1;
      });
      const bytes = original.replace('"createdAt":1', `"createdAt":${literal}`);
      const file = storedPeerFile(root);
      writeFileSync(file, bytes, 'utf8');

      expect(() => new PeerCredentialStore(root)).toThrow();
      expect(readFileSync(file, 'utf8')).toBe(bytes);
    },
  );

  test('refuses corrupt persisted timestamps on list and mutation without a lock or write-back', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    const bytes = await corruptStoredPeer(root, (peer) => {
      delete peer.updatedAt;
    });
    const file = storedPeerFile(root);

    expect(() => store.list()).toThrow('Peer updatedAt is invalid');
    await expect(store.upsert(input('environment-new'))).rejects.toThrow(
      'Peer updatedAt is invalid',
    );
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(existsSync(`${file}.mutation`)).toBe(false);
  });

  test('refuses a padded persisted label on construction, list, and mutation without write-back', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    const bytes = await corruptStoredPeer(root, (peer) => {
      peer.label = ' peer label ';
    });
    const file = storedPeerFile(root);

    expect(() => new PeerCredentialStore(root)).toThrow(
      'Peer label is invalid',
    );
    expect(() => store.list()).toThrow('Peer label is invalid');
    await expect(store.upsert(input('environment-new'))).rejects.toThrow(
      'Peer label is invalid',
    );
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(existsSync(`${file}.mutation`)).toBe(false);
  });

  test.each([
    [
      'write',
      {
        writeFileSync: () => {
          throw new Error('injected write failure');
        },
      },
      'injected write failure',
    ],
    [
      'file sync',
      {
        fsyncSync: () => {
          throw new Error('injected file sync failure');
        },
      },
      'injected file sync failure',
    ],
    [
      'close',
      {
        closeSync: (descriptor) => {
          closeSync(descriptor);
          throw new Error('injected close failure');
        },
      },
      'injected close failure',
    ],
    [
      'rename',
      {
        renameSync: () => {
          throw new Error('injected rename failure');
        },
      },
      'injected rename failure',
    ],
  ] satisfies Array<
    [string, NonNullable<PeerCredentialStoreOptions['writeOperations']>, string]
  >)(
    'preserves the primary %s failure and cleans temporary mutation state',
    async (_operation, writeOperations, failure) => {
      const root = home();
      const existing = new PeerCredentialStore(root);
      await existing.upsert(input('environment-existing'));
      const file = join(root, 'security', 'peer-credentials.json');
      const before = readFileSync(file, 'utf8');
      const failing = new PeerCredentialStore(root, { writeOperations });

      await expect(failing.upsert(input('environment-new'))).rejects.toThrow(
        failure,
      );
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(readdirSync(join(root, 'security'))).not.toContain(
        expect.stringMatching(/\.tmp$/),
      );
      expect(existsSync(`${file}.mutation`)).toBe(false);
    },
  );

  test('returns a usable credential after post-rename parent sync failure', async () => {
    const root = home();
    const faulting = new PeerCredentialStore(root, {
      writeOperations: {
        fsyncDirectorySync: () => {
          throw new Error('injected parent sync failure');
        },
      },
    });

    const saved = await faulting.upsert(input('environment-parent-sync'));
    expect(
      new PeerCredentialStore(root).get(saved.environmentId)?.credential,
    ).toBe('credential-for-environment-parent-sync-0123456789abcdef');
  });

  test('returns a successful remove after post-rename cleanup failure', async () => {
    const root = home();
    const original = new PeerCredentialStore(root);
    await original.upsert(input('environment-cleanup'));
    const faulting = new PeerCredentialStore(root, {
      writeOperations: {
        rmSync: () => {
          throw new Error('injected cleanup failure');
        },
      },
    });

    expect(await faulting.remove('environment-cleanup')).toBe(true);
    expect(new PeerCredentialStore(root).get('environment-cleanup')).toBeNull();
    expect(
      existsSync(`${join(root, 'security', 'peer-credentials.json')}.mutation`),
    ).toBe(false);
  });

  test('rejects an invalid apiBase (not a bare http(s) origin)', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    for (const apiBase of [
      'not a url',
      'ftp://box-b.example.test',
      'https://box-b.example.test/some/path',
      'https://user:pass@box-b.example.test',
    ]) {
      await expect(
        store.upsert({
          environmentId: 'environment-peer-b',
          apiBase,
          scope: 'orchestration:read',
          credential: 'credential-0123456789abcdef',
        }),
      ).rejects.toThrow();
    }
  });

  test('rejects an unparseable pairing scope string', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    await expect(
      store.upsert({
        environmentId: 'environment-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'not-a-real-scope',
        credential: 'credential-0123456789abcdef',
      }),
    ).rejects.toThrow();
  });

  test('rejects a too-short or empty credential', async () => {
    const root = home();
    const store = new PeerCredentialStore(root);
    for (const credential of ['', 'short']) {
      await expect(
        store.upsert({
          environmentId: 'environment-peer-b',
          apiBase: 'https://box-b.example.test',
          scope: 'orchestration:read',
          credential,
        }),
      ).rejects.toThrow();
    }
  });
});
