import { voiceRegistry } from '@kontourai/station-sdk';
import { useEffect, useLayoutEffect } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

/** Reconcile the registration with live server previews and the selected Station. */
export function useLocalSpeechProvider(disconnect?: () => void) {
  const flags = useSurfaceVisibilityFlags();
  const enabled = flags.has('local-speech');
  const { apiBase, connectionId } = useApiBase();
  // biome-ignore lint/correctness/useExhaustiveDependencies: A profile switch must discard audio even when both profiles use the same API base.
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    let dispose: (() => void) | undefined;
    void import('./LocalSpeechSTTProvider')
      .then(({ LocalSpeechSTTProvider }) => {
        if (!current) return;
        const provider = new LocalSpeechSTTProvider(apiBase);
        const unregister = voiceRegistry.registerSTT(provider);
        dispose = () => {
          provider.destroy();
          unregister();
        };
      })
      .catch((error: unknown) => {
        if (current)
          console.warn('Station local speech could not load.', error);
      });
    return () => {
      current = false;
      dispose?.();
    };
  }, [enabled, apiBase, connectionId]);
  const preview = flags.has('station-voice');
  // biome-ignore lint/correctness/useExhaustiveDependencies: A live speech endpoint belongs to exactly one Station and preview lifetime.
  useLayoutEffect(
    () => disconnect,
    [disconnect, connectionId, apiBase, preview],
  );
  return { stationVoice: preview, connectionId };
}
