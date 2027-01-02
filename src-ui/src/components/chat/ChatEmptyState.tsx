import { getPathForView } from '../../app-shell/routing';
import { useAgents, useAgentsLoaded } from '../../contexts/AgentsContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import type { NavigationView } from '../../types';
import { agentEngineDescriptor } from '../../utils/engine';
import { Button } from '../Button';
import { LightbulbGlyph, MessageGlyph } from '../icons/Glyph';
import {
  buildSetupBannerContent,
  shouldShowSetupBanner,
} from '../onboardingGateUtils';
import { Empty } from '../state';
import './ChatEmptyState.css';

interface ChatEmptyStateProps {
  agentSlug: string;
  agentName: string;
  /**
   * `false` when the server said this caller may not send to the chat. The
   * empty state then invites nothing; the composer carries the reason.
   */
  canSend?: boolean;
  /**
   * `false` when the chat's open check failed, so sending is paused: drops the
   * "Start a chat" invitation. The setup rescue still renders.
   */
  showInvitation?: boolean;
}

export function ChatEmptyState({
  agentSlug,
  agentName,
  canSend = true,
  showInvitation = true,
}: ChatEmptyStateProps) {
  const { data: status } = useSystemStatus();
  const { navigate } = useNavigation();
  const agents = useAgents();
  const agentsLoaded = useAgentsLoaded();
  const agent = agents.find((a) => a.slug === agentSlug);

  // archive#1193: a "runtime-only" recommendation means
  // an external engine is ready to chat with no Station model connection —
  // but that's only a real gap for an agent Station's OWN engine executes.
  // An agent bound to an external engine is exactly as chat-capable as the
  // ready engine itself, so it must never show "needs a model connection".
  // Resolve the engine from the persisted Agent projection; ids are opaque.
  const resolvedEngine = agent
    ? agentEngineDescriptor({
        slug: agent.slug,
        name: agent.name,
        source: agent.source,
        engineId: agent.engineId,
        connectionName: agent.connectionName,
        engineDisplayName: agent.engineDisplayName,
        model: agent.model,
        execution: agent.execution,
      })
    : null;
  const isExternalEngineAgent =
    !!resolvedEngine && resolvedEngine.name !== 'Station';

  // archive#1193: `useAgents` reads `[]` both while the
  // catalog is still loading AND once it's durably empty — indistinguishable
  // from here. On a cold load where system `status` resolves before the
  // agent catalog does, that would read a genuine external-engine-bound
  // agent as unresolved and flash "needs a model connection" for one render
  // before self-correcting. `useAgentsLoaded` (AgentsContext.tsx, the
  // existing not-loaded-vs-durably-empty primitive from archive#801/archive#945) gates the
  // whole runtime-only-needs-model decision so we show the neutral/normal
  // empty state instead of a wrong flash while the catalog is still in
  // flight.
  const runtimeOnlyNeedsModel =
    agentsLoaded &&
    status?.recommendation?.code === 'runtime-only' &&
    !isExternalEngineAgent;

  // A caller who may not send is invited to do nothing: not to type, and not
  // to set up a connection it could not use here either.
  if (!canSend) {
    return (
      <Empty
        className="chat-empty-state"
        variant="prominent"
        icon={<MessageGlyph />}
        label="This chat is empty"
      />
    );
  }

  // Loading state (status not yet resolved) keeps today's normal copy so the
  // guided variant doesn't flash in before readiness is known.
  // archive#1544: this used `chatSetupNeeded`, which differed from
  // `shouldShowSetupBanner` only by excluding the 'engine-picker' variant.
  // That variant has been unproducible since archive#1387 and is now gone, so the
  // two predicates were identical and only one remains.
  if (status && (shouldShowSetupBanner(status) || runtimeOnlyNeedsModel)) {
    const content = runtimeOnlyNeedsModel
      ? {
          title: `${agentName} needs a provider`,
          // The heading and title already say what is missing.
          description: '',
          actionLabel: 'Manage connections',
          badges: [],
          actionTarget: 'providers' as const,
        }
      : buildSetupBannerContent(status);
    const targetView: NavigationView =
      content.actionTarget === 'engine' && content.engineConnectionId
        ? {
            type: 'connections-engine-edit',
            id: content.engineConnectionId,
          }
        : content.actionTarget === 'connections'
          ? { type: 'customize' }
          : { type: 'connections-models' };

    return (
      <div
        className="chat-empty-state"
        data-testid="chat-empty-state-unconfigured"
      >
        <Empty
          variant="prominent"
          icon={<MessageGlyph />}
          label="Connect a model to start chatting"
          description={
            <>
              <span>{content.title}</span>
              {content.description && (
                <span className="chat-empty-state__hint">
                  {content.description}
                </span>
              )}
            </>
          }
          action={
            <Button
              variant="primary"
              onClick={() => navigate(getPathForView(targetView)!)}
            >
              {content.actionLabel}
            </Button>
          }
        />
      </div>
    );
  }

  if (!showInvitation) return null;

  return (
    <Empty
      className="chat-empty-state"
      variant="prominent"
      icon={<MessageGlyph />}
      label="Start a chat"
      description={
        <>
          <span>Write a message below to chat with {agentName}</span>
          <span className="chat-empty-state__hint">
            <LightbulbGlyph /> Type <code>/</code> to see available commands
          </span>
        </>
      }
    />
  );
}
