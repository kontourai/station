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
import { streamingTextTail } from './orchestration/messageParts';

type StreamingState = {
  hasContent: boolean;
  contentParts: ChatContentPart[];
  streamingText: string;
  contentRevision: number;
};

// Reserve time for rendering within the 100 ms delta-to-paint budget.
// Sustained streams keep their slower Markdown cadence.
const TEXT_BATCH_MS = 50;
const BURST_FLUSH_MS = 80;

function sameContentParts(
  left: ChatContentPart[],
  right: ChatContentPart[],
): boolean {
  if (left === right) return true;
  return (
    left.length === right.length &&
    left.every((part, index) => part === right[index])
  );
}

const EMPTY_PARTS: ChatContentPart[] = [];
const textLengths = new WeakMap<ChatContentPart[], number>();

function textLength(parts: ChatContentPart[]) {
  const cached = textLengths.get(parts);
  if (cached !== undefined) return cached;
  let length = 0;
  for (const part of parts) {
    if (part.type === 'text') length += part.content?.length ?? 0;
  }
  if (parts.length > 1) textLengths.set(parts, length);
  return length;
}

function readStreamingContent(message: StreamingMessage | undefined) {
  const content = message?.content || '';
  const split = message && streamingTextTail(message);
  const parts = split?.completed ?? message?.contentParts ?? [];
  const length = textLength(parts) + (split?.tail.content?.length ?? 0);
  // A snapshot with a separate suffix keeps even its last text part complete.
  if (content.length > length)
    return {
      hasContent: true,
      contentParts: message?.contentParts ?? [],
      streamingText: content.slice(length),
    };
  const tail = split?.tail ?? parts.at(-1);
  const text = tail?.type === 'text' && tail.content;
  return {
    hasContent: Boolean(text || parts.length),
    // A text tail with no split is the only part in the message.
    contentParts: text && !split ? EMPTY_PARTS : parts,
    streamingText: text || '',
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
    let pendingDeltas = 0;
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
      pendingDeltas = 0;
      burstUntil = 0;
    };
    const unsubscribe = activeChatsStore.subscribe(() => {
      // Drafts and other chats share this store. Stream writers replace the message.
      const message =
        activeChatsStore.getSnapshot()[sessionId]?.streamingMessage;
      if (message === observed) return;
      observed = message;
      const previous = latest;
      latest = readStreamingContent(message);
      const text = latest.streamingText;
      if (!text) cancel();
      else if (text !== previous.streamingText && isDocumentVisible()) {
        // The first text paints immediately. Only coalesced updates signal
        // sustained output and justify the slower Markdown cadence.
        if (previous.hasContent) pendingDeltas++;
        if (!timer) {
          const delay =
            performance.now() < burstUntil ? BURST_FLUSH_MS : TEXT_BATCH_MS;
          timer = setTimeout(() => {
            timer = undefined;
            burstUntil =
              pendingDeltas > 1 ? performance.now() + TEXT_BATCH_MS : 0;
            pendingDeltas = 0;
            publish();
          }, delay);
        }
      }
      if (
        text &&
        previous.hasContent &&
        latest.contentParts === previous.contentParts
      )
        return;
      // The first visible delta already replaces the empty row. Include its
      // text in that render and keep the timer for coalescing later deltas.
      publish(Boolean(text) && (previous.hasContent || !isDocumentVisible()));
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
