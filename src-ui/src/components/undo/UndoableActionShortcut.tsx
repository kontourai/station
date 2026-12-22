import type { ReactNode } from 'react';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { undoLatestAction } from './undoable-actions';

export {
  resetPendingUndoForTest,
  trackPendingUndo,
  undoLatestAction,
  untrackPendingUndo,
} from './undoable-actions';

/**
 * Registers Mod+Z for the most recent undoable action. Inside a text field,
 * editor or terminal the registry leaves Mod+Z to that field (#4383), so its
 * own Undo always wins.
 */
export function UndoableActionShortcut({ children }: { children: ReactNode }) {
  useKeyboardShortcut(
    'app.undoLastAction',
    'z',
    ['cmd'],
    'Undo last action',
    () => (undoLatestAction() ? undefined : false),
  );
  return children;
}
