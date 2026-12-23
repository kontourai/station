/**
 * #6397: composes Agent maintainers and suspension from the runtime's own
 * membership, orchestration and notification owners.
 */
import { createHash } from 'node:crypto';
import type { NotificationEnvelopeV1 } from '@kontourai/station-contracts/notification';
import { principalIdMatchesKind } from '@kontourai/station-contracts/principal';
import type { AgentStewardshipRouteDeps } from '../../routes/agent-stewardship.js';
import { agentAudienceAdmits } from '../../services/agents/agent-audience.js';
import {
  AgentStewardshipService,
  type AgentStewardshipServiceDeps,
} from '../../services/agents/agent-stewardship-service.js';
import { AgentStewardshipStore } from '../../services/agents/agent-stewardship-store.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import type { NotificationService } from '../../services/notifications/notification-service.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { ProjectMembershipService } from '../../services/projects/project-membership-service.js';
import type { Logger } from '../../utils/logger.js';
import type { VoiceSessionService } from '../../voice/voice-session.js';

type Offer = Parameters<NonNullable<AgentStewardshipServiceDeps['offered']>>[0];

export function composeAgentStewardship(context: {
  home: string;
  preview: FeaturePreviewSelector;
  membership:
    | Pick<
        ProjectMembershipService,
        'admissionsForResolvedPrincipal' | 'peopleHolding' | 'subscribe'
      >
    | undefined;
  orchestration: Pick<
    OrchestrationService,
    | 'listActiveTurnThreadIds'
    | 'sessionAgentIds'
    | 'interruptTurn'
    | 'registerTurnAdmission'
  >;
  voice?: Pick<VoiceSessionService, 'endAgentSessions'>;
  /** Composed later than these routes; read when an offer is made. */
  notifications(): Pick<NotificationService, 'scheduleEnveloped'> | undefined;
  describe(offer: Offer): Promise<{ agent: string; projectSlug: string }>;
  logger: Pick<Logger, 'warn'>;
}): {
  service: AgentStewardshipService;
  routes: AgentStewardshipRouteDeps;
  stop(): void;
} {
  const { membership, orchestration, voice } = context;
  const store = new AgentStewardshipStore(context.home);
  const admissions = (principalId: string) =>
    membership?.admissionsForResolvedPrincipal(principalId) ?? [];
  // The operator's Projects need no membership row. Everyone else must hold
  // one, whatever kind of identity they signed in with.
  const mayMaintain = (projectId: string, principalId: string) =>
    principalId === LOCAL_OPERATOR_PRINCIPAL_ID ||
    admissions(principalId).some(
      ({ scope, member }) =>
        scope.localProjectId === projectId &&
        member.status === 'active' &&
        member.actions.includes('execute'),
    );
  const service = new AgentStewardshipService({
    store,
    mayMaintain,
    listActiveTurnThreadIds: () => orchestration.listActiveTurnThreadIds(),
    resolveSessionAgentIds: (threadId) =>
      orchestration.sessionAgentIds(threadId),
    interruptTurn: (threadId) => orchestration.interruptTurn(threadId),
    ...(voice ? { endVoice: (slug) => voice.endAgentSessions(slug) } : {}),
    offered: (offer) => {
      const notifications = context.notifications();
      if (!notifications) return;
      void context
        .describe(offer)
        .then((names) => notifyOffer(notifications, offer, names))
        .catch((error: unknown) =>
          context.logger.warn('Agent offer notification failed', { error }),
        );
    },
  });
  orchestration.registerTurnAdmission((input) => service.admitTurn(input));
  const reconcile = (projectId?: string) =>
    void service
      .reconcile(projectId)
      .catch((error: unknown) =>
        context.logger.warn('Agent maintainer check failed', { error }),
      );
  const stop = membership?.subscribe(({ projectId }) => reconcile(projectId));
  reconcile();
  return {
    service,
    stop: () => stop?.(),
    routes: {
      service,
      store,
      mayMaintain,
      enabled: () =>
        context.preview.select({ enabled: () => true, disabled: () => false }),
      admits: (actor, agent) =>
        actor.access.station.operator ||
        agentAudienceAdmits(agent, {
          kind: 'member',
          admissions: () =>
            admissions(actor.access.principalId).map(({ scope, member }) => ({
              ...member,
              projectSlug: scope.localProjectSlug,
            })),
        }),
      candidates: (project, agent) =>
        (membership?.peopleHolding(project.id, 'execute') ?? [])
          .filter(
            (member) =>
              member.principal.id === LOCAL_OPERATOR_PRINCIPAL_ID ||
              agentAudienceAdmits(agent, {
                kind: 'member',
                admissions: () => [{ ...member, projectSlug: project.slug }],
              }),
          )
          .map(({ principal }) => ({
            principalId: principal.id,
            display: principal.display,
          })),
    },
  };
}

/** One private notification for the person named. Repeats update it. */
async function notifyOffer(
  notifications: Pick<NotificationService, 'scheduleEnveloped'>,
  offer: Offer,
  names: { agent: string; projectSlug: string },
): Promise<void> {
  if (!principalIdMatchesKind(offer.to.principalId, 'human')) return;
  const project = encodeURIComponent(names.projectSlug);
  const envelope: NotificationEnvelopeV1 = {
    v: 1,
    source: { kind: 'system', subsystem: 'agent-stewardship' },
    audience: {
      kind: 'principal',
      principalId: offer.to.principalId,
      projectId: offer.projectId,
    },
    urgency: 'attention',
    target: {
      kind: 'path',
      path:
        offer.to.principalId === LOCAL_OPERATOR_PRINCIPAL_ID
          ? `/projects/${project}/settings#section-agents`
          : `/projects/${project}`,
    },
    interrupt: 'default',
  };
  await notifications.scheduleEnveloped(
    'agent-stewardship',
    {
      category: 'agent-offer',
      title: `${offer.by.display} asked you to maintain ${names.agent}`,
      body: 'Accept or decline in the Project.',
      dedupeTag: `agent-offer:${createHash('sha256')
        .update(JSON.stringify([offer.slug, offer.to.principalId]))
        .digest('hex')
        .slice(0, 40)}`,
      metadata: { projectSlug: names.projectSlug, agentSlug: offer.slug },
    },
    envelope,
  );
}
