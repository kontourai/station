import type { WorkspaceFilePreviewLineRange } from '@kontourai/station-contracts/workspace-file-preview';
import {
  describeRelatedOpenRefusal,
  openRelatedFilePreview,
} from '../../contexts/openRelatedFilePreview';
import type { PaneRelationsValue } from '../../contexts/PaneRelationsContext';
import type { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { toastStore } from '../../contexts/ToastContext';
import { openFilePreviewInRegion } from '../../contexts/useOpenInRegion';
import { conversationOpener } from '../../regions/pane-opener';
import type { PaneOpener } from '../../regions/pane-relations';
import type { MarkdownLinkContextValue } from './MarkdownLinkContext';

type RegionModel = ReturnType<typeof useRegionModelOptional>;

/**
 * A dock pane binds the DOCK's project, so a conversation about another
 * project cannot have its files placed there: the region would refuse the
 * occurrence, and rebinding it to the dock's project would name a file in a
 * checkout the conversation never mentioned. A bottom-only fold (a phone) is
 * NOT a reason: the model opens the pane over Chat there (the phone layer),
 * and Back returns to the conversation.
 */
export function dockHoldsConversation(
  model: RegionModel,
  link: MarkdownLinkContextValue,
): model is NonNullable<RegionModel> {
  return (
    model !== null &&
    link.projectId !== null &&
    link.projectSlug !== null &&
    link.projectSlug === link.dockProjectSlug
  );
}

/**
 * The conversation as a pane opener: the occurrence that hosts it (the
 * region pane's surface, else the Coding centre's Chat) at the conversation
 * and session it shows. Null without a conversation to name.
 */
export function linkOpener(
  link: MarkdownLinkContextValue | null,
  owner: string | null,
): PaneOpener | null {
  if (!link) return null;
  return conversationOpener(owner, link.openerLabel ?? 'Chat', {
    conversationId: link.conversationId,
    threadId: link.threadId,
    projectSlug: link.projectSlug,
  });
}

/** A refusal from the region model itself, which the layout route can answer. */
function isRegionRefusal(reason: string): boolean {
  return (
    reason === 'no-surface' ||
    reason === 'unsupported-placement' ||
    reason === 'region-unavailable' ||
    reason === 'refused'
  );
}

/**
 * Open one file of a conversation: beside it in the dock where the dock may
 * hold it, else in the project layout that owns Chat. That layout reads the
 * CHECKOUT, so a file read through a session's own directory (`thread`) never
 * takes it.
 */
export function openConversationPath({
  link,
  model,
  latestModel,
  relations,
  opener,
  path,
  lineRange,
  thread,
}: {
  link: MarkdownLinkContextValue;
  model: RegionModel;
  /** The region model as of NOW, for the related open's post-guard steps. */
  latestModel: () => RegionModel;
  relations: PaneRelationsValue;
  opener: PaneOpener | null;
  path: string;
  lineRange?: WorkspaceFilePreviewLineRange;
  thread?: string;
}) {
  const openInLayout = () => {
    if (!thread) link.openPathInMain?.(path, lineRange);
  };
  if (!dockHoldsConversation(model, link)) {
    openInLayout();
    return;
  }
  const request = {
    projectId: link.projectId,
    projectSlug: link.projectSlug,
    path,
    ...(lineRange ? { lineRange } : {}),
    ...(thread ? { thread } : {}),
  };
  if (!opener) {
    if (!openFilePreviewInRegion(model, request).ok) openInLayout();
    return;
  }
  // Related to the conversation: one reusable preview per session, which
  // hides while another session is on screen, fenced to this Station
  // (docs/design/pane-relationships.md). With no verified Station it is
  // refused and says so; it never falls back to an unfenced preview.
  void openRelatedFilePreview(
    () => latestModel() ?? model,
    relations,
    opener,
    request,
  ).then((outcome) => {
    if (outcome.ok || outcome.reason === 'guard-cancelled') return;
    if (isRegionRefusal(outcome.reason)) {
      openInLayout();
      return;
    }
    toastStore.show(
      describeRelatedOpenRefusal(outcome.reason),
      undefined,
      5000,
      undefined,
      undefined,
      'warning',
    );
  });
}
