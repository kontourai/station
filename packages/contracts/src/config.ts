import {
  type AgentId,
  agentId,
  type EngineConnectionId,
  parseEngineConnectionId,
} from './agent-identity.js';
import type { ContributionConfig } from './contribution.js';
import type { DistributionProfileSelection } from './distribution.js';
import {
  type ConfinedNetworkSetting,
  parseConfinedNetworkSetting,
} from './execution-confinement.js';
import type { FleetContributionConfig } from './fleet-contribution.js';
import type { TelemetryTierChoices } from './product-telemetry.js';
import type { ApprovalMode } from './provider.js';
import type { RegistryTrustConfiguration } from './registry-trust.js';
import type { ServerUpdateDownloadPolicy } from './system-status.js';
import type { AgentConnectionSettings } from './tool.js';
import type { UserProfileSettings } from './user-profile.js';
import type {
  ParallelWriterPolicy,
  WorkspaceIsolationMode,
} from './workspace-isolation.js';

/** #4389: where a chat with no Project runs (`AppConfig.noProjectChatFolder`). */
export const NO_PROJECT_CHAT_FOLDERS = ['private', 'home'] as const;
export type NoProjectChatFolder = (typeof NO_PROJECT_CHAT_FOLDERS)[number];

export interface ApprovalGuardianConfig {
  enabled?: boolean;
  mode?: 'review' | 'enforce';
  model?: string;
  instructions?: string;
}

export interface AppConfig {
  /** Operator-owned shared-folder writer policy by Project slug. Absent entries isolate. */
  projectParallelWriterPolicies?: Record<string, ParallelWriterPolicy>;
  reviewGuidesEnabled?: boolean;
  reviewGuideModel?: string;
  reviewGuideInstructions?: string;
  /**
   * #4266: the model that writes a conversation's title after its first
   * exchange. Falls back to `structureModel`; titles stay derived from the
   * first prompt when neither is set.
   */
  titleModel?: string;
  region?: string;
  defaultModel: string;
  invokeModel: string;
  structureModel: string;
  runtime?: 'voltagent' | 'strands';
  defaultMaxTurns?: number;
  defaultMaxOutputTokens?: number;
  systemPrompt?: string;
  templateVariables?: TemplateVariable[];
  defaultChatFontSize?: number;
  /**
   * Workspace mode a new project chat starts in when the project record does
   * not name one (epic #2144 slice 2). Resolution is
   * `project.defaultWorkspaceIsolation -> this -> 'shared'`; the fall-through
   * lives in `resolveWorkspaceIsolationMode`
   * (`@kontourai/station-contracts/workspace-isolation`) so every reader
   * applies the same order.
   */
  defaultWorkspaceIsolation?: WorkspaceIsolationMode;
  /**
   * #4389: the folder a new chat with no Project runs in. `'private'`
   * (absent) gives each such chat its own scratch folder under Station's
   * data; `'home'` runs it in the person's home folder. Read at a new
   * conversation's first start only: a chat that already ran keeps its
   * folder.
   */
  noProjectChatFolder?: NoProjectChatFolder;
  /**
   * Approval posture a new chat starts in when neither the chat itself nor
   * its Agent names one (epic #2144 slice 6; #2436).
   *
   * #2436: the SERVER applies it (`approval-posture.ts`,
   * `resolveStationDefaultApprovalMode`), at a session START only, below the
   * conversation's recorded pick and the Agent's own default
   * (`AgentSpec.execution.approvalMode`); it is also what a Default pick
   * returns to when the Agent names none.
   *
   * It applies to EVERY session start, not only chats from the UI (owner
   * decision, 2026-09-23): `station chat`, delegations, inbound webhooks,
   * Discord and scheduled jobs start at it too when nothing above it is set.
   * Choosing `'never'` here therefore gives those UNATTENDED starters full
   * access, with no sandbox and no approval prompt. It is never re-applied to a running
   * session: re-requesting a default there would let an edit of this setting
   * reconfigure a live chat, and Claude refuses a mid-session escalation to
   * `'never'` on a session not spawned with its bypass flag. Only a chat's
   * own pick changes a live session. It applies only to an engine whose
   * adapter has an approval knob.
   *
   * The composer chip DISPLAYS the same order (`resolveEffectiveApprovalMode`
   * in `src-ui/src/utils/approvalMode.ts`); the client no longer puts it on
   * the wire.
   *
   * `'connection-default'` is a real, canonical value here and means "this
   * Station states no posture" — it is NOT a fourth posture.
   */
  defaultApprovalMode?: ApprovalMode;
  /**
   * A Project's checkout reads as stale at this many commits behind its
   * upstream (`resolveProjectCheckoutStaleThresholds` in
   * `@kontourai/station-contracts/project-checkout-freshness`). Absent: 50.
   */
  checkoutStaleAfterCommits?: number;
  /**
   * ...or once it has lacked an upstream commit, or gone without a fetch,
   * for this many days. Absent: 3.
   */
  checkoutStaleAfterDays?: number;
  logLevel?: 'trace' | 'debug' | 'info' | 'warn' | 'error';
  /**
   * When a Station service run by the fixed launcher downloads an available
   * server update by itself (#3851). Absent means `after-24h`
   * (`DEFAULT_SERVER_UPDATE_DOWNLOAD_POLICY`). Downloading never restarts.
   */
  serverUpdateDownloadPolicy?: ServerUpdateDownloadPolicy;
  /** Default on, but nothing is sent unless an endpoint is configured. */
  /** Per-publisher explicit choices; absent publishers default to Lite. */
  telemetryTier?: TelemetryTierChoices;
  /** Operator receipts keyed by the account binding. Null removes a receipt in a patch. */
  providerAllowanceReceipts?: Record<string, string | null>;
  /** Absent is on: the computer does not idle to sleep while work runs. */
  keepAwakeWhileAgentsWork?: boolean;
  /** Opt-in local DNS-SD publication; absent is disabled. */
  lanDiscoveryEnabled?: boolean;
  /**
   * Opt-in plain-HTTP listener on this computer's private IPv4 address on
   * the network it was turned on for, beside a loopback-only API listener
   * (it replaced the `lan-listener` Feature Preview). Absent is disabled. Turning it on
   * and `POST /config/lan-listener/network` need the local operator.
   */
  lanListenerEnabled?: boolean;
  /** What this Station is called on every device; absent reads as the computer's name. */
  stationName?: string;
  trustedConsentOrigin?: string;
  /** Operator classification of public catalog source keys; absent means none. */
  publicTelemetryRegistries?: string[];
  /** Lower publisher defaults only; never grants Full or replaces user choice. */
  telemetryPublisherPolicy?: TelemetryTierChoices;
  /** @deprecated Compatibility input, migrated when app.json is loaded. */
  telemetryEnabled?: boolean;
  /** Saved full product POST destination; takes precedence over environment fallback. */
  productTelemetryEndpoint?: string;
  /** Instance-owned, exact-destination SecretBinding reference; never inline key material. */
  productTelemetryKeyRef?: string;
  /** Collector base address and an exact instance secret reference, activated at process start. */
  otelTelemetryEndpoint?: string;
  otelTelemetryKeyRef?: string;
  registryUrl?: string;
  registryTrust?: RegistryTrustConfiguration;
  gitRemote?: string;
  defaultLLMProvider?: string;
  /** Ordered Station-managed Model Connections to try after each primary. */
  modelConnectionFallbacks?: Record<string, string[]>;
  defaultEmbeddingProvider?: string;
  defaultEmbeddingModel?: string;
  defaultVectorDbProvider?: string;
  agentConnections?: Record<string, AgentConnectionSettings>;
  terminalShell?: string;
  /** Terminal history retention (#3994); absent means the registry default. */
  terminalHistoryEnabled?: boolean;
  /** Absolute directory for terminal journals; absent is `<home>/terminal-journals`. */
  terminalHistoryDirectory?: string;
  terminalHistoryMaxAgeDays?: number;
  terminalHistoryMaxTerminalMiB?: number;
  terminalHistoryMaxTotalMiB?: number;
  /**
   * Runtime-derived (never persisted): the shell this host would try FIRST
   * when `terminalShell` is unset — `SHELL` where the environment sets one,
   * else the platform's own first fallback. Produced by
   * `defaultTerminalShell` in the server's terminal-shell resolver, which is
   * the same list a spawn walks, so the hint the Settings input shows cannot
   * disagree with what a terminal actually starts. Absent when the resolver
   * offers no candidate at all.
   *
   * "Tries first", not "uses": a spawn falls through when a candidate fails to
   * start, and nothing computes that without launching a process.
   */
  defaultTerminalShell?: string;
  /**
   * HTTP address of the local device helper Station lists simulators and
   * emulators through (`http://127.0.0.1:<high port>`). Resolution follows
   * the registry entry's chain — this stored value, then the
   * `STATION_MOBILE_DEVICE_HUB_URL` environment variable, then unconfigured —
   * so the Settings row and the Device pane's setup copy name the same
   * source. The host validates the value itself and reports a refused
   * address as a typed failure rather than a boot error.
   */
  mobileDeviceHubUrl?: string;
  /**
   * The Android SDK directory Station's device tools use on this machine.
   * Read when each device operation runs, so a saved change applies without
   * restarting Station. Precedence: this value, then `ANDROID_HOME`, then
   * `ANDROID_SDK_ROOT`, then Android Studio's default location.
   */
  androidSdkPath?: string;
  /**
   * The Java runtime folder (a JAVA_HOME) Android's SDK tools run on. Read
   * when each device operation runs, so a saved change applies without a
   * restart. Precedence: this value, then `JAVA_HOME`, then a `java` on
   * PATH, then Android Studio's bundled runtime, then system JDKs.
   */
  javaHomePath?: string;
  disableDefaultSkillRegistries?: boolean;
  approvalGuardian?: ApprovalGuardianConfig;
  /**
   * Lets an agent on a personal Station ask in its active chat to read the
   * server logs: the owner approves one query or the rest of that session.
   * **Default off**, and only the operator in person may change it. Turning
   * it off ends every session's approval and cancels open requests, so
   * turning it back on asks again. A standing `diagnostics-session` grant
   * given through unattended grants is separate and ignores this setting.
   * Replaced the `chat-server-log-approval` Feature Preview.
   */
  chatServerLogApproval?: boolean;
  /**
   * #6019: the private connection for the Station app and CLI on this
   * computer, an encrypted listener on `127.0.0.1` whose certificate chains
   * to an identity key kept in the Station home. **Default off**, and only
   * the operator in person may change it. Turning it on creates the identity
   * key and binds one more local port; turning it off closes the listener
   * and blocks new sign-ins through `station open` once the home has an
   * identity. Personal Stations only. Replaced the `pinned-local-host`
   * Feature Preview; a saved preview choice of on carries over once.
   */
  pinnedLocalHost?: boolean;
  /**
   * Retired Feature Previews that became default-off Station settings on
   * 2026-12-21 (owner decision: retire every preview but `chat-workspace`).
   * A home whose saved preview choice was on starts with its setting on.
   * Only the operator in person may change them, and hosted Stations ignore
   * them. Each replaced the preview named in its comment.
   */
  /** `codex-bound-browser-device-tools`: new Codex Sessions get browser, device and Station Control tools on a bound channel. */
  codexBoundTools?: boolean;
  /** `durable-station-agent`: Station Agent text turns survive a disconnect and resume journaled steps after restart. */
  durableStationAgent?: boolean;
  /** `peer-delegation-recovery`: track portable requests to a paired Station and recover accepted results after restart. */
  peerDelegationRecovery?: boolean;
  /** `fleet-consumer-probes`: send a test request to a peer-contributed model before routing work to it. */
  fleetConsumerProbes?: boolean;
  /** `dynamic-route-publications`: discover this Station's Tailscale app and approval origins live and name the app origin in Nearby. */
  dynamicRoutePublications?: boolean;
  /** `local-v1-gateway`: serve configured models to inference-scoped loopback clients in OpenAI or Anthropic format. */
  localV1Gateway?: boolean;
  /** `member-passkeys`: invited people with Station accounts can create an account, sign in and recover with a passkey. */
  memberPasskeys?: boolean;
  /**
   * Retired Feature Previews that became default-off Station settings on
   * 2026-12-21 (owner decision: retire every preview but `chat-workspace`).
   * A home whose saved preview choice was on starts with its setting on.
   * Each replaced the preview named in its comment.
   */
  /** `plugin-tool-gateway`: Codex, OpenCode, Claude and ACP engines can call an installed Agent's approved plugin tools. Only the operator in person may change it; hosted Stations ignore it. */
  pluginToolGateway?: boolean;
  /** `storage-report`: Station keeps one local database size sample per day for the storage report's growth figures. */
  storageSizeSamples?: boolean;
  /**
   * Gives each new chat a person starts on a personal Station a small set
   * of Station tools on any Agent and engine: find, read, fork and settle
   * chats, and delegate work to another Agent. Each acts with that person's
   * access, and a delegated task can spend model credits. **Default off**,
   * and only the operator in person may change it. Read at each start, so a
   * change applies to new chats. Replaced the `station-default-tools`
   * Feature Preview; a saved on choice carries over once.
   */
  stationDefaultTools?: boolean;
  /**
   * #4769: the network a confined session may reach. Absent or `full`: open,
   * as before. `restricted`: every start that requires confinement reaches
   * only Station's loopback egress broker, which admits the engine's own
   * model endpoint and `allowedHosts`. A start whose mechanism cannot
   * restrict the network is refused. The operator's own `host` sessions are
   * not confined and are unaffected. A managed policy can lock it.
   */
  confinedNetwork?: ConfinedNetworkSetting;
  /**
   * Render resolved MCP tool UIs in a sandboxed iframe (MCP Apps host).
   * **Default on** — set `false` to opt out, which makes a successfully-resolved
   * MCP UI fall back to the inert "unsupported" state. (Was off-by-default while
   * the sandbox soaked; enabled by default once the host was validated
   * end-to-end against real MCP servers with a containment + integration suite.)
   */
  mcpUiHost?: boolean;
  /**
   * Runtime-derived (never persisted): the origin of the dedicated MCP-UI frame
   * server when one is running (`MCP_UI_FRAME_PORT` set). Distinct from
   * Station's own origin, so the host may grant `allow-same-origin` to that
   * frame for spec-complete storage-app support. Absent → opaque-origin render.
   */
  mcpUiFrameOrigin?: string;
  /**
   * Runtime-derived (never persisted): the dedicated isolated plugin-frame
   * origin. It is served by the same asset-free listener as the MCP UI proxy.
   */
  pluginFrameOrigin?: string;
  /**
   * Surface the trust bundle embedded in the latest Veritas evidence record
   * (`.kontourai/veritas/evidence/veritas-*.json` → `trust.bundle`) as a project Trust
   * bundle, so the Surface trust panel lights up wherever Veritas has run
   * without a separate bundle producer. **Default on** — set `false` to opt out
   * (e.g. a project that only wants explicitly-published bundles).
   */
  surfaceTrustFromVeritasEvidence?: boolean;
  /**
   * #3386: whether Activity follows Claude Code and Codex conversations found
   * on this machine whose folder belongs to no project (listed under No
   * project). **Default off**, also when absent; turning it off stops
   * following them, and conversations already read stay in Activity. Conversations inside a project are
   * followed either way, and a hosted Station never follows these.
   * Read every poll by `AttachedSessionFollowService`.
   */
  attachedSessionsOutsideProjects?: boolean;
  /**
   * Whether a personal Station moves older settled runtime conversations and
   * their event content into a local SQLite archive, in the background while
   * the Station is idle. **Default off.** Archived conversations stay
   * readable. Replaced the `conversation-retention` Feature Preview; a home
   * that had it on starts with this on.
   */
  conversationRetention?: boolean;
  /**
   * Whether a connected Windows or macOS desktop app may browse the local
   * network for Station advertisements when its Stations dialog or Connect a
   * Station opens. **Default off.** Results still need explicit pairing.
   * Replaced the `desktop-nearby` Feature Preview; a home that had it on
   * starts with this on.
   */
  desktopNearbyDiscovery?: boolean;
  /**
   * Create the read-only `root:conversations` projection at personal startup
   * when absent. Default off. Disabling does not remove an existing root;
   * hosted mode skips this projection. Other Knowledge routes are independent.
   */
  knowledgeStores?: boolean;
  /**
   * archive#2802: capture workspace checkpoints at turn boundaries — a
   * git snapshot (hidden `STATION_CHECKPOINTS/…` pseudo-ref + reflog) of
   * the session's bound project working directory at `turn.started` and
   * `turn.completed`/`turn.aborted`, indexed per thread in the Station
   * home. **Default off** — absent/undefined/false all mean off, exactly
   * today's behavior (no git calls, no index writes, no `.git` growth).
   * Deliberately OFF by default rather than on: checkpoint objects are
   * pinned against `git gc` by their reflogs (reclaimable after
   * `gc.reflogExpire`, default 90 days, or via `station checkpoints
   * prune`), so turning capture on is a disk-spending decision the owner
   * makes per Station (the archive#980 ship-dormant pattern). Read once at
   * boot wiring time — a flip applies on the next Station start.
   */
  workspaceCheckpoints?: boolean;
  /**
   * #3157: after Claude Code or Codex stops on a usage limit whose reset the
   * provider reported, send the stopped turn again once the limit resets.
   * **Default off** — absent/undefined/false all mean off: a resume spends
   * quota while nobody is watching. Applied when a resume is due, so turning
   * it on or off while a stop waits decides that stop. Off at the reset, the
   * stop is left to the user with its reset time still shown.
   */
  usageLimitAutoResume?: boolean;
  /**
   * Turn on Claude Code's Artifact tool, which publishes a local HTML or
   * Markdown file as a page on claude.ai. **Default off.** Read at each
   * Claude session start, never by a running session: on, the spawn gets
   * `CLAUDE_CODE_ARTIFACT=1`; off, it gets `CLAUDE_CODE_ARTIFACT=0`, so an
   * ambient or connection-env value cannot turn the tool on behind it. The
   * engine offers the tool only to a claude.ai subscription login.
   */
  claudeArtifactsEnabled?: boolean;
  /**
   * Show images an agent saves on this Station and names in its reply: when
   * a reply finishes, Station copies each admitted image into the chat's
   * attachment storage, and engines started while it is on get a
   * per-session temporary folder. **Default on.** Graduated from the
   * `chat-host-images` Feature Preview: while this key is absent, a home's
   * saved preview choice still decides (saved off stays off), and Station
   * writes that choice here once at startup. Read at each engine start and
   * each settled turn. Only the Station operator can change it.
   */
  chatHostImages?: boolean;
  /**
   * After a restart, continue Task and delegated turns the restart cut off,
   * once each, oldest Task first. Never a person's own chats, Automations or
   * Tasks that are done, canceled or blocked. **Default off**: each
   * continuation starts an agent turn with nobody present. Replaced the
   * `continue-unattended-after-restart` Feature Preview; a saved on choice
   * is carried here once at startup. Only the Station operator can change it.
   */
  continueUnattendedAfterRestart?: boolean;
  /**
   * Coordinator chat: a person may make one chat their personal agent, which
   * Station wakes when work they can read needs them, fails or finishes, and
   * which keeps opted-in Task supervision. **Default off**: each wake is a
   * model call made with nobody present. Off keeps each person's chosen chat
   * and notes; nothing is woken. Replaced the `coordinator-session` and
   * `project-supervision` Feature Previews; a saved on choice for Coordinator
   * chat is carried here once at startup. Only the Station operator can
   * change it.
   */
  coordinatorChat?: boolean;
  /**
   * Project schedules: each run starts a new Task in its Project. **Default
   * off**: off holds every Project schedule, so none runs and Run now is
   * refused; the schedules are kept. Replaced the `project-schedules`
   * Feature Preview; a saved on choice is carried here once at startup. Only
   * the Station operator can change it.
   */
  projectSchedules?: boolean;
  /**
   * Observe configured GitHub automation sources (workflow runs, and new
   * issues and pull requests for rules that watch them) without starting
   * agents. **Default off**: polling uses GitHub API requests on its own.
   * Off stops new observation effects and discards in-flight results;
   * history stays. Replaced the `github-automation-observations` and
   * `github-automation-new-items` Feature Previews; a saved on choice for
   * observations is carried here once at startup. Only the Station operator
   * can change it.
   */
  githubAutomationObservations?: boolean;
  /**
   * Let explicitly granted, live GitHub automation rules start Tasks,
   * including rules that run in steps and wait for a person between them.
   * **Default off**: each start spends model tokens with nobody present.
   * Off holds matching rules and stops stepped runs that are waiting.
   * Replaced the `github-automation-actions` and `automation-steps` Feature
   * Previews; a saved on choice for actions is carried here once at
   * startup. Only the Station operator can change it.
   */
  githubAutomationTasks?: boolean;
  /**
   * Run explicitly granted GitHub repairs in Docker and keep each Task and
   * exact proposal for review. **Default off**: a repair spends provider
   * credits with nobody present. Off ends every unused draft publication
   * grant; audit and cleanup stay available. Replaced the
   * `isolated-github-repairs` Feature Preview; a saved on choice is carried
   * here once at startup. Only the Station operator can change it.
   */
  isolatedGitHubRepairs?: boolean;
  /**
   * Private memory: Station collects memories from a person's chats into
   * their private store for them to check, and new chats start with a brief
   * of what they confirmed. **Default off**: a collected memory cannot be
   * deleted yet (Release 06 adds deletion), so nothing is collected until
   * the operator turns this on. Replaced the `private-memory` Feature
   * Preview; a saved on choice is carried here once at startup. Gates
   * collection and the brief together. Only the Station operator in person
   * can change it.
   */
  privateMemory?: boolean;
  /**
   * Pull request agent feedback on a personal Station: Station checks the
   * pull requests a chat or Task keeps with the host's `gh` login every few
   * minutes, shows their status, and, where a person turned it on for a
   * pull request or Project, sends the agent its failing checks, review
   * threads and conflicts, or a review of each new head. A chat whose last
   * linked pull request merges is settled (with Open and Settled inbox).
   * **Default off**; only the Station operator can change it. Replaced the
   * `pull-request-agent-feedback`, `pull-request-head-review` and
   * `settle-when-done` Feature Previews; a saved preview choice of on for
   * agent feedback is carried here once at startup.
   */
  pullRequestAgentFeedback?: boolean;
  /**
   * Task tracker follow-ups on a personal Station: every five minutes,
   * Station reads new comments, reviews and check results on the GitHub
   * items of tracker-backed Tasks with the host's `gh` login, records them
   * in the Task brief, and wakes the Task's lead for a member's comment or
   * review or a failing check. **Default off**; only the Station operator
   * can change it. Replaced the `task-tracker-follow-ups` Feature Preview;
   * a saved preview choice of on is carried here once at startup.
   */
  taskTrackerFollowUps?: boolean;
  /** Offer a suggested follow-up in chat. Off unless explicitly enabled. */
  promptSuggestions?: boolean;
  /** Distribution defaults for starter layouts and registry sources. */
  distributionProfile?: DistributionProfileSelection;
  /**
   * archive#1194: the user's engine choice for the
   * built-in agents (Station's own default agent, `station-voice`) from the
   * first-run onboarding engine picker — see
   * `resolveBuiltinAgentEngineBinding` (`engine-capability-matrix.ts`), the
   * single source of truth for how this field resolves to a binding.
   *
   * - Absent (`undefined`): never chosen — the runtime computes a sensible
   *   default each boot (Station if a model connection is chat-ready, else
   *   the single ready external engine) and does NOT persist that computed
   *   value here; it stays re-derived until an explicit choice is made.
   * - `null`: explicitly chose Station. Sticky — never recomputed.
   * - A connection id string: explicitly chose that engine connection.
   *   Sticky — re-running bootstrap must never clobber it back to Station.
   */
  builtinAgentEngineConnectionId?: EngineConnectionId | null;
  /**
   * Which local model connections this Station offers
   * to its owner's inference fleet. **Default off** — absent means this
   * Station contributes nothing, which is byte-identical to today's
   * behavior. See `fleet-contribution.ts` for the shape and
   * `docs/design/inference-fleet.md` §11 for the scope.
   */
  fleetContribution?: FleetContributionConfig;
  /**
   * What this Station offers, PER SPACE — keyed by
   * scope key (`"fleet"`, `"project:prj_…"`; see `contribution.ts`'s
   * `contributionScopeKey`). **Default off** — an absent map, an absent entry,
   * an absent `enabled`, and an empty axis list all offer nothing, and no value
   * of this map offers a resource the operator did not name.
   *
   * The `"fleet"` key is deliberately NOT the fleet scope's authority:
   * `fleetContribution` above is, and `resolveScopedContribution` refuses a
   * shadowing entry by name rather than merging it. One writable home per scope
   * — a second copy of one consent is the drift this contract exists to prevent.
   *
   * No consumer reads this yet; the authenticated projection route is future
   * work.
   */
  contribution?: Record<string, ContributionConfig>;
  /**
   * archive#2652: the two things the person using this
   * Station told it about themselves — their role and how much technical
   * detail they want back.
   *
   * **Absent means they were not asked or chose to skip, and Station injects
   * nothing.** There is deliberately no default User Profile: a `[USER PROFILE]`
   * block stating a role nobody claimed is a fabricated observation, and the
   * model cannot tell it apart from a stated one. `buildUserProfileContextBlock`
   * (`user-profile.ts`) is the single derivation and returns `null` for absent,
   * empty, and unrecognised values alike.
   *
   * Reach: read only by `prepareChatRequest`, which is on Station's own
   * engine's turn path. External engines assemble their own context and never
   * see this — see `USER_PROFILE_ENGINE_REACH_NOTE`.
   */
  userProfile?: UserProfileSettings;
  /**
   * Whether the guided first run has been offered on THIS HOME, and what the
   * person did with it (archive#3591 / UX audit RT-02, SHELL-12).
   *
   * The durable fact the first-run gate reads. It replaces the old rule —
   * "only a session that saw the connect launcher is a first run" — which
   * derived a permanent property of the home from a readiness probe that
   * flaps: on a machine with `claude`/`codex` installed the launcher never
   * appeared and the whole guided run never ran, and when the probe happened
   * to answer `cannot_verify` it ran ten seconds into whatever route the user
   * was on.
   *
   * **Absent is not `pending`.** A home whose `config/app.json` predates this
   * field is a home that has already been used, and re-running first run
   * there would be the ambush the launcher rule existed to prevent. Only
   * `loadAppConfigFile`'s brand-new-home path writes `pending`
   * (`config-loader-app.ts`), so `pending` means "this home was created and
   * nobody has answered yet" and nothing else. `resolveFirstRunOffer`
   * (`src-ui/src/components/first-run/first-run-gate.ts`) is the single
   * derivation.
   */
  firstRun?: FirstRunState;
  /**
   * The Agent every new chat on this Station starts with when nothing closer
   * names one. Written through `POST /config/new-chat-default` only; see
   * {@link NewChatDefault}.
   */
  newChatDefault?: NewChatDefault;
}

/**
 * Why the default for new chats is what it is.
 *
 * - `first-signed-in` — it was the only engine ready to run a chat, so Station
 *   chose it. Recorded once: an engine that becomes ready later does not
 *   replace it. With several ready, Station asks instead.
 * - `chosen` — a person chose it, here or because Station asked.
 */
export type NewChatDefaultReason = 'first-signed-in' | 'chosen';

/**
 * The Station's default for new chats: an Agent (an engine's own Agent, or
 * Station's), never a model. A new chat uses that Agent's engine with the
 * model the engine currently reports, so a model the engine retires is never
 * pinned here.
 *
 * Precedence, closest first: the person's own choice in this tab; in a
 * Project, its default Agent, then the Agent that person last used there (on
 * any device), then the view's default Agent; without a Project, the Agent
 * last used on this device; then this. An Agent that cannot start
 * right now (signed out, deleted) is passed over for that chat and the
 * record is kept, so it applies again once the engine is back.
 */
export interface NewChatDefault {
  agent: AgentId;
  reason: NewChatDefaultReason;
}

/**
 * Why this default may not be recorded, or `undefined` when it may.
 *
 * A `first-signed-in` record is written only while none exists, so a second
 * engine becoming ready, or a second device racing the first, never replaces
 * it. A `chosen` record always replaces the current one.
 */
export function describeNewChatDefaultViolation(
  current: NewChatDefault | undefined,
  next: unknown,
): string | undefined {
  if (!next || typeof next !== 'object' || Array.isArray(next)) {
    return 'A default for new chats must be an object with an agent and a reason.';
  }
  const extra = Object.keys(next).filter(
    (key) => key !== 'agent' && key !== 'reason',
  );
  if (extra.length > 0) {
    return `A default for new chats has only "agent" and "reason"; a request may not set ${extra
      .map((key) => `"${key}"`)
      .join(', ')}.`;
  }
  const { agent, reason } = next as { agent?: unknown; reason?: unknown };
  if (typeof agent !== 'string' || !isCleanAgentId(agent)) {
    return 'The default for new chats must name an Agent by its id.';
  }
  if (reason !== 'first-signed-in' && reason !== 'chosen') {
    return 'The reason must be "first-signed-in" or "chosen".';
  }
  if (reason === 'first-signed-in' && current !== undefined) {
    return 'This Station already has a default for new chats.';
  }
  return undefined;
}

function isCleanAgentId(value: string): boolean {
  try {
    agentId(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * - `pending` — created, never answered. The chapter opens on Home.
 * - `skipped` — "Not now". The chapter does not open again by itself; Home
 *   keeps offering it from a card until it is completed.
 * - `completed` — answered. Nothing offers it again.
 */
export type FirstRunStatus = 'pending' | 'skipped' | 'completed';

/**
 * Deliberately a `status`, not a `completed: boolean` plus a timestamp. Three
 * states are real here — "never asked", "asked and deferred", "done" — and a
 * boolean would force the deferred state to be re-derived somewhere else, which
 * is how a surface ends up disagreeing with the fact it claims to read.
 *
 * The timestamps are observations, one per terminal transition, written only
 * when that transition happens; neither is read by any decision.
 */
export interface FirstRunState {
  status: FirstRunStatus;
  completedAt?: string;
  skippedAt?: string;
}

/** What a client may ask for: a status, and nothing else. */
export interface FirstRunTransitionRequest {
  status: 'skipped' | 'completed';
}

/**
 * Why this transition may not be recorded, or `undefined` when it may.
 *
 * The invariant `pending` depends on — "only the code path that CREATES a home
 * writes it" — was documentation, not enforcement: `firstRun` is an ordinary
 * composite setting, so any caller of the generic config write could re-arm an
 * existing home as `pending`, forge `completed` on a home that was never
 * offered the run, or stamp a `completedAt` of its choosing. This is the rule
 * that makes the record mean what it says, and it lives in contracts so the
 * route and the offline CLI path cannot diverge on it.
 *
 * - **`pending` is never a target.** Only home creation writes it. A client
 *   that could re-arm it could re-run the guided chapter on anyone's Station.
 * - **A home that was never offered the run cannot record a decision.** Absent
 *   means "this home predates the field"; a `completed` there would be a
 *   statement about something that never happened.
 * - **`completed` is terminal**, and a status may not be re-recorded — the
 *   timestamps are observations of a transition, so rewriting one moves an
 *   observation to a moment when nothing happened.
 * - **Timestamps are Station's to write.** A request carrying one is refused
 *   rather than silently stripped: silently dropping a field a caller sent is
 *   how a caller comes to believe it was honoured.
 */
export function describeFirstRunTransitionViolation(
  current: FirstRunState | undefined,
  next: unknown,
): string | undefined {
  if (!next || typeof next !== 'object' || Array.isArray(next)) {
    return 'A first-run decision must be an object with a status.';
  }
  const keys = Object.keys(next);
  const extra = keys.filter((key) => key !== 'status');
  if (extra.length > 0) {
    return `Station records when a first-run decision happened; a request may not set ${extra
      .map((key) => `"${key}"`)
      .join(', ')}.`;
  }
  const status = (next as { status?: unknown }).status;
  if (status !== 'skipped' && status !== 'completed') {
    return status === 'pending'
      ? 'A first run is offered when a home is created; it cannot be re-armed.'
      : 'A first-run decision must be "skipped" or "completed".';
  }
  if (current === undefined) {
    return 'This home was never offered the guided first run, so there is no decision to record.';
  }
  if (current.status === 'completed') {
    return 'This home has already completed its first run.';
  }
  if (current.status === status) {
    return `This home has already recorded "${status}".`;
  }
  if (current.status !== 'pending' && current.status !== 'skipped') {
    return 'Station cannot read this home’s first-run record.';
  }
  return undefined;
}

/**
 * The record Station persists for an ACCEPTED transition. The timestamp is the
 * server's observation of when it happened, never the caller's claim, and only
 * the one that belongs to the new status is written.
 */
export function firstRunStateForTransition(
  next: FirstRunTransitionRequest,
  now: Date,
): FirstRunState {
  return next.status === 'completed'
    ? { status: 'completed', completedAt: now.toISOString() }
    : { status: 'skipped', skippedAt: now.toISOString() };
}

export interface TemplateVariable {
  key: string;
  type: 'static' | 'date' | 'time' | 'datetime' | 'custom';
  value?: string;
  format?: string;
}

const templateDateTimeStringOptions = new Set([
  'calendar',
  'dateStyle',
  'day',
  'dayPeriod',
  'era',
  'formatMatcher',
  'hour',
  'hourCycle',
  'localeMatcher',
  'minute',
  'month',
  'numberingSystem',
  'second',
  'timeStyle',
  'timeZone',
  'timeZoneName',
  'weekday',
  'year',
]);

/** Parse authored Intl options without coercing JSON values or ignoring typos. */
export function parseTemplateDateTimeFormat(
  type: 'date' | 'time' | 'datetime',
  format: unknown,
  name: string,
): Intl.DateTimeFormatOptions | undefined {
  if (format === undefined || format === '') return undefined;
  try {
    if (typeof format !== 'string') throw new TypeError();
    const options: unknown = JSON.parse(format);
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw new TypeError();
    for (const [key, value] of Object.entries(options)) {
      const valid =
        (key === 'hour12' && typeof value === 'boolean') ||
        (key === 'fractionalSecondDigits' && Number.isInteger(value)) ||
        (templateDateTimeStringOptions.has(key) && typeof value === 'string');
      if (!valid) throw new TypeError();
    }
    const date = new Date(0);
    if (type === 'date') date.toLocaleDateString('en-US', options);
    else if (type === 'time') date.toLocaleTimeString('en-US', options);
    else date.toLocaleString('en-US', options);
    return options;
  } catch {
    throw new Error(
      `Format for "${name}" must be a JSON object with valid ${type} Intl.DateTimeFormat options.`,
    );
  }
}

/** Validate the JSON date/time options used by template-variable consumers. */
export function templateVariableFormatError(
  variables: unknown,
): string | undefined {
  if (!Array.isArray(variables)) return undefined;
  for (const value of variables) {
    if (!value || typeof value !== 'object') continue;
    const variable = value as Record<string, unknown>;
    const { type, format, key } = variable;
    if (type !== 'date' && type !== 'time' && type !== 'datetime') continue;
    try {
      parseTemplateDateTimeFormat(
        type,
        format,
        typeof key === 'string' ? key : 'template variable',
      );
    } catch (error) {
      if (error instanceof Error) return error.message;
      throw error;
    }
  }
  return undefined;
}

/** Runtime observation, never persisted as configuration or used as identity. */
export interface LanDiscoveryStatus {
  /**
   * `published-app-origin`: the listener accepts only local connections, so
   * the advertisement names this Station's one owned HTTPS app address
   * (`appOrigin`) instead of a LAN address. A client must connect there.
   */
  state:
    | 'disabled'
    | 'starting'
    | 'published'
    | 'published-app-origin'
    | 'loopback-only'
    | 'unavailable';
  message: string;
  serviceName?: string;
  port?: number;
  addresses?: string[];
  /** The HTTPS app address advertised in `published-app-origin`. */
  appOrigin?: string;
  /**
   * True while the API listener accepts only connections from this computer,
   * whatever the discovery choice. Absent when no listener is running.
   */
  localOnly?: boolean;
}

/**
 * Runtime observation of the Wi-Fi listener (`lanListenerEnabled`), never
 * persisted. An older host reports it only while its `lan-listener` Feature
 * Preview is on.
 *
 * - `disabled`: the setting is off, or the managed policy refuses it.
 * - `listening`: a plain-HTTP listener on `addresses` (the default route's
 *   private address on the confirmed network), on `port`.
 * - `paused`: on, but this computer is on a network the local operator has
 *   not confirmed. `POST /config/lan-listener/network` ("Use this network")
 *   confirms it.
 * - `unavailable`: on, but there is no usable network (none, a VPN or virtual
 *   default route, an unidentified gateway) or the address could not be
 *   listened on yet.
 * - `not-needed`: the API listener already accepts network connections, so
 *   the setting changes nothing.
 */
export interface LanListenerStatus {
  state: 'disabled' | 'listening' | 'paused' | 'unavailable' | 'not-needed';
  message: string;
  port?: number;
  addresses?: string[];
  /** Set when the managed policy refuses the setting. */
  managedPolicy?: true;
}

// ---------------------------------------------------------------------------
// The loader's seed (moved here from `src-server/domain/app-config-seed.ts`
// for #4517, so `station policy check` builds the same validation probe as
// server startup; the server module re-exports it unchanged).
// ---------------------------------------------------------------------------

/**
 * The values `loadAppConfigFile` WRITES INTO `config/app.json` on the
 * operator's behalf when the file does not carry them.
 *
 * This is a leaf module on purpose. Two modules need these constants and
 * neither should have to import the other: `config-loader-app.ts` writes
 * them (and brings `node:fs`, the file-mutation lock and the AJV validator
 * with it), and `settings-registry-server.ts` compares against them to
 * decide whether a loaded value is a DECISION or the seed. Importing the
 * loader from the provenance builder would work today and would be a cycle
 * the first time the loader wants provenance.
 *
 * Why the comparison exists at all: the loader's seeding is invisible to
 * every later reader. `config/app.json` after a boot with no `systemPrompt`
 * is byte-identical to one where somebody typed the default prompt in, so
 * provenance reported `source: 'file'` for a value nobody chose — and
 * "Reset Station settings", whose plan is built from exactly that
 * distinction, named the prompt among the values it would clear, cleared
 * it, and then saw it re-seeded and named again on the next read. A reset
 * that can never reach "nothing is stored" is the label-versus-derivation
 * defect in miniature.
 *
 * A value that is byte-equal to the seed is therefore reported as
 * `'default'`. That is lossy in exactly one direction: an operator who types
 * the factory prompt back in character-for-character is told it is the
 * default, which is true of the value even though it understates the
 * deliberateness. The opposite error — claiming a decision that was never
 * made — is the one worth avoiding.
 */

export const APP_CONFIG_SEED = {
  systemPrompt: [
    'You are {{AGENT_NAME}}, a helpful AI assistant.',
    '',
    'Be concise and direct. When you lack information, say so rather than guessing.',
    '',
    '## Environment',
    'Date: {{date}}',
    'Time: {{time}}',
  ].join('\n'),
  templateVariables: [
    { key: 'AGENT_NAME', type: 'static' as const, value: 'Station' },
  ],
  defaultModel: '',
  invokeModel: '',
  structureModel: '',
} as const;

/**
 * Keys whose loaded value the loader may have written itself, paired with
 * the seed to compare against. Read by `buildAppConfigProvenance`.
 *
 * `defaultModel`, `invokeModel` and `structureModel` seed to `''`, which
 * provenance already treats as the absence of a decision, so they never
 * reach the seeded branch today. They are listed for forward compatibility:
 * the day one of them seeds a real model id, the comparison is already in
 * place rather than being a second bug to find.
 */
export const SEEDED_APP_CONFIG_KEYS = [
  'systemPrompt',
  'templateVariables',
  'defaultModel',
  'invokeModel',
  'structureModel',
] as const satisfies readonly (keyof typeof APP_CONFIG_SEED)[];

/**
 * Whether `value` equals what the loader seeds for `key`.
 *
 * Structural equality for `templateVariables`: a seed entry whose keys were
 * reordered (by a hand edit or another serializer) is still the seed, so a
 * managed default still fills it (#4517). An operator's list that merely CONTAINS
 * the seeded `AGENT_NAME` entry alongside their own is not equal and is
 * correctly reported as a decision — the loader appends rather than
 * replaces, so "seed plus their entries" is a file they shaped.
 */
export function isSeededAppConfigValue(
  key: (typeof SEEDED_APP_CONFIG_KEYS)[number],
  value: unknown,
): boolean {
  return sameJsonValue(value, APP_CONFIG_SEED[key]);
}

/** SDK consumers compile contracts for ES2020, which lacks `Object.hasOwn`. */
function hasOwnKey(value: object, key: string): boolean {
  // biome-ignore lint/suspicious/noPrototypeBuiltins: SDK consumers target ES2020, which lacks Object.hasOwn.
  return Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Structural JSON equality: object key order is ignored (a hand-edited or
 * re-serialized `app.json` may reorder keys), array order is not.
 */
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  )
    return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length && a.every((item, i) => sameJsonValue(item, b[i]))
    );
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (k) =>
        hasOwnKey(b, k) && sameJsonValue(Reflect.get(a, k), Reflect.get(b, k)),
    )
  );
}

/**
 * Whether a value is a DECISION rather than the absence of one.
 *
 * archive#1557 review fix (M4): the resolvers trim and treat a whitespace-only
 * string as absent. Provenance used a bare truthiness test, so `AWS_REGION="  "`
 * made Settings report "Set by operator: AWS_REGION" for a value the resolver
 * discards. `null` IS a decision: `builtinAgentEngineConnectionId: null` is
 * the stored choice "no built-in Agent engine connection".
 *
 * Lives here (#4517 round 2) so the server's resolver, provenance and managed
 * overlay and the CLI's offline overlay share one definition of "absent".
 */
export function isStoredValue(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

/**
 * Whether stored `config/app.json` carries a Station decision for `key`: a
 * stored value ({@link isStoredValue}) that is not byte-equal to the seed the
 * loader wrote for it ({@link isSeededAppConfigValue}). A managed default
 * fills a key only when this is false. One implementation for the server
 * overlay and the CLI's offline readers (#4517), so they cannot disagree
 * about an explicit `null` or a factory seed.
 */
export function hasAppConfigStationDecision(
  stored: object,
  key: string,
): boolean {
  const value: unknown = Reflect.get(stored, key);
  if (!isStoredValue(value)) return false;
  return !(
    (SEEDED_APP_CONFIG_KEYS as readonly string[]).includes(key) &&
    isSeededAppConfigValue(
      key as (typeof SEEDED_APP_CONFIG_KEYS)[number],
      value,
    )
  );
}

/**
 * The rules `validateAppConfig` applies beyond `schemas/app.schema.json`,
 * or undefined when `config` passes them. One implementation for server
 * startup (`validator.ts`) and `station policy check`, so the two cannot
 * disagree about a managed value.
 */
export function appConfigSemanticError(config: unknown): string | undefined {
  if (!config || typeof config !== 'object') return undefined;
  const { templateVariables, builtinAgentEngineConnectionId, confinedNetwork } =
    config as Partial<AppConfig>;
  // #4769: every allowed host as the broker reads it, so a value that would
  // refuse every confined start is refused when it is written.
  if (
    confinedNetwork !== undefined &&
    !parseConfinedNetworkSetting(confinedNetwork)
  )
    return 'confinedNetwork: each allowedHosts entry must be host, host:port, *.domain or an IP literal (IPv6 in brackets), with an optional port.';
  const policies = (config as Partial<AppConfig>).projectParallelWriterPolicies;
  if (
    policies !== undefined &&
    (!policies ||
      typeof policies !== 'object' ||
      Array.isArray(policies) ||
      Object.entries(policies).some(
        ([slug, policy]) =>
          !slug ||
          slug === '.' ||
          slug === '..' ||
          /[/\\]/.test(slug) ||
          !['isolate', 'share-with-warning', 'refuse'].includes(policy),
      ))
  )
    return 'projectParallelWriterPolicies must map Project slugs to isolate, share-with-warning or refuse.';
  const fallbacks = (config as Partial<AppConfig>).modelConnectionFallbacks;
  if (
    fallbacks !== undefined &&
    (!fallbacks ||
      typeof fallbacks !== 'object' ||
      Array.isArray(fallbacks) ||
      Object.keys(fallbacks).length > 64 ||
      Object.entries(fallbacks).some(
        ([primary, ids]) =>
          !validFallbackConnectionId(primary) ||
          !Array.isArray(ids) ||
          ids.length > 8 ||
          new Set(ids).size !== ids.length ||
          ids.some((id) => id === primary || !validFallbackConnectionId(id)),
      ))
  )
    return 'modelConnectionFallbacks must map connection IDs to up to eight distinct fallback IDs.';
  const formatError = templateVariableFormatError(templateVariables);
  if (formatError) return `templateVariables: ${formatError}`;
  if (
    builtinAgentEngineConnectionId !== undefined &&
    builtinAgentEngineConnectionId !== null &&
    parseEngineConnectionId(builtinAgentEngineConnectionId) === undefined
  )
    return 'builtinAgentEngineConnectionId must be a clean engine connection identity.';
  return undefined;
}

function validFallbackConnectionId(id: unknown): id is string {
  return (
    typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u.test(id)
  );
}

/** A settings save refused because the stored file was edited meanwhile. */
export const SETTINGS_FILE_CHANGED_CODE = 'settings_file_changed';
export const SETTINGS_FILE_CHANGED_MESSAGE =
  'The settings file changed while Station was saving, so this change was not saved. Try again.';
