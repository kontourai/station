import type {
  AutomationAction,
  AutomationEventType,
  AutomationRunFacts,
  AutomationStep,
  AutomationTaskStepsProjection,
} from '@kontourai/station-contracts/automation';
import type { ReactNode } from 'react';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { formatDateTime } from '../utils/relativeTime';
import './AutomationStepList.css';

/**
 * Whether the host's `automation-steps` catalog entry reads as on: graduated
 * with the GitHub automation Tasks setting, or an older host's preview.
 */
export function useAutomationStepsEnabled(): boolean {
  return useSurfaceVisibilityFlags().has('automation-steps');
}

/**
 * #5869: renders its children only while that entry reads as on. Everything about steps on screen sits inside one: a stored rule's
 * steps, a waiting run's question and its choice buttons. With the preview
 * off the server refuses every answer, so nothing offers one.
 */
export function WhenAutomationSteps({ children }: { children: ReactNode }) {
  return useAutomationStepsEnabled() ? children : null;
}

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
  if (!useAutomationStepsEnabled()) return null;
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

const triggers: Record<AutomationEventType, string> = {
  'github.workflow_run.completed': 'Workflow completed',
  'github.check_suite.completed': 'Check suite completed',
  'github.issue.opened': 'Issue opened',
  'github.pull_request.opened': 'Pull request opened',
  'github.pull_request.synchronize': 'Pull request updated',
  'github.pull_request.closed': 'Pull request closed',
  'github.pull_request.reopened': 'Pull request reopened',
  'github.pull_request.ready_for_review': 'Pull request ready for review',
};

export function TeamRunDetails({
  action,
  trigger,
  sourceId,
  facts,
  task = false,
}: {
  action: AutomationAction;
  trigger: AutomationEventType;
  sourceId: string;
  facts: AutomationRunFacts | undefined;
  task?: boolean;
}) {
  if (action.kind !== 'dispatch-task' || !action.responsibility) return null;
  const { responsibility, budget } = action;
  const rows = [
    ['Team', responsibility.team],
    ['Accountable owner', facts?.ownerName ?? responsibility.owner.principalId],
    ['Reviewer', facts?.reviewerName ?? responsibility.reviewer.principalId],
    ['Trigger', triggers[trigger]],
    ['Source', sourceId],
    ...(!task ? [['Agent', action.agentId]] : []),
    ['Runs on', `This Station · Project ${action.projectId}`],
    ['Tool account', 'None · text only'],
    ...(!task
      ? [
          [
            'Budget',
            `${budget.maxTurns} turns · ${budget.maxTokens.toLocaleString()} tokens · ${budget.maxWallRuntimeMs / 1000} s`,
          ],
        ]
      : []),
    facts
      ? [
          task ? 'Limits at start' : 'Limits',
          `${facts.maxStartsPerHour} ${facts.maxStartsPerHour === 1 ? 'start' : 'starts'} per hour · ${facts.maxActivePerRule} at once per rule · ${facts.maxConcurrentActions} across Station`,
        ]
      : [
          'Access',
          'Station could not verify both memberships. Check the rule before starting work.',
        ],
    [
      'Handoff',
      'The reviewer answers each question. Changed access blocks the Task.',
    ],
    ['Cancel', 'Stop the turn in chat or disable the rule.'],
  ];
  const details = rows.map(([label, value]) => (
    <div key={label} className={task ? 'task-workspace__detail' : undefined}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  ));
  return task ? details : <dl className="automations__team">{details}</dl>;
}
