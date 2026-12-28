import type { WorkspaceFilePreviewPaneState } from '@kontourai/station-contracts/workspace-file-preview';
import { usePaneRelations } from './PaneRelationsContext';

/** Kept in this window only. A pull request needs a return but has no file. */
export interface ChatFileOrigin {
  surfaceId: string;
  openerLabel?: string;
  stationId: string;
  selection?: string | null;
  projectFor(state: WorkspaceFilePreviewPaneState): string | null;
  returnFocus(): void;
  /** A link reports an unreadable file at the chip. Changed files keep the deletion diff. */
  refuse?: (reason: string) => void;
}

export const useChatFileOrigin = () => usePaneRelations().chatFile ?? null;
export const useRememberChatFileOrigin = () =>
  usePaneRelations().rememberChatFile ?? null;
