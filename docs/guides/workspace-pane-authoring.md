# Author Workspace Pane Contributions

Use the opt-in `@kontourai/station-sdk/workspace-pane` surface to declare a
portable Workspace Pane. A declaration is data only: it does not load a module,
resolve an MCP resource, request an approval, or claim current availability.

Run the repository fixture before submitting a contribution:

```sh
npm run workspace-pane:conformance
```

The command proves a representative declaration through the public SDK parser,
catalog, placement, and renderer selector. It covers the following authored
data:

- descriptor, renderer, and placed-occurrence identity;
- required host capabilities;
- supported placement regions and declared actions;
- a declared renderer alternative;
- contributor provenance, contributor version, and lifecycle stage.

## Declare the descriptor

Keep the contributor, renderer, and occurrence identities separate. The
descriptor owns the portable identity and lifecycle. The instance owns the
particular placement and its contribution snapshot.

```ts
import {
  type WorkspacePaneDescriptor,
  WORKSPACE_PANE_CONTRACT_VERSION,
} from '@kontourai/station-sdk/workspace-pane';

const contribution = {
  id: 'plugin:review-kit:issues',
  version: '1.4.0',
  sourceIdentity: {
    id: 'review-kit',
    kind: 'local' as const,
    source: 'fixtures/review-kit',
  },
  provenance: { origin: 'plugin' as const, pluginId: 'review-kit' },
};

export const reviewIssuesPane: WorkspacePaneDescriptor = {
  version: WORKSPACE_PANE_CONTRACT_VERSION,
  id: 'review-kit-issues',
  name: 'Review issues',
  rendererId: 'review-kit-issues-mcp',
  renderer: { kind: 'mcp-tool-ui', ref: 'review-kit/issues' },
  requiredRendererCapabilities: ['sandboxed-mcp-app'],
  alternativeRenderer: {
    rendererId: 'review-kit-issues-data',
    renderer: {
      kind: 'standard-data',
      view: {
        id: 'review-kit-issues-read-only',
        projection: 'Review issues',
        schemaRef: 'review-kit://issues/v1',
        readOnly: true,
        contribution,
        incarnation: 1,
      },
    },
    requiredCapabilities: [],
    reason: 'Use the declared read-only projection when the MCP App cannot render.',
  },
  placement: { supportedRegions: ['standalone', 'secondary'] },
  actions: [
    {
      type: 'prompt',
      label: 'Summarize issues',
      data: 'Summarize the current review issues.',
    },
  ],
  provenance: {
    origin: 'plugin',
    pluginId: 'review-kit',
    mcpServerId: 'review-kit',
  },
  lifecycle: { stage: 'stable', since: '2026-08-09' },
};
```

`standard-data` is the portable read-only alternative. It renders only its
declared projection and exact contribution snapshot; it never mounts plugin
code, an iframe, or a tool bridge. It is selected only when its contribution
matches the placed occurrence exactly. A required Home override is the exception:
when its plugin renderer fails, the [required-slot default](plugins.md#required-home-and-inboxchat-slots)
renders instead of the standard-data alternative.

The current [standard-data view](../../src-ui/src/workspace-panes/WorkspacePaneStandardDataView.tsx)
shows a read-only placeholder with the projection and descriptor metadata behind
a Details disclosure.
It does not fetch `schemaRef` or resolve business rows from the projection name.
The conformance command exercises data parsing and renderer selection; it does
not mount a plugin or prove MCP resource execution, approval or sandbox behavior.

## Place the occurrence

Use opaque `instanceId` and `stateKey` values. Bind the exact contribution
snapshot at placement time so later rendering cannot be retargeted by a name or
descriptor-string match. For a Project layout tab, use the occurrence ID and
state key returned by the Project pane catalog. The catalog can issue compact
values when the composed identities exceed the host limit. Manifest
`drillIns` continue to name the pane descriptor.

```ts
import {
  type WorkspacePaneInstance,
  WORKSPACE_PANE_CONTRACT_VERSION,
} from '@kontourai/station-sdk/workspace-pane';

export const reviewIssuesPlacement: WorkspacePaneInstance = {
  version: WORKSPACE_PANE_CONTRACT_VERSION,
  descriptorId: reviewIssuesPane.id,
  instanceId: 'review-kit-issues:project-demo',
  stateKey: 'review-kit-issues:project-demo',
  boundContext: {
    sourceId: 'review-kit:issues',
    contribution,
  },
};
```

## Task destinations

Turn on **Plugin apps** in **Settings → Advanced → Feature previews**.
[Build and install Related Reports](../../examples/related-reports/README.md#install-and-try)
on a local Station. Open a Task and choose **Details → Task brief**.
The pane shows its title, priority and status. Open a different Task and
choose the pane again to check the binding. Press Enter or Space on the
same button to close it. Direct inspection stays available underneath.

To supply your own view, add a `plugin-component` to the Station extension's
`workspacePanes` array. This is the
[example declaration](../../examples/related-reports/plugin.json).

```json
{
  "version": "1.0",
  "id": "pane:plugin%3Arelated-reports:brief",
  "name": "Task brief",
  "rendererId": "renderer:plugin%3Arelated-reports:plugin-component:brief",
  "renderer": { "kind": "plugin-component", "name": "brief" },
  "placement": { "supportedRegions": ["primary"] },
  "modes": [{ "id": "brief", "contextRequirement": { "project": true, "task": true } }],
  "provenance": { "origin": "plugin", "pluginId": "related-reports" },
  "lifecycle": { "stage": "preview" }
}
```

Change the plugin ID, descriptor and renderer identities, label and component
export together. The installer checks that provenance names your package.
Export the component in `components` under the renderer name. A primary or
standalone pane needs a mode requiring a Task. It may also require its
Project. This placement cannot supply other contexts, Providers or Agents.

**Discovery.** Station matches the Project catalog occurrence against a
ready, visible installation, its granted permissions, the loaded bundle and
its source and version. The button identifies the installed app separately
from its display name. Only a signed registry receipt identifies a signing
key. A local or unsigned installation shows **Unverified publisher**.
Review the code and source before installation. Direct React plugins run
as trusted code in the shell. Installation can load a bundle even with the
preview off.

**Execution.** Choosing an app mounts its renderer through the
[plugin SDK boundary](../../src-ui/src/workspace-panes/PluginWorkspacePaneSDKBoundary.tsx).
The [React example](../../examples/related-reports/src/index.tsx) calls
`const related = useRelatedPanes()` during render and reads
`await related.target()` in an effect. Check the mode and use `target.key` as the Task ID with
`useTaskQuery`. Handle a missing target, a deleted Task and a refused read.
The target gives no additional permissions. The isolated frame reads the
reference through its host client and displays only the ID.

Station opens no pane automatically on reload. Turning off the preview,
disabling or removing the app, or losing a required grant closes its pane
when Station receives the change. A failed renderer has its own Retry.
Files and references stay in Station throughout.

**Prelaunch migration.** The old `station.task-experience.deliver`,
`station.task-experience.learn` and `station.task-experience.operate`
strings no longer add tabs. No name is reserved. A capability declaration,
external Task link or URL alone cannot register a destination. Replace the
declaration with a pane and a working renderer. Existing Task records and
links need no migration.

## Open related panes

A `plugin-component` pane can open its plugin's own other panes beside it — a
report list opening each report — through the SDK's related-pane capability
(`useRelatedPanes`; see [Related panes](../reference/sdk.md#related-panes)).
The plugin names its own descriptor, a declared mode and an opaque key; Station
decides where the pane goes, fences it to the Station, keeps one reusable
preview per opener and refuses anything outside the plugin's own descriptors.
The capability belongs to the pane occurrence and Station it was given on and
is replaced when either changes, so call through the value the latest render
returned.

A descriptor may declare how it is presented when opened that way:

```ts
export const reportLogPane: WorkspacePaneDescriptor = {
  // ...the fields above
  relationRole: 'tool', // 'destination' (the default) or 'tool'
};
```

`destination` opens beside its opener on a desktop and as a child screen on a
phone; `tool` opens with the Tools, below the main area. The role is a
presentation hint, not a placement order, a region admission or a grant. A
role a host does not know is dropped when it reads the descriptor, which then
behaves as a destination. The [Related Reports example](../../examples/related-reports/README.md)
declares both.

The same capability opens a terminal. A plugin names the closed built-in
terminal target, a binding and either an existing session or a new shell,
and Station shows it with the Tools as the person viewing, read-only without
their `terminal:operate`. See
[Opening a terminal](../reference/sdk.md#opening-a-terminal) and the
[Related Terminal example](../../examples/related-terminal/README.md).

## Renderer and policy boundaries

Renderer kind determines the host boundary:

- `plugin-component` is trusted plugin React and must be bound to the exact
  placed contribution.
- `mcp-tool-ui` goes only through the MCP UI host. Resource resolution, CSP,
  iframe sandboxing, and per-tool approval remain owned there.
- `standard-data` is inert, read-only presentation.

Do not infer provenance from a renderer name or branch Station core by a
contributor identifier. Declare provenance and version in the contribution
snapshot, and declare every useful renderer alternative up front. Disabling or
uninstalling a contribution changes truthful availability; it does not delete
the descriptor, placement, or canonical product data.

First-party Pane renderers follow the same isolation boundary. A first-party
Pane can receive Home only through the explicit role/grant machinery; it must
not select itself during install and must preserve built-in Home as the
recovery floor. A personal board reads only its persisted references through a
bounded owner seam, rather than becoming a discovery or cross-product query
authority. See [Work Board security](work-board-security.md).
