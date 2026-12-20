// Pass only synthetic request bodies and their proofs between native runners.
// A local peer acknowledges the producer. The independent receiver must issue
// identical acknowledgements and recover its own database from the same bytes.
import assert from 'node:assert/strict';
import { hash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PAIRING_SCOPE_HOME_TRANSFER,
  PUBLIC_STATION_HANDSHAKE_PATH,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { z } from 'zod/v3';
import {
  createCopyTransport,
  MIRROR_ENDPOINT,
} from '../src-server/runtime/routes/project-room-mirror-transport.js';
import { roomTransfer } from '../src-server/services/projects/project-room-continuity.js';
import { createRoomCopy } from '../src-server/services/projects/project-room-copy.js';
import { createMirrorJournal } from '../src-server/services/projects/project-room-mirror-journal.js';
import {
  createProjectRoomRuntime,
  type ProjectRoomReplicaTransfer,
} from '../src-server/services/projects/project-room-store.js';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const platform = z.enum(['win32', 'darwin', 'linux']);
const request = z
  .object({
    body: z.string().max(16384),
    proof: z.string().regex(/^[a-f0-9]{64}$/),
    acknowledgement: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const trace = z
  .object({
    revision: z.string().regex(/^[a-f0-9]{40}$/),
    source: platform,
    transfer: roomTransfer,
    frames: z.tuple([request, request, request, request]),
  })
  .strict();
type Frame = z.infer<typeof request>;
const current = () => {};
const origin = 'https://target.example.test';
const messages = ['before outage', 'while offline · こんにちは'];

function transport(
  transfer: ProjectRoomReplicaTransfer,
  fetcher: typeof fetch,
) {
  const deployment = {
    transfer,
    slug: 'example',
    manualMove: true as const,
    deviceId: 'test-device',
    targetOrigin: origin,
    secret: hash('sha256', transfer.operationId),
  };
  const credential = randomUUID();
  return createCopyTransport(
    deployment,
    {
      get: () => ({
        environmentId: transfer.targetStationId,
        apiBase: origin,
        scope: PAIRING_SCOPE_HOME_TRANSFER,
        label: null,
        createdAt: 1,
        updatedAt: 1,
        credential,
      }),
    },
    fetcher,
  );
}

function station(
  home: string,
  transfer: ProjectRoomReplicaTransfer,
  source: boolean,
  fetcher: typeof fetch,
) {
  const scope = {
    stationId: source ? transfer.sourceStationId : transfer.targetStationId,
    localProjectId: source
      ? transfer.sourceLocalProjectId
      : transfer.targetLocalProjectId,
    localProjectSlug: 'example',
    portableProjectId: transfer.portableProjectId,
  };
  const wire = transport(transfer, fetcher);
  function open() {
    const runtime = createProjectRoomRuntime(home);
    const journal = createMirrorJournal(
      home,
      scope.localProjectId,
      wire.binding,
    );
    const copy = createRoomCopy({
      rooms: runtime.store,
      journal,
      transfer,
      now: Date.now,
      send: source ? wire.send : undefined,
    });
    return {
      copy,
      rooms: runtime.store,
      journal,
      close() {
        journal.close();
        runtime.close();
      },
    };
  }
  let db = open();
  return {
    restart() {
      db.close();
      db = open();
    },
    [Symbol.dispose]() {
      db.close();
    },
    initialize: () => db.rooms.ensureRoom(scope, current),
    post: (text: string) =>
      db.rooms.append(
        scope,
        { kind: 'person', id: 'author', displayName: 'Ada' },
        { intentId: randomUUID(), text },
        current,
      ),
    history: () => db.rooms.history(scope).messages.map((m) => m.text),
    tick: () => db.copy.tick(scope, current),
    move: () => db.copy.move(scope, current),
    phase: () => db.journal.read()?.phase,
    async accept({ body, proof }: Pick<Frame, 'body' | 'proof'>) {
      const { command, acknowledgement } = await wire.decode(
        new Request(origin + MIRROR_ENDPOINT, {
          method: 'POST',
          headers: { 'X-Station-Mirror': proof },
          body,
        }),
      );
      await db.copy.receive(scope, command, current);
      return acknowledgement;
    },
  };
}

const noOutbound = async (): Promise<never> => {
  throw new Error('receiver sent a request');
};

async function produce(revision: string) {
  using root = mkdtempDisposableSync(join(tmpdir(), 'station-copy-'));
  const transfer = {
    operationId: randomUUID(),
    sourceStationId: randomUUID(),
    targetStationId: randomUUID(),
    sourceLocalProjectId: 'here',
    targetLocalProjectId: 'there',
    portableProjectId: 'example',
  };
  const frames: Frame[] = [];
  let offline = false;
  using target = station(
    join(root.path, 'target'),
    transfer,
    false,
    noOutbound,
  );
  using source = station(
    join(root.path, 'source'),
    transfer,
    true,
    async (url, init) => {
      if (offline) throw new Error('peer offline');
      if (url === origin + PUBLIC_STATION_HANDSHAKE_PATH)
        return Response.json({
          schemaVersion: 1,
          environmentId: transfer.targetStationId,
          authentication: { scheme: 'bearer', protocolVersion: 1 },
          transports: { http: 1, sse: 1, websocket: 1 },
          compatibility: {
            serverVersion: 'test',
            protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
            minClientProtocol: 1,
          },
        });
      assert.equal(url, origin + MIRROR_ENDPOINT);
      const proof = new Headers(init?.headers).get('X-Station-Mirror');
      const body = init?.body;
      assert(proof && typeof body === 'string');
      const acknowledgement = await target.accept({ body, proof });
      frames.push({ body, proof, acknowledgement });
      if (frames.length === 3) throw new Error('lost activation reply');
      return new Response(null, {
        status: 204,
        headers: { 'X-Station-Mirror': acknowledgement },
      });
    },
  );
  source.initialize();
  source.post(messages[0]);
  await source.tick();
  offline = true;
  await assert.rejects(source.move(), /peer offline/);
  source.post(messages[1]);
  offline = false;
  await assert.rejects(source.move(), /lost activation reply/);
  assert.equal(target.phase(), 'active');
  assert.equal(source.phase(), 'moving');
  source.restart();
  assert.throws(() => source.post('sealed'), { code: 'writer_unavailable' });
  await source.tick();
  assert.equal(source.phase(), 'moved');
  return trace.parse({ revision, source: process.platform, transfer, frames });
}

async function receive(packet: z.infer<typeof trace>) {
  using root = mkdtempDisposableSync(join(tmpdir(), 'station-copy-'));
  using target = station(root.path, packet.transfer, false, noOutbound);
  const [first, latest, activation, retry] = packet.frames;
  async function deliver(frame: Frame) {
    assert.equal(await target.accept(frame), frame.acknowledgement);
  }
  await deliver(first);
  await deliver(latest);
  target.restart();
  assert.equal(target.phase(), 'ready');
  await assert.rejects(target.accept(first), { code: 'writer_unavailable' });
  assert.throws(() => target.initialize(), { code: 'writer_unavailable' });
  await deliver(activation);
  assert.deepEqual(target.history(), messages);
  target.post('on destination');
  target.restart();
  await deliver(retry);
  assert.equal(target.phase(), 'active');
  assert.deepEqual(target.history(), [...messages, 'on destination']);
}

export async function qualifyRoomCopy(args: string[], revision: string) {
  const [mode, directory, ...sources] = args;
  assert(
    directory &&
      (mode === 'produce'
        ? !sources.length
        : mode === 'receive' && sources.length),
    'Usage: produce DIRECTORY | receive DIRECTORY SOURCE_PLATFORM...',
  );
  if (mode === 'produce') {
    const packet = await produce(revision);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, `${packet.source}.json`),
      JSON.stringify(packet),
      { flag: 'wx' },
    );
    return;
  }
  for (const name of sources) {
    const path = join(directory, `${platform.parse(name)}.json`);
    const packet = trace.parse(JSON.parse(readFileSync(path, 'utf8')));
    assert.equal(packet.revision, revision, 'Source revision mismatch');
    assert.equal(packet.source, name, 'Source OS mismatch');
    await receive(packet);
    process.stdout.write(
      `Verified ${name} → ${process.platform} at ${revision}\n`,
    );
  }
}

if (invokedDirectly(import.meta.url)) {
  const head = execFileSyncBounded('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    cwd: import.meta.dirname,
  }).trim();
  if (process.env.GITHUB_SHA) assert.equal(head, process.env.GITHUB_SHA);
  await qualifyRoomCopy(process.argv.slice(2), head);
}
