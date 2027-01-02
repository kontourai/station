/**
 * VoiceProviderContext — app-level context for active STT/TTS provider selection.
 *
 * Every screen reads this context, but choosing and registering speech
 * services is not needed to paint Home. `VoiceRuntime` does that in its own
 * chunk, beside the tree, and publishes here, so its arrival remounts nothing.
 */

import type { STTProvider, TTSProvider } from '@kontourai/station-sdk';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from 'react';
import { afterFirstView } from '../app-shell/after-home-paint';
import { LazyBoundary } from '../components/LazyBoundary';
import type { SpeechStatus } from '../providers/voice/speechChoice';
import type { useHostRequestAuthorityScope } from './ApiBaseContext';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from './DeviceSettingsContext';

export interface VoiceProviderContextValue {
  /** Station Voice graduated on 2026-12-21: always true. */
  stationVoice: boolean;
  connectionId?: string;
  connectSpeech: (dispose: () => void) => void;
  disconnectSpeech: () => void;
  availableSTT: STTProvider[];
  availableTTS: TTSProvider[];
  activeSTT: STTProvider | null;
  activeTTS: TTSProvider | null;
  /** Whether the saved dictation choice may record now, or why not. */
  dictationStatus: SpeechStatus;
  /** Why dictation is not ready, in words. */
  dictationReason?: string;
  /** The saved choices as stored; see `speechChoice.ts`. */
  dictationChoice: string;
  playbackChoice: string;
  localSpeech: 'on' | 'off' | 'checking';
  /** What people call the Station that would receive recordings. */
  stationName: string;
  /** The verified Station a new Station transcription choice binds to. */
  identity?: string;
  scope?: ReturnType<typeof useHostRequestAuthorityScope>;
  setSTTProvider: (id: string) => void;
  setTTSProvider: (id: string) => void;
}

const VoiceProviderCtx = createContext<VoiceProviderContextValue | null>(null);

/** After the first view, or at the first click if someone is quicker. */
const loadVoiceRuntime = () =>
  new Promise<unknown>((resolve) => {
    afterFirstView(() => resolve(undefined));
    window.addEventListener('click', resolve, { once: true, capture: true });
  }).then(() => import('../providers/voice/VoiceRuntime'));

type Publish = (value: Partial<VoiceProviderContextValue>) => void;

/** The chunk did not load: say so, and try again at the next click. */
function VoiceUnavailable({
  publish,
  onRetry,
}: {
  publish: Publish;
  onRetry: () => void;
}) {
  const retry = useEffectEvent(onRetry);
  useEffect(() => {
    const again = () => retry();
    publish({ dictationStatus: 'unavailable' });
    window.addEventListener('click', again, { once: true });
    return () => {
      window.removeEventListener('click', again);
      publish({});
    };
  }, [publish]);
  return null;
}

export function VoiceProviderContext({ children }: { children: ReactNode }) {
  // Empty until the runtime publishes: no service, so nothing can record.
  const [runtime, publish] = useState<Partial<VoiceProviderContextValue>>({});
  const { sttProvider, ttsProvider } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const value = useMemo(
    (): VoiceProviderContextValue => ({
      stationVoice: true,
      connectSpeech: (dispose) => dispose(),
      disconnectSpeech() {},
      availableSTT: [],
      availableTTS: [],
      activeSTT: null,
      activeTTS: null,
      dictationStatus: 'checking',
      dictationChoice: sttProvider,
      playbackChoice: ttsProvider,
      localSpeech: 'checking',
      stationName: 'this Station',
      setSTTProvider: (id) => setDeviceSetting('sttProvider', id),
      setTTSProvider: (id) => setDeviceSetting('ttsProvider', id),
      ...runtime,
    }),
    [runtime, sttProvider, ttsProvider, setDeviceSetting],
  );

  // Kept across a publish: re-rendering the runtime with what it just published
  // would let one unstable value publish forever.
  // It comes first so that, on the way out, it ends a recording before the
  // composer that owns it would, and the provider is cancelled once.
  const tree = useMemo(
    () => (
      <>
        <LazyBoundary
          load={loadVoiceRuntime}
          shareAcrossMounts
          componentProps={{ publish }}
          pending={null}
          unavailable={({ again }) => (
            <VoiceUnavailable publish={publish} onRetry={again} />
          )}
        />
        {children}
      </>
    ),
    [children],
  );
  return (
    <VoiceProviderCtx.Provider value={value}>{tree}</VoiceProviderCtx.Provider>
  );
}

/** The context, or `null` outside a provider (a surface then offers no mic). */
export function useOptionalVoiceProviderContext(): VoiceProviderContextValue | null {
  return useContext(VoiceProviderCtx);
}

export function useVoiceProviderContext(): VoiceProviderContextValue {
  const ctx = useContext(VoiceProviderCtx);
  if (!ctx)
    throw new Error(
      'useVoiceProviderContext must be used within VoiceProviderContext',
    );
  return ctx;
}
