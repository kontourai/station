import type { ApiRequestScope } from '@kontourai/station-sdk';
import { createContext } from 'react';
import type { StationStateScope } from '../../connections/station-state';

export interface ChatTurnPatchTarget {
  apiBase: string;
  scope: ApiRequestScope & { isCurrent: () => boolean };
  sessionId: string;
  turnId: string;
  station?: StationStateScope;
  host?: boolean;
}

export const ChatTurnPatchContext = createContext<
  ((target: ChatTurnPatchTarget, trigger: HTMLElement) => void) | null
>(null);
