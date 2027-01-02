import type {
  TaskCodeReviewEntry,
  TaskCodeReviewRequest,
  TaskCodeReviewView,
} from '@kontourai/station-contracts/task-review';
import { Checkbox } from '@kontourai/ui/react';
import { type ReactNode, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InfoGlyph, LockGlyph, PlayGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { formatDateTime, messageTime } from '../../utils/relativeTime';
import '../../components/detail-layout.css';

export function TaskAcceptance({
  view,
  reviewer,
  disabled,
  pending,
  onRun,
}: {
  view: TaskCodeReviewView;
  reviewer: ReactNode;
  disabled: boolean;
  pending: boolean;
  onRun(check: NonNullable<TaskCodeReviewRequest['check']>): void;
}) {
  const [details, setDetails] = useState(false);
  const [lines, setLines] = useState<number[]>([]);
  const id = useId();
  const { requirements, requirementsUnavailable, workspace } = view;
  if (!requirements) return <p>{requirementsUnavailable}</p>;
  if (workspace.dirty) return <p>Commit all changes first.</p>;
  return (
    <>
      <div className="task-code-review__choices">
        {requirements.items.map(({ line, text }) => (
          <Checkbox
            key={line}
            className="task-code-review__requirement"
            label={
              <>
                <span>{text}</span>
                <span className="task-code-review__line">Line {line}</span>
              </>
            }
            checked={lines.includes(line)}
            disabled={pending || (lines.length >= 8 && !lines.includes(line))}
            onChange={(event) =>
              setLines(
                event.target.checked
                  ? [...lines, line].sort((a, b) => a - b)
                  : lines.filter((i) => i !== line),
              )
            }
          />
        ))}
      </div>
      <div className="detail-heading">
        <DisclosureToggle
          expanded={details}
          controls={id}
          onToggle={() => setDetails(!details)}
        >
          How checks run
        </DisclosureToggle>
        <span className="task-code-review__note" role="status">
          {lines.length} selected · 8 max
        </span>
      </div>
      {details && (
        <div id={id} className="task-requirements__details">
          <span className="detail-meta">
            <LockGlyph />
            Read-only · Local commands
          </span>
          <p>
            A fresh reviewer runs local commands on a copy of this commit.
            Selected lines and results stay in the repository.
          </p>
          <p>
            Head commit <code>{workspace.headSha}</code>
          </p>
          <p>
            Plan revision <code>{requirements.revision}</code>
          </p>
        </div>
      )}
      <div className="task-code-review__controls">
        {reviewer}
        <ActionRow
          overflowLabel="More requirement actions"
          primary={
            <Button
              disabled={disabled || !lines.length}
              pending={pending}
              pendingLabel="Requesting check…"
              onClick={() => onRun({ revision: requirements.revision, lines })}
            >
              <PlayGlyph /> Run check
            </Button>
          }
        />
      </div>
      <p className="task-code-review__note">
        Selected lines go to the reviewer. Charges may apply.
      </p>
    </>
  );
}

type RequirementCheck = NonNullable<TaskCodeReviewEntry['check']>;

export function RequirementCheckLabel({
  check,
  entry,
  incomplete,
}: {
  check: RequirementCheck;
  entry: TaskCodeReviewEntry;
  incomplete: boolean;
}) {
  const passed = check.items.filter(
    ({ observation }) => observation?.outcome === 'observed',
  ).length;
  const stale =
    entry.freshness !== 'same-revision' ||
    entry.requirementsFreshness !== 'unchanged';
  const failed = check.items.filter(
    ({ observation }) => observation?.outcome === 'failed',
  ).length;
  const unchecked = check.items.length - passed - failed;
  return (
    <>
      <span className="task-requirements__label">
        {incomplete || stale ? (
          <>
            <span>Requirement check</span>
            <StatusChip tone="caution">
              {incomplete ? 'Incomplete' : 'Recheck'}
            </StatusChip>
          </>
        ) : (
          <>
            <span className="sr-only">Requirement check</span>
            {failed > 0 && (
              <StatusChip tone="negative">{failed} failed</StatusChip>
            )}
            {passed > 0 && (
              <StatusChip tone="neutral">{passed} passed</StatusChip>
            )}
            {unchecked > 0 && (
              <StatusChip tone="caution">{unchecked} not checked</StatusChip>
            )}
          </>
        )}
      </span>
      <span className="task-requirements__meta">
        {entry.reviewers.map(({ name }) => name).join(', ') ||
          'Independent reviewer'}{' '}
        ·{' '}
        <time
          dateTime={entry.startedAt}
          title={`Requested ${formatDateTime(entry.startedAt)}`}
        >
          {messageTime(Date.parse(entry.startedAt), Date.now())}
        </time>
      </span>
    </>
  );
}

const outcomes = {
  observed: { label: 'Passed', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'negative' },
  unverified: { label: 'Not checked', tone: 'caution' },
} as const;

export function RequirementObservations({
  check,
  children,
}: {
  check: RequirementCheck;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="task-requirements detail-controls">
      <ul aria-label="Requirement results">
        {check.items.map(({ line, text, observation }) => {
          const status = outcomes[observation?.outcome ?? 'unverified'];
          return (
            <li key={line}>
              <div className="task-requirements__result">
                <strong>{text}</strong>
                <StatusChip tone={status.tone}>{status.label}</StatusChip>
              </div>
              <div className="task-requirements__meta">
                Line {line} ·{' '}
                <span>
                  {observation?.detail ??
                    'The reviewer did not return a complete report.'}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="detail-meta">
        <InfoGlyph />
        Reviewer report only. No build verification or approval.
      </p>
      <DisclosureToggle
        expanded={open}
        controls={id}
        onToggle={() => setOpen(!open)}
      >
        Commands and revisions
      </DisclosureToggle>
      {open && (
        <div id={id} className="task-requirements__details">
          <strong>Read-only check of committed changes</strong>
          {check.items.map(({ line, observation }) =>
            observation && 'command' in observation ? (
              <p key={line}>
                Line {line} · <code>{observation.command}</code>
              </p>
            ) : null,
          )}
          <p>
            Plan revision <code>{check.revision}</code>
          </p>
          {children}
        </div>
      )}
    </div>
  );
}
