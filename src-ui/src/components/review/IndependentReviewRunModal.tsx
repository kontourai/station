import type { IndependentReviewRequest } from '@kontourai/station-contracts/review-evidence';
import {
  useAgentsQuery,
  useRunIndependentReviewMutation,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Input } from '@kontourai/ui/react';
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAgentCatalogRead } from '../../contexts/AgentsContext';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';
import { Button } from '../Button';
import { ChoiceMenu } from '../ChoiceMenu';
import { Dialog } from '../Dialog';
import { AgentPicker } from '../scheduler/AgentPicker';
import { ErrorState } from '../state';
import './review-detail.css';

type RequiredField = 'reviewers' | 'prior-review' | 'findings';

const REVIEW_MODES = [
  { id: 'initial', label: 'Initial review' },
  { id: 'delta', label: 'Delta review' },
] as const;

/** The form scrolls behind its footer, so an error brings itself into view. */
function reveal(element: HTMLElement | null) {
  element?.scrollIntoView?.({ block: 'nearest' });
}

/**
 * #2064 (D4): the "Run independent review" form, extracted from the retired
 * `ReviewQueueView`. The Review layout is its host; any future surface that
 * runs a review should mount this form rather than a second one, so the
 * `POST /api/projects/:slug/reviews` request builder and its validation rules
 * — distinct reviewer Agents, delta reviews requiring a prior receipt — stay
 * in one place.
 *
 * The "input only" sentence travels with the form deliberately: a receipt is
 * evidence for verification and does not approve, reject, or satisfy a gate,
 * and that has to be true of every surface that can produce one.
 */
export function IndependentReviewRunModal({
  isOpen,
  onClose,
  onCompleted,
  projectSlug,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCompleted: (receiptId: string, projectSlug: string) => void;
  /** The Project its host already shows (#2064 D4), so the form never asks. */
  projectSlug: string;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { data: projectData = [] } = useScopedProjectsQuery();
  const { data: agentData = [] } = useAgentsQuery();
  const projects = projectData as Array<{ slug: string; name?: string }>;
  const agents = agentData as Array<{ slug: string }>;
  const agentRead = useAgentCatalogRead();
  const mutation = useRunIndependentReviewMutation();
  const [mode, setMode] = useState<'initial' | 'delta'>('initial');
  const [baseRevision, setBaseRevision] = useState('origin/main');
  const [headRevision, setHeadRevision] = useState('HEAD');
  const [implementerAgentSlug, setImplementerAgentSlug] = useState('station');
  const [executorAgentSlugs, setExecutorAgentSlugs] = useState('');
  const [lensId, setLensId] = useState('architecture');
  const [lensInstructions, setLensInstructions] = useState(
    'Review placement, reachability, failure totality, and compatibility.',
  );
  const [priorReceiptId, setPriorReceiptId] = useState('');
  const [claimedFindingIds, setClaimedFindingIds] = useState('');
  const [invalid, setInvalid] = useState<{
    field: RequiredField;
    message: string;
  } | null>(null);
  const formId = useId();
  const projectName =
    projects.find((project) => project.slug === projectSlug)?.name ??
    projectSlug;

  if (!isOpen) return null;

  function refuse(field: RequiredField, message: string) {
    setInvalid({ field, message });
    document.getElementById(`${formId}-${field}`)?.focus();
  }

  /** Focus moves to the refused control, which announces its description. */
  function errorFor(field: RequiredField) {
    if (invalid?.field !== field) return undefined;
    return (
      <span key={invalid.message} id={`${formId}-error`} ref={reveal}>
        {invalid.message}
      </span>
    );
  }

  function control(field: RequiredField) {
    const refused = invalid?.field === field;
    return {
      id: `${formId}-${field}`,
      'aria-invalid': refused || undefined,
      'aria-describedby': refused ? `${formId}-error` : undefined,
    };
  }

  function submit() {
    const agentSlugs = commaList(executorAgentSlugs);
    if (agentSlugs.length === 0)
      return refuse('reviewers', 'Add at least one reviewer Agent.');
    if (new Set(agentSlugs).size !== agentSlugs.length)
      return refuse('reviewers', 'Use a distinct Agent for each reviewer.');
    const deltaFindingIds = commaList(claimedFindingIds);
    if (mode === 'delta' && !priorReceiptId.trim())
      return refuse('prior-review', 'Add the prior review ID.');
    if (mode === 'delta' && deltaFindingIds.length === 0)
      return refuse('findings', 'Add the finding IDs to check again.');
    setInvalid(null);
    const request: IndependentReviewRequest = {
      requestId: randomCorrelationId(),
      mode,
      target: {
        kind: 'git-range',
        projectSlug,
        baseRevision: baseRevision.trim(),
        headRevision: headRevision.trim(),
      },
      implementerAgentSlug: implementerAgentSlug.trim(),
      reviewers: agentSlugs.map((agentSlug, index) => ({
        reviewerId: `reviewer-${index + 1}`,
        executorAgentSlug: agentSlug,
        lens: { id: lensId.trim(), instructions: lensInstructions.trim() },
      })),
      ...(mode === 'delta'
        ? {
            delta: {
              priorReceiptId: priorReceiptId.trim(),
              claimedFindingIds: deltaFindingIds,
            },
          }
        : {}),
    };
    mutation.mutate(request, {
      onSuccess: (result) =>
        onCompleted(
          result.receipt.receiptId,
          result.receipt.target.projectSlug,
        ),
    });
  }

  return createPortal(
    <Dialog
      title="Run independent review"
      onClose={onClose}
      overlayClassName="modal-overlay"
      panelClassName="modal-dialog review-run-modal"
      initialFocusRef={cancelRef}
      initialFocusPolicy="always"
      historyMode="none"
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={mutation.isPending} onClick={submit}>
            {mutation.isPending ? 'Reviewing…' : 'Run review'}
          </Button>
        </>
      }
    >
      <div className="review-request-fields" onChange={() => setInvalid(null)}>
        <p className="station-dialog__message">Project {projectName}</p>
        <Field label="Mode" htmlFor={`${formId}-mode`}>
          <ChoiceMenu
            fieldId={`${formId}-mode`}
            label="Mode"
            value={mode}
            options={REVIEW_MODES}
            onChange={(next) => {
              setInvalid(null);
              setMode(next);
            }}
          />
        </Field>
        <Field label="Base revision" htmlFor={`${formId}-base`}>
          <Input
            id={`${formId}-base`}
            value={baseRevision}
            onChange={(event) => setBaseRevision(event.target.value)}
          />
        </Field>
        <Field label="Head revision" htmlFor={`${formId}-head`}>
          <Input
            id={`${formId}-head`}
            value={headRevision}
            onChange={(event) => setHeadRevision(event.target.value)}
          />
        </Field>
        <Field
          label="Implementing agent"
          htmlFor={`${formId}-implementer`}
          error={
            agentRead.failed && (
              <span id={`${formId}-agents-error`}>
                Couldn't load agents.{' '}
                <Button
                  size="sm"
                  disabled={agentRead.retrying}
                  onClick={agentRead.retry}
                >
                  Retry
                </Button>
              </span>
            )
          }
        >
          <AgentPicker
            id={`${formId}-implementer`}
            label="Implementing agent"
            anyEngine
            allowUnavailable
            catalogErrorId={
              agentRead.failed ? `${formId}-agents-error` : undefined
            }
            value={implementerAgentSlug}
            onChange={(slug) => {
              setInvalid(null);
              setImplementerAgentSlug(slug);
            }}
          />
        </Field>
        <Field
          label="Reviewer agent slugs"
          htmlFor={`${formId}-reviewers`}
          error={errorFor('reviewers')}
        >
          <Input
            {...control('reviewers')}
            list="review-run-agent-slugs"
            value={executorAgentSlugs}
            onChange={(event) => setExecutorAgentSlugs(event.target.value)}
            placeholder="reviewer-one, reviewer-two"
          />
          <datalist id="review-run-agent-slugs">
            {agents.map((agent) => (
              <option key={agent.slug} value={agent.slug} />
            ))}
          </datalist>
        </Field>
        <Field label="Lens ID" htmlFor={`${formId}-lens`}>
          <Input
            id={`${formId}-lens`}
            value={lensId}
            onChange={(event) => setLensId(event.target.value)}
          />
        </Field>
        <Field label="Lens instructions" htmlFor={`${formId}-instructions`}>
          <textarea
            id={`${formId}-instructions`}
            className="editor-textarea"
            value={lensInstructions}
            onChange={(event) => setLensInstructions(event.target.value)}
          />
        </Field>
        {mode === 'delta' ? (
          <>
            <Field
              label="Prior review ID"
              htmlFor={`${formId}-prior-review`}
              error={errorFor('prior-review')}
            >
              <Input
                {...control('prior-review')}
                value={priorReceiptId}
                onChange={(event) => setPriorReceiptId(event.target.value)}
              />
            </Field>
            <Field
              label="Finding IDs"
              htmlFor={`${formId}-findings`}
              error={errorFor('findings')}
            >
              <textarea
                {...control('findings')}
                className="editor-textarea"
                value={claimedFindingIds}
                onChange={(event) => setClaimedFindingIds(event.target.value)}
                placeholder="finding ID, finding ID"
              />
            </Field>
          </>
        ) : null}
        <p className="station-dialog__message">
          Findings are advisory. They don't approve or block a gate.
        </p>
        {mutation.isError ? (
          <div ref={reveal} className="review-request-fields__error">
            <ErrorState
              variant="compact"
              title="The review couldn't finish"
              description="Check Review for a result before running it again."
            />
          </div>
        ) : null}
      </div>
    </Dialog>,
    document.body,
  );
}

function commaList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}
