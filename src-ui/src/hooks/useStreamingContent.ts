import { useEffect, useState } from 'react';
import { activeChatsStore } from '../contexts/ActiveChatsContext';
import type {
  ChatContentPart,
  StreamingMessage,
} from '../contexts/active-chats-state';
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from '../lib/documentVisibility';

type StreamingState = {
  hasContent: boolean;
  contentParts: ChatContentPart[];
  streamingText: string;
  contentRevision: number;
};

// Reserve time for rendering within the 100 ms delta-to-paint budget.
// Sustained streams keep their slower Markdown cadence.
const FIRST_FLUSH_MS = 50;
const BURST_FLUSH_MS = 80;

function sameContentParts(
  left: ChatContentPart[],
  right: ChatContentPart[],
): boolean {
  return (
    left.length === right.length &&
    left.every((part, index) => part === right[index])
  );
}

function readStreamingContent(streamingMessage: StreamingMessage | undefined) {
  const content = streamingMessage?.content || '';
  const contentParts = streamingMessage?.contentParts || [];
  let textInPartsLength = 0;
  for (const part of contentParts) {
    if (part.type === 'text') textInPartsLength += part.content?.length ?? 0;
  }
  const tail = contentParts.at(-1);
  const hasContentSuffix = content.length > textInPartsLength;
  const activeTail = !hasContentSuffix && tail?.type === 'text' && tail.content;
  return {
    hasContent: content.length > 0 || contentParts.length > 0,
    contentParts: activeTail ? contentParts.slice(0, -1) : contentParts,
    streamingText: hasContentSuffix
      ? content.slice(textInPartsLength)
      : activeTail || '',
  };
}

/**
 * Hook that subscribes to streaming content.
 * Returns throttled streamingText for markdown rendering
 * and state for completed contentParts.
 */
export function useStreamingContent(sessionId: string) {
  const [state, setState] = useState<StreamingState>(() => ({
    ...readStreamingContent(
      activeChatsStore.getSnapshot()[sessionId]?.streamingMessage,
    ),
    contentRevision: 0,
  }));

  useEffect(() => {
    let observed = activeChatsStore.getSnapshot()[sessionId]?.streamingMessage;
    let latest = readStreamingContent(observed);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let burstUntil = 0;

    // A reused row starts with this chat's buffered text. During a batch,
    // publish completed parts immediately and keep the last painted text.
    const publish = (deferText = false) => {
      const { hasContent, contentParts, streamingText } = latest;
      setState((prev) => {
        const text = deferText ? prev.streamingText : streamingText;
        const parts = sameContentParts(prev.contentParts, contentParts)
          ? prev.contentParts
          : contentParts;
        if (
          prev.hasContent === hasContent &&
          prev.contentParts === parts &&
          prev.streamingText === text
        )
          return prev;
        return {
          hasContent,
          contentParts: parts,
          streamingText: text,
          contentRevision: prev.contentRevision + 1,
        };
      });
    };
    const cancel = () => {
      clearTimeout(timer);
      timer = undefined;
      burstUntil = 0;
    };
    const unsubscribe = activeChatsStore.subscribe(() => {
      // Drafts and other chats share this store. Stream writers replace the message.
      const message =
        activeChatsStore.getSnapshot()[sessionId]?.streamingMessage;
      if (message === observed) return;
      observed = message;
      const previous = latest.streamingText;
      latest = readStreamingContent(message);
      const text = latest.streamingText;
      if (!text) cancel();
      else if (text !== previous && !timer && isDocumentVisible()) {
        const delay =
          performance.now() < burstUntil ? BURST_FLUSH_MS : FIRST_FLUSH_MS;
        timer = setTimeout(() => {
          timer = undefined;
          // Multiple deltas in one window signal a sustained stream.
          burstUntil =
            text === latest.streamingText
              ? 0
              : performance.now() + FIRST_FLUSH_MS;
          publish();
        }, delay);
      }
      publish(Boolean(text));
    });
    const stopWatchingVisibility = subscribeDocumentVisibility(() => {
      cancel();
      if (isDocumentVisible()) publish();
    });
    publish();

    return () => {
      unsubscribe();
      stopWatchingVisibility();
      clearTimeout(timer);
    };
  }, [sessionId]);

  return state;
}
