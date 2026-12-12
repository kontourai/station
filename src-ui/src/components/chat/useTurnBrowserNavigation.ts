import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoadHistoryTurnResult } from '../../hooks/orchestration/useSessionEventWindow';
import { BROWSE_TURNS_EVENT } from './transcript-turn-browser-events';
export function useTurnBrowserNavigation(
  chatId: string,
  onLoadTurn?: (
    turnId: string,
    signal?: AbortSignal,
  ) => Promise<LoadHistoryTurnResult>,
) {
  const [turnBrowserOpen, setTurnBrowserOpen] = useState(false);
  const [pendingTurnJump, setPendingTurnJump] = useState<string | null>(null);
  const turnNavigationRequest = useRef<AbortController | null>(null);
  const cancelTurnNavigation = useCallback(() => {
    turnNavigationRequest.current?.abort();
    turnNavigationRequest.current = null;
    setPendingTurnJump(null);
  }, []);
  useEffect(() => {
    void chatId;
    return () => turnNavigationRequest.current?.abort();
  }, [chatId]);
  const openTurnBrowser = useCallback(() => setTurnBrowserOpen(true), []);
  const loadTurnAndReveal = useCallback(
    async (turnId: string, signal: AbortSignal) => {
      if (!onLoadTurn) return false;
      turnNavigationRequest.current?.abort();
      const request = new AbortController();
      turnNavigationRequest.current = request;
      const abort = () => request.abort(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      try {
        const found = (await onLoadTurn(turnId, request.signal)) === true;
        request.signal.throwIfAborted();
        if (found) setPendingTurnJump(turnId);
        return found;
      } catch (error) {
        request.signal.throwIfAborted();
        throw error;
      } finally {
        signal.removeEventListener('abort', abort);
        if (turnNavigationRequest.current === request)
          turnNavigationRequest.current = null;
      }
    },
    [onLoadTurn],
  );
  useEffect(() => {
    const browse = (event: Event) => {
      if (
        (event as CustomEvent<{ chatStoreId: string }>).detail?.chatStoreId ===
        chatId
      )
        setTurnBrowserOpen(true);
    };
    window.addEventListener(BROWSE_TURNS_EVENT, browse);
    return () => window.removeEventListener(BROWSE_TURNS_EVENT, browse);
  }, [chatId]);
  useEffect(() => {
    void chatId;
    setTurnBrowserOpen(false);
    setPendingTurnJump(null);
  }, [chatId]);
  return {
    turnBrowserOpen,
    setTurnBrowserOpen,
    pendingTurnJump,
    setPendingTurnJump,
    openTurnBrowser,
    cancelTurnNavigation,
    loadTurnAndReveal,
  };
}
