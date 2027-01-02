import type { AutomationTaskStepsProjection } from '@kontourai/station-contracts/automation';
import { useAnswerAutomationStep } from '@kontourai/station-sdk';
import { useAutomationStepsEnabled } from '../../components/AutomationStepList';
import { Button } from '../../components/Button';
import { errorText } from '../../utils/errorText';
import { formatDateTime } from '../../utils/relativeTime';

/**
 * Why an answer was refused, in this surface's own words. The shared
 * failure wording does not know these codes and would say only "try again".
 */
const REFUSALS: Readonly<Record<string, string>> = {
  operator_required: 'Only the Station operator can answer this.',
  automation_not_found: 'This run no longer exists.',
  'not-waiting': 'This run is no longer waiting.',
  'taken-over': 'A person took over this chat.',
  'already-answered': 'This was already answered.',
  expired: 'Nobody answered in time. The run stopped.',
  'unknown-choice': 'That choice is no longer offered.',
  automation_step_wait_stale: 'This question was already settled. Reload.',
  automation_step_wait_required: 'This question was already settled. Reload.',
  setting_disabled: 'GitHub automation Tasks are off in Settings → Agent runs.',
  feature_preview_disabled:
    'GitHub automation Tasks are off in Settings → Agent runs.',
};

function refusalText(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String(error.code)
      : '';
  return REFUSALS[code] ?? errorText(error);
}

/**
 * #5869: a stepped automation's open question, with its choices as buttons.
 * The question and the labels are the rule's own words; the server records
 * the choice only for the operator in person, and says so when it refuses.
 * Each button answers exactly the wait this projection names, so a click on
 * an earlier question's stale button can never answer a later one.
 * Renders nothing while the run is not waiting.
 */
export function AutomationStepChoices({
  steps,
  showQuestion = false,
}: {
  steps: AutomationTaskStepsProjection;
  /** Off where the question's text is already on screen beside this. */
  showQuestion?: boolean;
}) {
  const answer = useAnswerAutomationStep();
  const enabled = useAutomationStepsEnabled();
  const question = steps.question;
  if (!question || !enabled) return null;
  const chosen = question.choices.find(
    (choice) => choice.id === question.answeredChoiceId,
  );
  return (
    <div className="task-memory__form" data-testid="automation-step-choices">
      {showQuestion ? (
        <p className="task-memory__text">{question.text}</p>
      ) : null}
      {chosen ? (
        <p className="task-memory__hint" role="status">
          Answered: {chosen.label}
        </p>
      ) : (
        <>
          <div className="task-memory__actions">
            {question.choices.map((choice) => (
              <Button
                key={choice.id}
                size="sm"
                disabled={answer.isPending}
                pending={
                  answer.isPending && answer.variables?.choiceId === choice.id
                }
                pendingLabel="Sending…"
                onClick={() =>
                  answer.mutate({
                    runId: steps.runId,
                    waitId: question.waitId,
                    choiceId: choice.id,
                  })
                }
              >
                {choice.label}
              </Button>
            ))}
          </div>
          <p className="task-memory__hint">
            Stops if unanswered by{' '}
            <time dateTime={question.expiresAt}>
              {formatDateTime(question.expiresAt, question.expiresAt)}
            </time>
          </p>
        </>
      )}
      {answer.error ? (
        <p className="task-memory__note" role="alert">
          {refusalText(answer.error)}
        </p>
      ) : null}
    </div>
  );
}
