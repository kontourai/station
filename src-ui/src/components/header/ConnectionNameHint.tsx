import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function ConnectionNameHint({
  anchor,
  id,
  label,
  onClose,
}: {
  anchor: HTMLElement;
  id: string;
  label: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 12, top: 0 });
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const width = ref.current?.getBoundingClientRect().width ?? 0;
    setPosition({
      left: Math.max(
        12,
        Math.min(
          window.innerWidth - width - 12,
          box.left + box.width / 2 - width / 2,
        ),
      ),
      top: box.bottom + 8,
    });
  }, [anchor]);
  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (!anchor.contains(event.target as Node)) onClose();
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className="tooltip app-toolbar__conn-tooltip"
      style={position}
    >
      {label}
    </div>,
    document.body,
  );
}
