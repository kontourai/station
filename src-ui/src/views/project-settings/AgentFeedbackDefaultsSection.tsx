import { PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID } from '@kontourai/station-contracts/pull-request-feedback';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { PageSectionGroup } from '../../components/PageSection';
import { ErrorState, Skeleton } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { userFacingErrorMessage } from '../../utils/errorText';
import './AgentFeedbackDefaultsSection.css';

import type {
  AgentFeedbackSwitches,
  useAgentFeedbackDefaults,
} from './pull-request-settings-queries';

const SWITCHES: Array<{
  key: 'fixFailingChecks' | 'addressReviewComments' | 'reviewEachHead';
  label: string;
  description: string;
}> = [
  {
    key: 'fixFailingChecks',
    label: 'Fix failing checks automatically',
    description:
      "Sends failing checks and merge conflicts to the Task's agent.",
  },
  {
    key: 'addressReviewComments',
    label: 'Address review comments automatically',
    description:
      "Sends unresolved review threads and change requests to the Task's agent.",
  },
  {
    key: 'reviewEachHead',
    label: 'Review each new head',
    description:
      "Station's Codex reviewers read each push; you choose what reaches the agent.",
  },
];

/** "3 pull requests still get feedback. Turn them off from each chat." */
function stillOnLine(count: number): string {
  return count === 1
    ? '1 pull request still gets feedback. Turn it off from its chat.'
    : `${count} pull requests still get feedback. Turn them off from each chat.`;
}

export function AgentFeedbackDefaultsSection({
  defaults,
  draft,
  onChange,
}: {
  defaults: ReturnType<typeof useAgentFeedbackDefaults>;
  draft: AgentFeedbackSwitches | undefined;
  onChange: (switches: AgentFeedbackSwitches) => void;
}) {
  const headReview = useSurfaceVisibilityFlags().has(
    PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID,
  );
  const data = defaults.data;
  const settings = draft ?? data?.settings;
  const on =
    settings &&
    (settings.fixFailingChecks ||
      settings.addressReviewComments ||
      (headReview && settings.reviewEachHead));
  const switches = SWITCHES.filter(
    (entry) => headReview || entry.key !== 'reviewEachHead',
  );

  return (
    <PageSectionGroup
      title="Other Task pull requests"
      description="Automatically send feedback for new pull requests from Task branches."
    >
      {defaults.isPending ? (
        <Skeleton variant="block" />
      ) : defaults.isError || !data || !settings ? (
        <ErrorState
          variant="compact"
          title="Couldn't load agent feedback defaults"
          description={
            defaults.error ? userFacingErrorMessage(defaults.error) : undefined
          }
          action={
            <Button onClick={() => void defaults.refetch()}>Retry</Button>
          }
        />
      ) : (
        <>
          {switches.map((entry) => (
            <PageRow
              key={entry.key}
              title={entry.label}
              description={entry.description}
              control={
                <Toggle
                  checked={settings[entry.key] ?? false}
                  label={entry.label}
                  disabled={!data.canChange}
                  onChange={(checked) =>
                    onChange({
                      fixFailingChecks: settings.fixFailingChecks,
                      addressReviewComments: settings.addressReviewComments,
                      ...(headReview
                        ? { reviewEachHead: settings.reviewEachHead }
                        : {}),
                      [entry.key]: checked,
                    })
                  }
                />
              }
            />
          ))}
          {on && (
            <p className="agent-feedback-defaults__note">
              Existing pull requests keep their settings.
            </p>
          )}
          {!on && data.stillOn > 0 && (
            <p className="agent-feedback-defaults__note">
              {stillOnLine(data.stillOn)}
            </p>
          )}
          {!data.canChange && (
            <p className="agent-feedback-defaults__note">
              Only this Station's owner can change these.
            </p>
          )}
        </>
      )}
    </PageSectionGroup>
  );
}
