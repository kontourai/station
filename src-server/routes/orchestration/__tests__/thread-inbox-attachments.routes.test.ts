import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test, vi } from 'vitest';
import {
  AttachmentBlobStore,
  AttachmentRefusedError,
} from '../../../services/orchestration/attachment-blob-store.js';
import {
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER,
  READ_ONLY_READER,
} from './helpers/thread-inbox-harness.js';

const station = createInboxHarness();

const NOTE = {
  kind: 'file' as const,
  name: 'notes.txt',
  mimeType: 'text/plain' as const,
  size: 2,
  dataUrl: 'data:text/plain;base64,aGk=',
};
const NOTE_BLOB = `sha256-${createHash('sha256').update('hi').digest('hex')}`;

async function entries(world: ReturnType<typeof station>) {
  const listed = await world.listInbox();
  expect(listed.status).toBe(200);
  return (
    (await listed.json()) as { data: { entries: ConversationInboxEntry[] } }
  ).data.entries;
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
    expect(world.prompts()).toEqual(['read the file']);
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
