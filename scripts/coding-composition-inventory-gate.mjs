import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { REQUIRED_CODING_COMPOSITION_CATEGORIES } from './coding-composition-policy.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const expectedDependencies = new Map(
  Object.entries({
    'packages/contracts/src/diff-comment.ts': 'contract',
    // #2412: the pairing scope vocabulary names `/api/coding/exec` because
    // its `coding:exec` token is the per-device grant that route requires.
    // `route-authorization`, like the route-scope table beside it: it is a
    // grant vocabulary, and renders and runs nothing.
    'packages/contracts/src/environment-security.ts': 'route-authorization',
    'packages/contracts/src/distribution.ts': 'distribution',
    'packages/contracts/src/index.ts': 'contract-export',
    'packages/contracts/src/layout.ts': 'distribution',
    // #2995: what a Project layout read states as its presentation
    // declaration, beside the catalog it reads. `distribution`, like
    // `layout.ts`: it projects a built-in starter's declaration (Coding's
    // Chat centre and drill-ins come from `BUILTIN_PROJECT_LAYOUTS`) or an
    // installed plugin's, bound to catalog attribution and the plugin's
    // grant. It has no Coding branch of its own; the scan sees its comment.
    'src-server/services/layouts/layout-presentation-declaration.ts':
      'distribution',
    'packages/contracts/src/workspace-coding-panels.ts': 'pane-contract',
    // station#3798 added this inventory of built-in Pane renderer NAMES; it
    // includes the Coding panes, which is why the semantic scan sees it.
    // Declared as a pane contract alongside `workspace-coding-panels.ts`:
    // it authorises nothing and grants no capability — it is the list of
    // names for which this build ships a renderer, read by both halves of
    // the build so the server and the UI cannot disagree about which panes
    // exist. Declared here because it landed undeclared and the gate
    // refuses every push until a human classifies it (found while
    // delivering station#3815).
    'packages/contracts/src/workspace-pane-builtin-renderers.ts':
      'pane-contract',
    'packages/contracts/src/workspace-coding-file-composition.ts':
      'workspace-composition',
    'packages/contracts/src/workspace-coding-diff-composition.ts':
      'workspace-composition',
    'packages/contracts/src/workspace-coding-evidence-composition.ts':
      'workspace-composition',
    'packages/sdk/src/index.ts': 'sdk-export',
    'packages/sdk/src/queries.ts': 'sdk-export',
    'packages/sdk/src/terminal-view/index.ts': 'sdk-export',
    'packages/sdk/src/query-domains/chatRuntimeCoding.ts': 'sdk-route-adapter',
    // Only its Git read is Coding's: whether this computer can start Git.
    'packages/sdk/src/engine-setup.ts': 'sdk-route-adapter',
    'packages/sdk/src/track-changes.ts': 'sdk-route-adapter',
    'packages/sdk/src/query-domains/coding-write-response.ts':
      'sdk-route-adapter',
    'packages/sdk/src/query-domains/chatRuntime.ts': 'sdk-export',
    // Which cached reads belong to a folder. It names their query keys, asks no
    // route and grants nothing.
    'packages/sdk/src/query-domains/folderReads.ts': 'sdk-route-adapter',
    'packages/sdk/src/query-domains/gitStatus.ts': 'sdk-route-adapter',
    'packages/sdk/src/query-domains/projectData.ts': 'sdk-route-adapter',
    'src-server/routes/projects/coding.ts': 'privileged-route',
    // The Browse route tells only the operator in person which folders are Git
    // repositories, with the same authority the slugless `/api/coding/repos`
    // read needs (its comment names that route). `privileged-route`, like
    // `coding.ts`: it gates a host-wide fact on that authority and renders
    // and runs nothing.
    'src-server/routes/projects/fs.ts': 'privileged-route',
    // #2062: the admission `POST /api/projects/:slug/layouts` applies before
    // writing, extracted so promote (`/api/me/layouts/:slug/promote`) derives
    // the same answer instead of carrying a second copy that drifts. The scan
    // sees it because one of the two refusals is the Coding working-directory
    // rule, which it enforces by calling this module's neighbour rather than
    // by reimplementing it. `persistence`, alongside that neighbour: it
    // decides what may be written and normalizes the record, and it grants
    // nothing and renders nothing.
    'src-server/routes/projects/project-layout-admission.ts': 'persistence',
    // #2363: the coding toolbar's Commit and Push, moved out of the route so
    // the route keeps validation and the operator check. `git-review`,
    // beside the toolbar that calls it: it runs git in the Project's own
    // repository and refuses what Station will not commit or push.
    'src-server/services/projects/coding-git-actions.ts': 'git-review',
    // Engine sign-in: shows the host terminal session the server started for
    // an engine's own login (`attachOnly`, so it never becomes a shell) with
    // the existing terminal renderer as a leaf. The client names only the
    // sign-in method; the server chose the program and its arguments.
    'src-ui/src/components/engine-sign-in/EngineSignInPanel.tsx':
      'terminal-process',
    'src-ui/src/components/TerminalCommandAction.tsx': 'terminal-process',
    // Installer setup attaches to a server-created terminal; it cannot open a shell.
    'src-ui/src/components/engine-install/EngineInstallTerminal.tsx':
      'terminal-process',
    'src-server/routes/projects/projects.ts': 'project-route',
    'src-server/runtime/routes/runtime-routes.ts': 'route-registration',
    'src-server/security/pairing-route-scopes.ts': 'route-authorization',
    'src-server/services/projects/workspace-pane-known-declarations.ts':
      'pane-declaration',
    'src-server/telemetry/metrics.ts': 'operation-receipt',
    'src-ui/src/app-shell/ProjectLayoutRenderer.tsx': 'aggregate-host',
    'src-ui/src/app-shell/ChatsRoute.tsx': 'navigation',
    // #1446: the aggregate host's dispatch decision (which renderer a
    // project layout reaches — the Coding host, a registry entry, or the
    // declared-tabs view) extracted into a pure module so `App.tsx` can read
    // the same derivation without importing the host or its renderers. It
    // renders nothing and grants nothing; it is the host's own branch table.
    'src-ui/src/app-shell/project-layout-kind.ts': 'aggregate-host',
    // `LayoutWorkspacePane.tsx` was declared here (#2157, `navigation`) for
    // refusing to dock the built-in Coding host. Since #2995 it refuses the
    // generic `stack` kind — any layout declaring `presentation: 'stack'` —
    // for the same reason (a stack is a whole pane host keyed on the main
    // region's `(projectId, layoutId)`), and names no Coding kind, host or
    // pane. It no longer depends on Coding, so it is not declared.
    // Arrived with #3158/#3115 (f6aa6568d) without an inventory entry, which
    // left `origin/main` red on this gate for every branch that gated after
    // it. `presentation`, not `operation-receipt`: it is the user-facing
    // sentence per unavailable reason, not a receipt the composition emits.
    'src-ui/src/app-shell/codingEvidenceUnavailableCopy.ts': 'presentation',
    // Names "Z.AI Coding Plan", a model service's subscription tier. It is a
    // catalogue label the Add provider page shows beside other services, and
    // opens, renders and runs nothing of Station's Coding layout.
    'src-ui/src/views/providers/provider-catalogue.ts': 'presentation',
    'src-ui/src/components/chat-dock/ChatDock.tsx': 'chat-handoff',
    // ChatDock owns the layout switch. Phone replies suppress the menu
    // shortcut when the header offers that same project handoff.
    'src-ui/src/components/chat/ChatInputArea.tsx': 'chat-handoff',
    'src-ui/src/components/chat-dock/ChatWorkspaceHeader.tsx': 'chat-handoff',
    'src-ui/src/components/chat-dock/ComposerActionsMenu.tsx': 'chat-handoff',
    // The composer’s `@` menu reads the project-scoped Coding file-search
    // projection through the SDK for its Files group. It renders no Coding
    // pane and grants no workspace authority; classify the dependency at the
    // chat handoff seam so the inventory remains explicit.
    'src-ui/src/components/chat/MentionAutocomplete.tsx': 'chat-handoff',
    // The transcript renders the Session's checkpoint patch read-only
    // with the same viewer used by Coding and pull request review.
    'src-ui/src/components/chat/TurnChanges.tsx': 'presentation',
    'src-ui/src/components/chat/TurnWorkPatch.tsx': 'presentation',
    'src-ui/src/components/chat-dock/BranchesLeftDialog.tsx': 'presentation',
    'src-ui/src/components/chat-dock/useChatDockViewModel.ts': 'navigation',
    'src-ui/src/components/coding-layout/ChatCodingInspectorPanel.css':
      'presentation',
    'src-ui/src/components/coding-layout/ChatCodingInspectorPanel.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/ChatInspectorChecks.tsx': 'git-review',
    'src-ui/src/components/coding-layout/ChatInspectorCustomization.tsx':
      'presentation',
    'src-ui/src/components/coding-layout/ChatInspectorDetails.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/ChatInspectorLineage.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/ChatInspectorOpenIn.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/ChatInspectorSetup.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/ChatInspectorTurnPatch.tsx':
      'git-review',
    'src-ui/src/components/coding-layout/ChatInspectorUsage.tsx':
      'privileged-renderer',
    // #6791: the blocks chat Details mounts (what runs, the overview, its
    // folded figures) are ChatInspectorDetails' own sections, so they are
    // classified as it is.
    'src-ui/src/components/coding-layout/ChatDetailsInspectorBlocks.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/CodingInspectorPanel.css':
      'presentation',
    'src-ui/src/components/coding-layout/CodingInspectorPanel.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/CodingLayout.css': 'presentation',
    // The terminal's own flex chain, imported by `TerminalPanel` so every
    // place that mounts one (the Coding pane, an engine's install or sign-in
    // terminal) sizes its grid. Presentation only.
    'src-ui/src/components/coding-layout/TerminalPanel.css': 'presentation',
    // The Coding layout's navigation stack (#928 coding stack): the Chat page
    // and the chromeless pane host's drill-ins under one breadcrumb and icon
    // rail. Part of the built-in host, like `ProjectLayoutRenderer.tsx`: it
    // places Chat and the host's panes, and grants and executes nothing.
    'src-ui/src/components/coding-layout/CodingWorkbench.tsx': 'aggregate-host',
    'src-ui/src/components/coding-layout/CodingWorkbench.css': 'presentation',
    // The page the URL names (`?pane=` of the Coding host, or none): the
    // stack's own derivation, reading only the navigation store.
    'src-ui/src/components/coding-layout/codingStackPage.ts': 'aggregate-host',
    // #3040/#3051: the wide fold and the panels beside and below Chat — the
    // fold query, the panels' bounds and the per-session memory hook. Part
    // of the built-in host like the stack page: it places, grants and
    // executes nothing.
    'src-ui/src/components/coding-layout/codingPanels.ts': 'aggregate-host',
    // The v3 envelope deletes the retired Coding-only key; no panel reader
    // or compatibility branch remains in the store.
    'src-ui/src/lib/device-settings-store.ts': 'persistence',
    'src-ui/src/components/coding-layout/BranchToolbar.css': 'presentation',
    'src-ui/src/components/coding-layout/BranchToolbar.tsx': 'git-review',
    // What a commit will record, its choices for the visit, and its answer.
    'src-ui/src/components/coding-layout/CommitChooser.css': 'presentation',
    'src-ui/src/components/coding-layout/CommitChooser.tsx': 'git-review',
    'src-ui/src/components/coding-layout/CommitResultNotice.tsx':
      'presentation',
    'src-ui/src/components/coding-layout/commit-choices.ts': 'git-review',
    // The Diff pane's body: the git rows, then ONE view at full width (the
    // working tree's changes or the pull requests). `aggregate-host`, like
    // the workbench: it composes the pane's surfaces and owns none of them.
    'src-ui/src/components/coding-layout/CodingDiffPaneBody.css':
      'presentation',
    'src-ui/src/components/coding-layout/CodingDiffPaneBody.tsx':
      'aggregate-host',
    // The terminal beside a chat: picks the chat's folder and renders the pane
    // below for it.
    'src-ui/src/components/coding-layout/DockedTerminalPane.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/CodingTerminalPane.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/CodingTerminalPanel.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/FileTreePanel.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/fileTreeFilter.ts':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/NewTerminalModal.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/DiffCommentThread.tsx': 'git-review',
    'src-ui/src/components/coding-layout/DiffPanel.css': 'presentation',
    'src-ui/src/components/coding-layout/turn-comment-gutter.css':
      'presentation',
    'src-ui/src/components/coding-layout/DiffPanel.tsx': 'git-review',
    // The files a diff doesn't draw, each with its reason. It only reads.
    'src-ui/src/components/coding-layout/UndrawnFiles.tsx': 'git-review',
    // Offers to keep a folder's changes with Git, and says what that did.
    'src-ui/src/components/coding-layout/TrackChangesCard.css': 'presentation',
    'src-ui/src/components/coding-layout/TrackChangesCard.tsx': 'git-review',
    'src-ui/src/components/coding-layout/TrackedFolder.tsx': 'git-review',
    // Two texts of one file with the changed lines marked, and the proposed
    // change that shows them: both only read what they are given.
    'src-ui/src/components/coding-layout/FileComparison.tsx': 'git-review',
    'src-ui/src/components/review/ProposedChangeDetail.tsx': 'git-review',
    'src-ui/src/components/coding-layout/diff-files.ts': 'git-review',
    'src-ui/src/components/coding-layout/kept-text.ts': 'git-review',
    // The Diff toolbar's four glyphs, kept out of the entry's shared Glyph
    // module: drawn pixels, nothing decided.
    'src-ui/src/components/coding-layout/diffGlyphs.tsx': 'presentation',
    'src-ui/src/components/coding-layout/FileContentViewer.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/FileTreeContextMenu.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/FileTreePanel.css': 'presentation',
    'src-ui/src/components/coding-layout/PullRequestsPanel.css': 'presentation',
    'src-ui/src/components/coding-layout/PullRequestsPanel.tsx': 'git-review',
    'src-ui/src/components/coding-layout/PullRequestGuide.css': 'presentation',
    'src-ui/src/components/coding-layout/PullRequestGuide.tsx': 'git-review',
    'src-ui/src/components/coding-layout/PullRequestReviewPanel.css':
      'presentation',
    'src-ui/src/components/coding-layout/PullRequestReviewPanel.tsx':
      'git-review',
    'src-ui/src/components/coding-layout/PullRequestChecks.tsx': 'git-review',
    'src-ui/src/components/coding-layout/PullRequestDependencyStacks.css':
      'presentation',
    'src-ui/src/components/coding-layout/PullRequestDependencyStacks.tsx':
      'git-review',
    'src-ui/src/components/coding-layout/pull-request-dependency-stacks.ts':
      'git-review',
    'src-ui/src/components/coding-layout/TerminalPanel.tsx':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/activeRepo.ts': 'git-review',
    'src-ui/src/components/coding-layout/activeTerminal.ts':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/chatContextDraft.ts': 'chat-handoff',
    'src-ui/src/components/coding-layout/planSession.ts': 'task-plan',
    'src-ui/src/components/coding-layout/terminalLinkPath.ts':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/terminalSelectionHandoff.ts':
      'chat-handoff',
    'src-ui/src/components/coding-layout/terminalSessionStore.ts':
      'privileged-renderer',
    'src-ui/src/components/coding-layout/types.ts': 'private-contract',
    'src-ui/src/components/coding-layout/utils.ts': 'presentation',
    'src-ui/src/components/modals/NewChatModal.tsx': 'chat-handoff',
    // Selects a decorative icon by Layout type; it mounts no Coding pane.
    'src-ui/src/components/project-sidebar/ProjectSidebarViewRows.tsx':
      'presentation',
    // Orders the coding descriptors in the view picker. Placement still uses the catalog.
    'src-ui/src/workspace-panes/ProjectWorkspacePaneCatalog.tsx':
      'presentation',
    'src-ui/src/index.css': 'presentation',
    // The Project picker prefers a layout route. Without a layout it can
    // reveal only the Files descriptor in the current Project's region.
    // The region host still checks admission and owns rendering.
    'src-ui/src/views/ProjectPage.tsx': 'navigation',
    // Home's Continue/work rows open a chat where it lives: the view model
    // reads the project's layout list and, when one is a Coding layout and
    // the device does not fold every region into one, navigates to it after
    // focusing the chat so the Coding host centres it. It renders no Coding
    // pane and grants no workspace authority: a route choice only.
    'src-ui/src/views/home/useHomeViewModel.ts': 'navigation',
    // Pane relationships (docs/design/pane-relationships.md): a related
    // preview's Up to a Files opener reads that Project's layout list and,
    // when one is a Coding layout, returns there through canonical
    // `setLayout`; while the dock is bound to that Project it reveals the
    // dock's `coding:file-browser` surface instead. A route or reveal choice
    // only: it mounts no Coding pane and grants nothing.
    'src-ui/src/workspace-panes/RelatedPaneStrip.tsx': 'navigation',
    // #2047: the surface → pane inventory joins the coding dock surfaces
    // (`coding:terminal`, `coding:diff`, `coding:file-browser`) to the
    // coding pane contracts' fixed per-project instances and canonical
    // predicates (`workspace-coding-panels.ts`), the same contract role
    // `builtinWorkspacePaneCanonical.ts` plays for the built-in host. Since
    // #90 D9 it also holds the renderer `sourceFile` paths the architecture
    // ratchet reads, moved out of `region-model.ts` (the entry chunk), which
    // no longer names a Coding renderer and so is no longer declared here.
    'src-ui/src/regions/region-surface-panes.ts': 'pane-contract',
    // #2047: a docked coding pane's renderer, behind the region host's lazy
    // boundary — it hands the region's project-bound instance to
    // `getBuiltinWorkspacePaneRenderer`, the registry declared below.
    'src-ui/src/workspace-panes/RegionBuiltinPane.tsx': 'private-import',
    // The line over a terminal that stayed in another Project than the open
    // chat's. Its one button asks for a shell in the chat's own Project
    // (`requestProjectShell`), as the composer's Open terminal does.
    'src-ui/src/workspace-panes/TerminalStays.tsx': 'private-import',
    'src-ui/src/views/TaskWorkspaceView.tsx': 'private-import',
    'src-ui/src/workspace-panes/FilePreviewPane.tsx': 'privileged-renderer',
    'src-ui/src/workspace-panes/builtinWorkspacePaneCanonical.ts':
      'pane-contract',
    'src-ui/src/workspace-panes/builtinWorkspacePaneRegistry.tsx':
      'private-import',
    // Gives the admitted Terminal pane a bounded frame on its own route.
    'src-ui/src/workspace-panes/WorkspacePaneRouteView.tsx': 'direct-route',
    'src-ui/src/workspace-panes/workspacePaneDirectRoute.ts': 'direct-route',
    // #765 F4: the tile-glyph map for the workspace-pane cards. The semantic
    // scan sees it because it names the Coding pane renderer names; it is
    // display-only — a renderer-name → SVG-glyph lookup that authorises
    // nothing and reaches no privileged surface.
    'src-ui/src/workspace-panes/workspacePaneGlyphs.tsx': 'presentation',
    // A terminal a plugin opened through related panes
    // (docs/design/terminal.md, "Plugins"): the pane attaches to the one
    // session its record names with the existing terminal renderer as a
    // leaf, read-only without the viewer's `terminal:operate`, and the host
    // adapter lists sessions or starts the server-resolved `shell` profile on
    // the shared session store. Like engine sign-in, the server chooses the
    // program and the working directory; neither file names one.
    'src-ui/src/workspace-panes/TerminalSessionPane.tsx': 'terminal-process',
    'src-ui/src/workspace-panes/relatedTerminalSessions.ts': 'terminal-process',
    // A one-shot request, from an explicit Open terminal, that the Project's
    // Terminal pane open (or adopt) a shell; it starts nothing itself.
    'src-ui/src/components/coding-layout/terminalShellRequest.ts':
      'terminal-process',
  }),
);
const semantic =
  /workspace-coding|coding-layout|codingLayout|isCoding|CodingLayout|CodingPane|\/api\/coding|codingOps|createCodingRoutes|builtin:coding|type[^\n]{0,20}coding/i;

function walk(root, dir, includeTests = false) {
  const paths = [];
  for (const entry of readdirSync(resolve(root, dir), {
    withFileTypes: true,
  })) {
    // Installed dependencies are not repository source or owned test proof.
    // Skip before stat: pnpm links may be dangling or lead back into packages.
    if (entry.name === 'node_modules') continue;
    const relative = `${dir}/${entry.name}`;
    const isDir = entry.isSymbolicLink()
      ? statSync(resolve(root, relative)).isDirectory()
      : entry.isDirectory();
    if (isDir) paths.push(...walk(root, relative, includeTests));
    else if (
      /\.(?:ts|tsx|css)$/.test(entry.name) &&
      (includeTests || !relative.includes('/__tests__/'))
    )
      paths.push(relative);
  }
  return paths;
}

const TEST_PROOF_ROOTS = ['src-ui/src/', 'src-server/', 'packages/'];
const TEST_PROOF_EXTENSION = /\.(?:test|spec)\.tsx?$/;

function readOwnedTestProof(root, proofPath, source, cache) {
  if (cache.has(proofPath)) return cache.get(proofPath);
  const segments = typeof proofPath === 'string' ? proofPath.split('/') : [];
  const validPath =
    typeof proofPath === 'string' &&
    TEST_PROOF_ROOTS.some((prefix) => proofPath.startsWith(prefix)) &&
    TEST_PROOF_EXTENSION.test(proofPath) &&
    !segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment === 'node_modules',
    );
  let text;
  if (validPath) {
    try {
      // The path as stored on disk: a case-insensitive filesystem or a Windows
      // separator must not accept a spelling the repository does not have.
      const stored = relative(
        realpathSync.native(root),
        realpathSync.native(resolve(root, proofPath)),
      )
        .split(sep)
        .join('/');
      if (stored === proofPath && statSync(resolve(root, proofPath)).isFile())
        text = source(proofPath);
    } catch {
      text = undefined;
    }
  }
  cache.set(proofPath, text);
  return text;
}

export function auditCodingCompositionInventory(
  root = process.cwd(),
  overrides = {},
) {
  const inventoryPath = 'scripts/coding-composition-capability-inventory.json';
  const inventory =
    overrides.inventory ??
    JSON.parse(readFileSync(resolve(root, inventoryPath), 'utf8'));
  const source = (file) =>
    overrides.sources?.[file] ?? readFileSync(resolve(root, file), 'utf8');
  const findings = [];
  const production = [
    ...walk(root, 'src-ui/src'),
    ...walk(root, 'src-server'),
    ...walk(root, 'packages/contracts/src'),
    ...walk(root, 'packages/sdk/src'),
    ...walk(root, 'packages/cli/src'),
    ...walk(root, 'packages/shared/src'),
    ...walk(root, 'src-shared'),
    ...Object.keys(overrides.sources ?? {}),
  ];
  const discovered = new Set(
    production.filter((file) =>
      file.startsWith('packages/sdk/src/')
        ? /Coding|coding/.test(source(file))
        : semantic.test(file) || semantic.test(source(file)),
    ),
  );
  for (const file of discovered)
    if (!expectedDependencies.has(file))
      findings.push(`undeclared Coding dependency: ${file}`);
  for (const [file, category] of expectedDependencies) {
    const anchored = file.startsWith('packages/sdk/src/')
      ? /Coding|coding/.test(source(file))
      : semantic.test(file) || semantic.test(source(file));
    if (!anchored)
      findings.push(
        `declared Coding dependency lost semantic anchor: ${file} (${category})`,
      );
  }
  if (
    inventory.mcpApps?.role !== 'sandboxed-renderer-leaf' ||
    inventory.mcpApps?.workspaceAuthority !== false ||
    inventory.mcpApps?.displayMode?.status !== 'IMPLEMENTED' ||
    inventory.mcpApps?.displayMode?.deliveryIssue !== 2952 ||
    inventory.mcpApps?.displayMode?.contract !==
      '@kontourai/station-contracts/mcp-app-display-mode' ||
    inventory.mcpApps?.displayMode?.hostPolicy !==
      'intersect app-declared and host-available modes; report actual mode' ||
    inventory.mcpApps?.displayMode?.receipt !== 'MCPAppDisplayModeDecision' ||
    inventory.mcpApps?.displayMode?.pip !== 'UNSUPPORTED' ||
    inventory.mcpApps?.displayMode?.fullscreenIsPopout !== false ||
    !Array.isArray(inventory.mcpApps?.displayMode?.testProofs)
  )
    findings.push('MCP Apps/display-mode boundary drifted');
  const rows = inventory.capabilities ?? [];
  const rowIds = new Set(rows.map((row) => row.id));
  const requiredCoverage = new Set(
    overrides.requiredCategories ?? REQUIRED_CODING_COMPOSITION_CATEGORIES,
  );
  for (const required of requiredCoverage)
    if (!rowIds.has(required))
      findings.push(`required capability category missing: ${required}`);
  if (rowIds.size !== rows.length)
    findings.push('capability ids must be unique');
  const tests = new Map();
  const validateTestProofs = (owner, proofs) => {
    if (!Array.isArray(proofs) || proofs.length === 0) {
      findings.push(`${owner} lacks testProofs`);
      return;
    }
    for (const proof of proofs) {
      const text = readOwnedTestProof(root, proof.path, source, tests);
      if (!text)
        findings.push(`${owner} names missing test path ${proof.path}`);
      else if (!text.includes(proof.anchor))
        findings.push(
          `${owner} test anchor missing: ${proof.path}: ${proof.anchor}`,
        );
    }
  };
  validateTestProofs(
    'MCP Apps display-mode mediation',
    inventory.mcpApps?.displayMode?.testProofs,
  );
  for (const row of rows) {
    for (const field of [
      'id',
      'contract',
      'adapter',
      'permission',
      'authorityOwner',
      'cancellation',
      'receipt',
    ])
      if (typeof row[field] !== 'string' || !row[field].trim())
        findings.push(
          `Coding capability '${row.id ?? 'unknown'}' lacks ${field}`,
        );
    if (!Array.isArray(row.journeys) || row.journeys.length === 0)
      findings.push(`Coding capability '${row.id}' lacks journeys`);
    validateTestProofs(`Coding capability '${row.id}'`, row.testProofs);
  }
  const fixture = inventory.nonDeveloperCompositionFixture;
  if (
    !fixture ||
    fixture.forbiddenVocabulary.some((term) =>
      JSON.stringify({
        descriptors: fixture.descriptors,
        instances: fixture.instances,
      })
        .toLowerCase()
        .includes(term),
    )
  )
    findings.push(
      'non-developer generic-host fixture contains Coding vocabulary',
    );
  const packageJson = JSON.parse(source('package.json'));
  if (
    !String(packageJson.scripts?.['gate:naming']).includes(
      'coding-composition:gate',
    )
  )
    findings.push('coding-composition:gate is not enforced by gate:naming');
  return findings;
}

if (invokedDirectly(import.meta.url)) {
  const findings = auditCodingCompositionInventory();
  if (findings.length) {
    for (const finding of findings) console.error(finding);
    process.exit(1);
  }
  console.log(
    `Coding workspace composition inventory: ${expectedDependencies.size} dependencies classified; source tripwire clean.`,
  );
}
