import { useCallback, useEffect, useRef } from 'react';
import { useDockFoldsToOneRegion } from '../hooks/useIsMobile';
import {
  chatRegion,
  type DockRegionId,
  type RegionArrangement,
} from '../regions/region-model';
import { useNavigation } from './NavigationContext';
import { useRegionModelOptional } from './RegionModelContext';

type Placement = {
  before: RegionArrangement;
  placed: RegionArrangement;
  region: DockRegionId;
};

// The layout borrows the one Chat tab. Never undo a move, a new selection
// or a tab opened by the reader. Preserve any widths they adjusted.
function sameTabs(
  a: RegionArrangement,
  b: RegionArrangement,
  id: DockRegionId,
) {
  const x = a[id];
  const y = b[id];
  return (
    x.occupant === y.occupant &&
    x.panes.length === y.panes.length &&
    x.panes.every((pane, index) => pane === y.panes[index])
  );
}

export function useContextualChat(
  conversationId: string,
  enabled: boolean,
  startOpen: boolean,
) {
  const model = useRegionModelOptional();
  const folded = useDockFoldsToOneRegion();
  const { activeChat, setActiveChat } = useNavigation();
  const placement = useRef<Placement | undefined>(undefined);
  const latest = useRef(model);
  latest.current = model;
  const ready = !!model?.canRenderRegionSurfaces;
  const region = model && chatRegion(model.regions);
  const visible =
    !!model &&
    !!region &&
    model.regions[region].visible &&
    model.regions[region].occupant === 'chat' &&
    activeChat === conversationId;
  const open = useCallback(() => {
    const host = latest.current;
    if (!enabled || !host?.canRenderRegionSurfaces) return false;
    const before = host.readRegions();
    const outcome = host.openSurfaceInRegion(
      'chat',
      folded ? {} : { region: 'right' },
    );
    if (!outcome.ok || outcome.region === 'main') return false;
    if (!folded && !placement.current)
      placement.current = {
        before,
        placed: host.readRegions(),
        region: outcome.region,
      };
    setActiveChat(conversationId);
    return true;
  }, [conversationId, enabled, folded, setActiveChat]);
  const restore = useCallback(() => {
    const host = latest.current;
    const saved = placement.current;
    placement.current = undefined;
    if (!host || !saved) return;
    const { before, placed, region } = saved;
    const current = host.readRegions();
    const source = chatRegion(before);
    if (
      !sameTabs(placed, current, region) ||
      (source && !sameTabs(placed, current, source))
    )
      return;
    if (source && source !== region) host.placeSurface('chat', source);
    if (!source) host.removePane(region, 'chat');
    for (const id of new Set([region, source])) {
      if (!id) continue;
      const { panes, occupant, visible, maximized } = before[id];
      host.setRegion(id, { panes, occupant, visible, maximized });
    }
  }, []);
  const initial = useRef(false);
  useEffect(() => {
    if (!enabled || !ready) return;
    if (!initial.current && (!folded || startOpen)) open();
    initial.current = true;
  }, [enabled, ready, folded, startOpen, open]);
  useEffect(
    () => () => {
      initial.current = false;
      restore();
    },
    [restore],
  );
  const hide = () => {
    if (visible) model?.toggleSurface('chat');
  };
  return { visible, open, hide, folded };
}
