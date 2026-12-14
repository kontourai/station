import type {
  AutomationAction,
  AutomationEventType,
  AutomationTaskMandate,
} from '@kontourai/station-contracts/automation';

const triggers: Record<AutomationEventType, string> = {
  'github.workflow_run.completed': 'Workflow completed',
  'github.issue.opened': 'Issue opened',
  'github.pull_request.opened': 'Pull request opened',
};

export function AutomationTeamDetails({
  action,
  trigger,
  sourceId,
  facts,
  task = false,
}: {
  action: AutomationAction;
  trigger: AutomationEventType;
  sourceId: string;
  facts: AutomationTaskMandate['teamRun'];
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
