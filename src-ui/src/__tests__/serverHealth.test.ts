import { HEALTH_PROBE_TIMEOUT_MS } from '@kontourai/station-connect';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import {
  clientProtocolHeaders,
  resetClientProtocolObservations,
} from '@kontourai/station-shared/client-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkServerHealth,
  checkServerHealthDetailed,
  probeServerConnection,
  setStationHealthRouteResolver,
} from '../lib/serverHealth';

const handshake = {
  schemaVersion: 1,
  environmentId: 'environment-1',
  authentication: { scheme: 'bearer', protocolVersion: 1 },
  transports: { http: 1, sse: 1, websocket: 1 },
  compatibility: {
    serverVersion: '0.4.1',
    protocolVersion: 1,
    minClientProtocol: 1,
  },
};

afterEach(() => {
  setStationHealthRouteResolver(undefined);
  resetClientProtocolObservations();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('checkServerHealth', () => {
  it('propagates a caller-owned abort signal to the status request', async () => {
    const controller = new AbortController();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null));

    await expect(
      checkServerHealth(
        'https://station.example.test',
        undefined,
        controller.signal,
      ),
    ).resolves.toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      'https://station.example.test/api/system/status',
      expect.objectContaining({ signal: controller.signal }),
    );
  });
});

describe('probeServerConnection', () => {
  const brokerRoute = {
    brokerOrigin: 'https://broker.example.test',
    scope: {
      stationId: '11111111-1111-4111-8111-111111111111',
      enrollmentId: '22222222-2222-4222-8222-222222222222',
      routingGeneration: 1,
      browserOrigin: 'https://client.example.test',
    },
  };

  it('reads a pinned local Station’s handshake and identity through the native shell, never the webview', async () => {
    const direct = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('the webview cannot reach the listener'));
    const handshakeTransport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(handshake));
    const identityTransport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ bootId: 'pinned-boot' }));
    setStationHealthRouteResolver(() => ({
      kind: 'native-direct',
      isCurrent: () => true,
      handshakeTransport,
      identityTransport,
    }));
    await expect(
      probeServerConnection(
        'https://127.0.0.1:4100',
        undefined,
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: true, bootId: 'pinned-boot' });
    expect(String(handshakeTransport.mock.calls[0]?.[0])).toBe(
      `https://127.0.0.1:4100${PUBLIC_STATION_HANDSHAKE_PATH}`,
    );
    expect(identityTransport).toHaveBeenCalledOnce();
    expect(direct).not.toHaveBeenCalled();
  });

  it('sends both public and protected health requests through the selected encrypted route', async () => {
    const direct = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('direct Station HTTP must not be used'));
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(handshake))
      .mockResolvedValueOnce(Response.json({ bootId: 'broker-boot' }));
    setStationHealthRouteResolver((_origin, route, authenticated) =>
      route === brokerRoute
        ? {
            kind: 'relay',
            transport,
            isCurrent: () => true,
            clientOrigin: brokerRoute.scope.browserOrigin,
            ...(authenticated
              ? {
                  identityTransport: (url, init) =>
                    transport(url, {
                      ...init,
                      headers: {
                        ...Object.fromEntries(new Headers(init?.headers)),
                        Authorization: 'Bearer approved-device-credential',
                        'X-Station-Account-Continuation': 'continuation',
                        'X-Station-Account-Proof': 'fresh-proof',
                      },
                    }),
                }
              : {}),
          }
        : { kind: 'reject' },
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        undefined,
        null,
        new AbortController().signal,
        brokerRoute,
      ),
    ).resolves.toEqual({ ok: true, bootId: 'broker-boot' });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(
      new Headers(transport.mock.calls[0]?.[1]?.headers).has('Authorization'),
    ).toBe(false);
    expect(
      new Headers(transport.mock.calls[0]?.[1]?.headers).get('Origin'),
    ).toBe(brokerRoute.scope.browserOrigin);
    expect(
      new Headers(transport.mock.calls[1]?.[1]?.headers).get('Authorization'),
    ).toBe('Bearer approved-device-credential');
    expect(
      new Headers(transport.mock.calls[1]?.[1]?.headers).get(
        'X-Station-Account-Proof',
      ),
    ).toBe('fresh-proof');
    expect(direct).not.toHaveBeenCalled();
  });

  it('refuses a broker probe without a current route resolver', async () => {
    const direct = vi.spyOn(globalThis, 'fetch');
    await expect(
      probeServerConnection(
        'https://station.example.test',
        undefined,
        null,
        new AbortController().signal,
        brokerRoute,
      ),
    ).resolves.toEqual({ ok: false, reason: 'unreachable' });
    expect(direct).not.toHaveBeenCalled();
  });

  it('reports missing application authority as authentication failure after the public relay handshake', async () => {
    const direct = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('direct Station HTTP must not be used'));
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(handshake));
    setStationHealthRouteResolver((_origin, route) =>
      route === brokerRoute
        ? {
            kind: 'relay',
            transport,
            isCurrent: () => true,
            clientOrigin: brokerRoute.scope.browserOrigin,
          }
        : { kind: 'reject' },
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        undefined,
        null,
        new AbortController().signal,
        brokerRoute,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'authentication-failed',
      evidence: {
        kind: 'local-authority',
        code: 'station_application_authority_required',
      },
    });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(direct).not.toHaveBeenCalled();
  });

  it('prioritizes both lightweight health reads in a browser', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(handshake))
      .mockResolvedValueOnce(Response.json({ bootId: 'boot-1' }));

    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: true, bootId: 'boot-1' });
    expect(
      request.mock.calls.map(([url, init]) => [
        new URL(String(url)).pathname,
        init?.priority,
      ]),
    ).toEqual([
      [PUBLIC_STATION_HANDSHAKE_PATH, 'high'],
      ['/api/system/identity', 'high'],
    ]);
  });

  it.each([
    ['404', () => Promise.resolve(new Response(null, { status: 404 }))],
    ['invalid JSON', () => Promise.resolve(new Response('<html>'))],
    ['transport error', () => Promise.reject(new TypeError('offline'))],
    ['null JSON', () => Promise.resolve(Response.json(null))],
  ] as const)(
    'forgets cross-origin header acceptance after a %s re-handshake',
    async (_label, respond) => {
      const url = 'https://station.example.test';
      vi.stubGlobal('location', {
        href: 'https://client.example.test/',
        origin: 'https://client.example.test',
      });
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          Response.json({
            ...handshake,
            compatibility: {
              ...handshake.compatibility,
              capabilities: { clientProtocolHeader: 1 },
            },
          }),
        )
        .mockResolvedValueOnce(Response.json({ bootId: 'boot-1' }));
      const probe = () =>
        probeServerConnection(
          url,
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        );
      expect(await probe()).toEqual({ ok: true, bootId: 'boot-1' });
      expect(clientProtocolHeaders(`${url}/api/projects`)).toHaveProperty(
        'X-Station-Client-Protocol',
      );
      vi.mocked(fetch).mockImplementationOnce(respond);
      expect(await probe()).toMatchObject({ ok: false });
      expect(
        clientProtocolHeaders(`${url}/api/projects`),
        'failed re-handshake must forget cross-origin header acceptance',
      ).toEqual({});
    },
  );

  it('returns verified boot identity after an authenticated handshake', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(handshake))
      .mockResolvedValueOnce(Response.json({ bootId: 'boot-1' }));

    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: true, bootId: 'boot-1' });
    expect(vi.mocked(fetch).mock.calls[1][1]).toMatchObject({
      headers: { Authorization: 'Bearer fixture-credential' },
    });
  });

  it.each([
    [
      'identity-mismatch',
      Response.json({ ...handshake, environmentId: 'environment-2' }),
    ],
    [
      'unsupported-capability-version',
      Response.json({ ...handshake, schemaVersion: 2 }),
    ],
  ] as const)(
    'returns %s before protected access',
    async (reason, response) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({ ok: false, reason });
      expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    },
  );

  it('aborts with the shared probe timeout when the host never responds', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        (_input, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      );

      const pending = probeServerConnection(
        'https://station.example.test',
        undefined,
        null,
        new AbortController().signal,
      );
      // Nothing should abort before the shared timeout elapses.
      await vi.advanceTimersByTimeAsync(HEALTH_PROBE_TIMEOUT_MS - 1);
      await vi.advanceTimersByTimeAsync(1);

      await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  describe('the probe deadline covers steps that take no abort signal', () => {
    // The route resolver runs host IPC for a native relay route and is not
    // handed the probe's signal. A probe that never settles leaves the health
    // coordinator queueing every later trigger behind it.
    async function settledAfter(
      pending: Promise<unknown>,
      advance: () => Promise<unknown>,
    ) {
      let settled: unknown = 'still pending';
      void pending.then((result) => {
        settled = result;
      });
      await advance();
      return settled;
    }

    it('times out when the route resolver never settles', async () => {
      vi.useFakeTimers();
      try {
        const direct = vi.spyOn(globalThis, 'fetch');
        setStationHealthRouteResolver(() => new Promise<never>(() => {}));

        const pending = probeServerConnection(
          'https://station.example.test',
          undefined,
          null,
          new AbortController().signal,
        );

        expect(
          await settledAfter(pending, () =>
            vi.advanceTimersByTimeAsync(HEALTH_PROBE_TIMEOUT_MS - 1),
          ),
        ).toBe('still pending');
        expect(
          await settledAfter(pending, () => vi.advanceTimersByTimeAsync(1)),
        ).toEqual({ ok: false, reason: 'timeout' });
        expect(direct).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('reads a resolver that hangs after the handshake answered as busy', async () => {
      vi.useFakeTimers();
      try {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
          Response.json(handshake),
        );
        setStationHealthRouteResolver((_origin, _route, authenticated) =>
          authenticated ? new Promise<never>(() => {}) : null,
        );

        const pending = probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        );

        expect(
          await settledAfter(pending, () =>
            vi.advanceTimersByTimeAsync(HEALTH_PROBE_TIMEOUT_MS),
          ),
        ).toEqual({ ok: false, reason: 'busy' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('settles when the caller aborts a probe whose resolver never settles', async () => {
      const controller = new AbortController();
      setStationHealthRouteResolver(() => new Promise<never>(() => {}));

      const pending = probeServerConnection(
        'https://station.example.test',
        undefined,
        null,
        controller.signal,
      );

      expect(
        await settledAfter(pending, async () => {
          controller.abort();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }),
      ).toEqual({ ok: false, reason: 'unreachable' });
    });
  });

  /**
   * station#2327 — the handshake answered, so the address is proven to
   * respond; the authenticated identity read that follows it then waited in
   * the desktop broker's queue behind a stalled Station. That is "busy", not
   * "Can't connect".
   */
  describe('a Station that answered the handshake but not the identity read is busy (station#2327)', () => {
    it('reads the probe deadline on the identity step as busy', async () => {
      vi.useFakeTimers();
      try {
        vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(Response.json(handshake))
          .mockImplementationOnce(
            (_input, init?: RequestInit) =>
              new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () =>
                  reject(
                    Object.assign(
                      new Error('Native Station request failed: cancelled'),
                      { code: 'cancelled' },
                    ),
                  ),
                );
              }),
          );
        const pending = probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        );
        await vi.advanceTimersByTimeAsync(HEALTH_PROBE_TIMEOUT_MS);
        await expect(pending).resolves.toEqual({ ok: false, reason: 'busy' });
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(['transport_capacity', 'transport_timeout'])(
      'reads a %s refusal of the identity read as busy',
      async (code) => {
        vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(Response.json(handshake))
          .mockRejectedValueOnce(
            Object.assign(new Error(`Native Station request failed: ${code}`), {
              code,
            }),
          );
        await expect(
          probeServerConnection(
            'https://station.example.test',
            'fixture-credential',
            'environment-1',
            new AbortController().signal,
          ),
        ).resolves.toEqual({ ok: false, reason: 'busy' });
      },
    );

    it('keeps a transport_timeout on the handshake itself as unreachable', async () => {
      // No answer was ever observed, so a timeout here cannot be told apart
      // from a host that is off or asleep.
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
        Object.assign(
          new Error('Native Station request failed: transport_timeout'),
          { code: 'transport_timeout' },
        ),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({ ok: false, reason: 'unreachable' });
    });
  });

  /**
   * archive#3297, the reported defect. A phone measured, at the moment of
   * failure: handshake 200, `/api/system/status` 401, `/health` 403 — and was
   * told "Can't reach station. It may be off, asleep, or on another network."
   *
   * These four cases are the ones `if (!handshakeResponse.ok) return
   * { reason: 'unreachable' }` collapsed. Every one of them starts with a
   * response having arrived, so none of them may read as unreachable.
   */
  describe('a host that answers is never reported as unreachable (station#3297)', () => {
    it('recognizes Station own UI proxy 503 as a recovering host', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json({ ready: false, status: 'unavailable' }, { status: 503 }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'host-unavailable',
        evidence: { kind: 'http', phase: 'handshake', status: 503 },
      });
    });

    it('recognizes Station own UI proxy 504 upstream timeout as the same recovering host (#1654)', async () => {
      // The behaviour change this consumer inherits from #1654, stated here
      // because it is a change and not only a fix: a gateway timeout carrying the
      // proxy's envelope used to fall through to `unexpected-response`, whose copy
      // tells the user something else may be answering at this address — when the
      // Station's own proxy had answered, about its own host. For a saved address
      // that is NOT a Station but does emit these bytes, the trade runs the other
      // way, and the derivation's own documentation now names both directions.
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json({ ready: false, status: 'unavailable' }, { status: 504 }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'host-unavailable',
        evidence: { kind: 'http', phase: 'handshake', status: 504 },
      });
    });

    it('keeps a bare 504 in the foreign or unusable responder bucket (#1654)', async () => {
      // The strictness that makes the case above safe for this consumer too: the
      // status alone decides nothing, so an intermediary's own gateway timeout is
      // still an unknown responder rather than a claim about this host.
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('Gateway Timeout', {
          status: 504,
          headers: { 'Content-Type': 'text/plain' },
        }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'unexpected-response',
        evidence: { kind: 'http', phase: 'handshake', status: 504 },
      });
    });

    it('keeps an unknown 503 in the foreign or unusable responder bucket', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json({ status: 'maintenance' }, { status: 503 }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'unexpected-response',
        evidence: { kind: 'http', phase: 'handshake', status: 503 },
      });
    });

    it('retains the public response phase when the handshake returns 401', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json(
          { error: { code: 'authentication_required' } },
          {
            status: 401,
          },
        ),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'stale-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'authentication-failed',
        evidence: {
          kind: 'http',
          phase: 'handshake',
          status: 401,
          code: 'authentication_required',
        },
      });
    });

    it('reads a 403 origin refusal as origin policy, not a credential problem', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json({ error: { code: 'origin_forbidden' } }, { status: 403 }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'origin-not-allowed',
        evidence: {
          kind: 'http',
          phase: 'handshake',
          status: 403,
          code: 'origin_forbidden',
        },
      });
    });

    it('reads a 404 as something that is not a Station, not an absent host', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('Not Found', { status: 404 }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'unexpected-response',
        evidence: { kind: 'http', phase: 'handshake', status: 404 },
      });
    });

    it('reads a 200 whose body is not JSON as something else answering', async () => {
      // A captive portal or proxy. This used to throw out of `.json` into
      // the catch block and be reported as a transport failure.
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('<html>Sign in to the network</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({ ok: false, reason: 'unexpected-response' });
    });

    it('retains the protected response and code for an insufficient-scope 403', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(handshake))
        .mockResolvedValueOnce(
          Response.json(
            { error: { code: 'insufficient_scope' } },
            {
              status: 403,
            },
          ),
        );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'scoped-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'authentication-failed',
        evidence: {
          kind: 'http',
          phase: 'authenticated',
          status: 403,
          code: 'insufficient_scope',
        },
      });
    });

    it('reads a client-protocol refusal on the protected request as this app being too old (#2962)', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(handshake))
        .mockResolvedValueOnce(
          Response.json(
            {
              error: {
                code: 'client_protocol_unsupported',
                minClientProtocol: 2,
              },
            },
            { status: 426 },
          ),
        );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'client-protocol-unsupported',
        evidence: {
          kind: 'http',
          phase: 'authenticated',
          status: 426,
          code: 'client_protocol_unsupported',
        },
      });
    });

    it('carries the client-protocol header cross-origin only once the handshake advertised it (#2962)', async () => {
      // The probe runs in a page served from another origin.
      vi.stubGlobal('location', {
        href: 'https://ui.example.test/',
        origin: 'https://ui.example.test',
      });
      const protectedHeaders: Array<string | null> = [];
      for (const capabilities of [
        { remoteAuth: 1 },
        { remoteAuth: 1, clientProtocolHeader: 1 },
      ]) {
        vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(
            Response.json({
              ...handshake,
              compatibility: { ...handshake.compatibility, capabilities },
            }),
          )
          .mockResolvedValueOnce(
            Response.json({ environmentId: 'environment-1' }),
          );
        await probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        );
        const identityCall = vi.mocked(fetch).mock.calls.at(-1);
        protectedHeaders.push(
          new Headers(
            (identityCall?.[1] as RequestInit | undefined)?.headers,
          ).get('X-Station-Client-Protocol'),
        );
        vi.restoreAllMocks();
      }
      expect(protectedHeaders).toEqual([null, '4']);
    });

    it('does not read an uncoded 426 as a client-protocol refusal', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(handshake))
        .mockResolvedValueOnce(new Response('upgrade', { status: 426 }));
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'unexpected-response',
        evidence: { kind: 'http', phase: 'authenticated', status: 426 },
      });
    });

    it('reads a 500 on the protected request as an unusable answer', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(handshake))
        .mockResolvedValueOnce(new Response('boom', { status: 500 }));
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        ok: false,
        reason: 'unexpected-response',
        evidence: { kind: 'http', phase: 'authenticated', status: 500 },
      });
    });

    it('still reports a genuine transport failure as unreachable', async () => {
      // The reason keeps its meaning: nothing answered.
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
        new TypeError('Failed to fetch'),
      );
      await expect(
        probeServerConnection(
          'https://station.example.test',
          'fixture-credential',
          'environment-1',
          new AbortController().signal,
        ),
      ).resolves.toEqual({ ok: false, reason: 'unreachable' });
    });
  });

  it('preserves the authentication limiter code on the protected response', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(handshake))
      .mockResolvedValueOnce(
        Response.json(
          {
            error: { code: 'authentication_rate_limited' },
          },
          { status: 429 },
        ),
      );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'authentication-failed',
      evidence: {
        kind: 'http',
        phase: 'authenticated',
        status: 429,
        code: 'authentication_rate_limited',
      },
    });
  });

  it('records an invalid local application authority without an HTTP status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json(handshake),
    );
    setStationHealthRouteResolver((_origin, _route, authenticated) => {
      if (authenticated) {
        throw Object.assign(new Error('fixture authority mismatch'), {
          code: 'station_application_authority_invalid',
        });
      }
      return null;
    });
    await expect(
      probeServerConnection(
        'https://station.example.test',
        undefined,
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'authentication-failed',
      evidence: {
        kind: 'local-authority',
        code: 'station_application_authority_invalid',
      },
    });
  });

  it('distinguishes authentication rejection', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(handshake))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'rejected-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'authentication-failed',
      evidence: { kind: 'http', phase: 'authenticated', status: 401 },
    });
  });

  it('flags a live host that no longer serves clients this old', async () => {
    // A host upgraded under a running client. Before this, the client kept
    // reconnecting happily and then misbehaved with no signal at all.
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        ...handshake,
        compatibility: {
          serverVersion: '9.9.9',
          protocolVersion: 99,
          minClientProtocol: 99,
        },
      }),
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'unsupported-capability-version',
    });
    // Refused before any credentialed request went out.
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
  });

  it('blocks a host that omits the compatibility declaration', async () => {
    const { compatibility: _compatibility, ...unverifiableHandshake } =
      handshake;
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json(unverifiableHandshake),
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'unsupported-capability-version',
    });
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
  });

  it('blocks a host whose compatibility declaration is malformed', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ ...handshake, compatibility: 'nonsense' }),
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      ok: false,
      reason: 'unsupported-capability-version',
    });
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
  });

  it('connects to a host advertising a compatible contract', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json({
          ...handshake,
          compatibility: {
            serverVersion: '0.4.1',
            protocolVersion: 1,
            minClientProtocol: 1,
          },
        }),
      )
      .mockResolvedValueOnce(Response.json({ bootId: 'boot-3' }));
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: true, bootId: 'boot-3' });
  });

  /**
   * archive#1713 — same recognition as `checkServerHealthDetailed` below,
   * proven against this probe's own catch block: a native invoke-layer
   * refusal must not collapse into 'unreachable' or 'timeout' here either.
   */
  it('classifies a native invoke-layer refusal as authentication-failed, not unreachable (station#1713)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      Object.assign(
        new Error(
          'Native Station request failed: Station has no host-authorized active Station',
        ),
        { code: 'no_active_profile' },
      ),
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: false, reason: 'authentication-failed' });
  });

  it('classifies a mid-authorization native Station as awaiting-approval, not a failure (station#1713)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      Object.assign(
        new Error(
          'Native Station request failed: the active Station is mid-authorization for native requests',
        ),
        { code: 'mid_authorization' },
      ),
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: false, reason: 'awaiting-approval' });
  });

  /**
   * The coordinator's -1 correction: a profile that was never
   * configured here at all (nothing pending, no approval was ever
   * requested) must not read as `awaiting-approval` — that would leave the
   * UI saying "Waiting for approval…" forever with nothing on its way.
   */
  it('classifies a native Station that was never configured here as authentication-failed, not awaiting-approval (station#1713)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      Object.assign(
        new Error(
          'Native Station request failed: the active Station is not configured for native requests',
        ),
        { code: 'not_configured' },
      ),
    );
    await expect(
      probeServerConnection(
        'https://station.example.test',
        'fixture-credential',
        'environment-1',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: false, reason: 'authentication-failed' });
  });
});

describe('checkServerHealthDetailed (401 must not read as unreachable)', () => {
  it('maps the Station UI proxy unavailable envelope to host recovery copy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ ready: false, status: 'unavailable' }, { status: 503 }),
      ),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141'),
    ).resolves.toEqual({
      ok: false,
      reason: 'host-unavailable',
      evidence: { kind: 'http', phase: 'authenticated', status: 503 },
    });
  });

  it('reports a rejected credential as authentication-failed, not unreachable', async () => {
    // A reachable Station that rejects the saved credential answers 401.
    // Collapsing that to "unreachable" told the user to check the host when the
    // host was fine and the credential was what needed replacing.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 401 })),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141', 'stale-token'),
    ).resolves.toEqual({
      ok: false,
      reason: 'authentication-failed',
      evidence: { kind: 'http', phase: 'authenticated', status: 401 },
    });
  });

  it('does NOT treat origin policy as an auth failure — pairing cannot fix it', async () => {
    // Classifying it as a credential problem would point the user at a fix
    // that cannot work. It is equally not "unreachable" — the host answered.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: 'origin_forbidden' } }),
            {
              status: 403,
            },
          ),
      ),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141'),
    ).resolves.toEqual({
      ok: false,
      reason: 'origin-not-allowed',
      evidence: {
        kind: 'http',
        phase: 'authenticated',
        status: 403,
        code: 'origin_forbidden',
      },
    });
  });

  /**
   * archive#3297 — the correction to this probe's own comment. It asserted
   * this server returns 403 "never for a rejected credential"; `runtime-http.ts`
   * answers 403 `insufficient_scope` for a credential it recognized and will
   * not accept, at four separate sites.
   */
  it('treats a recognized-but-insufficient credential as an auth failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: 'insufficient_scope' } }),
            { status: 403 },
          ),
      ),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141', 'scoped-token'),
    ).resolves.toEqual({
      ok: false,
      reason: 'authentication-failed',
      evidence: {
        kind: 'http',
        phase: 'authenticated',
        status: 403,
        code: 'insufficient_scope',
      },
    });
  });

  it('refuses to guess which 403 it is when nothing coded the body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('<html>Forbidden</html>', { status: 403 }),
      ),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141'),
    ).resolves.toEqual({
      ok: false,
      reason: 'unexpected-response',
      evidence: { kind: 'http', phase: 'authenticated', status: 403 },
    });
  });

  it('still reports a genuine transport failure as unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141'),
    ).resolves.toEqual({ ok: false, reason: 'unreachable' });
  });

  // station#2327: a full desktop request queue is busy; a native timeout with
  // no prior answer is not distinguishable from a sleeping host and stays
  // unreachable.
  it.each([
    ['transport_capacity', 'busy'],
    ['transport_timeout', 'unreachable'],
  ] as const)('reads a native %s refusal as %s', async (code, reason) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(
          new Error(`Native Station request failed: ${code}`),
          { code },
        );
      }),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141'),
    ).resolves.toEqual({ ok: false, reason });
  });

  /**
   * archive#1713 — the miscategorization that cost hours of debugging: the
   * desktop native transport's invoke-layer refusal (an ordinary thrown
   * `Error`, indistinguishable by shape from a real transport failure) used
   * to collapse into 'unreachable' here. It must not — the host is fine.
   */
  it('classifies a native invoke-layer refusal as authentication-failed, not unreachable (station#1713)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(
          new Error(
            'Native Station request failed: Station has no host-authorized active Station',
          ),
          { code: 'no_active_profile' },
        );
      }),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141', 'stale-token'),
    ).resolves.toEqual({ ok: false, reason: 'authentication-failed' });
  });

  it('classifies a mid-authorization native Station as awaiting-approval, not a failure (station#1713)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(
          new Error(
            'Native Station request failed: the active Station is mid-authorization for native requests',
          ),
          { code: 'mid_authorization' },
        );
      }),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141', 'stale-token'),
    ).resolves.toEqual({ ok: false, reason: 'awaiting-approval' });
  });

  it('reports a healthy Station as ok', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    await expect(
      checkServerHealthDetailed('http://station.example:3141', 'good'),
    ).resolves.toEqual({ ok: true });
  });
});
