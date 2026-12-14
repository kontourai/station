import { createContext, useContext } from 'react';
import type { ToolCallLike } from './tool-call-runs';

// Message rows also render outside the live transcript. Reading its context
// must not pull stream subscriptions and activity grouping into the shell.
type Activity = {
  calls: ToolCallLike[];
  firstId: string;
  session: string;
  owner: string;
  owners: Map<string, string>;
  active: boolean;
  ambiguous: boolean;
};
export type BrowserTurnIndex = Map<string, Activity>;
export const BrowserTurnContext = createContext<BrowserTurnIndex | null>(null);
export const useBrowserTurnActivities = () => useContext(BrowserTurnContext);
export const browserCallIdentity = (part: ToolCallLike) =>
  part.toolCallId
    ? JSON.stringify([
        part.toolCallId,
        typeof part.sourceEventId === 'string' ? part.sourceEventId : null,
      ])
    : undefined;
export const browserTurnKey = (thread: string, turn: string, session: string) =>
  JSON.stringify([thread, turn, session]);
