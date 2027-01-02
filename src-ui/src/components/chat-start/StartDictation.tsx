import { useEffect } from 'react';
import { VoiceOrb } from '../voice/VoiceOrb';
import type { StartComposerDictation } from './StartComposer';
import { appendDictation, useStartDictation } from './useStartDictation';

/**
 * The start composer's mic together with the dictation it owns, in one chunk,
 * so Home paints without the speech hooks.
 */
export default function StartDictation({
  readDraft,
  onDraft,
  hidden,
  starts,
  onError,
}: StartComposerDictation & {
  /** Counts the drafts started here. */
  starts: number;
  /** The composer shows the failure above its bar. */
  onError: (error: string | undefined) => void;
}) {
  const voice = useStartDictation((text) =>
    onDraft(appendDictation(readDraft(), text)),
  );
  const error = voice?.error;
  useEffect(() => onError(error), [error, onError]);
  if (!voice || hidden) return null;
  // A press still checking the Station was for the draft that just started,
  // not the next one here. A recording under way is kept.
  return <VoiceOrb key={starts} {...voice} />;
}
