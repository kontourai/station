import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from 'react';

/** What the folded Talk control hands the microphone that opens it. */
export interface VoiceCallEntry {
  agentName: string;
  /** What this device still needs before a call can start. */
  needs?: string;
  open: () => void;
}

type Offer = (entry: VoiceCallEntry | null) => void;

const VoiceCallFold = createContext<Offer | null>(null);

/** Present only where the composer folds Talk behind its microphone. */
export function useVoiceCallFold() {
  return useContext(VoiceCallFold);
}

/**
 * A phone composer has room for one voice control. With `fold`, the call
 * draws no button of its own and offers itself here; the microphone receives
 * the offer and lists dictation and the call side by side.
 */
export function ComposerVoice({
  fold,
  call,
  children,
}: {
  fold: boolean;
  call: ReactNode;
  children: (entry: VoiceCallEntry | undefined) => ReactNode;
}) {
  const [entry, setEntry] = useState<VoiceCallEntry | null>(null);
  const offer = useMemo<Offer | null>(() => (fold ? setEntry : null), [fold]);
  return (
    <VoiceCallFold.Provider value={offer}>
      {call}
      {children(fold ? (entry ?? undefined) : undefined)}
    </VoiceCallFold.Provider>
  );
}
