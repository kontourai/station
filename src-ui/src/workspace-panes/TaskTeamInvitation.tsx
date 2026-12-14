import type { ApiRequestScope } from '@kontourai/station-sdk';
import {
  discoverDelegationOptions,
  fetchAgentCatalog,
} from '@kontourai/station-sdk/agent';
import { useAppendProjectTaskRoomHumanMessageMutation } from '@kontourai/station-sdk/project-task-rooms';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Dialog } from '../components/Dialog';
import { RoomAgentProfile } from '../components/room/RoomAgentProfile';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import './TaskTeamInvitation.css';

type Scope = ApiRequestScope & {
  isCurrent(): boolean;
  draftRecoveryKey?: string;
};
const limit = 12;

function readTeam(key: string) {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    if (
      Array.isArray(ids) &&
      ids.length <= limit &&
      ids.every(
        (id): id is string =>
          typeof id === 'string' && !!id && id.length <= 160,
      )
    )
      return [...new Set(ids)];
  } catch {
    // A one-time invitation still works without browser storage.
  }
  return undefined;
}

async function readMembers(
  scope: Scope,
  projectSlug: string,
  signal: AbortSignal,
) {
  const options = { requestScope: scope, signal, readOnly: true };
  const [catalog, delegation] = await Promise.all([
    fetchAgentCatalog(scope.apiBase, options),
    discoverDelegationOptions(scope.apiBase, { projectSlug }, options),
  ]);
  if (
    !scope.isCurrent() ||
    catalog.catalogState === 'reconciling' ||
    (delegation.project?.slug && delegation.project.slug !== projectSlug)
  )
    throw new Error('Project agents are unavailable.');
  const targets = new Map(
    delegation.targets.map((target) => [target.id, target]),
  );
  return catalog.agents
    .filter((agent) => agent.project === projectSlug)
    .map((agent) => {
      const target = targets.get(agent.slug);
      return {
        id: agent.slug,
        name: agent.name,
        engine: agent.engineDisplayName ?? agent.engineId,
        engineId: agent.engineId,
        binding: agent.execution?.agentConnectionId,
        definition: agent.definitionFingerprint,
        targetEngine: target?.engineId,
        targetBinding: target?.engineConnectionId,
        targetDefinition: target?.definitionFingerprint,
        ready: agent.available === false ? false : target?.ready,
      };
    });
}

type Members = Awaited<ReturnType<typeof readMembers>>;

function selection(members: Members, ids: string[]) {
  const byId = new Map<string, Members[number]>(
    members.map((member) => [member.id, member]),
  );
  return ids.map((id) => byId.get(id));
}

export default function TaskTeamInvitation({
  scope,
  projectSlug,
  taskId,
  taskCreatedAt,
  onClose,
  onPosted,
}: {
  scope: Scope;
  projectSlug: string;
  taskId: string;
  taskCreatedAt: string;
  onClose(): void;
  onPosted(): void;
}) {
  const id = useId();
  const key = JSON.stringify([
    'task-team-v1',
    scope.apiBase,
    scope.draftRecoveryKey ?? scope.authorityKey,
    projectSlug,
  ]);
  const [saved, setSaved] = useState(() => readTeam(key));
  const [ids, setIds] = useState<string[]>(saved ?? []);
  const [deliverable, setDeliverable] = useState('');
  const [signOff, setSignOff] = useState('');
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState<{
    text: string;
    members: string;
    proposalId: string;
    occurredAt: string;
  }>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef<HTMLDivElement>(null);
  const roster = useQuery({
    queryKey: [
      'task-team',
      scope.apiBase,
      scope.authorityKey,
      projectSlug,
      taskId,
      taskCreatedAt,
    ],
    queryFn: ({ signal }) => readMembers(scope, projectSlug, signal),
    gcTime: 0,
    retry: false,
    structuralSharing: false,
    networkMode: 'always',
    refetchOnMount: 'always',
  });
  const message = useAppendProjectTaskRoomHumanMessageMutation(taskId, {
    requestScope: scope,
    taskCreatedAt,
  });
  const members =
    roster.isSuccess && roster.isFetchedAfterMount && scope.isCurrent()
      ? roster.data
      : undefined;
  const selected = selection(members ?? [], ids);
  const missing = ids.filter((_, i) => !selected[i]);
  const ready = selected.filter((member) => member?.ready);
  const changed = JSON.stringify(ids) !== JSON.stringify(saved ?? []);
  const { guard, DiscardModal } = useUnsavedGuard(
    changed || !!deliverable || !!signOff,
    () => !busy,
  );
  const canReview =
    !!members &&
    !roster.isFetching &&
    !!ids.length &&
    ready.length === ids.length &&
    !!deliverable.trim() &&
    !!signOff.trim();
  const current =
    review && members && review.members === JSON.stringify(selected);

  function save() {
    try {
      if (ids.length) sessionStorage.setItem(key, JSON.stringify(ids));
      else sessionStorage.removeItem(key);
      setSaved(ids);
      setNotice(
        ids.length
          ? 'Team saved for this Project in this tab.'
          : 'Saved team removed.',
      );
    } catch {
      setNotice('Couldn’t save this team. You can still invite it once.');
    }
  }

  function preview() {
    setNotice('');
    setReview({
      text: [
        'Team invitation',
        ...ready.map((member) => `• ${member?.name} (${member?.id})`),
        `Deliverable · ${deliverable.trim()}`,
        `Proposed sign-off · ${signOff.trim()}`,
        'No work started or spending authorized.',
      ].join('\n'),
      members: JSON.stringify(selected),
      proposalId: randomCorrelationId(),
      occurredAt: new Date().toISOString(),
    });
  }

  async function post() {
    if (!review || !current || !canReview || busy || !scope.isCurrent()) return;
    setBusy(true);
    setNotice('');
    try {
      const fresh = await roster
        .refetch({ throwOnError: true })
        .catch(() => undefined);
      if (!mounted.current || !scope.isCurrent()) return;
      if (
        !fresh?.isSuccess ||
        fresh.data === members ||
        JSON.stringify(selection(fresh.data, ids)) !== review.members
      ) {
        setReview(undefined);
        setNotice(
          'The team changed or could not be verified. Nothing was posted.',
        );
        return;
      }
      const { text, proposalId, occurredAt } = review;
      const outcome = await message.mutateAsync({
        text,
        proposalId,
        occurredAt,
      });
      if (!mounted.current || !scope.isCurrent()) return;
      if (outcome.kind === 'committed' || outcome.kind === 'duplicate')
        onPosted();
      else setNotice('Invitation refused. Check your Task access.');
    } catch {
      setNotice('Posting unconfirmed. Check the conversation before retrying.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog
        title={review ? 'Review invitation' : 'Invite team'}
        closeLabel="Close team invitation"
        dismissible={!busy}
        onClose={() => guard(onClose)}
        footer={
          review ? (
            <>
              <Button
                disabled={busy}
                onClick={() => {
                  setReview(undefined);
                  setNotice('');
                }}
              >
                Back
              </Button>
              <Button
                variant="primary"
                pending={busy}
                disabled={!canReview || !current}
                onClick={() => void post()}
              >
                Post invitation
              </Button>
            </>
          ) : (
            <>
              <Button disabled={!changed || !!missing.length} onClick={save}>
                {ids.length || !saved?.length
                  ? 'Save team'
                  : 'Remove saved team'}
              </Button>
              <Button variant="primary" disabled={!canReview} onClick={preview}>
                Review invitation
              </Button>
            </>
          )
        }
      >
        <div ref={mounted} className="content-stack task-team">
          {notice && <p role="status">{notice}</p>}
          {roster.isError ? (
            <ErrorState
              variant="compact"
              title="Couldn’t check Project agents"
              onRetry={() => void roster.refetch()}
            />
          ) : !members ? (
            <SkeletonBlock label="Checking Project agents" />
          ) : review ? (
            current ? (
              <>
                <p>
                  Everyone who can read this Task conversation will see this
                  message.
                </p>
                <p className="task-team__preview">{review.text}</p>
                <p>
                  Spending limits are unknown. Agents receive no messages or
                  access.
                </p>
              </>
            ) : (
              <p role="status">
                The team changed. Go back to review the members.
              </p>
            )
          ) : (
            <>
              {missing.length > 0 && (
                <Button
                  onClick={() =>
                    setIds(ids.filter((id) => !missing.includes(id)))
                  }
                >
                  Remove missing members ({missing.length})
                </Button>
              )}
              {members.length ? (
                <>
                  <p>
                    Choose up to {limit} Project agents. Save the team to reuse
                    it in this tab.
                  </p>
                  <div>
                    {members.map((member) => {
                      const checked = ids.includes(member.id);
                      return (
                        <div className="task-team__member" key={member.id}>
                          <RoomAgentProfile
                            scope={scope}
                            agentId={member.id}
                            projectSlug={projectSlug}
                            name={member.name}
                          />
                          <Checkbox
                            checked={checked}
                            disabled={!checked && ids.length >= limit}
                            onChange={(add) => {
                              setNotice('');
                              setIds(
                                add
                                  ? [...ids, member.id]
                                  : ids.filter((id) => id !== member.id),
                              );
                            }}
                          >
                            <strong>{member.name}</strong> · {member.id}
                            <span>
                              {[
                                member.engine,
                                member.ready === undefined
                                  ? 'Availability unknown'
                                  : member.ready
                                    ? 'Available'
                                    : 'Unavailable',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </Checkbox>
                        </div>
                      );
                    })}
                  </div>
                  {!!ids.length && (
                    <p role="status">
                      {ready.length} of {ids.length} selected agents available.
                    </p>
                  )}
                  <Field label="Expected deliverable" htmlFor={`${id}-output`}>
                    <input
                      className="control control--input"
                      id={`${id}-output`}
                      maxLength={300}
                      value={deliverable}
                      onChange={(e) => setDeliverable(e.target.value)}
                    />
                  </Field>
                  <Field label="Proposed sign-off" htmlFor={`${id}-reviewer`}>
                    <input
                      className="control control--input"
                      id={`${id}-reviewer`}
                      maxLength={120}
                      value={signOff}
                      onChange={(e) => setSignOff(e.target.value)}
                    />
                  </Field>
                </>
              ) : (
                <Empty
                  variant="compact"
                  label="There are no visible agents in this Project."
                />
              )}
            </>
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}
