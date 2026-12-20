import { PageSection } from '../../components/PageSection';
import { Empty } from '../../components/state';
import { AgentFeedbackDefaultsSection } from './AgentFeedbackDefaultsSection';
import { PullRequestWatchSection } from './PullRequestWatchSection';
import type {
  AgentFeedbackSwitches,
  useAgentFeedbackDefaults,
} from './pull-request-settings-queries';
import type { ProjectForm, SetProjectField } from './types';

export default function ProjectPullRequestSettings({
  available,
  watch,
  setField,
  feedback,
  defaults,
  onFeedbackChange,
}: {
  available: boolean;
  watch: ProjectForm['pullRequestWatch'];
  setField: SetProjectField;
  feedback?: AgentFeedbackSwitches;
  defaults?: ReturnType<typeof useAgentFeedbackDefaults>;
  onFeedbackChange(value: AgentFeedbackSwitches): void;
}) {
  return (
    <PageSection
      title="Pull requests"
      description={
        available
          ? 'Tasks push fixes and report when ready. You decide when to merge.'
          : undefined
      }
    >
      {available ? (
        <PullRequestWatchSection
          value={watch}
          onChange={(value) => setField('pullRequestWatch', value)}
        >
          {defaults && (
            <AgentFeedbackDefaultsSection
              defaults={defaults}
              draft={feedback}
              onChange={onFeedbackChange}
            />
          )}
        </PullRequestWatchSection>
      ) : (
        <Empty
          variant="compact"
          label="Automatic feedback is unavailable here"
          description="Saved settings are kept."
        />
      )}
    </PageSection>
  );
}
