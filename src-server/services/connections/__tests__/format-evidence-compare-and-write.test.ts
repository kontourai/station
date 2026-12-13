import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { stillTheCheckedConfiguration } from '../provider-format-evidence.js';
import { ProviderService } from '../provider-service.js';
import { createConnectionServiceForTest } from './connection-service-test-helper.js';

const makeTempDir = trackTempDirs();
const KEY = 'sk-proxy-key-for-the-stub';

/**
 * A proxy that answers OpenAI's chat route with the protocol's own validation
 * error and has no other route, so the check tells one format from the rest.
 */
async function startProxy() {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0];
    seen.push(`${request.method} ${path}`);
    const answers = path === '/v1/chat/completions';
    response.writeHead(answers ? 400 : 404, {
      'content-type': 'application/json',
    });
    response.end(
      JSON.stringify({
        error: { message: 'bad', type: 'invalid_request_error' },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    posts: () => seen.filter((entry) => entry.startsWith('POST')).length,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

type StoredProvider = {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  capabilities: string[];
  config: Record<string, unknown>;
};

/** The real file-backed provider store, with the real lock around its file. */
async function build(baseUrl: string) {
  const home = makeTempDir('station-format-evidence-');
  const adapter = new FileStorageAdapter(home);
  const providerService = new ProviderService(
    adapter,
    async () => ({}) as never,
  );
  await providerService.saveProviderConnection({
    id: 'proxy-1',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: KEY, isProxy: true },
  } as never);
  const service = createConnectionServiceForTest(
    providerService as never,
    () => [] as never,
    async () => [],
    () => ({ connections: [] }),
    async () => ({}) as never,
    vi.fn(async () => ({})) as never,
  );
  const providersFile = join(home, 'config', 'providers.json');
  const stored = () =>
    (adapter.listProviderConnections() as unknown as StoredProvider[]).find(
      (provider) => provider.id === 'proxy-1',
    ) as StoredProvider;
  return { service, providersFile, stored };
}

/**
 * Another writer holds the provider file's lock while a check finishes and its
 * evidence write queues behind that lock; the holder edits the provider, then
 * lets go. The check's write lands last.
 */
async function checkWhileAnotherWriterEdits(
  proxy: Awaited<ReturnType<typeof startProxy>>,
  edit: (provider: StoredProvider) => StoredProvider,
) {
  const { service, providersFile, stored } = await build(proxy.baseUrl);
  const release = await acquireFileMutationLockAsync(
    `${providersFile}.mutation`,
  );
  let released = false;
  const letGo = async () => {
    if (released) return;
    released = true;
    await release();
  };
  try {
    const checking = service.checkSavedFormats('proxy-1');
    // The check has its answers; its write now waits on the held lock.
    await vi.waitFor(() => expect(proxy.posts()).toBe(6));
    await new Promise((resolve) => setTimeout(resolve, 200));

    const edited = edit(
      JSON.parse(readFileSync(providersFile, 'utf-8')).find(
        (provider: StoredProvider) => provider.id === 'proxy-1',
      ),
    );
    writeFileSync(providersFile, JSON.stringify([edited], null, 2));
    await letGo();
    const answered = await checking;
    return { answered, config: stored() };
  } finally {
    await letGo();
  }
}

describe('a format check keeps its answers only on the provider it asked, under the provider file’s lock', () => {
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
  });

  test('an edit to the address and name made while the write waits survives, and the stale answers are not stored', async () => {
    proxy = await startProxy();

    const { answered, config } = await checkWhileAnotherWriterEdits(
      proxy,
      (provider) => ({
        ...provider,
        name: 'Renamed proxy',
        config: { ...provider.config, baseUrl: 'http://127.0.0.1:1/v1' },
      }),
    );

    // The caller still reads what the check saw.
    expect(answered.formats['openai-chat']).toBe('answers');
    expect(config.name).toBe('Renamed proxy');
    expect(config.config.baseUrl).toBe('http://127.0.0.1:1/v1');
    expect(config.config.formatEvidence).toBeUndefined();
  });

  test('an edit that leaves the checked configuration alone survives, and the answers join the fresh record', async () => {
    proxy = await startProxy();

    const { config } = await checkWhileAnotherWriterEdits(
      proxy,
      (provider) => ({
        ...provider,
        name: 'Renamed proxy',
        config: { ...provider.config, defaultModel: 'edited-while-waiting' },
      }),
    );

    expect(config.name).toBe('Renamed proxy');
    expect(config.config.defaultModel).toBe('edited-while-waiting');
    expect(config.config.formatEvidence).toMatchObject({
      formats: { 'openai-chat': 'answers' },
      address: proxy.baseUrl,
    });
  });
});

describe('the configuration a check was asked of', () => {
  const asked = {
    baseUrl: 'http://proxy.example/v1',
    apiKey: KEY,
    apiFormat: 'detect',
    credentialRevision: 'rev-1',
  };

  test('is the same while address, format, key and revision are', () => {
    expect(stillTheCheckedConfiguration(asked, { ...asked, name: 'x' })).toBe(
      true,
    );
  });

  test.each([
    ['address', { baseUrl: 'http://other.example/v1' }],
    ['named format', { apiFormat: 'openai' }],
    ['key', { apiKey: 'sk-other' }],
    ['credential revision', { credentialRevision: 'rev-2' }],
  ])('is not the same once the %s changes', (_name, change) => {
    expect(stillTheCheckedConfiguration(asked, { ...asked, ...change })).toBe(
      false,
    );
  });
});
