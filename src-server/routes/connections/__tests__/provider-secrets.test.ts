import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { describe, expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { settledRows } from '../../../__test-utils__/settled-rows.js';
import { createConnectionRoutes } from '../connections.js';
import {
  ProviderKeyDestinationError,
  providerToCheck,
  redactConnectionSecrets,
  restoreConnectionSecrets,
} from '../provider-secrets.js';

function model(config: Record<string, unknown>): ConnectionConfig {
  return {
    id: 'litellm-work',
    kind: 'model',
    type: 'openai-compat',
    name: 'LiteLLM',
    enabled: true,
    status: 'ready',
    capabilities: ['llm'],
    prerequisites: [],
    config,
  };
}

describe('provider response secrets', () => {
  test('returns only a configured marker, never the saved value', () => {
    expect(
      redactConnectionSecrets(
        model({
          baseUrl: 'http://localhost:4000/v1',
          apiKey: 'sk-must-not-escape',
        }),
      ).config,
    ).toEqual({
      baseUrl: 'http://localhost:4000/v1',
      apiKeyConfigured: true,
    });
  });

  test('preserves the saved secret and its revision through an unrelated edit', () => {
    const existing = model({
      apiKey: 'sk-saved',
      baseUrl: 'https://old.test',
      credentialRevision: 'rev-saved',
    });
    const incoming = model({
      apiKeyConfigured: true,
      baseUrl: 'https://old.test/',
      defaultModel: 'glm-5.3',
    });

    expect(restoreConnectionSecrets(incoming, existing).config).toEqual({
      apiKey: 'sk-saved',
      baseUrl: 'https://old.test/',
      defaultModel: 'glm-5.3',
      credentialRevision: 'rev-saved',
    });
  });

  test('refuses to carry the saved secret to another address', () => {
    const existing = model({ apiKey: 'sk-saved', baseUrl: 'https://old.test' });
    const incoming = model({
      apiKeyConfigured: true,
      baseUrl: 'https://new.test',
    });

    expect(() => restoreConnectionSecrets(incoming, existing)).toThrow(
      ProviderKeyDestinationError,
    );
  });

  test('replaces the saved secret only when a new value is supplied, under a new revision', () => {
    const existing = model({
      apiKey: 'sk-saved',
      baseUrl: 'https://old.test',
      credentialRevision: 'rev-saved',
    });
    const incoming = model({
      apiKeyConfigured: true,
      apiKey: ' sk-replacement ',
      baseUrl: 'https://new.test',
    });

    const { credentialRevision, ...rest } = restoreConnectionSecrets(
      incoming,
      existing,
    ).config as Record<string, unknown>;
    expect(rest).toEqual({
      apiKey: 'sk-replacement',
      baseUrl: 'https://new.test',
    });
    expect(credentialRevision).toEqual(expect.any(String));
    expect(credentialRevision).not.toBe('rev-saved');
  });

  test('removes a saved secret only when the client explicitly requests it', () => {
    const existing = model({ apiKey: 'sk-saved', baseUrl: 'https://old.test' });
    const incoming = model({
      apiKeyConfigured: true,
      apiKeyClearRequested: true,
      baseUrl: 'https://new.test',
    });

    expect(restoreConnectionSecrets(incoming, existing).config).toEqual({
      baseUrl: 'https://new.test',
    });
  });
});

describe('a key inside the address', () => {
  const SAVED = 'https://user:PASSWORD@proxy.test/v1?key=URLKEY';

  test.each([
    [SAVED, 'https://proxy.test/v1'],
    ['https://proxy.test/v1?key=URLKEY', 'https://proxy.test/v1'],
    ['user:PASSWORD@proxy.test/v1?key=URLKEY', 'proxy.test/v1'],
    // Nothing to hide: shown exactly as written.
    ['http://localhost:4000/v1/', 'http://localhost:4000/v1/'],
    ['', ''],
  ])('%s is shown as %s', (baseUrl, shown) => {
    expect(redactConnectionSecrets(model({ baseUrl })).config.baseUrl).toBe(
      shown,
    );
  });

  test('saving another field keeps the whole address, and a saved key with it', () => {
    const existing = model({ baseUrl: SAVED, apiKey: 'sk-saved' });
    for (const baseUrl of ['https://proxy.test/v1', 'https://proxy.test/v1/'])
      expect(
        restoreConnectionSecrets(
          model({ baseUrl, apiKeyConfigured: true, defaultModel: 'glm-5.3' }),
          existing,
        ).config,
      ).toMatchObject({
        baseUrl: SAVED,
        apiKey: 'sk-saved',
        defaultModel: 'glm-5.3',
      });
  });

  test('says that a part is hidden, and lets it be taken out', () => {
    const shown = redactConnectionSecrets(model({ baseUrl: SAVED })).config;
    expect(shown).toEqual({
      baseUrl: 'https://proxy.test/v1',
      baseUrlHiddenPart: true,
    });
    const save = (config: Record<string, unknown>) =>
      restoreConnectionSecrets(model(config), model({ baseUrl: SAVED })).config;
    // The markers are answers only and are never saved.
    expect(save(shown)).toEqual({ baseUrl: SAVED });
    expect(save({ ...shown, baseUrlHiddenPartClear: true })).toEqual({
      baseUrl: 'https://proxy.test/v1',
    });
  });

  test('a new key is checked at the whole address, and never with the saved key', () => {
    const saved = model({
      baseUrl: 'https://proxy.test/v1?api-version=2026-10-01',
      apiKey: 'sk-saved',
      headers: { 'x-api-key': 'HEADERKEY' },
    });
    const { config } = redactConnectionSecrets(saved);
    expect(
      providerToCheck(model({ ...config, apiKey: 'sk-new' }), saved).config,
    ).toEqual({
      baseUrl: 'https://proxy.test/v1?api-version=2026-10-01',
      apiKey: 'sk-new',
      // Station's own mark for a new key. The saved headers are not here.
      credentialRevision: expect.any(String),
    });
    // Without a new key there is none, whatever the marker says.
    expect(providerToCheck(model(config), saved).config).not.toHaveProperty(
      'apiKey',
    );
    // Another address gets nothing of the saved one.
    expect(
      providerToCheck(
        model({ ...config, baseUrl: 'https://other.test/v1' }),
        saved,
      ).config.baseUrl,
    ).toBe('https://other.test/v1');
  });

  test('a new address is taken as written, without the old key in it', () => {
    expect(
      restoreConnectionSecrets(
        model({ baseUrl: 'https://other.test/v1' }),
        model({ baseUrl: SAVED }),
      ).config.baseUrl,
    ).toBe('https://other.test/v1');
  });
});

test('a setting Station does not know is named, not shown, and kept by a save', () => {
  const saved = model({
    baseUrl: 'https://proxy.test/v1',
    headers: { 'x-api-key': 'HEADERKEY' },
    modelRequestOptions: { user: 'BODYKEY' },
  });
  const shown = redactConnectionSecrets(saved).config;
  expect(shown).toEqual({
    baseUrl: 'https://proxy.test/v1',
    hiddenFields: ['headers', 'modelRequestOptions'],
  });
  expect(
    restoreConnectionSecrets(
      model({ ...shown, defaultModel: 'glm-5.3' }),
      saved,
    ).config,
  ).toEqual({ ...saved.config, defaultModel: 'glm-5.3' });
  // Written anew, or left out of the list, it is what the client says.
  expect(
    restoreConnectionSecrets(
      model({ ...shown, headers: { 'x-new': 'value' } }),
      saved,
    ).config.headers,
  ).toEqual({ 'x-new': 'value' });
  expect(
    restoreConnectionSecrets(model({ baseUrl: 'https://proxy.test/v1' }), saved)
      .config,
  ).toEqual({ baseUrl: 'https://proxy.test/v1' });
});

test('a hidden setting stays with the address it was saved for', () => {
  const saved = model({
    baseUrl: 'https://proxy.test/v1',
    apiKey: 'sk-saved',
    modelRequestOptions: { user: 'BODYKEY' },
  });
  const save = (config: Record<string, unknown>) => () =>
    restoreConnectionSecrets(model(config), saved);
  // A new key does not free the hidden setting for another address.
  expect(
    save({
      baseUrl: 'https://other.test/v1',
      apiKey: 'sk-new',
      hiddenFields: ['modelRequestOptions'],
    }),
  ).toThrow('Add a new provider for the other address.');
  // Without it, the other address is fine.
  expect(
    save({ baseUrl: 'https://other.test/v1', apiKey: 'sk-new' })().config,
  ).not.toHaveProperty('modelRequestOptions');
});

test('the hidden part of an address can go without entering the key again', () => {
  const saved = model({
    baseUrl: 'https://proxy.test/v1?tenant=HIDDEN',
    apiKey: 'sk-saved',
    modelRequestOptions: { user: 'BODYKEY' },
  });
  const cleared = {
    ...redactConnectionSecrets(saved).config,
    baseUrlHiddenPartClear: true,
  };
  expect(restoreConnectionSecrets(model(cleared), saved).config).toMatchObject({
    baseUrl: 'https://proxy.test/v1',
    apiKey: 'sk-saved',
    modelRequestOptions: { user: 'BODYKEY' },
  });
  // The marker does not open any other address.
  expect(() =>
    restoreConnectionSecrets(
      model({ ...cleared, baseUrl: 'https://other.test/v1' }),
      saved,
    ),
  ).toThrow(ProviderKeyDestinationError);
});

test('the hidden part of an address never disappears without a word', () => {
  const saved = model({ baseUrl: 'https://me:HIDDEN@proxy.test/v1' });
  const shown = redactConnectionSecrets(saved).config;
  const save = (baseUrl: string) =>
    restoreConnectionSecrets(model({ ...shown, baseUrl }), saved).config;
  // The same address, only typed differently.
  for (const same of ['https://PROXY.test/v1', 'https://proxy.test:443/v1/'])
    expect(save(same)).toEqual({ baseUrl: 'https://me:HIDDEN@proxy.test/v1' });
  expect(() => save('https://other.test/v1')).toThrow(
    'Enter the whole new address',
  );
  // With its own user and password it says everything itself.
  expect(save('https://you:NEW@other.test/v1')).toEqual({
    baseUrl: 'https://you:NEW@other.test/v1',
  });
});

test('the saved key cannot be asked for by naming it as a hidden setting', () => {
  const saved = model({ baseUrl: 'https://proxy.test/v1', apiKey: 'sk-saved' });
  expect(
    restoreConnectionSecrets(
      model({ baseUrl: 'https://other.test/v1', hiddenFields: ['apiKey'] }),
      saved,
    ).config,
  ).toEqual({ baseUrl: 'https://other.test/v1' });
});

describe('what another Station is shown', () => {
  const provider = model({
    baseUrl: 'https://user:PASSWORD@proxy.test/v1?key=URLKEY',
    apiKey: 'sk-must-not-escape',
    headers: { 'x-api-key': 'HEADERKEY' },
    defaultModel: 'glm-5.3',
    modelOptions: [{ id: 'glm-5.3', name: 'GLM 5.3' }],
  });
  const routes = (isStation: boolean) =>
    createConnectionRoutes(
      {
        savedModelProviders: () => [{ id: provider.id, settings: 'saved' }],
        askModelProvider: async () => ({}),
        describeModelProvider: () => provider,
        readConnection: async () => ({
          status: 'found',
          connection: provider,
        }),
      } as never,
      { isStation: () => isStation },
    );

  test('a provider’s models, and nothing about where it is or how it signs in', async () => {
    const answer = await settledRows(routes(true), '/models');
    expect(answer.data[0].config).toEqual({
      defaultModel: 'glm-5.3',
      modelOptions: [{ id: 'glm-5.3', name: 'GLM 5.3' }],
    });
    expect(JSON.stringify(answer)).not.toMatch(
      /PASSWORD|URLKEY|HEADERKEY|proxy\.test|sk-must/,
    );
  });

  test('no provider by its id; the owner still opens it', async () => {
    expect((await routes(true).request('/litellm-work')).status).toBe(404);
    const own = await routes(false).request('/litellm-work');
    expect(own.status).toBe(200);
    expect((await readJson(own)).data.config.baseUrl).toBe(
      'https://proxy.test/v1',
    );
  });
});
