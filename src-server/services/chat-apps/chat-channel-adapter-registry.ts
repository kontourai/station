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

export interface HostConfiguredChatChannelAdapter extends ChatChannelAdapter {
  /** Digest of the installed package whose declaration this transport serves. */
  readonly contentDigest: string;
}

const builtins: ReadonlySet<ChatAppId> = new Set(BUILTIN_CHAT_APP_IDS);

/** One kernel-owned registry per core. Stored rows never register an adapter. */
export class ChatChannelAdapterRegistry {
  private readonly adapters = new Map<ChatAppId, ChatChannelAdapter['send']>();

  constructor(
    adapters: readonly ChatChannelAdapter[] = [],
    private readonly admitted: (app: ChatAppId) => boolean = () => false,
  ) {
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
    return this.isBuiltin(app) || this.sender(app) !== undefined;
  }

  isBuiltin(app: ChatAppId): boolean {
    return builtins.has(app);
  }

  sender(app: ChatAppId): ChatChannelAdapter['send'] | undefined {
    const send = this.adapters.get(app);
    return send && this.admitted(app) ? send : undefined;
  }
}
