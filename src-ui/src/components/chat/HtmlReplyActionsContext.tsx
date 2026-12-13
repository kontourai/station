import type {
  HtmlReplyChoice,
  PublishedHtmlReply,
} from '@kontourai/station-contracts/html-reply';
import { createContext } from 'react';

export const HtmlReplyChoiceDraftContext = createContext<{
  conversationId: string;
  sessionId: string;
  prefill(choice: HtmlReplyChoice, page: PublishedHtmlReply): boolean;
} | null>(null);
