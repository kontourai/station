import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import { WORKTREE_DISCARD_REFUSAL_DETAIL } from '@kontourai/station-contracts/workspace-isolation';
import { beforeEach, expect, test, vi } from 'vitest';

const transport = vi.hoisted(() => ({ getJson: vi.fn(), mutateJson: vi.fn() }));
// Only the transport is replaced: the client reads bodies and builds its
// refusals with the real helpers.
vi.mock('../client/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/http')>()),
  ...transport,
}));

import {
  discardRefusalMessage,
  discardSessionWorktree,
  getSessionWorktreeSettlement,
} from '../client/worktree-settlement';

const options = {
  requestScope: { apiBase: 'http://station.test', authorityKey: 'owner' },
};
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const path =
  'http://station.test/api/orchestration/sessions/session%2Fa/worktree-settlement';
beforeEach(() => vi.resetAllMocks());

test('reads the worktree a chat holds; Git is asked only with inspect', async () => {
  const data = { settlement: null, worktree: null };
  transport.getJson.mockImplementation(async () =>
    answer({ success: true, data }),
  );
  await expect(
    getSessionWorktreeSettlement('http://station.test', 'session/a', options),
  ).resolves.toEqual(data);
  await getSessionWorktreeSettlement('http://station.test', 'session/a', {
    ...options,
    inspect: true,
  });
  // `inspect` is the client's own option, not a transport one.
  expect(transport.getJson.mock.calls).toEqual([
    [path, options],
    [`${path}?inspect=1`, options],
  ]);
});

test('a discard names its outcome and sends what the person accepted', async () => {
  const settlement = { state: 'settled', outcome: 'discarded' };
  transport.mutateJson.mockResolvedValue(
    answer({ success: true, data: { status: 'recorded', settlement } }, 201),
  );
  const request = {
    requestKey: 'discard-1',
    expectedHead: 'a'.repeat(40),
    acceptUncommittedLoss: true,
  };
  await expect(
    discardSessionWorktree(
      'http://station.test',
      'session/a',
      request,
      options,
    ),
  ).resolves.toMatchObject({ settlement });
  expect(transport.mutateJson).toHaveBeenCalledWith(path, 'POST', options, {
    ...request,
    outcome: 'discarded',
  });
});

test.each([
  { requestKey: 'leave', leaveFolder: true, expectedHead: 'b'.repeat(40) },
  { requestKey: 'clear', expectedAbsent: true },
] as const)('sends the exact $requestKey discard choice', async (request) => {
  transport.mutateJson.mockResolvedValue(
    answer({ success: true, data: { settlement: { state: 'settled' } } }, 201),
  );
  await discardSessionWorktree(
    'http://station.test',
    'session/a',
    request,
    options,
  );
  expect(transport.mutateJson).toHaveBeenCalledWith(path, 'POST', options, {
    ...request,
    outcome: 'discarded',
  });
});

test('a refusal keeps its status and its code for the caller', async () => {
  transport.mutateJson.mockResolvedValue(
    answer(
      {
        success: false,
        code: 'branch-moved',
        error: 'Branch moved; nothing was removed.',
      },
      409,
    ),
  );
  await expect(
    discardSessionWorktree(
      'http://station.test',
      'session/a',
      { requestKey: 'discard-1' },
      options,
    ),
  ).rejects.toMatchObject({ status: 409, code: 'branch-moved' });
});

test.each([
  [true, true],
  [true, false],
  [false, true],
])(
  'uses the server copy only with the Station marker (%s) and discard detail (%s)',
  async (verified, tagged) => {
    const error = 'The branch changed since you opened Discard.';
    transport.mutateJson.mockResolvedValue(
      Response.json(
        {
          success: false,
          code: tagged ? 'branch-moved' : 'already-settled',
          error,
          ...(tagged
            ? { details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL } }
            : {}),
        },
        {
          status: 409,
          headers: verified
            ? { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE }
            : {},
        },
      ),
    );
    const thrown = await discardSessionWorktree(
      'http://station.test',
      'session/a',
      { requestKey: 'discard-1' },
      options,
    ).catch((failure: unknown) => failure);
    expect(thrown).toBeInstanceOf(Error);
    expect(discardRefusalMessage(thrown)).toBe(
      verified && tagged ? error : undefined,
    );
  },
);

test('a Session id is required before any request is made', async () => {
  await expect(
    getSessionWorktreeSettlement('http://station.test', '', options),
  ).rejects.toThrow('Session identity is required');
  expect(transport.getJson).not.toHaveBeenCalled();
});
