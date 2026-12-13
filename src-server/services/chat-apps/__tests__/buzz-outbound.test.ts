import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../../utils/logger.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { EventStore } from '../../orchestration/event-store.js';
import { PluginBrowserRecovery } from '../../plugins/plugin-browser-recovery.js';
import { computePluginContentDigest } from '../../plugins/plugin-content-integrity.js';
import { PluginOperationalContributions } from '../../plugins/plugin-operational-contributions.js';
import {
  grantPermissions,
  revokeGrants,
} from '../../plugins/plugin-permissions.js';
import type { HostConfiguredChatChannelAdapter } from '../chat-channel-adapter-registry.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const plugin = 'review-status';
const app = 'review-status:buzz';
const permission = 'chat.channels.register';
const previewId = 'plugin-operational-contributions';
const now = '2026-12-12T12:00:00.000Z';
const identity = {
  app,
  principalId: 'operator',
  externalUserId: 'b'.repeat(64),
  linkedAt: now,
};
const destination = {
  externalWorkspaceId: '483d7d64-3327-4837-a713-976c05099342',
  externalChannelId: 'review',
  externalThreadId: 'a'.repeat(64),
};
const binding = {
  ...destination,
  app,
  id: 'review-thread',
  target: { kind: 'project' as const, projectId: 'project-1' },
  boundByPrincipalId: identity.principalId,
  boundAt: now,
};
const context = {
  ...destination,
  app,
  principalId: identity.principalId,
  externalUserId: identity.externalUserId,
  projectId: binding.target.projectId,
  taskId: 'result-1',
  direction: 'outbound' as const,
  action: 'notify' as const,
};
const operator = () => true;

async function fixture({ channelOnly = false } = {}) {
  const homeDir = makeTempDir('station-buzz-');
  const plugins = join(homeDir, 'plugins');
  const root = join(plugins, plugin);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, 'plugin.json'),
    JSON.stringify({
      name: plugin,
      version: '1.0.0',
      chatChannels: [{ id: 'buzz', version: 1 }],
    }),
  );
  const contentDigest = computePluginContentDigest(plugins, plugin);
  if (!contentDigest) throw new Error('Missing fixture digest');
  const store = new EventStore(join(homeDir, 'events.sqlite'));
  stores.push(store);
  const previews = new FeaturePreviewRegistry(
    homeDir,
    createLogger({ name: 'buzz-test' }),
  );
  const host = new PluginOperationalContributions({
    homeDir,
    journal: store.createPackageMcpAdmissionJournal(),
    recovery: new PluginBrowserRecovery(homeDir, false),
    preview: previews.bind({
      id: previewId,
      label: 'Plugin operational contributions',
      description: 'Offline channel test',
    }),
  });
  const renew = () => grantPermissions(homeDir, plugin, [permission]);
  await renew();
  await previews.setEnabled(previewId, true);

  // Model the pinned Buzz messages.reply call and subsequent outbox state
  // separately. The reply's synchronous event ID proves only local enqueue.
  const relay = {
    ready: true,
    viewer: identity.externalUserId,
    communityId: destination.externalWorkspaceId,
    channelId: destination.externalChannelId,
    rootId: destination.externalThreadId,
    members: [identity.externalUserId, 'c'.repeat(64)],
    delivery: 'accepted' as 'accepted' | 'unknown',
    reply: vi.fn((_channel: string, _root: string, _text: string) =>
      'd'.repeat(64),
    ),
  };
  const reviewedMembers = [...relay.members];
  const result = { revision: 7, transcript: 'private conversation' };
  const selected = Object.freeze({
    ...destination,
    revision: result.revision,
    text: `Reviewed v${result.revision} · Open in Station: <https://station.invalid/tasks/${context.taskId}>`,
  });
  const adapter: HostConfiguredChatChannelAdapter = {
    id: app,
    version: 1,
    contentDigest,
    async send(to, text) {
      if (
        !relay.ready ||
        relay.viewer !== identity.externalUserId ||
        relay.communityId !== to.externalWorkspaceId ||
        relay.channelId !== to.externalChannelId ||
        relay.rootId !== to.externalThreadId ||
        !reviewedMembers.every((member) => relay.members.includes(member)) ||
        relay.members.length !== reviewedMembers.length ||
        result.revision !== selected.revision ||
        text !== selected.text
      )
        throw new Error('Review is stale');
      const eventId = relay.reply(to.externalChannelId, relay.rootId, text);
      if (relay.delivery !== 'accepted') throw new Error('Unconfirmed');
      return { externalMessageId: eventId };
    },
  };
  const core = host.createChatAppCore([adapter]);
  await core.links.link(
    identity,
    () => relay.ready && relay.viewer === identity.externalUserId,
  );
  await core.bind(
    channelOnly ? { ...binding, externalThreadId: undefined } : binding,
    operator,
  );

  // One selection for this exact result and binding. Consume before awaiting
  // admission so a double click or an uncertain dispatch cannot repeat it.
  let attempted = false;
  async function confirm(choice: typeof selected) {
    if (choice !== selected || choice.revision !== result.revision)
      return false;
    if (attempted) {
      core.recordDelivery(context, {
        state: 'refused',
        reason: 'duplicate-delivery',
      });
      return false;
    }
    attempted = true;
    const link = await core.links.lookup(app, identity.externalUserId);
    if (
      link.state !== 'linked' ||
      link.link.principalId !== identity.principalId
    )
      return false;
    const current = await core.resolveBinding(context);
    if (
      current?.id !== binding.id ||
      current.externalThreadId !== choice.externalThreadId
    )
      return false;
    return core.deliver(context, choice.text);
  }
  return {
    core,
    host,
    relay,
    result,
    selected,
    confirm,
    adapter,
    renew,
    withdraw: () => revokeGrants(homeDir, plugin, [permission]),
    remove: () => rmSync(root, { recursive: true }),
    disable: () => previews.setEnabled(previewId, false),
  };
}

test('one reviewed version reaches only the selected Buzz thread, even on double submit', async () => {
  const f = await fixture();
  expect(f.selected).toEqual({
    ...destination,
    revision: 7,
    text: 'Reviewed v7 · Open in Station: <https://station.invalid/tasks/result-1>',
  });
  expect(f.relay.reply).not.toHaveBeenCalled();
  expect(
    await Promise.all([f.confirm(f.selected), f.confirm(f.selected)]),
  ).toEqual([true, false]);
  expect(f.relay.reply.mock.calls).toEqual([
    ['review', destination.externalThreadId, f.selected.text],
  ]);
  const receipts = f.host.createChatAppCore().deliveryLog();
  expect(receipts).toMatchObject([
    {
      ...context,
      outcome: { state: 'delivered', externalMessageId: 'd'.repeat(64) },
    },
    { ...context, outcome: { state: 'refused', reason: 'duplicate-delivery' } },
  ]);
  expect(JSON.stringify(receipts)).not.toContain(f.result.transcript);
});

test('a channel-wide fallback is insufficient for a reviewed thread', async () => {
  const f = await fixture({ channelOnly: true });
  expect(await f.core.resolveBinding(context)).toMatchObject({
    id: binding.id,
  });
  expect(await f.confirm(f.selected)).toBe(false);
  expect(f.relay.reply).not.toHaveBeenCalled();
});

test('a different selection or a changed result cannot dispatch', async () => {
  const f = await fixture();
  expect(
    await f.confirm({ ...f.selected, externalThreadId: 'e'.repeat(64) }),
  ).toBe(false);
  f.result.revision++;
  expect(await f.confirm(f.selected)).toBe(false);
  expect(f.relay.reply).not.toHaveBeenCalled();
});

test('the host checks the identity link again after review', async () => {
  const f = await fixture();
  await f.core.links.revoke(app, identity.externalUserId, now, operator);
  expect(await f.confirm(f.selected)).toBe(false);
  expect(f.relay.reply).not.toHaveBeenCalled();
});

test.each([
  'viewer',
  'communityId',
  'channelId',
  'rootId',
  'members',
  'disconnect',
] as const)(
  'the adapter stops a change to %s before enqueue',
  async (change) => {
    const f = await fixture();
    if (change === 'members') f.relay.members.push('e'.repeat(64));
    else if (change === 'disconnect') f.relay.ready = false;
    else f.relay[change] = 'e'.repeat(64);
    await expect(f.confirm(f.selected)).rejects.toThrow(
      'Chat message delivery failed',
    );
    expect(f.relay.reply).not.toHaveBeenCalled();
    expect(f.core.deliveryLog()[0]).toMatchObject({
      ...context,
      outcome: { state: 'failed', reason: 'transport-delivery-failed' },
    });
  },
);

test('an uncertain outbox entry cannot be retried or represented as unknown by adapter v1', async () => {
  const f = await fixture();
  f.relay.delivery = 'unknown';
  await expect(f.confirm(f.selected)).rejects.toThrow(
    'Chat message delivery failed',
  );
  expect(await f.confirm(f.selected)).toBe(false);
  expect(f.relay.reply).toHaveBeenCalledOnce();
  expect(f.core.deliveryLog().map((entry) => entry.outcome)).toEqual([
    { state: 'refused', reason: 'duplicate-delivery' },
    { state: 'failed', reason: 'transport-delivery-failed' },
  ]);
});

test('a manifest cannot send alone and the host rechecks withdrawal, preview, and kill switch', async () => {
  const f = await fixture();
  const deliver = (core = f.core) => core.deliver(context, f.selected.text);
  expect(await deliver(f.host.createChatAppCore())).toBe(false);
  await f.withdraw();
  expect(await deliver()).toBe(false);
  await f.renew();
  expect(await f.core.isDisabled(app)).toBe(false);
  const toggle = (disabled: boolean) =>
    f.core.setKillSwitch(
      {
        app,
        disabled,
        updatedAt: now,
        updatedByPrincipalId: identity.principalId,
      },
      operator,
    );
  toggle(true);
  expect(await deliver()).toBe(false);
  expect(f.core.deliveryLog()[0].outcome).toEqual({
    state: 'refused',
    reason: 'app-disabled',
  });
  toggle(false);
  expect(await f.core.isDisabled(app)).toBe(false);
  await f.disable();
  expect(await deliver()).toBe(false);
  expect(f.relay.reply).not.toHaveBeenCalled();
});

test('removing the installed declaration blocks the otherwise admitted adapter', async () => {
  const f = await fixture();
  expect(await f.core.isDisabled(app)).toBe(false);
  f.remove();
  expect(await f.core.deliver(context, f.selected.text)).toBe(false);
  expect(f.core.deliveryLog()[0].outcome).toEqual({
    state: 'refused',
    reason: 'not-connected',
  });
  expect(f.relay.reply).not.toHaveBeenCalled();
});

test('returning the enqueue ID alone would give Station a false delivery receipt', async () => {
  const f = await fixture();
  f.relay.delivery = 'unknown';
  const naive = f.host.createChatAppCore([
    {
      ...f.adapter,
      async send(to, text) {
        if (!to.externalThreadId) throw new Error('Missing thread');
        return {
          externalMessageId: f.relay.reply(
            to.externalChannelId,
            to.externalThreadId,
            text,
          ),
        };
      },
    },
  ]);
  expect(await naive.deliver(context, f.selected.text)).toBe(true);
  expect(f.relay.reply).toHaveBeenCalledOnce();
  expect(f.relay.delivery).toBe('unknown');
  expect(naive.deliveryLog()[0].outcome).toEqual({
    state: 'delivered',
    externalMessageId: 'd'.repeat(64),
  });
});
