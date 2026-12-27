import { PROJECT_TASK_ROOM_LIVE_HEARTBEAT_INTERVAL_MS } from '@kontourai/station-contracts/project-task-room-browser';
import {
  getSseRelease,
  StationHttpError,
  subscribeSseRelease,
} from '@kontourai/station-sdk/client';
import {
  type ProjectTaskRoomBrowserLiveSnapshot,
  type ProjectTaskRoomDocument,
  type ProjectTaskRoomLiveCommand,
  type ProjectTaskRoomLiveResult,
  useCommandProjectTaskRoomLiveMutation,
  useProjectTaskRoomDiscoveryQuery,
  useProjectTaskRoomStream,
} from '@kontourai/station-sdk/project-task-rooms';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { CLIENT_DOCUMENT_SESSION_ID } from '../hooks/clientDocumentSession';
import { useOwnFailure } from '../hooks/useOwnFailure';
import { raiseAccessDoubt } from '../lib/accessDoubt';
import { announceAccountChange } from '../lib/accountChange';
import {
  browserEpochMs,
  emitReconnectCheckpointPerformanceMark,
  emitReconnectStrategyPerformanceMark,
  INTERACTIVE_WORKSPACE_STREAM_RESTART_EVENT,
  registerInteractiveWorkspaceTaskRoomListener,
} from '../performance/interactive-workspace-performance-hooks';

type RoomContextValue = {
  taskId: string;
  discovery: ReturnType<typeof useProjectTaskRoomDiscoveryQuery>;
  stream: 'connecting' | 'live' | 'terminal';
  live?: ProjectTaskRoomBrowserLiveSnapshot;
  ownActorId?: string;
  command(
    command: ProjectTaskRoomLiveCommand,
  ): Promise<ProjectTaskRoomLiveResult>;
  commandPending: boolean;
  presenceError?: string;
  retryPresence(): void;
  subscribeDocument(
    listener: (document: AuthoritativeRoomDocument) => void,
  ): () => void;
};
type AuthoritativeRoomDocument = Extract<
  ProjectTaskRoomDocument,
  { kind: 'snapshot' | 'delta' }
>;
const ProjectTaskRoomContext = createContext<
  ReadonlyMap<string, RoomContextValue>
>(new Map());
const UNANSWERED_RECHECK_MS = 3_000;
const WORKING_REVISION = /^swsr-v1:[0-9a-f]{64}$/;

function reconnectDocument(
  value: unknown,
):
  | { kind: 'delta' | 'snapshot'; revision: string }
  | { kind: 'gap' }
  | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (
      Object.values(descriptors).some(
        (descriptor) => descriptor.get || descriptor.set,
      )
    )
      return;
    const kind = descriptors.kind?.value;
    const keys = Object.keys(descriptors);
    if (
      (kind === 'delta' || kind === 'snapshot') &&
      keys.length === 3 &&
      keys.every((key) => ['kind', 'revision', 'diagnostic'].includes(key)) &&
      descriptors.diagnostic?.value === true &&
      typeof descriptors.revision?.value === 'string' &&
      WORKING_REVISION.test(descriptors.revision.value)
    )
      return { kind, revision: descriptors.revision.value };
    if (
      kind === 'gap' &&
      keys.length === 3 &&
      keys.every((key) => ['kind', 'floor', 'diagnostic'].includes(key)) &&
      descriptors.diagnostic?.value === true &&
      typeof descriptors.floor?.value === 'string' &&
      WORKING_REVISION.test(descriptors.floor.value)
    )
      return { kind: 'gap' };
  } catch {}
}

const NOT_SEEN_HERE = "Others can't see that you're here.";
const PRESENCE_RETRY_MS = 5_000;
const PRESENCE_RETRY_MAX_MS = 30_000;

/** One task owns one live subscription; panes share its capability truth. */
export function ProjectTaskRoomProvider({
  taskId,
  children,
}: {
  taskId: string;
  children: ReactNode;
}) {
  const parent = useContext(ProjectTaskRoomContext);
  const discovery = useProjectTaskRoomDiscoveryQuery(taskId);
  const refetchDiscovery = discovery.refetch;
  const answerDeadline = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(answerDeadline.current), []);
  // The Station ends this stream the same way whether the Task or the whole
  // browser lost access. Ask for the room once: a revoked browser is refused
  // there, which replaces the workspace. With no answer, cover it meanwhile.
  // A dropped network or a restart never gets here; the stream reconnects.
  const recheckAccess = () => {
    clearTimeout(answerDeadline.current);
    answerDeadline.current = setTimeout(
      () => raiseAccessDoubt(),
      UNANSWERED_RECHECK_MS,
    );
    void refetchDiscovery().then(({ error }) => {
      if (!error || error instanceof StationHttpError)
        clearTimeout(answerDeadline.current);
    });
  };
  const requestScope = useHostRequestAuthorityScope();
  const mutation = useCommandProjectTaskRoomLiveMutation(taskId);
  const [stream, setStream] =
    useState<RoomContextValue['stream']>('connecting');
  const [live, setLive] = useState<ProjectTaskRoomBrowserLiveSnapshot>();
  const [ownActorId, setOwnActorId] = useState<string>();
  const viewerRef = useRef<string | undefined>(undefined);
  const [missedPresence, setPresenceError] = useState<string>();
  // While Station cannot be reached, the app already says so for everything.
  const ownFailure = useOwnFailure(missedPresence !== undefined);
  const presenceError = ownFailure ? missedPresence : undefined;
  // A tab hidden for a while gives up this stream (#6937) and goes quiet, so
  // its viewer lapses from the room unless another tab still shows the Task.
  const released =
    useSyncExternalStore(subscribeSseRelease, getSseRelease) !== 'none';
  const [presenceAttempt, setPresenceAttempt] = useState(0);
  const retryPresence = useCallback(
    () => setPresenceAttempt((value) => value + 1),
    [],
  );
  const streamRef = useRef(stream);
  const liveGenerationRef = useRef<string | undefined>(undefined);
  const recoverPresence = useRef<
    ((snapshot: ProjectTaskRoomBrowserLiveSnapshot) => void) | undefined
  >(undefined);
  const terminalGenerationRef = useRef<string | undefined>(undefined);
  const commandPendingRef = useRef(mutation.isPending);
  const heartbeatPendingRef = useRef(false);
  const connectionDiagnostics = useRef(new Map<string, () => void>());
  const documentListeners = useRef(
    new Set<(document: AuthoritativeRoomDocument) => void>(),
  );
  if (released && stream === 'live') setStream('connecting');
  streamRef.current = stream;
  liveGenerationRef.current = live?.generation;
  commandPendingRef.current = mutation.isPending;
  const restartStream = useProjectTaskRoomStream(
    taskId,
    {
      onCheckpoint: (id) => {
        if (
          (import.meta.env.MODE === 'test' ||
            import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE ===
              '1') &&
          WORKING_REVISION.test(id)
        )
          emitReconnectCheckpointPerformanceMark({
            taskId,
            id,
            receivedEpochMs: browserEpochMs(),
          });
      },
      onConnectionCreated: (id) => {
        if (!performanceDiagnosticsEnabled()) return;
        connectionDiagnostics.current.set(
          id,
          registerInteractiveWorkspaceTaskRoomListener(`sse:${id}`),
        );
      },
      onConnectionClosed: (id) => {
        connectionDiagnostics.current.get(id)?.();
        connectionDiagnostics.current.delete(id);
      },
      onRoom: (snapshot, opened) => {
        const terminalGeneration = terminalGenerationRef.current;
        // A room that could not be opened at first may open on a later try.
        if (
          !opened &&
          streamRef.current === 'terminal' &&
          (!terminalGeneration || terminalGeneration === snapshot.generation)
        )
          return;
        const reopened = streamRef.current === 'terminal';
        streamRef.current = 'live';
        setStream('live');
        setLive(snapshot);
        liveGenerationRef.current = snapshot.generation;
        terminalGenerationRef.current = undefined;
        // The stream came back for somebody else: this page asks, as others do.
        if (viewerRef.current && viewerRef.current !== snapshot.viewerActorId)
          announceAccountChange();
        viewerRef.current = snapshot.viewerActorId;
        setOwnActorId(snapshot.viewerActorId);
        if (reopened) retryPresence();
        else recoverPresence.current?.(snapshot);
      },
      onDocument: (value) => {
        if (streamRef.current !== 'terminal') setStream('live');
        if (
          import.meta.env.MODE !== 'test' &&
          import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1'
        )
          return;
        const document = reconnectDocument(value);
        if (!document) return;
        emitReconnectStrategyPerformanceMark({
          taskId,
          strategy: document.kind,
          ...('revision' in document ? { revision: document.revision } : {}),
          receivedEpochMs: browserEpochMs(),
        });
      },
      onAuthoritativeDocument: (document) => {
        if (streamRef.current === 'terminal') return;
        for (const listener of documentListeners.current) {
          try {
            listener(document);
          } catch {
            // A failing Pane observer cannot starve sibling panes or cache truth.
          }
        }
      },
      onTerminal: () => {
        recoverPresence.current = undefined;
        terminalGenerationRef.current = liveGenerationRef.current;
        streamRef.current = 'terminal';
        setStream('terminal');
        setLive(undefined);
        recheckAccess();
      },
    },
    0,
  );
  useEffect(
    () => () => {
      for (const unregister of connectionDiagnostics.current.values())
        unregister();
      connectionDiagnostics.current.clear();
    },
    [],
  );
  useEffect(() => {
    if (
      import.meta.env.MODE !== 'test' &&
      import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1'
    )
      return;
    const restart = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === taskId)
        restartStream();
    };
    window.addEventListener(
      INTERACTIVE_WORKSPACE_STREAM_RESTART_EVENT,
      restart,
    );
    const unregister = registerInteractiveWorkspaceTaskRoomListener(
      `${taskId}:stream-restart`,
    );
    return () => {
      window.removeEventListener(
        INTERACTIVE_WORKSPACE_STREAM_RESTART_EVENT,
        restart,
      );
      unregister();
    };
  }, [restartStream, taskId]);
  const command = useCallback(
    async (value: ProjectTaskRoomLiveCommand) => {
      // A queued departure belongs to the viewer that joined, even if the
      // active Station or credential changed while that join was settling.
      if (!requestScope?.isCurrent())
        throw new Error('Task room connection changed.');
      return mutation.mutateAsync({
        ...value,
        requestScope,
        clientSessionId: CLIENT_DOCUMENT_SESSION_ID,
      });
    },
    [mutation.mutateAsync, requestScope],
  );
  const presenceChain = useRef<Promise<void>>(Promise.resolve());
  const liveAvailable =
    discovery.data?.kind === 'opened' || discovery.data?.kind === 'existing'
      ? discovery.data.capabilities.live
      : false;
  useEffect(() => {
    void taskId;
    void presenceAttempt;
    if (!liveAvailable) return;
    let departed = false;
    const inactive = () => departed || streamRef.current === 'terminal';
    let announced:
      | Pick<ProjectTaskRoomBrowserLiveSnapshot, 'generation' | 'viewerActorId'>
      | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    // It comes back by itself, so the message stays until it has.
    const missed = (refused = false) => {
      if (inactive()) return;
      setPresenceError(NOT_SEEN_HERE);
      clearTimeout(retry);
      // Lost access does not pass by itself.
      if (refused) return;
      retry = setTimeout(
        connect,
        Math.min(PRESENCE_RETRY_MS * 2 ** failures, PRESENCE_RETRY_MAX_MS),
      );
      failures += 1;
    };
    const join = async () => {
      if (inactive()) return;
      const joined = await command({ command: 'join' });
      if (inactive()) return;
      if (
        joined.kind !== 'available' ||
        !['joined', 'refreshed'].includes(joined.snapshot.result?.outcome ?? '')
      ) {
        missed(
          joined.kind === 'available' &&
            joined.snapshot.result?.outcome === 'forbidden',
        );
        return;
      }
      // Announcing publishes the otherwise private join in the room projection.
      const published = await command({ command: 'announce' });
      if (departed) return;
      if (
        published.kind !== 'available' ||
        !['updated', 'refreshed'].includes(
          published.snapshot.result?.outcome ?? '',
        )
      ) {
        missed();
        return;
      }
      failures = 0;
      setPresenceError(undefined);
      announced = {
        generation: published.snapshot.generation,
        viewerActorId: published.snapshot.viewerActorId,
      };
    };
    const connect = () => {
      clearTimeout(retry);
      presenceChain.current = presenceChain.current
        .catch(() => {})
        .then(join)
        .catch(() => missed());
    };
    connect();
    // Shown again: the lease has probably lapsed, so assert it afresh.
    const unsubscribeRelease = subscribeSseRelease(() => {
      if (getSseRelease() === 'none' && !departed) connect();
    });
    // A restarted Station restores the Brief but allocates a new live room.
    // Only a viewer who published in the old room owes a fresh join. Consume
    // that publication before queuing so repeated frames cannot start a loop.
    recoverPresence.current = (snapshot) => {
      if (
        departed ||
        !announced ||
        snapshot.viewerActorId !== announced.viewerActorId ||
        snapshot.generation === announced.generation
      )
        return;
      announced = undefined;
      connect();
    };
    const depart = () => {
      departed = true;
      clearTimeout(retry);
      announced = undefined;
      presenceChain.current = presenceChain.current
        .catch(() => {})
        .then(async () => {
          await command({ command: 'depart' });
        })
        .catch(() => {});
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        departed = false;
        connect();
      }
    };
    window.addEventListener('pageshow', restore);
    window.addEventListener('pagehide', depart);
    return () => {
      unsubscribeRelease();
      recoverPresence.current = undefined;
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('pagehide', depart);
      depart();
    };
  }, [command, liveAvailable, taskId, presenceAttempt]);
  const subscribeDocument = useCallback(
    (listener: (document: AuthoritativeRoomDocument) => void) => {
      documentListeners.current.add(listener);
      return () => documentListeners.current.delete(listener);
    },
    [],
  );
  const ownParticipant = ownActorId
    ? live?.participants.some(
        (participant) => participant.actor.actorId === ownActorId,
      )
    : false;
  useEffect(() => {
    if (stream !== 'live' || !ownParticipant) return;
    const timer = window.setInterval(() => {
      if (
        streamRef.current !== 'live' ||
        commandPendingRef.current ||
        heartbeatPendingRef.current
      )
        return;
      heartbeatPendingRef.current = true;
      void command({ command: 'heartbeat' })
        .catch(() => {
          // The authoritative SSE terminal/result owns availability copy.
        })
        .finally(() => {
          heartbeatPendingRef.current = false;
        });
    }, PROJECT_TASK_ROOM_LIVE_HEARTBEAT_INTERVAL_MS);
    const unregister = performanceDiagnosticsEnabled()
      ? registerInteractiveWorkspaceTaskRoomListener(
          `${taskId}:heartbeat-timer`,
        )
      : undefined;
    return () => {
      window.clearInterval(timer);
      unregister?.();
    };
  }, [command, ownParticipant, stream, taskId]);
  const value = useMemo(() => {
    const rooms = new Map(parent);
    rooms.set(taskId, {
      taskId,
      discovery,
      stream,
      live,
      ...(ownActorId ? { ownActorId } : {}),
      command,
      commandPending: mutation.isPending,
      presenceError,
      retryPresence,
      subscribeDocument,
    });
    return rooms;
  }, [
    command,
    discovery,
    live,
    mutation.isPending,
    ownActorId,
    presenceError,
    retryPresence,
    parent,
    stream,
    subscribeDocument,
    taskId,
  ]);
  return (
    <ProjectTaskRoomContext.Provider value={value}>
      {children}
    </ProjectTaskRoomContext.Provider>
  );
}

function performanceDiagnosticsEnabled(): boolean {
  return (
    import.meta.env.MODE === 'test' ||
    import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE === '1'
  );
}
export function useProjectTaskRoomContext(taskId: string) {
  return useContext(ProjectTaskRoomContext).get(taskId);
}
