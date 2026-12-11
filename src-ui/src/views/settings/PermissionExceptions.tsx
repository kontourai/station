import { INTERACTIVE_APPROVAL_ENGINES } from '@kontourai/station-contracts/account-preferences';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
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
  connectedEngines,
  readOnly = false,
}: {
  exceptions: readonly PermissionException[];
  projects: readonly ProjectMetadata[];
  agents: readonly AgentData[];
  connectedEngines: ReadonlySet<string>;
  readOnly?: boolean;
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
        <p>Default modes apply.</p>
      )}
      {!readOnly && (
        <div className="permissions-settings__choices">
          <Select
            aria-label="Add exception"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          >
            <option value="">Add exception…</option>
            <optgroup label="Engines">
              {INTERACTIVE_APPROVAL_ENGINES.filter(
                (id) =>
                  id === 'codex' || id === 'claude' || connectedEngines.has(id),
              ).map((id) => (
                <option
                  key={id}
                  value={`/settings?view=account-preferences&highlight=personal-${id}-approval`}
                >
                  {engineDisplayLabel(id) ?? id}
                </option>
              ))}
            </optgroup>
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
                <option
                  key={slug}
                  value={`/agents/${encodeURIComponent(slug)}`}
                >
                  {name}
                </option>
              ))}
            </optgroup>
          </Select>
          {target && <InlineLink to={target}>Open settings</InlineLink>}
        </div>
      )}
    </PageSection>
  );
}
