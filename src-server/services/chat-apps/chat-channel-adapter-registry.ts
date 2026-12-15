import {
  BUILTIN_CHAT_APP_IDS,
  CHAT_CHANNEL_ADAPTER_VERSION,
  type ChatAppId,
  type ChatDeliveryLogEntry,
  parseChatAppId,
} from '@kontourai/station-contracts/chat-app';

import type { BuzzThread } from './buzz-thread.js';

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

interface BuzzThreadAdapter extends Pick<ChatChannelAdapter, 'id' | 'version'> {
  readBuzzThread(): BuzzThread | undefined;
  send?: never;
}

export type HostConfiguredChatChannelAdapter = (
  | ChatChannelAdapter
  | BuzzThreadAdapter
) & {
  /** Digest of the installed package whose declaration this transport serves. */
  readonly contentDigest: string;
};

interface ChatChannelTransport {
  readonly readBuzzThread?: BuzzThreadAdapter['readBuzzThread'];
  readonly send?: ChatChannelAdapter['send'];
}

interface ChatChannelAdmission extends ChatChannelTransport {
  /** Recheck live policy and selection without scanning package bytes under a write lock. */
  isCurrent(): boolean;
}

const builtinAdmission: ChatChannelAdmission = { isCurrent: () => true };
const builtins: ReadonlySet<ChatAppId> = new Set(BUILTIN_CHAT_APP_IDS);

/** One kernel-owned registry per core. Stored rows never register an adapter. */
export class ChatChannelAdapterRegistry {
  private readonly adapters = new Map<ChatAppId, ChatChannelTransport>();

  constructor(
    adapters: readonly (ChatChannelAdapter | BuzzThreadAdapter)[] = [],
    private readonly verify: (
      app: ChatAppId,
    ) => Promise<(() => boolean) | undefined> = async () => undefined,
  ) {
    for (const adapter of adapters) {
      if (
        !parseChatAppId(adapter.id) ||
        !adapter.id.includes(':') ||
        this.adapters.has(adapter.id) ||
        adapter.version !== CHAT_CHANNEL_ADAPTER_VERSION ||
        ('readBuzzThread' in adapter
          ? typeof adapter.readBuzzThread !== 'function' ||
            adapter.send !== undefined
          : typeof adapter.send !== 'function')
      ) {
        throw new Error('Invalid or duplicate chat channel adapter');
      }
      this.adapters.set(
        adapter.id,
        'readBuzzThread' in adapter
          ? { readBuzzThread: adapter.readBuzzThread.bind(adapter) }
          : { send: adapter.send.bind(adapter) },
      );
    }
  }

  isConfigured(app: ChatAppId): boolean {
    return this.isBuiltin(app) || this.adapters.has(app);
  }

  isBuiltin(app: ChatAppId): boolean {
    return builtins.has(app);
  }

  async admit(app: ChatAppId): Promise<ChatChannelAdmission | undefined> {
    if (this.isBuiltin(app)) return builtinAdmission;
    const transport = this.adapters.get(app);
    if (!transport) return undefined;
    const isCurrent = await this.verify(app);
    if (isCurrent?.()) return { ...transport, isCurrent };
  }
}
