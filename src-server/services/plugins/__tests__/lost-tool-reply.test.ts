import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { lostToolReply } from '../tool-server-oauth.js';

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  if (server?.listening) await new Promise((resolve) => server!.close(resolve));
});

async function askServer(
  answer: Parameters<typeof createServer>[1],
): Promise<unknown> {
  server = createServer(answer as never);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return fetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  ).then(
    (response) => response.text(),
    (error: unknown) => Promise.reject(error),
  );
}
const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

test('a connection that ends before or during the answer leaves it open whether the tool ran', async () => {
  expect(
    lostToolReply(
      await errorOf(askServer((request) => request.socket.destroy())),
    ),
  ).toBe(true);
  expect(
    lostToolReply(
      await errorOf(
        askServer((_request, response) => {
          response.writeHead(200, { 'content-length': '100' });
          response.write('half');
          setTimeout(() => response.destroy(), 20);
        }),
      ),
    ),
  ).toBe(true);
});

test('a server that was not there ran nothing, and neither did one that said no', async () => {
  const gone = createServer();
  await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve));
  const { port } = gone.address() as AddressInfo;
  await new Promise((resolve) => gone.close(resolve));
  expect(lostToolReply(await errorOf(fetch(`http://127.0.0.1:${port}`)))).toBe(
    false,
  );
  expect(lostToolReply(new Error('The tool said no'))).toBe(false);
});
