import {
  STANDING_AGENT_PREVIEW,
  type StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { getPathForView } from '../../app-shell/routing';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageFrameActions, usePageHeader } from '../../components/page-frame';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import {
  clearOrbitChatOffer,
  type OrbitChatHandoff,
  orbitChatOfferCurrent,
  readOrbitChatOffer,
  subscribeOrbitChatOffer,
} from '../../lib/put-in-orbit';
import type { AgentSummary } from '../../types';
import { describeStationFailure } from '../../utils/stationFailure';
import { orbitPinId, useCustomizePins } from '../customize/useCustomizePins';
import { OrbitAgenda } from './OrbitAgenda';
import { OrbitMark, OrbitPatch, OrbitThread, patchVariant } from './OrbitPatch';
import { OrbitRuns } from './OrbitRuns';
import { OrbitSetup } from './OrbitSetup';
import { OrbitSwitcher } from './OrbitSwitcher';
import type { OrbitScope } from './orbitDashboardLayout';
import { PutInOrbit } from './PutInOrbit';
import { StandingAgentHomeChat } from './StandingAgentHomeChat';
import { StandingAgentInspector } from './StandingAgentInspector';
import {
  useStandingAgentMutation,
  useStandingAgents,
} from './useStandingAgents';
import './standing-agents.css';

const orbitHeader = {
  title: (
    <span className="orbit-heading">
      <OrbitMark />
      Orbit
    </span>
  ),
};

export function StandingAgentsView({
  agents,
  orbitId,
}: {
  agents: AgentSummary[];
  orbitId?: string;
}) {
  usePageHeader(orbitHeader);
  const flags = useSurfaceVisibilityFlags();
  const scope = useHostRequestAuthorityScope();
  // A host lists Orbit's graduated entry wherever it serves Orbit; an older
  // one lists its preview choice.
  if (!flags.has(STANDING_AGENT_PREVIEW))
    return (
      <ErrorState
        title="Orbit is unavailable"
        description="This Station does not offer Orbit."
      />
    );
  if (!scope) return <SkeletonBlock />;
  return (
    <StandingAgentWorkspace
      key={JSON.stringify([scope.apiBase, scope.authorityKey, orbitId])}
      scope={scope}
      templates={agents}
      orbitId={orbitId}
    />
  );
}

function StandingAgentWorkspace({
  scope,
  templates,
  orbitId,
}: {
  orbitId?: string;
  scope: OrbitScope;
  templates: AgentSummary[];
}) {
  const mobile = useIsMobile();
  const inventory = useStandingAgents(scope);
  const pins = useCustomizePins();
  // Finish clearing dirty state before replacing the setup URL after a save.
  const [saved, setSaved] = useState<StandingAgentRecord | null>();
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState<
    'Latest' | 'Conversation' | 'Runs' | 'Setup' | 'Agenda'
  >('Latest');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(dirty, () => {
    setDirty(false);
    return true;
  });
  const mutation = useStandingAgentMutation<StandingAgentRecord>(scope);
  const { activeChat, setActiveChat, navigate } = useNavigation();
  // Put in Orbit: a chat offers its draft; setup opens once this view owns it.
  const offer = useSyncExternalStore(
    subscribeOrbitChatOffer,
    readOrbitChatOffer,
  );
  const [fromChat, setFromChat] = useState<OrbitChatHandoff>();
  useEffect(() => {
    if (!offer) return;
    clearOrbitChatOffer();
    if (!orbitChatOfferCurrent(offer, scope)) return;
    guard(() => {
      setCreating(false);
      setFromChat(offer);
    });
  }, [offer, scope, guard]);
  useEffect(() => {
    if (saved === undefined || dirty) return;
    if (saved === null) {
      if (orbitId) navigate('/standing-agents', undefined, { replace: true });
      return;
    }
    const path = getPathForView({ type: 'standing-agents', orbitId: saved.id });
    if (path) navigate(path, undefined, { replace: true });
  }, [saved, dirty, navigate, orbitId]);
  const agent =
    saved ??
    (orbitId
      ? inventory.data?.agents.find((row) => row.id === orbitId)
      : inventory.data?.agents[0]);
  if (inventory.isPending) return <SkeletonBlock />;
  if (inventory.data === null)
    return (
      <ErrorState
        title="Orbit unavailable"
        description="Check Feature previews or update this Station."
      />
    );

  if (!inventory.data)
    return (
      <ErrorState
        title="Orbit unavailable"
        description={
          inventory.error
            ? describeStationFailure(inventory.error).body
            : undefined
        }
        action={<Button onClick={() => void inventory.refetch()}>Retry</Button>}
      />
    );

  const hasDashboard =
    inventory.data.supportsDashboard && agent?.host.kind === 'local';
  const dashboard = hasDashboard && agent.home.started;
  const tabs = dashboard
    ? (['Latest', 'Runs', 'Setup', 'Agenda'] as const)
    : agent?.home.started && agent.host.kind === 'local'
      ? (['Latest', 'Conversation', 'Runs', 'Setup', 'Agenda'] as const)
      : (['Latest', 'Setup', 'Agenda'] as const);
  const openChat = (row: StandingAgentRecord) => {
    if (row.host.kind === 'local' && row.home.started)
      setActiveChat(row.home.conversationId);
    setTab(row.host.kind === 'local' ? 'Conversation' : 'Latest');
  };
  const visibleTab =
    tab === 'Conversation' &&
    (dashboard || activeChat !== agent?.home.conversationId)
      ? 'Latest'
      : tab;
  const start = () =>
    guard(() => {
      mutation.reset();
      setCreating(true);
    });
  const select = (row: StandingAgentRecord) => {
    if (row.id === agent?.id) {
      if (tab !== 'Latest') guard(() => setTab('Latest'));
      return;
    }
    const path = getPathForView({ type: 'standing-agents', orbitId: row.id });
    if (path) navigate(path);
  };
  const add = (
    <Button disabled={mutation.isPending} variant="primary" onClick={start}>
      Create Orbit agent
    </Button>
  );
  const { agents, peers, supportsPatches } = inventory.data;
  return (
    <div
      className="standing-agent-layout page-frame__body-inset"
      data-mobile={mobile || undefined}
    >
      <div className="orbit-workspace">
        {!creating && !fromChat && agent ? (
          <PageFrameActions>{add}</PageFrameActions>
        ) : null}
        {inventory.isError && (
          <ErrorState
            title="Could not refresh Orbit"
            variant="compact"
            action={
              <Button onClick={() => void inventory.refetch()}>Retry</Button>
            }
          />
        )}
        {fromChat ? (
          <PutInOrbit
            key={fromChat.offeredAt}
            scope={scope}
            handoff={fromChat}
            templates={templates}
            supportsPatches={supportsPatches}
            supportsRoutineTimezone={inventory.data.supportsRoutineTimezone}
            supportsCreateRequestId={inventory.data.supportsCreateRequestId}
            onDirty={setDirty}
            onBack={() => {
              // A route change asks the registered guard; staying asks here.
              if (fromChat.returnPath) navigate(fromChat.returnPath);
              else guard(() => setFromChat(undefined));
            }}
            onDone={(created) => {
              setDirty(false);
              setFromChat(undefined);
              setSaved(created);
              setTab('Latest');
            }}
          />
        ) : creating ? (
          <OrbitSetup
            scope={scope}
            templates={templates}
            peers={peers}
            supportsPatches={supportsPatches}
            agents={agents}
            pending={mutation.isPending}
            error={
              mutation.error
                ? describeStationFailure(mutation.error).body
                : undefined
            }
            onDirty={setDirty}
            onCancel={() =>
              guard(() => {
                mutation.reset();
                setCreating(false);
              })
            }
            onCreate={(proposal) =>
              mutation.mutate(
                { method: 'POST', body: proposal },
                {
                  onSuccess: (created) => {
                    setDirty(false);
                    setSaved(created);
                    setCreating(false);
                    setTab('Latest');
                  },
                },
              )
            }
          />
        ) : agent ? (
          <>
            <OrbitSwitcher
              agent={agent}
              agents={agents}
              templates={templates}
              disabled={mutation.isPending}
              select={select}
              create={start}
            />
            <nav className="orbit-tabs" aria-label="Agent views">
              {tabs.map((name) => (
                <Button
                  key={name}
                  variant="ghost"
                  aria-pressed={visibleTab === name}
                  disabled={mutation.isPending}
                  onClick={() => {
                    if (visibleTab !== name)
                      guard(() => {
                        mutation.reset();
                        if (name === 'Conversation') openChat(agent);
                        else setTab(name);
                      });
                  }}
                >
                  {hasDashboard && name === 'Latest' ? 'Dashboard' : name}
                </Button>
              ))}
            </nav>
            {tab === 'Agenda' ? (
              <section className="standing-agent-panel content-stack">
                <h2>Orbit agenda</h2>
                <OrbitAgenda scope={scope} agents={agents} select={select} />
              </section>
            ) : tab === 'Setup' ? (
              <StandingAgentInspector
                key={agent.id}
                scope={scope}
                agent={agent}
                peers={peers}
                supportsPatches={supportsPatches}
                onDirty={setDirty}
                onDelete={() => {
                  mutation.reset();
                  setDeleteOpen(true);
                }}
              />
            ) : (dashboard && visibleTab === 'Latest') ||
              (tab === 'Conversation' &&
                agent.home.started &&
                agent.host.kind === 'local' &&
                activeChat === agent.home.conversationId) ? (
              <section
                className="orbit-conversation"
                aria-label={`${agent.name} workspace`}
              >
                <StandingAgentHomeChat
                  key={agent.id}
                  agent={agent}
                  scope={scope}
                  supportsDashboard={inventory.data.supportsDashboard}
                  startOpen={tab === 'Conversation'}
                  setup={() => setTab('Setup')}
                  onDirty={setDirty}
                  guard={guard}
                />
              </section>
            ) : agent.home.started && agent.host.kind === 'local' ? (
              <OrbitRuns
                key={`${agent.id}:${visibleTab}`}
                agent={agent}
                scope={scope}
                history={tab === 'Runs'}
                openChat={() => openChat(agent)}
                setup={() => setTab('Setup')}
              />
            ) : (
              <section className="standing-agent-panel orbit-intro content-stack">
                <OrbitPatch name={agent.name} variant={patchVariant(agent)} />
                <h2>{agent.name}</h2>
                <p>{agent.instructions}</p>
                {!agent.home.started ? (
                  <>
                    <p>
                      Starting a chat can use model credits. Routines start
                      paused.
                    </p>
                    <Button
                      variant="primary"
                      disabled={mutation.isPending}
                      onClick={() =>
                        mutation.mutate(
                          { method: 'POST', path: `/${agent.id}/start` },
                          { onSuccess: openChat },
                        )
                      }
                    >
                      Start home chat
                    </Button>
                  </>
                ) : (
                  <p>
                    Open the chat in Chats on{' '}
                    {peers.find(
                      (peer) =>
                        agent.host.kind === 'peer' &&
                        peer.id === agent.host.stationId,
                    )?.name ?? 'the saved Station'}
                    .
                  </p>
                )}
                {mutation.error && !deleteOpen ? (
                  <ErrorState
                    title="Could not start chat"
                    description={describeStationFailure(mutation.error).body}
                    variant="compact"
                  />
                ) : null}
              </section>
            )}
          </>
        ) : orbitId ? (
          <ErrorState
            title="Orbit agent unavailable"
            description="This agent may have been removed or belongs to another Station."
            action={
              <Button onClick={() => navigate('/standing-agents')}>
                All Orbit agents
              </Button>
            }
          />
        ) : (
          <section className="orbit-welcome">
            <div className="content-stack">
              <h2>Create your first Orbit agent</h2>
              <p>
                Describe the work and choose an Agent template for its tools and
                engine. Each Orbit agent has its own chat, notes and routines.
              </p>
              {add}
            </div>
            <OrbitThread />
            <OrbitPatch name="Shipwright" variant={0} />
          </section>
        )}
      </div>
      <DiscardModal />
      <ConfirmModal
        isOpen={deleteOpen}
        title="Remove from Orbit?"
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
                if (pins.isPinned(orbitPinId(agent.id)))
                  pins.unpin(orbitPinId(agent.id));
                setSaved(null);
                setTab('Latest');
                if (
                  agent.host.kind === 'local' &&
                  activeChat === agent.home.conversationId
                )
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
