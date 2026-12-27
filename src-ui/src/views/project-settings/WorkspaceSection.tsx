import type { PullRequestClientContext } from '@kontourai/station-contracts/pull-request-provider';
import '@kontourai/station-sdk/choice-tile.css';
import { EnvironmentPicker } from '../../components/EnvironmentPicker';
import { NO_COPIES_WITH_JJ } from '../../components/modals/new-chat-modal-utils';
import { PageSection } from '../../components/PageSection';
import { PathAutocomplete } from '../../components/PathAutocomplete';
import { useConfig } from '../../contexts/ConfigContext';
import { useGitStatus } from '../../hooks/useGitStatus';
import {
  stationWorkspaceModeLabel,
  workspaceModeCopy,
} from '../../lib/workspace-mode-copy';
import { branchPhrase } from '../../utils/branchLabel';
import { ProjectCheckoutFreshnessNotice } from './ProjectCheckoutFreshnessNotice';
import { ProjectKeptWorktrees } from './ProjectKeptWorktrees';
import type { ProjectForm, SetProjectField } from './types';

export default function WorkspaceSection({
  slug,
  savedFolder,
  form,
  setField,
  repository,
  remoteDisplay,
}: {
  slug: string;
  savedFolder?: string;
  form: ProjectForm;
  setField: SetProjectField;
  repository?: PullRequestClientContext;
  remoteDisplay?: string;
}) {
  const config = useConfig();
  const git = useGitStatus(slug, savedFolder);
  const sameFolder =
    (savedFolder ?? '') === (form.workingDirectory ?? '').trim();
  const status = sameFolder ? git.data : undefined;
  // A folder that is away says nothing about whether it is a repository.
  const notARepository = status?.isRepo === false && !status.folderMissing;
  const remote = repository?.available
    ? [
        repository.host,
        repository.repository.owner,
        repository.repository.name,
      ].join('/')
    : remoteDisplay;
  const gitLine = status?.isRepo
    ? [
        branchPhrase(status),
        remote
          ? `Remote ${remote}`
          : status.remote === 'absent'
            ? 'No remote'
            : undefined,
      ]
        .filter(Boolean)
        .join(' · ')
    : notARepository
      ? 'This folder has no Git repository'
      : undefined;
  const noCopies = notARepository
    ? 'Separate copies need a Git repository.'
    : status?.isRepo && status.versionControl
      ? NO_COPIES_WITH_JJ
      : undefined;
  const options = [
    [
      'inherit',
      stationWorkspaceModeLabel(
        config?.defaultWorkspaceIsolation,
        config !== null,
      ),
      '',
    ],
    [
      'shared',
      workspaceModeCopy.shared.label,
      'Chats change the files in the project folder.',
    ],
    [
      'worktree',
      workspaceModeCopy.worktree.label,
      noCopies ?? 'Each chat works on its own branch in a separate copy.',
    ],
  ] as const;
  return (
    <>
      <PageSection title="Folder">
        <label className="sr-only" htmlFor="project-working-directory">
          Folder
        </label>
        <PathAutocomplete
          id="project-working-directory"
          autoFocus={false}
          suggestionsInitiallyOpen={false}
          value={form.workingDirectory ?? ''}
          onChange={(value) => setField('workingDirectory', value)}
          browsable
          browseLabel="Browse"
          className="editor-input path-autocomplete__input"
        />
        {gitLine && <p className="editor-hint">{gitLine}</p>}
        <ProjectCheckoutFreshnessNotice slug={slug} projectName={form.name} />
        <ProjectKeptWorktrees slug={slug} projectName={form.name} />
      </PageSection>
      <PageSection
        title="Computer"
        description="The computer that runs this project's chats and Tasks."
      >
        <EnvironmentPicker
          id="project-default-environment"
          label="Runs on"
          value={form.defaultEnvironment ?? { kind: 'current' }}
          onChange={(value) => setField('defaultEnvironment', value)}
        />
      </PageSection>
      <PageSection title="How chats use the folder">
        <div
          role="radiogroup"
          aria-label="How chats use the folder"
          className="project-settings__workspace-options"
        >
          {options.map(([mode, label, hint]) => (
            <label
              key={mode}
              className="project-settings__workspace-option choice-tile"
            >
              <input
                aria-labelledby={`project-workspace-${mode}-label`}
                aria-describedby={
                  hint ? `project-workspace-${mode}-hint` : undefined
                }
                type="radio"
                name="project-workspace-mode"
                checked={form.defaultWorkspaceIsolation === mode}
                disabled={mode === 'worktree' && noCopies !== undefined}
                onChange={() => setField('defaultWorkspaceIsolation', mode)}
              />
              <span>
                <span id={`project-workspace-${mode}-label`}>{label}</span>
                {hint && (
                  <span
                    className="editor-hint"
                    id={`project-workspace-${mode}-hint`}
                  >
                    {hint}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      </PageSection>
    </>
  );
}
