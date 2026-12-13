import { useEffect, useRef, useState } from 'react';
import { activeChatsStore } from '../contexts/ActiveChatsContext';
import type { ChatContentPart } from '../contexts/active-chats-state';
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

function readStreamingContent(sessionId: string) {
  const streamingMessage =
    activeChatsStore.getSnapshot()[sessionId]?.streamingMessage;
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
    ...readStreamingContent(sessionId),
    contentRevision: 0,
  }));

  const latestStreamingTextRef = useRef(state.streamingText);
  const syncedSessionIdRef = useRef(sessionId);

  useEffect(() => {
    let burstUntil = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = (initial = latestStreamingTextRef.current) => {
      timer = undefined;
      const text = latestStreamingTextRef.current;
      // Multiple deltas in this window signal a sustained stream.
      burstUntil = initial === text ? 0 : performance.now() + FIRST_FLUSH_MS;
      setState((prev) =>
        prev.streamingText === text
          ? prev
          : {
              ...prev,
              streamingText: text,
              contentRevision: prev.contentRevision + 1,
            },
      );
    };

    if (syncedSessionIdRef.current !== sessionId) {
      // The same row was handed another chat (the streaming row is not keyed
      // by session). What was flushed belongs to the previous chat: `sync`
      // below would keep that text for as long as this chat has any.
      syncedSessionIdRef.current = sessionId;
      const current = readStreamingContent(sessionId);
      latestStreamingTextRef.current = current.streamingText;
      setState((prev) => ({
        ...current,
        contentRevision: prev.contentRevision + 1,
      }));
    }
    const sync = () => {
      const {
        hasContent,
        contentParts,
        streamingText: currentStreamingText,
      } = readStreamingContent(sessionId);
      latestStreamingTextRef.current = currentStreamingText;

      if (!currentStreamingText) {
        clearTimeout(timer);
        timer = undefined;
        burstUntil = 0;
      } else if (!timer && isDocumentVisible()) {
        const delay =
          performance.now() < burstUntil ? BURST_FLUSH_MS : FIRST_FLUSH_MS;
        timer = setTimeout(flush, delay, currentStreamingText);
      }

      // Completed parts and clears must land before the next text flush.
      setState((prev) => {
        const parts = sameContentParts(prev.contentParts, contentParts)
          ? prev.contentParts
          : contentParts;
        const text = currentStreamingText ? prev.streamingText : '';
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
    const unsubscribe = activeChatsStore.subscribe(sync);
    const stopWatchingVisibility = subscribeDocumentVisibility(() => {
      clearTimeout(timer);
      timer = undefined;
      if (isDocumentVisible()) flush();
    });
    sync();

    return () => {
      unsubscribe();
      stopWatchingVisibility();
      clearTimeout(timer);
    };
  }, [sessionId]);

  return state;
}
