import { afterEach, expect, test, vi } from 'vitest';
import { StationHttpError } from '../client/api-error-message';
import {
  deleteCopiedProjectChats,
  readCopiedProjectChats,
} from '../client/copied-chats';
import {
  StationRequestAuthorityError,
  setClientCredentialResolver,
} from '../client/http';
import { getProjectChatDefaults } from '../client/projects';

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

const view = {
  version: 'station.project-chat-defaults/v1',
  projectSlug: 'alpha',
  model: { selection: 'fixed', lastUsed: [] },
  approvalMode: { selection: 'fixed', resolved: { source: 'none' } },
};

function respond(status: number, body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(body, { status }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

test('reads the view from its route', async () => {
  const fetch = respond(200, { success: true, data: view });
  await expect(
    getProjectChatDefaults('https://station.example', 'alpha'),
  ).resolves.toEqual(view);
  expect(String(fetch.mock.calls[0][0])).toBe(
    'https://station.example/api/projects/alpha/chat-defaults',
  );
});

test.each([
  [404, 'an older Station without the route, or no such Project'],
  [501, 'a Station that does not compose it'],
])('a %i (%s) is no Project layer, not a failure', async (status) => {
  respond(status, { success: false, error: 'unavailable' });
  await expect(
    getProjectChatDefaults('https://station.example', 'alpha'),
  ).resolves.toBeNull();
});

test('any other failure, or a shape it does not know, throws', async () => {
  respond(500, { success: false, error: 'storage unavailable' });
  await expect(
    getProjectChatDefaults('https://station.example', 'alpha'),
  ).rejects.toThrow();
  respond(200, { success: true, data: { ...view, version: 'v2' } });
  await expect(
    getProjectChatDefaults('https://station.example', 'alpha'),
  ).rejects.toThrow('Invalid Project chat defaults.');
});

const chats = { deletable: 40, continued: 3, needed: 0, shared: 1 };

test('count and deletion stay scoped to the same encoded Project', async () => {
  const fetch = respond(200, { success: true, data: chats });
  const project = 'acme & web';
  await expect(
    readCopiedProjectChats('http://station.test', project),
  ).resolves.toEqual(chats);
  await deleteCopiedProjectChats('http://station.test', project);
  const address =
    'http://station.test/api/orchestration/copied-chats?project=acme%20%26%20web';
  expect(
    fetch.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET']),
  ).toEqual([
    [address, 'GET'],
    [address, 'DELETE'],
  ]);
});

test('a refusal keeps its code', async () => {
  respond(409, {
    success: false,
    error: 'Turn off copying chats from other tools first.',
    code: 'copying_is_on',
  });
  const refusal = await deleteCopiedProjectChats(
    'http://station.test',
    'acme-web',
  ).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(StationHttpError);
  expect(refusal).toMatchObject({ status: 409, code: 'copying_is_on' });
});

test('a successful deletion reply is rejected if the operator changed during the request', async () => {
  let current = true;
  const scope = {
    apiBase: 'https://station.test',
    authorityKey: 'operator-a',
    isCurrent: () => current,
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    current = false;
    return Response.json({ success: true, data: chats });
  });
  vi.stubGlobal('fetch', fetch);

  await expect(
    deleteCopiedProjectChats(scope.apiBase, 'acme', { requestScope: scope }),
  ).rejects.toBeInstanceOf(StationRequestAuthorityError);
  expect(fetch).toHaveBeenCalledOnce();
});
