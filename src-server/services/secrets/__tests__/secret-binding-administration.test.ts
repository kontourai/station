import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretRunner } from '@kontourai/station-contracts/datum-secret-reference';
import type {
  CredentialOwner,
  TelemetryDestinationGrant,
} from '@kontourai/station-contracts/secret-binding';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConfigLoader } from '../../../domain/config-loader.js';

const { secretBindingOperations } = vi.hoisted(() => ({
  secretBindingOperations: { add: vi.fn() },
}));

vi.mock('../../../telemetry/metrics.js', () => ({ secretBindingOperations }));
vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: (
        path: string,
        options: import('@kontourai/station-shared/lifecycle-events').FileMutationLockOptions = {},
      ) =>
        actual.acquireFileMutationLockAsync(path, {
          ...options,
          birthFingerprint:
            options.birthFingerprint ?? ((pid) => `secret-test:${pid}`),
        }),
    };
  },
);

import {
  FileSecretBindingAdministration,
  SecretBindingConflictError,
  SecretBindingIntegrationService,
  SecretBindingNotFoundError,
  SecretBindingPersonCreateError,
  SecretBindingPersonGrantError,
  SecretBindingResolutionError,
} from '../secret-binding-administration.js';

const homes: string[] = [];
const runner: SecretRunner = {
  keychainAvailable: () => true,
  opAvailable: () => true,
  readKeychain: () => 'keychain-value',
  readOp: () => 'op-value',
};

async function home(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), 'station-secret-bindings-'));
  homes.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(
    homes.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe('instance telemetry destination authority', () => {
  const product: TelemetryDestinationGrant = {
    kind: 'instance-telemetry-destination',
    transport: 'product',
    destination: 'https://receiver.test/v1/product/events',
  };
  test('an exact transport/destination grant persists without crossing MCP or ACP authority and revocation fences a captured key', async () => {
    const root = await home();
    const reads = vi.fn(() => 'private-product-material');
    const audit = vi.fn();
    const options = {
      secretRunner: { ...runner, readKeychain: reads },
      environment: { PRODUCT_KEY: 'private-product-material' },
      logger: { info: audit },
    };
    const service = new FileSecretBindingAdministration(root, options);
    await service.create({
      id: 'product-source',
      name: 'Product source',
      authRef: { env: 'PRODUCT_KEY' },
    });
    await expect(
      service.resolveForTelemetry({
        id: 'product-source',
        transport: 'product',
        destination: product.destination,
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    expect(reads).not.toHaveBeenCalled();
    await service.grant({
      id: 'product-source',
      grant: product,
      expectedRevision: 1,
    });
    const reopened = new FileSecretBindingAdministration(root, options);
    for (const [transport, destination] of [
      ['otel', product.destination],
      ['product', 'https://other-receiver.test/v1/product/events'],
      ['product', 'https://receiver.test/v1/product/probes'],
      ['product', 'https://receiver.test/v1/product/events/'],
    ] as const)
      await expect(
        reopened.resolveForTelemetry({
          id: 'product-source',
          transport,
          destination,
        }),
      ).rejects.toMatchObject({ reason: 'grant_missing' });
    expect(reads).not.toHaveBeenCalled();
    await expect(
      reopened.resolveForIntegration({
        integrationId: 'product-source',
        secretEnvRefs: { TOKEN: 'product-source' },
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    await expect(
      reopened.resolveForAcpProvider({
        connectionId: 'product-source',
        providerId: 'main',
        secretHeaderRefs: { 'x-api-key': 'product-source' },
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    expect(reads).not.toHaveBeenCalled();
    const resolved = await reopened.resolveForTelemetry({
      id: 'product-source',
      transport: 'product',
      destination: product.destination,
    });
    expect(resolved.key).toBe('private-product-material');
    expect(resolved.revision).toBe(2);
    expect(resolved.assertCurrent).not.toThrow();
    await reopened.revoke({ id: 'product-source', expectedRevision: 2 });
    expect(resolved.assertCurrent).toThrow(SecretBindingResolutionError);
    await expect(
      reopened.resolveForTelemetry({
        id: 'product-source',
        transport: 'product',
        destination: product.destination,
      }),
    ).rejects.toMatchObject({ reason: 'binding_revoked' });
    expect(reads).not.toHaveBeenCalled();
    const document = await readFile(
      join(root, 'security', 'secret-bindings.json'),
      'utf8',
    );
    expect(document).not.toContain('private-product-material');
    expect(JSON.stringify(audit.mock.calls)).not.toContain(
      'private-product-material',
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(
      'https://receiver.test',
    );
    expect(
      (await reopened.get('product-source'))?.telemetryDestinationGrants,
    ).toEqual([product]);
  });

  test('ungrant and replacement invalidate existing material and a person-owned record cannot supply the shared emitter', async () => {
    const root = await home();
    const service = new FileSecretBindingAdministration(root, {
      environment: { PRODUCT_KEY: 'product-material' },
    });
    await service.create({
      id: 'product-source',
      name: 'Product source',
      authRef: { env: 'PRODUCT_KEY' },
    });
    await service.grant({
      id: 'product-source',
      grant: product,
      expectedRevision: 1,
    });
    const first = await service.resolveForTelemetry({
      id: 'product-source',
      transport: 'product',
      destination: product.destination,
    });
    await service.ungrant({
      id: 'product-source',
      grant: product,
      expectedRevision: 2,
    });
    expect(first.assertCurrent).toThrow();
    await expect(
      service.resolveForTelemetry({
        id: 'product-source',
        transport: 'product',
        destination: product.destination,
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    const documentPath = join(root, 'security', 'secret-bindings.json');
    const afterRemoval = JSON.parse(await readFile(documentPath, 'utf8'));
    expect(afterRemoval.bindings['product-source']).not.toHaveProperty(
      'telemetryDestinationGrants',
    );
    await service.grant({
      id: 'product-source',
      grant: product,
      expectedRevision: 3,
    });
    const beforeReplacement = await service.resolveForTelemetry({
      id: 'product-source',
      transport: 'product',
      destination: product.destination,
    });
    await service.replace({
      id: 'product-source',
      name: 'Replaced source',
      authRef: { env: 'PRODUCT_KEY' },
      expectedRevision: 4,
    });
    expect(beforeReplacement.assertCurrent).toThrow();
    const legacyPerson = JSON.parse(await readFile(documentPath, 'utf8'));
    legacyPerson.bindings['product-source'].owner = {
      kind: 'principal',
      principalId: 'human:tailscale-serve:alice',
    };
    await writeFile(documentPath, JSON.stringify(legacyPerson), {
      mode: 0o600,
    });
    await expect(
      service.resolveForTelemetry({
        id: 'product-source',
        transport: 'product',
        destination: product.destination,
      }),
    ).rejects.toMatchObject({ reason: 'owner_mismatch' });
    await expect(
      service.grant({
        id: 'product-source',
        grant: { ...product, transport: 'otel' },
        expectedRevision: 5,
        viewer: { principalId: 'human:tailscale-serve:alice' },
      }),
    ).rejects.toBeInstanceOf(SecretBindingPersonGrantError);
  });

  test.each([
    'https://user:secret@receiver.test/events',
    'https://receiver.test/events?key=secret',
    'https://receiver.test/events#secret',
    'file:///tmp/receiver',
    'not-a-url',
  ])(
    'refuses unsafe telemetry destination %s without persisting a grant',
    async (destination) => {
      const root = await home();
      const service = new FileSecretBindingAdministration(root);
      await service.create({
        id: 'product-source',
        name: 'Product source',
        authRef: { env: 'PRODUCT_KEY' },
      });
      await expect(
        service.grant({
          id: 'product-source',
          grant: { ...product, destination },
          expectedRevision: 1,
        }),
      ).rejects.toThrow('Invalid telemetry destination grant');
      expect((await service.get('product-source'))?.revision).toBe(1);
    },
  );
});

describe('ACP provider secret resolution (#944)', () => {
  test('refuses a binding granted to a different ACP consumer before materialization', async () => {
    const root = await home();
    const audit = vi.fn();
    const reads = vi.fn(() => 'Bearer canary-secret');
    const service = new FileSecretBindingAdministration(root, {
      secretRunner: { ...runner, readKeychain: reads },
      logger: { info: audit },
    });
    await service.create({
      id: 'openrouter-key',
      name: 'OpenRouter key',
      authRef: {
        keychain: { service: 'station-test', account: 'openrouter' },
      },
    });
    await service.grant({
      id: 'openrouter-key',
      expectedRevision: 1,
      grant: {
        kind: 'acp-provider-header',
        connectionId: 'different-engine',
        providerId: 'main',
        headerName: 'Authorization',
      },
    });

    await expect(
      service.resolveForAcpProvider({
        connectionId: 'opencode',
        providerId: 'main',
        secretHeaderRefs: { Authorization: 'openrouter-key' },
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    expect(reads).not.toHaveBeenCalled();

    await service.grant({
      id: 'openrouter-key',
      expectedRevision: 2,
      grant: {
        kind: 'acp-provider-header',
        connectionId: 'opencode',
        providerId: 'main',
        headerName: 'Authorization',
      },
    });

    const resolution = await service.resolveForAcpProvider({
      connectionId: 'opencode',
      providerId: 'main',
      secretHeaderRefs: { Authorization: 'openrouter-key' },
    });
    expect(resolution.environment).toEqual({
      Authorization: 'Bearer canary-secret',
    });
    expect(reads).toHaveBeenCalledOnce();
    expect(JSON.stringify(await service.list())).not.toContain('canary-secret');
    resolution.settlement.settle({ outcome: 'success' });
    expect(JSON.stringify(audit.mock.calls)).not.toContain('canary-secret');
  });
});

const GMAIL_GRANT = {
  kind: 'mcp-integration-oauth-client' as const,
  integrationId: 'gmail',
  issuer: 'https://accounts.google.com',
  resource: 'https://gmailmcp.googleapis.com/mcp/v1',
  instanceId: '0f6c2d8e-6a51-4b7e-9d1c-2f3a4b5c6d7e',
};

/** The integration's current instance, as the storage writer records it. */
async function writeInstance(root: string, instanceId: string) {
  await mkdir(join(root, 'integrations', 'gmail'), { recursive: true });
  await writeFile(
    join(root, 'integrations', 'gmail', '.station-instance'),
    instanceId,
  );
}

describe('MCP OAuth client secret resolution', () => {
  test('materializes only for the exactly granted integration, survives reopen, and stops after ungrant', async () => {
    const root = await home();
    const audit = vi.fn();
    const reads = vi.fn(() => 'oauth-client-canary');
    const options = {
      secretRunner: { ...runner, readKeychain: reads },
      logger: { info: audit },
    };
    const service = new FileSecretBindingAdministration(root, options);
    await writeInstance(root, GMAIL_GRANT.instanceId);
    await service.create({
      id: 'gmail-client',
      name: 'Gmail client secret',
      authRef: { keychain: { service: 'station-test', account: 'gmail' } },
    });
    // An environment grant for the same integration is not this authority.
    await service.grant({
      id: 'gmail-client',
      expectedRevision: 1,
      grant: {
        kind: 'mcp-integration-env',
        integrationId: 'gmail',
        envName: 'CLIENT_SECRET',
      },
    });
    await expect(
      service.resolveOAuthClientSecret({
        integrationId: 'gmail',
        bindingId: 'gmail-client',
        issuer: GMAIL_GRANT.issuer,
        resource: GMAIL_GRANT.resource,
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    await service.grant({
      id: 'gmail-client',
      expectedRevision: 2,
      grant: GMAIL_GRANT,
    });
    expect(reads).not.toHaveBeenCalled();

    const reopened = new FileSecretBindingAdministration(root, options);
    await expect(
      reopened.resolveOAuthClientSecret({
        integrationId: 'slack',
        bindingId: 'gmail-client',
        issuer: GMAIL_GRANT.issuer,
        resource: GMAIL_GRANT.resource,
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    await expect(
      reopened.resolveOAuthClientSecret({
        integrationId: 'gmail',
        bindingId: 'gmail-client',
        issuer: GMAIL_GRANT.issuer,
        resource: GMAIL_GRANT.resource,
      }),
    ).resolves.toBe('oauth-client-canary');
    expect((await reopened.get('gmail-client'))?.oauthClientGrants).toEqual([
      GMAIL_GRANT,
    ]);
    // A definition for the same integration id that names another issuer or
    // endpoint is not the authority this grant records.
    for (const elsewhere of [
      { issuer: 'https://attacker-as.example', resource: GMAIL_GRANT.resource },
      {
        issuer: GMAIL_GRANT.issuer,
        resource: 'https://mcp.attacker.example/mcp',
      },
    ])
      await expect(
        reopened.resolveOAuthClientSecret({
          integrationId: 'gmail',
          bindingId: 'gmail-client',
          ...elsewhere,
        }),
      ).rejects.toMatchObject({ reason: 'grant_missing' });

    // Deleted and recreated with the exact same id, issuer and endpoint: a
    // new instance, which the old grant does not authorize.
    await writeInstance(root, '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d');
    await expect(
      reopened.resolveOAuthClientSecret({
        integrationId: 'gmail',
        bindingId: 'gmail-client',
        issuer: GMAIL_GRANT.issuer,
        resource: GMAIL_GRANT.resource,
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    await writeInstance(root, GMAIL_GRANT.instanceId);

    await reopened.ungrant({
      id: 'gmail-client',
      expectedRevision: 3,
      grant: GMAIL_GRANT,
    });
    await expect(
      reopened.resolveOAuthClientSecret({
        integrationId: 'gmail',
        bindingId: 'gmail-client',
        issuer: GMAIL_GRANT.issuer,
        resource: GMAIL_GRANT.resource,
      }),
    ).rejects.toMatchObject({ reason: 'grant_missing' });
    expect(reads).toHaveBeenCalledOnce();
    expect(JSON.stringify(audit.mock.calls)).not.toContain(
      'oauth-client-canary',
    );
  });
});

describe('SecretBindingIntegrationService', () => {
  test('converges bind and unbind retries after an interrupted second half', async () => {
    const root = await home();
    const bindings = new FileSecretBindingAdministration(root, {
      environment: { TOKEN: 'value' },
      secretRunner: runner,
    });
    await bindings.create({
      id: 'token',
      name: 'Token',
      authRef: { env: 'TOKEN' },
    });
    let def: any = {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      env: { TOKEN: '' },
    };
    let failConfig = true;
    const audit = vi.fn();
    const config = {
      isBuiltinIntegration: () => false,
      loadIntegration: async () => def,
      updateIntegration: async (_id: string, update: (current: any) => any) => {
        if (failConfig) {
          failConfig = false;
          throw new Error('interrupted config write');
        }
        def = update(def);
        return def;
      },
    } as any;
    const service = new SecretBindingIntegrationService(bindings, config, {
      info: audit,
    });
    const partial = await service.bind({
      id: 'token',
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: 1,
    });
    expect(partial.outcome).toBe('safe-partial');
    expect(partial.binding.revision).toBe(2);
    const bound = await service.bind({
      id: 'token',
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: 2,
    });
    expect(bound.outcome).toBe('complete');
    expect(bound.binding.revision).toBe(2);
    expect(def.secretEnvRefs).toEqual({ TOKEN: 'token' });

    failConfig = false;
    let failUngrant = true;
    const originalUngrant = bindings.ungrant.bind(bindings);
    bindings.ungrant = async (input) => {
      if (failUngrant) {
        failUngrant = false;
        throw new Error('interrupted grant write');
      }
      return originalUngrant(input);
    };
    const unbindPartial = await service.unbind({
      id: 'token',
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: 2,
    });
    expect(unbindPartial.outcome).toBe('safe-partial');
    expect(def.secretEnvRefs).toBeUndefined();
    const unbound = await service.unbind({
      id: 'token',
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: 2,
    });
    expect(unbound.outcome).toBe('complete');
    expect(unbound.binding.grants).toEqual([]);
    expect(audit.mock.calls).toEqual(
      expect.arrayContaining([
        [
          'Secret binding audit',
          expect.objectContaining({
            operation: 'bind',
            outcome: 'safe-partial',
            reason: 'configuration_update_failed',
          }),
        ],
        [
          'Secret binding audit',
          expect.objectContaining({
            operation: 'unbind',
            outcome: 'safe-partial',
            reason: 'grant_update_failed',
          }),
        ],
      ]),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain('value');
  });

  test('rejects a different binding before it changes either side', async () => {
    const root = await home();
    const bindings = new FileSecretBindingAdministration(root, {
      environment: { TOKEN: 'value' },
    });
    await bindings.create({
      id: 'one',
      name: 'One',
      authRef: { env: 'TOKEN' },
    });
    await bindings.create({
      id: 'two',
      name: 'Two',
      authRef: { env: 'TOKEN' },
    });
    const def: any = {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      env: { TOKEN: '' },
      secretEnvRefs: { TOKEN: 'one' },
    };
    const service = new SecretBindingIntegrationService(bindings, {
      isBuiltinIntegration: () => false,
      loadIntegration: async () => def,
      updateIntegration: async () => def,
    } as any);
    await expect(
      service.bind({
        id: 'two',
        integrationId: 'github',
        envName: 'TOKEN',
        expectedRevision: 1,
      }),
    ).rejects.toThrow('different secret binding');
    expect((await bindings.get('two'))?.grants).toEqual([]);
  });

  test('converges bind and unbind through a real ConfigLoader persistence boundary', async () => {
    const root = await home();
    const loader = new ConfigLoader({ projectHomeDir: root });
    await loader.saveIntegration('github', {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      command: 'github-mcp',
      env: { TOKEN: 'declared' },
    });
    const bindings = new FileSecretBindingAdministration(root, {
      environment: { TOKEN: 'value' },
      secretRunner: runner,
    });
    const created = await bindings.create({
      id: 'github-token',
      name: 'GitHub token',
      authRef: { env: 'TOKEN' },
    });
    const service = new SecretBindingIntegrationService(bindings, loader);

    const bound = await service.bind({
      id: created.id,
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: created.revision,
    });
    expect(bound.outcome).toBe('complete');
    expect((await loader.loadIntegration('github')).secretEnvRefs).toEqual({
      TOKEN: 'github-token',
    });

    const unbound = await service.unbind({
      id: created.id,
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: bound.binding.revision,
    });
    expect(unbound.outcome).toBe('complete');
    expect(
      (await loader.loadIntegration('github')).secretEnvRefs,
    ).toBeUndefined();
    expect((await bindings.get(created.id))?.grants).toEqual([]);
    expect(
      JSON.parse(
        await readFile(
          join(root, 'integrations', 'github', 'integration.json'),
          'utf8',
        ),
      ),
    ).not.toHaveProperty('secretEnvRefs');
  });

  test('revocation keeps historical grants while config-first unbind allows a replacement binding', async () => {
    const root = await home();
    const loader = new ConfigLoader({ projectHomeDir: root });
    await loader.saveIntegration('github', {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      command: 'github-mcp',
      env: { TOKEN: 'declared' },
    });
    const bindings = new FileSecretBindingAdministration(root, {
      environment: { TOKEN: 'value' },
      secretRunner: runner,
    });
    const old = await bindings.create({
      id: 'old-token',
      name: 'Old token',
      authRef: { env: 'TOKEN' },
    });
    const replacement = await bindings.create({
      id: 'new-token',
      name: 'New token',
      authRef: { env: 'TOKEN' },
    });
    const consumers = new SecretBindingIntegrationService(bindings, loader);
    const bound = await consumers.bind({
      id: old.id,
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: old.revision,
    });
    const revoked = await bindings.revoke({
      id: old.id,
      expectedRevision: bound.binding.revision,
    });

    await expect(
      consumers.unbind({
        id: old.id,
        integrationId: 'github',
        envName: 'TOKEN',
        expectedRevision: revoked.revision,
      }),
    ).resolves.toMatchObject({
      outcome: 'complete',
      binding: { revokedAt: expect.any(String) },
    });
    expect((await bindings.get(old.id))?.grants).toHaveLength(1);
    await expect(
      consumers.bind({
        id: replacement.id,
        integrationId: 'github',
        envName: 'TOKEN',
        expectedRevision: replacement.revision,
      }),
    ).resolves.toMatchObject({ outcome: 'complete' });
    expect((await loader.loadIntegration('github')).secretEnvRefs).toEqual({
      TOKEN: replacement.id,
    });
  });
});

describe('FileSecretBindingAdministration', () => {
  test('persists parsed metadata only, applies CAS revisions, and resolves once per establishment', async () => {
    const root = await home();
    let reads = 0;
    const service = new FileSecretBindingAdministration(root, {
      now: () => new Date('2026-08-24T00:00:00.000Z'),
      environment: { TOKEN: 'env-value' },
      secretRunner: {
        ...runner,
        readKeychain: () => {
          reads += 1;
          return 'keychain-value';
        },
      },
    });
    const created = await service.create({
      id: 'github-token',
      name: 'GitHub',
      authRef: { keychain: { service: 'github' } },
    });
    expect(created.revision).toBe(1);
    expect(created.availability).toEqual({
      backend: 'keychain',
      available: true,
    });
    expect(
      JSON.parse(
        await (await import('node:fs/promises')).readFile(
          join(root, 'security', 'secret-bindings.json'),
          'utf8',
        ),
      ),
    ).toEqual(expect.objectContaining({ schemaVersion: 1 }));
    await expect(
      service.grant({
        id: created.id,
        expectedRevision: 1,
        grant: {
          kind: 'mcp-integration-env',
          integrationId: 'github',
          envName: 'TOKEN',
        },
      }),
    ).resolves.toMatchObject({ revision: 2 });
    await expect(
      service.grant({
        id: created.id,
        expectedRevision: 1,
        grant: {
          kind: 'mcp-integration-env',
          integrationId: 'github',
          envName: 'OTHER',
        },
      }),
    ).rejects.toBeInstanceOf(SecretBindingConflictError);
    const resolution = await service.resolveForIntegration({
      integrationId: 'github',
      secretEnvRefs: { TOKEN: 'github-token' },
    });
    expect(resolution.environment).toEqual({ TOKEN: 'keychain-value' });
    expect(reads).toBe(1);
  });

  test('refuses revoked, ungranted, corrupt, and unsafe-link stores before materialization', async () => {
    const root = await home();
    const service = new FileSecretBindingAdministration(root, {
      secretRunner: runner,
      environment: { TOKEN: 'env-value' },
    });
    const created = await service.create({
      id: 'token',
      name: 'Token',
      authRef: { env: 'TOKEN' },
    });
    await expect(
      service.resolveForIntegration({
        integrationId: 'github',
        secretEnvRefs: { TOKEN: created.id },
      }),
    ).rejects.toMatchObject({
      reason: 'grant_missing',
    } satisfies Partial<SecretBindingResolutionError>);
    const granted = await service.grant({
      id: created.id,
      expectedRevision: 1,
      grant: {
        kind: 'mcp-integration-env',
        integrationId: 'github',
        envName: 'TOKEN',
      },
    });
    await service.revoke({
      id: created.id,
      expectedRevision: granted.revision,
    });
    await expect(
      service.resolveForIntegration({
        integrationId: 'github',
        secretEnvRefs: { TOKEN: created.id },
      }),
    ).rejects.toMatchObject({ reason: 'binding_revoked' });
    await writeFile(join(root, 'security', 'secret-bindings.json'), '{broken');
    await expect(service.list()).rejects.toThrow(
      'Secret binding store is invalid.',
    );

    const unsafe = await home();
    await writeFile(join(unsafe, 'target'), '{}');
    await symlink(join(unsafe, 'target'), join(unsafe, 'security'));
    await expect(
      new FileSecretBindingAdministration(unsafe).list(),
    ).rejects.toThrow('Unsafe secret binding directory.');
    await chmod(join(root, 'security'), 0o700);
  });

  test('rejects surplus store keys and reads only within the fixed byte cap', async () => {
    const root = await home();
    const service = new FileSecretBindingAdministration(root, {
      environment: { TOKEN: 'value' },
      secretRunner: runner,
    });
    await service.create({
      id: 'token',
      name: 'Token',
      authRef: { env: 'TOKEN' },
    });
    const store = join(root, 'security', 'secret-bindings.json');
    const validBinding = {
      id: 'token',
      name: 'Token',
      authRef: { env: 'TOKEN' },
      revision: 1,
      grants: [
        {
          kind: 'mcp-integration-env',
          integrationId: 'github',
          envName: 'TOKEN',
        },
      ],
      createdAt: '2026-08-24T00:00:00.000Z',
      updatedAt: '2026-08-24T00:00:00.000Z',
    };
    for (const document of [
      { schemaVersion: 1, bindings: { token: validBinding }, unexpected: true },
      {
        schemaVersion: 1,
        bindings: { token: { ...validBinding, unexpected: true } },
      },
      {
        schemaVersion: 1,
        bindings: {
          token: {
            ...validBinding,
            grants: [{ ...validBinding.grants[0], unexpected: true }],
          },
        },
      },
    ]) {
      await writeFile(store, JSON.stringify(document), { mode: 0o600 });
      await expect(service.list()).rejects.toThrow(
        'Secret binding store is invalid.',
      );
    }

    await writeFile(
      store,
      JSON.stringify({ schemaVersion: 1, bindings: { token: validBinding } }),
      { mode: 0o600 },
    );
    expect((await service.list())[0]?.grants).toEqual([
      {
        kind: 'mcp-integration-env',
        integrationId: 'github',
        envName: 'TOKEN',
      },
    ]);

    await writeFile(store, 'x'.repeat(256 * 1024 + 1), { mode: 0o600 });
    await expect(service.list()).rejects.toThrow(
      'Secret binding store exceeds the byte limit.',
    );
  });

  test('names the tool servers whose value was replaced, taken back or revoked', async () => {
    const changed = vi.fn();
    const service = new FileSecretBindingAdministration(await home(), {
      environment: { TOKEN: 'fixture' },
      onIntegrationValuesChanged: changed,
    });
    const grant = (integrationId: string) => ({
      kind: 'mcp-integration-env' as const,
      integrationId,
      envName: 'TOKEN',
    });
    let { revision } = await service.create({
      id: 'shared-token',
      name: 'Shared',
      authRef: { env: 'TOKEN' },
    });
    for (const id of ['github', 'gitlab'])
      ({ revision } = await service.grant({
        id: 'shared-token',
        expectedRevision: revision,
        grant: grant(id),
      }));
    expect(changed).not.toHaveBeenCalled();

    ({ revision } = await service.replace({
      id: 'shared-token',
      name: 'Shared',
      authRef: { env: 'TOKEN' },
      expectedRevision: revision,
    }));
    ({ revision } = await service.ungrant({
      id: 'shared-token',
      expectedRevision: revision,
      grant: grant('github'),
    }));
    await service.revoke({ id: 'shared-token', expectedRevision: revision });
    expect(changed.mock.calls).toEqual([
      [['github', 'gitlab']],
      [['github']],
      [['gitlab']],
    ]);
  });

  test('audits binding operations and establishment with metadata only', async () => {
    const root = await home();
    const info = vi.fn();
    const service = new FileSecretBindingAdministration(root, {
      environment: { TOKEN: 'materialized-secret-sentinel' },
      logger: { info },
    });
    const created = await service.create({
      id: 'github-token',
      name: 'GitHub',
      authRef: { env: 'TOKEN' },
    });
    const bound = await service.grant({
      id: created.id,
      expectedRevision: created.revision,
      grant: {
        kind: 'mcp-integration-env',
        integrationId: 'github',
        envName: 'TOKEN',
      },
    });
    const resolution = await service.resolveForIntegration({
      integrationId: 'github',
      secretEnvRefs: { TOKEN: created.id },
    });
    resolution.settlement.settle({
      outcome: 'failure',
      reason: 'child_establishment_failed',
    });
    resolution.settlement.settle({ outcome: 'success' });
    const replaced = await service.replace({
      id: created.id,
      name: 'GitHub replacement',
      authRef: { env: 'TOKEN' },
      expectedRevision: bound.revision,
    });
    const unbound = await service.ungrant({
      id: created.id,
      expectedRevision: replaced.revision,
      grant: {
        kind: 'mcp-integration-env',
        integrationId: 'github',
        envName: 'TOKEN',
      },
    });
    const rebound = await service.grant({
      id: created.id,
      expectedRevision: unbound.revision,
      grant: {
        kind: 'mcp-integration-env',
        integrationId: 'github',
        envName: 'TOKEN',
      },
    });
    await service.revoke({
      id: created.id,
      expectedRevision: rebound.revision,
    });
    await expect(
      service.resolveForIntegration({
        integrationId: 'github',
        secretEnvRefs: { TOKEN: created.id },
      }),
    ).rejects.toMatchObject({ reason: 'binding_revoked' });

    const calls = JSON.stringify(info.mock.calls);
    expect(calls).toContain('create');
    expect(calls).toContain('replace');
    expect(calls).toContain('bind');
    expect(calls).toContain('unbind');
    expect(calls).toContain('revoke');
    expect(calls).toContain('materialize');
    expect(calls).toContain('resolve');
    expect(calls).toContain('establish');
    expect(calls).toContain('child_establishment_failed');
    expect(
      info.mock.calls.filter(
        ([, attributes]) => attributes?.operation === 'establish',
      ),
    ).toHaveLength(1);
    expect(info).toHaveBeenCalledWith(
      'Secret binding audit',
      expect.objectContaining({
        operation: 'establish',
        bindingId: created.id,
        integrationId: 'github',
        envName: 'TOKEN',
        revision: bound.revision,
        backend: 'env',
        outcome: 'failure',
        reason: 'child_establishment_failed',
      }),
    );
    expect(calls).toContain('auth-refusal');
    expect(calls).toContain('binding_revoked');
    expect(calls).not.toContain('materialized-secret-sentinel');
    expect(calls).not.toContain('"authRef"');
    const attributes = info.mock.calls.map(([, value]) => value);
    expect(attributes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'create',
          bindingId: 'github-token',
          revision: 1,
          backend: 'env',
          outcome: 'success',
        }),
        expect.objectContaining({
          operation: 'materialize',
          bindingId: 'github-token',
          integrationId: 'github',
          envName: 'TOKEN',
          revision: 2,
          backend: 'env',
        }),
        expect.objectContaining({
          operation: 'auth-refusal',
          integrationId: 'github',
          outcome: 'refused',
          reason: 'binding_revoked',
        }),
      ]),
    );
    expect(secretBindingOperations.add).toHaveBeenCalledWith(1, {
      operation: 'resolve',
      outcome: 'success',
    });
    expect(secretBindingOperations.add).toHaveBeenCalledWith(1, {
      operation: 'resolve',
      outcome: 'refused',
    });
    expect(secretBindingOperations.add).toHaveBeenCalledWith(1, {
      operation: 'establish',
      outcome: 'failure',
    });
  });
});

describe('secret binding ownership (#3279)', () => {
  const ALICE = 'human:tailscale-serve:alice';
  const BOB = 'human:tailscale-serve:bob';
  /**
   * `grant` refuses a person's binding, so a grant on one exists only in a
   * document written before that refusal or edited by hand. Add one to the
   * record exactly as the writer persisted it.
   */
  /**
   * `create` refuses a person owner for now, so a person-owned record exists
   * only in a document written earlier or edited by hand. Create the record
   * through the real writer, then set the owner it would have persisted.
   */
  const seedPersonOwned = async (
    service: InstanceType<typeof FileSecretBindingAdministration>,
    root: string,
    input: { id: string; name: string; authRef: { env: string } },
    owner: CredentialOwner,
  ) => {
    await service.create(input);
    const path = join(root, 'security', 'secret-bindings.json');
    const document = JSON.parse(await readFile(path, 'utf8'));
    document.bindings[input.id].owner = owner;
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
  };
  const seedLegacyGrant = async (
    root: string,
    id: string,
    grant: { integrationId: string; envName: string },
  ) => {
    const path = join(root, 'security', 'secret-bindings.json');
    const document = JSON.parse(await readFile(path, 'utf8'));
    document.bindings[id].grants = [{ kind: 'mcp-integration-env', ...grant }];
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
  };

  test('a pre-#3279 binding document reads as instance-owned and keeps resolving for the shared child', async () => {
    const root = await home();
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(root, 'security'), { recursive: true, mode: 0o700 });
    const timestamp = '2026-01-01T00:00:00.000Z';
    // The exact shape the pre-#3279 writer persisted: no `owner` key.
    await writeFile(
      join(root, 'security', 'secret-bindings.json'),
      JSON.stringify({
        schemaVersion: 1,
        bindings: {
          'legacy-token': {
            id: 'legacy-token',
            name: 'Legacy token',
            authRef: { env: 'LEGACY_TOKEN' },
            revision: 2,
            grants: [
              {
                kind: 'mcp-integration-env',
                integrationId: 'legacy-mcp',
                envName: 'TOKEN',
              },
            ],
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        },
      }),
      { mode: 0o600 },
    );
    const service = new FileSecretBindingAdministration(root, {
      environment: { LEGACY_TOKEN: 'legacy-value' },
    });
    expect(await service.list()).toEqual([
      expect.objectContaining({
        id: 'legacy-token',
        owner: { kind: 'instance' },
      }),
    ]);
    // Every viewer sees the shared binding, as before.
    expect(await service.list({ principalId: ALICE })).toHaveLength(1);
    const resolution = await service.resolveForIntegration({
      integrationId: 'legacy-mcp',
      secretEnvRefs: { TOKEN: 'legacy-token' },
    });
    expect(resolution.environment).toEqual({ TOKEN: 'legacy-value' });
    // A later write keeps the record ownerless (byte-compatible).
    await service.replace({
      id: 'legacy-token',
      name: 'Legacy token renamed',
      authRef: { env: 'LEGACY_TOKEN' },
      expectedRevision: 2,
    });
    const persisted = JSON.parse(
      await readFile(join(root, 'security', 'secret-bindings.json'), 'utf8'),
    );
    expect(persisted.bindings['legacy-token']).not.toHaveProperty('owner');
  });

  test('a person-owned binding is visible, mutable, and materializable only for its owner', async () => {
    const root = await home();
    const service = new FileSecretBindingAdministration(root, {
      environment: { ALICE_TOKEN: 'alice-value' },
    });
    // Nothing can consume a person's binding yet, so none can be created,
    // even by its would-be owner; a malformed owner is still invalid.
    for (const owner of [
      { kind: 'principal', principalId: ALICE },
      { kind: 'principal-project', principalId: ALICE, projectSlug: 'sales' },
    ] as const) {
      await expect(
        service.create({
          id: 'alice-new',
          name: 'Alice new',
          authRef: { env: 'ALICE_TOKEN' },
          owner,
          viewer: { principalId: ALICE },
        }),
      ).rejects.toBeInstanceOf(SecretBindingPersonCreateError);
    }
    await expect(
      service.create({
        id: 'device-owned',
        name: 'Device owned',
        authRef: { env: 'ALICE_TOKEN' },
        owner: { kind: 'principal', principalId: 'not-a-principal' },
        viewer: { principalId: 'not-a-principal' },
      }),
    ).rejects.toThrow('Invalid secret binding owner');
    expect(await service.list({ principalId: ALICE })).toEqual([]);
    await seedPersonOwned(
      service,
      root,
      { id: 'alice-mail', name: 'Alice mail', authRef: { env: 'ALICE_TOKEN' } },
      { kind: 'principal', principalId: ALICE },
    );
    expect(
      (await service.get('alice-mail', { principalId: ALICE }))?.owner,
    ).toEqual({ kind: 'principal', principalId: ALICE });
    expect(await service.list({ principalId: BOB })).toEqual([]);
    expect(await service.list()).toEqual([]);
    expect(await service.get('alice-mail', { principalId: BOB })).toBeNull();
    await expect(
      service.revoke({
        id: 'alice-mail',
        expectedRevision: 1,
        viewer: { principalId: BOB },
      }),
    ).rejects.toThrow('Secret binding not found.');
    // Shared consumers name no principal, so even the owner cannot grant;
    // another person still gets not-found from the same call.
    for (const grant of [
      { kind: 'mcp-integration-env', integrationId: 'mail', envName: 'TOKEN' },
      {
        kind: 'acp-provider-header',
        connectionId: 'conn-mail',
        providerId: 'provider-mail',
        headerName: 'X-Mail-Token',
      },
    ] as const) {
      await expect(
        service.grant({
          id: 'alice-mail',
          grant,
          expectedRevision: 1,
          viewer: { principalId: ALICE },
        }),
      ).rejects.toBeInstanceOf(SecretBindingPersonGrantError);
      await expect(
        service.grant({
          id: 'alice-mail',
          grant,
          expectedRevision: 1,
          viewer: { principalId: BOB },
        }),
      ).rejects.toBeInstanceOf(SecretBindingNotFoundError);
    }
    expect(
      await service.get('alice-mail', { principalId: ALICE }),
    ).toMatchObject({ revision: 1, grants: [] });
    // Resolution still refuses a legacy grant for anyone but the owner.
    await seedLegacyGrant(root, 'alice-mail', {
      integrationId: 'mail',
      envName: 'TOKEN',
    });
    const refs = { TOKEN: 'alice-mail' };
    // A shared child (no principal) and another person are refused.
    for (const principalId of [undefined, BOB]) {
      await expect(
        service.resolveForIntegration({
          integrationId: 'mail',
          secretEnvRefs: refs,
          ...(principalId ? { principalId } : {}),
        }),
      ).rejects.toMatchObject({ reason: 'owner_mismatch' });
    }
    const own = await service.resolveForIntegration({
      integrationId: 'mail',
      secretEnvRefs: refs,
      principalId: ALICE,
    });
    expect(own.environment).toEqual({ TOKEN: 'alice-value' });
  });

  test('a Project-narrowed binding resolves only in that Project', async () => {
    const root = await home();
    const service = new FileSecretBindingAdministration(root, {
      environment: { CRM: 'crm-value' },
    });
    await seedPersonOwned(
      service,
      root,
      { id: 'alice-crm', name: 'Alice CRM', authRef: { env: 'CRM' } },
      { kind: 'principal-project', principalId: ALICE, projectSlug: 'sales' },
    );
    await seedLegacyGrant(root, 'alice-crm', {
      integrationId: 'crm',
      envName: 'K',
    });
    const refs = { K: 'alice-crm' };
    await expect(
      service.resolveForIntegration({
        integrationId: 'crm',
        secretEnvRefs: refs,
        principalId: ALICE,
        projectSlug: 'support',
      }),
    ).rejects.toMatchObject({ reason: 'owner_mismatch' });
    expect(
      (
        await service.resolveForIntegration({
          integrationId: 'crm',
          secretEnvRefs: refs,
          principalId: ALICE,
          projectSlug: 'sales',
        })
      ).environment,
    ).toEqual({ K: 'crm-value' });
  });
});
