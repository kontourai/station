import { agentOwnershipFinding } from '@kontourai/station-contracts/project-reference-integrity';
import { Select } from '@kontourai/ui/react';
import { InfoTip } from '../../components/InfoTip';
import type { AgentEditorFormProps } from './types';

export function AgentEditorProjectOwnership({
  form,
  setForm,
  locked,
  projects,
}: Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked'> & {
  projects: Array<{ slug: string; name: string }>;
}) {
  const isOrphan =
    !!form.project &&
    !projects.some((project) => project.slug === form.project);
  const ownershipFinding = form.project
    ? agentOwnershipFinding(
        form.project,
        new Set(projects.map((project) => project.slug)),
      )
    : undefined;

  return (
    <>
      <div className="editor-field">
        <div className="editor-label-row">
          <label className="editor-label" htmlFor="ae-project">
            Belongs to project
          </label>
          <InfoTip label="Belongs to project">
            An agent owned by a Project is available only inside that Project.
          </InfoTip>
        </div>
        <Select
          id="ae-project"
          value={form.project}
          disabled={locked}
          onChange={(event) => {
            const project = event.target.value;
            setForm((current) => ({ ...current, project }));
          }}
        >
          <option value="">Global</option>
          {projects.map((project) => (
            <option key={project.slug} value={project.slug}>
              {project.name}
            </option>
          ))}
          {isOrphan && (
            <option value={form.project}>{`${form.project} (missing)`}</option>
          )}
        </Select>
      </div>
      {ownershipFinding && (
        <div className="agent-editor__capability-banner" role="status">
          {ownershipFinding.message} Assign it to an existing project or make it
          global.
        </div>
      )}
    </>
  );
}
