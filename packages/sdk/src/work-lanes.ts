import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';

export const WORK_LANE_LABELS = {
  needsYou: 'Needs you',
  running: 'Running',
  idle: 'Idle',
  snoozed: 'Snoozed',
  settled: 'Settled',
} as const;

export type WorkLaneId = keyof typeof WORK_LANE_LABELS;

export interface WorkLaneThread {
  id: string;
  lane: WorkLaneId;
  title: string;
  status: string;
  repository?: string;
  station?: { id: string; label: string };
  engine?: { id: string; label: string };
  diffStat?: { insertions: number; deletions: number; observedAt: string };
}

export type WorkLaneObservation =
  | { state: 'loading' | 'unavailable' }
  | {
      state: 'current' | 'last-known';
      /** Oldest contributing inventory read, in epoch milliseconds. */
      observedAt: number;
      settlementAvailable: boolean;
      threads: readonly WorkLaneThread[];
    };

export type WorkLaneProjection =
  | { state: 'loading' | 'unavailable' }
  | {
      state: 'current' | 'last-known';
      observedAt: number;
      settlementAvailable: boolean;
      lanes: Readonly<Record<WorkLaneId, readonly WorkLaneThread[]>>;
    };

/** Group host-classified threads, keeping empty lanes and observation state. */
export function projectWorkLanes(
  observation: WorkLaneObservation,
): WorkLaneProjection {
  if (!('threads' in observation)) return observation;
  const lanes: Record<WorkLaneId, WorkLaneThread[]> = {
    needsYou: [],
    running: [],
    idle: [],
    snoozed: [],
    settled: [],
  };
  for (const thread of observation.threads) lanes[thread.lane].push(thread);
  return {
    state: observation.state,
    observedAt: observation.observedAt,
    settlementAvailable: observation.settlementAvailable,
    lanes,
  };
}

const UNAVAILABLE = { state: 'unavailable' } as const;
const readUnavailable = () => UNAVAILABLE;
const getUnavailableSnapshot = () => readUnavailable;
const subscribeUnavailable = () => () => {};

export interface WorkLanesStore {
  subscribe: (notify: () => void) => () => void;
  /** Keep the reader stable until a new host observation is published. */
  getSnapshot: () => (projectSlug?: string) => WorkLaneProjection;
}

export const WorkLanesContext = createContext<WorkLanesStore | null>(null);

/** Read the mounted host's canonical work lanes. Older hosts have no binding. */
export function useWorkLanes(projectSlug?: string): WorkLaneProjection {
  const store = useContext(WorkLanesContext);
  const read = useSyncExternalStore(
    store?.subscribe ?? subscribeUnavailable,
    store?.getSnapshot ?? getUnavailableSnapshot,
    getUnavailableSnapshot,
  );
  return useMemo(() => read(projectSlug), [read, projectSlug]);
}
