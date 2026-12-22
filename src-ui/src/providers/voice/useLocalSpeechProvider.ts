import { voiceRegistry } from '@kontourai/station-sdk';
import { useEffect, useLayoutEffect } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

/** Register Station (local) while the selected Station lists Local speech (only a personal host serves it). */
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: A live speech endpoint belongs to exactly one Station.
  useLayoutEffect(() => disconnect, [disconnect, connectionId, apiBase]);
  return { connectionId };
}
