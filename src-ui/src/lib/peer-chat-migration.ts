import type { StationConnection } from '../connections/station-connection';
import { outboundStationIdentity } from '../connections/station-state';
import type { ChatUIState } from '../contexts/active-chats-state';
import { passivePeerChatBackup } from './peer-chat';

/** Import first: a crash or a refused chat write can safely repeat this step. */
export async function migratePeerChatState(
  chatKey: string,
  chat: ChatUIState,
  connection: StationConnection,
): Promise<Partial<ChatUIState>> {
  const legacy = chat.peerChat;
  if (
    !legacy ||
    chat.peerChatInvalid ||
    chat.stationBindingInvalid ||
    !connection.isCurrent() ||
    connection.routeKind !== 'relay' ||
    connection.environmentId !== legacy.environmentId
  )
    throw new Error('The original paired Station connection is unavailable.');
  let disposition: 'held' | 'observing' | 'settled' | undefined;
  if (legacy.pending) {
    const { outboundDispatch } = await import('./outboundQueue');
    if (!connection.isCurrent())
      throw new Error('The original paired Station connection is unavailable.');
    disposition = await outboundDispatch.importLegacy(
      {
        station: outboundStationIdentity(connection),
        clientTurnId: legacy.pending.id,
        sessionId: chatKey,
        conversationId: legacy.conversationId,
        agentSlug: legacy.agentId,
        executionAgentId: legacy.executionAgentId,
        executionOnCurrentStation: true,
        expectedDefinitionFingerprint: legacy.expectedDefinitionFingerprint,
        projectSlug: legacy.projectSlug,
        content: legacy.pending.text,
        model: legacy.model,
        providerOptions: legacy.providerOptions,
        requestedModel: chat.requestedModel,
        requestedProviderOptions: chat.requestedProviderOptions,
      },
      legacy.pending.dispatched,
    );
  }
  if (!connection.isCurrent())
    throw new Error('The paired Station connection changed.');
  return {
    stationBinding: connection.binding,
    conversationId: legacy.conversationId,
    currentSessionId: legacy.sessionId,
    agentSlug: legacy.agentId,
    executionAgentId: legacy.executionAgentId,
    executionOnCurrentStation: true,
    expectedDefinitionFingerprint: legacy.expectedDefinitionFingerprint,
    projectSlug: legacy.projectSlug,
    projectName: legacy.projectName,
    model: legacy.model,
    providerOptions: legacy.providerOptions,
    peerChat: undefined,
    peerChatLegacy: passivePeerChatBackup(chat.peerChatLegacy ?? legacy),
    peerChatTranscript: chat.peerChatTranscript ?? chat.messages,
    ...(legacy.pending &&
    disposition === 'held' &&
    !chat.queuedMessageMetadata?.some(
      (entry) => entry.id === legacy.pending?.id,
    )
      ? {
          queuedMessages: [legacy.pending.text, ...chat.queuedMessages],
          queuedMessageMetadata: [
            { id: legacy.pending.id, mode: 'queue' as const },
            ...(chat.queuedMessageMetadata ?? []),
          ],
        }
      : {}),
  };
}
