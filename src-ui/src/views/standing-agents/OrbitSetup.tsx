import {
  type CreateStandingAgent,
  ORBIT_PATCHES,
  type OrbitPatchId,
  STANDING_AGENT_STARTERS,
  type StandingAgentInventory,
  type StandingAgentRecord,
  type StandingAgentStarter,
  standingAgentStarterDraft,
} from '@kontourai/station-contracts/standing-agents';
import { useConversationInventoryQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import type { AgentSummary } from '../../types';
import { OrbitPatch } from './OrbitPatch';

export function patchVariant(agent: Pick<StandingAgentRecord, 'id' | 'patch'>) {
  return agent.patch
    ? ORBIT_PATCHES.indexOf(agent.patch)
    : agent.id.charCodeAt(0) % ORBIT_PATCHES.length;
}

export function PatchChoice({
  patch,
  choose,
}: {
  patch: OrbitPatchId;
  choose: (patch: OrbitPatchId) => void;
}) {
  return (
    <fieldset className="orbit-choices">
      <legend>Patch</legend>
      {ORBIT_PATCHES.map((id, index) => (
        <Button
          key={id}
          aria-pressed={patch === id}
          variant="ghost"
          onClick={() => choose(id)}
        >
          <OrbitPatch name={id} compact variant={index} />
          {['Orbit', 'Signal', 'Sunrise', 'Stripes'][index]}
        </Button>
      ))}
    </fieldset>
  );
}

function ExistingChat({
  scope,
  agents,
  choose,
}: {
  scope: ApiRequestScope;
  agents: StandingAgentRecord[];
  choose: (chat: { id: string; title: string; agentSlug: string }) => void;
}) {
  const chats = useConversationInventoryQuery({
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
    retry: false,
  });
  if (chats.isPending) return <SkeletonBlock />;
  if (chats.isError)
    return (
      <ErrorState
        title="Couldn't load chats"
        variant="compact"
        action={<Button onClick={() => void chats.refetch()}>Retry</Button>}
      />
    );
  const used = new Set(
    agents
      .filter((a) => a.host.kind === 'local')
      .map((a) => a.home.conversationId),
  );
  const choices =
    chats.data?.filter(
      (chat) => chat.source === 'runtime' && !used.has(chat.id),
    ) ?? [];
  return (
    <div className="content-stack">
      <p>
        Choose a chat you own with restricted access. It keeps its Agent and
        approval settings.
      </p>
      {choices.length ? (
        <div className="orbit-chat-list">
          {choices.map((chat) => (
            <Button key={chat.id} variant="ghost" onClick={() => choose(chat)}>
              <span>{chat.title || chat.id}</span>
              <small>{chat.agentSlug}</small>
            </Button>
          ))}
        </div>
      ) : (
        <Empty label="No available chats in this list" />
      )}
      {chats.hasMore ? (
        <Button
          disabled={chats.loadingMore}
          onClick={() => void chats.loadMore()}
        >
          Load more chats
        </Button>
      ) : null}
    </div>
  );
}

export function OrbitSetup({
  scope,
  agents,
  supportsPatches,
  onDirty,
  templates,
  peers,
  pending,
  error,
  onCancel,
  onCreate,
}: {
  scope: ApiRequestScope;
  agents: StandingAgentRecord[];
  supportsPatches?: boolean;
  onDirty: (dirty: boolean) => void;
  templates: AgentSummary[];
  peers: StandingAgentInventory['peers'];
  pending: boolean;
  error?: string;
  onCancel(): void;
  onCreate(proposal: CreateStandingAgent): void;
}) {
  const id = useId();
  const [existing, setExisting] = useState(false);
  const [chatTitle, setChatTitle] = useState('');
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
      aria-label="Add to Orbit"
      onChange={() => onDirty(true)}
    >
      {proposal ? (
        <form
          className="orbit-form content-stack"
          aria-label="Station proposal"
          onSubmit={(event) => {
            event.preventDefault();
            onCreate(proposal);
          }}
        >
          <div className="orbit-identity content-stack">
            <div className="orbit-preview">
              {supportsPatches && proposal.patch ? (
                <OrbitPatch
                  name={proposal.name}
                  variant={ORBIT_PATCHES.indexOf(proposal.patch)}
                />
              ) : null}
              <div className="content-stack">
                <h2>Review setup</h2>
                <p>
                  {existing
                    ? 'Keep this chat in Orbit. Its existing approvals still apply.'
                    : 'Creating an agent saves its settings. Start the chat when you’re ready.'}
                </p>
              </div>
            </div>
            {supportsPatches ? (
              <PatchChoice
                patch={proposal.patch ?? 'orbit'}
                choose={(patch) => {
                  onDirty(true);
                  setProposal({ ...proposal, patch });
                }}
              />
            ) : null}
          </div>
          <div className="content-stack">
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
            {existing ? (
              <p>
                Chat · {chatTitle} · {proposal.agentSlug}
              </p>
            ) : (
              <>
                <Field label="Runs on" htmlFor={`${id}-host`}>
                  <Select
                    id={`${id}-host`}
                    value={proposalHost}
                    onChange={(event) =>
                      setProposal({
                        ...proposal,
                        agentSlug: event.target.value
                          ? 'station'
                          : defaultTemplate,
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
                    <p>
                      The template supplies the engine, tools and instructions.
                      Manage templates in Customize.
                    </p>
                    <Field label="Agent template" htmlFor={`${id}-template`}>
                      <Select
                        id={`${id}-template`}
                        value={proposal.agentSlug}
                        onChange={(event) =>
                          setProposal({
                            ...proposal,
                            agentSlug: event.target.value,
                          })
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
                    <details>
                      <summary>Use a chat ID</summary>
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
                    </details>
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
                        setProposal({
                          ...proposal,
                          agentSlug: event.target.value,
                        })
                      }
                      maxLength={200}
                    />
                  </Field>
                )}
              </>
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
                title="Could not add to Orbit"
                description={error}
                variant="compact"
              />
            ) : null}
            <ActionRow
              overflowLabel="Proposal actions"
              secondary={
                <Button
                  disabled={pending}
                  onClick={() => setProposal(undefined)}
                >
                  Back
                </Button>
              }
              primary={
                <Button type="submit" variant="primary" disabled={pending}>
                  Save to Orbit
                </Button>
              }
            />
          </div>
        </form>
      ) : existing ? (
        <>
          <h2>Add a chat to Orbit</h2>
          <ExistingChat
            scope={scope}
            agents={agents}
            choose={(chat) => {
              setChatTitle(chat.title || chat.id);
              onDirty(true);
              setProposal({
                conversationId: chat.id,
                name: chat.title.slice(0, 100),
                instructions: '',
                agentSlug: chat.agentSlug,
                host: { kind: 'local' },
                ...(supportsPatches ? { patch: 'orbit' } : {}),
              });
            }}
          />
          <Button onClick={() => setExisting(false)}>Back</Button>
        </>
      ) : (
        <form
          className="content-stack"
          onSubmit={(event) => {
            event.preventDefault();
            onDirty(true);
            const next = standingAgentStarterDraft(
              starter,
              intent,
              defaultTemplate,
            );
            if (supportsPatches)
              next.patch =
                starter === 'morning-brief'
                  ? 'sunrise'
                  : starter === 'dependency-keeper'
                    ? 'signal'
                    : 'orbit';
            setProposal(next);
          }}
        >
          <h2>Add to Orbit</h2>
          <p>
            Give a recurring job its own chat, notes and routines. Use an
            existing Agent template or keep a chat you already use.
          </p>
          <Button onClick={() => setExisting(true)}>
            Choose an existing chat
          </Button>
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
