import {
  type CreateStandingAgent,
  STANDING_AGENT_PREVIEW,
  STANDING_AGENT_STARTERS,
  type StandingAgentInventory,
  type StandingAgentRecord,
  type StandingAgentStarter,
  standingAgentStarterDraft,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import type { AgentSummary } from '../../types';
import { describeStationFailure } from '../../utils/stationFailure';
import { StandingAgentHomeChat } from './StandingAgentHomeChat';
import { StandingAgentInspector } from './StandingAgentInspector';
import {
  useStandingAgentMutation,
  useStandingAgents,
} from './useStandingAgents';
import './standing-agents.css';

export function StandingAgentsView({ agents }: { agents: AgentSummary[] }) {
  const flags = useSurfaceVisibilityFlags();
  const scope = useHostRequestAuthorityScope();
  if (!flags.has(STANDING_AGENT_PREVIEW))
    return (
      <ErrorState
        title="Standing Agents is off"
        description="Enable it in Settings → Advanced → Feature previews."
      />
    );
  if (!scope) return <SkeletonBlock />;
  return (
    <StandingAgentWorkspace
      key={JSON.stringify([scope.apiBase, scope.authorityKey])}
      scope={scope}
      templates={agents}
    />
  );
}

function StandingAgentWorkspace({
  scope,
  templates,
}: {
  scope: ApiRequestScope;
  templates: AgentSummary[];
}) {
  const inventory = useStandingAgents(scope);
  const [selected, setSelected] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(dirty, () => {
    setDirty(false);
    return true;
  });
  const mutation = useStandingAgentMutation<StandingAgentRecord>(scope);
  const { activeChat, setActiveChat } = useNavigation();
  const agent =
    inventory.data?.agents.find((row) => row.id === selected) ??
    inventory.data?.agents[0];
  const select = (id: string) =>
    guard(() => {
      setSelected(id);
      setCreating(false);
      const next = inventory.data?.agents.find((row) => row.id === id);
      setActiveChat(
        next?.host.kind === 'local' && next.home.started
          ? next.home.conversationId
          : null,
      );
    });

  if (inventory.isPending) return <SkeletonBlock />;
  if (inventory.data === null)
    return (
      <ErrorState
        title="Standing Agents unavailable"
        description="Check Feature previews or update this Station."
      />
    );

  if (!inventory.data)
    return (
      <ErrorState
        title="Standing Agents unavailable"
        description={
          inventory.error
            ? describeStationFailure(inventory.error).body
            : undefined
        }
        action={<Button onClick={() => void inventory.refetch()}>Retry</Button>}
      />
    );

  return (
    <div className="standing-agent-layout">
      <nav
        aria-label="Standing Agents"
        className="standing-agent-list content-stack"
      >
        <Button
          disabled={mutation.isPending}
          onClick={() => guard(() => setCreating(true))}
        >
          + New standing agent
        </Button>
        {inventory.data.agents.map((row) => (
          <Button
            key={row.id}
            disabled={mutation.isPending}
            aria-current={
              row.id === agent?.id && !creating ? 'page' : undefined
            }
            onClick={() => select(row.id)}
          >
            {row.name}
          </Button>
        ))}
      </nav>
      {creating ? (
        <StandingAgentSetup
          templates={templates}
          peers={inventory.data.peers}
          pending={mutation.isPending}
          error={
            mutation.error
              ? describeStationFailure(mutation.error).body
              : undefined
          }
          onCancel={() => {
            mutation.reset();
            setCreating(false);
          }}
          onCreate={(proposal) =>
            mutation.mutate(
              { method: 'POST', body: proposal },
              {
                onSuccess: (created) => {
                  setSelected(created.id);
                  setCreating(false);
                  if (created.host.kind === 'local' && created.home.started)
                    setActiveChat(created.home.conversationId);
                },
              },
            )
          }
        />
      ) : agent ? (
        <>
          <section
            aria-label={`${agent.name} home conversation`}
            className="standing-agent-conversation"
          >
            {agent.host.kind === 'local' &&
            agent.home.started &&
            activeChat === agent.home.conversationId ? (
              <StandingAgentHomeChat key={agent.home.conversationId} />
            ) : (
              <div className="standing-agent-panel content-stack">
                <h2>{agent.name}</h2>
                {!agent.home.started ? (
                  <Button
                    disabled={mutation.isPending}
                    onClick={() =>
                      mutation.mutate(
                        { method: 'POST', path: `/${agent.id}/start` },
                        {
                          onSuccess: (started) => {
                            if (started.host.kind === 'local')
                              setActiveChat(started.home.conversationId);
                          },
                        },
                      )
                    }
                  >
                    Start home chat
                  </Button>
                ) : agent.host.kind === 'local' ? (
                  <Button
                    onClick={() => setActiveChat(agent.home.conversationId)}
                  >
                    Open home chat
                  </Button>
                ) : (
                  <p>
                    Open the home chat from Chats on{' '}
                    {inventory.data.peers.find(
                      (peer) =>
                        peer.id ===
                        (agent.host.kind === 'peer'
                          ? agent.host.stationId
                          : ''),
                    )?.name ?? 'the saved Station'}
                    .
                  </p>
                )}
                {mutation.error && !deleteOpen ? (
                  <ErrorState
                    title="Could not open home chat"
                    description={describeStationFailure(mutation.error).body}
                    variant="compact"
                  />
                ) : null}
              </div>
            )}
          </section>
          <StandingAgentInspector
            key={agent.id}
            scope={scope}
            agent={agent}
            peers={inventory.data.peers}
            onDirty={setDirty}
            onDelete={() => {
              mutation.reset();
              setDeleteOpen(true);
            }}
          />
        </>
      ) : (
        <section className="standing-agent-panel standing-agent-setup">
          <Empty
            label="Create a standing agent"
            description="Give a recurring responsibility its own home chat."
          />
        </section>
      )}
      <DiscardModal />
      <ConfirmModal
        isOpen={deleteOpen}
        title="Remove standing agent?"
        message="This removes its instructions, memory, and routines. The chat stays in Chats."
        confirmLabel="Remove"
        variant="danger"
        pending={mutation.isPending}
        error={
          mutation.error
            ? describeStationFailure(mutation.error).body
            : undefined
        }
        onCancel={() => {
          setDeleteOpen(false);
          mutation.reset();
        }}
        onConfirm={() =>
          agent &&
          mutation.mutate(
            { method: 'DELETE', path: `/${agent.id}` },
            {
              onSuccess: () => {
                setDeleteOpen(false);
                setSelected(undefined);
                setActiveChat(null);
                setDirty(false);
              },
            },
          )
        }
      />
    </div>
  );
}

function StandingAgentSetup({
  templates,
  peers,
  pending,
  error,
  onCancel,
  onCreate,
}: {
  templates: AgentSummary[];
  peers: StandingAgentInventory['peers'];
  pending: boolean;
  error?: string;
  onCancel(): void;
  onCreate(proposal: CreateStandingAgent): void;
}) {
  const id = useId();
  const [starter, setStarter] = useState<StandingAgentStarter>();
  const [intent, setIntent] = useState('');
  const [proposal, setProposal] = useState<CreateStandingAgent>();
  const localTemplates = templates.filter((agent) => !agent.project);
  const defaultTemplate =
    localTemplates.find((agent) => agent.slug === 'station')?.slug ??
    localTemplates[0]?.slug ??
    'station';
  const proposalHost =
    proposal?.host.kind === 'peer' ? proposal.host.stationId : '';

  return (
    <section
      className="standing-agent-panel standing-agent-setup content-stack"
      aria-label="New standing agent"
    >
      {proposal ? (
        <form
          className="standing-agent-proposal content-stack"
          aria-label="Station proposal"
          onSubmit={(event) => {
            event.preventDefault();
            onCreate(proposal);
          }}
        >
          <h2>Station proposal</h2>
          <p>Proposed · nothing runs until you create it</p>
          <Field label="Name" htmlFor={`${id}-name`}>
            <input
              id={`${id}-name`}
              required
              value={proposal.name}
              maxLength={100}
              onChange={(event) =>
                setProposal({ ...proposal, name: event.target.value })
              }
            />
          </Field>
          <Field label="Instructions" htmlFor={`${id}-instructions`}>
            <textarea
              id={`${id}-instructions`}
              value={proposal.instructions}
              maxLength={12000}
              rows={5}
              onChange={(event) =>
                setProposal({ ...proposal, instructions: event.target.value })
              }
            />
          </Field>
          <Field label="Runs on" htmlFor={`${id}-host`}>
            <Select
              id={`${id}-host`}
              value={proposalHost}
              onChange={(event) =>
                setProposal({
                  ...proposal,
                  agentSlug: event.target.value ? 'station' : defaultTemplate,
                  host: event.target.value
                    ? { kind: 'peer', stationId: event.target.value }
                    : { kind: 'local' },
                  conversationId: undefined,
                })
              }
            >
              <option value="">This Station</option>
              {peers.map((peer) => (
                <option key={peer.id} value={peer.id}>
                  {peer.name}
                </option>
              ))}
            </Select>
          </Field>
          {proposal.host.kind === 'local' ? (
            <>
              <Field label="Agent template" htmlFor={`${id}-template`}>
                <Select
                  id={`${id}-template`}
                  value={proposal.agentSlug}
                  onChange={(event) =>
                    setProposal({ ...proposal, agentSlug: event.target.value })
                  }
                >
                  {localTemplates.length === 0 ? (
                    <option value="station">Station</option>
                  ) : null}
                  {localTemplates.map((agent) => (
                    <option key={agent.slug} value={agent.slug}>
                      {agent.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="Existing conversation ID (optional)"
                htmlFor={`${id}-existing`}
              >
                <input
                  id={`${id}-existing`}
                  value={proposal.conversationId ?? ''}
                  maxLength={512}
                  onChange={(event) =>
                    setProposal({
                      ...proposal,
                      conversationId: event.target.value || undefined,
                    })
                  }
                />
              </Field>
            </>
          ) : (
            <Field
              label="Agent template on the saved Station"
              htmlFor={`${id}-remote-template`}
            >
              <input
                id={`${id}-remote-template`}
                required
                value={proposal.agentSlug}
                onChange={(event) =>
                  setProposal({ ...proposal, agentSlug: event.target.value })
                }
                maxLength={200}
              />
            </Field>
          )}
          <dl>
            <dt>Approvals</dt>
            <dd>
              {proposal.conversationId
                ? 'Uses the chat’s settings. Choose a chat with restricted access.'
                : 'Ask first'}
            </dd>
            <dt>Auto-merge</dt>
            <dd>Off</dd>
          </dl>
          {error ? (
            <ErrorState
              title="Could not create standing agent"
              description={error}
              variant="compact"
            />
          ) : null}
          <ActionRow
            overflowLabel="Proposal actions"
            secondary={
              <Button disabled={pending} onClick={() => setProposal(undefined)}>
                Back
              </Button>
            }
            primary={
              <Button type="submit" variant="primary" disabled={pending}>
                Create standing agent
              </Button>
            }
          />
        </form>
      ) : (
        <form
          className="content-stack"
          onSubmit={(event) => {
            event.preventDefault();
            setProposal(
              standingAgentStarterDraft(starter, intent, defaultTemplate),
            );
          }}
        >
          <h2>New standing agent</h2>
          <Field label="Starter role" htmlFor={`${id}-starter`}>
            <Select
              id={`${id}-starter`}
              value={starter ?? ''}
              onChange={(event) => {
                const choice = Object.keys(STANDING_AGENT_STARTERS).find(
                  (key): key is StandingAgentStarter =>
                    key === event.target.value &&
                    Object.hasOwn(STANDING_AGENT_STARTERS, key),
                );
                setStarter(choice);
              }}
            >
              <option value="">Describe a role</option>
              {Object.entries(STANDING_AGENT_STARTERS).map(([key, preset]) => (
                <option key={key} value={key}>
                  {preset.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="What should this agent handle?"
            htmlFor={`${id}-intent`}
          >
            <textarea
              id={`${id}-intent`}
              value={intent}
              onChange={(event) => setIntent(event.target.value)}
              maxLength={10000}
              rows={4}
            />
          </Field>
          <ActionRow
            overflowLabel="Setup actions"
            secondary={<Button onClick={onCancel}>Cancel</Button>}
            primary={
              <Button
                type="submit"
                variant="primary"
                disabled={!starter && !intent.trim()}
              >
                Review proposal
              </Button>
            }
          />
        </form>
      )}
    </section>
  );
}
