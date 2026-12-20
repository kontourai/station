import { useCallback, useState } from 'react';
export function useAutocompleteState() {
  const [commandQuery, setCommandQuery] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState<string | null>(null);

  /**
   * `commandQuery` is the command the caret is in, as the composer reads it
   * (`commandQueryAt`); the composer owns the caret and the trigger detector,
   * so this hook, which the dock loads at Home's first paint, does not.
   */
  const updateFromInput = useCallback(
    (value: string, commandQuery: string | null = null) => {
      if (value.startsWith('/model ')) {
        setModelQuery(value.slice(7));
        setCommandQuery(null);
        return;
      }
      setCommandQuery(commandQuery);
      setModelQuery(null);
    },
    [],
  );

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
