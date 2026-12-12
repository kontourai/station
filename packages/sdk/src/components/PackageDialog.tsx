import {
  createDialogSurface,
  dialogBackdropClass,
  dialogPanelClass,
} from '@kontourai/station-shared/dialog-surface';
import '@kontourai/station-shared/dialog-surface.css';
import {
  type ReactNode,
  useEffect,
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
  returnFocusTarget,
}: {
  title: string;
  className: string;
  headerContent?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  returnFocusTarget?: HTMLElement;
}) {
  const titleId = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [{ mount, isolateBackground }] = useState(createDialogSurface);
  useLayoutEffect(() => {
    if (!backdrop.current || !panel.current) return;
    return mount({
      backdrop: backdrop.current,
      panel: panel.current,
      onClose: () => close.current(),
      returnFocusTarget,
    });
  }, [mount, returnFocusTarget]);
  useEffect(isolateBackground);

  return (
    <div ref={backdrop} className={dialogBackdropClass}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={panel}
        className={`${dialogPanelClass} ${className}`}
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
