// Opt-in live room copy qualification between two hosts. Not part of any lane.
//
// Two independent Node 24 processes each start a disposable Station home with
// the production room setup manager, pairing, security middleware and SQLite
// stores. Both bind only 127.0.0.1:$STATION_ROOM_LIVE_PORT (the target) or an
// ephemeral loopback port (the source's own operator API). The operator
// supplies an authenticated tunnel so that the source's 127.0.0.1:PORT reaches
// the target's 127.0.0.1:PORT. Nothing else leaves the machine.
//
// Generate the shared key once (`openssl rand -hex 32`) and paste it at a
// hidden prompt on each host so no command line or shell history keeps it:
//
//   POSIX:      read -rs STATION_ROOM_LIVE_KEY && export STATION_ROOM_LIVE_KEY
//   PowerShell: $env:STATION_ROOM_LIVE_KEY = Read-Host -MaskInput
//
// Then set STATION_ROOM_LIVE_PORT (for example 47311, not secret) and run
// `node --import tsx scripts/room-copy-live.mts target` on one host and
// `... source` on the other. The key reaches the process only through the
// environment. It seals a test-only control endpoint (pairing, operator
// approval, a real outage, inspection) and is never logged. Either process
// may start first. Exit 0 means the whole scenario passed on both sides; any
// refusal, mismatch or expiry exits nonzero.
// STATION_ROOM_LIVE_LIFETIME_MS (default 600000) bounds each process.
import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v3';

const CONTROL_PATH = '/__station-room-live/v1/control';
const HANDSHAKE_PATH = '/.well-known/station/v1';
const MIRROR_PATH = '/api/home-authority/project-rooms/mirror';
const OUTAGE_MS = 8000;
const MESSAGES = [
  'before copy',
  'while offline · こんにちは',
  'after recovery',
] as const;

type Config = { port: number; key: Buffer; lifetimeMs: number };

function readConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env.STATION_ROOM_LIVE_PORT);
  if (!Number.isInteger(port) || port < 10000 || port > 65535)
    throw new Error('STATION_ROOM_LIVE_PORT must be an integer 10000-65535');
  const hex = env.STATION_ROOM_LIVE_KEY ?? '';
  if (!/^(?:[a-f0-9]{2}){32,64}$/i.test(hex))
    throw new Error('STATION_ROOM_LIVE_KEY must be 64-128 hex characters');
  const lifetimeMs = Number(env.STATION_ROOM_LIVE_LIFETIME_MS ?? 600_000);
  if (!Number.isInteger(lifetimeMs) || lifetimeMs < 1000 || lifetimeMs > 3.6e6)
    throw new Error('STATION_ROOM_LIVE_LIFETIME_MS must be 1000-3600000');
  return { port, key: Buffer.from(hex, 'hex'), lifetimeMs };
}

const sealed = z
  .object({ iv: z.string(), data: z.string(), tag: z.string() })
  .strict();
function sealer(secret: Buffer) {
  const key = Buffer.from(
    hkdfSync('sha256', secret, 'station-room-live', 'control/v1', 32),
  );
  return {
    seal(aad: string, value: unknown) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(aad));
      const data = Buffer.concat([
        cipher.update(JSON.stringify(value)),
        cipher.final(),
      ]);
      return {
        iv: iv.toString('base64'),
        data: data.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
      };
    },
    open(aad: string, box: unknown): unknown {
      const { iv, data, tag } = sealed.parse(box);
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(iv, 'base64'),
      );
      decipher.setAAD(Buffer.from(aad));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return JSON.parse(
        Buffer.concat([
          decipher.update(Buffer.from(data, 'base64')),
          decipher.final(),
        ]).toString('utf8'),
      );
    },
  };
}

const command = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('enroll'), manifest: z.string().max(65536) }),
  z.object({ kind: z.literal('inspect') }),
  z.object({ kind: z.literal('post'), text: z.string().min(1).max(200) }),
  z.object({
    kind: z.literal('outage'),
    ms: z.number().int().min(1000).max(60_000),
  }),
  z.object({ kind: z.literal('reopen') }),
  z.object({ kind: z.literal('finish') }),
  z.object({ kind: z.literal('abort') }),
]);
const envelope = z
  .object({ seq: z.number().int().positive(), nonce: z.string().uuid() })
  .passthrough();
type Command = z.infer<typeof command>;
const handshake = z.object({ environmentId: z.string().min(1) }).passthrough();
// Only the fields the scenario reads; anything else is ignored.
const operatorView = z.object({
  data: z.object({
    phase: z.string(),
    ticket: z.string().optional(),
    moveTicket: z.string().uuid().optional(),
  }),
});
const controlReply = z
  .object({
    error: z.string().optional(),
    code: z.unknown(),
    phase: z.string().optional(),
    messages: z.array(z.string()).nullable().optional(),
  })
  .passthrough();
const enrollment = z.object({
  environmentId: z.string().min(1),
  credential: z.string().min(1),
  platform: z.string(),
  node: z.string(),
});

// Never let a Station module resolve the operator's own home or a hosted mode.
function isolate(root: string) {
  for (const name of [
    'STATION_HOSTED_TENANT_REGISTRY_FILE',
    'STATION_PROJECT_ROOM_MIRROR',
    'STATION_ROOM_LIVE_KEY',
  ])
    delete process.env[name];
  process.env.STATION_ROOT = join(root, 'client');
  process.env.STATION_HOME = join(root, 'client', 'instances', 'live');
  mkdirSync(process.env.STATION_HOME, { recursive: true, mode: 0o700 });
}

async function loadStation() {
  const [
    { getRequestListener },
    { Hono },
    { humanPrincipal },
    { FileStorageAdapter },
    { readBoundedRequestBody },
    { PeerCredentialStore },
    { ProjectManifestStore },
    { ProjectService },
    { ProjectRoomService },
    { createProjectRoomRuntime },
    { EnvironmentSecurityService },
    { createLogger },
    { configureRuntimeHttp },
    { createProjectRoomAccess },
    { createRoomStandbyRoutes, createRoomStandbySetup },
  ] = await Promise.all([
    import('@hono/node-server'),
    import('hono'),
    import('@kontourai/station-contracts/principal'),
    import('../src-server/domain/file-storage-adapter.js'),
    import('../src-server/security/bounded-request-body.js'),
    import('../src-server/services/peers/peer-credential-store.js'),
    import('../src-server/services/projects/project-manifest-store.js'),
    import('../src-server/services/projects/project-service.js'),
    import('../src-server/services/projects/project-room-service.js'),
    import('../src-server/services/projects/project-room-store.js'),
    import('../src-server/services/ssh/environment-security-service.js'),
    import('../src-server/utils/logger.js'),
    import('../src-server/runtime/bootstrap/runtime-http.js'),
    import('../src-server/runtime/routes/project-room-access.js'),
    import('../src-server/runtime/routes/project-room-setup.js'),
  ]);
  type Security = InstanceType<typeof EnvironmentSecurityService>;

  // The same authenticated middleware the room setup route tests compose.
  function authenticatedApp(security: Security) {
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger: createLogger({ name: 'room-copy-live', level: 'error' }),
      eventBus: { emit() {} } as never,
      security: {
        verifyCredential: (candidate, request) =>
          request !== undefined &&
          security.authorizeCredential(candidate, request),
        recognizeCredential: (candidate) =>
          security.verifyCredential(candidate),
        resolveGrantedScope: (candidate) =>
          security.resolveGrantedScope(candidate),
        resolveCredentialAuthority: (candidate) =>
          security.verifyOperatorCredential(candidate)
            ? 'operator-credential'
            : 'device-credential',
        resolveCredentialLocality: (credential) =>
          security.credentialLocality(credential),
        resolveCredentialMintKind: (credential) =>
          security.credentialMintKind(credential),
        resolveCredentialDeviceId: (candidate) =>
          security.identifyDevice(candidate)?.id,
        allowedOrigins: [],
      },
    });
    app.get(HANDSHAKE_PATH, async (c) =>
      c.json(await security.getPublicHandshake()),
    );
    return app;
  }

  async function station(root: string, slug: 'source' | 'target') {
    const home = join(root, slug);
    mkdirSync(home, { mode: 0o700 });
    const storage = new FileStorageAdapter(home);
    const manifests = new ProjectManifestStore(home, storage);
    const project = await new ProjectService(storage, manifests).createProject({
      name: slug,
      slug,
    });
    const security = new EnvironmentSecurityService({ homeDir: home });
    const record = await security.initialize();
    const peers = new PeerCredentialStore(home);
    const scope = () => ({
      stationId: security.devicePairing.environmentId(),
      localProjectSlug: project.slug,
      localProjectId: project.id,
      portableProjectId: manifests.readRecord(project.slug)!.id,
    });
    const owner = humanPrincipal('room-copy-live', 'owner', 'Ada');
    function open() {
      const runtime = createProjectRoomRuntime(home);
      const manager = createRoomStandbySetup({
        home,
        rooms: runtime.store,
        storage,
        manifests,
        peers,
        security,
        preview: { select: (arms) => arms.enabled() },
        generation: () => 0,
      });
      const access = createProjectRoomAccess({
        storage,
        manifests,
        stationId: security.devicePairing.environmentId(),
        member: async () => undefined,
        current: () => true,
        allows: () => true,
        // This script copies the owner's own room: the owner runs its agents.
        runsAgents: () => true,
        authority: () => ({
          current: async () => ({ principal: owner, verifiedEmails: [] }),
          operator: async () => {},
        }),
        mirrorWrite: (scope, current, operation) =>
          manager.write(scope, current, operation),
      });
      const service = new ProjectRoomService(runtime.store, access);
      return { runtime, manager, service };
    }
    let live = open();
    const app = authenticatedApp(security);
    const routes = () => createRoomStandbyRoutes(live.manager);
    app.all('/api/home-authority/project-rooms/*', (c) =>
      routes().fetch(c.req.raw),
    );
    let origin = '';
    const close = () => {
      live.service.close();
      live.manager.close();
      live.runtime.close();
    };
    return {
      home,
      project,
      security,
      peers,
      manifests,
      app,
      setOrigin(value: string) {
        origin = value;
      },
      reopen() {
        close();
        live = open();
      },
      close,
      tick: () => live.manager.tick(),
      ensureRoom: () =>
        live.manager.write(
          scope(),
          () => {},
          () => live.runtime.store.ensureRoom(scope(), () => {}),
        ),
      async post(text: string) {
        const request = new Request(
          `http://station.local/api/projects/${project.slug}/room`,
        );
        const { data } = await live.service.discover(request, project.slug);
        await live.service.append(
          request,
          project.slug,
          {
            expectedProjectId: project.id,
            expectedActorId: owner.id,
            expectedRoomId: data.roomId,
          },
          { intentId: randomUUID(), text },
        );
      },
      messages: () =>
        live.runtime.store.lookupRoom(scope())
          ? live.runtime.store.history(scope()).messages.map((m) => m.text)
          : null,
      // The real operator API over this host's own loopback listener.
      async operator(action?: unknown) {
        const response = await fetch(
          `${origin}/api/home-authority/project-rooms/setup/${project.slug}/${project.id}`,
          {
            method: action ? 'POST' : 'GET',
            headers: {
              Authorization: `Bearer ${record.credential}`,
              'Content-Type': 'application/json',
            },
            body: action ? JSON.stringify(action) : undefined,
            signal: AbortSignal.timeout(60_000),
          },
        );
        if (response.status !== 200) {
          await response.body?.cancel();
          return { status: response.status, data: undefined };
        }
        const { data } = operatorView.parse(await response.json());
        return { status: 200, data };
      },
    };
  }

  function pair(security: Security, endpoint: string, name: string) {
    const offer = security.devicePairing.createOffer({
      endpoint,
      scope: 'home:transfer',
    });
    const request = security.devicePairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
    });
    security.devicePairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    return security.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
  }

  return {
    Hono,
    getRequestListener,
    readBoundedRequestBody,
    station,
    pair,
  };
}

async function bind(server: Server, port: number) {
  server.listen(port, '127.0.0.1');
  await Promise.race([
    once(server, 'listening'),
    once(server, 'error').then(([error]) => {
      throw error;
    }),
  ]);
  const address = server.address();
  assert(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

function describe(error: unknown) {
  const value = error as { code?: unknown; message?: unknown };
  return `${typeof value?.code === 'string' ? `${value.code}: ` : ''}${String(value?.message ?? error)}`;
}

function log(line: string) {
  process.stdout.write(`${line}\n`);
}

async function runTarget(config: Config, root: string) {
  const station = await loadStation();
  const host = await station.station(root, 'target');
  const box = sealer(config.key);
  let lastSeq = 0;
  let enrolled = false;
  let server: Server;
  let outage = false;
  const timers: NodeJS.Timeout[] = [];
  let settle!: (code: number) => void;
  const done = new Promise<number>((resolve) => {
    settle = resolve;
  });
  async function execute(input: Command): Promise<Record<string, unknown>> {
    switch (input.kind) {
      case 'enroll': {
        assert(!enrolled, 'already enrolled');
        enrolled = true;
        // Share the source's portable Project identity, as an export would.
        z.object({ id: z.string().min(1) })
          .passthrough()
          .parse(JSON.parse(input.manifest));
        writeFileSync(
          join(host.home, 'projects', host.project.slug, 'manifest.json'),
          input.manifest,
          { mode: 0o600 },
        );
        const grant = station.pair(host.security, origin, 'Live source');
        const allowed = await host.operator({
          kind: 'allow',
          deviceId: grant.device.id,
        });
        assert.equal(allowed.status, 200, 'target operator approval refused');
        assert.equal(allowed.data?.phase, 'allowing');
        return {
          environmentId: host.security.devicePairing.environmentId(),
          credential: grant.credential,
          platform: process.platform,
          node: process.version,
        };
      }
      case 'inspect': {
        const view = await host.operator();
        return { phase: view.data?.phase, messages: host.messages() };
      }
      case 'post':
        // Opening the room is the write a read-only standby must refuse.
        await host.ensureRoom();
        await host.post(input.text);
        return { messages: host.messages() };
      case 'outage': {
        // A real outage: stop accepting and drop every open connection.
        assert(!outage, 'outage already used');
        outage = true;
        const relisten = () =>
          bind(server, config.port).then(
            () => log('target listening again'),
            (error) => {
              log(`FAIL target relisten: ${describe(error)}`);
              settle(1);
            },
          );
        timers.push(
          setTimeout(() => {
            server.close();
            server.closeAllConnections();
            timers.push(setTimeout(relisten, input.ms));
          }, 250),
        );
        return {};
      }
      case 'reopen':
        host.reopen();
        return {};
      case 'finish':
      case 'abort':
        timers.push(
          setTimeout(() => settle(input.kind === 'finish' ? 0 : 1), 100),
        );
        return {};
    }
  }
  const outer = new station.Hono();
  outer.post(CONTROL_PATH, async (c) => {
    let request: z.infer<typeof envelope> & Command;
    try {
      const read = await station.readBoundedRequestBody(c.req.raw, 131072);
      if (read.status !== 'ok') return c.body(null, 413);
      const plain = box.open('request', JSON.parse(read.body));
      request = { ...envelope.parse(plain), ...command.parse(plain) };
    } catch {
      return c.body(null, 403);
    }
    if (request.seq <= lastSeq) return c.body(null, 409);
    lastSeq = request.seq;
    let reply: Record<string, unknown>;
    try {
      reply = await execute(request);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      reply = { error: describe(error), code };
    }
    log(`target ${request.kind}${reply.error ? ' (refused)' : ''}`);
    return c.json(box.seal(`response:${request.nonce}`, reply));
  });
  outer.all('*', (c) => host.app.fetch(c.req.raw, c.env));
  server = createServer(station.getRequestListener(outer.fetch));
  const origin = await bind(server, config.port);
  host.setOrigin(origin);
  log(`target listening on ${origin}`);
  const expiry = setTimeout(() => {
    log('FAIL target lifetime expired before the source finished');
    settle(1);
  }, config.lifetimeMs);
  const code = await done;
  for (const timer of [expiry, ...timers]) clearTimeout(timer);
  server.close();
  server.closeAllConnections();
  host.close();
  if (code === 0) log('PASS target');
  return code;
}

async function runSource(config: Config, root: string) {
  const station = await loadStation();
  const host = await station.station(root, 'source');
  const target = `http://127.0.0.1:${config.port}`;
  const box = sealer(config.key);
  let seq = 0;
  const server = createServer(station.getRequestListener(host.app.fetch));
  host.setOrigin(await bind(server, 0));

  async function control(input: Command) {
    const nonce = randomUUID();
    const response = await fetch(target + CONTROL_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        box.seal('request', { ...input, seq: ++seq, nonce }),
      ),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`target refused ${input.kind}: HTTP ${response.status}`);
    }
    return controlReply.parse(
      box.open(`response:${nonce}`, await response.json()),
    );
  }
  async function ask(input: Command) {
    const reply = await control(input);
    if (reply.error) throw new Error(`target ${input.kind}: ${reply.error}`);
    return reply;
  }
  // Undefined only when nothing answered at the network level. Any HTTP
  // answer other than a valid handshake fails the run instead of counting
  // as an outage or a recovery.
  async function reachable() {
    let status: number, text: string;
    try {
      const response = await fetch(target + HANDSHAKE_PATH, {
        signal: AbortSignal.timeout(3000),
      });
      status = response.status;
      text = await response.text();
    } catch {
      return undefined;
    }
    if (status !== 200) throw new Error(`target handshake: HTTP ${status}`);
    return handshake.parse(JSON.parse(text)).environmentId;
  }
  async function until<T>(
    label: string,
    probe: () => Promise<T | undefined>,
    ms = 60_000,
  ): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await probe();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  async function phase(expected: 'ready' | 'interrupted') {
    return until(`source phase ${expected}`, async () => {
      // A tick returns at once while the production timer holds the run
      // slot, so the reported phase decides. Only an outage may fail one.
      const failure = await host.tick().then(
        () => undefined,
        (error: unknown) => ({ error }),
      );
      if (failure && expected !== 'interrupted') throw failure.error;
      const view = await host.operator();
      assert.equal(view.status, 200, 'source room status refused');
      return view.data?.phase === expected ? view.data : undefined;
    });
  }
  async function refused(post: Promise<unknown>, label: string) {
    const error = await post.then(
      () => assert.fail(`${label} accepted a write`),
      (reason: { code?: string }) => reason,
    );
    assert.equal(error?.code, 'writer_unavailable', label);
  }
  const step = (name: string) => log(`ok ${name}`);

  try {
    const first = await until('target reachable', reachable, config.lifetimeMs);
    const manifest = host.manifests.readRecord(host.project.slug);
    const enrolled = enrollment.parse(
      await ask({ kind: 'enroll', manifest: JSON.stringify(manifest) }),
    );
    assert.equal(enrolled.environmentId, first, 'target identity changed');
    await host.peers.upsert({
      environmentId: enrolled.environmentId,
      apiBase: target,
      credential: enrolled.credential,
      scope: 'home:transfer',
      label: 'Live target',
    });
    step(`paired with ${enrolled.platform} ${enrolled.node}`);

    await host.ensureRoom();
    await host.post(MESSAGES[0]);
    const review = await host.operator({
      kind: 'check',
      peerId: enrolled.environmentId,
    });
    assert.equal(review.data?.phase, 'review', 'destination check refused');
    const started = await host.operator({
      kind: 'start',
      ticket: review.data?.ticket,
    });
    assert.equal(started.status, 200, 'standby installation refused');
    const ready = await phase('ready');
    const standby = await ask({ kind: 'inspect' });
    assert.deepEqual(standby, { phase: 'ready', messages: null });
    const early = await control({ kind: 'post', text: 'too early' });
    assert.equal(early.code, 'writer_unavailable', 'standby accepted a write');
    step('copied to a read-only standby');

    // The refused move must carry the ready copy's valid ticket, so its 409
    // can only come from the destination failing at the network level.
    assert(ready.moveTicket, 'no move offered for a ready copy');
    await ask({ kind: 'outage', ms: OUTAGE_MS });
    await until('target unreachable', async () =>
      (await reachable()) ? undefined : true,
    );
    const stale = await host.operator({
      kind: 'move',
      ticket: ready.moveTicket,
    });
    assert.equal(stale.status, 409, 'moved while the target was unreachable');
    await host.post(MESSAGES[1]);
    await phase('interrupted');
    step('kept writing while the target was unreachable');
    await until('target reachable again', reachable, OUTAGE_MS + 30_000);
    await phase('ready');
    step('recovered after the outage');

    await host.post(MESSAGES[2]);
    for (let attempt = 1; ; attempt++) {
      const ticket = (await host.operator()).data?.moveTicket;
      assert(ticket, 'no move offered for a current copy');
      const moved = await host.operator({ kind: 'move', ticket });
      if (moved.status === 200) {
        assert.equal(moved.data?.phase, 'moved');
        break;
      }
      // Only the production copy timer briefly holding the run slot is
      // retried; any other refusal or a repeated conflict fails the run.
      assert(
        moved.status === 409 && attempt < 3,
        `move refused: HTTP ${moved.status}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await refused(host.post('stale source'), 'fenced source');
    step('moved and fenced the source');

    const forged = { 'X-Station-Mirror': randomBytes(32).toString('hex') };
    for (const [expected, headers] of [
      [401, forged],
      [409, { ...forged, Authorization: `Bearer ${enrolled.credential}` }],
    ] as const) {
      const response = await fetch(target + MIRROR_PATH, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ forged: true }),
        signal: AbortSignal.timeout(30_000),
      });
      await response.body?.cancel();
      assert.equal(response.status, expected, 'unsigned data outcome');
    }
    const active = await ask({ kind: 'inspect' });
    assert.deepEqual(active, { phase: 'active', messages: [...MESSAGES] });
    await ask({ kind: 'post', text: 'on destination' });
    step('target refused unsigned data and accepts writes in order');

    host.reopen();
    assert.equal((await host.operator()).data?.phase, 'moved');
    await refused(host.post('stale after reopen'), 'reopened source');
    await ask({ kind: 'reopen' });
    const reopened = await ask({ kind: 'post', text: 'after reopen' });
    assert.deepEqual(reopened.messages, [
      ...MESSAGES,
      'on destination',
      'after reopen',
    ]);
    assert.equal((await ask({ kind: 'inspect' })).phase, 'active');
    step('reopened both homes with the move intact');

    await ask({ kind: 'finish' });
    log(
      `PASS room-copy-live ${process.platform} ${process.version} -> ${enrolled.platform} ${enrolled.node}`,
    );
    return 0;
  } catch (error) {
    // Let the target exit nonzero now instead of at its lifetime.
    await control({ kind: 'abort' }).catch(() => {});
    throw error;
  } finally {
    server.close();
    server.closeAllConnections();
    host.close();
  }
}

const role = process.argv[2];
try {
  if (role !== 'target' && role !== 'source')
    throw new Error('Usage: room-copy-live.mts target|source');
  const config = readConfig(process.env);
  // A wedged tunnel or socket must still end in a nonzero exit.
  setTimeout(() => {
    log(`FAIL ${role} exceeded its lifetime`);
    process.exit(1);
  }, config.lifetimeMs + 30_000).unref();
  const root = mkdtempSync(join(tmpdir(), `station-room-live-${role}-`));
  isolate(root);
  let code: number;
  try {
    code = await (role === 'target' ? runTarget : runSource)(config, root);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  process.exit(code);
} catch (error) {
  log(`FAIL ${role}: ${describe(error)}`);
  process.exit(1);
}
