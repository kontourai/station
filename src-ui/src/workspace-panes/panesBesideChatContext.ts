import { createContext } from 'react';

/**
 * Whether a host's panes stand beside a chat: docked in a region, or in Coding
 * around its chat. Panes on a page of their own are the Project's.
 */
export const PanesBesideChatContext = createContext(false);
