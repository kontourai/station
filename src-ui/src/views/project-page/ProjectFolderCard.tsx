import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { resolveWorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { Tag } from '../../components/Tag';
import { useConfig } from '../../contexts/ConfigContext';
import type { useGitStatus } from '../../hooks/useGitStatus';
import { workspaceModeCopy } from '../../lib/workspace-mode-copy';
import { branchHeading, branchLabel } from '../../utils/branchLabel';

export function ProjectFolderCard({
  project,
  status,
  statusPending = false,
  onChange,
}: {
  project: ProjectConfig;
  status: ReturnType<typeof useGitStatus>['data'];
  /** Git status is still being read: its rows hold their place. */
  statusPending?: boolean;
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
        {/* The branch and changes rows arrived with the git read and pushed
            Chats use and the cards below down; while it is out they hold
            their lines. */}
        {statusPending && !status && (
          <>
            <dt>Branch</dt>
            <dd>
              <Tag className="project-overview__pending">Checking</Tag>
            </dd>
            <dt>Changes</dt>
            <dd className="project-overview__pending">Checking</dd>
          </>
        )}
        {status?.isRepo && branchLabel(status) && (
          <>
            <dt>{branchHeading(status)}</dt>
            <dd>
              <Tag>{branchLabel(status)}</Tag>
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
            <dd>{workspaceModeCopy[mode].short}</dd>
          </>
        )}
      </dl>
    </PageSection>
  );
}
