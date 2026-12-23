import { useAppendProjectTaskRoomHumanMessageMutation } from '@kontourai/station-sdk/project-task-rooms';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Dialog } from '../components/Dialog';
import { RoomAgentProfile } from '../components/room/RoomAgentProfile';
import { useAgentStewardship } from '../components/room/useAgentStewardship';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { SavedAgentTeams } from './SavedAgentTeams';
import {
  readMembers,
  readTeam,
  selection,
  type TeamScope,
  teamLimit,
} from './task-team-members';
import './TaskTeamInvitation.css';

export default function TaskTeamInvitation({
  scope,
  projectSlug,
  taskId,
  taskCreatedAt,
  invitee,
  onClose,
  onPosted,
}: {
  scope: TeamScope;
  projectSlug: string;
  taskId: string;
  taskCreatedAt: string;
  /** The Agent a profile asked to invite. Chosen once its setup is read. */
  invitee?: string;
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
  const [picks, setPicks] = useState(saved ?? []);
  const steward = useAgentStewardship(scope, projectSlug);
  const [invited, setInvited] = useState(false);
  const [budget, setBudget] = useState('');
  const validBudget = !budget || /^\d+(?:\.\d{1,2})?$/.test(budget);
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
  const asked = members?.find((member) => member.id === invitee);
  if (asked && !invited) {
    setInvited(true);
    setPicks([{ id: asked.id, revision: asked.revision }]);
  }
  const selected = selection(members ?? [], picks);
  const missing = picks.filter(
    (pick) => !members?.some((member) => member.id === pick.id),
  );
  const replaced = picks.filter(
    (pick, i) => !selected[i] && !missing.includes(pick),
  );
  const ready = selected.filter((member) => member?.ready);
  // This tab keeps the team when the Station can't, or can't say.
  const tabTeams = steward.supported === false || steward.unread;
  const changed = JSON.stringify(picks) !== JSON.stringify(saved ?? []);
  const { guard, DiscardModal } = useUnsavedGuard(
    (tabTeams && changed) || !!deliverable || !!signOff || !!budget,
    () => !busy,
  );
  const canReview =
    !!members &&
    !roster.isFetching &&
    !!picks.length &&
    ready.length === picks.length &&
    validBudget &&
    !!deliverable.trim() &&
    !!signOff.trim();
  const current =
    review && members && review.members === JSON.stringify(selected);

  function save() {
    try {
      if (picks.length) sessionStorage.setItem(key, JSON.stringify(picks));
      else sessionStorage.removeItem(key);
      setSaved(picks);
      setNotice(
        picks.length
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
        ...(budget ? [`Proposed spending limit · USD ${budget}`] : []),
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
        JSON.stringify(selection(fresh.data, picks)) !== review.members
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
              {tabTeams && (
                <Button
                  disabled={
                    !changed ||
                    !!missing.length ||
                    !!replaced.length ||
                    !members ||
                    roster.isFetching
                  }
                  onClick={save}
                >
                  {picks.length || !saved?.length
                    ? 'Save team'
                    : 'Remove saved team'}
                </Button>
              )}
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
                  Station does not enforce this proposal. Agents receive no
                  messages or access.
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
                    setPicks(picks.filter((pick) => !missing.includes(pick)))
                  }
                >
                  Remove missing members ({missing.length})
                </Button>
              )}
              {replaced.length > 0 && (
                <Button
                  onClick={() =>
                    setPicks(picks.filter((pick) => !replaced.includes(pick)))
                  }
                >
                  Remove changed members ({replaced.length})
                </Button>
              )}
              {members.length ? (
                <>
                  {steward.supported && (
                    <SavedAgentTeams
                      client={steward.client}
                      projectSlug={projectSlug}
                      identity={steward.identity}
                      picks={picks}
                      valid={!missing.length && !replaced.length}
                      onChoose={(next) => {
                        setNotice('');
                        setPicks(next.map((member) => ({ ...member })));
                      }}
                    />
                  )}
                  <p>
                    Choose up to {teamLimit} Project agents.
                    {tabTeams && ' Save the team to reuse it in this tab.'}
                  </p>
                  <div>
                    {members.map((member) => {
                      const pick = picks.find(
                        (entry) => entry.id === member.id,
                      );
                      const checked = pick?.revision === member.revision;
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
                            disabled={!pick && picks.length >= teamLimit}
                            onChange={(add) => {
                              setNotice('');
                              const next = {
                                id: member.id,
                                revision: member.revision,
                              };
                              if (!add)
                                setPicks(
                                  picks.filter((entry) => entry !== pick),
                                );
                              else if (pick)
                                setPicks(
                                  picks.map((entry) =>
                                    entry === pick ? next : entry,
                                  ),
                                );
                              else setPicks([...picks, next]);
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
                            {pick && !checked && (
                              <span>
                                Setup changed. Select again to include this
                                agent.
                              </span>
                            )}
                          </Checkbox>
                        </div>
                      );
                    })}
                  </div>
                  {!!picks.length && (
                    <p role="status">
                      {ready.length} of {picks.length} selected agents
                      available.
                    </p>
                  )}
                  {members.some((member) => !member.ready) && (
                    <Button
                      pending={roster.isFetching}
                      onClick={() => void roster.refetch()}
                    >
                      Refresh availability
                    </Button>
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
                  <Field
                    label="Proposed spending limit (USD, optional)"
                    htmlFor={`${id}-budget`}
                  >
                    <input
                      className="control control--input"
                      id={`${id}-budget`}
                      maxLength={12}
                      inputMode="decimal"
                      aria-invalid={!validBudget}
                      aria-describedby={
                        validBudget ? undefined : `${id}-budget-error`
                      }
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                    />
                    {!validBudget && (
                      <p id={`${id}-budget-error`} role="status">
                        Enter a nonnegative amount with up to two decimal
                        places.
                      </p>
                    )}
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
