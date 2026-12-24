import { createContext, type ReactNode } from 'react';

export interface ChatDetailsIntent {
  section?: 'setup' | 'usage' | 'work';
  anchor?: 'tool-servers' | 'goal';
  answer?: { sessionId: string; turnId: string };
  answerRecord?: {
    accountableHuman?: string | null;
    shareContent?: ReactNode;
  };
}

export const ChatDetailsIntentContext = createContext<
  ((intent: ChatDetailsIntent, trigger?: HTMLElement) => void) | null
>(null);
