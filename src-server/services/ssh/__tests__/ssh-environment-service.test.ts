import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRemoteStationForwarder } from '../../remote-stations/remote-station-forwarder.js';
import { OpenSshEnvironmentAdapter } from '../openssh-environment-adapter.js';
import { OpenSshLaunchError } from '../openssh-launch-bootstrap.js';
import { SshEnvironmentProfileStore } from '../ssh-environment-profile-store.js';
import { SshEnvironmentService } from '../ssh-environment-service.js';

const homes: string[] = [];
const HOST = {
  alias: 'home-media',
  hostname: 'home-media.internal',
  user: 'casey',
  port: 22,
  identityAgent: 'default' as const,
  proxyJump: null,
  strictHostKeyChecking: 'ask',
};
const WORKER = {
  protocolVersion: 1,
  nodeVersion: 'v24.18.0',
  platform: 'linux',
  arch: 'x64',
  remoteHome: '/home/user',
  remoteProjectPath: '/home/user/dev/github/kontourai/station',
  environmentId: '11111111-1111-4111-8111-111111111111',
  instanceId: 'home-media-dogfood',
  sha: 'a'.repeat(40),
  bootId: '22222222-2222-4222-8222-222222222222',
};

function home(): string {
  const value = mkdtempSync(join(tmpdir(), 'station-ssh-service-'));
  homes.push(value);
  return value;
}

function fakeTunnel(worker = WORKER) {
  return {
    start: vi.fn(async () => ({
      phase: 'connected' as const,
      localUrl: 'http://127.0.0.1:45123',
      host: HOST,
    })),
    probeWorker: vi.fn(async () => worker),
    runLaunchBootstrap: vi.fn(async () => {
      throw new Error('runLaunchBootstrap not configured for this fixture');
    }),
    retarget: vi.fn(async () => ({
      phase: 'connected' as const,
      localUrl: 'http://127.0.0.1:45123',
      host: HOST,
    })),
    stop: vi.fn(async () => undefined),
  };
}

afterEach(() => {
  for (const value of homes.splice(0)) {
    rmSync(value, { recursive: true, force: true });
  }
});

describe('SshEnvironmentService', () => {
  test('binds first connection to worker, host, and project identity', async () => {
    const tunnel = fakeTunnel();
    const counter = { add: vi.fn() };
    const duration = { record: vi.fn() };
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => tunnel),
      } as unknown as OpenSshEnvironmentAdapter,
      counter,
      duration,
      now: vi.fn().mockReturnValueOnce(1_000).mockReturnValue(1_100),
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '~/dev/github/kontourai/station',
    });
    const connected = await service.connect(added.profile.id);
    expect(connected.state).toMatchObject({
      phase: 'connected',
      localUrl: 'http://127.0.0.1:45123',
      instanceId: 'home-media-dogfood',
      machine: { platform: WORKER.platform, arch: WORKER.arch },
    });
    expect(connected.profile).toMatchObject({
      environmentId: WORKER.environmentId,
      remoteHome: WORKER.remoteHome,
      verifiedProjectPath: WORKER.remoteProjectPath,
      workerProtocolVersion: 1,
    });
    expect(connected.profile.hostIdentity).toMatch(/^ssh:/);
    expect(duration.record).toHaveBeenCalledWith(100, {
      operation: 'connect',
      outcome: 'success',
    });
  });

  test('rejects identity rebinding and tears down the new tunnel', async () => {
    const first = fakeTunnel();
    const second = fakeTunnel({
      ...WORKER,
      environmentId: 'other-environment',
    });
    const createTunnel = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const service = new SshEnvironmentService(home(), {
      adapter: { createTunnel } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '/srv/station',
    });
    await service.connect(added.profile.id);
    await service.disconnect(added.profile.id);
    const rejected = await service.connect(added.profile.id);
    expect(rejected.state).toMatchObject({
      phase: 'error',
      reason: 'identity-mismatch',
    });
    expect(second.stop).toHaveBeenCalled();
    expect(rejected.profile.environmentId).toBe(WORKER.environmentId);
  });

  test('serializes concurrent connect calls for one environment', async () => {
    const tunnel = fakeTunnel();
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => tunnel),
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '/srv/station',
    });
    const [left, right] = await Promise.all([
      service.connect(added.profile.id),
      service.connect(added.profile.id),
    ]);
    expect(left).toEqual(right);
    expect(tunnel.start).toHaveBeenCalledOnce();
    expect(tunnel.probeWorker).toHaveBeenCalledOnce();
  });
});

describe('SSH reconnect across delayed verification', () => {
  async function fixture() {
    const root = home();
    const acquireMutationLock = vi.fn(acquireFileMutationLockAsync);
    const store = new SshEnvironmentProfileStore(root, { acquireMutationLock });
    const probeWorker = vi.fn(async () => WORKER);
    const spawn = vi.fn(() =>
      Object.assign(new EventEmitter(), {
        stderr: new PassThrough(),
        exitCode: null,
        kill: vi.fn(() => true),
      }),
    );
    const run = vi.fn(async () => ({
      stdout: 'hostname home-media.internal\nuser casey\nport 22',
      stderr: '',
      exitCode: 0,
    }));
    const runLaunchBootstrap = vi.fn(async () => ({
      remotePort: 45001,
      serverKind: 'managed' as const,
    }));
    const adapter = new OpenSshEnvironmentAdapter({
      run,
      spawn,
      createControlDirectory: async () => root,
      removeControlDirectory: async () => undefined,
      reservePort: async () => 45123,
      probeWorker,
      runLaunchBootstrap,
    });
    const service = new SshEnvironmentService(root, { adapter, store });
    await service.initialize();
    const { profile } = await service.add({
      hostAlias: HOST.alias,
      remoteProjectPath: WORKER.remoteProjectPath,
      remotePort: 45001,
      launchMode: 'managed',
    });
    return {
      root,
      adapter,
      service,
      id: profile.id,
      acquireMutationLock,
      probeWorker,
      spawn,
      run,
      runLaunchBootstrap,
    };
  }

  test.each(['stopped', 'transport-error', 'restart'])(
    'resolving work after %s reconnects the same verified SSH target',
    async (reason) => {
      const { root, service, id, spawn, adapter } = await fixture();
      const first = await service.connect(id);
      expect(first.state.phase).toBe('connected');
      let ssh = service;
      if (reason === 'restart') {
        await service.shutdown();
        ssh = new SshEnvironmentService(root, { adapter });
        await ssh.initialize();
        expect(ssh.get(id)?.state.phase).toBe('idle');
      } else {
        if (reason === 'stopped') await service.disconnect(id);
        else spawn.mock.results[0]!.value.emit('close', 255);
        expect(ssh.get(id)?.state).toEqual({ phase: 'disconnected', reason });
      }
      const forwarder = createRemoteStationForwarder({
        ssh,
        peers: { get: () => null },
      });
      const target = await forwarder.resolve(WORKER.environmentId);
      expect(target).toMatchObject({
        kind: 'ssh',
        environmentId: WORKER.environmentId,
        projectPath: WORKER.remoteProjectPath,
      });
      expect(ssh.get(id)?.state.phase).toBe('connected');
      expect(spawn).toHaveBeenCalledTimes(2);
      await ssh.shutdown();
    },
  );

  test('a late probe failure cannot replace a successful Resume with an error', async () => {
    const { service, id, probeWorker } = await fixture();
    const gate = new EventEmitter();
    probeWorker.mockImplementationOnce(async () => {
      gate.emit('entered');
      await once(gate, 'resume');
      throw new Error('station-unavailable');
    });
    const pending = service.connect(id);
    await once(gate, 'entered');
    await service.disconnect(id);
    const resumed = await service.connect(id);
    expect(resumed.state.phase).toBe('connected');
    gate.emit('resume');
    expect((await pending).state.phase).toBe('disconnected');
    expect(service.get(id)).toEqual(resumed);
  });

  test('Stop during the profile lock wait leaves no verified target after restart', async () => {
    const { root, service, id, acquireMutationLock } = await fixture();
    const gate = new EventEmitter();
    acquireMutationLock.mockImplementationOnce(async (path) => {
      gate.emit('entered');
      await once(gate, 'resume');
      return acquireFileMutationLockAsync(path);
    });
    const pending = service.connect(id);
    await once(gate, 'entered');
    await service.disconnect(id);
    gate.emit('resume');
    expect((await pending).state.phase).toBe('disconnected');
    const reopened = new SshEnvironmentService(root);
    await reopened.initialize();
    expect(reopened.get(id)?.profile.lastConnectedAt).toBeNull();
    expect((await service.connect(id)).state.phase).toBe('connected');
  });

  test('two retries after a refused probe open only one replacement tunnel', async () => {
    const { service, id, probeWorker, spawn } = await fixture();
    probeWorker.mockRejectedValueOnce(
      new Error('station-authentication-required'),
    );
    expect((await service.connect(id)).state.phase).toBe('error');
    const [left, right] = await Promise.all([
      service.connect(id),
      service.connect(id),
    ]);
    expect(left.state.phase).toBe('connected');
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(right).toEqual(left);
    await service.disconnect(id);
  });

  test('a changed SSH alias cannot start a managed Station on the replacement host', async () => {
    const { service, id, probeWorker, run, runLaunchBootstrap } =
      await fixture();
    expect((await service.connect(id)).state.phase).toBe('connected');
    await service.disconnect(id);
    run.mockResolvedValueOnce({
      stdout: 'hostname replacement.internal\nuser casey\nport 22',
      stderr: '',
      exitCode: 0,
    });
    probeWorker.mockRejectedValueOnce(new Error('station-unavailable'));
    const result = await service.connect(id);
    expect(runLaunchBootstrap).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({
      phase: 'error',
      reason: 'host-mismatch',
    });
  });

  test('a competing first verification cannot replace the Station pinned by another process', async () => {
    const { root, service, id, acquireMutationLock } = await fixture();
    const other = new SshEnvironmentProfileStore(root);
    await other.initialize();
    const environmentId = '33333333-3333-4333-8333-333333333333';
    acquireMutationLock.mockImplementationOnce(async (path) => {
      await other.recordVerified(id, {
        environmentId,
        hostIdentity: 'ssh:other',
        remoteHome: WORKER.remoteHome,
        verifiedProjectPath: WORKER.remoteProjectPath,
        workerProtocolVersion: WORKER.protocolVersion,
      });
      return acquireFileMutationLockAsync(path);
    });
    expect((await service.connect(id)).state).toMatchObject({
      phase: 'error',
      reason: 'identity-mismatch',
    });
    expect(other.get(id)?.environmentId).toBe(environmentId);
  });
});

// archive#1133 R3/AC1-AC6: managed-launch connect-flow integration, using a
// stubbed tunnel (the bootstrap script's own logic is covered end-to-end,
// through a real local shell, in openssh-launch-bootstrap.test.ts).
describe('SshEnvironmentService managed launch', () => {
  function stationUnavailable(): Error {
    return new Error('station-unavailable');
  }

  test('AC1/R3: a managed profile that fails station-unavailable runs the bootstrap, retargets, then reports serverKind managed', async () => {
    const probeWorker = vi
      .fn()
      .mockRejectedValueOnce(stationUnavailable())
      .mockResolvedValueOnce(WORKER);
    const runLaunchBootstrap = vi.fn(async () => ({
      remotePort: 51234,
      serverKind: 'managed' as const,
    }));
    const retarget = vi.fn(async () => ({
      phase: 'connected' as const,
      localUrl: 'http://127.0.0.1:45999',
      host: HOST,
    }));
    const states: unknown[] = [];
    const tunnel = {
      ...fakeTunnel(),
      probeWorker,
      runLaunchBootstrap,
      retarget,
    };
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn((options) => {
          const original = options.onStateChange;
          options.onStateChange = (state: unknown) => {
            states.push(state);
            original?.(state);
          };
          return tunnel;
        }),
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '~/dev/github/kontourai/station',
      launchMode: 'managed',
    });

    const connected = await service.connect(added.profile.id);

    expect(runLaunchBootstrap).toHaveBeenCalledWith({
      remoteProjectPath: '~/dev/github/kontourai/station',
      launchKey: added.profile.id,
    });
    expect(retarget).toHaveBeenCalledWith(51234);
    expect(connected.state).toMatchObject({
      phase: 'connected',
      localUrl: 'http://127.0.0.1:45999',
      serverKind: 'managed',
    });
    expect(probeWorker).toHaveBeenCalledTimes(2);
  });

  test('AC2: an already-answering managed profile never invokes the bootstrap and reports serverKind external', async () => {
    const runLaunchBootstrap = vi.fn();
    const tunnel = { ...fakeTunnel(), runLaunchBootstrap };
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => tunnel),
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '~/dev/github/kontourai/station',
      launchMode: 'managed',
    });

    const connected = await service.connect(added.profile.id);

    expect(runLaunchBootstrap).not.toHaveBeenCalled();
    expect(connected.state).toMatchObject({
      phase: 'connected',
      serverKind: 'external',
    });
  });

  test('AC3: reconnecting a managed profile that reuses the same launched port skips retargeting', async () => {
    const probeWorker = vi
      .fn()
      .mockRejectedValueOnce(stationUnavailable())
      .mockResolvedValueOnce(WORKER);
    const runLaunchBootstrap = vi.fn(async () => ({
      remotePort: 3141, // matches the profile's own configured remotePort
      serverKind: 'managed' as const,
    }));
    const retarget = vi.fn();
    const tunnel = {
      ...fakeTunnel(),
      probeWorker,
      runLaunchBootstrap,
      retarget,
    };
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => tunnel),
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '~/dev/github/kontourai/station',
      remotePort: 3141,
      launchMode: 'managed',
    });

    const connected = await service.connect(added.profile.id);

    expect(retarget).not.toHaveBeenCalled();
    expect(connected.state).toMatchObject({
      phase: 'connected',
      serverKind: 'managed',
    });
  });

  test('AC4: an attach-mode profile never attempts the bootstrap on station-unavailable (byte-identical prior behavior)', async () => {
    const probeWorker = vi.fn().mockRejectedValueOnce(stationUnavailable());
    const runLaunchBootstrap = vi.fn();
    const tunnel = { ...fakeTunnel(), probeWorker, runLaunchBootstrap };
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => tunnel),
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '~/dev/github/kontourai/station',
    });
    expect(added.profile.launchMode).toBe('attach');

    const connected = await service.connect(added.profile.id);

    expect(runLaunchBootstrap).not.toHaveBeenCalled();
    expect(connected.state).toMatchObject({
      phase: 'error',
      reason: 'station-unavailable',
    });
    expect(connected.state).not.toHaveProperty('serverKind');
  });

  test.each([
    ['node-not-found', 'launch-node-not-found'],
    ['unsupported-node-version', 'launch-unsupported-node-version'],
    ['project-unavailable', 'launch-project-unavailable'],
    ['port-in-use', 'launch-port-in-use'],
    ['readiness-timeout', 'launch-readiness-timeout'],
    ['requires-build', 'launch-requires-build'],
    ['port-conflict', 'launch-port-conflict'],
    ['protocol-violation', 'launch-failed'],
  ] as const)(
    'AC5: %s from the bootstrap surfaces as the typed environment reason %s',
    async (bootstrapReason, expectedReason) => {
      const probeWorker = vi.fn().mockRejectedValueOnce(stationUnavailable());
      const runLaunchBootstrap = vi.fn(async () => {
        throw new OpenSshLaunchError(
          bootstrapReason,
          `boom: ${bootstrapReason}`,
        );
      });
      const tunnel = { ...fakeTunnel(), probeWorker, runLaunchBootstrap };
      const service = new SshEnvironmentService(home(), {
        adapter: {
          createTunnel: vi.fn(() => tunnel),
        } as unknown as OpenSshEnvironmentAdapter,
      });
      await service.initialize();
      const added = await service.add({
        hostAlias: 'home-media',
        remoteProjectPath: '~/dev/github/kontourai/station',
        launchMode: 'managed',
      });

      const connected = await service.connect(added.profile.id);

      expect(connected.state).toMatchObject({
        phase: 'error',
        reason: expectedReason,
      });
      expect(tunnel.stop).toHaveBeenCalled();
    },
  );

  test('AC6: disconnect never invokes the launch bootstrap or any remote-stop mechanism for a managed profile', async () => {
    const probeWorker = vi
      .fn()
      .mockRejectedValueOnce(stationUnavailable())
      .mockResolvedValueOnce(WORKER);
    const runLaunchBootstrap = vi.fn(async () => ({
      remotePort: 3141,
      serverKind: 'managed' as const,
    }));
    const tunnel = { ...fakeTunnel(), probeWorker, runLaunchBootstrap };
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => tunnel),
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const added = await service.add({
      hostAlias: 'home-media',
      remoteProjectPath: '~/dev/github/kontourai/station',
      remotePort: 3141,
      launchMode: 'managed',
    });
    await service.connect(added.profile.id);
    runLaunchBootstrap.mockClear();

    const disconnected = await service.disconnect(added.profile.id);

    expect(disconnected.state).toEqual({
      phase: 'disconnected',
      reason: 'stopped',
    });
    // The tunnel forward is torn down (never a remote-process action)...
    expect(tunnel.stop).toHaveBeenCalled();
    // ...and the launch bootstrap — the only thing that could ever start or
    // stop a remote Station — is never invoked from disconnect at all.
    expect(runLaunchBootstrap).not.toHaveBeenCalled();
    expect(
      Object.keys(tunnel).some((key) => /stop.*remote|kill/i.test(key)),
    ).toBe(false);
  });
});

// archive#1144's two-tier "is this alias configured?" gate is GONE (sol
// review finding 2). It was a caller-set boolean (`allowUnknownHost`) in
// front of a proxy signal: an SSH-config Host stanza is not a trust
// decision about a machine, and the flag turned the whole gate off for any
// caller willing to type it. What actually decides whether Station can
// reach a computer is the operator's own `known_hosts`, enforced by
// `StrictHostKeyChecking=yes` on BOTH the probe and the master session —
// so `add` keeps only the guard the alias string itself needs.
describe('SshEnvironmentService alias admission', () => {
  function service() {
    return new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: vi.fn(() => fakeTunnel()),
      } as unknown as OpenSshEnvironmentAdapter,
    });
  }

  test('a raw hostname or IP is stored with no flag — the host key, not a config stanza, is what gates reaching it', async () => {
    const subject = service();
    await subject.initialize();

    const added = await subject.add({
      hostAlias: '203.0.113.42',
      remoteProjectPath: '~/dev/github/kontourai/station',
    });

    expect(added.profile.hostAlias).toBe('203.0.113.42');
  });

  // Regression: retiring the gate must not widen the pre-existing FORMAT
  // guard — a flag-like/metacharacter-ish alias is still rejected outright,
  // before the store runs.
  test('a flag-like alias is still rejected by the existing format regex', async () => {
    const subject = service();
    await subject.initialize();

    await expect(
      subject.add({
        hostAlias: '-oProxyCommand=bad',
        remoteProjectPath: '~/dev/github/kontourai/station',
      }),
    ).rejects.toThrow('SSH host alias');
  });
});

test.each(['attach', 'managed'] as const)(
  'authentication refusal in %s mode never launches another Station',
  async (launchMode) => {
    const tunnel = fakeTunnel();
    tunnel.probeWorker.mockRejectedValue(
      new Error(
        'Remote Station worker failed: station-authentication-required',
      ),
    );
    const service = new SshEnvironmentService(home(), {
      adapter: {
        createTunnel: () => tunnel,
      } as unknown as OpenSshEnvironmentAdapter,
    });
    await service.initialize();
    const profile = await service.add({
      hostAlias: HOST.alias,
      remoteProjectPath: WORKER.remoteProjectPath,
      launchMode,
    });
    const result = await service.connect(profile.profile.id);
    expect(result.state).toMatchObject({
      phase: 'error',
      reason: 'station-authentication-required',
      action: expect.stringContaining(
        'SSH worker credential enrollment is not supported yet',
      ),
    });
    expect(tunnel.runLaunchBootstrap).not.toHaveBeenCalled();
    expect(tunnel.retarget).not.toHaveBeenCalled();
    expect(tunnel.stop).toHaveBeenCalled();
  },
);
