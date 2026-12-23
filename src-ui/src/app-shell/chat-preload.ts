import { chatCode } from './after-home-paint';

/**
 * What a first message needs on screen: the chat, its composer and list, and
 * the notes that say what happens to a message Station has not received.
 */
const CHAT = [
  () => import('../components/chat-dock/DockStartComposer'),
  () => import('../components/chat-dock/ChatDockWorkspaceControls'),
  () => import('../components/chat-dock/ChatWorkspaceHeader'),
  () => import('../components/chat-dock/ChatDockMobileHeader'),
  () => import('../components/chat-dock/ChatWorkspaceLists'),
  () => import('../components/chat-dock/ChatDockModalStack'),
  () => import('../components/chat-dock/SessionContextSheet'),
  () => import('../components/chat-dock/severalModelStart'),
  () => import('../components/chat-dock/reportDraftStart'),
  () => import('../components/status/ChatStatusPillView'),
  () => import('../lib/outboundQueue'),
  () => import('../components/chat-dock/ChatDockBody'),
  () => import('../components/chat/ChatInputArea'),
  () => import('../components/chat/ChatMessageList'),
  () => import('../components/chat/MarkdownRenderer'),
  () => import('../components/chat/OutboundQueuedMessages'),
  () => import('../components/chat/UnsentMessages'),
  () => import('../components/chat-dock/ChatsSplit'),
  () => import('../components/chat-dock/ChatDockInboxPanel'),
  () => import('../components/chat-dock/MobileInboxPanel'),
  () => import('../components/chat-dock/SessionContextCard'),
  () => import('../components/chat-dock/conversationOpenController'),
  () => import('../components/chat-dock/ConversationOpenRevalidator'),
];

/**
 * Fetches the chat's code while Home is idle, one part at a time. A message
 * started during an outage then shows in its chat as "Sends when connected",
 * instead of a chat that could not load.
 */
export async function warmChat(): Promise<void> {
  try {
    for (const load of CHAT) await load();
    chatCode.ready = true;
  } catch {
    // Not all here: Home keeps a message it cannot show.
  }
}
