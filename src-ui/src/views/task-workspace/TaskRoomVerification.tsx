import type { TaskGraph } from '@kontourai/station-contracts/task-graph';
import type { TaskCodeReviewEntry } from '@kontourai/station-contracts/task-review';
import { useTaskCodeReviewQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useTaskFlowGateEvaluationsQuery } from '@kontourai/station-sdk/flow-gate-evaluations';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ReviewEvidenceDetails } from '../../components/review/IndependentReviewReceiptDetail';
import {
  isReviewEvidenceIncomplete,
  reviewRequirementsMessage,
} from '../../components/review/reviewEvidenceCopy';
import { StatusChip } from '../../components/StatusChip';
import {
  ErrorState,
  LastingState,
  SkeletonBlock,
} from '../../components/state';
import {
  flowGateProofCheck,
  VerificationCodeProvenance,
  type VerificationProofCheck,
  VerificationProofStrip,
} from '../../components/verification/VerificationProofStrip';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { copyToClipboard } from '../../lib/clipboard';
import {
  RequirementCheckLabel,
  RequirementObservations,
} from './TaskAcceptance';
import { TaskCodeReviewPanel } from './TaskCodeReviewPanel';

const revisionLabels: Record<TaskCodeReviewEntry['freshness'], string> = {
  'same-revision': 'Same committed revision',
  'different-revision': 'Checkout revision changed',
  unavailable: 'Revision unavailable',
};

export function TaskRoomVerification({
  graph,
  authority,
  projectId,
  projectSlug,
  visible,
}: {
  graph: TaskGraph;
  authority: ApiRequestScope & { draftRecoveryKey?: string };
  projectId: string;
  projectSlug: string;
  visible: boolean;
}) {
  const { task, links } = graph;
  const { navigate } = useNavigationActions();
  const flowEnabled = useDeveloperFeatures().flow;
  const hasKeptGates = links.some(
    (link) =>
      link.sourceType === 'task' &&
      link.sourceId === task.id &&
      link.relationType === 'references_gate_evaluation',
  );
  const hasReviewCheckout = Boolean(
    task.workspaceBinding?.repoRoot ||
      task.taskWorktree ||
      task.taskWorktreeUnknown,
  );
  const gates = useTaskFlowGateEvaluationsQuery(task.id, {
    requestScope: authority,
    enabled: visible && hasKeptGates,
  });
  const reviews = useTaskCodeReviewQuery(
    authority,
    projectId,
    task.id,
    task.createdAt,
    visible && hasReviewCheckout,
  );
  const retained = hasKeptGates ? (gates.data ?? []) : [];
  const gateChecks: VerificationProofCheck[] = retained.flatMap((record) => {
    if (!('evaluation' in record)) return [];
    const {
      ref,
      originalVerdict,
      routeBack,
      currentStanding,
      evaluatedAt,
      validityAsOf,
      exceptionId,
      selectedEvidence,
    } = record.evaluation;
    const evidenceNeedsReview = selectedEvidence.some(
      (evidence) =>
        evidence.standing !== 'current' ||
        evidence.freshness !== 'recorded' ||
        evidence.revocationCodes.length > 0 ||
        evidence.authority === 'unavailable',
    );
    return flowGateProofCheck({
      id: record.referenceId,
      verdict: {
        runId: ref.runId,
        gateId: ref.gateId,
        verdict: originalVerdict,
        routeBackTo: routeBack?.selectedRoute,
        nextAction: routeBack?.reason,
        attempt: routeBack?.attempt,
        maxAttempts: routeBack?.maxAttempts,
      },
      historical: true,
      recordedExceptionId: exceptionId,
      recorded: (
        <p>
          Evaluated{' '}
          <time dateTime={evaluatedAt}>
            {new Date(evaluatedAt).toLocaleString()}
          </time>
        </p>
      ),
      standing: (
        <>
          {currentStanding !== 'current' && (
            <StatusChip tone="caution">{currentStanding}</StatusChip>
          )}
          {evidenceNeedsReview && (
            <StatusChip tone="caution">Evidence needs review</StatusChip>
          )}
        </>
      ),
      limits: (
        <>
          <p>
            The evaluation was {currentStanding} as of{' '}
            <time dateTime={validityAsOf}>
              {new Date(validityAsOf).toLocaleString()}
            </time>
            .
          </p>
          <p>
            This verdict applies to the evidence selected for that evaluation.
          </p>
          {selectedEvidence.length > 0 && (
            <ul aria-label="Selected evidence">
              {selectedEvidence.map((evidence, index) => (
                <li key={index}>
                  <bdi>{evidence.evidenceId}</bdi> · {evidence.standing} ·{' '}
                  Freshness {evidence.freshness} · Authorization{' '}
                  {evidence.authority}
                  {evidence.revocationCodes.length > 0 &&
                    ` · ${evidence.revocationCodes.join(', ')}`}
                </li>
              ))}
            </ul>
          )}
        </>
      ),
      onInspect: flowEnabled
        ? () =>
            navigate(`/projects/${projectSlug}/flow-console`, {
              run: ref.runId,
            })
        : undefined,
    });
  });
  const checks: VerificationProofCheck[] = [];
  if (hasReviewCheckout) {
    for (const entry of reviews.data?.requests ?? []) {
      if (entry.receiptId)
        checks.push(reviewProofCheck(entry, entry.receiptId));
    }
  }
  checks.push(...gateChecks);
  const gatesUnavailable =
    hasKeptGates &&
    (gates.error || retained.some((record) => 'state' in record));

  return (
    <>
      <VerificationProofStrip checks={checks} />
      {hasKeptGates && gates.isLoading && !gatesUnavailable && (
        <SkeletonBlock label="Loading gate evaluations" />
      )}
      {gatesUnavailable && (
        <ErrorState
          variant="compact"
          title="Some gate evaluations are unavailable"
          action={
            <Button
              size="sm"
              onClick={() => void gates.refetch()}
              pending={gates.isFetching}
            >
              Retry gate evaluations
            </Button>
          }
        />
      )}
      {hasReviewCheckout && (
        <TaskCodeReviewPanel
          authority={authority}
          projectId={projectId}
          taskId={task.id}
          taskCreatedAt={task.createdAt}
          query={reviews}
        />
      )}
    </>
  );
}

function reviewProofCheck(
  entry: TaskCodeReviewEntry,
  receiptId: string,
): VerificationProofCheck {
  const incomplete = isReviewEvidenceIncomplete(entry.reviewers);
  const requirements = reviewRequirementsMessage(entry.requirementsFreshness);
  const findings = entry.findings.length + entry.omittedFindings;
  const check = entry.check;
  if (check) {
    return {
      id: receiptId,
      label: (
        <RequirementCheckLabel
          check={check}
          entry={entry}
          incomplete={incomplete}
        />
      ),
      details: (
        <>
          {requirements && <p>{requirements}</p>}
          {entry.freshness !== 'same-revision' && (
            <p>{revisionLabels[entry.freshness]}</p>
          )}
          <LastingState>
            {entry.failureReason && <p>{entry.failureReason}</p>}
          </LastingState>
          <RequirementObservations check={check}>
            {entry.freshness === 'same-revision' && (
              <p>{revisionLabels[entry.freshness]}</p>
            )}
            <VerificationCodeProvenance
              baseSha={entry.baseSha}
              headSha={entry.headSha}
            />
            <CopyReviewReceipt receiptId={receiptId} />
          </RequirementObservations>
        </>
      ),
    };
  }
  return {
    id: receiptId,
    label: (
      <>
        {entry.reviewers.map((reviewer) => reviewer.name).join(', ') ||
          'Independent review'}{' '}
        <StatusChip tone={incomplete ? 'caution' : 'neutral'}>
          {incomplete ? 'Review incomplete' : 'Review recorded'}
        </StatusChip>
        {entry.freshness !== 'same-revision' && (
          <StatusChip tone="caution">
            {revisionLabels[entry.freshness]}
          </StatusChip>
        )}
        {requirements && (
          <StatusChip tone="caution">
            {entry.requirementsFreshness === 'changed'
              ? 'Requirements changed'
              : 'Requirements unavailable'}
          </StatusChip>
        )}
      </>
    ),
    ran: (
      <>
        <p>Independent code review</p>
        <p>
          {findings} {findings === 1 ? 'finding' : 'findings'} recorded
        </p>
        <p>
          Requested{' '}
          <time dateTime={entry.startedAt}>
            {new Date(entry.startedAt).toLocaleString()}
          </time>
        </p>
      </>
    ),
    code: (
      <>
        <VerificationCodeProvenance
          baseSha={entry.baseSha}
          headSha={entry.headSha}
        />
        <p>
          {revisionLabels[entry.freshness]}. Review covers committed changes.
        </p>
      </>
    ),
    proof: (
      <>
        {requirements && <p>{requirements}</p>}
        {entry.failureReason && <p>{entry.failureReason}</p>}
        <ReviewEvidenceDetails
          reviewers={entry.reviewers}
          findings={entry.findings}
          omittedFindings={entry.omittedFindings}
        />
      </>
    ),
    actions: <CopyReviewReceipt key={receiptId} receiptId={receiptId} />,
  };
}

function CopyReviewReceipt({ receiptId }: { receiptId: string }) {
  const [status, setStatus] = useState('');
  return (
    <>
      <Button
        size="sm"
        onClick={async () => {
          const copied = await copyToClipboard(receiptId);
          setStatus(
            copied ? 'Review ID copied.' : 'Review ID could not be copied.',
          );
        }}
      >
        Copy review ID
      </Button>
      <code>{receiptId}</code>
      <span role="status">{status}</span>
    </>
  );
}
