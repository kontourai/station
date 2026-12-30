import { parseGateEvaluationRef } from '@kontourai/flow/gate-evaluation-contract';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { isRetiredFlowDefinition } from '@kontourai/station-contracts';
import {
  type ApiRequestScope,
  type FlowConsoleEvidenceVM,
  type FlowConsoleGateVM,
  type FlowDefinitionSummaryVM,
  type FlowRunConsoleVM,
  type FlowRunSummaryVM,
  isApiRequestScope,
  useFlowDefinitionsQuery,
  useFlowRunConsoleQuery,
  useFlowRunsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import {
  useAttachTaskFlowGateEvaluationMutation,
  useProjectFlowGateEvaluationQuery,
} from '@kontourai/station-sdk/flow-gate-evaluations';
import { Metric } from '@kontourai/ui/react';
import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { copyToClipboard } from '../../lib/clipboard';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  TaskPicker,
  type TaskPickerAdapter,
  type TaskPickerTask,
} from '../chat/TaskPicker';
import { DisclosureToggle } from '../DisclosureToggle';
import { flowRunStatusTone } from '../kontour/station-tones';
import { Empty, ErrorState, Skeleton, SkeletonList } from '../state';
import {
  AcceptException,
  missingFromGate,
  useExceptionEntries,
} from './AcceptException';
import { FlowGateDiagnostics } from './FlowGateDiagnostics';
import {
  exceptionOutcome,
  exceptionOutcomeWords,
  flowNames,
  gateStandingWords,
  runListName,
  runStatusWords,
  runSubject,
  runTime,
} from './flow-run-words';
import './flow-events.css';
import './FlowRunConsole.css';
import { StatusChip } from '../StatusChip';

// ─── FlowRunConsole ───────────────────────────────────────────────────────────
// Project-wide gated-run visibility (roadmap): every Flow run in the
// project workspace, with per-run gate outcomes, open expectations,
// exceptions, evidence manifest, route-back state, and report paths. Data is
// Flow's own console projection (`projectFlowRunFromFiles`) served by the
// flow-runs routes — Station renders it without interpreting semantics.
//
// Registered as the builtin layout component `flow-run-console`, so any
// project layout can include it as a tab:
//   { "component": { "kind": "builtin-component", "name": "flow-run-console" } }
//
// Styled on the Console Kit contract: `.panel` section chrome,
// `Badge` + tone classes for run statuses, `Metric` for the evidence-manifest
// status counts, `Empty` for empty states, `--k-*` tokens throughout. Gate
// cards keep the shared `.flow-gate-card--*` verdict mapping from
// flow-events.css (the same classes the chat verdict cards use).

const GATE_CARD_STATUSES = new Set(['pass', 'route-back', 'block', 'wait']);

function gateCardClass(status: string): string {
  return GATE_CARD_STATUSES.has(status)
    ? `flow-gate-card flow-gate-card--${status}`
    : 'flow-gate-card';
}

/**
 * Evidence label: the trust.bundle's claim type(s) when present, joined with
 * ' · ' for multi-claim bundles, falling back to the evidence kind or id.
 * Trust.bundle claims live at `entry.raw.bundle.claims` — the raw manifest
 * evidence entry Flow's console projection keeps verbatim (the retired
 * top-level `claim` field is gone as of Flow 1.3.x).
 */
function formatClaimTypes(entry: FlowConsoleEvidenceVM): string {
  const claimTypes = (entry.raw?.bundle?.claims ?? [])
    .map((claim) => claim.claimType)
    .filter((claimType): claimType is string => Boolean(claimType));
  if (claimTypes.length > 0) {
    return claimTypes.join(' · ');
  }
  return entry.kind ?? entry.id;
}

type FlowNames = ReturnType<typeof flowNames>;

function RunListItem({
  run,
  names,
  active,
  onSelect,
}: {
  run: FlowRunSummaryVM;
  names: FlowNames;
  active: boolean;
  onSelect: (runId: string) => void;
}) {
  const { name, time } = runListName(run, names.title);
  return (
    <li>
      <button
        type="button"
        className={`flow-run-console__run ${active ? 'flow-run-console__run--active' : ''}`}
        aria-current={active}
        onClick={() => onSelect(run.run_id)}
      >
        <span className="flow-run-console__run-id">{name}</span>
        <span className="flow-run-console__run-meta">
          <StatusChip
            tone={flowRunStatusTone(run.status)}
            className="flow-run-console__status"
          >
            {runStatusWords(run.status)}
          </StatusChip>
          {run.current_step && <span>{names.step(run.current_step)}</span>}
          {time && <span>{runTime(run.updated_at)}</span>}
        </span>
      </button>
    </li>
  );
}

type GateEvaluationCapture = {
  projectSlug: string;
  ref: { runId: string; gateId: string; evaluationId: string };
  requestScope: ApiRequestScope;
};
type GateEvaluationNotice = GateEvaluationCapture & { taskTitle: string };

function sameGateEvaluationRef(
  left: GateEvaluationCapture['ref'] | null | undefined,
  right: GateEvaluationCapture['ref'],
) {
  return (
    left?.runId === right.runId &&
    left.gateId === right.gateId &&
    left.evaluationId === right.evaluationId
  );
}

function sameAuthorityScope(
  left: ApiRequestScope | undefined,
  right: ApiRequestScope,
) {
  return (
    left?.apiBase === right.apiBase && left.authorityKey === right.authorityKey
  );
}

function CapturedGateTaskPicker({
  capture,
  onClose,
  onAttached,
  returnFocusTargetRef,
}: {
  capture: GateEvaluationCapture;
  onClose: () => void;
  onAttached: (task: TaskPickerTask) => void;
  returnFocusTargetRef: RefObject<HTMLButtonElement | null>;
}) {
  const [returnFocusTarget, setReturnFocusTarget] =
    useState<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    setReturnFocusTarget(returnFocusTargetRef.current);
  }, [returnFocusTargetRef]);
  const tasks = useTasksQuery(capture.projectSlug, {
    enabled: false,
    requestScope: capture.requestScope,
  });
  const attach = useAttachTaskFlowGateEvaluationMutation({
    requestScope: capture.requestScope,
  });
  const adapter = useMemo<TaskPickerAdapter>(
    () => ({
      tasks: tasks.data,
      isLoading: tasks.isLoading,
      error: tasks.error,
      refetch: tasks.refetch,
      isPending: attach.isPending,
    }),
    [attach.isPending, tasks.data, tasks.error, tasks.isLoading, tasks.refetch],
  );
  if (!returnFocusTarget) return null;
  return (
    <TaskPicker
      initiallyOpen
      hideTrigger
      returnFocusTarget={returnFocusTarget}
      target={capture.ref}
      triggerLabel="Keep in Task"
      triggerAriaLabel={`Keep gate evaluation ${capture.ref.evaluationId} in a Task`}
      dialogTitle="Keep gate evaluation in Task"
      projectId={capture.projectSlug}
      adapter={adapter}
      onOpen={() => void tasks.refetch()}
      onClose={onClose}
      onAttached={onAttached}
      attach={(taskId, target) =>
        attach.mutateAsync({
          taskId,
          ref: target,
          sourceSurface: 'flow-console',
        })
      }
      successMessage={(task) => `Gate evaluation kept in Task “${task.title}”.`}
    />
  );
}

function GateCard({
  excepted,
  gate,
  names,
  projectSlug,
  runId,
}: {
  /** Let past by an accepted exception: neither an alarm nor a pass. */
  excepted: boolean;
  gate: FlowConsoleGateVM;
  names: FlowNames;
  projectSlug: string;
  runId: string;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const detailsId = useId();
  const requestScope = useHostRequestAuthorityScope();
  const ref = gate.evaluation_ref
    ? parseGateEvaluationRef(gate.evaluation_ref)
    : null;
  const hasAuthority = isApiRequestScope(requestScope);
  const [inspect, setInspect] = useState(false);
  const [capture, setCapture] = useState<GateEvaluationCapture | null>(null);
  const [notice, setNotice] = useState<GateEvaluationNotice | null>(null);
  const keepButtonRef = useRef<HTMLButtonElement>(null);
  const captureMatches =
    capture !== null && sameAuthorityScope(requestScope, capture.requestScope);
  // Do not leave an old captured capability waiting to reappear if a caller
  // switches away and back before a passive effect runs. The mismatched frame
  // renders no picker, and this render-phase reset makes the closure terminal.
  if (capture && !captureMatches) setCapture(null);
  const currentWitnessRef = useRef({ projectSlug, ref, requestScope });
  currentWitnessRef.current = { projectSlug, ref, requestScope };
  const noticeMatches =
    notice !== null &&
    notice.projectSlug === projectSlug &&
    sameGateEvaluationRef(ref, notice.ref) &&
    sameAuthorityScope(requestScope, notice.requestScope);
  const evaluation = useProjectFlowGateEvaluationQuery(
    projectSlug,
    ref ?? undefined,
    {
      enabled: inspect && Boolean(ref),
      requestScope,
    },
  );
  return (
    <section
      className={gateCardClass(excepted ? 'excepted' : gate.status)}
      aria-label={`Gate ${gate.id}`}
    >
      <div className="flow-gate-card__header">
        <span className="flow-gate-card__title">
          {names.step(gate.step_id)}
        </span>
        <span className="flow-gate-card__attempt">
          {gateStandingWords(gate, excepted)}
        </span>
      </div>
      {gate.missing.length > 0 && (
        <>
          <div className="flow-gate-card__meta">Still missing</div>
          <ul className="flow-gate-card__missing flow-gate-card__missing--words">
            {missingFromGate(gate).map(({ id, text }) => (
              <li key={id}>{text}</li>
            ))}
          </ul>
        </>
      )}
      {gate.limit_exceeded && (
        <AcceptException projectSlug={projectSlug} runId={runId} gate={gate} />
      )}
      <DisclosureToggle
        expanded={showDetails}
        onToggle={() => setShowDetails((open) => !open)}
        controls={detailsId}
      >
        Check details
      </DisclosureToggle>
      <div id={detailsId} hidden={!showDetails}>
        <div className="flow-gate-card__meta">
          {gate.id} · {gate.status}
          {gate.attempt != null && gate.max_attempts != null
            ? ` · attempt ${gate.attempt}, ${gate.max_attempts} allowed`
            : ''}
          {gate.is_open ? ' · open' : ''}
        </div>
        {gate.summary && (
          <p className="flow-gate-card__summary">{gate.summary}</p>
        )}
        <FlowGateDiagnostics details={gate.display_diagnostics} />
        {gate.route_back_to && (
          <div className="flow-gate-card__meta">
            Sent back to {names.step(gate.route_back_to)}
            {gate.route_reason ? ` (${gate.route_reason})` : ''}
          </div>
        )}
        {gate.evidence.length > 0 && (
          <ul className="flow-run-console__gate-evidence">
            {gate.evidence.map((entry) => (
              <li key={entry.id} className="flow-run-console__evidence-row">
                <span className="flow-run-console__evidence-claim">
                  {formatClaimTypes(entry)}
                </span>
                <span className="flow-run-console__evidence-meta">
                  {entry.producer ?? 'unknown producer'} ·{' '}
                  {entry.status ?? 'recorded'}
                </span>
              </li>
            ))}
          </ul>
        )}
        {ref && (
          <div className="flow-gate-card__actions">
            <button
              type="button"
              className="flow-gate-card__copy-btn"
              disabled={!hasAuthority}
              aria-expanded={inspect && hasAuthority}
              onClick={() => setInspect((open) => !open)}
            >
              Inspect evaluation
            </button>
            <button
              ref={keepButtonRef}
              disabled={!hasAuthority}
              type="button"
              className="task-picker__trigger"
              aria-label={`Keep gate evaluation ${ref.evaluationId} in a Task`}
              onClick={() => {
                if (!isApiRequestScope(requestScope)) return;
                setCapture({
                  projectSlug,
                  ref: { ...ref },
                  requestScope: {
                    apiBase: requestScope.apiBase,
                    authorityKey: requestScope.authorityKey,
                  },
                });
              }}
            >
              Keep in Task
            </button>
            {captureMatches && capture && (
              <CapturedGateTaskPicker
                key={`${capture.projectSlug}\u0000${capture.ref.runId}\u0000${capture.ref.gateId}\u0000${capture.ref.evaluationId}\u0000${capture.requestScope.apiBase}\u0000${capture.requestScope.authorityKey}`}
                capture={capture}
                onClose={() => {
                  setCapture(null);
                }}
                onAttached={(task) => {
                  const current = currentWitnessRef.current;
                  if (
                    current.projectSlug !== capture.projectSlug ||
                    !sameGateEvaluationRef(current.ref, capture.ref) ||
                    !sameAuthorityScope(
                      current.requestScope,
                      capture.requestScope,
                    )
                  )
                    return;
                  setNotice({ ...capture, taskTitle: task.title });
                }}
                returnFocusTargetRef={keepButtonRef}
              />
            )}
            {noticeMatches && notice && (
              <span className="task-picker__status" role="status">
                Gate evaluation kept in Task “{notice.taskTitle}”.
              </span>
            )}
          </div>
        )}
        {inspect && ref && hasAuthority && (
          <div className="flow-gate-card__meta" aria-live="polite">
            {evaluation.isLoading
              ? 'Loading immutable evaluation…'
              : evaluation.error
                ? 'Gate evaluation is unavailable.'
                : evaluation.data
                  ? `Original verdict: ${evaluation.data.originalVerdict} · current standing: ${evaluation.data.currentStanding} · valid as of ${runTime(evaluation.data.validityAsOf)} · external revocation: ${evaluation.data.externalRevocation}`
                  : 'Gate evaluation is unavailable.'}
          </div>
        )}
      </div>
    </section>
  );
}

function RunDetail({
  definitions,
  projectSlug,
  runId,
}: {
  definitions: FlowDefinitionSummaryVM[] | undefined;
  projectSlug: string;
  runId: string;
}) {
  const { data, isLoading, error, refetch, isFetching } =
    useFlowRunConsoleQuery(projectSlug, runId);

  if (isLoading) {
    // A run projection can legitimately sit loading for a while (gate/verify
    // work in flight). The indeterminate sweep (archive#2651) is the "working,
    // not stalled" signal on top of the canonical Skeleton primitives.
    return (
      <div
        className="flow-run-console__loading indeterminate-sweep"
        role="status"
        aria-label="Loading run"
      >
        <Skeleton variant="line" className="flow-run-console__loading-line" />
        <Skeleton variant="line" className="flow-run-console__loading-line" />
        <Skeleton variant="line" className="flow-run-console__loading-line" />
      </div>
    );
  }
  if (error) {
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load run"
        description={
          describeStationFailure(error, undefined, undefined, undefined, {
            kind: 'read',
          }).body
        }
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  if (!data) return null;

  return (
    <RunDetailBody
      data={data}
      names={flowNames(data.run.definition_id, definitions)}
      projectSlug={projectSlug}
    />
  );
}

/** Why a run stands still, and what this person can really do about it. */
function RunStanding({
  data,
  names,
  projectSlug,
}: {
  data: FlowRunConsoleVM;
  names: FlowNames;
  projectSlug: string;
}) {
  const mayAccept =
    useExceptionEntries(projectSlug, data.run.run_id).length > 0;
  const stopped = data.gates.find((gate) => gate.limit_exceeded);
  let text: string | null = null;
  const excepted = exceptionOutcome(data);
  if (excepted) text = exceptionOutcomeWords(excepted, names);
  else if (data.run.status === 'blocked' && stopped)
    text = `The run stopped because the check of “${names.step(stopped.step_id)}” failed ${stopped.attempt ?? 'several'} times. ${
      mayAccept
        ? 'You can accept an exception below.'
        : 'It waits for somebody who may accept an exception.'
    }`;
  return text && <p className="flow-run-console__next-action">{text}</p>;
}

function RunDetailBody({
  data,
  names,
  projectSlug,
}: {
  data: FlowRunConsoleVM;
  names: FlowNames;
  projectSlug: string;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const detailsId = useId();
  // The report path used to be copied silently — a swallowed `.catch` behind an
  // optional chain that could not even run on the origin with no clipboard
  // (archive#3341). The path stays on screen either way; the button now says
  // which happened.
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  const copyResetRef = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (copyResetRef.current !== undefined) {
        window.clearTimeout(copyResetRef.current);
      }
    },
    [],
  );
  const copyReportPath = async (path: string) => {
    const copied = await copyToClipboard(path);
    setCopyState(copied ? 'copied' : 'failed');
    if (copyResetRef.current !== undefined) {
      window.clearTimeout(copyResetRef.current);
    }
    copyResetRef.current = window.setTimeout(() => setCopyState('idle'), 1500);
  };
  const gateStep = (gateId: string | null) => {
    const gate = data.gates.find(({ id }) => id === gateId);
    return gate ? names.step(gate.step_id) : (gateId ?? 'The run');
  };
  const reportPath = isRetiredFlowDefinition(data.run.definition_id)
    ? null
    : (data.report?.path ?? null);
  const evidenceByStatus = data.evidence.reduce<Record<string, number>>(
    (counts, entry) => {
      const status = entry.status ?? 'recorded';
      counts[status] = (counts[status] ?? 0) + 1;
      return counts;
    },
    {},
  );

  return (
    <div className="flow-run-console__detail-body">
      <header className="flow-run-console__detail-header">
        <h3 className="flow-run-console__detail-title">{names.title}</h3>
        <p className="flow-run-console__detail-sub">
          <StatusChip
            tone={flowRunStatusTone(data.run.status)}
            className="flow-run-console__status"
          >
            {runStatusWords(data.run.status)}
          </StatusChip>
          {runSubject(data.run) && <span>{runSubject(data.run)}</span>}
          {data.current_step &&
            data.run.status === 'active' &&
            !exceptionOutcome(data) && (
              <span>Now at {names.step(data.current_step)}</span>
            )}
          <span>Updated {runTime(data.run.updated_at)}</span>
        </p>
        <RunStanding data={data} names={names} projectSlug={projectSlug} />
      </header>

      <section aria-label="Checks" className="panel flow-run-console__section">
        <h4 className="flow-run-console__section-title">
          {data.run.status === 'blocked' ? 'What stopped' : 'Checks'}
        </h4>
        {data.gates.length === 0 && (
          <Empty
            label="Nothing is checked in this run."
            className="flow-run-console__hint"
          />
        )}
        {data.gates.map((gate) => (
          <GateCard
            key={JSON.stringify([gate.id, gate.evaluation_ref?.evaluationId])}
            excepted={data.exceptions.some(
              ({ gate_id }) => gate_id === gate.id,
            )}
            gate={gate}
            names={names}
            projectSlug={projectSlug}
            runId={data.run.run_id}
          />
        ))}
      </section>

      {data.exceptions.length > 0 && (
        <section
          aria-label="Accepted exceptions"
          className="panel flow-run-console__section"
        >
          <h4 className="flow-run-console__section-title">
            Accepted exceptions
          </h4>
          <ul className="flow-run-console__list">
            {data.exceptions.map((exception) => (
              <li key={exception.id} className="flow-run-console__list-row">
                <span>
                  {gateStep(exception.gate_id)}:{' '}
                  {exception.reason ?? 'no reason recorded'}
                </span>
                <span className="flow-run-console__evidence-meta">
                  Accepted by {exception.authority ?? 'unknown'} ·{' '}
                  {runTime(exception.accepted_at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <DisclosureToggle
        expanded={showDetails}
        onToggle={() => setShowDetails((open) => !open)}
        controls={detailsId}
      >
        Run details
      </DisclosureToggle>
      <div
        id={detailsId}
        hidden={!showDetails}
        className="flow-run-console__more"
      >
        <p className="flow-run-console__detail-sub">
          {!isRetiredFlowDefinition(data.run.definition_id) && (
            <span>
              {data.run.definition_id} · {data.run.run_id}
            </span>
          )}
          <span>v{data.run.definition_version}</span>
          {data.next_action && <span>Next: {data.next_action}</span>}
        </p>
        {data.route_backs.length > 0 && (
          <section
            aria-label="Sent back"
            className="panel flow-run-console__section"
          >
            <h4 className="flow-run-console__section-title">Sent back</h4>
            <ul className="flow-run-console__list">
              {data.route_backs.map((routeBack) => (
                <li key={routeBack.id} className="flow-run-console__list-row">
                  <span>
                    {gateStep(routeBack.gate_id)} →{' '}
                    {routeBack.route_back_to
                      ? names.step(routeBack.route_back_to)
                      : 'unknown step'}
                    {routeBack.reason ? ` (${routeBack.reason})` : ''}
                  </span>
                  <span className="flow-run-console__evidence-meta">
                    {routeBack.attempt != null && routeBack.max_attempts != null
                      ? `attempt ${routeBack.attempt}, ${routeBack.max_attempts} allowed`
                      : ''}
                    {routeBack.limit_exceeded
                      ? ` · no attempts left${routeBack.recovery_step ? ` → ${routeBack.recovery_step}` : ''}`
                      : ''}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section
          aria-label="Evidence"
          className="panel flow-run-console__section"
        >
          <h4 className="flow-run-console__section-title">
            Evidence ({data.evidence.length})
          </h4>
          {data.evidence.length === 0 && (
            <Empty
              label="No evidence attached yet."
              className="flow-run-console__hint"
            />
          )}
          {data.evidence.length > 0 && (
            <div className="flow-run-console__metrics">
              {Object.entries(evidenceByStatus).map(([status, count]) => (
                <Metric
                  key={status}
                  label={status}
                  value={count}
                  className="flow-run-console__metric"
                />
              ))}
            </div>
          )}
          <ul className="flow-run-console__list">
            {data.evidence.map((entry) => (
              <li key={entry.id} className="flow-run-console__list-row">
                <span>{formatClaimTypes(entry)}</span>
                <span className="flow-run-console__evidence-meta">
                  gate: {entry.gate_id ?? '—'} · producer:{' '}
                  {entry.producer ?? '—'} · {entry.status ?? 'recorded'}
                </span>
              </li>
            ))}
          </ul>
        </section>

        {reportPath && (
          <section
            aria-label="Report"
            className="panel flow-run-console__section"
          >
            <h4 className="flow-run-console__section-title">Report</h4>
            <div className="flow-gate-card__report">
              <span className="flow-gate-card__report-path">{reportPath}</span>
              <button
                type="button"
                className={`flow-gate-card__copy-btn${
                  copyState === 'failed' ? ' copy-affordance--failed' : ''
                }`}
                aria-label="Copy report path"
                title={
                  copyState === 'failed'
                    ? `${currentDeviceNoun().sentenceStart} refused clipboard access — select the path to copy it manually.`
                    : undefined
                }
                onClick={() => {
                  void copyReportPath(reportPath);
                }}
              >
                {copyState === 'copied'
                  ? 'Copied'
                  : copyState === 'failed'
                    ? "Can't copy"
                    : 'Copy path'}
              </button>
              {/* The button's own name is fixed, so its label change is never
                announced; this sibling carries the outcome. */}
              <span role="status" className="copy-status-sr">
                {copyState === 'copied'
                  ? 'Report path copied.'
                  : copyState === 'failed'
                    ? `${currentDeviceNoun().sentenceStart} refused clipboard access. The report path was not copied.`
                    : ''}
              </span>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

interface FlowRunConsoleProps {
  /**
   * Overrides `navigation.selectedProject` — the deterministic
   * `/projects/:slug/flow-console` route (archive#612) passes this
   * explicitly so the console works outside a project layout tab.
   */
  projectSlug?: string;
  /**
   * `?run=` deep-link target. The attention inbox's gate items
   * (route-back/blocked/exception-pending) land here with the owning run
   * preselected instead of whatever run happens to sort first.
   */
  initialRunId?: string;
}

export function FlowRunConsole(props: FlowRunConsoleProps = {}) {
  const features = useDeveloperFeatures();
  // A link to one run always opens it: the Inbox says a run stopped and sends
  // people here to see why, whatever this device's preview says.
  if (!features.flow && !props.initialRunId)
    return (
      <Empty
        label="Flow delivery preview is off"
        description="Enable Flow delivery preview in Settings → Advanced → Developer tools."
      />
    );
  return (
    <EnabledFlowRunConsole
      key={JSON.stringify([props.projectSlug, props.initialRunId])}
      {...props}
    />
  );
}

function EnabledFlowRunConsole({
  projectSlug: projectSlugProp,
  initialRunId,
}: FlowRunConsoleProps = {}) {
  const navigation = useNavigation();
  const projectSlug = projectSlugProp ?? navigation.selectedProject ?? null;
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    initialRunId ?? null,
  );

  const {
    data: runs,
    isLoading,
    error,
    refetch,
    isFetching,
  } = useFlowRunsQuery(projectSlug ?? undefined);
  const definitions = useFlowDefinitionsQuery(projectSlug).data?.definitions;

  const sortedRuns = useMemo(
    () =>
      (error ? [] : [...(runs ?? [])]).sort((a, b) =>
        (b.updated_at ?? '').localeCompare(a.updated_at ?? ''),
      ),
    [runs, error],
  );
  const activeRunId =
    selectedRunId && sortedRuns.some((run) => run.run_id === selectedRunId)
      ? selectedRunId
      : (sortedRuns[0]?.run_id ?? null);
  const sidebar = useRef<HTMLElement>(null);
  const detail = useRef<HTMLElement>(null);
  // Below the list, as on a phone, a run opened by its link would be out of
  // sight. Side by side, both are in view and nothing moves.
  const linkedRunShown =
    initialRunId !== undefined && activeRunId === initialRunId;
  useEffect(() => {
    if (!linkedRunShown || !sidebar.current || !detail.current) return;
    const stacked =
      detail.current.getBoundingClientRect().left <
      sidebar.current.getBoundingClientRect().right;
    if (stacked) detail.current.scrollIntoView({ block: 'start' });
  }, [linkedRunShown]);

  if (!projectSlug) {
    return (
      <div className="flow-run-console flow-run-console--empty">
        <Empty
          label="Open this console inside a project to see its Flow runs."
          className="flow-run-console__hint"
        />
      </div>
    );
  }

  return (
    <div className="flow-run-console">
      <aside
        ref={sidebar}
        className="flow-run-console__sidebar"
        aria-label="Flow runs"
      >
        <h2 className="flow-run-console__sidebar-title">Flow runs</h2>
        {isLoading && (
          <div className="indeterminate-sweep">
            <SkeletonList count={3} withIcon={false} label="Loading runs" />
          </div>
        )}
        {!isLoading && error && (
          <ErrorState
            variant="compact"
            title="Couldn't load Flow runs"
            description={
              describeStationFailure(error, undefined, undefined, undefined, {
                kind: 'read',
              }).body
            }
            onRetry={() => void refetch()}
            retrying={isFetching}
          />
        )}
        {!isLoading && !error && sortedRuns.length === 0 && (
          <p className="flow-run-console__hint">
            No Flow runs yet. Runs started in this Project’s folder appear here.
          </p>
        )}
        <ul className="flow-run-console__runs">
          {sortedRuns.map((run) => (
            <RunListItem
              key={run.run_id}
              run={run}
              names={flowNames(run.definition_id, definitions)}
              active={run.run_id === activeRunId}
              onSelect={setSelectedRunId}
            />
          ))}
        </ul>
      </aside>
      {/* `section`, not `main`: this renders inside the shell's `#station-main`
          landmark, and a nested second `main` makes the landmark list
          ambiguous. */}
      <section
        ref={detail}
        className={`flow-run-console__detail${linkedRunShown ? ' flow-run-console__detail--linked' : ''}`}
      >
        {activeRunId && (
          <RunDetail
            key={JSON.stringify([projectSlug, activeRunId])}
            definitions={definitions}
            projectSlug={projectSlug}
            runId={activeRunId}
          />
        )}
      </section>
    </div>
  );
}
