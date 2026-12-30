import type { ToolAttachmentResult } from '@kontourai/station-contracts/tool-library';
import { useAgentsQuery } from '@kontourai/station-sdk';
import {
  changeToolLibrary,
  useOwnToolAccess,
} from '@kontourai/station-sdk/tool-library';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Dialog } from '../../components/Dialog';
import { ADD_WORDS } from '../../components/SettledOutcome';
import { ErrorState, SkeletonList } from '../../components/state';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { useWriteNotice } from '../../components/writeNotice';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSettledWrite } from '../../hooks/useSettledWrite';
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
  const scope = useHostRequestAuthorityScope();
  const catalog = useAgentsQuery();
  const agents = catalog.data ?? [];
  const [results, setResults] = useState<ToolAttachmentResult[]>();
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
  const apply = useSettledWrite({
    write: async (input: {
      expectedActor: string;
      source: { id: string; instanceId: string };
      agents: { slug: string; project?: { id: string; slug: string } }[];
    }) => {
      const result = await changeToolLibrary<ToolAttachmentResult[]>(
        client,
        '/attachments',
        input,
      );
      if (!result)
        throw new Error('Station did not return the attachment outcomes.');
      return result;
    },
    isCurrent: scope?.isCurrent,
    // Reading the agent catalog can ask the Mac for an engine's credentials.
    readsSignIn: true,
    readBack: async (input) => {
      const [current, list] = await Promise.all([
        access.refetch(),
        catalog.refetch(),
      ]);
      if (
        current.isError ||
        list.isError ||
        !current.data ||
        !list.data ||
        list.data.catalogState
      )
        return 'unknown';
      if (current.data.principalId !== input.expectedActor) return 'unknown';
      let attached = 0;
      for (const { slug, project } of input.agents) {
        const agent = list.data.agents.find((row) => row.slug === slug);
        if (
          !agent ||
          (agent.project ?? undefined) !== project?.slug ||
          (project &&
            !current.data.projects.some(
              (row) => row.slug === project.slug && row.id === project.id,
            ))
        )
          return 'untellable';
        const config = agent.toolsConfig;
        if (
          config?.mcpServers?.includes(input.source.id) &&
          config.mcpServerInstances?.[input.source.id] ===
            input.source.instanceId
        )
          attached++;
      }
      // A partial result must never become “Not added” after a restart.
      if (attached === input.agents.length) return 'applied';
      return attached ? 'untellable' : 'absent';
    },
    what: () => source.name,
    verb: 'added to the agents',
    onSaved: (result, input) => {
      setResults(
        result ??
          input.agents.map(({ slug }) => ({
            agent: slug,
            outcome: 'already-attached' as const,
          })),
      );
      // A recovered result already came from a fresh catalog.
      if (result) void queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
  });
  const notice = useWriteNotice(apply.state, ADD_WORDS);
  function attach() {
    if (!access.data) return;
    const projects = new Map(
      access.data.projects.map((row) => [row.slug, row]),
    );
    const selected = candidates
      .filter((agent) => checked.has(agent.slug))
      .map((agent) => {
        const project = agent.project ? projects.get(agent.project) : undefined;
        return {
          slug: agent.slug,
          ...(project && { project: { id: project.id, slug: project.slug } }),
        };
      });
    if (!selected.length) return;
    void apply.run({
      expectedActor: access.data.principalId,
      source: { id: source.id, instanceId: source.instanceId },
      agents: selected,
    });
  }
  return (
    <Dialog
      title="Give it to agents"
      subtitle={source.name}
      closeLabel="Close agent selection"
      onClose={onClose}
      footer={
        results ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Close</Button>
            <Button
              variant="primary"
              disabled={apply.pending || !access.data || !checked.size}
              aria-busy={apply.pending}
              onClick={attach}
            >
              Add to agents
            </Button>
          </>
        )
      }
    >
      {results ? (
        // biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit list role when CSS removes its markers.
        <ul className="tool-server-results" role="list">
          {results.map((row) => (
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
      ) : access.isError && !apply.pending ? (
        <ErrorState
          title="Could not read your agent access"
          action={<Button onClick={() => void access.refetch()}>Retry</Button>}
        />
      ) : (
        <div className="content-stack">
          <AttachedNotice notice={notice}>
            <p>
              Agents ask before using this server in ordinary chats. Consent you
              gave for Autopilot can still apply during an Autopilot run.
            </p>
          </AttachedNotice>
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
                  disabled={!!reason || apply.pending}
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
    </Dialog>
  );
}
