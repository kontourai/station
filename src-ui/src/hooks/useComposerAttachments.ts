import { ATTACHMENT_STAGING_MAX_CONCURRENT_UPLOADS } from '@kontourai/station-contracts/attachment-staging';
import {
  CHAT_ATTACHMENT_MAX_COUNT,
  CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
} from '@kontourai/station-contracts/chat-attachment';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComposerAttachmentStageUpdate } from '../lib/attachment-staging-queue';
import type {
  FileIntakeOperation,
  FileIntakeResult,
} from '../lib/conversation-file-intake';
import type { ComposerAttachmentStageSnapshot, FileAttachment } from '../types';
import type { RefusedAttachment } from '../utils/chatAttachments';
import { describeStationFailure } from '../utils/stationFailure';

interface ComposerAttachmentCapabilities {
  images: boolean;
  files: boolean;
  imageRefusal?: string;
  imageCaveat?: string;
}

/**
 * A file is still on its way to the Station. That is progress, not a reason
 * to refuse Send: the composer holds the send until the upload settles.
 */
export function hasUploadsInFlight(
  stages: readonly ComposerAttachmentStageSnapshot[],
): boolean {
  return stages.some(
    (stage) => stage.state === 'queued' || stage.state === 'uploading',
  );
}

function isImageMime(mimeType: string | undefined): boolean {
  return typeof mimeType === 'string' && mimeType.startsWith('image/');
}

type StageTask = {
  file: FileAttachment;
  controller: AbortController;
  requestScope?: ApiRequestScope & { isCurrent?: () => boolean };
  /** Resolves once this task leaves the scheduler, however it ended. */
  settled: Promise<void>;
  settle: () => void;
};

function snapshotFor(
  attachment: FileAttachment,
): ComposerAttachmentStageSnapshot {
  return {
    clientAttachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.type,
    size: attachment.size,
    ...(attachment.transformation
      ? { transformation: attachment.transformation }
      : {}),
    state: 'queued',
    progress: 0,
  };
}

function applyUpdate(
  snapshots: readonly ComposerAttachmentStageSnapshot[],
  update: ComposerAttachmentStageUpdate,
): ComposerAttachmentStageSnapshot[] {
  return snapshots.map((snapshot) => {
    if (snapshot.clientAttachmentId !== update.clientAttachmentId)
      return snapshot;
    const {
      error: _error,
      expired: _expired,
      capacityFull: _capacityFull,
      callerUnresolved: _callerUnresolved,
      ...withoutError
    } = snapshot;
    return {
      ...withoutError,
      state: update.state,
      progress: update.progress,
      ...(update.stageId ? { stageId: update.stageId } : {}),
      ...(update.reference ? { reference: update.reference } : {}),
      ...(update.delivery ? { delivery: update.delivery } : {}),
      ...(update.error ? { error: update.error } : {}),
      ...(update.capacityFull ? { capacityFull: true } : {}),
      ...(update.callerUnresolved ? { callerUnresolved: true } : {}),
      needsFile: false,
    };
  });
}

const NO_REFUSALS: RefusedAttachment[] = [];

const STAGE_EXPIRED_MESSAGE =
  'Attachment stage expired. Retry or choose the file again.';

function unavailable(
  stage: ComposerAttachmentStageSnapshot,
  hasBytes: boolean,
  message: string,
  expired = false,
): ComposerAttachmentStageSnapshot {
  const { reference: _reference, delivery: _delivery, ...rest } = stage;
  return {
    ...rest,
    state: hasBytes ? 'retryable' : 'failed',
    progress: 0,
    needsFile: !hasBytes,
    error: message,
    ...(expired ? { expired: true } : {}),
  };
}

/**
 * A per-file scheduler for picker, paste, and drop. It retains File bytes in
 * refs only; the ActiveChats projection receives just its compact stage
 * descriptor and opaque committed reference.
 */
export function useComposerAttachments(options: {
  apiBase: string;
  ownerKey?: string;
  requestScope?: ApiRequestScope & { isCurrent?: () => boolean };
  cancelOnUnmount?: boolean;
  attachments: FileAttachment[];
  getCurrentAttachments?: () => FileAttachment[];
  getCurrentStages?: () => ComposerAttachmentStageSnapshot[];
  stages: ComposerAttachmentStageSnapshot[];
  capabilities: ComposerAttachmentCapabilities;
  onAddAttachments: (attachments: FileAttachment[], draftText?: string) => void;
  onReplaceAttachment?: (attachment: FileAttachment) => void;
  onStagesChange: (stages: ComposerAttachmentStageSnapshot[]) => void;
}) {
  const ownerKey = JSON.stringify([
    options.apiBase,
    options.ownerKey ?? '',
    options.requestScope?.authorityKey,
  ]);
  const currentOwner = useRef(ownerKey);
  currentOwner.current = ownerKey;
  const [errorState, setErrorState] = useState<{
    key: string;
    message: string | null;
  }>({ key: ownerKey, message: null });
  const error = errorState.key === ownerKey ? errorState.message : null;
  const [refusalBatch, setRefusalBatch] = useState<{
    key: string;
    files: RefusedAttachment[];
  }>();
  const refusedAttachments =
    refusalBatch?.key === ownerKey ? refusalBatch.files : NO_REFUSALS;
  const dismissRefusedAttachment = useCallback(
    (id: string) => {
      const file = refusedAttachments.find((entry) => entry.id === id);
      if (!file || currentOwner.current !== ownerKey) return;
      setRefusalBatch((batch) =>
        batch?.key === ownerKey
          ? {
              key: ownerKey,
              files: batch.files.filter((entry) => entry.id !== id),
            }
          : batch,
      );
      setErrorState((state) =>
        state.key === ownerKey && state.message === file.reason
          ? { key: ownerKey, message: null }
          : state,
      );
    },
    [ownerKey, refusedAttachments],
  );
  const setError = useCallback(
    (message: string | null) => {
      if (currentOwner.current === ownerKey)
        setErrorState({ key: ownerKey, message });
    },
    [ownerKey],
  );
  const owned = useMemo(
    () => ({
      key: ownerKey,
      generation: { current: 0 },
      filesById: { current: new Map<string, FileAttachment>() },
      tasks: { current: new Map<string, StageTask>() },
      fileScopes: { current: new Map<string, StageTask['requestScope']>() },
      pending: { current: [] as string[] },
      running: { current: new Set<string>() },
      reconciledStageIds: { current: new Set<string>() },
      stagesRef: { current: [] as ComposerAttachmentStageSnapshot[] },
      lastStages: {
        current: undefined as ComposerAttachmentStageSnapshot[] | undefined,
      },
      pumpRef: { current: () => {} },
    }),
    [ownerKey],
  );
  if (owned.lastStages.current !== options.stages) {
    owned.lastStages.current = options.stages;
    owned.stagesRef.current = options.stages;
  }
  for (const file of options.attachments) {
    if (
      typeof file.data === 'string' &&
      file.data.startsWith('data:') &&
      !owned.filesById.current.has(file.id)
    ) {
      owned.filesById.current.set(file.id, file);
      owned.fileScopes.current.set(file.id, options.requestScope);
    }
  }
  for (const id of owned.filesById.current.keys()) {
    if (
      !options.attachments.some((file) => file.id === id) &&
      !owned.tasks.current.has(id) &&
      !owned.pending.current.includes(id)
    ) {
      owned.filesById.current.delete(id);
      owned.fileScopes.current.delete(id);
    }
  }
  const currentStages = useCallback(
    () => options.getCurrentStages?.() ?? owned.stagesRef.current,
    [options.getCurrentStages, owned],
  );

  useEffect(
    () => () => {
      if (!options.cancelOnUnmount) return;
      owned.generation.current += 1;
      for (const task of owned.tasks.current.values()) {
        task.controller.abort();
        task.settle();
      }
      owned.pending.current = [];
    },
    [options.cancelOnUnmount, owned],
  );

  const replaceStages = useCallback(
    (next: ComposerAttachmentStageSnapshot[]) => {
      owned.stagesRef.current = next;
      options.onStagesChange(next);
    },
    [options, owned],
  );
  const update = useCallback(
    (stageUpdate: ComposerAttachmentStageUpdate) =>
      replaceStages(applyUpdate(currentStages(), stageUpdate)),
    [replaceStages, currentStages],
  );

  const pump = useCallback(() => {
    while (
      owned.running.current.size < ATTACHMENT_STAGING_MAX_CONCURRENT_UPLOADS &&
      owned.pending.current.length > 0
    ) {
      const clientAttachmentId = owned.pending.current.shift()!;
      const task = owned.tasks.current.get(clientAttachmentId);
      if (!task || task.controller.signal.aborted) {
        task?.settle();
        continue;
      }
      owned.running.current.add(clientAttachmentId);
      void (async () => {
        try {
          // The SDK and queue are requested only by attachment interaction.
          const [{ stageComposerAttachments }, { xhrAttachmentStageUpload }] =
            await Promise.all([
              import('../lib/attachment-staging-queue'),
              import('@kontourai/station-sdk/client'),
            ]);
          await stageComposerAttachments(
            options.apiBase,
            [task.file],
            task.controller.signal,
            (value) => {
              if (task.requestScope?.isCurrent?.() !== false) update(value);
            },
            xhrAttachmentStageUpload,
            task.requestScope,
          );
        } catch (failure) {
          if (
            !task.controller.signal.aborted &&
            task.requestScope?.isCurrent?.() !== false
          ) {
            const message = describeStationFailure(failure).body;
            const current = currentStages().find(
              (stage) => stage.clientAttachmentId === clientAttachmentId,
            );
            // The queue throws an AggregateError with no code of its own. A
            // stage it already reported as `failed` (a full capacity, or an
            // unresolvable caller, #545) carries the real explanation and is
            // not worth a Retry, so it must win over the generic "did not
            // complete" sentence.
            const reportedFailed = current?.state === 'failed';
            if (current?.state !== 'complete' && !reportedFailed) {
              update({
                clientAttachmentId,
                state: message.includes('does not advertise')
                  ? 'failed'
                  : 'retryable',
                progress: 0,
                error: message,
              });
            }
            setError(reportedFailed ? null : message);
          }
        } finally {
          owned.running.current.delete(clientAttachmentId);
          owned.tasks.current.delete(clientAttachmentId);
          task.settle();
          owned.pumpRef.current();
        }
      })();
    }
  }, [options.apiBase, update, owned, setError, currentStages]);
  owned.pumpRef.current = pump;

  const enqueue = useCallback(
    (
      files: readonly FileAttachment[],
      requestScope?: StageTask['requestScope'],
    ): Promise<void>[] => {
      const settled = files.map((file) => {
        // One task per id. A second task would orphan the first one's
        // settlement, and a running first task's cleanup would delete the
        // second's entry while both uploads ran. A queued task takes the newer
        // bytes; a running one is joined.
        const existing = owned.tasks.current.get(file.id);
        if (existing && !existing.controller.signal.aborted) {
          if (!owned.running.current.has(file.id)) {
            existing.file = file;
            existing.requestScope = requestScope;
            owned.filesById.current.set(file.id, file);
            owned.fileScopes.current.set(file.id, requestScope);
          }
          return existing.settled;
        }
        let settle!: () => void;
        const done = new Promise<void>((resolve) => {
          settle = resolve;
        });
        owned.filesById.current.set(file.id, file);
        owned.fileScopes.current.set(file.id, requestScope);
        owned.tasks.current.set(file.id, {
          file,
          controller: new AbortController(),
          requestScope,
          settled: done,
          settle,
        });
        owned.pending.current.push(file.id);
        return done;
      });
      owned.pumpRef.current();
      return settled;
    },
    [owned],
  );

  /**
   * Stage files that already hold their bytes (a failed turn's recovered
   * attachments) through this same supervised queue, as composer chips.
   * Resolves whether every one completed; a failure stays visible on its chip.
   */
  const stageFiles = useCallback(
    async (files: readonly FileAttachment[]): Promise<boolean> => {
      if (files.length === 0) return true;
      const ids = new Set(files.map((file) => file.id));
      replaceStages([
        ...currentStages().filter(
          (stage) => !ids.has(stage.clientAttachmentId),
        ),
        ...files.map(snapshotFor),
      ]);
      if (options.onReplaceAttachment)
        for (const file of files) options.onReplaceAttachment(file);
      else options.onAddAttachments([...files]);
      await Promise.all(enqueue(files, options.requestScope));
      return files.every(
        (file) =>
          currentStages().find((stage) => stage.clientAttachmentId === file.id)
            ?.state === 'complete',
      );
    },
    [enqueue, options, replaceStages, currentStages],
  );

  const selectFilesWithResult = useCallback(
    async (
      files: File[],
      operation?: FileIntakeOperation,
    ): Promise<FileIntakeResult> => {
      const epoch = owned.generation.current;
      const scope = operation?.requestScope ?? options.requestScope;
      const current = () =>
        currentOwner.current === ownerKey &&
        owned.generation.current === epoch &&
        !operation?.signal.aborted &&
        operation?.isCurrent?.() !== false &&
        operation?.stagingScope?.isCurrent?.() !== false &&
        scope?.isCurrent?.() !== false;
      if (!current())
        return {
          added: 0,
          errors: ['Station access changed before file intake.'],
        };
      const { readChatAttachmentFiles } = await import(
        '../utils/chatAttachments'
      );
      const result = await readChatAttachmentFiles(
        files,
        options.getCurrentAttachments?.() ?? options.attachments,
        options.capabilities,
      );
      if (!current())
        return {
          added: 0,
          errors: ['The target changed before file intake completed.'],
        };
      setRefusalBatch(
        result.refusals?.length
          ? { key: ownerKey, files: result.refusals }
          : undefined,
      );
      if (
        operation?.allOrNothing &&
        (result.errors.length || result.attachments.length !== files.length)
      ) {
        const errors = result.errors.length
          ? result.errors
          : ['The files could not all be attached.'];
        setError(errors[0]!);
        return { added: 0, errors };
      }
      const existing = options.getCurrentAttachments?.() ?? options.attachments;
      if (
        existing.length + result.attachments.length >
          CHAT_ATTACHMENT_MAX_COUNT ||
        [...existing, ...result.attachments].reduce(
          (sum, file) => sum + file.size,
          0,
        ) > CHAT_ATTACHMENT_MAX_TOTAL_BYTES
      ) {
        const message =
          'The destination attachments changed while reading these files. Check its current files and try again.';
        setError(message);
        return { added: 0, errors: [message] };
      }
      if (result.attachments.length) {
        // The composer commits its current draft and files together, before
        // staging starts. A refused draft must leave no partial attachment.
        try {
          if (operation?.draftText === undefined)
            options.onAddAttachments(result.attachments);
          else
            options.onAddAttachments(result.attachments, operation.draftText);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'File intake failed.';
          setError(message);
          return { added: 0, errors: [message] };
        }
        replaceStages([
          ...currentStages(),
          ...result.attachments.map(snapshotFor),
        ]);
        enqueue(result.attachments, operation?.stagingScope ?? scope);
      }
      setError(result.errors[0] ?? null);
      return { added: result.attachments.length, errors: result.errors };
    },
    [enqueue, options, ownerKey, replaceStages, owned, setError, currentStages],
  );
  const selectFiles = useCallback(
    async (files: File[]) => {
      await selectFilesWithResult(files);
    },
    [selectFilesWithResult],
  );

  const replaceFile = useCallback(
    async (clientAttachmentId: string, files: File[]) => {
      const epoch = owned.generation.current;
      if (options.requestScope?.isCurrent?.() === false) return;
      const { readChatAttachmentFiles } = await import(
        '../utils/chatAttachments'
      );
      const result = await readChatAttachmentFiles(
        files,
        [],
        options.capabilities,
      );
      if (
        owned.generation.current !== epoch ||
        options.requestScope?.isCurrent?.() === false
      )
        return;
      const replacement = result.attachments[0];
      if (!replacement) {
        setError(result.errors[0] ?? 'Choose a supported file to retry.');
        return;
      }
      const stable = { ...replacement, id: clientAttachmentId };
      options.onReplaceAttachment?.(stable);
      replaceStages(
        currentStages().map((stage) =>
          stage.clientAttachmentId !== clientAttachmentId
            ? stage
            : { ...snapshotFor(stable) },
        ),
      );
      enqueue([stable], options.requestScope);
      setError(result.errors[0] ?? null);
    },
    [enqueue, options, replaceStages, owned, setError, currentStages],
  );

  const retry = useCallback(
    async (clientAttachmentId: string) => {
      const scope =
        owned.fileScopes.current.get(clientAttachmentId) ??
        options.requestScope;
      if (scope?.isCurrent?.() === false) {
        setError(
          'The original Station access changed. Choose the files again after reconnecting.',
        );
        return;
      }
      const file = owned.filesById.current.get(clientAttachmentId);
      if (!file) {
        replaceStages(
          currentStages().map((stage) =>
            stage.clientAttachmentId === clientAttachmentId
              ? unavailable(stage, false, 'Choose this file again to retry.')
              : stage,
          ),
        );
        return;
      }
      setError(null);
      update({ clientAttachmentId, state: 'queued', progress: 0 });
      enqueue([file], scope);
    },
    [
      enqueue,
      options.requestScope,
      replaceStages,
      update,
      owned,
      setError,
      currentStages,
    ],
  );

  const cancel = useCallback(
    async (clientAttachmentId: string) => {
      const task = owned.tasks.current.get(clientAttachmentId);
      task?.controller.abort();
      task?.settle();
      owned.tasks.current.delete(clientAttachmentId);
      owned.pending.current = owned.pending.current.filter(
        (id) => id !== clientAttachmentId,
      );
      const stage = currentStages().find(
        (entry) => entry.clientAttachmentId === clientAttachmentId,
      );
      if (stage?.stageId) {
        const { cancelAttachmentStage } = await import(
          '@kontourai/station-sdk/client'
        );
        await cancelAttachmentStage(options.apiBase, stage.stageId, {
          requestScope:
            owned.fileScopes.current.get(clientAttachmentId) ??
            options.requestScope,
        }).catch(() => undefined);
      }
      update({
        clientAttachmentId,
        state: 'cancelled',
        progress: 0,
        stageId: stage?.stageId,
      });
    },
    [options.apiBase, options.requestScope, update, owned, currentStages],
  );

  const remove = useCallback(
    async (clientAttachmentId: string) => {
      await cancel(clientAttachmentId);
      owned.filesById.current.delete(clientAttachmentId);
      owned.fileScopes.current.delete(clientAttachmentId);
      replaceStages(
        currentStages().filter(
          (stage) => stage.clientAttachmentId !== clientAttachmentId,
        ),
      );
    },
    [cancel, replaceStages, owned, currentStages],
  );

  // Reconcile at most five opaque ids on mount/reconnect, including completed
  // refs: completion is temporary authority, not a forever-ready claim. An
  // uploading stage is still owned by this mount's transfer supervisor; its
  // prepared id is not yet a reconnect-recovery candidate.
  useEffect(() => {
    const stageIds = options.stages
      .filter(
        (stage) =>
          stage.stageId &&
          stage.state !== 'uploading' &&
          stage.state !== 'cancelled' &&
          !owned.reconciledStageIds.current.has(stage.stageId),
      )
      .slice(0, 5)
      .map((stage) => stage.stageId!);
    if (stageIds.length === 0) return;
    for (const stageId of stageIds)
      owned.reconciledStageIds.current.add(stageId);
    void import('@kontourai/station-sdk/client')
      .then(({ reconcileAttachmentStages }) =>
        reconcileAttachmentStages(options.apiBase, stageIds, {
          requestScope: options.requestScope,
        }),
      )
      .then((statuses) => {
        for (const status of statuses) {
          const current = currentStages().find(
            (stage) => stage.stageId === status.stageId,
          );
          if (!current) continue;
          if (status.state === 'complete') {
            update({
              clientAttachmentId: current.clientAttachmentId,
              state: 'complete',
              progress: 1,
              stageId: status.stageId,
              reference: status.reference,
              delivery: 'staged',
            });
          } else if (status.state === 'accepted') {
            // The exact bound turn was accepted and the server released its
            // bytes. This is not an expired upload the user may re-stage: a
            // retry here could create a second turn after an uncertain reply.
            replaceStages(
              currentStages().map((stage) => {
                if (stage.clientAttachmentId !== current.clientAttachmentId)
                  return stage;
                const { reference: _reference, error: _error, ...rest } = stage;
                return {
                  ...rest,
                  state: 'accepted' as const,
                  progress: 1,
                  delivery: 'staged' as const,
                  needsFile: false,
                };
              }),
            );
          } else if (status.state === 'pending') {
            replaceStages(
              currentStages().map((stage) =>
                stage.clientAttachmentId === current.clientAttachmentId
                  ? unavailable(
                      stage,
                      owned.filesById.current.has(stage.clientAttachmentId),
                      'Attachment upload did not finish. Retry or choose the file again.',
                    )
                  : stage,
              ),
            );
          } else {
            replaceStages(
              currentStages().map((stage) =>
                stage.clientAttachmentId === current.clientAttachmentId
                  ? unavailable(
                      stage,
                      owned.filesById.current.has(stage.clientAttachmentId),
                      STAGE_EXPIRED_MESSAGE,
                      true,
                    )
                  : stage,
              ),
            );
          }
        }
      })
      .catch(() => undefined);
  }, [
    options.apiBase,
    options.requestScope,
    options.stages,
    owned,
    currentStages,
    replaceStages,
    update,
  ]);

  // Expiry gets an active timer as well as reconciliation, so a visible
  // complete chip never keeps claiming it is sendable after its TTL lapses.
  useEffect(() => {
    const now = Date.now();
    const deadlines = options.stages
      .filter((stage) => stage.state === 'complete' && stage.reference)
      .map((stage) => Date.parse(stage.reference!.expiresAt))
      .filter(Number.isFinite);
    if (deadlines.length === 0) return;
    const next = Math.min(...deadlines);
    const delay = Math.max(0, next - now);
    const timer = setTimeout(
      () => {
        const current = Date.now();
        replaceStages(
          currentStages().map((stage) =>
            stage.state === 'complete' &&
            stage.reference &&
            Date.parse(stage.reference.expiresAt) <= current
              ? unavailable(
                  stage,
                  owned.filesById.current.has(stage.clientAttachmentId),
                  STAGE_EXPIRED_MESSAGE,
                  true,
                )
              : stage,
          ),
        );
      },
      Math.min(delay, 2_147_483_647),
    );
    return () => clearTimeout(timer);
  }, [options.stages, replaceStages, owned, currentStages]);

  const hasStages = options.stages.length > 0;
  const hasRetryableStage = options.stages.some(
    (stage) => stage.state === 'retryable',
  );
  const hasUnavailableStage = options.stages.some(
    (stage) => stage.state === 'failed' || stage.state === 'cancelled',
  );
  // Images attached before the engine's answer was known (or before the
  // model changed) cannot be sent once it says no: the server refuses the
  // whole send. Say so here, before Send, instead of after a round trip.
  const hasImage =
    options.attachments.some((attachment) => isImageMime(attachment.type)) ||
    options.stages.some((stage) => isImageMime(stage.mimeType));
  const imagesRefused = hasImage && !options.capabilities.images;
  const attachmentNotice =
    hasImage && options.capabilities.images
      ? options.capabilities.imageCaveat
      : undefined;
  const sendBlockedReason = imagesRefused
    ? // The composer puts "Remove attachments" beside this line, so the
      // sentence states the reason only — short enough for one phone line.
      (options.capabilities.imageRefusal ?? 'This engine cannot see images.')
    : !hasStages
      ? undefined
      : options.stages.some((stage) => stage.state === 'accepted')
        ? 'An attachment was accepted with its prior message. Wait for that turn before sending again.'
        : options.stages.some((stage) => stage.capacityFull)
          ? 'Upload limit reached: 5 unsent uploads at a time. Remove some (here or in another chat) or wait up to 10 minutes.'
          : options.stages.some((stage) => stage.callerUnresolved)
            ? "This Station couldn't confirm who is uploading. Remove the attachment, then reconnect or connect this device again."
            : hasRetryableStage
              ? options.stages.some(
                  (stage) => stage.state === 'retryable' && stage.expired,
                )
                ? 'An upload expired before it was sent. Upload it again or remove it.'
                : 'An upload did not finish. Retry it or remove it before sending.'
              : hasUnavailableStage
                ? 'Choose the file again or remove it before sending.'
                : // An upload still in flight is not a block: the chip shows
                  // its progress and the composer sends once it completes
                  // (`hasUploadsInFlight`).
                  undefined;

  return {
    error,
    refusedAttachments,
    dismissRefusedAttachment,
    selectFiles,
    selectFilesWithResult,
    stageFiles,
    replaceFile,
    setError,
    retry,
    cancel,
    remove,
    sendBlockedReason,
    attachmentNotice,
    /** Removing the attachments is what unblocks this send. */
    removalUnblocksSend:
      imagesRefused ||
      options.stages.some(
        (stage) =>
          stage.capacityFull === true || stage.callerUnresolved === true,
      ),
  };
}
