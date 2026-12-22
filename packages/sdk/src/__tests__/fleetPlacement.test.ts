import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  StationRequestAuthorityError,
  setClientCredentialResolver,
} from '../client/http';
import { checkFleetPlacement } from '../query-domains/fleetPlacement';

const scope = { apiBase: 'https://station.test', authorityKey: 'owner' };
const input = {
  projectSlug: 'mine',
  localProjectId: 'local',
  portableProjectId: 'shared',
  resourceId: 'repo',
  agentId: 'worker',
  destinations: [{ environmentId: 'remote', updatedAt: 2 }],
};
const data = {
  checkedAt: Date.now(),
  recommendedId: null,
  candidates: [{ environmentId: 'remote', outcome: 'offline' }],
};

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ success: true, data })),
  );
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
});
afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('sends exactly the comparison to the captured Station and refuses a different caller', async () => {
  await expect(
    checkFleetPlacement({ ...scope, authorityKey: 'other' }, input),
  ).rejects.toBeInstanceOf(StationRequestAuthorityError);
  expect(fetch).not.toHaveBeenCalled();
  await expect(checkFleetPlacement(scope, input)).resolves.toEqual(data);
  expect(fetch).toHaveBeenCalledWith(
    `${scope.apiBase}/api/project-contributions/placement`,
    expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }),
  );
});

test.each([
  { recommendedId: 'other' },
  { recommendedId: 'remote' },
  { candidates: [] },
  { candidates: [{ environmentId: 'remote', outcome: 'available' }] },
])('rejects an inconsistent result %j', async (edit) => {
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ success: true, data: { ...data, ...edit } }),
  );
  await expect(checkFleetPlacement(scope, input)).rejects.toThrow(
    'Invalid Station comparison',
  );
});
