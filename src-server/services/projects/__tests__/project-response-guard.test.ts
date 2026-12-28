import { expect, test, vi } from 'vitest';
import {
  guardProjectResponse,
  isRevokedNotice,
} from '../project-response-guard.js';

test('refuses a completed response when membership ended before release', async () => {
  const response = await guardProjectResponse(
    Response.json({ private: 'marker' }),
    async () => false,
  );
  expect(response.status).toBe(404);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.text()).not.toContain('marker');
});

test('rechecks before each queued chunk and cancels without waiting', async () => {
  let current = true;
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('first'));
      controller.enqueue(new TextEncoder().encode('private-second'));
    },
    cancel,
  });
  const response = await guardProjectResponse(
    new Response(source),
    async () => current,
  );
  const reader = response.body!.getReader();
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('first');
  current = false;
  await expect(reader.read()).rejects.toThrow(
    'Project authorization ended before response delivery',
  );
  expect(cancel).toHaveBeenCalledOnce();
});

test('after membership ended only the notice of that end is released', async () => {
  const revoked =
    'event: revoked\ndata: {"key":"0b9c6a52-1111-4111-8111-000000000000"}\n\n';
  const read = async (chunk: string, afterEnd?: typeof isRevokedNotice) => {
    let current = true;
    const response = await guardProjectResponse(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(chunk));
            controller.close();
          },
        }),
      ),
      async () => current,
      undefined,
      afterEnd,
    );
    current = false;
    return response.text();
  };
  expect(await read(revoked, isRevokedNotice)).toBe(revoked);
  expect(await read(revoked + revoked, isRevokedNotice)).toBe(
    revoked + revoked,
  );
  await expect(read(revoked)).rejects.toThrow('authorization ended');
  const append = 'event: append\ndata: {"key":"room","text":"private"}\n\n';
  for (const chunk of [
    append,
    revoked + append,
    append + revoked,
    'event: revoked\ndata: {"key":"room","text":"private"}\n\n',
    'event: revoked\ndata: {"key":"two private words"}\n\n',
  ])
    await expect(read(chunk, isRevokedNotice), chunk).rejects.toThrow(
      'authorization ended',
    );
});
