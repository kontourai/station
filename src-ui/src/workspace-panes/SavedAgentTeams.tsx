import {
  PROJECT_AGENT_TEAM_LIMIT,
  type ProjectAgentTeam,
  type ProjectAgentTeamMember,
} from '@kontourai/station-contracts/agent-stewardship';
import {
  type ToolLibraryClient,
  useProjectAgentTeams,
  useToolLibraryChange,
} from '@kontourai/station-sdk/tool-library';
import { Field } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../components/Button';
import { SearchableChoice } from '../components/SearchableChoice';
import { ErrorState } from '../components/state';
import { describeStationFailure } from '../utils/stationFailure';

/** Teams saved for the Project. Choosing one only fills the selection below. */
export function SavedAgentTeams({
  client,
  projectSlug,
  identity,
  picks,
  valid,
  onChoose,
}: {
  client: ToolLibraryClient;
  projectSlug: string;
  identity?: { principalId: string; projectId: string };
  picks: readonly ProjectAgentTeamMember[];
  /** Every selected Agent is present with its reviewed setup. */
  valid: boolean;
  onChoose(members: readonly ProjectAgentTeamMember[]): void;
}) {
  const id = useId();
  const saved = useProjectAgentTeams(client, projectSlug);
  const change = useToolLibraryChange(client);
  const [teamId, setTeamId] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const teams = saved.data?.teams ?? [];
  const team = teams.find((row) => row.id === teamId);
  const path = `/projects/${encodeURIComponent(projectSlug)}/teams`;

  function choose(next: ProjectAgentTeam | undefined) {
    setTeamId(next?.id ?? '');
    setName(next?.name ?? '');
    setNotice(
      next?.hiddenMembers
        ? `${next.hiddenMembers} ${next.hiddenMembers === 1 ? 'member isn’t' : 'members aren’t'} visible to you and won’t be invited.`
        : '',
    );
    if (next) onChoose(next.members);
  }
  async function write(method: 'POST' | 'DELETE') {
    if (!identity) return;
    setNotice('');
    const intent = {
      projectId: identity.projectId,
      expectedActor: identity.principalId,
      expectedRevision: team?.revision ?? 0,
    };
    try {
      if (method === 'DELETE') {
        await change.mutateAsync({
          path: `${path}/${teamId}`,
          method,
          body: intent,
        });
        setTeamId('');
        setName('');
        setNotice('Team removed.');
        return;
      }
      await change.mutateAsync({
        path,
        method,
        body: {
          ...intent,
          ...(team ? { id: team.id } : {}),
          name: name.trim(),
          members: picks,
        },
      });
      const fresh = await saved.refetch();
      setTeamId(
        fresh.data?.teams.find((row) => row.name === name.trim())?.id ?? '',
      );
      setNotice('Team saved for this Project.');
    } catch (error) {
      setNotice(describeStationFailure(error).body);
    }
  }

  if (saved.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load saved teams"
        action={<Button onClick={() => void saved.refetch()}>Retry</Button>}
      />
    );
  if (!saved.data) return null;
  // Saving over a team with members this person can't see would drop them.
  const editable =
    saved.data.canEdit &&
    !!identity &&
    !team?.hiddenMembers &&
    (!!team || teams.length < PROJECT_AGENT_TEAM_LIMIT);
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {teams.length > 0 && (
        <Field label="Saved team" htmlFor={`${id}-team`}>
          <SearchableChoice
            id={`${id}-team`}
            label="Saved team"
            noun="teams"
            value={teamId}
            options={[
              { id: '', label: 'Choose agents myself' },
              ...teams.map((row) => ({ id: row.id, label: row.name })),
            ]}
            onChange={(next) => choose(teams.find((row) => row.id === next))}
          />
        </Field>
      )}
      {editable && picks.length > 0 && (
        <details className="task-team__editor">
          <summary>{team ? 'Edit this team' : 'Save as a team'}</summary>
          <Field label="Team name" htmlFor={`${id}-name`}>
            <input
              className="control control--input"
              id={`${id}-name`}
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <div className="task-team__save">
            <Button
              pending={change.isPending}
              disabled={!name.trim() || !valid}
              onClick={() => void write('POST')}
            >
              Save team
            </Button>
            {team && (
              <Button
                variant="ghost"
                disabled={change.isPending}
                onClick={() => void write('DELETE')}
              >
                Remove team
              </Button>
            )}
          </div>
        </details>
      )}
    </>
  );
}
