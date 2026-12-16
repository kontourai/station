/** Input that also counts as attention (the focus reporter's set). */
const INPUT_EVENTS = [
  'pointerdown',
  'pointermove',
  'keydown',
  'wheel',
  'touchstart',
] as const;

export function subscribeToTurnInput(onInput: () => void) {
  for (const type of INPUT_EVENTS)
    window.addEventListener(type, onInput, { passive: true, capture: true });
  return () => {
    for (const type of INPUT_EVENTS)
      window.removeEventListener(type, onInput, { capture: true });
  };
}
