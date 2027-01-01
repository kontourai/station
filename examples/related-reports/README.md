# Related Reports

A Station plugin whose **Reports** pane opens each report **beside** the list
as a related pane, through the SDK's related-pane capability
(`useRelatedPanes`; see [Pane relationships](../../docs/design/pane-relationships.md)
and the [SDK reference](../../docs/reference/sdk.md#related-panes)). It is the
dogfood for that capability: the same bundle runs as a trusted direct pane and
inside Station's sandboxed plugin frame.

## What it demonstrates

- `open` names one of the plugin's own descriptors, a mode it declares and the
  plugin's own report key. Station decides where the pane goes: beside the
  list (`destination`), with the Tools (the `tool` role of **Report log**), or
  as a child screen on a phone.
- Opening another report replaces the one preview; opening the same report
  focuses it; **Keep open** on the report turns it into an ordinary tab.
- `reveal` and `close` take the handle `open` returned and act only on what
  this pane opened. `close` asks the report's own unsaved-changes guard.
- The **Report** pane reads the report it was opened for with `target()`.
- Every outcome is a value. On a Station without the capability, or when an
  open is refused, the list shows the report itself and says why.
- The list always calls through the capability the latest render returned:
  the host replaces it when, for example, the Station changes, and the one
  it replaced answers `context-mismatch`.
- In the frame, the bundle draws plain DOM once the frame document has
  loaded, with the same landmarks as its components, and talks to the host
  through the client the frame runtime injects.

## Install and try

Start in the Station checkout with its dependencies installed. Use a
[local Station target](../../docs/guides/build-your-first-plugin.md#install-it-into-station)
that the CLI discovers automatically. An explicit API address or saved
Station requires a Git URL for installation.

1. From the repository root, run these commands. Check the target before
   installing, then review the requested permissions.

   ```sh
   cd examples/related-reports
   ../../station plugin build
   ../../station target
   ../../station plugin install .
   ```

2. Open a Project, choose **Files** → **Add a pane**, then select **Reports**.
3. Choose **Open Weekly report**. It opens beside Reports with the opener's
   way back above it.

## Verify

The browser journeys are `tests/related-panes.spec.ts` (the direct tier) and
`tests/related-panes-frame.spec.ts` (Station's sandboxed plugin frame); the
host's admission, placement and refusals are unit-tested in
`src-ui/src/workspace-panes/__tests__/relatedPanesHost.test.tsx`.

## Open a Task brief

Turn on **Plugin apps** in Settings → Advanced → Feature previews. Open a
Task, choose **Details**, then **Task brief**. The direct React pane reads
the Task ID from `useRelatedPanes().target()` and requests that Task with
`useTaskQuery`. Check the title, priority and status against another Task.
The isolated frame has only the target reference and displays its ID.
Closing the pane leaves files and references in Direct inspection.

See [Task destinations](../../docs/guides/workspace-pane-authoring.md#task-destinations)
for the mode declaration, source checks and fallback.
