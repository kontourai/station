import { type ComponentProps, useEffect, useState } from 'react';
import { AnchoredMenu } from './AnchoredMenu';
import { Button } from './Button';
import type { InboxContextMenu } from './chat-dock/InboxContextMenu';
import './ContextMenu.css';
import { loadedMenus, loadMenus } from './menu-loader';

/** The gesture is already claimed. Preserve its point and dismiss even while
 * the first request is in flight. Unmounting abandons just this opening. */
export function MenuLoad(props: ComponentProps<typeof InboxContextMenu>) {
  const [panels, setPanels] = useState(loadedMenus);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (panels || failed) return;
    let active = true;
    void loadMenus().then(
      (module) => {
        if (active) setPanels(module);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [panels, failed]);
  if (panels) return <panels.InboxContextMenu {...props} />;
  return (
    <AnchoredMenu
      key={failed ? 'retry' : 'pending'}
      anchor={props.origin}
      at={props.at}
      label="Actions"
      onClose={props.onClose}
      className="menu-surface context-menu"
      backdropLabel="Close menu"
      backdropClassName="context-menu__backdrop"
    >
      {failed ? (
        <Button
          variant="ghost"
          role="menuitem"
          onClick={(event) => {
            event.stopPropagation();
            setFailed(false);
          }}
        >
          Couldn't load actions. Retry
        </Button>
      ) : (
        <span role="status">Loading actions…</span>
      )}
    </AnchoredMenu>
  );
}
