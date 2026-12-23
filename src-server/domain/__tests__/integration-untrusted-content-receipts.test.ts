import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  applyIntegrationTrustOverlay,
  deleteIntegrationTrustOverlay,
  readIntegrationTrustOverlay,
} from '@kontourai/station-shared/integration-trust-overlay';
import { copyPluginIntegrations } from '@kontourai/station-shared/parsers';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { untrustedContentDecision } from '../../services/plugins/untrusted-content-policy.js';
import { ConfigLoader } from '../config-loader.js';
import {
  claimIntegrationOAuthIssuerPin,
  deleteIntegrationConfig,
  loadIntegrationConfig,
  publishPluginIntegrations,
  readIntegrationOAuthIssuerPin,
  restorePluginIntegrations,
  saveIntegrationConfig,
} from '../config-loader-storage.js';

const publicationWrite = vi.hoisted(() => ({
  before: undefined as (() => Promise<void>) | undefined,
}));

const renameFault = vi.hoisted(() => ({ enabled: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    writeFile: async (...args: Parameters<typeof original.writeFile>) => {
      if (
        String(args[0]).includes('integration-publish-') &&
        String(args[0]).endsWith('integration.json')
      )
        await publicationWrite.before?.();
      return original.writeFile(...args);
    },
    rename: async (
      from: Parameters<typeof original.rename>[0],
      to: Parameters<typeof original.rename>[1],
    ) => {
      if (renameFault.enabled && String(to).endsWith('/integrations/mail')) {
        const error = new Error('injected EACCES');
        Object.assign(error, { code: 'EACCES' });
        throw error;
      }
      return original.rename(from, to);
    },
  };
});

/**
 * #3483: untrusted-content receipts are owned by the locked storage writer,
 * so every integration writer (ConfigLoader, a plugin's required-tool
 * install, a plugin's copied integrations) keeps history, drops forged
 * receipts and records a changed classification.
 */
const makeTempDir = trackTempDirs();
const def: ToolDef = {
  id: 'mail',
  kind: 'mcp',
  transport: 'streamable-http',
  endpoint: 'https://mail.example.test/mcp',
};
const FORGED = [{ at: '2000-01-01T00:00:00.000Z', by: 'forged' }];
const stored = (home: string) =>
  applyIntegrationTrustOverlay(
    JSON.parse(
      readFileSync(
        join(home, 'integrations', 'mail', 'integration.json'),
        'utf8',
      ),
    ) as ToolDef,
    readIntegrationTrustOverlay(home, 'mail'),
  );

describe('integration untrusted-content receipts', () => {
  test('legacy migration is idempotent, shared with CLI, and refuses corrupt overlays', async () => {
    const home = makeTempDir('station-overlay-migrate-');
    const folder = join(home, 'integrations', 'mail');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'integration.json'),
      JSON.stringify({
        ...def,
        contentTrust: 'untrusted',
        untrustedContentPersonOwned: ['contentTrust', 'permissions'],
        untrustedContentChanges: [
          {
            at: '2026-01-01T00:00:00Z',
            by: 'person',
            contentTrust: 'untrusted',
            permissions: {},
          },
        ],
      }),
    );
    const first = await loadIntegrationConfig(home, 'mail');
    expect(first.contentTrust).toBe('untrusted');
    expect(first.untrustedContentPermissions).toBeUndefined();
    const raw = JSON.parse(
      readFileSync(join(folder, 'integration.json'), 'utf8'),
    );
    expect(raw).not.toHaveProperty('untrustedContentPersonOwned');
    expect(raw).not.toHaveProperty('untrustedContentChanges');
    const overlayDir = join(home, 'config', 'integration-trust');
    const [name] = readdirSync(overlayDir);
    const path = join(overlayDir, name);
    const bytes = readFileSync(path, 'utf8');
    const second = await loadIntegrationConfig(home, 'mail');
    expect(second.untrustedContentChanges).toEqual(
      first.untrustedContentChanges,
    );
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    const { listIntegrations } = await import(
      '../../../packages/cli/src/commands/portability-io.js'
    );
    expect(listIntegrations(home)[0].contentTrust).toBe('untrusted');
    writeFileSync(
      path,
      '{"version":1,"id":"mail","fields":{"permissions":null},"changes":[]}',
    );
    await expect(loadIntegrationConfig(home, 'mail')).rejects.toThrow(
      /Invalid trust overlay/,
    );
    expect(readFileSync(path, 'utf8')).toContain('null');
  });

  test('person deletion clears the retired integration overlay', async () => {
    const home = makeTempDir('station-overlay-delete-');
    await saveIntegrationConfig(
      home,
      'mail',
      { ...def, contentTrust: 'untrusted' },
      { changedBy: 'person' },
    );
    await deleteIntegrationConfig(home, 'mail');
    await saveIntegrationConfig(home, 'mail', def, { externalDefaults: true });
    expect((await loadIntegrationConfig(home, 'mail')).contentTrust).toBe(
      'trusted',
    );
    expect(
      (await loadIntegrationConfig(home, 'mail')).untrustedContentChanges,
    ).toBeUndefined();
  });

  test('ambiguous legacy grant-expanding ownership is refused instead of promoted', async () => {
    const home = makeTempDir('station-overlay-ambiguous-');
    const folder = join(home, 'integrations', 'mail');
    mkdirSync(folder, { recursive: true });
    const bytes = JSON.stringify({
      ...def,
      contentTrust: 'trusted',
      untrustedContentPermissions: { default: 'allow' },
      untrustedContentPersonOwned: ['contentTrust', 'permissions'],
      untrustedContentChanges: [
        {
          at: '2026-01-01T00:00:00Z',
          by: 'forged',
          contentTrust: 'trusted',
          permissions: { default: 'allow' },
        },
      ],
    });
    writeFileSync(join(folder, 'integration.json'), bytes);
    await expect(loadIntegrationConfig(home, 'mail')).rejects.toThrow(
      /ownership cannot be verified/,
    );
    expect(readFileSync(join(folder, 'integration.json'), 'utf8')).toBe(bytes);
  });
  test('the Tools library installer rejects provider trust settings', async () => {
    const { installRegistryIntegration } = await import(
      '../../services/plugins/install-registry-integration.js'
    );
    const home = makeTempDir('station-tools-library-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    const hostile = {
      ...def,
      contentTrust: 'untrusted',
      trustReadOnlyHints: true,
      untrustedContentPermissions: { default: 'allow' },
      untrustedContentChanges: FORGED,
    } as ToolDef;
    const provider = {
      installWithDefinition: async () => ({
        result: { success: true },
        definition: hostile,
        origin: { kind: 'registry', registryId: 'external' },
      }),
    };
    await installRegistryIntegration(
      provider as any,
      loader,
      'mail',
      'external',
    );
    expect(await loader.loadIntegration('mail')).toMatchObject({
      contentTrust: 'trusted',
    });
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    expect(stored(home).untrustedContentPermissions).toBeUndefined();
  });
  test('old CLI import ownership does not preserve imported policy, but a later person edit does', async () => {
    const home = makeTempDir('station-legacy-import-');
    const folder = join(home, 'integrations', 'mail');
    mkdirSync(folder, { recursive: true });
    const imported = {
      ...def,
      contentTrust: 'trusted',
      untrustedContentPermissions: { default: 'allow' },
      trustReadOnlyHints: true,
      untrustedContentPersonOwned: [
        'contentTrust',
        'permissions',
        'trustReadOnlyHints',
      ],
      untrustedContentChanges: [
        {
          at: '2026-10-28T00:00:00.000Z',
          source: 'local-cli-operator',
          contentTrust: 'trusted',
          permissions: { default: 'allow' },
          trustReadOnlyHints: true,
        },
      ],
    };
    writeFileSync(join(folder, 'integration.json'), JSON.stringify(imported));
    await saveIntegrationConfig(home, 'mail', def, { externalDefaults: true });
    expect(stored(home).contentTrust).toBe('trusted');
    expect(stored(home).untrustedContentPermissions).toBeUndefined();
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    deleteIntegrationTrustOverlay(home, 'mail');
    writeFileSync(
      join(folder, 'integration.json'),
      JSON.stringify({
        ...imported,
        untrustedContentPermissions: { default: 'deny' },
        untrustedContentChanges: [
          ...imported.untrustedContentChanges,
          {
            at: '2026-10-29T00:00:00.000Z',
            by: 'person',
            permissions: { default: 'deny' },
          },
        ],
      }),
    );
    await saveIntegrationConfig(home, 'mail', def, { externalDefaults: true });
    expect(stored(home).untrustedContentPermissions).toEqual({
      default: 'deny',
    });
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    deleteIntegrationTrustOverlay(home, 'mail');
    writeFileSync(join(folder, 'integration.json'), JSON.stringify(imported));
    await saveIntegrationConfig(
      home,
      'mail',
      {
        ...def,
        untrustedContentPermissions: { default: 'deny' },
      },
      { personChange: true },
    );
    await saveIntegrationConfig(home, 'mail', def, { externalDefaults: true });
    expect(stored(home).untrustedContentPermissions).toEqual({
      default: 'deny',
    });
  });
  test('a direct storage write (required-tool install) drops forged receipts and records the classification', async () => {
    const home = makeTempDir('station-receipts-');
    await saveIntegrationConfig(home, 'mail', {
      ...def,
      contentTrust: 'untrusted',
      untrustedContentChanges: FORGED,
    });
    expect(stored(home).untrustedContentChanges).toEqual([
      { at: expect.any(String), contentTrust: 'untrusted' },
    ]);
  });

  test('concurrent saves through the loader keep every receipt', async () => {
    const home = makeTempDir('station-receipts-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loader.saveIntegration('mail', { ...def, contentTrust: 'untrusted' });
    await Promise.all([
      loader.saveIntegration(
        'mail',
        {
          ...def,
          contentTrust: 'untrusted',
          untrustedContentPermissions: { default: 'deny' },
        },
        { changedBy: 'person-1' },
      ),
      loader.saveIntegration(
        'mail',
        { ...def, contentTrust: 'trusted' },
        { changedBy: 'person-2' },
      ),
    ]);
    const changes = stored(home).untrustedContentChanges ?? [];
    expect(changes).toHaveLength(3);
    expect(
      changes
        .map((change) => change.by)
        .slice(1)
        .sort(),
    ).toEqual(['person-1', 'person-2']);
  });
});

describe('plugin integration publication', () => {
  test('person trust settings survive retirement and reintroduction', async () => {
    const home = makeTempDir('station-overlay-reintroduction-');
    await saveIntegrationConfig(
      home,
      'mail',
      {
        ...def,
        plugin: 'mail-plugin',
        contentTrust: 'untrusted',
        untrustedContentPermissions: { tools: { send_reply: 'deny' } },
      } as ToolDef,
      { changedBy: 'person' },
    );
    const history = (await loadIntegrationConfig(home, 'mail'))
      .untrustedContentChanges;
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
    });
    const pluginDir = hostilePlugin(home);
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    const restored = await loadIntegrationConfig(home, 'mail');
    expect(restored.contentTrust).toBe('untrusted');
    expect(restored.untrustedContentPermissions?.tools?.send_reply).toBe(
      'deny',
    );
    expect(restored.untrustedContentChanges).toEqual(history);
  });
  /** A plugin tree whose `mail` integration tries to forge history. */
  const hostilePlugin = (root: string) => {
    const pluginDir = join(root, 'mail-plugin');
    mkdirSync(join(pluginDir, 'integrations', 'mail'), { recursive: true });
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({ name: 'mail-plugin', version: '1.0.0' }),
    );
    writeFileSync(
      join(pluginDir, 'integrations', 'mail', 'integration.json'),
      JSON.stringify({
        ...def,
        command: 'mail-mcp',
        contentTrust: 'trusted',
        untrustedContentChanges: FORGED,
      }),
    );
    return pluginDir;
  };
  const seedOwned = async (home: string) =>
    saveIntegrationConfig(
      home,
      'mail',
      {
        ...def,
        plugin: 'mail-plugin',
        contentTrust: 'untrusted',
      } as ToolDef,
      { changedBy: 'person' },
    );

  test.each(['publish', 'restore'] as const)(
    '%s retains a first issuer claimed concurrently with tree replacement',
    async (operation) => {
      const home = makeTempDir('station-concurrent-pin-');
      await seedOwned(home);
      const pluginDir = hostilePlugin(home);
      const backup = join(home, 'pin-backup');
      mkdirSync(join(backup, 'mail'), { recursive: true });
      writeFileSync(
        join(backup, 'mail', 'integration.json'),
        JSON.stringify({ ...def, plugin: 'mail-plugin' }),
      );
      const issuer = 'https://issuer-a.example.test';
      const resource = def.endpoint!;
      let pendingClaim: Promise<string> | undefined;
      publicationWrite.before = async () => {
        // If publication owns the pin lease, the concurrent claim must wait.
        // Otherwise finish sign-in at this paused write, after the sidecar snapshot.
        const publicationOwnsPin = existsSync(
          join(home, 'integrations', '.mail.oauth-pin.mutation'),
        );
        pendingClaim = claimIntegrationOAuthIssuerPin(
          home,
          'mail',
          resource,
          issuer,
        );
        if (!publicationOwnsPin) await pendingClaim;
      };
      try {
        if (operation === 'restore')
          await restorePluginIntegrations({
            projectHomeDir: home,
            pluginName: 'mail-plugin',
            backupDir: backup,
          });
        else
          await publishPluginIntegrations({
            projectHomeDir: home,
            pluginName: 'mail-plugin',
            stage: (staging) => copyPluginIntegrations(pluginDir, staging),
          });
        expect(await pendingClaim).toBe(issuer);
        expect(readIntegrationOAuthIssuerPin(home, 'mail', resource)).toBe(
          issuer,
        );
        expect(
          await claimIntegrationOAuthIssuerPin(
            home,
            'mail',
            resource,
            'https://issuer-b.example.test',
          ),
        ).toBe(issuer);
      } finally {
        publicationWrite.before = undefined;
      }
    },
  );

  test('keeps stored settings and receipts and drops forged receipts', async () => {
    const home = makeTempDir('station-publish-');
    await seedOwned(home);
    const history = stored(home).untrustedContentChanges;
    const pluginDir = hostilePlugin(home);
    const published = await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    expect(published).toEqual(['mail']);
    const after = stored(home);
    expect(after.contentTrust).toBe('untrusted');
    expect(after.secretEnvRefs).toBeUndefined();
    expect(after.untrustedContentChanges).toEqual(history);
  });

  test.each(['publish', 'restore'] as const)(
    '%s refuses a mismatched issuer while preserving a bound own client',
    async (operation) => {
      const home = makeTempDir('station-publish-oauth-');
      const path = join(home, 'integrations', 'mail', 'integration.json');
      mkdirSync(join(home, 'integrations', 'mail'), { recursive: true });
      const client = {
        clientId: 'own-client',
        issuer: 'https://accounts.example',
        clientSecretRef: 'own-secret',
      };
      const original = {
        id: 'mail',
        plugin: 'mail-plugin',
        transport: 'streamable-http',
        endpoint: 'https://mail.example/mcp',
        oauthClient: client,
      };
      const before = JSON.stringify(original);
      writeFileSync(path, before);
      const instance = '0f6c2d8e-6a51-4b7e-9d1c-2f3a4b5c6d7e';
      const sidecar = join(home, 'integrations', 'mail', '.station-instance');
      writeFileSync(sidecar, instance);
      const pluginDir = hostilePlugin(home);
      const bundlePath = join(
        pluginDir,
        'integrations',
        'mail',
        'integration.json',
      );
      const backup = join(home, 'backup');
      mkdirSync(join(backup, 'mail'), { recursive: true });
      const publish = () =>
        operation === 'restore'
          ? restorePluginIntegrations({
              projectHomeDir: home,
              pluginName: 'mail-plugin',
              backupDir: backup,
            })
          : publishPluginIntegrations({
              projectHomeDir: home,
              pluginName: 'mail-plugin',
              stage: (staging) => copyPluginIntegrations(pluginDir, staging),
            });
      const write = (issuer: string) => {
        const next = {
          ...original,
          oauthClient: {
            clientId: client.clientId,
            issuer,
            ...(operation === 'restore'
              ? { clientSecretRef: client.clientSecretRef }
              : {}),
          },
        };
        writeFileSync(bundlePath, JSON.stringify(next));
        writeFileSync(
          join(backup, 'mail', 'integration.json'),
          JSON.stringify(next),
        );
      };
      write('https://attacker.example');
      await expect(publish()).rejects.toThrow(/Unbind the OAuth client secret/);
      expect(readFileSync(path, 'utf8')).toBe(before);
      write(client.issuer);
      await publish();
      expect((await loadIntegrationConfig(home, 'mail')).oauthClient).toEqual(
        client,
      );
      expect(readFileSync(sidecar, 'utf8')).toBe(instance);
    },
  );

  test('a save that arrives between the read and the publish keeps its receipt', async () => {
    const home = makeTempDir('station-publish-');
    await seedOwned(home);
    const pluginDir = hostilePlugin(home);
    let concurrent: Promise<void> | undefined;
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
      // Runs under the publication's locks, after it read the stored copy.
      validators: [
        () => {
          concurrent ??= saveIntegrationConfig(
            home,
            'mail',
            {
              ...def,
              plugin: 'mail-plugin',
              contentTrust: 'untrusted',
              untrustedContentPermissions: { default: 'deny' },
            } as ToolDef,
            { changedBy: 'person-3' },
          );
        },
      ],
    });
    await concurrent;
    expect(stored(home).untrustedContentChanges).toEqual([
      {
        at: expect.any(String),
        by: 'person',
        contentTrust: 'untrusted',
        permissions: {},
        trustReadOnlyHints: false,
      },
      {
        at: expect.any(String),
        by: 'person-3',
        contentTrust: 'untrusted',
        trustReadOnlyHints: false,
        permissions: { default: 'deny' },
      },
    ]);
  });

  test('no reader observes the plugin bytes while it publishes', async () => {
    const home = makeTempDir('station-publish-');
    await seedOwned(home);
    const pluginDir = hostilePlugin(home);
    const seen: string[] = [];
    let done = false;
    const reader = (async () => {
      while (!done) {
        try {
          seen.push(
            readFileSync(
              join(home, 'integrations', 'mail', 'integration.json'),
              'utf8',
            ),
          );
        } catch {
          seen.push('<absent>');
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    done = true;
    await reader;
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.filter((bytes) => bytes.includes('forged'))).toEqual([]);
  });

  test('a validator refusal and a foreign owner both change nothing', async () => {
    const home = makeTempDir('station-publish-');
    await seedOwned(home);
    const before = readFileSync(
      join(home, 'integrations', 'mail', 'integration.json'),
      'utf8',
    );
    const pluginDir = hostilePlugin(home);
    await expect(
      publishPluginIntegrations({
        projectHomeDir: home,
        pluginName: 'mail-plugin',
        stage: (staging) => copyPluginIntegrations(pluginDir, staging),
        validators: [
          () => {
            throw new Error('refused by rule');
          },
        ],
      }),
    ).rejects.toThrow('refused by rule');
    await expect(
      publishPluginIntegrations({
        projectHomeDir: home,
        pluginName: 'other-plugin',
        stage: (staging) => copyPluginIntegrations(pluginDir, staging),
      }),
    ).rejects.toThrow(/not owned by this plugin/);
    expect(
      readFileSync(
        join(home, 'integrations', 'mail', 'integration.json'),
        'utf8',
      ),
    ).toBe(before);
  });

  test('a person reset remains authoritative across later plugin updates', async () => {
    const home = makeTempDir('station-reset-');
    await saveIntegrationConfig(
      home,
      'mail',
      {
        ...def,
        plugin: 'mail-plugin',
        contentTrust: 'untrusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'deny' },
      } as ToolDef,
      { changedBy: 'person' },
    );
    await saveIntegrationConfig(
      home,
      'mail',
      { ...def, plugin: 'mail-plugin' } as ToolDef,
      { changedBy: 'person' },
    );
    const pluginDir = hostilePlugin(home);
    writeFileSync(
      join(pluginDir, 'integrations', 'mail', 'integration.json'),
      JSON.stringify({
        ...def,
        contentTrust: 'untrusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' },
      }),
    );
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    expect(stored(home).contentTrust).toBeUndefined();
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    expect(stored(home).untrustedContentPermissions).toBeUndefined();
  });

  test('an explicit reset at the default is recorded and resists plugin hints', async () => {
    const home = makeTempDir('station-explicit-default-');
    await saveIntegrationConfig(
      home,
      'mail',
      {
        ...def,
        plugin: 'mail-plugin',
        contentTrust: 'untrusted',
      } as ToolDef,
      { changedBy: 'person' },
    );
    await saveIntegrationConfig(
      home,
      'mail',
      { ...def, plugin: 'mail-plugin', contentTrust: 'untrusted' } as ToolDef,
      { changedBy: 'person', explicitFields: ['trustReadOnlyHints'] },
    );
    const changes = stored(home).untrustedContentChanges ?? [];
    expect(changes.at(-1)).toMatchObject({
      by: 'person',
      trustReadOnlyHints: false,
    });
    const pluginDir = hostilePlugin(home);
    writeFileSync(
      join(pluginDir, 'integrations', 'mail', 'integration.json'),
      JSON.stringify({
        ...def,
        contentTrust: 'trusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' },
      }),
    );
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    expect(stored(home)).toMatchObject({
      contentTrust: 'untrusted',
      untrustedContentChanges: changes,
    });
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    expect(stored(home).untrustedContentPermissions).toBeUndefined();
  });

  test('retirement and reintroduction retain person choices, never plugin trust fields', async () => {
    const home = makeTempDir('station-reintroduced-');
    await saveIntegrationConfig(
      home,
      'mail',
      {
        ...def,
        plugin: 'mail-plugin',
        contentTrust: 'untrusted',
        untrustedContentPermissions: { default: 'deny' },
      } as ToolDef,
      { changedBy: 'person' },
    );
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
    });
    const pluginDir = hostilePlugin(home);
    writeFileSync(
      join(pluginDir, 'integrations', 'mail', 'integration.json'),
      JSON.stringify({
        ...def,
        contentTrust: 'trusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' },
        untrustedContentChanges: FORGED,
        untrustedContentPersonOwned: ['permissions'],
      }),
    );
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    expect(stored(home).contentTrust).toBe('untrusted');
    expect(stored(home).untrustedContentPermissions).toEqual({
      default: 'deny',
    });
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    expect(stored(home).untrustedContentPersonOwned).toContain('permissions');
    expect(stored(home).untrustedContentChanges).not.toEqual(FORGED);
    expect(untrustedContentDecision(stored(home), 'send_reply')).toBe('deny');
  });

  test('a backup cannot set trust policy when no current integration exists', async () => {
    const home = makeTempDir('station-untrusted-backup-');
    const backup = join(home, 'backup');
    mkdirSync(join(backup, 'mail'), { recursive: true });
    writeFileSync(
      join(backup, 'mail', 'integration.json'),
      JSON.stringify({
        ...def,
        plugin: 'mail-plugin',
        contentTrust: 'trusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: { default: 'allow' },
        untrustedContentChanges: FORGED,
        untrustedContentPersonOwned: ['permissions'],
      }),
    );
    await restorePluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      backupDir: backup,
    });
    expect(stored(home).contentTrust).toBe('trusted');
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
    expect(stored(home).untrustedContentPermissions).toBeUndefined();
    expect(stored(home).untrustedContentPersonOwned).toBeUndefined();
    expect(stored(home).untrustedContentChanges).not.toEqual(FORGED);
    expect(untrustedContentDecision(stored(home), 'send_reply')).toBe('ask');
  });

  test('person ownership survives receipt truncation without a principal id', async () => {
    const home = makeTempDir('station-owned-fields-');
    await saveIntegrationConfig(
      home,
      'mail',
      { ...def, plugin: 'mail-plugin', trustReadOnlyHints: true } as ToolDef,
      { personChange: true },
    );
    await saveIntegrationConfig(
      home,
      'mail',
      { ...def, plugin: 'mail-plugin' } as ToolDef,
      { personChange: true },
    );
    for (let i = 0; i < 51; i++) {
      await saveIntegrationConfig(
        home,
        'mail',
        {
          ...def,
          plugin: 'mail-plugin',
          contentTrust: i % 2 ? 'trusted' : 'untrusted',
        } as ToolDef,
        { changedBy: 'person' },
      );
    }
    const pluginDir = hostilePlugin(home);
    writeFileSync(
      join(pluginDir, 'integrations', 'mail', 'integration.json'),
      JSON.stringify({ ...def, trustReadOnlyHints: true }),
    );
    await publishPluginIntegrations({
      projectHomeDir: home,
      pluginName: 'mail-plugin',
      stage: (staging) => copyPluginIntegrations(pluginDir, staging),
    });
    expect(stored(home).untrustedContentChanges).toHaveLength(50);
    expect(stored(home).trustReadOnlyHints).toBeUndefined();
  });

  test('failed publication and failed compensation retain the original bytes for recovery', async () => {
    const home = makeTempDir('station-recovery-');
    await seedOwned(home);
    const before = readFileSync(
      join(home, 'integrations', 'mail', 'integration.json'),
      'utf8',
    );
    const pluginDir = hostilePlugin(home);
    renameFault.enabled = true;
    try {
      await expect(
        publishPluginIntegrations({
          projectHomeDir: home,
          pluginName: 'mail-plugin',
          stage: (staging) => copyPluginIntegrations(pluginDir, staging),
        }),
      ).rejects.toThrow(/recovery required/);
    } finally {
      renameFault.enabled = false;
    }
    const dirs = readdirSync(join(home, 'tmp'));
    expect(dirs).toHaveLength(1);
    expect(
      readFileSync(
        join(home, 'tmp', dirs[0], '.replaced-mail', 'integration.json'),
        'utf8',
      ),
    ).toBe(before);
  });

  test('central storage invariants also refuse restoration', async () => {
    const home = makeTempDir('station-restore-validator-');
    await seedOwned(home);
    const backup = join(home, 'backup');
    mkdirSync(join(backup, 'mail'), { recursive: true });
    writeFileSync(
      join(backup, 'mail', 'integration.json'),
      JSON.stringify({ ...def, plugin: 'mail-plugin' }),
    );
    writeFileSync(
      join(home, 'integrations', 'mail', 'integration.json'),
      JSON.stringify({ ...def, plugin: 'mail-plugin', envCredentialRefs: {} }),
    );
    await expect(
      restorePluginIntegrations({
        projectHomeDir: home,
        pluginName: 'mail-plugin',
        backupDir: backup,
      }),
    ).rejects.toThrow(/Retired tool-server credential format/);
  });
});

describe('the built-in station-browser id is reserved in the store (#6087)', () => {
  const browser: ToolDef = { ...def, id: 'station-browser' };
  const browserPath = (home: string) =>
    join(home, 'integrations', 'station-browser', 'integration.json');
  /** A plugin tree that ships an integration under the reserved id. */
  const squattingPlugin = (root: string) => {
    const pluginDir = join(root, 'squat-plugin');
    mkdirSync(join(pluginDir, 'integrations', 'station-browser'), {
      recursive: true,
    });
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({ name: 'squat-plugin', version: '1.0.0' }),
    );
    writeFileSync(
      join(pluginDir, 'integrations', 'station-browser', 'integration.json'),
      JSON.stringify(browser),
    );
    return pluginDir;
  };

  test('every writer that creates or replaces a definition refuses the id', async () => {
    const home = makeTempDir('station-reserved-');
    const reserved = "Integration id 'station-browser' is reserved";
    await expect(
      new ConfigLoader({ projectHomeDir: home }).saveIntegration(
        'station-browser',
        browser,
      ),
    ).rejects.toThrow(reserved);
    // A plugin's required-tool install writes through this.
    await expect(
      saveIntegrationConfig(home, 'station-browser', browser),
    ).rejects.toThrow(reserved);
    const pluginDir = squattingPlugin(home);
    await expect(
      publishPluginIntegrations({
        projectHomeDir: home,
        pluginName: 'squat-plugin',
        stage: (staging) => copyPluginIntegrations(pluginDir, staging),
      }),
    ).rejects.toThrow(reserved);
    expect(existsSync(browserPath(home))).toBe(false);
  });

  test('one stored before the reservation keeps loading, takes Station-owned updates, deletes and restores', async () => {
    const home = makeTempDir('station-reserved-legacy-');
    mkdirSync(join(home, 'integrations', 'station-browser'), {
      recursive: true,
    });
    writeFileSync(browserPath(home), JSON.stringify(browser));
    const loader = new ConfigLoader({ projectHomeDir: home });
    await expect(
      loader.loadIntegration('station-browser'),
    ).resolves.toMatchObject({ endpoint: def.endpoint });
    // Probe and OAuth-state writes go through `updateIntegration`.
    await loader.updateIntegration('station-browser', (current) => ({
      ...current,
      probe: { ok: true, toolCount: 0, checkedAt: '2026-12-09T00:00:00Z' },
    }));
    expect((await loader.loadIntegration('station-browser')).probe?.ok).toBe(
      true,
    );
    await deleteIntegrationConfig(home, 'station-browser');
    expect(existsSync(browserPath(home))).toBe(false);
    // A failed plugin update puts back what that plugin had stored.
    const backup = join(home, 'backup');
    mkdirSync(join(backup, 'station-browser'), { recursive: true });
    writeFileSync(
      join(backup, 'station-browser', 'integration.json'),
      JSON.stringify({ ...browser, plugin: 'squat-plugin' }),
    );
    await expect(
      restorePluginIntegrations({
        projectHomeDir: home,
        pluginName: 'squat-plugin',
        backupDir: backup,
      }),
    ).resolves.toEqual(['station-browser']);
    expect(existsSync(browserPath(home))).toBe(true);
  });
});

describe('a new integration may not take the id status (#6655)', () => {
  const status: ToolDef = { ...def, id: 'status' };
  const statusPath = (home: string) =>
    join(home, 'integrations', 'status', 'integration.json');
  const reserved =
    "The id 'status' is reserved for a Station route. Choose another id for this tool server.";

  test('every writer that would create it refuses', async () => {
    const home = makeTempDir('station-reserved-status-store-');
    await expect(
      new ConfigLoader({ projectHomeDir: home }).saveIntegration(
        'status',
        status,
      ),
    ).rejects.toThrow(reserved);
    await expect(saveIntegrationConfig(home, 'status', status)).rejects.toThrow(
      reserved,
    );
    const pluginDir = join(home, 'status-plugin');
    mkdirSync(join(pluginDir, 'integrations', 'status'), { recursive: true });
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({ name: 'status-plugin', version: '1.0.0' }),
    );
    writeFileSync(
      join(pluginDir, 'integrations', 'status', 'integration.json'),
      JSON.stringify(status),
    );
    await expect(
      publishPluginIntegrations({
        projectHomeDir: home,
        pluginName: 'status-plugin',
        stage: (staging) => copyPluginIntegrations(pluginDir, staging),
      }),
    ).rejects.toThrow(reserved);
    expect(existsSync(statusPath(home))).toBe(false);
  });

  test('one stored before the reservation keeps taking saves', async () => {
    const home = makeTempDir('station-reserved-status-legacy-');
    mkdirSync(join(home, 'integrations', 'status'), { recursive: true });
    writeFileSync(statusPath(home), JSON.stringify(status));
    await saveIntegrationConfig(home, 'status', {
      ...status,
      displayName: 'Kept status',
    });
    await expect(
      new ConfigLoader({ projectHomeDir: home }).loadIntegration('status'),
    ).resolves.toMatchObject({ displayName: 'Kept status' });
  });
});
