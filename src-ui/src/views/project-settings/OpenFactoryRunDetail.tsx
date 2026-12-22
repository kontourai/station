import type {
  OpenFactoryRunResponseRequest,
  OpenFactoryRunView,
  OpenFactoryStageOutput,
} from '@kontourai/station-contracts/open-factory-run';
import { OPEN_FACTORY_RUN_REASON_MAX_CHARS } from '@kontourai/station-contracts/open-factory-run';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Field, Textarea } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DecisionChoices } from '../../components/DecisionChoices';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageCallout } from '../../components/PageCallout';
import { StatusChip } from '../../components/StatusChip';
import { StatusSummary } from '../../components/StatusSummary';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { Tag } from '../../components/Tag';
import { plural } from '../../utils/plural';
import { formatDateTime } from '../../utils/relativeTime';
import {
  ChangePaths,
  DefinitionFacts,
  Folded,
  hostLabel,
  PlanStages,
  runBadge,
  short,
} from './OpenFactoryRunParts';
import {
  cancelOpenFactoryRun,
  newOpenFactoryRequestKey,
  OpenFactoryRunRequestError,
  openFactoryRunKeys,
  readOpenFactoryRun,
  respondToOpenFactoryGate,
  resumeOpenFactoryRun,
  revokeOpenFactoryGrant,
  updateFactoryPolicy,
} from './openFactoryRunClient';

const message = (error: unknown) =>
  error instanceof OpenFactoryRunRequestError
    ? error.description
    : 'Station could not complete this request. Try again.';

const refusedAs = (error: unknown, ...codes: string[]) =>
  error instanceof OpenFactoryRunRequestError &&
  error.code !== null &&
  codes.includes(error.code);

/** The Task's status word, as Task lists show it. */
function taskStatusLabel(status: string): string {
  const words = status.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const ATTEMPT_STATUS = {
  running: { label: 'Running', tone: 'active' },
  completed: { label: 'Recorded', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'negative' },
} as const;

function StageOutput({ output }: { output: OpenFactoryStageOutput }) {
  const received = output.received;
  return (
    <dl className="open-factory-run__facts">
      <div>
        <dt>Commit</dt>
        <dd>
          <code title={received.definition.commit}>
            {short(received.definition.commit)}
          </code>
        </dd>
      </div>
      <div>
        <dt>Stage instructions</dt>
        <dd>
          <code title={received.prompt.sha256}>
            {short(received.prompt.sha256)}
          </code>
          {` · ${received.prompt.bytes} bytes · not carried out`}
        </dd>
      </div>
      <div>
        <dt>Earlier stages</dt>
        <dd>{plural(received.priorOutputs.length, 'record')}</dd>
      </div>
      <div>
        <dt>Answers received</dt>
        <dd>
          {received.humanResponses.length === 0
            ? 'None'
            : received.humanResponses
                .map((response) => `${response.gate}: ${response.answer}`)
                .join(', ')}
        </dd>
      </div>
      <div>
        <dt>Recorded</dt>
        <dd>
          {output.produced.kind === 'change-facts'
            ? `Git change facts · ${plural(output.produced.pathCount, 'path')}`
            : 'No change range to record'}
        </dd>
      </div>
    </dl>
  );
}

function StageRecords({ run }: { run: OpenFactoryRunView }) {
  const plan = new Map(run.plan.stages.map((stage) => [stage.name, stage]));
  return (
    <ol className="open-factory-run__stages" aria-label="Stage records">
      {run.stages.map((stage) => (
        <li key={stage.name} className="open-factory-run__card">
          <div className="open-factory-run__head">
            <span className="open-factory-run__name">
              {plan.get(stage.name)?.displayName ?? stage.name}
            </span>
            {stage.attempts.length === 0 && <Tag>Not reached</Tag>}
          </div>
          {stage.attempts.map((attempt) => (
            <div key={attempt.attempt} className="content-stack">
              <div className="open-factory-run__head">
                <StatusChip tone={ATTEMPT_STATUS[attempt.status].tone}>
                  {ATTEMPT_STATUS[attempt.status].label}
                </StatusChip>
                <Tag>{`Attempt ${attempt.attempt}`}</Tag>
                <Tag>
                  {`${attempt.worker} · ${hostLabel(attempt.output?.host.id ?? null)}`}
                </Tag>
                {attempt.output && (
                  <Tag>
                    {attempt.output.runsModel
                      ? 'Local model ran'
                      : 'Model execution disabled'}
                  </Tag>
                )}
              </div>
              {attempt.output && <StageOutput output={attempt.output} />}
              {attempt.output?.inference && (
                <div className="open-factory-run__group">
                  <strong>Model response</strong>
                  <p style={{ whiteSpace: 'pre-wrap' }}>
                    {attempt.output.inference.text}
                  </p>
                  <Folded label="Turn details">
                    <p>Session {attempt.output.inference.sessionId}</p>
                    <p>Turn {attempt.output.inference.turnId}</p>
                    <p>Input {attempt.output.inference.inputDigest}</p>
                  </Folded>
                </div>
              )}
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}

/** The open gate: the operator's answer, recorded as theirs. */
function GateAnswer({
  authority,
  run,
  disabledReason,
  onAnswered,
  onStale,
  onRefused,
}: {
  authority: ApiRequestScope;
  run: OpenFactoryRunView;
  disabledReason: string | null;
  onAnswered: (run: OpenFactoryRunView) => void;
  onStale: () => void;
  onRefused: (error: unknown) => void;
}) {
  const pending = run.pending;
  const id = useId();
  const [answer, setAnswer] = useState('');
  const [note, setNote] = useState('');
  // One request id per distinct answer; a retry after no answer resends it.
  const [sent, setSent] = useState<OpenFactoryRunResponseRequest | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const respond = useMutation({
    mutationFn: (request: OpenFactoryRunResponseRequest) =>
      respondToOpenFactoryGate(authority, run.id, request),
    onSuccess: (result) => {
      setSent(null);
      setProblem(null);
      onAnswered(result.run);
    },
    onError: (error) => {
      setProblem(message(error));
      onRefused(error);
      if (error instanceof OpenFactoryRunRequestError) {
        if (error.kind === 'unknown-outcome') return;
        setSent(null);
        if (
          refusedAs(
            error,
            'open_factory_stale',
            'open_factory_terminal',
            'open_factory_definition_changed',
          )
        )
          onStale();
      }
    },
  });
  if (!pending) return null;
  const needsNote = pending.notesRequired.includes(answer);
  const noteMissing = needsNote && note.trim().length === 0;
  const submit = () => {
    const note_ = note.trim() ? note : null;
    const same =
      sent &&
      sent.answer === answer &&
      (sent.note ?? null) === note_ &&
      sent.expectedRevision === run.revision;
    const request: OpenFactoryRunResponseRequest = same
      ? sent
      : {
          requestId: newOpenFactoryRequestKey(),
          expectedRevision: run.revision,
          stage: pending.stage,
          attempt: pending.attempt,
          gate: pending.gate,
          answer,
          note: note_,
        };
    setSent(request);
    respond.mutate(request);
  };
  const retrying =
    respond.error instanceof OpenFactoryRunRequestError &&
    respond.error.kind === 'unknown-outcome' &&
    sent !== null;
  return (
    <section
      className="open-factory-run__answer"
      aria-labelledby={`${id}-title`}
    >
      <h4 id={`${id}-title`} className="open-factory-run__group-title">
        {`Answer ${pending.gate}`}
        <Tag>{`${pending.stage} · attempt ${pending.attempt}`}</Tag>
      </h4>
      <p className="open-factory-run__verbatim">{pending.prompt}</p>
      {pending.outputs && (
        <p className="open-factory-run__muted">{`Expected: ${pending.outputs}`}</p>
      )}
      <fieldset
        className="open-factory-run__choices"
        disabled={disabledReason !== null || respond.isPending}
      >
        <legend className="open-factory-run__muted">Your answer</legend>
        <DecisionChoices
          name={`${id}-answer`}
          selected={(choice) => choice === answer}
          onChoose={setAnswer}
          options={pending.answers.map((choice) => ({
            value: choice,
            label: choice,
            description: pending.notesRequired.includes(choice)
              ? 'Needs a note'
              : undefined,
          }))}
        />
      </fieldset>
      <Field
        label={needsNote ? 'Note (required)' : 'Note'}
        htmlFor={`${id}-note`}
      >
        <Textarea
          id={`${id}-note`}
          rows={3}
          maxLength={4000}
          value={note}
          disabled={disabledReason !== null || respond.isPending}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      {disabledReason && (
        <p className="open-factory-run__muted">{disabledReason}</p>
      )}
      {problem && (
        <ErrorState
          variant="compact"
          title={retrying ? 'Answer not confirmed' : 'Answer not recorded'}
          description={problem}
          action={
            retrying ? (
              <Button
                pending={respond.isPending}
                onClick={() => sent && respond.mutate(sent)}
              >
                Retry
              </Button>
            ) : undefined
          }
        />
      )}
      <ActionRow
        overflowLabel="More answer actions"
        primary={
          <Button
            variant="primary"
            disabled={!answer || noteMissing || disabledReason !== null}
            pending={respond.isPending}
            pendingLabel="Recording…"
            onClick={submit}
          >
            Record answer
          </Button>
        }
      />
      <p className="open-factory-run__muted">
        Recorded as your answer in this run only. It doesn’t approve or merge
        anything.
      </p>
    </section>
  );
}

/**
 * One Factory run: status, the open gate, stage records, choices, Task, and
 * the operator's resume, cancel and revoke. `previewOn: false` keeps reads,
 * cancel and revoke; answering and resuming need the preview.
 */
export function OpenFactoryRunDetail({
  authority,
  projectId,
  runId,
  previewOn,
  onOpenTask,
}: {
  authority: ApiRequestScope;
  projectId: string;
  runId: string;
  previewOn: boolean;
  onOpenTask?: (taskId: string) => void;
}) {
  const client = useQueryClient();
  const key = openFactoryRunKeys.run(authority, runId);
  const read = useQuery({
    queryKey: key,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => readOpenFactoryRun(authority, runId, signal),
  });
  const [policyOpen, setPolicyOpen] = useState(false);
  const applyPolicy = useMutation({
    mutationFn: (run: OpenFactoryRunView) =>
      updateFactoryPolicy(
        authority,
        projectId,
        run.id,
        run.policyRunId ?? null,
      ),
    onSuccess: () => {
      setPolicyOpen(false);
      void read.refetch();
    },
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [previewTurnedOff, setPreviewTurnedOff] = useState(false);
  const [localRevocation, setRevokedAt] = useState<string | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const reasonId = useId();
  const store = (run: OpenFactoryRunView) => {
    client.setQueryData(key, run);
    void client.invalidateQueries({
      queryKey: openFactoryRunKeys.list(authority, projectId),
    });
  };
  const reread = (text: string) => {
    setNotice(text);
    void read.refetch();
  };
  const trackOff = (error: unknown) => {
    if (
      error instanceof OpenFactoryRunRequestError &&
      error.kind === 'preview-off'
    )
      setPreviewTurnedOff(true);
    if (refusedAs(error, 'open_factory_grant_unusable'))
      setRevokedAt((value) => value ?? 'unknown');
  };
  const resume = useMutation({
    mutationFn: (run: OpenFactoryRunView) =>
      resumeOpenFactoryRun(authority, run.id, {
        expectedRevision: run.revision,
      }),
    onSuccess: (run) => {
      setNotice(null);
      store(run);
    },
    onError: (error) => {
      trackOff(error);
      if (
        refusedAs(
          error,
          'open_factory_stale',
          'open_factory_definition_changed',
        )
      )
        void read.refetch();
    },
  });
  const cancel = useMutation({
    mutationFn: (run: OpenFactoryRunView) =>
      cancelOpenFactoryRun(authority, run.id, {
        expectedRevision: run.revision,
        reason: reason.trim(),
      }),
    onSuccess: (result) => {
      setCancelOpen(false);
      setReason('');
      setNotice(null);
      store(result.run);
    },
    onError: (error) => {
      if (refusedAs(error, 'open_factory_stale', 'open_factory_terminal'))
        void read.refetch();
    },
  });
  const revoke = useMutation({
    mutationFn: (run: OpenFactoryRunView) =>
      revokeOpenFactoryGrant(authority, run.grantId, projectId),
    onSuccess: (grant) => {
      setRevokeOpen(false);
      setRevokedAt(grant.revokedAt ?? 'unknown');
    },
  });

  if (read.isPending || (read.isFetching && !read.isFetchedAfterMount))
    return <SkeletonBlock count={3} label="Reading the run" />;
  if (read.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t read this run"
        description={message(read.error)}
        action={
          <Button
            disabled={read.isFetching}
            onClick={() => void read.refetch()}
          >
            Retry
          </Button>
        }
      />
    );
  const run = read.data;
  const revokedAt = run.grantRevokedAt ?? localRevocation;
  const active = run.status === 'active';
  const off = !previewOn || previewTurnedOff;
  const moveBlocked = off
    ? 'Factory runs are off. You can still cancel this run or revoke its access.'
    : revokedAt
      ? 'Access for this run was revoked. It can only be canceled.'
      : run.attention
        ? 'Resume the run before answering.'
        : null;
  const badge = runBadge(
    run.status,
    run.pending !== null,
    run.attention !== null,
  );
  const mapping = run.plan.workers.map(
    (worker) => `${worker.name} → ${hostLabel(worker.mappedHost)}`,
  );
  return (
    <div className="open-factory-run content-stack">
      <StatusSummary title={run.plan.factory.name} badge={badge} />
      <p className="open-factory-run__head">
        <Tag>
          {run.local
            ? `${run.local.agentId} · ${run.local.modelId}`
            : 'Rehearsal · no model ran'}
        </Tag>
        <span className="open-factory-run__muted">
          {`Launched ${formatDateTime(run.launchedAt)}`}
        </span>
      </p>
      {notice && (
        <PageCallout
          calloutId="open-factory-run-reread"
          ariaLabel="Run changed"
          tone="info"
          role="status"
        >
          {notice}
        </PageCallout>
      )}
      {run.local?.subject && (
        <section className="open-factory-run__group">
          <h4>Task review</h4>
          <p>
            {run.local.taskTitle} · {run.local.subject.taskId}
          </p>
          <p>
            Required answer at every gate: {run.local.subject.requiredAnswer}
          </p>
          {run.policyRunId === run.id ? (
            <Tag>Required for dispatch and resume</Tag>
          ) : (
            !off &&
            !revokedAt &&
            run.status === 'completed' &&
            run.responses.every(
              (r) => r.answer === run.local?.subject?.requiredAnswer,
            ) && (
              <Button onClick={() => setPolicyOpen(true)}>
                Require this review across the Project…
              </Button>
            )
          )}
          <ConfirmModal
            isOpen={policyOpen}
            title="Require review for Task dispatch and resume?"
            message="Each Task in this Project will need approval with this blueprint, agent and model. This replaces any current review requirement."
            details={
              <p>
                Turning the preview off blocks dispatch and resume while the
                requirement is active. Existing sessions and Git commands are
                unaffected.
              </p>
            }
            confirmLabel="Require review"
            pending={applyPolicy.isPending}
            error={applyPolicy.isError ? message(applyPolicy.error) : null}
            onConfirm={() => applyPolicy.mutate(run)}
            onCancel={() => setPolicyOpen(false)}
          />
        </section>
      )}
      {run.attention && !active && (
        <ErrorState
          variant="compact"
          title="Run stopped"
          description={run.attention.message}
        />
      )}
      {active && run.attention?.code === 'local-turn-claimed' && (
        <p role="status">{run.attention.message}</p>
      )}
      {run.attention &&
        active &&
        run.attention.code !== 'local-turn-claimed' && (
          <PageCallout
            calloutId="open-factory-run-attention"
            ariaLabel="Run paused"
            tone="warning"
            title="Paused: the reviewed setup changed"
            action={
              <Button
                disabled={off || revokedAt !== null}
                pending={resume.isPending}
                pendingLabel="Checking…"
                onClick={() => resume.mutate(run)}
              >
                Check and resume
              </Button>
            }
          >
            {run.attention.message}
          </PageCallout>
        )}
      {!run.attention && active && !run.pending && (
        <ActionRow
          overflowLabel="More run actions"
          primary={
            <Button
              disabled={off || revokedAt !== null}
              pending={resume.isPending}
              onClick={() => resume.mutate(run)}
            >
              Resume
            </Button>
          }
        />
      )}
      {resume.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t resume"
          description={message(resume.error)}
        />
      )}
      <dl className="open-factory-run__facts">
        <div>
          <dt>Task</dt>
          <dd className="open-factory-run__head">
            <span>{taskStatusLabel(run.taskStatus.status)}</span>
            {run.taskStatus.state === 'failed' && (
              <span className="open-factory-run__warning">Not updated</span>
            )}
            {onOpenTask && (
              <Button
                size="sm"
                variant="ghost"
                tone="link"
                onClick={() => onOpenTask(run.task.id)}
              >
                Open Task
              </Button>
            )}
          </dd>
        </div>
        <div>
          <dt>Mapped</dt>
          <dd>{mapping.join(', ')}</dd>
        </div>
        <div>
          <dt>Access</dt>
          <dd>
            {revokedAt
              ? `Revoked${revokedAt === 'unknown' ? '' : ` ${formatDateTime(revokedAt)}`}`
              : 'Granted'}
          </dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{formatDateTime(run.updatedAt)}</dd>
        </div>
      </dl>
      {run.pending && active && (
        <GateAnswer
          key={`${run.pending.stage}:${run.pending.attempt}:${run.pending.gate}`}
          authority={authority}
          run={run}
          disabledReason={moveBlocked}
          onAnswered={(next) => {
            setNotice(null);
            store(next);
          }}
          onRefused={trackOff}
          onStale={() =>
            reread(
              'The run changed before your answer arrived. This is its current state.',
            )
          }
        />
      )}
      {run.cancellation && (
        <p className="open-factory-run__muted">
          {`Canceled ${formatDateTime(run.cancellation.at)}: ${run.cancellation.reason}`}
        </p>
      )}
      {run.responses.length > 0 && (
        <section className="open-factory-run__group" aria-label="Answers">
          <h4 className="open-factory-run__group-title">Answers</h4>
          <ul className="open-factory-run__plain">
            {run.responses.map((response) => (
              <li key={response.requestId}>
                <strong>{response.answer}</strong>
                {` on ${response.gate} · ${formatDateTime(response.at)} · ${response.responder}`}
                {response.note && (
                  <span className="open-factory-run__verbatim">
                    {response.note}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="open-factory-run__group" aria-label="Stages">
        <h4 className="open-factory-run__group-title">Stages</h4>
        <StageRecords run={run} />
      </section>
      <section className="open-factory-run__group" aria-label="Reviewed setup">
        <h4 className="open-factory-run__group-title">Reviewed setup</h4>
        <DefinitionFacts definition={run.definition} change={run.change} />
        {run.change && <ChangePaths change={run.change} />}
        <Folded label="Stages, prompts and gate answers">
          <PlanStages plan={run.plan} />
        </Folded>
        <Folded label="Details">
          <dl className="open-factory-run__facts">
            <div>
              <dt>Run</dt>
              <dd>
                <code>{run.id}</code>
              </dd>
            </div>
            <div>
              <dt>Review digest</dt>
              <dd>
                <code title={run.provenance.reviewDigest}>
                  {short(run.provenance.reviewDigest, 16)}
                </code>
              </dd>
            </div>
            <div>
              <dt>Plan digest</dt>
              <dd>
                <code title={run.provenance.planDigest}>
                  {short(run.provenance.planDigest, 16)}
                </code>
              </dd>
            </div>
            <div>
              <dt>Host</dt>
              <dd>
                {`${run.provenance.host.name} ${run.provenance.host.version} · ${run.provenance.stageHost.id} ${run.provenance.stageHost.version}`}
              </dd>
            </div>
            <div>
              <dt>Launched by</dt>
              <dd>{run.launchedBy}</dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>{run.revision}</dd>
            </div>
          </dl>
          <ol className="open-factory-run__plain" aria-label="History">
            {run.history.map((entry, index) => (
              <li
                // History is append-only; its order is its identity.
                key={index}
              >
                <code className="open-factory-run__verbatim">
                  {JSON.stringify(entry)}
                </code>
              </li>
            ))}
          </ol>
        </Folded>
      </section>
      {active && (
        <section className="open-factory-run__group" aria-label="Stop this run">
          {cancelOpen ? (
            <div className="content-stack">
              <Field
                label="Why cancel?"
                htmlFor={reasonId}
                hint="Saved with the run."
              >
                <Textarea
                  id={reasonId}
                  rows={2}
                  maxLength={OPEN_FACTORY_RUN_REASON_MAX_CHARS}
                  value={reason}
                  disabled={cancel.isPending}
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
              {cancel.isError && (
                <ErrorState
                  variant="compact"
                  title="Couldn’t cancel"
                  description={message(cancel.error)}
                />
              )}
              <ActionRow
                overflowLabel="More cancel actions"
                secondary={
                  <Button
                    variant="ghost"
                    disabled={cancel.isPending}
                    onClick={() => setCancelOpen(false)}
                  >
                    Keep running
                  </Button>
                }
                primary={
                  <Button
                    variant="danger"
                    disabled={!reason.trim()}
                    pending={cancel.isPending}
                    pendingLabel="Canceling…"
                    onClick={() => cancel.mutate(run)}
                  >
                    Cancel run
                  </Button>
                }
              />
            </div>
          ) : (
            <ActionRow
              overflowLabel="More run actions"
              secondary={
                <Button variant="danger" onClick={() => setCancelOpen(true)}>
                  Cancel run…
                </Button>
              }
              overflow={
                revokedAt
                  ? []
                  : [
                      {
                        key: 'revoke',
                        label: 'Revoke access…',
                        tone: 'danger',
                        haspopup: 'dialog',
                        onSelect: () => setRevokeOpen(true),
                      },
                    ]
              }
            />
          )}
        </section>
      )}
      <ConfirmModal
        isOpen={revokeOpen}
        title="Revoke access for this run?"
        message="Its gates can no longer be answered and it can’t resume. You can still cancel it."
        confirmLabel="Revoke access"
        variant="danger"
        pending={revoke.isPending}
        error={revoke.isError ? message(revoke.error) : null}
        onConfirm={() => revoke.mutate(run)}
        onCancel={() => setRevokeOpen(false)}
      />
    </div>
  );
}
