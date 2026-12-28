import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useConfirmedPerson } from '../../lib/personalDraft';

/**
 * Text somebody began to write in a panel, for as long as the page is open. A
 * panel is drawn anew when its chat gets a folder of its own or another chat is
 * opened, and what stands in a field must not go with it. The page outlives a
 * change of Station or person, so each text belongs to one person on one.
 */
const texts = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Text under a key. Without one, or while Station hasn't confirmed who is here,
 * it is the component's own and kept nowhere. Empty is none.
 */
export function useKeptText(
  name: string | null,
): [string, (text: string) => void] {
  const person = useConfirmedPerson();
  const key = name && person ? JSON.stringify([person, name]) : null;
  const [own, setOwn] = useState('');
  const read = () => (key === null ? '' : (texts.get(key) ?? ''));
  const kept = useSyncExternalStore(subscribe, read, read);
  const keep = useCallback(
    (text: string) => {
      if (key === null) return;
      if (text) texts.set(key, text);
      else texts.delete(key);
      for (const listener of listeners) listener();
    },
    [key],
  );
  return key === null ? [own, setOwn] : [kept, keep];
}

/**
 * The same for a field whose panel asks before it is left. "Discard" there is
 * for leaving: what is left can still stay, when something else comes between,
 * and then the text stays as well. So it goes with the panel, never before.
 */
export function useKeptDraft(name: string) {
  const [text, setText] = useKeptText(name);
  const discarded = useRef(false);
  useEffect(
    () => () => {
      if (discarded.current) setText('');
    },
    [setText],
  );
  const write = useCallback(
    (next: string) => {
      discarded.current = false;
      setText(next);
    },
    [setText],
  );
  const discardOnLeaving = useCallback(() => {
    discarded.current = true;
    return true;
  }, []);
  return { text, write, discardOnLeaving };
}

/** Each test is a new visit. */
export function forgetKeptTexts() {
  texts.clear();
}
