import {
  OPEN_FACTORY_LOCAL_ENGINE,
  OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE,
  type OpenFactoryGateBinding,
  type OpenFactoryPlanView,
  type OpenFactoryRunGrantView,
  type OpenFactoryRunPreview,
  type OpenFactoryRunPreviewRequest,
} from '@kontourai/station-contracts/open-factory-run';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Field, Input, Select } from '@kontourai/ui/react';
import { useMutation } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { PageCallout } from '../../components/PageCallout';
import { StatusChip } from '../../components/StatusChip';
import { StatusSummary } from '../../components/StatusSummary';
import { ErrorState } from '../../components/state';
import { Tag } from '../../components/Tag';
import { plural } from '../../utils/plural';
import { formatDateTime } from '../../utils/relativeTime';
import {
  ChangePaths,
  DefinitionFacts,
  DiagnosticList,
  Folded,
  PlanStages,
  READ_ONLY_HOST_LABEL,
  StageHostSummary,
} from './OpenFactoryRunParts';
import {
  grantOpenFactoryRun,
  launchOpenFactoryRun,
  newOpenFactoryRequestKey,
  OpenFactoryRunRequestError,
  previewOpenFactoryRun,
  revokeOpenFactoryGrant,
} from './openFactoryRunClient';

/** Diagnostics the operator's own choices below resolve. */
const CHOICE_CODES = new Set([
  'mapping.unmapped-worker',
  'gate.open-vocabulary',
]);
const MAX_ANSWERS = 16;
const MAX_ANSWER_CHARS = 64;
const SUGGESTED = {
  answers: ['approve', 'revise', 'cancel'],
  notes: ['revise'],
};

type GateDraft = { answers: string; notes: string[] };

const message = (error: unknown) =>
  error instanceof OpenFactoryRunRequestError
    ? error.description
    : 'Station could not complete this request. Try again.';

function parseAnswers(text: string): {
  answers: string[];
  problem: string | null;
} {
  const answers = text
    .split(',')
    .map((answer) => answer.trim())
    .filter(Boolean);
  if (answers.length === 0)
    return { answers, problem: 'List at least one answer.' };
  if (answers.length > MAX_ANSWERS)
    return { answers, problem: `Use at most ${MAX_ANSWERS} answers.` };
  if (answers.some((answer) => answer.length > MAX_ANSWER_CHARS))
    return {
      answers,
      problem: `Keep each answer to ${MAX_ANSWER_CHARS} characters.`,
    };
  if (new Set(answers).size !== answers.length)
    return { answers, problem: 'Each answer must be different.' };
  return { answers, problem: null };
}

function gatesOf(plan: OpenFactoryPlanView) {
  return plan.stages.flatMap((stage) =>
    stage.pauses.map((pause) => ({
      stage: stage.name,
      stageLabel: stage.displayName ?? stage.name,
      pause,
    })),
  );
}

/**
 * Project settings → Factory runs → New run. Four explicit steps:
 * check the Blueprint, choose how it runs, review, then grant and launch.
 * Nothing is prefilled: the foreman's host and every gate's answers are the
 * operator's choices, and any edit after a review needs a new review.
 */
export function OpenFactoryRehearsalSetup({
  authority,
  projectId,
  onLaunched,
  onClose,
}: {
  authority: ApiRequestScope;
  projectId: string;
  onLaunched: (runId: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [agentId, setAgentId] = useState('');
  const [modelId, setModelId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [requiredAnswer, setRequiredAnswer] = useState('');
  const [revision, setRevision] = useState('HEAD');
  const [compare, setCompare] = useState(false);
  const [changeBase, setChangeBase] = useState('');
  const [changeHead, setChangeHead] = useState('HEAD');
  const [workers, setWorkers] = useState<Record<string, string>>({});
  const [gates, setGates] = useState<Record<string, Record<string, GateDraft>>>(
    {},
  );
  const [checked, setChecked] = useState<{
    key: string;
    preview: OpenFactoryRunPreview;
  } | null>(null);
  const [review, setReview] = useState<{
    key: string;
    request: OpenFactoryRunPreviewRequest;
    preview: OpenFactoryRunPreview;
  } | null>(null);
  const [grant, setGrant] = useState<{
    view: OpenFactoryRunGrantView;
    launchKey: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const source = {
    revision: revision.trim() || 'HEAD',
    change: compare
      ? { base: changeBase.trim(), head: changeHead.trim() || 'HEAD' }
      : null,
  };
  const sourceKey = JSON.stringify(source);
  const plan = checked?.key === sourceKey ? checked.preview.plan : null;
  const blockers =
    checked?.preview.diagnostics.filter(
      (entry) => !CHOICE_CODES.has(entry.code),
    ) ?? [];

  const gateList = plan ? gatesOf(plan) : [];
  const gateProblems = gateList.map(({ stage, pause }) => {
    const draft = gates[stage]?.[pause.gate];
    return draft
      ? parseAnswers(draft.answers).problem
      : 'List at least one answer.';
  });
  const local = plan && workers[plan.rootWorker] === OPEN_FACTORY_LOCAL_ENGINE;
  const choicesComplete =
    (!local ||
      (!!agentId.trim() &&
        !!modelId.trim() &&
        (!taskId.trim() || !!requiredAnswer.trim()))) &&
    !!plan?.workers.every((worker) => workers[worker.name]) &&
    gateProblems.every((problem) => problem === null);

  const request: OpenFactoryRunPreviewRequest | null = plan
    ? {
        projectId,
        revision: source.revision,
        change: source.change,
        ...(local
          ? {
              local: {
                agentId: agentId.trim(),
                modelId: modelId.trim(),
                ...(taskId.trim()
                  ? {
                      subject: {
                        taskId: taskId.trim(),
                        requiredAnswer: requiredAnswer.trim(),
                      },
                    }
                  : {}),
              },
            }
          : {}),
        mapping: {
          workers: Object.fromEntries(
            plan.workers.map((worker) => [
              worker.name,
              workers[worker.name] ?? '',
            ]),
          ),
        },
        gates: Object.fromEntries(
          plan.stages
            .filter((stage) => stage.pauses.length > 0)
            .map((stage) => [
              stage.name,
              Object.fromEntries(
                stage.pauses.map((pause) => {
                  const draft = gates[stage.name]?.[pause.gate];
                  const { answers } = parseAnswers(draft?.answers ?? '');
                  const notes = (draft?.notes ?? []).filter((answer) =>
                    answers.includes(answer),
                  );
                  const binding: OpenFactoryGateBinding = {
                    answers,
                    ...(notes.length ? { notesRequired: notes } : {}),
                  };
                  return [pause.gate, binding];
                }),
              ),
            ]),
        ),
      }
    : null;
  const requestKey = request ? JSON.stringify(request) : null;
  const reviewed = review && review.key === requestKey ? review.preview : null;
  const reviewedRequest =
    review && review.key === requestKey ? review.request : null;

  const check = useMutation({
    mutationFn: () =>
      previewOpenFactoryRun(authority, {
        projectId,
        revision: source.revision,
        change: source.change,
        mapping: { workers: {} },
        gates: {},
      }),
    onSuccess: (preview) => {
      setNotice(null);
      setChecked({ key: sourceKey, preview });
      setReview(null);
    },
  });
  const preview = useMutation({
    mutationFn: (body: OpenFactoryRunPreviewRequest) =>
      previewOpenFactoryRun(authority, body),
    onSuccess: (result, body) => {
      setNotice(null);
      setReview({ key: JSON.stringify(body), request: body, preview: result });
    },
  });
  const grantMutation = useMutation({
    mutationFn: (
      body: OpenFactoryRunPreviewRequest & { reviewDigest: string },
    ) => grantOpenFactoryRun(authority, body),
    onSuccess: (view) => {
      setNotice(null);
      setGrant({ view, launchKey: newOpenFactoryRequestKey() });
    },
    onError: (error) => {
      if (
        error instanceof OpenFactoryRunRequestError &&
        (error.code === 'open_factory_review_stale' ||
          error.code === 'open_factory_blocked')
      ) {
        setReview(null);
        setNotice(error.description);
      }
    },
  });
  const launch = useMutation({
    mutationFn: (current: {
      view: OpenFactoryRunGrantView;
      launchKey: string;
    }) =>
      launchOpenFactoryRun(authority, {
        grantId: current.view.id,
        reviewDigest: current.view.reviewDigest,
        idempotencyKey: current.launchKey,
      }),
    onSuccess: (result) => onLaunched(result.run.id),
    onError: (error) => {
      if (
        error instanceof OpenFactoryRunRequestError &&
        (error.code === 'open_factory_grant_unusable' ||
          error.code === 'open_factory_definition_changed' ||
          error.code === 'open_factory_grant_not_found')
      ) {
        setGrant(null);
        setReview(null);
        setNotice(error.description);
      }
    },
  });
  const revoke = useMutation({
    mutationFn: (grantId: string) =>
      revokeOpenFactoryGrant(authority, grantId, projectId),
    onSuccess: () => {
      setGrant(null);
      setNotice('Access revoked. Nothing was launched.');
    },
  });

  const locked = grant !== null;
  // One filled action at a time: the next step's.
  const next = grant
    ? 'launch'
    : reviewed?.status === 'ready'
      ? 'grant'
      : plan && blockers.length === 0
        ? 'review'
        : 'check';
  const variantFor = (step: typeof next) =>
    step === next ? ('primary' as const) : ('secondary' as const);
  const setGate = (stage: string, gate: string, next: GateDraft) =>
    setGates((current) => ({
      ...current,
      [stage]: { ...current[stage], [gate]: next },
    }));
  const unknownLaunch =
    launch.error instanceof OpenFactoryRunRequestError &&
    launch.error.kind === 'unknown-outcome';

  return (
    <div className="open-factory-run content-stack">
      {notice && (
        <PageCallout
          calloutId="open-factory-setup-notice"
          ariaLabel="Setup changed"
          tone="info"
          role="status"
        >
          {notice}
        </PageCallout>
      )}
      <ol className="open-factory-run__steps">
        <li className="open-factory-run__step" aria-labelledby={`${id}-s1`}>
          <h4 id={`${id}-s1`} className="open-factory-run__group-title">
            Check the blueprint
          </h4>
          <div className="open-factory-run__fields">
            <Field
              label="Commit"
              htmlFor={`${id}-rev`}
              hint="HEAD, a branch name or a full commit id."
            >
              <Input
                id={`${id}-rev`}
                value={revision}
                maxLength={200}
                disabled={locked}
                onChange={(event) => setRevision(event.target.value)}
              />
            </Field>
            <Checkbox checked={compare} disabled={locked} onChange={setCompare}>
              Record a change between two commits
            </Checkbox>
            {compare && (
              <>
                <Field label="Base" htmlFor={`${id}-base`}>
                  <Input
                    id={`${id}-base`}
                    value={changeBase}
                    maxLength={200}
                    placeholder="main"
                    disabled={locked}
                    onChange={(event) => setChangeBase(event.target.value)}
                  />
                </Field>
                <Field label="Head" htmlFor={`${id}-head`}>
                  <Input
                    id={`${id}-head`}
                    value={changeHead}
                    maxLength={200}
                    disabled={locked}
                    onChange={(event) => setChangeHead(event.target.value)}
                  />
                </Field>
              </>
            )}
          </div>
          <ActionRow
            overflowLabel="More check actions"
            primaryFirst
            primary={
              <Button
                variant={variantFor('check')}
                disabled={locked || (compare && !changeBase.trim())}
                pending={check.isPending}
                pendingLabel="Checking…"
                onClick={() => check.mutate()}
              >
                {checked ? 'Check again' : 'Check blueprint'}
              </Button>
            }
            secondary={
              <Button variant="ghost" onClick={onClose}>
                Close
              </Button>
            }
          />
          {check.isError && (
            <ErrorState
              variant="compact"
              title="Couldn’t check the blueprint"
              description={message(check.error)}
              action={
                <Button
                  disabled={check.isPending}
                  onClick={() => check.mutate()}
                >
                  Retry
                </Button>
              }
            />
          )}
          {checked && checked.key !== sourceKey && (
            <p className="open-factory-run__muted">
              The commit changed. Check again.
            </p>
          )}
          {checked && checked.key === sourceKey && (
            <div className="content-stack">
              <StatusSummary
                title={checked.preview.plan?.factory.name ?? 'factory.yaml'}
                badge={
                  checked.preview.plan && blockers.length === 0
                    ? { label: 'Can rehearse', tone: 'positive' }
                    : { label: 'Can’t rehearse here', tone: 'negative' }
                }
              />
              <DefinitionFacts
                definition={checked.preview.definition}
                change={checked.preview.change}
              />
              <DiagnosticList
                diagnostics={blockers}
                title="Not supported on this Station"
              />
            </div>
          )}
        </li>

        {plan && blockers.length === 0 && (
          <li className="open-factory-run__step" aria-labelledby={`${id}-s2`}>
            <h4 id={`${id}-s2`} className="open-factory-run__group-title">
              Choose how it runs
            </h4>
            {plan.workers.map((worker) => (
              <Field
                key={worker.name}
                label={`Run ${worker.name} on`}
                htmlFor={`${id}-w-${worker.name}`}
                hint={
                  worker.name === plan.rootWorker
                    ? 'The foreman staffs every stage.'
                    : undefined
                }
              >
                <Select
                  id={`${id}-w-${worker.name}`}
                  placeholder="Choose a host"
                  value={workers[worker.name] ?? ''}
                  disabled={locked}
                  onChange={(event) =>
                    setWorkers((current) => ({
                      ...current,
                      [worker.name]: event.target.value,
                    }))
                  }
                >
                  <option value={OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE}>
                    {`${READ_ONLY_HOST_LABEL} (no model)`}
                  </option>
                  <option value={OPEN_FACTORY_LOCAL_ENGINE}>
                    Project agent on local Ollama
                  </option>
                </Select>
              </Field>
            ))}
            {local && (
              <fieldset className="open-factory-run__gate" disabled={locked}>
                <legend>Local model</legend>
                <p>
                  Review checks local Ollama. The agent has no tools or file
                  access.
                </p>
                <p>
                  Launch sends Ollama the agent instructions, worker and stage
                  text, previous results, your answers and selected change
                  facts.
                </p>
                <Field
                  label="Project agent ID"
                  htmlFor={`${id}-agent`}
                  hint="Use an agent connected to local Ollama."
                >
                  <Input
                    id={`${id}-agent`}
                    value={agentId}
                    onChange={(e) => setAgentId(e.target.value)}
                  />
                </Field>
                <Field
                  label="Installed model tag"
                  htmlFor={`${id}-model`}
                  hint="Include the tag shown by Ollama."
                >
                  <Input
                    id={`${id}-model`}
                    value={modelId}
                    onChange={(e) => setModelId(e.target.value)}
                  />
                </Field>
                {gateList.length > 0 && (
                  <Field
                    label="Task ID to review (optional)"
                    htmlFor={`${id}-task`}
                    hint="Sends this Task’s title and description. After approval you can require reviews for Task dispatch and resume across this Project."
                  >
                    <Input
                      id={`${id}-task`}
                      value={taskId}
                      onChange={(e) => setTaskId(e.target.value)}
                    />
                  </Field>
                )}
                {taskId.trim() && (
                  <Field
                    label="Required answer at every gate"
                    htmlFor={`${id}-accept`}
                    hint="Use an exact answer from each list below."
                  >
                    <Input
                      id={`${id}-accept`}
                      value={requiredAnswer}
                      onChange={(e) => setRequiredAnswer(e.target.value)}
                    />
                  </Field>
                )}
              </fieldset>
            )}
            {gateList.length === 0 && (
              <p className="open-factory-run__muted">
                This blueprint has no human gates.
              </p>
            )}
            {gateList.map(({ stage, stageLabel, pause }, index) => {
              const draft = gates[stage]?.[pause.gate] ?? {
                answers: '',
                notes: [],
              };
              const { answers } = parseAnswers(draft.answers);
              const fieldId = `${id}-g-${stage}-${pause.gate}`;
              return (
                <fieldset
                  key={`${stage}/${pause.gate}`}
                  className="open-factory-run__gate"
                  disabled={locked}
                >
                  <legend>
                    <strong>{pause.gate}</strong>
                    {` · ${stageLabel}`}
                  </legend>
                  <p className="open-factory-run__muted">{pause.prompt}</p>
                  {pause.outputs && (
                    <p className="open-factory-run__muted">{`Declared outputs: ${pause.outputs}`}</p>
                  )}
                  <Field
                    label="Answers you can give"
                    htmlFor={fieldId}
                    hint="Separate with commas. Only these answers will be accepted."
                    error={
                      draft.answers.trim()
                        ? (gateProblems[index] ?? undefined)
                        : undefined
                    }
                  >
                    <Input
                      id={fieldId}
                      value={draft.answers}
                      maxLength={MAX_ANSWERS * (MAX_ANSWER_CHARS + 2)}
                      onChange={(event) =>
                        setGate(stage, pause.gate, {
                          ...draft,
                          answers: event.target.value,
                        })
                      }
                    />
                  </Field>
                  {!draft.answers.trim() && (
                    <Button
                      size="sm"
                      variant="ghost"
                      tone="link"
                      onClick={() =>
                        setGate(stage, pause.gate, {
                          answers: SUGGESTED.answers.join(', '),
                          notes: [...SUGGESTED.notes],
                        })
                      }
                    >
                      Use approve, revise, cancel
                    </Button>
                  )}
                  {answers.length > 0 && (
                    <fieldset className="open-factory-run__choices">
                      <legend className="open-factory-run__muted">
                        Needs a note
                      </legend>
                      {answers.map((answer) => (
                        <Checkbox
                          key={answer}
                          checked={draft.notes.includes(answer)}
                          disabled={locked}
                          onChange={(on) =>
                            setGate(stage, pause.gate, {
                              ...draft,
                              notes: on
                                ? [...draft.notes, answer]
                                : draft.notes.filter(
                                    (entry) => entry !== answer,
                                  ),
                            })
                          }
                        >
                          {answer}
                        </Checkbox>
                      ))}
                    </fieldset>
                  )}
                </fieldset>
              );
            })}
            <ActionRow
              overflowLabel="More review actions"
              primary={
                <Button
                  variant={variantFor('review')}
                  disabled={!choicesComplete || locked || !request}
                  pending={preview.isPending}
                  pendingLabel="Reviewing…"
                  onClick={() => request && preview.mutate(request)}
                >
                  {review ? 'Review again' : 'Review'}
                </Button>
              }
            />
            {review && !reviewed && !locked && (
              <p className="open-factory-run__muted">
                Your choices changed. Review again.
              </p>
            )}
            {preview.isError && (
              <ErrorState
                variant="compact"
                title="Couldn’t review"
                description={message(preview.error)}
              />
            )}
          </li>
        )}

        {reviewed && reviewedRequest && (
          <li className="open-factory-run__step" aria-labelledby={`${id}-s3`}>
            <h4 id={`${id}-s3`} className="open-factory-run__group-title">
              Review
            </h4>
            <StatusSummary
              title={reviewed.plan?.factory.name ?? 'factory.yaml'}
              badge={
                reviewed.status === 'ready'
                  ? { label: 'Ready to grant', tone: 'caution' }
                  : { label: 'Blocked', tone: 'negative' }
              }
            />
            <DefinitionFacts
              definition={reviewed.definition}
              change={reviewed.change}
            />
            {reviewed.change && <ChangePaths change={reviewed.change} />}
            {reviewed.host.stageHosts.map((host) => (
              <StageHostSummary key={host.id} host={host} />
            ))}
            <DiagnosticList diagnostics={reviewed.diagnostics} />
            {reviewed.plan && <PlanStages plan={reviewed.plan} />}
            {reviewed.automationDrafts.length > 0 && (
              <section
                className="open-factory-run__group"
                aria-label="Declared automations"
              >
                <h4 className="open-factory-run__group-title">
                  Declared automations
                </h4>
                <ul className="open-factory-run__plain">
                  {reviewed.automationDrafts.map((draft) => (
                    <li key={draft.name}>
                      <code>{draft.name}</code>{' '}
                      <Tag>Listed only · not created</Tag>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <Folded label={`Files read (${reviewed.definition.files.length})`}>
              <ul className="open-factory-run__plain">
                {reviewed.definition.files.map((file) => (
                  <li key={file.path}>
                    <code>{file.path}</code>
                    <span className="open-factory-run__muted">{` · ${file.bytes} bytes`}</span>
                  </li>
                ))}
              </ul>
            </Folded>
            <Folded label="Host declaration as sent to the planner">
              <code className="open-factory-run__verbatim">
                {JSON.stringify(reviewed.host.capabilities, null, 2)}
              </code>
            </Folded>
            {reviewed.status === 'ready' && (
              <section
                className="open-factory-run__group"
                aria-labelledby={`${id}-grants`}
              >
                <h4
                  id={`${id}-grants`}
                  className="open-factory-run__group-title"
                >
                  {`Granting allows ${plural(reviewed.requiredGrants.length, 'thing')}`}
                </h4>
                <ul className="open-factory-run__plain">
                  {reviewed.requiredGrants.map((entry) => (
                    <li key={`${entry.kind}:${entry.subject}`}>{entry.text}</li>
                  ))}
                </ul>
                <p className="open-factory-run__muted">
                  Access lasts 30 minutes, launches once and can be revoked.
                </p>
                {!grant && (
                  <ActionRow
                    overflowLabel="More grant actions"
                    primary={
                      <Button
                        variant={variantFor('grant')}
                        pending={grantMutation.isPending}
                        pendingLabel="Granting…"
                        onClick={() =>
                          reviewed.reviewDigest &&
                          grantMutation.mutate({
                            ...reviewedRequest,
                            reviewDigest: reviewed.reviewDigest,
                          })
                        }
                      >
                        Grant access
                      </Button>
                    }
                  />
                )}
                {grantMutation.isError && (
                  <ErrorState
                    variant="compact"
                    title="Access not granted"
                    description={message(grantMutation.error)}
                  />
                )}
              </section>
            )}
          </li>
        )}

        {grant && (
          <li className="open-factory-run__step" aria-labelledby={`${id}-s4`}>
            <h4 id={`${id}-s4`} className="open-factory-run__group-title">
              Launch
            </h4>
            <p className="open-factory-run__head">
              <StatusChip tone="caution">Access granted</StatusChip>
              <span className="open-factory-run__muted">
                {`Until ${formatDateTime(grant.view.expiresAt)}`}
              </span>
            </p>
            <p className="open-factory-run__muted">
              Launching creates one Task in this Project and walks the stages to
              the first gate.
            </p>
            {launch.isError && (
              <ErrorState
                variant="compact"
                title={
                  unknownLaunch ? 'Launch not confirmed' : 'Couldn’t launch'
                }
                description={
                  unknownLaunch
                    ? 'Retry to finish. A retry can’t launch twice.'
                    : message(launch.error)
                }
              />
            )}
            {revoke.isError && (
              <ErrorState
                variant="compact"
                title="Couldn’t revoke access"
                description={message(revoke.error)}
              />
            )}
            <ActionRow
              overflowLabel="More launch actions"
              primary={
                <Button
                  variant={variantFor('launch')}
                  pending={launch.isPending}
                  pendingLabel="Launching…"
                  disabled={revoke.isPending}
                  onClick={() => launch.mutate(grant)}
                >
                  {unknownLaunch
                    ? 'Retry launch'
                    : local
                      ? 'Run on local model'
                      : 'Launch rehearsal'}
                </Button>
              }
              secondary={
                <Button
                  variant="danger"
                  disabled={launch.isPending}
                  pending={revoke.isPending}
                  onClick={() => revoke.mutate(grant.view.id)}
                >
                  Revoke access
                </Button>
              }
            />
          </li>
        )}
      </ol>
    </div>
  );
}
