import type { ToolAttachmentResult } from '@kontourai/station-contracts/tool-library';
import { StationHttpError } from '@kontourai/station-sdk';
import {
  changeToolLibrary,
  useOwnToolAccess,
} from '@kontourai/station-sdk/tool-library';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Dialog } from '../../components/Dialog';
import { ErrorState, SkeletonList } from '../../components/state';
import { useAgents } from '../../contexts/AgentsContext';
import {
  StationToolLibraryProvider,
  useToolLibraryClient,
} from '../agent-editor/ToolLibraryContext';
import { engineSupportsToolAsk } from '../agent-editor/toolPosture';

export function GiveToAgentsPicker({
  source,
  onClose,
}: {
  source: { id: string; instanceId: string; name: string };
  onClose: () => void;
}) {
  return (
    <StationToolLibraryProvider>
      <Picker source={source} onClose={onClose} />
    </StationToolLibraryProvider>
  );
}

function Picker({ source, onClose }: Parameters<typeof GiveToAgentsPicker>[0]) {
  const client = useToolLibraryClient();
  const access = useOwnToolAccess(client);
  const agents = useAgents();
  const queryClient = useQueryClient();
  const pickerId = useId();
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const candidates = agents.filter(
    (agent) =>
      agent.slug !== 'station' &&
      !agent.engineDefault &&
      !agent.plugin &&
      (!agent.toolsConfig?.mcpServers?.includes(source.id) ||
        (agent.toolsConfig.mcpServerInstances?.[source.id] !== undefined &&
          agent.toolsConfig.mcpServerInstances[source.id] !==
            source.instanceId)),
  );
  const apply = useMutation({
    mutationFn: async () => {
      if (!access.data) throw new Error('Station access is unavailable.');
      const projects = new Map(
        access.data.projects.map((project) => [project.slug, project]),
      );
      const data = await changeToolLibrary<ToolAttachmentResult[]>(
        client,
        '/attachments',
        {
          expectedActor: access.data.principalId,
          source: { id: source.id, instanceId: source.instanceId },
          agents: candidates
            .filter((agent) => checked.has(agent.slug))
            .map((agent) => {
              const project = agent.project
                ? projects.get(agent.project)
                : undefined;
              return {
                slug: agent.slug,
                ...(project && {
                  project: { id: project.id, slug: project.slug },
                }),
              };
            }),
        },
      );
      if (!data)
        throw new Error('Station did not return the attachment outcomes.');
      return data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['agents'] }),
  });
  return (
    <Dialog
      title="Give it to agents"
      subtitle={source.name}
      closeLabel="Close agent selection"
      onClose={onClose}
      dismissible={!apply.isPending}
      footer={
        apply.data ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button disabled={apply.isPending} onClick={onClose}>
              Not now
            </Button>
            <Button
              variant="primary"
              disabled={!access.data || !checked.size}
              pending={apply.isPending}
              onClick={() => apply.mutate()}
            >
              Add to agents
            </Button>
          </>
        )
      }
    >
      {apply.data ? (
        // biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit list role when CSS removes its markers.
        <ul className="tool-server-results" role="list">
          {apply.data.map((row) => (
            <li key={row.agent}>
              <strong>
                {agents.find((agent) => agent.slug === row.agent)?.name ??
                  row.agent}
              </strong>
              {' · '}
              {row.outcome === 'refused'
                ? row.reason
                : row.outcome === 'attached'
                  ? 'Added · Asks first'
                  : 'Already added'}
            </li>
          ))}
        </ul>
      ) : access.isLoading ? (
        <SkeletonList count={3} label="Loading agent access" />
      ) : access.isError ? (
        <ErrorState
          title="Could not read your agent access"
          action={<Button onClick={() => void access.refetch()}>Retry</Button>}
        />
      ) : (
        <div className="content-stack">
          <p>
            Agents ask before using this server in ordinary chats. Consent you
            gave for Autopilot can still apply during an Autopilot run.
          </p>
          {candidates.length === 0 && (
            <p>Create an agent in Customize to give it this server.</p>
          )}
          {candidates.map((agent) => {
            const writable = agent.project
              ? access.data?.projects.some(
                  (project) =>
                    project.slug === agent.project && project.canManageAgents,
                )
              : access.data?.station.operator;
            const canAsk = engineSupportsToolAsk(agent.engineId);
            const reason = !writable
              ? 'No edit access'
              : !canAsk
                ? 'Engine decides'
                : null;
            const reasonId = `${pickerId}-reason-${agent.slug}`;
            return (
              <div
                className="tool-server-choice tool-server-agent-choice"
                key={agent.slug}
              >
                <Checkbox
                  aria-describedby={reason ? reasonId : undefined}
                  checked={checked.has(agent.slug)}
                  disabled={!!reason || apply.isPending}
                  onChange={(selected) => {
                    setChecked((current) => {
                      const next = new Set(current);
                      if (selected) next.add(agent.slug);
                      else next.delete(agent.slug);
                      return next;
                    });
                  }}
                >
                  {agent.name}
                </Checkbox>
                {reason && (
                  <p
                    className="page__subtitle tool-server-choice__reason"
                    id={reasonId}
                  >
                    {reason}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {apply.error && (
        <ErrorState
          title={
            apply.error instanceof StationHttpError &&
            apply.error.status === 404
              ? 'Update Station to give a server to agents here'
              : 'Couldn’t confirm which agents got it. Check the server’s Used by list, then try again.'
          }
        />
      )}
    </Dialog>
  );
}
