import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationInputOrigin } from '@kontourai/station-contracts/orchestration';
import type { ReactNode } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { useReportedDelegationStart } from '../../hooks/useReportedDelegationStart';
import type { ChatSession } from '../../types';
import {
  agentEngineDescriptor,
  chatEngineIdentity,
  type EngineDescriptor,
} from '../../utils/engine';
import type { WorkStatusTone } from '../../views/home/work-status';
import { engineChipLabel } from '../badges/EngineChip';
import { FlowGatedChip } from '../flow/FlowGatedChip';
import { AgentIcon } from '../icons/AgentIcon';
import { useChildChatTrail } from './ChildChatNavigationContext';

interface ChatDockActiveIdentityProps {
  session: Pick<ChatSession, 'id' | 'title'> &
    Partial<
      Pick<
        ChatSession,
        | 'agentSlug'
        | 'agentName'
        | 'flowRun'
        | 'orchestrationProvider'
        | 'agentConnectionId'
        | 'agentConnectionObservedFor'
        | 'currentSessionId'
        | 'conversationId'
      >
    >;
  /**
   * The Agent whose engine binding runs this chat, from
   * `chatExecutionBinding`, the resolver the composer chip uses, so the two
   * cannot disagree. `null` when it did not resolve (an override's Agent that
   * is deleted or not loaded): then only the Session names the engine. When
   * omitted, `agent` is that binding.
   */
  executionAgent?: AgentData | null;
  /** ACP connections, which alone name a Session on the generic ACP provider. */
  acpConnections?: readonly {
    id: string;
    name: string;
    registryId?: string;
    icon?: string;
  }[];
  originLabel?: string;
  originProvider?: string;
  onDetails?: () => void;
  agent?: AgentData;
  /**
   * Human label for the model this chat runs, from
   * `effectiveChatModelId` + `modelIdentityLabel` — the same two derivations
   * the composer's model pill uses. `null`/absent when no model was reported;
   * the header then names none rather than inventing one.
   */
  modelLabel?: string | null;
  routeLabel?: string;
  stationName?: string;
  inputOrigin?: OrchestrationInputOrigin;
  reportedStartThreadId?: string;
  /**
   * Wraps the title: the header makes it the chat switcher's button. Absent,
   * the title is plain text (an imported chat, a draft).
   */
  renderTitle?: (title: ReactNode) => ReactNode;
  /**
   * Presents the agent, engine and model as ONE status chip after the title
   * instead of muted words inside it, carrying the chat's state when `state`
   * is given. `null` states no state (the opener chip beside it says it).
   */
  statusChip?: { state: { word: string; tone: WorkStatusTone } | null };
  onClose: (id: string) => void;
}

/** Where a delegated conversation is driven from; a task id says nothing. */
export function delegatedTaskLabel(origin: OrchestrationInputOrigin): string {
  return origin.title
    ? `Driven from delegated task: ${origin.title}`
    : 'Driven from a delegated task';
}

export function DelegationStart({
  threadId,
  compact = false,
}: {
  threadId: string;
  compact?: boolean;
}) {
  const reported = useReportedDelegationStart(threadId);
  if (compact) return reported ? `${reported} · ` : null;
  return reported ? `Started from ${reported}` : 'Driven from delegation';
}

/** One line: the conversation title, then the agent and engine, muted; the engine and then the agent step aside before the title truncates. */
export function ChatDockActiveIdentity({
  session,
  agent,
  modelLabel,
  routeLabel,
  stationName,
  originLabel,
  originProvider,
  inputOrigin,
  reportedStartThreadId,
  acpConnections,
  executionAgent,
  onDetails,
  renderTitle,
  statusChip,
  onClose,
}: ChatDockActiveIdentityProps) {
  const childTrail = useChildChatTrail();
  const closeTabShortcut = useShortcutDisplay('dock.closeTab');

  const bindingAgent = executionAgent === undefined ? agent : executionAgent;
  const configuredEngine = bindingAgent
    ? agentEngineDescriptor({
        slug:
          bindingAgent === agent
            ? (session.agentSlug ?? bindingAgent.slug)
            : bindingAgent.slug,
        name: bindingAgent.name,
        source: bindingAgent.source,
        engineId: bindingAgent.engineId,
        connectionName: bindingAgent.connectionName,
        engineDisplayName: bindingAgent.engineDisplayName,
        model: bindingAgent.model,
        execution: bindingAgent.execution,
      })
    : null;
  // The same rule as the composer's engine chip (`chatEngineIdentity`): once
  // the chat has a Session, the Agent's configuration names its engine only
  // while that Session runs on the Agent's current connection. An engine that
  // cannot be named yet shows no engine rather than a guess.
  const engineIdentity = chatEngineIdentity({
    orchestrationProvider: session.orchestrationProvider,
    currentSessionId: session.currentSessionId ?? session.conversationId,
    sessionConnectionId: session.agentConnectionId,
    connectionObservedFor: session.agentConnectionObservedFor,
    binding: bindingAgent ?? null,
    acpConnections,
  });
  const { configurationNamesEngine } = engineIdentity;
  const engine: EngineDescriptor | null = configurationNamesEngine
    ? configuredEngine
    : engineIdentity.sessionEngine
      ? { name: engineIdentity.sessionEngine }
      : null;
  // The assistant name already appears in the context line, so a chip repeating it
  // ("Station" beside the agent called Station) prints one word twice rather
  // than adding an identity. Same de-duplication `agentEngineDescriptor`
  // already applies to an ACP connection's self-referential model (#894),
  // applied one level up now that the name is visible here too.
  //
  // Latent, if this call site ever starts passing `engineConnectionType`:
  // this drops the WHOLE descriptor on a name match, including the `model`
  // that only the ACP branch populates — and that model is precisely what
  // disambiguates two identically-named connections. The redundancy being
  // removed is the name, so the narrower fix then is to blank
  // `engine.name` and keep the model, not to null the descriptor.
  const agentName = agent?.name ?? session.agentName ?? 'Chat';
  const engineChip =
    engine && agentName && engine.name.toLowerCase() === agentName.toLowerCase()
      ? null
      : engine;
  // The avatar's identity comes from the SESSION's committed agent slug, which
  // is present whether or not the enriched catalog resolved this agent, so the
  // identicon seed does not depend on the catalog. Artwork (`icon`) needs the
  // catalog; without it `AgentIcon` falls back to its slug-seeded identicon
  // (station#1424) — a deterministic rendering of the id we hold, not a claim
  // that this agent has artwork.
  //
  const sessionProvider = parseEngineId(session.orchestrationProvider);
  const acpConnection =
    sessionProvider === 'acp' && engineIdentity.relation !== 'unknown'
      ? acpConnections?.find(({ id }) => id === session.agentConnectionId)
      : undefined;
  const connectionIcon = acpConnection?.icon;
  const agentIcon = agent?.icon;
  const iconSubject = {
    name: agentName,
    slug: session.agentSlug,
    icon:
      agentIcon?.startsWith('brand:') && connectionIcon
        ? connectionIcon
        : (agentIcon ?? connectionIcon),
    engineId:
      parseEngineId(originProvider) ??
      parseEngineId(acpConnection?.registryId ?? acpConnection?.id) ??
      (configurationNamesEngine ? bindingAgent?.engineId : sessionProvider),
  };
  // The bar shows the agent and the engine on the title's line; the model and
  // the route are the composer's (its model picker names them), so here they
  // are only the tooltip. `engineChipLabel` already joins an engine with its
  // own model ("OpenCode · GLM-4.7"); the trail names nothing it cannot
  // derive and is empty when neither is known.
  const engineLabel = originLabel ?? engineChipLabel(engineChip);
  const fullTrail =
    originLabel ??
    [
      engineChipLabel(engineChip),
      modelLabel,
      routeLabel ? `via ${routeLabel}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  const contextTitle = [!originLabel ? agentName : null, fullTrail]
    .filter(Boolean)
    .join(' · ');
  const delegationTitle = inputOrigin ? delegatedTaskLabel(inputOrigin) : null;
  // The chip's words: the engine (or, when none can be named, the agent), then
  // the model the composer's picker names, once each.
  const chipParts: string[] = [];
  for (const part of [engineChipLabel(engineChip) ?? agentName, modelLabel]) {
    if (
      part &&
      !chipParts.some((known) =>
        known.toLowerCase().includes(part.toLowerCase()),
      )
    )
      chipParts.push(part);
  }
  const chipText = chipParts.join(' · ');
  const titleNode = (
    <span
      className="chat-dock__active-identity-title"
      // The agent, engine and delegation may have stepped aside for
      // the title; its tooltip keeps them.
      title={[session.title, contextTitle, delegationTitle]
        .filter(Boolean)
        .join('\n')}
    >
      {childTrail ?? session.title}
    </span>
  );

  return (
    <div
      className={`chat-dock__active-identity${childTrail ? ' chat-dock__active-identity--child' : ''}${statusChip ? ' chat-dock__active-identity--chip' : ''}`}
    >
      {!originLabel && !childTrail && (
        <AgentIcon
          agent={iconSubject}
          size={20}
          className="chat-dock__active-identity-avatar"
        />
      )}
      <div className="chat-dock__active-identity-text">
        {renderTitle && !childTrail ? renderTitle(titleNode) : titleNode}
        {!statusChip && (
          <span
            className="chat-dock__active-identity-context"
            title={contextTitle || undefined}
          >
            {agentName && !originLabel && (
              <strong className="chat-dock__active-identity-agent">
                {agentName}
              </strong>
            )}
            {stationName && (
              <span className="chat-dock__active-identity-engine">
                Via {stationName}
              </span>
            )}
            {engineLabel && (
              <span
                className={`chat-dock__active-identity-engine${originLabel ? ' chat-dock__active-identity-origin' : ''}`}
              >
                {originLabel && <AgentIcon agent={iconSubject} size={18} />}
                {engineLabel}
              </span>
            )}
          </span>
        )}
        {inputOrigin && (
          <span
            className="chat-dock__active-identity-engine"
            title={delegationTitle ?? undefined}
          >
            {reportedStartThreadId && !childTrail ? (
              <DelegationStart threadId={reportedStartThreadId} />
            ) : (
              'Driven from delegation'
            )}
          </span>
        )}
      </div>
      {statusChip &&
      !originLabel &&
      !childTrail &&
      (chipText || statusChip.state) ? (
        <span
          className="chat-dock__status-chip"
          data-tone={statusChip.state?.tone}
          title={[contextTitle, statusChip.state?.word]
            .filter(Boolean)
            .join(' · ')}
        >
          <span className="chat-dock__status-chip-text">
            {statusChip.state && (
              <span className="chat-dock__status-chip-dot" aria-hidden="true" />
            )}
            {[chipText, statusChip.state?.word].filter(Boolean).join(' · ')}
          </span>
        </span>
      ) : null}
      {onDetails && (
        <button
          type="button"
          className="chat-dock__active-identity-close"
          onClick={onDetails}
          aria-label="Chat details"
          title="Chat details"
        >
          <span aria-hidden="true">⋯</span>
        </button>
      )}
      {session.flowRun && <FlowGatedChip binding={session.flowRun} />}
      {/* #1536 F: "Copy ID" was a 44px labelled button inside the identity
          row, competing with the title for the same pixels. It is a row of the
          dock header's More menu now (`useDockCopyActions`), which reports the
          outcome through a toast instead of an inline label. */}
      <button
        type="button"
        className="chat-dock__active-identity-close"
        aria-label="Close chat"
        title={withShortcutHint(
          'Close',
          'dock.closeTab',
          () => closeTabShortcut,
        )}
        onClick={() => onClose(session.id)}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}
