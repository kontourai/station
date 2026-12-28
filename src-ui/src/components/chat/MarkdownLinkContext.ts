import type { WorkspaceFilePreviewLineRange } from '@kontourai/station-contracts/workspace-file-preview';
import { createContext, useContext } from 'react';

/**
 * What a conversation's rendered markdown may do with a link (#2049).
 *
 * Provided by `ChatDock` around the transcript it is showing, and by nothing
 * else: a document view, a shared answer and an ephemeral system message have
 * no conversation behind them, so they get no provider and their anchors stay
 * plain anchors. That absence is the default on purpose — a link handler that
 * guessed a project would open some other checkout's file.
 *
 * This module is in the entry chunk (`ChatDock` is), so it holds a context and
 * a hook and nothing else; the classification and the opening live in
 * `MarkdownRenderer`'s lazy chunk, where the pane contracts already are.
 */
export interface MarkdownLinkContextValue {
  /**
   * The project the CONVERSATION belongs to — the checkout whose files a
   * model's repo-relative path names. Not the dock's binding: those can
   * differ, and a path resolved against the dock's project would preview the
   * wrong file under a truthful-looking name.
   */
  projectSlug: string | null;
  projectId: string | null;
  /** The project this dock is bound to, for the same comparison. */
  dockProjectSlug: string | null;
  /** A connected Station owns these paths. Never resolve them on this host. */
  remote?: boolean;
  /**
   * The route a file preview took before #2049 and still takes wherever a
   * dock pane is not the answer: navigate `main` to the session's coding
   * layout with an open-preview intent. Null when the session has no coding
   * layout to navigate to — and a path with neither a dock pane nor this
   * route is REFUSED rather than left to the anchor's default, on both hosts
   * (`ChatMarkdownAnchor`, the branch at the bottom of its handler).
   */
  openPathInMain:
    | ((path: string, lineRange?: WorkspaceFilePreviewLineRange) => void)
    | null;
  /**
   * The project's checkout. When the session runs there, an absolute path is
   * a file link only inside it and is previewed relative to it.
   */
  projectRoots?: readonly string[];
  /**
   * The conversation whose linked pull requests carry a state (open, merged)
   * a pull-request link can show. Absent: links show no state rather than a
   * guessed one.
   */
  conversationId?: string | null;
  /**
   * The directory the session runs in. When it is not the checkout (an
   * isolated worktree, a subfolder), the model's paths name ITS files; they
   * resolve against it and are read through `threadId` (#2476). The server
   * reads it only when it can vouch the directory is this project's (the
   * checkout, inside it, or a registered worktree) and refuses otherwise, so
   * such a mention simply stays text.
   */
  sessionDirectory?: string | null;
  /** The session's thread id, through which its own directory is read. */
  threadId?: string | null;
  /**
   * What a pane opened from this conversation names as its opener (Up's
   * label): the conversation's title as the dock shows it.
   */
  openerLabel?: string;
}

export const MarkdownLinkContext =
  createContext<MarkdownLinkContextValue | null>(null);

/** The conversation a rendered link belongs to, or null outside one. */
export function useMarkdownLinkContext(): MarkdownLinkContextValue | null {
  return useContext(MarkdownLinkContext);
}
