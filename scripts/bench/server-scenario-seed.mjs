import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parentPort } from 'node:worker_threads';
import { crc32, deflateSync } from 'node:zlib';
import { getOrchestrationDatabasePath } from '@scenario/database-path';
import { EventStore } from '@scenario/event-store';
import { resolvePrincipal } from '@scenario/principal';

const options = JSON.parse(process.argv[2]);
const store = new EventStore(getOrchestrationDatabasePath(options.home));
// The coordinator has exchanged this disposable home's local-grant secret.
const principal = resolvePrincipal(null, 'personal', {
  locality: 'home-possession',
});
const createdAt = '2026-01-01T00:00:00.000Z';
const threadId = 'perf-history';
const base = { provider: 'claude', createdAt, principal };
function png(index) {
  const chunk = (name, data) => {
    const payload = Buffer.concat([Buffer.from(name), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(payload));
    return Buffer.concat([size, payload, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(128, 0);
  header.writeUInt32BE(128, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc(128 * (1 + 128 * 4));
  let state = index + 1;
  for (let y = 0; y < 128; y += 1) {
    for (let x = 1; x <= 128 * 4; x += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      pixels[y * 513 + x] = state >>> 24;
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function* historyEvents(threadId, prefix, turns, images) {
  // A deterministic engine event tape, using the same canonical ingress and
  // attachment projection as live writers. No adapter or model is invoked.
  for (let i = 0; i < turns; i += 1) {
    const turnId = `${prefix}-turn-${i}`;
    const event = {
      ...base,
      createdAt: new Date(Date.parse(createdAt) + (i + 1) * 1000).toISOString(),
      threadId,
      turnId,
    };
    const image = i >= turns - images;
    const bytes = image ? png(i) : undefined;
    yield {
      ...event,
      eventId: `${turnId}-start`,
      method: 'turn.started',
      prompt: `Inspect fixture ${i}`,
      metadata: { userId: principal.id },
      ...(image
        ? {
            attachments: [
              {
                kind: 'image',
                name: `fixture-${i}.png`,
                mimeType: 'image/png',
                size: bytes.length,
                dataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
              },
            ],
          }
        : {}),
    };
    for (let j = 0; j < 2; j += 1)
      yield {
        ...event,
        eventId: `${turnId}-text-${j}`,
        method: 'content.text-delta',
        itemId: `${turnId}-answer`,
        delta: `Deterministic answer ${i}/${j}. `,
      };
    yield {
      ...event,
      eventId: `${turnId}-end`,
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: `Deterministic answer ${i}.`,
    };
  }
}
// coCommit runs before its enclosing event is inserted. Reserve the final
// event for that call so the nested writes retain the original tape order.
// Blob writes must happen outside a transaction, even in the primary history.
function seedHistory(id, prefix, turns, images) {
  const batch = [];
  function flush() {
    const last = batch.pop();
    if (!last) return;
    store.appendEvent(last, [], () => {
      for (const prior of batch) store.appendEvent(prior);
    });
    batch.length = 0;
  }
  for (const event of historyEvents(id, prefix, turns, images)) {
    if (event.attachments?.length) {
      flush();
      store.appendEvent(event);
      continue;
    }
    batch.push(event);
    if (batch.length === 200) flush();
  }
  flush();
}

// The isolated writer appends through a second EventStore connection. Each
// acknowledgment follows commit, so the next read round sees a newer history.
async function stream(port, rounds) {
  const turnId = 'perf-stream';
  const event = {
    ...base,
    threadId,
    turnId,
    createdAt: new Date().toISOString(),
  };
  store.appendEvent({
    ...event,
    eventId: `${turnId}-start`,
    method: 'turn.started',
    prompt: 'Stream a deterministic answer',
    metadata: { userId: principal.id },
  });
  port.postMessage('ready');
  for (let i = 0; i < rounds; i++) {
    const [round] = await once(port, 'message');
    assert.equal(round, i);
    store.appendEvent({
      ...event,
      eventId: `${turnId}-${i}`,
      method: 'content.text-delta',
      itemId: `${turnId}-answer`,
      delta: `Part ${i}. `,
    });
    if (i === rounds - 1)
      store.appendEvent({
        ...event,
        eventId: `${turnId}-end`,
        method: 'turn.completed',
        finishReason: 'stop',
      });
    port.postMessage(i);
  }
}

function seed() {
  for (let i = 0; i < options.sessions; i += 1) {
    const id = i === 0 ? threadId : `perf-session-${i}`;
    store.upsertSession({
      ...base,
      updatedAt: createdAt,
      threadId: id,
      status: 'ready',
    });
    store.appendEvent({
      ...base,
      threadId: id,
      eventId: `${id}-start`,
      method: 'session.started',
      sessionId: id,
      metadata: { userId: principal.id, agentSlug: 'perf-deterministic' },
    });
  }
  seedHistory(threadId, 'perf', options.turns, options.images);
  const { histories, turns } = options.busy ?? { histories: 0, turns: 0 };
  for (let i = 1; i <= histories; i += 1) {
    const id = `perf-session-${i}`;
    seedHistory(id, id, turns, 0);
  }
  const events = store.listEventPage(threadId, {
    afterSequence: 0,
    limit: 1 + options.turns * 4,
  }).events;
  assert.equal(
    events.length,
    1 + options.turns * 4,
    'seeded history event count',
  );
  const attachments = events.flatMap((row) => row.payload.attachments ?? []);
  assert.equal(attachments.length, options.images, 'seeded image count');
  assert(
    attachments.every((image) => image.blobRef && !image.dataUrl),
    'real writer must externalize image bytes',
  );
  const ids = store
    .readSessions()
    .map((s) => s.threadId)
    .filter((id) => id.startsWith('perf-'));
  const counts = store.countEventsByThreads(ids);
  for (let i = 1; i <= histories; i += 1) {
    assert.equal(
      counts.get(`perf-session-${i}`),
      1 + turns * 4,
      `history ${i} event count`,
    );
  }
  const totalEvents = [...counts.values()].reduce(
    (sum, count) => sum + count,
    0,
  );
  assert.equal(
    totalEvents,
    options.sessions + 4 * (options.turns + histories * turns),
    'total seeded events',
  );
  console.log(
    JSON.stringify({
      sessions: ids.length,
      events: events.length,
      totalEvents,
      images: attachments.length,
      threadId,
    }),
  );
}

try {
  if (parentPort) await stream(parentPort, options.rounds);
  else seed();
} finally {
  store.close();
}
