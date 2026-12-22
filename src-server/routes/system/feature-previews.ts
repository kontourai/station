import {
  EXTERNAL_SESSION_HISTORY_PREVIEW,
  STAGED_CONVERSATION_HANDOFF_PREVIEW,
} from '@kontourai/station-contracts/orchestration';
import { PROJECT_CHECKOUT_FRESHNESS_PREVIEW_ID } from '@kontourai/station-contracts/project-checkout-freshness';
import { Hono } from 'hono';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import {
  FeaturePreviewNotOfferedError,
  type FeaturePreviewRegistry,
} from '../../services/feature-previews/feature-preview-registry.js';
import type { ExternalSessionHistorySettingsStore } from '../../services/orchestration/external-session-history-settings.js';
import type { Logger } from '../../utils/logger.js';
import {
  errorMessage,
  featurePreviewUpdateSchema,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';

/**
 * Previews that graduated, still listed as on for clients released before
 * they did. Those clients keep a feature's controls behind the preview's
 * presence (Guided engine setup: the installer pane and the Station-tool
 * choice), so without the entry they would lose them after their host
 * upgrades. A current client drops every entry marked `transitional`. It has
 * no bind and no toggle: it only answers a read. Remove each entry once no
 * supported client still reads it.
 */
const TRANSITIONAL_PREVIEWS = [
  {
    id: 'guided-engine-setup',
    label: 'Guided engine setup',
    description:
      'Now part of Station, so it stays on. Install, sign in and choose Station tools on each engine’s page.',
    enabled: true,
    transitional: true,
  },
  // UI-only previews that graduated together (#6294): an older client hides
  // each control unless the preview reads as on.
  {
    id: 'continue-interrupted-turn',
    label: 'Continue after restart',
    description:
      'Now part of Station, so it stays on. Continue appears on a turn a restart cut off.',
    enabled: true,
    transitional: true,
  },
  {
    id: 'visual-skills',
    label: 'Visual skills',
    description:
      'Now part of Station, so it stays on. Installed visual skills appear when you start a chat.',
    enabled: true,
    transitional: true,
  },
  {
    id: 'inbox-task-questions',
    label: 'Inbox Task questions',
    description:
      'Now part of Station, so it stays on. Inbox Task rows link to their open questions.',
    enabled: true,
    transitional: true,
  },
  {
    id: 'project-library',
    label: 'Project Library',
    description: 'Now part of the Files tab on personal Stations.',
    enabled: true,
    transitional: true,
  },
] as const;

/**
 * Previews that graduated on 2026-12-21 and that clients released since
 * December 4 still read, so `transitional` would hide them. Each reads as on
 * and `graduated`, which Settings leaves out of its switches. Previews whose
 * routes some Stations do not serve register theirs with the registry's
 * `keepGraduated` where they are served instead.
 */
const GRADUATED_PREVIEWS = [
  {
    id: 'pull-request-workspace',
    label: 'Pull request workspace',
    description:
      'Now part of Station, so it stays on. Pull requests open beside their list. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: 'repository-auth-details',
    label: 'Repository sign-in details',
    description:
      'Now part of Project Sources. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: PROJECT_CHECKOUT_FRESHNESS_PREVIEW_ID,
    label: 'Stale checkout warning',
    description:
      'Now part of Workspace settings. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: 'several-model-start',
    label: 'Start on several models',
    description:
      'Now part of Station, so it stays on. Choose Add model in Run settings. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: 'start-workspace-choice',
    label: 'Chat workspace choice',
    description:
      'Now part of Station, so it stays on. Choose the workspace when you start a Project chat. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: STAGED_CONVERSATION_HANDOFF_PREVIEW.id,
    label: STAGED_CONVERSATION_HANDOFF_PREVIEW.label,
    description:
      'Now part of Station, so it stays on. Switch agent stages the change for your next message. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: 'task-capabilities',
    label: 'Task capabilities',
    description:
      'Now part of Task Details. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: 'task-collaboration',
    label: 'Task collaboration',
    description:
      'Now part of Task rooms. Sharing a Task reviews its audience first. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
  {
    id: 'task-inbox-actions',
    label: 'Task Inbox actions',
    description:
      'Now part of Chats. This switch can no longer be changed.',
    enabled: true,
    graduated: true,
  },
] as const;

/** The catalog is derived from runtime consumers; no raw-state list route exists. */
export function createFeaturePreviewRoutes(
  previews: FeaturePreviewRegistry,
  logger: Logger,
  {
    hostSettings = false,
    coordinatorNotes = false,
    externalSessionHistory,
    chatLogRequests,
  }: {
    hostSettings?: boolean;
    /** This Station keeps coordinator notes (not hosted, durable store). */
    coordinatorNotes?: boolean;
    /**
     * Third-party history graduated to a setting on 2026-12-18. Older
     * clients open History's third-party browser only while this preview
     * reads as on, so the entry mirrors the setting's master switch. Absent
     * where the routes are not served (hosted Stations).
     */
    externalSessionHistory?: Pick<
      ExternalSessionHistorySettingsStore,
      'enabled'
    >;
    /**
     * Reads the saved `chatServerLogApproval` setting. Present only where
     * agents can ask in chat to read the server logs, which hosted Stations
     * never offer; Settings shows the setting only beside this entry.
     */
    chatLogRequests?: () => Promise<boolean>;
  } = {},
) {
  const app = new Hono();
  const externalHistoryEntry = () =>
    externalSessionHistory
      ? [
          {
            id: EXTERNAL_SESSION_HISTORY_PREVIEW,
            label: 'Third-party history',
            description:
              'Now a setting in Host options, with a choice for each engine. This switch can no longer be changed.',
            enabled: externalSessionHistory.enabled(),
            graduated: true,
          },
        ]
      : [];
  const chatLogRequestsEntry = async () => {
    if (!chatLogRequests) return [];
    let enabled = false;
    try {
      enabled = await chatLogRequests();
    } catch (error) {
      // The entry says the setting exists here; an unreadable config must
      // not take the rest of the catalog down with it.
      logger.warn('Failed to read the log requests setting', { error });
    }
    return [
      {
        id: 'chat-server-log-approval',
        label: 'Log requests in chat',
        description:
          'Now a setting in Permissions and safety. This switch can no longer be changed.',
        enabled,
        graduated: true,
      },
    ];
  };
  // Clients that already filter "transitional" still need these entries to
  // open the feature. Hosted Stations have no workload settings routes and no
  // coordinator.
  const compatibilityEntries = [
    ...TRANSITIONAL_PREVIEWS,
    ...GRADUATED_PREVIEWS,
    ...(hostSettings
      ? [
          {
            id: 'workload-budget-settings',
            label: 'Workload budget settings',
            description:
              'Now part of Host options. This switch can no longer be changed.',
            enabled: true,
            graduated: true,
          },
        ]
      : []),
    // Graduated 2026-12-18: older Home pages show the coordinator's notes
    // only while this entry reads as on.
    ...(coordinatorNotes
      ? [
          {
            id: 'coordinator-picture',
            label: 'Coordinator working picture',
            description:
              'Now part of Coordinator chat. This switch can no longer be changed.',
            enabled: true,
            graduated: true,
          },
        ]
      : []),
  ];
  previews.bind({
    id: 'hidden-warnings',
    label: 'Hide warnings until they change',
    description:
      'Hide allowance warnings on this device until their condition changes. Show them again from Notifications settings.',
  });
  const desktopNearby = previews.bind({
    id: 'desktop-nearby',
    label: 'Desktop Nearby discovery',
    description:
      'Allow a connected Windows or macOS desktop app to browse local-network Station advertisements for a bounded foreground request. Results still require explicit pairing.',
  });
  previews.bind({
    id: 'permissions-preview',
    label: 'Preview approval modes',
    description: 'See which saved approval mode a new chat would start with.',
  });

  app.get('/desktop-nearby/admission', (c) => {
    try {
      requireFeaturePreview(
        desktopNearby,
        'desktop-nearby',
        'Desktop Nearby discovery',
      );
      return c.json({ success: true, data: { enabled: true } });
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404);
      throw error;
    }
  });

  app.get('/', async (c) => {
    try {
      // `previews.graduated()`: entries composition keeps for a preview
      // whose setting can still be off (Chat images from the host), read
      // from that setting on every answer.
      return c.json({
        success: true,
        data: [
          ...previews.list(),
          ...compatibilityEntries,
          ...previews.graduated(),
          ...externalHistoryEntry(),
          ...(await chatLogRequestsEntry()),
        ],
      });
    } catch (error) {
      logger.error('Failed to load feature previews', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.put('/:id', validate(featurePreviewUpdateSchema), async (c) => {
    try {
      const body = getBody(c);
      const preview = await previews.setEnabled(param(c, 'id'), body.enabled);
      return c.json({ success: true, data: preview });
    } catch (error) {
      if (error instanceof FeaturePreviewNotOfferedError) {
        // Through the shared sanitized boundary rather than raw `.message`:
        // same text for this typed error, and the route-error-egress gate's
        // reviewed list stays reserved for cases that genuinely need it.
        // Refused before anything was stored: a client may say so.
        return c.json(
          { success: false, error: errorMessage(error), persisted: false },
          404,
        );
      }
      logger.error('Failed to update feature preview', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
