import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { ManagedPolicyProvider } from '../../contexts/ManagedPolicyContext';
import type { ChatMessage } from '../../types';
import type { MessageDeliveryState } from '../../utils/messageDeliveryState';
import type { DeliveryPort } from './DeliveryPort';

/** Explicit host/read-only adapters may lack a Station lease during adoption. */
export interface ConversationConnection {
  apiBase: string;
  requestScope?: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  station?: StationConnection;
  /** Record adapters never write bookkeeping into the dock's tab store. */
  record?: {
    readOnly: boolean;
    onAnswered?: () => void;
    answeringDeniedReason?: string;
    deliveryFor?: (
      message: ChatMessage,
    ) => { state: MessageDeliveryState; port: DeliveryPort } | undefined;
  };
}

/** Records and paired chats must not hand answer IDs or text to host services. */
export function supportsHostAnswerActions(
  connection: ConversationConnection | null,
) {
  return (
    !connection?.record &&
    (!connection?.station || connection.station.routeKind === 'host')
  );
}

export const ConversationConnectionContext =
  createContext<ConversationConnection | null>(null);

export function ConversationConnectionProvider({
  value,
  children,
}: {
  value: ConversationConnection;
  children: ReactNode;
}) {
  return (
    <ConversationConnectionContext.Provider value={value}>
      {children}
    </ConversationConnectionContext.Provider>
  );
}

export function useConversationConnection() {
  const connection = useContext(ConversationConnectionContext);
  if (!connection)
    throw new Error('ConversationConnectionProvider is required');
  return connection;
}

/** Transitional read-only Task/detail adapters are migrated in P2. */
export function useOptionalConversationConnection() {
  return useContext(ConversationConnectionContext);
}

/** A target policy read belongs to the approval picker, not every conversation control. */
export function ConversationManagedPolicyProvider({
  children,
}: {
  children: ReactNode;
}) {
  const target = useOptionalConversationConnection();
  return target?.station && target.station.routeKind !== 'host' ? (
    <ManagedPolicyProvider
      target={{
        targetApiBase: target.apiBase,
        runtimeKey: target.station.runtimeKey,
        requestScope: target.station.requestScope,
      }}
    >
      {children}
    </ManagedPolicyProvider>
  ) : (
    children
  );
}

/**
 * #5869: whether the chat's own Station holds one of its Sessions: no fork,
 * side chat, edit and resend, new chat, New Task, Add to Task, share,
 * another Agent, another engine or a reset. Asked for every Session, whatever
 * its id: a continuation or a delegate of a rule's chat has an ordinary id.
 * The server refuses the same actions whatever any preview says; this read
 * only keeps the menus to what it allows. Until it answers, or if it fails,
 * nothing is withheld and the server's refusal explains itself. A chat on a
 * paired Station has none of these actions here, so nothing is asked.
 */
export function useAutomationChatHold(
  sessionId: string | undefined,
  connection: {
    apiBase?: string;
    requestScope?: ApiRequestScope;
    station?: Pick<StationConnection, 'routeKind'>;
  },
): string | undefined {
  const { apiBase, requestScope } = connection;
  const asked =
    sessionId !== undefined && connection.station?.routeKind !== 'relay';
  const hold = useQuery({
    queryKey: [
      'automation-chat-hold',
      apiBase ?? 'default',
      requestScope?.authorityKey ?? null,
      sessionId,
    ],
    enabled: asked,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { readAutomationChatHeldReason } = await import(
        '../automationChatHold'
      );
      return readAutomationChatHeldReason(
        sessionId!,
        apiBase,
        requestScope,
        signal,
      );
    },
  });
  return asked ? (hold.data ?? undefined) : undefined;
}

/**
 * #5869: whether the chat on screen holds its content. A message's own
 * actions (Add to Task, Share) read it, so the chat decides once.
 */
export const AutomationChatHeldContext = createContext<string | undefined>(
  undefined,
);

export function useAutomationChatHeld(): boolean {
  return Boolean(useContext(AutomationChatHeldContext));
}
