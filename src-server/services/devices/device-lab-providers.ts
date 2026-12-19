import { setTimeout as pause } from 'node:timers/promises';
import type { DeviceLabAccount } from '@kontourai/station-contracts/mobile-device';
import { z } from 'zod';
import type { Allocation, LabDriver } from './device-lab.js';
import { inspectExpo, startExpo, stopExpo } from './device-lab-expo.js';
import { identifier, RemoteFailure, request } from './device-lab-http.js';

const mobileSession = z.object({ value: z.object({ sessionId: identifier }) });
const simRequest = z.object({
  request: z.object({
    id: identifier,
    state: z.string(),
    lease: z.object({ id: identifier }).optional(),
  }),
});
const matrix = z.object({
  testMatrixId: identifier,
  state: z.string(),
  outcomeSummary: z.string().optional(),
});
const sessionURL = (a: DeviceLabAccount) =>
  a.provider === 'physical'
    ? 'http://127.0.0.1:4723/session'
    : a.provider === 'sauce'
      ? 'https://ondemand.us-west-1.saucelabs.com/wd/hub/session'
      : 'https://hub-cloud.browserstack.com/wd/hub/session';
const matrixURL = (a: DeviceLabAccount) =>
  'https://testing.googleapis.com/v1/projects/' +
  encodeURIComponent(a.username) +
  '/testMatrices';
const terminal = new Set([
  'FINISHED',
  'INVALID',
  'ERROR',
  'UNSUPPORTED_ENVIRONMENT',
  'INCOMPATIBLE_ENVIRONMENT',
  'CANCELLED',
  'INCOMPATIBLE_ARCHITECTURE',
]);
async function farm(
  a: DeviceLabAccount,
  lease: Allocation,
  operation: 'start' | 'read' | 'stop',
) {
  const aws = await import('@aws-sdk/client-device-farm');
  const client = new aws.DeviceFarmClient({
    region: 'us-west-2',
    endpoint: 'https://devicefarm.us-west-2.amazonaws.com',
    credentials: { accessKeyId: a.username, secretAccessKey: a.secret },
    maxAttempts: 1,
  });
  const options = { abortSignal: AbortSignal.timeout(20_000) };
  try {
    const result =
      operation === 'start'
        ? await client.send(
            new aws.CreateRemoteAccessSessionCommand({
              projectArn: a.app,
              deviceArn: a.model,
              name: `Station-${lease.id}`,
            }),
            options,
          )
        : operation === 'read'
          ? await client.send(
              new aws.GetRemoteAccessSessionCommand({ arn: lease.resource! }),
              options,
            )
          : await client.send(
              new aws.StopRemoteAccessSessionCommand({ arn: lease.resource! }),
              options,
            );
    const session = result.remoteAccessSession;
    if (!session?.arn || (lease.resource && session.arn !== lease.resource))
      throw new RemoteFailure(502);
    lease.status = session.status ?? 'PENDING';
    const endpoint = session.endpoints?.interactiveEndpoint;
    if (endpoint?.startsWith('https://') && lease.status === 'RUNNING')
      lease.launch = endpoint;
    else delete lease.launch;
    return session.arn;
  } finally {
    client.destroy();
  }
}

export async function simlockRequest(
  a: DeviceLabAccount,
  lease: Allocation,
  gateway: string,
  signal?: AbortSignal,
) {
  const result = simRequest.parse(
    await request(
      a,
      `${gateway}/v1/lease-requests/${identifier.parse(lease.resource)}`,
      'GET',
      undefined,
      undefined,
      undefined,
      signal,
    ),
  );
  const row = result.request;
  if (row.id !== lease.resource) throw new RemoteFailure(502);
  lease.status = row.lease ? `${row.state} · ${row.lease.id}` : row.state;
  return row;
}
async function readMatrix(a: DeviceLabAccount, lease: Allocation) {
  const row = matrix.parse(
    await request(a, `${matrixURL(a)}/${identifier.parse(lease.resource)}`),
  );
  if (row.testMatrixId !== lease.resource) throw new RemoteFailure(502);
  lease.status = row.outcomeSummary ?? row.state;
  return row;
}

export async function appiumScreen(
  a: DeviceLabAccount,
  lease: Allocation,
  tap?: { x: number; y: number },
  signal?: AbortSignal,
  check = () => {},
) {
  if (
    a.provider !== 'physical' &&
    a.provider !== 'sauce' &&
    a.provider !== 'browserstack'
  )
    throw new RemoteFailure(400);
  const base = `${sessionURL(a)}/${identifier.parse(lease.resource)}`;
  if (tap) {
    // Appium positions are window units. Retina screenshots use physical pixels.
    const { value: window } = z
      .object({
        value: z.object({
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        }),
      })
      .parse(
        await request(
          a,
          `${base}/window/rect`,
          'GET',
          undefined,
          undefined,
          undefined,
          signal,
        ),
      );
    check();
    await request(
      a,
      `${base}/actions`,
      'POST',
      {
        actions: [
          {
            type: 'pointer',
            id: 'finger',
            parameters: { pointerType: 'touch' },
            actions: [
              {
                type: 'pointerMove',
                duration: 0,
                x: Math.floor(tap.x * window.width),
                y: Math.floor(tap.y * window.height),
              },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      },
      undefined,
      undefined,
      signal,
    );
  }
  const result = await request(
    a,
    `${base}/screenshot`,
    'GET',
    undefined,
    undefined,
    8 * 1024 * 1024,
    signal,
  );
  const { value } = z
    .object({ value: z.string().regex(/^iVBORw0KGgo[A-Za-z0-9+/=\r\n]+$/) })
    .parse(result);
  return value;
}

export const remoteLab: LabDriver = {
  async create(a, lease, gateway) {
    const ttlMs = Math.max(1000, lease.expiresAt - Date.now());
    switch (a.provider) {
      case 'expo':
        return startExpo(a, lease, ttlMs);
      case 'simlock': {
        const { request: row } = simRequest.parse(
          await request(
            a,
            `${gateway}/v1/lease-requests`,
            'POST',
            {
              platform: a.platform,
              device: a.model,
              ttlMs,
              timeoutMs: Math.min(60000, ttlMs),
              physical: false,
            },
            lease.id,
          ),
        );
        lease.status = row.state;
        return row.id;
      }
      case 'aws':
        return farm(a, lease, 'start');
      case 'firebase': {
        const [androidModelId, androidVersionId] = a.model.split('/');
        const row = matrix.parse(
          await request(a, `${matrixURL(a)}?requestId=${lease.id}`, 'POST', {
            testSpecification: {
              testTimeout: `${Math.floor(Math.min(ttlMs / 1000, 900))}s`,
              androidRoboTest: { appApk: { gcsPath: a.app } },
            },
            environmentMatrix: {
              androidDeviceList: {
                androidDevices: [
                  {
                    androidModelId,
                    androidVersionId,
                    locale: 'en',
                    orientation: 'portrait',
                  },
                ],
              },
            },
            resultStorage: {
              googleCloudStorage: {
                gcsPath:
                  a.app.slice(0, a.app.lastIndexOf('/')) +
                  '/station-results/' +
                  lease.id,
              },
            },
          }),
        );
        lease.status = row.state;
        return row.testMatrixId;
      }
      case 'physical':
      case 'browserstack':
      case 'sauce': {
        const caps = {
          platformName: a.platform === 'ios' ? 'iOS' : 'Android',
          'appium:automationName':
            a.platform === 'ios' ? 'XCUITest' : 'UiAutomator2',
          ...(a.provider === 'physical'
            ? {
                'appium:udid': a.model,
                'appium:noReset': true,
                'appium:fullReset': false,
                'appium:newCommandTimeout': Math.ceil(ttlMs / 1000),
              }
            : {
                'appium:deviceName': a.model,
                'appium:app': a.app,
                'appium:newCommandTimeout': 90,
                [a.provider === 'sauce' ? 'sauce:options' : 'bstack:options']:
                  a.provider === 'sauce'
                    ? { name: `Station ${lease.id}` }
                    : { sessionName: `Station ${lease.id}` },
              }),
        };
        const data = await request(a, sessionURL(a), 'POST', {
          capabilities: { alwaysMatch: caps, firstMatch: [{}] },
        });
        const id = mobileSession.parse(data).value.sessionId;
        if (a.provider === 'physical') {
          lease.resource = id;
          const caps = z
            .object({
              value: z.object({
                capabilities: z.record(z.string(), z.unknown()),
              }),
            })
            .parse(data).value.capabilities;
          const actual = caps.deviceUDID ?? caps.udid ?? caps['appium:udid'];
          if (
            typeof actual !== 'string' ||
            actual.toLowerCase() !== a.model.toLowerCase()
          )
            throw new RemoteFailure(409);
        }
        return id;
      }
      default:
        throw new RemoteFailure(400);
    }
  },
  async inspect(a, lease, gateway) {
    if (a.provider === 'expo') await inspectExpo(a, lease);
    if (a.provider === 'simlock') await simlockRequest(a, lease, gateway);
    if (a.provider === 'aws') await farm(a, lease, 'read');
    if (a.provider === 'firebase') await readMatrix(a, lease);
  },
  async release(a, lease, gateway) {
    if (!lease.resource) throw new RemoteFailure(409);
    switch (a.provider) {
      case 'expo':
        return stopExpo(a, lease);
      case 'aws': {
        await farm(a, lease, 'read');
        if (lease.status === 'COMPLETED') return;
        if (lease.status !== 'STOPPING') await farm(a, lease, 'stop');
        for (let i = 0; i < 5; i++) {
          await farm(a, lease, 'read');
          if (String(lease.status) === 'COMPLETED') return;
          await pause(1500);
        }
        throw new RemoteFailure(409);
      }
      case 'simlock': {
        const row = await simlockRequest(a, lease, gateway);
        if (row.state === 'failed' || row.state === 'cancelled') return;
        if (!row.lease) {
          await request(a, `${gateway}/v1/lease-requests/${row.id}`, 'DELETE');
          if ((await simlockRequest(a, lease, gateway)).state !== 'cancelled')
            throw new RemoteFailure(409);
          return;
        }
        const path = `${gateway}/v1/leases/${row.lease.id}`;
        try {
          z.object({ released: z.literal(true) }).parse(
            await request(a, path, 'DELETE'),
          );
        } catch (error) {
          if (!(error instanceof RemoteFailure && error.status === 404))
            throw error;
        }
        const active = z
          .object({ leases: z.array(z.object({ id: identifier })) })
          .parse(await request(a, `${gateway}/v1/leases`));
        if (active.leases.some((entry) => entry.id === row.lease?.id))
          throw new RemoteFailure(409);
        return;
      }
      case 'firebase': {
        if (terminal.has((await readMatrix(a, lease)).state)) return;
        await request(
          a,
          `${matrixURL(a)}/${identifier.parse(lease.resource)}:cancel`,
          'POST',
          {},
        );
        if (!terminal.has((await readMatrix(a, lease)).state))
          throw new RemoteFailure(409);
        return;
      }
      case 'physical':
      case 'browserstack':
      case 'sauce': {
        const url = `${sessionURL(a)}/${identifier.parse(lease.resource)}`;
        try {
          await request(a, url, 'DELETE');
        } catch (error) {
          if (!(error instanceof RemoteFailure && error.status === 404))
            throw error;
        }
        return;
      }
      default:
        throw new RemoteFailure(400);
    }
  },
};
