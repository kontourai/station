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
import { InfoGlyph, LockGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { formatDateTime, messageTime } from '../../utils/relativeTime';
import '../../components/detail-layout.css';

export function TaskAcceptance({
  view,
  disabled,
  onRun,
}: {
  view: TaskCodeReviewView;
  disabled: boolean;
  onRun(check: NonNullable<TaskCodeReviewRequest['check']>): void;
}) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<number[]>([]);
  const id = useId();
  const { requirements, requirementsUnavailable, workspace } = view;
  if (!requirements && !requirementsUnavailable) return null;
  const reason = workspace.dirty
    ? 'Commit all changes first.'
    : requirementsUnavailable;
  return (
    <>
      <DisclosureToggle
        expanded={open}
        controls={id}
        onToggle={() => setOpen(!open)}
      >
        Check requirements
      </DisclosureToggle>
      {open && (
        <div id={id} className="task-code-review__request">
          {reason ? (
            <p>{reason}</p>
          ) : (
            requirements && (
              <>
                <p className="detail-meta">
                  <LockGlyph />
                  Read-only · Local commands ·{' '}
                  <code title={workspace.headSha}>
                    {workspace.headSha?.slice(0, 8)}
                  </code>
                </p>
                <div className="task-code-review__choices">
                  {requirements.items.map(({ line, text }) => (
                    <Checkbox
                      key={line}
                      className="task-code-review__requirement"
                      label={
                        <>
                          <span>{text}</span>
                          <span className="task-code-review__line">
                            Line {line}
                          </span>
                        </>
                      }
                      checked={lines.includes(line)}
                      disabled={
                        disabled || (lines.length >= 8 && !lines.includes(line))
                      }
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
                <p className="task-code-review__note">
                  Selected lines go to a fresh reviewer and stay in this
                  repository. Charges may apply.
                </p>
                <ActionRow
                  align="end"
                  secondary={
                    <span className="task-code-review__note" role="status">
                      {lines.length} selected · 8 max
                    </span>
                  }
                  overflowLabel="More requirement actions"
                  primary={
                    <Button
                      disabled={disabled || !lines.length}
                      onClick={() =>
                        onRun({ revision: requirements.revision, lines })
                      }
                    >
                      Run check
                    </Button>
                  }
                />
              </>
            )
          )}
        </div>
      )}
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
  const observed = check.items.filter(
    ({ observation }) => observation?.outcome === 'observed',
  ).length;
  const stale =
    entry.freshness !== 'same-revision' ||
    entry.requirementsFreshness !== 'unchanged';
  const allObserved = !incomplete && !stale && observed === check.items.length;
  return (
    <>
      <span className="task-requirements__label">
        <span>Requirement check</span>
        <StatusChip tone={allObserved ? 'neutral' : 'caution'}>
          {incomplete
            ? 'Incomplete'
            : stale
              ? 'Recheck'
              : `${observed}/${check.items.length} observed`}
        </StatusChip>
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
  observed: { label: 'Observed', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'negative' },
  unverified: { label: 'Unverified', tone: 'caution' },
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
