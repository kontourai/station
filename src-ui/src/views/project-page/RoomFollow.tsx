import { useConnections } from '@kontourai/station-connect';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type ApiRequestScope,
  discoverProjectRoom,
  type ProjectRoomBrowserView,
  type RoomStandbySetupView,
} from '@kontourai/station-sdk/project-rooms';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusSummary } from '../../components/StatusSummary';
import { Toggle } from '../../components/Toggle';
import { useStationConnectionsOptional } from '../../connections/StationConnectionsContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { projectPath } from './project-room-navigation';
import { roomStandbySetupKey } from './RoomStandbySetup';
import './RoomFollow.css';

interface Props {
  requestScope: ApiRequestScope;
  view: ProjectRoomBrowserView;
  channelId?: string;
  threadId?: string;
  lastSeq: number;
  busy: boolean;
}

type Resolver = NonNullable<ReturnType<typeof useStationConnectionsOptional>>;
type SourceHint = NonNullable<ProjectRoomBrowserView['continuity']> & {
  lastSeq: number;
};

export function RoomFollow(props: Props) {
  const flags = useSurfaceVisibilityFlags();
  const resolver = useStationConnectionsOptional();
  if (
    !flags.has('station-fleet-dashboard') ||
    !resolver?.remoteEnabled ||
    !resolver.ready ||
    !props.view.capabilities.view
  )
    return null;
  return <EnrolledRoom {...props} resolver={resolver} />;
}

function EnrolledRoom(props: Props & { resolver: Resolver }) {
  const { requestScope, view, channelId } = props;
  const { connections } = useConnections();
  const { localProjectId, localProjectSlug, portableProjectId, stationId } =
    view.scope;
  const { roomId } = view;
  const source = useQuery({
    queryKey: [
      'room-follow',
      requestScope.apiBase,
      requestScope.authorityKey,
      localProjectId,
      stationId,
      portableProjectId,
      localProjectSlug,
      roomId,
      channelId,
    ],
    queryFn: async ({ signal }) => {
      const observed = await discoverProjectRoom(
        requestScope,
        localProjectSlug,
        localProjectId,
        signal,
        channelId,
        true,
      );
      const hint = observed.continuity;
      if (
        !observed.capabilities.view ||
        hint?.role !== 'source' ||
        hint.sourceStationId !== stationId ||
        hint.targetStationId === stationId ||
        observed.roomId !== roomId ||
        observed.scope.portableProjectId !== portableProjectId ||
        observed.scope.stationId !== stationId
      )
        return null;
      return { ...hint, lastSeq: observed.checkpoint.lastSeq };
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const hint = source.data;
  if (!hint) return null;
  const profiles = connections.filter(
    (c) =>
      c.environmentId === hint.targetStationId &&
      (c.credentialState === 'saved' || c.credentialState === 'device-session'),
  );
  const profile = profiles.length === 1 ? profiles[0] : undefined;
  // Following is consent for this room, transfer and direct sign-in only.
  return (
    <FollowControl
      key={JSON.stringify([
        requestScope.apiBase,
        requestScope.authorityKey,
        roomId,
        hint.operationId,
        hint.manualMove,
        hint.targetStationId,
        hint.targetLocalProjectId,
        hint.targetSlug,
        profile?.id,
      ])}
      {...props}
      hint={hint}
      profile={profile}
      ambiguous={profiles.length > 1}
    />
  );
}

const badges = {
  off: { label: 'Standby', tone: 'neutral' },
  missing: { label: 'Sign-in needed', tone: 'caution' },
  ambiguous: { label: 'Multiple sign-ins', tone: 'caution' },
  checking: { label: 'Verifying destination', tone: 'active' },
  waiting: { label: 'Waiting for takeover', tone: 'active' },
  paused: { label: 'Paused while you edit', tone: 'neutral' },
  disconnected: { label: 'Connection lost', tone: 'caution' },
  unverified: { label: 'Can’t verify copy', tone: 'caution' },
  behind: { label: 'Copy behind', tone: 'caution' },
  switching: { label: 'Switching…', tone: 'active' },
  failed: { label: 'Couldn’t switch', tone: 'negative' },
} as const;

const moveBadges = {
  ...badges,
  off: { label: 'Staying here', tone: 'neutral' },
  waiting: { label: 'Waiting for move', tone: 'active' },
} as const;

// Observe a completed move without starting another setup request. Its final
// version triggers a fresh destination check and raises the minimum copy version.
function useMovedVersion(
  requestScope: ApiRequestScope,
  scope: ProjectRoomBrowserView['scope'],
) {
  const cache = useQueryClient().getQueryCache();
  const hash = hashKey(
    roomStandbySetupKey(
      requestScope,
      scope.localProjectId,
      scope.localProjectSlug,
    ),
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        if (event.query.queryHash === hash) notify();
      }),
    [cache, hash],
  );
  const read = () => {
    const data = cache.get<RoomStandbySetupView | null>(hash)?.state.data;
    return data?.phase === 'moved' && data.role === 'source'
      ? data.version
      : undefined;
  };
  return useSyncExternalStore(subscribe, read, read);
}

function FollowControl({
  requestScope,
  view,
  channelId,
  threadId,
  busy,
  lastSeq,
  resolver,
  hint,
  profile,
  ambiguous,
}: Props & {
  resolver: Resolver;
  hint: SourceHint;
  profile?: { id: string; name: string };
  ambiguous: boolean;
}) {
  const { setActiveConnection, captureCredentialEvidence } = useConnections();
  const sourceName = useActiveStationName() || 'This Station';
  const manual = hint.manualMove === true;
  const movedVersion = useMovedVersion(requestScope, view.scope);
  const finalVersion = manual ? movedVersion : undefined;
  const targetName = profile?.name || (manual ? 'Destination' : 'Standby');
  const followLabel = manual ? 'Follow move' : 'Follow takeover';
  const toggleId = useId();
  const { stationId, portableProjectId } = view.scope;
  const { roomId } = view;
  const [follow, setFollow] = useState(false);
  const [phase, setPhase] = useState<keyof typeof badges>('checking');
  const switching = useRef(false);
  const profileId = profile?.id;
  // Streamed appends can be ahead of either discovery read.
  const through = Math.max(lastSeq, view.checkpoint.lastSeq, hint.lastSeq);
  useEffect(() => {
    if (!profileId || !follow || busy) return;
    const abort = new AbortController();
    const current = () => !abort.signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      if (!current() || !profileId) return;
      if (switching.current) {
        timer = setTimeout(check, 15000);
        return;
      }
      let claimedSwitch = false;
      try {
        const lease = await resolver.resolve({
          environmentId: hint.targetStationId,
        });
        try {
          const { connection } = lease;
          const affinity = connection.binding.affinity;
          const valid = () => current() && connection.isCurrent();
          if (!current()) return;
          if (
            !valid() ||
            connection.routeKind !== 'direct' ||
            affinity.kind !== 'device' ||
            affinity.connectionId !== profileId ||
            connection.environmentId !== hint.targetStationId
          ) {
            setPhase('disconnected');
            return;
          }
          const target = await discoverProjectRoom(
            connection.requestScope,
            hint.targetSlug,
            hint.targetLocalProjectId,
            abort.signal,
            channelId,
            true,
          );
          if (!current()) return;
          const active = target.continuity;
          if (!valid()) {
            setPhase('disconnected');
            return;
          }
          if (
            target.scope.stationId !== hint.targetStationId ||
            target.scope.portableProjectId !== portableProjectId ||
            target.roomId !== roomId ||
            !target.capabilities.view
          ) {
            setPhase('unverified');
            return;
          }
          if (!active) {
            setPhase(finalVersion === undefined ? 'waiting' : 'unverified');
            return;
          }
          if (
            active.role !== 'active' ||
            active.operationId !== hint.operationId ||
            active.sourceStationId !== stationId ||
            active.targetStationId !== hint.targetStationId ||
            active.targetLocalProjectId !== hint.targetLocalProjectId ||
            active.targetSlug !== hint.targetSlug
          ) {
            setPhase('unverified');
            return;
          }
          if (
            active.version < Math.max(hint.version, finalVersion ?? 0) ||
            target.checkpoint.lastSeq < through
          ) {
            setPhase('behind');
            return;
          }
          claimedSwitch = true;
          switching.current = true;
          setPhase('switching');
          await new Promise<void>((done) => {
            navigationStore.runNavigationGuards(() => {
              if (!valid()) {
                if (current()) setPhase('disconnected');
                done();
                return;
              }
              void setActiveConnection(profileId)
                .then(() => {
                  if (captureCredentialEvidence()?.connectionId !== profileId)
                    throw new Error('Station changed');
                  navigationStore.navigate(projectPath(hint.targetSlug), {
                    section: 'room',
                    channel: channelId ?? null,
                    thread: threadId ?? null,
                  });
                })
                .catch(() => {
                  if (current()) setPhase('failed');
                })
                .finally(done);
            }, done);
          });
          if (current()) setFollow(false);
        } finally {
          lease.release();
        }
      } catch (error) {
        if (!current()) return;
        // A background copy stays unopened until the source moves the room.
        if (
          error instanceof StationHttpError &&
          (error.code === 'project_room_writer_unavailable' ||
            (hint.manualMove &&
              error.status === 404 &&
              error.code === 'project_room_not_found'))
        ) {
          setPhase(finalVersion === undefined ? 'waiting' : 'unverified');
        } else if (error instanceof StationHttpError && error.status === 404) {
          setPhase('unverified');
        } else {
          setPhase('disconnected');
        }
      } finally {
        if (claimedSwitch) switching.current = false;
        else if (current()) timer = setTimeout(check, 15000);
      }
    }
    setPhase('checking');
    void check();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [
    follow,
    busy,
    hint,
    finalVersion,
    profileId,
    resolver,
    stationId,
    roomId,
    portableProjectId,
    through,
    channelId,
    threadId,
    setActiveConnection,
    captureCredentialEvidence,
  ]);
  const status = !profile
    ? ambiguous
      ? 'ambiguous'
      : 'missing'
    : !follow
      ? phase === 'failed' || phase === 'disconnected'
        ? phase
        : 'off'
      : busy
        ? 'paused'
        : phase;
  return (
    <section
      className={manual ? 'room-follow room-follow--manual' : 'room-follow'}
      aria-label={manual ? 'Room move' : 'Room takeover'}
    >
      <StatusSummary
        compact
        title={
          <span className="room-follow__route">
            <bdi title={sourceName}>{sourceName}</bdi>
            <span aria-hidden="true">→</span>
            <span className="sr-only">to</span>
            <bdi title={targetName}>{targetName}</bdi>
          </span>
        }
        badge={manual ? moveBadges[status] : badges[status]}
        action={
          <ActionRow
            overflowLabel="Room connection actions"
            secondary={
              (!profile || status === 'disconnected') && (
                <Button
                  size="sm"
                  aria-haspopup="dialog"
                  onClick={() =>
                    openConnectionsModal(
                      status === 'missing'
                        ? {
                            mode: 'connect-station',
                            deviceSelected: true,
                            peerSelected: false,
                          }
                        : { mode: 'list' },
                    )
                  }
                >
                  {status === 'missing' ? 'Connect' : 'Manage stations'}
                </Button>
              )
            }
            primary={
              profile && (
                <label htmlFor={toggleId} className="room-follow__switch">
                  {followLabel}
                  <Toggle
                    id={toggleId}
                    checked={follow}
                    label={followLabel}
                    disabled={status === 'switching'}
                    onChange={(checked) => {
                      setPhase('checking');
                      setFollow(checked);
                    }}
                  />
                </label>
              )
            }
          />
        }
      />
    </section>
  );
}
