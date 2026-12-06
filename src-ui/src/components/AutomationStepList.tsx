import type {
  AutomationStep,
  AutomationTaskStepsProjection,
} from '@kontourai/station-contracts/automation';
import { formatDateTime } from '../utils/relativeTime';
import './AutomationStepList.css';

/**
 * #5869: a rule's steps, read-only: each step's instructions, then the
 * question and choices that follow it. One owner for the Task's automation
 * details, the Automations settings list and an agent's proposal card.
 * Given a run's recorded `answers`, each answered question says what was
 * chosen and when.
 */
export function AutomationStepList({
  steps,
  answers,
}: {
  steps: readonly AutomationStep[];
  answers?: AutomationTaskStepsProjection['answers'];
}) {
  return (
    <ol className="automation-step-list" data-testid="automation-step-list">
      {steps.map((step, index) => {
        const answer = answers?.find((entry) => entry.stepIndex === index);
        return (
          <li key={step.id}>
            {step.instructions}
            {step.ask
              ? ` Then asks: ${step.ask.question} (${step.ask.choices
                  .map(
                    (choice) =>
                      `${choice.label}: ${choice.next === 'continue' ? 'continues' : 'stops'}`,
                  )
                  .join('; ')})`
              : ''}
            {answer ? (
              <span data-testid="automation-step-answer">
                {' '}
                Answered: {answer.label} ·{' '}
                <time dateTime={answer.at}>
                  {formatDateTime(answer.at, answer.at)}
                </time>
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
