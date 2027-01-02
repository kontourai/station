import {
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/**
 * How far up from the window's bottom edge the composer a call was opened
 * from reaches, as `--call-composer-clearance` (ChatVoiceCall.css). The card
 * and the minimized strip stand on the window's bottom right, which on a
 * computer is where the composer's message field, Agent & model and Send
 * are: they stand above it instead.
 */
export function useComposerClearance(
  composer: RefObject<HTMLElement | null>,
  enabled: boolean,
): CSSProperties | undefined {
  const [clearance, setClearance] = useState<number>();
  useLayoutEffect(() => {
    const element = composer.current;
    if (!enabled || !element) {
      setClearance(undefined);
      return;
    }
    const update = () => {
      const bounds = element.getBoundingClientRect();
      // A hidden composer (a collapsed dock) has nothing to stand clear of.
      setClearance(
        bounds.height > 0
          ? Math.max(0, Math.round(window.innerHeight - bounds.top))
          : undefined,
      );
    };
    update();
    // Without a ResizeObserver (jsdom) the window's own resizes still count.
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(update);
    observer?.observe(element);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [composer, enabled]);
  return clearance === undefined
    ? undefined
    : ({ '--call-composer-clearance': `${clearance}px` } as CSSProperties);
}

export function useCallPosition(panel: RefObject<HTMLElement | null>) {
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const pointer = useRef<{ id: number; x: number; y: number } | undefined>(
    undefined,
  );
  useEffect(() => {
    const reset = () => setPosition(undefined);
    window.addEventListener('resize', reset);
    return () => window.removeEventListener('resize', reset);
  }, []);
  return {
    style: position && { ...position, bottom: 'auto', insetInlineEnd: 'auto' },
    handle: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        const bounds = panel.current?.getBoundingClientRect();
        if (!bounds || event.button !== 0) return;
        pointer.current = {
          id: event.pointerId,
          x: event.clientX - bounds.left,
          y: event.clientY - bounds.top,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const drag = pointer.current;
        if (!drag || drag.id !== event.pointerId || !panel.current) return;
        setPosition({
          left: Math.max(
            0,
            Math.min(
              window.innerWidth - panel.current.offsetWidth,
              event.clientX - drag.x,
            ),
          ),
          top: Math.max(
            0,
            Math.min(
              window.innerHeight - panel.current.offsetHeight,
              event.clientY - drag.y,
            ),
          ),
        });
      },
      onLostPointerCapture() {
        pointer.current = undefined;
      },
    },
    reset: () => setPosition(undefined),
  };
}
