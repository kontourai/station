import { type ComponentProps, useEffect, useState } from 'react';
import { Button } from './Button';
import { ContextMenu } from './ContextMenu';
import { loadedMenus, loadMenus } from './menu-loader';
import type { RowMenuCommands } from './RowMenuCommands';
import { SkeletonList } from './Skeleton';

/** The gesture is already claimed. Preserve its point and dismiss even while
 * the first request is in flight. Unmounting abandons just this opening. */
export function MenuLoad(props: ComponentProps<typeof RowMenuCommands>) {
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
  if (panels) return <panels.RowMenuCommands {...props} />;
  return (
    <ContextMenu
      key={failed ? 'retry' : 'pending'}
      origin={props.origin}
      returnFocus={'returnFocus' in props ? props.returnFocus : undefined}
      at={props.at}
      label="Actions"
      onClose={props.onClose}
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
        <SkeletonList
          count={1}
          compact
          withIcon={false}
          label="Loading actions"
        />
      )}
    </ContextMenu>
  );
}
