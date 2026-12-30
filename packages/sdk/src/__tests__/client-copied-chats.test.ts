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

const chats = { deletable: 40, continued: 3, needed: 0, shared: 1 };

function answer(status: number, body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(body, { status }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('count and deletion stay scoped to the same encoded Project', async () => {
  const fetch = answer(200, { success: true, data: chats });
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
  answer(409, {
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
