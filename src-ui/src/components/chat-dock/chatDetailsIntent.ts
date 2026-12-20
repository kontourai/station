import { createContext } from 'react';

export interface ChatDetailsIntent {
  section?: 'setup' | 'usage' | 'work';
  anchor?: 'tool-servers' | 'goal';
  answer?: { sessionId: string; turnId: string };
}

export const ChatDetailsIntentContext = createContext<
  ((intent: ChatDetailsIntent, trigger?: HTMLElement) => void) | null
>(null);
