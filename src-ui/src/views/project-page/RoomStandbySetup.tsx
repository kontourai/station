import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type ApiRequestScope,
  changeRoomStandbySetup,
  projectRoomChannelsKey,
  projectRoomKey,
  type RoomStandbySetupAction,
  type RoomStandbySetupView,
  readRoomStandbySetup,
} from '@kontourai/station-sdk/project-rooms';
import { Field, Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { StatusSummary } from '../../components/StatusSummary';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { openExternalLink } from '../../platform/openExternalLink';
import { clockTime } from '../../utils/relativeTime';
import './RoomStandbySetup.css';

interface Props {
  requestScope: ApiRequestScope;
  slug: string;
  projectId: string;
  empty: boolean;
  onReservedChange?: (reserved: boolean) => void;
}

function setupGuidance(error: unknown, action?: RoomStandbySetupAction) {
  if (error instanceof StationHttpError) {
    switch (error.code) {
      case 'room_standby_files':
        return 'Rooms with linked files can’t be copied.';
      case 'room_standby_capacity':
        return 'This room exceeds the 1 MiB limit for copies.';
      case 'room_standby_conflict':
        return 'Check for pending Agent requests before trying again.';
    }
  }
  if (action?.kind === 'check')
    return 'Allow this Station in the other Project room and check again.';
}

export function roomStandbySetupKey(
  requestScope: ApiRequestScope,
  projectId: string,
  slug: string,
) {
  return [
    'room-standby',
    requestScope.apiBase,
    requestScope.authorityKey,
    projectId,
    slug,
  ] as const;
}

export function RoomStandbySetup(props: Props) {
  const flags = useSurfaceVisibilityFlags();
  if (!flags.has('station-fleet-dashboard')) return null;
  const { requestScope, projectId, slug, empty } = props;
  const key = [...roomStandbySetupKey(requestScope, projectId, slug), empty];
  return <Setup key={JSON.stringify(key)} {...props} />;
}

function Setup({
  requestScope,
  projectId,
  slug,
  empty,
  onReservedChange,
}: Props) {
  const client = useQueryClient();
  const queryKey = roomStandbySetupKey(requestScope, projectId, slug);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const field = useId();
  const [move, setMove] = useState<string>();
  const change = useMutation({
    mutationFn: (action: RoomStandbySetupAction) =>
      changeRoomStandbySetup(requestScope, slug, projectId, action),
    onMutate: () => client.cancelQueries({ queryKey }),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });
  const setup = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      readRoomStandbySetup(requestScope, slug, projectId, signal),
    retry: false,
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) => {
      if (change.isPending || change.isError || move) return false;
      switch (state.data?.phase) {
        case 'allowing':
        case 'waiting':
        case 'interrupted':
        case 'moving':
        case 'behind':
          return 5000;
        case 'ready':
          return 15000;
        default:
          return false;
      }
    },
  });
  const view = setup.data;
  const reserved =
    empty &&
    (setup.isPending ||
      change.isPending ||
      (change.isError && change.variables.kind === 'allow') ||
      (view != null && view.phase !== 'choose'));
  useEffect(() => {
    if (!reserved || !onReservedChange) return;
    onReservedChange(true);
    return () => onReservedChange(false);
  }, [reserved, onReservedChange]);

  const { apiBase, authorityKey } = requestScope;
  const rediscoverRoom = useCallback(() => {
    const scope = { apiBase, authorityKey };
    void client.invalidateQueries({
      queryKey: projectRoomKey(scope, projectId),
    });
    void client.invalidateQueries({
      queryKey: projectRoomChannelsKey(scope, projectId),
    });
  }, [client, apiBase, authorityKey, projectId]);
  const wasSettingUp = useRef(false);
  useEffect(() => {
    if (!view) return;
    if (
      view.phase !== 'ready' &&
      view.phase !== 'behind' &&
      view.phase !== 'active' &&
      view.phase !== 'moved'
    ) {
      wasSettingUp.current = true;
      return;
    }
    if (view.role === 'source' && wasSettingUp.current) {
      const queryKey = ['room-follow', apiBase, authorityKey, projectId];
      void client
        .cancelQueries({ queryKey })
        .then(() => client.invalidateQueries({ queryKey }));
    } else if (view.role === 'standby' && empty && view.phase === 'active') {
      rediscoverRoom();
    }
    wasSettingUp.current = false;
  }, [client, apiBase, authorityKey, view, empty, projectId, rediscoverRoom]);
  const expires = view && 'expiresAt' in view ? view.expiresAt : undefined;
  const now = useCoarseNow(undefined, { enabled: !!expires, intervalMs: 1000 });
  const expired = expires !== undefined && expires <= now;
  const pending = change.isPending;
  function apply(action: RoomStandbySetupAction) {
    change.mutate(action, {
      onSettled: () => setMove(undefined),
      onSuccess: (next) => {
        client.setQueryData(queryKey, next);
        if (next?.phase === 'choose') setSelected('');
      },
    });
  }
  function refresh() {
    setMove(undefined);
    void setup.refetch().then(() => change.reset());
  }
  if (view === null) return null;
  if (setup.isError || change.isError)
    return (
      <ErrorState
        variant="compact"
        title={
          change.variables?.kind === 'move' && change.isError
            ? 'Couldn’t confirm the move'
            : change.isError
              ? 'Couldn’t confirm room setup'
              : "Couldn't load room copy"
        }
        description={setupGuidance(change.error, change.variables)}
        action={
          <Button size="sm" pending={setup.isFetching} onClick={refresh}>
            Check status
          </Button>
        }
      />
    );
  if (!view) return <SkeletonBlock count={1} label="Checking room copy" />;
  if ('role' in view) {
    const ticket =
      view.role === 'source' &&
      (view.phase === 'ready' || view.phase === 'behind')
        ? view.moveTicket
        : undefined;
    const reviewing = ticket !== undefined && move === ticket;
    return (
      <MirrorStatus
        view={view}
        action={
          ticket ? (
            reviewing ? undefined : (
              <Button
                size="sm"
                disabled={setup.isFetching}
                onClick={() => setMove(ticket)}
              >
                Move room
              </Button>
            )
          ) : empty && view.role === 'standby' && view.phase === 'active' ? (
            <Button size="sm" onClick={rediscoverRoom}>
              Refresh room
            </Button>
          ) : view.phase === 'interrupted' ? (
            <Button size="sm" pending={setup.isFetching} onClick={refresh}>
              Check status
            </Button>
          ) : undefined
        }
      >
        {reviewing && (
          <>
            <p>
              This move is one-way. Only <bdi>{view.name}</bdi> will accept new
              messages.
            </p>
            <p>Confirm the latest copy with both Stations online.</p>
            <ActionRow
              overflowLabel="Room move actions"
              secondary={
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() => setMove(undefined)}
                >
                  Back
                </Button>
              }
              primary={
                <Button
                  size="sm"
                  variant="primary"
                  pending={pending}
                  pendingLabel="Moving…"
                  onClick={() => apply({ kind: 'move', ticket })}
                >
                  Confirm move
                </Button>
              }
            />
          </>
        )}
      </MirrorStatus>
    );
  }
  if (view.phase === 'choose') {
    const options = empty ? view.devices : view.peers;
    const choice = options.find((item) => item.id === selected);
    return (
      <div className="room-standby">
        <DisclosureToggle expanded={open} onToggle={() => setOpen(!open)}>
          {empty ? 'Receive a copy' : 'Keep a copy'}
        </DisclosureToggle>
        {open && (
          <div className="content-stack room-standby__options">
            {!options.length ? (
              <>
                <p>Pair the other Station for home transfer first.</p>
                <ActionRow
                  overflowLabel="Pairing actions"
                  secondary={
                    <Button
                      size="sm"
                      variant="ghost"
                      tone="link"
                      onClick={() =>
                        void openExternalLink(
                          'https://github.com/kontourai/station/blob/main/docs/guides/home-transfer-controller.md#set-up-the-pair',
                        )
                      }
                    >
                      Pairing guide
                    </Button>
                  }
                  primary={
                    <Button
                      size="sm"
                      onClick={refresh}
                      pending={setup.isFetching}
                    >
                      Refresh
                    </Button>
                  }
                />
              </>
            ) : (
              <>
                <Field
                  htmlFor={field}
                  label={empty ? 'Source Station' : 'Destination'}
                  hint={
                    empty
                      ? 'Allow all channels to be copied here. The room stays on the source until you move it.'
                      : 'In the other Project, choose “Receive a copy” and allow this Station.'
                  }
                >
                  <Select
                    id={field}
                    value={choice?.id ?? ''}
                    disabled={pending}
                    onChange={(event) => setSelected(event.currentTarget.value)}
                  >
                    <option value="" disabled>
                      Choose a Station
                    </option>
                    {options.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                        {options.some(
                          (other) => other.id !== id && other.name === name,
                        ) && ` · ${id}`}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!choice}
                  pending={pending}
                  pendingLabel={empty ? 'Allowing…' : 'Checking…'}
                  onClick={() =>
                    choice &&
                    apply(
                      empty
                        ? { kind: 'allow', deviceId: choice.id }
                        : { kind: 'check', peerId: choice.id },
                    )
                  }
                >
                  {empty ? 'Allow for 5 minutes' : 'Check destination'}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    );
  }
  const review = view.phase === 'review';
  return (
    <div className="room-standby content-stack">
      <StatusSummary
        compact
        title={<Route name={view.name} source={review} />}
        badge={
          expired
            ? { tone: 'caution', label: 'Expired' }
            : {
                tone: 'active',
                label: review ? 'Review' : 'Waiting for source',
              }
        }
      />
      {expired ? (
        <Button size="sm" pending={setup.isFetching} onClick={refresh}>
          Check again
        </Button>
      ) : review ? (
        <>
          <p>
            Copy every channel in the background. Keep writing here when the
            destination is offline.
          </p>
          <p>The room stays here until you choose to move it.</p>
          <ActionRow
            overflowLabel="Room copy actions"
            secondary={
              <Button
                size="sm"
                disabled={pending}
                pending={setup.isFetching}
                onClick={refresh}
              >
                Back
              </Button>
            }
            primary={
              <Button
                size="sm"
                variant="primary"
                pending={pending}
                pendingLabel="Starting…"
                disabled={setup.isFetching}
                onClick={() => apply({ kind: 'start', ticket: view.ticket })}
              >
                Start copying
              </Button>
            }
          />
        </>
      ) : (
        <>
          <p role="status">
            On <bdi>{view.name}</bdi>, check the destination before{' '}
            {clockTime(view.expiresAt, now)}.
          </p>
          <Button
            size="sm"
            pending={pending}
            onClick={() => apply({ kind: 'cancel' })}
          >
            Cancel approval
          </Button>
        </>
      )}
    </div>
  );
}

function Route({ name, source }: { name: string; source: boolean }) {
  return (
    <span className="room-standby__route">
      <bdi>{source ? 'This Station' : name}</bdi>
      <span aria-hidden="true">→</span>
      <span className="sr-only"> to </span>
      <bdi>{source ? name : 'This Station'}</bdi>
    </span>
  );
}

function MirrorStatus({
  view,
  action,
  children,
}: {
  action?: ReactNode;
  children?: ReactNode;
  view: Extract<RoomStandbySetupView, { role: string }>;
}) {
  const source = view.role === 'source';
  const updated =
    view.updatedAt !== null ? new Date(view.updatedAt) : undefined;
  const badges = {
    ready: { tone: 'positive', label: 'Copy ready' },
    active: { tone: 'positive', label: 'Active here' },
    moved: { tone: 'positive', label: 'Moved' },
    moving: { tone: 'active', label: 'Moving…' },
    behind: { tone: 'caution', label: 'Copy behind' },
    waiting: { tone: 'active', label: 'Connecting' },
    interrupted: { tone: 'caution', label: 'Copy interrupted' },
  } as const;
  return (
    <div
      className={`room-standby content-stack${source ? ' room-standby--source' : ''}`}
    >
      <StatusSummary
        compact
        title={
          <>
            <Route name={view.name} source={source} />
            {updated && Number.isFinite(updated.getTime()) && (
              <span className="room-standby__sync">
                Copy {view.version} ·{' '}
                <time dateTime={updated.toISOString()}>
                  {updated.toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </time>
              </span>
            )}
          </>
        }
        action={action}
        badge={badges[view.phase]}
      />
      {children}
      {view.phase === 'interrupted' && (
        <p>
          {source
            ? 'Before a move, messages stay here until the copy catches up.'
            : 'Check the connection to the source Station.'}
        </p>
      )}
    </div>
  );
}
