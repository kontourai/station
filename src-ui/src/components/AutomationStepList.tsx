import type { AutomationStep } from '@kontourai/station-contracts/automation';

/**
 * #5869: a rule's steps, read-only: each step's instructions, then the
 * question and choices that follow it. One owner for the Task's automation
 * details, the Automations settings list and an agent's proposal card.
 */
export function AutomationStepList({
  steps,
  className,
}: {
  steps: readonly AutomationStep[];
  className?: string;
}) {
  return (
    <ol className={className} data-testid="automation-step-list">
      {steps.map((step) => (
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
        </li>
      ))}
    </ol>
  );
}
