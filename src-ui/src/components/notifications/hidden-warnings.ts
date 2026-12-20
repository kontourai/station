import { defaultStorage } from '@kontourai/station-connect';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { toastStore } from '../../contexts/ToastContext';
import { isRecord } from '../../utils/isRecord';

const KEY_PREFIX = 'station.hidden-warning.v1:';
const listeners = new Set<() => void>();
let version = 0;

interface WarningFact {
  label: string;
  fingerprint: string;
}

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(KEY_PREFIX)) changed();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

const getVersion = () => version;
const keyPrefix = (namespace: string) =>
  `${KEY_PREFIX}${encodeURIComponent(namespace)}:`;

function readFact(key: string): WarningFact | undefined {
  try {
    const raw: unknown = JSON.parse(defaultStorage.get(key) ?? 'null');
    if (
      isRecord(raw) &&
      typeof raw.label === 'string' &&
      typeof raw.fingerprint === 'string'
    ) {
      return { label: raw.label, fingerprint: raw.fingerprint };
    }
  } catch {
    return undefined;
  }
}

function forget(key: string, fingerprint: string) {
  if (readFact(key)?.fingerprint !== fingerprint) return true;
  if (!defaultStorage.remove(key)) return false;
  changed();
  return true;
}

function reportSave(saved: boolean) {
  if (!saved) {
    toastStore.upsert({
      message: "Couldn't save your warning preference on this device.",
      tone: 'error',
    });
  }
}

export const HiddenWarningsPreviewContext = createContext(false);

function useWarningNamespace() {
  const { namespace } = useAuthorityPersistence();
  return useContext(HiddenWarningsPreviewContext) ? namespace : null;
}

/** An unobserved fact is undefined. Null is a confirmed recovery. */
export function useWarningVisibility(
  id: string,
  fact: WarningFact | null | undefined,
  canReplace: (storedFingerprint: string) => boolean = () => true,
) {
  const namespace = useWarningNamespace();
  useSyncExternalStore(subscribe, getVersion, getVersion);
  const key = namespace ? `${keyPrefix(namespace)}${id}` : null;
  const storedFingerprint = key ? readFact(key)?.fingerprint : undefined;
  const fingerprint = fact?.fingerprint;
  const hidden = fingerprint !== undefined && storedFingerprint === fingerprint;
  const canChangeStoredChoice =
    storedFingerprint === undefined || canReplace(storedFingerprint);
  const observed = fact !== undefined && canChangeStoredChoice;

  useEffect(() => {
    if (!key || !observed || storedFingerprint === undefined || hidden) return;
    forget(key, storedFingerprint);
  }, [key, observed, storedFingerprint, hidden]);

  const label = fact?.label;
  const hide = useCallback(() => {
    if (!key || label === undefined || fingerprint === undefined) return;
    const saved = defaultStorage.set(
      key,
      JSON.stringify({ label, fingerprint }),
    );
    if (saved) changed();
    reportSave(saved);
  }, [key, label, fingerprint]);

  return {
    hidden,
    /**
     * A hidden choice is stored. While the fact is unobserved (`undefined`) a
     * caller can keep that warning hidden until the next answer says whether
     * it changed.
     */
    stored: storedFingerprint !== undefined,
    onHide: key && fact && canChangeStoredChoice ? hide : undefined,
  };
}

interface HiddenWarning {
  id: string;
  label: string;
  showAgain: () => void;
}

export function useHiddenWarnings(): HiddenWarning[] {
  const namespace = useWarningNamespace();
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  // biome-ignore lint/correctness/useExhaustiveDependencies: storage changes invalidate the list snapshot.
  return useMemo(() => {
    if (!namespace) return [];
    const prefix = keyPrefix(namespace);
    return defaultStorage.keysWithPrefix(prefix).flatMap((key) => {
      const fact = readFact(key);
      return fact
        ? [
            {
              id: key.slice(prefix.length),
              label: fact.label,
              showAgain: () => reportSave(forget(key, fact.fingerprint)),
            },
          ]
        : [];
    });
  }, [namespace, version]);
}
