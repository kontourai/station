import type { DeviceLabAccount } from '@kontourai/station-contracts/mobile-device';
import { z } from 'zod';
export const identifier = z
  .string()
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,255}$/);
export class RemoteFailure extends Error {
  constructor(readonly status: number) {
    super('Device provider request failed');
  }
}
export async function request(
  a: DeviceLabAccount,
  url: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  limit = 262144,
  signal?: AbortSignal,
) {
  const authorization =
    a.provider === 'expo' ||
    a.provider === 'firebase' ||
    a.provider === 'simlock'
      ? `Bearer ${a.secret}`
      : `Basic ${Buffer.from(`${a.username}:${a.secret}`).toString('base64')}`;
  const response = await fetch(url, {
    method,
    headers: {
      ...(a.provider === 'physical' ? {} : { authorization }),
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    redirect: 'error',
    signal: AbortSignal.any([
      AbortSignal.timeout(45_000),
      ...(signal ? [signal] : []),
    ]),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await boundedBody(response, limit);
  return data.length ? (JSON.parse(data.toString('utf8')) as unknown) : null;
}
export async function boundedBody(response: Response, limit: number) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new RemoteFailure(response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new RemoteFailure(502);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
