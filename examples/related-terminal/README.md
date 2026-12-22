# Related Terminal

A Station plugin whose **Terminal launcher** pane opens a shell for its
Project in the bottom panel, through the SDK's related-pane capability
(`useRelatedPanes`) and the closed built-in terminal target
(`{ kind: 'terminal', binding, terminalId?, new? }`; see
[the terminal design](../../docs/design/terminal.md#plugins) and the
[SDK reference](../../docs/reference/sdk.md#related-panes)). It imports only
the public SDK.

## What it demonstrates

- The launcher requests a new shell with `binding: 'project'`. The server
  chooses the program and working directory. The SDK also accepts
  `thread:<id>` for a session in this Project, but this example always
  uses the Project binding.
- Station renders the terminal itself, on its own socket, as the person
  viewing. A new shell needs their `terminal:operate`; without it the open is
  `not-authorized`. Opening an existing `terminalId` needs
  `terminal:observe` and is read-only without `terminal:operate`.
- A binding outside the plugin's Project, or a session that does not run
  there, is a `context-mismatch`.
- `reveal` and `close` take the handle `open` returned. Closing the pane
  leaves the shell running.

## Install and try

Start in the Station checkout with its dependencies installed. Use a
[local Station target](../../docs/guides/build-your-first-plugin.md#install-it-into-station)
that the CLI discovers automatically. An explicit API address or saved
Station requires a Git URL for installation.

1. From the repository root, run these commands. Check the target before
   installing, then review the requested permissions.

   ```sh
   cd examples/related-terminal
   ../../station plugin build
   ../../station target
   ../../station plugin install .
   ```

2. Open a Project, choose **Files** → **Add a pane**, then select **Terminal launcher**.
3. Choose **Open a terminal**. On desktop the shell opens in Tools. Use
   **Show terminal** to reveal it. **Close terminal pane** leaves it running.
   Exit the shell when you finish.

## Verify

The host's admission and refusals are unit-tested in
`src-ui/src/workspace-panes/__tests__/relatedPanesHost.test.tsx`, the pane in
`src-ui/src/workspace-panes/__tests__/TerminalSessionPane.test.tsx`, and the
import boundary in
`packages/sdk/src/__tests__/terminal-view/import-boundary.test.ts`.
