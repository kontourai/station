import { useEffect, useState } from 'react';

/** Somebody is in the middle of writing: a focused field that holds text. */
function somebodyIsTyping(): boolean {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
    return field.value.trim() !== '';
  return (
    field instanceof HTMLElement &&
    field.isContentEditable &&
    (field.textContent ?? '').trim() !== ''
  );
}

/**
 * Whether something that is due may show now. It waits while somebody is
 * typing, and shows once they leave the field or it is empty again. What is
 * already on screen stays when they start to type.
 */
export function useHeldWhileTyping(due: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!due) {
      setShown(false);
      return;
    }
    if (shown) return;
    let timer: number | undefined;
    // After the event: focus has moved, and a sent message has left its field.
    const look = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!somebodyIsTyping()) setShown(true);
      });
    };
    if (somebodyIsTyping()) {
      document.addEventListener('focusout', look);
      document.addEventListener('input', look);
      document.addEventListener('keyup', look);
    } else setShown(true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('focusout', look);
      document.removeEventListener('input', look);
      document.removeEventListener('keyup', look);
    };
  }, [due, shown]);
  return due && shown;
}
