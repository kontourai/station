import { useLayoutEffect } from 'react';
import { reportPanelChat } from '../../regions/panel-marks';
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
  const { needsYou, working } = props;
  useLayoutEffect(() => {
    reportPanelChat({ region: 'bottom', needsYou: needsYou > 0, working });
    return () => reportPanelChat(null);
  }, [needsYou, working]);
  return (
    <InRegionChrome slot="leading">
      <ClosedChatsFacts {...props} />
    </InRegionChrome>
  );
}
