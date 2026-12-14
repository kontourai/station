import type {
  HtmlReplyChoice,
  PublishedHtmlReply,
} from '@kontourai/station-contracts/html-reply';
import { createContext } from 'react';

export const HtmlReplyChoiceDraftContext = createContext<{
  conversationId: string;
  sessionId: string;
  draftReferences?: boolean;
  prefill(choice: HtmlReplyChoice | string, page: PublishedHtmlReply): boolean;
} | null>(null);
