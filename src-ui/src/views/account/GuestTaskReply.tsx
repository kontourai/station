import { PROJECT_MEMBER_ROLES } from '@kontourai/station-contracts/project-membership';
import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import type { OwnAccessView } from '@kontourai/station-contracts/tool-library';
import {
  appendProjectTaskRoomHumanMessage,
  discoverProjectTaskRoom,
  type ProjectTaskRoomDiscovery,
} from '@kontourai/station-sdk/project-task-rooms';
import { readToolLibrary } from '@kontourai/station-sdk/tool-library';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { ROLE_NAMES } from '../../components/people/projectRoles';
import { RoomComposer } from '../../components/room/RoomComposer';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { GuestTaskAgent } from './GuestTaskAgent';
import { requireGuestAccount } from './guest-account-authority';

function replyAccess(
  room: ProjectTaskRoomDiscovery,
  project: ProjectSharedTaskSummary['project'],
) {
  switch (room.kind) {
    case 'opened':
    case 'existing':
      // TaskGraph keeps the original Project key. The Task UI stores the
      // slug, while API callers can supply the local id.
      if (
        room.scope.projectId !== project.localProjectId &&
        room.scope.projectId !== project.localProjectSlug
      )
        return 'unavailable';
      return room.capabilities.messageWrite ? 'allowed' : 'read-only';
    case 'denied':
      return 'read-only';
    default:
      return 'unavailable';
  }
}

type ReplyProps = {
  publicationUnavailable?: boolean;
  accepted?: string;
  apiBase: string;
  principalId: string;
  shared: ProjectSharedTaskSummary;
  discussion?: string;
  onSent(): void;
  onTyping?: (typing: boolean) => void;
};

export function guestReplyKey(
  apiBase: string,
  principalId: string,
  shared: ProjectSharedTaskSummary,
) {
  return [
    'guest-task-discussion',
    apiBase,
    principalId,
    shared.project,
    shared.shareId,
    shared.task.id,
    shared.task.createdAt,
  ] as const;
}

export function GuestTaskReply(props: ReplyProps) {
  const { apiBase, principalId, shared } = props;
  const id = JSON.stringify(guestReplyKey(apiBase, principalId, shared));
  return <ScopedReply key={id} {...props} />;
}

function ScopedReply({
  publicationUnavailable,
  apiBase,
  principalId,
  shared,
  discussion,
  onSent,
  onTyping,
  accepted,
}: ReplyProps) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState('');
  const pendingIntent = useRef<
    { proposalId: string; occurredAt: string; text: string } | undefined
  >(undefined);
  const sending = useRef(false);
  const scope = { authentication: 'omit' as const, timeoutMs: 15000 };
  const room = useQuery({
    queryKey: guestReplyKey(apiBase, principalId, shared),
    queryFn: async ({ signal }) => {
      await requireGuestAccount(apiBase, principalId, signal);
      const room = await discoverProjectTaskRoom(apiBase, shared.task.id, {
        ...scope,
        signal,
      });
      await requireGuestAccount(apiBase, principalId, signal);
      return room;
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const send = useMutation({
    retry: false,
    mutationFn: async () => {
      const intent = pendingIntent.current!;
      return appendProjectTaskRoomHumanMessage(
        apiBase,
        {
          ...intent,
          taskId: shared.task.id,
          expectedTaskCreatedAt: shared.task.createdAt,
          expectedMember: { shareId: shared.shareId, principalId },
        },
        scope,
      );
    },
  });
  async function reply() {
    if (sending.current || !draft.trim()) return;
    sending.current = true;
    onTyping?.(false);
    pendingIntent.current ??= {
      proposalId: randomCorrelationId(),
      occurredAt: new Date().toISOString(),
      text: draft.trim(),
    };
    try {
      const outcome = await send.mutateAsync();
      if (outcome.kind === 'committed' || outcome.kind === 'duplicate') {
        setDraft('');
        setNotice('Reply sent.');
        pendingIntent.current = undefined;
        onSent();
      } else {
        setNotice(
          'The reply could not be confirmed. Check the conversation before retrying.',
        );
        void room.refetch();
      }
    } catch {
      setNotice(
        'The reply could not be confirmed. Retry to check the same reply.',
      );
      void room.refetch();
    } finally {
      sending.current = false;
    }
  }
  const access =
    !publicationUnavailable && room.isSuccess
      ? replyAccess(room.data, shared.project)
      : 'unavailable';
  const role = useGuestRole(
    apiBase,
    principalId,
    shared.project,
    access === 'unavailable' ? 0 : room.dataUpdatedAt,
  );
  // While a teammate waits for the operator, check the actual room grant.
  // Never poll a Viewer, a hidden tab or a writable composer.
  const waiting = access === 'read-only' && !!role && role !== 'viewer';
  const refresh = room.refetch;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh({ cancelRefetch: false });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [waiting, refresh]);
  useLayoutEffect(() => {
    if (access === 'allowed' && onTyping) return () => onTyping(false);
  }, [access, onTyping]);
  const { DiscardModal } = useUnsavedGuard(!!draft.trim());
  if (publicationUnavailable) return <DiscardModal />;
  if (room.isPending) return <SkeletonBlock label="Checking reply access" />;
  if (access === 'unavailable')
    return (
      <>
        <DiscardModal />
        <ErrorState
          variant="compact"
          title="Couldn’t check reply access"
          action={
            <Button
              pending={room.isFetching}
              onClick={() => void room.refetch()}
            >
              Retry access
            </Button>
          }
        />
      </>
    );
  if (access === 'read-only')
    return (
      <>
        <DiscardModal />
        {discussion && <p role="status">This discussion is unavailable.</p>}
        {draft.trim() &&
          room.isSuccess &&
          (room.data.kind === 'opened' || room.data.kind === 'existing') &&
          room.data.scope.taskId === shared.task.id &&
          room.data.capabilities.historyRead && (
            <RoomComposer
              id={id}
              label="Read-only draft"
              placeholder=""
              value={draft}
              onValueChange={() => {}}
              onSend={() => {}}
              canSend={false}
              readOnly
              sendOnEnter={false}
              sendLabel="Send reply"
              notice={{
                text: 'You can copy your draft.',
                tone: 'info',
                lasting: true,
              }}
            />
          )}
        <ReadOnlyReply
          role={role}
          checking={room.isFetching}
          recheck={async () => (await room.refetch()).isSuccess}
        />
      </>
    );
  return (
    <>
      <GuestTaskAgent
        accepted={accepted}
        apiBase={apiBase}
        principalId={principalId}
        shared={shared}
        discussion={discussion}
        checkingRole={role === undefined}
        recheckRoom={() => void room.refetch()}
        enabled={
          !!role &&
          PROJECT_MEMBER_ROLES[role].some((action) => action === 'execute') &&
          room.isSuccess &&
          (room.data.kind === 'opened' || room.data.kind === 'existing') &&
          room.data.scope.taskId === shared.task.id
        }
      >
        <RoomComposer
          id={id}
          label="Reply to this Task"
          placeholder="Write a reply…"
          above={
            <StatusChip tone="positive">
              {role && role !== 'viewer'
                ? `${ROLE_NAMES[role]} · Can reply`
                : 'Can reply'}
            </StatusChip>
          }
          value={draft}
          textareaRef={field}
          onValueChange={(value) => {
            setDraft(value);
            if (
              field.current === document.activeElement &&
              !pendingIntent.current
            )
              onTyping?.(!!value.trim());
          }}
          onSend={() => void reply()}
          canSend={!!draft.trim() && !room.isFetching}
          pending={send.isPending}
          readOnly={!!pendingIntent.current}
          sendLabel={pendingIntent.current ? 'Retry reply' : 'Send reply'}
          inputProps={{ maxLength: 16384, onBlur: () => onTyping?.(false) }}
          below={notice && <p role="status">{notice}</p>}
        />
      </GuestTaskAgent>
      <DiscardModal />
    </>
  );
}

function useGuestRole(
  apiBase: string,
  principalId: string,
  project: ProjectSharedTaskSummary['project'],
  checkedAt: number,
) {
  // The guest catalogue projects every role to "view". My access can
  // explain a refusal, but only the room can enable the composer.
  const membership = useQuery({
    queryKey: ['guest-reply-role', apiBase, principalId, project, checkedAt],
    queryFn: async ({ signal }) => {
      const access = await readToolLibrary<OwnAccessView>(
        {
          apiBase,
          principalId,
          options: { authentication: 'omit', timeoutMs: 15000 },
        },
        '/access',
        signal,
      );
      await requireGuestAccount(apiBase, principalId, signal);
      if (access.principalId !== principalId || access.station.operator)
        return null;
      const role = access.projects.find(
        (item) =>
          item.id === project.localProjectId &&
          item.slug === project.localProjectSlug,
      )?.role;
      return role &&
        role !== 'operator' &&
        Object.hasOwn(PROJECT_MEMBER_ROLES, role)
        ? role
        : null;
    },
    enabled: checkedAt > 0,
    // ScopedReply remounts on account, Station or publication changes.
    // Preserve the draft only during a recheck in the same scope.
    placeholderData: (role) => role,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return membership.isPending
    ? undefined
    : membership.isSuccess
      ? membership.data
      : null;
}

function ReadOnlyReply({
  role,
  checking,
  recheck,
}: {
  role: ReturnType<typeof useGuestRole>;
  checking: boolean;
  recheck(): Promise<boolean>;
}) {
  const [checked, setChecked] = useState(false);
  const hintId = useId();
  const hint = !role
    ? 'Replies need Commenter or higher and “Participate in shared Projects” on this browser.'
    : role === 'viewer'
      ? 'Ask a Project admin for the Commenter role.'
      : 'Ask the operator to check “Participate in shared Projects” for this browser.';
  return (
    <PageRow
      className="account-entry__reply-access"
      label={role ? ROLE_NAMES[role] : 'Replies'}
      statusPlacement="label"
      status={
        <StatusChip
          role="status"
          tone={checking ? 'active' : 'neutral'}
          running={checking}
        >
          {checking ? 'Checking…' : checked ? 'Still read-only' : 'Read-only'}
        </StatusChip>
      }
      description={<span id={hintId}>{hint}</span>}
      control={
        <Button
          aria-describedby={hintId}
          pending={checking}
          onClick={async () => {
            setChecked(await recheck());
          }}
        >
          Check access
        </Button>
      }
    />
  );
}
