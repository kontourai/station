// @vitest-environment jsdom
import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import { ORCHESTRATION_STREAM_CAUGHT_UP_EVENT } from '@kontourai/station-contracts/runtime-events';
import {
  notifyCredentialChanged,
  StationRequestAuthorityError,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import type { ClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * station#2301 — the stream must come back.
 *
 * Unlike `ensureOrchestrationEventStream.test.ts`, the SDK here is REAL: the
 * abort, the terminal park and the credential wake all run through
 * `fetchSSE` itself, and "a new connection" means a new request reached
 * `fetch`. Asserting that a registry entry disappeared is not enough — the
 * defect was that nothing ever connected again.
 *
 * Every test uses its own apiBase and counts only its own requests: the
 * module's recovery listeners are document-wide, so streams from earlier
 * tests stay registered and may react to a later test's events.
 */

const applyOrchestrationSnapshot = vi.fn();
vi.mock('../snapshotHandlers', () => ({
  applyOrchestrationSnapshot: (...args: unknown[]) =>
    applyOrchestrationSnapshot(...args),
}));
const settleSemanticDeliveryBuffer = vi.fn();
vi.mock('../eventHandlers', () => ({
  handleOrchestrationEvent: vi.fn(),
  settleSemanticDeliveryBuffer: (...args: unknown[]) =>
    settleSemanticDeliveryBuffer(...args),
}));

import { conversationCapabilitiesFromAuthority } from '../../../connections/station-connection';
import {
  type StationConnectionLease,
  StationConnectionRegistry,
} from '../../../connections/station-connection-registry';
import { CLIENT_DOCUMENT_SESSION_ID } from '../../clientDocumentSession';
import {
  ensureOrchestrationEventStream,
  resyncOrchestrationEventStream,
  wakeOrchestrationEventStreams,
} from '../ensureOrchestrationEventStream';
import { subscribeSharedOrchestrationStream } from '../sharedStreamListeners';
import {
  getStreamConnectionState,
  subscribeStreamConnectionState,
} from '../streamConnectionState';

const encoder = new TextEncoder();

/**
 * A response that delivers `body` and then stays open until its request is
 * aborted — a healthy, idle stream.
 */
function openSseResponse(body: string, signal?: AbortSignal | null): Response {
  let sent = false;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true;
          if (body) controller.enqueue(encoder.encode(body));
          return;
        }
        return new Promise<void>((resolve) => {
          signal?.addEventListener(
            'abort',
            () => {
              controller.error(new Error('aborted'));
              resolve();
            },
            { once: true },
          );
        });
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const SNAPSHOT =
  'id: 5\nevent: orchestration:snapshot\ndata: {"sessions":[]}\n\n';

const CAUGHT_UP =
  SNAPSHOT +
  `id: 5\nevent: ${ORCHESTRATION_STREAM_CAUGHT_UP_EVENT}\ndata: {}\n\n`;

let fetchMock: ReturnType<typeof vi.fn>;
function requestsTo(apiBase: string) {
  return fetchMock.mock.calls.filter(([input]) =>
    String(input instanceof Request ? input.url : input).startsWith(apiBase),
  );
}

type ScriptedFailure = 'unauthorized' | 'network';
/**
 * Scripts the first responses for ONE apiBase; everything else, and every
 * later request, gets an open stream. Per-URL on purpose: earlier tests'
 * streams stay registered, and a credential-change wake resumes every parked
 * stream on the origin — a shared `mockImplementationOnce` queue would be
 * consumed by whichever woke first (this is how an injection once went
 * uncaught).
 */
function script(apiBase: string, steps: ScriptedFailure[] | 'always-401') {
  const queue = steps === 'always-401' ? [] : [...steps];
  fetchMock.mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(apiBase)) {
        if (steps === 'always-401') return new Response('', { status: 401 });
        const next = queue.shift();
        if (next === 'unauthorized') return new Response('', { status: 401 });
        if (next === 'network') throw new TypeError('network down');
      }
      return openSseResponse(SNAPSHOT, init?.signal);
    },
  );
}

async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

function pagehide(persisted: boolean) {
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }));
}

beforeEach(() => {
  applyOrchestrationSnapshot.mockClear();
  fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
    openSseResponse(SNAPSHOT, init?.signal),
  );
  vi.stubGlobal('fetch', fetchMock);
  setClientCredentialResolver(() => ({
    origin: 'http://recovery.test',
    credential: 'test-credential',
  }));
});

afterEach(() => {
  setClientCredentialResolver(undefined);
  settleSemanticDeliveryBuffer.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Moves the monotonic clock the parked-retry floor reads, without faking the
 * timers the streams run on.
 */
function advanceClock(ms: number) {
  const now = performance.now() + ms;
  vi.spyOn(performance, 'now').mockReturnValue(now);
}

describe('ensureOrchestrationEventStream recovery (station#2301)', () => {
  test('switching A to B to A refreshes A with its retained cursor', async () => {
    const a = 'http://recovery.test/authority-a';
    const b = 'http://recovery.test/authority-b';
    ensureOrchestrationEventStream(a);
    ensureOrchestrationEventStream(b);
    await settle();
    window.dispatchEvent(
      new CustomEvent('station:orchestration-authority-change', { detail: b }),
    );
    await settle();
    window.dispatchEvent(
      new CustomEvent('station:orchestration-authority-change', { detail: a }),
    );
    await settle();
    expect(requestsTo(a)).toHaveLength(2);
    expect(requestsTo(b)).toHaveLength(2);
    const resumedA = requestsTo(a)[1]?.[1] as RequestInit | undefined;
    expect(new Headers(resumedA?.headers).get('Last-Event-ID')).toBe('5');
  });
  // A host conversation hands its own station connection to the transcript's
  // ensure, while the dock and the app-wide transport ensure the same apiBase
  // under the host's plain authority key. Both name ONE authority. Keying the
  // station by its runtime key read every alternating ensure as an authority
  // change: it closed the live stream and dropped its cursor, so the phone
  // reconnected every few seconds with no Last-Event-ID, and the events in
  // each gap (an approval's resolution, the next request) never arrived.
  test('a host conversation and the app-wide transport share one stream and its cursor', async () => {
    const apiBase = 'http://recovery.test/host-shared-authority';
    const authorityKey = 'host-authority';
    const host = {
      routeKind: 'host',
      targetApiBase: apiBase,
      requestScope: { apiBase, authorityKey },
      runtimeKey: JSON.stringify([apiBase, authorityKey, 'generation-1']),
      binding: {
        version: 1,
        environmentId: 'host-shared',
        stationName: 'host-shared',
        affinity: { kind: 'host' },
      },
      isCurrent: () => true,
    } as unknown as Parameters<typeof ensureOrchestrationEventStream>[5];
    const releaseApp = ensureOrchestrationEventStream(
      apiBase,
      undefined,
      authorityKey,
    );
    await settle();
    // The transcript effect, then a re-run of it (its deps changed).
    const releaseFirst = ensureOrchestrationEventStream(
      apiBase,
      undefined,
      undefined,
      false,
      false,
      host,
    );
    await settle();
    releaseFirst();
    const releaseConversation = ensureOrchestrationEventStream(
      apiBase,
      undefined,
      undefined,
      false,
      false,
      host,
    );
    await settle();
    const releaseDock = ensureOrchestrationEventStream(
      apiBase,
      undefined,
      authorityKey,
    );
    await settle();
    try {
      expect(requestsTo(apiBase)).toHaveLength(1);
      const [, init] = requestsTo(apiBase)[0] as [unknown, RequestInit];
      expect(init.signal?.aborted).toBe(false);
    } finally {
      releaseDock();
      releaseConversation();
      releaseApp();
    }
  });

  // #6099: on the desktop, a conversation's transcript ensured the stream
  // with its host connection lease, then the app-wide transport ensured it
  // under the host's authority key. That authority switch rebuilt the stream
  // but left it bound to the conversation's lease. Switching chats released
  // the lease, so the next drop sent every retry with a request scope the SDK
  // refuses before fetch: "Reconnecting live updates" forever and no request
  // reached the Station until the app was relaunched.
  test.each([
    {
      label: 'an authority switch rebuilt it',
      conversationAuthority: undefined,
    },
    {
      label: 'both owners share the authority',
      conversationAuthority: 'host-authority',
    },
  ])(
    'a stream outlives the conversation lease it was opened under: $label',
    async ({ label, conversationAuthority }) => {
      const apiBase = `http://recovery.test/released-host-lease-${encodeURIComponent(label)}`;
      const leaseScope = { apiBase, authorityKey: 'conversation-lease' };
      let leaseCurrent = true;
      const lease = {
        routeKind: 'host',
        targetApiBase: apiBase,
        requestScope: leaseScope,
        runtimeKey: JSON.stringify([apiBase, 'host-authority', 'lease-1']),
        binding: {
          version: 1,
          environmentId: 'released-host-lease',
          stationName: 'released-host-lease',
          affinity: { kind: 'host' },
        },
        isCurrent: () => leaseCurrent,
      } as unknown as Parameters<typeof ensureOrchestrationEventStream>[5];
      // `ApiBaseContext`'s resolver: a scoped request is answered only while
      // its registered authority is current.
      setClientCredentialResolver((selector) => {
        if (selector?.requestScope?.authorityKey === leaseScope.authorityKey) {
          if (!leaseCurrent) throw new StationRequestAuthorityError();
          return {
            origin: 'http://recovery.test',
            credential: 'test-credential',
            requestAuthority: { ...leaseScope, isCurrent: () => leaseCurrent },
          };
        }
        return {
          origin: 'http://recovery.test',
          credential: 'test-credential',
        };
      });
      const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
      fetchMock.mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if (!url.startsWith(apiBase))
            return openSseResponse(SNAPSHOT, init?.signal);
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                bodies.push(controller);
                controller.enqueue(encoder.encode(SNAPSHOT));
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        },
      );

      const releaseConversation = ensureOrchestrationEventStream(
        apiBase,
        undefined,
        conversationAuthority,
        false,
        false,
        lease,
      );
      await settle();
      const releaseApp = ensureOrchestrationEventStream(
        apiBase,
        undefined,
        'host-authority',
      );
      await settle();
      const opened = requestsTo(apiBase).length;
      try {
        // The authority switch reopens the stream; a shared authority dedups.
        expect(opened).toBe(conversationAuthority ? 1 : 2);

        // The user switches chats: the conversation lets go of its lease.
        releaseConversation();
        leaseCurrent = false;
        await settle();

        // An ordinary drop, unless the released lease already ended the read.
        // The app-wide owner still wants the stream either way.
        try {
          bodies.at(-1)?.close();
        } catch {
          // Already cancelled by the client.
        }
        await settle();
        if (conversationAuthority) {
          // Still bound to the released lease, the refused retry itself
          // replaces the transport: no focus or health signal is needed.
          expect(requestsTo(apiBase)).toHaveLength(opened + 1);
        } else {
          // Already rebound to the app-wide owner: an ordinary backoff, which
          // a health-recovery wake cuts short.
          wakeOrchestrationEventStreams();
          await settle();
        }

        expect(requestsTo(apiBase)).toHaveLength(opened + 1);
        const [, resumed] = requestsTo(apiBase).at(-1) as [
          unknown,
          RequestInit,
        ];
        expect(new Headers(resumed.headers).get('Last-Event-ID')).toBe('5');
        expect(resumed.signal?.aborted).toBe(false);
        // The resumed stream stays up: no retry loop behind it.
        await settle();
        wakeOrchestrationEventStreams();
        await settle();
        expect(requestsTo(apiBase)).toHaveLength(opened + 1);
      } finally {
        releaseApp();
      }
    },
  );

  // The server ends a stream on purpose when its caller must be decided
  // afresh (every five minutes for some sign-ins). Somebody watching quietly
  // for an hour of those must see no interruption, and each reconnect resumes
  // from the cursor the app already had.
  test('planned ends are never an interruption, and each reconnect resumes from its cursor', async () => {
    const apiBase = 'http://recovery.test/planned-end';
    const PLANNED_ENDS = 12;
    let served = 0;
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith(apiBase) && served < PLANNED_ENDS) {
          served += 1;
          return new Response(
            `${CAUGHT_UP}event: station:reconnect\ndata: {"afterMs":0}\n\n`,
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        }
        return openSseResponse(CAUGHT_UP, init?.signal);
      },
    );
    const phases: string[] = [];
    const unsubscribe = subscribeStreamConnectionState(() => {
      phases.push(getStreamConnectionState(apiBase).phase);
    });
    try {
      ensureOrchestrationEventStream(apiBase);
      await vi.waitFor(
        () => expect(requestsTo(apiBase)).toHaveLength(PLANNED_ENDS + 1),
        { timeout: 5_000 },
      );
      await settle();
      expect(phases).not.toContain('interrupted');
      expect(phases).not.toContain('closed');
      expect(getStreamConnectionState(apiBase).phase).toBe('caught-up');
      expect(getStreamConnectionState(apiBase).disruptedSince).toBeUndefined();
      for (const [, init] of requestsTo(apiBase).slice(1))
        expect(
          new Headers((init as RequestInit | undefined)?.headers).get(
            'Last-Event-ID',
          ),
        ).toBe('5');
    } finally {
      unsubscribe();
    }
  });

  test('a stream ended by a non-persisted pagehide is replaced by the next ensure', async () => {
    const apiBase = 'http://recovery.test/pagehide';
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);

    pagehide(false);
    await settle();

    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
    const second = requestsTo(apiBase)[1]?.[1] as RequestInit | undefined;
    expect(new Headers(second?.headers).get('Last-Event-ID')).toBe('5');
  });

  test('an ensure in the same tick as the abort already replaces the stream', async () => {
    const apiBase = 'http://recovery.test/same-tick';
    ensureOrchestrationEventStream(apiBase);
    await settle();

    // No await between them: the dead connection's loop has not wound down
    // yet, so only its abort signal can tell the registry it is gone.
    pagehide(false);
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
  });

  test('a live stream still dedups: a second ensure opens nothing', async () => {
    const apiBase = 'http://recovery.test/live';
    ensureOrchestrationEventStream(apiBase);
    await settle();
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);
  });

  test('the page becoming visible again re-ensures an ended stream with no remount', async () => {
    const apiBase = 'http://recovery.test/visible';
    ensureOrchestrationEventStream(apiBase);
    await settle();
    pagehide(false);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);

    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
  });

  test('a stream stopped by a 401 is re-armed by a credential change, as the SAME stream', async () => {
    const apiBase = 'http://recovery.test/terminal';
    script(apiBase, ['unauthorized']);
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);

    notifyCredentialChanged('http://recovery.test');
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);

    // It resumed in place: a later ensure finds it live and opens nothing.
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
  });

  test("a replacement stream's first snapshot is a reconnect fallback, so what the dead one missed is caught up", async () => {
    const apiBase = 'http://recovery.test/catch-up';
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(applyOrchestrationSnapshot).toHaveBeenLastCalledWith(
      { sessions: [] },
      expect.objectContaining({ apiBase, isReconnectFallback: false }),
    );

    pagehide(false);
    await settle();
    ensureOrchestrationEventStream(apiBase);
    await settle();

    expect(requestsTo(apiBase)).toHaveLength(2);
    expect(applyOrchestrationSnapshot).toHaveBeenLastCalledWith(
      { sessions: [] },
      expect.objectContaining({ apiBase, isReconnectFallback: true }),
    );
  });

  test.each([
    ['focus', () => window.dispatchEvent(new Event('focus'))],
    ['online', () => window.dispatchEvent(new Event('online'))],
    ['pageshow', () => window.dispatchEvent(new Event('pageshow'))],
  ])('a %s signal re-ensures an ended stream', async (name, signal) => {
    const apiBase = `http://recovery.test/signal-${name}`;
    ensureOrchestrationEventStream(apiBase);
    await settle();
    pagehide(false);
    await settle();

    signal();
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
  });

  test('coming back to the window reads a folder on screen once, however the browser says it', async () => {
    const apiBase = 'http://recovery.test/folders';
    const client = new QueryClient();
    const read = vi.fn(async () => 'read');
    const stop = new QueryObserver(client, {
      queryKey: ['git-status', '/work/harbor', 'harbor'],
      queryFn: read,
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => {});
    const release = ensureOrchestrationEventStream(apiBase, client);
    try {
      await settle();
      read.mockClear();
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
      // The page has only just loaded: there is nothing it could have missed.
      window.dispatchEvent(
        Object.assign(new Event('pageshow'), { persisted: false }),
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(read).not.toHaveBeenCalled();
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      release();
      client.clear();
    }
  });

  test('a hidden page is not re-ensured by a visibilitychange', async () => {
    const apiBase = 'http://recovery.test/hidden';
    ensureOrchestrationEventStream(apiBase);
    await settle();
    pagehide(false);
    await settle();

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);
  });

  test('returning after a long hidden period restarts the live stream with its cursor', async () => {
    const apiBase = 'http://recovery.test/long-hidden';
    const hidden = vi.spyOn(document, 'hidden', 'get');
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    hidden.mockReturnValue(false);
    ensureOrchestrationEventStream(apiBase);
    await settle();
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    now.mockReturnValue(1_031_000);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
    const second = requestsTo(apiBase)[1]?.[1] as RequestInit | undefined;
    expect(new Headers(second?.headers).get('Last-Event-ID')).toBe('5');
  });

  test('recovery signals retry a parked (401) stream at most once per floor interval', async () => {
    const apiBase = 'http://recovery.test/parked-floor';
    script(apiBase, 'always-401');
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);

    // A burst of window switches right after the refusal: no new request.
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('focus'));
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(1);

    // Past the floor: exactly one retry, however many signals arrive.
    advanceClock(30_001);
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('focus'));
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
  });

  test('explicit Resync keeps auth-refused retries within the parked floor and targets only its Station', async () => {
    const a = 'http://recovery.test/resync-floor';
    const b = 'http://recovery.test/resync-other';
    script(a, 'always-401');
    ensureOrchestrationEventStream(a);
    ensureOrchestrationEventStream(b);
    await settle();
    for (let i = 0; i < 5; i++) {
      resyncOrchestrationEventStream(a);
      await settle();
    }
    expect(requestsTo(a)).toHaveLength(1);
    expect(requestsTo(b)).toHaveLength(1);
    advanceClock(30_001);
    resyncOrchestrationEventStream(a);
    await settle();
    expect(requestsTo(a)).toHaveLength(2);
    resyncOrchestrationEventStream(a);
    await settle();
    expect(requestsTo(a)).toHaveLength(2);
    expect(requestsTo(b)).toHaveLength(1);
  });

  test('a reconnect receiving only keepalives recovers without a Station switch or health transition', async () => {
    const apiBase = 'http://recovery.test/heartbeat-only';
    vi.useFakeTimers();
    let attempt = 0;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).startsWith(apiBase))
          return openSseResponse(SNAPSHOT, init?.signal);
        attempt++;
        const headers = { 'Content-Type': 'text/event-stream' };
        // The first feed ends after delivering cursor 5. The next feed
        // never sends a catch-up marker, despite a healthy TCP connection.
        if (attempt === 1) return new Response(CAUGHT_UP, { headers });
        return new Response(
          new ReadableStream({
            start(controller) {
              if (attempt >= 3) controller.enqueue(encoder.encode(CAUGHT_UP));
              heartbeat = setInterval(
                () => controller.enqueue(encoder.encode(': ping\n\n')),
                15_000,
              );
            },
            cancel() {
              clearInterval(heartbeat);
            },
          }),
          { headers },
        );
      },
    );
    const release = ensureOrchestrationEventStream(apiBase);
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(requestsTo(apiBase)).toHaveLength(2);
      expect(getStreamConnectionState(apiBase).phase).toBe('interrupted');
      await vi.advanceTimersByTimeAsync(75_000);
      expect(requestsTo(apiBase)).toHaveLength(3);
      expect(getStreamConnectionState(apiBase).phase).toBe('caught-up');
      const resumed = requestsTo(apiBase)[2]?.[1];
      expect(new Headers(resumed?.headers).get('Last-Event-ID')).toBe('5');
      // Keepalives suffice once the replay has finished.
      await vi.advanceTimersByTimeAsync(90_000);
      expect(requestsTo(apiBase)).toHaveLength(3);
    } finally {
      clearInterval(heartbeat);
      release();
      vi.useRealTimers();
    }
  });

  test('health recovery alone replaces an ended stream and clears Reconnecting after catch-up', async () => {
    const apiBase = 'http://recovery.test/health-ended';
    script(apiBase, ['network']);
    const release = ensureOrchestrationEventStream(apiBase);
    try {
      await settle();
      expect(getStreamConnectionState(apiBase).phase).toBe('interrupted');
      pagehide(false);
      await settle();
      expect(requestsTo(apiBase)).toHaveLength(1);

      fetchMock.mockImplementation(
        async (_input: RequestInfo | URL, init?: RequestInit) =>
          openSseResponse(CAUGHT_UP, init?.signal),
      );
      wakeOrchestrationEventStreams();
      await settle();
      expect(requestsTo(apiBase)).toHaveLength(2);
      expect(getStreamConnectionState(apiBase).phase).toBe('caught-up');
      wakeOrchestrationEventStreams();
      await settle();
      expect(requestsTo(apiBase)).toHaveLength(2);
    } finally {
      release();
    }
  });

  test('a health-recovery wake cuts a transient backoff short and leaves a parked stream to its floor', async () => {
    const apiBase = 'http://recovery.test/health-wake';
    const parked = 'http://recovery.test/parked-health-wake';
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(parked)) return new Response('', { status: 401 });
      throw new TypeError('network down');
    });
    ensureOrchestrationEventStream(apiBase);
    ensureOrchestrationEventStream(parked);
    await settle();
    // One failed attempt each: `apiBase` waits out a 2s backoff, `parked`
    // waits for a credential.
    expect(requestsTo(apiBase)).toHaveLength(1);
    expect(requestsTo(parked)).toHaveLength(1);

    wakeOrchestrationEventStreams();
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
    // A refused credential is not repaired by the server answering again, and
    // every retry of it is a failed authentication the runtime rate-limits.
    expect(requestsTo(parked)).toHaveLength(1);
  });

  test('a stream resumed from its park is no longer treated as parked', async () => {
    const apiBase = 'http://recovery.test/unpark';
    script(apiBase, ['unauthorized', 'network']);
    ensureOrchestrationEventStream(apiBase);
    await settle();

    // Woken; its next attempt fails transiently and waits out a 2s backoff.
    notifyCredentialChanged('http://recovery.test');
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);

    // A stale `parked` flag would call retry() here and cut that backoff
    // short. Unparked, the ensure leaves the transport's own schedule alone.
    advanceClock(30_001);
    ensureOrchestrationEventStream(apiBase);
    await settle();
    expect(requestsTo(apiBase)).toHaveLength(2);
  });

  test('an interrupted reader cannot stop the mounted stream retry', async () => {
    const apiBase = 'http://recovery.test/interrupted-reader';
    script(apiBase, ['network']);
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    settleSemanticDeliveryBuffer.mockImplementation(
      (base: unknown, terminal?: boolean) => {
        if (base === apiBase && terminal === false)
          throw new Error('Could not settle the reader buffer');
      },
    );
    const release = ensureOrchestrationEventStream(apiBase);
    try {
      await settle();
      expect(requestsTo(apiBase)).toHaveLength(1);
      expect(getStreamConnectionState(apiBase).phase).toBe('interrupted');
      expect(consoleError).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Error),
      );

      await vi.waitFor(() => expect(requestsTo(apiBase)).toHaveLength(2), {
        timeout: 3_500,
      });
      await settle();
      expect(applyOrchestrationSnapshot).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ apiBase }),
      );
    } finally {
      settleSemanticDeliveryBuffer.mockReset();
      release();
    }
  });

  test('a recovery signal inside the floor is deferred to its end, not dropped', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'performance',
        'Date',
      ],
    });
    try {
      const apiBase = 'http://recovery.test/parked-deferred';
      script(apiBase, 'always-401');
      ensureOrchestrationEventStream(apiBase);
      await vi.advanceTimersByTimeAsync(0);
      expect(requestsTo(apiBase)).toHaveLength(1);

      // The user comes back 20s after the refusal: too soon to ask again...
      await vi.advanceTimersByTimeAsync(20_000);
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(requestsTo(apiBase)).toHaveLength(1);

      // ...but the signal is kept: one retry when the floor ends.
      await vi.advanceTimersByTimeAsync(10_001);
      expect(requestsTo(apiBase)).toHaveLength(2);

      // And only one: with no further signal the parked stream stays quiet.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(requestsTo(apiBase)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

test.each([
  { label: 'missing', acknowledgement: undefined, interest: 'early' },
  { label: 'invalid', acknowledgement: '0', interest: 'early' },
  { label: 'acknowledged', acknowledgement: '1', interest: 'early' },
  { label: 'late', acknowledgement: undefined, interest: 'late' },
  { label: 'no general owner', acknowledgement: undefined, interest: 'none' },
] as const)(
  'general-event transport requires stream acknowledgement: $label',
  async ({ label, acknowledgement, interest }) => {
    const apiBase = `http://recovery.test/general-ack-${encodeURIComponent(label)}`;
    const signals: AbortSignal[] = [];
    const generalData: unknown[] = [];
    const authorityErrors: unknown[] = [];
    let checkingBoundAuthority = false;
    const generalFrame = [
      'event: station:general',
      `data: ${JSON.stringify({ event: 'data:changed', data: '{"version":1}' })}`,
      '',
      '',
    ].join('\n');
    const legacyFrame = 'event: data:changed\ndata: {"version":1}\n\n';
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith(apiBase)) {
          if (init?.signal) signals.push(init.signal);
          if (
            url === `${apiBase}/api/orchestration/events?includeGeneral=1` ||
            (checkingBoundAuthority &&
              url === `${apiBase}/api/orchestration/events`)
          ) {
            const response = openSseResponse(
              SNAPSHOT + generalFrame,
              init?.signal,
            );
            if (acknowledgement !== undefined)
              response.headers.set('X-Station-General-Stream', acknowledgement);
            return response;
          }
          if (url === `${apiBase}/events`)
            return openSseResponse(legacyFrame, init?.signal);
          throw new Error(`Unexpected general-event request: ${url}`);
        }
        return openSseResponse(SNAPSHOT, init?.signal);
      },
    );
    const listener = subscribeSharedOrchestrationStream(apiBase, {
      onError: (error) => authorityErrors.push(error),
      onMessage: (message) => {
        if (message.event === 'station:general')
          generalData.push(JSON.parse(message.data));
      },
    });
    const registry =
      label === 'missing'
        ? new StationConnectionRegistry(() => true)
        : undefined;
    let lease: StationConnectionLease | undefined;
    let release: (() => void) | undefined;
    let releaseLate: (() => void) | undefined;
    try {
      if (registry) {
        const boundScope = { apiBase, authorityKey: 'recovery-owner-a' };
        const otherScope = { apiBase, authorityKey: 'recovery-owner-b' };
        lease = await registry.acquire('recovery-bound', async () => ({
          environmentId: 'recovery-bound',
          stationName: 'recovery-bound',
          stationKey: apiBase,
          routeKind: 'host',
          targetApiBase: apiBase,
          requestScope: boundScope,
          authorityNamespace: 'recovery-owner-a',
          binding: {
            version: 1,
            environmentId: 'recovery-bound',
            stationName: 'recovery-bound',
            affinity: { kind: 'host' },
          },
          capabilities: conversationCapabilitiesFromAuthority(
            {
              schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
              environmentId: 'recovery-bound',
              principal: { kind: 'human', id: 'human:recovery' },
              grant: {
                kind: 'device',
                deviceId: 'device:recovery',
                grantedScopes: ['orchestration:read', 'orchestration:operate'],
              },
            },
            { remote: false, mutationAllowed: true },
          ),
          isCurrent: () => true,
          dispose: () => {},
        }));
        let mismatched = true;
        const resolver = vi.fn<ClientCredentialResolver>((selector) => {
          if (!selector?.url.startsWith(apiBase))
            return {
              origin: 'http://recovery.test',
              credential: 'test-credential',
            };
          return {
            origin: 'http://recovery.test',
            credential: mismatched
              ? 'other-authority-credential'
              : 'test-credential',
            requestAuthority: {
              ...(mismatched ? otherScope : boundScope),
              isCurrent: () => true,
            },
          };
        });
        setClientCredentialResolver(resolver);
        // Keep the real lease current: the SDK must refuse both callers before
        // fetch, rather than relying on the UI's earlier isCurrent guard.
        expect(lease.connection.isCurrent()).toBe(true);
        checkingBoundAuthority = true;
        const releaseRefused = ensureOrchestrationEventStream(
          apiBase,
          undefined,
          undefined,
          true,
          false,
          lease.connection,
        );
        try {
          await settle();
          expect(requestsTo(apiBase)).toHaveLength(0);
          expect(
            resolver.mock.calls
              .map(([selector]) => selector)
              .filter((selector) => selector?.url.startsWith(apiBase)),
          ).toEqual(
            expect.arrayContaining([
              {
                url: `${apiBase}/api/orchestration/events`,
                requestScope: boundScope,
              },
              { url: `${apiBase}/events`, requestScope: boundScope },
            ]),
          );
          expect(authorityErrors).toEqual(
            expect.arrayContaining([expect.any(StationRequestAuthorityError)]),
          );
          const primaryAttempts = () =>
            resolver.mock.calls.filter(
              ([selector]) =>
                selector?.url === `${apiBase}/api/orchestration/events`,
            );
          const attemptsBeforeResync = primaryAttempts().length;
          resyncOrchestrationEventStream(apiBase);
          await settle();
          expect(requestsTo(apiBase)).toHaveLength(0);
          expect(primaryAttempts()).toHaveLength(attemptsBeforeResync + 1);
          expect(primaryAttempts().at(-1)?.[0]?.requestScope).toEqual(
            boundScope,
          );
        } finally {
          releaseRefused();
          await settle();
          checkingBoundAuthority = false;
        }
        mismatched = false;
      }
      release = ensureOrchestrationEventStream(
        apiBase,
        undefined,
        'acknowledgement-owner',
        interest === 'early',
        true,
        lease?.connection,
      );
      await settle();
      if (interest === 'late') {
        expect(requestsTo(apiBase)).toHaveLength(1);
        releaseLate = ensureOrchestrationEventStream(
          apiBase,
          undefined,
          'acknowledgement-owner',
          true,
          true,
        );
        await settle();
      }
      const legacy = requestsTo(apiBase).filter(
        ([input]) =>
          String(input instanceof Request ? input.url : input) ===
          `${apiBase}/events`,
      );
      expect(legacy).toHaveLength(
        acknowledgement !== '1' && interest !== 'none' ? 1 : 0,
      );
      expect(getStreamConnectionState(apiBase).phase).toBe('receiving');
      if (interest !== 'none')
        expect(generalData).toEqual([
          { event: 'data:changed', data: '{"version":1}' },
        ]);
      const primaryBeforeResync = requestsTo(apiBase).filter(([input]) =>
        String(input instanceof Request ? input.url : input).startsWith(
          `${apiBase}/api/orchestration/events`,
        ),
      );
      expect(primaryBeforeResync.length).toBeGreaterThan(0);
      resyncOrchestrationEventStream(apiBase);
      await settle();
      const requests = requestsTo(apiBase);
      const primaryAfterResync = requests.filter(([input]) =>
        String(input instanceof Request ? input.url : input).startsWith(
          `${apiBase}/api/orchestration/events`,
        ),
      );
      expect(primaryAfterResync).toHaveLength(primaryBeforeResync.length + 1);
      const resumed = primaryAfterResync.at(-1);
      const resumedHeaders = new Headers(
        resumed?.[1]?.headers ??
          (resumed?.[0] instanceof Request ? resumed[0].headers : undefined),
      );
      expect(resumedHeaders.get('Last-Event-ID')).toBe('5');
      expect(CLIENT_DOCUMENT_SESSION_ID).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      for (const [input, init] of requests) {
        const headers = new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        );
        expect(headers.get('X-Station-Client-Session')).toBe(
          CLIENT_DOCUMENT_SESSION_ID,
        );
        // Observed transport credentials do not prove server refusal or scope.
        expect(headers.get('Authorization')).toBe('Bearer test-credential');
      }
    } finally {
      releaseLate?.();
      release?.();
      listener.close();
      lease?.release();
      registry?.retire();
      await settle();
    }
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    if (label === 'missing') expect(lease?.connection.isCurrent()).toBe(false);
  },
);
