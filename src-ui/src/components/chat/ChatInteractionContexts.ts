import type {
  HtmlReplyChoice,
  PublishedHtmlReply,
} from '@kontourai/station-contracts/html-reply';
import type { SkillExperienceSessionInvocationV1 } from '@kontourai/station-contracts/skill-experience';
import { createContext } from 'react';

export const HtmlReplyChoiceDraftContext = createContext<{
  conversationId: string;
  sessionId: string;
  draftReferences?: boolean;
  prefill(choice: HtmlReplyChoice | string, page: PublishedHtmlReply): boolean;
} | null>(null);

// Presentation only. The request card still owns the draft and response.
export const SkillQuestionContext =
  createContext<SkillExperienceSessionInvocationV1 | null>(null);
