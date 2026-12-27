import type { AutomationEventType } from '@kontourai/station-contracts/automation';

/**
 * What a rule starts on, in the words a person reads. The one list for the
 * rules in Settings and for an automation's details in Settings and a Task;
 * a new event fails the build until it has words here.
 */
export const AUTOMATION_TRIGGER_LABELS: Readonly<
  Record<AutomationEventType, string>
> = {
  'github.workflow_run.completed': 'Workflow run',
  'github.check_suite.completed': 'Checks finished',
  'github.issue.opened': 'New issue',
  'github.pull_request.opened': 'New pull request',
  'github.pull_request.synchronize': 'Pull request updated',
  'github.pull_request.closed': 'Pull request closed',
  'github.pull_request.reopened': 'Pull request reopened',
  'github.pull_request.ready_for_review': 'Pull request ready for review',
};
