import { voiceRegistry } from '@kontourai/station-sdk';
import { useEffect, useLayoutEffect } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useSurfaceVisibility } from '../../hooks/useSurfaceVisibilityFlags';
import { markBuiltInSpeech } from './speechChoice';

/** Reconcile the registration with live server previews and the selected Station. */
export function useLocalSpeechProvider(disconnect?: () => void) {
  const { flags, previewsLoading } = useSurfaceVisibility();
  const enabled = flags.has('local-speech');
  const { apiBase, connectionId } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  // biome-ignore lint/correctness/useExhaustiveDependencies: A profile switch must discard audio even when both profiles use the same API base.
  useEffect(() => {
    // Without verified authority there is no one to send a recording to.
    if (!enabled || !scope) return;
    let current = true;
    let dispose: (() => void) | undefined;
    void import('./LocalSpeechSTTProvider')
      .then(({ LocalSpeechSTTProvider }) => {
        if (!current) return;
        const provider = markBuiltInSpeech(
          new LocalSpeechSTTProvider(apiBase, scope),
        );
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
  }, [enabled, apiBase, connectionId, scope]);
  const preview = flags.has('station-voice');
  // biome-ignore lint/correctness/useExhaustiveDependencies: A live speech endpoint belongs to exactly one Station and preview lifetime.
  useLayoutEffect(
    () => disconnect,
    [disconnect, connectionId, apiBase, preview],
  );
  return {
    stationVoice: preview,
    localSpeech: enabled
      ? ('on' as const)
      : previewsLoading
        ? ('checking' as const)
        : ('off' as const),
    connectionId,
    scope,
  };
}
