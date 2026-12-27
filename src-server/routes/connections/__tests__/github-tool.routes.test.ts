import { join } from 'node:path';
import { Hono } from 'hono';
import { beforeEach, expect, test, vi } from 'vitest';
import { installationsFixture } from '../../../__test-utils__/installations-fixture.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import type { Installations } from '../../../services/engines/installations.js';
import type { GitHubTool } from '../../../services/setup/github-tool.js';
import { githubToolFolder } from '../../../services/setup/station-tools.js';
import { createGitHubToolRoutes } from '../github-tool.js';

const temp = trackTempDirs();
let home: string;
let installations: Installations;
let found: string | null;
let current: boolean;
let end: (result: { exitCode: number | null; reason?: string }) => void;
/** The tool, with its download stood in for. */
const tool = {
  version: '2.0.0',
  build: { file: 'gh', bytes: 14_000_000, sha256: '' },
  progress: undefined as number | undefined,
  failure: undefined as string | undefined,
  fetch: vi.fn(),
};
beforeEach(() => {
  home = temp('github-tool-routes-');
  installations = installationsFixture(home);
  found = null;
  current = true;
  tool.progress = undefined;
  tool.failure = undefined;
  tool.fetch.mockReset().mockImplementation(
    (signal: AbortSignal) =>
      new Promise((resolve) => {
        end = resolve;
        signal.addEventListener('abort', () => resolve({ exitCode: null }));
      }),
  );
});

function app(who: 'operator' | 'agent' | 'internal' | 'nobody' = 'operator') {
  const router = new Hono();
  router.use('*', async (c, next) => {
    if (who !== 'nobody') {
      const principal = {
        // An agent's tools call Station with its own internal key.
        kind: who === 'internal' ? 'internal' : 'credential',
        credential: 'fixture-owner',
        authority: 'operator-credential',
        source: 'bearer',
      } as const;
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
      bindRuntimeLocalOperator(c.req.raw, principal);
    }
    if (who === 'agent')
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        boundOperator: true,
        caller: { sessionId: 'fixture', assurance: 'bound' },
      });
    await next();
  });
  router.route(
    '/',
    createGitHubToolRoutes({
      tool: tool as unknown as GitHubTool,
      installations,
      current: () => current,
      find: async () => found,
    }),
  );
  const send = (method: string, number?: string) =>
    router.request('/', {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(number ? { number } : {}),
    });
  return {
    read: async () => (await json(await router.request('/'))).data,
    get: () => router.request('/'),
    send,
  };
}

test('one press fetches it, a second one joins, and everybody sees how far it is', async () => {
  const { read, send } = app();
  expect(await read()).toEqual({
    version: '2.0.0',
    bytes: 14_000_000,
    number: 'fixture.1',
  });
  expect((await send('POST', 'fixture.1')).status).toBe(200);
  tool.progress = 9_000_000;
  expect(await read()).toMatchObject({ received: 9_000_000 });
  expect((await send('POST', 'fixture.1')).status).toBe(200);
  expect(tool.fetch).toHaveBeenCalledTimes(1);
  found = join(githubToolFolder(home), 'gh');
  vi.stubEnv('STATION_HOME', home);
  end({ exitCode: 0 });
  await vi.waitFor(async () =>
    expect(await read()).not.toHaveProperty('received'),
  );
  expect(await read()).toMatchObject({ found: 'station' });
  vi.unstubAllEnvs();
});

test('the person’s own is there: nothing is fetched', async () => {
  found = join(temp('own-gh-'), 'gh');
  const { read, send } = app();
  expect(await read()).toMatchObject({ found: 'person' });
  expect((await send('POST', 'fixture.1')).status).toBe(200);
  expect(tool.fetch).not.toHaveBeenCalled();
});

test('Stop ends it, with the present number only', async () => {
  const { read, send } = app();
  await send('POST', 'fixture.1');
  expect((await send('DELETE', 'fixture.1')).status).toBe(409);
  expect(await read()).toHaveProperty('received');
  expect((await send('DELETE', 'fixture.2')).status).toBe(200);
  await vi.waitFor(async () =>
    expect(await read()).not.toHaveProperty('received'),
  );
  expect(await read()).not.toHaveProperty('failure');
});

test('an old number starts nothing; one is needed', async () => {
  const { send } = app();
  for (const number of [undefined, 'fixture.0', 'other.1']) {
    const answer = await send('POST', number);
    expect(answer.status).toBe(409);
    expect(await json(answer)).toMatchObject({
      code: 'installation-changed',
      data: { number: 'fixture.1' },
    });
  }
  expect(tool.fetch).not.toHaveBeenCalled();
});

test('something else is being installed: it says what, and starts nothing', async () => {
  await installations.download('fixture.1', {
    tool: { id: 'goose', name: 'Goose' },
    allowed: () => true,
    run: () => new Promise(() => {}),
  });
  const { read, send } = app();
  const answer = await send('POST', 'fixture.2');
  expect(answer.status).toBe(409);
  expect(await json(answer)).toMatchObject({
    code: 'installation-running',
    error: 'Goose is being installed. Wait for it to finish.',
  });
  expect(await read()).toMatchObject({ other: 'Goose' });
  expect(tool.fetch).not.toHaveBeenCalled();
});

test.each(['agent', 'internal', 'nobody'] as const)(
  '%s learns nothing and changes nothing',
  async (who) => {
    const { get, send } = app(who);
    for (const answer of [
      await get(),
      await send('POST', 'fixture.1'),
      await send('DELETE', 'fixture.1'),
    ]) {
      expect(answer.status).toBe(403);
      expect(await json(answer)).toMatchObject({ code: 'operator_only' });
    }
    expect(tool.fetch).not.toHaveBeenCalled();
    expect(await installations.read()).toEqual({
      state: 'none',
      number: 'fixture.1',
    });
  },
);

test('a credential that no longer stands starts nothing', async () => {
  current = false;
  expect((await app().send('POST', 'fixture.1')).status).toBe(403);
  expect(tool.fetch).not.toHaveBeenCalled();
});
