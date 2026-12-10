import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { InfoTip } from '../../components/InfoTip';
import { InlineLink } from '../../components/InlineLink';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import type { AgentData } from '../../contexts/AgentsContext';

export interface PermissionException {
  id: string;
  level: 'Engine' | 'Project' | 'Agent';
  name: string;
  mode: string;
  editor: string;
  to: string;
}

export function PermissionExceptions({
  exceptions,
  projects,
  agents,
}: {
  exceptions: readonly PermissionException[];
  projects: readonly ProjectMetadata[];
  agents: readonly AgentData[];
}) {
  const [target, setTarget] = useState('');
  return (
    <PageSection
      id="permission-exceptions"
      headingAs="h4"
      title={
        <>
          Exceptions{' '}
          <InfoTip label="Exceptions">
            Set a mode for one engine, Project or Agent.
          </InfoTip>
        </>
      }
    >
      {exceptions.length ? (
        exceptions.map(({ id, level, name, mode, editor, to }) => (
          <PageRow
            key={`${level}:${id}`}
            label={name}
            description={level}
            status={mode}
            control={
              <InlineLink to={to} label={`${editor} for ${name}`}>
                {editor}
              </InlineLink>
            }
          />
        ))
      ) : (
        <p>No exceptions set.</p>
      )}
      <div className="permissions-settings__choices">
        <Select
          aria-label="Add exception"
          value={target}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="">Add exception…</option>
          <option value="/settings?view=account-preferences&highlight=personal-codex-approval">
            Engine
          </option>
          <optgroup label="Projects">
            {projects.map(({ slug, name }) => (
              <option
                key={slug}
                value={`/projects/${encodeURIComponent(slug)}/settings?section=new-chat`}
              >
                {name}
              </option>
            ))}
          </optgroup>
          <optgroup label="Agents">
            {agents.map(({ slug, name }) => (
              <option key={slug} value={`/agents/${encodeURIComponent(slug)}`}>
                {name}
              </option>
            ))}
          </optgroup>
        </Select>
        {target && <InlineLink to={target}>Open settings</InlineLink>}
      </div>
    </PageSection>
  );
}
