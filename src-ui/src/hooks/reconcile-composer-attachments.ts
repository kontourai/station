import {
  type ApiRequestScope,
  reconcileAttachmentStages,
} from '@kontourai/station-sdk/client';
import type { ComposerAttachmentStageUpdate } from '../lib/attachment-staging-queue';
import type { ComposerAttachmentStageSnapshot } from '../types';

/** Only stages with an opaque ID need the reconciliation endpoint and its status handling. */
export async function reconcileComposerAttachments(
  apiBase: string,
  stageIds: string[],
  requestScope: ApiRequestScope | undefined,
  {
    currentStages,
    replaceStages,
    update,
    unavailable,
  }: {
    currentStages: () => ComposerAttachmentStageSnapshot[];
    replaceStages: (stages: ComposerAttachmentStageSnapshot[]) => void;
    update: (value: ComposerAttachmentStageUpdate) => void;
    unavailable: (
      stage: ComposerAttachmentStageSnapshot,
      reason: 'expired' | 'pending',
    ) => ComposerAttachmentStageSnapshot;
  },
) {
  const statuses = await reconcileAttachmentStages(apiBase, stageIds, {
    requestScope,
  });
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
    } else {
      replaceStages(
        currentStages().map((stage) =>
          stage.clientAttachmentId === current.clientAttachmentId
            ? unavailable(
                stage,
                status.state === 'pending' ? 'pending' : 'expired',
              )
            : stage,
        ),
      );
    }
  }
}
