import { INTERACTIVE_APPROVAL_ENGINES } from '@kontourai/station-contracts/account-preferences';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { InfoTip } from '../../components/InfoTip';
import { InlineLink } from '../../components/InlineLink';
import { PageSection } from '../../components/PageSection';
import type { AgentData } from '../../contexts/AgentsContext';
import { useUiMessages } from '../../i18n/UiMessages';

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
  const text = useUiMessages();
  const [target, setTarget] = useState('');
  return (
    <PageSection
      id="permission-exceptions"
      headingAs="h4"
      title={
        <>
          Exceptions{' '}
          <InfoTip label="Exceptions">
            A different mode for one engine, project or agent.
          </InfoTip>
        </>
      }
    >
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
      {exceptions.length ? (
        <table className="permissions-settings__exceptions">
          <thead>
            <tr>
              <th scope="col">Level</th>
              <th scope="col">Applies to</th>
              <th scope="col">Mode</th>
              <th scope="col">Edited in</th>
            </tr>
          </thead>
          <tbody>
            {exceptions.map(({ id, level, name, mode, editor, to }) => (
              <tr key={`${level}:${id}`}>
                <td>{text(level)}</td>
                <td>
                  <bdi>{name}</bdi>
                </td>
                <td>{text(mode)}</td>
                <td>
                  <InlineLink to={to} label={`${text(editor)} for ${name}`}>
                    {text(editor)}
                  </InlineLink>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>Default modes apply.</p>
      )}
    </PageSection>
  );
}
