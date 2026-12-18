import { useCallback, useState } from 'react';
import { composerDisplayValue } from '../components/chat/composer-mentions';

/**
 * The command query the caret is in, or null. A command runs as the whole
 * message, so only a `/` that begins the message opens the command menu; a
 * `/` later in the draft is text.
 *
 * This is `detectComposerTrigger`'s slash case written out (its test pins the
 * two together): the dock loads this hook at Home's first paint, and the full
 * detector, for `@` and `#` anywhere in a message, waits for the composer.
 */
export function commandQueryAt(value: string, cursor?: number): string | null {
  const display = composerDisplayValue(value);
  const end = cursor ?? display.length;
  // As the detector: a word longer than 256 characters is pasted text.
  if (!Number.isInteger(end) || end < 1 || end > display.length || end > 256)
    return null;
  const word = display.slice(0, end);
  return /^\/[^\s/]*$/u.test(word) ? word.slice(1) : null;
}

export function useAutocompleteState() {
  const [commandQuery, setCommandQuery] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState<string | null>(null);

  /** `cursor` is the caret in the displayed draft; omitted, the draft's end. */
  const updateFromInput = useCallback((value: string, cursor?: number) => {
    if (value.startsWith('/model ')) {
      setModelQuery(value.slice(7));
      setCommandQuery(null);
      return;
    }
    setCommandQuery(commandQueryAt(value, cursor));
    setModelQuery(null);
  }, []);

  const closeAll = useCallback(() => {
    setCommandQuery(null);
    setModelQuery(null);
  }, []);

  // Called when input is programmatically cleared (not via onChange)
  const onInputCleared = useCallback(() => {
    closeAll();
  }, [closeAll]);

  return {
    commandQuery,
    modelQuery,
    updateFromInput,
    closeCommand: () => setCommandQuery(null),
    closeModel: () => setModelQuery(null),
    openModel: () => setModelQuery(''),
    closeAll,
    onInputCleared,
  };
}
