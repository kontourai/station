import { useConnections } from '@kontourai/station-connect';
import {
  type ApiRequestScope,
  discoverProjectRoom,
  type ProjectRoomBrowserView,
} from '@kontourai/station-sdk/project-rooms';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { useStationConnectionsOptional } from '../../connections/StationConnectionsContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { projectPath } from './project-room-navigation';

interface Props {
  requestScope: ApiRequestScope;
  view: ProjectRoomBrowserView;
  channelId?: string;
  threadId?: string;
  lastSeq: number;
  busy: boolean;
}

export function RoomFollow(props: Props) {
  const flags = useSurfaceVisibilityFlags();
  const resolver = useStationConnectionsOptional();
  if (
    !flags.has('station-fleet-dashboard') ||
    !resolver?.remoteEnabled ||
    !resolver.ready
  )
    return null;
  return <FollowControl {...props} resolver={resolver} />;
}

function FollowControl({
  view,
  requestScope,
  channelId,
  threadId,
  busy,
  lastSeq,
  resolver,
}: Props & {
  resolver: NonNullable<ReturnType<typeof useStationConnectionsOptional>>;
}) {
  const { connections, setActiveConnection, captureCredentialEvidence } =
    useConnections();
  const { localProjectId, localProjectSlug, portableProjectId, stationId } =
    view.scope;
  const { roomId } = view;
  const source = useQuery({
    queryKey: [
      'room-follow',
      requestScope.apiBase,
      requestScope.authorityKey,
      localProjectId,
      localProjectSlug,
      roomId,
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
  const profiles = connections.filter(
    (c) =>
      c.environmentId === hint?.targetStationId &&
      (c.credentialState === 'saved' || c.credentialState === 'device-session'),
  );
  const profile = profiles.length === 1 ? profiles[0] : undefined;
  const [follow, setFollow] = useState(false);
  const [failed, setFailed] = useState(false);
  const switching = useRef(false);
  const profileId = profile?.id;
  // Streamed appends can be ahead of either discovery read.
  const through = Math.max(
    lastSeq,
    view.checkpoint.lastSeq,
    hint?.lastSeq ?? 0,
  );
  useEffect(() => {
    if (!hint || !profileId || !follow || busy) return;
    const abort = new AbortController();
    const current = () => !abort.signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      if (!current() || !hint || !profileId || switching.current) return;
      try {
        const lease = await resolver.resolve({
          environmentId: hint.targetStationId,
        });
        try {
          const { connection } = lease;
          const affinity = connection.binding.affinity;
          const valid = () => current() && connection.isCurrent();
          if (
            !valid() ||
            connection.routeKind !== 'direct' ||
            affinity.kind !== 'device' ||
            affinity.connectionId !== profileId ||
            connection.environmentId !== hint.targetStationId
          )
            return;
          const target = await discoverProjectRoom(
            connection.requestScope,
            hint.targetSlug,
            hint.targetLocalProjectId,
            abort.signal,
            channelId,
            true,
          );
          const active = target.continuity;
          if (
            !valid() ||
            !active ||
            active.role !== 'active' ||
            active.operationId !== hint.operationId ||
            active.sourceStationId !== stationId ||
            active.targetStationId !== hint.targetStationId ||
            active.targetLocalProjectId !== hint.targetLocalProjectId ||
            active.targetSlug !== hint.targetSlug ||
            active.version < hint.version ||
            target.scope.stationId !== hint.targetStationId ||
            target.scope.portableProjectId !== portableProjectId ||
            target.roomId !== roomId ||
            target.checkpoint.lastSeq < through ||
            !target.capabilities.view
          )
            return;
          switching.current = true;
          await new Promise<void>((done) => {
            navigationStore.runNavigationGuards(() => {
              if (!valid()) {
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
                  if (current()) setFailed(true);
                })
                .finally(done);
            }, done);
          });
          if (current()) setFollow(false);
        } finally {
          lease.release();
        }
      } catch {
        // A locked standby or a temporarily unavailable sign-in cannot take over.
      } finally {
        if (current() && !switching.current) timer = setTimeout(check, 15000);
        switching.current = false;
      }
    }
    void check();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [
    follow,
    busy,
    hint,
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
  if (!profile || !hint) return null;
  return (
    <div className="project-room__notice">
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={follow}
        onClick={() => {
          setFailed(false);
          setFollow(!follow);
        }}
      >
        {follow ? 'Stop following' : 'Follow takeover'}
      </Button>{' '}
      <span role="status">
        {failed
          ? 'Couldn’t switch Stations.'
          : busy && follow
            ? 'Paused while you edit'
            : profile.name}
      </span>
    </div>
  );
}
