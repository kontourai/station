// @vitest-environment node

import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterEach, describe, expect, test } from 'vitest';
import {
  createProviderCheckFetch,
  ProviderCheckDestinationError,
} from '../provider-check-destination.js';

/**
 * #5891: the provider check's connection opens to the address its policy
 * lookup approved. A name that answers an allowed address to the policy and a
 * refused one a moment later (DNS rebinding) never reaches the refused one.
 * Every request here goes through the check's real address-bound transport
 * (`node:http`/`node:https`) to a local server; nothing is stubbed.
 */
let server: Server | undefined;
const restore: Array<() => void> = [];
afterEach(async () => {
  for (const undo of restore.splice(0)) undo();
  const running = server;
  server = undefined;
  if (running) {
    running.closeAllConnections();
    await new Promise((resolve) => running.close(resolve));
  }
});

async function startLoopbackServer() {
  const requests: IncomingHttpHeaders[] = [];
  server = createServer((request, response) => {
    requests.push(request.headers);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [] }));
  });
  await new Promise<void>((resolve) =>
    server?.listen(0, '127.0.0.1', () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return { port, requests };
}

/** A resolver that gives each successive lookup the next answer. */
function rebindingResolver(...answers: Array<string[] | Error>) {
  const calls: string[] = [];
  const resolve = async (host: string) => {
    const answer = answers[Math.min(calls.length, answers.length - 1)];
    calls.push(host);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { resolve, calls };
}

describe('the provider check connects to the address its policy approved', () => {
  test('a name that rebinds to a refused address after the check still connects only to the approved one', async () => {
    const { port, requests } = await startLoopbackServer();
    const resolver = rebindingResolver(['127.0.0.1'], ['169.254.169.254']);
    const checkedFetch = createProviderCheckFetch(resolver.resolve);

    const response = await checkedFetch(
      `http://rebind.test:${port}/v1/models`,
      {
        signal: AbortSignal.timeout(5_000),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: [] });
    // The approved address answered, under the name the person typed.
    expect(requests).toHaveLength(1);
    expect(requests[0]?.host).toBe(`rebind.test:${port}`);
    // The connection asked no second time, so the refused answer was never used.
    expect(resolver.calls).toEqual(['rebind.test']);
  });

  test('when the policy lookup could not resolve the name, the connection refuses a blocked answer and sends nothing', async () => {
    const { port, requests } = await startLoopbackServer();
    const resolver = rebindingResolver(new Error('ESERVFAIL'), [
      '169.254.169.254',
    ]);
    const checkedFetch = createProviderCheckFetch(resolver.resolve);

    const outcome = await checkedFetch(`http://rebind.test:${port}/v1/models`, {
      signal: AbortSignal.timeout(5_000),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(outcome).toBeInstanceOf(ProviderCheckDestinationError);
    expect((outcome as ProviderCheckDestinationError).reason).toBe(
      'blocked-destination',
    );
    expect(requests).toHaveLength(0);
    expect(resolver.calls).toEqual(['rebind.test', 'rebind.test']);
  });

  test('when the policy lookup could not resolve the name, an allowed answer at connect time is used', async () => {
    const { port, requests } = await startLoopbackServer();
    const resolver = rebindingResolver(new Error('ESERVFAIL'), ['127.0.0.1']);
    const checkedFetch = createProviderCheckFetch(resolver.resolve);

    const response = await checkedFetch(`http://late.test:${port}/v1/models`, {
      signal: AbortSignal.timeout(5_000),
    });

    expect(response.status).toBe(200);
    await response.body?.cancel();
    expect(requests).toHaveLength(1);
  });

  test("an abort after the headers ends the body read with the signal's reason", async () => {
    let release: (() => void) | undefined;
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.write('partial');
      // The rest never comes until the test is over.
      release = () => response.end();
    });
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', () => resolve()),
    );
    const { port } = server.address() as AddressInfo;
    const controller = new AbortController();
    const checkedFetch = createProviderCheckFetch(
      rebindingResolver(['127.0.0.1']).resolve,
    );

    const response = await checkedFetch(`http://slow.test:${port}/v1/models`, {
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const reason = new Error('the check was cancelled');
    const reading = response.text();
    controller.abort(reason);

    await expect(reading).rejects.toBe(reason);
    release?.();
  });
});

/**
 * The TLS name stays the typed host while the socket goes to the approved
 * address: a certificate for that name verifies, one for another name does
 * not. The self-signed `logical.test` fixture is trusted only for these tests.
 */
describe('the provider check over https keeps the typed name for TLS', () => {
  const fixture = (name: string) =>
    readFileSync(
      new URL(
        `../../../../packages/cli/src/__tests__/fixtures/${name}`,
        import.meta.url,
      ),
    );

  async function startTlsServer() {
    const cert = fixture('logical.test-cert.pem');
    const key = fixture('logical.test-key.pem');
    const defaults = getCACertificates('default');
    setDefaultCACertificates([...defaults, cert.toString()]);
    restore.push(() => setDefaultCACertificates(defaults));
    const seen: Array<{ host?: string; servername?: string | false | null }> =
      [];
    const tls = createHttpsServer({ cert, key }, (request, response) => {
      seen.push({
        host: request.headers.host,
        servername: (request.socket as import('node:tls').TLSSocket).servername,
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [] }));
    });
    await new Promise<void>((resolve) =>
      tls.listen(0, '127.0.0.1', () => resolve()),
    );
    restore.push(() => {
      tls.closeAllConnections();
      tls.close();
    });
    return { port: (tls.address() as AddressInfo).port, seen };
  }

  test('a certificate for the typed name verifies while the socket goes to the approved address', async () => {
    const { port, seen } = await startTlsServer();
    const resolver = rebindingResolver(['127.0.0.1'], ['169.254.169.254']);
    const checkedFetch = createProviderCheckFetch(resolver.resolve);

    const response = await checkedFetch(
      `https://logical.test:${port}/v1/models`,
      { signal: AbortSignal.timeout(5_000) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: [] });
    expect(seen).toEqual([
      { host: `logical.test:${port}`, servername: 'logical.test' },
    ]);
    expect(resolver.calls).toEqual(['logical.test']);
  });

  test('a certificate for another name is refused, even at the approved address', async () => {
    const { port, seen } = await startTlsServer();
    const checkedFetch = createProviderCheckFetch(
      rebindingResolver(['127.0.0.1']).resolve,
    );

    const outcome = await checkedFetch(
      `https://other-name.test:${port}/v1/models`,
      { signal: AbortSignal.timeout(5_000) },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(outcome).toBeInstanceOf(TypeError);
    expect(
      (outcome as TypeError & { cause?: { code?: string } }).cause?.code,
    ).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
    expect(seen).toEqual([]);
  });
});
