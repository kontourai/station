/**
 * #5105: a chat is settled when the pull request poller sees a pull request
 * it checks for that chat merge, if every pull request linked to the chat is
 * then recorded merged.
 *
 * The real poller over the real feedback store, the real settle module, the
 * real work-state store and the real feature-preview registry over the test
 * home, with a forge whose pull request states each test sets. Nothing here
 * reads a forge for settling: every forge read counted below is one the
 * poller makes for feedback. Reads of the preview file are counted on the
 * registry's own file store.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../../utils/logger.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../../feature-previews/feature-preview-registry.js';
import { JsonFileStore } from '../../infra/json-store.js';
import {
  createSettleWhenMerged,
  openSettledInboxOn,
} from '../../orchestration/conversation-settle-when-merged.js';
import { ConversationWorkStateStore } from '../../orchestration/conversation-work-state-store.js';
import { GrantsFileStore } from '../../plugins/grants-file-store.js';
import { normalizeGitHubFeedbackObservation } from '../github-feedback-observation.js';
import { PullRequestFeedbackDelivery } from '../pull-request-feedback-delivery.js';
import { PullRequestFeedbackPoller } from '../pull-request-feedback-poller.js';
import { PullRequestFeedbackStore } from '../pull-request-feedback-store.js';
import recordedFixture from './fixtures/github-feedback-observation.json' with {
  type: 'json',
};

const recorded = structuredClone(recordedFixture) as any;
const OPERATOR = 'personal:owner';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ON = {
  fixFailingChecks: true,
  addressReviewComments: true,
  reviewEachHead: false,
};
const pr = (ref: string): PullRequestLinkIdentity => ({
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'acme', name: 'widgets' },
  ref,
});
const key = (ref: string) => pullRequestFeedbackKey(pr(ref));

const temp = trackTempDirs();
const closers: Array<() => void> = [];
/**
 * Every real read of a preview file, by its path: counted on the registry's
 * own file store (`GrantsFileStore.read`, which opens the file), not on a
 * stand-in a test owns. `ordered` lets a harness see where its reads fall
 * among its forge reads and deliveries.
 */
const previewFileReads: string[] = [];
const ordered = new Map<string, string[]>();
beforeEach(() => {
  previewFileReads.length = 0;
  ordered.clear();
  const read = GrantsFileStore.prototype.read;
  vi.spyOn(GrantsFileStore.prototype, 'read').mockImplementation(function (
    this: GrantsFileStore<Record<string, unknown>>,
  ) {
    previewFileReads.push(this.filePath);
    ordered.get(this.filePath)?.push('preview file read');
    return read.call(this);
  });
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
  vi.restoreAllMocks();
});

type ForgeState = 'OPEN' | 'MERGED' | 'CLOSED';

async function setup(options: { hook?: 'wired' | 'absent' } = {}) {
  const directory = temp('merged-settles-chat-');
  // The registry the runtime uses, with Open and Settled inbox bound as
  // there. Settle when merged rides on the agent feedback setting.
  const registry = new FeaturePreviewRegistry(
    directory,
    createLogger({ name: 'merged-settles-chat', level: 'error' }),
  );
  registry.bind({
    id: 'conversation-resolution',
    label: 'Open and Settled inbox',
    description: 'Keep conversations open until you settle them.',
  });
  await registry.setEnabled('conversation-resolution', true);
  /** The `pullRequestAgentFeedback` setting. */
  const setting = { agentFeedback: true };
  const feedback = new PullRequestFeedbackStore(
    join(directory, 'pull-request-feedback.sqlite'),
  );
  closers.push(() => feedback.close());
  const work = new ConversationWorkStateStore(directory);
  const world = {
    now: Date.parse('2026-12-01T10:00:00.000Z'),
    links: new Map<string, string[]>(),
    forge: new Map<string, ForgeState>(),
    /** A chat recorded to someone other than the operator. */
    othersChats: new Set<string>(),
    busy: new Set<string>(),
  };
  /**
   * What happened, in order: each forge read, each delivery, each time the
   * previews were read and each evaluation.
   */
  const order: string[] = [];
  /** Every pull request the forge was asked for, in order. */
  const reads: string[] = [];
  /** What the next forge read waits for before it answers. */
  let heldRead: Promise<void> | undefined;
  const provider = {
    id: 'github',
    canServeHost: () => true,
    getFeedbackObservation: async (_context: unknown, ref: string) => {
      reads.push(ref);
      order.push(`read ${ref}`);
      // What the forge held when it was asked, answered when released.
      const state = world.forge.get(ref) ?? 'OPEN';
      const hold = heldRead;
      heldRead = undefined;
      await hold;
      return {
        state: 'observed' as const,
        observation: {
          ...normalizeGitHubFeedbackObservation(
            recorded,
            pr(ref),
            new Date(world.now).toISOString(),
          )!,
          state,
        },
      };
    },
  } as unknown as IPullRequestProvider;
  const keysOf = (chat: string) => (world.links.get(chat) ?? []).map(key);
  const warn = vi.fn();
  const previewFile = featurePreviewStatePath(directory);
  ordered.set(previewFile, order);
  const settle = createSettleWhenMerged({
    // As the runtime wires it on a self-hosted Station.
    enabled: () => openSettledInboxOn(registry) && setting.agentFeedback,
    person: OPERATOR,
    store: work,
    conversationOf: (id) => id,
    links: keysOf,
    recordedMerged: (prKey) =>
      feedback.observation(prKey)?.observation.state === 'MERGED',
    ownedByOperator: (chat) => !world.othersChats.has(chat),
    busy: (chat) => world.busy.has(chat),
    now: () => world.now,
    logger: { warn },
  });
  const evaluate = vi.spyOn(settle, 'evaluate');
  const session = () => ({ state: 'idle' as const, ownerUserId: 'owner' });
  const delivery = new PullRequestFeedbackDelivery({
    store: () => feedback,
    enabled: () => true,
    session,
    mayContinue: () => true,
    turnWindows: () => [],
    inbox: () => undefined,
    logger: { warn: vi.fn() },
  });
  /** Runs inside the next delivery: after the reads, before the evaluation. */
  let duringDelivery: (() => void | Promise<void>) | undefined;
  const realDeliver = delivery.deliver.bind(delivery);
  const deliver = vi
    .spyOn(delivery, 'deliver')
    .mockImplementation(async (conversationId) => {
      order.push(`deliver ${conversationId}`);
      const act = duringDelivery;
      duringDelivery = undefined;
      await act?.();
      return realDeliver(conversationId);
    });
  const pollerWarn = vi.fn();
  const poller = new PullRequestFeedbackPoller({
    linked: (chat) => (world.links.get(chat) ?? []).map(pr),
    enabled: () => true,
    store: () => feedback,
    providers: () => [provider],
    session,
    lastTurnAt: () => undefined,
    delivery: () => delivery,
    // As the runtime installs it.
    ...(options.hook === 'absent'
      ? {}
      : {
          onMerged: (
            reports: readonly { prKey: string; conversationIds: string[] }[],
          ) => {
            order.push('evaluate');
            settle.evaluate(reports);
          },
        }),
    logger: { warn: pollerWarn },
    now: () => world.now,
  });
  /** Links pull requests to a chat; the first chat to link one claims it. */
  const link = (chat: string, ...refs: string[]) => {
    world.links.set(chat, [...(world.links.get(chat) ?? []), ...refs]);
    for (const ref of refs)
      if (!feedback.claim(key(ref)))
        feedback.writeClaim({
          prKey: key(ref),
          identity: pr(ref),
          conversationId: chat,
          settings: ON,
          enabledBy: 'owner',
          now: new Date(world.now).toISOString(),
        });
  };
  /** One poll, far enough on that every claim is due. */
  const tick = (after = 7 * HOUR) => {
    world.now += after;
    return poller.poll({
      now: world.now,
      signal: new AbortController().signal,
    });
  };
  /** Links pull requests and lets the poller read them once, open. */
  const linkAndRead = async (chat: string, ...refs: string[]) => {
    link(chat, ...refs);
    await tick();
  };
  const file = () => {
    try {
      return readFileSync(
        join(directory, 'conversation-work-state.json'),
        'utf8',
      );
    } catch {
      return undefined;
    }
  };
  // Reads made while the two previews were switched on are not the feature's.
  for (let index = previewFileReads.length - 1; index >= 0; index--)
    if (previewFileReads[index] === previewFile)
      previewFileReads.splice(index, 1);
  return {
    world,
    work,
    feedback,
    poller,
    reads,
    order,
    link,
    linkAndRead,
    tick,
    file,
    evaluate,
    deliver,
    /** Does this inside the next delivery of the next poll. */
    duringNextDelivery: (act: () => void | Promise<void>) => {
      duringDelivery = act;
    },
    /** Holds the next forge read; answers when the returned function runs. */
    holdNextRead: () => {
      let release = () => {};
      heldRead = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    /** Switches the agent feedback setting, as Settings does. */
    agentFeedbackSetting: async (enabled: boolean) => {
      setting.agentFeedback = enabled;
    },
    /** Real reads of this home's preview file since `forgetPreviewReads`. */
    previewFileReads: () =>
      previewFileReads.filter((path) => path === previewFile).length,
    forgetPreviewReads: () => {
      for (let index = previewFileReads.length - 1; index >= 0; index--)
        if (previewFileReads[index] === previewFile)
          previewFileReads.splice(index, 1);
    },
    previewFile,
    directory,
    warn,
    pollerWarn,
    settled: () => work.read(OPERATOR),
    automatic: () => work.readAutoSettled(OPERATOR),
  };
}

describe('a chat settles when the last of its pull requests is seen to merge', () => {
  test('two links: the first merge settles nothing, the second settles; a reopened chat stays open on later reads and settles again only when another link merges', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a', 'b');
    expect(h.settled()).toEqual({});

    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(h.settled()).toEqual({});

    h.world.forge.set('b', 'MERGED');
    await h.tick();
    const at = h.settled().chat;
    expect(at).toBe(new Date(h.world.now).toISOString());
    // The mark that says the Station did it: the same time, in the same file.
    expect(h.automatic()).toEqual({ chat: at });

    // The person reopens it, exactly as they reopen any settled chat.
    expect(h.work.reopen(['chat'], OPERATOR)).toBe(true);
    const before = h.reads.length;
    await h.tick();
    await h.tick();
    // Both merged pull requests were read again, and nothing settled.
    expect(h.reads.slice(before).sort()).toEqual(['a', 'a', 'b', 'b']);
    expect(h.settled()).toEqual({});
    expect(h.evaluate).toHaveBeenCalledTimes(2);

    // A third pull request is linked, read open, and merges.
    await h.linkAndRead('chat', 'c');
    expect(h.settled()).toEqual({});
    h.world.forge.set('c', 'MERGED');
    await h.tick();
    expect(h.settled().chat).toBe(new Date(h.world.now).toISOString());
    expect(h.automatic()).toEqual(h.settled());
  });

  test('a pull request closed without merging never counts: the other merging settles nothing; reopened and merged, it settles', async () => {
    const h = await setup();
    h.link('chat', 'a', 'b');
    h.world.forge.set('a', 'CLOSED');
    await h.tick();
    h.world.forge.set('b', 'MERGED');
    await h.tick();
    expect(h.settled()).toEqual({});
    // Reading both again changes nothing.
    await h.tick();
    expect(h.settled()).toEqual({});

    h.world.forge.set('a', 'OPEN');
    await h.tick();
    expect(h.settled()).toEqual({});
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['chat']);
  });

  // Review 4, finding 7: a merge counts only as a change the Station saw.
  test('a pull request first read when it was already merged settles nothing, then or later', async () => {
    const h = await setup();
    h.link('chat', 'a');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    await h.tick();
    expect(h.settled()).toEqual({});
    // No merge was seen, so nothing was evaluated and no preview was read.
    expect(h.evaluate).not.toHaveBeenCalled();
    expect(h.previewFileReads()).toBe(0);
  });

  test('a merged pull request whose record was dropped and made again does not settle the chat a person reopened', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['chat']);
    // The person reopens the chat. The link stays.
    expect(h.work.reopen(['chat'], OPERATOR)).toBe(true);

    // Fifteen days on, the poller drops the closed claim and its record.
    await h.tick(15 * DAY);
    expect(h.feedback.claim(key('a'))).toBeUndefined();
    expect(h.feedback.observation(key('a'))).toBeUndefined();
    // The same pull request, still linked, is claimed again and read.
    h.feedback.writeClaim({
      prKey: key('a'),
      identity: pr('a'),
      conversationId: 'chat',
      settings: ON,
      enabledBy: 'owner',
      now: new Date(h.world.now).toISOString(),
    });
    const before = h.reads.length;
    await h.tick();
    await h.tick();
    expect(h.reads.slice(before)).toContain('a');
    expect(h.feedback.observation(key('a'))?.observation.state).toBe('MERGED');
    expect(h.settled()).toEqual({});
    expect(h.evaluate).toHaveBeenCalledTimes(1);
  });

  // Review 5, finding 7, as decided: the preview's value at the evaluation
  // decides. A merge is acted on only in the poll that first stores it.
  test('a merge stored in a poll that ends with agent feedback off is never acted on later: not when agent feedback is turned on, not on a re-read, not when another chat settles, not after its record was dropped and made again', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    await h.linkAndRead('other', 'b');
    await h.agentFeedbackSetting(false);
    h.forgetPreviewReads();
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    // Poll N: the merge was passed on, the preview file read once, and the
    // list dropped.
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.previewFileReads()).toBe(1);
    expect(h.file()).toBeUndefined();

    await h.agentFeedbackSetting(true);
    h.forgetPreviewReads();
    // Poll N+1 and a later re-read of the same pull request: no transition
    // is appended, so nothing is passed on and no preview file is read.
    const before = h.reads.length;
    await h.tick();
    await h.tick();
    expect(h.reads.slice(before).filter((ref) => ref === 'a')).toHaveLength(2);
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.previewFileReads()).toBe(0);
    expect(h.settled()).toEqual({});

    // Another chat's pull request merges: only that chat is passed on and
    // settled. Nothing was kept from the dropped list.
    h.world.forge.set('b', 'MERGED');
    await h.tick();
    expect(h.evaluate).toHaveBeenLastCalledWith([
      { prKey: key('b'), conversationIds: ['other'] },
    ]);
    expect(Object.keys(h.settled())).toEqual(['other']);

    // Its record dropped and made again, the first is still not acted on.
    await h.tick(15 * DAY);
    h.feedback.writeClaim({
      prKey: key('a'),
      identity: pr('a'),
      conversationId: 'chat',
      settings: ON,
      enabledBy: 'owner',
      now: new Date(h.world.now).toISOString(),
    });
    await h.tick();
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['other']);
    expect(h.evaluate).toHaveBeenCalledTimes(2);
  });

  test('a merge stored with agent feedback off, agent feedback turned on before that poll’s evaluation: the chat is settled, with exactly one read of the preview file', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    await h.agentFeedbackSetting(false);
    h.world.forge.set('a', 'MERGED');
    // Delivery is held; meanwhile the preview is switched on in Settings.
    h.duringNextDelivery(async () => {
      expect(h.feedback.observation(key('a'))?.observation.state).toBe(
        'MERGED',
      );
      await h.agentFeedbackSetting(true);
      h.forgetPreviewReads();
    });
    await h.tick();
    // There is one read, after the deliveries, and it decides.
    expect(h.previewFileReads()).toBe(1);
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.settled()).toEqual({ chat: new Date(h.world.now).toISOString() });
    expect(h.automatic()).toEqual(h.settled());
  });

  test('a pull request already recorded merged, then linked to an open chat, settles nothing on that read or any later one', async () => {
    const h = await setup();
    await h.linkAndRead('first', 'a');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['first']);

    h.link('second', 'a');
    await h.tick();
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['first']);
    expect(h.evaluate).toHaveBeenCalledTimes(1);
  });

  // Review 4, finding 8: the report names the chats.
  test('the report names the chat that claimed the pull request when the merge was stored: a chat linked to it afterwards, before the evaluation, is not looked at', async () => {
    const h = await setup();
    await h.linkAndRead('first', 'a');
    h.world.forge.set('a', 'MERGED');
    // After the poller stored the merge and before it passes it on, the
    // same pull request is linked to a second, idle chat of the operator's.
    h.duringNextDelivery(() => {
      h.world.links.set('second', ['a']);
    });
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledWith([
      { prKey: key('a'), conversationIds: ['first'] },
    ]);
    expect(h.world.links.get('second')).toEqual(['a']);
    expect(Object.keys(h.settled())).toEqual(['first']);
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['first']);
  });

  test('a chat linked to a pull request another chat claimed is not looked at when it merges, though every one of its links is then merged', async () => {
    const h = await setup();
    await h.linkAndRead('first', 'a');
    await h.linkAndRead('other', 'z');
    // The other chat is also linked to `a`, which `first` claimed.
    h.link('other', 'a');
    h.world.forge.set('z', 'MERGED');
    await h.tick();
    expect(h.settled()).toEqual({});
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(h.evaluate).toHaveBeenLastCalledWith([
      { prKey: key('a'), conversationIds: ['first'] },
    ]);
    // Every link of `other` is merged and it is quiet, and it stays open:
    // the pull request it claimed merged earlier, when `a` was still open.
    expect(Object.keys(h.settled())).toEqual(['first']);
  });

  // Review 5, finding 6: the chat named is the one that holds the claim when
  // the merge is stored, not the one that held it when the read began.
  test.each([
    ['is linked to nothing else and is quiet: it is settled', true],
    ['is not linked to the pull request: it is left open', false],
  ])(
    'a claim moved to another chat while the forge read is on its way: the former claimant is not settled, and the new one %s',
    async (_name, linked) => {
      const h = await setup();
      await h.linkAndRead('a', 'p');
      h.world.forge.set('p', 'MERGED');
      const release = h.holdNextRead();
      // The earlier poll already read this pull request once. Wait for the
      // read this poll makes: only then is the forge request under way.
      const readsBefore = h.reads.length;
      const poll = h.tick();
      await vi.waitFor(() => expect(h.reads.slice(readsBefore)).toEqual(['p']));
      expect(h.feedback.claim(key('p'))?.conversationId).toBe('a');
      // While the forge is answering, chat B takes the claim. The pull
      // request stays linked to A, which is idle and the operator's own.
      if (linked) h.world.links.set('b', ['p']);
      h.feedback.writeClaim({
        prKey: key('p'),
        identity: pr('p'),
        conversationId: 'b',
        settings: ON,
        enabledBy: 'owner',
        now: new Date(h.world.now).toISOString(),
      });
      release();
      await poll;
      expect(h.feedback.observation(key('p'))?.observation.state).toBe(
        'MERGED',
      );
      expect(h.world.links.get('a')).toEqual(['p']);
      expect(h.evaluate).toHaveBeenCalledWith([
        { prKey: key('p'), conversationIds: ['b'] },
      ]);
      expect(Object.keys(h.settled())).toEqual(linked ? ['b'] : []);
      // A later read of the merged pull request changes nothing.
      await h.tick();
      expect(Object.keys(h.settled())).toEqual(linked ? ['b'] : []);
    },
  );

  test('a claim deleted while the forge read is on its way takes its stored observation with it: nothing is reported', async () => {
    const h = await setup();
    await h.linkAndRead('a', 'p');
    h.world.forge.set('p', 'MERGED');
    const release = h.holdNextRead();
    const readsBefore = h.reads.length;
    const poll = h.tick();
    await vi.waitFor(() => expect(h.reads.slice(readsBefore)).toEqual(['p']));
    h.feedback.deleteClaim(key('p'));
    release();
    await poll;
    expect(h.evaluate).not.toHaveBeenCalled();
    expect(h.settled()).toEqual({});
  });

  test('a named chat is decided on what is true when it is evaluated: unlinked in between, it is left open', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.world.forge.set('a', 'MERGED');
    h.duringNextDelivery(() => {
      h.world.links.set('chat', []);
    });
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.settled()).toEqual({});
  });

  // The quiet check is made at the evaluation, right after the poll's
  // deliveries, and that is intended: it is the state a person would see.
  test('a chat busy when the merge was stored and quiet when it is evaluated is settled; one that became busy in between is not', async () => {
    const h = await setup();
    await h.linkAndRead('was-busy', 'a');
    await h.linkAndRead('became-busy', 'b');
    h.world.busy.add('was-busy');
    h.world.forge.set('a', 'MERGED');
    h.world.forge.set('b', 'MERGED');
    h.duringNextDelivery(() => {
      h.world.busy.delete('was-busy');
      h.world.busy.add('became-busy');
    });
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['was-busy']);
    // That merge is not looked at again once the other chat is quiet.
    h.world.busy.clear();
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['was-busy']);
  });

  test('two chats share a pull request: the one that claimed it is decided when it merges, the other when its own claimed pull request merges', async () => {
    const h = await setup();
    h.link('only-shared', 'shared');
    h.link('shared-and-open', 'shared', 'open');
    // Linked to the shared one alone, and not the chat that claimed it.
    h.link('linked-only', 'shared');
    await h.tick();
    h.world.forge.set('shared', 'MERGED');
    await h.tick();
    expect(Object.keys(h.settled())).toEqual(['only-shared']);
    // The other chat settles when the pull request it claimed merges.
    h.world.forge.set('open', 'MERGED');
    await h.tick();
    expect(Object.keys(h.settled()).sort()).toEqual([
      'only-shared',
      'shared-and-open',
    ]);
  });

  test('a chat recorded to another person is never settled', async () => {
    const h = await setup();
    await h.linkAndRead('theirs', 'a');
    h.world.othersChats.add('theirs');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.settled()).toEqual({});
    expect(h.file()).toBeUndefined();
  });

  test('a chat with a turn running or something owed is left open, and that merge does not settle it later', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.world.busy.add('chat');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.settled()).toEqual({});
    h.world.busy.clear();
    await h.tick();
    expect(h.settled()).toEqual({});
  });

  test('a chat the person already settled keeps their record and gets no automatic mark', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.work.set(OPERATOR, 'chat', true, '2026-11-30T00:00:00.000Z');
    const before = h.file();
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.file()).toBe(before);
    expect(h.automatic()).toEqual({});
  });

  test('a pull request unlinked before it merges settles nothing', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a', 'b');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    // The person removes the open one; nothing merged at that moment.
    h.world.links.set('chat', ['a']);
    await h.tick();
    await h.tick();
    expect(h.settled()).toEqual({});
  });
});

describe('with a preview off the poller is the one without this feature', () => {
  test('the same reads and the same deliveries as with no hook installed, and no file', async () => {
    const script = async (h: Awaited<ReturnType<typeof setup>>) => {
      await h.linkAndRead('chat', 'a', 'b');
      h.world.forge.set('a', 'MERGED');
      await h.tick();
      h.world.forge.set('b', 'MERGED');
      const summary = await h.tick();
      await h.tick();
      return summary;
    };
    const off = await setup();
    await off.agentFeedbackSetting(false);
    const without = await setup({ hook: 'absent' });
    expect(await script(off)).toEqual(await script(without));
    // Request for request, and delivery for delivery.
    expect(off.reads).toEqual(without.reads);
    expect(off.deliver.mock.calls).toEqual(without.deliver.mock.calls);
    expect(off.file()).toBeUndefined();
    expect(off.feedback.allClaims()).toEqual(without.feedback.allClaims());
    // The merges were passed on, after the deliveries, and discarded.
    expect(off.evaluate).toHaveBeenCalledTimes(2);
  });

  test('with it on the poller makes the same forge requests as without it', async () => {
    const script = async (h: Awaited<ReturnType<typeof setup>>) => {
      await h.linkAndRead('chat', 'a', 'b');
      h.world.forge.set('a', 'MERGED');
      h.world.forge.set('b', 'MERGED');
      await h.tick();
      await h.tick();
    };
    const on = await setup();
    const without = await setup({ hook: 'absent' });
    await script(on);
    await script(without);
    expect(Object.keys(on.settled())).toEqual(['chat']);
    expect(on.reads).toEqual(without.reads);
  });

  test('a merge stored with agent feedback on, agent feedback turned off before that poll’s evaluation: nothing is settled and nothing is kept', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.world.forge.set('a', 'MERGED');
    h.duringNextDelivery(async () => {
      await h.agentFeedbackSetting(false);
      h.forgetPreviewReads();
    });
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.previewFileReads()).toBe(1);
    expect(h.file()).toBeUndefined();
    // Turned on again, that merge is not seen a second time: a re-read
    // appends no transition, and nothing was kept from the dropped list.
    await h.agentFeedbackSetting(true);
    await h.tick();
    await h.tick();
    expect(h.evaluate).toHaveBeenCalledTimes(1);
    expect(h.settled()).toEqual({});
  });
});

// Review 4, finding 9: nothing of this feature is in the poller's read path.
describe('nothing the feature does reaches feedback', () => {
  test('in a poll that sees no merge nothing is passed on and the preview file is not read', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a', 'b');
    h.forgetPreviewReads();
    h.order.length = 0;
    await h.tick();
    h.world.forge.set('a', 'CLOSED');
    await h.tick();
    expect(h.reads.length).toBeGreaterThan(4);
    expect(h.evaluate).not.toHaveBeenCalled();
    expect(h.previewFileReads()).toBe(0);
    expect(h.order.filter((step) => !/^(read|deliver) /.test(step))).toEqual(
      [],
    );
  });

  test('an empty list reads no preview file and decides nothing', async () => {
    const h = await setup();
    h.forgetPreviewReads();
    h.evaluate([]);
    expect(h.previewFileReads()).toBe(0);
    expect(h.file()).toBeUndefined();
  });

  // Review 5, finding 7: the count is of real reads of the preview file.
  test('in a poll that sees merges the preview file is read exactly once, after every read and every delivery of that poll', async () => {
    const h = await setup();
    await h.linkAndRead('one', 'a');
    await h.linkAndRead('two', 'b');
    h.world.forge.set('a', 'MERGED');
    h.world.forge.set('b', 'MERGED');
    h.order.length = 0;
    h.forgetPreviewReads();
    await h.tick();
    const passedOn = h.order.indexOf('evaluate');
    expect(h.order.slice(0, passedOn).sort()).toEqual([
      'deliver one',
      'deliver two',
      'read a',
      'read b',
    ]);
    expect(h.order.slice(passedOn)).toEqual(['evaluate', 'preview file read']);
    expect(h.previewFileReads()).toBe(1);
    expect(Object.keys(h.settled()).sort()).toEqual(['one', 'two']);
  });

  test.each([
    [
      'the hook throws',
      (h: Awaited<ReturnType<typeof setup>>) => {
        h.evaluate.mockImplementation(() => {
          throw new Error('hook failed');
        });
        return {
          reached: () => {
            expect(h.evaluate).toHaveBeenCalledTimes(1);
            expect(h.pollerWarn).toHaveBeenCalledWith(
              'Merged pull requests were not passed on',
              { error: 'hook failed' },
            );
          },
        };
      },
    ],
    [
      'the preview file cannot be read',
      (h: Awaited<ReturnType<typeof setup>>) => {
        // Not JSON: the registry's store refuses it.
        writeFileSync(h.previewFile, '{ not json');
        h.forgetPreviewReads();
        return {
          reached: () => {
            expect(h.previewFileReads()).toBe(1);
            expect(h.warn).toHaveBeenCalledWith(
              'The settle-when-merged previews were not read',
              { error: expect.stringContaining('corrupt JSON') },
            );
          },
        };
      },
    ],
    [
      'the decision throws',
      (h: Awaited<ReturnType<typeof setup>>) => {
        const read = vi.spyOn(h.work, 'read').mockImplementation(() => {
          throw new Error('settled records unreadable');
        });
        return {
          reached: () => {
            expect(read).toHaveBeenCalled();
            expect(h.warn).toHaveBeenCalledWith(
              'A chat was not settled when its work merged',
              { conversationId: 'chat', error: 'settled records unreadable' },
            );
            read.mockRestore();
          },
        };
      },
    ],
  ])(
    '%s: the failure is reached, and the poll, its reads and its deliveries are unchanged',
    async (_name, fail) => {
      const script = async (h: Awaited<ReturnType<typeof setup>>) => {
        await h.linkAndRead('chat', 'a');
        h.world.forge.set('a', 'MERGED');
        const summary = await h.tick();
        await h.tick();
        return summary;
      };
      const broken = await setup();
      const failure = fail(broken);
      const without = await setup({ hook: 'absent' });
      const summary = await script(broken);
      // The injected failure happened; only then is "unchanged" a finding.
      failure.reached();
      expect(summary).toEqual(await script(without));
      expect(broken.reads).toEqual(without.reads);
      expect(broken.deliver.mock.calls).toEqual(without.deliver.mock.calls);
      expect(broken.feedback.allClaims()).toEqual(without.feedback.allClaims());
      expect(broken.settled()).toEqual({});
    },
  );

  test('a refresh at a turn’s end passes on the merge it saw, after its delivery', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.world.forge.set('a', 'MERGED');
    h.world.now += 7 * HOUR;
    h.order.length = 0;
    h.forgetPreviewReads();
    await h.poller.refresh('chat');
    expect(h.order).toEqual([
      'read a',
      'deliver chat',
      'evaluate',
      'preview file read',
    ]);
    expect(Object.keys(h.settled())).toEqual(['chat']);
  });
});

describe('the settled record and its mark are one write', () => {
  test('a write that fails leaves neither', async () => {
    const h = await setup();
    await h.linkAndRead('chat', 'a');
    h.work.set(OPERATOR, 'earlier', true, '2026-11-30T00:00:00.000Z');
    const before = h.file();
    const write = vi
      .spyOn(JsonFileStore.prototype, 'write')
      .mockImplementation(() => {
        throw new Error('disk full');
      });
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    // One attempt, of one file.
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
    expect(h.file()).toBe(before);
    expect(h.settled()).toEqual({ earlier: '2026-11-30T00:00:00.000Z' });
    expect(h.automatic()).toEqual({});
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  test('the write itself rechecks that the chat is not settled, and then writes nothing', () => {
    const directory = temp('work-state-recheck-');
    const store = new ConversationWorkStateStore(directory);
    store.set(OPERATOR, 'chat', true, '2026-11-30T00:00:00.000Z');
    const read = () =>
      readFileSync(join(directory, 'conversation-work-state.json'), 'utf8');
    const before = read();
    expect(
      store.settleAutomatically(OPERATOR, 'chat', '2026-12-01T00:00:00.000Z'),
    ).toBe(false);
    expect(read()).toBe(before);
    // Another person's record of the same chat does not stand in for it.
    expect(
      store.settleAutomatically(
        'human:other',
        'chat',
        '2026-12-01T00:00:00.000Z',
      ),
    ).toBe(true);
    expect(store.read(OPERATOR)).toEqual({ chat: '2026-11-30T00:00:00.000Z' });
    expect(store.readAutoSettled(OPERATOR)).toEqual({});
  });

  // Review 6: the footer tells an automatic settle from one made by hand by
  // comparing two times. Equal times must not be enough: the mark itself
  // goes when a person reopens or settles the chat.
  test.each([
    [
      'Reopen through the route',
      (store: ConversationWorkStateStore) =>
        store.set(OPERATOR, 'chat', false, '2026-12-01T10:00:00.000Z'),
    ],
    [
      'the reopen a new message causes',
      (store: ConversationWorkStateStore) => {
        store.reopen(['chat']);
      },
    ],
    [
      'the reopen of one person’s record',
      (store: ConversationWorkStateStore) => {
        store.reopen(['chat'], OPERATOR);
      },
    ],
  ])(
    'an automatic settle, %s, then a settle by hand at the very same time: the read carries no automatic mark',
    (_name, reopen) => {
      const directory = temp('work-state-manual-');
      const store = new ConversationWorkStateStore(directory);
      const at = '2026-12-01T10:00:00.000Z';
      const fileOf = () =>
        JSON.parse(
          readFileSync(join(directory, 'conversation-work-state.json'), 'utf8'),
        );
      const write = vi.spyOn(JsonFileStore.prototype, 'write');
      expect(store.settleAutomatically(OPERATOR, 'chat', at)).toBe(true);
      expect(store.readAutoSettled(OPERATOR)).toEqual({ chat: at });

      // Reopened: the mark went in the one write that removed the record.
      write.mockClear();
      reopen(store);
      expect(write).toHaveBeenCalledTimes(1);
      expect(store.read(OPERATOR)).toEqual({});
      expect(store.readAutoSettled(OPERATOR)).toEqual({});
      expect(fileOf().autoSettled).toBeUndefined();

      // Settled by hand, with the clock reading what it read then.
      store.set(OPERATOR, 'chat', true, at);
      expect(store.read(OPERATOR)).toEqual({ chat: at });
      expect(store.readAutoSettled(OPERATOR)).toEqual({});
    },
  );

  test('a settle by hand of a chat that still has an automatic mark removes the mark in its own write', () => {
    const directory = temp('work-state-manual-mark-');
    const at = '2026-12-01T10:00:00.000Z';
    // A file a Station wrote before marks were removed on Reopen: the chat
    // was settled automatically and reopened, and its mark stayed behind.
    writeFileSync(
      join(directory, 'conversation-work-state.json'),
      JSON.stringify({
        version: 1,
        settled: { [OPERATOR]: {} },
        autoSettled: { [OPERATOR]: { chat: at, other: at } },
      }),
    );
    const store = new ConversationWorkStateStore(directory);
    const write = vi.spyOn(JsonFileStore.prototype, 'write');
    store.set(OPERATOR, 'chat', true, at);
    expect(write).toHaveBeenCalledTimes(1);
    expect(store.read(OPERATOR)).toEqual({ chat: at });
    // Its own mark is gone; another chat's is untouched.
    expect(store.readAutoSettled(OPERATOR)).toEqual({ other: at });
  });

  test('settling writes both in one write, and drops marks whose chat is no longer settled', async () => {
    const h = await setup();
    await h.linkAndRead('first', 'a');
    await h.linkAndRead('second', 'b');
    h.world.forge.set('a', 'MERGED');
    await h.tick();
    // Reopened by hand: its mark goes in that same write.
    h.work.reopen(['first'], OPERATOR);
    expect(h.automatic()).toEqual({});
    const write = vi.spyOn(JsonFileStore.prototype, 'write');
    h.world.forge.set('b', 'MERGED');
    await h.tick();
    expect(write).toHaveBeenCalledTimes(1);
    expect(h.automatic()).toEqual(h.settled());
    expect(Object.keys(h.settled())).toEqual(['second']);
  });
});

describe('settling and reopening by hand store what they store without this feature', () => {
  test('a file that never had an automatic settle is written without the field', () => {
    const directory = temp('work-state-bytes-');
    const store = new ConversationWorkStateStore(directory);
    const read = () =>
      readFileSync(join(directory, 'conversation-work-state.json'), 'utf8');
    store.set('personal:owner', 'chat', true, '2026-12-01T00:00:00.000Z');
    expect(read()).toBe(
      JSON.stringify(
        {
          version: 1,
          settled: { 'personal:owner': { chat: '2026-12-01T00:00:00.000Z' } },
        },
        null,
        2,
      ),
    );
    store.reopen(['chat']);
    expect(read()).toBe(
      JSON.stringify(
        { version: 1, settled: { 'personal:owner': {} } },
        null,
        2,
      ),
    );
    store.set('personal:owner', 'gone', true, '2026-12-01T00:00:00.000Z');
    store.forget(['gone']);
    expect(read()).toBe(
      JSON.stringify(
        { version: 1, settled: { 'personal:owner': {} } },
        null,
        2,
      ),
    );
  });

  test('a settle or a Reopen by hand of one chat leaves every other chat’s mark as it found it', () => {
    const directory = temp('work-state-carry-');
    const store = new ConversationWorkStateStore(directory);
    store.settleAutomatically(
      'personal:owner',
      'auto',
      '2026-12-01T00:00:00.000Z',
    );
    const marks = { 'personal:owner': { auto: '2026-12-01T00:00:00.000Z' } };
    const autoSettled = () =>
      JSON.parse(
        readFileSync(join(directory, 'conversation-work-state.json'), 'utf8'),
      ).autoSettled;
    store.set('personal:owner', 'hand', true, '2026-12-02T00:00:00.000Z');
    expect(autoSettled()).toEqual(marks);
    store.reopen(['hand']);
    expect(autoSettled()).toEqual(marks);
    store.set('personal:owner', 'hand', true, '2026-12-03T00:00:00.000Z');
    store.forget(['hand']);
    expect(autoSettled()).toEqual(marks);
    // Another person's settle of the same chat leaves the operator's mark.
    store.set('human:other', 'auto', true, '2026-12-04T00:00:00.000Z');
    store.reopen(['auto'], 'human:other');
    expect(autoSettled()).toEqual(marks);
  });
});
