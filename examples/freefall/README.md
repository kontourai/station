# Freefall guidance in Station

For ordinary screenshots try [Visual assistance](../../docs/guides/visual-assistance.md).
Use this optional local MCP server when an Agent needs Freefall to guide you
on a Mac desktop. Station does not install Freefall or grant desktop access.

## Set up the local server

Use a trusted personal Station on the same Mac as Freefall. Review
[Freefall's installation and privacy instructions](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872).
Use Python 3.12 in a dedicated environment. The adapter and Freefall command
must share that environment.

```sh
python3.12 -m venv "$HOME/.venvs/station-freefall"
"$HOME/.venvs/station-freefall/bin/python" -m pip install \
  "git+https://github.com/walidboulanouar/freefall.git@e92774592e0f7502c630040acdf3fe2df6da1872"
"$HOME/.venvs/station-freefall/bin/python" examples/freefall/test_bridge.py
```

The test runs the real Freefall MCP program with a simulated app on a
temporary Unix socket. It checks the advertised tools, Guide mode, status
and stop. It does not drive your desktop.

1. Start the Freefall app and connect it to `freefall serve` with your chosen
   provider configured there. Review capture consent in Freefall. Without a
   connected app, Freefall may still capture your desktop in dry-run mode.
2. In **Customize → Tools → Add tool server → Your own**, choose a local
   command. Use the absolute path to the environment's `bin/python` and one
   argument, the absolute path to [bridge.py](bridge.py). Do not use shell
   quotes or `$HOME` in the fields.
3. Choose **Add and run a check**. Confirm the three tools below before you
   turn it on and give it to a trusted Agent. Keep approvals enabled.

| Tool | Effect |
| --- | --- |
| `desktop_guide` | Sends a question to Freefall in Guide mode. Freefall can send screen and app context to its own model and incur charges. |
| `desktop_guide_status` | Reads status and notes by task ID, including other tasks in that Freefall session. |
| `desktop_stop` | Stops the current task and pending commands across the whole Freefall session. |

The bridge uses the default Freefall port (8765). It exposes no raw screenshot,
input, mode selection or provider override tool. A timeout or a stopped Station
turn can leave a task running in Freefall. Stop it in Freefall or use
`desktop_stop`, check the app, then disable the tool server to remove access.
Use a separate session for private work.

## Direct integration

For the full upstream tool set, use the absolute path to the environment's
`bin/freefall` as the command and `mcp` as its single argument instead. This
can expose screenshots and desktop actions to the Agent. Review each tool
and Freefall's consent settings before granting access. Switching off
Station's Visual assistance preview does not disable either external server.
