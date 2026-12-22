import { beforeEach, expect, test, vi } from 'vitest';

const transport = vi.hoisted(() => ({ getJson: vi.fn(), mutateJson: vi.fn() }));
// Only the transport is replaced: the clients read bodies and build their
// refusals with the real helpers.
vi.mock('../client/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/http')>()),
  ...transport,
}));

import { StationHttpError } from '../client/api-error-message';
import {
  getConversationPullRequestLinks,
  getPullRequestReferences,
  linkConversationPullRequest,
  unlinkConversationPullRequest,
} from '../client/conversation-pull-request-links';

const options = {
  requestScope: { apiBase: 'http://station.test', authorityKey: 'owner' },
};
const identity = {
  provider: 'github',
  host: 'forge.test',
  repository: { owner: 'team/nested', name: 'repo' },
  ref: '17',
};
const response = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
beforeEach(() => vi.resetAllMocks());

test('encodes the Conversation id and preserves exact link identity', async () => {
  transport.getJson.mockResolvedValue(
    response({
      conversationId: 'conversation/a',
      observedAt: '2026-09-12T00:00:00Z',
      links: [],
    }),
  );
  await getConversationPullRequestLinks(
    'http://station.test',
    'conversation/a',
    options,
  );
  expect(transport.getJson).toHaveBeenCalledWith(
    'http://station.test/api/conversation-pull-requests/conversation%2Fa',
    options,
  );
  transport.mutateJson.mockImplementation(async () =>
    response({ conversationId: 'conversation/a' }),
  );
  await linkConversationPullRequest(
    'http://station.test',
    'conversation/a',
    identity,
    options,
  );
  await unlinkConversationPullRequest(
    'http://station.test',
    'conversation/a',
    identity,
    options,
  );
  expect(
    transport.mutateJson.mock.calls.map((call) => call.slice(1, 4)),
  ).toEqual([
    ['POST', options, identity],
    ['DELETE', options, identity],
  ]);
});

test('rejects a response for another Conversation', async () => {
  transport.getJson.mockResolvedValue(
    response({
      conversationId: 'different',
      observedAt: '2026-09-12T00:00:00Z',
      links: [],
    }),
  );
  await expect(
    getConversationPullRequestLinks(
      'http://station.test',
      'conversation/a',
      options,
    ),
  ).rejects.toThrow('wrong identity');
});

test('reads pull request references for a Project and Session with one query', async () => {
  transport.getJson.mockResolvedValue(
    response({ available: false, reason: 'No remote', cause: 'no-remote' }),
  );
  await expect(
    getPullRequestReferences(
      'http://station.test',
      { project: 'my project', thread: 's/1', search: 'a&b' },
      options,
    ),
  ).resolves.toEqual({
    available: false,
    reason: 'No remote',
    cause: 'no-remote',
  });
  expect(transport.getJson).toHaveBeenCalledWith(
    'http://station.test/api/pull-requests/references?project=my+project&thread=s%2F1&q=a%26b',
    options,
  );
  transport.getJson.mockResolvedValue(response({ available: true }));
  await expect(
    getPullRequestReferences('http://station.test', { project: 'p' }, options),
  ).rejects.toThrow('Pull request references response is malformed');
});

test("keeps an older host's preview refusal code for the composer to explain", async () => {
  transport.getJson.mockResolvedValue(
    new Response(
      JSON.stringify({
        success: false,
        error: 'Enable Pull request references in Settings.',
        code: 'feature_preview_disabled',
        previewId: 'pull-request-references',
      }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    ),
  );
  const refusal = await getPullRequestReferences(
    'http://station.test',
    { project: 'p', ref: '12' },
    options,
  ).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(StationHttpError);
  expect(refusal).toMatchObject({
    status: 404,
    code: 'feature_preview_disabled',
  });
});
