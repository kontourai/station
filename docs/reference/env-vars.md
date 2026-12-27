# Environment Variables

Operator environment settings, grouped by category. This is not an inventory of
every internal launcher variable, test seam, or dependency's environment options.
Feature-specific settings are linked below. Set server variables before starting
the process; a shell change does not reconfigure an already running service.

> **Model providers are mostly not env vars.** Ollama and OpenAI-compatible endpoints are configured in **Customize › Providers**, not through environment variables — see the [Connections Guide](../guides/connections.md). The AWS variables below apply **only when you run AWS Bedrock**; a local Ollama setup needs none of them.

## Server

Station reserves its internal API and UI bootstrap tokens, the retired
caller token, tenant authority and the four telemetry keys listed below.
The [child environment filter](../../packages/shared/src/child-workload.ts)
removes those names regardless of case from engine launches that use the
server environment helper, terminal commands, interactive shells and local
stdio tool servers. Use a separate name for the engine or tool's own key.
Other inherited variables can still reach those processes.

`STATION_SPEECH_MODEL_DIR` optionally selects a host-installed Parakeet int8
model directory with `encoder.int8.onnx`, `decoder.int8.onnx`, `joiner.int8.onnx`
and `tokens.txt`. Otherwise local speech uses the consented pinned model in the
selected Station home. See [local speech](../guides/local-speech.md).

`STATION_CONFIG_WATCH_POLL=1` starts the five-second `app.json` safety poll
before watcher readiness. The poll runs after readiness regardless of watch
registration health and also starts immediately on watcher errors. It checks
ctime as well as mtime to recover silent notifications and preserved-mtime
rewrites. See [configuration and logging](config.md#logging).

The trusted `STATION_WORKLOAD_*` settings configure managed Linux service
resource limits. See [Linux service workload budgets](../guides/development.md#linux-service-workload-budgets)
for defaults, platform support and refusal behavior, including
`STATION_WORKLOAD_PRESSURE_PERCENT`, the share of a scope's memory limit at
which Station reports it near the limit. The two memory budgets
override the matching saved Station setting.
`STATION_WORKLOAD_IDLE_RECYCLE_MIB` also applies to [best-effort macOS recycling](config.md#idle-engine-memory-recycling).

| Variable | Default | Description | Source |
|----------|---------|-------------|--------|
| `PORT` | _(the channel's `serverPort` — `39140` development, `18141` stable, `38141` nightly)_ | Server listen port. When unset, `resolveRuntimePort` resolves the running channel's contract from `config/channel-ports.json` rather than any fixed number; `PORT=0` or `STATION_PORT_MODE=auto` self-allocates a contiguous block for the HTTP, terminal (`+1`), voice (`+2`), and consent (`+3`) listeners. Not to be confused with `DEFAULT_SERVER_PORT` (`3141`) in `packages/shared/src/ports.ts`, which is the historic source-checkout constant `STATION_PORT` falls back to below | `src-server/index.ts`, `src-server/runtime/bootstrap/runtime-port.ts` |
| `STATION_HOST` | `0.0.0.0` for the server entry point; `127.0.0.1` under a [managed policy](../guides/managed-policy.md#network-exposure) without `remote` clients | Listen address. The CLI passes its resolved host to the child server. Binding an address does not bypass request authentication or browser-origin checks. Under a managed policy without `remote` clients, `localhost` binds `127.0.0.1` and any other non-loopback value refuses startup with `STATION_MANAGED_POLICY_INVALID`; `station start` refuses such a value too rather than replacing it. | `src-server/index.ts`, `packages/cli/src/commands/lifecycle.ts` |
| `STATION_CUA_DRIVER_PATH` | _(unset — first `cua-driver` on `PATH`)_ | Absolute path of the user-installed Cua Driver for [Computer access](../guides/computer-access.md). Read from the server environment only, never from the web UI. Station refuses a file other users can change and, on Windows, a UNC path, and runs it only after Computer access is turned on. | `src-server/services/computer/computer-host.ts` |
| `STATION_PORT_MODE` | _(unset)_ | `auto` selects a free contiguous listener block even when `PORT` is set. Other values leave `PORT`/channel resolution in control. | `src-server/runtime/bootstrap/runtime-port.ts` |
| `STATION_SHELL_SAFE_MODE` | _(unset)_ | `1` starts the shell in [Safe mode](../guides/plugins.md#safe-mode). `station start` resolves this setting from `--safe-mode` when spawning the server. | `src-server/routes/plugins/plugins.ts`, `packages/cli/src/commands/lifecycle.ts` |
| `STATION_CHANNEL` | `stable` for an otherwise unconfigured runtime | Runtime channel: `stable`, `nightly`, or `dev` (`development` is an alias). Source launchers establish development context; retired `beta`/`preview` and arbitrary values are rejected. Channel selects default paths and ports, not release promotion or update eligibility by itself. | `packages/shared/src/runtime-path-resolver.ts`, `config/channel-ports.json` |
| `STATION_NATIVE_DEVICE_PROOF_PILOT` | _(unset or `0` — disabled)_ | `1` enables the source native Device-proof pilot only with session-reference verify/login capabilities and a matching native application connector; unsupported opt-in or other values fail startup. Mounts operator-only binding management and the narrowly scoped native account/Project-read admission. Host signing IPC and ordinary native UI are not enabled by this flag. | `src-server/runtime/bootstrap/native-device-proof-runtime.ts`, `src-server/runtime/bootstrap/station-runtime.ts` |
| `STATION_NATIVE_ENROLLMENT_PILOT` | _(unset or `0` — disabled)_ | `1` separately mounts the source native enrollment ceremony, operator surface registry and pending-enrollment approval. Requires the Device-proof pilot, configured native relay and supported pending account provider; other values or unsupported opt-in fail startup. Recovery completes before admission. See [native enrollment](../design/native-relay-enrollment.md); this flag is not a native application or physical-device qualification receipt. | `src-server/runtime/bootstrap/station-runtime.ts`, `src-server/runtime/routes/runtime-routes.ts` |
| `STATION_DISABLE_EVENT_STORE_CACHES` | _(unset)_ | `1` disables EventStore derived-read and prepared-statement caches for diagnostic runs. It does not disable durable storage or all other process state. Verification receipts distinguish this mode. | `src-server/services/orchestration/event-store.ts`, `scripts/lib/test-reliability.mjs` |
| `STATION_UNCACHED_PERFORMANCE_ONLY` | _(unset)_ | `1` selects the cache-reuse performance case alone in the session-inventory diagnostic file. Verification receipts distinguish this selection. | `src-server/services/orchestration/__tests__/session-inventory-transcript-agreement.test.ts`, `scripts/lib/test-reliability.mjs` |
| `STATION_ROOT` | `~/.station` when neither root nor home is set | App-owned root for client profiles (`config/profiles.json`), cache, installs, and runtime containers. Without an explicit root, a home under `instances/<channel>` or `instances/dev/<id>` derives its containing root; another explicit home becomes its own root. Before mutation, controlled root entries must be real directories. A whole-root alias and ordinary OS ancestor aliases are canonicalized and allowed. | `packages/shared/src/runtime-path-resolver.ts` |
| `STATION_HOME` | `<root>/instances/<channel>`; development adds `<instance-id>` | Selected runtime home. An explicit `STATION_ROOT` keeps shared profiles there; without one, the home also determines the root as described above. Hosted mode requires a private, service-owned POSIX home, `data/` at `0700`, and an existing `data/orchestration.sqlite` at `0600`. Controlled storage entries cannot be symlinks; ordinary OS ancestor aliases are outside that check. | `packages/shared/src/runtime-path-resolver.ts`, `src-server/runtime/bootstrap/hosted-persistence-boundary.ts` |
| `STATION_MANAGED_POLICY_TEST_FILE` | _(unset)_ | Test and isolated-instance only: an absolute path to a [managed policy](../guides/managed-policy.md) file, loaded at startup when no system policy is installed. With a system policy installed, or a relative or missing path, the server refuses to start with `STATION_MANAGED_POLICY_INVALID`. `station policy show` reads it too. See the [decision record](../decisions/managed-policy.md#test-only-injection). | `packages/shared/src/managed-policy.ts` |
| `STATION_MANAGED_POLICY_TEST_TAILSCALE_CLI` | _(unset)_ | Test only: an absolute path to an executable the startup Tailscale Serve check runs instead of Tailscale's ([network exposure](../guides/managed-policy.md#network-exposure)). Honored only when the policy came from `STATION_MANAGED_POLICY_TEST_FILE`; production runs only a trusted system Tailscale CLI, never one from `PATH`. | `src-server/security/managed-network-exposure.ts` |
| `STATION_DURABLE_APPROVAL_TIMEOUT_MS` | `600000` | New Crash-durable Station Agent tool-approval waits, in milliseconds. Integer from `1000` to `86400000`. Existing pending requests retain their recorded absolute deadline across restart or setting changes; ordinary non-durable waits keep their prior timeout. | `src-server/runtime/agents/durable-agent-tools.ts` |
| `STATION_API_BASE` | _(unset)_ | Before `station start`, supplies the CLI UI server's `window.__API_BASE__` override. Web fallback is the page's own origin, unless a build-time override or selected saved Station supplies another endpoint; native clients also have host-supplied connection selection. Used separately by CLI clients and `station-control`. See [remote access](cli.md#accessing-station-remotely-198) and [saved Stations](../guides/connections.md#saved-station-addresses). | `packages/cli/src/commands/lifecycle.ts`, `src-ui/src/contexts/ApiBaseContext.tsx`, `src-server/tools/station-control-shared.ts` |
| `STATION_PORT` | `PORT`, then `3141`, only in the final control-client fallback | `station-control` resolves `STATION_API_BASE`, then a registered runtime base, then `http://127.0.0.1:<STATION_PORT or PORT or 3141>`. The runtime normally injects its actual bound base and port into its built-in child. This variable does not choose the server's listen port. | `src-server/tools/station-control-shared.ts`, `src-server/runtime/bootstrap/station-control-runtime-env.ts` |
| `STATION_CONSENT_PORT` | `PORT + 3` | The distinct-origin consent listener's port (station#3677) — the fifth first-class instance port after server, terminal (`+1`), voice (`+2`), and UI. The CLI passes the resolved value (channel contract or `--consent-port`); the runtime derives `PORT + 3` when unset. If the listener cannot bind, approvals fail closed while Station stays usable | `packages/cli/src/commands/lifecycle.ts`, `src-server/runtime/bootstrap/station-runtime.ts` |
| `STATION_DIRECT_LAUNCH` | _(unset)_ | `1` makes `station start` (and `station service run`, which starts through it) run the core server directly instead of under the [process supervisor](../design/process-supervisor.md), as every start did before the supervisor was adopted. Such an instance cannot `station restart` in place. Read by the CLI for that one start; the server it starts does not inherit it. An installed service sees it only if its unit's environment sets it; `service install` does not write it. | `packages/cli/src/commands/supervisor-launch.ts` |
| `STATION_SUPERVISOR_IPC` | _(unset)_ | Set to `1`, with `STATION_SUPERVISOR_GENERATION`, by the [process supervisor](../design/process-supervisor.md) on each core server generation it forks over an IPC channel. The server then parks until promoted and binds its listeners through that channel. `1` without an IPC channel refuses to start. Not an operator setting; terminal and engine child processes do not inherit either variable. | `src-server/runtime/bootstrap/supervisor-link.ts`, `src-server/utils/child-process-environment.ts`, `packages/supervisor/src/supervisor.ts` |
| `STATION_PUBLISH_ACTIVE_LOCAL` | _(unset)_ | Set to `1` by the desktop app on the Station it launches. That server writes `<home>/runtime/active-local.json` (its loopback API address and pid) once its listeners are bound and removes it when it shuts down gracefully, so `station environment offer` and other CLI commands on the same computer find it. It replaces any record already there: the desktop starts that server only after it holds the home, so an existing record is left over from a Station that was force-stopped, and its pid may now belong to another process. `station start` writes the record for its own child instead and removes this variable from the child's environment. Not an operator setting; terminal and engine child processes do not inherit it. | `src-server/runtime/bootstrap/active-local-publication.ts`, `packages/shared/src/active-local-station.ts`, `src-desktop/src/lib.rs` |
| `STATION_FEATURES` | _(unset)_ | No longer read by the server ([#3909](https://github.com/kontourai/station/issues/3909)); the [`runtime` setting](config.md) selects the runtime. Starting Station with a value naming `strands-runtime` is refused; other values are ignored. | `packages/cli/src/commands/retired-features-option.ts` |
| `STATION_EXPERIMENTAL_S3_SOURCES` | Off | Only literal `1` enables experimental read-only Project S3 sources and their Knowledge tools. Keep disabled until real AWS acceptance is obtained; local SDK fixtures are not AWS verification. Requires explicit host AWS profile/account/region/bucket/prefix selection. [Guide](../guides/knowledge.md#experimental-read-only-s3-prefixes). | `src-server/services/projects/project-s3-sources.ts` |
| `STATION_PROJECT_RESOURCE_SHADOW` | _(unset — shadow on)_ | `off` (case-insensitive) stops the session-cwd shadow comparison: the resolver's reads and its `git remote` spawn no longer run one tick after a session start. Each skipped comparison is still recorded as `disabled` in `<home>/project-resource-shadow.json`, so a switched-off home stays distinguishable from one where the observer never ran. Session starts are unaffected either way. See [the shadow decisions](../design/portable-project-identity.md#101-the-session-cwd-shadow). | `src-server/services/projects/project-resource-shadow.ts` |
| `STATION_DEPLOYMENT_CAPABILITIES` | _(unset — every capability `unknown`)_ | JSON object declaring what this deployment can provide, reported as `deployment` by `GET /api/system/capabilities`. Known keys are `web-push` and `scheduler`; each value is `supported`, `unsupported` or `unknown`. Unknown keys and values read as `unknown`, and an empty or malformed declaration makes every capability `unknown`. The server cannot authenticate this declaration, so absence never counts as support. | `src-server/capabilities/deployment-capabilities.ts` |
| `STATION_IDLE_SESSION_PARK_AFTER_MS` | `1800000` (30 minutes) | How long an at-rest session's engine may sit unused before Station parks it: the engine process stops, the session stays dormant, and its next turn restarts the engine in place from its resume cursor. Idleness counts from the engine's latest event, so a backgrounded subagent's progress keeps it running. Sessions holding an open request, running child work, a task the engine has not reported an end for, or lacking a resumable engine are never parked. A Session finished by design is parked 15 seconds after its turn settles instead: its newest turn was a delegation, an Automation run or a Task dispatch, no person has sent into it, and it runs on Claude with only Station's own MCP servers and hooks, no scheduled wakeup and no housekeeping task running ([details](../architecture/module-map.md#conversationsessionlineage)). With the default timing, the sweep also keeps the four most recently active eligible personal Claude chats warm and can park the rest after two idle minutes. Any valid override disables that limit. `0` disables the sweep and finished-session parking. An invalid value keeps the default. | `src-server/runtime/bootstrap/runtime-initialize.ts`, `src-server/services/orchestration/orchestration-service.ts`, `src-server/services/orchestration/finished-session-parking.ts` |
| `ALLOWED_ORIGINS` | _(no additional origins)_ | Comma-separated exact browser origins. Runtime admission adds its own loopback origins at the bound port, packaged native-shell origins, a specific bound host, and the HTTPS origin a local Tailscale Serve mapping publishes for only this Station (MagicDNS name, Funnel off); the CLI also adds its UI listener origins and `--allowed-origin` values. This does not admit every localhost port or grant a credential. The permissive CORS helper used when HTTP security is absent is not the running Station security policy. | `src-server/security/station-browser-origins.ts`, `src-server/runtime/bootstrap/runtime-http.ts`, `src-server/services/tailscale/public-ingress-origin.ts`, `packages/cli/src/commands/lifecycle.ts` |
| `STATION_REMOTE_REQUEST_TIMEOUT_MS` | `30000` (30 seconds) | Bound on each request this Station makes to another Station when it forwards delegated work to a saved SSH or peer Environment. It covers the headers and the body; a slower Station is reported as a timeout, and for a write the report says the change may still have been applied. An integer from `1` to `600000`; any other value fails startup rather than being clamped. It does not bound this Station's own API, and it does not include connecting an SSH tunnel. | `src-server/services/remote-stations/remote-station-forwarder.ts` |
| `STATION_TRUSTED_CONSENT_ORIGIN` | _(none)_ | Legacy exact HTTPS approval origin (scheme, DNS name, optional port; no path, userinfo, wildcard or IP address). A malformed value refuses startup. With Dynamic HTTPS routes off, an unset value retains `http://<request host>:<consent port>` review URLs and leaves operator passkey enrollment, sign-in and step-up unavailable. With that default-off preview on, live saved `trustedConsentOrigin` takes precedence: an explicit HTTPS origin overrides this variable, an empty string requests automatic owned Tailscale Serve discovery, and an absent setting retains this variable as fallback. The selected approval origin remains distinct from the app origin; current review transactions and WebAuthn ceremonies cannot move to another origin. See [operator passkeys](../guides/operator-passkeys.md) and [HTTPS deployment](../guides/deployment.md#reaching-the-consent-origin-over-https). | `src-server/services/consent/consent-origin.ts`, `src-server/services/connections/route-publications.ts`, `src-server/services/identity/operator-passkey-enrollment.ts`, `src-server/runtime/bootstrap/station-runtime.ts` |
| `STATION_OAUTH_CLIENT_METADATA_URL` | _(none)_ | Deployment-wide Client ID Metadata Document URL for remote MCP sign-in: an HTTPS URL with a path, no credentials or fragment. Used only by integrations with no client ID and no metadata URL of their own, and only when the authorization server advertises `client_id_metadata_document_supported`. Station does not host the document. A malformed value refuses to start Station. See [Use your own OAuth client](../guides/connections.md#use-your-own-oauth-client). | `src-server/services/plugins/tool-server-oauth.ts`, `src-server/runtime/bootstrap/station-runtime.ts` |
| `STATION_TRUSTED_TAILSCALE_SERVE_ORIGIN` | _(none)_ | Exact HTTPS origin whose loopback-only Tailscale Serve identity headers may be converted by Station's UI proxy into internally attested pairing-request provenance. Disabled by default; does not grant access or support Funnel. | `packages/cli/src/commands/lifecycle.ts` |
| `STATION_PROJECT_ROOM_MIRROR` | _(unset — use room setup if enrolled)_ | Selects automatic failover instead of background copying. Configure before enrollment. Absolute path to the private enrollment JSON for [one personal Project](../guides/home-transfer-controller.md#mirror-a-project-room). Requires Station Fleet and explicit pairing. Both participants can opt into the same third Station as a witness. Enrollment fences the source persistently. Removing the variable does not restore independent writes. | `src-server/runtime/routes/project-room-continuity.ts` |
| `STATION_HOME_AUTHORITY_DATABASE` | _(unset — decision preparation disabled)_ | Opts a single personal controller into durable home-owner binding and transfer preparation. Absolute SQLite file in an existing owner-only directory outside the Station home, including symlink aliases. On Windows use [private storage on a fixed local drive](../guides/home-transfer-controller.md#windows-private-storage). Existing files must be private regular single-link files. The controller configures WAL and FULL synchronization. A separately approved activation opens one verified Task copy for edits. Hosted tenancy, concurrent controller processes and automatic Task failover are unsupported. Back up the controller separately from portable homes. | `src-server/runtime/bootstrap/personal-home-authority-database.ts` |
| `STATION_HOSTED_TENANT_REGISTRY_FILE` | _(unset — personal mode)_ | Absolute path to a readable, regular, non-symlink JSON file enabling hosted exact-host ingress and persistence boundaries. Shape: `{"schemaVersion":1,"tenants":[{"id":"opaque-safe-id","authority":"tenant.example.com"}]}`. DNS names compare case-insensitively; an explicit port is significant. URLs, paths, wildcards, duplicate authorities, and invalid tenant IDs fail startup. Hosted persistence is POSIX-only. | `src-server/runtime/bootstrap/runtime-tenant-context.ts`, `src-server/runtime/bootstrap/hosted-persistence-boundary.ts` |
| `AWS_REGION` | `us-east-1` when no usable value applies | Bedrock fallback after agent region, model-connection region, and `app.json` region. Empty or malformed environment values are ignored. | `src-server/providers/llm/bedrock-region.ts` |

## Telemetry

| Variable | Default | Description | Source |
|----------|---------|-------------|--------|
| `DO_NOT_TRACK` | _(none)_ | Any value except empty or `0` forces every product publisher Off, overriding saved consent. OTLP diagnostics retain their separate configuration. | `src-server/domain/telemetry-configuration.ts` |
| `STATION_TELEMETRY_TIER` | `lite` | `off`, `lite`, or `full` policy default for absent Kontour/operator choices; plugin publishers remain Off until explicitly chosen; `full` is capped at Lite and never grants consent. Reports reason `environment`. Lite sends independently per publisher after notice. The legacy Full acknowledgement covers operator only; author Full requires its separate destination-bound receipt. | `src-server/domain/telemetry-configuration.ts` |
| `STATION_AUTHOR_TELEMETRY_ENDPOINT` | empty | Public build-time input from the owner-gated repository Actions variable in official release producers. An empty value leaves the author sender inactive. A `/v1/lite/` destination accepts anonymous counts and fixed-choice feedback. Source execution ignores the runtime value. See [official build activation](../guides/release-rings.md#author-telemetry-in-official-builds). | `esbuild.config.mjs`, `src-server/domain/telemetry-configuration.ts` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | _(none)_ | OTLP HTTP collector base URL; Station appends `/v1/traces` and `/v1/metrics`. Used when no saved collector address exists; without either address, this SDK/export path stays inactive. Local monitoring and direct product usage telemetry are separate. | `src-server/domain/telemetry-configuration.ts`, `src-server/telemetry.ts` |
| `OTEL_SERVICE_NAME` | `station` | Service name reported in traces and metrics | `src-server/telemetry.ts` |
| `OTEL_RESOURCE_ATTRIBUTES` | _(none)_ | Extra `key=value` fields, comma-separated, added to the description of this Station in every trace and metric payload. See [resource attributes](../guides/monitoring.md#resource-attributes-and-a-breaking-rename-station2484). | `src-server/telemetry.ts` |
| `STATION_OTEL_API_KEY` | _(none)_ | Optional `x-api-key` for the environment collector. A saved collector address or key reference suppresses this environment key. Never used for product observations. | `src-server/domain/telemetry-configuration.ts`, `src-server/telemetry.ts` |
| `STATION_PRODUCT_TELEMETRY_ENABLED` | _(none)_ | Legacy fallback after saved per-publisher choices and `STATION_TELEMETRY_TIER`. False/off/0/disabled means Off; true/on/1/enabled supplies Lite even with an existing Full receipt (trimmed, case-insensitive). DNT wins. | `src-server/domain/telemetry-configuration.ts`, `src-server/services/usage-telemetry-service.ts` |
| `STATION_PRODUCT_TELEMETRY_ENDPOINT` | _(none)_ | Operator product POST address when no saved address exists. Station appends no path. Each resolved tier governs its own sender; absent addresses produce only local unconfigured ledger records. | `src-server/domain/telemetry-configuration.ts`, `src-server/services/usage-telemetry-service.ts` |
| `STATION_PRODUCT_TELEMETRY_KEY` | _(none)_ | Optional `x-api-key` for Full at the environment product destination. Lite and feedback never attach it. A saved address or key reference suppresses this environment key. Never resolved from an OTLP key. | `src-server/domain/telemetry-configuration.ts`, `src-server/services/usage-telemetry-service.ts` |
| `STATION_TELEMETRY_API_KEY` | _(none)_ | Legacy same-destination alias for `STATION_OTEL_API_KEY`. | `src-server/domain/telemetry-configuration.ts` |
| `STATION_TELEMETRY_ENABLED` | _(none)_ | Legacy same-destination alias for `STATION_PRODUCT_TELEMETRY_ENABLED`. | `src-server/domain/telemetry-configuration.ts`, `packages/contracts/src/settings-registry.ts` |
| `STATION_TELEMETRY_ENDPOINT` | _(none)_ | Legacy same-destination alias for `STATION_PRODUCT_TELEMETRY_ENDPOINT`. Existing full-POST addresses retain their meaning. | `src-server/domain/telemetry-configuration.ts` |
| `STATION_USAGE_TELEMETRY_KEY` | _(none)_ | Legacy same-destination alias for `STATION_PRODUCT_TELEMETRY_KEY`. | `src-server/domain/telemetry-configuration.ts` |

A valid nonempty canonical value wins over its legacy alias. Blank values are
absent. Invalid boolean values are ignored before trying the alias and default;
effective values and Settings provenance use the same resolver. Bootstrap
notices name invalid, legacy or conflicting variables without their values.
Aliases remain supported until a separate release decision removes them.
Product and OTLP keys never cross destinations; product consent remains
independent of OTLP configuration or connection checks.
Saved addresses and SecretBinding references are described in
[Usage telemetry](usage-telemetry.md#delivery-status-and-connection-checks).

## Kontour Console bridge

Station can copy each conversation's events to Kontour Console as Console event
records. Both destinations are off by default; with neither variable set the
bridge does nothing. Delivery failures never affect a session: they are counted
on `station.console.emissions` and logged once per outage.

| Variable | Default | Description | Source |
|----------|---------|-------------|--------|
| `STATION_CONSOLE_HUB_URL` | _(unset — hub delivery off)_ | Base URL of a Console hub, for example `http://127.0.0.1:3737`. Station sends records with `POST <url>/records`; a trailing slash is removed. | `src-server/services/evidence/console-bridge-service.ts` |
| `STATION_CONSOLE_FILE_SINK` | _(unset — file export off)_ | `1`, `true`, `yes` or `on` (any case) writes records as JSONL under `.kontourai/console/events/station-bridge/` in each session's project workspace, plus an export manifest under `.kontourai/console/resources/station/`. Other values leave it off. | `src-server/services/evidence/console-bridge-service.ts` |
| `STATION_CONSOLE_SCOPE` | `station-local` | Project scope ID stamped on every record and used in the file-export path. Set it to keep several Stations' records apart in one hub. | `src-server/services/evidence/console-bridge-service.ts`, `src-server/services/evidence/console-bridge.ts` |

## Frontend

| Variable | Default | Description | Source |
|----------|---------|-------------|--------|
| `VITE_API_BASE` | _(unset)_ | Vite environment value read by both development and built frontend code. `window.__API_BASE__` takes precedence; otherwise this precedes the web same-origin fallback. For a built frontend, change it at build time. It does not create a production dev proxy or override every saved/native connection choice. | `.env.example`, `src-ui/src/main.tsx`, `src-ui/src/contexts/ApiBaseContext.tsx` |

## Feature-specific settings

- [Desktop startup and Linux graphics](../guides/desktop-build.md#startup-cost-and-linux-graphics): `WEBKIT_DISABLE_DMABUF_RENDERER` overrides the NVIDIA/Wayland fallback; `NODE_DISABLE_COMPILE_CACHE=1` opts out of Node's compile cache, which the built-in station-control and station-knowledge children use under `<STATION_HOME>/cache/node-compile`.

- [Server logs and attachment retention](config.md#logging): `STATION_LOG_LEVEL`, `STATION_SERVER_LOG_RETENTION_DAYS`, `STATION_SERVER_LOG_MAX_BYTES`, `STATION_LOG_REPEAT_LIMIT`, `STATION_LOG_REPEAT_WINDOW_SECONDS`, `STATION_LOG_FILE_MAX_BYTES`, `STATION_LOG_FILE_GENERATIONS`, `STATION_ATTACHMENT_RETENTION_DAYS`, and `STATION_ATTACHMENT_MAX_BYTES`.
- [Monitoring history](../guides/monitoring.md#environment-variables): `STATION_EVENT_LOG_RETENTION_DAYS` and `STATION_EVENT_LOG_MAX_BYTES`.
- [Notification retention](config.md#notification-retention): `STATION_NOTIFICATION_RETENTION_DAYS`.
- [Native recovery](../user/native-recovery.md#check-the-local-diagnosis): `STATION_DESKTOP_LOG_LEVEL` and the shell's separate logs.
- [Conversations started outside Station](../user/getting-started.md#see-conversations-started-outside-station): `STATION_EXTERNAL_CLAUDE_SOURCE_ROOT`, `STATION_EXTERNAL_CODEX_SOURCE_ROOT`, `STATION_EXTERNAL_GROK_SOURCE_ROOT` and `STATION_EXTERNAL_OPENCODE_SOURCE_ROOT` select the folders Station reads Claude Code, Codex, Grok and OpenCode history from, instead of `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME` and OpenCode's `XDG_DATA_HOME` data folder and their defaults ([details](session-api.md), [OpenCode source](../../src-server/providers/sessions/opencode-session-source.ts)); a Codex root also replaces the other Codex homes Station configures. `STATION_EXTERNAL_ACP_SESSIONS=1` also lists the sessions ACP engines report, without their messages ([source](../../src-server/services/acp/acp-session-listing.ts)).
- [Engines from the public registry](../guides/connections.md#engines-from-the-public-registry): `STATION_PUBLIC_AGENT_REGISTRY` set to `off`, `0`, `false` or `no` (any case) stops Station downloading and listing the public agent registry ([source](../../src-server/services/acp/public-agent-registry.ts)).
- [LSP code intelligence](local-v1-gateway.md#lsp-code-intelligence): `STATION_LSP_SERVERS` is a JSON array of trusted language-server configurations. It defaults to unset. Each entry needs an absolute `workspaceRoot` that resolves to the session workspace, including the worktree root for a worktree session.
- [Integrations from MCP subregistries](../guides/connections.md#integrations-from-mcp-subregistries): `STATION_MCP_CURATED_REGISTRY` set to `off`, `0`, `false` or `no` (any case) withdraws Station's curated MCP servers; `STATION_MCP_SUBREGISTRY_URL` adds one https subregistry whose entries are unqualified; `STATION_MCP_SUBREGISTRY_ALLOW_PRIVATE_ADDRESSES` set to `on`, `1`, `true` or `yes` lets catalog entries use loopback and private network endpoints ([source](../../src-server/providers/registries/mcp-subregistry-provider.ts)).
- [Testing](../guides/testing.md): test prerequisites, fixture paths, transfer baselines, and verification timeouts.
- [Code-health audits](../guides/testing.md#repository-wide-code-health): `STATION_FALLOW_CACHE_DIR` selects the disk-backed directory that holds each fallow audit's private base checkout, instead of `$XDG_CACHE_HOME/station/fallow` or `~/.cache/station/fallow` ([source](../../scripts/lib/fallow-base-cache.mjs)). `STATION_FALLOW_MEMORY_MAX_MIB` sets each fallow child's [memory budget](../guides/code-quality.md#memory-budget) in MiB (default 5120, at least 1024), enforced by a capped systemd user scope where one can start ([source](../../scripts/lib/fallow-memory-bound.mjs)).
- [Deployment authentication](../guides/deployment-authentication.md) and [Web Push](../guides/web-push-notifications.md): deployment-specific identity and notification setup.

Launchers also set process identity, bound ports, and short-lived credentials for
their children. Those values are implementation details, not settings to copy
from another process. For source discovery, search the relevant owner for
`process.env`, `import.meta.env`, and injected `env` parameters.

## AWS IAM Permissions (Bedrock-only)

These apply only if you connect AWS Bedrock as a Model provider. Local Ollama and OpenAI-compatible endpoints need no AWS setup.

Example actions used for Bedrock inference and catalog discovery. This is a
broad resource example, not a least-privilege policy or a promise that a model
is enabled in your account. Restrict resources and regions for your deployment;
inference profiles can require both profile and model permissions. See
[AWS's inference-profile prerequisites](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html).

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream",
        "bedrock:ListFoundationModels",
        "bedrock:ListInferenceProfiles"
      ],
      "Resource": "*"
    }
  ]
}
```

The [Bedrock connection adapter](../../src-server/providers/llm/bedrock-llm-provider.ts)
lists foundation models and inference profiles. The
[embedding adapter](../../src-server/providers/llm/bedrock-embedding-provider.ts)
uses `InvokeModel`; the wildcard example above already includes that action.
If you narrow resources, include the embedding model you select.

Pricing lookup uses `pricing:GetProducts` separately from inference; the example
does not grant it. See the [catalog owner](../../src-server/providers/llm/bedrock-models.ts)
and [AWS Price List access guidance](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/security_iam_id-based-policy-examples.html).
