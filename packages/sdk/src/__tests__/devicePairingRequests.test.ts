import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authenticatedFetchMock, getJsonMock } = vi.hoisted(() => ({
  authenticatedFetchMock: vi.fn(),
  getJsonMock: vi.fn(),
}));
vi.mock('../client/http', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authenticatedFetch: authenticatedFetchMock,
  getJson: getJsonMock,
}));

import {
  confirmDevicePairingRequest,
  DevicePairingRequestActionError,
  denyDevicePairingRequest,
  fetchPairedDevices,
  pairedDeviceQueries,
} from '../query-domains/devicePairingRequests';

/**
 * #765 D5: the attention card's Approve/Deny must hit the SAME gated pairing
 * routes the Connections panel and `station environment access approve|deny`
 * use — POST …/confirm and DELETE …/:requestId — so the pairing family's
 * authorization decides, and approving from the card is the same service
 * call as the CLI approve.
 */
describe('device pairing request actions (#765 D5)', () => {
  beforeEach(() => {
    authenticatedFetchMock.mockReset();
  });

  it('approve POSTs the existing pairing confirm route', async () => {
    authenticatedFetchMock.mockResolvedValue({ ok: true } as Response);

    await confirmDevicePairingRequest(
      { requestId: 'req-1', matchNumber: '482913' },
      'http://station.test',
    );

    expect(authenticatedFetchMock).toHaveBeenCalledWith(
      'http://station.test/api/pairing/requests/req-1/confirm',
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchNumber: '482913' }),
      },
    );
  });

  it.each([false, true])(
    'keeps the explicit login answer on the wire (%s)',
    async (bindVerifiedIdentity) => {
      authenticatedFetchMock.mockResolvedValue(
        new Response(null, { status: 200 }),
      );
      await confirmDevicePairingRequest(
        { requestId: 'req-1', matchNumber: '482913', bindVerifiedIdentity },
        'http://station.test',
      );
      expect(JSON.parse(authenticatedFetchMock.mock.calls[0]![1].body)).toEqual(
        { matchNumber: '482913', bindVerifiedIdentity },
      );
    },
  );

  it('reports passkey review as pending rather than completed', async () => {
    authenticatedFetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'step_up_required',
          transaction: {
            id: 'review-1',
            reviewUrl: 'https://station.test:8443/consent/review-1',
            expiresAt: 42,
          },
        }),
        { status: 202 },
      ),
    );
    await expect(
      confirmDevicePairingRequest(
        { requestId: 'req-1', stage: true },
        'https://station.test',
      ),
    ).rejects.toMatchObject({
      status: 202,
      transaction: { id: 'review-1' },
    });
    expect(authenticatedFetchMock.mock.calls[0]?.[1].body).toBe('{}');
  });

  it('a direct confirm needs matchNumber before any fetch', async () => {
    await expect(
      confirmDevicePairingRequest(
        // @ts-expect-error JavaScript callers can omit the required number.
        { requestId: 'req-1' },
        'https://station.test',
      ),
    ).rejects.toMatchObject({ code: 'match_number_required' });
    expect(authenticatedFetchMock).not.toHaveBeenCalled();
  });

  it('deny DELETEs the existing pairing request route', async () => {
    authenticatedFetchMock.mockResolvedValue({ ok: true } as Response);

    await denyDevicePairingRequest('req-1', 'http://station.test');

    expect(authenticatedFetchMock).toHaveBeenCalledWith(
      'http://station.test/api/pairing/requests/req-1',
      { method: 'DELETE' },
    );
  });

  it('a refusal surfaces the HTTP status and server error code', async () => {
    authenticatedFetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: 'approval_requires_operator' }),
    } as Response);

    const failure = await confirmDevicePairingRequest(
      { requestId: 'req-1', matchNumber: '482913' },
      'http://station.test',
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DevicePairingRequestActionError);
    expect(failure).toMatchObject({
      status: 403,
      code: 'approval_requires_operator',
    });
  });

  it('a non-JSON failure body still yields a status-bearing error', async () => {
    authenticatedFetchMock.mockResolvedValue({
      ok: false,
      status: 410,
      json: async () => {
        throw new Error('no body');
      },
    } as unknown as Response);

    const failure = await denyDevicePairingRequest(
      'req-1',
      'http://station.test',
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DevicePairingRequestActionError);
    expect(failure).toMatchObject({ status: 410, code: undefined });
  });

  it('the request id is URL-encoded, never spliced raw', async () => {
    authenticatedFetchMock.mockResolvedValue({ ok: true } as Response);

    await confirmDevicePairingRequest(
      { requestId: 'req/../x', matchNumber: '482913' },
      'http://station.test',
    );

    expect(authenticatedFetchMock).toHaveBeenCalledWith(
      'http://station.test/api/pairing/requests/req%2F..%2Fx/confirm',
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchNumber: '482913' }),
      },
    );
  });
});

describe('paired-device identity query (#951 step 2)', () => {
  beforeEach(() => {
    getJsonMock.mockReset();
  });

  it('reads the current device records from the canonical pairing route', async () => {
    const devices = [
      {
        id: 'device-1',
        name: 'Casey’s Pixel',
        scope: 'chat:read',
        kind: 'device',
        createdAt: 1,
        activityTracking: 'tracked-since-issued',
        lastSeenFrom: null,
        usageCount: 0,
        lastActiveDay: null,
        revokedAt: null,
        revocation: { state: 'not-revoked' },
      },
    ];
    getJsonMock.mockResolvedValue(new Response(JSON.stringify({ devices })));

    await expect(fetchPairedDevices('https://station.test')).resolves.toEqual(
      devices,
    );
    expect(getJsonMock.mock.calls[0]?.[0]).toBe(
      'https://station.test/api/pairing/devices',
    );
  });

  it('keeps Station identities in separate caches', () => {
    expect(pairedDeviceQueries.list('https://a.test').queryKey).not.toEqual(
      pairedDeviceQueries.list('https://b.test').queryKey,
    );
  });

  it('refuses a successful response that has no device inventory', async () => {
    getJsonMock.mockResolvedValue(new Response('{}'));

    await expect(fetchPairedDevices('https://station.test')).rejects.toThrow(
      'Paired devices response is missing its device list',
    );
  });

  it('surfaces an HTTP refusal instead of treating it as an empty registry', async () => {
    getJsonMock.mockResolvedValue(new Response('', { status: 403 }));

    await expect(fetchPairedDevices('https://station.test')).rejects.toThrow(
      'Paired devices request failed (HTTP 403)',
    );
  });
});
