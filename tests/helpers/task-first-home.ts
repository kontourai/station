import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { KnowledgeSourceCapabilities } from '@kontourai/station-contracts/knowledge-store';
import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import {
  localProjectResourceId,
  PROJECT_IDENTITY_NOT_PREPARED_CODE,
  type ProjectResolutionView,
} from '@kontourai/station-contracts/project-identity';
import type { ProjectWorkingConfigurationView } from '@kontourai/station-contracts/project-working-configuration';
import type { SkillExperienceInventoryV1 } from '@kontourai/station-contracts/skill-experience';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { TaskPullRequestFactsProjection } from '@kontourai/station-contracts/task-lane';
import type { OwnAccessView } from '@kontourai/station-contracts/tool-library';
import type {
  BrowserPaneAccessView,
  BrowserSessionView,
} from '@kontourai/station-contracts/workspace-browser-pane';
import type {
  WorkspaceFileChanges,
  WorkspaceFilePreview,
} from '@kontourai/station-contracts/workspace-file-preview';
import type { WorkspacePaneHostActionCatalog } from '@kontourai/station-contracts/workspace-pane-host-contribution';
import type {
  getProjectS3Capabilities,
  KnowledgeAdapterSummary,
} from '@kontourai/station-sdk/client';
import type { SessionWorktreeSettlementRead } from '@kontourai/station-sdk/worktree-settlement';
import { expect, type Locator, type Page } from '@playwright/test';
import type { PluginPublishInspection } from '../../src-ui/src/views/project-page/pluginPublishClient';
import { createLongSessionEventWindowHandler } from '../fixtures/long-session';
import { agentConnectionFixture } from './connection-fixtures';
import {
  E2E_STATION_CAPABILITIES,
  E2E_STATION_COMPATIBILITY,
  installE2EWorkspacePaneCatalog,
} from './current-station-contract';
import { foregroundMessageReceiptEnvelope } from './execution-receipt';
import { rejectUnexpectedFixtureRequest } from './fixture-audit';
import { modelPicker } from './model-picker';
import { mockConversationEvents } from './orchestration';
import { runSetupControl } from './run-setup';
import { fulfillStationShellRead } from './station-shell-fixtures';
import { installVisualViewportFixture } from './visual-viewport';

const project = {
  id: 'p1',
  slug: 'station',
  name: 'Station',
  hasWorkingDirectory: true,
  workingDirectory: '/workspace/station',
  layoutCount: 1,
  hasKnowledge: false,
  agents: ['codex-agent'],
  createdAt: '2026-07-12T00:00:00Z',
  updatedAt: '2026-07-13T00:00:00Z',
};

/** The app config both config routes answer with — one object, one truth. */
const APP_CONFIG = {
  builtinAgentEngineConnectionId: null,
  firstRun: { status: 'skipped' },
};

/** A body that is already a complete API envelope. */
export function rawJson(body: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

export function json(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, data }),
  };
}

export interface HomeHistoryRefresh {
  rowTitle: string;
  failTasks: boolean;
  task?: TaskRecord;
  taskResponse?: Promise<void>;
}

export async function mockTaskFirstHome(
  page: Page,
  options: {
    sessionEvents?: Array<Record<string, unknown>>;
    historyCount?: number;
    historyAge?: 'recent' | 'mixed';
    historyUpdatedAt?: number;
    historyRefresh?: HomeHistoryRefresh;
    commands?: Array<Record<string, unknown>>;
    workflowTasks?: Array<Record<string, unknown>>;
    delegatedConversation?: boolean;
    nativeExecution?: { model: string };
    /**
     * The project's own default Model, a second model the Codex runtime
     * catalog also lists. Absent, the project names none and the agent
     * default (`gpt-5.3-codex`) applies.
     */
    projectDefaultModel?: string;
    /** Lists Station Assistant too, the only Agent Help asks. */
    assistant?: boolean;
  } = {},
) {
  // A catch-up read after live delivery must replay the same turn.
  const sessionEvents = () => [
    ...(options.sessionEvents ?? []),
    ...mockConversationEvents(page, 'task-first-home', ['task-first-home']),
  ];
  const taskSession = {
    threadId: 'task-first-home',
    provider: options.nativeExecution ? 'station-agent' : 'codex',
    model: options.nativeExecution?.model ?? 'gpt-5.3-codex',
    projectSlug: 'station',
    assignedAgentSlug: 'codex-agent',
    status: 'ready',
    lifecycleState: 'ready',
    createdAt: '2026-07-12T00:00:00Z',
    updatedAt: '2026-07-13T00:00:00Z',
    isLoaded: true,
    isPersisted: true,
    get eventCount() {
      return sessionEvents().length;
    },
    ...(options.delegatedConversation
      ? {
          conversationId: 'task-first-home',
          controlMode: 'station-owned',
          answerability: { answerable: true },
        }
      : {}),
    delegation: {
      taskId: 'task:task-first-home',
      environmentId: 'environment-current',
      environmentName: 'Current environment',
      connectionId: 'codex',
      targetKind: 'agent-app',
      targetId: 'codex',
      projectSlug: 'station',
      mode: 'isolated-child',
    },
  };
  const historyUpdatedAt = options.historyUpdatedAt ?? Date.now();
  const historyCount = options.historyCount ?? 0;
  const historySessions = historyCount
    ? Array.from({ length: historyCount }, (_, index) => {
        const ageMs =
          options.historyAge === 'mixed' && index >= 4
            ? (8 + (82 * (index - 4)) / Math.max(1, historyCount - 5)) *
              86_400_000
            : index * 60_000;
        const updatedAt = historyUpdatedAt - ageMs;
        return {
          ...taskSession,
          threadId: `history-${index}`,
          conversationId: `conversation-${index}`,
          displayTitle: `History session ${index}`,
          eventCount: 0,
          delegation: undefined,
          lifecycleState: 'completed',
          status: 'closed',
          createdAt:
            options.historyAge === 'mixed'
              ? new Date(updatedAt - 60_000).toISOString()
              : taskSession.createdAt,
          updatedAt: new Date(updatedAt).toISOString(),
        };
      })
    : [taskSession];
  await installVisualViewportFixture(page);
  await page.addInitScript(() => {
    localStorage.setItem('recentAgents', JSON.stringify(['codex-agent']));
    localStorage.setItem('station:onboarding-setup-dismissed', '1');
  });
  await page.route('**/events', (route) => route.abort());
  await page.route('**/acp/connections', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json([]))
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    '**/agents/codex-agent/conversations/task-first-home/messages',
    (route) => route.fulfill(json([])),
  );
  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schemaVersion: 1,
        environmentId: '11111111-1111-4111-8111-111111111111',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        compatibility: E2E_STATION_COMPATIBILITY,
        capabilities: E2E_STATION_CAPABILITIES,
      }),
    }),
  );
  /*
   * Routed by its OWN pattern rather than only inside the `/api/` handler:
   * `useConfigQuery` requests `${apiBase}/config/app`, and when
   * `apiBase` is same-origin that path never enters the `/api/` handler at
   * all — which is why the existing branch there had no observable effect.
   * A glob ending in `config/app` matches both spellings (written without the
   * leading wildcards here because they would close this comment), and
   * Playwright prefers the last-registered route.
   */
  await page.route('**/config/app', (route) => route.fulfill(json(APP_CONFIG)));
  // Home's automations read is not under `/api`; the audit owns its answer.
  await page.route('**/scheduler/jobs', rejectUnexpectedFixtureRequest);
  await page.route('**/api/**', async (route) => {
    const requestUrl = new URL(route.request().url());
    const path = requestUrl.pathname;
    if (
      route.request().method() === 'GET' &&
      path === '/api/projects/creation-requests'
    ) {
      await route.fulfill(json({ available: false }));
      return;
    }
    if (
      route.request().method() === 'GET' &&
      path === '/api/browser/projects/station/access'
    ) {
      const access: BrowserPaneAccessView = {
        projectId: project.id,
        role: 'operator',
        principalKey: 'operator',
        operator: true,
        browser: 'not-ready',
      };
      await route.fulfill(json(access));
      return;
    }
    if (
      route.request().method() === 'GET' &&
      path === '/api/browser/sessions' &&
      new URL(route.request().url()).searchParams.get('projectSlug') ===
        project.slug
    ) {
      const sessions: BrowserSessionView[] = [];
      await route.fulfill(json(sessions));
      return;
    }
    // `PluginRegistry.ts:207-212` destructures `{ plugins }` off the RAW body
    // and iterates it; the `{success,data}` envelope this handler falls back to
    // makes it throw, degrade, and present the non-dismissible "Extensions
    // unavailable" chrome banner — which then sits over the header menus at
    // `--layer-notice` (9000) and swallowed the Help menu's first item.
    if (path === '/api/plugins') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ plugins: [] }),
      });
      return;
    }
    if (path === '/api/system/identity') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bootId: 'task-first-home-fixture' }),
      });
      return;
    }
    if (path === '/api/system/status') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: {},
          },
          capabilities: { chat: { ready: true, source: 'codex' } },
        }),
      });
      return;
    }
    if (path === '/api/config/app') {
      await route.fulfill(json(APP_CONFIG));
      return;
    }
    if (path === '/api/projects') {
      await route.fulfill(json([project]));
      return;
    }
    // #3391: the start composer's run-location read. Empty: the composer
    // names each project's stored folder, as before this read existed.
    if (path === '/api/projects/run-locations') {
      await route.fulfill(json({}));
      return;
    }
    if (
      path === '/api/projects/station/plugin-publish' &&
      route.request().method() === 'GET'
    ) {
      const inspection: PluginPublishInspection = {
        plugin: null,
        reason: 'not-a-plugin',
      };
      await route.fulfill(json(inspection));
      return;
    }
    if (path === '/api/projects/station') {
      await route.fulfill(
        json(
          options.projectDefaultModel
            ? { ...project, defaultModel: options.projectDefaultModel }
            : project,
        ),
      );
      return;
    }
    if (route.request().method() === 'GET') {
      const projectReads: Record<string, unknown> = {
        '/api/knowledge/adapters': [] satisfies KnowledgeAdapterSummary[],
        '/api/knowledge/capabilities': {
          canManageSources: true,
          canAttachLegacy: true,
          canCheckHostPaths: true,
        } satisfies KnowledgeSourceCapabilities,
        '/api/knowledge/s3-sources/capabilities': {
          enabled: false,
          canManage: false,
        } satisfies Awaited<ReturnType<typeof getProjectS3Capabilities>>,
        '/api/projects/station/resolution': {
          posture: 'backing',
          resources: [
            {
              state: 'bound',
              resourceId: localProjectResourceId(project.slug),
              path: project.workingDirectory,
            },
          ],
          primary: {
            named: true,
            resourceId: localProjectResourceId(project.slug),
          },
        } satisfies ProjectResolutionView,
        '/api/projects/station/working-configuration': {
          projectId: project.id,
          sourceDigest: 'home-fixture-source',
          rootIdentity: 'home-fixture-root',
          sources: [],
          omissions: [],
          suggested: {
            rules: [],
            validationCommands: [],
            completionCriteria: '',
            checkpoints: [],
            evidencePointers: [],
          },
          current: null,
          stale: false,
        } satisfies ProjectWorkingConfigurationView,
        '/api/tasks/pull-request-facts': {
          observedAt: '2026-07-13T00:00:00Z',
          tasks: {},
        } satisfies TaskPullRequestFactsProjection,
      };
      if (Object.hasOwn(projectReads, path)) {
        await route.fulfill(json(projectReads[path]));
        return;
      }
      if (path === '/api/projects/station/room') {
        await route.fulfill({
          status: 404,
          json: { error: { code: 'project_room_not_found' } },
        });
        return;
      }
      if (path === '/api/tool-library/access') {
        const access: OwnAccessView = {
          principalId: 'human:local:operator',
          name: 'Home fixture',
          station: {
            name: 'Station',
            operator: true,
            canInstallTools: true,
          },
          projects: [
            {
              id: project.id,
              slug: project.slug,
              name: project.name,
              role: 'operator',
              canManageAgents: true,
              canManageTools: true,
              canExecute: true,
            },
          ],
        };
        await route.fulfill({
          json: {
            success: true,
            data: access,
            principalId: access.principalId,
          },
        });
        return;
      }
    }
    // The project-scoped launcher reads the portable identity. This fixture's
    // Project never prepared one, which the real route answers with its
    // discriminated not-prepared 404 (`project-identity-routes.ts`).
    if (
      path === '/api/projects/station/identity' &&
      route.request().method() === 'GET'
    ) {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error:
            'This Project has no prepared portable identity. Prepare it explicitly before placing it elsewhere.',
          code: PROJECT_IDENTITY_NOT_PREPARED_CODE,
        }),
      });
      return;
    }
    // The delegation launcher asks whether this person may review a Station
    // enrollment (useTaskConnectionAccess, #6324). This fixture's person is
    // not the operator and has the Local task connections preview off, which
    // the real route answers with its preview-disabled refusal
    // (peer-credential-routes.ts, feature-preview-refusal.ts).
    if (
      path === '/api/environments/peers/enrollments' &&
      route.request().method() === 'GET'
    ) {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error:
            'Enable Local task connections in Settings → Advanced → Feature previews.',
          code: 'feature_preview_disabled',
          previewId: 'owner-task-connections',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        }),
      });
      return;
    }
    // A Project's Overview start form reads the chosen engine's accounts to
    // show who a chat would run as. This fixture's Codex connection is
    // signed in with its default account.
    if (
      path === '/api/connections/agent/codex/accounts' &&
      route.request().method() === 'GET'
    ) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            engine: 'codex',
            activeProfileRef: null,
            allowed: { signIn: true },
            accounts: [
              {
                ref: null,
                label: 'Default account',
                authState: 'authenticated',
                login: 'device-code',
                signInAllowed: true,
              },
            ],
          },
        }),
      });
      return;
    }
    // The New chat draft reads the skill-experience inventory (#3201). This
    // fixture installs none, which the route answers with an empty inventory.
    if (
      path === '/api/skills/experiences' &&
      route.request().method() === 'GET'
    ) {
      const inventory: SkillExperienceInventoryV1 = {
        experiences: [],
        diagnostics: [],
      };
      await route.fulfill(json(inventory));
      return;
    }
    // Opening a changed file from the active-work panel mounts the project
    // file-preview pane, which reads the bounded preview route.
    if (
      path === '/api/projects/station/file-preview' &&
      route.request().method() === 'POST'
    ) {
      const preview: WorkspaceFilePreview = {
        path: 'src-ui/src/App.tsx',
        status: 'ready',
        renderKind: 'text',
        content: 'export function App() {}\n',
      };
      await route.fulfill(json(preview));
      return;
    }
    // The pane then reads that file's changes against HEAD (#3365): the file
    // came from the active-work changed-files list, so it has a patch, in the
    // `{ success, data }` envelope the real route uses
    // (src-server/routes/projects/workspace-pane-previews.ts). Only the
    // previewed file's own read is declared; any other body falls through to
    // the fixture audit and fails the test by name.
    if (
      path === '/api/projects/station/file-preview/changes' &&
      route.request().method() === 'POST' &&
      route.request().postData() ===
        JSON.stringify({ path: 'src-ui/src/App.tsx' })
    ) {
      const changes: WorkspaceFileChanges = {
        state: 'changed',
        base: 'HEAD',
        patch:
          'diff --git a/src-ui/src/App.tsx b/src-ui/src/App.tsx\n' +
          'index e69de29..8b7a6f1 100644\n' +
          '--- a/src-ui/src/App.tsx\n' +
          '+++ b/src-ui/src/App.tsx\n' +
          '@@ -0,0 +1 @@\n' +
          '+export function App() {}\n',
      };
      await route.fulfill(json(changes));
      return;
    }
    if (path === '/api/projects/station/layouts') {
      await route.fulfill(
        json([{ id: 'l1', slug: 'coding', name: 'Coding', type: 'coding' }]),
      );
      return;
    }
    if (path === '/api/projects/station/workflow/tasks') {
      await route.fulfill(json(options.workflowTasks ?? []));
      return;
    }
    if (path === '/api/orchestration/sessions/read-model') {
      const historyRefresh = options.historyRefresh;
      const sessions = historyRefresh
        ? historySessions.map((session, index) =>
            index === 0
              ? { ...session, displayTitle: historyRefresh.rowTitle }
              : session,
          )
        : historySessions;
      await route.fulfill(json(sessions));
      return;
    }
    if (
      path === '/api/tasks' &&
      route.request().method() === 'GET' &&
      new URL(route.request().url()).searchParams.size === 0 &&
      options.historyRefresh
    ) {
      await options.historyRefresh.taskResponse;
      await route.fulfill(
        options.historyRefresh.failTasks
          ? {
              status: 503,
              json: { success: false, error: 'Tasks unavailable' },
            }
          : json(
              options.historyRefresh.task ? [options.historyRefresh.task] : [],
            ),
      );
      return;
    }
    if (
      path === '/api/conversations/task-first-home/open' &&
      route.request().method() === 'GET'
    ) {
      const resolution: ConversationOpenResolution = {
        status: 'resolved',
        conversation: {
          id: taskSession.threadId,
          title: 'New chat',
          agentSlug: agentId(taskSession.assignedAgentSlug),
          source: 'runtime',
          createdAt: taskSession.createdAt,
          updatedAt: taskSession.updatedAt,
          messageCount: 0,
          mutable: false,
          answerability: { answerable: true },
        },
        currentSessionId: taskSession.threadId,
        execution: {
          sessionId: taskSession.threadId,
          agentId: agentId(taskSession.assignedAgentSlug),
          provider: taskSession.provider,
          engineConnectionId: options.nativeExecution ? undefined : 'codex',
          model: taskSession.model,
        },
        transcript: { available: true, owner: 'runtime', messageCount: 0 },
        canContinue: true,
        answerability: { answerable: true },
        recoveryActions: [],
      };
      await route.fulfill(json(resolution));
      return;
    }
    if (
      path === '/api/orchestration/pane-host/station/catalog' &&
      route.request().method() === 'GET'
    ) {
      // This project has built-in panes and no installed package actions.
      await route.fulfill(
        json({
          projectSlug: 'station',
          support: 'supported',
          complete: true,
          contributions: [],
        } satisfies WorkspacePaneHostActionCatalog),
      );
      return;
    }
    // The open fixture chat's per-conversation reads, in the shapes the
    // daily-driver shell declares: nothing scheduled, nothing queued, no
    // terminal runs, and a turn directory derived from the fixture's events.
    if (route.request().method() === 'GET') {
      const url = new URL(route.request().url());
      if (
        path ===
        '/api/orchestration/sessions/task-first-home/turns/task-first-home-start/basis'
      ) {
        await route.fulfill({
          status: 404,
          json: { success: false, error: 'Answer Basis unavailable' },
        });
        return;
      }
      if (path === '/api/me/notifications') {
        await route.fulfill(json([]));
        return;
      }
      if (
        path ===
        '/api/orchestration/sessions/task-first-home/worktree-settlement'
      ) {
        await route.fulfill(json({ settlement: null, worktree: null }));
        return;
      }
      if (path === '/api/orchestration/agent-schedule/task-first-home') {
        await route.fulfill(json({ wakeUps: [], jobProposals: [], jobs: [] }));
        return;
      }
      // What a new chat in the project starts with: the fixed default, no
      // last-used start recorded, no approval layer.
      if (path === '/api/projects/station/chat-defaults') {
        await route.fulfill(
          json({
            version: 'station.project-chat-defaults/v1',
            projectSlug: 'station',
            model: { selection: 'fixed', lastUsed: [] },
            approvalMode: { selection: 'fixed', resolved: { source: 'none' } },
          } satisfies ProjectChatDefaultsView),
        );
        return;
      }
      if (path === '/api/orchestration/conversations/task-first-home/inbox') {
        await route.fulfill(json({ entries: [] }));
        return;
      }
      if (
        path === '/api/terminal/runs' &&
        url.searchParams.get('conversationId') === 'task-first-home'
      ) {
        await route.fulfill(json({ runs: [] }));
        return;
      }
      if (
        path ===
          '/api/orchestration/session-reads/task-first-home/turn-directory' &&
        !url.searchParams.has('cursor')
      ) {
        const events = sessionEvents() as Array<{
          method?: string;
          turnId?: unknown;
          createdAt?: string;
          prompt?: string;
        }>;
        if (events.length === 0) {
          await route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: 'Session not found',
            }),
          });
          return;
        }
        const turns = events.flatMap((event) => {
          if (
            event.method !== 'turn.started' ||
            typeof event.turnId !== 'string'
          )
            return [];
          const terminal = events.find(
            (item) =>
              item.turnId === event.turnId && item.method === 'turn.completed',
          );
          return [
            {
              turnId: event.turnId,
              startedAt: event.createdAt,
              request: event.prompt,
              outcome: terminal ? 'completed' : 'open',
            },
          ];
        });
        await route.fulfill(
          json({
            session: {
              conversationId: 'task-first-home',
              turnCount: turns.length,
            },
            turns: turns.reverse(),
            nextCursor: null,
          }),
        );
        return;
      }
    }
    const historyWindow = path.match(
      /^\/api\/orchestration\/sessions\/history-(\d+)\/event-window$/,
    );
    if (historyWindow && options.historyCount) {
      const query = new URL(route.request().url()).searchParams;
      if (
        route.request().method() !== 'GET' ||
        Number(historyWindow[1]) >= options.historyCount ||
        query.get('direction') !== 'newest' ||
        query.get('turnLimit') !== '1' ||
        query.has('cursor')
      )
        return rejectUnexpectedFixtureRequest(route);
      await createLongSessionEventWindowHandler({
        threadId: `history-${historyWindow[1]}`,
        provider: taskSession.provider,
        availableTurns: () => [],
      })(route);
      return;
    }
    const historyInventory = path.match(
      /^\/api\/orchestration\/sessions\/history-(\d+)\/inventory$/,
    );
    if (
      (path === '/api/orchestration/sessions/task-first-home/inventory' ||
        (historyInventory &&
          Number(historyInventory[1]) < (options.historyCount ?? 0))) &&
      route.request().method() === 'GET' &&
      requestUrl.searchParams.get('scope') === 'whole-session' &&
      !requestUrl.searchParams.has('turnId')
    ) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'Session inventory unavailable',
        }),
      });
      return;
    }
    if (
      path ===
        '/api/orchestration/sessions/task-first-home/worktree-settlement' &&
      route.request().method() === 'GET'
    ) {
      await route.fulfill(
        json({
          settlement: null,
          worktree: null,
        } satisfies SessionWorktreeSettlementRead),
      );
      return;
    }
    if (path === '/api/orchestration/sessions/task-first-home') {
      await route.fulfill(
        json({ session: taskSession, events: sessionEvents() }),
      );
      return;
    }
    if (
      path === '/api/orchestration/sessions/task-first-home/event-window' ||
      path === '/api/orchestration/conversations/task-first-home/event-window'
    ) {
      const events = sessionEvents();
      await route.fulfill(
        json({
          protocolVersion: 1,
          ...(path.includes('/conversations/')
            ? {
                conversationId: 'task-first-home',
                currentSessionId: 'task-first-home',
                handoffs: [],
              }
            : { session: taskSession }),
          events: events.map((event, index) => ({
            sequence: index + 1,
            event,
          })),
          hasMore: false,
          watermark: events.length,
        }),
      );
      return;
    }
    if (
      path === '/api/orchestration/sessions/task-first-home/flow-run' ||
      path === '/api/orchestration/sessions/task-first-home/builder-run'
    ) {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'No Flow run bound to session',
        }),
      });
      return;
    }
    if (path === '/api/orchestration/delegations/options') {
      await route.fulfill(
        json({
          environment: {
            id: 'environment-current',
            name: 'Current environment',
            kind: 'current',
          },
          project: { slug: 'station' },
          targets: [
            {
              id: 'codex',
              kind: 'agent-app',
              name: 'Codex',
              ready: true,
              defaultModel: 'gpt-5.3-codex',
              models: [],
              capabilities: {
                resume: true,
                interrupt: true,
                approvals: true,
                modelSelection: true,
              },
            },
          ],
        }),
      );
      return;
    }
    if (
      path === '/api/orchestration/commands' &&
      route.request().method() === 'POST'
    ) {
      options.commands?.push(
        route.request().postDataJSON() as Record<string, unknown>,
      );
      await route.fulfill(json({ dispatched: true }));
      return;
    }
    if (
      path === '/api/orchestration/chat' &&
      route.request().method() === 'POST'
    ) {
      const input = route.request().postDataJSON() as Record<string, unknown>;
      options.commands?.push({ type: 'sendExecutionMessage', input });
      // The receipt envelope is already `{success,data}`: wrapping it in
      // `json()` again hides `providerTurnId` and sends every Send down the
      // "may have started" indeterminate branch.
      await route.fulfill(
        rawJson(
          foregroundMessageReceiptEnvelope({
            conversationId: 'task-first-home',
            providerTurnId: 'task-first-home-start',
            resolution: options.nativeExecution
              ? { provider: 'station-agent' }
              : undefined,
            agent:
              typeof (input.target as { agent?: unknown } | undefined)
                ?.agent === 'string'
                ? (input.target as { agent: string }).agent
                : 'codex-agent',
          }),
        ),
      );
      return;
    }
    const continueMatch = path.match(
      /^\/api\/orchestration\/chat\/([^/]+)\/continue$/,
    );
    if (continueMatch && route.request().method() === 'POST') {
      const input = route.request().postDataJSON() as Record<string, unknown>;
      options.commands?.push({
        type: 'continueExecutionMessage',
        threadId: decodeURIComponent(continueMatch[1]),
        input,
      });
      await route.fulfill(
        rawJson(
          foregroundMessageReceiptEnvelope({
            conversationId: decodeURIComponent(continueMatch[1]),
            agent: 'codex-agent',
            resolution: options.nativeExecution
              ? { provider: 'station-agent' }
              : undefined,
          }),
        ),
      );
      return;
    }
    if (path === '/api/agents') {
      await route.fulfill(
        json([
          {
            slug: 'codex-agent',
            name: 'Codex',
            model: 'gpt-5.3-codex',
            execution: { agentConnectionId: 'codex' },
          },
          ...(options.assistant
            ? [
                {
                  slug: 'station',
                  name: 'Station Assistant',
                  model: 'gpt-5.3-codex',
                  execution: { agentConnectionId: 'codex' },
                },
              ]
            : []),
        ]),
      );
      return;
    }
    // The Privacy page's telemetry destinations read the saved keys.
    if (path === '/api/secret-bindings' && route.request().method() === 'GET') {
      await route.fulfill(json([]));
      return;
    }
    if (path === '/api/knowledge/roots' && route.request().method() === 'GET') {
      await route.fulfill(json([]));
      return;
    }
    if (
      path === '/api/knowledge/status' &&
      route.request().method() === 'GET'
    ) {
      await route.fulfill(
        json({
          vectorDb: null,
          embedding: null,
          stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
        }),
      );
      return;
    }
    if (
      path === '/api/connections/agents' ||
      (path === '/api/connections' && route.request().method() === 'GET')
    ) {
      await route.fulfill(
        json([
          agentConnectionFixture({
            id: 'codex',
            kind: 'agent',
            type: 'codex',
            name: 'Codex Runtime',
            enabled: true,
            capabilities: ['agent-runtime', 'file-input'],
            config: { executionClass: 'external' },
            status: 'ready',
            runtimeCatalog: {
              source: 'live',
              models: [
                {
                  id: 'gpt-5.3-codex',
                  name: 'gpt-5.3-codex',
                  originalId: 'gpt-5.3-codex',
                },
                ...(options.projectDefaultModel
                  ? [
                      {
                        id: options.projectDefaultModel,
                        name: options.projectDefaultModel,
                        originalId: options.projectDefaultModel,
                      },
                    ]
                  : []),
              ],
              builtInModels: [],
            },
            prerequisites: [],
          }),
        ]),
      );
      return;
    }
    if (path === '/api/models') {
      await route.fulfill(
        json([
          {
            modelId: 'gpt-5.3-codex',
            modelName: 'GPT-5.3 Codex',
            outputModalities: ['TEXT'],
          },
        ]),
      );
      return;
    }
    if (
      route.request().method() === 'GET' &&
      /^\/api\/orchestration\/(?:sessions|conversations)\/codex-agent%3A\d+\/(?:checkpoints|event-window)$/.test(
        path,
      )
    ) {
      await route.fulfill({
        status: 404,
        json: {
          success: false,
          error: 'This draft has not started an execution Session',
        },
      });
      return;
    }
    if (
      route.request().method() === 'GET' &&
      path === '/api/projects/station/layouts/coding'
    ) {
      await route.fulfill(
        json({
          id: 'l1',
          slug: 'coding',
          name: 'Coding',
          type: 'coding',
          config: {},
        }),
      );
      return;
    }
    if (
      route.request().method() === 'GET' &&
      path === '/api/projects/station/conversations'
    ) {
      await route.fulfill(json([]));
      return;
    }
    if (
      route.request().method() === 'GET' &&
      [
        '/api/coding/git/log',
        '/api/projects/station/knowledge',
        '/api/projects/station/knowledge/namespaces',
        '/api/projects/station/knowledge/status',
        '/api/projects/station/operating-state/availability',
        '/api/projects/station/work-items',
        '/api/projects/station/flow/definitions',
        '/api/projects/station/readiness',
        '/api/projects/station/trust-bundles',
        '/api/tasks/task%3Atask-first-home/room',
        '/api/tasks/task%3Atask-first-home/room/events',
      ].includes(path)
    ) {
      await route.fulfill({
        status: 503,
        json: {
          success: false,
          error: 'Optional project source unavailable in this Home fixture',
        },
      });
      return;
    }
    if (
      route.request().method() === 'GET' &&
      [
        '/api/orchestration/sessions/task-first-home/checkpoints',
        '/api/projects/layouts/available',
      ].includes(path)
    ) {
      await route.fulfill(json([]));
      return;
    }
    if (
      route.request().method() === 'GET' &&
      path === '/api/mobile-devices/agent-reveals'
    ) {
      await route.fulfill({ status: 404, json: { success: false } });
      return;
    }
    if (await fulfillStationShellRead(route)) return;
    await rejectUnexpectedFixtureRequest(route);
  });
  await installE2EWorkspacePaneCatalog(page, {
    projectId: project.id,
    projectSlug: project.slug,
    layoutSlug: 'coding',
  });
  await page.route('**/api/coding/git/status**', (route) => {
    expect(new URL(route.request().url()).searchParams.get('path')).toBe(
      project.workingDirectory,
    );
    return route.fulfill(
      json({
        isRepo: true,
        repoRoot: project.workingDirectory,
        branch: 'feat/contextual-active-work',
        changes: [' M src-ui/src/App.tsx'],
        staged: 0,
        unstaged: 1,
        untracked: 0,
        lastCommit: null,
        ahead: 0,
        behind: 0,
      }),
    );
  });
}

export async function openComposerModelPicker(page: Page, composer: Locator) {
  await (
    await runSetupControl(composer, (panel) =>
      panel.getByRole('button', { name: /^Agent: / }),
    )
  ).click();
  const agents = page.getByRole('dialog', { name: 'Choose agent' });
  await expect(agents).toBeVisible();
  await agents
    .getByRole('button', { name: /^Model: / })
    .first()
    .click();
  const picker = modelPicker(page);
  await expect(picker).toBeVisible();
  return picker;
}
