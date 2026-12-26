import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import {
  acceptFlowException,
  type FlowConsoleGateVM,
  type GateExceptionAttentionItem,
  useQueryClient,
} from '@kontourai/station-sdk';
import { Field, Textarea } from '@kontourai/ui/react';
import { useMutation } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useRecordInboxDecision } from '../../hooks/useRecordInboxDecision';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { describeStationFailure } from '../../utils/stationFailure';
import { Dialog } from '../Dialog';
import { NoticeAction } from '../notifications/NoticeAction';
import { ErrorState } from '../state';

/**
 * Flow keeps this text with the run, in the Project's folder, which can end up
 * in a repository. So it never carries the computer's account name.
 */
const ACCEPTED_BY = 'the owner';

/** What a gate still asks for, in the Flow definition's own words. */
export function missingFromGate(gate: FlowConsoleGateVM) {
  return gate.missing.map((id) => ({
    id,
    text:
      gate.expectations.find((expected) => expected.id === id)?.description ||
      id,
  }));
}

/**
 * The entries Station sent this person for one run. Only those who may accept
 * an exception are sent one.
 */
export function useExceptionEntries(projectSlug: string, runId: string) {
  const { attention } = useScopedAttention(useHostRequestAuthorityScope());
  return (attention?.items ?? []).filter(
    (candidate): candidate is GateExceptionAttentionItem =>
      candidate.kind === 'gate-exception' &&
      candidate.viewerCanAccept === true &&
      candidate.source.projectSlug === projectSlug &&
      candidate.source.runId === runId,
  );
}

/**
 * Accepting an exception lets work past a failed check, so it is offered only
 * here, below the step and everything that is missing. Who may accept is the
 * server's answer: the same Inbox entry that led the person to this run.
 */
export function AcceptException({
  projectSlug,
  runId,
  gate,
}: {
  projectSlug: string;
  runId: string;
  gate: FlowConsoleGateVM;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const item = useExceptionEntries(projectSlug, runId).find(
    ({ source }) => source.gateId === gate.id,
  );
  if (!item) return null;
  return (
    <div className="flow-gate-card__actions">
      <NoticeAction type="button" onClick={() => setIsOpen(true)}>
        Accept exception…
      </NoticeAction>
      {isOpen && (
        <AcceptExceptionDialog
          item={item}
          gate={gate}
          onClose={() => setIsOpen(false)}
        />
      )}
    </div>
  );
}

function AcceptExceptionDialog({
  item,
  gate,
  onClose,
}: {
  item: GateExceptionAttentionItem;
  gate: FlowConsoleGateVM;
  onClose: () => void;
}) {
  useDecisionSurface('gate-exception');
  const [reason, setReason] = useState('');
  const reasonId = useId();
  const recordDecision = useRecordInboxDecision();
  const queryClient = useQueryClient();
  const { projectSlug, runId, gateId } = item.source;
  const mutation = useMutation({
    mutationFn: async () => {
      const record = recordDecision(
        requestInstanceKey(item),
        'Exception accepted.',
      );
      await acceptFlowException({
        projectSlug,
        runId,
        gate: gateId,
        reason: reason.trim(),
        authority: ACCEPTED_BY,
      });
      record();
    },
    onSuccess: () => {
      for (const queryKey of [
        ['attention'],
        ['flow-run-console', projectSlug, runId],
        ['flow-runs', projectSlug],
      ])
        void queryClient.invalidateQueries({ queryKey });
      onClose();
    },
  });
  const step = item.step?.label ?? gate.step_id;
  const missing = missingFromGate(gate);
  const canSubmit = reason.trim().length > 0;
  return (
    <Dialog
      title="Accept exception"
      closeLabel="Close accept exception"
      onClose={onClose}
      historyMode="none"
    >
      <form
        className="flow-accept-exception"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !mutation.isPending) mutation.mutate();
        }}
      >
        <div className="flow-accept-exception__effect">
          {missing.length > 0 ? (
            <>
              <p>“{step}” will count as passed, although this is missing:</p>
              <ul>
                {missing.map(({ id, text }) => (
                  <li key={id}>{text}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>“{step}” will count as passed, although its check failed.</p>
          )}
          <p>
            The run does not go on by itself. This takes effect the next time
            the run is checked.
          </p>
        </div>
        <Field
          label="Reason"
          htmlFor={reasonId}
          hint={`Recorded as: ${ACCEPTED_BY}.`}
        >
          <Textarea
            id={reasonId}
            value={reason}
            rows={3}
            onChange={(event) => setReason(event.target.value)}
            required
          />
        </Field>
        <div className="notice-actions">
          <NoticeAction type="button" onClick={onClose}>
            Cancel
          </NoticeAction>
          <NoticeAction
            type="submit"
            className="notice-action--primary"
            disabled={!canSubmit}
            pending={mutation.isPending}
          >
            Accept exception
          </NoticeAction>
        </div>
        {/* Below the button it answers, so nothing above it moves. */}
        {mutation.error != null && (
          <ErrorState
            variant="compact"
            title="Couldn't accept the exception"
            description={describeStationFailure(mutation.error).body}
          />
        )}
      </form>
    </Dialog>
  );
}
