import { useEffect, useRef } from 'react';
import { Button } from '../Button';
import {
  COMPLETION_WORDS,
  type CompletionPhase,
} from '../notifications/inbox-updates';
import {
  holdPendingActions,
  undoPendingAction,
} from '../undo/undoable-actions';

/**
 * A row marked done, in its own place while it can still come back. The bell
 * covers the pop-up that offers the same Undo on a page. Its time stops while
 * the pointer or the keyboard is here, so Undo can't leave under a slow hand.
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
  const held = useRef<readonly string[]>([]);
  const hold = (on: boolean) => {
    if (held.current.length > 0) holdPendingActions(held.current, false);
    held.current = on ? undoKeys : [];
    if (on) holdPendingActions(undoKeys, true);
  };
  // A row that goes away no longer has anybody at it.
  useEffect(() => () => holdPendingActions(held.current, false), []);
  return (
    <li
      className={`${of} ${of}__undone`}
      onMouseEnter={() => hold(true)}
      onMouseLeave={() => hold(false)}
      onFocus={() => hold(true)}
      onBlur={() => hold(false)}
    >
      <span role="status">{COMPLETION_WORDS[phase]}</span>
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
