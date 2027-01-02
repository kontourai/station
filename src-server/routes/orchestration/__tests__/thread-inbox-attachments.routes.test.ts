import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { TurnIdempotencySettledError } from '@kontourai/monument';
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { describe, expect, test, vi } from 'vitest';
import { AttachmentInputUnsupportedError } from '../../../providers/adapter-shape.js';
import {
  AttachmentBlobStore,
  AttachmentRefusedError,
} from '../../../services/orchestration/attachment-blob-store.js';
import { runSessionStartWithBoundary } from '../../../services/orchestration/session-turn-boundary-binding.js';
import {
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER,
  READ_ONLY_READER,
  READER,
} from './helpers/thread-inbox-harness.js';

const station = createInboxHarness();

const NOTE = {
  kind: 'file' as const,
  name: 'notes.txt',
  mimeType: 'text/plain' as const,
  size: 2,
  dataUrl: 'data:text/plain;base64,aGk=',
};
const MAP = {
  kind: 'image' as const,
  name: 'map.png',
  mimeType: 'image/png' as const,
  size: 68,
  dataUrl:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2foAAAAASUVORK5CYII=',
};
const NOTE_BLOB = `sha256-${createHash('sha256').update('hi').digest('hex')}`;

async function entries(world: ReturnType<typeof station>) {
  const listed = await world.listInbox();
  expect(listed.status).toBe(200);
  return (
    (await listed.json()) as { data: { entries: ConversationInboxEntry[] } }
  ).data.entries;
}

function resend(
  world: ReturnType<typeof station>,
  key: string,
  previous: string,
  message = previous,
) {
  return world.app.request(
    `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/inbox`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'resend', key, previous, message }),
    },
  );
}

describe('a busy follow-up holds its files (followUpAttachments)', () => {
  test('an inline file waits with the message, is listed as a descriptor only, and is sent with it', async () => {
    const world = station({ queuedFiles: true });
    await world.busy();
    const queued = await world.send('with-file', 'review this', {
      whenBusy: 'queue',
      attachments: [NOTE],
    });
    expect(queued.status, await queued.clone().text()).toBe(202);
    const receipt = (await queued.json()) as {
      data: { entry: ConversationInboxEntry };
    };
    const descriptor = {
      kind: NOTE.kind,
      name: NOTE.name,
      mimeType: NOTE.mimeType,
      size: NOTE.size,
    };
    expect(receipt.data.entry.attachments).toEqual([descriptor]);
    const [listed] = await entries(world);
    expect(listed?.attachments).toEqual([descriptor]);
    // Neither the bytes nor their address leave the Station in a listing.
    expect(JSON.stringify(listed)).not.toContain('base64');
    expect(JSON.stringify(listed)).not.toContain('sha256-');
    expect(world.prompts()).toEqual(['read the file']);

    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual(['read the file', 'review this']),
    );
    expect(world.adapter.turns.at(-1)?.attachments).toEqual([NOTE]);
    await eventually(async () =>
      expect(await world.lookup('with-file')).toBe('started'),
    );
  });

  test('a staged file is bound to the held entry and sent with it; its stage is spent', async () => {
    const world = station({ queuedFiles: true, stagedAttachments: true });
    await world.busy();
    const owner = { principalId: OWNER };
    const stage = (clientAttachmentId: string) => {
      const prepared = world.staging.prepare(owner, {
        clientAttachmentId,
        kind: NOTE.kind,
        name: NOTE.name,
        mimeType: NOTE.mimeType,
        size: NOTE.size,
      });
      return world.staging.upload(
        prepared.stageId,
        prepared.uploadGrant,
        NOTE.dataUrl,
      );
    };
    const reference = stage('chip-1');
    const queued = await world.send('staged-file', 'and this one', {
      whenBusy: 'queue',
      attachmentRefs: [reference],
    });
    expect(queued.status, await queued.clone().text()).toBe(202);
    const replay = await world.send('staged-file', 'and this one', {
      whenBusy: 'queue',
      attachmentRefs: [reference],
    });
    expect(replay.status, await replay.clone().text()).toBe(202);
    expect(await replay.json()).toMatchObject({
      data: { entry: { clientTurnId: 'staged-file', state: 'queued' } },
    });
    const replacement = stage('same-content-new-chip');
    const conflict = await world.send('staged-file', 'and this one', {
      whenBusy: 'queue',
      attachmentRefs: [replacement],
    });
    expect(conflict.status, await conflict.clone().text()).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
    expect(world.staging.reconcile(owner, [replacement.stageId])).toMatchObject(
      [{ state: 'complete', reference: replacement }],
    );
    // Accepted for the held entry: the same chips cannot start another turn.
    const reused = await world.send('other-key', 'again', {
      whenBusy: 'queue',
      attachmentRefs: [reference],
    });
    expect(reused.status).not.toBe(202);
    expect((await entries(world)).map((entry) => entry.clientTurnId)).toEqual([
      'staged-file',
    ]);
    const cancelledRef = stage('cancelled-chip');
    expect(
      (
        await world.send('cancelled-file', 'do not send this', {
          whenBusy: 'queue',
          attachmentRefs: [cancelledRef],
        })
      ).status,
    ).toBe(202);
    expect((await world.cancel('cancelled-file')).status).toBe(200);
    const cancelledRetry = await world.send(
      'cancelled-file',
      'do not send this',
      {
        whenBusy: 'queue',
        attachmentRefs: [replacement],
      },
    );
    expect(cancelledRetry.status, await cancelledRetry.clone().text()).toBe(
      409,
    );
    expect(await cancelledRetry.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
    expect(
      world.staging.bindAndHydrate(
        owner,
        [replacement],
        { threadId: CONVERSATION, clientTurnId: 'fresh-key' },
        { inspectOnly: true },
      ),
    ).toEqual([NOTE]);

    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual(['read the file', 'and this one']),
    );
    expect(world.adapter.turns.at(-1)?.attachments).toEqual([NOTE]);
    await eventually(async () =>
      expect(await world.lookup('staged-file')).toBe('started'),
    );
    const placedReplay = await world.send('staged-file', 'and this one', {
      whenBusy: 'queue',
      attachmentRefs: [reference],
    });
    expect(placedReplay.status, await placedReplay.clone().text()).toBe(200);
    expect(world.prompts()).toEqual(['read the file', 'and this one']);
  });

  // Reading a chat is not continuing it: someone who may read the chat but
  // not change it has nothing stored for it, no file and no waiting message,
  // and nothing is sent.
  test('a reader who may not change the chat stores nothing: no file, no waiting message', async () => {
    const world = station({ queuedFiles: true });
    await world.busy();
    const refused = await world.as(READ_ONLY_READER, () =>
      world.send('reader-file', 'store this for me', {
        whenBusy: 'queue',
        attachments: [NOTE],
      }),
    );
    expect(refused.status).not.toBe(202);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const blob = join(
      world.root,
      'attachments',
      NOTE_BLOB.slice('sha256-'.length, 'sha256-'.length + 2),
      NOTE_BLOB.slice('sha256-'.length),
    );
    expect(existsSync(blob)).toBe(false);
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
    expect(world.prompts()).toEqual(['read the file']);
  });

  test('a file gone from the blob store refuses the entry; the message is never sent without it', async () => {
    const world = station({ queuedFiles: true });
    await world.busy();
    const queued = await world.send('lost-file', 'needs the file', {
      whenBusy: 'queue',
      attachments: [NOTE],
    });
    expect(queued.status, await queued.clone().text()).toBe(202);
    const blob = join(
      world.root,
      'attachments',
      NOTE_BLOB.slice('sha256-'.length, 'sha256-'.length + 2),
      NOTE_BLOB.slice('sha256-'.length),
    );
    expect(existsSync(blob)).toBe(true);
    rmSync(blob);

    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(async () =>
      expect((await entries(world))[0]).toMatchObject({
        clientTurnId: 'lost-file',
        state: 'refused',
        reasonCode: 'attachment_unavailable',
      }),
    );
    const failed = await resend(world, 'lost-file', 'needs the file');
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({
      code: 'attachment_unavailable',
      error: expect.stringContaining(NOTE.name),
    });
    expect(await entries(world)).toMatchObject([
      { state: 'refused', message: 'needs the file' },
    ]);
    expect(world.prompts()).toEqual(['read the file']);
  });

  test('a waiting message behind an earlier unconfirmed start stops at once and keeps its file', async () => {
    const world = station({
      queuedFiles: true,
      modelPerTurn: false,
      birth: 'before',
    });
    await world.busy();
    expect(
      (
        await world.send('waiting', 'Check the chart', {
          whenBusy: 'queue',
          attachments: [NOTE],
        })
      ).status,
    ).toBe(202);
    world.inbox.stop();
    await world.inbox.idle();
    const root = world.service.currentConversationSessionId(CONVERSATION);
    world.adapter.complete();
    await eventually(() =>
      expect(world.service.hasActiveTurn(root)).toBe(false),
    );
    const child = await world.service.resolveConversationContinuation(
      CONVERSATION,
      INTERNAL_SESSION_READ_SCOPE,
      { provider: 'claude', modelOverride: 'opus' },
    );
    expect(child.sessionId).not.toBe(root);
    await expect(
      runSessionStartWithBoundary(
        world.store.sessionTurnBoundaryAuthority(),
        child.sessionId,
        async () => {
          throw new Error('Lost the previous start response');
        },
      ),
    ).rejects.toMatchObject({ failurePhase: 'indeterminate' });
    const after = station({
      queuedFiles: true,
      modelPerTurn: false,
      root: world.root,
      birth: 'after',
    });
    // EventStore has recovered the start before the first inbox drive.
    // The later interrupted-turn consumer cannot claim a session start.
    expect(after.store.hasUnconfirmedSessionStart(child.sessionId)).toBe(true);
    expect(
      after.store
        .takeInterruptedTurnBoundaries()
        .some((row) => row.threadId === child.sessionId),
    ).toBe(false);
    expect(after.inbox.entry(CONVERSATION, 'waiting')?.state).toBe('queued');
    await after.inbox.reconcile();
    await after.inbox.idle();
    expect(after.store.hasUnconfirmedSessionStart(child.sessionId)).toBe(true);
    expect(await entries(after)).toMatchObject([
      {
        state: 'refused',
        reasonCode: 'conversation_start_unconfirmed',
        message: 'Check the chart',
        attachments: [{ name: 'notes.txt' }],
      },
    ]);
    expect((await entries(after))[0]?.canResend).not.toBe(true);
    expect((await resend(after, 'waiting', 'Check the chart')).status).toBe(
      409,
    );
    expect(after.store.readAttachmentBlob(NOTE_BLOB)?.length).toBe(2);
    expect(after.adapter.starts).toHaveLength(0);
    expect(after.prompts()).toEqual([]);
  });

  test('two windows resend a refused message with its files once, at the tail, even after a lost response and restart', async () => {
    const world = station({
      queuedFiles: true,
      placementRefusal: ({ clientTurnId }) =>
        clientTurnId === 'old'
          ? { reasonCode: 'engine_disabled', reason: 'Off' }
          : undefined,
    });
    await world.busy();
    expect(
      (
        await world.send('old', 'check', {
          whenBusy: 'queue',
          attachments: [NOTE],
        })
      ).status,
    ).toBe(202);
    world.adapter.complete();
    await eventually(async () =>
      expect((await entries(world))[0]).toMatchObject({
        state: 'refused',
        canResend: true,
      }),
    );
    const retry = () => resend(world, 'old', 'check', 'check again');
    expect((await world.as(READER, retry)).status).toBe(409);
    expect((await world.send('another', 'working')).status).toBe(200);
    expect(
      (await world.send('ahead', 'ahead', { whenBusy: 'queue' })).status,
    ).toBe(202);
    const [first, second] = await Promise.all([retry(), retry()]);
    expect(first.status, await first.clone().text()).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.json()).toEqual(await second.json());
    expect((await resend(world, 'old', 'check', 'different')).status).toBe(409);
    expect(await entries(world)).toMatchObject([
      { state: 'cancelled' },
      { message: 'ahead', position: 1 },
      {
        message: 'check again',
        position: 2,
        attachments: [{ name: NOTE.name }],
      },
    ]);
    world.inbox.stop();
    await world.inbox.idle();
    const restarted = station({
      root: world.root,
      birth: 'retry-restart',
      queuedFiles: true,
    });
    expect(
      (await resend(restarted, 'old', 'check', 'check again')).status,
    ).toBe(200);
    const stale = await restarted.send('old', 'check', {
      whenBusy: 'queue',
      attachments: [NOTE],
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: expect.stringContaining('replaced'),
    });
    expect(
      (await entries(restarted)).filter((e) => e.message === 'check again'),
    ).toHaveLength(1);
    world.adapter.holdTurns = false;
    world.adapter.complete();
    const pump = world.makeInbox();
    pump.start();
    try {
      await pump.reconcile();
      await eventually(() =>
        expect(world.prompts()).toEqual([
          'read the file',
          'working',
          'ahead',
          'check again',
        ]),
      );
      expect(world.adapter.turns.at(-1)?.attachments).toEqual([NOTE]);
    } finally {
      pump.stop();
      await pump.idle();
    }
  });

  async function refusedByAdapter() {
    const world = station({ queuedFiles: true, birth: 'before' });
    await world.busy();
    expect(
      (
        await world.send('original', 'read the map', {
          whenBusy: 'queue',
          attachments: [NOTE],
        })
      ).status,
    ).toBe(202);
    // Unlike a placement veto, this refusal settles a real turn claim.
    vi.spyOn(world.adapter, 'sendTurn').mockRejectedValueOnce(
      new AttachmentInputUnsupportedError('This model cannot take files.'),
    );
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(async () =>
      expect((await entries(world))[0]).toMatchObject({
        clientTurnId: 'original',
        state: 'refused',
        reasonCode: 'attachment_input_unsupported',
      }),
    );
    expect(() =>
      world.service.inspectTurnDelivery(
        CONVERSATION,
        'original',
        INTERNAL_SESSION_READ_SCOPE,
      ),
    ).toThrow(/definitively refused/);
    return world;
  }

  test.each([false, true])(
    'two presses after a real refusal send one replacement with the retained file (restart=%s)',
    async (restart) => {
      const first = await refusedByAdapter();
      if (restart) {
        first.inbox.stop();
        await first.inbox.idle();
      }
      const world = restart
        ? station({ root: first.root, queuedFiles: true, birth: 'after' })
        : first;
      world.adapter.turnPrefix = 'again-';
      const submit = () =>
        resend(world, 'original', 'read the map', 'check the ferry');
      const [left, right] = await Promise.all([submit(), submit()]);
      expect(left.status, await left.clone().text()).toBe(200);
      expect(right.status).toBe(200);
      expect(await left.json()).toEqual(await right.json());
      await eventually(async () =>
        expect(await entries(world)).toMatchObject([
          { state: 'cancelled' },
          { state: 'sent', message: 'check the ferry' },
        ]),
      );
      await world.inbox.idle();
      expect(
        world.adapter.turns.filter((t) => t.input.endsWith('check the ferry')),
      ).toMatchObject([{ attachments: [NOTE] }]);
    },
  );

  test('Send again after a real refusal names a missing file and preserves the original', async () => {
    const world = await refusedByAdapter();
    const digest = NOTE_BLOB.slice('sha256-'.length);
    rmSync(join(world.root, 'attachments', digest.slice(0, 2), digest));
    const result = await resend(world, 'original', 'read the map');
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({
      code: 'attachment_unavailable',
      error: expect.stringContaining(NOTE.name),
    });
    expect(await entries(world)).toMatchObject([
      { state: 'refused', message: 'read the map' },
    ]);
    expect(world.prompts()).toEqual(['read the file']);
  });

  test.each(['cancelled', 'unreadable', 'already settled for the replacement'])(
    'Send again reports a conflict when the claim is %s',
    async (status) => {
      const world = await refusedByAdapter();
      const inspect = world.service.inspectTurnDelivery.bind(world.service);
      vi.spyOn(world.service, 'inspectTurnDelivery').mockImplementation(
        (...args) => {
          if (status === 'unreadable') throw new Error('ledger unavailable');
          if (status === 'cancelled')
            throw new TurnIdempotencySettledError('cancelled');
          if (args[1] !== 'original')
            throw new TurnIdempotencySettledError('definitively-refused');
          return inspect(...args);
        },
      );
      expect((await resend(world, 'original', 'read the map')).status).toBe(
        409,
      );
      expect(await entries(world)).toMatchObject([{ state: 'refused' }]);
      expect(world.prompts()).toEqual(['read the file']);
    },
  );

  test.each(['started', 'pending', 'unknown'])(
    'a second Session blocks replacement of a refused key when its turn is %s',
    async (status) => {
      const world = await refusedByAdapter();
      const threadId = `${CONVERSATION}:next`;
      const now = new Date().toISOString();
      world.store.reserveNextConversationSession({
        conversationId: CONVERSATION,
        predecessorSessionId: CONVERSATION,
        proposedSessionId: threadId,
        createdAt: now,
      });
      world.store.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      });
      world.store.appendEvent({
        eventId: `${threadId}:started`,
        provider: 'claude',
        threadId,
        sessionId: threadId,
        createdAt: now,
        method: 'session.started',
        metadata: {
          ...world.service.firstStartedMetadataOfThread(CONVERSATION),
          conversationId: CONVERSATION,
          userId: OWNER,
        },
      });
      const original = world.store
        .threadInboxStore()
        .read(CONVERSATION, 'original');
      if (!original) throw new Error('Expected the refused message');
      const { inputDigest } = JSON.parse(original.payload);
      const claim = world.store.createTurnDeduplicator().claim({
        threadId,
        clientTurnId: 'original',
        inputDigest,
      });
      if (claim.kind !== 'owner') throw new Error('Expected the second claim');
      if (status === 'started') claim.claim.resolve('already-sent');
      if (status === 'unknown') claim.claim.retain();
      expect(
        world.service.inspectTurnDelivery(
          CONVERSATION,
          'original',
          INTERNAL_SESSION_READ_SCOPE,
          inputDigest,
          'replace-refused',
        ),
      ).toMatchObject({
        outcome:
          status === 'started'
            ? 'started'
            : status === 'pending'
              ? 'received'
              : 'indeterminate',
        sessionId: threadId,
      });
      expect((await resend(world, 'original', 'read the map')).status).toBe(
        409,
      );
      expect(await entries(world)).toMatchObject([{ state: 'refused' }]);
      expect(world.prompts()).toEqual(['read the file']);
    },
  );

  test('a repeated press cannot restart the replacement after another refusal', async () => {
    const world = station({
      placementRefusal: () => ({
        reasonCode: 'engine_disabled',
        reason: 'Off',
      }),
    });
    await world.busy();
    expect(
      (await world.send('old', 'check', { whenBusy: 'queue' })).status,
    ).toBe(202);
    world.adapter.complete();
    await eventually(async () =>
      expect((await entries(world))[0]?.state).toBe('refused'),
    );
    expect((await resend(world, 'old', 'check')).status).toBe(200);
    await eventually(async () =>
      expect((await entries(world))[1]?.state).toBe('refused'),
    );
    const before = await entries(world);
    expect((await resend(world, 'old', 'check')).status).toBe(200);
    expect(await entries(world)).toEqual(before);
    expect(world.prompts()).toEqual(['read the file']);
  });

  test.each([NOTE, MAP])(
    'a queued $kind the engine cannot take is refused once and the next message goes through',
    async (attachment) => {
      const world = station({ queuedFiles: true });
      await world.busy();
      const first = await world.send('unsupported', 'check the map', {
        whenBusy: 'queue',
        attachments: [attachment],
      });
      const next = await world.send('after', 'check the route', {
        whenBusy: 'queue',
      });
      expect(first.status, await first.clone().text()).toBe(202);
      expect(next.status, await next.clone().text()).toBe(202);

      world.adapter.metadata.capabilities = ['agent-runtime'];
      const dispatch = vi.spyOn(world.service, 'dispatchWithReceipt');
      world.adapter.holdTurns = false;
      world.adapter.complete();
      await eventually(async () =>
        expect(await entries(world)).toMatchObject([
          {
            clientTurnId: 'unsupported',
            state: 'refused',
            reasonCode: 'attachment_input_unsupported',
            reason: "This agent can't take this kind of file.",
            unsupportedAttachmentKinds: [attachment.kind],
            message: 'check the map',
            attachments: [{ name: attachment.name }],
          },
          { clientTurnId: 'after', state: 'sent' },
        ]),
      );
      expect(
        dispatch.mock.calls.filter(
          ([command]) =>
            command.type === 'sendTurn' &&
            command.input.input === 'check the map',
        ),
      ).toHaveLength(1);
      expect(world.prompts()).toEqual(['read the file', 'check the route']);
    },
  );

  test('a mixed refusal keeps both files and identifies only the unsupported kind', async () => {
    const world = station({ queuedFiles: true });
    await world.busy();
    const queued = await world.send('mixed', 'check these', {
      whenBusy: 'queue',
      attachments: [NOTE, MAP],
    });
    expect(queued.status).toBe(202);
    world.adapter.complete();
    await eventually(async () =>
      expect(await entries(world)).toMatchObject([
        {
          state: 'refused',
          reasonCode: 'attachment_input_unsupported',
          unsupportedAttachmentKinds: ['image'],
          attachments: [{ name: NOTE.name }, { name: MAP.name }],
        },
      ]),
    );
    expect(world.prompts()).toEqual(['read the file']);
  });

  test('an ordinary send reports an unsupported file before the engine sees it', async () => {
    const world = station();
    const result = await world.send('unsupported-now', 'check the map', {
      attachments: [NOTE],
    });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({
      success: false,
      code: 'attachment_input_unsupported',
      error: 'Claude Code does not support file attachments.',
      retryable: false,
    });
    expect(world.prompts()).toEqual([]);
  });

  test('a waiting message whose file no longer fits on the disk says so; nothing is sent', async () => {
    const world = station({ queuedFiles: true });
    await world.busy();
    const queued = await world.send('no-room', 'needs room', {
      whenBusy: 'queue',
      attachments: [NOTE],
    });
    expect(queued.status, await queued.clone().text()).toBe(202);
    const refusal = vi
      .spyOn(AttachmentBlobStore.prototype, 'diskRefusal')
      .mockReturnValue(
        new AttachmentRefusedError('attachment_disk_low', 'full'),
      );
    try {
      world.adapter.holdTurns = false;
      world.adapter.complete();
      await eventually(async () =>
        expect((await entries(world))[0]).toMatchObject({
          clientTurnId: 'no-room',
          state: 'refused',
          reasonCode: 'attachment_disk_low',
          reason: expect.stringContaining('almost full'),
        }),
      );
      expect(world.prompts()).toEqual(['read the file']);
    } finally {
      refusal.mockRestore();
    }
  });

  test('a send refused for its file says why, through the real dispatch', async () => {
    const world = station({ queuedFiles: true });
    const refusal = vi
      .spyOn(AttachmentBlobStore.prototype, 'diskRefusal')
      .mockReturnValue(
        new AttachmentRefusedError('attachment_disk_low', 'It is full.'),
      );
    try {
      const refused = await world.send('no-room-now', 'look at this', {
        attachments: [NOTE],
      });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        success: false,
        error: 'It is full.',
        code: 'attachment_disk_low',
        kind: 'conflict',
        retryable: false,
        failurePhase: 'refused',
      });
      expect(world.prompts()).toEqual([]);
    } finally {
      refusal.mockRestore();
    }
    // Nothing of it is held against the next try, or against its text alone.
    const sent = await world.send('text-only', 'look at this');
    expect(sent.status, await sent.clone().text()).toBe(200);
  });

  test('a staged retry cannot acknowledge an older queued entry with no submission proof', async () => {
    const world = station({ queuedFiles: true, stagedAttachments: true });
    await world.busy();
    const clientTurnId = 'legacy-queued';
    const message = 'review this';
    expect(
      world.inbox.submit({
        conversationId: CONVERSATION,
        clientTurnId,
        payload: { message, actor: { userId: OWNER } },
      }),
    ).toMatchObject({ outcome: 'queued' });
    const owner = { principalId: OWNER };
    const prepared = world.staging.prepare(owner, {
      clientAttachmentId: 'new-chip',
      kind: NOTE.kind,
      name: NOTE.name,
      mimeType: NOTE.mimeType,
      size: NOTE.size,
    });
    const reference = world.staging.upload(
      prepared.stageId,
      prepared.uploadGrant,
      NOTE.dataUrl,
    );
    const retry = await world.send(clientTurnId, message, {
      attachmentRefs: [reference],
    });
    expect(retry.status, await retry.clone().text()).toBe(409);
    expect(await retry.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
    expect(
      world.staging.bindAndHydrate(
        owner,
        [reference],
        { threadId: CONVERSATION, clientTurnId: 'other-key' },
        { inspectOnly: true },
      ),
    ).toEqual([NOTE]);
    expect(world.prompts()).toEqual(['read the file']);
  });

  test('the same key with different files is a different message', async () => {
    const world = station({ queuedFiles: true });
    await world.busy();
    expect(
      (
        await world.send('keyed', 'same words', {
          whenBusy: 'queue',
          attachments: [NOTE],
        })
      ).status,
    ).toBe(202);
    const different = await world.send('keyed', 'same words', {
      whenBusy: 'queue',
      attachments: [{ ...NOTE, dataUrl: 'data:text/plain;base64,aG8=' }],
    });
    expect(different.status).toBe(409);
    expect(await different.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
  });

  test('a host that does not store queued files still refuses a busy send with files', async () => {
    const world = station({ stagedAttachments: true });
    await world.busy();
    const withFile = await world.send('no-store', 'needs a file', {
      whenBusy: 'queue',
      attachments: [NOTE],
    });
    expect(withFile.status).not.toBe(202);
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });
});
