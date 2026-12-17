import { createContext, type RefObject } from 'react';

/** Choices publish their existing accessible labels; setup never re-resolves policy. */
export const ComposerChoiceSummary = createContext<
  | ((
      id: string,
      label: string | undefined,
      safety?: string,
      changed?: boolean,
    ) => void)
  | null
>(null);

/**
 * Closes the composer settings panel a choice sits in, for a choice that opens its
 * own dialog where two stacked overlays would not fit (a phone).
 */
export const ComposerRunSetupClose = createContext<(() => void) | null>(null);

export const ComposerRunSetupTrigger = createContext<
  RefObject<HTMLButtonElement | null> | undefined
>(undefined);

export const ComposerTextarea = createContext<
  RefObject<HTMLTextAreaElement | null> | undefined
>(undefined);

export interface ComposerAutopilotSummary {
  active: boolean;
  remaining?: string;
}

/** Reports active chat Autopilot to the phone whisper strip when hosted inside Run settings. */
export const ComposerAutopilotStatus = createContext<
  ((summary: ComposerAutopilotSummary | null) => void) | null
>(null);
