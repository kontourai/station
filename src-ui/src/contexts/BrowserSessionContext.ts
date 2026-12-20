import { createContext } from 'react';

/** End this browser's local session after the Station confirms its removal. */
export const BrowserSessionRemoved = createContext<(() => void) | null>(null);
