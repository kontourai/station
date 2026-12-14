import {
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';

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
        if (!bounds || event.button !== 0 || window.innerWidth <= 600) return;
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
