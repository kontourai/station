import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type { WorkChat } from '@kontourai/station-contracts/work-follow-up';
import {
  WORK_CLAIM_LIST_MAX,
  WORK_CLAIM_MAX_ACTIVE_PER_SESSION,
} from '../../routes/orchestration/work-claim-limits.js';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import { runtimeRequestPrincipalMayAccessHttpRoute } from '../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY } from '../../services/orchestration/conversation-acknowledgement-store.js';
import type { ConversationWorkStateStore } from '../../services/orchestration/conversation-work-state-store.js';
import type { DelegationResultDelivery } from '../../services/orchestration/delegation-result-delivery.js';
import {
  readWorkClaimantStates,
  workClaimantKey,
  workClaimSessionEnded,
} from '../../services/orchestration/work-claims.js';
import { resolveDistributionProfile } from '../../services/plugins/distribution-profile-service.js';
import { readDistributionReview } from '../../services/plugins/distribution-review.js';
import { WorkFactsChanged } from '../../services/projects/project-work-facts.js';
import { WorkFollowUp } from '../../services/projects/work-follow-up.js';
import type { ConversationPullRequestLinkStore } from '../../services/pull-requests/conversation-pull-request-link-store.js';
import type { PullRequestFeedbackRuntime } from './runtime-pull-request-feedback.js';
import type { ConfigureRuntimeRoutesContext } from './runtime-routes.js';

export function bindWorkFollowUp(
  context: ConfigureRuntimeRoutesContext,
  options: {
    current: (request: Request) => boolean;
    taskReadable: (request: Request, id: string) => boolean;
    authority: (request: Request) => SessionReadAuthority;
    links: ConversationPullRequestLinkStore;
    coordinatorSlots?: ConstructorParameters<
      typeof WorkFollowUp
    >[0]['coordinatorSlots'];
    supervision?: ConstructorParameters<typeof WorkFollowUp>[0]['supervision'];
    feedback?: PullRequestFeedbackRuntime;
    coordination?: DelegationResultDelivery;
    resolutions: ConversationWorkStateStore;
  },
) {
  const events = context.orchestrationEventStore;
  if (!events) return;
  const preview = context.featurePreviews.bind({
    id: 'work-follow-up',
    label: 'Work map',
    description:
      'Trace issues, Tasks, chats and pull requests. Save follow-ups and choose a daily summary. Uses local records on a personal Station.',
  });
  const orchestration = context.orchestrationService;
  const store = events.createWorkClaimStore({
    maxActivePerClaimant: WORK_CLAIM_MAX_ACTIVE_PER_SESSION,
  });
  return new WorkFollowUp({
    coordinatorSlots: options.coordinatorSlots,
    supervision: options.supervision,
    async claims(request, projectId) {
      if (
        !runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          {
            method: 'GET',
            path: '/api/orchestration/work-claims',
          },
        )
      )
        return null;
      const authority = options.authority(request);
      const readable = () =>
        store
          .listUnexpired({ scope: { kind: 'project', id: projectId } })
          .filter(
            (claim) =>
              orchestration.canUserReadSession(claim.sessionId, authority) &&
              (!claim.taskId || options.taskReadable(request, claim.taskId)),
          );
      const before = readable();
      const states = await readWorkClaimantStates(orchestration, before);
      if (JSON.stringify(before) !== JSON.stringify(readable()))
        throw new WorkFactsChanged();
      const active = before.filter(
        (c) => !workClaimSessionEnded(states.get(workClaimantKey(c))),
      );
      if (active.length > WORK_CLAIM_LIST_MAX) return null;
      return active.map(
        ({ claimId, sessionId, taskId, renewedAt, expiresAt }) => ({
          claimId,
          sessionId,
          taskId,
          renewedAt,
          expiresAt,
        }),
      );
    },
    home: context.configLoader.getProjectHomeDir(),
    reviewSelection: () =>
      readDistributionReview(
        resolveDistributionProfile(context.appConfig.distributionProfile)
          .review,
        context.configLoader.getProjectHomeDir(),
      ),
    enabled: () =>
      preview.select({ enabled: () => true, disabled: () => false }),
    owner: (r) =>
      options.current(r) &&
      isOperatorInPersonNotAgent(r) &&
      options.authority(r).mode === 'personal',
    hasTurn: (id, turn) => events.hasWorkSourceTurn(id, turn),
    inputs(request) {
      const authority = request
        ? options.authority(request)
        : sessionReadAuthorityFromRequest(
            LOCAL_OPERATOR_PRINCIPAL_ID,
            undefined,
            undefined,
          );
      const settled = options.resolutions.read(
        PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
      );
      const hidden = options.resolutions.readHidden(
        PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
      );
      const active = new Set(orchestration.listActiveTurnThreadIds());
      return {
        projects: context.projectService.listProjects(),
        graph: context.taskGraphService.workMapCandidates(),
        canReadTask: (id) => !request || options.taskReadable(request, id),
        feedback: options.feedback,
        waitsAvailable: !!options.coordination,
        waits: options.feedback?.linkedSnapshotsEnabled()
          ? (options.coordination?.activePullRequestWaits() ?? [])
          : [],
        links: options.links.candidates(),
        sessions(ids) {
          const result = new Map<string, WorkChat>();
          const rows = events.workMapSessions(ids);
          const latest = new Map<string, string>();
          for (const row of rows.values()) {
            if (!latest.has(row.conversationId))
              latest.set(
                row.conversationId,
                orchestration.lastStartedConversationSessionId(
                  row.conversationId,
                ),
              );
          }
          const successors = events.workMapSessions(
            [...new Set(latest.values())].filter((id) => !rows.has(id)),
          );
          const access = new Map<string, boolean>();
          for (const row of rows.values()) {
            const id = row.conversationId;
            if (!access.has(id))
              access.set(
                id,
                orchestration.canUserReadConversation(id, authority),
              );
            if (
              !access.get(id) ||
              !orchestration.canUserReadSession(row.sessionId, authority)
            )
              continue;
            const current = latest.get(id) ?? row.sessionId;
            const tip = rows.get(current) ?? successors.get(current);
            const state = active.has(current)
              ? 'active'
              : hidden[id] || hidden[current]
                ? 'hidden'
                : settled[id]
                  ? 'settled'
                  : !tip || ['closed', 'dead', 'error'].includes(tip.status)
                    ? 'ended'
                    : 'idle';
            result.set(row.sessionId, {
              id,
              sessionId: row.sessionId,
              at: row.at,
              agent: row.agent,
              title: row.title,
              project: row.project,
              state,
            });
          }
          return result;
        },
      };
    },
  });
}
