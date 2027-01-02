# Local model gateway and LSP code intelligence

Both are personal-Station features. The local API gateway is the
**Local API gateway** setting (`localV1Gateway`), off by default; turn it on
in **Settings → Advanced → Host options**. Only the operator in person can
change it, and a home whose saved `local-v1-gateway` preview choice was on
starts with it on. LSP code intelligence is available wherever the operator
configures a language server; it graduated from a Feature Preview on
2026-12-21.

## Local API gateway

Use the Station API listener's loopback address as your client's base URL,
including `/v1`. Use a pairing credential for the Station owner's own device
with `inference:invoke`. A Project role alone cannot open the gateway.
Use the **Inference** grant preset and store the
credential as you would any Station bearer. Send it in `Authorization: Bearer`
or, for `POST /v1/messages`, in `x-api-key`. The API requires a direct
loopback socket and loopback Host. Station's ordinary HTTP admission verifies
the credential and scope before it reads a request body.

| Endpoint | Behavior |
| --- | --- |
| `GET /v1/models` | Lists the configured default model routes on enabled LLM connections and the application default when it resolves to a configured connection. Use the returned ID verbatim. Discovery does not call the providers. |
| `POST /v1/chat/completions` | Accepts text messages, temperature and an output-token limit. Supports a buffered response or OpenAI SSE with `stream: true`. |
| `POST /v1/messages` | Accepts text messages, optional system text, temperature and `max_tokens`. Supports a buffered response or Anthropic SSE with `stream: true`. |

The gateway supports one assistant answer with text input and output. Clients
sending images, tools or unsupported request options receive an invalid-request
error. A request body is limited to 1 MiB, and generation is limited to four
concurrent requests, 32,768 requested output tokens, 2 MiB of generated text,
and a two-minute deadline. A client disconnect signals cancellation to the
provider. These requests may spend credits on configured provider connections.

Station uses the chosen connection's stored provider credentials. Monitoring
records the route ID, completion reason and reported input and output token
counts. Unknown counts stay unknown. Request and response text, bearer
credentials, and upstream error details stay out of the gateway's observations.
Turning the setting off refuses new gateway requests with `404` and
`code: "setting_disabled"`. Already admitted requests can finish.

## LSP code intelligence

Set `STATION_LSP_SERVERS` in the Station server process environment to a JSON
array, then restart Station. Each entry defines a canonical session workspace
root, lowercase filename extensions, the LSP language ID, and an absolute
server executable with its argument array. For example, an operator who has
installed a trusted Python language server can use this entry.

```json
[
  {
    "workspaceRoot": "/srv/station-workspaces/project",
    "extensions": [".py"],
    "languageId": "python",
    "command": "/opt/language-servers/bin/pylsp",
    "args": []
  }
]
```

Only configure trusted binaries and trusted checkout roots. A language server
runs with the Station OS account and may interpret workspace configuration or
load plugins. The tools fence their file operations and returned locations to
the session workspace. Process-level access follows the host's OS permissions.

Native Project turns with a server-bound session workspace on a Station
with `STATION_LSP_SERVERS` set can call
`lsp_definition`, `lsp_references`, `lsp_hover` and `lsp_diagnostics`. Pass a
workspace-relative file path and, for symbol queries, a zero-based line and
UTF-16 character offset. Diagnostics require a server advertising pull
diagnostics. Station matches `workspaceRoot` to the session root after resolving
both paths. A worktree session needs an entry for that worktree's root. A missing
configuration, unavailable executable, or unsupported operation produces a tool
error with a reason.

Station starts up to four stdio servers on demand, one query at a time per
server. Each protocol request has an eight-second deadline and a 1 MiB frame
limit. Station asks idle servers to shut down after one minute and tears down
the owned process tree if needed. Existing servers retire on idle or Station
shutdown. Servers use host CPU and memory.

## Evidence still to collect

Neither feature has yet been checked for SDK interoperability, live provider
usage and cancellation, or process lifecycle and confinement against
supported language servers on each personal-host platform. Both left their
Feature Previews on 2026-12-21 by owner decision, not on that evidence.
