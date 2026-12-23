import { type RefObject, useLayoutEffect } from 'react';

const ROOM_MIN_HEIGHT_PX = 320;

/**
 * Where layout puts the element's top, with every ancestor scrolled to its
 * top. A route slides into place while its room mounts (`route-enter`), and
 * `getBoundingClientRect` includes that slide: measured as drawn, the room
 * stayed up to 4px short for as long as it was open. Leaving out the vertical
 * offset of each transform gives the settled position on the first
 * measurement, so nothing moves when the slide ends.
 */
function restingTop(element: HTMLElement): number {
  let top = element.getBoundingClientRect().top;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    if (node !== element) top += node.scrollTop;
    const { transform } = getComputedStyle(node);
    if (transform && transform !== 'none')
      top -= new DOMMatrixReadOnly(transform).m42;
  }
  return top;
}

/**
 * The full room fills the layout viewport below its own top and above the
 * dock, so its composer stays on screen. The dock's band is the shell's dock
 * slot plus the safe area (the parts of `--dock-bottom-clearance` that are not
 * the keyboard; RoomComposer lifts itself over the keyboard), read through a
 * probe because the properties are unresolved calc()s until something uses
 * them.
 */
export function useFillPageHeight(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  /**
   * The on-screen keyboard covers the dock's band too, so while it is open
   * the room reserves nothing for the dock: the composer's lift (the
   * keyboard's height) then lands it on the keyboard's top edge, with no
   * band between them, on a phone's full-screen room as on the page (#4795).
   */
  keyboardOpen = false,
) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const update = () => {
      const probe = document.createElement('div');
      probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;height:calc(var(--dock-slot-size, 0px) + var(--safe-bottom, 0px))';
      element.append(probe);
      const clearance = keyboardOpen ? 0 : probe.getBoundingClientRect().height;
      probe.remove();
      const top = restingTop(element);
      const below = parseFloat(
        getComputedStyle(element.closest('.project-page__layout') ?? element)
          .paddingBottom,
      );
      const available =
        window.innerHeight -
        clearance -
        top -
        (Number.isFinite(below) ? below : 0);
      // A floor, not a fixed height: when the room's chrome leaves too
      // little for the messages, the room grows and the page scrolls.
      // Layout works in 64ths of a pixel. Boxes measured inside the slide
      // carry float error (49.000004), which would cost Math.floor a pixel.
      element.style.minHeight = `${Math.max(
        ROOM_MIN_HEIGHT_PX,
        Math.floor(Math.round(available * 64) / 64),
      )}px`;
    };
    update();
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      element.style.minHeight = '';
    };
  }, [ref, enabled, keyboardOpen]);
}
