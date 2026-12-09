import {
  type AutomationTaskMandate,
  GITHUB_NEW_ITEM_EVENTS,
  isGitHubNewItemEventType,
  isOutsideGitHubAuthor,
} from '@kontourai/station-contracts/automation';
import { StatusChip } from '../../components/StatusChip';

/**
 * #5869: what a Task started by a new issue or pull request rule shows in
 * place of a workflow run's fields: the item's number, its link and its
 * author association, and for a pull request whether it is a draft and
 * whether it comes from a fork. Only allow-listed event fields are read;
 * the item's title and body never reach this view.
 */

/** Whether the item's author is outside the repository. */
export function automationOutsideAuthor(
  mandate: AutomationTaskMandate,
): boolean {
  const { type, fields } = mandate.event;
  return (
    isGitHubNewItemEventType(type) &&
    isOutsideGitHubAuthor(fields[GITHUB_NEW_ITEM_EVENTS[type].associationField])
  );
}

/**
 * The marker for a run started by someone outside the repository: its chat
 * read their text, so a person approves each of the Agent's tool calls.
 */
export function AutomationOutsideAuthorNote() {
  return (
    <p
      className="task-workspace__work-item-note"
      data-testid="automation-outside-author"
    >
      <StatusChip tone="caution">Untrusted content</StatusChip> Opened by
      someone outside the repository. You approve each of the Agent’s tool
      calls.
    </p>
  );
}

const ASSOCIATION_WORDS: Readonly<Record<string, string>> = {
  OWNER: 'Owner',
  MEMBER: 'Member',
  COLLABORATOR: 'Collaborator',
  CONTRIBUTOR: 'Contributor (outside)',
  FIRST_TIME_CONTRIBUTOR: 'First-time contributor (outside)',
  FIRST_TIMER: 'First-time GitHub user (outside)',
  NONE: 'No association (outside)',
  MANNEQUIN: 'Placeholder account (outside)',
};

export type AutomationItemRow = Readonly<{
  label: string;
  value?: string;
  /** A link row: `href` is its GitHub address, when it is one. */
  link?: true;
  href?: string;
}>;

const yesNo = (value: string | undefined) =>
  value === 'true' ? 'Yes' : value === 'false' ? 'No' : undefined;

/** The new item's rows; none for a workflow-run Task. */
export function automationItemRows(
  mandate: AutomationTaskMandate,
): AutomationItemRow[] | undefined {
  const { type, fields } = mandate.event;
  if (!isGitHubNewItemEventType(type)) return undefined;
  const { resource, associationField } = GITHUB_NEW_ITEM_EVENTS[type];
  const pull = resource === 'pull_request';
  const noun = pull ? 'Pull request' : 'Issue';
  const number = fields[`${resource}.number`];
  const url = fields[`${resource}.html_url`];
  const association = fields[associationField];
  return [
    { label: 'Repository', value: fields.repository },
    { label: noun, value: number ? `#${number}` : undefined },
    {
      label: `${noun} link`,
      link: true,
      ...(url?.startsWith('https://github.com/') ? { href: url } : {}),
    },
    {
      label: 'Author',
      value: association
        ? (ASSOCIATION_WORDS[association] ?? association)
        : undefined,
    },
    ...(pull
      ? [
          { label: 'Draft', value: yesNo(fields['pull_request.draft']) },
          {
            label: 'From a fork',
            value: yesNo(fields['pull_request.cross_repository']),
          },
        ]
      : []),
  ];
}
