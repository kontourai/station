import { useConnections } from '@kontourai/station-connect';
import { useEffect } from 'react';
import { activeChatsStore } from '../contexts/active-chats-store';
import { navigationStore } from '../contexts/navigation-store';

/**
 * #6116: what this tab shows belongs to the Station it was shown on. The
 * dock's open chats and the place last left (route, open chat, Project) are
 * put away when the active saved connection changes, and brought back when it
 * is active again. Both move together, so the URL never names a chat the dock
 * no longer holds. Idempotent per connection.
 */
export function enterStationScope(connectionId: string): void {
  activeChatsStore.switchStation(connectionId);
  navigationStore.enterStation(connectionId);
}

/**
 * The paths into `enterStationScope`:
 *
 * - A person's switch: the connection provider's `onActiveConnectionSelected`
 *   (`ApiBaseContext`), synchronously as it commits, so a caller that
 *   switches and then navigates (a notification opening its conversation on
 *   the other Station) lands after it.
 * - Any other change of the active connection (another tab's switch, the
 *   active Station removed): this effect, once the connection has settled.
 *   While desktop's own Station is still being found, starting or stopping,
 *   the store briefly falls back to another saved connection by itself; that
 *   is not a switch, and the tab keeps its place and chats.
 *
 * Not tied to verification: an unreachable or older Station still renders
 * the dock. A passive effect, so the outgoing view's cleanups run against
 * the chats they belonged to.
 */
export function useStationScope(settled: boolean): void {
  const { activeConnection } = useConnections();
  const activeId = activeConnection?.id;
  useEffect(() => {
    if (settled && activeId) enterStationScope(activeId);
  }, [settled, activeId]);
}
