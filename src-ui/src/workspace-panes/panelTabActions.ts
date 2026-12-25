import type { ContextMenuAction } from '../components/ContextMenu';
import { type RegionId, regionLabel } from '../regions/region-model';
import type { RegionChromeTab } from './RegionChromeBar';

/** Where a tab goes, in the words of every panel menu, Chat's own included. */
export const moveToPanelLabel = (region: RegionId) =>
  region === 'main'
    ? 'Move to the main area'
    : `Move to the ${regionLabel(region).toLowerCase()} panel`;

/**
 * Every rare thing a person can do to a panel tab. The tab's right-click menu
 * and the header's "…" both draw this list, so they cannot differ.
 */
export function panelTabActions({
  tab,
  tabs,
  moveTargets,
  onMove,
  onClose,
}: {
  tab: RegionChromeTab;
  tabs: readonly RegionChromeTab[];
  moveTargets: readonly RegionId[];
  onMove?: (surfaceId: string, region: RegionId) => void;
  onClose?: (surfaceId: string) => void;
}): ContextMenuAction[] {
  const index = tabs.findIndex((entry) => entry.surfaceId === tab.surfaceId);
  const others = tabs.filter((entry) => entry.surfaceId !== tab.surfaceId);
  const right = tabs.slice(index + 1);
  const closeAll = (closing: readonly RegionChromeTab[]) => () => {
    for (const entry of closing) onClose?.(entry.surfaceId);
  };
  return [
    ...(onMove
      ? moveTargets.map((region) => ({
          key: `move-${region}`,
          label: moveToPanelLabel(region),
          onSelect: () => onMove(tab.surfaceId, region),
        }))
      : []),
    ...(onClose
      ? [
          {
            key: 'close',
            label: 'Close tab',
            separatorBefore: true,
            onSelect: closeAll([tab]),
          },
          ...(others.length > 0
            ? [
                {
                  key: 'close-others',
                  label: 'Close others',
                  onSelect: closeAll(others),
                },
              ]
            : []),
          ...(right.length > 0
            ? [
                {
                  key: 'close-right',
                  label: 'Close to the right',
                  onSelect: closeAll(right),
                },
              ]
            : []),
        ]
      : []),
  ];
}
