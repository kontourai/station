import { OrchestrationSessionsContext } from '@kontourai/station-sdk';
import { useContext } from 'react';
import { isTurnInFlight } from '../../contexts/active-chats-state';

const LOOK_AGAIN_MS = 5_000;

/**
 * How the session list is read while a chat here counts as working and live
 * events are cut off. Nobody would say then that the turn has ended, so the
 * list, which knows, is read every few seconds; with events back it isn't.
 */
export function useOpenTurnCheck(
  chats: readonly Parameters<typeof isTurnInFlight>[0][],
): { refetchInterval?: number } {
  const cutOff = useContext(OrchestrationSessionsContext)?.streamLive === false;
  return cutOff && chats.some(isTurnInFlight)
    ? { refetchInterval: LOOK_AGAIN_MS }
    : {};
}
