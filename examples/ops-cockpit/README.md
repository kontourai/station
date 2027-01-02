# Ops Cockpit

Ops Cockpit is an opt-in Station reference layout. It shows the selected
Station's work lanes and Orbit in the layout's Work lanes drill-in.
The wide host places that pane beside Chat. On a phone the host pushes it onto
the layout stack and Back returns to Chat. The rail's two data hooks are
read-only. Station owns the transcript and approval controls.

## Build and try it

Use a Station CLI and host built with the SDK hooks in this example. The
plugin's only runtime imports are the public Station SDK and React. Its
manifest uses legacy layout authoring so Station can install `layout.json`.

```sh
cd examples/ops-cockpit
station plugin build
station plugin install .
```

From the Station source checkout, `npm run build` uses its local CLI bootstrap.
Review the package and grant `layout.primaryChat`
if you want Chat centered in this layout. In **Settings → Advanced → Feature
previews**, enable **Ops Cockpit** on the selected Station. Enable **Orbit** for the strip and **Open and Settled inbox** to see personal
settlement. On the Project’s **Overview**, find **Views**, choose **Add view**,
then **Add** beside **Ops Cockpit**. Open **Work lanes** if the layout
hasn’t already restored it. Turning Ops Cockpit off hides both inventories when the
pane next observes the setting. Manage the layout and Chat grant through the
ordinary Project and plugin controls.

Each pill carries only metadata the Station supplied. Diff counts are
observations and show their own timestamp. Held work and Orbit agent reads
are marked **Last known**. Orbit agent pills show whether a home chat has started. Switch
Stations with the shell's Station picker to read the next Station's own
inventory.

## Shell gaps

- The layout's own drill-in is the available placement for the reference rail.
  A persistent left-rail contribution needs a region contract. [Shell plugins and distributions](https://github.com/kontourai/station/issues/2993)
- A legacy layout can declare only its own tab panes as drill-ins. Browser
  preview, Device, Details and Board need a public placement contract that
  binds to the current session or Task and retains the built-in pane's
  availability checks. The kernel continues to own required Chat and approval
  handoff. [Layout stacks](https://github.com/kontourai/station/issues/2995), [Chat handoff](https://github.com/kontourai/station/issues/3011)
- Agent Plugins 1.0 `workspacePanes` uses a separate manifest path from legacy
  `layout.json`. Moving this package to the external reference repository
  depends on the layout migration and distribution path. [Plugin repository](https://github.com/kontourai/station/issues/3006)
- Hosted web and desktop use different draft and installed bundle paths.
  Desktop author trials use an installed bundle. [Desktop draft preview](https://github.com/kontourai/station/issues/4165)
