/** @vitest-environment jsdom */

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  type ComposerAttachmentDispatch,
  stageComposerAttachments as stageAttachments,
} from '../../lib/attachment-staging-queue';
import type {
  ComposerAttachmentStageSnapshot,
  FileAttachment,
} from '../../types';

const stageComposerAttachments = vi.mocked(stageAttachments);
const readChatAttachmentFiles = vi.hoisted(() => vi.fn());
const { cancelAttachmentStage, reconcileAttachmentStages } = vi.hoisted(() => ({
  cancelAttachmentStage: vi.fn(),
  reconcileAttachmentStages: vi.fn(),
}));

vi.mock('../../lib/attachment-staging-queue');
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  cancelAttachmentStage,
  reconcileAttachmentStages,
  xhrAttachmentStageUpload: vi.fn(),
}));
vi.mock('../../utils/chatAttachments', () => ({
  readChatAttachmentFiles,
}));

import {
  hasUploadsInFlight,
  useComposerAttachments,
} from '../useComposerAttachments';

const attachment = (id: string): FileAttachment => ({
  id,
  name: `${id}.txt`,
  type: 'text/plain',
  size: 5,
  data: 'data:text/plain;base64,aGVsbG8=',
});

describe('useComposerAttachments', () => {
  beforeEach(() => {
    stageComposerAttachments.mockReset();
    readChatAttachmentFiles.mockReset();
    cancelAttachmentStage.mockReset();
    reconcileAttachmentStages.mockReset();
  });

  afterEach(() => vi.useRealTimers());

  test('a failed composer commit keeps diagnostics out of the notice and intake result without staging', async () => {
    readChatAttachmentFiles.mockResolvedValue({
      attachments: [attachment('image')],
      errors: [],
    });
    const onAddAttachments = vi.fn(() => {
      throw new Error('internal draft storage detail');
    });
    const onStagesChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        attachments: [],
        stages: [],
        capabilities: { images: true, files: true },
        onAddAttachments,
        onStagesChange,
      }),
    );
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.selectFilesWithResult([
        new File(['image'], 'image.png'),
      ]);
    });
    expect(onAddAttachments).toHaveBeenCalledOnce();
    expect(result.current.error).toBe('Could not attach the files. Try again.');
    expect(outcome).toEqual({ added: 0, errors: [result.current.error] });
    expect(onStagesChange).not.toHaveBeenCalled();
    expect(stageComposerAttachments).not.toHaveBeenCalled();
  });

  test('an upload still in flight is progress, not a reason to refuse Send', () => {
    const file = attachment('notes');
    const stageIn = (
      state: ComposerAttachmentStageSnapshot['state'],
    ): ComposerAttachmentStageSnapshot => ({
      clientAttachmentId: 'notes',
      name: 'notes.txt',
      mimeType: 'text/plain',
      size: 5,
      state,
      progress: state === 'uploading' ? 0.5 : 1,
      delivery: 'staged',
    });
    const gate = (stage: ComposerAttachmentStageSnapshot) =>
      renderHook(() =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          ownerKey: 'in-flight',
          attachments: [file],
          stages: [stage],
          capabilities: { images: true, files: true },
          onAddAttachments: vi.fn(),
          onStagesChange: vi.fn(),
        }),
      ).result.current.sendBlockedReason;

    for (const state of ['queued', 'uploading'] as const) {
      expect(gate(stageIn(state))).toBeUndefined();
      expect(hasUploadsInFlight([stageIn(state)])).toBe(true);
    }
    expect(hasUploadsInFlight([stageIn('complete')])).toBe(false);
    // An upload that actually failed still blocks, with its fix.
    expect(gate({ ...stageIn('retryable'), error: 'network' })).toBe(
      'An upload did not finish. Retry it or remove it before sending.',
    );
  });

  test('an image staged before the engine refused images blocks Send with the refusal', () => {
    const image: FileAttachment = {
      id: 'shot',
      name: 'shot.png',
      type: 'image/png',
      size: 5,
      data: 'data:image/png;base64,aGVsbG8=',
    };
    const stage: ComposerAttachmentStageSnapshot = {
      clientAttachmentId: 'shot',
      name: 'shot.png',
      mimeType: 'image/png',
      size: 5,
      state: 'complete',
      progress: 1,
      delivery: 'staged',
    };
    const render = (capabilities: {
      images: boolean;
      files: boolean;
      imageRefusal?: string;
      imageCaveat?: string;
    }) =>
      renderHook(() =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          ownerKey: 'grok',
          attachments: [image],
          stages: [stage],
          capabilities,
          onAddAttachments: vi.fn(),
          onStagesChange: vi.fn(),
        }),
      ).result.current;

    const refused = render({
      images: false,
      files: false,
      imageRefusal: 'Grok Build reported that it cannot accept images.',
    });
    expect(refused.sendBlockedReason).toBe(
      'Grok Build reported that it cannot accept images.',
    );
    expect(refused.attachmentNotice).toBeUndefined();

    const unconfirmed = render({
      images: true,
      files: false,
      imageCaveat: 'Grok Build has not reported whether it accepts images yet.',
    });
    expect(unconfirmed.sendBlockedReason).toBeUndefined();
    expect(unconfirmed.attachmentNotice).toBe(
      'Grok Build has not reported whether it accepts images yet.',
    );
  });

  // The queue reports the capacity refusal and then rejects with the SDK's
  // coded error; the hook's own catch used to turn it back into `retryable`,
  // so Retry spun on a login that could never get another stage.
  test('a full staging capacity stays a failed, explained stage', async () => {
    let stages: ComposerAttachmentStageSnapshot[] = [];
    const selected: FileAttachment[] = [];
    const capacity = Object.assign(
      new Error('Attachment staging capacity is full.'),
      { status: 409, code: 'stage_capacity' },
    );
    // What the real queue throws after reporting the stage: a codeless
    // aggregate (attachment-staging-queue.ts).
    const aggregate = new AggregateError(
      [capacity],
      'One or more attachment stages did not complete.',
    );
    stageComposerAttachments.mockImplementationOnce(
      async (_api, files, _signal, update) => {
        if (!update) throw new Error('Missing upload observer');
        update({
          clientAttachmentId: files[0].id,
          state: 'failed',
          progress: 0,
          error: capacity.message,
          capacityFull: true,
        });
        throw aggregate;
      },
    );
    readChatAttachmentFiles.mockResolvedValueOnce({
      attachments: [attachment('sixth')],
      errors: [],
    });
    const hook = renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        ownerKey: 'full',
        attachments: selected,
        stages,
        getCurrentAttachments: () => selected,
        getCurrentStages: () => stages,
        capabilities: { images: true, files: true },
        onAddAttachments: (files) => selected.push(...files),
        onStagesChange: (value) => {
          stages = value;
        },
      }),
    );
    await act(async () => {
      await hook.result.current.selectFiles([new File(['hello'], 'x.txt')]);
    });
    await waitFor(() =>
      expect(stages).toMatchObject([
        { clientAttachmentId: 'sixth', state: 'failed', capacityFull: true },
      ]),
    );
    hook.rerender();
    expect(hook.result.current.sendBlockedReason).toMatch(
      /Upload limit reached: 5 unsent uploads at a time/,
    );
    // The composer hides the block line (and its Remove action) behind any
    // attachment error, so the generic aggregate sentence must not be one.
    expect(hook.result.current.error).toBeNull();
    expect(stages[0]?.error).toBe('Attachment staging capacity is full.');
  });

  // A second staging of an id that is still queued must join the first task:
  // replacing it orphaned the first caller's wait (Send again never returned)
  // and queued a second upload of the same identity.
  test('staging a queued id again joins its task instead of orphaning it', async () => {
    let stages: ComposerAttachmentStageSnapshot[] = [];
    const selected: FileAttachment[] = [];
    const releases: Array<() => void> = [];
    stageComposerAttachments.mockImplementation(
      async (_api, files, _signal, update) => {
        if (!update) throw new Error('Missing upload observer');
        await new Promise<void>((resolve) => releases.push(resolve));
        update({
          clientAttachmentId: files[0]!.id,
          state: 'complete',
          progress: 1,
          delivery: 'staged',
        });
        return { kind: 'staged', references: [] };
      },
    );
    const hook = renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        ownerKey: 'join',
        attachments: selected,
        stages,
        getCurrentAttachments: () => selected,
        getCurrentStages: () => stages,
        capabilities: { images: true, files: true },
        onAddAttachments: (files) => selected.push(...files),
        onStagesChange: (value) => {
          stages = value;
        },
      }),
    );
    // Fill every upload slot so the next id waits in the queue.
    const busy: Promise<boolean>[] = [];
    for (const id of ['one', 'two', 'three']) {
      busy.push(hook.result.current.stageFiles([attachment(id)]));
      await waitFor(() => expect(releases).toHaveLength(busy.length));
    }
    let firstDone = false;
    const first = hook.result.current
      .stageFiles([attachment('queued')])
      .then((ok) => {
        firstDone = true;
        return ok;
      });
    const second = hook.result.current.stageFiles([attachment('queued')]);
    await act(async () => {
      for (const release of releases.splice(0)) release();
      await Promise.all(busy);
    });
    await waitFor(() => expect(releases).toHaveLength(1));
    await act(async () => {
      releases.shift()!();
      await second;
    });
    await waitFor(() => expect(firstDone).toBe(true));
    expect(await first).toBe(true);
    expect(
      stageComposerAttachments.mock.calls.filter(
        ([, files]) => (files as FileAttachment[])[0]!.id === 'queued',
      ),
    ).toHaveLength(1);
  });

  // #545: the queue reports an unresolvable caller as a failed stage; the
  // hook's catch must not turn it back into a Retry or bury the reason.
  test('an unresolvable caller stays a failed, explained stage', async () => {
    let stages: ComposerAttachmentStageSnapshot[] = [];
    const selected: FileAttachment[] = [];
    const unresolved = Object.assign(
      new Error('Unable to resolve a principal: no paired device'),
      { status: 400, code: 'principal_unresolved' },
    );
    const aggregate = new AggregateError(
      [unresolved],
      'One or more attachment stages did not complete.',
    );
    stageComposerAttachments.mockImplementationOnce(
      async (_api, files, _signal, update) => {
        if (!update) throw new Error('Missing upload observer');
        update({
          clientAttachmentId: files[0].id,
          state: 'failed',
          progress: 0,
          error: unresolved.message,
          callerUnresolved: true,
        });
        throw aggregate;
      },
    );
    readChatAttachmentFiles.mockResolvedValueOnce({
      attachments: [attachment('unknown-caller')],
      errors: [],
    });
    const hook = renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        ownerKey: 'unresolved',
        attachments: selected,
        stages,
        getCurrentAttachments: () => selected,
        getCurrentStages: () => stages,
        capabilities: { images: true, files: true },
        onAddAttachments: (files) => selected.push(...files),
        onStagesChange: (value) => {
          stages = value;
        },
      }),
    );
    await act(async () => {
      await hook.result.current.selectFiles([new File(['hello'], 'x.txt')]);
    });
    await waitFor(() =>
      expect(stages).toMatchObject([
        { clientAttachmentId: 'unknown-caller', state: 'failed' },
      ]),
    );
    hook.rerender();
    // The reason is on screen, not only in the chip's tooltip, and it names
    // the action that helps; removing the attachment is what unblocks Send.
    expect(hook.result.current.sendBlockedReason).toMatch(
      /couldn't confirm who is uploading/,
    );
    expect(hook.result.current.removalUnblocksSend).toBe(true);
    expect(hook.result.current.error).toBeNull();
    expect(stages[0]).toMatchObject({
      callerUnresolved: true,
      error: 'Unable to resolve a principal: no paired device',
    });
  });

  test('late upload progress stays with its original chat after the selected composer changes', async () => {
    const records: Record<string, ComposerAttachmentStageSnapshot[]> = {
      a: [],
      b: [],
    };
    const selected: Record<string, FileAttachment[]> = { a: [], b: [] };
    const controls = new Map<
      string,
      {
        update: (value: {
          clientAttachmentId: string;
          state: 'complete';
          progress: number;
          delivery: 'legacy-inline';
        }) => void;
        finish: () => void;
      }
    >();
    stageComposerAttachments.mockImplementation(
      async (_api, files, _signal, update) => {
        if (!update) throw new Error('Missing upload observer');
        return new Promise<ComposerAttachmentDispatch>((resolve) => {
          controls.set(files[0].id, {
            update,
            finish: () => resolve({ kind: 'legacy-inline', attachments: [] }),
          });
        });
      },
    );
    readChatAttachmentFiles
      .mockResolvedValueOnce({ attachments: [attachment('a')], errors: [] })
      .mockResolvedValueOnce({ attachments: [attachment('b')], errors: [] });
    const hook = renderHook(
      ({ owner }) =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          ownerKey: owner,
          attachments: selected[owner],
          stages: records[owner],
          getCurrentAttachments: () => selected[owner],
          getCurrentStages: () => records[owner],
          capabilities: { images: true, files: true },
          onAddAttachments: (files) => {
            selected[owner] = [...selected[owner], ...files];
          },
          onStagesChange: (value) => {
            records[owner] = value;
          },
        }),
      { initialProps: { owner: 'a' } },
    );
    await act(async () => {
      await hook.result.current.selectFiles([new File(['hello'], 'a.txt')]);
    });
    await waitFor(() => expect(controls.has('a')).toBe(true));
    hook.rerender({ owner: 'b' });
    await act(async () => {
      await hook.result.current.selectFiles([new File(['hello'], 'b.txt')]);
    });
    await waitFor(() => expect(controls.has('b')).toBe(true));
    await act(async () => {
      controls.get('a')!.update({
        clientAttachmentId: 'a',
        state: 'complete',
        progress: 1,
        delivery: 'legacy-inline',
      });
      controls.get('a')!.finish();
    });
    expect(records.a).toMatchObject([
      { clientAttachmentId: 'a', state: 'complete' },
    ]);
    expect(records.b.map((stage) => stage.clientAttachmentId)).toEqual(['b']);
    await act(async () => {
      controls.get('b')!.update({
        clientAttachmentId: 'b',
        state: 'complete',
        progress: 1,
        delivery: 'legacy-inline',
      });
      controls.get('b')!.finish();
    });
    expect(records.a.map((stage) => stage.clientAttachmentId)).toEqual(['a']);
  });

  test('a scoped answer cancels late file preparation when its owner unmounts', async () => {
    let finish:
      | ((value: { attachments: FileAttachment[]; errors: string[] }) => void)
      | undefined;
    readChatAttachmentFiles.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const onAddAttachments = vi.fn();
    const scope = {
      apiBase: 'http://station.test',
      authorityKey: 'answer-owner',
      isCurrent: () => true,
    };
    const hook = renderHook(() =>
      useComposerAttachments({
        apiBase: scope.apiBase,
        requestScope: scope,
        cancelOnUnmount: true,
        attachments: [],
        stages: [],
        capabilities: { images: true, files: true },
        onAddAttachments,
        onStagesChange: vi.fn(),
      }),
    );
    let preparing: Promise<void>;
    await act(async () => {
      preparing = hook.result.current.selectFiles([
        new File(['a'], 'answer.txt'),
      ]);
    });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    hook.unmount();
    await act(async () => {
      finish?.({ attachments: [attachment('late')], errors: [] });
      await preparing!;
    });
    expect(onAddAttachments).not.toHaveBeenCalled();
    expect(stageComposerAttachments).not.toHaveBeenCalled();
  });

  test('staging keeps the answering request authority through the shared queue', async () => {
    const scope = {
      apiBase: 'http://station.test',
      authorityKey: 'answer-owner',
      isCurrent: () => true,
    };
    readChatAttachmentFiles.mockResolvedValueOnce({
      attachments: [attachment('scoped')],
      errors: [],
    });
    stageComposerAttachments.mockResolvedValueOnce({
      kind: 'staged',
      references: [],
    });
    const hook = renderHook(() =>
      useComposerAttachments({
        apiBase: scope.apiBase,
        requestScope: scope,
        cancelOnUnmount: true,
        attachments: [],
        stages: [],
        capabilities: { images: true, files: true },
        onAddAttachments: vi.fn(),
        onStagesChange: vi.fn(),
      }),
    );
    await act(async () => {
      await hook.result.current.selectFiles([new File(['a'], 'answer.txt')]);
    });
    await waitFor(() => expect(stageComposerAttachments).toHaveBeenCalled());
    expect(stageComposerAttachments.mock.calls[0][5]).toBe(scope);
  });

  test('cancelling either file leaves the other per-file task running', async () => {
    const first = attachment('first');
    const second = attachment('second');
    const controls = new Map<
      string,
      { signal: AbortSignal; resolve: () => void }
    >();
    stageComposerAttachments.mockImplementation(
      async (_apiBase, files, signal) => {
        if (!signal) throw new Error('Missing upload abort signal');
        return await new Promise<ComposerAttachmentDispatch>(
          (resolve, reject) => {
            controls.set(files[0].id, {
              signal,
              resolve: () => resolve({ kind: 'staged', references: [] }),
            });
            signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          },
        );
      },
    );
    readChatAttachmentFiles
      .mockResolvedValueOnce({ attachments: [first], errors: [] })
      .mockResolvedValueOnce({ attachments: [second], errors: [] });
    let stages: ComposerAttachmentStageSnapshot[] = [];
    const { result, rerender } = renderHook(
      ({ hookStages }) =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          attachments: [],
          stages: hookStages,
          capabilities: { images: true, files: true },
          onAddAttachments: vi.fn(),
          onStagesChange: (next) => {
            stages = next;
          },
        }),
      { initialProps: { hookStages: stages } },
    );
    await act(async () => {
      await result.current.selectFiles([new File(['a'], 'first.txt')]);
    });
    rerender({ hookStages: stages });
    await act(async () => {
      await result.current.selectFiles([new File(['b'], 'second.txt')]);
    });
    await waitFor(() => expect(controls.size).toBe(2));
    expect(controls.get(first.id)?.signal.aborted).toBe(false);
    expect(controls.get(second.id)?.signal.aborted).toBe(false);
    await act(async () => {
      await result.current.cancel(first.id);
    });
    expect(controls.get(first.id)?.signal.aborted).toBe(true);
    expect(controls.get(second.id)?.signal.aborted).toBe(false);
    await act(async () => {
      await result.current.cancel(second.id);
    });
    expect(controls.get(second.id)?.signal.aborted).toBe(true);
  });

  test('reassociates a replacement File with the retained stable id', async () => {
    const original: ComposerAttachmentStageSnapshot = {
      clientAttachmentId: 'stable-file',
      name: 'expired.txt',
      mimeType: 'text/plain',
      size: 1,
      state: 'failed',
      progress: 0,
      needsFile: true,
    };
    const replacement = attachment('new-random-id');
    const onReplaceAttachment = vi.fn();
    readChatAttachmentFiles.mockResolvedValueOnce({
      attachments: [replacement],
      errors: [],
    });
    const { result } = renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        attachments: [],
        stages: [original],
        capabilities: { images: true, files: true },
        onAddAttachments: vi.fn(),
        onReplaceAttachment,
        onStagesChange: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.replaceFile('stable-file', [
        new File(['new'], 'expired.txt'),
      ]);
    });
    expect(onReplaceAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'stable-file', data: replacement.data }),
    );
  });

  test('expires a completed reference into an actionable choose-file-again state', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-25T12:00:00.000Z'));
    let stages: ComposerAttachmentStageSnapshot[] = [
      {
        clientAttachmentId: 'expired-soon',
        name: 'soon.txt',
        mimeType: 'text/plain',
        size: 2,
        state: 'complete',
        progress: 1,
        delivery: 'staged',
        reference: {
          stageId: 'stage-soon',
          clientAttachmentId: 'expired-soon',
          source: 'current-composer',
          kind: 'file',
          name: 'soon.txt',
          mimeType: 'text/plain',
          size: 2,
          digest: `sha256-${'a'.repeat(64)}`,
          expiresAt: '2026-08-25T12:00:00.001Z',
        },
      },
    ];
    const onStagesChange = vi.fn((next) => {
      stages = next;
    });
    renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        attachments: [],
        stages,
        capabilities: { images: true, files: true },
        onAddAttachments: vi.fn(),
        onStagesChange,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onStagesChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ state: 'failed', needsFile: true }),
    ]);
  });

  test('keeps an accepted tombstone non-sendable instead of offering a duplicate retry', async () => {
    const stage: ComposerAttachmentStageSnapshot = {
      clientAttachmentId: 'accepted-file',
      name: 'accepted.txt',
      mimeType: 'text/plain',
      size: 2,
      state: 'complete',
      progress: 1,
      stageId: 'stage-accepted',
      delivery: 'staged',
      reference: {
        stageId: 'stage-accepted',
        clientAttachmentId: 'accepted-file',
        source: 'current-composer',
        kind: 'file',
        name: 'accepted.txt',
        mimeType: 'text/plain',
        size: 2,
        digest: `sha256-${'a'.repeat(64)}`,
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    };
    reconcileAttachmentStages.mockResolvedValueOnce([
      {
        stageId: 'stage-accepted',
        state: 'accepted',
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    ]);
    let stages = [stage];
    const onStagesChange = vi.fn((next: ComposerAttachmentStageSnapshot[]) => {
      stages = next;
    });
    const { result, rerender } = renderHook(
      ({ hookStages }) =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          attachments: [attachment('accepted-file')],
          stages: hookStages,
          capabilities: { images: true, files: true },
          onAddAttachments: vi.fn(),
          onStagesChange,
        }),
      { initialProps: { hookStages: stages } },
    );

    await waitFor(() =>
      expect(onStagesChange).toHaveBeenCalledWith([
        expect.objectContaining({
          state: 'accepted',
        }),
      ]),
    );
    expect(stages[0]).not.toHaveProperty('reference');
    rerender({ hookStages: stages });
    expect(result.current.sendBlockedReason).toContain('accepted');
    expect(reconcileAttachmentStages).toHaveBeenCalledTimes(1);
  });

  test('reconciles each stage once per mount instead of feeding snapshot writes back into POST retries', async () => {
    const stage: ComposerAttachmentStageSnapshot = {
      clientAttachmentId: 'bounded-reconcile',
      name: 'bounded.txt',
      mimeType: 'text/plain',
      size: 2,
      state: 'retryable',
      progress: 0,
      stageId: 'stage-bounded',
    };
    reconcileAttachmentStages.mockResolvedValue([
      {
        stageId: 'stage-bounded',
        state: 'pending',
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    ]);
    let stages = [stage];
    const onStagesChange = vi.fn((next: ComposerAttachmentStageSnapshot[]) => {
      stages = next;
    });
    const { rerender } = renderHook(
      ({ hookStages }) =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          attachments: [attachment('bounded-reconcile')],
          stages: hookStages,
          capabilities: { images: true, files: true },
          onAddAttachments: vi.fn(),
          onStagesChange,
        }),
      { initialProps: { hookStages: stages } },
    );

    await waitFor(() => expect(onStagesChange).toHaveBeenCalledOnce());
    rerender({ hookStages: stages });
    rerender({ hookStages: [...stages] });

    expect(reconcileAttachmentStages).toHaveBeenCalledTimes(1);
  });

  test('keeps retained file bytes and asks for retry after a remounted complete stage reconciles pending', async () => {
    const file = attachment('retained-photo');
    const completeStage: ComposerAttachmentStageSnapshot = {
      clientAttachmentId: file.id,
      name: file.name,
      mimeType: 'text/plain',
      size: file.size,
      state: 'complete',
      progress: 1,
      stageId: 'stage-retained-photo',
      delivery: 'staged',
      reference: {
        stageId: 'stage-retained-photo',
        clientAttachmentId: file.id,
        source: 'current-composer',
        kind: 'file',
        name: file.name,
        mimeType: 'text/plain',
        size: file.size,
        digest: `sha256-${'a'.repeat(64)}`,
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    };
    reconcileAttachmentStages.mockResolvedValueOnce([
      {
        stageId: 'stage-retained-photo',
        state: 'pending',
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    ]);
    let stages = [completeStage];
    const onStagesChange = vi.fn((next: ComposerAttachmentStageSnapshot[]) => {
      stages = next;
    });
    const { result, rerender } = renderHook(
      ({ hookStages }) =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          ownerKey: 'reopened-chat',
          attachments: [file],
          stages: hookStages,
          capabilities: { images: true, files: true },
          onAddAttachments: vi.fn(),
          onStagesChange,
        }),
      { initialProps: { hookStages: stages } },
    );

    await waitFor(() =>
      expect(onStagesChange).toHaveBeenCalledWith([
        expect.objectContaining({
          clientAttachmentId: file.id,
          state: 'retryable',
          needsFile: false,
        }),
      ]),
    );
    rerender({ hookStages: stages });

    expect(result.current.sendBlockedReason).toBe(
      'An upload did not finish. Retry it or remove it before sending.',
    );
    expect(stageComposerAttachments).not.toHaveBeenCalled();
    expect(file.data).toBe('data:text/plain;base64,aGVsbG8=');
  });

  test('does not reconcile an uploading stage before its supervised transfer settles', async () => {
    const stage: ComposerAttachmentStageSnapshot = {
      clientAttachmentId: 'active-upload',
      name: 'active.txt',
      mimeType: 'text/plain',
      size: 5,
      state: 'uploading',
      progress: 0,
      stageId: 'stage-active',
    };
    reconcileAttachmentStages.mockResolvedValueOnce([
      {
        stageId: 'stage-active',
        state: 'pending',
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    ]);
    const onStagesChange = vi.fn();

    renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        attachments: [attachment('active-upload')],
        stages: [stage],
        capabilities: { images: true, files: true },
        onAddAttachments: vi.fn(),
        onStagesChange,
      }),
    );
    await act(async () => await Promise.resolve());

    expect(reconcileAttachmentStages).not.toHaveBeenCalled();
    expect(onStagesChange).not.toHaveBeenCalled();
  });

  test('retry starts a fresh upload after settled-stage reconciliation', async () => {
    const file = attachment('retry-after-reconcile');
    let stages: ComposerAttachmentStageSnapshot[] = [];
    const onStagesChange = vi.fn((next: ComposerAttachmentStageSnapshot[]) => {
      stages = next;
    });
    readChatAttachmentFiles.mockResolvedValueOnce({
      attachments: [file],
      errors: [],
    });
    stageComposerAttachments
      .mockImplementationOnce(async (_apiBase, _files, _signal, update) => {
        if (!update) throw new Error('Missing upload observer');
        update({
          clientAttachmentId: file.id,
          state: 'retryable',
          progress: 0,
          stageId: 'stage-retry',
          error: 'network failed',
        });
        throw new Error('network failed');
      })
      .mockResolvedValueOnce({ kind: 'staged', references: [] });
    reconcileAttachmentStages.mockResolvedValueOnce([
      {
        stageId: 'stage-retry',
        state: 'pending',
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    ]);
    const { result, rerender } = renderHook(
      ({ hookStages }) =>
        useComposerAttachments({
          apiBase: 'http://station.test',
          attachments: [file],
          stages: hookStages,
          capabilities: { images: true, files: true },
          onAddAttachments: vi.fn(),
          onStagesChange,
        }),
      { initialProps: { hookStages: stages } },
    );

    await act(async () => {
      await result.current.selectFiles([new File(['hello'], file.name)]);
    });
    await waitFor(() =>
      expect(stageComposerAttachments).toHaveBeenCalledOnce(),
    );
    rerender({ hookStages: stages });
    await waitFor(() =>
      expect(reconcileAttachmentStages).toHaveBeenCalledOnce(),
    );

    await act(async () => {
      await result.current.retry(file.id);
    });
    await waitFor(() =>
      expect(stageComposerAttachments).toHaveBeenCalledTimes(2),
    );
  });

  test('retains a committed sibling when another upload from the selection fails', async () => {
    const complete = attachment('complete');
    const retryable = attachment('retryable');
    const selected: FileAttachment[] = [];
    const releases = new Map<string, () => void>();
    let finishReconciliation!: () => void;
    const reconciliation = new Promise<void>((resolve) => {
      finishReconciliation = resolve;
    });
    const reference = {
      stageId: 'stage-complete',
      clientAttachmentId: complete.id,
      source: 'current-composer',
      kind: 'file',
      name: complete.name,
      mimeType: 'text/plain',
      size: complete.size,
      digest: `sha256-${'a'.repeat(64)}`,
      expiresAt: '2030-01-01T00:00:00.000Z',
    } satisfies NonNullable<ComposerAttachmentStageSnapshot['reference']>;
    let currentStages: ComposerAttachmentStageSnapshot[] = [];
    const onStagesChange = vi.fn((next: ComposerAttachmentStageSnapshot[]) => {
      currentStages = next;
    });
    stageComposerAttachments.mockImplementation(
      async (_apiBase, files, _signal, update) => {
        if (!update) throw new Error('Missing upload observer');
        expect(files).toHaveLength(1);
        const file = files[0]!;
        await new Promise<void>((resolve) => {
          releases.set(file.id, resolve);
        });
        if (file.id === complete.id) {
          update({
            clientAttachmentId: file.id,
            state: 'complete',
            progress: 1,
            delivery: 'staged',
            stageId: reference.stageId,
            reference,
          });
          return { kind: 'staged', references: [reference] };
        }
        update({
          clientAttachmentId: file.id,
          state: 'retryable',
          progress: 0,
          error: 'network failed',
        });
        throw new AggregateError([new Error('network failed')], 'partial');
      },
    );
    readChatAttachmentFiles.mockResolvedValueOnce({
      attachments: [complete, retryable],
      errors: [],
    });
    reconcileAttachmentStages.mockImplementation(async () => {
      // Recovery must not repair a lost sibling reference before the assertion.
      await reconciliation;
      return [{ stageId: reference.stageId, state: 'complete', reference }];
    });
    const { result } = renderHook(() =>
      useComposerAttachments({
        apiBase: 'http://station.test',
        attachments: selected,
        stages: currentStages,
        getCurrentAttachments: () => selected,
        getCurrentStages: () => currentStages,
        capabilities: { images: true, files: true },
        onAddAttachments: (files) => selected.push(...files),
        onStagesChange,
      }),
    );

    try {
      await act(async () => {
        await result.current.selectFiles([
          new File(['x'], complete.name),
          new File(['y'], retryable.name),
        ]);
      });
      await waitFor(() =>
        expect([...releases.keys()]).toEqual([complete.id, retryable.id]),
      );
      // Intake returns while the per-file upload tasks are still pending.
      expect(currentStages).toMatchObject([
        { clientAttachmentId: complete.id, state: 'queued' },
        { clientAttachmentId: retryable.id, state: 'queued' },
      ]);
      await act(async () => releases.get(complete.id)!());
      await waitFor(() =>
        expect(currentStages[0]).toMatchObject({
          state: 'complete',
          reference,
        }),
      );
      expect(result.current.error).toBeNull();

      await act(async () => releases.get(retryable.id)!());
      await waitFor(() => {
        expect(onStagesChange).toHaveBeenLastCalledWith([
          expect.objectContaining({
            clientAttachmentId: complete.id,
            state: 'complete',
            delivery: 'staged',
            reference,
          }),
          expect.objectContaining({
            clientAttachmentId: retryable.id,
            state: 'retryable',
            error: 'Try again in a moment.',
          }),
        ]);
        expect(result.current.error).toBe('Try again in a moment.');
      });
      expect(stageComposerAttachments).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => {
        for (const release of releases.values()) release();
        finishReconciliation();
      });
    }
  });
});

test('all-or-nothing intake refuses the image when its metadata cannot be accepted', async () => {
  const add = vi.fn();
  const updateStages = vi.fn();
  readChatAttachmentFiles.mockResolvedValue({
    attachments: [attachment('image')],
    errors: ['Files are not supported.'],
  });
  const { result } = renderHook(() =>
    useComposerAttachments({
      apiBase: 'http://station.test',
      ownerKey: 'chat',
      attachments: [],
      stages: [],
      capabilities: { images: true, files: false },
      onAddAttachments: add,
      onStagesChange: updateStages,
    }),
  );
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.selectFilesWithResult(
      [new File(['image'], 'image.png'), new File(['{}'], 'metadata.json')],
      {
        requestScope: {
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        },
        signal: new AbortController().signal,
        allOrNothing: true,
      },
    );
  });
  expect(outcome).toEqual({ added: 0, errors: ['Files are not supported.'] });
  expect(add).not.toHaveBeenCalled();
  expect(updateStages).not.toHaveBeenCalled();
});
