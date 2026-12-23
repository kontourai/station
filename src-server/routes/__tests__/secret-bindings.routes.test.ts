import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SecretBindingView } from '@kontourai/station-contracts/secret-binding';
import { expect, test } from 'vitest';
import { withOperatorPrincipal } from '../../__test-utils__/operator-principal.js';
import { readJson } from '../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import {
  FileSecretBindingAdministration,
  SecretBindingConflictError,
  SecretBindingIntegrationService,
} from '../../services/secrets/secret-binding-administration.js';
import { createSecretBindingRoutes } from '../secret-bindings.js';

const makeTempDir = trackTempDirs();

const binding = {
  id: 'github',
  name: 'GitHub',
  authRef: { env: 'TOKEN' },
  revision: 1,
  grants: [],
  createdAt: '2026-08-24T00:00:00.000Z',
  updatedAt: '2026-08-24T00:00:00.000Z',
  availability: { backend: 'env' as const, available: true },
};

test('telemetry bind/unbind persists only exact instance destination authority through the existing operator route', async () => {
  const root = makeTempDir('station-telemetry-grant-route-');
  const service = new FileSecretBindingAdministration(root, {
    environment: { PRODUCT_KEY: 'private-product-material' },
  });
  const grant = {
    kind: 'instance-telemetry-destination',
    transport: 'product',
    destination: 'https://receiver.test/v1/product/events',
  };
  await service.create({
    id: 'product-source',
    name: 'Product source',
    authRef: { env: 'PRODUCT_KEY' },
  });
  const app = withOperatorPrincipal(createSecretBindingRoutes(service));
  const send = (path: string, data: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  const unknown = await send('/product-source/bind', {
    ...grant,
    expectedRevision: 1,
    integrationId: 'impersonated-mcp',
  });
  expect(unknown.status).toBe(400);
  expect((await service.get('product-source'))?.revision).toBe(1);
  const accepted = await send('/product-source/bind', {
    ...grant,
    expectedRevision: 1,
  });
  expect(accepted.status).toBe(200);
  const view = await readJson<{ success: boolean; data: SecretBindingView }>(
    accepted,
  );
  expect(view.data.telemetryDestinationGrants).toEqual([grant]);
  expect(view.data.grants).toEqual([]);
  expect(JSON.stringify(view)).not.toContain('private-product-material');
  expect(
    (await send('/product-source/unbind', { ...grant, expectedRevision: 1 }))
      .status,
  ).toBe(409);
  expect(
    (await send('/product-source/unbind', { ...grant, expectedRevision: 2 }))
      .status,
  ).toBe(200);
  expect(
    (await service.get('product-source'))?.telemetryDestinationGrants,
  ).toBeUndefined();
  expect(
    await readFile(join(root, 'security', 'secret-bindings.json'), 'utf8'),
  ).not.toContain('private-product-material');
});
test('secret binding routes pass service results through and map a missing binding to 404', async () => {
  // The route does no projection; the metadata-only shape is the service's.
  const revoked = { ...binding, revokedAt: binding.updatedAt };
  let revokeInput: unknown;
  const app = createSecretBindingRoutes({
    list: async () => [binding],
    get: async (id) => (id === 'github' ? binding : null),
    create: async () => binding,
    replace: async () => binding,
    grant: async () => binding,
    ungrant: async () => binding,
    revoke: async (input) => {
      revokeInput = input;
      return revoked;
    },
  });
  expect(await (await app.request('/')).json()).toEqual({
    success: true,
    data: [binding],
  });
  expect((await app.request('/missing')).status).toBe(404);
  const response = await app.request('/github/revoke', {
    method: 'POST',
    body: JSON.stringify({ expectedRevision: 1 }),
    headers: { 'content-type': 'application/json' },
  });
  expect(response.status).toBe(200);
  expect(revokeInput).toEqual({ id: 'github', expectedRevision: 1 });
  expect(await response.json()).toEqual({ success: true, data: revoked });
});

test('typed conflicts retain their stable public response without leaking a hostile Error message', async () => {
  const conflict = new SecretBindingConflictError();
  Object.defineProperty(conflict, 'message', {
    value: 'token=internal-secret /private/station/secrets.json',
  });
  const app = createSecretBindingRoutes({
    list: async () => [binding],
    get: async () => binding,
    create: async () => binding,
    replace: async () => {
      throw conflict;
    },
    grant: async () => binding,
    ungrant: async () => binding,
    revoke: async () => ({ ...binding, revokedAt: binding.updatedAt }),
  });

  const response = await app.request('/github', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1 }),
  });

  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({
    success: false,
    error:
      'The secret binding has changed since you read it. Read it again, then repeat this with its current revision.',
  });
});

test('bind/unbind are structured consumer operations and surface a non-atomic safe partial', async () => {
  let migrationInput: unknown;
  // Attaching a value to a command's environment takes the operator in
  // person (or coding:exec); a request no auth boundary saw is refused.
  const app = withOperatorPrincipal(
    createSecretBindingRoutes(
      {
        list: async () => [binding],
        get: async () => binding,
        create: async () => binding,
        replace: async () => binding,
        grant: async () => binding,
        ungrant: async () => binding,
        revoke: async () => binding,
      },
      {
        getIntegrationBindings: async ({ integrationId }) => ({
          integrationId,
          secretEnvBindingIds: { TOKEN: 'github-token' },
        }),
        bind: async () => ({
          outcome: 'safe-partial' as const,
          binding,
          integrationId: 'github',
          envName: 'TOKEN',
          configurationError: 'retry',
        }),
        unbind: async () => ({
          outcome: 'complete' as const,
          binding,
          integrationId: 'github',
          envName: 'TOKEN',
        }),
        bindOAuthClientSecret: async (input) => ({
          outcome: 'complete' as const,
          binding,
          integrationId: input.integrationId,
          consumer: 'oauth-client' as const,
        }),
        unbindOAuthClientSecret: async (input) => ({
          outcome: 'complete' as const,
          binding,
          integrationId: input.integrationId,
          consumer: 'oauth-client' as const,
        }),
      },
      {
        migrateStoredEnv: async (input) => {
          migrationInput = input;
          return { outcome: 'migrated' as const, migratedEnvNames: ['TOKEN'] };
        },
      },
    ),
  );
  const response = await app.request('/github/bind', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      integrationId: 'github',
      envName: 'TOKEN',
      expectedRevision: 1,
    }),
  });
  expect(response.status).toBe(202);
  const bindBody = (await response.json()) as { data: unknown };
  expect(bindBody.data).toMatchObject({
    outcome: 'safe-partial',
  });
  const migration = await app.request(
    '/integrations/github/migrate-stored-env',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        executionReview: 'e'.repeat(64),
        bindings: { TOKEN: { bindingId: 'github', expectedRevision: 1 } },
      }),
    },
  );
  expect(migration.status).toBe(200);
  const migrationBody = (await migration.json()) as { data: unknown };
  expect(migrationBody.data).toEqual({
    outcome: 'migrated',
    migratedEnvNames: ['TOKEN'],
  });
  expect(migrationInput).toEqual({
    integrationId: 'github',
    executionReview: 'e'.repeat(64),
    bindings: { TOKEN: { bindingId: 'github', expectedRevision: 1 } },
  });
  expect(await (await app.request('/integrations/github')).json()).toEqual({
    success: true,
    data: {
      integrationId: 'github',
      secretEnvBindingIds: { TOKEN: 'github-token' },
    },
  });
  // The unqualified segment was previously ambiguous; retain it only as a
  // compatible route while callers use the integration-qualified endpoint.
  expect(
    (
      await app.request('/github/migrate-stored-env', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          executionReview: 'e'.repeat(64),
          bindings: { TOKEN: { bindingId: 'github', expectedRevision: 1 } },
        }),
      })
    ).status,
  ).toBe(200);
  expect((await app.request('/github/grants', { method: 'POST' })).status).toBe(
    404,
  );
});

test('management integration binding projection keeps an explicit empty map', async () => {
  const app = createSecretBindingRoutes(
    {
      list: async () => [binding],
      get: async () => binding,
      create: async () => binding,
      replace: async () => binding,
      grant: async () => binding,
      ungrant: async () => binding,
      revoke: async () => binding,
    },
    {
      getIntegrationBindings: async ({ integrationId }) => ({
        integrationId,
        secretEnvBindingIds: {},
      }),
      bind: async () => ({
        outcome: 'complete' as const,
        binding,
        integrationId: 'github',
        envName: 'TOKEN',
      }),
      unbind: async () => ({
        outcome: 'complete' as const,
        binding,
        integrationId: 'github',
        envName: 'TOKEN',
      }),
      bindOAuthClientSecret: async () => {
        throw new Error('unused');
      },
      unbindOAuthClientSecret: async () => {
        throw new Error('unused');
      },
    },
  );
  expect(await (await app.request('/integrations/unbound')).json()).toEqual({
    success: true,
    data: { integrationId: 'unbound', secretEnvBindingIds: {} },
  });
});

test('an OAuth client secret binds through its own exact consumer, and extra fields refuse', async () => {
  const calls: Array<{ operation: string; input: unknown }> = [];
  const record =
    (operation: string) => async (input: { integrationId: string }) => {
      calls.push({ operation, input });
      return {
        outcome: 'complete' as const,
        binding,
        integrationId: input.integrationId,
        consumer: 'oauth-client' as const,
      };
    };
  const unexpected = async () => {
    throw new Error('env consumer must not be called');
  };
  const app = createSecretBindingRoutes(
    {
      list: async () => [binding],
      get: async () => binding,
      create: async () => binding,
      replace: async () => binding,
      grant: unexpected,
      ungrant: unexpected,
      revoke: async () => binding,
    },
    {
      getIntegrationBindings: async ({ integrationId }) => ({
        integrationId,
        secretEnvBindingIds: {},
      }),
      bind: unexpected,
      unbind: unexpected,
      bindOAuthClientSecret: record('bind'),
      unbindOAuthClientSecret: record('unbind'),
    },
  );
  for (const operation of ['bind', 'unbind'] as const) {
    const response = await app.request(`/github/${operation}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'mcp-integration-oauth-client',
        integrationId: 'gmail',
        expectedRevision: 1,
      }),
    });
    expect(response.status).toBe(200);
  }
  expect(calls).toEqual([
    {
      operation: 'bind',
      input: { id: 'github', integrationId: 'gmail', expectedRevision: 1 },
    },
    {
      operation: 'unbind',
      input: { id: 'github', integrationId: 'gmail', expectedRevision: 1 },
    },
  ]);
  const extra = await app.request('/github/bind', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      kind: 'mcp-integration-oauth-client',
      integrationId: 'gmail',
      envName: 'TOKEN',
      expectedRevision: 1,
    }),
  });
  expect(extra.status).toBe(400);
  expect(calls).toHaveLength(2);
});

test('each mistake is named in fixed words, changes nothing and repeats nothing that was sent', async () => {
  const root = makeTempDir('station-secret-binding-refusals-');
  const loader = new ConfigLoader({ projectHomeDir: root });
  await loader.saveIntegration('github', {
    id: 'github',
    kind: 'mcp',
    transport: 'stdio',
    command: 'github-mcp',
    env: { TOKEN: 'declared' },
  });
  const service = new FileSecretBindingAdministration(root, {
    environment: { TOKEN: 'value' },
  });
  const app = withOperatorPrincipal(
    createSecretBindingRoutes(
      service,
      new SecretBindingIntegrationService(service, loader),
      { migrateStoredEnv: async () => Promise.reject(new Error('reached')) },
    ),
  );
  const send = async (path: string, data: unknown, method = 'POST') => {
    const response = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const { error } = await readJson<{ error?: string }>(response);
    return { status: response.status, error: error ?? '' };
  };
  const good = { id: 'demo', name: 'Demo', authRef: { env: 'TOKEN' } };
  expect((await send('/', good)).status).toBe(201);
  expect((await send('/', { ...good, id: 'gone' })).status).toBe(201);
  expect((await send('/gone/revoke', { expectedRevision: 1 })).status).toBe(
    200,
  );
  const before = await service.list();

  const secret = 'SENT-BY-MISTAKE';
  const bind = { integrationId: 'github', envName: 'TOKEN' };
  const revision = { expectedRevision: 1 };
  for (const [path, data, words, method] of [
    ['/', { ...good, id: 'new', value: secret }, "Station doesn't know"],
    ['/', { ...good, id: 'new', [secret]: 1 }, "Station doesn't know"],
    ['/', { ...good, id: secret }, 'lowercase letter'],
    ['/', { ...good, id: 'new', name: ' ' }, 'name must be'],
    ['/', { ...good, id: 'new', authRef: { env: `${secret}!` } }, 'authRef'],
    ['/', good, 'is in use'],
    ['/', { ...good, id: 'gone' }, 'is in use'],
    ['/', [], 'one JSON object. The fields are: id, name, authRef.'],
    ['/demo', { ...good, ...revision }, "Station doesn't know", 'PUT'],
    ['/demo/revoke', {}, 'expectedRevision must be'],
    ['/gone/revoke', { expectedRevision: 2 }, 'was withdrawn'],
    ['/gone/bind', { ...bind, expectedRevision: 2 }, 'was withdrawn'],
    ['/demo/bind', { ...bind, ...revision, value: secret }, "doesn't know"],
    ['/demo/bind', bind, 'expectedRevision must be'],
    [
      '/demo/bind',
      { ...bind, ...revision, integrationId: 'absent' },
      'No saved tool server',
    ],
    [
      '/demo/bind',
      { ...bind, ...revision, envName: 'OTHER' },
      'does not list this environment variable',
    ],
    [
      '/demo/bind',
      { ...bind, ...revision, kind: secret },
      'kind is missing or',
    ],
    [
      '/integrations/github/migrate-stored-env',
      { bindings: {} },
      'executionReview is missing or has the wrong form',
    ],
    [
      '/integrations/github/migrate-stored-env',
      { executionReview: 'a'.repeat(64), bindings: { TOKEN: secret } },
      'bindings is missing or has the wrong form',
    ],
  ] as [string, unknown, string, string?][]) {
    const refusal = await send(path, data, method);
    expect(refusal, `${path} ${words}`).toMatchObject({
      status: 400,
      error: expect.stringContaining(words),
    });
    expect(refusal.error).not.toContain(secret);
  }
  expect(await service.list()).toEqual(before);
});
