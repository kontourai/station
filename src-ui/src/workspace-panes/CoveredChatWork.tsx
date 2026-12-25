import {
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { useEffect } from 'react';
import {
  useInboxNeedsYouCount,
  useInboxWorking,
} from '../components/chat-dock/useInboxGroups';
import { useCoarseNow } from '../hooks/useCoarseNow';
import type { PanelWork } from '../regions/panel-marks';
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
export function CoveredChatWork({
  onWork,
}: {
  onWork: (work: PanelWork | null) => void;
}) {
  const sessions = useOrchestrationSessionsQuery().data ?? NO_SESSIONS;
  const items = useInboxWorkItems(NO_AGENTS, sessions);
  const facts = useWorkFacts(items, sessions);
  const now = useCoarseNow();
  const needsYou = useInboxNeedsYouCount(items, now, facts) > 0;
  const working = useInboxWorking(items, now, facts).size;
  useEffect(() => {
    onWork({ needsYou, working });
    return () => onWork(null);
  }, [needsYou, onWork, working]);
  return null;
}
