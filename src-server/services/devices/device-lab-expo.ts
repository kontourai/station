import { setTimeout as pause } from 'node:timers/promises';
import type { DeviceLabAccount } from '@kontourai/station-contracts/mobile-device';
import { z } from 'zod';
import type { Allocation } from './device-lab.js';
import { identifier, RemoteFailure, request } from './device-lab-http.js';

const endpoint = 'https://api.expo.dev/graphql';
const record = z.object({
  id: identifier,
  status: identifier,
  remoteConfig: z
    .object({
      previewApiUrl: z.string().nullish(),
      webPreviewToken: z.string().nullish(),
    })
    .nullish(),
});
const terminal = (status: string) =>
  status === 'STOPPED' || status === 'ERRORED';

export async function startExpo(
  a: DeviceLabAccount,
  lease: Allocation,
  ttlMs: number,
) {
  const minutes = Math.ceil(ttlMs / 60000);
  const result = await request(a, endpoint, 'POST', {
    query:
      'mutation Start($input:CreateDeviceRunSessionInput!){deviceRunSession{createDeviceRunSession(deviceRunSessionInput:$input){id}}}',
    variables: {
      input: {
        appId: a.app,
        platform: a.platform.toUpperCase(),
        type: 'AGENT_DEVICE',
        name: `Station-${lease.id}`,
        maxRunTimeMinutes: minutes,
        maxIdleTimeMinutes: Math.min(10, minutes),
        corsOrigins: ['http://localhost'],
      },
    },
  });
  lease.status = 'PENDING';
  return z
    .object({
      data: z.object({
        deviceRunSession: z.object({
          createDeviceRunSession: z.object({ id: identifier }),
        }),
      }),
    })
    .parse(result).data.deviceRunSession.createDeviceRunSession.id;
}
async function session(
  a: DeviceLabAccount,
  lease: Allocation,
  stop = false,
  signal?: AbortSignal,
) {
  const result = await request(
    a,
    endpoint,
    'POST',
    {
      query: stop
        ? 'mutation Stop($id:ID!){deviceRunSession{ensureDeviceRunSessionStopped(deviceRunSessionId:$id){id status}}}'
        : 'query View($id:ID!){deviceRunSessions{byId(deviceRunSessionId:$id){id status remoteConfig{...on AgentDeviceRunSessionRemoteConfig{previewApiUrl webPreviewToken}}}}}',
      variables: { id: identifier.parse(lease.resource) },
    },
    undefined,
    undefined,
    signal,
  );
  const row = stop
    ? z
        .object({
          data: z.object({
            deviceRunSession: z.object({
              ensureDeviceRunSessionStopped: record,
            }),
          }),
        })
        .parse(result).data.deviceRunSession.ensureDeviceRunSessionStopped
    : z
        .object({
          data: z.object({ deviceRunSessions: z.object({ byId: record }) }),
        })
        .parse(result).data.deviceRunSessions.byId;
  if (row.id !== lease.resource) throw new RemoteFailure(502);
  lease.status = row.status;
  return row;
}
export async function inspectExpo(a: DeviceLabAccount, lease: Allocation) {
  await session(a, lease);
}
export async function stopExpo(a: DeviceLabAccount, lease: Allocation) {
  if (terminal((await session(a, lease)).status)) return;
  if (terminal((await session(a, lease, true)).status)) return;
  for (let i = 0; i < 5; i++) {
    await pause(1500);
    if (terminal((await session(a, lease)).status)) return;
  }
  throw new RemoteFailure(409);
}

interface Preview {
  base: string;
  device: string;
  token: string;
  until: number;
}
// Cache only in memory, never in a slot or the public reservation view.
const previews = new WeakMap<Allocation, Preview>();
export async function expoPreview(
  a: DeviceLabAccount,
  lease: Allocation,
  signal: AbortSignal,
) {
  const previous = previews.get(lease);
  if (previous && previous.until > Date.now()) return previous;
  const { status, remoteConfig } = await session(a, lease, false, signal);
  if (
    status !== 'IN_PROGRESS' ||
    !remoteConfig?.webPreviewToken ||
    !remoteConfig.previewApiUrl
  )
    throw new RemoteFailure(409);
  const url = new URL(remoteConfig.previewApiUrl);
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new RemoteFailure(502);
  const token = remoteConfig.webPreviewToken;
  const base = url.origin + (a.platform === 'ios' ? '' : '/vendor/serve-emu');
  const details = await request(
    { ...a, secret: token },
    `${base}/api`,
    'GET',
    undefined,
    undefined,
    65536,
    signal,
  );
  const device =
    a.platform === 'ios'
      ? z.object({ device: identifier }).parse(details).device
      : z.object({ serial: identifier }).parse(details).serial;
  const preview = { base, device, token, until: Date.now() + 30000 };
  previews.set(lease, preview);
  return preview;
}
