import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseChatDeliveryLogEntry } from '@kontourai/station-contracts/chat-app';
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
import type { BuzzThread } from '../buzz-thread.js';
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

  const eventId = 'd'.repeat(64);
  type Session = BuzzThread['snapshot']['session'];
  type Observe = NonNullable<Session['outbox']>['observeSend'];
  let observer: Parameters<Observe>[0] | undefined;
  const template = (channel: string, root: string, content: string) => ({
    kind: 9,
    content,
    tags: [
      ['h', channel],
      ['e', root, '', 'reply'],
    ],
  });
  const relay = {
    ready: true,
    viewer: identity.externalUserId,
    communityId: destination.externalWorkspaceId,
    channelId: destination.externalChannelId,
    rootId: destination.externalThreadId,
    members: [identity.externalUserId, 'c'.repeat(64)],
    delivery: 'accepted' as
      | 'accepted'
      | 'unknown'
      | 'wrong-id'
      | 'mention'
      | 'other-channel'
      | 'other-thread'
      | 'throw'
      | 'silent',
    reply: vi.fn((channel: string, root: string, text: string): string => {
      const lifetime = new AbortController();
      const actual = template(channel, root, text);
      if (relay.delivery === 'mention') actual.tags.push(['p', 'e'.repeat(64)]);
      if (relay.delivery === 'other-channel')
        actual.tags.push(['h', 'private']);
      if (relay.delivery === 'other-thread')
        actual.tags.push(['e', 'f'.repeat(64), '', 'reply']);
      actual.tags.push(
        ['client-id', 'fcaeb51f-726e-4328-a31e-8ed535ff00c0'],
        ['ms', '83'],
      );
      const complete = observer?.(
        {
          ...actual,
          pubkey: relay.viewer,
          id: relay.delivery === 'wrong-id' ? 'e'.repeat(64) : eventId,
        },
        lifetime.signal,
      );
      if (relay.delivery === 'throw')
        throw new Error('private provider detail');
      if (relay.delivery === 'unknown') lifetime.abort();
      else if (relay.delivery !== 'silent' && complete)
        queueMicrotask(complete);
      return eventId;
    }),
  };
  const session = {
    messages: { replyTemplate: template, reply: relay.reply },
    outbox: {
      observeSend: vi.fn<Observe>((listener) => {
        observer = listener;
        return () => {
          observer = undefined;
        };
      }),
    },
  };
  const result = { revision: 7, transcript: 'private conversation' };
  const adapter: HostConfiguredChatChannelAdapter = {
    id: app,
    version: 1,
    contentDigest,
    readBuzzThread: () => ({
      channelId: relay.channelId,
      rootId: relay.rootId,
      verifiedMembers: relay.members,
      snapshot: {
        status: relay.ready ? 'ready' : 'disconnected',
        viewer: relay.viewer,
        communityId: relay.communityId,
        session,
      },
    }),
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
  const source = {
    principalId: identity.principalId,
    projectId: context.projectId,
    taskId: context.taskId,
    stationOrigin: 'https://station.invalid',
  };
  const review = (owner = core) =>
    owner.reviewBuzzTask(app, () => ({ ...source, revision: result.revision }));
  return {
    core,
    host,
    relay,
    result,
    source,
    session,
    adapter,
    prepare: review,
    renew,
    reopen: () => host.createChatAppCore([adapter]),
    withdraw: () => revokeGrants(homeDir, plugin, [permission]),
    remove: () => rmSync(root, { recursive: true }),
    disable: () => previews.setEnabled(previewId, false),
  };
}

async function reviewed() {
  const f = await fixture();
  const choice = await f.prepare();
  if (!choice) throw new Error('Expected a review');
  return { ...f, ...choice };
}

test('an operator sees exactly the one status link and audience before dispatch across competing hosts', async () => {
  const f = await reviewed();
  expect(f.review).toEqual({
    ...destination,
    app,
    externalUserId: identity.externalUserId,
    principalId: identity.principalId,
    projectId: context.projectId,
    taskId: context.taskId,
    taskRevision: 7,
    members: f.relay.members,
    text: 'Reviewed v7 · Open in Station: <https://station.invalid/tasks/result-1>',
  });
  expect(f.relay.reply).not.toHaveBeenCalled();
  const other = await f.prepare(f.reopen());
  if (!other) throw new Error('Expected second review');
  const results = await Promise.all([f.confirm(), other.confirm()]);
  expect(results).toContainEqual({
    state: 'delivered',
    externalMessageId: 'd'.repeat(64),
  });
  expect(results).toContainEqual({
    state: 'refused',
    reason: 'duplicate-delivery',
  });
  expect(f.relay.reply.mock.calls).toEqual([
    ['review', destination.externalThreadId, f.review.text],
  ]);
  const receipts = f.reopen().deliveryLog();
  expect(receipts).toHaveLength(2);
  for (const receipt of receipts) {
    expect(receipt).toMatchObject({ ...context, taskRevision: 7 });
    expect(parseChatDeliveryLogEntry(receipt)).toEqual(receipt);
  }
  expect(JSON.stringify(receipts)).not.toMatch(
    /private conversation|https:|cccccccc/,
  );
  const reopened = await f.prepare(f.reopen());
  expect(await reopened?.confirm()).toEqual({
    state: 'refused',
    reason: 'duplicate-delivery',
  });
  expect(f.relay.reply).toHaveBeenCalledOnce();
  f.result.revision++;
  const next = await f.prepare();
  expect(await next?.confirm()).toMatchObject({ state: 'delivered' });
  expect(f.relay.reply.mock.calls[1][2]).toContain('Reviewed v8');
});

test('a channel-wide fallback is insufficient for a reviewed thread', async () => {
  const f = await fixture({ channelOnly: true });
  expect(await f.core.resolveBinding(context)).toMatchObject({
    id: binding.id,
  });
  expect(await f.prepare()).toBeUndefined();
  expect(f.relay.reply).not.toHaveBeenCalled();
});

test('a reviewed-only adapter cannot send arbitrary text through ordinary delivery', async () => {
  const f = await reviewed();
  expect(await f.core.deliver(context, 'private conversation')).toBe(false);
  expect(f.relay.reply).not.toHaveBeenCalled();
  expect(
    await f.host
      .createChatAppCore()
      .reviewBuzzTask(app, () => ({ ...f.source, revision: 7 })),
  ).toBeUndefined();
});

test.each([
  'viewer',
  'communityId',
  'channelId',
  'rootId',
  'members',
  'disconnect',
  'source',
  'principal',
  'origin',
  'write-access',
  'invocation',
  'binding',
  'link',
  'kill',
  'withdraw',
  'disable',
  'remove',
] as const)(
  'rechecks %s after review before handing anything to Buzz',
  async (change) => {
    const f = await reviewed();
    switch (change) {
      case 'members':
        f.relay.members[1] = 'e'.repeat(64);
        break;
      case 'disconnect':
        f.relay.ready = false;
        break;
      case 'source':
        f.result.revision++;
        break;
      case 'principal':
        f.source.principalId = 'someone-else';
        break;
      case 'origin':
        f.source.stationOrigin = 'https://other.invalid';
        break;
      case 'write-access':
        f.session.messages.replyTemplate = () => {
          throw new Error('No write access');
        };
        break;
      case 'invocation': {
        const template = f.session.messages.replyTemplate;
        f.session.messages.replyTemplate = (...args) => {
          const reply = template(...args);
          reply.tags.push(['p', 'c'.repeat(64)]);
          return reply;
        };
        break;
      }
      case 'binding':
        await f.core.bind({ ...binding, id: 'replacement' }, operator);
        break;
      case 'link':
        await f.core.links.revoke(app, identity.externalUserId, now, operator);
        break;
      case 'kill':
        f.core.setKillSwitch(
          {
            app,
            disabled: true,
            updatedAt: now,
            updatedByPrincipalId: identity.principalId,
          },
          operator,
        );
        break;
      case 'withdraw':
        await f.withdraw();
        break;
      case 'disable':
        await f.disable();
        break;
      case 'remove':
        f.remove();
        break;
      default:
        f.relay[change] = 'e'.repeat(64);
    }
    expect(await f.confirm()).toMatchObject({ state: 'refused' });
    expect(f.relay.reply).not.toHaveBeenCalled();
  },
);

test('renewing consent restores review without allowing a second publication', async () => {
  const f = await reviewed();
  expect(await f.confirm()).toMatchObject({ state: 'delivered' });
  await f.withdraw();
  expect(await f.core.isDisabled(app)).toBe(true);
  expect(await f.prepare()).toBeUndefined();
  await f.renew();
  expect(await f.core.isDisabled(app)).toBe(false);
  const next = await f.prepare();
  expect(await next?.confirm()).toEqual({
    state: 'refused',
    reason: 'duplicate-delivery',
  });
  expect(f.relay.reply).toHaveBeenCalledOnce();
});

test.each([
  'unknown',
  'wrong-id',
  'mention',
  'other-channel',
  'other-thread',
  'throw',
] as const)(
  'an enqueue with %s evidence stays unconfirmed across restart',
  async (delivery) => {
    const f = await reviewed();
    f.relay.delivery = delivery;
    expect(await f.confirm()).toEqual({ state: 'unconfirmed' });
    const restarted = f.reopen();
    expect(restarted.deliveryLog()[0]).toMatchObject({
      ...context,
      taskRevision: 7,
      outcome: { state: 'unconfirmed' },
    });
    const retry = await f.prepare(restarted);
    expect(await retry?.confirm()).toEqual({
      state: 'refused',
      reason: 'duplicate-delivery',
    });
    expect(f.relay.reply).toHaveBeenCalledOnce();
  },
);

test('a pending enqueue blocks replay before the acknowledgement deadline', async () => {
  const f = await reviewed();
  f.relay.delivery = 'silent';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const pending = f.confirm();
    await vi.waitFor(() => expect(f.relay.reply).toHaveBeenCalledOnce());
    const reopened = f.reopen();
    expect(reopened.deliveryLog()[0].outcome).toEqual({ state: 'pending' });
    const retry = await f.prepare(reopened);
    expect(await retry?.confirm()).toEqual({
      state: 'refused',
      reason: 'duplicate-delivery',
    });
    await vi.advanceTimersByTimeAsync(12000);
    expect(await pending).toEqual({ state: 'unconfirmed' });
    expect(f.relay.reply).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
