import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { fetchConversationById } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';

/** The chat an automation answers in, when that is a chat a person chose. */
export function automationChatId(
  job: Pick<SchedulerJob, 'target' | 'monitor' | 'projectId'> | undefined,
): string | undefined {
  return job?.target?.kind === 'conversation' && !job.monitor && !job.projectId
    ? job.target.conversationId
    : undefined;
}

/**
 * The chat an automation answers in: its name and its Agent. The chat decides
 * which Agent a run uses, so one stored on the automation says nothing here.
 */
export function useAutomationChat(
  conversationId: string | undefined,
  apiBase: string | undefined,
): {
  slug: string | undefined;
  /** What the chat is called, once it has a name. */
  title: string | undefined;
  pending: boolean;
} {
  // Asked here, not through the chat dock's own reader: sharing that file makes
  // it one more request before the first screen of every start.
  const read = useQuery({
    queryKey: ['automation-chat', apiBase, conversationId],
    queryFn: () => fetchConversationById(conversationId as string, apiBase),
    enabled: Boolean(conversationId && apiBase),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const slug = read.data?.agentSlug;
  return {
    // Chats from before Agents had public names carry Station's own as `default`.
    slug: slug === 'default' ? 'station' : slug,
    title: read.data?.title?.trim() || undefined,
    pending: Boolean(conversationId && apiBase) && read.isPending,
  };
}
