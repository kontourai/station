// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isHostDeviceProven,
  markHostDeviceProven,
  markPinnedHostRequest,
  openPinnedHostScope,
  pinnedHostScopeListener,
  pinnedHostScopePin,
  runAsRequest,
  runInPinnedHostScope,
  runOutsidePinnedHostScope,
  transferPinnedHostRequest,
} from '../pinned-host-scope';

const PIN = 'p'.repeat(43);
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

const later = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

/** A server whose every response is the pin its handler runs under. */
async function listenReportingPin(): Promise<string> {
  const server = createServer((_request, response) =>
    response.end(String(pinnedHostScopePin())),
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('pinned host scope', () => {
  it('is present inside a pinned request and absent outside one', () => {
    expect(pinnedHostScopePin()).toBeUndefined();
    expect(runInPinnedHostScope(PIN, () => pinnedHostScopePin())).toBe(PIN);
    expect(pinnedHostScopePin()).toBeUndefined();
  });

  it('follows the request through its asynchronous work', async () => {
    const seen = await runInPinnedHostScope(PIN, async () => {
      await later();
      return pinnedHostScopePin();
    });
    expect(seen).toBe(PIN);
  });

  it('holds nothing for work that outlives the request', async () => {
    let afterwards: string | undefined = 'unset';
    const pinned = openPinnedHostScope(PIN);
    const done = pinned.run(
      () =>
        new Promise<void>((resolve) => {
          // Scheduled while pinned, so it inherits the request's context.
          setTimeout(() => {
            afterwards = pinnedHostScopePin();
            resolve();
          }, 20);
        }),
    );
    expect(pinned.run(() => pinnedHostScopePin())).toBe(PIN);
    pinned.end();
    await done;

    expect(afterwards).toBeUndefined();
  });

  it('does not make a listener opened during a pinned request pinned', async () => {
    // What turning on the Wi-Fi listener from the Station app does: the
    // server is created and bound while a pinned request is being handled,
    // and Node gives every later connection that request's context.
    const pinned = openPinnedHostScope(PIN);
    const origin = await pinned.run(() => listenReportingPin());
    expect(await (await fetch(origin)).text()).toBe(PIN);

    // The request ends.
    pinned.end();

    expect(await (await fetch(origin)).text()).toBe('undefined');
    expect(await (await fetch(origin)).text()).toBe('undefined');
  });

  it('is absent wherever a plain listener says so, even inside a pinned request', async () => {
    const pinned = openPinnedHostScope(PIN);
    const seen = await pinned.run(async () =>
      runOutsidePinnedHostScope(async () => {
        await later();
        return pinnedHostScopePin();
      }),
    );
    pinned.end();

    expect(seen).toBeUndefined();
  });

  it('checks a request again as it arrived, whatever context the check runs in', async () => {
    const pinnedRequest = new Request('https://127.0.0.1/api/auth/status');
    const plainRequest = new Request('http://127.0.0.1/api/auth/status');
    markPinnedHostRequest(pinnedRequest, PIN);

    // From no context at all, long after its handler returned.
    expect(runAsRequest(pinnedRequest, () => pinnedHostScopePin())).toBe(PIN);
    expect(
      await runAsRequest(pinnedRequest, async () => {
        await later();
        return pinnedHostScopePin();
      }),
    ).toBe(PIN);
    // A plain request borrows nothing from a pinned request that caused
    // the check.
    expect(
      runInPinnedHostScope(PIN, () =>
        runAsRequest(plainRequest, () => pinnedHostScopePin()),
      ),
    ).toBeUndefined();
    expect(pinnedHostScopePin()).toBeUndefined();
  });

  it('moves a pinned request only to its replacement at the same URL and method', () => {
    const url = 'https://127.0.0.1/api/pairing/requests/one/confirm';
    const original = new Request(url, { method: 'POST' });
    const replacement = new Request(url, { method: 'POST', body: '{}' });
    const pin = (request: Request) => runAsRequest(request, pinnedHostScopePin);
    runInPinnedHostScope(PIN, () =>
      transferPinnedHostRequest(original, replacement),
    );
    expect(pin(replacement)).toBeUndefined();
    const listener = (request: Request) =>
      runAsRequest(request, pinnedHostScopeListener);
    markPinnedHostRequest(original, PIN, 'first');
    markHostDeviceProven(original, 'desktop');
    for (const other of [
      new Request(url),
      new Request(url + '?x', { method: 'POST' }),
      new Request(url + '/other', { method: 'POST' }),
    ]) {
      transferPinnedHostRequest(original, other);
      expect(pin(other)).toBeUndefined();
      expect(listener(other)).toBeUndefined();
      expect(isHostDeviceProven(other, 'desktop')).toBe(false);
      expect(pin(original)).toBe(PIN);
      expect(listener(original)).toBe('first');
      expect(isHostDeviceProven(original, 'desktop')).toBe(true);
    }
    const another = new Request(url, { method: 'POST' });
    markPinnedHostRequest(another, PIN, 'second');
    transferPinnedHostRequest(original, another);
    expect(listener(another)).toBe('second');
    expect(isHostDeviceProven(another, 'desktop')).toBe(false);

    transferPinnedHostRequest(original, replacement);
    expect(pin(original)).toBeUndefined();
    expect(listener(original)).toBeUndefined();
    expect(isHostDeviceProven(original, 'desktop')).toBe(false);
    expect(pin(replacement)).toBe(PIN);
    expect(listener(replacement)).toBe('first');
    expect(isHostDeviceProven(replacement, 'desktop')).toBe(true);
    expect(isHostDeviceProven(replacement, 'other')).toBe(false);
    const replay = new Request(url, { method: 'POST' });
    transferPinnedHostRequest(original, replay);
    expect(pin(replay)).toBeUndefined();
    expect(isHostDeviceProven(replay, 'desktop')).toBe(false);
  });

  it('leaves nothing pinned behind a later check either', async () => {
    const pinnedRequest = new Request('https://127.0.0.1/api/auth/status');
    markPinnedHostRequest(pinnedRequest, PIN);

    // A listener opened inside the check is pinned only until it settles.
    const origin = await runAsRequest(pinnedRequest, () =>
      listenReportingPin(),
    );
    expect(await (await fetch(origin)).text()).toBe('undefined');

    // A timer started inside a synchronous check fires unpinned.
    let afterwards: string | undefined = 'unset';
    await new Promise<void>((resolve) => {
      runAsRequest(pinnedRequest, () => {
        setTimeout(() => {
          afterwards = pinnedHostScopePin();
          resolve();
        }, 10);
      });
    });
    expect(afterwards).toBeUndefined();
  });
});
