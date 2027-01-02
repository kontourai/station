import { EXTERNAL_SESSION_HISTORY_PREVIEW } from '@kontourai/station-contracts/orchestration';
import { Hono } from 'hono';
import {
  FeaturePreviewNotOfferedError,
  type FeaturePreviewRegistry,
  FeaturePreviewUnavailableHereError,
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
 * Previews retired on 2026-12-21 that today's client still reads as "this
 * Station serves it", listed only where a personal Station serves the
 * feature (`personalHost`). Each is `graduated`: the SDK keeps it, Settings
 * offers no switch and counts none, and the registry refuses to change it,
 * since none has a bind. A retired preview that was on everywhere has no
 * entry (owner rule 15): its reads were collapsed to plain code, and
 * `scripts/feature-preview-docs-check.mjs` fails on one listed here. Entries
 * whose routes only some compositions serve, or whose value follows a
 * setting, are kept by runtime composition with the registry's
 * `keepGraduated` instead.
 */
const GRADUATED_PREVIEWS: readonly {
  id: string;
  label: string;
  description: string;
  personalHost?: true;
}[] = [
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
      logger.warn('Failed to read the Desktop nearby discovery setting', {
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
              'Turn on Desktop nearby discovery in Settings → Host options on this Station.',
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
      if (
        error instanceof FeaturePreviewNotOfferedError ||
        error instanceof FeaturePreviewUnavailableHereError
      ) {
        // Through the shared sanitized boundary rather than raw `.message`:
        // same text for this typed error, and the route-error-egress gate's
        // reviewed list stays reserved for cases that genuinely need it.
        // Refused before anything was stored: a client may say so.
        return c.json(
          { success: false, error: errorMessage(error), persisted: false },
          error instanceof FeaturePreviewNotOfferedError ? 404 : 409,
        );
      }
      logger.error('Failed to update feature preview', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
