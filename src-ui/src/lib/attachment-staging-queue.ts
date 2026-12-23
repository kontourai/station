import {
  ATTACHMENT_STAGING_MAX_CONCURRENT_UPLOADS,
  type StagedAttachmentReference,
} from '@kontourai/station-contracts/attachment-staging';
import {
  attachmentKindForMimeType,
  type ChatAttachmentInput,
} from '@kontourai/station-contracts/chat-attachment';
import { PRINCIPAL_UNRESOLVED_CODE } from '@kontourai/station-contracts/principal';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  type AttachmentStageUploadTransport,
  assertClientRawEgressAllowed,
  getAttachmentStagingCapability,
  prepareAttachmentStage,
  uploadAttachmentStage,
} from '@kontourai/station-sdk/client';
import type { FileAttachment } from '../types';
import { holdTabStreamsWhile } from './hiddenTabStreams';

export type ComposerAttachmentDispatch =
  | { kind: 'legacy-inline'; attachments: ChatAttachmentInput[] }
  | { kind: 'staged'; references: StagedAttachmentReference[] };

export type ComposerAttachmentStageUpdate = {
  clientAttachmentId: string;
  state:
    | 'queued'
    | 'uploading'
    | 'retryable'
    | 'complete'
    | 'accepted'
    | 'cancelled'
    | 'failed';
  progress: number;
  stageId?: string;
  reference?: StagedAttachmentReference;
  delivery?: 'legacy-inline' | 'staged';
  error?: string;
  /** The server refused a new stage: this login already holds its maximum. */
  capacityFull?: boolean;
  /** The server could not tell who is uploading (#545); retrying cannot help. */
  callerUnresolved?: boolean;
};

function inputFor(
  attachment: FileAttachment,
): ChatAttachmentInput & { clientAttachmentId: string } {
  const kind = attachmentKindForMimeType(attachment.type);
  if (!kind)
    throw new Error(`${attachment.name} has an unsupported attachment type.`);
  return {
    clientAttachmentId: attachment.id,
    kind,
    name: attachment.name,
    mimeType: attachment.type as ChatAttachmentInput['mimeType'],
    size: attachment.size,
    dataUrl: attachment.data,
  };
}

/** Used only after the composer has already verified the old-host handshake. */
export function inlineComposerAttachments(
  attachments: readonly FileAttachment[],
): ChatAttachmentInput[] {
  return attachments.map(inputFor);
}

/** One supervised queue for picker, paste and drop; the observer gets no bytes or grants. */
export async function stageComposerAttachments(
  apiBase: string,
  attachments: readonly FileAttachment[],
  signal?: AbortSignal,
  observer?: (update: ComposerAttachmentStageUpdate) => void,
  transport?: AttachmentStageUploadTransport,
  requestScope?: ApiRequestScope,
): Promise<ComposerAttachmentDispatch> {
  const inputs = attachments.map(inputFor);
  if (inputs.length === 0) return { kind: 'legacy-inline', attachments: [] };
  const done = holdTabStreamsWhile(() => true);
  try {
    return await stageInputs(
      apiBase,
      inputs,
      signal,
      observer,
      transport,
      requestScope,
    );
  } finally {
    done();
  }
}

async function stageInputs(
  apiBase: string,
  inputs: readonly ReturnType<typeof inputFor>[],
  signal?: AbortSignal,
  observer?: (update: ComposerAttachmentStageUpdate) => void,
  transport?: AttachmentStageUploadTransport,
  requestScope?: ApiRequestScope,
): Promise<ComposerAttachmentDispatch> {
  // Broker routes cannot spend staging grants through raw upload egress.
  // Relay uploads use the source scope and report only measurable progress.
  assertClientRawEgressAllowed(apiBase, 'attachment upload', requestScope);
  for (const input of inputs)
    observer?.({
      clientAttachmentId: input.clientAttachmentId,
      state: 'queued',
      progress: 0,
    });
  const capability = await getAttachmentStagingCapability(apiBase, {
    signal,
    requestScope,
  });
  if (capability.state === 'legacy') {
    for (const input of inputs)
      observer?.({
        clientAttachmentId: input.clientAttachmentId,
        state: 'complete',
        progress: 1,
        delivery: 'legacy-inline',
      });
    return { kind: 'legacy-inline', attachments: [...inputs] };
  }
  if (capability.state !== 'supported')
    throw new Error(
      'This Station does not advertise a valid attachment staging capability.',
    );
  const results: StagedAttachmentReference[] = new Array(inputs.length);
  const failures: Error[] = [];
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++;
      const input = inputs[index];
      if (!input) return;
      try {
        observer?.({
          clientAttachmentId: input.clientAttachmentId,
          state: 'uploading',
          progress: 0,
          delivery: 'staged',
        });
        const preparation = await prepareAttachmentStage(apiBase, input, {
          signal,
          requestScope,
          timeoutMs: null,
        });
        observer?.({
          clientAttachmentId: input.clientAttachmentId,
          state: 'uploading',
          progress: 0,
          stageId: preparation.stageId,
          delivery: 'staged',
        });
        const reference = await uploadAttachmentStage(
          apiBase,
          preparation,
          input.dataUrl,
          {
            signal,
            requestScope,
            timeoutMs: null,
            transport,
            onProgress: ({ loaded, total }) =>
              observer?.({
                clientAttachmentId: input.clientAttachmentId,
                state: 'uploading',
                progress: total > 0 ? Math.min(1, loaded / total) : 0,
                stageId: preparation.stageId,
                delivery: 'staged',
              }),
          },
        );
        results[index] = reference;
        observer?.({
          clientAttachmentId: input.clientAttachmentId,
          state: 'complete',
          progress: 1,
          stageId: preparation.stageId,
          reference,
          delivery: 'staged',
        });
      } catch (error) {
        const failure =
          error instanceof Error ? error : new Error(String(error));
        failures.push(failure);
        // `stage_capacity` is not a transient failure: retrying asks for yet
        // another stage from a login that already holds its maximum, and
        // fails the same way until one is sent, removed or expires.
        const code = (failure as { code?: unknown }).code;
        const capacityFull = code === 'stage_capacity';
        // `principal_unresolved` (#545) is not transient either: the Station
        // could not tell who is asking, and asking again does not change that.
        const callerUnresolved = code === PRINCIPAL_UNRESOLVED_CODE;
        const permanent = capacityFull || callerUnresolved;
        observer?.({
          clientAttachmentId: input.clientAttachmentId,
          state: signal?.aborted
            ? 'cancelled'
            : permanent
              ? 'failed'
              : 'retryable',
          progress: 0,
          error: signal?.aborted ? undefined : failure.message,
          ...(capacityFull ? { capacityFull: true } : {}),
          ...(callerUnresolved ? { callerUnresolved: true } : {}),
        });
      }
    }
  };
  await Promise.all(
    Array.from(
      {
        length: Math.min(
          ATTACHMENT_STAGING_MAX_CONCURRENT_UPLOADS,
          inputs.length,
        ),
      },
      () => worker(),
    ),
  );
  if (failures.length > 0)
    throw new AggregateError(
      failures,
      'One or more attachment stages did not complete.',
    );
  return { kind: 'staged', references: results };
}
