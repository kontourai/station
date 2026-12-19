import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FileStorageAdapter } from '../../../../domain/file-storage-adapter.js';
import { PeerCredentialStore } from '../../../../services/peers/peer-credential-store.js';
import { ProjectManifestStore } from '../../../../services/projects/project-manifest-store.js';
import { EnvironmentSecurityService } from '../../../../services/ssh/environment-security-service.js';
import { startRoomHost } from './project-room-host.js';

// The callback is a test barrier. All identity, pairing, Project and room state must survive on disk.
const [, , home, path, intentId, phase, arbiter, callback] = process.argv;
async function report(event: string, evidence = {}) {
  const reply = await fetch(callback, {
    method: 'POST',
    body: JSON.stringify({ event, pid: process.pid, ...evidence }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(reply.status, 204);
}
const storage = new FileStorageAdapter(home);
const security = new EnvironmentSecurityService({ homeDir: home });
await security.initialize();
const project = storage.getProject('source');
let lastGrant: number | undefined;
const fetcher: typeof fetch = async (url, init) => {
  if (String(url).endsWith('/.well-known/station/v1')) {
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    return fetch(url, init);
  }
  const { command } = JSON.parse(String(init?.body));
  const response = await fetch(url, init);
  if (command.kind === 'grant') lastGrant = response.status;
  if (
    command.kind === (arbiter === 'witness' ? 'settle' : 'publish') &&
    phase === 'first'
  ) {
    assert.equal(response.status, 204);
    // The arbiter committed settlement. Hold the response outside the
    // transport until the parent kills this process, before local settlement.
    await report('published');
    assert.fail(
      'The original source must stop without seeing the acknowledgement',
    );
  }
  return response;
};
const source = startRoomHost(
  {
    home,
    path,
    project,
    security,
    storage,
    id: security.devicePairing.environmentId(),
    manifests: new ProjectManifestStore(home, storage),
    peers: new PeerCredentialStore(home),
  },
  fetcher,
  Date.now,
  () => true,
);
try {
  if (phase === 'first') await source.open();
  await source.mirror.tick();
  const first = await source.append({ intentId, text: 'first' });
  assert.equal(phase, 'recovery');
  const second = await source.append({
    intentId: randomUUID(),
    text: 'second',
  });
  if (arbiter === 'witness') await source.mirror.tick();
  await report('recovered', {
    seq: [first.data.seq, second.data.seq],
    history: await source.history(),
  });
  lastGrant = undefined;
  await assert.rejects(
    source.append({ intentId: randomUUID(), text: 'stale' }),
    { code: 'writer_unavailable' },
  );
  await report('fenced', {
    status: lastGrant,
    history: await source.history(),
  });
} finally {
  source.close();
}
