import { type RefObject, useEffect, useState } from 'react';

/**
 * Whether a start box that rests as one line is open. It opens when its field
 * has the focus, or anything in it that was reached by keyboard, so the
 * controls the line leaves out are there before the next Tab. A press on one
 * of the line's own pickers does not open it: that would move the picker from
 * under the finger. It closes when focus has left it, but not while one of its
 * menus, which stand outside it, is open. The second value opens it.
 */
export function useRestingLine(
  root: RefObject<HTMLElement | null>,
  enabled: boolean,
  /** One of its menus is up: it stays as it is, open or not. */
  menuOpen: boolean,
) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!enabled || menuOpen) return;
    let frame: number | undefined;
    const check = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      // Focus settles after the press or the menu that moved it.
      frame = requestAnimationFrame(() => {
        const box = root.current;
        const at = document.activeElement;
        if (!box) return;
        if (!box.contains(at)) {
          if (box.querySelector('[aria-expanded="true"]')) return;
          // A closing dialog restores its trigger on this frame. Keep the
          // tools visible until its focusin can cancel the pending close.
          if (at === document.body)
            frame = requestAnimationFrame(() => setOpen(false));
          else setOpen(false);
        } else if (at?.matches('textarea, :focus-visible')) setOpen(true);
      });
    };
    check();
    document.addEventListener('focusin', check);
    // A phone's keyboard put away takes the focus nowhere.
    document.addEventListener('focusout', check);
    document.addEventListener('pointerup', check);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', check);
      document.removeEventListener('pointerup', check);
    };
  }, [enabled, menuOpen, root]);
  return [enabled && open, () => setOpen(true)] as const;
}
