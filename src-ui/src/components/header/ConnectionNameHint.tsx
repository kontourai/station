import { useEffect } from 'react';
import { AnchoredMenu } from '../AnchoredMenu';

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
  useEffect(() => {
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return (
    <AnchoredMenu
      anchor={anchor}
      id={id}
      role="tooltip"
      placement="center"
      layer="--layer-popover"
      className="tooltip app-toolbar__conn-tooltip"
      onClose={onClose}
      style={{ pointerEvents: 'none' }}
    >
      {label}
    </AnchoredMenu>
  );
}
