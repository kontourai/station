import { type RefObject, useLayoutEffect } from 'react';
import { slideOffset, watchSpaceAbove } from '../../lib/space-above';

const ROOM_MIN_HEIGHT_PX = 320;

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
    // The space kept for the dock. Read on opening, on a window resize and
    // when the keyboard opens or closes. A row above the room reuses it, so
    // a dock that is open at that moment does not resize the room behind it.
    let clearance = 0;
    const update = () => {
      const probe = document.createElement('div');
      probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;height:calc(var(--dock-slot-size, 0px) + var(--safe-bottom, 0px))';
      element.append(probe);
      clearance = keyboardOpen ? 0 : probe.getBoundingClientRect().height;
      probe.remove();
      place();
    };
    const place = () => {
      // Where the room rests with every ancestor scrolled to its top.
      let top = element.getBoundingClientRect().top - slideOffset(element);
      for (let node = element.parentElement; node; node = node.parentElement)
        top += node.scrollTop;
      const below = parseFloat(
        getComputedStyle(element.closest('.project-page__layout') ?? element)
          .paddingBottom,
      );
      // The layout viewport, not `innerHeight`: with the iOS keyboard open
      // `innerHeight` is only the part above the keyboard, while the page
      // keeps its full height and is scrolled up behind it.
      const available =
        document.documentElement.clientHeight -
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
    const stopWatching = watchSpaceAbove(element, place);
    return () => {
      stopWatching();
      window.removeEventListener('resize', update);
      element.style.minHeight = '';
    };
  }, [ref, enabled, keyboardOpen]);
}
