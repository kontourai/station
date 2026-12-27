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
        list.matches(':hover') || list.contains(document.activeElement);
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
  // Every render: the order is the list's own, made from what it is given.
  useLayoutEffect(() => keep('order'));
  useEffect(() => {
    const list = shown
      ? root.current?.querySelector('.chat-dock-inbox__scroll')
      : null;
    if (!list) return;
    const scrolled = () => {
      const at = find();
      if (at) follows.current = at.above <= 1 && at.below <= 1;
    };
    // Only once the pointer or the keyboard is really out of the list.
    let frame = 0;
    const left = (event: Event) => {
      const to = event instanceof FocusEvent ? event.relatedTarget : null;
      if (to instanceof Node && list.contains(to)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => keep('order'));
    };
    list.addEventListener('scroll', scrolled, { passive: true });
    list.addEventListener('pointerleave', left);
    list.addEventListener('focusout', left);
    const size =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => keep('room'));
    size?.observe(list);
    return () => {
      list.removeEventListener('scroll', scrolled);
      list.removeEventListener('pointerleave', left);
      list.removeEventListener('focusout', left);
      size?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [find, keep, root, shown]);
}
