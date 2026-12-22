import { type ReactNode, type RefObject, useId } from 'react';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';

export function AppViewPickerSurface({
  title,
  closeLabel,
  anchorRef,
  onClose,
  children,
}: {
  title: string;
  closeLabel: string;
  anchorRef?: RefObject<HTMLElement | null>;
  onClose(): void;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <ResponsiveDialogSurface
      layer="popover"
      anchorRef={anchorRef}
      ariaLabelledBy={titleId}
      onClose={onClose}
      overlayClassName="composer-popover-overlay"
      panelClassName="composer-popover-panel"
    >
      <ResponsiveDialogHeader
        titleId={titleId}
        title={title}
        closeLabel={closeLabel}
        onClose={onClose}
      />
      <div className="station-dialog__body content-stack">{children}</div>
    </ResponsiveDialogSurface>
  );
}
