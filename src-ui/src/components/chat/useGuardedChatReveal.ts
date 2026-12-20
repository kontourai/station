import { useEffect, useRef } from 'react';
import { useLayoutChatPlacement } from '../../app-shell/chat-placement';
import { navigationStore } from '../../contexts/navigation-store';
import { useRegionModel } from '../../contexts/RegionModelContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import { useDockFoldsToOneRegion } from '../../hooks/useIsMobile';
import {
  panesHiddenByReveal,
  resolveRegionSurface,
} from '../../regions/region-model';

/**
 * Show Chat for an explicit "open this conversation" from outside it — a
 * knowledge document, a Task's answer, a plan — through the canonical reveal
 * (`useShowSurface`: the Coding centre's Chat page where it owns Chat, else
 * Chat's region).
 *
 * Every pane that reveal would take off screen and that holds unsaved work —
 * one sharing Chat's region, the pane a phone layer shows over Chat — asks
 * its own guard first, once each, before anything changes. The prediction
 * reads the arrangement the model last committed (`readRegions`), which is
 * what the reveal starts from. When the last guard answers, the open is
 * admitted again and the prediction made again. It opens nothing when
 * admission was lost, when a guarded pane the reveal would now hide was not
 * asked, or when a guard was registered for one of them while the question
 * was open — unsaved work nobody was asked about, the case navigation's own
 * guard generation revokes. Cancel changes nothing, and so does a request
 * whose inspection went away while it waited.
 *
 * Nothing is asked where the reveal is no region reveal (the Coding centre's
 * page, or no region shell rendered, when it is a deep link and navigation's
 * own guards apply). Where a Chat workspace layout owns the viewport, Chat is
 * already the page: selecting the conversation shows it, and no reveal runs —
 * the deep link would leave that layout.
 */
export function useGuardedChatReveal() {
  // A guard can answer long after the click: what it answers into is the
  // shell as it is then, not as the click's render saw it.
  const current = {
    model: useRegionModel(),
    showSurface: useShowSurface(),
    placement: useLayoutChatPlacement(),
    alone: useDockFoldsToOneRegion(),
  };
  const latest = useRef(current);
  latest.current = current;
  const waiting = useRef(new Set<() => void>());
  useEffect(() => {
    const requests = waiting.current;
    return () => {
      for (const end of [...requests]) end();
    };
  }, []);
  const guardedPanesHidden = (): string[] => {
    const { model, placement, alone } = latest.current;
    const chat = resolveRegionSurface('chat');
    if (placement !== 'none' || !model.canRenderRegionSurfaces || !chat)
      return [];
    return panesHiddenByReveal(
      model.readRegions(),
      'chat',
      chat.defaultRegion,
      alone,
    ).filter((owner) => navigationStore.hasNavigationGuard(owner));
  };
  return (request: {
    admit: () => boolean;
    open: () => void;
    after?: () => void;
  }) => {
    if (!request.admit()) return;
    const asked = guardedPanesHidden();
    const layer = latest.current.model.phoneLayer;
    const registered = new Set<string>();
    const stop = navigationStore.subscribeNavigationGuardOwners((owner) =>
      registered.add(owner),
    );
    let live = true;
    const end = () => {
      if (!live) return;
      live = false;
      stop();
      waiting.current.delete(end);
    };
    waiting.current.add(end);
    const canProceed = () =>
      live &&
      request.admit() &&
      latest.current.model.phoneLayer === layer &&
      !guardedPanesHidden().some(
        (owner) => !asked.includes(owner) || registered.has(owner),
      );
    const proceed = () => {
      if (!canProceed()) {
        end();
        return;
      }
      const open = () => {
        end();
        request.open();
        if (latest.current.placement !== 'viewport')
          latest.current.showSurface('chat');
        request.after?.();
      };
      if (layer) {
        void latest.current.model
          .closePhoneLayer(open, canProceed)
          .finally(end);
      } else open();
    };
    const ask = (owners: readonly string[]) => {
      const [owner, ...rest] = owners;
      if (owner === undefined) {
        proceed();
        return;
      }
      navigationStore.runNavigationGuards(() => ask(rest), end, { owner });
    };
    ask(asked.filter((owner) => owner !== layer?.surfaceId));
  };
}
