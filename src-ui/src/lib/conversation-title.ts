import type { ContinuedConversation } from './continue-in-project';

const NAME_MAX = 60;
const UNTITLED = new Set(['', 'new chat', 'untitled']);

export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function clip(text: string, max: number): string {
  const line = oneLine(text);
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/** A usable title: the chat's own, else its first request, else a fallback. */
export function conversationTitle(conversation: ContinuedConversation): string {
  const title = oneLine(conversation.title ?? '');
  if (!UNTITLED.has(title.toLowerCase())) return clip(title, NAME_MAX);
  const request = oneLine(conversation.firstRequest ?? '');
  return request ? clip(request, NAME_MAX) : 'Continued chat';
}
