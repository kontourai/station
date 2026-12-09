import {
  BUILTIN_CHAT_APP_IDS,
  CHAT_CHANNEL_ADAPTER_VERSION,
  type ChatAppId,
  type ChatDeliveryLogEntry,
  parseChatAppId,
} from '@kontourai/station-contracts/chat-app';

export type ChatChannelDeliveryContext = Omit<
  ChatDeliveryLogEntry,
  'id' | 'createdAt' | 'outcome'
>;

export interface ChatChannelAdapter {
  readonly id: ChatAppId;
  readonly version: typeof CHAT_CHANNEL_ADAPTER_VERSION;
  send(
    destination: Pick<
      ChatChannelDeliveryContext,
      'externalWorkspaceId' | 'externalChannelId' | 'externalThreadId'
    >,
    text: string,
  ): Promise<{ externalMessageId: string }>;
}

const builtins: ReadonlySet<ChatAppId> = new Set(BUILTIN_CHAT_APP_IDS);

/** One kernel-owned registry per core. Stored rows never register an adapter. */
export class ChatChannelAdapterRegistry {
  private readonly adapters = new Map<ChatAppId, ChatChannelAdapter['send']>();

  constructor(adapters: readonly ChatChannelAdapter[] = []) {
    for (const adapter of adapters) {
      if (
        !parseChatAppId(adapter.id) ||
        builtins.has(adapter.id) ||
        this.adapters.has(adapter.id) ||
        adapter.version !== CHAT_CHANNEL_ADAPTER_VERSION ||
        typeof adapter.send !== 'function'
      ) {
        throw new Error('Invalid or duplicate chat channel adapter');
      }
      this.adapters.set(adapter.id, adapter.send.bind(adapter));
    }
  }

  has(app: ChatAppId): boolean {
    return builtins.has(app) || this.adapters.has(app);
  }

  sender(app: ChatAppId): ChatChannelAdapter['send'] | undefined {
    return this.adapters.get(app);
  }
}
