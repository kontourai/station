import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import { useOpenChatStatus } from '../../contexts/open-chat-status';
import { useToolNameWordsReady } from '../../utils/tool-name-words';
import type { HomeWorkItem } from './home-view-model';
import { buildWorkFacts, type WorkFactsById } from './work-facts';

const NO_EXTRA_SOURCES = {};

/**
 * The status facts for a host that holds session summaries and reads its
 * chats from the active-chats store (the dock, the sidebar). Home also passes the
 * wider records it holds (Tasks, remote environments).
 */
export function useWorkFacts(
  items: readonly HomeWorkItem[],
  sessions: readonly OrchestrationSessionSummary[],
  extra: Pick<
    Parameters<typeof buildWorkFacts>[0],
    'tasks' | 'remoteEnvironments' | 'inventoryById'
  > = NO_EXTRA_SOURCES,
): WorkFactsById {
  const chats = useOpenChatStatus();
  // A running tool's words load once one is on screen; recompute when they do.
  const [toolWordsNeeded, setToolWordsNeeded] = useState(false);
  const toolWordsReady = useToolNameWordsReady(toolWordsNeeded);
  const facts = useMemo(() => {
    void toolWordsReady;
    return buildWorkFacts({ items, chats, sessions, ...extra });
  }, [chats, items, sessions, extra, toolWordsReady]);
  const runningTool = [...facts.values()].some(
    (fact) => fact.activity?.toolName !== undefined,
  );
  useEffect(() => {
    if (runningTool) setToolWordsNeeded(true);
  }, [runningTool]);
  return facts;
}
