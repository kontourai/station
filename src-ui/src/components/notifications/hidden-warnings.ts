import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { toastStore } from '../../contexts/ToastContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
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
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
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
  if (readFact(key)?.fingerprint !== fingerprint) return;
  localStorage.removeItem(key);
  changed();
}

function saveChoice(save: () => void) {
  try {
    save();
  } catch {
    toastStore.upsert({
      message: "Couldn't save your warning preference on this device.",
      tone: 'error',
    });
  }
}

function useWarningNamespace() {
  const { namespace } = useAuthorityPersistence();
  const flags = useSurfaceVisibilityFlags();
  return flags.has('hidden-warnings') ? namespace : null;
}

/** An unobserved fact is undefined. Null is a confirmed recovery. */
export function useWarningVisibility(
  id: string,
  fact: WarningFact | null | undefined,
  canReplace: (storedFingerprint: string) => boolean,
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
    try {
      forget(key, storedFingerprint);
    } catch {
      // A stale choice never suppresses the current fact, even if it cannot be removed.
    }
  }, [key, observed, storedFingerprint, hidden]);

  return {
    hidden,
    onHide:
      key && fact && canChangeStoredChoice
        ? () =>
            saveChoice(() => {
              localStorage.setItem(key, JSON.stringify(fact));
              changed();
            })
        : undefined,
  };
}

export function useHiddenWarnings() {
  const namespace = useWarningNamespace();
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  // biome-ignore lint/correctness/useExhaustiveDependencies: storage changes invalidate the list snapshot.
  return useMemo(() => {
    if (!namespace) return [];
    const prefix = keyPrefix(namespace);
    try {
      return Object.keys(localStorage).flatMap((key) => {
        if (!key.startsWith(prefix)) return [];
        const fact = readFact(key);
        return fact
          ? [
              {
                id: key.slice(prefix.length),
                label: fact.label,
                showAgain: () =>
                  saveChoice(() => forget(key, fact.fingerprint)),
              },
            ]
          : [];
      });
    } catch {
      return [];
    }
  }, [namespace, version]);
}
