/**
 * Single source of truth for the boolean feature flags Station's public
 * handshake (`GET /.well-known/station/v1`, `PublicStationHandshake.
 * capabilities`) advertises — archive#1095, the rolling-upgrade
 * feature-detection story for phone/CLI vs server skew. See
 * `packages/contracts/src/environment-security.ts`'s
 * `StationCapabilityFlags` doc comment for the full contract (every key
 * optional, absence means unsupported, and why this is unrelated to
 * `StationCompatibility.capabilities` or `packages/connect`'s
 * `EnvironmentCapabilities`).
 *
 * `EnvironmentSecurityService#getPublicHandshake` advertises
 * {@link resolveStationCapabilityFlags} for its deployment — a sibling PR
 * adds a new flag with a one-line change here (plus mirroring the key on
 * `StationCapabilityFlags` for type safety) and does not need to touch the
 * route handler or the service. A flag whose route refuses in some
 * deployment mode is withdrawn there by the resolver, never by a client.
 */
import type { StationCapabilityFlags } from '@kontourai/station-contracts';

export const STATION_CAPABILITY_FLAGS: Readonly<StationCapabilityFlags> = {
  accessRequestMatchNumberV1: true,
  peerChatTunnelV1: true,
  delegationLocalConversationV1: true,
  // Cross-Station conversation handoff: the source route in
  // src-server/routes/environments/peer-chat-routes.ts and the receiver's
  // import in src-server/routes/chat/conversations.ts. Hosted deployments
  // withdraw it: see servesConversationStationHandoff.
  conversationStationHandoff: true,
  conversationStationCheckpoint: true,
  childWorkSteering: true,
  // The personal Station serves these routes when its Session groups preview is enabled.
  cliSessionGroups: true,
  privateOperationalOutcomes: true,
  // Automation targets: src-server/routes/operations/scheduler.ts accepts a
  // job `target` and the built-in scheduler runs it through the conversation
  // inbox (any engine). Hosted deployments withdraw it: see
  // servesScheduledConversationTarget.
  scheduledConversationTarget: true,
  // SSH environment management: src-server/services/ssh/, /api/ssh-environments
  // routes, packages/sdk/src/query-domains/sshEnvironments.ts.
  sshEnvironments: true,
  // Read-only history of a session on a connected SSH environment's Station:
  // src-server/routes/operations/ssh-environments.ts
  // `/sessions/:environmentId/:threadId/history`. Hosted deployments withdraw
  // it: see servesRemoteSessionReads.
  remoteSessionHistory: true,
  // Private memory review, recall and briefing: src-server/routes/knowledge/
  // memory-routes.ts. Hosted deployments withdraw it: see servesPrivateMemory.
  privateMemoryReview: true,
  // Station routes: GET /api/system/routes reports the addresses this Station
  // is reached on (src-server/services/connections/station-routes.ts). Hosted
  // deployments withdraw it: see servesConnectionRoutes.
  connectionRoutes: true,
  // Web Push subscribe/unsubscribe: src-server/routes/operations/push-routes.ts.
  // Hosted deployments withdraw it: see servesWebPushNotifications.
  webPushNotifications: true,
  // Sequence-cursor resume for the orchestration event stream (archive#1092):
  // src-server/routes/orchestration/orchestration.ts `/events`. Server-side
  // resume handling is unconditional (harmless to old clients), so this is
  // always true rather than gated on any runtime config.
  eventStreamResume: true,
  // Versioned, bounded history windows for a single orchestration session.
  sessionEventWindow: true,
  // Exact authored-input reads behind Session inventory rows (#4129):
  // src-server/routes/orchestration/orchestration.ts `/sessions/:threadId/
  // inputs/:eventId`. Older hosts answer that path 404, indistinguishable
  // from a denied read, so clients gate the drill-down on this flag. Hosted
  // deployments withdraw it (#4177): see servesSessionInventoryInputRead.
  sessionInventoryInputRead: true,
  // Server-kept read state (#3075): src-server/routes/read-markers/
  // read-marker-routes.ts. Served in both modes; hosted reads are keyed by
  // the tenant, as the conversation inventory's own acknowledgements are.
  readMarkers: true,
  // Reactions, edits, deletes and files on Project room messages (#4796,
  // #4797, #4812): src-server/routes/projects/project-room-routes.ts. Served
  // wherever Project rooms are; the room's own access check decides each call.
  projectRoomMessageActions: true,
  // One live connection for a Project's rooms, typing and the member
  // directory (#4798, #4799): `GET /:slug/rooms/live`, `POST …/typing` and
  // `GET …/members` in src-server/routes/projects/project-room-routes.ts.
  // Served wherever Project rooms are; each room's own read check decides.
  projectRoomLive: true,
  // #5063: the `#general` coordinator's routes (`…/room/coordinator…` in
  // project-room-routes.ts, `PUT /:slug/room-coordinator` in projects.ts).
  // Served wherever Project rooms are; the preview decides if they answer.
  projectRoomCoordinator: true,
  // #6397: Agent maintainers, suspension and saved teams, in
  // src-server/routes/agent-stewardship.ts under `/api/tool-library`.
  agentStewardship: true,
  // Scoped pairing (archive#1098): pairing grants/device sessions carry an
  // OAuth-style scope string, enforced by one route -> required-scope table.
  // src-server/security/pairing-route-scopes.ts,
  // src-server/services/ssh/device-pairing-service.ts.
  scopedPairing: true,
  // #484 phase A: the receiver understands the `project-portable` execution
  // workspace intent and admits it ONLY through the operator's offer plus a
  // currently-bound resource — never a local slug/path fallback. A static
  // protocol fact about the admission surface (the handshake is public and
  // unauthenticated; what is actually offered is readable only after
  // authentication, from the contribution projection).
  portableExecutionOffers: true,
  // #6919: src-server/routes/system/resource-posture-routes.ts `/machine-load`
  // and the `shareMachineLoad` choice on a connection's approval. Read by the
  // sending Station from the handshake (peer-machine-load-service.ts).
  machineLoad: true,
  // #485 receiver request-claim slice: the receiver understands the opt-in
  // `attemptId` field on portable delegation create and durably claims
  // accepted requests under `(verified delegation device, attemptId)`
  // before execution preparation; an authorized exact-attempt lookup
  // answers a bounded closed projection. A STATIC protocol fact — the
  // handshake is public and unauthenticated, so the flag says nothing
  // about which attempts (if any) are claimed. Senders MUST gate sending
  // `attemptId` on this flag: an older receiver would silently strip the
  // field (its schema has never heard of it) and the sender would believe
  // a durable claim exists when none does.
  delegationAttemptClaims: true,
  delegationAttemptSettlement: true,
  // #2875 slice 1: the receiver understands the `project-portable-prepared`
  // workspace variant and starts it only when its admitted checkout is at
  // the requested version when checked (typed refusals otherwise, before
  // any session). A STATIC protocol fact, like the two flags above: it says
  // nothing about what is offered or at which version. Senders gate the
  // variant on it (station-control-delegation.ts).
  executionPreparation: true,
  // Fleet inference (archive#1398): "this build understands the
  // `inference:invoke` pairing-scope token" (docs/design/inference-fleet.md
  // §3.3 point 2). A STATIC PROTOCOL FACT, never a participation signal —
  // the handshake is public and unauthenticated, so a flag derived from
  // whether this Station currently contributes models would let any LAN or
  // tailnet scanner enumerate which of the owner's machines have GPUs
  // (§5.2 rule 1). Whether anything is actually contributed is readable
  // only after authentication, from `GET /api/inference/manifest`.
  //
  // Advertised now because it is finally true: `PAIRING_SCOPES` contains
  // the token, so a peer that trusts this flag and mints
  // `"orchestration:read inference:invoke"` against this build has its
  // grant parsed rather than refused outright. Slice 1 deliberately left it
  // absent for the inverse reason.
  //
  // The safety property that made the flip possible is the decoupling in
  // the same slice: `DEFAULT_GRANT_PAIRING_SCOPE` is no longer
  // `PAIRING_SCOPES.join(' ')` but a frozen four-token constant, so
  // widening the vocabulary neither granted `inference:invoke` to the three
  // populations that receive the default grant nor changed the bytes an
  // older peer has to parse.
  //
  // The if-and-only-if coupling is pinned by
  // `station-capability-flags.test.ts`: the flag cannot be advertised
  // without the token, and the token cannot be removed without the flag.
  fleetInference: true,
  // Bound answers to a delegated task's open input request: `continue`
  // honours `expectedInputRequest` (station-control-delegation.ts
  // `continueDelegatedTask`, re-checked by the orchestration service at
  // engine invocation). Senders gate the field on this flag.
  delegatedInputAnswers: true,
  // #3628: the person's coordinator Session, src-server/routes/orchestration/
  // coordinator.ts. Hosted deployments withdraw it: see
  // servesCoordinatorSession. Like `sessionPersonReads`, a static fact: the
  // off `coordinator-session` preview answers with its own typed refusal.
  coordinatorSession: true,
  // #3427: the person-facing Session reads under
  // `/api/orchestration/session-reads` (`station sessions wait|digest`,
  // `station activity`). A STATIC protocol fact about this build: whether
  // the reads answer is the `session-cli-reads` Feature Preview's, which
  // refuses with its own typed answer, so an older host's 404 and an off
  // preview stay distinguishable.
  sessionPersonReads: true,
  // #4470: POST /api/diagnostics/troubleshoot/prepare
  // (src-server/routes/system/diagnostics.ts) and the station-control
  // troubleshoot tools. Served in every deployment mode.
  troubleshootPrepare: true,
  // #4554: GET/POST /api/tasks/:taskId/resume
  // (src-server/routes/orchestration/task-resume.ts). Whether the route
  // answers is the `task-resume` Feature Preview's, which refuses with its
  // own typed code, so an older host's 404 and an off preview stay
  // distinguishable. Hosted deployments withdraw it: see servesTaskResume.
  taskResume: true,
  // #4710: GET /api/analytics/usage-rollup (src-server/routes/operations/
  // analytics.ts) filters by `connectionId`/`modelConnectionId` and accepts
  // every declared usage provider. An older host ignores the connection filters and would
  // answer unfiltered totals, so clients send them only on this flag.
  usageConnectionFilters: true,
  // A busy `/chat` send with files is held in the conversation inbox
  // (src-server/routes/orchestration/orchestration.ts `inboxFollowUpOf`),
  // its bytes in the attachment blob store. Hosted deployments withdraw it:
  // they build no thread inbox (servesFollowUpAttachments).
  followUpAttachments: true,
  // Pull request agent feedback: /api/pull-request-feedback
  // (src-server/routes/pull-requests/pull-request-feedback.ts). A static
  // fact; the off `pull-request-agent-feedback` preview answers 404. Hosted
  // deployments withdraw it: see servesPullRequestFeedback.
  pullRequestFeedback: true,
  // Project schedules (#5070): src-server/routes/operations/scheduler.ts
  // accepts a job `projectId` and the built-in scheduler runs each run as a
  // Task in that Project. An older host strips the field and would create a
  // plain job, so a client offers Project schedules only on this flag.
  // Hosted deployments withdraw it: they compose no Project runner.
  projectSchedules: true,
  // A job's display name: src-server/routes/operations/scheduler.ts accepts
  // `displayName` on create and edit and derives the slug when a create
  // names none. An older host drops the field and reports success, so a
  // client offers renaming only on this flag. Hosted deployments withdraw
  // it: see servesSchedulerRoutes.
  schedulerJobDisplayName: true,
  // #5067: the Project Library, `/api/projects/:slug/library…`
  // (src-server/routes/projects/project-library-routes.ts). Hosted
  // deployments withdraw it: see servesProjectLibrary.
  projectLibrary: true,
  projectAgentInstructions: true,
  projectViewPreferences: true,
  // #5401: POST /config/new-chat-default (src-server/routes/system/
  // config.ts) records the default for new chats. Served in every deployment
  // mode; a client records the default only on this flag.
  newChatDefault: true,
  // #5995: POST /api/plugins/install (src-server/routes/plugins/
  // plugin-install-routes.ts) accepts `agentEngines`. An older host strips the
  // field and installs on its own default, so a client offers the engine
  // choice only on this flag. Whether the choice applies is the
  // `plugin-agent-engine-choice` Feature Preview's. Served in every mode.
  pluginAgentEngines: true,
  // #6085: POST /api/registry/plugins/install (src-server/routes/plugins/
  // registry.ts) accepts the same `agentEngines`. A separate flag because a
  // host with only `pluginAgentEngines` strips it there, so a registry
  // install would drop the person's pick. Served in every mode.
  pluginRegistryAgentEngines: true,
  // #6000: POST /api/me/layouts/from-plugin-pane (src-server/routes/me/
  // personal-layouts.ts) adds a plugin pane as the caller's own app. A
  // static fact: the off `pane-apps` preview answers its own typed 404.
  pluginPaneApps: true,
  // #6086: GET /api/me/layouts/from-plugin-pane/boards and POST
  // /api/me/layouts/from-plugin-pane/remove take away a removed plugin's
  // unchanged apps. A static fact, like pluginPaneApps.
  pluginPaneAppRemoval: true,
  // #5462: POST /api/me/layouts/from-plugin-layout (src-server/routes/me/
  // personal-layouts.ts) adds a plugin layout as the caller's own app. Like
  // pluginPaneApps, the off `pane-apps` preview answers its own typed 404.
  pluginLayoutApps: true,
  // #5463: POST /api/me/layouts/reorder (src-server/routes/me/
  // personal-layouts.ts) stores the order of the caller's apps. A static
  // fact: the off `pane-apps` preview answers its own typed 404.
  personalAppOrder: true,
  // #6655: every root API family also answers under `/api`
  // (src-server/runtime/routes/api-route-aliases.ts), with the same handler,
  // authorization and scope as its root path. Installed unconditionally by
  // the runtime HTTP boundary (configureRuntimeHttp), so served in every
  // mode.
  apiRouteAliasesV1: true,
};

/** Deployment facts that decide whether a build-supported route can serve. */
export interface StationCapabilityDeployment {
  /** A hosted tenant registry is configured (`STATION_HOSTED_TENANT_REGISTRY_FILE`). */
  hosted: boolean;
  peerChatEnabled?: boolean;
  sharedProjectRooms?: boolean;
}

/**
 * Whether the authored-input route can serve any read in this deployment.
 * Hosted storage has no tenant-scoped input reader, so the route refuses every
 * hosted read. The route and the handshake both ask this one predicate, so the
 * advertised flag cannot drift from what the route serves (#4177).
 */
export function servesSessionInventoryInputRead(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/**
 * Whether Web Push subscribe/unsubscribe and key discovery serve in this
 * deployment. Pairing records have no durable tenant ownership yet, so hosted
 * mode answers every push route 404. Runtime route support derives
 * `webPushEnabled` from this predicate; runtime-route-support-notification-
 * providers.test.ts pins that composition against the advertised flag.
 */
export function servesWebPushNotifications(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/**
 * Whether `GET /api/system/routes` serves in this deployment. A hosted tenant
 * runtime has no LAN or Tailscale address of its own to report, so the route
 * answers 404 there; runtime route support derives the resolver from this
 * predicate (`resolveRuntimeConnectionRoutesEnabled`).
 */
export function servesConnectionRoutes(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Private memory is a personal-host feature; hosted never binds its preview. */
function servesPrivateMemory(deployment: StationCapabilityDeployment): boolean {
  return !deployment.hosted;
}

/**
 * Scheduler storage is not tenant-bound, so every `/scheduler` route answers
 * 404 to a hosted request, whatever the body: no job field it accepts is
 * served there.
 */
function servesSchedulerRoutes(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Scheduler storage is not tenant-bound, so hosted routes refuse these targets. */
function servesScheduledConversationTarget(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Coordinator results may include output from a private Task Session. */
export function servesProjectRoomCoordinator(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted && !deployment.sharedProjectRooms;
}

/** Session groups keep their plan and Flow run in the personal Station home. */
export function servesCliSessionGroups(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Hosted Stations have no conversation inbox through which to wake a coordinator. */
export function servesCoordinatorSession(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Ended-Task resume is personal-only: hosted mode never mounts the route. */
export function servesTaskResume(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Hosted Stations build no conversation inbox to hold a follow-up's files in. */
export function servesFollowUpAttachments(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Hosted Stations have no host forge login and no conversation inbox. */
function servesPullRequestFeedback(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/**
 * Reads of another Station's sessions present this Station's Station-wide
 * outbound peer bearer, which no hosted tenant binds, so a hosted Station
 * serves neither the remote-sessions list nor a remote history page.
 */
export function servesRemoteSessionReads(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/**
 * Whether the cross-Station handoff routes serve. Peer credentials and fork
 * contexts have no durable tenant ownership, so a hosted deployment refuses
 * both routes.
 */
function servesConversationStationHandoff(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Library uploads and Task outputs are personal-home stores; hosted mounts neither. */
function servesProjectLibrary(
  deployment: StationCapabilityDeployment,
): boolean {
  return !deployment.hosted;
}

/** Flags whose route serves only in some deployment modes. */
const DEPLOYMENT_SERVED_FLAGS: Readonly<
  Partial<
    Record<
      keyof StationCapabilityFlags,
      (deployment: StationCapabilityDeployment) => boolean
    >
  >
> = {
  peerChatTunnelV1: (deployment) =>
    !deployment.hosted && deployment.peerChatEnabled === true,
  delegationLocalConversationV1: (deployment) => !deployment.hosted,
  delegationAttemptSettlement: (deployment) => !deployment.hosted,
  conversationStationHandoff: servesConversationStationHandoff,
  conversationStationCheckpoint: (deployment) =>
    servesConversationStationHandoff(deployment) &&
    deployment.peerChatEnabled === true,
  sessionInventoryInputRead: servesSessionInventoryInputRead,
  webPushNotifications: servesWebPushNotifications,
  connectionRoutes: servesConnectionRoutes,
  privateMemoryReview: servesPrivateMemory,
  scheduledConversationTarget: servesScheduledConversationTarget,
  coordinatorSession: servesCoordinatorSession,
  taskResume: servesTaskResume,
  followUpAttachments: servesFollowUpAttachments,
  pullRequestFeedback: servesPullRequestFeedback,
  projectSchedules: servesScheduledConversationTarget,
  schedulerJobDisplayName: servesSchedulerRoutes,
  projectRoomCoordinator: servesProjectRoomCoordinator,
  cliSessionGroups: servesCliSessionGroups,
  remoteSessionHistory: servesRemoteSessionReads,
  projectLibrary: servesProjectLibrary,
};

/**
 * The flags this deployment's handshake advertises: the build registry above,
 * minus any flag whose route cannot serve in this deployment. Absence means
 * unsupported (see `StationCapabilityFlags`), so a withdrawn flag reads exactly
 * like a host without the route.
 */
export function resolveStationCapabilityFlags(
  deployment: StationCapabilityDeployment,
): StationCapabilityFlags {
  const flags: StationCapabilityFlags = { ...STATION_CAPABILITY_FLAGS };
  for (const [flag, serves] of Object.entries(DEPLOYMENT_SERVED_FLAGS)) {
    if (serves && !serves(deployment))
      delete flags[flag as keyof StationCapabilityFlags];
  }
  return flags;
}
