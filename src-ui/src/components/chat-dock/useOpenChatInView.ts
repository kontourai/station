import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';

/**
 * Keeps the open chat's row in sight in the Chats list: when another chat is
 * opened, when the order changes, and when a panel below takes the list's
 * height. It scrolls the list only, and only as far as the row needs. Without
 * a row for the open chat (filtered out, in a folded section) nothing moves.
 *
 * The list is the person's while they are in it: with the pointer over it or
 * the keyboard inside, a new order waits until they leave, and a row they
 * pressed stays under the pointer. Once they scrolled the row away, it stays
 * away until another chat is opened.
 */
export function useOpenChatInView(
  root: RefObject<HTMLElement | null>,
  chat: string | null | undefined,
  shown: boolean,
) {
  const follows = useRef(true);
  const pointerInside = useRef(false);
  const find = useCallback(() => {
    const list = root.current?.querySelector<HTMLElement>(
      '.chat-dock-inbox__scroll',
    );
    const row = list?.querySelector(
      '.inbox-row__open[aria-current]',
    )?.parentElement;
    if (!list?.clientHeight || !row) return null;
    const box = list.getBoundingClientRect();
    const { top, bottom, height } = row.getBoundingClientRect();
    return { list, height, above: box.top - top, below: bottom - box.bottom };
  }, [root]);
  const keep = useCallback(
    (because: 'opened' | 'order' | 'room') => {
      const at = follows.current ? find() : null;
      if (!at) return;
      const { list, height, above, below } = at;
      const inUse =
        pointerInside.current || list.contains(document.activeElement);
      const gone = above >= height || below >= height;
      if (inUse && because !== 'room' && !(because === 'opened' && gone))
        return;
      // A row higher than the list shows its top.
      if (above > 0) list.scrollTop -= Math.ceil(above);
      else if (below > 0)
        list.scrollTop += Math.min(Math.ceil(below), Math.floor(-above));
    },
    [find],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: another chat, or the list shown again, is followed anew.
  useLayoutEffect(() => {
    follows.current = true;
    keep('opened');
  }, [chat, keep, shown]);
  useEffect(() => {
    const list = shown
      ? root.current?.querySelector('.chat-dock-inbox__scroll')
      : null;
    if (!list) return;
    // Where the row stands among the rows. When rows move, the browser shifts
    // the list so that what is being read stays put: nobody scrolled then.
    let place: number | undefined;
    const scrolled = () => {
      const at = find();
      if (!at) return;
      const now = Math.round(at.list.scrollTop - at.above);
      if (now === place) follows.current = at.above <= 1 && at.below <= 1;
      place = now;
    };
    scrolled();
    // Only once the pointer or the keyboard is really out of the list.
    let frame = 0;
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => keep('order'));
    };
    const entered = () => {
      pointerInside.current = true;
    };
    const pointerLeft = () => {
      pointerInside.current = false;
      settle();
    };
    const focusLeft = (event: Event) => {
      const to = event instanceof FocusEvent ? event.relatedTarget : null;
      if (!(to instanceof Node && list.contains(to))) settle();
    };
    list.addEventListener('scroll', scrolled, { passive: true });
    list.addEventListener('pointerenter', entered);
    // A list opened under the pointer is told so by its first move.
    list.addEventListener('pointermove', entered);
    list.addEventListener('pointerleave', pointerLeft);
    list.addEventListener('focusout', focusLeft);
    const size =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => keep('room'));
    size?.observe(list);
    // The order is the list's own; it can change without a word to its host.
    const order = new MutationObserver(() => keep('order'));
    order.observe(list, {
      childList: true,
      subtree: true,
      attributeFilter: ['aria-current'],
    });
    return () => {
      list.removeEventListener('scroll', scrolled);
      list.removeEventListener('pointerenter', entered);
      list.removeEventListener('pointermove', entered);
      list.removeEventListener('pointerleave', pointerLeft);
      list.removeEventListener('focusout', focusLeft);
      pointerInside.current = false;
      size?.disconnect();
      order.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [find, keep, root, shown]);
}
