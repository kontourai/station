import { PULL_REQUEST_FEEDBACK_PREVIEW_ID } from '@kontourai/station-contracts/pull-request-feedback';
import {
  DEFAULT_PULL_REQUEST_FIX_ATTEMPTS,
  MAX_PULL_REQUEST_FIX_ATTEMPTS,
  type ProjectPullRequestWatchSettings,
} from '@kontourai/station-contracts/pull-request-watch';
import { Select } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import { PageRow } from '../../components/PageRow';
import { Toggle } from '../../components/Toggle';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

const ATTEMPT_CHOICES = Array.from(
  { length: MAX_PULL_REQUEST_FIX_ATTEMPTS },
  (_, index) => index + 1,
);

/**
 * Whether this Project's Tasks watch the pull requests they keep (#5066).
 * A Task's own choice overrides the Project draft's default.
 */
export function PullRequestWatchSection({
  value,
  onChange,
  children,
}: {
  value: ProjectPullRequestWatchSettings | undefined;
  onChange(value: ProjectPullRequestWatchSettings): void;
  children?: ReactNode;
}) {
  const preview = useSurfaceVisibilityFlags().has(
    PULL_REQUEST_FEEDBACK_PREVIEW_ID,
  );
  const current: ProjectPullRequestWatchSettings = value ?? {
    enabled: false,
    maxFixAttempts: DEFAULT_PULL_REQUEST_FIX_ATTEMPTS,
  };
  const disabled = !preview;
  return (
    <>
      {!preview && (
        <p>
          Turn on Pull request agent feedback in Settings → Feature previews to
          use this.
        </p>
      )}
      <PageRow
        label="Watch Task pull requests"
        description="Send failing checks and review comments to the Task's agent. Each Task can override this."
        control={
          <Toggle
            id="project-pull-request-watch"
            label="Watch Task pull requests"
            checked={current.enabled}
            disabled={disabled}
            onChange={(enabled) => onChange({ ...current, enabled })}
          />
        }
      />
      <PageRow
        label="Fix attempts"
        description="Pause for you after this many attempts to fix failing checks."
        control={
          <Select
            id="project-pull-request-fix-attempts"
            className="editor-input"
            aria-label="Fix attempts"
            value={current.maxFixAttempts}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...current,
                maxFixAttempts: Number(event.target.value),
              })
            }
          >
            {ATTEMPT_CHOICES.map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </Select>
        }
      />
      {children}
    </>
  );
}
