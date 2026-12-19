import type { DeviceLabAccount } from '@kontourai/station-contracts/mobile-device';
import WebSocket from 'ws';
import { IOS_MSG_TOUCH, iosPacket } from './device-input-mapping.js';
import type { Allocation } from './device-lab.js';
import { expoPreview } from './device-lab-expo.js';
import { boundedBody, RemoteFailure } from './device-lab-http.js';
import { simlockRequest } from './device-lab-providers.js';

async function preview(
  a: DeviceLabAccount,
  lease: Allocation,
  gateway: string,
  signal: AbortSignal,
) {
  if (a.provider === 'simlock') {
    const row = await simlockRequest(a, lease, gateway, signal);
    if (!row.lease) throw new RemoteFailure(409);
    const base = `${gateway}/v1/leases/${row.lease.id}`;
    return {
      token: a.secret,
      video: `${base}/stream`,
      input: `${base}/input`,
      protocol: undefined,
      snapshot: undefined,
    };
  }
  if (a.provider !== 'expo') throw new RemoteFailure(400);
  const { base, device, token } = await expoPreview(a, lease, signal);
  const ios = a.platform === 'ios';
  return {
    token,
    video: ios ? `${base}/helper/${device}/stream.avcc` : undefined,
    input: base + (ios ? '/helper/ws?device=' : '/ws?video=0&device=') + device,
    protocol: ios ? 'serve-sim' : 'serve-emu',
    snapshot: `${base}/api/screenshot?device=${device}`,
  };
}
export async function cloudStream(
  a: DeviceLabAccount,
  lease: Allocation,
  gateway: string,
  signal: AbortSignal,
) {
  const { video, token } = await preview(a, lease, gateway, signal);
  if (!video) throw new RemoteFailure(400);
  const result = await fetch(video, {
    headers: { authorization: `Bearer ${token}` },
    redirect: 'error',
    signal,
  });
  if (!result.ok || !result.body) {
    await result.body?.cancel();
    throw new RemoteFailure(502);
  }
  return result.body.getReader();
}

type Point = { x: number; y: number };
async function sendTap(
  target: Awaited<ReturnType<typeof preview>>,
  point: Point,
  signal: AbortSignal,
  check: () => void,
) {
  const { input, protocol, token } = target;
  const socket = new WebSocket(
    input.replace(/^https:/, 'wss:'),
    protocol ? [`${protocol}.token.${token}`] : [],
    {
      headers: { authorization: `Bearer ${token}` },
      handshakeTimeout: 8000,
      maxPayload: 65536,
      followRedirects: false,
    },
  );
  const abort = () => socket.terminate();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new RemoteFailure(502));
      socket.on('error', fail);
      socket.once('close', fail);
      socket.once('open', () => {
        try {
          check();
          const packet = (start: boolean) =>
            protocol === 'serve-emu'
              ? JSON.stringify({
                  type: 'touch',
                  action: start ? 'down' : 'up',
                  ...point,
                })
              : iosPacket(IOS_MSG_TOUCH, {
                  type: start ? 'begin' : 'end',
                  ...point,
                });
          socket.send(packet(true));
          socket.send(packet(false), (err) => (err ? fail() : resolve()));
        } catch {
          fail();
        }
      });
    });
  } finally {
    signal.removeEventListener('abort', abort);
    socket.close();
  }
}
export async function cloudScreen(
  a: DeviceLabAccount,
  lease: Allocation,
  gateway: string,
  tap: Point | undefined,
  signal: AbortSignal,
  check: () => void,
) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const target = await preview(a, lease, gateway, bounded);
  if (tap) {
    check();
    await sendTap(target, tap, bounded, check);
    return null;
  }
  if (!target.snapshot) throw new RemoteFailure(400);
  const image = await boundedBody(
    await fetch(target.snapshot, {
      method: 'POST',
      headers: { authorization: `Bearer ${target.token}` },
      redirect: 'error',
      signal: bounded,
    }),
    6 * 1024 * 1024,
  );
  const encoded = image.toString('base64');
  if (!encoded.startsWith('iVBORw0KGgo')) throw new RemoteFailure(502);
  return encoded;
}
