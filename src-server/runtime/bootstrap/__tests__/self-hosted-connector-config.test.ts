import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import type { SelfHostedBrokerNativeRouteInvitationV2 } from '@kontourai/station-contracts/self-hosted-broker';
import { parseNativeRelayLink } from '@kontourai/station-shared/native-relay-link';
import { Hono } from 'hono';
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from 'jose';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runLabCommand } from '../../../../scripts/lib/local-collaboration-process.mjs';
import { writeNativeRelayInvitation } from '../../../../scripts/native-relay-invite.js';
import { createSelfHostedBrokerRoutes } from '../../../routes/connections/self-hosted-broker.js';
import {
  NativeSurfaceOperatorAuthority,
  NativeSurfaceRegistry,
} from '../../../services/connections/native-surface-registry.js';
import {
  createBrokerCredentialBundle,
  SelfHostedBrokerService,
} from '../../../services/connections/self-hosted-broker-service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { ConnectionSigningKeyStore } from '../../../services/ssh/connection-signing-key-store.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import { SelfHostedBrokerRuntime } from '../self-hosted-broker-runtime.js';
import {
  createConnectorTrustOwner,
  loadSelfHostedBrokerConnectorConfig,
} from '../self-hosted-connector-config.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const skipOnWindows = process.platform === 'win32';

function privateDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  chmodSync(dir, 0o700);
  return dir;
}

function writePrivate(path: string, contents: string | Buffer): void {
  writeFileSync(path, contents, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function mintDtlsIdentity(
  dir: string,
  name: string,
): { cert: string; key: string } {
  const key = join(dir, `${name}.key.pem`);
  const cert = join(dir, `${name}.cert.pem`);
  execFileSync(
    'openssl',
    ['ecparam', '-genkey', '-name', 'prime256v1', '-out', key],
    { windowsHide: true },
  );
  chmodSync(key, 0o600);
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-key',
      key,
      '-out',
      cert,
      '-days',
      '2',
      '-subj',
      '/CN=station-connector-test',
    ],
    { windowsHide: true },
  );
  chmodSync(cert, 0o600);
  return { cert, key };
}

async function keyedHome() {
  const home = privateDir('station-connector-config-home-');
  const environment = new EnvironmentSecurityService({ homeDir: home });
  await environment.initialize();
  const store = new ConnectionSigningKeyStore(home);
  const descriptor = await store.initialize();
  return { home, store, descriptor };
}

function credential(
  idChar: string,
  secretChar: string,
): { id: string; secret: string } {
  // Widths match the actual producer (16 random bytes -> 22 base64url
  // chars; 32 bytes -> 43 chars); values here are fixed for determinism.
  return { id: idChar.repeat(22), secret: secretChar.repeat(43) };
}

async function validSetup(overrides: Record<string, unknown> = {}) {
  const { home, store, descriptor } = await keyedHome();
  const dir = privateDir('station-connector-config-refs-');
  const { cert, key } = mintDtlsIdentity(dir, 'dtls');
  const credentialsPath = join(dir, 'connector.credentials.json');
  const scope = {
    stationId: descriptor.stationId,
    enrollmentId: descriptor.enrollmentId,
    // Routing generation is independent from the signing generation.
    routingGeneration: descriptor.generation + 41,
    browserOrigin: 'https://station-client.example',
  };
  writePrivate(
    credentialsPath,
    JSON.stringify({
      version: 'station-self-hosted-broker-credentials/v1',
      scope,
      bundle: {
        connector: credential('c', 's'),
        routing: credential('r', 't'),
      },
    }),
  );
  const executable = join(dir, 'pion-fixture');
  writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  chmodSync(executable, 0o700);
  const configPath = join(dir, 'connector.json');
  writePrivate(
    configPath,
    JSON.stringify({
      version: 'station-self-hosted-connector/v1',
      brokerOrigin: 'https://broker.example',
      applicationOrigin: 'https://station-client.example',
      credentialsPath,
      pionExecutable: executable,
      certificatePath: cert,
      privateKeyPath: key,
      turn: {
        url: 'turns:turn.example:3478',
        username: 'user',
        password: 'pass',
      },
      ...overrides,
    }),
  );
  return {
    home,
    store,
    descriptor,
    dir,
    cert,
    key,
    credentialsPath,
    executable,
    configPath,
    scope,
  };
}

function fakeApplication() {
  return Object.freeze({
    signal: new AbortController().signal,
    fetch: async (_request: Request) => new Response('ok'),
  });
}

describe.skipIf(skipOnWindows)('self-hosted connector config', () => {
  test('a configured quick restart pauses on the live broker and a default shutdown withdraws', async () => {
    const setup = await validSetup();
    const service = new SelfHostedBrokerService(
      join(setup.dir, 'restart.sqlite'),
    );
    const config = JSON.parse(readFileSync(setup.configPath, 'utf8'));
    const { bundle } = JSON.parse(readFileSync(setup.credentialsPath, 'utf8'));
    service.provision(setup.scope, 60_000, bundle);
    const app = new Hono();
    app.route('/broker/v1', createSelfHostedBrokerRoutes(service));
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('missing listener');
      const brokerOrigin = `http://127.0.0.1:${address.port}`;
      const observeStatus = vi.fn();
      function create(pauseOnShutdown?: unknown) {
        writePrivate(
          setup.configPath,
          JSON.stringify({ ...config, brokerOrigin, pauseOnShutdown }),
        );
        const factory = loadSelfHostedBrokerConnectorConfig({
          homeDir: setup.home,
          env: { STATION_BROKER_CONFIG_FILE: setup.configPath },
          observeStatus,
        });
        if (!factory) throw new Error('missing connector');
        return factory.selfHostedBrokerConnector.create(fakeApplication());
      }
      expect(() => create('true')).toThrow('connector_config_invalid');
      const first = create(true);
      await first.start();
      const online = service.status(setup.scope, bundle.routing);
      expect(online.state).toBe('online');
      await first.shutdown();
      expect(observeStatus).toHaveBeenLastCalledWith({
        state: 'paused',
        phase: 'pause',
        reason: 'shutdown_requested',
      });
      expect(() => service.status(setup.scope, bundle.routing)).toThrow(
        'broker_credential_refused',
      );
      const second = create();
      await second.start();
      expect(service.status(setup.scope, bundle.routing)).toEqual(online);
      await second.shutdown();
      expect(() => service.register(setup.scope, bundle.connector)).toThrow(
        'broker_credential_refused',
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      service.close();
    }
  });
  test('operator CLI issues only exact native prepare metadata through the authenticated live broker', async () => {
    const setup = await validSetup();
    const service = new SelfHostedBrokerService(
      join(setup.dir, 'operator-broker.sqlite'),
    );
    const credentials = service.provision(setup.scope, 600_000);
    writePrivate(
      setup.credentialsPath,
      JSON.stringify({
        version: 'station-self-hosted-broker-credentials/v1',
        scope: setup.scope,
        bundle: {
          connector: credentials.connector,
          routing: credentials.routing,
        },
      }),
    );
    let issued = 0;
    let tamper = false;
    let rotateDuringIssue = false;
    const app = new Hono();
    app.use('*', async (c, next) => {
      await next();
      if (c.req.path.endsWith('/invitations/issue')) {
        issued++;
        if (rotateDuringIssue)
          await setup.store.rotate(setup.store.readDescriptor()!);
        if (tamper) {
          const value =
            (await c.res.json()) as SelfHostedBrokerNativeRouteInvitationV2;
          c.res = Response.json({
            ...value,
            surface: { ...value.surface, clientInstanceId: randomUUID() },
          });
        }
      }
    });
    app.route('/broker/v1', createSelfHostedBrokerRoutes(service));
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('missing listener');
      const brokerOrigin = `http://127.0.0.1:${address.port}`;
      const config = JSON.parse(readFileSync(setup.configPath, 'utf8'));
      writePrivate(
        setup.configPath,
        JSON.stringify({ ...config, brokerOrigin }),
      );
      const keys = await generateKeyPair('ES256', { extractable: true });
      const jwk = await exportJWK(keys.publicKey);
      const publicKey = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! };
      const prepare = {
        profileName: 'Operator Station',
        brokerOrigin,
        stationId: setup.scope.stationId,
        enrollmentId: setup.scope.enrollmentId,
        appIdentifier: 'io.kontourai.station',
        channel: 'dev',
        clientInstanceId: randomUUID(),
        keyThumbprint: await calculateJwkThumbprint(publicKey),
        publicKey,
      };
      const preparePath = join(setup.dir, 'prepare.json');
      const outputPath = join(setup.dir, 'invitation.json');
      const invitationOwner = loadSelfHostedBrokerConnectorConfig({
        homeDir: setup.home,
        env: { STATION_BROKER_CONFIG_FILE: setup.configPath },
      })!.invitationOwner;
      const preparedTuple = await invitationOwner.prepare(prepare);
      const preparedRegistry = new NativeSurfaceRegistry(
        privateDir('native-operator-prepared-tuple-'),
        setup.scope.stationId,
      );
      try {
        const preparedApproval = preparedRegistry.approve(
          new NativeSurfaceOperatorAuthority().approve(
            LOCAL_OPERATOR_PRINCIPAL_ID,
            'approve',
            preparedTuple,
          ),
        );
        expect(preparedApproval.surface.keyThumbprint).toBe(
          prepare.keyThumbprint,
        );
        expect(preparedApproval.scope).toEqual({
          stationId: setup.scope.stationId,
          enrollmentId: setup.scope.enrollmentId,
          routingGeneration: setup.scope.routingGeneration,
        });
      } finally {
        preparedRegistry.close();
      }
      writePrivate(preparePath, JSON.stringify(prepare));
      const run = () =>
        writeNativeRelayInvitation([
          setup.home,
          setup.configPath,
          preparePath,
          outputPath,
        ]);
      await expect(run()).rejects.toThrow('broker_connector_unavailable');
      expect(issued).toBe(0);
      service.register(setup.scope, credentials.connector);
      await run();
      const invitation = JSON.parse(readFileSync(outputPath, 'utf8'));
      expect(invitation).toMatchObject({
        version: 'station-broker-native-route-invitation/v2',
        brokerOrigin,
        scope: {
          stationId: prepare.stationId,
          enrollmentId: prepare.enrollmentId,
        },
        surface: {
          kind: 'station-native',
          appIdentifier: prepare.appIdentifier,
          channel: prepare.channel,
          clientInstanceId: prepare.clientInstanceId,
          keyThumbprint: prepare.keyThumbprint,
        },
      });
      expect(statSync(outputPath).mode & 0o777).toBe(0o600);
      expect(readFileSync(outputPath, 'utf8')).not.toContain(
        credentials.routing.secret,
      );
      expect(readFileSync(outputPath, 'utf8')).not.toContain(
        credentials.connector.secret,
      );
      rmSync(outputPath);
      const registry = new NativeSurfaceRegistry(
        setup.home,
        setup.scope.stationId,
      );
      const authority = new NativeSurfaceOperatorAuthority();
      const tuple = { scope: invitation.scope, surface: invitation.surface };
      const linked = (name: string, scheme = 'station-relay-dev-keeper') =>
        writeNativeRelayInvitation([
          setup.home,
          setup.configPath,
          preparePath,
          join(setup.dir, `${name}.json`),
          '--link-output',
          join(setup.dir, `${name}.url`),
          ...(scheme ? ['--dev-scheme', scheme] : []),
        ]);
      try {
        registry.approve(
          authority.approve(LOCAL_OPERATOR_PRINCIPAL_ID, 'approve', {
            ...tuple,
            scope: {
              ...tuple.scope,
              routingGeneration: tuple.scope.routingGeneration + 1,
            },
          }),
        );
        await expect(linked('foreign-approval')).rejects.toThrow(
          'native_invitation_link_refused_after_json_written',
        );
        expect(
          readFileSync(join(setup.dir, 'foreign-approval.json'), 'utf8')
            .length > 0,
        ).toBe(true);
        expect(() =>
          statSync(join(setup.dir, 'foreign-approval.url')),
        ).toThrow();
        registry.approve(
          authority.approve(LOCAL_OPERATOR_PRINCIPAL_ID, 'approve', tuple),
        );
        await expect(linked('missing-dev-scheme', '')).rejects.toThrow(
          'native_invitation_link_refused_after_json_written',
        );
        const cli = await runLabCommand(
          process.execPath,
          [
            '--import',
            'tsx',
            'scripts/native-relay-invite.ts',
            setup.home,
            setup.configPath,
            preparePath,
            join(setup.dir, 'approved-link.json'),
            '--link-output',
            join(setup.dir, 'approved-link.url'),
            '--dev-scheme',
            'station-relay-dev-keeper',
          ],
          resolve(import.meta.dirname, '../../../..'),
        );
        expect(
          cli.stdout.trim() === 'STATION_NATIVE_INVITATION_WRITTEN' &&
            cli.stderr === '',
        ).toBe(true);
        const urlPath = join(setup.dir, 'approved-link.url');
        const url = readFileSync(urlPath, 'utf8').trim();
        const decoded = parseNativeRelayLink(url, {
          channel: 'dev',
          devScheme: 'station-relay-dev-keeper',
          appIdentifier: prepare.appIdentifier,
        });
        expect(decoded.kind).toBe('bound-invitation');
        expect(
          decoded.kind === 'bound-invitation' &&
            decoded.invitation.surface.clientInstanceId ===
              prepare.clientInstanceId &&
            decoded.invitation.scope.routingGeneration ===
              setup.scope.routingGeneration &&
            decoded.applicationOrigin === 'https://station-client.example',
        ).toBe(true);
        expect(statSync(urlPath).mode & 0o777).toBe(0o600);
        const beforeCollision = issued;
        await expect(
          writeNativeRelayInvitation([
            setup.home,
            setup.configPath,
            preparePath,
            join(setup.dir, 'collision.json'),
            '--link-output',
            urlPath,
            '--dev-scheme',
            'station-relay-dev-keeper',
          ]),
        ).rejects.toThrow('native_invitation_output_exists');
        expect(issued).toBe(beforeCollision);
        registry.revoke(
          authority.approve(LOCAL_OPERATOR_PRINCIPAL_ID, 'revoke', tuple),
        );
        await expect(linked('revoked-link')).rejects.toThrow(
          'native_invitation_link_refused_after_json_written',
        );
        expect(() => statSync(join(setup.dir, 'revoked-link.url'))).toThrow();
      } finally {
        registry.close();
      }
      for (const invalid of [
        { ...prepare, stationId: randomUUID() },
        { ...prepare, enrollmentId: randomUUID() },
        { ...prepare, brokerOrigin: 'https://wrong.example' },
        { ...prepare, channel: 'invalid' },
        { ...prepare, appIdentifier: 'bad app' },
        { ...prepare, clientInstanceId: 'invalid' },
        { ...prepare, keyThumbprint: 'A'.repeat(43) },
        { ...prepare, extra: true },
        { ...prepare, publicKey: { ...publicKey, d: 'A'.repeat(43) } },
      ]) {
        writePrivate(preparePath, JSON.stringify(invalid));
        await expect(run()).rejects.toThrow('connector_native_prepare_invalid');
      }
      expect(issued).toBe(5);
      writePrivate(preparePath, JSON.stringify(prepare));
      tamper = true;
      await expect(run()).rejects.toThrow('broker_response_invalid');
      tamper = false;
      rotateDuringIssue = true;
      await expect(run()).rejects.toThrow(
        'connector_config_signing_unavailable',
      );
      rotateDuringIssue = false;
      service.withdraw(setup.scope, credentials.connector);
      await expect(run()).rejects.toThrow();
      expect(issued).toBe(7);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      service.close();
    }
  });

  test('no env means no broker activity and unchanged defaults', () => {
    expect(
      loadSelfHostedBrokerConnectorConfig({ homeDir: '/nonexistent', env: {} }),
    ).toBeNull();
  });

  test('relative config path refuses', async () => {
    const { home } = await keyedHome();
    expect(() =>
      loadSelfHostedBrokerConnectorConfig({
        homeDir: home,
        env: { STATION_BROKER_CONFIG_FILE: 'relative/connector.json' },
      }),
    ).toThrow('connector_config_path_not_absolute');
  });

  test('explicit broker-issued TURN mode mounts through the normal connector factory without storing TURN credentials', async () => {
    const setup = await validSetup({ turn: { source: 'broker' } });
    const factory = loadSelfHostedBrokerConnectorConfig({
      homeDir: setup.home,
      env: { STATION_BROKER_CONFIG_FILE: setup.configPath },
    });
    expect(factory).not.toBeNull();
    const request = vi.spyOn(globalThis, 'fetch');
    try {
      const runtime = factory!.selfHostedBrokerConnector.create(
        fakeApplication(),
      );
      expect(runtime).toBeInstanceOf(SelfHostedBrokerRuntime);
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });
  test.each([
    { source: 'broker', password: 'forbidden-static-mix' },
    { source: 'arbitrary-issuer' },
  ])(
    'refuses mixed or arbitrary dynamic TURN configuration %#',
    async (turn) => {
      const setup = await validSetup({ turn });
      expect(() =>
        loadSelfHostedBrokerConnectorConfig({
          homeDir: setup.home,
          env: { STATION_BROKER_CONFIG_FILE: setup.configPath },
        }),
      ).toThrow('connector_config_turn_invalid');
    },
  );
  test('valid config loads, defaults apply, factory composes without network', async () => {
    const { home, configPath } = await validSetup();
    // Producer widths agree with the closed schema (22/43).
    const produced = createBrokerCredentialBundle();
    expect(produced.connector.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(produced.connector.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const factory = loadSelfHostedBrokerConnectorConfig({
      homeDir: home,
      env: { STATION_BROKER_CONFIG_FILE: configPath },
    });
    expect(factory?.applicationOrigin).toBe('https://station-client.example');
    // Typed StationRuntimeOptions consumption: spread both entries into
    // normal StationRuntime construction. The runtime owns start/shutdown;
    // there is no fire-and-forget ready callback and no separate handle.
    expect(factory!.virtualApplication.origin).toBe(
      'https://station-client.example',
    );
    expect(typeof factory!.virtualApplication.ready).toBe('function');
    expect(typeof factory!.selfHostedBrokerConnector.create).toBe('function');
    const options = factory!.virtualApplication;
    expect(options.origin).toBe('https://station-client.example');
    expect(typeof options.ready).toBe('function');
    // Factory injection: typed options compose into a real runtime without
    // starting any network, binary, or key activity.
    const runtime = factory!.selfHostedBrokerConnector.create(
      fakeApplication(),
    );
    expect(runtime).toBeInstanceOf(SelfHostedBrokerRuntime);
    // Never started: no owned resources. Shutdown intentionally withdraws
    // even after an indeterminate registration, so it would perform I/O.
  });

  test('maxPeers and maxPeerLifetimeMs each work independently', async () => {
    const peersOnly = await validSetup({ maxPeers: 4 });
    const lifetimeOnly = await validSetup({ maxPeerLifetimeMs: 60_000 });
    expect(
      loadSelfHostedBrokerConnectorConfig({
        homeDir: peersOnly.home,
        env: { STATION_BROKER_CONFIG_FILE: peersOnly.configPath },
      }),
    ).not.toBeNull();
    expect(
      loadSelfHostedBrokerConnectorConfig({
        homeDir: lifetimeOnly.home,
        env: { STATION_BROKER_CONFIG_FILE: lifetimeOnly.configPath },
      }),
    ).not.toBeNull();
  });

  test('missing credential ref fails closed without leaking the canary path', async () => {
    const setup = await validSetup();
    const canary = join(setup.dir, 'canary-missing-credentials.json');
    const configPath = join(setup.dir, 'missing-ref.json');
    const raw = JSON.parse(readFileSync(setup.configPath, 'utf8'));
    raw.credentialsPath = canary;
    writePrivate(configPath, JSON.stringify(raw));
    let message = '';
    try {
      loadSelfHostedBrokerConnectorConfig({
        homeDir: setup.home,
        env: { STATION_BROKER_CONFIG_FILE: configPath },
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^connector_config_/);
    expect(message).not.toContain('canary-missing-credentials');
  });

  test('credential scope for another station refuses', async () => {
    const setup = await validSetup();
    const other = await keyedHome();
    expect(() =>
      loadSelfHostedBrokerConnectorConfig({
        homeDir: other.home,
        env: { STATION_BROKER_CONFIG_FILE: setup.configPath },
      }),
    ).toThrow('connector_config_scope_mismatch');
  });

  test('certificate from another key refuses', async () => {
    const setup = await validSetup();
    const stray = mintDtlsIdentity(setup.dir, 'stray');
    const configPath = join(setup.dir, 'mismatched.json');
    writePrivate(
      configPath,
      JSON.stringify({
        version: 'station-self-hosted-connector/v1',
        brokerOrigin: 'https://broker.example',
        applicationOrigin: 'https://station-client.example',
        credentialsPath: setup.credentialsPath,
        pionExecutable: setup.executable,
        certificatePath: stray.cert,
        privateKeyPath: setup.key,
        turn: {
          url: 'turns:turn.example:3478',
          username: 'user',
          password: 'pass',
        },
      }),
    );
    expect(() =>
      loadSelfHostedBrokerConnectorConfig({
        homeDir: setup.home,
        env: { STATION_BROKER_CONFIG_FILE: configPath },
      }),
    ).toThrow('connector_config_cert_mismatch');
  });

  test('world-readable config refuses without exposing secrets', async () => {
    const { home, configPath } = await validSetup();
    chmodSync(configPath, 0o644);
    let message = '';
    try {
      loadSelfHostedBrokerConnectorConfig({
        homeDir: home,
        env: { STATION_BROKER_CONFIG_FILE: configPath },
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^connector_config_/);
    expect(message).not.toContain('pass');
  });

  test('symlinked config refuses', async () => {
    const { home, configPath, dir } = await validSetup();
    const link = join(dir, 'link.json');
    symlinkSync(configPath, link);
    expect(() =>
      loadSelfHostedBrokerConnectorConfig({
        homeDir: home,
        env: { STATION_BROKER_CONFIG_FILE: link },
      }),
    ).toThrow(/^connector_config_/);
  });

  test('peer limit outside the closed range refuses', async () => {
    const { home, dir } = await validSetup({
      maxPeers: 64,
      maxPeerLifetimeMs: 300_000,
    });
    const configPath = join(dir, 'connector.json');
    expect(() =>
      loadSelfHostedBrokerConnectorConfig({
        homeDir: home,
        env: { STATION_BROKER_CONFIG_FILE: configPath },
      }),
    ).toThrow('connector_config_peer_limit_invalid');
  });

  test('opt-in nativeClient loads as an exact surface; absent stays the disabled default', async () => {
    const withoutNative = await validSetup();
    expect(
      loadSelfHostedBrokerConnectorConfig({
        homeDir: withoutNative.home,
        env: {
          STATION_BROKER_CONFIG_FILE: withoutNative.configPath,
        },
      }),
    ).not.toBeNull();
    const surface = {
      kind: 'station-native',
      appIdentifier: 'io.kontourai.station',
      channel: 'stable',
      clientInstanceId: randomUUID(),
      keyThumbprint: 'A'.repeat(43),
    };
    const withNative = await validSetup({ nativeClient: surface });
    const factory = loadSelfHostedBrokerConnectorConfig({
      homeDir: withNative.home,
      env: { STATION_BROKER_CONFIG_FILE: withNative.configPath },
    });
    expect(factory).not.toBeNull();
    expect(
      factory!.selfHostedBrokerConnector.nativeApplication?.surface,
    ).toEqual(surface);
    // The composed runtime must still be the ordinary broker runtime; the
    // native surface is validated here and re-bound against live trust by
    // the runtime composition (covered by the pion runtime native tests).
    expect(
      factory!.selfHostedBrokerConnector.create(fakeApplication()),
    ).toBeInstanceOf(SelfHostedBrokerRuntime);
    for (const invalid of [
      { ...surface, channel: 'invalid' },
      { ...surface, appIdentifier: 'bad app' },
      { ...surface, clientInstanceId: 'invalid' },
      { ...surface, keyThumbprint: 'short' },
      { ...surface, extra: true },
      { ...surface, maxPeers: 64 },
      { ...surface, kind: 'browser' },
    ]) {
      const broken = await validSetup({ nativeClient: invalid });
      expect(() =>
        loadSelfHostedBrokerConnectorConfig({
          homeDir: broken.home,
          env: { STATION_BROKER_CONFIG_FILE: broken.configPath },
        }),
      ).toThrow('connector_config_native_client_invalid');
    }
    // A non-object native client refuses as well.
    const scalar = await validSetup({ nativeClient: 'station-native' });
    expect(() =>
      loadSelfHostedBrokerConnectorConfig({
        homeDir: scalar.home,
        env: { STATION_BROKER_CONFIG_FILE: scalar.configPath },
      }),
    ).toThrow('connector_config_native_client_invalid');
  });

  test('trust owner compares full descriptor semantics, never identity', async () => {
    const { home, store, descriptor } = await keyedHome();
    const owner = createConnectorTrustOwner(home);
    expect(owner.isCurrent(descriptor)).toBe(true);
    // A fresh clone with identical semantics still passes.
    expect(owner.isCurrent(structuredClone(descriptor))).toBe(true);
    const rotated = await store.rotate(descriptor);
    expect(rotated.generation).toBe(descriptor.generation + 1);
    // The retired key fails closed even though it was once current.
    expect(owner.isCurrent(descriptor)).toBe(false);
    expect(owner.isCurrent(rotated)).toBe(true);
    expect(
      owner.isCurrent({
        ...structuredClone(rotated),
        stationId: 'other-station',
      }),
    ).toBe(false);
  });
});
