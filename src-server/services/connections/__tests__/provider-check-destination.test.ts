// @vitest-environment node

import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import {
  createProviderCheckFetch,
  ProviderCheckDestinationError,
} from '../provider-check-destination.js';

/**
 * #5891: the provider check's connection opens to the address its policy
 * lookup approved. A name that answers an allowed address to the policy and a
 * refused one a moment later (DNS rebinding) never reaches the refused one.
 * The requests go through the real global `fetch` to a local server.
 */
let server: Server | undefined;
afterEach(async () => {
  const running = server;
  server = undefined;
  if (running) await new Promise((resolve) => running.close(resolve));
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
});
