import {
  createDialogSurface,
  dialogBackdropClass,
  dialogPanelAttributes,
} from '@kontourai/station-shared/dialog-surface';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

export function PackageDialog({
  title,
  className,
  headerContent,
  children,
  footer,
  onClose,
}: {
  title: string;
  className: string;
  headerContent?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [mount] = useState(createDialogSurface);
  useLayoutEffect(() => {
    if (!backdrop.current || !panel.current) return;
    return mount({
      backdrop: backdrop.current,
      panel: panel.current,
      onClose: () => close.current(),
    });
  }, [mount]);

  const attributes = dialogPanelAttributes(titleId);
  return (
    <div ref={backdrop} className={dialogBackdropClass}>
      <div
        {...attributes}
        ref={panel}
        className={`${attributes.className} ${className}`}
      >
        <header className="station-dialog-header">
          <h3 id={titleId} className="station-dialog-title">
            {title}
          </h3>
          {headerContent}
        </header>
        {children}
        {footer && <footer className="station-dialog-footer">{footer}</footer>}
      </div>
    </div>
  );
}
