import { useEffect, useId, useRef } from 'react';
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
  const by = useId();
  // Either of them alone holds it: the mouse may leave while the keyboard stays.
  const at = useRef({ pointer: false, focus: false });
  const hold = (change: Partial<typeof at.current>) => {
    Object.assign(at.current, change);
    holdPendingActions(undoKeys, by, at.current.pointer || at.current.focus);
  };
  // A row that goes away no longer has anybody at it.
  const keys = useRef(undoKeys);
  keys.current = undoKeys;
  useEffect(() => () => holdPendingActions(keys.current, by, false), [by]);
  return (
    <li
      className={`${of} ${of}__undone`}
      onMouseEnter={() => hold({ pointer: true })}
      onMouseLeave={() => hold({ pointer: false })}
      onFocus={() => hold({ focus: true })}
      onBlur={() => hold({ focus: false })}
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
