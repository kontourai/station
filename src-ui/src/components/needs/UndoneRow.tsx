import { Button } from '../Button';
import type { CompletionPhase } from '../notifications/inbox-updates';
import { undoPendingAction } from '../undo/undoable-actions';

/**
 * A row marked done, in its own place while it can still come back. The bell
 * covers the pop-up that offers the same Undo on a page.
 */
export function UndoneRow({
  of,
  phase,
  undoKeys,
}: {
  /** The kind of row it stands for, so it keeps that row's height. */
  of: 'need-row' | 'finished-row';
  phase: CompletionPhase;
  /** Several where one row stood for several entries. */
  undoKeys: readonly string[];
}) {
  return (
    <li className={`${of} ${of}__undone`}>
      <span role="status">
        {phase === 'committing' ? 'Saving…' : 'Marked done'}
      </span>
      {phase === 'pending' && (
        <Button
          variant="ghost"
          tone="link"
          size="sm"
          onClick={() => undoKeys.forEach((key) => undoPendingAction(key))}
        >
          Undo
        </Button>
      )}
    </li>
  );
}
