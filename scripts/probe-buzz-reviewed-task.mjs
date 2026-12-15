// Run from Station as described in docs/guides/integrating-station.md.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { FeaturePreviewRegistry } from '../src-server/services/feature-previews/feature-preview-registry.ts';
import { EventStore } from '../src-server/services/orchestration/event-store.ts';
import { PluginBrowserRecovery } from '../src-server/services/plugins/plugin-browser-recovery.ts';
import { computePluginContentDigest } from '../src-server/services/plugins/plugin-content-integrity.ts';
import { PluginOperationalContributions } from '../src-server/services/plugins/plugin-operational-contributions.ts';
import { grantPermissions } from '../src-server/services/plugins/plugin-permissions.ts';
import { createLogger } from '../src-server/utils/logger.ts';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';

assert(process.env.BUZZ_SRC, 'Set BUZZ_SRC to the pinned Buzz checkout');
const cwd = resolve(process.env.BUZZ_SRC);
const git = (...args) =>
  execFileSyncBounded('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
assert.equal(
  git('rev-parse', 'HEAD'),
  'd19c28cdfdd21359b304c1b33b32c29cf28e1868',
);
assert.equal(git('status', '--porcelain'), '', 'Use a clean Buzz checkout');
const temp = mkdtempDisposableSync(join(tmpdir(), 'station-buzz-'));
try {
  const outfile = join(temp.path, 'relay.cjs');
  await build({
    stdin: {
      resolveDir: cwd,
      contents: `
    export {createRelaySession} from './src/features/relay/session'
    export {bounds,flush,keypair,metadata,roster,scriptedTransport,signed} from './src/features/relay/testing'
    export {verifyEvent} from 'nostr-tools'
  `,
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    define: { 'import.meta.env': 'undefined', 'import.meta.hot': 'undefined' },
    outfile,
  });
  const relay = createRequire(import.meta.url)(outfile);
  for (const ack of [true, false]) await probe(relay, ack);
} finally {
  temp.remove();
}

async function probe(buzz, ack) {
  const {
    keypair,
    scriptedTransport,
    createRelaySession,
    signed,
    verifyEvent,
    roster,
    metadata,
    bounds,
    flush,
  } = buzz;
  const viewer = keypair(),
    relay = keypair(),
    peer = keypair();
  const channel = 'review';
  const wire = scriptedTransport(viewer.pubkey, relay.pubkey);
  const sent = [];
  let records = [];
  const owner = createRelaySession(
    {
      ...wire.transport,
      writer: {
        sign: async (template) => signed(viewer, template),
        publish: async (event) => {
          assert(verifyEvent(event));
          sent.push(event);
          if (!ack) throw new Error('Simulated loss of acknowledgement');
        },
      },
    },
    {
      outboxStorage: {
        load: () => structuredClone(records),
        save: (next) => {
          records = structuredClone(next);
        },
      },
    },
  );
  const { session } = owner;
  const root = signed(peer, {
    kind: 9,
    content: 'Please review',
    tags: [['h', channel]],
  });
  const homeDir = join(temp.path, ack ? 'accepted' : 'unconfirmed');
  mkdirSync(homeDir);
  const events = new EventStore(join(homeDir, 'events.sqlite'));
  try {
    session.channels.ensureList();
    wire
      .next()
      .respond([
        roster(relay, channel, [viewer.pubkey, peer.pubkey]),
        metadata(relay, channel, 'Review'),
      ]);
    await flush();
    session.channels.ensure(channel);
    wire
      .next()
      .respond([
        root,
        bounds(relay, channel, 'head', { has_more: false, next_cursor: null }),
      ]);
    await flush();

    const plugin = 'review-status',
      app = `${plugin}:buzz`;
    const plugins = join(homeDir, 'plugins');
    mkdirSync(join(plugins, plugin), { recursive: true });
    writeFileSync(
      join(plugins, plugin, 'plugin.json'),
      JSON.stringify({
        name: plugin,
        version: '1.0.0',
        chatChannels: [{ id: 'buzz', version: 1 }],
      }),
    );
    const registry = new FeaturePreviewRegistry(
      homeDir,
      createLogger({ name: 'buzz-probe' }),
    );
    const id = 'plugin-operational-contributions';
    const host = new PluginOperationalContributions({
      homeDir,
      journal: events.createPackageMcpAdmissionJournal(),
      recovery: new PluginBrowserRecovery(homeDir, false),
      preview: registry.bind({
        id,
        label: 'Plugin operational contributions',
        description: 'Local probe',
      }),
    });
    await grantPermissions(homeDir, plugin, ['chat.channels.register']);
    await registry.setEnabled(id, true);
    const communityId = '483d7d64-3327-4837-a713-976c05099342';
    const adapter = {
      id: app,
      version: 1,
      contentDigest: computePluginContentDigest(plugins, plugin),
      readBuzzThread: () => ({
        channelId: channel,
        rootId: root.id,
        verifiedMembers: session.channels
          .list()
          .channels.find((c) => c.id === channel)?.members,
        snapshot: {
          status: 'ready',
          viewer: viewer.pubkey,
          communityId,
          session,
        },
      }),
    };
    const core = host.createChatAppCore([adapter]);
    const principalId = 'operator',
      projectId = 'project-1';
    const now = new Date().toISOString();
    await core.links.link(
      { app, principalId, externalUserId: viewer.pubkey, linkedAt: now },
      () => true,
    );
    await core.bind(
      {
        app,
        externalWorkspaceId: communityId,
        externalChannelId: channel,
        externalThreadId: root.id,
        id: 'thread',
        target: { kind: 'project', projectId },
        boundByPrincipalId: principalId,
        boundAt: now,
      },
      () => true,
    );
    const source = () => ({
      principalId,
      projectId,
      taskId: 'result-1',
      revision: 7,
      stationOrigin: 'https://station.invalid',
    });
    const choice = await core.reviewBuzzTask(app, source);
    assert.deepEqual(
      choice.review.members,
      [peer.pubkey, viewer.pubkey].sort(),
    );
    assert.equal(sent.length, 0);
    const result = await choice.confirm();
    assert.equal(sent.length, 1);
    assert.equal(
      sent[0].content,
      'Reviewed v7 · Open in Station: <https://station.invalid/tasks/result-1>',
    );
    assert.equal(sent[0].pubkey, viewer.pubkey);
    assert.deepEqual(sent[0].tags.slice(0, 2), [
      ['h', channel],
      ['e', root.id, '', 'reply'],
    ]);
    assert.deepEqual(
      result,
      ack
        ? { state: 'delivered', externalMessageId: sent[0].id }
        : { state: 'unconfirmed' },
    );
    const reopened = host.createChatAppCore([adapter]);
    const replay = await reopened.reviewBuzzTask(app, source);
    assert.deepEqual(await replay.confirm(), {
      state: 'refused',
      reason: 'duplicate-delivery',
    });
    assert.equal(sent.length, 1);
    assert.equal(reopened.deliveryLog()[1].outcome.state, result.state);
    console.log(result.state, '— one signed reply, replay refused');
  } finally {
    owner.dispose();
    events.close();
  }
}
