import type {
  TaskCodeReviewEntry,
  TaskCodeReviewRequest,
  TaskCodeReviewView,
} from '@kontourai/station-contracts/task-review';
import { Checkbox } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { StatusChip } from '../../components/StatusChip';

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
                <p>
                  A fresh reviewer will try local commands in a read-only copy
                  of commit <code>{workspace.headSha}</code>.
                </p>
                <p>
                  Choose up to eight plan lines to send to the reviewer and save
                  in this repository. Provider charges may apply.
                </p>
                {requirements.items.map(({ line, text }) => (
                  <Checkbox
                    key={line}
                    className="task-code-review__requirement"
                    label={`Line ${line} · ${text}`}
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
                <ActionRow
                  overflowLabel="More requirement actions"
                  primary={
                    <Button
                      className="task-code-review__run"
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

export function RequirementObservations({
  check,
}: {
  check: NonNullable<TaskCodeReviewEntry['check']>;
}) {
  return (
    <>
      <p>
        The reviewer reports what it tried. Station did not verify a running
        build or approve the change.
      </p>
      <p>
        Plan revision <code>{check.revision}</code>
      </p>
      <ul className="task-requirements">
        {check.items.map(({ line, text, observation }) => (
          <li key={line}>
            <p>
              Line {line} · {text}
            </p>
            <StatusChip
              tone={observation?.outcome === 'observed' ? 'neutral' : 'caution'}
            >
              {observation?.outcome === 'observed'
                ? 'Observed'
                : observation?.outcome === 'failed'
                  ? 'Failed'
                  : 'Unverified'}
            </StatusChip>
            {observation && 'command' in observation && (
              <p>
                <code>{observation.command}</code>
              </p>
            )}
            <p>
              {observation?.detail ??
                'The reviewer did not return a complete report.'}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
