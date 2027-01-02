import {
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { useLayoutEffect } from 'react';
import { useInboxWorking } from '../components/chat-dock/useInboxGroups';
import { useCoarseNow } from '../hooks/useCoarseNow';
import { useNeedsYou } from '../hooks/useNeedsYou';
import { reportPanelChat } from '../regions/panel-marks';
import type { DockRegionId } from '../regions/region-model';
import type { AgentSummary } from '../types';
import { useInboxWorkItems } from '../views/home/useInboxWorkItems';
import { useWorkFacts } from '../views/home/useWorkFacts';

const NO_AGENTS: AgentSummary[] = [];
const NO_SESSIONS: OrchestrationSessionSummary[] = [];

/**
 * Speaks for the chats while another tab covers Chat in a closed panel without
 * a bar. Chat is not mounted then, and a chat that needs the person would show
 * nowhere on the panel's button. Counted as the chat list counts them.
 */
export function CoveredChatWork({ region }: { region: DockRegionId }) {
  const sessions = useOrchestrationSessionsQuery().data ?? NO_SESSIONS;
  const items = useInboxWorkItems(NO_AGENTS, sessions);
  const facts = useWorkFacts(items, sessions);
  const now = useCoarseNow();
  const needsYou = useNeedsYou().chats > 0;
  const working = useInboxWorking(items, now, facts).size;
  useLayoutEffect(() => {
    reportPanelChat({ region, needsYou, working });
    return () => reportPanelChat(null);
  }, [needsYou, region, working]);
  return null;
}
