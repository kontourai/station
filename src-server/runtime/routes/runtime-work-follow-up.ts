import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type { WorkChat } from '@kontourai/station-contracts/work-follow-up';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import { settleRetiredPreviewChoice } from '../../services/feature-previews/retired-preview-choices.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY } from '../../services/orchestration/conversation-acknowledgement-store.js';
import type { ConversationWorkStateStore } from '../../services/orchestration/conversation-work-state-store.js';
import type { DelegationResultDelivery } from '../../services/orchestration/delegation-result-delivery.js';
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
    feedback?: PullRequestFeedbackRuntime;
    coordination?: DelegationResultDelivery;
    resolutions: ConversationWorkStateStore;
  },
) {
  const events = context.orchestrationEventStore;
  if (!events) return;
  // Work map graduated on 2026-12-21. Clients from before then show it only
  // while this entry reads as on; it is listed where Work map is composed.
  context.featurePreviews.keepGraduated({
    id: 'work-follow-up',
    label: 'Work map',
    description:
      'Now part of Station for the personal Station owner. This switch can no longer be changed.',
    enabled: () => true,
  });
  const orchestration = context.orchestrationService;
  const home = context.configLoader.getProjectHomeDir();
  let noticesHeld = true;
  const workFollowUp = new WorkFollowUp({
    home,
    noticesHeld: () => noticesHeld,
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
                orchestration.currentConversationSessionId(row.conversationId),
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
  // A home that had the preview saved off keeps its alerts and daily summary
  // off once, before the scheduler may send either.
  void settleRetiredPreviewChoice(
    home,
    'work-follow-up',
    'graduated',
    async (saved) => {
      if (saved === false) await workFollowUp.pauseNoticesForRetiredPreview();
    },
  ).then(
    () => {
      noticesHeld = false;
    },
    (error: unknown) =>
      context.logger.warn(
        'Work map notices stay held: the retired preview choice could not be settled.',
        { error },
      ),
  );
  return workFollowUp;
}
