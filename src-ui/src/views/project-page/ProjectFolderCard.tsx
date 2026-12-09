import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { resolveWorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { Tag } from '../../components/Tag';
import { useConfig } from '../../contexts/ConfigContext';
import type { useGitStatus } from '../../hooks/useGitStatus';

export function ProjectFolderCard({
  project,
  status,
  onChange,
}: {
  project: ProjectConfig;
  status: ReturnType<typeof useGitStatus>['data'];
  onChange: () => void;
}) {
  const config = useConfig();
  const mode =
    config || project.defaultWorkspaceIsolation
      ? resolveWorkspaceIsolationMode(
          project.defaultWorkspaceIsolation,
          config?.defaultWorkspaceIsolation,
        )
      : undefined;
  const changes = status?.isRepo ? status.changes.length : undefined;
  return (
    <PageSection
      title="Folder"
      region
      actions={
        <Button variant="ghost" onClick={onChange}>
          Change
        </Button>
      }
    >
      <dl className="page-facts project-overview__facts">
        <dt>Path</dt>
        <dd>{project.workingDirectory || 'Choose a folder'}</dd>
        {status?.isRepo && status.branch && (
          <>
            <dt>Branch</dt>
            <dd>
              <Tag>{status.branch}</Tag>
            </dd>
          </>
        )}
        {changes !== undefined && (
          <>
            <dt>Changes</dt>
            <dd>
              {changes === 0
                ? 'No changes'
                : `${changes} ${changes === 1 ? 'file' : 'files'} changed`}
            </dd>
          </>
        )}
        {mode && (
          <>
            <dt>Chats use</dt>
            <dd>
              {mode === 'worktree'
                ? 'A fresh git worktree'
                : 'The current checkout'}
            </dd>
          </>
        )}
      </dl>
    </PageSection>
  );
}
