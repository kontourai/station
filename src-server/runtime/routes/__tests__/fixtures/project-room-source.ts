import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { FileStorageAdapter } from '../../../../domain/file-storage-adapter.js';
import { PeerCredentialStore } from '../../../../services/peers/peer-credential-store.js';
import { ProjectManifestStore } from '../../../../services/projects/project-manifest-store.js';
import { EnvironmentSecurityService } from '../../../../services/ssh/environment-security-service.js';
import { startRoomHost } from './project-room-host.js';

// This file runs in an owned Node child. Only paths, a phase and the test
// intent are supplied at launch. All identity, pairing, Project and room state must survive on disk.
const [, , home, path, intentId, phase, arbiter] = process.argv;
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
    process.send!({ event: 'published', pid: process.pid });
    await once(process, 'message', { signal: AbortSignal.timeout(20_000) });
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
  const proceed = once(process, 'message', {
    signal: AbortSignal.timeout(20_000),
  });
  process.send!({
    event: 'recovered',
    pid: process.pid,
    seq: [first.data.seq, second.data.seq],
    history: await source.history(),
  });
  await proceed;
  lastGrant = undefined;
  await assert.rejects(
    source.append({ intentId: randomUUID(), text: 'stale' }),
    { code: 'writer_unavailable' },
  );
  process.send!({
    event: 'fenced',
    status: lastGrant,
    history: await source.history(),
  });
} finally {
  source.close();
  process.disconnect?.();
}
