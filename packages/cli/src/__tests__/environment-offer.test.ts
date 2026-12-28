import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeDevicePairingPayload } from '@kontourai/station-connect/device-pairing';
import {
  buildStationProofMessage,
  DEVICE_PAIRING_PROTOCOL_VERSION,
  pairingScopePresetString,
  STATION_PROOF_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { publishActiveLocalStation } from '@kontourai/station-shared/active-local-station';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { runEnvironmentCommand } from '../commands/environment.js';

const API_BASE = 'http://127.0.0.1:43141';
const CREDENTIAL = Buffer.from('a'.repeat(32)).toString('base64url');
const SNAPSHOT = {
  schemaVersion: 1,
  environmentId: 'environment-local',
  credential: CREDENTIAL,
};
type EnvironmentCommandDependencies = Parameters<
  typeof runEnvironmentCommand
>[1];
type OperatorJsonRequest = NonNullable<
  EnvironmentCommandDependencies['request']
>;
type StringWriter = NonNullable<EnvironmentCommandDependencies['stdout']>;

function proofFor(nonce: string) {
  return {
    protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
    environmentId: SNAPSHOT.environmentId,
    nonce,
    signature: createHmac('sha256', Buffer.from(CREDENTIAL, 'base64url'))
      .update(buildStationProofMessage(SNAPSHOT.environmentId, nonce))
      .digest('base64url'),
  };
}

// `/tmp/station-home` and `/tmp/station-beta` were fixed names in the shared
// system temp directory. `runEnvironmentCommand` resolves `projectHome`, so an
// unrelated process leaving a regular file at either name made the home
// admission check refuse it and these tests fail for a reason with nothing to
// do with the offer command (#1790). Own the root instead; the names stay
// absent leaves inside it.
const TEST_TEMP_ROOT = mkdtempSync(join(tmpdir(), 'station-offer-test-'));
const STATION_HOME = join(TEST_TEMP_ROOT, 'station-home');
const STATION_NIGHTLY_HOME = join(TEST_TEMP_ROOT, 'station-nightly');

afterAll(() => {
  rmSync(TEST_TEMP_ROOT, { force: true, recursive: true });
});

function dependencies(
  request: ReturnType<typeof vi.fn<OperatorJsonRequest>>,
): EnvironmentCommandDependencies & {
  stdout: ReturnType<typeof vi.fn<StringWriter>>;
  offer: {
    readActiveLocalStation: () => string | undefined;
    renderQr: ReturnType<typeof vi.fn>;
  };
} {
  return {
    projectHome: STATION_HOME,
    isInteractive: true,
    readNumber: vi.fn(async () => 'mine'),
    createService: () => ({
      initialize: async () => SNAPSHOT,
      readExistingRecord: async () => SNAPSHOT,
      rotateCredential: async () => SNAPSHOT,
      resetEnvironment: async () => SNAPSHOT,
    }),
    request,
    stdout: vi.fn<StringWriter>(),
    offer: {
      readActiveLocalStation: () => API_BASE,
      renderQr: vi.fn(async () => 'QR-BLOCKS'),
    },
  };
}

describe('environment offer', () => {
  test.each([
    [
      'duplicate ports',
      [
        'offer',
        '--tailscale',
        '--tailscale-serve-port=8444',
        '--tailscale-serve-port=443',
      ],
    ],
    [
      'contradictory tailscale flags',
      ['offer', '--tailscale=false', '--tailscale'],
    ],
    ['port without tailscale', ['offer', '--tailscale-serve-port=8444']],
    ['retired client channel', ['offer', '--client-channel=beta']],
    [
      'retired client channel in payload-only mode',
      ['offer', '--payload-only', '--client-channel=beta'],
    ],
    [
      'bare duplicate port',
      ['offer', '--tailscale-serve-port', '--tailscale-serve-port=8444'],
    ],
  ])('rejects %s before any offer effect', async (_label, args) => {
    const request = vi.fn<OperatorJsonRequest>();
    const deps = dependencies(request);
    const createService = vi.fn(deps.createService!);
    deps.createService = createService;
    const failure = await runEnvironmentCommand(args, deps).catch(
      (error: unknown) => error,
    );
    expect(createService).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toMatch(/Usage:/);
  });
  test('discovers an offer host through the real published active-local record', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-offer-active-local-'));
    try {
      publishActiveLocalStation(
        { apiBase: API_BASE, ownerPid: process.pid },
        root,
      );
      const request = vi
        .fn<OperatorJsonRequest>()
        .mockImplementation(async (_apiBase, path, init?: RequestInit) => {
          if (path === '/.well-known/station/v1') {
            return { environmentId: SNAPSHOT.environmentId };
          }
          if (path === '/.well-known/station/v1/proof') {
            const body = JSON.parse(String(init?.body)) as { nonce: string };
            return proofFor(body.nonce);
          }
          if (path === '/api/pairing/offers') {
            return {
              protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
              environmentId: '11111111-1111-4111-8111-111111111111',
              offerId: 'offer-real-reader',
              challenge: 'challenge-real-reader',
              manualCode: 'PAIRME2345',
              endpoint: API_BASE,
              scope: pairingScopePresetString('standard'),
              expiresAt: Date.now() + 60_000,
            };
          }
          throw new Error(`unexpected path ${path}`);
        });
      const deps = dependencies(request);
      deps.projectHome = root;
      delete (deps.offer as { readActiveLocalStation?: () => string })
        .readActiveLocalStation;

      await runEnvironmentCommand(['offer'], deps);

      expect(deps.stdout).toHaveBeenCalledOnce();
      expect(deps.stdout.mock.calls[0]?.[0]).toContain(
        'Pairing code: PAIRME2345',
      );
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('reads the active-local record from the resolved channel home', async () => {
    const request = vi.fn<OperatorJsonRequest>();
    const deps = dependencies(request);
    deps.projectHome = STATION_NIGHTLY_HOME;
    const readActiveLocalStation = vi.fn(() => undefined);
    deps.offer.readActiveLocalStation = readActiveLocalStation;

    await expect(runEnvironmentCommand(['offer'], deps)).rejects.toThrow(
      /No running local Station was discovered/,
    );
    expect(readActiveLocalStation).toHaveBeenCalledWith({
      path: join(STATION_NIGHTLY_HOME, 'runtime', 'active-local.json'),
    });
  });

  test('a script making a preapproved code must say whose phone it is', async () => {
    const request = vi.fn<OperatorJsonRequest>();
    const deps = dependencies(request);
    deps.isInteractive = false;
    await expect(runEnvironmentCommand(['offer'], deps)).rejects.toThrow(
      /--my-device.*--bind-person/,
    );
    expect(request).not.toHaveBeenCalled();
  });

  test.each([
    {
      args: ['--my-device'],
      scope: pairingScopePresetString('standard'),
      approval: 'on-create',
    },
    {
      args: ['--bind-person'],
      scope: pairingScopePresetString('standard'),
      approval: undefined,
    },
    {
      args: [],
      scope: pairingScopePresetString('standard'),
      approval: 'on-create',
    },
    {
      args: [
        '--scope=orchestration:read',
        '--require-approval',
        '--browser-url=https://web.station.test',
      ],
      scope: 'orchestration:read',
      approval: undefined,
    },
  ])(
    'mints and prints an invitation with explicit access and approval options ($args)',
    async ({ args, scope, approval }) => {
      const request = vi
        .fn<OperatorJsonRequest>()
        .mockImplementation(async (_apiBase, path, init?: RequestInit) => {
          if (path === '/.well-known/station/v1') {
            return { environmentId: SNAPSHOT.environmentId };
          }
          if (path === '/.well-known/station/v1/proof') {
            const body = JSON.parse(String(init?.body)) as { nonce: string };
            return proofFor(body.nonce);
          }
          if (path === '/api/pairing/offers') {
            expect(init?.headers).toMatchObject({
              Authorization: `Bearer ${CREDENTIAL}`,
            });
            expect(JSON.parse(String(init?.body))).toEqual({
              endpoint: API_BASE,
              // A QR or link is for a person's device: the Paired devices
              // panel's grant, never the default grant's access:manage.
              scope,
              ...(approval ? { approval } : {}),
            });
            return {
              protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
              environmentId: '11111111-1111-4111-8111-111111111111',
              offerId: 'offer-123',
              challenge: 'challenge-123',
              manualCode: 'PAIRME2345',
              endpoint: API_BASE,
              scope,
              expiresAt: Date.now() + 60_000,
            };
          }
          throw new Error(`unexpected path ${path}`);
        });
      const deps = dependencies(request);

      await runEnvironmentCommand(['offer', ...args], deps);

      const output = deps.stdout.mock.calls[0]?.[0] as string;
      expect(output).toContain('Endpoint: http://127.0.0.1:43141');
      expect(output).toContain('Expires: ');
      expect(output).toContain('station-pairing:v1:');
      expect(output).toContain(
        'station-stable://pair?linkVersion=1&clientChannel=stable&payload=',
      );
      expect(output).toContain('QR-BLOCKS');
      expect(output).toContain('phone cannot reach it directly');
      if (args.length === 0) {
        expect(deps.readNumber).toHaveBeenCalledTimes(1);
        expect(deps.readNumber).toHaveBeenCalledWith(
          expect.stringContaining('Is this phone yours, or somebody else’s?'),
        );
      } else expect(deps.readNumber).not.toHaveBeenCalled();
      if (args.includes('--require-approval')) {
        expect(output).toContain('https://web.station.test/#station-pairing=');
        expect(output).toContain('Access: orchestration:read');
      }
      expect(request).toHaveBeenCalledTimes(3);
    },
  );

  test.each([
    ['http://127.0.0.1:45678', 'this offer uses loopback'],
    ['https://station.example.test', 'verify this advertised endpoint'],
  ])(
    'describes an explicit endpoint %s accurately',
    async (forwarded, reachability) => {
      const request = vi
        .fn<OperatorJsonRequest>()
        .mockImplementation(async (_apiBase, path, init?: RequestInit) => {
          if (path === '/.well-known/station/v1')
            return { environmentId: SNAPSHOT.environmentId };
          if (path === '/.well-known/station/v1/proof') {
            const body = JSON.parse(String(init?.body)) as { nonce: string };
            return proofFor(body.nonce);
          }
          if (path === '/api/pairing/offers') {
            // The desktop SSH launcher's machine flow names no scope: it keeps
            // the Station's default grant.
            expect(JSON.parse(String(init?.body))).toEqual({
              endpoint: forwarded,
              ...(request.mock.calls.filter(
                ([, path]) => path === '/api/pairing/offers',
              ).length > 1
                ? {
                    scope: pairingScopePresetString('standard'),
                    approval: 'on-create',
                  }
                : {}),
            });
            return {
              protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
              environmentId: '11111111-1111-4111-8111-111111111111',
              offerId: 'offer-forwarded',
              challenge: 'challenge-forwarded',
              manualCode: 'PAIRME2345',
              endpoint: forwarded,
              scope: pairingScopePresetString('standard'),
              expiresAt: Date.now() + 60_000,
            };
          }
          throw new Error(`unexpected path ${path}`);
        });
      const deps = dependencies(request);
      await runEnvironmentCommand(
        ['offer', '--payload-only', '--advertise-url', forwarded],
        deps,
      );
      const output = deps.stdout.mock.calls[0]?.[0] as string;
      expect(output.startsWith('station-pairing:v1:')).toBe(true);
      expect(output).not.toContain('\n');
      expect(deps.offer.renderQr).not.toHaveBeenCalled();
      await runEnvironmentCommand(
        ['offer', '--advertise-url', forwarded],
        deps,
      );
      expect(deps.stdout.mock.calls[1]?.[0]).toContain(reachability);
    },
  );

  test('prints a separately routed link for the selected client while payload-only remains raw', async () => {
    const request = vi
      .fn<OperatorJsonRequest>()
      .mockImplementation(async (_apiBase, path, init?: RequestInit) => {
        if (path === '/.well-known/station/v1')
          return { environmentId: SNAPSHOT.environmentId };
        if (path === '/.well-known/station/v1/proof') {
          return proofFor(JSON.parse(String(init?.body)).nonce);
        }
        if (path === '/api/pairing/offers') {
          return {
            protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
            environmentId: SNAPSHOT.environmentId,
            offerId: 'nightly-offer',
            challenge: 'challenge',
            manualCode: 'PAIRME2345',
            endpoint: API_BASE,
            scope: pairingScopePresetString('standard'),
            expiresAt: Date.now() + 60_000,
          };
        }
        throw new Error(`unexpected path ${path}`);
      });
    const deps = dependencies(request);
    await runEnvironmentCommand(['offer', '--client-channel=nightly'], deps);
    expect(deps.stdout.mock.calls[0]?.[0]).toContain(
      'station-nightly://pair?linkVersion=1&clientChannel=nightly&payload=',
    );
    await runEnvironmentCommand(
      ['offer', '--payload-only', '--client-channel=nightly'],
      deps,
    );
    expect(deps.stdout.mock.calls[1]?.[0]).toMatch(/^station-pairing:v1:/);
  });

  test('fails loudly before contacting an untracked or stopped local listener', async () => {
    const request = vi.fn<OperatorJsonRequest>();
    const deps = dependencies(request);
    deps.offer.readActiveLocalStation = () => undefined;

    await expect(runEnvironmentCommand(['offer'], deps)).rejects.toThrow(
      /No running local Station was discovered/,
    );
    expect(request).not.toHaveBeenCalled();
  });

  test('refuses to send an operator credential when the listener cannot prove the local environment', async () => {
    const request = vi
      .fn<OperatorJsonRequest>()
      .mockImplementation(async (_apiBase, path) => {
        if (path === '/.well-known/station/v1') {
          return { environmentId: SNAPSHOT.environmentId };
        }
        if (path === '/.well-known/station/v1/proof') {
          return { ...proofFor('wrong-nonce'), nonce: 'wrong-nonce' };
        }
        throw new Error(`unexpected path ${path}`);
      });
    const deps = dependencies(request);

    await expect(runEnvironmentCommand(['offer'], deps)).rejects.toThrow(
      /could not prove it owns this Station environment/,
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).not.toHaveBeenCalledWith(
      API_BASE,
      '/api/pairing/offers',
      expect.anything(),
    );
  });

  test('proves the local listener before attempting Tailscale publication', async () => {
    const request = vi
      .fn<OperatorJsonRequest>()
      .mockImplementation(async (_apiBase, path) => {
        if (path === '/.well-known/station/v1') {
          return { environmentId: SNAPSHOT.environmentId };
        }
        if (path === '/.well-known/station/v1/proof') {
          return { ...proofFor('wrong-nonce'), nonce: 'wrong-nonce' };
        }
        throw new Error(`unexpected path ${path}`);
      });
    const deps = dependencies(request);
    const command = vi.fn();
    deps.offer.tailscale = { command, probe: vi.fn() };

    await expect(
      runEnvironmentCommand(['offer', '--tailscale'], deps),
    ).rejects.toThrow(/could not prove it owns this Station environment/);
    expect(command).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalledWith(
      API_BASE,
      '/api/pairing/offers',
      expect.anything(),
    );
  });

  test('offers a MagicDNS endpoint and prints manual Tailscale teardown guidance', async () => {
    const request = vi
      .fn<OperatorJsonRequest>()
      .mockImplementation(async (_apiBase, path, init?: RequestInit) => {
        if (path === '/.well-known/station/v1') {
          return { environmentId: SNAPSHOT.environmentId };
        }
        if (path === '/.well-known/station/v1/proof') {
          const body = JSON.parse(String(init?.body)) as { nonce: string };
          return proofFor(body.nonce);
        }
        if (path === '/api/pairing/offers') {
          expect(JSON.parse(String(init?.body))).toEqual({
            endpoint: 'https://station.tailnet.ts.net',
            // A QR or link is for a person's device: the Paired devices
            // panel's grant, never the default grant's access:manage.
            scope: 'orchestration:read orchestration:operate terminal:operate',
            approval: 'on-create',
          });
          return {
            protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
            environmentId: '11111111-1111-4111-8111-111111111111',
            offerId: 'offer-tailnet',
            challenge: 'challenge-tailnet',
            manualCode: 'PAIRME2345',
            endpoint: 'https://station.tailnet.ts.net',
            scope: pairingScopePresetString('standard'),
            expiresAt: Date.now() + 60_000,
          };
        }
        throw new Error(`unexpected path ${path}`);
      });
    const deps = dependencies(request);
    const command = vi.fn(async (args: readonly string[]) => {
      if (args[0] === 'status') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            Self: { DNSName: 'station.tailnet.ts.net.', Online: true },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'serve' && args[1] === 'status') {
        return { exitCode: 0, stdout: JSON.stringify({ Web: {} }), stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    deps.offer.tailscale = { command, probe: async () => 'unreachable' };

    await runEnvironmentCommand(['offer', '--tailscale'], deps);

    const output = deps.stdout.mock.calls[0]?.[0] as string;
    expect(output).toContain('published privately on this tailnet');
    expect(output).toContain('tailscale serve --https=443 off');
    expect(request).toHaveBeenCalledWith(API_BASE, '/.well-known/station/v1', {
      headers: { Origin: 'https://station.tailnet.ts.net' },
    });
    expect(command).toHaveBeenCalledWith([
      'serve',
      '--bg',
      '--https=443',
      'http://127.0.0.1:43141',
    ]);
  });

  test('propagates an alternate Tailscale port through publish, mint, and output', async () => {
    const request = vi
      .fn<OperatorJsonRequest>()
      .mockImplementation(async (_base, path, init) => {
        if (path === '/.well-known/station/v1')
          return { environmentId: SNAPSHOT.environmentId };
        if (path === '/.well-known/station/v1/proof')
          return proofFor(
            (JSON.parse(String(init?.body)) as { nonce: string }).nonce,
          );
        if (path === '/api/pairing/offers') {
          expect(JSON.parse(String(init?.body))).toEqual({
            endpoint: 'https://station.tailnet.ts.net:8444',
            // A QR or link is for a person's device: the Paired devices
            // panel's grant, never the default grant's access:manage.
            scope: 'orchestration:read orchestration:operate terminal:operate',
            approval: 'on-create',
          });
          return {
            protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
            environmentId: SNAPSHOT.environmentId,
            offerId: 'offer-8444',
            challenge: 'challenge',
            manualCode: 'PAIRME2345',
            endpoint: 'https://station.tailnet.ts.net:8444',
            scope: pairingScopePresetString('standard'),
            expiresAt: Date.now() + 60_000,
          };
        }
        throw new Error(`unexpected ${path}`);
      });
    const deps = dependencies(request);
    const command = vi.fn(async (args: readonly string[]) =>
      args[0] === 'status'
        ? {
            exitCode: 0,
            stdout: JSON.stringify({
              Self: { DNSName: 'station.tailnet.ts.net.', Online: true },
            }),
            stderr: '',
          }
        : args[1] === 'status'
          ? { exitCode: 0, stdout: JSON.stringify({ Web: {} }), stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' },
    );
    deps.offer.tailscale = { command, probe: async () => 'unreachable' };
    await runEnvironmentCommand(
      ['offer', '--tailscale', '--tailscale-serve-port=8444'],
      deps,
    );
    expect(command).toHaveBeenCalledWith([
      'serve',
      '--bg',
      '--https=8444',
      'http://127.0.0.1:43141',
    ]);
    expect(deps.stdout.mock.calls[0]?.[0]).toContain(
      'tailscale serve --https=8444 off',
    );
    const output = deps.stdout.mock.calls[0]?.[0] as string;
    const payload = output
      .split('\n')
      .find((line) => line.startsWith('station-pairing:v1:'))!;
    expect(decodeDevicePairingPayload(payload)?.endpoint).toBe(
      'https://station.tailnet.ts.net:8444',
    );
    expect(deps.offer.renderQr).toHaveBeenCalledWith(payload);
    expect(output).toContain('Endpoint: https://station.tailnet.ts.net:8444');
  });

  test.each([false, true])(
    'names teardown and preserves the cause when Origin refusal is %s',
    async (originForbidden) => {
      const request = vi
        .fn<OperatorJsonRequest>()
        .mockImplementation(async (_base, path, init) => {
          if (path === '/.well-known/station/v1') {
            if (originForbidden && new Headers(init?.headers).has('Origin')) {
              throw Object.assign(new Error('HTTP 403'), {
                code: 'origin_forbidden',
              });
            }
            return { environmentId: SNAPSHOT.environmentId };
          }
          if (path === '/.well-known/station/v1/proof')
            return proofFor(
              (JSON.parse(String(init?.body)) as { nonce: string }).nonce,
            );
          if (path === '/api/pairing/offers') throw new Error('mint failed');
          throw new Error(`unexpected ${path}`);
        });
      const deps = dependencies(request);
      deps.offer.tailscale = {
        command: async (args) =>
          args[0] === 'status'
            ? {
                exitCode: 0,
                stdout: JSON.stringify({
                  Self: { DNSName: 'station.tailnet.ts.net.', Online: true },
                }),
                stderr: '',
              }
            : args[1] === 'status'
              ? { exitCode: 0, stdout: JSON.stringify({ Web: {} }), stderr: '' }
              : { exitCode: 0, stdout: '', stderr: '' },
        probe: async () => 'unreachable',
      };
      const failure = await runEnvironmentCommand(
        ['offer', '--tailscale', '--tailscale-serve-port=8444'],
        deps,
      ).catch((error) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toContain('--https=8444 off');
      expect(String(failure)).not.toContain('--https=443 off');
      if (originForbidden) {
        expect(String(failure)).toContain(
          'Add https://station.tailnet.ts.net:8444 under Station › Devices with access › Allowed addresses',
        );
        expect(String(failure)).not.toContain('--allowed-origin=');
        expect(
          request.mock.calls.some(([, path]) => path === '/api/pairing/offers'),
        ).toBe(false);
      } else {
        expect(String(failure)).toContain('mint failed');
        expect(String(failure)).not.toContain('--allowed-origin=');
      }
    },
  );
});
