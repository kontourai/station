import { InRegionChrome } from '../../workspace-panes/InRegionChrome';
import { ClosedChatsFacts } from './ClosedChatsSummary';

/**
 * Chat's part of the closed dock's button (`RegionChromeBar`): its name and
 * the one mark about its chats.
 */
export function ClosedDockChats(props: {
  needsYou: number;
  working: number;
  unread: number;
}) {
  return (
    <InRegionChrome slot="leading">
      <ClosedChatsFacts {...props} />
    </InRegionChrome>
  );
}
