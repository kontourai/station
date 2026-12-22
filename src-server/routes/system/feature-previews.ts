import {
  EXTERNAL_SESSION_HISTORY_PREVIEW,
  SIDE_CHATS_PREVIEW,
  STAGED_CONVERSATION_HANDOFF_PREVIEW,
} from '@kontourai/station-contracts/orchestration';
import { PROJECT_CHECKOUT_FRESHNESS_PREVIEW_ID } from '@kontourai/station-contracts/project-checkout-freshness';
import { Hono } from 'hono';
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
 * Previews retired on 2026-12-21 (owner decision: retire every preview but
 * Chat workspace) that a client still reads. Clients released before then
 * show each feature only while its preview reads as on, and clients released
 * since December 4 drop `transitional` entries before a feature sees them,
 * so each entry is `graduated`: the SDK keeps it, Settings offers no switch
 * and counts none, and the registry refuses to change it, since none has a
 * bind. `personalHost` entries are listed only where a personal Station
 * serves the feature. Entries whose routes only some compositions serve, or
 * whose value follows a setting, are kept by runtime composition with the
 * registry's `keepGraduated` instead. Remove each entry once no supported
 * client still reads it.
 */
const GRADUATED_PREVIEWS: readonly {
  id: string;
  label: string;
  description: string;
  personalHost?: true;
}[] = [
  {
    id: 'continue-in-project',
    label: 'Save to Project',
    description:
      'Now part of a chat’s More menu. This switch can no longer be changed.',
  },
  {
    id: 'kept-worktree-sizes',
    label: 'Kept worktree sizes',
    description:
      'Now part of Project settings → Workspace. This switch can no longer be changed.',
  },
  {
    id: 'parallel-worktree',
    label: 'Parallel worktree changes',
    description:
      'Now part of checkpoint details. This switch can no longer be changed.',
  },
  {
    id: 'project-pause-archive',
    label: 'Pause Projects',
    description:
      'Now part of Project settings → General. This switch can no longer be changed.',
  },
  {
    id: 'project-sharing-setting',
    label: 'Project sharing setting',
    description:
      'Now part of Settings → System. This switch can no longer be changed.',
  },
  // Current clients also read this entry: they offer Project memory and
  // usage, and save coordinator and Task models, only while it reads as on.
  {
    id: 'project-coordination',
    label: 'Project memory, models and usage',
    description:
      'Now part of Project settings. This switch can no longer be changed.',
  },
  // Older builds of the Ops Cockpit reference pane open only while this
  // entry reads as on.
  {
    id: 'ops-cockpit',
    label: 'Ops Cockpit',
    description:
      'Now part of the installed Ops Cockpit layout. This switch can no longer be changed.',
  },

  {
    id: 'draft-references',
    label: 'Draft references',
    description:
      'Now part of Station, so it stays on. Add Task context, visual replies and Browser notes to drafts.',
  },
  {
    id: 'adaptive-skill-questions',
    label: 'Adaptive skill questions',
    description:
      'Now part of Station, so it stays on. Answer visual skill questions one at a time.',
  },
  {
    id: 'global-find',
    label: 'Global find',
    description:
      'Now part of Station, so it stays on. Search Tasks, messages and commands together.',
  },
  {
    id: 'conversation-mcp',
    label: 'Station in other apps',
    description:
      'Now part of Station, so it stays on. Connect local MCP apps to chats from Station → Devices.',
  },
  {
    id: 'apps-library',
    label: 'Apps library',
    description:
      'Now part of Station, so it stays on. Browse and personalize your Boards from Your apps.',
  },
  {
    id: 'hidden-warnings',
    label: 'Hide warnings until they change',
    description:
      'Now part of Station, so it stays on. Hide a warning until it changes, and show it again from Notifications settings.',
  },
  {
    id: 'attention-snooze',
    label: 'Attention snooze',
    description:
      'Now part of Station, so it stays on. Snooze an inbox item until a chosen time.',
  },
  {
    id: 'conversation-resolution',
    label: 'Open and Settled inbox',
    description:
      'Now part of Station, so it stays on. Conversations stay Open until you settle them.',
  },
  {
    id: 'appearance-studio',
    label: 'Appearance studio',
    description:
      'Now part of Station, so it stays on. Style controls, saved themes and theme files in Appearance.',
  },

  {
    personalHost: true,
    id: 'browser-experience',
    label: 'Browser experience',
    description:
      'Now part of Station, so it stays on. Browser zoom, appearance, shortcuts and visible agent actions.',
  },
  {
    personalHost: true,
    id: 'browser-artifacts',
    label: 'Browser artifacts',
    description:
      'Now part of Station, so it stays on. Browser annotation, recording and network diagnostics.',
  },
  {
    personalHost: true,
    id: 'device-developer-loop',
    label: 'Device developer loop',
    description:
      'Now part of Station, so it stays on. App logs, Device clips and agent-open auto-float.',
  },
  {
    personalHost: true,
    id: 'device-lab',
    label: 'Device lab',
    description:
      'Now part of Station, so it stays on. Reserve disposable devices from the Device pane.',
  },
  {
    personalHost: true,
    id: 'context-cache-inspector',
    label: 'Context and cache inspector',
    description:
      'Now part of Station, so it stays on. See Station Agent context and cache measurements in Usage.',
  },
  {
    personalHost: true,
    id: 'context-compaction',
    label: 'Context compaction',
    description:
      'Now part of Station, so it stays on. Compact a Station Agent chat from Usage or with /compact.',
  },

  {
    id: 'permissions-preview',
    label: 'Preview approval modes',
    description:
      'Now part of Settings → Permissions and safety. This switch can no longer be changed.',
  },
  {
    id: 'usage-views',
    label: 'Usage views',
    description:
      'Now part of Monitoring → Usage. This switch can no longer be changed.',
  },
  {
    id: 'usage-by-agent',
    label: 'Usage by agent',
    description:
      'Now part of Monitoring → Usage. This switch can no longer be changed.',
  },
  {
    id: 'usage-status-capsule',
    label: 'Usage status in the header',
    description:
      'Now part of the header. This switch can no longer be changed.',
  },
  {
    id: 'session-goals',
    label: 'Session goals',
    description:
      'Now part of Chat settings. This switch can no longer be changed.',
  },
  // Clients read these as "this host serves it": Knowledge sources and
  // `station knowledge snapshot` for scoped recall, the Station menu, Fleet
  // page and Project task placement for Station Fleet.
  {
    id: 'scoped-recall',
    label: 'Scoped recall',
    description: 'Now part of Knowledge. This switch can no longer be changed.',
  },
  {
    id: 'station-fleet-dashboard',
    label: 'Station Fleet',
    description:
      'Now part of the Station menu. This switch can no longer be changed.',
  },

  {
    id: 'pull-request-workspace',
    label: 'Pull request workspace',
    description:
      'Now part of Station, so it stays on. Pull requests open beside their list. This switch can no longer be changed.',
  },
  {
    id: 'repository-auth-details',
    label: 'Repository sign-in details',
    description:
      'Now part of Project Sources. This switch can no longer be changed.',
  },
  {
    id: PROJECT_CHECKOUT_FRESHNESS_PREVIEW_ID,
    label: 'Stale checkout warning',
    description:
      'Now part of Workspace settings. This switch can no longer be changed.',
  },
  {
    id: 'several-model-start',
    label: 'Start on several models',
    description:
      'Now part of Station, so it stays on. Choose Add model in Run settings. This switch can no longer be changed.',
  },
  {
    id: 'start-workspace-choice',
    label: 'Chat workspace choice',
    description:
      'Now part of Station, so it stays on. Choose the workspace when you start a Project chat. This switch can no longer be changed.',
  },
  {
    id: STAGED_CONVERSATION_HANDOFF_PREVIEW.id,
    label: STAGED_CONVERSATION_HANDOFF_PREVIEW.label,
    description:
      'Now part of Station, so it stays on. Switch agent stages the change for your next message. This switch can no longer be changed.',
  },
  {
    id: 'task-capabilities',
    label: 'Task capabilities',
    description:
      'Now part of Task Details. This switch can no longer be changed.',
  },
  {
    id: 'task-collaboration',
    label: 'Task collaboration',
    description:
      'Now part of Task rooms. Sharing a Task reviews its audience first. This switch can no longer be changed.',
  },
  {
    id: 'task-inbox-actions',
    label: 'Task Inbox actions',
    description: 'Now part of Chats. This switch can no longer be changed.',
  },
  {
    id: 'citations',
    label: 'Citations',
    description:
      'Now part of Station, so it stays on. Cite any message, tool output or visual reply and comment on a quote.',
  },
  {
    id: 'integration-content-trust',
    label: 'Content trust settings',
    description:
      'Now part of Station, so it stays on. Each server in Customize → Tools shows its trust settings.',
  },
  {
    id: 'pull-request-references',
    label: 'Pull request references',
    description:
      'Now part of Station, so it stays on. Type # in a chat reply to reference a pull request.',
  },

  {
    id: 'navigation-history',
    label: 'Back and Forward',
    description:
      'Now part of Station on desktop. This switch can no longer be changed.',
  },
  {
    id: 'send-and-start-another',
    label: 'Send and start another',
    description:
      'Now part of the chat dock. This switch can no longer be changed.',
  },
  {
    id: 'prompt-links',
    label: 'Prompt links',
    description: 'Now part of Station. This switch can no longer be changed.',
  },
  {
    id: 'native-attention-badge',
    label: 'iPhone attention badge',
    description:
      'Now part of the iPhone app. This switch can no longer be changed.',
  },
  {
    id: 'linux-tray-actions',
    label: 'Linux tray actions',
    description:
      'Now part of the Linux desktop app. This switch can no longer be changed.',
  },
  {
    id: 'native-project-browser',
    label: 'Native Project browser',
    description:
      'Now part of the Browser pane. This switch can no longer be changed.',
  },
  {
    id: 'inline-browser-activity',
    label: 'Inline browser activity',
    description:
      'Now part of conversations. This switch can no longer be changed.',
  },
  {
    id: 'station-voice',
    label: 'Station Voice',
    description:
      'Now part of chats and Settings › Chat and voice. This switch can no longer be changed.',
  },
  {
    id: 'settings-overview',
    label: 'Settings overview',
    description:
      'Now part of Station, so it stays on. Settings opens to an overview of your account, this device and your Stations.',
  },
  {
    id: 'notification-inbox',
    label: 'Notification inbox',
    description:
      'Now part of Station, so it stays on. Review requests beside the list and group notifications by Project.',
  },
  {
    id: SIDE_CHATS_PREVIEW,
    label: 'Side chats',
    description:
      'Now part of Station, so it stays on. Open a side chat from a chat’s More menu.',
  },
];

/** The catalog is derived from runtime consumers; no raw-state list route exists. */
export function createFeaturePreviewRoutes(
  previews: FeaturePreviewRegistry,
  logger: Logger,
  {
    hostSettings = false,
    personalHost = false,
    coordinatorNotes = false,
    pairedStationChats = false,
    externalSessionHistory,
    chatLogRequests,
    desktopNearbyDiscovery,
  }: {
    hostSettings?: boolean;
    /** Not a shared tenant: this Station serves the Browser and Device panes. */
    personalHost?: boolean;
    /** This Station keeps coordinator notes (not hosted, durable store). */
    coordinatorNotes?: boolean;
    /** This Station serves chats on paired Stations (not hosted). */
    pairedStationChats?: boolean;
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
    /** Reads the saved `desktopNearbyDiscovery` setting (default off). */
    desktopNearbyDiscovery?: () => Promise<boolean>;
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
    ...GRADUATED_PREVIEWS.filter(
      (entry) => personalHost || !entry.personalHost,
    ).map(({ personalHost: _served, ...entry }) => ({
      ...entry,
      enabled: true,
      graduated: true as const,
    })),
    // Clients, including today's, offer chats on paired Stations only while
    // this entry reads as on, so it is listed only where the routes serve
    // them.
    ...(pairedStationChats
      ? [
          {
            id: 'paired-station-chats',
            label: 'Paired Station chats',
            description:
              'Now part of Station, so it stays on. Start and continue chats on paired Stations from New chat.',
            enabled: true,
            graduated: true,
          },
        ]
      : []),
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
          // Graduated 2026-12-21. Clients show private memory controls only
          // while this entry reads as on; hosted Stations do not offer it.
          {
            id: 'private-memory',
            label: 'Private memory',
            description:
              'Now part of Your knowledge and chat start options. This switch can no longer be changed.',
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

  // The desktop app's admission check, at the path desktop apps released
  // while this was the `desktop-nearby` preview still call. It now reads the
  // `desktopNearbyDiscovery` setting; off, unset or unreadable refuses.
  app.get('/desktop-nearby/admission', async (c) => {
    let enabled = false;
    try {
      enabled = (await desktopNearbyDiscovery?.()) === true;
    } catch (error) {
      logger.warn('Failed to read the Desktop Nearby discovery setting', {
        error,
      });
    }
    return enabled
      ? c.json({ success: true, data: { enabled: true } })
      : c.json(
          {
            success: false,
            code: 'desktop_nearby_off',
            error:
              'Turn on Desktop Nearby discovery in Settings → Host options on this Station.',
          },
          404,
        );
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
