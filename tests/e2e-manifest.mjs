import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

// Loaded by the two checks that parse a spec, so that reading this list needs
// no installed package (scripts/browser-specs-by-hand.mjs reads it without).
let ts;
const loadTypeScript = () => {
  ts ??= createRequire(import.meta.url)('typescript-api');
};

export const E2E_AUDIT_PATTERN =
  /localhost:(3141|3000|5274)|waitForTimeout\(|test\.skip\(/;

export const E2E_TARGET_AUDIT_PATTERN =
  /process\.env\.(PW_API_BASE_URL|STATION_PORT)|(?:fetch\(\s*|=\s*)[`'"]http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(3141|3000|5274)/;

export const E2E_VACUOUS_ASSERTION_PATTERN = /expect\(\s*true\s*\)/;
export const E2E_INVALID_TEST_INFO_PATTERN = /async\s*\(\s*\{[^}]*\btestInfo\b/;

function propertyName(property) {
  return ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
    ? property.name.text
    : null;
}

function isTestInfoOutputPath(expression) {
  return (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    ts.isIdentifier(expression.expression.expression) &&
    expression.expression.expression.text === 'testInfo' &&
    expression.expression.name.text === 'outputPath'
  );
}

function isGalleryOutputPath(filePath, expression) {
  return (
    filePath === 'tests/screenshots.spec.ts' &&
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 'join' &&
    ts.isIdentifier(expression.arguments[0]) &&
    expression.arguments[0].text === 'GALLERY_DIR'
  );
}

/** Persisted screenshots must use Playwright's per-test output ownership. */
export function e2eArtifactPathErrors(filePath, text) {
  loadTypeScript();
  const source = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const errors = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'screenshot' &&
      node.arguments.length > 0
    ) {
      const options = node.arguments[0];
      if (!ts.isObjectLiteralExpression(options)) {
        errors.push(`${filePath} uses non-inspectable screenshot options.`);
      } else {
        for (const property of options.properties) {
          if (ts.isSpreadAssignment(property)) {
            errors.push(
              `${filePath} uses non-inspectable screenshot option spread.`,
            );
            continue;
          }
          const name = propertyName(property);
          if (name === null) {
            errors.push(
              `${filePath} uses a computed screenshot option name that cannot prove artifact ownership.`,
            );
            continue;
          }
          if (name !== 'path') continue;
          if (
            !ts.isPropertyAssignment(property) ||
            (!isTestInfoOutputPath(property.initializer) &&
              !isGalleryOutputPath(filePath, property.initializer))
          ) {
            errors.push(
              `${filePath} screenshot path must use testInfo.outputPath(...).`,
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return errors;
}

/** The one fixture allowed to build a foreground chat receipt literal. */
export const FOREGROUND_RECEIPT_FIXTURE = 'tests/helpers/execution-receipt.ts';

const FOREGROUND_CHAT_ROUTE_FRAGMENT = '/api/orchestration/chat';

function isForegroundChatRouteLiteral(node) {
  return (
    ts.isStringLiteralLike(node) &&
    node.text.includes(FOREGROUND_CHAT_ROUTE_FRAGMENT)
  );
}

function containsForegroundChatRouteLiteral(node) {
  let found = false;
  const visit = (candidate) => {
    if (isForegroundChatRouteLiteral(candidate)) {
      found = true;
      return;
    }
    ts.forEachChild(candidate, visit);
  };
  visit(node);
  return found;
}

/** A path-router branch is a mock only when it actually fulfils a route. */
function containsRouteFulfill(node) {
  let found = false;
  const visit = (candidate) => {
    if (
      ts.isCallExpression(candidate) &&
      ts.isPropertyAccessExpression(candidate.expression) &&
      candidate.expression.name.text === 'fulfill'
    ) {
      found = true;
      return;
    }
    ts.forEachChild(candidate, visit);
  };
  visit(node);
  return found;
}

/**
 * A route handler that only reads the request and forwards it to the real
 * Station (`route.request()`, `route.fetch()`), never fulfilling it or handing
 * the route to anything else: an intercept that holds or observes a real
 * send, not a receipt mock. Anything else is treated as a mock.
 */
function isPassThroughRouteHandler(handler) {
  if (
    !handler ||
    !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) ||
    handler.parameters.length === 0 ||
    !ts.isIdentifier(handler.parameters[0].name)
  )
    return false;
  const routeName = handler.parameters[0].name.text;
  let passThrough = !containsRouteFulfill(handler.body);
  const visit = (candidate) => {
    if (!passThrough) return;
    if (ts.isIdentifier(candidate) && candidate.text === routeName) {
      const parent = candidate.parent;
      if (
        !parent ||
        !ts.isPropertyAccessExpression(parent) ||
        parent.expression !== candidate ||
        !['request', 'fetch'].includes(parent.name.text)
      )
        passThrough = false;
      return;
    }
    ts.forEachChild(candidate, visit);
  };
  visit(handler.body);
  return passThrough;
}

/**
 * archive#3800: a mocked `POST /api/orchestration/chat` is only ACCEPTED when
 * its body carries the exact provider turn identity — `readExecutionReceipt`
 * (`packages/sdk/src/client/execution.ts:126-137`) and the route itself
 * (`src-server/routes/orchestration/orchestration.ts:689-701`) both refuse a
 * receipt without `providerTurnId` as `foreground_message_indeterminate`. Six
 * product specs hand-wrote that body without it, so every "send succeeds"
 * assertion in them was proving the indeterminate FAILURE branch.
 *
 * The check is derived, not a name list: a receipt is recognised by its own
 * shape (`conversationId` + `sessionId` + `target` + `resolution`), and the
 * only file allowed to build one is the shared fixture — which is typed
 * against the SDK's `ForegroundMessageReceipt` and therefore cannot omit a
 * required field. A spec that reaches for the route without that fixture is
 * reported even if today's literal happens to be complete, because the
 * envelope (`{ success, data }`) is just as load-bearing as the field.
 */
export function foregroundReceiptFixtureErrors(filePath, text) {
  loadTypeScript();
  if (filePath === FOREGROUND_RECEIPT_FIXTURE) return [];
  const source = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const errors = [];
  let mocksChatRoute = false;
  let importsFixture = false;
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier) &&
      node.moduleSpecifier.text
        .replace(/\.js$/, '')
        .endsWith('execution-receipt')
    ) {
      importsFixture = true;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'route' &&
      node.arguments.length > 0 &&
      isForegroundChatRouteLiteral(node.arguments[0]) &&
      !isPassThroughRouteHandler(node.arguments[1])
    ) {
      mocksChatRoute = true;
    }
    if (
      ts.isIfStatement(node) &&
      containsForegroundChatRouteLiteral(node.expression) &&
      containsRouteFulfill(node.thenStatement)
    ) {
      mocksChatRoute = true;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const names = new Set(
        node.properties
          .map((property) =>
            property.name &&
            (ts.isIdentifier(property.name) ||
              ts.isStringLiteral(property.name))
              ? property.name.text
              : null,
          )
          .filter(Boolean),
      );
      if (
        names.has('conversationId') &&
        names.has('sessionId') &&
        names.has('target') &&
        names.has('resolution')
      ) {
        const line =
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        errors.push(
          `${filePath}:${line} builds a foreground chat receipt inline; use foregroundMessageReceipt()/foregroundMessageReceiptEnvelope() from ${FOREGROUND_RECEIPT_FIXTURE}.`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (mocksChatRoute && !importsFixture) {
    errors.push(
      `${filePath} mocks ${FOREGROUND_CHAT_ROUTE_FRAGMENT} without the shared foreground-receipt fixture (${FOREGROUND_RECEIPT_FIXTURE}).`,
    );
  }
  return errors;
}

export const E2E_BUCKETS = [
  'product',
  'first-run',
  'starter-clean-install',
  'smoke-live',
  'extended',
  'screenshot',
  'quarantine',
  'android',
];

export const PR_BROWSER_SMOKE_CONTRACT = {
  budgetMinutes: 18,
  workers: 1,
  retries: 0,
  isolation: 'temp-home-and-dynamic-loopback-ports',
  flakePolicy: 'fail-and-fix-no-retry',
  requiredObservations: [
    ...[320, 390, 412].map((width) => ({
      path: 'tests/cross-runtime-chat-switching.spec.ts',
      title: `mobile start composer owns project choice at ${width}x844 with touch-safe actions`,
    })),
    {
      path: 'tests/chat-inventory-drilldown-mobile.spec.ts',
      title: 'reads an authored input and lays it out at 390x844',
    },
  ],
  journeys: [
    {
      path: 'tests/connect-modal.spec.ts',
      journey:
        'manual connection consent, keyboard access, and saved host management',
    },
    {
      path: 'tests/connect-remote-auth-recovery.spec.ts',
      journey:
        'phone connection access and authenticated recovery before protected bootstrap',
    },
    {
      path: 'tests/csp-shell.spec.ts',
      journey: 'built shell startup and connection recovery navigation',
    },
    {
      path: 'tests/ui-crud-smoke.spec.ts',
      journey: 'live project and connected-agent CRUD',
    },
    {
      path: 'tests/orchestration-chat-flow.spec.ts',
      journey: 'canonical chat, tool activity, and approval flow',
    },
    {
      path: 'tests/cross-runtime-chat-switching.spec.ts',
      journey:
        'deterministic provider continuity plus mobile daily-driver containment',
    },
    {
      path: 'tests/pr-smoke-live-chat-send.spec.ts',
      journey:
        'station#4537 item 2: one real turn dispatched through POST /api/orchestration/chat into a real local model server, inside the merge gate itself',
    },
    {
      path: 'tests/chat-inventory-drilldown-mobile.spec.ts',
      journey:
        'Chat Details at 390x844: a real authored input read back and measured on a phone',
    },
    {
      path: 'tests/terminal-mobile-keyboard.spec.ts',
      journey:
        '#3994: a phone soft keyboard types, deletes and sends a command in a real Coding shell, and a shell shown again after a second shell tab redraws its screen',
    },
  ],
  // Run in the same lane, on the same server, only when one of `inputs`
  // changed. A directory ends in `/`; anything else is one file.
  whenChanged: [
    {
      path: 'tests/notifications-inbox.spec.ts',
      journey:
        'Inbox and bell: approvals, questions, snooze and updates at 390 and 1440px',
      inputs: [
        // This list, so a change to it runs the spec once.
        'tests/e2e-manifest.mjs',
        'tests/notifications-inbox.spec.ts',
        'tests/helpers/developer-previews.ts',
        'tests/helpers/execution-receipt.ts',
        'tests/helpers/fixture-audit.ts',
        'tests/helpers/lazy-surface-readiness.ts',
        'tests/helpers/route-view-readiness.ts',
        'tests/helpers/station-shell-fixtures.ts',
        'src-ui/src/components/attention/',
        'src-ui/src/components/notifications/',
        'src-ui/src/pages/inbox/',
        // Shared approval and alert parts these surfaces draw.
        'src-ui/src/components/ActionOverflowMenu.css',
        'src-ui/src/components/ActionOverflowMenu.tsx',
        'src-ui/src/components/ActionRow.css',
        'src-ui/src/components/ActionRow.tsx',
        'src-ui/src/components/DecisionChoices.css',
        'src-ui/src/components/DecisionChoices.tsx',
        'src-ui/src/components/conversation/useApprovalAnswering.ts',
        'src-ui/src/components/status/approvalReveal.ts',
        'src-ui/src/contexts/ToastContext.tsx',
        'src-ui/src/hooks/orchestration/answerRequest.ts',
        'src-ui/src/hooks/orchestration/approvalHandlers.ts',
        // The composer inside a question's reply.
        'src-ui/src/components/chat/ChatInputArea.tsx',
        'src-ui/src/components/chat/ComposerMessageField.tsx',
        'src-ui/src/components/chat/chat.css',
        'src-ui/src/components/control-surfaces.css',
        'src-ui/src/index.css',
        // Which answers a request offers.
        'packages/contracts/src/attention.ts',
        'packages/contracts/src/input-request.ts',
        'packages/contracts/src/notification.ts',
        'packages/sdk/src/client/request-inspection.ts',
        'packages/sdk/src/query-domains/attention.ts',
        'packages/sdk/src/query-domains/notifications.ts',
        'packages/shared/src/input-request.ts',
      ],
    },
    {
      path: 'tests/home-placeholder.spec.ts',
      journey:
        'Start of Home: nothing moves when it replaces its placeholder, and a file that is late is waited for',
      inputs: [
        'tests/e2e-manifest.mjs',
        'tests/home-placeholder.spec.ts',
        'tests/helpers/fixture-audit.ts',
        'tests/helpers/orchestration.ts',
        'tests/helpers/task-first-home.ts',
        // The placeholder and what takes its place.
        'src-ui/src/app-shell/HomeRoutePendingSkeleton.tsx',
        'src-ui/src/components/chat-start/',
        'src-ui/src/components/header/CommandPaletteEntry.tsx',
        'src-ui/src/components/home/HomeStartComposer.tsx',
        'src-ui/src/components/project-sidebar/',
        'src-ui/src/index.css',
        'src-ui/src/views/HomeView.css',
        'src-ui/src/views/HomeView.tsx',
        // How the start waits for its files.
        'scripts/vite-import-retry.ts',
        'scripts/vite-start-packs.ts',
        'scripts/vite-station-parts.mjs',
        'src-ui/index.html',
        'src-ui/src/app-shell/ShellBootBoundary.tsx',
        'src-ui/src/boot.ts',
        'src-ui/src/components/LazyBoundary.tsx',
        'src-ui/src/components/CommandPaletteHost.tsx',
        'src-ui/src/components/StationPreparingSurface.tsx',
        'src-ui/src/components/recoverLazyBoundaries.ts',
        'src-ui/src/components/startup-screen.css',
        'src-ui/src/lib/reload-station.ts',
        'src-ui/src/lib/startup-presentation.ts',
        'src-ui/src/lib/startup-styles.ts',
        'src-ui/src/lib/startup-wait.ts',
        'src-ui/src/main.tsx',
      ],
    },
    {
      path: 'tests/engine-sign-in-expired.spec.ts',
      journey:
        'an engine login that expired: signed in again from the chat, then the refused message and the waiting ones go on',
      inputs: [
        'tests/engine-sign-in-expired.spec.ts',
        'tests/fixtures/stand-in-claude.mjs',
        'tests/helpers/live-station-task.ts',
        'tests/helpers/stand-in-engine.ts',
        'src-server/providers/adapters/claude-adapter-events.ts',
        'src-server/providers/adapters/claude-usage-limit.ts',
        'src-server/routes/connections/app-home.ts',
        'src-server/services/connections/browser-code-login.ts',
        'src-server/services/connections/connection-service.ts',
        'src-server/services/connections/login-attempts.ts',
        'src-server/services/connections/runtime-auth-health-monitor.ts',
        'src-server/services/orchestration/thread-inbox.ts',
        'src-server/services/projects/attention-projection.ts',
        'src-ui/src/components/chat/transcriptProjection.ts',
        'src-ui/src/components/engine-sign-in/',
        'src-ui/src/hooks/orchestration/turnHandlers.ts',
        'src-ui/src/utils/chatErrorTranslation.ts',
      ],
    },
    {
      path: 'tests/first-start.spec.ts',
      journey:
        'a first start with nothing installed: type once, install, sign in and get the answer; later a refused sign-in is mended in the inbox',
      inputs: [
        'tests/first-start.spec.ts',
        'tests/fixtures/stand-in-claude.mjs',
        'tests/helpers/live-station-task.ts',
        'tests/helpers/stand-in-engine.ts',
        'src-server/domain/agent-registry.ts',
        'src-server/providers/llm/native-engine-installs.ts',
        'src-server/routes/connections/app-home.ts',
        'src-server/services/connections/browser-code-login.ts',
        'src-server/services/connections/login-attempts.ts',
        'src-server/services/projects/attention-projection.ts',
        'src-ui/src/components/attention/AttentionCard.tsx',
        'src-ui/src/components/engine-sign-in/',
        'src-ui/src/components/home/',
        'src-ui/src/hooks/useAddFoundEngine.ts',
        'src-ui/src/hooks/useNewChatSelectionModel.ts',
        'src-ui/src/views/home/HomeSurface.tsx',
      ],
    },
  ],
};

/**
 * The PR browser smoke for a change: every journey, then those whose inputs
 * changed. `null` means the change is unknown, which runs them all.
 *
 * @param {readonly string[] | null} changedPaths
 */
export function getPrSmokeSpecs(changedPaths) {
  return [
    ...PR_BROWSER_SMOKE_CONTRACT.journeys,
    ...PR_BROWSER_SMOKE_CONTRACT.whenChanged.filter(
      ({ inputs }) =>
        changedPaths === null ||
        changedPaths.some((path) =>
          inputs.some((input) =>
            input.endsWith('/') ? path.startsWith(input) : path === input,
          ),
        ),
    ),
  ].map(({ path }) => path);
}

/**
 * Product E2E shares one isolated Station instance. Specs that only use
 * browser-context-local mocks can safely fan out; specs that mutate the live
 * instance, build into a shared fixture, or own child processes must remain
 * exclusive. Keeping both lists explicit makes every new product spec choose a
 * resource class instead of silently inheriting parallel execution.
 */
export const PRODUCT_E2E_EXECUTION_PROFILE = {
  parallelWorkers: 2,
  parallelSafetyExceptions: {
    'tests/boot-stability.spec.ts':
      'browser-local page.route fixtures and staged read and chunk delays installed per page; the only filesystem write is each test’s boot report at its own testInfo.outputPath',
    'tests/chat-dock-row-menu.spec.ts':
      'Every API read is a page.route installed per page by mockChatShell and the shared stored-conversation fixture; Mark done and snooze write only this browser context’s storage.',
    'tests/new-project-choices.spec.ts':
      'Read-only live shell and new-project form; writes only this browser context’s device-local inbox scope and theme.',
    'tests/chat-history-reopen.spec.ts':
      'Owns a unique temporary SQLite directory; shell requests are page-scoped fixtures and the store is closed and removed in finally.',
    'tests/left-panel.spec.ts':
      'Page-scoped Project, chat and request fixtures; opens the Chats page and the dock list in the browser only.',
    'tests/sidebar-geometry.spec.ts':
      'Page-scoped Project and layout fixtures, browser-local workspace map collapse and keyboard focus.',
    'tests/mobile-dock-clearance.spec.ts':
      'read-only geometry and hit-test measurements against the isolated temp-home instance; the only write is a browser-local --safe-bottom on this context document element',
    'tests/flow-gate-verdicts.spec.ts':
      'browser-local fetch fixture installed before navigation',
    'tests/cross-runtime-chat-switching.spec.ts':
      'writes only the runner-supplied per-test observation artifact path',
    'tests/daily-driver-scenarios.spec.ts':
      'writes only the runner-supplied per-scenario observation artifact directory',
    'tests/daily-driver-switching.spec.ts':
      'browser-local page.route mocks installed through tests/helpers/daily-driver-shell.ts; no live-instance or child-process resources',
    'tests/child-transcript-chat.spec.ts':
      'read-only against the isolated temp-home instance; the only writes are this browser context’s own localStorage — the regionArrangement device setting, plus the dock-chrome settings a region write mirrors (station.chatDock.snap, chatDockHeight/chatDockWidth)',
    'tests/project-architecture.spec.ts':
      'browser-local page.route mocks installed before navigation; the only writes are this browser context’s own localStorage — the same regionArrangement and dock-chrome device settings its placement journeys drive',
    'tests/browser-relay-route-acceptance.spec.ts':
      'read-only Connections UI against the runner-owned temporary Station; trust refusal occurs before server enrollment, with only this browser context’s request observation and local page state',
    'tests/buffered-answer-delivery.spec.ts':
      'browser-local orchestration SSE and API fixtures installed before navigation; the only write is this browser context’s device-local Answer delivery preference',
    'tests/lane-q-provider-refusal.spec.ts':
      'Builds the fixture in memory. Browser actions and screenshots use only the page and the test-owned output directory.',
    'tests/home-placeholder.spec.ts':
      'browser-local API fixtures installed before navigation; the spec writes nothing',
    'tests/start-files.spec.ts':
      'browser-local API and file fixtures installed before navigation; the spec writes nothing',
    'tests/task-first-home.spec.ts':
      'browser-local API fixtures installed before navigation; each invocation retains diagnostic JSON and PNGs, including separate desktop captures before and after resizing, under its own testInfo.outputPath',
  },
  parallelSafe: [
    'tests/new-project-choices.spec.ts',
    'tests/first-run-boot-presentation.spec.ts',
    'tests/branding-theme-boot.spec.ts',
    'tests/boot-stability.spec.ts',
    'tests/start-files.spec.ts',
    'tests/buffered-answer-delivery.spec.ts',
    'tests/agents-pane.spec.ts',
    'tests/subagent-transcript-cards.spec.ts',
    'tests/toolbar-reachability.spec.ts',
    'tests/command-palette.spec.ts',
    'tests/composer-file-mentions.spec.ts',
    'tests/composer-pull-request-references.spec.ts',
    'tests/attention-file-replies.spec.ts',
    'tests/dialog-return-focus.spec.ts',
    'tests/component-style.spec.ts',
    'tests/server-older-banner.spec.ts',
    'tests/toggle-contrast.spec.ts',
    'tests/chat-dock-open-helper.spec.ts',
    'tests/agent-editor-geometry.spec.ts',
    'tests/answer-quoting.spec.ts',
    'tests/code-block-actions.spec.ts',
    'tests/model-visibility.spec.ts',
    'tests/pull-request-review.spec.ts',
    'tests/conversation-pull-request-links.spec.ts',
    'tests/image-preview-inspection.spec.ts',
    'tests/pdf-canvas-preview.spec.ts',
    'tests/diagnostics-bundle.spec.ts',
    'tests/monitoring-and-chrome.spec.ts',
    'tests/keyboard-shortcuts.spec.ts',
    'tests/left-panel.spec.ts',
    'tests/sidebar-geometry.spec.ts',
    'tests/project-lifecycle.spec.ts',
    'tests/project-forms.spec.ts',
    'tests/project-architecture.spec.ts',
    'tests/mcp-ui-layout.spec.ts',
    'tests/default-agent-workflow.spec.ts',
    'tests/chat-replay.spec.ts',
    'tests/transcript-load-stability.spec.ts',
    'tests/chat-history-reopen.spec.ts',
    // Every API read is a route of mockChatShell and the spec's own fixtures.
    'tests/chat-dock-inbox-open.spec.ts',
    // Same: mockChatShell plus the shared stored-conversation fixture.
    'tests/chat-dock-row-menu.spec.ts',
    'tests/mobile-dock-clearance.spec.ts',
    'tests/accessibility-core.spec.ts',
    'tests/status-token-contrast.spec.ts',
    'tests/text-ramp-contrast.spec.ts',
    'tests/overlay-elevation-tokens.spec.ts',
    'tests/builtin-runtime-workflow.spec.ts',
    'tests/skills.spec.ts',
    'tests/registry.spec.ts',
    'tests/connections-crud.spec.ts',
    'tests/guided-engine-setup.spec.ts',
    'tests/browser-relay-route-acceptance.spec.ts',
    'tests/credential-recovery-groups.spec.ts',
    'tests/ssh-environments-ui.spec.ts',
    'tests/connect-retry.spec.ts',
    'tests/connect-remote-auth-recovery.spec.ts',
    'tests/plugin-update.spec.ts',
    'tests/schedule-runs.spec.ts',
    'tests/schedule.spec.ts',
    'tests/monitoring.spec.ts',
    'tests/orchestration-provider-picker.spec.ts',
    'tests/project-layout-render-storm.spec.ts',
    'tests/orchestration-chat-flow.spec.ts',
    'tests/inline-browser-activity.spec.ts',
    'tests/browser-pane-standalone.spec.ts',
    'tests/mcp-elicitation-form.spec.ts',
    'tests/mobile-request-sheet.spec.ts',
    'tests/approval-spilled-content.spec.ts',
    'tests/input-request.spec.ts',
    'tests/acp-orchestration-plan.spec.ts',
    'tests/flow-gate-verdicts.spec.ts',
    'tests/veritas-readiness-panel.spec.ts',
    'tests/trust-panel.spec.ts',
    'tests/flow-run-console.spec.ts',
    'tests/orchestration-recovery.spec.ts',
    'tests/new-chat-provider-managed.spec.ts',
    'tests/new-chat-mobile-context-sheet.spec.ts',
    'tests/lane-q-provider-refusal.spec.ts',
    'tests/chat-settings-and-task-notices.spec.ts',
    'tests/notification-deep-link-opening.spec.ts',
    'tests/cross-runtime-chat-switching.spec.ts',
    'tests/daily-driver-scenarios.spec.ts',
    'tests/daily-driver-switching.spec.ts',
    'tests/coding-git-toolbar.spec.ts',
    'tests/diff-review-annotations.spec.ts',
    'tests/first-run-zero-provider.spec.ts',
    'tests/knowledge-onboarding.spec.ts',
    'tests/root-route-restore.spec.ts',
    'tests/home-placeholder.spec.ts',
    'tests/task-first-home.spec.ts',
    'tests/child-transcript-chat.spec.ts',
    'tests/device-pane.spec.ts',
    'tests/connections-sections.spec.ts',
    'tests/connections-computers-ssh.spec.ts',
  ],
  sharedInstanceExclusive: [
    // The private review installs a pane and changes two Station previews.
    'tests/work-follow-up.spec.ts',
    // Starts two real chats, and measures pages that other specs' data would move.
    'tests/appearing-messages.spec.ts',
    // #5869: retains the held automation chat captures.
    'tests/automation-chat-held-visual.spec.ts',
    'tests/station-connection-chat.spec.ts',
    'tests/station-conversation-handoff.spec.ts',
    // Creates real Projects, channels and read markers on the instance.
    'tests/project-channel-navigation.spec.ts',
    // Starts its own Station with local accounts and sharing, pairs browsers
    // and approves an account-bound device, as device-pairing-mobile does.
    'tests/project-room-message-actions.spec.ts',
    // The same isolated Station shape for the live stream (#4798).
    'tests/project-room-live.spec.ts',
    'tests/conversation-surfaces.spec.ts',
    'tests/owned-work-custody.spec.ts',
    // Copies opt-in UI review captures to a shared output directory.
    'tests/engine-app-home-override.spec.ts',
    // Owns its HTTPS listeners, private home, virtual authenticator and CLI child.
    'tests/operator-sessions.spec.ts',
    // Owns real receiver pairing state and temporary credential files.
    'tests/connect-modal.spec.ts',
    // Retains reviewed timeline/restore screenshots under .kontourai/chat-563.
    'tests/conversation-timeline.spec.ts',
    // Retains the short-viewport composer acceptance screenshot beside the
    // conversation timeline evidence under .kontourai/chat-563.
    'tests/mobile-chat-composer.spec.ts',
    // E2E regression lane: every one of these seeds and reads LIVE
    // Station state (agents, skills, model connections) through the
    // authenticated API, because the claim under test is that the surface
    // renders the SERVER's answer rather than a fixture's.
    'tests/agents-readiness-board.spec.ts',
    // The phone journeys save model and tool connections and change the
    // shared Knowledge data directory, even with the transport mocked.
    'tests/connect-reconnect-banner.spec.ts',
    // Seeds and deletes a live agent bound to a missing engine connection, and
    // opens a SECOND browser context whose credential is the runner's own
    // browser session — the one every other spec's cookie is.
    'tests/paired-device-presentation.spec.ts',
    'tests/agents-copy-existing.spec.ts',
    // Creates and deletes a Project with one Task.
    'tests/failed-repair.spec.ts',
    'tests/agents-editor-roundtrip.spec.ts',
    // Saves and restores the operator’s Codex approval default on the shared Station.
    'tests/composer-capabilities.spec.ts',
    // Registers a real ACP engine and releases its turns from the browser test.
    'tests/pending-message-queue.spec.ts',
    // Runs a real engine and renames its chats on the instance.
    'tests/chat-rename-engine.spec.ts',
    'tests/skills-command-surface.spec.ts',
    'tests/mobile-surface-sweep.spec.ts',
    'tests/device-pairing-mobile.spec.ts',
    // Pairs a browser context for real, then REVOKES that device through the
    // authenticated API mid-session — live server state no other spec may see
    // change under it.
    'tests/connection-lost-access-request.spec.ts',
    'tests/plugin-preview.spec.ts',
    // Creates and repairs one invalid plugin directory in the runner-owned
    // temporary home, then removes it and reloads before yielding the server.
    'tests/plugin-rejection-visibility.spec.ts',
    'tests/shell-safe-mode.spec.ts',
    // Seeds exact historical/current-child events only in the managed temporary home.
    'tests/workspace-search-exact-message.spec.ts',
    'tests/survey-review-workbench.spec.ts',
    'tests/fieldwork-review.spec.ts',
    'tests/plugin-dev-hot-reload.spec.ts',
    'tests/external-session-follow.spec.ts',
    'tests/builder-delivery-viewer.spec.ts',
    'tests/meeting-notes.spec.ts',
    'tests/learning-source.spec.ts',
    'tests/knowledge-library.spec.ts',
    // Both drive the REAL API and mutate shared instance state — the agents
    // lane disables every LLM connection to prove the empty case, the skills
    // lane installs a command-enabled skill on the home. Neither can share an
    // instance with a sibling spec.
    'tests/agents-editor-gates.spec.ts',
    'tests/skills-command-routes.spec.ts',
    // Creates a live project, suspends every LLM connection while it runs one
    // real turn in that project, and saves the project's icon.
    'tests/project-icons.spec.ts',
    // D9 resets the whole notification store and acknowledges every pending
    // attention item to get a deterministic bell count. Both Board journeys
    // change the live Project list and create layouts in the shared home.
    'tests/notifications-attention.spec.ts',
    'tests/personal-layouts.spec.ts',
    'tests/board-visibility.spec.ts',
    // Turns the apps preview on and off for the whole instance.
    'tests/undo-finishes.spec.ts',
    // Work Board writes the personal revisioned board through the live API.
    // It cannot share that state with another product browser journey.
    'tests/work-board.spec.ts',
    // #2144 slice 4 promotion (#2146). Settings SAVES: its persistence
    // journeys drive real PUT /config/app writes and read the value back. The
    // reset journey only opens the confirmation and cancels, so it is the
    // writes that carry this. The instance's app configuration is
    // exactly the state every other product journey reads at boot, so this
    // spec cannot run beside one.
    'tests/settings.spec.ts',
  ],
};

export const e2eManifest = [
  {
    path: 'tests/station-conversation-handoff.spec.ts',
    bucket: 'product',
    surface: 'Chat / Station connections',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'Two disposable real Stations and real delegation pairing: a host conversation continues on the paired Station with its history carried, the first turn goes through the relay, and a same-key retry reuses the receiver conversation. Deterministic local HTTP model; no conversation route mocks.',
    exceptions: [],
  },
  {
    path: 'tests/station-connection-chat.spec.ts',
    bucket: 'product',
    surface: 'Chat / Station connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Two disposable real Stations, public owner-Device and delegation pairing, receiver Project selection, held local HTTP provider stream, approval, follow-up, Stop, history and grant narrowing; no authentication or conversation route mocks.',
    exceptions: [],
  },
  {
    path: 'tests/conversation-surfaces.spec.ts',
    bucket: 'product',
    surface: 'Chat / Conversation surfaces',
    tierTarget: 'partial',
    primary: true,
    rationale:
      'Initial host and peer shared dock adoption with real provider streams and approvals; isolated Stations and retained viewport/theme screenshots. Activity, attached sessions and shared history remain separate migrations.',
    exceptions: [],
  },
  {
    path: 'tests/operator-sessions.spec.ts',
    bucket: 'product',
    surface: 'Operator sessions',
    tierTarget: 'full',
    primary: true,
    rationale:
      'S3/S4 real paired-browser sign-in and per-action step-up: real pairing and enrollment, CLI host confirmation and independent access read-back, Chromium virtual authenticator, consent-origin review and assertion, UV refusal, non-operator mutation refusal and host revocation. Owns a private home and ephemeral listeners; no provider or runner operator-cookie substitution.',
    exceptions: [],
  },
  {
    path: 'tests/agents-readiness-board.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Check unavailable and ready Agents on a live Station. An authored Agent switches to a local ACP fixture and back without losing instructions. The generated Agent stays locked. Delayed engine reads then omit a real engine or return an error. Retry must open a draft with the chosen Agent. Phone coverage checks navigation, controls and overflow.',
    exceptions: [],
  },
  {
    path: 'tests/paired-device-presentation.spec.ts',
    bucket: 'product',
    surface: 'System',
    tierTarget: 'full',
    primary: true,
    rationale:
      "station#3843 §4: the same three host-executing affordances driven in BOTH device classes against one live Station, from fixtures that prove their own class first — paired is the suite's default operator-credential context (never home possession by design), host presents the runner's direct-loopback browser session cookie alone. T1 the SSH creator's trust command is host-hands, so paired renders the instruction naming the host, the exact command and an ENABLED Copy control (never disabled, never hidden) while host keeps the bare affordance and names no machine; T2 the Agents row's engine setup is remote-safe, so both keep exactly ONE verb and only the accessible name gains 'on <hostName>'; T3 the Developer log read is remote-safe, so paired states where the full logs are and host renders no such sentence. The non-ready agent row is seeded through the authenticated API and the projection is the live server's; only the unknown-host probe evidence is supplied, because an unconfirmed host key is not reproducible on a runner. Desktop plus a 390x844 variant in each class, each asserting no horizontal document scroll.",
    exceptions: [],
  },
  {
    path: 'tests/connection-lost-access-request.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      "station#3850: the per-row `Request access to <name>` affordance, on the device it is for — one that IS paired, HAS the shell, and whose connection lost access when the owner revoked it from another machine mid-session. device-pairing-mobile.spec.ts covers the OTHER scenario (an unpaired device never reaches the shell and is served by the onboarding gate) and its docblock says so; nothing covered this row. The premise is measured rather than trusted, because `connectionNeedsAccessRequest` correctly withholds this button for a connection whose credential still works and `recordAuthenticatedSuccess` clears the required state on the next accepted response (station#3753, one scenario over): the context pairs for real over the public endpoints, proves it reaches a protected route 200 with NO affordance rendered, and the revoke is proven from the server's own device record. It never reloads — a device with no working credential cannot rebuild the shell, so a reload lands on the gate and proves the opposite (measured) — and it asserts `main#station-main` is still attached, which is the one marker that separates shell from gate at every viewport. Desktop then drives the outcomes end to end: the blocked banner's action opens the connections dialog, the row requests, the owner DENIES and the refusal reaches the device naming the Station that refused it, the row survives its own refusal and is offered again, the owner APPROVES and the connection holds a device session once more. The 390x844 variant proves the surface only — the row renders and clears the 44px touch floor — because the public access-request endpoint admits 5 attempts per 60s PER PEER and every context of a local run is the same peer, so running the journey twice spends 6 and the second retry is refused with no request id (measured). storageState is explicitly empty so the suite-wide operator bearer cannot authenticate around the revoke.",
    exceptions: [],
  },
  {
    path: 'tests/agents-new-model-turn.spec.ts',
    bucket: 'smoke-live',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'On desktop, Enter without a ready provider reopens Runs on with Add provider, sends no create request and leaves no Agent. A local Ollama fixture saved before live updates connect appears automatically in the same draft. Only explicit submission creates the Agent. Desktop and 390x844 both open Chat without reloading, render the controlled reply and recover the same conversation with one saved turn after reload. With all offered previews enabled, a saved Agent loses and regains its local provider during an instruction edit. The draft stays intact and only explicit Save updates the Agent.',
    exceptions: [],
  },
  {
    path: 'tests/paired-device-chat.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#4537 item 1 (the #4518 journey): a device paired through the real public handshake (access-request -> operator confirm -> exchange, tests/helpers/live-station-task.ts pairBrowserDevice — never a mocked route, same handshake device-pairing-mobile.spec.ts proves) opens a chat and sends a real message through POST /api/orchestration/chat into a real local model server (ollama-fixture), and observes the streamed reply render in the transcript. Live because the whole point is proving the paired-device principal actually resolves end to end — the load-bearing assertion is that "Unable to resolve a principal" never renders anywhere in the flow, the exact shape #4518 broke.',
    exceptions: [],
  },
  {
    path: 'tests/pr-smoke-live-chat-send.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      "station#4537 item 2: the pr-smoke merge gate's own real send, within the shared browser budget — a lean, single-test journey that seeds a real model connection and agent, dispatches one turn through POST /api/orchestration/chat into a real local model server, and observes the reply render, without touching orchestration-chat-flow.spec.ts / cross-runtime-chat-switching.spec.ts's existing mocked SSE-render-state coverage. Listed in PR_BROWSER_SMOKE_CONTRACT.journeys — the audit's rule is that unlisted coverage reproduces the original finding.",
    exceptions: [],
  },
  {
    path: 'tests/chat-inventory-drilldown-mobile.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Session context',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The inventory item drill-down shipped broken on phones with its only browser coverage in the dispatch-only extended bucket. A real chat (one turn through a local model fixture) in a real isolated Station; at 390x844 Details opens from the dock header, the authored input is drilled into, its text must return from the exact input read, and the layout is measured: no horizontal overflow, a label-wide classification chip, the title and its View details cue on one 44px row, and 44px actions below the body. Listed in PR_BROWSER_SMOKE_CONTRACT.journeys so it runs on every PR.',
    exceptions: [],
  },
  {
    path: 'tests/terminal-mobile-keyboard.spec.ts',
    bucket: 'smoke-live',
    surface: 'Coding / Terminal',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#3994: \"sending a terminal message didn't work\" on a phone. Android keyboards send each letter as a keydown 229 then beforeinput insertText, and Send/Enter and Backspace as keydowns with key set and code empty (recorded from Gboard on Android Chrome). Pixel 7 emulation drives that exact event shape through the browser's input pipeline (CDP Input.insertText, key events with code '') into a real shell on a real isolated Station, and the shell's own output is read back from the server's journal: the command must run with the deleted characters gone, and the field the keyboard edits must hold what it typed. Then a second shell's tab hides the first (a hidden view gives its WebGL context back, as it does when the phone switches apps); shown again, the first must draw the same screen rather than a blank one, and closing the second leaves it drawn. Listed in PR_BROWSER_SMOKE_CONTRACT.journeys so it runs on every PR.",
    exceptions: [],
  },
  {
    path: 'tests/chat-deleted-for-good.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'A chat with a name, a message, a file and a result did a Task’s work, and the Task was renamed and moved meanwhile. After its deletion every file and every table of the Station’s folder is searched for its words, also after a new start. Live because only the real Station has all its stores. The engine is a stand-in program.',
    exceptions: [],
  },
  {
    path: 'tests/minimal-host.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Owns an isolated Station and a stand-in engine. Withdraw starter layouts, answer a question in Chat, restart and stop the next turn through the live shell.',
    exceptions: [],
  },
  {
    path: 'tests/restart-while-asked.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Work a restart cut off while its agent waited for an answer: with the chat on screen, one entry in the Inbox, the bell, Home and the list of chats until the person continues it or marks it done. Live because recovery and the list of what needs the person are the real server’s, over a real same-home restart. The engine is a stand-in program.',
    exceptions: [],
  },
  {
    path: 'tests/automation-restart.spec.ts',
    bucket: 'extended',
    surface: 'Automations',
    tierTarget: 'full',
    primary: true,
    rationale:
      'An automation run that a restart cut off: its page says what happened, its chat stands once under Needs you, also after a second restart during Continue and again after Mark done, and Continue gives the run its result. Live because the scheduler, recovery and the list of what needs the person are the real server’s, over real same-home restarts. The engine is a stand-in program.',
    exceptions: [],
  },
  {
    path: 'tests/native-conversation-restart.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Regression #574: four legitimate restart journeys across VoltAgent/Strands and foreground/delegated origins. Two completed native turns precede actual same-home restart; foreground resumes through CLI chat and delegated Tasks through CLI delegate. Independently owned temporary instances use real readiness, and captured model requests must retain ordered user/assistant exchanges and original Conversation/Project/cwd binding.',
    exceptions: [],
  },
  {
    path: 'tests/chat-send-again-failed-turn.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#3112: a Station-native turn whose admitted model stream then fails, sent the way the composer sends one (typed text, ambient context out-of-band), then reopened from its stored record and resent with Send again on its failure card. The resend's turn.started prompt must equal the original: the Station agent's store also holds the framework's ambient-composed copy of the input, and Send again must not resend it. Live because the store and the event window are written by the real server.",
    exceptions: [],
  },
  {
    path: 'tests/message-delivery-recovery.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      "A composer send whose page is reloaded (the app closed) while its request is still open: once after Station started the turn and the answer was lost, once before Station received it. The reloaded app must ask the delivery lookup about the same key and end with exactly one turn in the conversation's durable event window: no resend after started, one same-key resend after not-received. Also a message sent from a fresh page while Station is away for an update: it stays in the chat and starts one turn when Station is back, also when the update left none of this page's other files; a page whose sending files the update removed keeps the words and offers the reload. Live because the turn ledger, the in-flight record and the event window are the real server's.",
    exceptions: [],
  },
  {
    path: 'tests/chat-multi-turn-context.spec.ts',
    bucket: 'smoke-live',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Regression #574: two real Station-native turns reach a local model server. The first turn must have a persisted terminal event; the second model request must contain the original user message and assistant reply, not merely render a client-side transcript. Uses ordinary Agent/Chat controls and retains actual model-request evidence.',
    exceptions: [],
  },
  {
    path: 'tests/agents-new-cli-turn.spec.ts',
    bucket: 'smoke-live',
    // Disabled in CI until #2318 (scripts/lib/account-requirement.mjs).
    requiresAccount: 'a signed-in Claude Code or Codex CLI',
    sendsRealTurns: true,
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'UX audit E3 (DESIGN §4 "Wrap an installed agent CLI"): Create stays disabled until the second radio list names a CLI — handleStartWithCli deliberately binds nothing — and the created agent then answers a real turn produced by the claude or codex binary on this machine. The engine is chosen from what /api/connections/agents reports ready, never guessed, and a host with neither installed fails rather than passing quietly. Desktop plus a 390x844 variant.',
    exceptions: [],
  },
  {
    path: 'tests/agents-new-muse-echo-turn.spec.ts',
    bucket: 'smoke-live',
    // Disabled in CI until #2318 (scripts/lib/account-requirement.mjs).
    requiresAccount: 'an installed, authenticated Muse CLI',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#550: muse was the one engine family with no create-an-agent-and-run-a-turn coverage, because the adapter never passed `--provider` and muse's default (`meta`) needs a live key and a network round trip. STATION_E2E_MUSE_PROVIDER=echo — set for this bucket's server in scripts/run-e2e-suite.mjs — runs each muse turn as `muse exec --provider echo`, muse's own key-less provider, so this is a real turn through the real binary and the real HTTP path with only the model replaced by one whose answer can be asserted. The agent is created through the CLI starting point against the muse connection /api/connections/agents reports READY (never guessed; a host that cannot run muse fails here rather than passing quietly, exactly as agents-new-cli-turn.spec.ts does). READY includes muse's AUTH prerequisite, so the precondition is an installed AND authenticated muse even though the echo turn itself needs no key, and the reply must carry the typed token AFTER an `echo:` prefix — a prefix only the echo provider emits, and an ordering that rules out the user's own composer bubble, which carries the same token. A `--provider` that never reached argv answers from `meta` or refuses for want of a key, and either way never prints `echo:`.",
    exceptions: [],
  },
  {
    path: 'tests/portable-receiver-live-proof.spec.ts',
    bucket: 'smoke-live',
    surface: 'Orchestration / Portable Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#484/#106: the portable-execution journey is proven over TWO actual independent Station server processes booted from this checkout — a controller and a receiver, each in its own isolated home/root on non-default ports with sanitized child environments. The receiver pairs with the controller through the real offer/request/operator-approval/exchange HTTP ceremony (kind `delegation`), the credential is saved through the controller's real outbound peer-credential API, the receiver's operator offer is configured through the real `PUT /api/project-contributions/offer`, and the delegation is dispatched through the controller's real `POST /api/orchestration/delegations` with workspace kind `project-portable`. The join under proof is portable identity — both checkouts declare the same LOCAL fake git remote (no network), the receiver uses a different slug, a different local path, and a nested execution root, so same-slug or default-cwd coincidence cannot satisfy it. The model behind the turn is muse's own key-less echo provider (`STATION_E2E_MUSE_PROVIDER=echo`, CLI-spawned `--temp-home` containment), and because echo output cannot prove the OS working directory, the provider output (`echo:` + token), the DECLARED receipt (`resolution.environmentId` + resolved workspace cwd), and an ACTUAL read-only launch observation (a PATH shim records every muse spawn's cwd and then execs the real binary) are asserted separately. Negative controls refuse on the wire with the exact expected messages (undeclared resource, unknown portable id, same-slug-different-identity offer refusal, saved-environment handshake mismatch, withdrawn offer, revoked peer credential) and each refusal is proven effect-free by muse-launch absence and receiver usage-counter absence, not by status-code shape alone. Unsupported-peer (pre-#484 receiver) is deliberately NOT VERIFIED: it needs a genuinely older receiver build. Operator credentials are read only from each fixture home, never the operator's real home.",
    exceptions: [],
  },
  {
    path: 'tests/agents-copy-existing.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The desktop and phone journeys read back the saved copy to verify that the source keeps its credential binding and the copy has none. At 390×844 the author cancels Delete, regains focus, then confirms removal of just the copy. The built-in Station Agent has no delete action.',
    exceptions: [],
  },
  {
    path: 'tests/failed-repair.spec.ts',
    bucket: 'product',
    surface: 'Automations',
    tierTarget: 'full',
    primary: true,
    rationale:
      'At 390 and 1440, a Feature Preview that cannot work on the Station’s computer says why beside its switch, which stays off, and a Task whose isolated repair stopped says what happened and what helps, with the report behind Details. Two answers of the real Station are altered on their way to the page: both need a Windows computer or a failed Docker run.',
    exceptions: [],
  },
  {
    path: 'tests/agents-editor-roundtrip.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Check the CLI engine surface, save and reload a description, and reach Save on a phone. A separate approval edit preserves an existing shared model policy on an unsupported engine. Keyboard and touch open the saved list in both themes. Check the rendered engine mark and Account hint contrast. This spec runs no shared model turns.',
    exceptions: [],
  },
  {
    path: 'tests/answer-quoting.spec.ts',
    bucket: 'product',
    surface: 'Answer quotation and source inspection',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Production selection toolbar, draft store, Markdown renderer and source-inspection UI with captured authority and exact HTTP source fixtures; ordinary pointer selection and keyboard activation, no live server or shared writes.',
    exceptions: [],
  },
  {
    path: 'tests/code-block-actions.spec.ts',
    bucket: 'product',
    surface: 'Long transcript code blocks',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Production code-block frame and styles bundled in memory; browser layout drives the long-block boundary. Clipboard success/refusal is a browser-local fixture, with no OS clipboard or live Station writes.',
    exceptions: [],
  },
  {
    path: 'tests/model-visibility.spec.ts',
    bucket: 'product',
    surface: 'Provider model preferences',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Production provider form and device preference store bundled in memory with one unused SDK query stub. Browser-local interactions prove provider bulk visibility, preserved default model, keyboard operation and phone-sized light/dark controls. No live instance or shared outputs.',
    exceptions: [],
  },
  {
    path: 'tests/image-preview-inspection.spec.ts',
    bucket: 'product',
    surface: 'Chat and workspace image previews',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real production image inspector and dialog components with browser-decoded PNG input; verifies zoom, pointer and touch pan, keyboard and gallery focus, full backdrop coverage, failure state and narrow theme/rotation geometry. Bundling is in-memory; no live Station instance or shared output writes.',
    exceptions: [],
  },
  {
    path: 'tests/pdf-canvas-preview.spec.ts',
    bucket: 'product',
    surface: 'Chat attachment PDF previews',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real preview dialog and pdf.js canvas viewer built by Vite in memory exactly as the app builds them (bundled module worker, emitted font/decoder side-files) and served from memory through browser-local page routes under the desktop/mobile CSP with the UI server MIME map and nosniff, with the engine reporting no PDF viewer as Android WebView does. Verifies non-blank page pixels including text, lazy drawing of off-screen pages, the bundled Symbol font load, fit-width zoom, and the unreadable, password-protected and dead-worker states. No live Station instance or shared output writes.',
    exceptions: [],
  },
  {
    path: 'tests/agent-editor-geometry.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'archive#4521 component geometry in a browser-local document. Measures a ResponsiveDialogSurface below a sticky trigger and compares DetailHeader title clipping with full and compact AgentReadinessCell labels. Uses bundled components, real styles and local fonts. The current AgentPage menu has separate coverage in agents-copy-existing.spec.ts.',
    exceptions: [],
  },
  {
    path: 'tests/skills-command-surface.spec.ts',
    bucket: 'product',
    surface: 'Skills',
    tierTarget: 'full',
    primary: true,
    rationale:
      'UX audit E6, against a REAL skills API rather than the page.route fixtures tests/skills.spec.ts uses: turning "Runnable as a slash command" on puts /<command> in the chat composer\'s own selector (the surface useSlashCommands builds from the live catalogue), and a command word nobody can type is refused with the naming rule said out loud instead of the editor going on advertising it. Desktop plus a 390x844 variant.',
    exceptions: [],
  },
  {
    path: 'tests/mobile-surface-sweep.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'UX audit E8: one parametrised 390x844 sweep over EVERY route src-ui/src/app-shell/destination-registry.ts declares — no horizontal document scroll on each, and the shared SplitPaneLayout detail-sheet contract ("← Back to list", list hidden, Back restores it) on the split-pane surfaces, whose lists are seeded so an empty rail cannot pass as coverage. The route list is checked against the registry source, so a surface added without a decision about its phone behaviour reds this spec instead of shipping unswept.',
    exceptions: [],
  },
  {
    path: 'tests/csp-shell.spec.ts',
    bucket: 'smoke-live',
    surface: 'Shell security',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Boots the production-built UI through the lifecycle static server, proves nonce CSP enforcement without browser violations, and opens Connection recovery.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-bundle-csp.spec.ts',
    bucket: 'smoke-live',
    surface: 'Shell security',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#4287: exercises the shell CSP rather than asserting its header string. Serves the production-built UI through the lifecycle static server with the real bootstrap derivation, proves no nonce carrier is reachable from page code (window global, script .nonce IDL, nonce attribute), and proves a remote script minted from what page code CAN scrape is refused by script-src — paired with a control that lifts the nonce out of the response header and shows the same remote script then executes, so the refusal is the leak being closed and not a URL the policy would have refused anyway. Also proves the API-base bootstrap both runs and removes its own nonce-bearing element. jsdom enforces no CSP and never loads an external script, so this is only falsifiable in a real browser.',
    exceptions: [],
  },
  {
    path: 'tests/branding-theme-boot.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#2836: the white-label branding theme's first paint. Both server answers are held — GET /api/branding, and the branding section of GET /api/boot, answered as an error section so its seed cannot stand in. The built app must carry the cached, re-validated theme inline on <html> from before the first render (main.tsx pre-render path), keep it until the live answer is released, then apply that answer (BrandingThemeBridge); a hostile cached copy must never write anything. An in-page MutationObserver records every inline value, so an early clear is an observed failure rather than a timing window. Unit tests cover the helpers; only the built app proves main.tsx calls them.",
    exceptions: [],
  },
  {
    path: 'tests/boot-stability.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'An established person reopening Station: a first visit fills the persisted query cache, then a new document loads the same address with reads, and named app chunks, answering late. Layout Instability then bounds what moved: the collapsed dock at its bar while Chat loads, a phone Project page as its lists answer, and an open chat while its side panels load. STATION_BOOT_SURVEY=1 adds a 16-capture measurement set for comparing builds.',
    exceptions: [],
  },
  {
    path: 'tests/start-files.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The files Station cannot start without, held back or answered by somebody else in the built app: a page whose own stylesheet an update took reloads once, a start that offers its way out goes on by itself, and the sign-in page asks for no file of the workspace.',
    exceptions: [],
  },
  {
    path: 'tests/command-palette.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Global ⌘K command palette: open via keybind, fuzzy filter, Enter navigates, Esc closes.',
    exceptions: [],
  },
  {
    path: 'tests/workspace-search-exact-message.spec.ts',
    bucket: 'product',
    surface: 'Workspace search',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real runner-owned EventStore, authenticated runtime and browser: exact historical Session/event selection, old target outside newest history window, canonical text pagination and keyboard focus without current-child substitution or parallel legacy search.',
    exceptions: [],
  },
  {
    path: 'tests/component-style.spec.ts',
    bucket: 'product',
    surface: 'Core accessibility',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real-source component harness for shared shell/SDK actions, notice contrast and touch geometry, confirmation keyboard dismissal and focus return, and pending activation refusal in both themes and narrow/wide viewports. Does not qualify provider or server mutations.',
    exceptions: [],
  },
  {
    path: 'tests/dialog-return-focus.spec.ts',
    bucket: 'product',
    surface: 'Core accessibility',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real-browser focus semantics for dialog return focus: a collapsed surviving ancestor refuses focus and the walk falls through, an open follow-up dialog keeps focus, and a surviving trigger is restored untouched. jsdom reports a hidden .focus() as successful, so station#1206 gap 2 is only falsifiable here. station#1245 adds the real ConnectionManagerModalContent from packages/connect falling back past an inert survivor — the only place the cross-package wiring is exercised in a real bundle.',
    exceptions: [],
  },
  {
    path: 'tests/composer-file-mentions.spec.ts',
    bucket: 'product',
    surface: 'Chat composer',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Browser component harness for composer typing, keyboard file/folder selection, compact chips, draft preservation across mounted chat switches, and mobile-width layout. Real dispatch is covered separately.',
    exceptions: [],
  },
  {
    path: 'tests/composer-pull-request-references.spec.ts',
    bucket: 'product',
    surface: 'Chat composer',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Browser component harness for the # pull request menu: linked and recent groups, number lookup and search through the references route, keyboard choice into a chip, the Markdown link a send expands to, and the Link offer. Station HTTP is the fixture boundary.',
    exceptions: [],
  },
  {
    path: 'tests/attention-file-replies.spec.ts',
    bucket: 'product',
    surface: 'Attention input replies',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real input-reply, file normalization, staging and SDK clients with exact browser-local HTTP and model-observation fixtures; covers upload failure, immutable send retry, separate drafts and request/authority changes, with no live service writes.',
    exceptions: [],
  },
  {
    path: 'tests/diagnostics-bundle.spec.ts',
    bucket: 'product',
    surface: 'Settings',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Diagnostics bundle download, dated filename, canonical failure state, and retry behavior.',
    exceptions: [],
  },
  {
    path: 'tests/monitoring-and-chrome.spec.ts',
    bucket: 'product',
    surface: 'Monitoring',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Mounted payload work and real responsive chrome geometry; replaces source-string layout claims.',
    exceptions: [],
  },
  {
    path: 'tests/keyboard-shortcuts.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Global ⌘/ shortcuts cheatsheet: opens, derives friendly categories + kbd hints from the registry, Esc closes.',
    exceptions: [],
  },
  {
    path: 'tests/left-panel.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The left panel lists no chats on desktop and phone; its Chats row counts what needs the person and leads to every chat, and a search finds an old chat in a folded section of the Chats page and the dock list.',
    exceptions: [],
  },
  {
    path: 'tests/sidebar-geometry.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Project sidebar view order and rail bounds, one roving tab stop with keyboard return, centered collapsed Project tiles and the app header collapse control.',
    exceptions: [],
  },
  {
    path: 'tests/project-lifecycle.spec.ts',
    bucket: 'product',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted project lifecycle lane.',
    exceptions: [],
  },
  {
    path: 'tests/new-project-choices.spec.ts',
    bucket: 'product',
    surface: 'Projects',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Render new-project icon choices and save the Home inbox scope on an isolated browser device.',
    exceptions: [],
  },
  {
    path: 'tests/project-icons.spec.ts',
    bucket: 'product',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      "An icon set after creation, end to end: the settings picker uploads a real PNG, the live server validates and persists it, and the sidebar row, a Home row for a real session in that project, and the dock project switcher all draw the stored image. Live because the Home row and the persistence are the server's.",
    exceptions: [],
  },
  {
    path: 'tests/project-forms.spec.ts',
    bucket: 'product',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Promoted project create/edit form lane, including 320px and 390px visual-viewport keyboard containment.',
    exceptions: [],
  },
  {
    path: 'tests/project-architecture.spec.ts',
    bucket: 'product',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted project layout and architecture lane.',
    exceptions: [],
  },
  {
    path: 'tests/child-transcript-chat.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Child transcript opens in Chat, breadcrumb restores its parent, and legacy Activity URLs open the exact session.',
    exceptions: [],
  },

  {
    path: 'tests/device-pane.spec.ts',
    bucket: 'product',
    surface: 'Device',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#1969/#1970: the Device pane in a real browser. The setup state is un-intercepted: the suite instance runs with STATION_MOBILE_DEVICE_HUB_URL unset, so the real LocalMobileDeviceHost answers not-configured through the real route and the pane renders its setup slot, with no retry and no device groups. The populated picker needs booted devices no runner has, so the device list and the empty session list are supplied through page.route in the exact envelopes the server emits; the render is the evidence: both platforms grouped (iOS Simulators, Android Emulators), each device offered for opening. The 390x844 isMobile variant measures the picker rows and their Open controls against the 44px floor from laid-out boxes (one hundredth of a pixel of slack, #2086) and checks the phone document does not scroll sideways. It opens no live session: the live stream and input are proven against a real hub by src-server/services/devices/__tests__/device-live.real.test.ts.',
    exceptions: [],
  },
  {
    path: 'tests/mcp-ui-layout.spec.ts',
    bucket: 'product',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proof that mixed builtin/plugin-compatible and MCP UI layout tabs render and preserve navigation, including the dedicated frame-origin (allow-same-origin) render path.',
    exceptions: [],
  },
  {
    path: 'tests/mcp-ui-host-bridge.spec.ts',
    bucket: 'extended',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves the MCP-UI host bridge handshake end to end: a real ext-apps App View client initializes and resizes the sandboxed iframe via size-changed.',
    exceptions: [],
  },
  {
    path: 'tests/mcp-ui-host-security.spec.ts',
    bucket: 'extended',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves the MCP-UI host contains a hostile View: spoofed-source messages rejected, undeclared-domain fetch blocked by CSP, cross-origin escape contained, read-only tool call denied before the proxy.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-host-security.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      "Proves remote plugin bundles execute only through the isolated plugin host: hostile storage, DOM, parent-global, network, bridge, and spoofed-message attacks remain contained; mismatched declared exports visibly fail; and a benign bundle raising the pane-host contract's confirm intent is answered by Station's own modal, with the decision reaching the frame back across the boundary on desktop and at 390x844.",
    exceptions: [],
  },
  {
    path: 'tests/related-panes.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves an installed plugin opens its own registered panes beside its list through the SDK related-pane capability on a real Station: open, replace, focus, Keep, close, a tool landing with the Tools, the kept occurrence surviving a reload, a removed plugin leaving its pane unavailable without running its code, and a same-version reinstall not bringing it back.',
    exceptions: [],
  },
  {
    path: 'tests/related-panes-frame.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves the same related-pane capability from a plugin running in the sandboxed plugin frame: on a Station the spec owns, reached under a non-loopback name so every plugin is isolated, the real example list (a frame document) opens, replaces, focuses and closes its own report frames and opens a tool, through the real frame bootstrap, frame server, catalog and pairing, with nothing mocked.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-pane-sdk-context.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves a test-only plugin installed through real preview and consent receives a server-issued Project Pane occurrence and executes public Agent, navigation, and toast SDK hooks in direct and placed hosts, without migrating first-party examples.',
    exceptions: [],
  },
  {
    path: 'tests/enterprise-pane-lifecycle.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'On an isolated clean Station, previews and installs Enterprise and its real provider dependency, opens Dashboard and Notes from server-issued Project Pane occurrences, checks filesystem-backed Notes and unscoped retrieval with deterministic embeddings, and proves dependency ownership on uninstall.',
    exceptions: [],
  },
  {
    path: 'tests/layout-stack-parity.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves the layout contract fields (#2995) are honoured generically: one set of assertions against built-in Coding and a test-only plugin layout installed through real preview and consent that declares primary chat, a stack presentation and two drill-ins — the dock Chat suspended, ⌘D focusing the layout Chat, the rail and breadcrumb drilling in, and browser Back and the stack chord popping. Nothing is intercepted.',
    exceptions: [],
  },
  {
    path: 'tests/workspace-pane-host-actions.spec.ts',
    bucket: 'extended',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves one host action bar across direct and placed real Project Pane routes, keyboard Agent selection and 390px reflow. Provider transport is intercepted; server integration separately proves actual captured invocation.',
    exceptions: [],
  },
  {
    path: 'tests/coding-workspace-example.spec.ts',
    bucket: 'smoke-live',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Actual portable coding example with both Project renderers and one captured native model action through a controlled HTTP provider into the owned worktree Session receipt.',
    exceptions: [],
  },
  {
    path: 'tests/minimal-workspace-example.spec.ts',
    bucket: 'smoke-live',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Installs the actual portable minimal example, opens an explicit Project-bound Pane through the public SDK, proves local dock navigation without a chat mutation, and refuses the occurrence after uninstall.',
    exceptions: [],
  },
  {
    path: 'tests/workspace-pane-host-actions-live.spec.ts',
    bucket: 'smoke-live',
    // Disabled in CI until #2318 (scripts/lib/account-requirement.mjs).
    requiresAccount: 'an installed, authenticated Muse CLI',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real browser host action through SDK, HTTP and captured permission/Agent admission into the external Muse echo provider, with exact turn completion read from EventStore and displayed in conversation. Requires ready Muse; no paid model or route interception.',
    exceptions: [],
  },
  {
    path: 'tests/default-agent-workflow.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The default Station Agent opens on the fixture provider and model. Check local commands, saved history, a refused follow-up with Retry and reopened failure cards. The provider failure is a simulated chat response.',
    exceptions: [],
  },
  {
    path: 'tests/chat-history-reopen.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Cold mobile hydration uses the real bounded SQLite history reader and canonical projector before paging backward within a noisy turn.',
    exceptions: [],
  },
  {
    path: 'tests/transcript-load-stability.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Transcript geometry while a long Markdown-heavy conversation loads on a CPU-throttled 390x844 phone: the conversation-open read and the late row chunks are held behind explicit gates, and a per-frame sampler proves an unscrolled transcript settles at its newest message, a scrolled-up reader keeps their row, the virtualized handoff never blanks the viewport, and Scroll to bottom glides monotonically to the end. Browser-local page.route fixtures only; writes only testInfo outputs.',
    exceptions: [],
  },
  {
    path: 'tests/chat-replay.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Replay runtime, history, connection, timing, tool, error and multi-turn scenarios through the real mobile transcript, with frame-bound screenshots and loading animation evidence.',
    exceptions: [],
  },
  {
    path: 'tests/conversation-timeline.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Read-only multi-execution conversation history uses canonical replay, preserves the live draft, and returns through the explicit fork and latest-state controls.',
    exceptions: [],
  },
  {
    path: 'tests/mobile-chat-composer.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Deterministic 320px/390px mobile task-switcher, visual-viewport, composer, scroll-anchor, model/session preservation, restore, and desktop parity lane.',
    exceptions: [],
  },
  {
    path: 'tests/project-room-live.spec.ts',
    bucket: 'product',
    surface: 'Project channels',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#4798/#4799/#4800 on a real isolated Station: ten channels ride one live connection with no per-room stream, and a message in the tenth marks its sidebar row; a frame dropped by a proxy is backfilled from history; a contributor's typing shows, clears on stop and when their own stream closes; a contributor's mention reaches only the operator, opens the exact message from For you, and a non-member mention is refused; an Agent request's row comes from its record and leaves once the conversation moves on. The contributor acts through their account-bound session API; their room UI is not exercised.",
    exceptions: [],
  },
  {
    path: 'tests/project-room-message-actions.spec.ts',
    bucket: 'product',
    surface: 'Project channels',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#4796/#4797/#4812 on a real isolated Station: two paired operator browsers see a reaction and its removal, an edit and a delete (both kept after reload); a file uploaded on one downloads byte for byte on the other; an oversize file is refused in the composer; a 900px desktop keeps row actions and the picker on screen; an invited contributor, through their own account-bound session, is refused edit and delete of the operator message (and the operator theirs), and their message offers no Edit or Delete. The contributor room UI is not exercised: a browser guest is shown Available Projects, not the room.',
    exceptions: [],
  },
  {
    path: 'tests/project-channel-navigation.spec.ts',
    bucket: 'product',
    surface: 'Project channels',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#4794/#4795 on a real Station: server read markers drive sidebar bold and clear for a second client; keyboard Up/Down/Enter; phone channel list pushes a full-screen channel, send, thread page, Back restores the list scroll; no horizontal scroll at 390 and 360.',
    exceptions: [],
  },
  {
    path: 'tests/automation-chat-held-visual.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: false,
    rationale:
      '#5869: a held automation chat shows its chip in the dock headers and lists refused actions disabled with one reason, at 1440 and 390, light and dark, and a later Session and a delegate carry the hold.',
    exceptions: [],
  },
  {
    path: 'tests/chat-dock-row-menu.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: false,
    rationale:
      '#5452: a Chats row is acted on through its ⋯ menu only, so the menu is driven end to end: Mark done and its Undo, a snooze from the one list, and Wake now.',
    exceptions: [],
  },
  {
    path: 'tests/chat-dock-inbox-open.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: false,
    rationale:
      '#4814: a stored conversation with no open chat opens its transcript from the dock inbox; the selection survives the bind that sets the row chatSessionId.',
    exceptions: [],
  },
  {
    path: 'tests/toolbar-reachability.spec.ts',
    bucket: 'product',
    surface: 'App toolbar',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Toolbar occlusion (#917, #1384) reproduces only at phone widths in a ' +
      'news-carrying connection state. It declares its own Pixel 7 emulation ' +
      'rather than living in tests/android/, whose lane a src-ui change never ' +
      'triggers (build-android.yml is path-filtered to src-desktop and six ' +
      'named scripts), so the guard would never have run where it is needed.',
    // No exception any more: the 390 and 360 cases were skipped with the fix
    // that would un-skip each named in its own reason, and both have landed
    // (#1401/#1424 for 390, #1132 for 360). All four widths are enforced, so
    // the file carries no `test.skip` for this to exempt.
    exceptions: [],
  },
  {
    path: 'tests/mobile-dock-clearance.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      "station#3902: the chat dock is shell chrome, so the shell's route outlet reserves what the dock actually occupies — its published height PLUS the device safe area and the visible-viewport inset it re-anchors to. At 390x844 with a 34px bottom inset the shell used to stop reserving 34px above the rendered bar, and --layer-dock took every tap in that band; the witness is /customize/providers/new, where the last provider tile's centre hit-tested to the dock's resize handle. Sets --safe-bottom explicitly because headless Chromium's env(safe-area-inset-bottom) is always 0 and the spec would otherwise pass on the broken build.",
    exceptions: [],
  },
  {
    path: 'tests/accessibility-core.spec.ts',
    bucket: 'product',
    surface: 'Core accessibility',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Serious/critical Axe gate, seeded negative control, and real-browser keyboard focus, trap, Escape, restoration, and navigation semantics for core journeys.',
    exceptions: [],
  },
  {
    path: 'tests/status-token-contrast.spec.ts',
    bucket: 'product',
    surface: 'Core accessibility',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Composited two-theme contrast for the semantic status token families — error/danger and success — plus the painted-fill assertion that catches a status token going undefined (station#1125/#1167/#1168/#1246), and the fifteen surfaces station#1254 converted off custom properties no rule declares, each measured against a sentinel host colour so a rule that stops matching cannot pass by inheriting body copy.',
    exceptions: [],
  },
  {
    path: 'tests/text-ramp-contrast.spec.ts',
    bucket: 'product',
    surface: 'Core accessibility',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Composited two-theme contrast for the neutral text ramp (primary/secondary/tertiary) and the two shared chrome rules that carry it — .engine-chip__pill, which failed 1.4.3 at 10px in both themes (station#3140), and .button--link, pinned while passing because its 0.17 light-theme margin rests on a vendor brand token this repo does not own. Each probe mounts the real shipped class against a sentinel host colour, so a rule that stops matching fails instead of passing by inheriting body copy.',
    exceptions: [],
  },
  {
    path: 'tests/overlay-elevation-tokens.spec.ts',
    bucket: 'product',
    surface: 'Core accessibility',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Resolves --radius-overlay / --elevation-overlay on the real data-theme="dark" document main.tsx stamps before first render, and mounts the three entry-stylesheet rules that read them and have live surfaces. #1637 declared both inside [data-theme="light"] under a comment saying no per-theme override was needed, so a dark root matched no declaration at all, both resolved to the empty string, and every Dialog panel, the command palette, .modal-dialog, .agent-selector__menu and the ACP add dialog rendered square and flat. Light and the unstamped pre-script frame are covered too, and they are what catches the other half of the class: the fix lives in a `:root, [data-theme="dark"]` block, and dropping the `:root` half (measured live) leaves dark correct while returning the empty string under light — the same defect mirrored into the theme fewer people develop in. One assertion pins that the app really does stamp the attribute, so the primary case cannot drift into testing a state no user occupies. Each alias is compared against the kit token as resolved in the same document — every write and read in one round-trip, so nothing can re-stamp the attribute between them — so the kit stays free to retune the value while an alias that resolves to nothing still fails; each probe carries a painted-surface guard so a renamed class cannot pass by reporting the same 0px/none the defect produced.',
    exceptions: [],
  },
  {
    path: 'tests/builtin-runtime-workflow.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted built-in runtime workflow lane.',
    exceptions: [],
  },
  {
    path: 'tests/chat-rename-engine.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'A person renames a chat an engine runs through a real Station: the name shows everywhere the title does, survives later turns and a reload, and clearing it brings the automatic title back.',
    exceptions: [],
  },
  {
    path: 'tests/pending-message-queue.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#613: proves mid-turn queue reorder, inline edit, and boundary drain (in the reordered order) through a real Station and a controllable ACP engine.',
    exceptions: [],
  },
  {
    path: 'tests/composer-capabilities.spec.ts',
    bucket: 'product',
    surface: 'Chat composer',
    tierTarget: 'full',
    primary: true,
    rationale:
      "One composer capability contract at desktop and 390px: a file attached through the start composer's picker is staged by the new chat and rides its first send, and a running turn keeps the paperclip usable while saying why files cannot steer or queue, blocking the send until the turn ends or they are removed, with Stop at the controls row's edge. Uses page-scoped runtime fixtures and mock orchestration SSE. The approval journey saves and restores a live Codex preference and reopens the composer to verify it.",
    exceptions: [],
  },
  {
    path: 'tests/skills.spec.ts',
    bucket: 'product',
    surface: 'Skills',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Promoted Skills lane — the ONLY guidance-authoring lane now that playbooks are skills (the playbooks/prompts lanes were deleted with the surface). Covers skill CRUD and source labelling, plus command skills: the command switch pair writing through to the Commands catalogue and the filtered list (CAT-R09), the derived variable chips and read counters, the test run opening the dock and incrementing the run count, a read-only skill being offered the install action instead of a switch that would 409, and the retired /playbooks path landing on the Skills tab.',
    exceptions: [],
  },
  {
    path: 'tests/registry.spec.ts',
    bucket: 'product',
    surface: 'Registry',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted registry browse lane.',
    exceptions: [],
  },
  {
    path: 'tests/bundled-plugin-registry-lifecycle.spec.ts',
    bucket: 'smoke-live',
    surface: 'Registry and Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Live bundled Registry install through the UI, persisted installed state, project Add pane/use of the Minimal Workspace occurrence, pane withdrawal after uninstall, reinstall, and 390x844 overflow proof.',
    exceptions: [],
  },
  {
    path: 'tests/authenticated-request-canary.spec.ts',
    bucket: 'smoke-live',
    surface: 'E2E harness authentication',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The suite authentication canary against the live instance: the authenticatedRequest fixture credential is accepted on an operator route (GET /api/pairing/requests) and an ordinary Playwright request context with no credential is refused 401. Without it, every spec that seeds through authenticatedRequest would still pass against a server started with authentication off or a fixture that leaked its bearer into the ambient context. API-only by design: the harness server exists only in an E2E run.',
    exceptions: [],
  },
  {
    path: 'tests/guided-engine-setup.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Guided engine setup at phone and desktop widths in both themes: installer review/cancel, detection refresh, connect and explicit Station tools. Fixture-backed UI; no vendor installation or account qualification.',
    exceptions: [],
  },
  {
    path: 'tests/connections-crud.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Connections CRUD plus Agent app discovery hit, miss, Add-catalog placement, and Model-only first-run honesty.',
    exceptions: [],
  },
  {
    path: 'tests/engine-app-home-override.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Engine connection details show the effective App home and available actions on phone and desktop in both themes. Fixture-backed configuration and profile status.',
    exceptions: [],
  },
  {
    path: 'tests/browser-relay-route-acceptance.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real browser UI action proving a broker invitation cannot be saved before this browser independently approves the exact Station enrollment; the full local grant/Pion protocol remains covered by the browser transport lab.',
    exceptions: [],
  },
  {
    path: 'tests/credential-recovery-groups.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Mocked desktop and narrow credential-profile management journey: manual-first enrollment, explicit import, confirmation-gated adoption, rollback, and unsupported fail-closed behavior.',
    exceptions: [],
  },
  {
    path: 'tests/ssh-environments-ui.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Desktop SSH environment setup plus mobile keyboard containment, observe, stop, resume, and credential-safe rendering.',
    exceptions: [],
  },
  {
    path: 'tests/connections-sections.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      "Customize page lane (connection-sections.ts, CustomizeSectionFrame.tsx, views/customize/): the page opened from the sidebar, each of its six items opened from its list and walked back with Back, old Connections addresses (/connections, /connections/models, /connections/providers, /connections/acp and the rest) landing on their Customize item, every item's own H1 + Customize eyebrow back to the list + exactly one add action, Computers keeping its own address outside Customize (desktop and 390x844, where the landing is the list, plus a no-horizontal-scroll proof per item at 390), the Providers Add-provider-then-Test-Connection journey rendering the server's own failure sentence (never the mock object), the Tools built-in-vs-user-server distinction (Built in tag with no Delete vs a real Delete control), and the Engines list's vocabulary - an engine named by its own name rather than its type slug, and its catalogue read as a sentence rather than an enum (station#3739).",
    exceptions: [],
  },
  {
    path: 'tests/agents-editor-gates.spec.ts',
    bucket: 'product',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      "The two gate facts no sibling Agents spec can see, against the real API rather than mocked routes: the Create gate and the model picker giving ONE answer with the connections query deliberately delayed past the starting-point click, which is the state-dependent disagreement archive#3743 records; and the required system prompt marked and gating Create instead of refusing after submit (archive#3741). agents-new-model-turn owns the ready-connection wait and its inline repair, agents-editor-roundtrip the mobile sticky footer, agents-readiness-board the rail's readiness sentence and that an unavailable engine is never identified by its connection id (archive#3742).",
    exceptions: [],
  },
  {
    path: 'tests/skills-command-routes.spec.ts',
    bucket: 'product',
    surface: 'Skills',
    tierTarget: 'full',
    primary: true,
    rationale:
      'What a command-enabled skill does to the REST of the app, against the REAL skills API: /agents, /connections and /guidance each still rendering their own view rather than the error boundary (station#3736 - tests/skills.spec.ts performs the same toggle and stays green because it mocks the skills endpoints, so the registrar never sees one), desktop and 390x844. skills-command-surface owns the composer and the refused command word.',
    exceptions: [],
  },
  {
    path: 'tests/connections-computers-ssh.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      "Add-a-computer SSH branch (AddMachineModal.tsx + SshComputerCreatorDialog.tsx, D7/CI-R1/CI-R14/CI-R19): the goal chooser offers all three options, a failing POST /api/environments/ssh/probe renders both the server's summary and action together in a role=alert, Save computer stays disabled until reachable:true, the pre-test disclosure copy is present beforehand, and a reachable probe both enables Save and, once saved, surfaces the new computer in the list. Desktop plus a 390x844 variant proving the dialog stays within the viewport.",
    exceptions: [],
  },
  {
    path: 'tests/connect-modal.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted connection modal lane.',
    exceptions: [],
  },
  {
    path: 'tests/connect-retry.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Unreachable-host recovery: the error screen must offer a real retry (not only navigation), and a slow connect must name the host it is waiting on rather than showing an indefinite bare spinner.',
    exceptions: [],
  },
  {
    path: 'tests/connect-remote-auth-recovery.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Remote Station recovery: public handshake, stable environment identity, masked credential entry, authenticated status/plugin/coding reads with a zero-unexpected-401 assertion, endpoint migration, and mobile safety.',
    exceptions: [],
  },
  {
    path: 'tests/device-pairing-mobile.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Two-context mobile pairing through accessible manual entry, explicit host confirmation, persistent HttpOnly browser sessions across restart, credential secrecy, device inventory, and revocation.',
    exceptions: [],
  },
  {
    path: 'tests/container-self-host.spec.ts',
    bucket: 'extended',
    surface: 'Self-hosted container',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Repository smoke script runs this against the production Compose image to prove same-origin authenticated workspace reads; it is skipped outside that explicit container lane.',
    exceptions: [],
  },
  {
    path: 'tests/connect-reconnect-banner.spec.ts',
    bucket: 'product',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted connection reconnect banner lane.',
    exceptions: [],
  },
  {
    path: 'tests/chat-dock-open-helper.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#4175: the shared ensureChatDockOpen helper against the race the PR smoke trace recorded — the product opens the dock itself between the helper resolving "Show Chat" and its click landing, so the click hits "Hide Chat" and closes the dock. A static page puts that open on the first pointer arrival, deterministically; the helper must still end with the dock open, and must not touch a dock that is already open. No live instance or server.',
    exceptions: [],
  },
  {
    path: 'tests/toggle-contrast.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#2441: the shared Toggle track clears WCAG 1.4.11 3:1 non-text contrast against every surface it renders on (page, panels, modal, elevated and hover fills), off and on, both sizes, both themes — computed colours after the cascade and both theme blocks resolve, which jsdom cannot compute. Also proves the states differ by more than colour (outlined vs filled track, thumb moves), that the track keeps its 36x20/28x16 size so consumers do not reflow, and that the Browser pane switch keeps its state word, fits and has a 44px hit area at 390px. Same real-source-bundled-with-esbuild technique as banner-stack-bound.spec.ts, with the real index.css token layers bundled alongside; no live instance or server.',
    exceptions: [],
  },
  {
    path: 'tests/appearing-messages.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'A message that appears after an action moves nothing outside its control, at 1440px and 390px: a setting that is refused, a form that is refused and a chat message over the limit. The Station and screens are real and only the refused writes are answered by the test. Screens that still push their page are asserted to do so, so fixing one turns its case red until it is held to the rule.',
    exceptions: [],
  },
  {
    path: 'tests/server-older-banner.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The real unified Updates panel and ServerOlderLaunchCheck, bundled from production with SDK fixtures, preserve server offers, manual installation guidance, and progress in both themes at desktop and phone widths. No live instance or native updater runs.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-update.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted plugin update lane.',
    exceptions: [],
  },
  {
    path: 'tests/shell-safe-mode.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'A production shell with an unavailable required Home module opens recovery before plugin browser requests and can disable a broken installed bundle.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-rejection-visibility.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Proves the rejected-manifest row, exact recovery copy, and repair/reload transition in the real Plugins surface.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-preview.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted plugin preview lane.',
    exceptions: [],
  },
  {
    path: 'tests/survey-review-workbench.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'S2 vertical-as-a-plugin proof: Survey Review Workbench layout renders, review actions persist per project, and projection writes a Surface trust bundle.',
    exceptions: [],
  },
  {
    path: 'tests/fieldwork-review.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Project-confined Fieldwork application-plugin launch, trusted server approval, responsive host controls, and sandboxed capability review frame.',
    exceptions: [],
  },
  {
    path: 'tests/plugin-dev-hot-reload.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'P2-G1 proof that a generated plugin runs in plugin dev and browser hot reloads after source edits.',
    exceptions: [],
  },
  {
    path: 'tests/schedule-runs.spec.ts',
    bucket: 'product',
    surface: 'Schedule',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted schedule run history lane.',
    exceptions: [],
  },
  {
    path: 'tests/schedule.spec.ts',
    bucket: 'product',
    surface: 'Schedule',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Hermetic schedule CRUD lane covering add, edit, duplicate, run, filter, toggle, and delete.',
    exceptions: [],
  },
  {
    path: 'tests/monitoring.spec.ts',
    bucket: 'product',
    surface: 'Monitoring',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted monitoring shell lane.',
    exceptions: [],
  },
  {
    path: 'tests/orchestration-provider-picker.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted orchestration provider picker lane.',
    exceptions: [],
  },
  {
    path: 'tests/project-layout-render-storm.spec.ts',
    bucket: 'product',
    surface: 'Projects / Layout',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#3781 render-storm ceiling: the settled project-layout route must stop committing.',
    exceptions: [],
  },
  {
    path: 'tests/owned-work-custody.spec.ts',
    bucket: 'product',
    surface: 'Owned work custody and removal',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real Inbox and Session detail rendering, plain custody reasons and explicit release confirmation at phone/desktop widths in both themes. All HTTP writes are page-scoped fixtures.',
    exceptions: [],
  },
  {
    path: 'tests/orchestration-chat-flow.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted orchestration chat flow lane.',
    exceptions: [],
  },
  {
    path: 'tests/inline-browser-activity.spec.ts',
    bucket: 'product',
    surface: 'Chat / Browser activity',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real conversation rendering with scoped browser-session fixtures: preview-off fallback, browser/tool grouping, Float and Bring back, settled history, and phone/desktop captures in both themes. The unavailable stream fixture does not qualify frame delivery.',
    exceptions: [],
  },
  {
    path: 'tests/browser-pane-standalone.spec.ts',
    bucket: 'product',
    surface: 'Browser / Standalone layout',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Full-shell standalone pane width in both themes and desktop/mobile widths, with catalog recovery, non-Browser inner scrolling and ordinary flow-page outer scrolling controls. Closed Browser sessions do not qualify frame delivery.',
    exceptions: [],
  },
  {
    path: 'tests/buffered-answer-delivery.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#585 device-local buffered answer delivery: real preference selection, canonical live event injection, semantic boundary reveal, and mid-turn disable flush.',
    exceptions: [],
  },
  {
    path: 'tests/subagent-transcript-cards.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'A subagent spawned by a tool call renders one inline transcript card at its spawn point, folded from child-work.updated events: Running with its live status line and reported model, then Completed with elapsed time and a result preview, expandable to the full summary and usage, and still inside the viewport at 390px.',
    exceptions: [],
  },
  {
    path: 'tests/agents-pane.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#2459 Agents pane child work: opened from the dock row, per-chat Claude Stop kept exactly once (the bridge retires since #2533 wired the cell), All chats scope with one Stop per running child showing a CLI delegate and a chatless subagent live with provenance, an exit read as No result, and the scope remembered across reload; seeded running subagents and tool calls laid out at 380px and 600px in dark theme with actions clear of the text and All chats grouped by chat; #2510 at 390px the header ⋯ sheet’s Background tasks row (44px) opens the Background tasks sheet with the seeded running task; #5780 a chat whose store key is not its conversation lists its delegates under This chat, counted by state with the one needing approval first, each with its result and pull request checks, at 390px and 1440px in both themes.',
    exceptions: [],
  },
  {
    path: 'tests/external-session-follow.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Isolated Claude and Codex JSONL follow: discover after startup, open read-only activity, observe appends, reject unsupported continuation or direct mutation, and retain controls at 320px.',
    exceptions: [],
  },
  {
    path: 'tests/mcp-elicitation-form.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    rationale:
      '#3284 MCP form elicitation on the pending-requests strip: rendered fields, contrast, touch targets and focus at desktop and 390px in both themes, refusal of a missing required field, and the typed respondToRequest content; an MCP prompt listed in the composer slash menu as /<server>:<prompt> with its MCP badge at desktop and 390px.',
    exceptions: [],
  },
  {
    path: 'tests/approval-spilled-content.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    rationale:
      'docs/design/event-content-spill.md: an approval whose content was stored out of line offers only Deny until the card loads the whole request through the content route, then shows the loaded content and offers Allow, and the allow carries viewedContentDigest; desktop 1440 and phone 390 in both themes.',
    exceptions: [],
  },
  {
    path: 'tests/mobile-request-sheet.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    rationale:
      '#3331 shared mobile request sheet at 390x844 for a long MCP elicitation form and a short tool approval: card-to-sheet, pinned actions, content-fit height, dismissal (backdrop, swipe, Escape, close) leaving the request pending, Send with an emulated keyboard, resolution elsewhere closing the sheet, focus trap/return, reduced motion, and inline desktop at 1280.',
    exceptions: [],
  },
  {
    path: 'tests/input-request.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    rationale:
      '#3390 one station.input-request/v1 renderer at 1280 and 390x844: Claude single/multi/custom questions with a required-field error marked and focused on its field, a Codex secret answer, MCP defaults pre-selected, an approval decision, transcript records for resolved requests including one resolved on another device, and a pre-#3390 stored harness question that still renders and answers.',
    exceptions: [],
  },
  {
    path: 'tests/acp-orchestration-plan.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#149 ACP chats on the orchestration surface: mocked end-to-end turn render, typed plan.updated live-update, and _kiro.dev OAuth extension.notification clickable auth link.',
    exceptions: [],
  },
  {
    path: 'tests/flow-gate-verdicts.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale: 'Flow-gated session verdict cards and run-attached marker.',
    exceptions: [],
  },
  {
    path: 'tests/veritas-readiness-panel.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Veritas merge readiness panel in the coding layout with why-detail.',
    exceptions: [],
  },
  {
    path: 'tests/trust-panel.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'S2 Surface trust panel: project trust bundles render as a trust report with claim summary, evidence drill-down, and transparency gaps in the coding layout.',
    exceptions: [],
  },
  {
    path: 'tests/flow-run-console.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'S2 Flow run console: builtin layout component renders all project Flow runs with gate outcomes, expectations, evidence, and report paths.',
    exceptions: [],
  },
  {
    path: 'tests/builder-delivery-viewer.spec.ts',
    bucket: 'product',
    surface: 'Plugins',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Serial live plugin install proves Builder artifacts render read-only and workspace bytes remain unchanged.',
    exceptions: [],
  },
  {
    path: 'tests/orchestration-recovery.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted orchestration recovery lane.',
    exceptions: [],
  },
  {
    path: 'tests/new-chat-provider-managed.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale: 'Promoted provider-managed new chat lane.',
    exceptions: [],
  },
  {
    path: 'tests/new-chat-mobile-context-sheet.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'kontourai/station#689, then the one start composer — proves the start composer project chip opens its project list as a contained bottom sheet (not a clipped anchored dropdown) at 390x844, and covers open, list-owned scroll with 44px rows, filter, pick, outside-tap, and Escape dismissal of the sheet alone. At a keyboard-height 390x560 viewport it proves the start sheet scrolls only its body, never a squeezed header.',
    exceptions: [],
  },
  {
    path: 'tests/lane-q-provider-refusal.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Fixture-only phone and desktop checks for provider refusal copy, touch targets, historical Home and dock rows, session banners, Inbox, the turn toast, and automation recovery.',
    exceptions: [],
  },
  {
    path: 'tests/chat-settings-and-task-notices.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'At a phone and a desktop width through the real dock: Chat Settings keeps Done inside the panel and hittable at any scroll position, its replay import is a styled button, and backgrounded-task settles arriving over the orchestration SSE seam use shared child-work disclosures with distinct outcomes and expandable results, a non-repeating successful command title, and no separate finished-task banners.',
    exceptions: [],
  },
  {
    path: 'tests/notification-deep-link-opening.spec.ts',
    bucket: 'product',
    surface: 'Chat',
    tierTarget: 'full',
    primary: true,
    rationale:
      'At 390 and 1440 in light and dark, through the notification panel and the real dock: a held deep-linked conversation shows its opening identity and covers the previous transcript, a refused one says why with a keyboard-dismissable notice, and an imported conversation opened from the Inbox keeps its header and Continue over the pending open, with Continue reachable by Tab and sending the real continue-session launch.',
    exceptions: [],
  },
  {
    path: 'tests/cross-runtime-chat-switching.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'P1-G5 packaged proof for managed, connected Claude/Codex, ACP, conversation, agent, and project switching. The October 30 header decision is covered through the desktop start-composer Project chooser and active-chat binding preservation. At 320/390/412px, the empty-dock Projects sheet retains workspace navigation and hold hints, while active chats retain Inbox/New/Chat actions and choose future Projects only in the start composer. These reuse the Alpha/Beta fixtures.',
    exceptions: [],
  },
  {
    path: 'tests/daily-driver-scenarios.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'kontourai/station#3307/#3912 daily-driver qualification producer: liveness-settlement (a settled turn stays settled across a same-tab resume with one answer rendering, and one stream failure renders on exactly one surface — both halves probe-proven against the pre-station#3330 bundle, so this nets station#3300 and station#3299; a single-symbol revert of isTurnStreamLive alone does not reproduce, the suppression being over-determined — probe it historically, see the spec header), conversation-agreement (three completed turns in one durable Conversation over three distinct terminal execution Sessions; semantic continuation through the Conversation resolver under either canonical HTTP spelling; context carry-over; persisted lineage rebuilt only from a browser-owned durable snapshot after clearing in-memory maps; exactly-once turn-3 reload; raw terminal-Session reuse negative control), transcript-stability (10k-turn restore inside the documented ≤200 mounted-row budget with measured restore samples), and performance-stress (stream-while-scrolled-up, task switch mid-stream, queue drain, delta-to-paint samples) against a deterministic engine-shaped dispatch backend. Writes the bounded scenario observation artifact scripts/daily-driver-scenario-qualification.mjs ingests; real Hono/OrchestrationService/SQLite lifecycle is independently pinned by conversation-agreement.qualification.test.ts.',
    exceptions: [],
  },
  {
    path: 'tests/daily-driver-switching.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      "kontourai/station#3307/#618 mid-conversation switching: the composer model picker's per-turn override carries through dispatch and is reported by the switched turn's TurnProvenanceCard via the real shared provenance fold; completed-turn fork proves explicit replay-only cursor/tool/approval disclosure, same-provider idempotent retry then independent divergence with the parent retained, and alternate-Agent replay fallback opening the returned durable child; #4406 Regenerate and Edit and resend fork before the asking message, re-send or prefill it, and keep the parent's answer. Agent handoff remains the linear Continue-with path with its own durable boundary disclosure.",
    exceptions: [],
  },
  {
    path: 'tests/ui-crud-smoke.spec.ts',
    bucket: 'smoke-live',
    surface: 'Live Smoke',
    tierTarget: 'smoke',
    primary: true,
    rationale: 'Real temp-home CRUD smoke for launcher/server/UI wiring.',
    exceptions: [],
  },
  {
    path: 'tests/knowledge-onboarding-smoke.spec.ts',
    bucket: 'smoke-live',
    surface: 'Knowledge',
    tierTarget: 'full',
    primary: true,
    rationale:
      "K4 AC1-coldstart-root + AC2-adoption-walk Obsidian slice: real temp-home backend, no route mocking — single-click personal knowledge-store creation confirmed via the live Settings UI and a direct /api/knowledge/roots fetch, plus validate-then-connect against a real filesystem Obsidian-shaped vault fixture and the adapter's honest empty-directory failure reason.",
    exceptions: [],
  },
  {
    path: 'tests/task-workspace.spec.ts',
    bucket: 'smoke-live',
    surface: 'Durable Tasks',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real isolated Station lifecycle proof for durable Task workspace binding, inline local references and diff inspection, Direct inspection with untrusted references, installed Task app execution and withdrawal, task switching isolation, plus a real Ollama-generated project answer pinned through the keyboard-safe Task basis UI and reopened after same-home restart.',
    exceptions: [],
  },
  {
    path: 'tests/engine-sign-in-expired.spec.ts',
    bucket: 'extended',
    surface: 'Engine sign-in',
    tierTarget: 'full',
    primary: true,
    rationale:
      'An isolated Station with a stand-in Claude Code program whose login ends: the chat offers Sign in, the code finishes it there, and the refused message goes out once. A second journey cuts work off halfway with two messages waiting: Continue goes on and they follow in order. No provider, account or keychain is reached.',
    exceptions: [],
  },
  {
    path: 'tests/first-start.spec.ts',
    bucket: 'extended',
    surface: 'First start',
    tierTarget: 'full',
    primary: true,
    rationale:
      'An isolated Station with no engine, a stand-in installer and a stand-in Claude Code program: a typed message, one install, one sign-in and one start give the answer, and the message goes out once. Then the login ends: the inbox asks for one sign-in and mends it there. No vendor, account or keychain is reached.',
    exceptions: [],
  },
  {
    path: 'tests/task-review.spec.ts',
    bucket: 'extended',
    surface: 'Task review',
    tierTarget: 'full',
    primary: true,
    rationale:
      "Credential-free isolated Station comment, relocation, Send refusal, resolve/reopen and real Chromium capture/pin journeys. The room revision-publication prerequisite passes after #4211. PR-smoke admission remains deferred: the full nine-spec candidate lane failed its existing orchestration-chat approval assertion, and the strict receipt also rejected this spec's explicit live-provider skip. Credential-free Review cases passed, but three clean full-lane runs are not qualified. A scripted ACP lead without Station's review tools covers the ordinary Agent: told before sending, answered in Chat, marked on the comment through a reload, and opened at the exact answer from a desktop browser and a paired phone. A separate live-Claude text-reply/commit-verification test is explicitly skipped as NOT_QUALIFIED: since #6104 an ordinary Agent holds no Task review tool, and that test waits for the decision on a reply-only one. Missing Chromium is explicitly NOT_VERIFIED.",
    exceptions: [],
  },
  {
    path: 'tests/task-capture-evidence.spec.ts',
    bucket: 'extended',
    surface: 'Task review',
    tierTarget: 'full',
    primary: false,
    rationale:
      'One isolated Station follows a Device capture through a pinned comment, a scripted ACP Agent reply with a verified commit, a claimed receipt and the same Screen, resolve and reload, sharing with an invited Viewer, withdrawal and restart. The Device list and picture come from a loopback stand-in; no Simulator, model or account is used.',
    exceptions: [],
  },
  {
    path: 'tests/task-code-review.spec.ts',
    bucket: 'extended',
    surface: 'Task code review',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Real Task checkout observation plus explicitly controlled review transport-loss, freshness and failed-reviewer UI states; captures desktop and mobile in both themes without invoking a provider.',
    exceptions: [],
  },
  {
    path: 'tests/answer-share-live.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Share answer',
    tierTarget: 'full',
    primary: false,
    rationale:
      'An isolated Station shares a local model answer with an unpaired browser. The reader sees plain text and limited provenance, loses access after revocation in Settings, and sees a distinct expiry notice for a short-lived link.',
    exceptions: [],
  },
  {
    path: 'tests/basis-answer-lifecycle.spec.ts',
    bucket: 'extended',
    surface: 'Basis / exact answer retention',
    tierTarget: 'full',
    primary: false,
    rationale:
      'An isolated real Station, local model fixture, exact answer inspection before Keep, authenticated Task retention, Surface producer publication, process restart, and assessment revocation without rewriting the retained answer. No paid provider or protected route mocks.',
    exceptions: [],
  },
  {
    path: 'tests/chat-dock-bounds.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Dock',
    tierTarget: 'full',
    primary: false,
    rationale:
      '#4401: the dock chrome stays inside its bounds, measured in a rendered page with a long chat title. A side region at its 280px minimum keeps the title readable with no control over another (the × is hit where it is drawn); the 400px default keeps the full bar; a collapsed left or right strip draws nothing outside its 36px. In the Coding layout the Inbox crumb never truncates while the title does, and a rail tooltip leaves with the pointer after a mouse-closed panel hands focus back, yet still shows for keyboard focus.',
    exceptions: [],
  },
  {
    path: 'tests/chat-inventory-layout.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Session context',
    tierTarget: 'full',
    primary: false,
    rationale:
      "#3882: a fixture chat opens Details from the dock header at 1600px and 1440px and measures the transcript width. Opening Details preserves the transcript's 640px floor and closing it returns keyboard focus to the header. The narrow dock and phone can still read the authored input.",
    exceptions: [],
  },
  {
    path: 'tests/task-answer-support.spec.ts',
    bucket: 'extended',
    surface: 'Durable Tasks / Answer support',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Routed Task answer and explicitly pinned-input data against the real built Task workspace DOM: exact Surface card projection, protected-input revocation/error withholding, dialog tuple/focus behavior, 390px overflow containment, and serious/critical accessibility scan.',
    exceptions: [],
  },
  {
    path: 'tests/basis-mcp-interop.spec.ts',
    bucket: 'extended',
    surface: 'Basis / MCP Apps interoperability',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Real station-control tool/resource and bounded owner read session exercised through an independent official MCP Apps host, including Surface semantics, continuation, revocation and no protected App fetch.',
    exceptions: [],
  },
  {
    path: 'tests/session-inventory-mcp-interop.spec.ts',
    bucket: 'extended',
    surface: 'Session inventory / MCP Apps interoperability',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Real Station session-inventory tool/resource and bounded owner projection through an independent official MCP Apps host: host theme, compact/full and group selection, exact opaque page capability rotation, terminal removal, fail-closed malformed metadata, Basis reuse, hostile metadata inertness, and no protected App fetch.',
    exceptions: [],
  },
  {
    path: 'tests/task-room-reload-recovery.spec.ts',
    bucket: 'smoke-live',
    surface: 'Task room reload recovery',
    tierTarget: 'full',
    primary: false,
    rationale:
      'Isolated real Station and paired browser: explicit tab-local draft restoration, Cancel/Discard, and exact-proposal retry after a committed message loses its acknowledgement. Theme/width captures qualify rendering only; no live agent/native or master Basis geometry proof.',
    exceptions: [],
  },
  {
    path: 'tests/project-task-room-collaboration.spec.ts',
    bucket: 'smoke-live',
    surface: 'Project/Task room collaboration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real isolated Station and paired-device two-browser proof for shared Task-room join/announce/presence, watch/follow and local-input stop, revision-bound cursor/selection projection and restart expiry, message/document SSE convergence, revocation to cached read-only UI, revision links, and same-home SQLite restart restoration. Agent-authored edit attribution remains explicitly NOT_VERIFIED because this lane has no real associated agent-session dispatch fixture.',
    exceptions: [],
  },
  {
    path: 'tests/client-authority-live.spec.ts',
    bucket: 'smoke-live',
    surface: 'Client authority / Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#481 live browser qualification of the credential-bound /api/auth/authority gate through the REAL main.tsx/PlatformSessionGate/ApiBaseProvider/AuthorityQueryProvider stack: an isolated Station per home, the normal single-use ui-bootstrap pairing ceremony, boot to Project data through the real observation (no loop), reload that restores the same validated identity shelf while re-observing, revoked-device reload landing on the repair surface with the supported request-access repair, and two real homes with colliding Project slugs switched through the real connections modal with a sampled no-wrong-home sentinel. Owner approvals use the supported pairing-confirm handshake with each host operator credential; this is personal operator/client qualification, not shared-human or native acceptance.',
    exceptions: [],
  },
  {
    path: 'tests/project-guest-shared-task-live.spec.ts',
    bucket: 'smoke-live',
    surface: 'Project guest shared Task acceptance',
    tierTarget: 'full',
    primary: true,
    rationale:
      'An isolated Station hosts an operator, a Commenter and a Viewer in separate browsers. The default run uses one host. Optional Playwright endpoints put the guests on other computers. Covers invitation sign-up, host number matching, Device grants through the editor and API, exact member links, discussion and live Brief updates, draft preservation, withdrawal and independent membership removal. Automated browsers cannot establish human usability, native access or shared Agent execution.',
    exceptions: [],
  },
  {
    path: 'tests/project-guest-admin-live.spec.ts',
    bucket: 'smoke-live',
    surface: 'Project guest administration acceptance',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real isolated Station and synthetic one-host operator/guest browsers prove the invited-admin People and access journey: admin inspection, manual single-use invitation creation and cancellation, read-only Device explanation after an operator rescope, read+operate restore, and honest self-demotion. This is diagnostic one-host evidence, not two-human, two-machine, provider, mail, model, or native acceptance.',
    exceptions: [],
  },
  {
    path: 'tests/member-passkeys-live.spec.ts',
    bucket: 'smoke-live',
    surface: 'Member passkey acceptance',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real isolated Station on a localhost authentication origin and a Chromium CDP virtual authenticator prove invited passkey-only registration and acceptance, passkey sign-in with no password sent, refusal after the operator disables the account, and single-use operator recovery onto a replacement authenticator. A virtual authenticator is not a platform authenticator, synced passkey, or native app.',
    exceptions: [],
  },
  {
    path: 'tests/interactive-workspace-performance-bridge.spec.ts',
    bucket: 'smoke-live',
    surface: 'Interactive workspace performance reference bridge',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Workflow-owned isolated diagnostic Station proof with independent paired browser contexts, exact 100k-line corpus/FilePreview/scroll/Diff marks, canonical 10k retained replay versus beyond-window fallback, and Work Board fixture dispatch. Until the pane registers the stable restore/resolution/pointer bridge, Work Board observations remain explicitly NOT_VERIFIED; its scheduled lane cannot turn a short smoke into one-hour evidence. Off the win32 reference platform the workload is skipped up front (REFERENCE_OS_MISMATCH) and only a NOT_VERIFIED receipt is emitted, so this bucket launches no browser or Station there (#577).',
    exceptions: [],
  },
  {
    path: 'tests/acp-project-context.spec.ts',
    bucket: 'extended',
    surface: 'Agents',
    tierTarget: 'full',
    primary: true,
    rationale:
      'ACP project context is primary but needs promotion review after agent ACP lane hardening.',
    exceptions: [],
  },
  {
    path: 'tests/pull-request-review.spec.ts',
    bucket: 'product',
    surface: 'In-app pull request review',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Production review panel, shared diff renderer, SDK and confirmation dialog; exact provider HTTP fixtures verify revision-bound writes, uncertainty and retained drafts in desktop dark and phone light presentations. No live forge or shared writes.',
    exceptions: [],
  },
  {
    path: 'tests/work-follow-up.spec.ts',
    bucket: 'product',
    surface: 'Personal follow-ups and Task room navigation',
    tierTarget: 'full',
    primary: true,
    rationale:
      'HTTP fixtures cover reminders, Task creation and navigation. The private review installs a separate pane on the managed Station, saves a personal Layout and checks fallback after removal. No live tracker writes.',
    exceptions: [],
  },
  {
    path: 'tests/conversation-pull-request-links.spec.ts',
    bucket: 'product',
    surface: 'Conversation pull request links and dependency stacks',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Production link and stack surfaces with exact current-Station HTTP fixtures; verifies same-number cross-host identity, explicit/derived/Task provenance, partial failure, unlink, provider-branch order and narrow-pane overflow. No live forge writes.',
    exceptions: [],
  },
  {
    path: 'tests/coding-git-toolbar.spec.ts',
    bucket: 'product',
    surface: 'Coding',
    tierTarget: 'full',
    primary: true,
    rationale:
      'In-app git branch toolbar: lists branches, switches branch (checkout), and reflects the new branch in the coding layout. Also covers multi-repo awareness — discovering repos under a non-repo workspace and switching the active repo.',
    exceptions: [],
  },
  {
    path: 'tests/coding-stack-navigation.spec.ts',
    bucket: 'extended',
    surface: 'Coding',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The Coding layout as a navigation stack (#928 coding stack): Chat in the centre with its collapsible inbox, drill-in panes as history entries (browser Back/Forward, the stack bar and its chords), reload on a drill-in, reduced motion, and the phone keeping Chat in its dock. Past the wide fold (#3040, #3051): a rail pick opens the tool beside Chat without a history entry, the Terminal in a lower panel under both, keyboard resizing that survives a reload, per-conversation panels, the fold crossed with a draft kept, one bar with Chat’s verbs as named icons (#3046), the inbox folding for a tool and keeping the reader’s own choice, a file opened from Files landing beside Chat by replace, a delivered file opened from Details under Work at 1440 and 390 and its kept version in a window, the folded inbox’s edge strip (hover, keyboard, the reader’s choice) and the fold judged again on resize.',
    exceptions: [],
  },
  {
    path: 'tests/coding-layout-plan-panel.spec.ts',
    bucket: 'extended',
    surface: 'Projects',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Coding layout plan panel is a product workflow pending product-bucket promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/diff-review-annotations.spec.ts',
    bucket: 'product',
    surface: 'Coding',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Diff review annotations: DiffPanel renders a parsed diff, fetches project diff-comments, and renders a seeded comment inline via the @pierre/diffs annotation slot.',
    exceptions: [],
  },
  // #2065: `tests/review-queue-comments.spec.ts` was retired with the global
  // `/review-queue` page. Not retargeted, because its subject no longer
  // exists anywhere: D4 dropped cross-project diff-comment DISCOVERY (a
  // comment now resolves inside the diff it annotates), and with it the
  // comment detail, its Resolve action, and its "Open in coding" jump. The
  // one action that survived — deleting a comment — lives on the diff pane's
  // own Delete and is pinned by "the diff pane deletes the comment its own
  // Delete names, in its own Project" in src-ui/src/__tests__/DiffPanel.test.tsx.
  // Inline comment rendering keeps its own spec (diff-review-annotations).
  {
    path: 'tests/core-update.spec.ts',
    bucket: 'extended',
    surface: 'Settings',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Core update is routed product behavior pending promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/project-context-path.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#304 successor guard: the dock project-context row's start-truncated path segment is retired (#1536 F), so its rtl bidi-reordering failure mode is unreachable; this now proves the working directory arrives whole and in its resolved form (`~` or absolute) in the channel that carries it — the project badge's tooltip — and that the retired segment is absent rather than hidden, neither of which a jsdom test can see.",
    exceptions: [],
  },
  {
    path: 'tests/dock-mode-preference.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Dock mode preference is primary but still has timing waits to remove before product promotion.',
    exceptions: ['waitForTimeout'],
  },
  {
    path: 'tests/session-attention-compact-viewport.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#1170 review HIGH #1 regression guard: the needs_input session-detail attention answer form must stay genuinely CSS-visible (getComputedStyle + bounding box, not just DOM-present) once the compact-viewport/keyboard-open media query engages — a real-browser check because jsdom cannot see a display:none regression here.',
    exceptions: [],
  },
  {
    path: 'tests/attention-inbox-gates.spec.ts',
    bucket: 'extended',
    surface: 'Notifications',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Gate items (route-back/blocked/exception-pending) in the attention inbox are primary routed behavior pending promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/notifications-attention.spec.ts',
    bucket: 'product',
    surface: 'Notifications',
    tierTarget: 'full',
    primary: true,
    rationale:
      "UX audit D9 (reports/board-notifications-lane/DESIGN.md): one approval-request and one info notification, both POSTed through the live API, land in the two regions the SERVER's attention projection puts them in — the bell badge is the attention count and only that, and the bulk action empties the attention queue while the activity log stays at exactly the count the page's own receipt read before it (the 6-OPS-29 assertion the deleted \"Clear notifications\" inverted). The inbox is reset to a proven-empty baseline first, so a sibling spec's leftovers cannot supply the count. station#3779 adds the corrected row-action case: `DELETE /notifications/:id` is a DISMISSAL, not a deletion — it answers 200, the record stays in `GET /notifications` with `status: 'dismissed'`, the row stays on the page, and what goes is its action. That case exists to keep the next reader from re-deriving \"delete\" from the HTTP verb. Desktop plus a 390x844 variant asserting stacked regions, a 44px row action and no horizontal document scroll.",
    exceptions: [],
  },
  {
    path: 'tests/work-board.spec.ts',
    bucket: 'product',
    surface: 'Workspace Pane / Work Board',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#3806 real browser journey: Project add-pane admission, all-kind references, pointer and keyboard geometry, title/camera, exact missing-only cleanup, undo, and reload persistence through the real board routes.',
    exceptions: [],
  },
  {
    path: 'tests/personal-layouts.spec.ts',
    bucket: 'product',
    surface: 'Personal layouts',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Owner-scoped app details, saved links, tab fallback, removal and read-only inspection of a seeded dashboard and draft.',
    exceptions: [],
  },
  {
    path: 'tests/undo-finishes.spec.ts',
    bucket: 'product',
    surface: 'Undo',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Only a real browser shows whether a closing page still sends a request. A Board, an app and an Inbox update: reload and close during the wait, Undo, and a refusal with Try again, each read back from the real Station.',
    exceptions: [],
  },
  {
    path: 'tests/board-visibility.spec.ts',
    bucket: 'product',
    surface: 'Board',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Two live Projects differ by one Builder run. Check availability, the no-run redirect and notice, Session board selection and one receipt, Notes placement in Right across reload, and 44px stage tabs with the populated column in view at 390px.',
    exceptions: [],
  },
  {
    path: 'tests/notifications-inbox.spec.ts',
    bucket: 'extended',
    surface: 'Notifications',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Notifications inbox is primary routed behavior pending promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/notifications.spec.ts',
    bucket: 'extended',
    surface: 'Notifications',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Notifications flow is primary routed behavior pending promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/web-push-subscribe.spec.ts',
    bucket: 'extended',
    surface: 'Notifications',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#614: Web Push subscribe/unsubscribe from the Notifications settings section — mocked Notification/PushManager in-page, proves the subscribe request carries the device credential and that unsubscribing stops further subscribe attempts (stubbed call counters). Extended pending product-bucket promotion review, matching the sibling Notifications lanes.',
    exceptions: [],
  },
  {
    path: 'tests/first-run-zero-provider.spec.ts',
    bucket: 'product',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#191 R1: zero-provider first run ends at a guided chat empty-state CTA to Connections -> Models, never a raw HTTP/Error bubble.',
    exceptions: [],
  },
  {
    path: 'tests/first-run-boot-presentation.spec.ts',
    bucket: 'product',
    surface: 'First Run',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'The first launch of an unconfigured Station, recorded frame by frame against a production build with fixture reads (one case with every read held 400ms): the launch splash hands over to the app once with no second startup surface, Home shows the engine choice with no ordinary Home before it, the page keeps one colour, and layout shift after reveal stays under 0.05. Another case holds back the code that knows the installer: the engine cards stand at the same place before, while and after it loads. Chromium only; the native shells and their splash are not covered.',
    exceptions: [],
  },
  {
    path: 'tests/first-run-live.spec.ts',
    bucket: 'first-run',
    surface: 'First Run',
    tierTarget: 'full',
    primary: true,
    rationale:
      '#196 + first-release first run: a dedicated temp-home Station suite. The desktop test is the un-intercepted first-run journey — a home this run created finds no engine and has no provider, so it opens on the engine choice (the three engine cards, a disabled composer saying why; no wizard, launcher, setup card, tour or dialog) that records nothing and survives a reload. The mobile test proves the 390x844 journey from zero-provider guidance through a real persisted Ollama-compatible connection to a streamed first reply.',
    exceptions: [],
  },
  {
    path: 'tests/starter-clean-install.spec.ts',
    bucket: 'starter-clean-install',
    surface: 'Starter clean install',
    tierTarget: 'full',
    primary: true,
    rationale:
      'station#3805: one unmocked browser journey from a newly created, runner-owned home through explicit model setup, real direct-chat Work. The retired Home scheduled-check card is no longer part of this journey. It proves no Project or Task is silently seeded, inherits no telemetry configuration, and uses an explicit healthy resource observation so unrelated host load cannot substitute an honest deferral for this product-path proof.',
    exceptions: [],
  },
  {
    path: 'tests/knowledge-onboarding.spec.ts',
    bucket: 'product',
    surface: 'Knowledge',
    tierTarget: 'full',
    primary: true,
    rationale:
      "Knowledge Settings owns optional setup: mocked default creation and Obsidian validation preserve honest adapter behavior, existing roots render, the retired global overlay stays absent, and #191's chat-rescue launcher remains intact.",
    exceptions: [],
  },
  {
    path: 'tests/meeting-notes.spec.ts',
    bucket: 'product',
    surface: 'Knowledge',
    tierTarget: 'full',
    primary: true,
    rationale:
      'K5 meeting-notes plugin (mocked /api/knowledge/* routes, mirroring knowledge-onboarding.spec.ts): capture writes a raw transcript record then a provenance-linked compiled record, the Library graph pane renders fixture nodes/edges with a selection detail panel, and the Ask pane returns provenance-linked answer cards plus the honest NO_EMBEDDER_ERROR state.',
    exceptions: [],
  },
  {
    path: 'tests/learning-source.spec.ts',
    bucket: 'product',
    surface: 'Knowledge',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Real managed personal root and canonical record APIs, local UI-credential source inspection on desktop/mobile, source-only semantics, and replacement-root refusal; no route mocks or external provider.',
    exceptions: [],
  },
  {
    path: 'tests/knowledge-library.spec.ts',
    bucket: 'product',
    surface: 'Knowledge',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Station #527 generic Knowledge Library plugin: personal/active-project root filtering, derived graph navigation, canonical record provenance/freshness detail, link traversal, and read-only Knowledge Store request proof.',
    exceptions: [],
  },
  {
    path: 'tests/root-route-restore.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#223: the root route (`/`) restore-flash fix (`resolveHomeSurface`) — a restorable `lastProject`/`lastProjectLayout` pair, the no-persisted-restore-target/projects-exist priority-2 fallthrough, and a stale/deleted `lastProject` all resolve without ever mounting `.new-project-modal__overlay` under a simulated slow `/api/projects`/`/api/projects/:slug/layouts` load, and without pushing an intermediate `/projects/new` history entry. The zero-project cold start (the modal's legitimate mount) is covered by `tests/onboarding-setup-banner.spec.ts`, not duplicated here.",
    exceptions: [],
  },
  {
    path: 'tests/route-view-transitions.spec.ts',
    bucket: 'extended',
    surface: 'Shell',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'Expressive motion page transitions in Chromium: none under System, Reduced or device reduced motion; under Expressive only the route outlet animates while the sidebar and dock hold still, the captured frame is the departing page (including a hop to Home), Back is mirrored, a press mid-transition starts the next hop, a cold chunk cross-fades to its skeleton, and the 390px drawer swaps directly. WebKit and the native shells are not covered.',
    exceptions: [],
  },
  {
    path: 'tests/home-invited.spec.ts',
    bucket: 'extended',
    surface: 'Shell',
    tierTarget: 'partial',
    primary: false,
    rationale:
      "Home of a person who isn't the owner at 390 and 1440: their mentions, shared Projects with their open Tasks, nothing they cannot do and no request for it, the sentence while nothing is shared and its Projects appearing by themselves, late Tasks that move nothing, and a Project that is no longer shared. Every API answer is a fixture.",
    exceptions: [],
  },
  {
    path: 'tests/home-dashboard.spec.ts',
    bucket: 'extended',
    surface: 'Shell',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'Home with work at 390, 768 and 1440 in both themes: figures and charts above the fold, whole names, touch targets, keyboard and table equivalents, partial and failed usage, and no figures or reads on a first-run or empty Home. A chat marked done in the list leaves Finished, whose long titles end in an ellipsis. Every API answer is a fixture; WebKit and native shells are not covered.',
    exceptions: [],
  },
  {
    path: 'tests/all-work.spec.ts',
    bucket: 'extended',
    surface: 'Shell',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'All Tasks at 390 and 1440: opened from Home and by search, the same open and waiting numbers as Home for each Project, a finished Task that counts as done, touch targets, and a Task that opens and comes back to the same filters and place. Every API answer is a fixture; WebKit and native shells are not covered.',
    exceptions: [],
  },
  {
    path: 'tests/home-font-swap.spec.ts',
    bucket: 'extended',
    surface: 'Shell',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'Delayed-font Home geometry, draft focus, mobile touch targets and model-picker access at 360/390/1440 in both themes, plus Project control geometry at 1440 as DM Sans and JetBrains Mono load. All seven cases require local Arial. Skips give no font qualification. Windows evidence must run all seven without skips.',
    exceptions: [],
  },
  {
    path: 'tests/home-placeholder.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'The start of Home: the placeholder holds the place of the start box, the sidebar rows and the search pill at 1440, 390 and 320px, the sidebar snaps, and a first file that does not arrive is waited for with one sentence. Short, so a pull request runs it when one of its parts changes.',
    exceptions: [],
  },
  {
    path: 'tests/task-first-home.spec.ts',
    bucket: 'product',
    surface: 'Shell',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Deterministic desktop and Pixel 7 task-first Home journey: real-shape continuation identity, guided actions, grouped customization and system navigation, off-canvas rail, overflow, and touch geometry.',
    exceptions: [],
  },
  {
    path: 'tests/onboarding-setup-banner.spec.ts',
    bucket: 'extended',
    surface: 'Onboarding',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Home on a Station that needs setup: a zero-project first run shows Home with no launcher or New Project modal, a runtime with no chat model keeps the app usable, and New Project opens only on an explicit request. Primary and pending product-bucket promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/orchestration-tool-activity-notifications.spec.ts',
    bucket: 'extended',
    surface: 'Chat / Orchestration',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Tool activity notifications are primary runtime behavior pending promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/profile.spec.ts',
    bucket: 'extended',
    surface: 'Profile',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Profile is a routed surface pending product-bucket promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/settings-app-restart.spec.ts',
    bucket: 'extended',
    surface: 'Settings',
    tierTarget: 'full',
    primary: true,
    rationale:
      'The app path of the Project sharing row is a browser fact: the Tauri runtime marker must be present before Settings loads, and the public sentence "Not possible in the app yet. A Station installed as a service can do it." must stand on that row, with the switch locked, on phone and computer, in light and dark. jsdom can mock the marker; only a browser run shows the rendered row and the pictures. Stand-in preview and setting data keep the row off, with no person and no address.',
    exceptions: [],
  },
  {
    path: 'tests/settings.spec.ts',
    bucket: 'product',
    surface: 'Settings',
    tierTarget: 'full',
    primary: true,
    rationale:
      "#2144 slice 4 promotion (#2146). The move is not about how often the spec runs: `product` and `extended` are both weighted buckets of `scripts/run-e2e-coverage.mjs`, which `verify:e2e:full` drives, so the same lane executes either one. It is about isolation being DECLARED. Settings SAVES — its journeys drive real PUT /config/app writes and read the value back — so it must not share its instance with a concurrent sibling. `product` is the only bucket where that requirement is written down and enforced: `PRODUCT_E2E_EXECUTION_PROFILE.sharedInstanceExclusive` above, checked by `validateE2EManifest`, which refuses a product spec carrying no execution class. In `extended` the same isolation happens to hold, because `scripts/run-e2e-suite.mjs` runs every non-product suite as a single `workers: 1` phase — but nothing declares it, nothing validates it, and no test pins that worker count, so a later parallelization of `extended` would withdraw it silently. This spec did carry a stale 'Review' assertion naming a Manage-group destination #2065 had retired; that is a grep-every-bucket failure of the change that retired it — `docs/guides/testing.md` records the same thing happening to this same file at #190/#205 — and the bucket it sits in does not fix that. The assertions themselves are ones only a browser can make — Customize links measured against the 44px CSS floor, rendered size, and hit area at 390x844 after entering Settings through the account menu, Settings section navigation with no horizontal document scroll, a Customize link opening its actual destination, the scope captions each section's persistence rule is written in, and the highlight/view deep-link round-trips landing on a rendered row — and they are made against an instance no sibling spec is writing to.",
    exceptions: [],
  },
  {
    path: 'tests/ui-blocks.spec.ts',
    bucket: 'extended',
    surface: 'UI Blocks',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'UI block assertions are valuable regression coverage but not a primary surface lane.',
    exceptions: [],
  },
  {
    path: 'tests/voice-providers.spec.ts',
    bucket: 'extended',
    surface: 'Connections',
    tierTarget: 'full',
    primary: true,
    rationale:
      'Voice provider settings are connection-adjacent primary behavior pending product-bucket promotion review.',
    exceptions: [],
  },
  {
    path: 'tests/screenshots.spec.ts',
    bucket: 'screenshot',
    surface: 'Screenshots',
    tierTarget: 'screenshot',
    primary: false,
    rationale:
      'Full-app gallery: every screen is photographed and audited for hit targets, horizontal overflow and blocking axe violations, judged against a shrink-only allowlist; exact pixels stay advisory.',
    exceptions: ['waitForTimeout'],
  },
  {
    path: 'tests/android/desktop-regression.spec.ts',
    bucket: 'android',
    surface: 'Android',
    tierTarget: 'partial',
    primary: false,
    rationale:
      'Android desktop-regression coverage runs in the Android matrix.',
    exceptions: [],
  },
  {
    path: 'tests/android/landscape-chrome.spec.ts',
    bucket: 'android',
    surface: 'Android',
    tierTarget: 'partial',
    primary: false,
    rationale: 'Android mobile-layout coverage runs in the Android matrix.',
    exceptions: ['waitForTimeout'],
  },
  {
    path: 'tests/android/mobile-layout.spec.ts',
    bucket: 'android',
    surface: 'Android',
    tierTarget: 'partial',
    primary: false,
    rationale: 'Android mobile-layout coverage runs in the Android matrix.',
    exceptions: ['waitForTimeout'],
  },
];

export function getSpecsForSuite(suite) {
  if (suite === 'pr-smoke') {
    return PR_BROWSER_SMOKE_CONTRACT.journeys.map((journey) => journey.path);
  }
  return e2eManifest
    .filter((entry) => entry.bucket === suite)
    .map((entry) => entry.path);
}

export function getProductE2EExecutionPhases(selectedSpecs) {
  const selected = new Set(selectedSpecs);
  return [
    {
      name: 'parallel-safe',
      workers: PRODUCT_E2E_EXECUTION_PROFILE.parallelWorkers,
      specs: PRODUCT_E2E_EXECUTION_PROFILE.parallelSafe.filter((path) =>
        selected.has(path),
      ),
    },
    {
      name: 'shared-instance-exclusive',
      workers: 1,
      specs: PRODUCT_E2E_EXECUTION_PROFILE.sharedInstanceExclusive.filter(
        (path) => selected.has(path),
      ),
    },
  ].filter((phase) => phase.specs.length > 0);
}

export function listSpecFiles(rootDir = process.cwd()) {
  const topLevel = readdirSync(join(rootDir, 'tests'), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts'))
    .map((entry) => `tests/${entry.name}`);
  const android = readdirSync(join(rootDir, 'tests/android'), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts'))
    .map((entry) => `tests/android/${entry.name}`);
  return [...topLevel, ...android].sort();
}

export function listE2ESourceFiles(rootDir = process.cwd()) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile() && entry.name.endsWith('.ts')) {
        files.push(relative(rootDir, absolute).replaceAll('\\', '/'));
      }
    }
  };
  walk(join(rootDir, 'tests'));
  return files.sort();
}

/**
 * `requiresAccount` names the signed-in account a spec needs; CI skips such a
 * spec before it starts (scripts/lib/account-requirement.mjs, until #2318).
 * `sendsRealTurns` marks one that also spends that account, which waits to be
 * asked for everywhere.
 * A declaration that names nothing would disable coverage for no stated
 * reason, so it is refused.
 */
export function requiresAccountErrors(entry) {
  if (!('requiresAccount' in entry)) return [];
  return typeof entry.requiresAccount === 'string' &&
    entry.requiresAccount.trim()
    ? []
    : [
        `${entry.path} declares requiresAccount without naming the account it needs.`,
      ];
}

/**
 * The PR lane picks its specs by itself, some of them because a file changed.
 * One that needs a real account must never be picked that way: a person asks
 * for it. CI has no account either, so there it would be listed and skipped.
 */
export function prSmokeAccountErrors(
  contract = PR_BROWSER_SMOKE_CONTRACT,
  manifest = e2eManifest,
) {
  const needsAccount = new Set(
    manifest
      .filter((entry) => 'requiresAccount' in entry)
      .map((entry) => entry.path),
  );
  return [...contract.journeys, ...contract.whenChanged]
    .filter(({ path }) => needsAccount.has(path))
    .map(
      ({ path }) =>
        `${path} needs a signed-in account, so the PR browser smoke cannot start it.`,
    );
}

export function validateE2EManifest({
  rootDir = process.cwd(),
  readFile,
} = {}) {
  const errors = [];
  const knownFiles = listSpecFiles(rootDir);
  const knownFileSet = new Set(knownFiles);
  const assigned = new Map();

  if (readFile) {
    for (const filePath of listE2ESourceFiles(rootDir)) {
      const text = readFile(join(rootDir, filePath));
      errors.push(...e2eArtifactPathErrors(filePath, text));
      errors.push(...foregroundReceiptFixtureErrors(filePath, text));
    }
  }

  for (const entry of e2eManifest) {
    if (!entry.path || typeof entry.path !== 'string') {
      errors.push('Manifest entry is missing a path.');
      continue;
    }
    if (!E2E_BUCKETS.includes(entry.bucket)) {
      errors.push(`${entry.path} uses unknown bucket '${entry.bucket}'.`);
    }
    if (!knownFileSet.has(entry.path)) {
      errors.push(
        `${entry.path} is listed in the manifest but does not exist.`,
      );
    }
    if (assigned.has(entry.path)) {
      errors.push(
        `${entry.path} is assigned multiple times (${assigned.get(entry.path)}, ${entry.bucket}).`,
      );
    }
    assigned.set(entry.path, entry.bucket);
    if (!entry.surface) {
      errors.push(`${entry.path} is missing a surface.`);
    }
    if (!entry.tierTarget) {
      errors.push(`${entry.path} is missing a tierTarget.`);
    }
    if (!entry.rationale) {
      errors.push(`${entry.path} is missing a rationale.`);
    }
    errors.push(...requiresAccountErrors(entry));
    if (entry.bucket === 'quarantine' && !entry.replacement) {
      errors.push(`${entry.path} is quarantined without replacement coverage.`);
    }
    if (entry.primary && entry.bucket === 'extended' && !entry.rationale) {
      errors.push(
        `${entry.path} is primary extended coverage without rationale.`,
      );
    }
    if (readFile) {
      const text = readFile(join(rootDir, entry.path));
      if (E2E_TARGET_AUDIT_PATTERN.test(text)) {
        errors.push(`${entry.path} has unsafe E2E target resolution.`);
      }
      if (E2E_VACUOUS_ASSERTION_PATTERN.test(text)) {
        errors.push(`${entry.path} contains a vacuous always-pass assertion.`);
      }
      if (E2E_INVALID_TEST_INFO_PATTERN.test(text)) {
        errors.push(
          `${entry.path} destructures testInfo as a fixture instead of using the callback argument.`,
        );
      }
      if (
        entry.bucket === 'product' &&
        E2E_AUDIT_PATTERN.test(text) &&
        entry.exceptions.length === 0
      ) {
        errors.push(`${entry.path} has unresolved product audit violations.`);
      }
    }
  }

  for (const specFile of knownFiles) {
    if (!assigned.has(specFile)) {
      errors.push(`${specFile} is not assigned to an E2E manifest bucket.`);
    }
  }

  for (const { path, inputs } of PR_BROWSER_SMOKE_CONTRACT.whenChanged) {
    for (const input of inputs) {
      // A renamed input would turn the check off without a word.
      if (!existsSync(join(rootDir, input))) {
        errors.push(
          `${path} runs when ${input} changes, which does not exist.`,
        );
      }
    }
  }

  errors.push(...prSmokeAccountErrors());
  for (const journey of [
    ...PR_BROWSER_SMOKE_CONTRACT.journeys,
    ...PR_BROWSER_SMOKE_CONTRACT.whenChanged,
  ]) {
    if (!knownFileSet.has(journey.path)) {
      errors.push(
        `${journey.path} is listed in the PR browser-smoke contract but does not exist.`,
      );
    }
    if (!journey.journey) {
      errors.push(`${journey.path} is missing its PR smoke journey.`);
    }
  }

  const productSpecs = new Set(
    e2eManifest
      .filter((entry) => entry.bucket === 'product')
      .map((entry) => entry.path),
  );
  const executionAssignments = new Map();
  for (const [executionClass, specs] of [
    ['parallel-safe', PRODUCT_E2E_EXECUTION_PROFILE.parallelSafe],
    [
      'shared-instance-exclusive',
      PRODUCT_E2E_EXECUTION_PROFILE.sharedInstanceExclusive,
    ],
  ]) {
    for (const spec of specs) {
      if (!productSpecs.has(spec)) {
        errors.push(
          `${spec} is classified ${executionClass} but is not a product E2E spec.`,
        );
      }
      if (executionAssignments.has(spec)) {
        errors.push(
          `${spec} has multiple product execution classes (${executionAssignments.get(spec)}, ${executionClass}).`,
        );
      }
      executionAssignments.set(spec, executionClass);
    }
  }
  for (const spec of productSpecs) {
    if (!executionAssignments.has(spec)) {
      errors.push(`${spec} is missing a product E2E execution class.`);
    }
  }
  if (
    !Number.isInteger(PRODUCT_E2E_EXECUTION_PROFILE.parallelWorkers) ||
    PRODUCT_E2E_EXECUTION_PROFILE.parallelWorkers < 2 ||
    PRODUCT_E2E_EXECUTION_PROFILE.parallelWorkers > 4
  ) {
    errors.push(
      'Product parallel worker count must be an integer from 2 to 4.',
    );
  }
  if (readFile) {
    for (const spec of PRODUCT_E2E_EXECUTION_PROFILE.parallelSafe) {
      if (!productSpecs.has(spec)) continue;
      const text = readFile(join(rootDir, spec));
      const exception =
        PRODUCT_E2E_EXECUTION_PROFILE.parallelSafetyExceptions[spec];
      const ownsRiskyResource =
        /resolveE2EApiBase|from\s+['"]node:(?:child_process|fs)['"]|test\.describe(?:\.serial|\.configure\(\s*\{\s*mode:\s*['"]serial['"])/s.test(
          text,
        );
      const provesBrowserIsolation = /page\.route\(|page\.setContent\(/.test(
        text,
      );
      if (ownsRiskyResource && !exception) {
        errors.push(
          `${spec} uses live-instance or child-process E2E resources but is classified parallel-safe.`,
        );
      }
      if (!provesBrowserIsolation && !exception) {
        errors.push(
          `${spec} is parallel-safe without browser-local route/content isolation or an explicit safety exception.`,
        );
      }
      if (exception && exception.trim().length < 20) {
        errors.push(`${spec} has an incomplete parallel-safety exception.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
