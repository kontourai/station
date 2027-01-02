import type {
  HtmlReplyChoice,
  PublishedHtmlReply,
} from '@kontourai/station-contracts/html-reply';
import type { SkillExperienceSessionInvocationV1 } from '@kontourai/station-contracts/skill-experience';
import {
  createContext,
  type ReactNode,
  type RefObject,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { ChatMessage } from '../../types';

// After Review opens Inbox, Back may find a new pane without the button.
export const StandaloneChatPane = createContext<{
  id: string;
  root: RefObject<HTMLElement | null>;
} | null>(null);

// The mounted conversation owns the draft. A companion cannot send or approve.
export interface CompanionChat {
  conversationId: string;
  apiBase: string;
  authorityKey: string;
  messages?: readonly ChatMessage[];
  appendDraft?: (text: string) => boolean;
}
type Companion = (chat: CompanionChat) => ReactNode;
export const ConversationCompanionContext = createContext<Companion | null>(
  null,
);

// The global dock and the current layout are siblings. Keep only the
// mounted layout's renderer here, never a transcript, message or draft.
let companion: Companion | null = null;
const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
export function attachDockCompanion(render: Companion) {
  companion = render;
  for (const notify of subscribers) notify();
  return () => {
    if (companion !== render) return;
    companion = null;
    for (const notify of subscribers) notify();
  };
}
export function useDockCompanion() {
  return useSyncExternalStore(subscribe, () => companion);
}

export const HtmlReplyChoiceDraftContext = createContext<{
  conversationId: string;
  sessionId: string;
  draftReferences?: boolean;
  prefill(choice: HtmlReplyChoice | string, page: PublishedHtmlReply): boolean;
} | null>(null);

// Presentation only. The request card still owns the draft and response.
export const SkillQuestionContext =
  createContext<SkillExperienceSessionInvocationV1 | null>(null);

export function useReplyDraftTarget({
  enabled,
  conversationId,
  sessionId,
  draftReferences,
  station,
  scope,
  inputRef,
  textareaRef,
  change,
}: {
  enabled: boolean;
  conversationId: string;
  sessionId?: string;
  draftReferences: boolean;
  station?: { isCurrent(): boolean } | null;
  scope?: { isCurrent(): boolean } | null;
  inputRef: RefObject<string>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  change: (text: string) => void;
}) {
  return useMemo(() => {
    if (!enabled || !sessionId) return null;
    const appendDraft = (text: string) => {
      const input = textareaRef.current;
      if (
        !input ||
        input.disabled ||
        input.readOnly ||
        station?.isCurrent() === false ||
        scope?.isCurrent() === false
      )
        return false;
      const draft = inputRef.current;
      change(draft ? `${draft}\n\n${text}` : text);
      if (input.closest('[inert]')) {
        requestAnimationFrame(() => {
          if (input.isConnected) input.focus();
        });
      } else input.focus();
      return true;
    };
    return {
      conversationId,
      sessionId,
      draftReferences,
      appendDraft,
      prefill(choice: HtmlReplyChoice | string, page: PublishedHtmlReply) {
        if (
          page.conversationId !== conversationId &&
          page.reference.sessionId !== sessionId
        )
          return false;
        return appendDraft(
          typeof choice === 'string'
            ? choice
            : `I choose ${choice.label} (${choice.id}).`,
        );
      },
    };
  }, [
    enabled,
    conversationId,
    sessionId,
    draftReferences,
    station,
    scope,
    inputRef,
    textareaRef,
    change,
  ]);
}
