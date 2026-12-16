import type React from 'react';
import { useIsMobile } from '../hooks/useIsMobile';
import { Dialog } from './Dialog';
import './SplitPaneLayout.css';

/** A supporting rail on desktop, or a focused detail sheet on a phone. */
export function SplitPaneCompanion({
  children,
  companion,
  sheet,
  inspection,
  className,
}: {
  children?: React.ReactNode;
  companion?: React.ReactNode;
  /**
   * The companion on a phone. `page` fills the screen instead of rising as a
   * sheet (a room's thread, #4795); Back still closes it.
   */
  sheet?: {
    label: string;
    onDismiss(): void;
    page?: boolean;
    historyMode?: React.ComponentProps<typeof Dialog>['historyMode'];
  };
  className?: string;
  /** A local supporting inspection slot; its content marks itself with data-companion-content. */
  inspection?: {
    containerFit: boolean;
    rootRef?: React.Ref<HTMLDivElement>;
    supportRef?: React.Ref<HTMLDivElement>;
  };
}) {
  const mobile = useIsMobile();
  if (inspection)
    return (
      <div
        ref={inspection.rootRef}
        className={`split-pane-companion split-pane-companion--inspection${inspection.containerFit ? ' split-pane-companion--container-fit' : ''}${className ? ` ${className}` : ''}`}
      >
        <div
          className="split-pane-companion__support"
          ref={inspection.supportRef}
        >
          {companion}
        </div>
        <div className="split-pane-companion__main">{children}</div>
      </div>
    );
  return (
    <div
      className={`split-pane-companion${sheet ? ' split-pane-companion--detail' : ''}`}
    >
      <div className="split-pane-companion__main">{children}</div>
      {companion &&
        (mobile ? (
          sheet ? (
            <Dialog
              title={sheet.label}
              closeLabel={`Close ${sheet.label.toLowerCase()}`}
              onClose={sheet.onDismiss}
              historyMode={sheet.historyMode}
              size="lg"
              panelClassName={`split-pane-companion__sheet${sheet.page ? ' split-pane-companion__page' : ''}`}
              overlayClassName={
                sheet.page ? 'split-pane-companion__page-overlay' : undefined
              }
            >
              {companion}
            </Dialog>
          ) : null
        ) : (
          <div className="split-pane-companion__aside">{companion}</div>
        ))}
    </div>
  );
}
