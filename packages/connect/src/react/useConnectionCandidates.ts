import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  type ConnectionCandidateProviderResult,
  connectionCandidateProviderRevision,
  countAvailableConnectionCandidateProviders,
  discoverConnectionCandidates,
  subscribeConnectionCandidateProviders,
  unconditionalConnectionCandidateProviderCount,
} from '../core/connectionCandidates';
import type { ConnectionCandidate } from '../core/types';

export interface UseConnectionCandidatesResult {
  discovering: boolean;
  candidates: ConnectionCandidate[];
  providers: ConnectionCandidateProviderResult[];
  /** Providers offered here: unconditional ones plus admitted checked ones. */
  providerCount: number;
  refresh: () => void;
  cancel: () => void;
  /** Cancels any scan and drops its results and statuses. */
  clear: () => void;
}

export interface UseConnectionCandidatesOptions {
  /**
   * When providers with a visibility check are asked. Each new value (such as
   * the selected Station's id once the hosting surface is open) asks again;
   * `null` (a closed surface) asks nothing and hides them. Omitted, they are
   * asked once when the hook mounts.
   */
  availabilityKey?: string | null;
}

export function useConnectionCandidates(
  options: UseConnectionCandidatesOptions = {},
): UseConnectionCandidatesResult {
  const availabilityKey =
    options.availabilityKey === undefined ? '' : options.availabilityKey;
  const [discovering, setDiscovering] = useState(false);
  const [candidates, setCandidates] = useState<ConnectionCandidate[]>([]);
  const [providers, setProviders] = useState<
    ConnectionCandidateProviderResult[]
  >([]);
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const providerRevision = useSyncExternalStore(
    subscribeConnectionCandidateProviders,
    connectionCandidateProviderRevision,
    connectionCandidateProviderRevision,
  );
  // A checked provider stays hidden until this key's own answer arrives; an
  // earlier answer is never reused for a reopened surface or another Station.
  const [availableCount, setAvailableCount] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: providerRevision is an intentional trigger (a registered or removed provider is asked again), not read in the body.
  useEffect(() => {
    setAvailableCount(null);
    if (availabilityKey === null) return;
    let current = true;
    void countAvailableConnectionCandidateProviders().then((count) => {
      if (current) setAvailableCount(count);
    });
    return () => {
      current = false;
    };
  }, [availabilityKey, providerRevision]);
  const providerCount =
    availableCount ?? unconditionalConnectionCandidateProviderCount();
  const cancel = useCallback(() => {
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setDiscovering(false);
  }, []);

  const clear = useCallback(() => {
    cancel();
    setCandidates([]);
    setProviders([]);
  }, [cancel]);

  const refresh = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = ++generationRef.current;
    setCandidates([]);
    setProviders([]);
    setDiscovering(true);
    void discoverConnectionCandidates({
      signal: controller.signal,
      providerRevision,
    }).then(
      (result) => {
        if (generation !== generationRef.current) return;
        setCandidates(result.candidates);
        setProviders(result.providers);
        setDiscovering(false);
      },
      () => {
        if (generation !== generationRef.current) return;
        setCandidates([]);
        setProviders([]);
        setDiscovering(false);
      },
    );
  }, [providerRevision]);

  useEffect(
    () => () => {
      generationRef.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  return {
    discovering,
    candidates,
    providers,
    providerCount,
    refresh,
    cancel,
    clear,
  };
}
