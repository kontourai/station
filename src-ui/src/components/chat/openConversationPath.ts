import type { WorkspaceFilePreviewLineRange } from '@kontourai/station-contracts/workspace-file-preview';
import type { useRememberChatFileOrigin } from '../../contexts/ChatFileOrigin';
import {
  describeRelatedOpenRefusal,
  openRelatedFilePreview,
} from '../../contexts/openRelatedFilePreview';
import type { PaneRelationsValue } from '../../contexts/PaneRelationsContext';
import type { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { toastStore } from '../../contexts/ToastContext';
import { openFilePreviewInRegion } from '../../contexts/useOpenInRegion';
import {
  conversationOpener,
  conversationSelectionKey,
} from '../../regions/pane-opener';
import type { PaneOpener } from '../../regions/pane-relations';
import type { MarkdownLinkContextValue } from './MarkdownLinkContext';

type RegionModel = ReturnType<typeof useRegionModelOptional>;

/** Unrelated panes inherit the dock's binding. A related file can carry its own. */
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
 * Capture the reader and what the link opens, for a file its exact path, before
 * the unsaved-work guard can yield.
 */
export function chatFileReturn(
  remember: ReturnType<typeof useRememberChatFileOrigin>,
  link: MarkdownLinkContextValue,
  { stationId }: PaneRelationsValue,
  trigger: HTMLElement,
  path?: string,
  thread?: string,
  refuse?: (reason: string) => void,
) {
  const { projectId, projectSlug } = link;
  if (!remember || !projectId || !projectSlug || !stationId) return undefined;
  return (surfaceId: string) =>
    remember({
      stationId,
      surfaceId,
      openerLabel: link.openerLabel ?? undefined,
      // A stale or reused surface must never borrow this chat's Project.
      projectFor: (state) =>
        state.projectSlug === projectSlug &&
        state.path === path &&
        state.thread === thread
          ? projectId
          : null,
      returnFocus() {
        // Switching tabs already gave focus to the new tab.
        if (trigger.isConnected && document.activeElement === document.body)
          trigger.focus({ preventScroll: true });
      },
      selection: conversationSelectionKey({
        conversationId: link.conversationId,
        threadId: link.threadId,
        projectSlug,
      }),
      refuse,
    });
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
  onOpened,
  refuse = (text) =>
    toastStore.show(text, undefined, 5000, undefined, undefined, 'warning'),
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
  onOpened?: (surfaceId: string) => void;
  refuse?: (text: string) => void;
}) {
  const openInLayout = () => {
    if (!thread && link.openPathInMain) link.openPathInMain(path, lineRange);
    else refuse('This chat has no file preview here.');
  };
  if (link.remote) {
    refuse('This file is on another computer.');
    return;
  }
  const canBindFile = opener && onOpened && link.projectId && link.projectSlug;
  if (!model || (!canBindFile && !dockHoldsConversation(model, link))) {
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
    const result = openFilePreviewInRegion(model, request);
    if (!result.ok) openInLayout();
    else if (onOpened) onOpened(result.surfaceId);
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
  ).then(
    (outcome) => {
      if (outcome.ok) {
        if (onOpened) onOpened(outcome.surfaceId);
        return;
      }
      if (outcome.reason === 'guard-cancelled') return;
      if (isRegionRefusal(outcome.reason)) {
        openInLayout();
        return;
      }
      refuse(describeRelatedOpenRefusal(outcome.reason));
    },
    () => refuse('Station could not open this file. Try again.'),
  );
}
