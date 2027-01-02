import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { createContext, useContext } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatLiveUsage } from '../../contexts/active-chats-state';
import type { useStats } from '../../contexts/StatsContext';
import type { ChatUsageAccountBinding } from './ChatUsageAccount';

/** What the context share of one conversation is derived from. */
export interface ContextPercentageSource {
  agentSlug: string;
  conversationId: string;
  apiBase: string;
  messageCount?: number;
  provider?: string;
  threadId?: string;
  /** A current provider observation can update the meter before refetch. */
  liveUsage?: Pick<
    ChatLiveUsage,
    'contextTokens' | 'contextWindowTokens' | 'contextPercent' | 'reportedCost'
  >;
}

export interface ChatUsageSource extends ContextPercentageSource {
  scope?: ApiRequestScope;
  account?: ChatUsageAccountBinding;
  engineName?: string;
  modelLabel?: { id: string; name: string };
  poll?: boolean;
  showContextCache?: boolean;
}

/** The meter's figures (see `useContextMeter` in `ContextPercentage`). */
export interface ContextMeter {
  percentage: number | null;
  reportedCost: ChatLiveUsage['reportedCost'] | undefined;
  stats: ReturnType<typeof useStats>['stats'];
  loading: boolean;
  error: ReturnType<typeof useStats>['error'];
  refetch: ReturnType<typeof useStats>['refetch'];
}

/**
 * One chat's usage, read once by `SharedChatUsage` and shared with the ring,
 * its popover, Setup and Usage. A module of its own so the lazily loaded
 * popover reads it without importing the ring's module back.
 */
export const ChatUsageContext = createContext<{
  source: ChatUsageSource;
  meter: ContextMeter;
  readTarget: StationConnection | null;
} | null>(null);

export function useSharedChatUsage() {
  return useContext(ChatUsageContext);
}
