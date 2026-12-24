import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useConversationPointRead } from '../components/chat-dock/useSideChatRelation';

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
  const read = useConversationPointRead({
    enabled: Boolean(conversationId && apiBase),
    apiBase,
    conversationId,
  });
  const slug = read.data?.agentSlug;
  return {
    // Chats from before Agents had public names carry Station's own as `default`.
    slug: slug === 'default' ? 'station' : slug,
    title: read.data?.title?.trim() || undefined,
    pending: Boolean(conversationId && apiBase) && read.isPending,
  };
}
