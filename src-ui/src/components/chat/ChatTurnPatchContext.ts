import type { ApiRequestScope } from '@kontourai/station-sdk';
import { createContext } from 'react';

export interface ChatTurnPatchTarget {
  apiBase: string;
  scope: ApiRequestScope & { isCurrent: () => boolean };
  sessionId: string;
  turnId: string;
}

export const ChatTurnPatchContext = createContext<
  ((target: ChatTurnPatchTarget, trigger: HTMLElement) => void) | null
>(null);
