import { hostname, networkInterfaces } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { STATION_ORCHESTRATION_SERVER_ID } from '@kontourai/station-contracts/agent';
import {
  type EngineConnectionId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  APPLICATION_SESSION_HEADER,
  APPLICATION_SESSION_NATIVE_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_HEADER,
  APPLICATION_SESSION_PROOF_HEADER,
} from '@kontourai/station-contracts/application-session';
import type { AutomationConfiguration } from '@kontourai/station-contracts/automation';
import type {
  BoardReference,
  McpAppPreviewReference,
  RecordedMcpAppPreview,
} from '@kontourai/station-contracts/board';
import { normalizeGitOrigin } from '@kontourai/station-contracts/git-remote-identity';
import {
  HTML_REPLY_CHOICES_PREVIEW_ID,
  type HtmlReplyReference,
  isHtmlReplyPublication,
} from '@kontourai/station-contracts/html-reply';
import { MARKDOWN_FOLDER_ADAPTER_ID } from '@kontourai/station-contracts/knowledge-store';
import {
  pairingApprovalCopy,
  pairingUpgradeCopy,
} from '@kontourai/station-contracts/pairing-copy';
import { pairingLoginRefusal } from '@kontourai/station-contracts/pairing-login-copy';
import {
  isPersonalTokenScope,
  MAX_PERSONAL_TOKENS_PER_PERSON,
} from '@kontourai/station-contracts/personal-tokens';
import { humanPrincipal as deploymentHumanPrincipal } from '@kontourai/station-contracts/principal';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import {
  READ_MARKER_MARK_PATH,
  READ_MARKER_SUMMARY_PATH,
} from '@kontourai/station-contracts/read-markers';
import {
  isSessionLifecycleStateStopped,
  sessionLifecycleOutcome,
} from '@kontourai/station-contracts/session-lifecycle';
import {
  parseTaskGateEvaluationReference,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import { TASK_ROOM_CONTEXT_VERSION } from '@kontourai/station-contracts/task-room-work';
import { REPOSITORY_SIGN_IN_COMMANDS } from '@kontourai/station-contracts/terminal-transport';
import { resolveWorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { HANDOFF_DEFAULTS } from '@kontourai/station-supervisor/protocol';
import { zodSchema } from 'ai';
import packageJson from '../../../package.json' with { type: 'json' };
import { captureAnalyticsHomeActivation } from '../../analytics/analytics-activation.js';
import { LocalTaskOutcomeSource } from '../../analytics/local-task-outcome-source.js';
import { RecipientStore } from '../../analytics/recipient-store.js';
import { AnalyticsSavedViews } from '../../analytics/saved-views.js';
import { SourceEnrollmentStore } from '../../analytics/source-enrollment-store.js';
import {
  type SourceApprovalActor,
  SourceGrantApprovalStore,
} from '../../analytics/source-grant-store.js';
import { acquireAgentIdentityMutationLockAtHome } from '../../domain/agent-registry.js';
import { agentIncarnationUnderLock } from '../../domain/config-loader-agents.js';
import { installedManagedAppSettings } from '../../domain/managed-settings.js';
import { ProjectFileTransactions } from '../../domain/project-file-transactions.js';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import {
  findCliBinaryAsync,
  resolveAugmentedPath,
} from '../../providers/auth/cli-auth.js';
import {
  automationChatCallerStartsOutside,
  automationChatHeldFromRequest,
  automationChatHeldReadRefusal,
  automationChatHeldStartRefusal,
  automationChatHoldAppliesToRequest,
  scheduleRunHeldFromRequest,
} from '../../routes/automation-chat-held-refusal.js';
import { createBrowserRoutes } from '../../routes/browser.js';
import { createBrowserAgentRoutes } from '../../routes/browser-agent.js';
import { createComputerAccessRoutes } from '../../routes/computer-access.js';
import { createComputerAgentRoutes } from '../../routes/computer-agent.js';
import { createDeviceAgentRoutes } from '../../routes/device-agent.js';
import { createDeviceArtifactRoutes } from '../../routes/device-artifacts.js';
import { createDeviceHostRoutes } from '../../routes/device-hosts.js';
import { createDeviceToolchainRoutes } from '../../routes/device-toolchain.js';
import { createDeviceToolsRoutes } from '../../routes/device-tools.js';
import { createHomeTransferRoomRoutes } from '../../routes/environments/home-transfer-room-routes.js';
import { createLiveSurfaceRoutes } from '../../routes/live-surface.js';
import { createEngineOAuthProxyRoutes } from '../../routes/mcp/engine-oauth-proxy-route.js';
import { createPluginToolGatewayRoutes } from '../../routes/mcp/plugin-tool-gateway-route.js';
import { createAccountPreferencesRoutes } from '../../routes/me/account-preferences.js';
import { createCustomAppearanceRoutes } from '../../routes/me/custom-appearance.js';
import { createPersonNotificationRoutes } from '../../routes/me/person-notifications.js';
import { createMediaToolsRoutes } from '../../routes/media-tools.js';
import { createMobileDeviceRoutes } from '../../routes/mobile-device.js';
import { createAnalyticsSavedViewRoutes } from '../../routes/operations/analytics-saved-views.js';
import { createRecipientCandidateRoutes } from '../../routes/operations/recipient-candidates.js';
import { createReviewedTariffRoutes } from '../../routes/operations/reviewed-tariff-routes.js';
import { createSourceEnrollmentRoutes } from '../../routes/operations/source-enrollments.js';
import { createSourceGrantApprovalRoutes } from '../../routes/operations/source-grant-approvals.js';
import { createSourceGrantExportRoutes } from '../../routes/operations/source-grant-export.js';
import { createHtmlReplyRoutes } from '../../routes/orchestration/html-replies.js';
import { createTaskReviewCaptureRoutes } from '../../routes/orchestration/task-review-captures.js';
import { createWorkFollowUpRoutes } from '../../routes/orchestration/work-follow-up.js';
import { isNonPersonCaller } from '../../routes/plugins/plugin-person-approval.js';
import { createProjectMembershipRoutes } from '../../routes/projects/project-membership-routes.js';
import { createProjectRoomRoutes } from '../../routes/projects/project-room-routes.js';
import { createProjectSharedTaskRoutes } from '../../routes/projects/project-shared-tasks.js';
import { createAccountSharingRoutes } from '../../routes/system/account-sharing-routes.js';
import { createApplicationSessionRoutes } from '../../routes/system/application-session-routes.js';
import { createAutopilotGrantRoutes } from '../../routes/system/autopilot-grants.js';
import { createDelegationGrantRoutes } from '../../routes/system/delegation-grants.js';
import { createDeploymentAuthenticationRoutes } from '../../routes/system/deployment-authentication-routes.js';
import { resolveStationName } from '../../routes/system/device-presentation.js';
import {
  type GrantMakerPorts,
  grantEndedWithMaker,
} from '../../routes/system/grant-makers.js';
import { createLocalAccountAdministrationRoutes } from '../../routes/system/local-account-administration-routes.js';
import {
  createNativeRelayEnrollmentOperatorRoutes,
  createNativeRelayEnrollmentRoutes,
} from '../../routes/system/native-relay-enrollment-routes.js';
import { createNativeRelaySurfaceRoutes } from '../../routes/system/native-relay-surface-routes.js';
import { createRelayEnrollmentRoutes } from '../../routes/system/relay-enrollment-routes.js';
import {
  createRelayManagementRoutes,
  createUnconfiguredRelayManagementRoutes,
} from '../../routes/system/relay-management-routes.js';
import { createSecurityPostureRoutes } from '../../routes/system/security-posture.js';
import { createTelemetryCompanionRoutes } from '../../routes/system/telemetry-companion-routes.js';
import { createTelemetryIncidentLinkRoutes } from '../../routes/system/telemetry-incident-link-routes.js';
import { createToolLibraryRoutes } from '../../routes/tool-library.js';
import { createTranscriptionRoutes } from '../../routes/transcription.js';
import { createWalkthroughRoutes } from '../../routes/walkthroughs.js';
import { AutopilotGrantStore } from '../../security/autopilot-grants.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import {
  isOperatorAtHostNotAgent,
  isOperatorInPersonNotAgent,
  isTerminalOperator,
  mayRunCommandsOnHostCurrently,
  requestMayBeAnAgent,
} from '../../security/coding-authority.js';
import { sessionNetworkRestricted } from '../../security/confinement/confinement-provider.js';
import {
  type DelegationGrant,
  DelegationGrantStore,
} from '../../security/confinement/delegation-grants.js';
import { devicePersonChanged } from '../../security/device-person.js';
import {
  classifyOperatorCredentialPosition,
  isHostLocalOperatorCredentialUse,
  type OperatorCredentialUseRecord,
  reportOperatorCredentialUse,
  usesOperatorCredential,
} from '../../security/host-operator-credential.js';
import { writeLocalGrantSecretFile } from '../../security/local-grant-file.js';
import { memoryReviewerKindForRequest } from '../../security/memory-reviewer-kind.js';
import {
  isNarrowedDeviceRequest,
  isOperatorActingInPerson,
  isOperatorWithStanding,
} from '../../security/narrowed-operator-device.js';
import { captureRelayManagementActor } from '../../security/relay-management-actor.js';
import {
  captureRelayManagementApproval,
  hasRelayManagementAuthority,
} from '../../security/relay-management-authority.js';
import { createStationControlAuthorityGuard } from '../../security/station-control-authority-guard.js';
import {
  isPrincipalScopedAgentRequest,
  stationControlRequestAuthority,
} from '../../security/station-control-request-authority.js';
import {
  UI_BOOTSTRAP_PURPOSES,
  UiBootstrapCapabilities,
  type UiBootstrapPurpose,
} from '../../security/ui-bootstrap-capabilities.js';
import {
  type OwnerWhileAloneFacts,
  ownerWhileAlone,
} from '../../services/access/owner-while-alone.js';
import { type StationPeopleSources } from '../../services/access/station-people.js';
import { stationPeopleSources } from '../../services/access/station-people-sources.js';
import { proposingTurnId } from '../../services/automation/automation-proposals.js';
import { AutomationStore } from '../../services/automation/automation-store.js';
import {
  bindGitHubAutomationObservationsPreview,
  bindGitHubNewItemsPreview,
} from '../../services/automation/github-poll.js';
import { ruleChatRefusal } from '../../services/automation/owners-chat.js';
import {
  type BrowserProjectAuthorizer,
  createBrowserOperatorAuthorizer,
  createBrowserProjectAuthorizer,
} from '../../services/browser/browser-access.js';
import { createBrowserPrincipalAuthorizer } from '../../services/browser/browser-agent-authority.js';
import { BrowserAutomation } from '../../services/browser/browser-automation.js';
import { withBrowserHumanControl } from '../../services/browser/browser-human-control.js';
import { BrowserHumanTaskClip } from '../../services/browser/browser-human-task-clip.js';
import { loadLocatorEngineInstallExpression } from '../../services/browser/browser-locator-engine.js';
import {
  isStationInternalRequest,
  mayBeAgentRequest,
} from '../../services/browser/browser-request-origin.js';
import {
  type BrowserService,
  configuredConsentPort,
  createBrowserService,
} from '../../services/browser/browser-service.js';
import { BrowserSessionError } from '../../services/browser/browser-session-registry.js';
import { suggestLocalTargets } from '../../services/browser/local-port-scanner.js';
import { ComputerAccessService } from '../../services/computer/computer-access-service.js';
import {
  defaultComputerHostProbeDeps,
  probeComputerHost,
} from '../../services/computer/computer-host.js';
import { createCuaDriverLauncher } from '../../services/computer/cua-driver-runtime.js';
import type { NativeSurfaceRegistry } from '../../services/connections/native-surface-registry.js';
import type { RelayInvitationOwner } from '../../services/connections/relay-invitation-owner.js';
import {
  ConsentCommitRefusedError,
  type ConsentEffect,
  ConsentSecretEffect,
  type ConsentTargetSnapshot,
} from '../../services/consent/consent-transactions.js';
import { createAndroidAvdResolver } from '../../services/devices/android-avd.js';
import { createAndroidAvdLister } from '../../services/devices/android-avd-list.js';
import {
  type DeviceAccess,
  deviceAccessFromShares,
  failClosedDeviceAccess,
} from '../../services/devices/device-access.js';
import { DeviceAccessProposals } from '../../services/devices/device-access-proposals.js';
import { DeviceArtifactStaging } from '../../services/devices/device-app-artifacts.js';
import { DeviceAutomation } from '../../services/devices/device-automation.js';
import {
  createDeviceHostResolver,
  LOCAL_DEVICE_HOST_ID,
} from '../../services/devices/device-host-resolver.js';
import { createDeviceHostActions } from '../../services/devices/device-host-tools.js';
import {
  deviceHubEndpointFromToolchain,
  explicitDeviceHubEndpoint,
} from '../../services/devices/device-hub-endpoint.js';
import { DeviceLab } from '../../services/devices/device-lab.js';
import { labDriver } from '../../services/devices/device-lab-local.js';
import { DeviceSessionService } from '../../services/devices/device-session-service.js';
import {
  type DeviceAccessDeps,
  DeviceShareStore,
} from '../../services/devices/device-shares.js';
import {
  createDeviceToolRunner,
  DeviceToolsService,
  type DeviceToolsTarget,
  deviceControlConflict,
} from '../../services/devices/device-tools.js';
import { createFfmpegDecoderProvider } from '../../services/devices/h264-jpeg-decoder.js';
import {
  runDeviceAppInstall,
  spawnLocalDeviceInstall,
} from '../../services/devices/hosts/device-app-install.js';
import { DeviceHostRegistry } from '../../services/devices/hosts/device-host-registry.js';
import { RemoteDeviceHostServices } from '../../services/devices/hosts/device-host-services.js';
import { DeviceHostStore } from '../../services/devices/hosts/device-host-store.js';
import { createSshDeviceHostActions } from '../../services/devices/hosts/ssh-device-tools.js';
import { setConfiguredJavaHomeReader } from '../../services/devices/toolchain/device-java-runtime.js';
import { setConfiguredAndroidSdkReader } from '../../services/devices/toolchain/device-platform-readiness.js';
import { DeviceToolchainService } from '../../services/devices/toolchain/device-toolchain-service.js';
import { withoutInstallation } from '../../services/engines/installations.js';
import { HtmlReplyPreview } from '../../services/html-reply-preview.js';
import { AccountPreferencesStore } from '../../services/identity/account-preferences.js';
import { accountSharingOriginOptions } from '../../services/identity/account-sharing-origins.js';
import type { ApplicationSessionService } from '../../services/identity/application-session-service.js';
import type { AuthorityObservationRequestContext } from '../../services/identity/authority-observation.js';
import { CustomAppearanceStore } from '../../services/identity/custom-appearance.js';
import type { LoadedDeploymentAuthentication } from '../../services/identity/deployment-authentication-loader.js';
import type {
  DeploymentAuthenticationService,
  SessionStanding,
} from '../../services/identity/deployment-authentication-service.js';
import type { LoadedLocalAccounts } from '../../services/identity/local-account-runtime.js';
import type { NativeRelayEnrollmentService } from '../../services/identity/native-relay-enrollment-service.js';
import {
  type OperatorSessionService,
  parseOperatorSessionCookie,
} from '../../services/identity/operator-sessions.js';
import {
  RelayEnrollmentRefusal,
  type RelayEnrollmentService,
} from '../../services/identity/relay-enrollment-service.js';
import { PULL_REQUEST_GUIDE_SERVICE_PRINCIPAL } from '../../services/identity/service-principals.js';
import { LiveSurfaceRegistry } from '../../services/live-surface/registry.js';
import type { MediaToolsAcquisition } from '../../services/media-tools/media-tools-acquisition.js';
import { LocalMobileDeviceHost } from '../../services/mobile-device/mobile-device-host.js';
import { sessionOwnerStampFor } from '../../services/orchestration/session-owner-attribution.js';
import {
  SESSION_LOCAL_PROJECT_ID_METADATA_KEY,
  SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY,
} from '../../services/orchestration/session-project-identity.js';
import {
  createProjectChatDefaultsService,
  readProjectChatWorktreeBase,
} from '../../services/projects/project-chat-defaults.js';
import { createProjectCheckoutFreshnessReader } from '../../services/projects/project-checkout-freshness.js';
import type {
  ProjectMembershipAuthority,
  ProjectMembershipService,
} from '../../services/projects/project-membership-service.js';
import { ProjectMembershipRefusal } from '../../services/projects/project-membership-store.js';
import { createProjectOpenFactoryReader } from '../../services/projects/project-open-factory.js';
import {
  createProjectPrincipalPermission,
  projectJobCreatorMayRun,
} from '../../services/projects/project-principal-permission.js';
import {
  guardProjectResponse,
  isRevokedNotice,
} from '../../services/projects/project-response-guard.js';
import { createProjectRoomAgentRuntime } from '../../services/projects/project-room-agent-module.js';
import { createProjectRoomAgentPublication } from '../../services/projects/project-room-agent-publication.js';
import { COORDINATOR_ACTOR } from '../../services/projects/project-room-coordinator.js';
import { roomAnswerFacts } from '../../services/projects/project-room-facts.js';
import { notifyProjectRoomMention } from '../../services/projects/project-room-mention-notifications.js';
import { ProjectRoomService } from '../../services/projects/project-room-service.js';
import {
  createProjectRoomRuntime,
  ProjectRoomRefusal,
} from '../../services/projects/project-room-store.js';
import { ProjectSharedTaskService } from '../../services/projects/project-shared-task-service.js';
import type { ProjectSharedTaskStore } from '../../services/projects/project-shared-task-store.js';
import { RecordingLimiter } from '../../services/projects/recording-limiter.js';
import { SessionDiffStatSnapshots } from '../../services/projects/session-diff-stat-snapshots.js';
import { TaskBrowserCapture } from '../../services/projects/task-browser-capture.js';
import { TaskBrowserRecording } from '../../services/projects/task-browser-recording.js';
import { createTaskCaptureBlobStoreFactory } from '../../services/projects/task-capture-blob-store-factory.js';
import { TaskDeviceCapture } from '../../services/projects/task-device-capture.js';
import { TaskDeviceRecording } from '../../services/projects/task-device-recording.js';
import {
  ProjectRoomAttachments,
  TaskRoomAttachments,
} from '../../services/projects/task-room-attachments.js';
import { createTaskRoomContext } from '../../services/projects/task-room-context.js';
import { TaskRoomConversationModule } from '../../services/projects/task-room-conversation-module.js';
import { TrackChanges } from '../../services/projects/track-changes/track-changes.js';
import { PullRequestReferenceReads } from '../../services/pull-requests/pull-request-reference-reads.js';
import { PullRequestReviewGuideService } from '../../services/pull-requests/pull-request-review-guide.js';
import { ReviewGuideError } from '../../services/pull-requests/pull-request-review-guide-errors.js';
import {
  guideOutputSchema,
  isGuideExcerptLimitError,
} from '../../services/pull-requests/pull-request-review-guide-normalize.js';
import { PullRequestReviewGuideStore } from '../../services/pull-requests/pull-request-review-guide-store.js';
import { matchPullRequestOpen } from '../../services/pull-requests/pull-request-watch-guard.js';
import {
  GitHubTool,
  renewGitHubTool,
} from '../../services/setup/github-tool.js';
import { readTelemetryCompanionPrerequisites } from '../../services/telemetry-companion.js';
import {
  prepareTelemetryCompanionArchive,
  readTelemetryCompanionArchivePreparation,
  readTelemetryCompanionPreparationState,
} from '../../services/telemetry-companion-archive.js';
import {
  captureTelemetryCompanionIncidentLinkScope,
  captureTelemetryCompanionPrivateUsageTarget,
  controlTelemetryCompanion,
  readTelemetryCompanionAction,
  readTelemetryCompanionManagedState,
  readTelemetryCompanionProductIncidents,
  readTelemetryCompanionProductTrends,
} from '../../services/telemetry-companion-control.js';
import {
  installTelemetryCompanion,
  readTelemetryCompanionInstallation,
} from '../../services/telemetry-companion-install.js';
import { TelemetryIncidentLinks } from '../../services/telemetry-incident-links.js';
import { TaskWalkthroughStore } from '../../services/walkthroughs/task-walkthrough-store.js';
import { WalkthroughService } from '../../services/walkthroughs/walkthrough-service.js';
import { errorMessage } from '../../utils/error-message.js';
import { canonicalPath } from '../../utils/path-containment.js';
import { RouteError } from '../../utils/route-error.js';
import { bindLocalMediaPreviews } from '../bootstrap/local-media-runtime.js';
import { admitBackgroundACPConnections } from '../bootstrap/runtime-background-tasks.js';
import { registerConversationDeliveryShutdown } from '../bootstrap/runtime-shutdown.js';
import type { StationHttpApp } from '../bootstrap/station-http-app.js';
import {
  isSupervisedEnvironment,
  requestSupervisorHandoff,
  supervisorWorkloadChannel,
} from '../bootstrap/supervisor-link.js';
import { installWrittenForGuard } from '../bootstrap/written-for-guard.js';
import {
  revokeCoordinatorConversationCredentials,
  STATION_KNOWLEDGE_MCP_PATH,
} from '../mcp/station-control-mcp-token.js';
import { createRuntimeFrameworkModel } from '../plugins/runtime-provider-resolution.js';
import {
  currentRequestReadAuthority,
  runAsStationKnowledgeIndexer,
  runWithoutRequestReadAuthority,
  runWithRequestHoldFilter,
  runWithRequestReadAuthority,
} from '../request-read-authority-context.js';
import { whenAskerDecided } from './asker-decision.js';
import {
  isConfirmedOwnerDevice,
  ownerLoginUnconfirmed,
  pairingDeviceOwnerChoice,
  pairingLoginAuthority,
} from './pairing-decision-authority.js';
import { composeProjectDeletion } from './project-deletion-runtime.js';
import { createProjectRoomAccess } from './project-room-access.js';
import { projectRoomAgentExecution } from './project-room-agent-runtime.js';
import {
  createProjectRoomContinuity,
  createProjectRoomContinuityRoutes,
} from './project-room-continuity.js';
import { composeProjectRoomCoordinatorRuntime } from './project-room-coordinator-runtime.js';
import {
  createRoomStandbyRoutes,
  createRoomStandbySetup,
} from './project-room-setup.js';
import { createProjectRoomTaskContext } from './project-room-task-context.js';
import { createProjectSharingStepUp } from './project-sharing-step-up.js';
import { bindWorkFollowUp } from './runtime-work-follow-up.js';
import { createTaskInboxProjection } from './task-inbox-projection.js';
import { runtimeToolLibraryDependencies } from './tool-library-runtime.js';

export {
  type BoundedBodyResult,
  readBoundedRequestBody,
} from '../../security/bounded-request-body.js';

import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  type SessionStartResult,
  startUnlessDelivered,
} from '@kontourai/monument';
import {
  type DevicePairingRequest,
  parseTaskTurnReference,
  type TaskRecord,
} from '@kontourai/station-contracts';
import { ACPStatus } from '@kontourai/station-contracts/acp';
import {
  agentId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import { PUBLIC_ANSWER_SHARE_VIEW_PATH } from '@kontourai/station-contracts/answer-share';
import {
  CLIENT_ORIGIN_HEADER,
  type ClientOrigin,
  parseClientReportedOrigin,
  UNKNOWN_CLIENT_ORIGIN,
} from '@kontourai/station-contracts/client-origin';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
  type DevicePairingExchangeAccess,
  deviceRequestedExtraScopes,
  type FullAccessRevocationReport,
  isDeviceRequestableScope,
  PAIRING_SCOPE_DESCRIPTIONS,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PAIRING_SCOPE_PRESETS,
  PAIRING_SCOPES,
  type PairedDevice,
  type PairingScope,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
  PUBLIC_STATION_PROOF_PATH,
  pairingScopeIncludes,
  parsePairingScope,
  STATION_PROOF_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import type { ConfinementPreflight } from '@kontourai/station-contracts/execution-confinement';
import {
  type EnvironmentRef,
  environmentId,
} from '@kontourai/station-contracts/execution-target';
import type { IEmbeddingProvider } from '@kontourai/station-contracts/knowledge-index';
import {
  MANAGED_POLICY_REMOTE_CLIENTS_CODE,
  managedPolicyAllowsRemoteClients,
  managedRemoteClientsDenial,
} from '@kontourai/station-contracts/managed-policy';
import type { LaunchableModelInventory } from '@kontourai/station-contracts/model-inventory';
import type { TerminalProcessSummary } from '@kontourai/station-contracts/orchestration';
import { STAGED_CONVERSATION_HANDOFF_PREVIEW } from '@kontourai/station-contracts/orchestration';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  capScopeToGroup,
  isStationGroup,
  type StationGroup,
  type StationGroupAssignment,
  type StationPerson,
} from '@kontourai/station-contracts/station-groups';
import { parseStationTaskBasisCollection } from '@kontourai/station-contracts/task-basis';
import {
  INTERNAL_SESSION_READ_SCOPE,
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import {
  TERMINAL_SOCKET_PATH,
  TERMINAL_TICKET_PATH,
  terminalScopeAllows,
} from '@kontourai/station-contracts/terminal-transport';
import { workItemRefKey } from '@kontourai/station-contracts/work-item-provider';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import type { LoadedManagedPolicy } from '@kontourai/station-shared/managed-policy';
import {
  mcpToolApprovalKey,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';
import { isStationNativeShellOrigin } from '@kontourai/station-shared/native-shell-origin';
import { operatorCliCommand } from '@kontourai/station-shared/ports';
import type { Agent } from '@voltagent/core';
import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import type { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import { landingOverhead } from '../../analytics/landing-tax.js';
import {
  servesCliSessionGroups,
  servesCoordinatorSession,
  servesProjectRoomCoordinator,
  servesTaskResume,
} from '../../capabilities/station-capability-flags.js';
import {
  addSignedInEngine,
  loadOrCreateAgentRegistry,
  materializeEngineAgent,
  registerEngineConnection,
  replacePluginEngineConnections,
  signedInEngineIsAdded,
} from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import type { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { FileStorageNotFoundError } from '../../domain/project-file-transactions.js';
import type { IPtyAdapter } from '../../domain/pty-adapter.js';
import { resolveEffectiveAppSetting } from '../../domain/settings-effective.js';
import { KnowledgeIndexAdapterRegistry } from '../../knowledge-index/index-adapter-registry.js';
import { CONVERSATION_STORE_ADAPTER_ID } from '../../knowledge-store/adapters/conversation-store.js';
import { createMarkdownFolderDescriptor } from '../../knowledge-store/adapters/markdown-folder.js';
import { prepareChatMemoryCapture } from '../../knowledge-store/chat-memory-capture.js';
import { ChatMemoryPolicy } from '../../knowledge-store/chat-memory-policy.js';
import { isLocalKnowledgeSourceRequestCurrent } from '../../knowledge-store/knowledge-source-observation-policy.js';
import type { KnowledgeStoreProvider } from '../../knowledge-store/knowledge-store-provider.js';
import {
  createMemoryBriefProvider,
  type MemoryBriefProviderDeps,
  privateMemoryAccess,
  withMemoryBriefRequest,
} from '../../knowledge-store/memory-brief-provider.js';
import { MemoryReviewService } from '../../knowledge-store/memory-review.js';
import {
  MEMORY_ADAPTER_ID,
  MemoryRootManager,
} from '../../knowledge-store/memory-root.js';
import { assertNoPrivateRootOverlap } from '../../knowledge-store/root-path-privacy.js';
import { classifyKnowledgeRoot } from '../../knowledge-store/session-backed-roots.js';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import { monitoringSessionIdentity } from '../../monitoring/monitoring-session-identity.js';
import { createOtlpReceiverRoutes } from '../../monitoring/otlp-receiver.js';
import { RemoteTaskAdapter } from '../../providers/adapters/remote-task-adapter.js';
import type { BedrockModelCatalog } from '../../providers/llm/bedrock-models.js';
import {
  listProviders,
  registerProviderAdapter,
  registerPullRequestProvider,
} from '../../providers/registries/registry.js';
import {
  createPersonalTokenRoutes,
  parseTokenExpiry,
} from '../../routes/access/personal-token-routes.js';
import { agentStationToolsRouteDeps } from '../../routes/agents/agent-station-tools.js';
import { createAgentToolRoutes } from '../../routes/agents/agent-tools.js';
import { createAgentRoutes } from '../../routes/agents/agents.js';
import {
  agentCatalogReadSeam,
  createEnrichedAgentRoutes,
  runtimeConnectionSummary,
} from '../../routes/agents/enriched-agents.js';
import { createInvokeRoutes } from '../../routes/agents/invoke.js';
import { createAgentMcpPromptRoutes } from '../../routes/agents/mcp-prompts.js';
import { resolveRuntimeAgent } from '../../routes/agents/runtime-agent-resolver.js';
import { createSkillRoutes } from '../../routes/agents/skills.js';
import { createTemplateRoutes } from '../../routes/agents/templates.js';
import { createToolRoutes } from '../../routes/agents/tools.js';
import { createUnattendedGrantRoutes } from '../../routes/agents/unattended-grants-routes.js';
import { createUntrustedContentRoutes } from '../../routes/agents/untrusted-content-routes.js';
import { createBoardRoutes } from '../../routes/board.js';
import { createAgentConversationTitleRoutes } from '../../routes/chat/agent-conversation-title.js';
import { createChatRoutes } from '../../routes/chat/chat.js';
import { createConversationMessageReader } from '../../routes/chat/conversation-message-reader.js';
import {
  conversationReferenceReadDeps,
  createConversationReferenceReadRoutes,
} from '../../routes/chat/conversation-reference-read.js';
import { createConversationWorkSearchRoutes } from '../../routes/chat/conversation-work-search.js';
import {
  conversationSettleAdmission,
  createConversationWorkStateRoutes,
} from '../../routes/chat/conversation-work-state.js';
import {
  createAgentConversationVersionSource,
  createConversationRoutes,
  createGlobalConversationRoutes,
} from '../../routes/chat/conversations.js';
import { createACPRoutes } from '../../routes/connections/acp.js';
import { createACPSignInRoutes } from '../../routes/connections/acp-sign-in.js';
import { createAppHomeRoutes } from '../../routes/connections/app-home.js';
import { createBedrockRoutes } from '../../routes/connections/bedrock.js';
import { createConnectionRoutes } from '../../routes/connections/connections.js';
import {
  createEngineSetupActionsRoutes,
  createInstalling,
} from '../../routes/connections/engine-setup-actions.js';
import { createGitHubToolRoutes } from '../../routes/connections/github-tool.js';
import { createModelsRoutes } from '../../routes/connections/models.js';
import { createProviderRoutes } from '../../routes/connections/providers.js';
import { createConsentNativeRoutes } from '../../routes/consent/consent-native-routes.js';
import { createHomeAuthorityRoutes } from '../../routes/environments/home-authority-routes.js';
import { createPeerChatRoutes } from '../../routes/environments/peer-chat-routes.js';
import { createPeerCredentialRoutes } from '../../routes/environments/peer-credential-routes.js';
import { PeerEnrollmentReview } from '../../routes/environments/peer-enrollment-review.js';
import { createPeerMachineLoadRoutes } from '../../routes/environments/peer-machine-load-routes.js';
import { createPeerReadinessRoutes } from '../../routes/environments/peer-readiness-routes.js';
import {
  createDiffCommentRoutes,
  createDiffCommentsAggregateRoutes,
} from '../../routes/evidence/diff-comments.js';
import { createFlowRunRoutes } from '../../routes/evidence/flow-runs.js';
import { createProposedChangeRoutes } from '../../routes/evidence/proposed-changes.js';
import {
  createReviewEvidenceAggregateRoutes,
  createReviewEvidenceRoutes,
} from '../../routes/evidence/reviews.js';
import { createTaskCodeReviewRoutes } from '../../routes/evidence/task-code-reviews.js';
import { createTrustBundleRoutes } from '../../routes/evidence/trust-bundles.js';
import { createVeritasReadinessRoutes } from '../../routes/evidence/veritas-readiness.js';
import { createWorkflowSidecarRoutes } from '../../routes/evidence/workflow-sidecars.js';
import {
  createExternalSessionHistoryRoutes,
  type ExternalSessionHistoryRouteDeps,
} from '../../routes/external-session-history.js';
import { createFleetInferenceRoutes } from '../../routes/inference/fleet-inference.js';
import { createLocalV1GatewayRoutes } from '../../routes/inference/local-v1-gateway.js';
import { createIntegrationStatusRoutes } from '../../routes/integrations/integration-status-routes.js';
import { createChatMemoryRoutes } from '../../routes/knowledge/chat-memory-routes.js';
import {
  createCrossProjectKnowledgeRoutes,
  createKnowledgeRoutes,
} from '../../routes/knowledge/knowledge.js';
import { createKnowledgeDocumentImportRoutes } from '../../routes/knowledge/knowledge-document-import-routes.js';
import { createKnowledgeIndexRoutes } from '../../routes/knowledge/knowledge-index-routes.js';
import { createKnowledgeRecordRoutes } from '../../routes/knowledge/knowledge-record-routes.js';
import { createKnowledgeSourceRoutes } from '../../routes/knowledge/knowledge-source-routes.js';
import { createKnowledgeStoreRoutes } from '../../routes/knowledge/knowledge-store-routes.js';
import {
  createMemoryRoutes,
  isMemoryRootId,
  MEMORY_PREVIEW_DISABLED,
} from '../../routes/knowledge/memory-routes.js';
import { createNeo4jGraphRoutes } from '../../routes/knowledge/neo4j-graph-routes.js';
import { createStationControlCallerRoutes } from '../../routes/mcp/station-control-caller-route.js';
import { createStationControlExternalClientRoutes } from '../../routes/mcp/station-control-external-client-routes.js';
import {
  createStationControlMcpRoutes,
  STATION_CONTROL_MCP_PATH,
} from '../../routes/mcp/station-control-mcp-route.js';
import { createPersonalLayoutRoutes } from '../../routes/me/personal-layouts.js';
import { createActionOperationRoutes } from '../../routes/operations/action-operations.js';
import { createAgentNotificationRoutes } from '../../routes/operations/agent-notifications.js';
import { createAnalyticsRoutes } from '../../routes/operations/analytics.js';
import {
  automationOperatorProof,
  automationReviewerProof,
  mayReviewAutomation,
} from '../../routes/operations/automation-operator-proof.js';
import { createAutomationRoutes } from '../../routes/operations/automations.js';
import { createFeedbackRoutes } from '../../routes/operations/feedback.js';
import { createInsightsRoutes } from '../../routes/operations/insights.js';
import {
  createMonitoringRoutes,
  type MonitoringDeps,
} from '../../routes/operations/monitoring.js';
import { createNativePushRoutes } from '../../routes/operations/native-push-routes.js';
import {
  createNotificationDeliveryFeedRoutes,
  createNotificationPreferencesRoutes,
} from '../../routes/operations/notification-preferences.js';
import { createNotificationRoutes } from '../../routes/operations/notifications.js';
import { createPushRoutes } from '../../routes/operations/push-routes.js';
import { createIsolatedRepairRoutes } from '../../routes/operations/repairs.js';
import {
  createSchedulerReadProjection,
  createSchedulerRoutes,
} from '../../routes/operations/scheduler.js';
import { createSshEnvironmentRoutes } from '../../routes/operations/ssh-environments.js';
import { createTelemetryRoutes } from '../../routes/operations/telemetry-events.js';
import { createUsageTelemetryDisclosureRoutes } from '../../routes/operations/usage-telemetry-disclosure.js';
import {
  createVoiceRoutes,
  type VoiceTicketMint,
} from '../../routes/operations/voice.js';
import { createOperatorPasskeyHostRoutes } from '../../routes/operator-passkeys/operator-passkey-host-routes.js';
import { createAgentScheduleRoutes } from '../../routes/orchestration/agent-schedule.js';
import { fullAccessGrantForRequest } from '../../routes/orchestration/approval-authority.js';
import { createAttachmentStagingRoutes } from '../../routes/orchestration/attachment-staging.js';
import { createAttachmentRoutes } from '../../routes/orchestration/attachments.js';
import { createAttentionRoutes } from '../../routes/orchestration/attention.js';
import { createAutomationProposalRoutes } from '../../routes/orchestration/automation-proposals.js';
import { createCoordinatorRoutes } from '../../routes/orchestration/coordinator.js';
import { createDeclarePullRequestRoutes } from '../../routes/orchestration/declare-pull-request.js';
import type { DelegationTargetDirectory } from '../../routes/orchestration/dispatch-scope.js';
import {
  createEventRoutes,
  createEventStreamProducer,
} from '../../routes/orchestration/events.js';
import { createLiveActivityRoutes } from '../../routes/orchestration/live-activity.js';
import {
  createMilestoneFeedPersonRoutes,
  servesMilestoneFeed,
} from '../../routes/orchestration/milestone-feed.js';
import { createOperatorStanding } from '../../routes/orchestration/milestone-feed-authority.js';
import { createOperatingStateRoutes } from '../../routes/orchestration/operating-state.js';
import {
  createOrchestrationRoutes,
  isForegroundDispatchHandle,
  isForegroundIndeterminateShape,
  resolveDispatchActor,
} from '../../routes/orchestration/orchestration.js';
import { createProjectMemoryToolRoutes } from '../../routes/orchestration/project-memory-tool-routes.js';
import { createProjectTaskRoomRoutes } from '../../routes/orchestration/project-task-rooms.js';
import { createReactiveWatchRoutes } from '../../routes/orchestration/reactive-watches.js';
import { createRunRoutes } from '../../routes/orchestration/runs.js';
import {
  createSessionAgentControlRoutes,
  createSessionPersonWaitRoutes,
  createSessionTurnWaiter,
} from '../../routes/orchestration/session-agent-control.js';
import { createSessionEngineModeRoutes } from '../../routes/orchestration/session-engine-mode.js';
import { createSessionGoalRoutes } from '../../routes/orchestration/session-goals.js';
import {
  createSessionPersonActivityRoutes,
  createSessionProjectActivityRoutes,
  personSessionScope,
} from '../../routes/orchestration/session-project-activity.js';
import { createSessionWorkClaimRoutes } from '../../routes/orchestration/session-work-claims.js';
import { createStandingAgentRoutes } from '../../routes/orchestration/standing-agents.js';
import { createTaskBenchmarkReplayRoutes } from '../../routes/orchestration/task-benchmark-replay-routes.js';
import { createTaskBenchmarkRoutes } from '../../routes/orchestration/task-benchmark-routes.js';
import { createTaskBriefRoutes } from '../../routes/orchestration/task-brief.js';
import { createTaskLearningRoutes } from '../../routes/orchestration/task-learning.js';
import { createTaskMemoryRoutes } from '../../routes/orchestration/task-memory.js';
import { createTaskOutputRoutes } from '../../routes/orchestration/task-outputs.js';
import { createTaskRelationshipRoutes } from '../../routes/orchestration/task-relationships.js';
import { createTaskResumeRoutes } from '../../routes/orchestration/task-resume.js';
import { createTaskReviewRoutes } from '../../routes/orchestration/task-review.js';
import { createTaskReviewStationControlRoutes } from '../../routes/orchestration/task-review-station-control.js';
import { sharedTaskHttp } from '../../routes/orchestration/task-room-shared-http.js';
import { createTaskWriteBackRoutes } from '../../routes/orchestration/task-write-back.js';
import {
  createTaskRoutes,
  keptRowsForTaskSession,
} from '../../routes/orchestration/tasks.js';
import {
  createAgentTerminalRunRoutes,
  createTerminalRunRoutes,
  TERMINAL_RUN_OUTPUT_PAGE_BYTES,
} from '../../routes/orchestration/terminal-runs.js';
import { WORK_CLAIM_MAX_ACTIVE_PER_SESSION } from '../../routes/orchestration/work-claim-limits.js';
import { createWorkItemRoutes } from '../../routes/orchestration/work-items.js';
import { createWorkspacePaneHostActionRoutes } from '../../routes/orchestration/workspace-pane-host-actions.js';
import { createWorktreeOutputSettlementRoutes } from '../../routes/orchestration/worktree-output-settlement.js';
import { createPluginDraftRoutes } from '../../routes/plugins/plugin-draft-routes.js';
import { createPluginEventRelayGate } from '../../routes/plugins/plugin-identity-enumeration.js';
import { createPluginProposalRoutes } from '../../routes/plugins/plugin-proposal-routes.js';
import { createPluginSourceStatusRoutes } from '../../routes/plugins/plugin-source-status-routes.js';
import { createPluginRoutes } from '../../routes/plugins/plugins.js';
import { createRegistryRoutes } from '../../routes/plugins/registry.js';
import { createFocusPresenceRoutes } from '../../routes/presence/focus-presence-routes.js';
import { createCodingRoutes } from '../../routes/projects/coding.js';
import { createFleetPlacementRoutes } from '../../routes/projects/fleet-placement-routes.js';
import { createFsRoutes } from '../../routes/projects/fs.js';
import { createWorkflowRoutes } from '../../routes/projects/layouts.js';
import { createProjectLearningReviewRoutes } from '../../routes/projects/learning-review-routes.js';
import { createOpenFactoryRunRoutes } from '../../routes/projects/open-factory-run-routes.js';
import { createPluginPublishRoutes } from '../../routes/projects/plugin-publish-routes.js';
import { createPluginScaffoldRoutes } from '../../routes/projects/plugin-scaffold-routes.js';
import {
  createProjectContributionRoutes,
  delegationContributionQueryAuthorized,
} from '../../routes/projects/project-contribution-routes.js';
import {
  createProjectLibraryRoutes,
  createSessionProjectLibraryRoutes,
} from '../../routes/projects/project-library-routes.js';
import { createProjectMemoryRoutes } from '../../routes/projects/project-memory-routes.js';
import { createProjectOpenFactoryRoutes } from '../../routes/projects/project-open-factory-routes.js';
import { createProjectS3SourceRoutes } from '../../routes/projects/project-s3-source-routes.js';
import { createProjectWorkingConfigurationRoutes } from '../../routes/projects/project-working-configuration-routes.js';
import { createProjectWorktreeRoutes } from '../../routes/projects/project-worktree-routes.js';
import {
  createProjectCatalogueReader,
  createProjectRoutes,
  type ProjectResolutionRouteDeps,
} from '../../routes/projects/projects.js';
import {
  createTerminalHistoryRoutes,
  createTerminalSessionRoutes,
} from '../../routes/projects/terminal-session-routes.js';
import { createUICommandRoutes } from '../../routes/projects/ui-commands.js';
import { createConversationPullRequestLinkRoutes } from '../../routes/pull-requests/conversation-pull-request-links.js';
import { createPullRequestFeedbackRoutes } from '../../routes/pull-requests/pull-request-feedback.js';
import { createPullRequestRoutes } from '../../routes/pull-requests/pull-request-routes.js';
import { createReadMarkerRoutes } from '../../routes/read-markers/read-marker-routes.js';
import { createRemoteTaskEngineRoutes } from '../../routes/remote-task-engines/remote-task-engine-routes.js';
import { createSearchRoutes } from '../../routes/search.js';
import { createSecretBindingRoutes } from '../../routes/secret-bindings.js';
import { createSetupImportRoutes } from '../../routes/setup-imports.js';
import {
  createAnswerShareRoutes,
  createAnswerShareViewBudget,
  handleAnswerShareView,
} from '../../routes/share/answer-share-routes.js';
import { createSpatialBoardRoutes } from '../../routes/spatial-board.js';
import { createStarterWorkRoutes } from '../../routes/starter-work.js';
import {
  createAuthRoutes,
  createUserRoutes,
  getCachedUser,
} from '../../routes/system/auth.js';
import { createBootRoutes } from '../../routes/system/boot.js';
import { createBrandingRoutes } from '../../routes/system/branding.js';
import type { BuildProvenanceSnapshot } from '../../routes/system/build-provenance.js';
import {
  createConfigProjectReader,
  createConfigRoutes,
} from '../../routes/system/config.js';
import { createDiagnosticsRoutes } from '../../routes/system/diagnostics.js';
import { createFeaturePreviewRoutes } from '../../routes/system/feature-previews.js';
import { createLinkedConversationHistoryRoutes } from '../../routes/system/linked-conversation-history.js';
import { createManagedPolicyRoutes } from '../../routes/system/managed-policy-routes.js';
import { createNativeDeviceProofBindingRoutes } from '../../routes/system/native-device-proof-binding-routes.js';
import { createNativeDeviceProofSelfReceiptRoutes } from '../../routes/system/native-device-proof-self-receipt-routes.js';
import { createSettingsRegistryRoutes } from '../../routes/system/settings-registry.js';
import { createSystemRoutes } from '../../routes/system/system.js';
import { resolveThisServerProvenance } from '../../routes/system/system-update-routes.js';
import { createTelemetryProducerRoutes } from '../../routes/telemetry-producers.js';
import { createInboundWebhookRoutes } from '../../routes/webhooks/inbound-webhooks.js';
import { createWebhookTurnStarter } from '../../routes/webhooks/webhook-turn-starter.js';
import { launchesCommand } from '../../routes/working-directory-authority.js';
import {
  ALLOWED_ADDRESS_LIMIT,
  type AllowedAddressStore,
  allowedAddressStoreFor,
  parseAllowedAddress,
} from '../../security/allowed-addresses.js';
import { BoundedAttemptBudget } from '../../security/bounded-attempt-budget.js';
import { bindFullAccessRefusalIdentity } from '../../security/full-access-refusal.js';
import { webhookAutomationsAllowedByManagedPolicy } from '../../security/managed-capability-limits.js';
import { engineAllowedByManagedPolicy } from '../../security/managed-engine-limits.js';
import { NativeDeviceRequestAuthority } from '../../security/native-device-request-authority.js';
import { isDefinitelyOffBox } from '../../security/off-box-peer.js';
import { isOperatorOwnProof } from '../../security/operator-own-proof.js';
import { outsideAgentConsentStore } from '../../security/outside-agent-release-guard.js';
import {
  PairingFailureLimiter,
  type PairingFailureState,
} from '../../security/pairing-failure-limiter.js';
import {
  credentialAuthorizedForScope,
  PAIRING_WS_SCOPES,
  refusedOnWebSocket,
} from '../../security/pairing-route-scopes.js';
import { runtimeRemoteStationReadAuthority } from '../../security/remote-station-read-authority.js';
import {
  attestedBrowserVisibleHost,
  attestedProxyPeerAddress,
  classifyDirectDeviceActivityPeer,
  classifyRuntimePeer,
  getRuntimeAuthenticatedRequestPrincipal,
  getRuntimeNativeDeviceProofPrincipal,
  hasOwnerDeviceStanding,
  installRequestAccountSignedIn,
  isBoundRuntimeOwner,
  isLoopbackAuthority,
  isRuntimeRequestPrincipalCurrent,
  logRuntimeSecurityAudit,
  parseStrictBearer,
  RUNTIME_CREDENTIAL_AUTHORITY_VAR,
  type RuntimeCallerRequest,
  type RuntimeDeviceActivityClassifierContext,
  type RuntimeSecurityAuditRecord,
  requestAccountSignedIn,
  requestDevicePersonChanged,
  resolveClientOriginForRequest,
  resolveInboundDelegationDeviceForRequest,
  resolveInboundDeviceKindForRequest,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../security/runtime-request-security.js';
import { SecurityAuditLog } from '../../security/security-audit-log.js';
import {
  createStationOriginPolicy,
  describeFixedStationOrigins,
  type StationOriginPolicy,
  stationOriginPolicy,
} from '../../security/station-browser-origins.js';
import { StationRefusals } from '../../security/station-refusals.js';
import { runAsStationServer } from '../../security/station-server-scope.js';
import {
  deviceBoundPrincipal,
  principalForDeviceBinding,
  unconfirmedDevicePrincipal,
} from '../../services/access/device-binding-principal.js';
import {
  isPersonalTokenSecret,
  PersonalTokenUnavailableError,
} from '../../services/access/personal-token-store.js';
import { StationGroupsError } from '../../services/access/station-groups-service.js';
import type { ACPManager } from '../../services/acp/acp-bridge.js';
import { AGENT_TERMINAL_UNBOUND_PROJECT } from '../../services/acp/acp-session-terminals.js';
import {
  ENGINE_SIGN_IN_TERMINAL_SCOPE,
  EngineSignInService,
  registerEngineSignIn,
} from '../../services/acp/engine-sign-in.js';
import { createPublicAgentRegistrySource } from '../../services/acp/public-agent-registry.js';
import type { AgentService } from '../../services/agents/agent-service.js';
import { runtimeAgentKey } from '../../services/agents/runtime-agent-identity.js';
import type { SkillService } from '../../services/agents/skill-service.js';
import {
  principalKey,
  UnattendedGrantStore,
} from '../../services/agents/unattended-grant-store.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { createAutomationChatHold } from '../../services/automation/automation-chat-hold.js';
import {
  projectAutomationEpisode,
  readAutomationTaskProjection,
  retryAutomationEpisode,
} from '../../services/automation/automation-operator.js';
import { BoardStore } from '../../services/board/board-store.js';
import { CheckpointIndexStore } from '../../services/checkpoints/checkpoint-index-store.js';
import { listThreadRecordsWithObjectStatus } from '../../services/checkpoints/checkpoint-read.js';
import { CheckpointRefStore } from '../../services/checkpoints/checkpoint-ref-store.js';
import { CheckpointRestoreService } from '../../services/checkpoints/checkpoint-restore.js';
import {
  CHECKPOINT_MUTATION_LOCK,
  CheckpointRetentionService,
} from '../../services/checkpoints/checkpoint-retention.js';
import {
  createThreadWorkingDirectoryResolver,
  TurnCheckpointCaptureCoordinator,
  wireTurnCheckpointCaptureWhenEnabled,
} from '../../services/checkpoints/turn-checkpoint-capture.js';
import { TurnPatchComments } from '../../services/checkpoints/turn-patch-comments.js';
import { appHomeActive } from '../../services/connections/connection-env.js';
import type { ConnectionService } from '../../services/connections/connection-service.js';
import { lanDiscoveryFor } from '../../services/connections/lan-discovery.js';
import { NO_ENGINE_CHECKS } from '../../services/connections/no-engine-checks.js';
import { pinnedHostListenerFor } from '../../services/connections/pinned-host-listener.js';
import type { ProviderService } from '../../services/connections/provider-service.js';
import { createStationRoutesResolver } from '../../services/connections/station-routes.js';
import { createTailscaleRunner } from '../../services/connections/tailscale-serve-exposure.js';
import type { ConsentChannelService } from '../../services/consent/consent-channel.js';
import type { DiscordGatewayService } from '../../services/discord/discord-gateway-service.js';
import { engineHostAuth } from '../../services/engine-host-auth/service.js';
import {
  ANSWER_ASSESSMENT_UPDATED_EVENT,
  AnswerAssessmentModule,
} from '../../services/evidence/answer-assessment-module.js';
import {
  ANSWER_NARRATIVE_UPDATED_EVENT,
  AnswerNarrativeBindingModule,
} from '../../services/evidence/answer-narrative-binding-module.js';
import { AssignmentClaimService } from '../../services/evidence/assignment-claim-service.js';
import { createExactAnswerBasisModule } from '../../services/evidence/exact-answer-basis-module.js';
import { FlowAgentsRetainedNarrativeOwner } from '../../services/evidence/flow-agents-retained-narrative-owner.js';
import { FlowReviewEvidenceAttachment } from '../../services/evidence/flow-review-evidence-attachment.js';
import { GitReviewWorkspaceSource } from '../../services/evidence/git-review-workspace-source.js';
import {
  STATION_ARTIFACT_ROOTS,
  STATION_LEGACY_ROOTS,
} from '../../services/evidence/local-artifact-paths.js';
import { OrchestrationReviewExecutor } from '../../services/evidence/orchestration-review-executor.js';
import { RepoMapReviewSelection } from '../../services/evidence/repo-map-review-selection.js';
import { ReviewEvidenceModule } from '../../services/evidence/review-evidence-module.js';
import { FileReviewReceiptStore } from '../../services/evidence/review-receipt-store.js';
import { ReviewedSourceBasisResolver } from '../../services/evidence/reviewed-source-basis-resolver.js';
import {
  CanonicalProjectTrustReportReader,
  canonicalOwnedAnchor,
  PERSONAL_PROJECT_TRUST_CAPABILITY,
  TaskAnswerSupportModule,
  TaskAnswerSupportStore,
} from '../../services/evidence/task-answer-support-module.js';
import {
  TaskCodeReviewError,
  TaskCodeReviewModule,
} from '../../services/evidence/task-code-review-module.js';
import { TrustBundleService } from '../../services/evidence/trust-bundle-service.js';
import { VeritasReadinessService } from '../../services/evidence/veritas-readiness-service.js';
import { WorkflowSidecarService } from '../../services/evidence/workflow-sidecar-service.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import type { FeedbackService } from '../../services/feedback/feedback-service.js';
import { createFeedbackRatingTarget } from '../../services/feedback/feedback-target.js';
import { FlowMcpUiEvidenceBridge } from '../../services/flow/flow-mcp-ui-evidence-bridge.js';
import { FlowReadinessBridge } from '../../services/flow/flow-readiness-bridge.js';
import { FlowRunService } from '../../services/flow/flow-run-service.js';
import {
  FileStationSurveyReviewSessionStore,
  SurveyFlowReviewService,
} from '../../services/flow/survey-flow-review-service.js';
import {
  connectedAccountOwnerId,
  connectedAccountOwnerIdForTurnAccount,
} from '../../services/identity/connected-account-owner.js';
import { identifyIngress } from '../../services/identity/identity-source.js';
import {
  isOperatorOwner,
  sameOwner,
} from '../../services/identity/operator-owner.js';
import type { OperatorPasskeyEnrollmentService } from '../../services/identity/operator-passkey-enrollment.js';
import {
  heldToProjectRoles,
  isOperatorPrincipal,
  principalKind,
} from '../../services/identity/principal-kinds.js';
import {
  LOCAL_OPERATOR_PRINCIPAL_ID,
  PrincipalUnresolvedError,
  resolvePrincipal as resolveStationPrincipal,
} from '../../services/identity/principal-resolver.js';
import { FleetInferenceService } from '../../services/inference/fleet-inference-service.js';
import { FleetServeReceiptLog } from '../../services/inference/fleet-serve-receipt-log.js';
import { LocalV1Gateway } from '../../services/inference/local-v1-gateway.js';
import { DiagnosticsService } from '../../services/infra/diagnostics-service.js';
import { createMachineLoadProbe } from '../../services/infra/machine-load.js';
import { OperatingStateService } from '../../services/infra/operating-state-service.js';
import { createServerLogReader } from '../../services/infra/server-log-reader.js';
import { createStationStorageProbe } from '../../services/infra/station-storage.js';
import {
  createStorageReport,
  scheduleStorageSamples,
} from '../../services/infra/storage-report.js';
import { TroubleshootService } from '../../services/infra/troubleshoot-service.js';
import {
  createIntegrationStatusProbes,
  createIntegrationStatusReader,
} from '../../services/integrations/integration-status-service.js';
import { StationKitObservabilityHost } from '../../services/kits/kit-observability-host.js';
import { StationKitObservabilityRegistry } from '../../services/kits/kit-observability-registry.js';
import { delegatedKnowledge } from '../../services/knowledge/delegated-knowledge.js';
import {
  KnowledgeDocumentImportError,
  KnowledgeDocumentImportService,
} from '../../services/knowledge/knowledge-document-import-service.js';
import type { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
import { ownedLayoutStore } from '../../services/layouts/personal-layout-service.js';
import type { AgentActivityPublisher } from '../../services/notifications/agent-activity-publisher.js';
import {
  AgentNotificationGate,
  agentNotificationSessionContext,
  scheduleAgentNotificationVia,
} from '../../services/notifications/agent-notification-gate.js';
import type { NotificationDeliveryRouter } from '../../services/notifications/delivery/router.js';
import type {
  AutomationRunRef,
  NotificationService,
} from '../../services/notifications/notification-service.js';
import type { WebPushService } from '../../services/notifications/web-push-service.js';
import type { OperationalEventPublisher } from '../../services/operational-events/operational-event-outbox.js';
import { actionOperationActorForRequest } from '../../services/operations/action-operation-authority.js';
import type { ActionOperationService } from '../../services/operations/action-operation-service.js';
import { AttachmentStagingService } from '../../services/orchestration/attachment-staging-service.js';
import { recoverCompletedTaskDispatches } from '../../services/orchestration/completed-task-dispatch-recovery.js';
import {
  conversationAcknowledgementKey,
  FileConversationAcknowledgementStore,
  ownerDevicePredicate,
  PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
} from '../../services/orchestration/conversation-acknowledgement-store.js';
import {
  createSenderReopen,
  wireConversationResolutionReopen,
} from '../../services/orchestration/conversation-resolution-reopen.js';
import { startConversationRetention } from '../../services/orchestration/conversation-retention-job.js';
import {
  createSettleWhenMerged,
  settleWhenMergedPreviewsOn,
} from '../../services/orchestration/conversation-settle-when-merged.js';
import { ConversationWorkStateStore } from '../../services/orchestration/conversation-work-state-store.js';
import {
  type CoordinatorWakeDelivery,
  coordinatorDeliveryPorts,
  readCoordinatorDelivery,
  wireCoordinatorWakes,
} from '../../services/orchestration/coordinator-session.js';
import {
  type DelegationAttemptClaimStore,
  delegationAttemptClaimKey,
  projectDelegationAttemptClaim,
} from '../../services/orchestration/delegation-attempt-claim-store.js';
import {
  createDelegationResultSteerPort,
  DELEGATION_RESULT_CLIENT_ORIGIN,
  DelegationResultDelivery,
  openDelegationRequests,
  PARENT_LIFETIME_METHODS,
  readRemoteDelegatedSettlement,
  resolveDelegatedStartDeadlineMs,
} from '../../services/orchestration/delegation-result-delivery.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import { memoryContinuationForInbox } from '../../services/orchestration/memory-exhaustion-continuation.js';
import { readOrbitReceipt } from '../../services/orchestration/orbit-receipt.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { OrchestrationStreamPresence } from '../../services/orchestration/orchestration-stream-presence.js';
import { PeerDelegationRecovery } from '../../services/orchestration/peer-delegation-recovery.js';
import { ProjectTaskRoomRevisionEvidenceBridge } from '../../services/orchestration/project-task-room-revision-evidence-bridge.js';
import { ProjectTaskRoomRuntime } from '../../services/orchestration/project-task-room-runtime.js';
import { RestartContinuation } from '../../services/orchestration/restart-continuation.js';
import { RunService } from '../../services/orchestration/run-service.js';
import { createSessionInventoryAppReadModule } from '../../services/orchestration/session-inventory-app-read-module.js';
import { createSessionInventoryModule } from '../../services/orchestration/session-inventory-module.js';
import {
  ACTIVE_TURN_FOLD_METHODS,
  projectSessionLifecycle,
} from '../../services/orchestration/session-lifecycle-service.js';
import {
  notificationChatTitle,
  sessionSenderIdentity,
} from '../../services/orchestration/session-sender-identity.js';
import { createSessionWorkItemModule } from '../../services/orchestration/session-work-item-module.js';
import { inspectStandingAgentPeer } from '../../services/orchestration/standing-agent-peer.js';
import {
  StandingAgentError,
  StandingAgentsService,
  standingAgentHomeProject,
  standingAgentRoutineTurnKey,
  standingAgentSetupMessage,
} from '../../services/orchestration/standing-agents-service.js';
import { STATION_FRAMED_TURN_CLIENT_ORIGIN } from '../../services/orchestration/station-turn-handoff.js';
import {
  createTaskLeadReader,
  TaskQuestionWake,
  type TaskQuestionWakePorts,
  taskLeadPlacementCurrent,
} from '../../services/orchestration/task-question-wake.js';
import { TaskReviewLeadReader } from '../../services/orchestration/task-review-lead.js';
import { TaskReviewSend } from '../../services/orchestration/task-review-send.js';
import {
  inboxEntryClientOrigin,
  ThreadInboxDelivery,
} from '../../services/orchestration/thread-inbox.js';
import { resolveWorkspaceIdentity } from '../../services/orchestration/workspace-identity.js';
import { MachineLoadSharing } from '../../services/peers/machine-load-sharing.js';
import { pairedStationImportCaller } from '../../services/peers/peer-conversation-handoff.js';
import { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import { PeerEnrollmentService } from '../../services/peers/peer-enrollment-service.js';
import { PeerMachineFactsService } from '../../services/peers/peer-machine-facts-service.js';
import { PeerMachineLoadService } from '../../services/peers/peer-machine-load-service.js';
import { PeerReadinessService } from '../../services/peers/peer-readiness-service.js';
import { agentPluginServerId } from '../../services/plugins/agent-plugin-loader.js';
import { DistributionProfileService } from '../../services/plugins/distribution-profile-service.js';
import { IntegrationIconAssets } from '../../services/plugins/integration-icon-assets.js';
import type { MCPService } from '../../services/plugins/mcp-service.js';
import {
  isMcpUiRenderRevoked,
  setMcpUiRenderAllowed,
} from '../../services/plugins/mcp-ui-permissions.js';
import { gateMediatedMcpCall } from '../../services/plugins/mediated-untrusted-content-gate.js';
import type { PluginBrowserRecovery } from '../../services/plugins/plugin-browser-recovery.js';
import { createPluginCommandRequirementResolver } from '../../services/plugins/plugin-command-effect-admission.js';
import { PluginDraftService } from '../../services/plugins/plugin-draft-service.js';
import type { PluginInstallationHost } from '../../services/plugins/plugin-installation-service.js';
import { PluginLifecycleProposalService } from '../../services/plugins/plugin-lifecycle-proposals.js';
import type { PluginOperationalContributions } from '../../services/plugins/plugin-operational-contributions.js';
import { PluginVisibilityService } from '../../services/plugins/plugin-visibility-service.js';
import { createLocalRegistryTrustPolicyAuthority } from '../../services/plugins/registry-trust-policy.js';
import { sharedUntrustedContentLedger } from '../../services/plugins/untrusted-content-policy.js';
import { FocusPresence } from '../../services/presence/focus-presence.js';
import type { AttentionProjectionService } from '../../services/projects/attention-projection.js';
import { readCheckoutRemotes } from '../../services/projects/checkout-remote-reader.js';
import { DiffCommentService } from '../../services/projects/diff-comment-service.js';
import type { FileTreeService } from '../../services/projects/file-tree-service.js';
import { compareFleetPlacement } from '../../services/projects/fleet-placement.js';
import type { LayoutService } from '../../services/projects/layout-service.js';
import { ProjectBindingsStore } from '../../services/projects/project-binding-store.js';
import { ProjectContributionService } from '../../services/projects/project-contribution-service.js';
import { createProjectKeptWorktreeReader } from '../../services/projects/project-kept-worktrees.js';
import { localProjectIdFor } from '../../services/projects/project-local-id.js';
import { ProjectManifestStore } from '../../services/projects/project-manifest-store.js';
import { chatOwnerMayReadProjectMemory } from '../../services/projects/project-memory-audience.js';
import { ProjectResourceResolver } from '../../services/projects/project-resource-resolver.js';
import {
  ProjectS3SourceError,
  ProjectS3Sources,
  projectS3SourcesEnabled,
} from '../../services/projects/project-s3-sources.js';
import type { ProjectService } from '../../services/projects/project-service.js';
import { resolveProjectWorkspacePath } from '../../services/projects/project-workspace-path.js';
import { createProjectWorktreeSizer } from '../../services/projects/project-worktree-sizes.js';
import type { ProposedChangeService } from '../../services/projects/proposed-change-service.js';
import type { RepositoryAcquisitionService } from '../../services/projects/repository-acquisition-service.js';
import { orchestrationSessionWorkspaceDirectory } from '../../services/projects/session-workspace-directory.js';
import { createSharedTaskPresence } from '../../services/projects/shared-task-presence.js';
import { createTaskBasisAppReadModule } from '../../services/projects/task-basis-app-read-module.js';
import type { StationBasisCompositionInvariantError } from '../../services/projects/task-basis-module.js';
import { createTaskBasisRuntimeComposition } from '../../services/projects/task-basis-runtime-composition.js';
import { composeTaskBriefSource } from '../../services/projects/task-brief-source.js';
import { createTaskCloseOut } from '../../services/projects/task-close-out.js';
import type { TaskDispatcher } from '../../services/projects/task-dispatcher.js';
import type { TaskGraphService } from '../../services/projects/task-graph-service.js';
import { verifyTaskReviewEvidence } from '../../services/projects/task-review-evidence.js';
import { TaskReviewModule } from '../../services/projects/task-review-module.js';
import { createSharedTaskHost } from '../../services/projects/task-room-shared-host.js';
import {
  busyTaskReader,
  TaskRoomWorkModule,
  type TaskRoomWorkScope,
} from '../../services/projects/task-room-work-module.js';
import { createTaskGateEvaluationReferenceReadAdapter } from '../../services/projects/task-tool-result-reference-read-adapter.js';
import { createTrackerWork } from '../../services/projects/tracker-work.js';
import { WorkItemProviderService } from '../../services/projects/work-item-provider-service.js';
import type { WorktreeOutputSettlementService } from '../../services/projects/worktree-output-settlement-service.js';
import type { WorktreeProvisioningService } from '../../services/projects/worktree-provisioning-service.js';
import { declaredPullRequestsForConversation } from '../../services/pull-requests/conversation-declared-pull-requests.js';
import { ConversationPullRequestLinkStore } from '../../services/pull-requests/conversation-pull-request-link-store.js';
import { GitHubPullRequestProvider } from '../../services/pull-requests/github-pull-request-provider.js';
import { GitLabPullRequestProvider } from '../../services/pull-requests/gitlab-pull-request-provider.js';
import { PullRequestRepositoryContextResolver } from '../../services/pull-requests/pull-request-repository-context-resolver.js';
import {
  ReadMarkerService,
  readMarkerPersonKey,
} from '../../services/read-markers/read-marker-service.js';
import { FileReadMarkerStore } from '../../services/read-markers/read-marker-store.js';
import { upgradeReadMarkerStore } from '../../services/read-markers/read-marker-upgrade.js';
import {
  projectRoomVersionSource,
  taskRoomVersionSource,
} from '../../services/read-markers/room-version-sources.js';
import { createRemoteStationForwarder } from '../../services/remote-stations/remote-station-forwarder.js';
import { adoptRemoteTaskEngineWhenReady } from '../../services/remote-task-engines/adoption.js';
import { RemoteTaskCredentials } from '../../services/remote-task-engines/credentials.js';
import { resolveRemoteTaskRepository } from '../../services/remote-task-engines/repository.js';
import { RemoteTaskEngineService } from '../../services/remote-task-engines/service.js';
import { RemoteTaskTracker } from '../../services/remote-task-engines/tracker.js';
import {
  conversationAutomationsFrom,
  dedicatedConversationOwnersFrom,
  readStoredPersonWait,
  readStoredScheduledTurnTerminal,
  ScheduledConversationRuns,
  scheduledRunPlacementRefusal,
} from '../../services/scheduling/scheduled-conversation-runs.js';
import { workspaceOfSchedule } from '../../services/scheduling/scheduler-ledger.js';
import type { SchedulerService } from '../../services/scheduling/scheduler-service.js';
import type {
  IntegrationSecretResolver,
  SecretBindingAdministration,
  SecretBindingIntegrationAdministration,
} from '../../services/secrets/secret-binding-administration.js';
import { ServerUpdateCoordinator } from '../../services/server-update/server-update-coordinator.js';
import { createConversationIntentSummaryEvidenceCatalog } from '../../services/session-summary/conversation-intent-summary-source.js';
import { ExistingAgentSetupImportModule } from '../../services/setup/existing-agent-setup-import.js';
import { SetupBundleService } from '../../services/setup-bundle/setup-bundle-service.js';
import {
  AnswerShareService,
  NO_CHANNEL_LOG_OBSERVER,
} from '../../services/share/answer-share-service.js';
import { AnswerShareStore } from '../../services/share/answer-share-store.js';
import { createSpatialBoardOwnerResolver } from '../../services/spatial-board/spatial-board-owner-resolver.js';
import { SpatialBoardStore } from '../../services/spatial-board/spatial-board-store.js';
import { ClientConnectionPresence } from '../../services/ssh/client-connection-presence.js';
import {
  type DeviceAccessApproval,
  DevicePairingError,
  type DevicePairingService,
  deviceNameFromUserAgent,
  isProtectedPairingPromotionScope,
  type PairingApproval,
  type PairingRequesterPosition,
} from '../../services/ssh/device-pairing-service.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import {
  type NativeDeviceProofBindingService,
  NativeDeviceProofOperatorAuthority,
} from '../../services/ssh/native-device-proof-binding-service.js';
import { runtimeRemoteMessageSearch } from '../../services/ssh/remote-session-reader.js';
import type { SshEnvironmentService } from '../../services/ssh/ssh-environment-service.js';
import {
  createStarterOwnerAdapter,
  type StarterOwnerAdapter,
} from '../../services/starter-work/starter-owner-adapter.js';
import {
  StarterRegistry,
  type StarterScheduledCheckOwner,
} from '../../services/starter-work/starter-registry.js';
import { createStarterSessionOwner } from '../../services/starter-work/starter-session-owner.js';
import { StarterWorkModule } from '../../services/starter-work/starter-work-module.js';
import { publicIngressOriginResolver } from '../../services/tailscale/public-ingress-origin.js';
import { TelemetryLocalState } from '../../services/telemetry-local-state.js';
import {
  admittedTelemetryProducer,
  TelemetryProducerStore,
} from '../../services/telemetry-producers/telemetry-producer-store.js';
import { createTerminalShellHost } from '../../services/terminal/supervisor-shell-host.js';
import { resolveTerminalCommandLaunch } from '../../services/terminal/terminal-command-programs.js';
import {
  registerTerminalGateway,
  TerminalGateway,
} from '../../services/terminal/terminal-gateway.js';
import { TerminalJournalPrivacy } from '../../services/terminal/terminal-journal-privacy.js';
import {
  defaultTerminalJournalDirectory,
  resolveTerminalRetention,
} from '../../services/terminal/terminal-retention.js';
import { TerminalRunRequests } from '../../services/terminal/terminal-runs.js';
import {
  confineTerminalDirectory,
  ENGINE_INSTALL_PROJECT_ID,
  TerminalSessionRefusal,
  TerminalSessions,
} from '../../services/terminal/terminal-sessions.js';
import { TerminalTickets } from '../../services/terminal/terminal-tickets.js';
import {
  TelemetryConsentRecoveryPendingError,
  type UsageTelemetryService,
} from '../../services/usage-telemetry-service.js';
import { InboundWebhookAuthorizationService } from '../../services/webhooks/inbound-webhook-authorization.js';
import { InboundWebhookConfigurationStore } from '../../services/webhooks/inbound-webhook-store.js';
import { FlowAgentsWorkItemProvider } from '../../services/work-item-providers/flow-agents-work-item-provider.js';
import {
  GitHubWorkItemObserver,
  type WorkItemObserver,
} from '../../services/work-item-providers/github-work-item-observer.js';
import { LocalWorkItemProvider } from '../../services/work-item-providers/local-work-item-provider.js';
import type { TaskFollowUpStoreHolder } from '../../services/work-item-providers/task-follow-up-store.js';
import type { TaskFollowUpWake } from '../../services/work-item-providers/task-follow-up-wake.js';
import {
  checkpointCaptureOps,
  clientCompatHandshakes,
  connectedClientPresenceOps,
  devicePairingRequests,
  deviceSessionExchanges,
  operatorCredentialDeviceAdminUses,
  reviewEvidenceDuration,
  reviewEvidenceOperations,
} from '../../telemetry/metrics.js';
import { reconfigureOtelTelemetryDelivery } from '../../telemetry-delivery-state.js';
import {
  buildStationBasisProjectionToolResult,
  buildStationBasisUnavailableToolResult,
  parseStationBasisToolInput,
  STATION_BASIS_MCP_SERVER_ID,
  STATION_BASIS_MCP_TOOL_NAME,
} from '../../tools/station-control-basis-tools.js';
import {
  continueDelegatedTask,
  continueExecutionTargetMessage,
  delegatedTaskReason,
  delegateTask,
  discoverDelegationOptions,
  executeExecutionTargetMessage,
  handoffExecutionTargetMessage,
  inspectRemoteDelegationAttempt,
  interruptDelegatedTask,
  listDelegatedTasks,
  observeDelegatedTask,
  observeDelegatedTaskEvents,
  observeRemoteDelegatedChild,
  refreshPeerDelegationActivity,
  respondToDelegatedTaskRequest,
} from '../../tools/station-control-delegation.js';
import { stationControlScopeRefusal } from '../../tools/station-control-policy.js';
import { INTERNAL_CONTROL_CALLER_BINDING_HEADER } from '../../tools/station-control-shared.js';
import {
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import {
  outwardTransportFailure,
  sanitizedTransportError,
} from '../../utils/outward-error.js';
import { expandTilde, safeHomeDirectory } from '../../utils/paths.js';
import { createWorktreeFilesystemBudget } from '../../utils/worktree-fs-budget.js';
import {
  createRequestDelegationResolver,
  type RequestDelegationSources,
} from '../agents/request-delegation.js';
import {
  bindAutomationStepsPreview,
  bindGitHubAutomationActionsPreview,
  type createAutomationActionsRuntime,
} from '../automation-actions-runtime.js';
import {
  accountBoundProjectRouteMayPass,
  installAccountBoundDeviceGate,
  installPersonGate,
  isAdmittedAccountBoundRequest,
  isSharedTaskAgentHttpLeaf,
  isTaskRelationshipHttpLeaf,
  isTaskRoomHttpLeaf,
  personAtPublicAddress,
  STATION_OWNER_ONLY_DEVICE_WAITING,
} from '../bootstrap/account-bound-device-gate.js';
import {
  accountMemberCaller,
  agentAudienceForMemberCaller,
  agentOwnerMemberCaller,
  asMainCaller,
  type MemberCallerRequestFacts,
} from '../bootstrap/account-member-caller.js';
import {
  type AgentAudienceGateDeps,
  agentCatalogForCaller,
  installAgentAudienceGate,
  memberApprovalGuard,
} from '../bootstrap/agent-audience-gate.js';
import { endReadsOnPersonChange } from '../bootstrap/device-person-reads.js';
import {
  createFreshOrchestrationRequestPrincipalResolver,
  createOrchestrationRequestPrincipalResolver,
} from '../bootstrap/orchestration-request-principal.js';
import {
  createPersonalHomeAuthorityDatabase,
  HOME_AUTHORITY_DATABASE_ENV,
} from '../bootstrap/personal-home-authority-database.js';
import { installPlannedStreamEnd } from '../bootstrap/planned-stream-end.js';
import {
  configureRuntimeHttp,
  deviceSessionCookieName,
  installStationEnvelopeMarker,
  parseDeviceSessionCookie,
} from '../bootstrap/runtime-http.js';
import {
  createHostedTenantMiddleware,
  createPersonalRuntimeRequestGuard,
  currentTenantExecutionContext,
  getTenantRequestContext,
  isHostedTenantExecutionRequired,
  loadHostedTenantRegistryFromEnvironment,
  tenantExecutionContextForRequest,
} from '../bootstrap/runtime-tenant-context.js';
import {
  addressPattern,
  headerMayNameStation,
  stationConnectionGate,
  stationForRequest,
  stationGateAdmittedDelegation,
} from '../bootstrap/station-connection-gate.js';
import {
  canUseTaskSource,
  composeContextEfficiencyRuntime,
} from '../context-efficiency-runtime.js';
import { nativeRuntimeSpecMatches } from '../conversation/native-foreground-invocation.js';
import {
  createAgentDispatchActorResolver,
  createStationControlCallerRecordResolver,
  isAgentOriginatedRequest,
  resolveStationControlCallerForRequest,
  stationControlCallerRecordSources,
} from '../mcp/station-control-caller.js';
import { createStationControlDispatchScope } from '../mcp/station-control-dispatch-scope.js';
import {
  createStationEngineAvailabilityDiagnosisReader,
  createStationEngineAvailabilityReader,
  resolveBedrockConnectionAuth,
} from '../plugins/runtime-provider-resolution.js';
import type {
  AgentConfigurationMutationRunner,
  RuntimeContext,
} from '../types.js';
import {
  type AgentScheduleComposition,
  agentWakeUpConversation,
  composeAgentSchedule,
} from './agent-schedule-composition.js';
import { composeAgentStewardship } from './agent-stewardship-composition.js';
import {
  API_DOCS_LAUNCH_HEADERS,
  renderApiDocsLaunchPage,
} from './api-docs-launch.js';
import { createOrchestrationBoardAuthorization } from './board-route-authorization.js';
import { createChatConversationWriteAccess } from './chat-conversation-write-access.js';
import { createClientStreamPresence } from './client-stream-presence.js';
import {
  delegationResultStartPort,
  inboxPlacementStartPort,
  type RecordedActorContinuation,
  readQueuedAttachmentFrom,
  readSessionDispatchFacts,
  scheduledDedicatedStartPort,
} from './conversation-start-ports.js';
import { createFullAccessRefusalIdentity } from './full-access-refusal-identity.js';
import { configureHostEnrollmentRoutes } from './host-enrollment-routes.js';
import {
  agentOfConversationReader,
  composeJobOwnership,
} from './job-ownership-composition.js';
import { composeOpenFactoryRunService } from './open-factory-run-composition.js';
import {
  configurePairingEndpointCheckRoute,
  type PairingEndpointCheckOptions,
} from './pairing-endpoint-check-route.js';
import {
  composeProjectLifecycle,
  composeScheduledProjectRuns,
} from './project-lifecycle-composition.js';
import {
  createRequestPrincipalChecks,
  guardOwnerReply,
  ownerStandingChanged,
} from './request-principal-current.js';
import {
  createRequestStationControlMiddleware,
  REQUEST_STATION_CONTROL_PATHS,
} from './request-station-control.js';
import {
  mayAnswerDelegatedRequest,
  runtimeAttentionRouteOptions,
  runtimePairingDecisionFor,
} from './runtime-attention-route-options.js';
import { composeProjectLibraryDeps } from './runtime-project-library.js';
import {
  composePullRequestFeedbackRuntime,
  createFeedbackSessionReaders,
  pullRequestFeedbackTaskBranchPorts,
} from './runtime-pull-request-feedback.js';
import {
  checkStarterAgentReadiness as checkStarterAgentReadinessFor,
  configureRuntimeSupportServices,
  createRuntimeSystemRouteDeps,
  readExecutionTargetAgent,
} from './runtime-route-support.js';
import { composeTaskBenchmarkReplayRouteDeps } from './runtime-task-benchmark-replay.js';
import { createSetupBundleRoutes } from './setup-bundle-routes.js';
import {
  configureStationReachabilityRoutes,
  type StationReachabilityRouteOptions,
} from './station-reachability-routes.js';
import { composeSteppedEngine } from './stepped-engine-composition.js';
import { createTaskBasisMcpInitialRead } from './task-basis-mcp-initial-read.js';
import {
  createTaskMemberAdmission,
  type TaskRoomAdmissionCapability,
  taskRoomMemberAction,
} from './task-member-admission.js';
import { createTaskRelationshipAuthority } from './task-relationship-authority.js';
import {
  createRuntimeWorkspacePaneHostActions,
  createWorkspacePaneHostActorFor,
} from './workspace-pane-host-actions.js';

type HonoApp = StationHttpApp;

/**
 * #6048: what the reachability routes read about this Station. The routes
 * answer is composed the same way as `GET /api/system/routes`
 * (`runtime-route-support.ts`), whether or not that read is mounted here.
 */
function hostReachabilityRouteOptions(
  context: ConfigureRuntimeRoutesContext,
  preview: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector,
  localClientsOnly: boolean,
): StationReachabilityRouteOptions {
  const ingress = publicIngressOriginResolver(context.port);
  const environmentId = async () =>
    (await context.environmentSecurityService.getPublicHandshake())
      .environmentId;
  const boundAddress = () =>
    lanDiscoveryFor(context.configLoader).boundAddress();
  const resolveRoutes = createStationRoutesResolver({
    publication: () => context.consentChannel?.publication,
    boundAddress,
    networkInterfaces,
    servedOrigins: () =>
      context.consentChannel?.publication
        ? Promise.resolve(context.consentChannel.publication.appOrigins)
        : ingress.resolveOwned(),
    magicDnsHost: () => ingress.magicDnsHost(),
    environmentId,
  });
  return {
    preview,
    localClientsOnly: () => localClientsOnly,
    apiPort: context.port,
    routes: async () => (await resolveRoutes()).routes,
    loopbackOnly: () => {
      const address = boundAddress()?.address;
      return (
        address === undefined || address === '::1' || address.startsWith('127.')
      );
    },
    environmentId,
    runner: createTailscaleRunner(),
    invalidate: () => {
      ingress.invalidate();
      lanDiscoveryFor(context.configLoader).appOriginChanged();
    },
  };
}

/**
 * The display name of the Station owner acting in person, for routes whose
 * work belongs to the owner (setup imports, pull requests, conversation PR
 * links, the owner's own agents' unattended grants). The owner in person,
 * by the operator credential, at the host, or through one of their own
 * paired devices (owner-device standing). Never an
 * agent's request: Station's internal principal is excluded. `undefined`
 * refuses.
 */
function ownerIdentityForRequest(request: Request): string | undefined {
  return isOperatorInPersonNotAgent(request)
    ? getCachedUser().alias
    : undefined;
}

/** A session worktree is valid only within the project that owns the thread. */
export function pullRequestThreadForProject<
  T extends { threadId: string; projectSlug?: string },
>(sessions: T[], threadId: string, projectSlug: string): T | undefined {
  return sessions.find(
    (candidate) =>
      candidate.threadId === threadId && candidate.projectSlug === projectSlug,
  );
}

/**
 * The session a pull-request request names by `?thread=`, for a caller allowed
 * to read it: its worktree names a branch and a remote, which are that
 * session's to disclose. `'refused'` when the caller may not read it; the
 * project filter then keeps another project's session from rebinding the
 * checkout (`pullRequestThreadForProject`). Authority is checked before any
 * session is listed.
 */
export async function pullRequestSessionForReader<
  T extends { threadId: string; projectSlug?: string },
>(
  deps: {
    canRead: (threadId: string) => boolean;
    listSessions: () => Promise<T[]>;
  },
  threadId: string | undefined,
  projectSlug: string,
): Promise<T | undefined | 'refused'> {
  if (!threadId) return undefined;
  if (!deps.canRead(threadId)) return 'refused';
  return pullRequestThreadForProject(
    await deps.listSessions(),
    threadId,
    projectSlug,
  );
}

export interface ConfigureRuntimeRoutesContext {
  /**
   * #5066: hand every agent's pre-tool policy the watching-Task refusals
   * once pull request feedback is composed. Absent in embedders without
   * agents.
   */
  bindPullRequestWatchPolicy?: (
    policy: import('../agents/pre-tool-policy.js').PullRequestWatchPolicy,
  ) => void;
  discordGateway?: Pick<DiscordGatewayService, 'getGatewayStatus'> &
    Partial<
      Pick<
        DiscordGatewayService,
        'standingAgentChannels' | 'setStandingAgentAdmission'
      >
    >;
  retainProjectRoomRuntime?: (runtime: { close(): Promise<void> }) => void;
  relayInvitationOwner?: RelayInvitationOwner;
  projectMembership?: ProjectMembershipService;
  /**
   * RD-2: the people facts behind "does this Station have another person?",
   * the same sources the startup device owner migration reads
   * (`station-people.ts`). Absent, membership and groups are read directly.
   */
  stationPeople?: StationPeopleSources;
  /**
   * Asks this computer's Tailscale who it is signed in as, while that would
   * settle whose something is (`ownLoginReader`).
   */
  readOwnLogin?: () => Promise<void>;
  nativeDeviceProofBindings?: NativeDeviceProofBindingService;
  /**
   * #2893 opt-in native Device request-proof pilot. Composed only behind an
   * explicit opt-in with a supported provider/session capability; absent
   * means every presented Device proof header refuses closed.
   */
  nativeDeviceProofPilot?: {
    binding: import('../../security/native-device-request-authority.js').NativeDeviceProofBindingLookup;
    pairing: import('../../security/native-device-request-authority.js').NativeDeviceProofPairingLookup;
    replayStore: import('../../services/identity/native-device-proof-verifier.js').NativeDeviceProofReplayStore;
    nowSeconds?: () => number;
    authority?: NativeDeviceRequestAuthority;
  };
  projectSharedTasks?: ProjectSharedTaskStore;
  deploymentAuthentication?: LoadedDeploymentAuthentication;
  localAccounts?: LoadedLocalAccounts;
  /** #4305: Settings-controlled Project sharing; absent in embedders that do not offer it. */
  accountSharing?: () => import('../../routes/system/account-sharing-routes.js').AccountSharingRuntimeState;
  /** #4305: the Feature Preview that offers that route. */
  accountSharingPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  /** #6048: the Feature Preview behind Connect a device's reachability fix. */
  hostReachabilityPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  applicationSessions?: ApplicationSessionService;
  nativeRelayEnrollment?: NativeRelayEnrollmentService;
  nativeSurfaceRegistry?: NativeSurfaceRegistry;
  relayEnrollment?: RelayEnrollmentService;
  runtimeSearch?: import('../../services/search/runtime-search.js').RuntimeSearch;
  externalSessionHistory?: ExternalSessionHistoryRouteDeps;
  app: HonoApp;
  logger: Logger;
  eventBus: EventBus;
  environmentSecurityService: EnvironmentSecurityService;
  approvalRegistry: ApprovalRegistry;
  /**
   * station#3677: the distinct-origin consent surface — the transaction
   * store shared with the consent listener, plus its truthful availability
   * state. Approval routes consult it before minting a review URL.
   */
  consentChannel: ConsentChannelService;
  /** #3257 (S2b): operator passkey enrollment; absent on hosted tenants. */
  operatorPasskeys?: OperatorPasskeyEnrollmentService;
  operatorSessions?: OperatorSessionService;
  /**
   * The app config as it stood when routes were constructed.
   *
   * Delta2 review H2: this field is a SNAPSHOT. `station-runtime.ts` replaces
   * `this.appConfig` on every configuration reload, and nothing writes back
   * here, so a route that reads it is answering with the configuration the
   * process booted with. Read `getLiveAppConfig()` for anything a user can
   * change while Station runs (the default model connection, above all);
   * `appConfig` remains only for facts fixed at construction.
   */
  appConfig: AppConfig;
  /** The current app config — see `appConfig` for why the difference matters. */
  getLiveAppConfig: () => AppConfig;
  port: number;
  host?: string;
  buildProvenanceSnapshot?: BuildProvenanceSnapshot;
  /** The managed policy loaded at startup (#4515); null when none. */
  managedPolicy?: LoadedManagedPolicy | null;
  /** #4519: admits listeners opened after startup; see StationRuntime. */
  listenerAdmission?: import('../../security/managed-network-exposure.js').ManagedListenerAdmission;
  getReviewedTariffConfiguration?: () =>
    | import('../../analytics/reviewed-tariff-config.js').ReviewedTariffConfigurationService
    | undefined;
  reviewedTariffsEnabled?: () => boolean;
  usageAggregator?: any;
  usageTelemetry?: UsageTelemetryService;
  /** Late-bound: the service is constructed after routes are registered. */
  getUsageTelemetry?: () => UsageTelemetryService | undefined;
  skillService: SkillService;
  configLoader: ConfigLoader;
  /** #4774: this host's confinement facts before any start, for doctor. */
  readConfinementPreflight?: () => Promise<ConfinementPreflight>;
  feedbackService: FeedbackService;
  fileTreeService: FileTreeService;
  storageAdapter: FileStorageAdapter;
  providerService: ProviderService;
  proposedChangeService: ProposedChangeService;
  projectService: ProjectService;
  repositoryAcquisitions?: RepositoryAcquisitionService;
  agentService: AgentService;
  connectionService: ConnectionService;
  sshEnvironmentService: SshEnvironmentService;
  mcpService: MCPService;
  secretBindingAdministration: SecretBindingAdministration &
    IntegrationSecretResolver;
  secretBindingIntegrationAdministration: SecretBindingIntegrationAdministration;
  taskGraphService: TaskGraphService;
  taskDispatcher: TaskDispatcher;
  /**
   * Exact-identity tracker reads (#4003): the runtime's one observer, shared
   * by Start Task, the Task's linked-item header, `get_task_brief` and (wired
   * in `StationRuntime`) dispatch. A composition without one gets a
   * route-local GitHub observer.
   */
  workItemObserver?: WorkItemObserver;
  /**
   * The runtime's Task follow-up store (#4508): the poller writes it and the
   * Task brief reads it. Absent: no follow-ups are polled or shown.
   */
  taskFollowUps?: TaskFollowUpStoreHolder;
  /**
   * #5869: filled with the hold read here, so the brief a dispatched
   * Session receives withholds a held chat's last turn from it.
   */
  automationChatHoldForBrief?: {
    current?: (targetSessionId: string, viewerSessionId: string) => boolean;
  };
  /**
   * #4771: the runtime's one worktree output settlement service, read per
   * request (the runtime composes it after routes are configured in some
   * boots). Absent or returning nothing: the routes answer unavailable.
   */
  worktreeOutputSettlements?: () => WorktreeOutputSettlementService | undefined;
  worktreeProvisioning?: WorktreeProvisioningService;
  /** The Project board aggregate; composed here when absent. */
  workItemProviderService?: Pick<WorkItemProviderService, 'listWorkItems'>;
  orchestrationService: OrchestrationService;
  nativeForkStoredReadBinder?: import('../../security/native-fork-read-admission.js').NativeForkReadAdmissionDomain['bindAtConversationMount'];
  /** Diagnostics sampler and orchestration's independent engine-start lease. */
  resourcePosture?: import('../../services/infra/resource-posture.js').RuntimeResourcePostureProbe;
  /**
   * Keeps this computer awake while Station works. A service with long jobs
   * of its own adds them with `watch('jobs', () => count)`.
   */
  keepAwake?: import('../../services/power/keep-awake.js').KeepAwake;
  /** Runtime-owned durable operation authority shared with fleet dispatch. */
  actionOperations: ActionOperationService;
  /** One acquisition shared by import, speech routes and existing device decoding. */
  mediaTools: MediaToolsAcquisition;
  walkthroughImportDependencies: {
    resolver: import('../../services/media-tools/media-tools-resolver.js').MediaToolsResolver;
    transcriber: import('../../services/transcription/transcriber.js').Transcriber;
  };
  /**
   * #485 receiver request-claim slice: the runtime-owned durable claim
   * owner for opt-in portable delegation attempts. Separate from the
   * prunable UI ActionOperation ledger by design.
   */
  delegationAttemptClaims: import('../../services/orchestration/delegation-attempt-claim-store.js').DelegationAttemptClaimStore;
  orchestrationEventStore?: EventStore;
  /** Runtime's notification-bearing durable operational-event publisher. */
  operationalEventPublisher?: OperationalEventPublisher;
  pluginInstallationHost?: PluginInstallationHost;
  pluginOperationalEventSubscriptions: Pick<
    import('../plugins/plugin-operational-event-subscriptions.js').PluginOperationalEventSubscriptionService,
    'quiesce' | 'reconcile'
  >;
  // station#1225: shared per-user live-`/events`-subscriber presence —
  // written by `createOrchestrationRoutes` (connect/disconnect bookkeeping)
  // and read back by its `/presence/summary` roster. Notification delivery
  // reads focus and `clientStreamPresence` instead (#2620).
  orchestrationStreamPresence: OrchestrationStreamPresence;
  /**
   * #2585: focus presence written by `POST /api/presence/focus`. The runtime
   * supplies its one shared instance; a composition without one gets a
   * route-local instance nothing else reads.
   */
  focusPresence?: FocusPresence;
  layoutService: LayoutService;
  modelCatalog?: BedrockModelCatalog;
  acpBridge: ACPManager;
  knowledgeService: KnowledgeService;
  // K3 index-management routes (`knowledge-index-routes.ts`) — the K2 store
  // provider is a long-lived instance constructed once at startup (safe to pass
  // directly), while the embedder is resolved fresh per-request via a getter
  // since the active embedding connection can change after startup.
  knowledgeStoreProvider: KnowledgeStoreProvider;
  resolveEmbeddingProvider: () => IEmbeddingProvider | null;
  voiceService: any;
  ptyAdapter: IPtyAdapter;
  /** Filled once the terminal routes mount; shutdown disposes it. */
  scopedTerminals: {
    sessions?: TerminalSessions<Request>;
    /** The live terminal decision for a request: credential, scope, current. */
    allows?: (request: Request, operation: 'observe' | 'operate') => boolean;
  };
  activeAgents: Map<string, Agent>;
  agentMetadataMap: Map<string, any>;
  memoryAdapters: Map<string, any>;
  agentFixedTokens: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >;
  agentTools: Map<string, any[]>;
  agentStats: Map<
    string,
    { conversationCount: number; messageCount: number; lastUpdated: number }
  >;
  agentStatus: Map<string, string>;
  metricsLog: any[];
  monitoringEvents: any;
  monitoringEmitter: MonitoringEmitter;
  eventLogPath: string;
  queryEventsFromDisk: MonitoringDeps['queryEventsFromDisk'];
  checkOllamaAvailability: () => Promise<boolean>;
  buildRuntimeContext: () => RuntimeContext;
  getAgentConfigurationRevision: () => number | null;
  /** Why a repeatedly-failed agent activation was abandoned, per slug. */
  getAgentActivationFailure?: (
    slug: string,
  ) => { reason: string; at: string } | undefined;
  reloadAgents: () => Promise<void>;
  applyAgentConfigurationMutation: AgentConfigurationMutationRunner;
  reloadDefaultAgent: () => Promise<void>;
  reloadSkillsAndAgents: () => Promise<void>;
  initialize: () => Promise<void>;
  getVoltAgent: () => any;
  defaultAutoApprovedTools: string[];
  createMemoryAdapter: (slug: string) => FileMemoryAdapter;
  // Origin of the dedicated MCP-UI frame server, if the runtime started one.
  getMcpUiFrameOrigin?: () => string | undefined;
  // Origin of the isolated plugin-frame document, if the shared listener runs.
  getPluginFrameOrigin?: () => string | undefined;
  featurePreviews: FeaturePreviewRegistry;
  pluginBrowserRecovery?: PluginBrowserRecovery;
  pluginOperationalContributions?: PluginOperationalContributions;
  pluginGatewaySource?: (
    slug: string,
    id: string,
  ) => Promise<
    | import('../../services/plugins/plugin-tool-gateway.js').PluginGatewaySource
    | undefined
  >;
  localV1GatewayPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  providerFailoverEnabled?: () => boolean;
  stationAgentPromptPolicy?: import('../bootstrap/runtime-initialize.js').InitializeRuntimeDeps['stationAgentPromptPolicy'];
  timers?: NodeJS.Timeout[];
  /** #3628: bound by the runtime, absent on a hosted Station. */
  coordinatorSessionPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  /** #6067: the `station-default-tools` switch; absent on a hosted Station. */
  stationDefaultToolsPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  /** #5062/#5065/#5068: the `project-coordination` preview's composition. */
  projectCoordination?: import('../project-coordination-runtime.js').ProjectCoordinationRuntime;
  projectWorkingConfiguration?: import('../project-working-configuration-runtime.js').ProjectWorkingRuntime;
  learningReview?: import('../learning-review-runtime.js').LearningReviewRuntime;
  // station#1194 (epic #1191, slice B): re-applies the built-in default
  // agent's engine binding immediately after `PUT /config/app` touches
  // `builtinAgentEngineConnectionId` — Voice is deliberately NOT rebound
  // (speech-to-speech, not a chat engine). Threaded to `createConfigRoutes`.
  rebindBuiltinAgents?: () => Promise<void>;
  /** #5995: the engine a plugin install gives an Agent that names none. */
  describePluginAgentEngineChoice?: () => Promise<{
    defaultConnectionId: EngineConnectionId | null;
    connectionIds: EngineConnectionId[];
  }>;
}

interface ConfigureRuntimeRoutesResult {
  analyticsMaintenance?: (assertRuntime: () => Promise<void>) => Promise<void>;
  /** #3851: the runtime stops it (and its timers) on shutdown. */
  serverUpdate: ServerUpdateCoordinator;
  schedulerService: SchedulerService;
  notificationService: NotificationService;
  attentionProjection: AttentionProjectionService;
  webPushService: WebPushService;
  /** Agent-activity push; the runtime stops it (and its timer) on shutdown. */
  agentActivityPublisher: AgentActivityPublisher;
  /** #2586: the runtime stops it (and its escalation timers) on shutdown. */
  notificationDeliveryRouter: NotificationDeliveryRouter;
  kitLifecycleReady: Promise<void>;
  projectTaskRoomRuntime?: ProjectTaskRoomRuntime;
  projectRoomRuntime: { close(): Promise<void> };
  stopWorktreeSizes?: () => void;
  /**
   * Where live-surface producers register (#90). Undefined on hosted or
   * multi-tenant deployments, where the routes are not mounted at all.
   */
  liveSurfaceRegistry?: LiveSurfaceRegistry;
  /** Task Browser recordings are joined before Browser shutdown. */
  taskRecordings?: TaskBrowserRecording;
  /** Personal hosts only; the runtime shuts it down on stop. */
  browserService?: BrowserService;
  /** Personal hosts only; the runtime stops the managed hub on stop. */
  deviceToolchainService?: DeviceToolchainService;
  /** Live device sessions (#1970); personal hosts only, disposed on stop. */
  deviceSessions?: DeviceSessionService;
  /**
   * The D5 Project authorizer the browser routes and browser surfaces use
   * (personal hosts only). Returned so the composition's own request
   * pipeline — principal capture, operator locality — can be tested end to
   * end without a real browser.
   */
  browserProjectAuthorizer?: BrowserProjectAuthorizer;
  /** Epic #2323 S3: stops draft watchers and removes built drafts on shutdown. */
  pluginDraftService?: Pick<PluginDraftService, 'dispose'>;
  /**
   * SSH device hosts (#1973): their sessions and supervised hubs (ssh
   * sessions and forwards); personal hosts only, disposed on stop.
   */
  deviceHosts?: { dispose(): Promise<void> };
}

/**
 * station#1502 slice 4 — the stores behind `GET /:slug/resolution` and
 * `POST /:slug/bind`, all built over ONE pinned source.
 *
 * `source` is this runtime's own `storageAdapter`, and the manifest store,
 * binding store, and remote reader are constructed once and shared with the
 * resolver rather than letting it default its own. That is the recorded
 * slice-3b review finding (FIX 6, closed the same way in
 * `station-runtime.ts:580-586`): an unpinned `ProjectResourceResolver`
 * constructs a `FileStorageAdapter` of its own and can answer from a different
 * project store than the runtime was built over, so the settings surface would
 * report resolution states for a project the runtime does not have.
 */
function buildProjectResolutionRouteDeps(
  context: ConfigureRuntimeRoutesContext,
): ProjectResolutionRouteDeps {
  const homeDir = context.configLoader.getProjectHomeDir();
  const bindings = new ProjectBindingsStore(homeDir);
  const manifests = new ProjectManifestStore(homeDir, context.storageAdapter, {
    bindings,
    readRemotes: readCheckoutRemotes,
  });
  return {
    resolver: new ProjectResourceResolver({
      homeDir,
      source: context.storageAdapter,
      manifests,
      bindings,
      readRemotes: readCheckoutRemotes,
    }),
    manifests,
    bindings,
    readRemotes: readCheckoutRemotes,
  };
}

type ContextWindowInventorySource = {
  getCachedLaunchableModelInventory(): LaunchableModelInventory | null;
  listLaunchableModelInventory(): Promise<LaunchableModelInventory>;
};

/**
 * Resolves a real model context window without making the hot stats path pay
 * for an inventory refresh. Cold start and cache invalidation do one
 * compute-on-demand lookup; the ConnectionService owns in-flight coalescing.
 */
export async function resolveContextWindowTokensForStats(
  source: ContextWindowInventorySource,
  modelId: string,
): Promise<number | undefined> {
  let inventory = source.getCachedLaunchableModelInventory();
  if (!inventory) {
    try {
      inventory = await source.listLaunchableModelInventory();
    } catch {
      return undefined;
    }
  }
  const record = inventory.models.find(
    (model) =>
      model.providerModel === modelId || model.aliases.includes(modelId),
  );
  return record?.effectiveContextTokens ?? undefined;
}

/** Internal personal-mode composition seam for exact Task answer support. */
export function createPersonalTaskAnswerSupportModule(
  context: Pick<
    ConfigureRuntimeRoutesContext,
    | 'taskGraphService'
    | 'projectService'
    | 'orchestrationService'
    | 'configLoader'
    | 'getLiveAppConfig'
  >,
): TaskAnswerSupportModule {
  // Canonicalize the Station home once, here; everything derived from it below
  // stays lexical so a symlink inside the home is still refused.
  const home = canonicalOwnedAnchor(context.configLoader.getProjectHomeDir());
  return new TaskAnswerSupportModule({
    anchors: {
      authorize: async (taskId, referenceId, authority) => {
        const task =
          context.taskGraphService.readTaskTurnReferenceScope(taskId);
        if (!task) return 'not-found';
        const link = context.taskGraphService
          .readTaskTurnReferenceLinks(taskId)
          ?.find((candidate) => candidate.id === referenceId);
        const reference = link && parseTaskTurnReference(link.targetId);
        if (!reference) return 'not-found';
        const readAnswerBasis =
          context.orchestrationService.sessionQueries.readAnswerBasis;
        if (!readAnswerBasis) return 'unavailable';
        const answer = await readAnswerBasis(
          {
            type: 'answer-basis',
            threadId: reference.sessionId,
            turnId: reference.turnId,
          },
          authority,
        );
        if (answer.status === 'unavailable') return 'unavailable';
        if (
          answer.status !== 'found' ||
          (answer.projectSlug !== undefined &&
            answer.projectSlug !== task.projectId)
        )
          return 'not-found';
        return {
          taskId,
          referenceId,
          projectSlug: task.projectId,
          sessionId: answer.sessionId,
          turnId: answer.turnId,
          binding: answer.binding,
        };
      },
    },
    reports: new CanonicalProjectTrustReportReader((slug) => {
      const project = context.projectService.getProject(slug);
      if (!project) return undefined;
      const workspacePath = project.workingDirectory
        ? expandTilde(project.workingDirectory)
        : undefined;
      return {
        workspacePath,
        pluginDataDir: join(home, 'projects', slug, 'plugin-data'),
        veritasEvidenceDir:
          workspacePath &&
          context.getLiveAppConfig().surfaceTrustFromVeritasEvidence !== false
            ? [
                join(workspacePath, STATION_ARTIFACT_ROOTS.veritas, 'evidence'),
                join(workspacePath, STATION_LEGACY_ROOTS.veritas, 'evidence'),
              ]
            : undefined,
      };
    }, PERSONAL_PROJECT_TRUST_CAPABILITY),
    store: new TaskAnswerSupportStore(home),
  });
}

/**
 * Rechecks a credential-bound Request after an awaited owner read or queued
 * Task mutation. Ingress already performed this decision, but paired-device
 * scope can be narrowed without rotating the credential, so validity alone
 * is not sufficient at a later publication boundary.
 */
export {
  type CurrentRuntimeRequestPrincipalSecurity,
  isRuntimeRequestPrincipalCurrent,
} from '../../security/runtime-request-security.js';

/**
 * The exact `projectDefaultEnvironment` dependency the foreground routes
 * receive (#480/#1964 placement). Returns the saved Project default VERBATIM
 * — including a paired-peer id or a dangling id — and only maps a missing or
 * non-saved configuration to `current`. Existence is NOT checked here on
 * purpose: the old SSH-only check silently turned a valid paired-peer default
 * AND a dangling default into local execution. The canonical target resolver
 * downstream validates the saved ref (or raises a named unavailable outcome);
 * it never executes locally for a saved intent.
 */
export function createProjectDefaultEnvironmentCallback(projectService: {
  getProject(slug: string): { defaultEnvironment?: EnvironmentRef };
}): (projectSlug: string) => EnvironmentRef {
  return (projectSlug: string) => {
    const configured =
      projectService.getProject(projectSlug).defaultEnvironment;
    return configured?.kind === 'saved' ? configured : { kind: 'current' };
  };
}

/**
 * Epic #2323 S2. Authoring a plugin writes to the owner's computer, so it is
 * the owner's: the gate for other people (`PERSON_ADDRESSES`) names neither
 * this address nor its eligibility read, and stops everybody else before this
 * rule is asked. It is what holds behind that gate, should it open one day.
 * The Project read guard refuses every non-GET from a deployment account
 * that is only a member, because Project routes mutate the Project. The
 * plugin scaffold is the one write a member may make: it writes only into
 * the folder the Project already names, only while that folder is empty,
 * never overwrites, and installs nothing. Matched on the exact leaf so no
 * sibling path, trailing slash or deeper segment rides on it. The route
 * itself still validates the slug.
 */
export function isProjectMemberPluginScaffold(method: string, path: string) {
  return (
    method === 'POST' && /^\/api\/projects\/[^/]+\/plugin-scaffold$/.test(path)
  );
}

/**
 * Epic #2323 S3. A draft preview builds and runs code on the owner's computer,
 * so it is the owner's, stopped for everybody else at the gate for other
 * people like the scaffold above; this rule is what holds behind that gate.
 * The Project read guard refuses every non-GET from a
 * deployment account that is only a member, because project routes mutate the
 * Project. Starting a draft lease does not: it reads the Project folder and
 * writes a build into host-owned storage, never into the Project. It is the
 * one POST a member may make here, matched exactly so no sibling leaf can
 * ride on it.
 */
export function isProjectMemberDraftLease(method: string, path: string) {
  return (
    method === 'POST' &&
    /^\/api\/projects\/[^/]+\/plugin-draft\/lease$/.test(path)
  );
}

/**
 * Only these leaves delegate membership actions to the Room service: the
 * default room's, each channel's same per-room leaves (#4792), and channel
 * create and update. The service checks each one's own member action.
 */
function isProjectMemberRoomAction(method: string, path: string) {
  return (
    (method === 'POST' &&
      (/^\/api\/projects\/[^/]+\/room\/(?:init|messages|messages\/[^/]+\/(?:reactions|edit|delete)|attachments|presence|typing|agents|agents\/[^/]+\/(?:cancel|reconcile))$/.test(
        path,
      ) ||
        /^\/api\/projects\/[^/]+\/channels(?:\/[^/]+\/(?:messages|messages\/[^/]+\/(?:reactions|edit|delete)|attachments|presence|typing|agents|agents\/[^/]+\/(?:cancel|reconcile)))?$/.test(
          path,
        ))) ||
    (method === 'PUT' &&
      /^\/api\/projects\/[^/]+\/(?:room|channels\/[^/]+)\/note$/.test(path)) ||
    (method === 'PATCH' &&
      /^\/api\/projects\/[^/]+\/channels\/[^/]+$/.test(path))
  );
}

/**
 * Candidate threads an attachment read may judge, matching the event store's
 * per-query bound. The read-predicate calls are therefore bounded at this;
 * the number of store queries is up to one per readable owner, a count that
 * comes from the caller and never from the reference.
 */
const ATTACHMENT_CANDIDATE_THREADS_PER_REQUEST = 4;

/**
 * #2377 slice A: an in-process entry point Station itself drives (a person's
 * chat, a webhook, a pane action), run as server code so its own loopback
 * calls carry the server-self attestation. See `runAsStationServer` —
 * including why slice C must enforce dispatch at these routes.
 */
function stationServerEntry<Args extends unknown[], Result>(
  operation: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => runAsStationServer(() => operation(...args));
}

/**
 * #2377 slice A (M1): whether changing `changes` on the job named `jobName`
 * changes what a job that holds live unattended grants runs. Exported so a
 * test can drive it against a real grant store.
 */
export async function jobEditRetargetsGrantedWork(
  jobName: string,
  changes: Record<string, unknown>,
  listJobs: () => Promise<readonly SchedulerJob[]>,
  grants: Pick<UnattendedGrantStore, 'listGrants'>,
): Promise<boolean> {
  const job = (await listJobs()).find(
    (candidate) => candidate.name === jobName,
  );
  if (!job) return false;
  const changed = Object.entries(changes).some(
    // Structural comparison: `monitor` is an object (and `null` removes it).
    ([field, value]) => JSON.stringify(job[field]) !== JSON.stringify(value),
  );
  const jobId = job.unattendedPrincipal?.jobId;
  if (!changed || !jobId) return false;
  const key = principalKey({ kind: 'scheduled-job', jobId });
  return grants
    .listGrants()
    .some((grant) => grant.principalKey === key && !grant.revokedAt);
}

export function configureRuntimeRoutes(
  context: ConfigureRuntimeRoutesContext,
): ConfigureRuntimeRoutesResult {
  let contextEfficiency: ReturnType<typeof composeContextEfficiencyRuntime>;
  let durableTaskQuestionWake: TaskQuestionWake | undefined;
  /** #4508: assigned once the support services compose the follow-up wake. */
  let durableTaskFollowUpWake:
    | Pick<TaskFollowUpWake, 'placementRefusal'>
    | undefined;
  let pullRequestFeedback: ReturnType<typeof composePullRequestFeedbackRuntime>;
  // #5869: one reader for every route that would copy a chat elsewhere or
  // give it to another chat's Agent, and for the narrow read that keeps the
  // chat's menus to what it allows. Composed first, so every route sees it.
  const automationEventStore = context.orchestrationEventStore;
  const automationChatHold = automationEventStore
    ? createAutomationChatHold({
        conversationForSession: (sessionId) =>
          automationEventStore.conversationForSession(sessionId),
        conversationSessions: (conversationId) =>
          automationEventStore.conversationSessions(conversationId),
        ruleStartFor: (sessionId) =>
          automationEventStore.readAutomationRuleSessionStart(sessionId),
        verifiedOwner: (sessionId) =>
          automationEventStore.verifiedSessionOwner(sessionId),
        // A chat begun before rule starts were recorded on the Session asks
        // the rule's ledger, read per request: it is composed further down.
        recordingSince: () =>
          automationEventStore.automationRuleSessionStartsSince(),
        readProjectTaskRoomExecutionBinding: (sessionId) =>
          automationEventStore.readProjectTaskRoomExecutionBinding(sessionId),
        startedByRule: (taskId, sessionId) =>
          automationLedger.getExisting()?.intentForTask(taskId, sessionId) !==
          undefined,
        peerStationRequest: (request) =>
          resolveInboundDeviceKindForRequest(request, (credential) =>
            context.environmentSecurityService.identifyDevice(credential),
          ) === 'delegation',
      })
    : undefined;
  // Shared by the operator grant routes, security posture, and diagnostics admission.
  const securityAuditLog = new SecurityAuditLog(
    context.configLoader.getProjectHomeDir(),
  );
  const unattendedGrantStore = new UnattendedGrantStore(
    context.configLoader.getProjectHomeDir(),
    undefined,
    securityAuditLog,
  );
  const automationObservationsPreview = bindGitHubAutomationObservationsPreview(
    context.featurePreviews,
    isHostedTenantExecutionRequired(),
  );
  const automationActionsPreview = bindGitHubAutomationActionsPreview(
    context.featurePreviews,
    isHostedTenantExecutionRequired(),
  );
  const automationNewItemsPreview = bindGitHubNewItemsPreview(
    context.featurePreviews,
    isHostedTenantExecutionRequired(),
  );
  const connectedClientPresence = new ClientConnectionPresence({
    record: (op) => connectedClientPresenceOps.add(1, { op }),
  });
  // #2620: the focus the route below records is the focus delivery reads,
  // and a focused surface quiets others only while its event stream is live.
  const focusPresence = context.focusPresence ?? new FocusPresence();
  const clientStreamPresence = createClientStreamPresence({
    devices: connectedClientPresence,
    identifyDevice: (credential) =>
      context.environmentSecurityService.identifyDevice(credential),
    focus: focusPresence,
  });
  let projectTaskRoomRuntime: ProjectTaskRoomRuntime | undefined;
  let reviewEnabled = () => false;
  let sharedReviewModule: TaskReviewModule | undefined;
  let sharedAgentHost: ReturnType<typeof createSharedTaskHost> | undefined;
  let keepAnswersInBrief: (() => boolean) | undefined;
  let taskCaptureService: TaskBrowserCapture | undefined;
  const taskCaptureBlobs = createTaskCaptureBlobStoreFactory({
    logger: context.logger,
    homeDir: () => context.configLoader.getProjectHomeDir(),
    forbiddenProjectRoots: () => [
      ...context.projectService.listProjects().flatMap((project) => {
        const dir = context.projectService.getProject(
          project.slug,
        )?.workingDirectory;
        return dir ? [resolve(expandTilde(dir))] : [];
      }),
      ...context.taskGraphService.listWorkspaceRoots(),
    ],
  });
  const taskRoomWork = new TaskRoomWorkModule(
    join(context.configLoader.getProjectHomeDir(), 'task-room-work.json'),
    {
      mayHaveReachedAgent: (sessionId) =>
        context.orchestrationService.mayHaveReachedEngine(sessionId),
      log: (message, meta) => context.logger.warn(message, meta),
    },
  );
  const authorizeTaskRoomWork = async (
    taskId: string,
    request: Request,
    principal: PrincipalRef,
  ): Promise<TaskRoomWorkScope | undefined> => {
    if (!projectTaskRoomRuntime || !isRequestPrincipalCurrent(request))
      return undefined;
    roomRequestPrincipals.set(request, principal);
    const room = await projectTaskRoomRuntime.discover({ taskId, request });
    if (
      (room.kind !== 'opened' && room.kind !== 'existing') ||
      !isRequestPrincipalCurrent(request)
    )
      return undefined;
    const task = context.taskGraphService.readTaskView(taskId);
    const project =
      task &&
      context.projectService
        .listProjects()
        .find((p) => p.id === task.projectId || p.slug === task.projectId);
    return task && project
      ? {
          projectId: project.id,
          projectSlug: project.slug,
          roomProjectId: room.scope.projectId,
          taskCreatedAt: task.createdAt,
          requesterId: principal.id,
        }
      : undefined;
  };
  const roomConversation = new TaskRoomConversationModule({
    graph: context.taskGraphService,
    work: taskRoomWork,
    readAgentLabel: async (id) => {
      try {
        return (await context.agentService.getAgent(id)).name;
      } catch {
        return undefined;
      }
    },
    room: () => projectTaskRoomRuntime,
    authorize: (...args) => authorizeTaskRoomWork(...args),
    sessions: context.orchestrationService,
    readByOthers: (taskId) => {
      try {
        return context.projectSharedTasks?.admission(taskId) !== undefined;
      } catch {
        return true;
      }
    },
    readBinding: (sessionId) =>
      context.orchestrationEventStore?.readProjectTaskRoomExecutionBinding(
        sessionId,
      ),
    authorityForOwner: (id) => readAuthorityForExecution(id),
  });
  const resolveTaskRoomContext = async (
    taskId: string,
    request: Request,
    principal: PrincipalRef,
  ) => {
    const scope = await authorizeTaskRoomWork(taskId, request, principal);
    const task = context.taskGraphService.readTaskView(taskId);
    if (
      !scope ||
      !task ||
      task.createdAt !== scope.taskCreatedAt ||
      !projectTaskRoomRuntime
    )
      return undefined;
    const title = task.title,
      description = task.description;
    const document = await projectTaskRoomRuntime.document({ taskId, request });
    const current = await authorizeTaskRoomWork(taskId, request, principal);
    const currentTask = context.taskGraphService.readTaskView(taskId);
    if (
      !currentTask ||
      currentTask.title !== title ||
      currentTask.description !== description ||
      !current ||
      current.projectId !== scope.projectId ||
      current.projectSlug !== scope.projectSlug ||
      current.roomProjectId !== scope.roomProjectId ||
      current.taskCreatedAt !== scope.taskCreatedAt ||
      current.requesterId !== scope.requesterId ||
      (document.kind !== 'snapshot' && document.kind !== 'delta') ||
      typeof document.revision !== 'string' ||
      typeof document.text !== 'string'
    )
      return undefined;
    return createTaskRoomContext(
      {
        taskId,
        projectId: scope.projectId,
        taskCreatedAt: scope.taskCreatedAt,
      },
      {
        title,
        description,
        documentRevision: document.revision,
        text: document.text,
      },
    );
  };
  let pluginDraftService: PluginDraftService | undefined;
  let projectTaskRoomLifecycleReady: Promise<void> = Promise.resolve();
  let liveSurfaceRegistry: LiveSurfaceRegistry | undefined;
  let taskRecordings: TaskBrowserRecording | undefined;
  let browserService: BrowserService | undefined;
  let deviceToolchainService: DeviceToolchainService | undefined;
  let deviceLab: DeviceLab | undefined;
  let deviceShareStore: DeviceShareStore | undefined;
  let deviceShareAccess: DeviceAccessDeps | undefined;
  let deviceSessions: DeviceSessionService | undefined;
  let localDeviceHost: LocalMobileDeviceHost | undefined;
  let localDeviceTools: DeviceToolsService | undefined;
  let deviceArtifacts: DeviceArtifactStaging | undefined;
  let deviceArtifactRoutes:
    | ReturnType<typeof createDeviceArtifactRoutes>
    | undefined;
  let deviceLoopEnabled = () => false;
  let accessProposals: DeviceAccessProposals | undefined;
  let accessProposalsEnabled = () => false;
  let deviceHostRegistry: DeviceHostRegistry | undefined;
  let remoteDeviceHosts: RemoteDeviceHostServices | undefined;
  let browserProjectAuthorizer: BrowserProjectAuthorizer | undefined;
  // The one browser-origin policy: configured origins, then this Station's
  // own Tailscale Serve origin (attested by the daemon, not the request).
  // The operator's allowed addresses are pairing-only: the policy hands them
  // to the code request, the bearer exchange and the address check, and to
  // nothing that reads `admits` (credentialed CORS, the WebSocket listeners).
  const allowedAddresses = allowedAddressStoreFor(
    context.configLoader.getProjectHomeDir(),
  );
  const originPolicy = stationOriginPolicy({
    port: context.port,
    host: context.host,
    pairingOnly: () => allowedAddresses.origins(),
  });
  const allowedOrigins = originPolicy.configured;
  // #4519: the managed policy allows no remote clients.
  const localClientsOnly =
    context.managedPolicy != null &&
    !managedPolicyAllowsRemoteClients(context.managedPolicy.summary);
  // #2893: the one native Device request authority for this runtime. Absent
  // unless the pilot was explicitly composed; proof headers then refuse closed.
  // Absent under the #4519 limit too: a native device is a remote client.
  const nativeDeviceProofAuthority =
    context.nativeDeviceProofPilot && !localClientsOnly
      ? context.nativeDeviceProofPilot.authority instanceof
        NativeDeviceRequestAuthority
        ? context.nativeDeviceProofPilot.authority
        : new NativeDeviceRequestAuthority(context.nativeDeviceProofPilot)
      : undefined;
  const resolveNativeDeviceBinding = nativeDeviceProofAuthority
    ? (request: Request) => {
        const current = nativeDeviceProofAuthority.resolveCurrent(request);
        return current ? { device: current.device } : undefined;
      }
    : undefined;
  // One store for the ingest auth seam and the management routes, so a
  // revocation through one is seen by the other on its next read.
  const telemetryProducerStore = new TelemetryProducerStore({
    securityDir: join(context.configLoader.getProjectHomeDir(), 'security'),
  });
  // A producer token whose making device has lapsed is removed from its
  // record, not only refused at ingest: an older Station reading this home
  // knows nothing of makers and would otherwise accept it again.
  const endProducersOfLapsedMakers = () => {
    let pairing: typeof context.environmentSecurityService.devicePairing;
    let producers: ReturnType<typeof telemetryProducerStore.list>;
    try {
      pairing = context.environmentSecurityService.devicePairing;
      producers = telemetryProducerStore.list();
    } catch {
      return;
    }
    for (const producer of producers)
      if (
        producer.madeByDevice &&
        // Refused on use while Station can't tell; deleted only for an end
        // that is on record.
        pairing.makerStanding(producer.madeByDevice) === 'ended'
      )
        void telemetryProducerStore.revoke(producer.name).catch(() => {});
  };
  try {
    context.environmentSecurityService.devicePairing.onDeviceAccessChanged(
      endProducersOfLapsedMakers,
    );
  } catch {
    // No pairing service yet (an uninitialized home): nothing was made.
  }
  endProducersOfLapsedMakers();
  const runtimeSecurity = {
    telemetryProducers: telemetryProducerStore,
    // A producer token a paired device made ends with that device.
    deviceMakerCurrent: (maker: { deviceId: string; owner: string }) =>
      context.environmentSecurityService.devicePairing.deviceMakerCurrent(
        maker,
      ),
    localClientsOnly,
    operatorSessions: context.operatorSessions,
    // #2893: native Device proof admission exists only when the pilot was
    // explicitly composed; otherwise proof headers refuse closed.
    ...(nativeDeviceProofAuthority
      ? { nativeDeviceProof: nativeDeviceProofAuthority }
      : {}),
    nativeEnrollment: context.nativeRelayEnrollment,
    deploymentAuthentication: context.deploymentAuthentication?.service,
    localAccountsEnabled:
      !!context.localAccounts &&
      context.localAccounts.service ===
        context.deploymentAuthentication?.service,
    verifyCredential: (
      credential: string,
      request?: { method: string; path: string },
    ) =>
      request
        ? context.environmentSecurityService.authorizeCredential(
            credential,
            request,
          )
        : context.environmentSecurityService.verifyCredential(credential),
    // Identity, not admission. authorizeCredential refuses an ordinary
    // device on /api/pairing; this still recognizes the credential so the
    // HTTP layer can answer 403 instead of revoking the browser session.
    recognizeCredential: (credential: string) =>
      context.environmentSecurityService.verifyCredential(credential),
    recognizeRevokedCredential: (credential: string) =>
      context.environmentSecurityService.devicePairing.recognizesRevokedCredential(
        credential,
      ),
    resolveGrantedScope: (credential: string) =>
      context.environmentSecurityService.resolveGrantedScope(credential),
    resolveCredentialAuthority: (credential: string) =>
      context.environmentSecurityService.verifyOperatorCredential(credential)
        ? 'operator-credential'
        : context.environmentSecurityService.devicePairing.identifyDevice(
              credential,
            )
          ? 'device-credential'
          : undefined,
    resolveCredentialDeviceId: (credential: string) =>
      context.environmentSecurityService.identifyDevice(credential)?.id,
    resolveCredentialAliasId: (credential: string) =>
      context.environmentSecurityService.devicePairing.credentialAliasId(
        credential,
      ),
    // #2323 S5: person-only plugin lifecycle routes refuse delegation grants.
    resolveCredentialDeviceKind: (credential: string) => {
      const kind =
        context.environmentSecurityService.identifyDevice(credential)?.kind;
      return kind === 'delegation' || kind === 'device' ? kind : undefined;
    },
    isCredentialBoundToAccount: (credential: string) => {
      const binding =
        context.environmentSecurityService.identifyDevice(
          credential,
        )?.principalBinding;
      return binding !== undefined && 'kind' in binding;
    },
    waitingTokenReason: (credential: string) =>
      context.environmentSecurityService.devicePairing.waitingTokenReason(
        credential,
      ),
    resolvePairingSource: (credential: string) =>
      context.environmentSecurityService.identifyDevice(credential)?.source,
    resolveCredentialLocality: (credential: string) =>
      context.environmentSecurityService.credentialLocality(credential),
    resolveCredentialMintKind: (credential: string) =>
      context.environmentSecurityService.credentialMintKind(credential),
    resolveCredentialOwnerStanding: (credential: string) =>
      context.environmentSecurityService.credentialHasOwnerStanding(credential),
    classifyPairedDeviceActivity: classifyRuntimePairedDeviceActivity,
    originPolicy,
    audit: (record: RuntimeSecurityAuditRecord) =>
      logRuntimeSecurityAudit(context.logger, record),
  };
  // This must run before every public, bespoke, and credential-protected
  // mount below. Personal mode has no configured registry and is unchanged.
  const hostedTenantRegistry = loadHostedTenantRegistryFromEnvironment();
  const coordinatorSessionEnabled = () =>
    context.coordinatorSessionPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  // #749: chat inventory/open routes receive a principal-derived authority
  // through this request-local binding.  Keeping it separate from legacy
  // read-only route fallbacks prevents a cached OS display alias from being
  // reused as identity while this migration completes.
  const conversationRequestAuthorities = new WeakMap<
    Request,
    ReturnType<typeof sessionReadAuthorityFromRequest>
  >();
  // Keep only immutable deployment configuration in this closure.  Every
  // call constructs authority from the ingress context belonging to the
  // current Request; neither a tenant nor an authority crosses requests.
  //
  // #2561: its user is the cached OS alias, which owns no UI-created chat, so
  // it must never decide a session or conversation read. The callers left
  // read only `.mode` (personal vs hosted, which comes from the tenant context
  // and registry, not the user), except the hosted public share view (see
  // there). With no alias owner bridge, the alias owns no session at all, so
  // a read made with it sees nothing. New session reads use
  // `conversationReadAuthorityForRequest`.
  const readAuthorityForRequest = (request: Request) =>
    sessionReadAuthorityFromRequest(
      getCachedUser().alias,
      getTenantRequestContext(request),
      hostedTenantRegistry,
    );
  // One secret-bearing store feeds bounded read-only peer usage as well as
  // SSH/delegation below. Callers receive only per-request source adapters;
  // the bearer value never enters a route response or UI projection.
  const peerCredentialStore = new PeerCredentialStore(
    context.configLoader.getProjectHomeDir(),
  );
  // #2377 slice C2b: the one seam through which delegation dispatch reaches
  // another Station. Only this composition holds it: the dispatch routes
  // forward a saved Environment through it after their scope check, and no
  // station-control tool (or HTTP route) ever receives a peer bearer. Built
  // here, at startup, so an invalid STATION_REMOTE_REQUEST_TIMEOUT_MS fails
  // the boot with its own message. (The peer store above has other
  // in-process readers for their own peer calls.)
  // One readiness cache serves the peer list (`GET /api/environments/peers`)
  // and the forwarder's refuse-before-dispatch check.
  const peerReadiness = new PeerReadinessService();
  const machineLoadSharing = new MachineLoadSharing(
    join(context.configLoader.getProjectHomeDir(), 'security'),
  );
  const remoteStations = createRemoteStationForwarder({
    ssh: context.sshEnvironmentService,
    peers: peerCredentialStore,
    readiness: peerReadiness,
    warn: (message) => context.logger.warn(message),
  });
  const actionOperations = context.actionOperations;
  // Command callbacks do not receive the Hono Request, but execute inside
  // the same verified ingress async context. Build their authority at call
  // time; missing hosted ingress remains unusable and therefore fails closed.
  //
  // station#4075 stage 2: `resolvedUserId` lets a caller that already
  // resolved this SAME request's principal (the 10 `createOrchestrationRoutes`
  // execution-target deps closures below do, via
  // `orchestration.ts`'s `resolveActorPrincipal`) hand that value straight
  // through, instead of this function re-deriving a SECOND, divergent one
  // from `getCachedUser().alias`. That divergence was a real, found bug: the
  // caller's `metadata.userId` (stamped from the resolved principal at
  // `startSession`) and this function's own `readAuthority.userId` (session
  // read/command authorization) would otherwise disagree for every non-OS-
  // alias principal — a caller locked out of the very session they just
  // created.
  //
  // Every execution-time caller now names its user id (the type requires
  // it, so an absent id cannot fall into a default). The request-less
  // default is `stationDefaultReadAuthority` below, with exactly two callers,
  // neither of which reads a session for an HTTP request: the approval
  // registry's hosted tenant resolution (it returns nothing unless the
  // authority is hosted), and the board-intent bindings' construction-time
  // default, which the operating-state route replaces with the request's own
  // authority for every intent it executes. Request-reachable readers
  // (spatial board, MCP-UI evidence attach, Starter Work owners, knowledge)
  // use the request principal. On a personal Station the default names the
  // local operator; a hosted Station keeps the alias, which names no hosted
  // user, so a hosted default authority reads nothing.
  const readAuthorityForExecution = (resolvedUserId: string) => {
    const execution = currentTenantExecutionContext();
    return sessionReadAuthorityFromRequest(
      resolvedUserId,
      execution ? { tenantId: execution.tenantId } : undefined,
      hostedTenantRegistry,
    );
  };
  // The execution-time default for a caller with no principal at all. Kept
  // separate from `readAuthorityForExecution`, whose user id is required, so
  // a caller cannot fall into this default by passing an absent user id.
  const stationDefaultReadAuthority = () =>
    readAuthorityForExecution(
      hostedTenantRegistry === undefined
        ? LOCAL_OPERATOR_PRINCIPAL_ID
        : getCachedUser().alias,
    );
  // station#4518: a device session paired through the pairing flow (bearer
  // or HttpOnly cookie, verified by `runtime-http.ts`'s auth middleware
  // BEFORE this resolver ever runs) has no `VerifiedIdentity` — the only
  // registered `INGRESS_IDENTITY_SOURCE` is Tailscale Serve's WhoIs header,
  // which a phone reaching this host through its own paired-device credential
  // never carries. Pre-station#4075-stage-2, that gap was invisible: every
  // orchestration route fell through to `getCachedUser().alias` (the SERVER
  // OPERATOR's own OS account) regardless of who actually authenticated —
  // a device session could chat, but every turn was misattributed to the
  // operator. Stage 2 closed that misattribution by making an unresolvable
  // caller THROW instead of defaulting, which is correct, but nothing filled
  // the now-fail-closed gap for the device-credential case, so a real
  // approved device session lost chat entirely (station#4518).
  //
  // This translates the ALREADY-VERIFIED `RuntimeAuthenticatedRequestPrincipal`
  // (`runtimePrincipal.authority === 'device-credential'`, set by
  // `runtime-http.ts` only after `verifyCredential` accepted the bearer/
  // cookie) into a `VerifiedIdentity` — never a second, independent read of
  // the raw header/cookie. `identifyDevice` is called with
  // `runtimePrincipal.credential`, the SAME verified credential text
  // `runtime-http.ts` already passed to `resolveCredentialDeviceId` to mint
  // `deviceId` in the first place (`runtimeSecurity` above); this is the
  // identical store lookup, read a second time for its `.name`, not a new
  // derivation of "is this a paired device". The resulting
  // `human:device:<deviceId>` principal is per-device and stable — never the
  // shared `human:local:operator` literal, which stays gated on the
  // `home-possession` locality fact alone (a device credential deliberately
  // never carries that fact; see `CredentialLocality`'s docs — a phone is not
  // the operator's own machine, and this path does not grant that authority).
  // The device-session fallback used to live here; it now lives with the
  // canonical owner (`bootstrap/orchestration-request-principal.ts`), which
  // carries the derivation rationale above verbatim.
  // station#4075 stage 2: the fail-closed principal resolver, wired at the
  // single production `createOrchestrationRoutes` call site below (the
  // stage-2 probe's finding 2 — this deps literal never wired anything into
  // the old `getUserId` seam, so every orchestration route fell through to
  // the OS-account alias for every caller and device). `identifyIngress`
  // and `getRuntimeAuthenticatedRequestPrincipal` are the SAME two ingress
  // reads every other identity-adjacent decision in this file already uses
  // (`classifyRuntimePairedDeviceActivity`, `resolveClientOriginForRequest`)
  // — this resolver adds no third derivation of "who is calling", it
  // composes the existing two into stage 1's `resolvePrincipal` contract.
  // station#4518: a THIRD ingress fact — the device-session fallback in the
  // canonical owner — is consulted only when Tailscale Serve WhoIs found
  // nothing AND this request carries no `home-possession` authority fact.
  // `resolvePrincipal`'s own
  // precedence is "identity always wins when present" (module docs), so
  // feeding it a device identity unconditionally would have OUTRANKED
  // home-possession — wrong: home-possession means "this credential was
  // minted by proving possession of THIS machine" (local-grant/UI-bootstrap
  // only), which is a STRONGER, narrower fact than "this is some approved
  // device" and correctly collapses to the shared local-operator principal
  // (a Tauri desktop app talking to its own bundled Station, say — that is
  // the operator, not a distinct device identity). Gating the fallback here,
  // at the call site, keeps `resolvePrincipal`'s own precedence contract
  // (identity vs. `operatorAuthority` vs. `hostedTenant`) untouched — this
  // file decides what counts as "identity" for its own callers, exactly as
  // it already does by choosing what to pass as `operatorAuthority`/
  // `hostedTenant`.
  //
  // station#4518 fix round (HIGH-1): a device session and a Tailscale Serve
  // WhoIs identity are NOT mutually exclusive — station's own UI proxy
  // (`packages/cli/src/commands/lifecycle.ts`'s `proxyToBackend`) forwards
  // the caller's cookies/headers (including a device-session cookie)
  // VERBATIM while ALSO stamping `INTERNAL_INGRESS_IDENTITY_HEADER` when
  // Tailscale Serve identified the caller, then re-dials this backend from
  // its own loopback socket. A phone that is BOTH paired (has a device
  // session cookie) AND reached through a `tailscale serve`-fronted proxy
  // with WhoIs enabled therefore presents both facts on the SAME request.
  // `identifyIngress(c) ?? …` means WhoIs wins by construction — a
  // DECISION (owner, station#4518 fix round), not an accident: WhoIs is the
  // finer-grained, individually-attributable fact
  // (`human:tailscale-serve:<login>`) versus the coarser per-device fact
  // (`human:device:<deviceId>`), matching this module's documented
  // "identity is always the finer-grained fact when it exists" precedence.
  // The consequence, stated plainly rather than hidden: the SAME physical
  // phone resolves to a DIFFERENT principal — and therefore a different
  // session/attribution namespace — depending on which of Station's two
  // shipping topologies it reaches this host through (WhoIs-enabled Serve
  // vs. a bare device pairing with no Serve identity in front of it).
  // Unifying those two facts into one stable per-person identity is an
  // open, disclosed design question (decision-needed follow-up), not
  // something this fix resolves.
  // #2067. ONE instance for this runtime, shared by the plugin routes' list
  // projection, the operator grant surface, and the pane catalogue's
  // visibility fact. Three readers of one grant record and one derivation —
  // a second instance would not diverge (the service caches nothing), but a
  // second CONSTRUCTION invites a second projectHomeDir.
  const pluginVisibility = new PluginVisibilityService(
    context.configLoader.getProjectHomeDir(),
  );
  /**
   * The ONE per-request plugin-visibility predicate every projected route in
   * this file shares (#2067) — the Pane catalogue, the layout catalog faces,
   * and the Home-role status. One derivation rather than one per call site,
   * because a second reader of an authorized store eventually gets the
   * authorization wrong; this slice has now proved that four times.
   *
   * Fails CLOSED on every error class, not just an unresolvable caller: a
   * grant record that cannot be read (oversized, corrupt, mid-write) is not
   * evidence of a grant either. It logs, because a defect inside `canSee`
   * would otherwise hide every plugin from every caller with no signal
   * anywhere.
   */
  /**
   * The subscriber's principal, or null when this request cannot be
   * attributed. Null rather than a throw because the event relay asks this
   * per frame on a long-lived stream, and a denial is the answer either way.
   */
  const resolveSubscriberPrincipal = (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
  ) => {
    try {
      return resolveOrchestrationRequestPrincipal(c);
    } catch (error) {
      // Logged, because the inline original logged it and the extraction
      // dropped it: a stream that silently relays nothing is very hard to
      // tell from one with nothing to relay.
      context.logger.debug?.(
        'Plugin event relay: the subscriber could not be attributed; relaying nothing',
        { error: error instanceof Error ? error.message : error },
      );
      return null;
    }
  };
  const canSeePluginForRequest = (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
    pluginId: string,
  ): boolean => {
    try {
      return pluginVisibility.canSee(
        resolveOrchestrationRequestPrincipal(c),
        pluginId,
      );
    } catch (error) {
      if (!(error instanceof PrincipalUnresolvedError)) {
        context.logger.debug?.(
          'Plugin visibility read failed; treating the plugin as not visible',
          {
            pluginId,
            error: error instanceof Error ? error.message : error,
          },
        );
      }
      return false;
    }
  };
  // The canonical principal owner, extracted verbatim to
  // `bootstrap/orchestration-request-principal.ts` so the authority
  // observation (#481 groundwork) and any future consumer resolve through
  // this ONE composition. Same memoization, same failure contract.
  const currentRelationshipAccountDevice = (
    request: Request,
    binding: Extract<
      import('@kontourai/station-contracts/environment-security').DevicePrincipalBinding,
      { kind: 'account' }
    >,
  ) =>
    (isTaskRelationshipHttpLeaf(
      request.method,
      new URL(request.url).pathname,
    ) ||
      isTaskRoomHttpLeaf(request.method, new URL(request.url).pathname)) &&
    context.deploymentAuthentication?.service.current(request)?.kind ===
      'absent' &&
    context.localAccounts?.accountDirectory.issuer === binding.issuer &&
    context.localAccounts.accountDirectory.standing(
      binding.subject,
      binding.approvedAt,
    ) === 'current';
  // Only the local provider can independently witness current session revocation.
  // WhoIs then describes ingress, while device bindings remain independent authority.
  const accountSessionOwnsPerson = (request: Request): boolean => {
    // Only cookie sessions replace ingress identity. Continuations retain their
    // independently admitted Device/grant authority, including bootstrap pairing.
    if (
      [
        APPLICATION_SESSION_HEADER,
        APPLICATION_SESSION_PROOF_HEADER,
        APPLICATION_SESSION_NATIVE_HEADER,
        APPLICATION_SESSION_NATIVE_PROOF_HEADER,
      ].some((name) => request.headers.has(name))
    )
      return false;
    const path = new URL(request.url).pathname;
    const read = request.method === 'GET' || request.method === 'HEAD';
    const scoped =
      path === '/api/account-auth' ||
      path.startsWith('/api/account-auth/') ||
      (request.method === 'POST' &&
        (path === PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH ||
          path === PUBLIC_DEVICE_PAIRING_REQUEST_PATH ||
          path === PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH)) ||
      isTaskRelationshipHttpLeaf(request.method, path) ||
      /^\/api\/projects\/[^/]+\/access(?:\/|$)/.test(path) ||
      (read &&
        (path === '/api/projects' ||
          /^\/api\/projects\/[^/]+\/learning\/published\/lessons$/.test(path) ||
          /^\/api\/projects\/[^/]+(?:\/(?:room|shared-work)(?:\/|$).*)?$/.test(
            path,
          )));
    if (!scoped) return false;
    const service = context.localAccounts?.service;
    if (
      !service ||
      service !== context.deploymentAuthentication?.service ||
      !service.captureCurrentSession(request)()
    )
      return false;
    const account = service.current(request);
    if (account?.kind !== 'authenticated') return false;
    const runtime = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      runtime?.authority === 'operator-credential' ||
      runtime?.authority === 'operator-session' ||
      runtime?.locality === 'home-possession'
    )
      throw new PrincipalUnresolvedError(
        'Account session conflicts with operator authority',
      );
    const authorization = request.headers.get('authorization');
    const cookie = request.headers.get('cookie') ?? '';
    const hasDeviceCookie =
      /(?:^|;)\s*(?:__Host-)?station-device(?:-[a-f0-9]{16})?\s*=/.test(cookie);
    const presented =
      runtime?.authority !== 'device-credential' &&
      (authorization !== null || hasDeviceCookie);
    const credential =
      runtime?.authority === 'device-credential'
        ? runtime.credential
        : presented && !(authorization && hasDeviceCookie)
          ? authorization !== null
            ? parseStrictBearer(authorization)
            : parseDeviceSessionCookie(
                cookie,
                (candidate) =>
                  !!context.environmentSecurityService.identifyDevice(
                    candidate,
                  ),
              )
          : undefined;
    if (presented || runtime?.authority === 'device-credential') {
      const device = credential
        ? context.environmentSecurityService.identifyDevice(credential)
        : undefined;
      const binding = device?.principalBinding;
      if (
        device?.credentialKind === 'personal-token' ||
        !binding ||
        !('kind' in binding) ||
        binding.kind !== 'account' ||
        principalForDeviceBinding(binding).id !== account.principal.id
      )
        throw new PrincipalUnresolvedError(
          'Account session conflicts with Device authority',
        );
    }
    return true;
  };
  // RD-10: a call that names itself a Station counts as one only where that
  // can only take access away (`headerMayNameStation`).
  const stationMayNameItself = (request: Request) =>
    headerMayNameStation(request, {
      identifyDevice: (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      accountSignedIn: (candidate) =>
        context.deploymentAuthentication?.service.hasCredential(candidate) ===
        true,
    });
  const stationOfRequest = (request: Request) =>
    stationForRequest(
      request,
      (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      stationMayNameItself,
    );
  const orchestrationRequestPrincipalDeps: Parameters<
    typeof createOrchestrationRequestPrincipalResolver
  >[0] = {
    environmentSecurityService: context.environmentSecurityService,
    stationMayNameItself,
    currentRelationshipAccountDevice,
    accountSessionOwnsPerson,
    deploymentAuthentication: context.deploymentAuthentication?.service,
    hostedTenantRegistry,
    ...(resolveNativeDeviceBinding
      ? {
          resolveNativeDevice: (request: Request) => {
            const current = nativeDeviceProofAuthority!.resolveCurrent(request);
            return current
              ? { accountBinding: current.accountBinding }
              : undefined;
          },
        }
      : {}),
  };
  const resolveOrchestrationRequestPrincipal =
    createOrchestrationRequestPrincipalResolver(
      orchestrationRequestPrincipalDeps,
    );
  const resolveCurrentRequestPrincipal =
    createFreshOrchestrationRequestPrincipalResolver(
      orchestrationRequestPrincipalDeps,
    );
  // #3279: a connected-account owner is the request's resolved
  // `PrincipalRef.id`, the same id an authorized Station-agent turn records
  // as its session owner. Devices without a person, non-human principals and
  // hosted (tenant-qualified) requests own none; unresolvable is `undefined`.
  // Person-owned credentials then refuse instead of guessing an owner.
  const resolveConnectedAccountPrincipalId = (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
  ): string | undefined => {
    if (tenantExecutionContextForRequest(c.req.raw)) return undefined;
    try {
      return connectedAccountOwnerId(resolveOrchestrationRequestPrincipal(c));
    } catch {
      return undefined;
    }
  };
  const conversationReadAuthorityForContext = (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
  ) => {
    return sessionReadAuthorityFromRequest(
      resolveOrchestrationRequestPrincipal(c).id,
      getTenantRequestContext(c.req.raw),
      hostedTenantRegistry,
      // Owner authority as bound for this request: not on one of the
      // owner's devices while an account is signed in there.
      isBoundRuntimeOwner(c.req.raw)
        ? { localHomePossession: true }
        : undefined,
    );
  };
  // #3075: whose read state a request reads and writes, for the read-marker
  // service and the orchestration stream that announces its changes. A paired
  // device shares the owner's read state only while it holds owner standing,
  // the pairing service's own rule (`deviceHasOwnerStanding`): a read-only,
  // delegated or person-bound device is its own person, and never receives
  // the owner's read-marker changes (#3075 review).
  const readMarkerOwnerDevice = (deviceId: string) =>
    context.environmentSecurityService.deviceHasOwnerStanding(deviceId);
  const readMarkerPersonKeyFor = (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
  ) => {
    // A device admitted with owner standing acts as the owner for the life
    // of its request. Standing is revalidated here, on every resolution, so a
    // stream opened before the operator narrowed, rebound or revoked the
    // device stops carrying the owner's read state at once (#3075 review).
    const admitted = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      admitted?.standing === 'owner-device' &&
      'credential' in admitted &&
      !context.environmentSecurityService.credentialHasOwnerStanding(
        admitted.credential,
      )
    )
      return undefined;
    return readMarkerPersonKey({
      authority: conversationReadAuthorityForContext(c),
      principal: () => resolveOrchestrationRequestPrincipal(c),
      isOwnerDevice: readMarkerOwnerDevice,
    });
  };
  const conversationReadAuthorityForRequest = (request: Request) => {
    const authority = conversationRequestAuthorities.get(request);
    if (!authority) {
      // This is a wiring failure, never permission to fall back to a cached
      // OS alias. Public conversation reads must have crossed the middleware
      // that resolves the same principal as orchestration.
      throw new Error('Conversation request authority was not resolved');
    }
    return authority;
  };
  // Binds this request's principal authority for process-singleton readers
  // that run without a request (`request-read-authority-context.ts`). An
  // unresolvable principal binds nothing, so they read no session.
  const bindRequestReadAuthority = async (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
    next: () => Promise<void>,
  ) => {
    let authority: ReturnType<typeof conversationReadAuthorityForContext>;
    try {
      authority = conversationReadAuthorityForContext(c);
    } catch {
      return runWithoutRequestReadAuthority(() => next());
    }
    // #5869: the same request's hold check, for readers (the conversation
    // knowledge adapter) that run without the request in hand.
    const hold = automationChatHold;
    return runWithRequestReadAuthority(authority, () =>
      hold
        ? runWithRequestHoldFilter(
            (conversationId) =>
              automationChatHeldFromRequest(hold, c.req.raw, conversationId),
            () => next(),
          )
        : next(),
    );
  };
  const bindConversationReadAuthority = async (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
    next: () => Promise<void>,
  ) => {
    let authority: ReturnType<typeof conversationReadAuthorityForContext>;
    try {
      authority = conversationReadAuthorityForContext(c);
    } catch (error) {
      // #2377 slice B: a station-control request that acts for no principal
      // (caller-less, or a session with no recorded owner) reaches only the
      // reads that are not principal-scoped (`GET /agents`, say); the guard
      // refused every principal-scoped one before this. It binds no
      // authority, so a route that asks for one still fails closed.
      if (
        error instanceof PrincipalUnresolvedError &&
        isPrincipalScopedAgentRequest(c.req.raw)
      )
        return next();
      throw error;
    }
    conversationRequestAuthorities.set(c.req.raw, authority);
    await next();
  };
  /**
   * #2377 slice B: the principal a principal-scoped station-control request
   * acts for (its session's recorded owner), `null` when it acts for no one
   * (caller-less, or no recorded owner), and `undefined` for every other
   * request (the operator's clients, devices, a bound operator caller,
   * Station's own server code), which keeps its own rules.
   */
  /**
   * Whose monitoring rows a request reads. Station's own writers stamp the
   * acting principal; rows ingested over OTLP are stamped with this host's OS
   * alias as "the instance's user" (`otlp-receiver.ts`). In a personal Station
   * that user is the personal account, so its members read those rows too.
   * Hosted callers, and principals outside the account, never do.
   */
  const readableMonitoringOwnerIds = (
    authority: SessionReadAuthority,
  ): readonly string[] => {
    const owners =
      context.orchestrationService.readableSessionOwnerIds(authority);
    return authority.mode === 'personal' &&
      owners.includes(LOCAL_OPERATOR_PRINCIPAL_ID)
      ? [...owners, getCachedUser().alias]
      : owners;
  };
  const agentOwnerIdForRequest = (
    request: Request,
  ): string | null | undefined => {
    if (!isPrincipalScopedAgentRequest(request)) return undefined;
    const agent = stationControlRequestAuthority(request);
    return agent?.kind === 'caller'
      ? (agent.caller.principal?.id ?? null)
      : null;
  };
  // RD-2: whether a recorded owner id is the operator: the operator's own
  // id, or history recorded under the retired device principal of a device
  // bound to the operator (a personal Station's device with no person
  // binding). Never read from request input.
  const isOperatorOwnerId = (principalId: string): boolean =>
    isOperatorPrincipal(principalId) ||
    (hostedTenantRegistry === undefined &&
      context.environmentSecurityService.devicePairing.isOperatorOwnedPrincipalId(
        principalId,
      ) === true);

  // Who else is on this Station: one answer for "Whose device is this?" and
  // for whose automations run.
  const stationPeople: StationPeopleSources =
    context.stationPeople ??
    stationPeopleSources({
      home: context.configLoader.getProjectHomeDir(),
      chatMakers: () =>
        context.orchestrationEventStore?.recordedSessionOwnerIds() ?? [],
      membership: () => context.projectMembership,
      localAccounts: () => context.localAccounts?.administration,
      groupPrincipalIds: () =>
        context.environmentSecurityService
          .groupAssignments()
          .map((assignment) => assignment.principalId),
    });
  const ownerFacts: OwnerWhileAloneFacts = {
    pairing: context.environmentSecurityService.devicePairing,
    people: stationPeople,
  };
  const jobOwnership = composeJobOwnership({
    ...ownerFacts,
    hosted: hostedTenantRegistry !== undefined,
    isOperatorOwnerId,
  });
  // A token from before its maker was kept is the owner's by the same answer.
  if (hostedTenantRegistry === undefined)
    context.environmentSecurityService.devicePairing.setOwnerWhileAlone?.(
      ownerWhileAlone(ownerFacts),
    );

  // v2: whether a principal is held to Project roles here. A hosted Station
  // keeps its tenant rules (see `heldToProjectRoles`).
  const heldToRoles = (principalId: string): boolean =>
    heldToProjectRoles(
      principalId,
      isOperatorOwnerId,
      hostedTenantRegistry !== undefined,
    );

  // What the transport proved about a request, from server-stamped facts
  // only (`MemberCallerRequestFacts`). The operator keeps operator rules on
  // every route without depending on a cached principal.
  const memberCallerRequestFacts = (
    request: Request,
  ): MemberCallerRequestFacts => {
    const runtime = getRuntimeAuthenticatedRequestPrincipal(request);
    if (!runtime) return 'other';
    if (runtime.kind === 'internal') return 'service';
    const device =
      runtime.authority === 'device-credential'
        ? context.environmentSecurityService.identifyDevice(runtime.credential)
        : undefined;
    if (device?.kind === 'delegation') return 'remote-station';
    // RD-10: a call that names itself a Station is that Station only where
    // that takes access away; a person stays that person.
    if (stationOfRequest(request)) return 'remote-station';
    if (hostedTenantRegistry !== undefined) return 'hosted-tenant';
    if (
      runtime.authority === 'operator-credential' ||
      runtime.authority === 'operator-session' ||
      runtime.locality === 'home-possession' ||
      hasOwnerDeviceStanding(runtime)
    )
      return 'operator';
    if (
      device &&
      device.credentialKind !== 'personal-token' &&
      deviceBoundPrincipal(device).kind === 'operator'
    )
      return 'operator';
    return 'other';
  };
  // The request's resolved principal for a bare `Request`: the cache a route
  // primed, else the resolver captured for this request by the middleware
  // below. Unresolvable is `undefined`, which is no caller.
  const requestPrincipalResolvers = new WeakMap<Request, () => PrincipalRef>();
  const currentPrincipalResolvers = new WeakMap<Request, () => PrincipalRef>();
  const requestPrincipalForMembership = (
    request: Request,
  ): PrincipalRef | undefined => {
    const primed = roomRequestPrincipals.get(request);
    if (primed) return primed;
    try {
      return requestPrincipalResolvers.get(request)?.();
    } catch (error) {
      if (error instanceof PrincipalUnresolvedError) return undefined;
      throw error;
    }
  };
  // A live stream is decided as it opens: who asks, with what standing, and
  // so which records reach it. Each frame then asks whether that is still
  // who the connection is. Pinning resolves the principal once, at open, so
  // the comparison below has something to compare with.
  const pinRequestAsker = (request: Request): void => {
    try {
      requestPrincipalResolvers.get(request)?.();
    } catch (error) {
      if (!(error instanceof PrincipalUnresolvedError)) throw error;
    }
  };
  // Whether the connection is still who it was when it opened: the same
  // principal, resolved again from the records as they stand now (a device
  // answered as someone else's, removed, turned into a Station, or a login
  // gone), and the same owner standing (a device narrowed since). Any change
  // ends the stream; the client reconnects and is decided afresh. Nothing
  // here is cached between frames, except the sign-in result an account
  // request carries, which is fixed as it arrives; its witness below asks
  // the sign-in provider again each time, so a login signed out since ends
  // it. A provider with no live witness cannot be asked; there the result
  // stands until that session's own expiry.
  // "Cannot tell right now" (the store busy, the provider slow, the same
  // request being signed in again) is an answer of its own: nothing is
  // delivered while it lasts, the stream stays open and asks again, and only
  // after about ten seconds of it does the stream end.
  // The account session's standing, from what this Station holds
  // (`captureSessionStanding`): `allowed`, `ended`, or `unknown` while it
  // cannot be told. `undefined` from it means its provider cannot say here:
  // such a stream is bounded in time instead (`installPlannedStreamEnd`).
  const accountSessionWitnesses = new WeakMap<
    Request,
    (() => SessionStanding) | undefined
  >();
  const accountSessionWitness = (request: Request) => {
    const service = context.deploymentAuthentication?.service;
    if (!service) return undefined;
    if (!accountSessionWitnesses.has(request))
      accountSessionWitnesses.set(
        request,
        service.captureSessionStanding(request),
      );
    return accountSessionWitnesses.get(request);
  };
  const accountSessionState = (
    request: Request,
  ): 'current' | 'ended' | 'unknown' => {
    // The operator's own proof does not rest on an account signed in
    // alongside: that account ending ends nothing of the operator's.
    if (operatorProofRequest(request)) return 'current';
    const service = context.deploymentAuthentication?.service;
    const account = service?.current(request);
    if (!service || account === undefined || account.kind === 'absent')
      return 'current';
    if (account.kind === 'unavailable') return 'unknown';
    if (account.kind !== 'authenticated') return 'ended';
    const standing = accountSessionWitness(request)?.() ?? 'allowed';
    return standing === 'allowed' ? 'current' : standing;
  };
  // Whether the request is an account sign-in its provider cannot re-read.
  const accountSessionUnwitnessed = (request: Request): boolean =>
    !operatorProofRequest(request) &&
    context.deploymentAuthentication?.service.current(request)?.kind ===
      'authenticated' &&
    accountSessionWitness(request) === undefined;
  /** Whether the connection is still who it opened as; see above. */
  const requestAskerState = (
    request: Request,
  ): 'current' | 'changed' | 'unknown' => {
    if (requestDevicePersonChanged(request)) return 'changed';
    const session = accountSessionState(request);
    if (session === 'ended') return 'changed';
    if (ownerStandingChanged(request, context.environmentSecurityService))
      return 'changed';
    // What the request's checks were decided with: a principal a guard
    // recorded, else the one resolved (and kept) for this request.
    const opened = requestPrincipalForMembership(request);
    let now: PrincipalRef | undefined;
    try {
      now = currentPrincipalResolvers.get(request)?.();
    } catch (error) {
      if (!(error instanceof PrincipalUnresolvedError)) throw error;
    }
    // A sign-in that can't be asked right now also resolves nobody. That is not
    // somebody else: nothing is delivered until it answers.
    if (session === 'unknown' && !now) return 'unknown';
    if (opened?.id !== now?.id || opened?.kind !== now?.kind) return 'changed';
    return session === 'unknown' ? 'unknown' : 'current';
  };
  /** Known to have changed: a stream ends at once (see above). */
  const requestAskerChanged = (request: Request): boolean =>
    requestAskerState(request) === 'changed';
  /** Waits out "cannot tell" (`asker-decision.ts`). */
  const whenRequestAskerDecided = (request: Request): Promise<boolean> =>
    whenAskerDecided(() => requestAskerState(request), request.signal);
  // #3586, v2: whether a request is held to Project membership (see the
  // module). Every principal but the operator is.
  // The operator's own proof (their credential, an operator session, home
  // possession), not Station's internal token: the operator, whatever
  // account sign-in rides along. A device signed in to an account is that
  // account's person (`resolveOrchestrationRequestPrincipal` decides alike).
  const operatorProofRequest = (request: Request): boolean =>
    isOperatorOwnProof(request, {
      hosted: hostedTenantRegistry !== undefined,
    });
  // The one answer to "which account counts for this request": none for the
  // operator's own proof. Every reader of the account asks the service, so
  // an account signed in alongside (or its expired cookie) neither changes
  // nor locks out the operator anywhere; the account's own pages are the
  // service's one exception. (A test composition may hand in a partial
  // service that reads only what it stubs.)
  const accountService = context.deploymentAuthentication?.service;
  if (typeof accountService?.installOperatorProof === 'function')
    accountService.installOperatorProof(operatorProofRequest);
  // The owner's authority on one of their devices ends while an account is
  // signed in there (`isBoundRuntimeOwner`); at the computer it never does,
  // because the service answers "no account" for the operator's own proof.
  installRequestAccountSignedIn((request) => {
    const account = context.deploymentAuthentication?.service.current(request);
    return account !== undefined && account.kind !== 'absent';
  });
  const memberCallerForRequest = async (request: Request) =>
    operatorProofRequest(request)
      ? undefined
      : accountMemberCaller(request, {
          isOperatorOwnerId,
          requestFacts: memberCallerRequestFacts,
          requestPrincipal: requestPrincipalForMembership,
          ...(context.deploymentAuthentication
            ? {
                authenticate: (candidate: Request) =>
                  context.deploymentAuthentication!.service.authenticate(
                    candidate,
                  ),
              }
            : {}),
          accountToken: (candidate: Request) => {
            const runtime = getRuntimeAuthenticatedRequestPrincipal(candidate);
            if (
              runtime?.authority !== 'device-credential' ||
              !isPersonalTokenSecret(runtime.credential)
            )
              return undefined;
            // A token that stopped resolving mid-request (revoked, expired, or
            // its account no longer current) acts for no one; it never falls
            // back to operator rules.
            const token = context.environmentSecurityService.identifyDevice(
              runtime.credential,
            );
            if (token?.credentialKind !== 'personal-token') return null;
            const binding = token.principalBinding;
            return binding && 'kind' in binding && binding.kind === 'account'
              ? principalForDeviceBinding(binding).id
              : undefined;
          },
          agentOwnerId: agentOwnerIdForRequest,
        });
  // station#4075 stage 3 slice 1: `ProjectTaskRoomRequestAuthority.resolve`
  // (below, at the Task-room `requestAuthority` deps literal) receives only a
  // bare `Request` — never the Hono `Context` — because every one of its
  // ~15 call sites inside `ProjectTaskRoomRuntime` forwards just `c.req.raw`.
  // `resolveOrchestrationRequestPrincipal` above needs `c.env` (loopback
  // proof for the UI-proxy ingress-identity read) and `c.req.header`, which a
  // bare `Request` cannot supply. Rather than widening that interface across
  // every call site, this WeakMap mirrors the established
  // `setRuntimeAuthenticatedRequestPrincipal`/`getRuntimeAuthenticatedRequestPrincipal`
  // pattern (`security/runtime-request-security.ts`): resolve once, with the
  // real `c`, in the `/api/tasks/*` middleware below (which DOES have `c`),
  // and cache the result on the Request for the room runtime's later
  // Request-only reads. A resolution failure (thrown `PrincipalUnresolvedError`)
  // is never cached — a missing entry and a failed resolution are
  // indistinguishable to the reader below, and both fail closed to
  // `{ kind: 'revoked' }`, never a default identity.
  const roomRequestPrincipals = new WeakMap<Request, PrincipalRef>();
  const canReadPluginCommandProject = async (
    slug: string,
    request: Request,
    principal: PrincipalRef,
  ): Promise<boolean> => {
    roomRequestPrincipals.set(request, principal);
    try {
      // A Station reads Projects as main let it (its gate decides which calls).
      const member = asMainCaller(await memberCallerForRequest(request));
      if (member) {
        if (member.kind === 'none' || !context.projectMembership) return false;
        await context.projectMembership.requireProjectRead(
          slug,
          projectMembershipAuthority(request),
        );
        return true;
      }
      await projectMembershipAuthority(request).operator();
      return context.projectService
        .listProjects()
        .some((project) => project.slug === slug);
    } catch (error) {
      if (
        error instanceof ProjectMembershipRefusal &&
        error.code !== 'unavailable'
      )
        return false;
      throw error;
    }
  };
  const primeRoomRequestPrincipal = async (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
    next: () => Promise<void>,
  ) => {
    try {
      roomRequestPrincipals.set(
        c.req.raw,
        resolveOrchestrationRequestPrincipal(c),
      );
    } catch {
      // Unresolved: no cache entry, so `requestAuthority.resolve` above
      // revokes rather than reading a stale or default principal.
    }
    await next();
  };

  // The registry is process-wide, but each decision remains bound to either a
  // tenant-validated session or the authority minted in its current ingress
  // context. Install this before any route or agent registration can create a
  // hosted approval; an unbound approval must never become observable.
  context.approvalRegistry.setHostedAuthorization({
    isHosted: () => hostedTenantRegistry !== undefined,
    resolveSessionTenant: (sessionId) => {
      const authority = stationDefaultReadAuthority();
      if (
        authority.mode !== 'hosted' ||
        !authority.tenantExecutionContext ||
        !context.orchestrationService.canUserReadSession(sessionId, authority)
      ) {
        return undefined;
      }
      return authority.tenantExecutionContext;
    },
    canReadSession: (sessionId, authority) =>
      context.orchestrationService.canUserReadSession(sessionId, authority),
    isKnownSession: (sessionId) =>
      context.orchestrationService.sessionHasNamedOwner(sessionId),
    approvesNothing: (sessionId) =>
      context.orchestrationService.ownerWritesInSomebodyElses(
        sessionId,
        context.orchestrationService.sessionRecordedOwnerId(sessionId),
      ),
    // The chat's owner, or a Project role with `approve` on the chat's
    // Project, answers its approvals.
    mayAnswerFor: (sessionId, authority) => {
      const caller = authority.userId;
      if (
        sameOwner(
          context.orchestrationService.sessionRecordedOwnerId(sessionId),
          caller,
        )
      )
        return true;
      const projectId =
        context.orchestrationService.firstStartedMetadataOfThread(
          sessionId,
        )?.localProjectId;
      return (
        typeof projectId === 'string' &&
        !!projectId &&
        principalMayInProject(caller, projectId, 'approve')
      );
    },
  });
  // v2 membership (`memberCallerForRequest`): capture, per request, how to
  // resolve its principal from the real Hono context, so a check that holds
  // only the bare `Request` reads the same principal the routes resolve.
  // Lazy: nothing resolves until a check asks, after the tenant and
  // station-control middleware below have stamped their facts.
  context.app.use('*', async (c, next) => {
    requestPrincipalResolvers.set(c.req.raw, () =>
      resolveOrchestrationRequestPrincipal(c),
    );
    currentPrincipalResolvers.set(c.req.raw, () =>
      resolveCurrentRequestPrincipal(c),
    );
    await next();
  });
  // #2842: ahead of the hosted tenant gate, so its refusals are marked as
  // this Station's own like every other answer.
  installStationEnvelopeMarker(context.app);
  if (hostedTenantRegistry) {
    context.app.use(
      '*',
      createHostedTenantMiddleware(hostedTenantRegistry, {
        // The MCP endpoint has a separate loopback + token-bound tenant
        // authenticator below. A stage grant was bound to a verified
        // owner+tenant at prepare time, so only its exact one-shot PUT is the
        // other credential-independent leaf. No other hosted route bypasses
        // ingress.
        bypass: (request) =>
          new URL(request.url).pathname === STATION_CONTROL_MCP_PATH ||
          new URL(request.url).pathname === STATION_KNOWLEDGE_MCP_PATH ||
          new URL(request.url).pathname.startsWith('/mcp/oauth-proxy/') ||
          isAttachmentStageGrantUploadRequest(request),
      }),
    );
  }
  // Install the full classification, credential, and mutation-budget chain
  // before every public or bespoke handler below. Its central capability
  // declaration lets public and MCP-token routes reach only their own
  // handlers; pairing-scoped routes authenticate before dispatch.
  configureRuntimeHttp({
    app: context.app,
    logger: context.logger,
    eventBus: context.eventBus,
    security: runtimeSecurity,
  });
  // `configureRuntimeHttp` replaces a request that has a body with one that
  // reads the bounded body. Everything below asks about that request, so it
  // gets the same resolvers; without them it would resolve to nobody.
  context.app.use('*', async (c, next) => {
    if (!requestPrincipalResolvers.has(c.req.raw)) {
      requestPrincipalResolvers.set(c.req.raw, () =>
        resolveOrchestrationRequestPrincipal(c),
      );
      currentPrincipalResolvers.set(c.req.raw, () =>
        resolveCurrentRequestPrincipal(c),
      );
    }
    await next();
  });
  context.app.use(
    '*',
    endReadsOnPersonChange(requestDevicePersonChanged, (request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return (
        principal?.deviceId !== undefined &&
        principal.locality !== 'home-possession'
      );
    }),
  );
  // The account-bound device authority gate, extracted verbatim to
  // `bootstrap/account-bound-device-gate.ts` so tests exercise the real
  // middleware rather than a copy. Behavior is unchanged.
  installAccountBoundDeviceGate(context.app, {
    localAccountSignOutEnabled: runtimeSecurity.localAccountsEnabled,
    currentRelationshipAccountDevice,
    accountSessionOwnsPerson,
    identifyDevice: (credential) =>
      context.environmentSecurityService.identifyDevice(credential),
    identifyIngress,
    deploymentAuthentication: context.deploymentAuthentication,
    ...(resolveNativeDeviceBinding
      ? { resolveNativeDevice: resolveNativeDeviceBinding }
      : {}),
  });
  installWrittenForGuard(context.app, {
    resolveRequestPrincipal: resolveOrchestrationRequestPrincipal,
    accounts: context.deploymentAuthentication?.service,
  });
  // Another Station's connection reaches only what Stations use.
  const stationRefusals = new StationRefusals(({ deviceId, address }) => {
    void securityAuditLog.recordBestEffort({
      category: 'policy',
      action: 'station-connection-refused',
      severity: 'warn',
      actor: `station-connection:${deviceId}`,
      subject: address,
    });
  });
  context.app.use(
    '*',
    stationConnectionGate({
      identifyDevice: (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      mayNameItself: stationMayNameItself,
      refused: (attempt) => stationRefusals.add(attempt),
    }),
  );
  // The gate for other people, directly after the gate for other Stations:
  // a call that gate decided as a Station's connection is never a person's.
  installPersonGate(context.app, {
    accountSessionState,
    // A device of the owner's (no person bound to it, not waiting for the
    // owner's "This is my device") that sends an account sign-in: without
    // that account it is the owner's, so signing out here is the way out.
    accountSignOutHelps: (request) => {
      if (hostedTenantRegistry !== undefined) return false;
      if (
        context.deploymentAuthentication?.service.hasCredential(request) !==
        true
      )
        return false;
      const runtime = getRuntimeAuthenticatedRequestPrincipal(request);
      if (
        runtime?.kind === 'internal' ||
        runtime?.authority !== 'device-credential'
      )
        return false;
      const device = context.environmentSecurityService.identifyDevice(
        runtime.credential,
      );
      return (
        device !== null &&
        device.kind === 'device' &&
        device.credentialKind !== 'personal-token' &&
        device.principalBinding === undefined &&
        device.ownerConfirmation === undefined
      );
    },
    // Only a connection stored as a Station's, and let through by the gate
    // for other Stations: then the request passes both gates. A header alone
    // never skips this one.
    isConnectedStation: stationGateAdmittedDelegation,
    personHeldToProjects: async (request) => {
      if (hostedTenantRegistry !== undefined) return false;
      const accountCredential =
        context.deploymentAuthentication?.service.hasCredential(request) ===
        true;
      // Public addresses answer anyone: a request with no credential is no
      // one's to hold, whatever ingress identity rides along.
      if (
        getRuntimeAuthenticatedRequestPrincipal(request) === undefined &&
        !accountCredential
      )
        return false;
      // The operator's own proof is never a person's, whatever account
      // sign-in rides along.
      if (operatorProofRequest(request)) return false;
      // The operator's devices and Station's own server code, with no
      // account credential alongside, are never a person's.
      const facts = memberCallerRequestFacts(request);
      if ((facts === 'operator' || facts === 'service') && !accountCredential)
        return false;
      const caller = await memberCallerForRequest(request);
      // A credential that acts for nobody (a principal that cannot be
      // resolved, a token that stopped resolving) reaches no more than a
      // person: closed by default. Another Station is decided by its own
      // gate above.
      if (caller?.kind === 'none') return facts !== 'remote-station';
      return caller?.kind === 'member' && caller.via !== 'agent-owner';
    },
    identifyDevice: (credential) =>
      context.environmentSecurityService.identifyDevice(credential),
  });
  // A stream whose sign-in cannot be asked again per frame ends itself after
  // five minutes and is decided afresh on reconnecting (see the module).
  installPlannedStreamEnd(context.app, {
    bounded: accountSessionUnwitnessed,
  });
  // Station #90 lane D (station #122): a station-control tool's verified caller
  // names a session; the principal it acts for, its project and its
  // conversation come from these records, never from the request.
  const resolveStationControlCallerRecord =
    createStationControlCallerRecordResolver(
      stationControlCallerRecordSources({
        orchestrationService: {
          resolveSessionActingPrincipal: (threadId) =>
            context.orchestrationService.resolveSessionActingPrincipal(
              threadId,
            ),
          delegatedAppearanceOwner: (threadId) =>
            context.orchestrationService.delegatedAppearanceOwner?.(threadId),
          stationControlOwnTaskGrant: (threadId) =>
            context.orchestrationService.stationControlOwnTaskGrant(threadId),
          firstStartedMetadataOfThread: (threadId) =>
            context.orchestrationService.firstStartedMetadataOfThread(threadId),
          isTurnNarrowed: (threadId) =>
            context.orchestrationService.isTurnNarrowed(threadId),
        },
        eventStore: context.orchestrationEventStore,
        getProject: (slug) => context.storageAdapter.getProject(slug),
        coordinatorEnabled: coordinatorSessionEnabled,
      }),
    );
  const projectIdForSlug = (slug: string): string | undefined => {
    const id = context.storageAdapter.getProject(slug).id;
    return typeof id === 'string' && id ? id : undefined;
  };
  // The same membership rule as the Project routes (see
  // `createProjectPrincipalPermission`). A session's recorded owner is
  // checked by the dispatch scope, a Project job's creator before each run
  // (#5126), and a person reading their own Sessions (#3427) by the
  // person-facing Session reads.
  const principalMayInProject = createProjectPrincipalPermission(
    context.projectMembership,
    { isOperatorOwnerId },
  );
  // #6397: named Agent maintainers and suspension. Composed before the Agent
  // routes, which refuse a direct turn on a held Agent.
  let agentOfferNotifications: NotificationService | undefined;
  const { service: agentStewardship, routes: agentStewardshipRoutes } =
    composeAgentStewardship({
      home: context.configLoader.getProjectHomeDir(),
      preview: context.featurePreviews.taskCollaboration,
      membership: context.projectMembership,
      orchestration: context.orchestrationService,
      voice: context.voiceService,
      notifications: () => agentOfferNotifications,
      describe: async ({ slug, projectId }) => ({
        agent: (await context.agentService.getAgent(slug)).name,
        projectSlug:
          context.projectService
            .listProjects()
            .find((project) => project.id === projectId)?.slug ?? '',
      }),
      logger: context.logger,
    });
  // #2377 slices C1 and C2a: the server's records for whatever a
  // station-control call aims at (a steer, an adoption, a dispatch, a
  // follow-up, an answer), read from the same records as the caller's own
  // session, for the one scope rule the guard and the dispatch routes apply.
  const stationControlDispatchScope = createStationControlDispatchScope({
    resolveRecord: (threadId) => resolveStationControlCallerRecord(threadId),
    sessionOwnerId: (threadId) =>
      context.orchestrationService.sessionRecordedOwnerId(threadId),
    sessionExists: (threadId) =>
      context.orchestrationService.hasSessionStartRecord(threadId),
    sessionRunsHost: (threadId) =>
      context.orchestrationService.sessionRunsHost(threadId),
    conversationThreads: (threadId) => {
      const store = context.orchestrationEventStore;
      const lineage = store?.conversationForSession(threadId);
      return store && lineage
        ? store
            .conversationSessions(lineage.conversationId)
            .map((session) => session.sessionId)
        : [];
    },
    conversationSessionIds: (conversationId) =>
      context.orchestrationEventStore
        ?.conversationSessions(conversationId)
        .map((session) => session.sessionId) ?? [],
    defaultSessionDirectory: () => safeHomeDirectory(),
    projectDirectories: () => context.projectService.listProjects(),
    sessionCwd: (threadId) =>
      context.orchestrationEventStore?.readSessionByThread(threadId)?.cwd,
    projectIdForSlug,
    ownerMay: principalMayInProject,
  });
  // #6067: Agents and Projects as the delegation rules read them (Agent
  // availability in a Project, the reserved Station Agent, the calling
  // Agent's own approval for the orchestration tools), and the question
  // Station puts to the person on the calling chat.
  const delegationTargets: DelegationTargetDirectory = {
    agent: async (slug) => {
      try {
        const spec = await context.configLoader.loadAgent(slug);
        return spec
          ? {
              name: spec.name || slug,
              ...(spec.project ? { project: spec.project } : {}),
            }
          : undefined;
      } catch {
        return undefined;
      }
    },
    project: ({ id, slug }) => {
      try {
        const named =
          slug ??
          context.projectService
            .listProjects()
            .find((project) => project.id === id)?.slug;
        if (!named) return undefined;
        const config = context.storageAdapter.getProject(named);
        // A slug another Project has since taken is not the one decided on.
        if (id !== undefined && config.id !== id) return undefined;
        return {
          slug: named,
          name: config.name || named,
          ...(config.agents ? { agents: config.agents.map(String) } : {}),
        };
      } catch {
        return undefined;
      }
    },
    orchestrationApproval: async (sessionId, toolName) => {
      const slug =
        context.orchestrationService.firstStartedMetadataOfThread(
          sessionId,
        )?.agentSlug;
      if (typeof slug !== 'string' || !slug) return undefined;
      const spec = await context.configLoader.loadAgent(slug);
      return resolveAuthoredToolApproval(
        [
          `${STATION_ORCHESTRATION_SERVER_ID}_${toolName}`,
          `mcp__${STATION_ORCHESTRATION_SERVER_ID}__${toolName}`,
        ],
        spec.tools?.autoApprove,
        spec.tools?.askBeforeUse,
        mcpToolApprovalKey(STATION_ORCHESTRATION_SERVER_ID, toolName),
      );
    },
    confirm: (sessionId, ask, signal) =>
      context.orchestrationService.requestDefaultToolsTargetApproval(
        sessionId,
        ask,
        signal,
      ),
  };
  // #1796: a refused full-access request names this Station and the paired
  // device that asked, read from the pairing service's own records (a
  // display name, never a credential), whichever route refuses it.
  const fullAccessRefusalIdentity = createFullAccessRefusalIdentity(
    context.environmentSecurityService,
    () => context.buildProvenanceSnapshot?.channel,
  );
  context.app.use('*', async (c, next) => {
    bindFullAccessRefusalIdentity(c.req.raw, fullAccessRefusalIdentity);
    await next();
  });
  // #2377 slice A: every request the boundary above stamped `kind:'internal'`
  // (every station-control tool call, and Station's own server code) is
  // decided here from the station-control authority table, before any route
  // is mounted. The operator's UI and paired devices are never internal.
  context.app.use(
    '*',
    createStationControlAuthorityGuard({
      resolveCaller: (request) =>
        resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        ),
      isOperatorPrincipal: (principalId) =>
        principalId === LOCAL_OPERATOR_PRINCIPAL_ID,
      // A person's unattended grants are keyed by the job; an agent must not
      // change what a granted job runs. Read at request time: both are
      // composed further down. A store read that throws fails closed.
      retargetsGrantedJob: (jobName, changes) =>
        jobEditRetargetsGrantedWork(
          jobName,
          changes,
          () => schedulerService.listJobs(),
          unattendedGrantStore,
        ),
      // A wake-up a cancel names: the conversation it was recorded for.
      wakeUpConversation: (wakeUpId) =>
        agentWakeUpConversation(
          context.orchestrationEventStore?.agentScheduleStore(),
          wakeUpId,
        ),
      // Slices C1, C2a and C3: the thread a scoped `/commands` command names.
      commandThread: (threadId) =>
        stationControlDispatchScope.target({
          kind: 'thread',
          threadId,
          remote: false,
        }),
      // #3483: an external engine's station-control call that sends or
      // changes things, after its conversation read untrusted content.
      untrustedContentGate: async ({ conversationIds, toolNames }) => {
        const verdict = await gateMediatedMcpCall({
          conversationIds,
          serverId: 'station-control',
          toolNames,
          definition: () =>
            context.configLoader.loadIntegration('station-control'),
        });
        return verdict.allowed ? undefined : verdict.reason;
      },
      // #4828: a delegated child's untrusted read reaches its parent with
      // the child's result.
      delegatedResultRead: (conversationIds) =>
        sharedUntrustedContentLedger.carryDescendantRead(...conversationIds),
      // #4769: a session whose start ran with a restricted network is
      // refused the tools that would have Station act outside its sandbox.
      networkRestrictedSession: (sessionId) =>
        sessionNetworkRestricted(context.orchestrationEventStore, sessionId),
      onRefusal: (refusal, method, path) =>
        context.logger.warn(
          `station-control authority refused ${method} ${path}: ${refusal.code}`,
        ),
    }),
  );
  // #3276: a request acting for a deployment account (a Project member)
  // sees and uses only the Agents whose audience admits it. Installed after
  // the station-control guard, which records whom a tool call acts for, and
  // ahead of every Agent and orchestration mount (Hono runs middleware in
  // registration order). The caller rule is `accountMemberCaller`'s, shared
  // with the Project guards: an authenticated account, or a station-control
  // call whose session an account owns, is a member; every other request
  // keeps its own rules.
  const agentAudienceAdmissions = (principalId: string) => () =>
    context.projectMembership
      ? context.projectMembership
          .admissionsForResolvedPrincipal(principalId)
          .map(({ scope, member }) => ({
            projectSlug: scope.localProjectSlug,
            role: member.role,
            actions: member.actions,
            status: member.status,
          }))
      : [];
  const agentAudience: AgentAudienceGateDeps = {
    caller: async (c) => {
      const request = c.req.raw;
      // A station-control call that acts for no resolved principal (caller-
      // less, or a session with no recorded owner) fails closed: it is
      // admitted to no Agent, as Task-room authority refuses an unresolved
      // principal. The audience is always composed with the membership of
      // the resolved `PrincipalRef.id`, never granted by the id alone.
      try {
        return await agentAudienceForMemberCaller(
          await memberCallerForRequest(request),
          {
            currentPrincipalId: async () => {
              roomRequestPrincipals.set(
                request,
                resolveOrchestrationRequestPrincipal(c),
              );
              return (await projectMembershipAuthority(request).current())
                .principal.id;
            },
            admissions: agentAudienceAdmissions,
          },
        );
      } catch {
        return { kind: 'none', unresolved: true };
      }
    },
    listAgents: () => context.agentService.listAgents(),
    holdReason: (slug) => agentStewardship.holdReason(slug),
    // The Station gate's own admission, recorded on the request.
    isConnectedStation: stationGateAdmittedDelegation,
  };
  installAgentAudienceGate(context.app, agentAudience);
  // #2561: every route family below decides a session or conversation read
  // (or records an owner that a later session read compares against), so it
  // must use the request's principal, exactly like the chat routes bound
  // further down. `readAuthorityForRequest` names the cached OS alias, which
  // owns no UI-created chat. Registered here, ahead of every mount, because
  // Hono runs middleware in registration order: a binding registered after
  // its route's mount never runs. A request whose principal cannot be
  // resolved fails here rather than reading as the OS alias.
  for (const path of [
    '/api/orchestration/sessions/:threadId/goal',
    '/api/orchestration/sessions/:threadId/worktree-settlement',
    '/api/projects/:slug/worktrees',
    '/api/projects/:slug/worktrees/sizes',
    '/integrations/:serverId/ui/:toolName/initial-result',
    '/tool-approval/:approvalId',
    '/api/shares',
    '/api/shares/*',
    '/api/projects/:slug/operating-state/*',
    '/monitoring/*',
    '/events',
    '/api/runs',
    '/api/runs/*',
    '/notifications',
    '/notifications/*',
    '/api/attention',
    '/api/attention/*',
    '/api/action-operations',
    '/api/action-operations/*',
    '/api/insights',
    '/api/insights/*',
  ]) {
    context.app.use(path, bindConversationReadAuthority);
  }
  context.app.on(
    'POST',
    [
      '/api/projects/:slug/work-items/tracker',
      '/api/projects/:slug/work-items/tracker/account',
    ],
    bindConversationReadAuthority,
  );
  context.app.on(
    ['GET', 'POST'],
    [
      '/api/projects/:projectSlug/walkthroughs',
      '/api/projects/:projectSlug/walkthroughs/*',
    ],
    primeRoomRequestPrincipal,
    bindConversationReadAuthority,
  );
  // `/api/board` is classified per method leaf in the pairing-scope table, so
  // an all-method `use` would register unclassified routes. (`/api/attachments`
  // binds below, with the conversation routes.)
  context.app.on(
    'GET',
    ['/api/board', '/api/board/mcp-app-preview'],
    bindConversationReadAuthority,
  );
  context.app.on(
    'GET',
    '/api/html-replies/:sessionId/:pageId',
    bindConversationReadAuthority,
  );
  // Tolerant binding: the MCP-UI call itself does not depend on the
  // caller's principal, and its evidence attach is best-effort, so an
  // unresolvable principal binds nothing (and skips the attach) rather than
  // failing the tool call.
  context.app.on(
    'POST',
    '/integrations/:serverId/ui/call',
    bindRequestReadAuthority,
  );
  context.app.on(
    'GET',
    '/api/spatial-board/resolved',
    bindConversationReadAuthority,
  );
  context.app.on(
    'POST',
    '/api/spatial-board/cleanup',
    bindConversationReadAuthority,
  );
  context.app.use(
    '/api/analytics/source-enrollments/*',
    bindConversationReadAuthority,
  );
  context.app.use(
    '/api/analytics/recipient-candidates/*',
    bindConversationReadAuthority,
  );
  context.app.use(
    '/api/analytics/source-grant-approvals/*',
    bindConversationReadAuthority,
  );
  context.app.on(
    'GET',
    [
      '/api/analytics/usage-rollup',
      '/api/analytics/usage-export',
      '/api/analytics/landing-tax',
    ],
    bindConversationReadAuthority,
  );
  context.app.on(
    'POST',
    ['/api/board/pin', '/api/board/unpin', '/api/board/move'],
    bindConversationReadAuthority,
  );
  // The account pages are open to anyone, so the device is read from what the
  // request presents, the way sign-in itself reads it.
  const signedInOrOut = (request: Request): void => {
    const security = context.environmentSecurityService;
    const identify = (credential: string | undefined) =>
      credential ? security.identifyDevice(credential)?.id : undefined;
    // At Station's own computer the owner stays the owner.
    const elsewhere = (credential: string | undefined) =>
      credential &&
      security.credentialLocality(credential) !== 'home-possession'
        ? identify(credential)
        : undefined;
    const bearer = parseStrictBearer(
      request.headers.get('authorization') ?? undefined,
    );
    const cookie = parseDeviceSessionCookie(
      request.headers.get('cookie') ?? undefined,
      (candidate) => identify(candidate) !== undefined,
    );
    const native = getRuntimeNativeDeviceProofPrincipal(request)?.deviceId;
    for (const id of new Set([native, identify(bearer), identify(cookie)]))
      if (id) devicePersonChanged(id);
    for (const id of new Set([native, elsewhere(bearer), elsewhere(cookie)]))
      if (id) context.operatorSessions?.endOnDevice(id);
  };
  context.app.route(
    '/api/account-auth/continuations',
    createApplicationSessionRoutes(context.applicationSessions, signedInOrOut),
  );
  if (context.nativeRelayEnrollment) {
    const nativeRoutes = createNativeRelayEnrollmentRoutes(
      context.nativeRelayEnrollment,
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/begin',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/login',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/register',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/finalize',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/activate',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/status',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.post(
      '/.well-known/station/v1/relay/native-enrollment/cancel',
      (c) => nativeRoutes.fetch(c.req.raw),
    );
    context.app.route(
      '/api/pairing/native-relay-enrollments',
      createNativeRelayEnrollmentOperatorRoutes(context.nativeRelayEnrollment),
    );
  }
  const relayCapabilityDeps = {
    resolveActor: (c: Context) => resolveOrchestrationRequestPrincipal(c),
    isManager: (request: Request) =>
      hasRelayManagementAuthority(
        request,
        context.environmentSecurityService,
        context.environmentSecurityService.devicePairing,
      ),
  };
  if (context.relayInvitationOwner && context.nativeSurfaceRegistry)
    context.app.route(
      '/api/relay-management',
      createRelayManagementRoutes({
        ...relayCapabilityDeps,
        owner: context.relayInvitationOwner,
        registry: context.nativeSurfaceRegistry,
        managedRemoteRefusal: () =>
          context.managedPolicy &&
          !managedPolicyAllowsRemoteClients(context.managedPolicy.summary)
            ? managedRemoteClientsDenial(context.managedPolicy.summary)
            : undefined,
        enrollment: context.nativeRelayEnrollment,
        actorCurrency: (request, actor) =>
          captureRelayManagementActor(
            request,
            actor,
            context.environmentSecurityService.devicePairing,
            context.deploymentAuthentication?.service,
          ),
        captureDecision: (request, subjectId, actor) =>
          captureRelayManagementApproval(
            request,
            subjectId,
            context.environmentSecurityService,
            context.environmentSecurityService.devicePairing,
            actor,
            captureRelayManagementActor(
              request,
              actor,
              context.environmentSecurityService.devicePairing,
              context.deploymentAuthentication?.service,
            ),
          ),
        recordDecision: (request, operation, subject) => {
          const native = getRuntimeNativeDeviceProofPrincipal(request);
          const principal = getRuntimeAuthenticatedRequestPrincipal(request);
          const account = operatorProofRequest(request)
            ? undefined
            : context.deploymentAuthentication?.service.current(request);
          context.logger.info('Remote access management decision', {
            operation,
            subject,
            actorPrincipalId:
              account?.kind === 'authenticated'
                ? account.principal.id
                : roomRequestPrincipals.get(request)?.id,
            actorDeviceId:
              native?.deviceId ??
              (principal?.authority === 'device-credential'
                ? context.environmentSecurityService.identifyDevice(
                    principal.credential,
                  )?.id
                : undefined),
            authority: native ? 'native-device-proof' : principal?.authority,
          });
        },
      }),
    );
  else
    context.app.route(
      '/api/relay-management',
      createUnconfiguredRelayManagementRoutes(relayCapabilityDeps),
    );
  if (context.nativeSurfaceRegistry)
    context.app.route(
      '/api/pairing/native-relay-surfaces',
      createNativeRelaySurfaceRoutes({
        registry: context.nativeSurfaceRegistry,
        security: context.environmentSecurityService,
      }),
    );
  if (context.relayEnrollment) {
    const relayEnrollmentRoutes = createRelayEnrollmentRoutes(
      context.relayEnrollment,
    );
    context.app.post('/.well-known/station/v1/relay/enrollment/begin', (c) =>
      relayEnrollmentRoutes.fetch(c.req.raw),
    );
    context.app.post('/.well-known/station/v1/relay/enrollment/login', (c) =>
      relayEnrollmentRoutes.fetch(c.req.raw),
    );
    context.app.post('/.well-known/station/v1/relay/enrollment/finalize', (c) =>
      relayEnrollmentRoutes.fetch(c.req.raw),
    );
    context.app.post('/.well-known/station/v1/relay/enrollment/activate', (c) =>
      relayEnrollmentRoutes.fetch(c.req.raw),
    );
  }
  context.app.route(
    '/api/account-auth',
    createDeploymentAuthenticationRoutes(
      context.deploymentAuthentication && {
        ...context.deploymentAuthentication,
        stationName: () => {
          try {
            return (
              context.configLoader.readAppConfigSync().stationName?.trim() ||
              undefined
            );
          } catch {
            // Settings that can't be read must not end anybody's sign-in.
            return undefined;
          }
        },
      },
      context.projectMembership && context.deploymentAuthentication
        ? (request, token, environment) =>
            context.projectMembership!.accept(token, {
              async current() {
                const account =
                  await context.deploymentAuthentication!.service.authenticate(
                    request,
                  );
                if (account.kind !== 'authenticated')
                  throw new ProjectMembershipRefusal('forbidden');
                let accountOwnsPerson: boolean;
                try {
                  accountOwnsPerson = accountSessionOwnsPerson(request);
                } catch (error) {
                  if (!(error instanceof PrincipalUnresolvedError)) throw error;
                  throw new ProjectMembershipRefusal('forbidden');
                }
                const ingress = identifyIngress({
                  env: environment,
                  req: {
                    header: (name) => request.headers.get(name) ?? undefined,
                  },
                });
                if (
                  ingress &&
                  !accountOwnsPerson &&
                  deploymentHumanPrincipal(
                    ingress.provider,
                    ingress.subject,
                    ingress.subject,
                  ).id !== account.principal.id
                )
                  throw new ProjectMembershipRefusal('forbidden');
                return {
                  principal: account.principal,
                  verifiedEmails: account.session.contacts.map(
                    (contact) => contact.value,
                  ),
                };
              },
              async operator() {
                throw new ProjectMembershipRefusal('forbidden');
              },
            })
        : undefined,
      context.projectMembership
        ? (token) => context.projectMembership!.previewInvitation(token)
        : undefined,
      context.localAccounts?.service ===
        context.deploymentAuthentication?.service
        ? context.localAccounts?.signOutBrowserOrigins
        : undefined,
      signedInOrOut,
    ),
  );
  context.app.route(
    '/api/home-authority',
    createHomeAuthorityRoutes(
      context.environmentSecurityService,
      createPersonalHomeAuthorityDatabase(
        context.configLoader.getProjectHomeDir(),
        process.env[HOME_AUTHORITY_DATABASE_ENV],
      ),
      {
        peers: peerCredentialStore,
        preview: context.featurePreviews.stationFleet,
      },
    ),
  );
  // Shared resolver keeps project and Registry catalog projections identical.
  const layoutCatalog = new DistributionProfileService(
    context.configLoader.getProjectHomeDir(),
    context.appConfig.distributionProfile,
    context.orchestrationEventStore?.createPackageMcpAdmissionJournal(),
  );
  // A plugin contribution's lifecycle generation exists only under a sealed
  // epoch: sealed once here, at start, and never during a catalog read.
  // Unreadable revisions are left as they are, and every plugin generation
  // stays unissued (`null`) until they are repaired.
  try {
    if (layoutCatalog.sealLifecycleHistory() === 'invalid')
      context.logger.warn?.(
        'Distribution lifecycle revisions are unreadable; plugin lifecycle generations stay unissued until they are repaired',
      );
  } catch (error) {
    context.logger.warn?.(
      'Distribution lifecycle history could not be sealed; plugin lifecycle generations stay unissued',
      { error: error instanceof Error ? error.message : error },
    );
  }
  const kitObservabilityRegistry = new StationKitObservabilityRegistry(
    new StationKitObservabilityHost({
      supported_contract_versions: ['1.0'],
      capabilities: [
        'standard_views',
        'mcp_apps_resource_bridge',
        'resource.open',
        'proposal.review',
      ],
    }),
    {
      statePath: join(
        context.configLoader.getProjectHomeDir(),
        'config',
        'kit-observability-lifecycle.json',
      ),
    },
  );
  // These public routes register before the security CORS middleware (so they
  // stay unauthenticated), which means that middleware only handles their
  // OPTIONS preflight — the actual GET/POST responses would ship without an
  // Access-Control-Allow-Origin header, so a cross-origin webview (the native
  // mobile shell, origin http://tauri.localhost) can complete the preflight
  // but is then blocked from reading the response. That silently breaks both
  // the pairing handshake and the ongoing reachability probe. Echo the trusted
  // origin onto every public /.well-known/station/v1 response so these
  // cross-origin discovery/pairing calls actually resolve.
  configurePublicDiscoveryCors(context.app, new Set(allowedOrigins));
  // These are the only unauthenticated HTTP routes. Register them before the
  // fail-closed middleware so a future business mount cannot accidentally
  // inherit public access from a broad path prefix.
  const peerChatPreview = hostedTenantRegistry
    ? undefined
    : context.featurePreviews.bind({
        id: 'paired-station-chats',
        label: 'Paired Station chats',
        description:
          'Start and continue chats on paired Stations. Messages use the selected Station’s providers and credits.',
      });
  const sharedProjectRooms = Boolean(
    context.projectMembership || context.deploymentAuthentication,
  );
  configureRuntimePublicRoutes(
    context.app,
    context.environmentSecurityService,
    () =>
      peerChatPreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) === true,
    sharedProjectRooms,
  );
  // Shared between the public local-grant route below and the authenticated
  // `/api/pairing/**` host routes so a same-user self-authorization and an
  // operator-approved pairing land in the same log, at the same volume
  // (station#1715).
  const pairingApprovalAudit = (record: PairingApprovalAuditRecord) =>
    context.logger.warn(
      record.event === 'station.pairing.approved'
        ? 'Device pairing approved'
        : record.event === 'station.pairing.match_mismatch'
          ? 'Device pairing number mismatch'
          : 'Device pairing approval refused',
      { ...record },
    );
  const pairingAuthFailureAudit = (record: PairingAuthFailureAuditRecord) =>
    context.logger.warn('Pairing authentication attempt rejected', {
      ...record,
    });
  // One set of browser sign-in capabilities for both exchanges that mint
  // them: the local-grant secret's and host enrollment's `browser` purpose.
  const uiBootstrapCapabilities = new UiBootstrapCapabilities();
  configureDevicePairingPublicRoutes(
    context.app,
    context.environmentSecurityService.devicePairing,
    {
      operatorCli: () =>
        operatorCliCommand(context.buildProvenanceSnapshot?.channel),
      stationName: async () => {
        const name = resolveStationName(
          (await context.configLoader.loadAppConfig()).stationName,
        );
        // "the host" is the resolver's no-name answer, not a name.
        return name === 'the host' ? undefined : name;
      },
      machineLoadSharing,
      originPolicy,
      localGrant: {
        secretPath: join(
          context.configLoader.getProjectHomeDir(),
          'runtime',
          'local-grant.secret',
        ),
      },
      uiBootstrapToken: process.env.STATION_UI_BOOTSTRAP_TOKEN,
      uiBootstrapCapabilities,
      audit: pairingApprovalAudit,
      authFailureAudit: pairingAuthFailureAudit,
      authFailureSourceId: (source) =>
        context.environmentSecurityService.pseudonymizePairingAuditSource(
          source,
        ),
      // Capture this child process's launch identity once. The local startup
      // proof must answer for the exact sidecar that owns the grant secret,
      // never for mutable request input or a later environment replacement.
      startupIdentity: () => ({
        instanceId: process.env.STATION_INSTANCE_ID ?? '',
        bootId: process.env.STATION_BOOT_ID ?? '',
      }),
      resolvePublicIngressOrigin: publicIngressOriginResolver(context.port)
        .resolve,
      accountAuthentication: context.deploymentAuthentication?.service,
      localAccountsEnabled: runtimeSecurity.localAccountsEnabled,
      relayEnrollment: context.relayEnrollment,
    },
  );
  // #6019: the Station app and CLI on this computer enroll over the pinned
  // listener. The routes refuse every caller until that listener exists.
  configureHostEnrollmentRoutes(context.app, {
    pairing: context.environmentSecurityService.devicePairing,
    listener: () => pinnedHostListenerFor(context.configLoader),
    uiBootstrap: uiBootstrapCapabilities,
    audit: (record) =>
      context.logger.warn(
        record.event === 'station.host_enrollment.issued'
          ? 'Host enrollment issued a credential'
          : 'Host enrollment refused',
        { ...record },
      ),
  });
  // station#1423. ONE service instance for both families: the operator mints
  // and revokes through the authenticated `/api/shares` mount below, and the
  // share holder reads through the public route registered here. Two
  // instances would mean two stores and a revocation that never reached the
  // reader.
  const answerShareService = new AnswerShareService({
    store: new AnswerShareStore({
      homeDir: context.configLoader.getProjectHomeDir(),
    }),
    sessions: context.orchestrationService,
    // station#1598. The claim this line makes is "this Station has no channel
    // log, so no answer it mints has a channel coordinate" — stated here,
    // where it can be read and challenged, rather than reached by a default
    // inside the service that could not tell that fact from an unwired
    // observer. The day a channel log exists, this symbol goes away and the
    // compiler names this call site.
    channelObserver: NO_CHANNEL_LOG_OBSERVER,
  });
  // station#1423 M-1: deliberately NOT `consumePairingAttempt(pairingPeer(c))`.
  // Every browser reaches this route through the UI proxy, so the socket peer
  // is `127.0.0.1` for all of them and a peer-keyed bucket is one global
  // bucket that any single client could spend to 429 the whole public share
  // surface. See `createAnswerShareViewBudget` for the two-budget shape that
  // replaces it. One instance per process, so the windows actually accumulate.
  const answerShareViewBudget = createAnswerShareViewBudget();
  context.app.post(PUBLIC_ANSWER_SHARE_VIEW_PATH, async (c) => {
    const outcome = await handleAnswerShareView({
      request: c.req.raw,
      service: answerShareService,
      budget: answerShareViewBudget,
      // #2561: the viewer is anonymous; the token is the capability, and the
      // service reads the answer as the sharer recorded at mint. The cached
      // OS alias is neither, and owns no UI-created chat, so passing it made
      // every share of a real chat "no longer available". Hosted views keep
      // the request's tenant-bound authority, whose user is the alias too;
      // `/api/shares` refuses hosted mints until the hosted view reads as the
      // recorded sharer within its tenant.
      authority:
        hostedTenantRegistry === undefined
          ? undefined
          : readAuthorityForRequest(c.req.raw),
      readBoundedBody: readBoundedRequestBody,
    });
    return outcome.kind === 'rate-limited'
      ? c.json({ error: 'rate_limited' }, 429)
      : c.json(outcome.result, outcome.status);
  });
  // station#1195: the built-in station-control MCP server's HTTP/SSE
  // endpoint — a THIRD auth category, neither "public" (unauthenticated)
  // nor "normal session-authed". It has its own bespoke auth (a per-session
  // minted token in the URL query string, see station-control-mcp-token.ts)
  // and its `mcp-token` capability-table entry leaves that query token for
  // this handler rather than treating it as a pairing credential.
  const answerAssessmentModule = new AnswerAssessmentModule(
    context.configLoader.getProjectHomeDir(),
    {
      read: (sessionId, turnId, authority) =>
        context.orchestrationService.sessionQueries.readAnswerBasis?.(
          { type: 'answer-basis', threadId: sessionId, turnId },
          authority,
        ) ?? Promise.resolve({ status: 'unavailable' as const }),
    },
    ({ sessionId, turnId, revision, active }) =>
      context.eventBus.emit(ANSWER_ASSESSMENT_UPDATED_EVENT, {
        sessionId,
        turnId,
        revision,
        active,
      }),
  );
  const answerNarrativeBindingModule = new AnswerNarrativeBindingModule(
    context.configLoader.getProjectHomeDir(),
    {
      read: (sessionId, turnId, authority) =>
        context.orchestrationService.sessionQueries.readAnswerBasis?.(
          { type: 'answer-basis', threadId: sessionId, turnId },
          authority,
        ) ?? Promise.resolve({ status: 'unavailable' as const }),
      readProjectScope: (sessionId) =>
        context.orchestrationEventStore?.readConversationProjectScope(
          sessionId,
        ),
    },
    new FlowAgentsRetainedNarrativeOwner(resolveWorkspacePath),
    ({ sessionId, turnId, revision, active }) =>
      context.eventBus.emit(ANSWER_NARRATIVE_UPDATED_EVENT, {
        sessionId,
        turnId,
        revision,
        active,
      }),
  );
  const reviewedSourceBasisResolver = new ReviewedSourceBasisResolver({
    packageMcpJournal:
      context.orchestrationEventStore?.createPackageMcpAdmissionJournal(),
    projectHomeDir: context.configLoader.getProjectHomeDir(),
    logger: context.logger,
  });
  // Surface rejected input Station itself built: an internal invariant, not an
  // owner gap. Logged once per read so it cannot hide behind a fallback gap.
  const reportBasisCompositionInvariant = (
    error: StationBasisCompositionInvariantError,
    taskId?: string,
  ) =>
    context.logger.error('Station Basis composition invariant failed', {
      ...error.identity,
      ...(taskId ? { taskId } : {}),
      surfaceGapCode: error.surfaceGap.code,
      surfaceGapMessage: error.surfaceGap.message,
    });
  const exactAnswerBasis = createExactAnswerBasisModule({
    hosted: isHostedTenantExecutionRequired,
    reportCompositionInvariant: reportBasisCompositionInvariant,
    canReadSession: (sessionId, authority) =>
      context.orchestrationService.canUserReadSession(sessionId, authority),
    readAnswer: async (sessionId, turnId, authority) =>
      context.orchestrationService.sessionQueries.readAnswerBasis?.(
        { type: 'answer-basis', threadId: sessionId, turnId },
        authority,
      ),
    readAssessment: ({ authorizedAnswer, authority, current }) =>
      answerAssessmentModule.readExactAnswerAssessmentWithReviewedSource({
        authorizedAnswer,
        authority,
        current,
      }),
    readNarrative: ({ authorizedAnswer, authority, current }) =>
      answerNarrativeBindingModule.readExactAnswerNarrative({
        authorizedAnswer,
        authority,
        current,
      }),
    readReviewedSource: ({ answer, assessment, authority, current }) =>
      reviewedSourceBasisResolver.read({
        answer,
        assessment,
        authority,
        current,
      }),
  });
  const sessionWorkItems = context.orchestrationEventStore
    ? createSessionWorkItemModule({
        eventStore: context.orchestrationEventStore,
        canReadSession: (sessionId, authority) =>
          context.orchestrationService.canUserReadSession(sessionId, authority),
      })
    : undefined;
  // The inventory is runtime-composed with the same exact-answer module used
  // by direct Basis reads; OrchestrationService remains free of Surface owners.
  const sessionInventory = createSessionInventoryModule({
    sessionOutputs: context.orchestrationService.sessionOutputs,
    readWholeSessionEvents: (
      threadId,
      frozenHighWater,
      continuation,
      group,
      limit,
    ) =>
      context.orchestrationEventStore?.listSessionInventoryEvents(threadId, {
        frozenHighWater,
        continuation,
        group,
        limit,
      }) ?? { events: [], highWater: 0 },
    readWholeSessionHighWater: (threadId) =>
      context.orchestrationEventStore?.readSessionInventoryHighWater(
        threadId,
      ) ?? 0,
    canReadSession: (threadId, authority) =>
      context.orchestrationService.canUserReadSession(threadId, authority),
    readExactAnswerBasis: exactAnswerBasis.read,
    readAnswerLineage: (sessionId, turnId) =>
      context.orchestrationEventStore?.readAnswerInventoryLineage(
        sessionId,
        turnId,
      ) ?? { status: 'corrupt' },
    readAnswerBasis: (threadId, turnId, authority) =>
      context.orchestrationService.sessionQueries.readAnswerBasis?.(
        { type: 'answer-basis', threadId, turnId },
        authority,
      ) ?? Promise.resolve({ status: 'unavailable' as const }),
    issueCursor: (cursor) =>
      context.orchestrationEventStore?.issueSessionInventoryCursor(cursor) ??
      '',
    readCursor: (cursor) =>
      context.orchestrationEventStore?.readSessionInventoryCursor(cursor),
    sessionWorkItems,
    conversationForSession: (sessionId) =>
      context.orchestrationEventStore?.conversationForSession(sessionId),
  });
  const currentLocalProjectId = (slug: string): string | undefined => {
    try {
      return context.storageAdapter.getProject(slug).id;
    } catch {
      return undefined;
    }
  };
  const resolveAgentDispatchActor = createAgentDispatchActorResolver(
    resolveStationControlCallerRecord,
  );
  // #2601: what a dispatch's delegation context is derived from: the verified
  // caller's own session records and its Agent's policy (a registry default
  // Agent with no stored spec takes the default policy).
  const requestDelegationSources: RequestDelegationSources = {
    isInternalRequest: isStationInternalRequest,
    resolveCaller: (request) =>
      resolveStationControlCallerForRequest(
        request,
        resolveStationControlCallerRecord,
      ),
    startedMetadata: (threadId) =>
      context.orchestrationService.firstStartedMetadataOfThread(threadId),
    sessionEngine: (threadId) =>
      context.orchestrationService.firstStartedEngineOfThread(threadId),
    loadAgentSpec: (agentSlug) => context.agentService.getAgent(agentSlug),
    isRegistryDefaultAgent: async (agentSlug) =>
      (
        await loadOrCreateAgentRegistry(context.configLoader)
      ).defaultAgents.some((agent) => String(agent.id) === agentSlug),
  };
  // Who a session a non-orchestration route starts belongs to, decided
  // exactly as `/api/orchestration` decides it for a start (B2): a request
  // carrying Station's internal token is an agent, whose session is the
  // verified caller's or, unverified, readable by the operator's account and
  // acting for no one.
  const sessionOwnerForRequest = (principalId: string, request: Request) =>
    sessionOwnerStampFor(principalId, resolveAgentDispatchActor(request));
  if (context.pluginGatewaySource)
    context.app.route('', createPluginToolGatewayRoutes());
  context.app.route('', createEngineOAuthProxyRoutes());
  context.app.route(
    '',
    createStationControlMcpRoutes({
      port: context.port,
      hostedTenantRegistry,
      resolveCallerRecord: resolveStationControlCallerRecord,
      resolveExternalClientProjectId: currentLocalProjectId,
    }),
  );
  context.app.route(
    '',
    createStationControlMcpRoutes({
      port: context.port,
      hostedTenantRegistry,
      resolveCallerRecord: resolveStationControlCallerRecord,
      serverId: 'station-knowledge',
    }),
  );
  context.app.route(
    '/api/orchestration',
    createStationControlExternalClientRoutes({
      port: context.port,
      isHosted: isHostedTenantExecutionRequired,
      resolveRecord: resolveStationControlCallerRecord,
      currentProjectId: currentLocalProjectId,
      issuerAuthority: context.environmentSecurityService.devicePairing,
    }),
  );
  context.app.route(
    '/api/orchestration',
    createStationControlCallerRoutes({
      resolveRecord: resolveStationControlCallerRecord,
    }),
  );
  const ruleChatEvents = context.orchestrationEventStore;
  /** Whether a rule may write into the chat it names. */
  const automationRuleChat = ruleChatEvents
    ? {
        ruleChatRefusal: (threadId: string) =>
          ruleChatRefusal(
            {
              orchestration: context.orchestrationService,
              eventStore: ruleChatEvents,
            },
            threadId,
          ),
      }
    : {};
  let reactiveWatches:
    | ReturnType<typeof configureRuntimeSupportServices>['reactiveWatches']
    | undefined;
  let githubWebhookIntake:
    | ReturnType<typeof configureRuntimeSupportServices>['githubWebhookIntake']
    | undefined;
  // #3161 `declare_pull_request`'s REST side: its own leaf, the verified
  // caller's own session, the one dispatch scope rule.
  context.app.route(
    '/api/orchestration',
    createDeclarePullRequestRoutes({
      isInternalRequest: isStationInternalRequest,
      scope: stationControlDispatchScope,
      declare: (input) =>
        context.orchestrationService.declareStationControlPullRequest(input),
    }),
  );
  context.app.route(
    '/api/orchestration',
    createReactiveWatchRoutes({
      isInternalRequest: isStationInternalRequest,
      scope: stationControlDispatchScope,
      preview: automationActionsPreview,
      get watches() {
        return reactiveWatches;
      },
    }),
  );
  // #4003: one tracker reader for this route composition: Start Task, the
  // Task's linked-item header and `get_task_brief` all read through it.
  const workItemObserver =
    context.workItemObserver ?? new GitHubWorkItemObserver();
  // Epic #4003 `get_task_brief`'s REST side: the verified caller's own
  // session, the Task its immutable room execution binding names.
  const taskBriefSource = composeTaskBriefSource({
    workingConfiguration: context.projectWorkingConfiguration?.forTask,
    learningContext: (task, owner) =>
      context.learningReview?.forTask(task, owner) ??
      Promise.resolve(undefined),
    taskGraph: context.taskGraphService,
    eventStore: context.orchestrationEventStore,
    sessionReadModel: context.orchestrationService,
    readAuthorityForUser: readAuthorityForExecution,
    localProjectIdFor: (identity) =>
      localProjectIdFor(context.projectService, identity),
    roomRuntime: () => projectTaskRoomRuntime,
    workItemObserver,
    ...(context.taskFollowUps ? { followUps: context.taskFollowUps } : {}),
    logger: context.logger,
    // #5869: a held chat's last turn is not in another Session's brief.
    ...(automationChatHold
      ? {
          heldFrom: (target: string, viewer: string) =>
            automationChatHold.heldFrom(target, { sessionId: viewer }),
        }
      : {}),
  });
  // With no orchestration store there is no Session to hold, so the binding
  // says so; left unbound, the brief would withhold every other Session.
  if (context.automationChatHoldForBrief)
    context.automationChatHoldForBrief.current = automationChatHold
      ? (target, viewer) =>
          automationChatHold.heldFrom(target, { sessionId: viewer })
      : () => false;
  context.orchestrationService.bindMandatoryTaskContextVerifier(
    (sessionId, digest) =>
      taskBriefSource.assertMandatoryContextCurrent(sessionId, digest),
  );
  context.app.route(
    '/api/orchestration',
    createTaskBriefRoutes({
      isInternalRequest: isStationInternalRequest,
      scope: stationControlDispatchScope,
      readBrief: (sessionId) => taskBriefSource.forSession(sessionId),
      readListing: (sessionId, include) =>
        taskBriefSource.listingForSession(sessionId, include),
    }),
  );
  // #5065 Project memory tools' REST side: the verified caller's own
  // Session, and the Project that Session's start recorded.
  if (context.projectCoordination) {
    const projectCoordination = context.projectCoordination;
    context.app.route(
      '/api/orchestration',
      createProjectMemoryToolRoutes({
        // The memory is the Project owner's: an Agent of anyone else's
        // Session in the Project is refused it.
        sessionOwnerMayReadMemory: (sessionId, projectSlug) =>
          chatOwnerMayReadProjectMemory({
            chatOwnerId:
              context.orchestrationService.sessionRecordedOwnerId(sessionId),
            projectSlug,
            readByOthers: context.orchestrationService.readByOthers(sessionId),
          }),
        actingPersonMayChangeMemory: (principalId, projectSlug) =>
          chatOwnerMayReadProjectMemory({
            chatOwnerId: principalId,
            projectSlug,
            // Asked about the person only; the session was refused above.
            readByOthers: false,
          }),
        isInternalRequest: isStationInternalRequest,
        scope: stationControlDispatchScope,
        enabled: projectCoordination.enabled,
        memory: projectCoordination.memory,
        projectOfSession: (sessionId) => {
          const slug =
            context.orchestrationService.firstStartedMetadataOfThread(
              sessionId,
            )?.projectSlug;
          return typeof slug === 'string' &&
            context.projectService
              .listProjects()
              .some((project) => project.slug === slug)
            ? slug
            : undefined;
        },
        authorLabel: (sessionId) => {
          const metadata =
            context.orchestrationService.firstStartedMetadataOfThread(
              sessionId,
            );
          const agent = metadata?.agentSlug;
          return typeof agent === 'string' && agent ? agent : 'Agent';
        },
      }),
    );
  }
  // #4003 `task_summary_update` and `task_record`'s REST side: the verified
  // caller's own Session; the room runtime derives its Task from the
  // immutable execution binding. Composed later in this function, so the
  // runtime is read at request time.
  context.app.route(
    '/api/orchestration',
    createTaskMemoryRoutes({
      isInternalRequest: isStationInternalRequest,
      scope: stationControlDispatchScope,
      get updateSummary() {
        const runtime = projectTaskRoomRuntime;
        return runtime
          ? (
              input: Parameters<
                ProjectTaskRoomRuntime['updateTaskSummaryForSession']
              >[0],
            ) => runtime.updateTaskSummaryForSession(input)
          : undefined;
      },
      get writeRecord() {
        const runtime = projectTaskRoomRuntime;
        return runtime
          ? (
              input: Parameters<
                ProjectTaskRoomRuntime['writeTaskRecordForSession']
              >[0],
            ) => runtime.writeTaskRecordForSession(input)
          : undefined;
      },
    }),
  );
  const hostSettings =
    !hostedTenantRegistry && !isHostedTenantExecutionRequired();
  context.app.route(
    '/api/feature-previews',
    createFeaturePreviewRoutes(context.featurePreviews, context.logger, {
      hostSettings,
      coordinatorNotes:
        servesCoordinatorSession({
          hosted: hostedTenantRegistry !== undefined,
        }) && context.orchestrationEventStore !== undefined,
      externalSessionHistory: context.externalSessionHistory?.settings,
      // The same condition as `chatLogApproval` below, which offers the card.
      chatLogRequests: isHostedTenantExecutionRequired()
        ? undefined
        : async () =>
            (await context.configLoader.loadAppConfig())
              .chatServerLogApproval === true,
    }),
  );
  // #2144 slice 5: the agent-facing settings deep-link registry. Its own
  // top-level prefix rather than a leaf under `/config`, so an enumeration
  // that carries no stored values is not tiered with the route that reads
  // and writes them.
  context.app.route('/api/settings', createSettingsRegistryRoutes());
  // #4516: the value-free summary of the managed policy this process
  // loaded, plus its fingerprint. Same family tier as the registry above.
  context.app.route(
    '/api/settings/managed-policy',
    createManagedPolicyRoutes(context.managedPolicy ?? null),
  );

  if (context.nativeDeviceProofBindings) {
    context.app.route(
      '/api/auth/native-device-bindings',
      createNativeDeviceProofSelfReceiptRoutes({
        bindings: context.nativeDeviceProofBindings,
        security: context.environmentSecurityService,
      }),
    );
    context.app.route(
      '/api/pairing/native-device-bindings',
      createNativeDeviceProofBindingRoutes({
        bindings: context.nativeDeviceProofBindings,
        operatorAuthority: new NativeDeviceProofOperatorAuthority(),
        security: context.environmentSecurityService,
      }),
    );
  }

  // Set once the grant stores exist below: whether a grant a removed device
  // made is still there to revoke.
  let grantStillActive:
    | ((grant: { kind: 'autopilot' | 'delegation'; id: string }) => boolean)
    | undefined;
  configureDevicePairingHostRoutes(
    context.app,
    context.environmentSecurityService.devicePairing,
    {
      grantStillActive: (grant) => grantStillActive?.(grant) ?? true,
      operatorCli: () =>
        operatorCliCommand(context.buildProvenanceSnapshot?.channel),
      resolveOwnedIngressOrigins: publicIngressOriginResolver(context.port)
        .resolveOwned,
      endpointCheck: {
        environmentId: async () =>
          (await context.environmentSecurityService.getPublicHandshake())
            .environmentId,
        runner: createTailscaleRunner(),
      },
      ...(context.hostReachabilityPreview
        ? {
            reachability: hostReachabilityRouteOptions(
              context,
              context.hostReachabilityPreview,
              localClientsOnly,
            ),
          }
        : {}),
      groups: {
        groupOf: (principalId) =>
          context.environmentSecurityService.groupOf(principalId),
        assignments: () =>
          context.environmentSecurityService.groupAssignments(),
        assign: (principalId, group, expectedGroup, assertCurrent) =>
          context.environmentSecurityService.assignGroup(
            principalId,
            group,
            expectedGroup,
            assertCurrent,
          ),
      },
      // An approval by a caller that presented no credential is the disclosed
      // residue being exercised — warn volume, same as a denied remote
      // authentication, so it is readable in the same place.
      audit: pairingApprovalAudit,
      auditDeviceAccess: (record) =>
        context.logger.warn('Device access changed', { ...record }),
      machineLoadSharing,
      allowedAddresses: {
        store: allowedAddresses,
        fixed: () =>
          describeFixedStationOrigins({
            port: context.port,
            host: context.host,
          }),
        isStationPage: (origin) => originPolicy.admits(origin),
      },
      auditAllowedAddress: (record) =>
        context.logger.warn('Allowed address changed', { ...record }),
      verifyOperatorCredential: (credential) =>
        context.environmentSecurityService.verifyOperatorCredential(credential),
      isApprovalCurrent: (request) =>
        isRuntimeRequestPrincipalCurrent(
          request,
          context.environmentSecurityService,
        ),
      pairingDecisionFor: (request, pending) =>
        runtimePairingDecisionFor(
          request,
          pending,
          context.environmentSecurityService,
        ),
      ...(context.readOwnLogin ? { readOwnLogin: context.readOwnLogin } : {}),
      mayDenyPairingRequest: (request, requestId) =>
        runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          {
            method: 'DELETE',
            path: `/api/pairing/requests/${encodeURIComponent(requestId)}`,
          },
        ),
      connectedClientPresence,
      clientPresenceAvailable: hostedTenantRegistry === undefined,
      isRequestPrincipalCurrent: (request) =>
        isRuntimeRequestPrincipalCurrent(
          request,
          context.environmentSecurityService,
        ),
      accountAuthentication: context.deploymentAuthentication?.service,
      relayEnrollment: context.relayEnrollment,
      resetFullAccessGrantedBy: (input) =>
        context.orchestrationService.resetFullAccessGrantedBy(input),
      // #2894 S1 (D2, observe first): count every use, warn on off-host ones.
      observeOperatorCredentialUse: (record) =>
        reportOperatorCredentialUse(record, {
          counter: operatorCredentialDeviceAdminUses,
          logger: context.logger,
        }),
      operatorPasskeys: context.operatorPasskeys,
      operatorSessions: context.operatorSessions,
      consentChannel: context.consentChannel,
    },
  );

  // Live config, not the boot snapshot: the catalogue must be fetched from the
  // region the inference path would use right now (station#1557).
  context.app.route(
    '/api/models',
    createModelsRoutes({
      getAppConfig: () => context.configLoader.loadAppConfig(),
      // station#3399: the catalogue is a single global answer, so it consults
      // the FIRST enabled Bedrock connection's configured auth. That is exactly
      // right when a Station has one Bedrock connection (the common case) and
      // arbitrary when it has several: inference resolves auth per connection,
      // and this route has no connection to resolve for.
      // The saved record, never `connectionService.listConnections()`: that
      // checks every provider first, on each read of these lists.
      getBedrockConnection: () => {
        const bedrock = context.providerService
          .listProviderConnections()
          .find(({ type, enabled }) => type === 'bedrock' && enabled);
        return (
          bedrock && {
            auth: resolveBedrockConnectionAuth(bedrock),
            testedAt: context.connectionService.testedAt(bedrock.id),
          }
        );
      },
    }),
  );
  // #3851: the server's own update lifecycle, one per runtime. It checks
  // once after boot and when a newer client connects (below), never on a
  // schedule; see the coordinator's header.
  const installing = createInstalling({
    home: context.configLoader.getProjectHomeDir(),
    terminals: () => context.scopedTerminals.sessions,
  });
  const githubTool = new GitHubTool(context.configLoader.getProjectHomeDir());
  // Not while Station starts; a copy it never fetched is left alone.
  setTimeout(() => {
    void renewGitHubTool(githubTool, installing.installations).catch(
      (error: unknown) =>
        context.logger.warn('GitHub’s tool was not renewed', { error }),
    );
  }, 60_000).unref();
  const serverUpdate = new ServerUpdateCoordinator({
    provenance: resolveThisServerProvenance,
    // #4522: the managed policy's update limit, loaded once at startup.
    options: {
      managedUpdates: context.managedPolicy?.document.limits?.updates ?? null,
    },
    readDownloadPolicy: async () =>
      (await context.configLoader.loadAppConfig()).serverUpdateDownloadPolicy,
    // An installation is running work as well: a restart would cut it off.
    reserveIdleRestart: async () =>
      withoutInstallation(installing.installations, () =>
        context.orchestrationService.reserveIdleRestart(),
      ),
    reserveRestartReview: async () =>
      withoutInstallation(installing.installations, () =>
        context.orchestrationService.reserveRestartReview(),
      ),
    subscribe: (listener) => context.eventBus.subscribe(listener),
    publish: (state) =>
      context.eventBus.emit(SERVER_EVENTS.SERVER_UPDATE_CHANGED, state),
    logger: context.logger,
  });
  const systemRouteDeps = createRuntimeSystemRouteDeps(context);
  context.app.route(
    '/api/system',
    createSystemRoutes(
      {
        ...systemRouteDeps,
        stationStorage: hostSettings
          ? createStationStorageProbe(
              context.configLoader.getProjectHomeDir(),
              context.featurePreviews.stationFleet,
            )
          : undefined,
        keepAwake: context.keepAwake,
        // A hosted deployment's machine is not its tenants' to inspect.
        machineLoad:
          hostSettings && systemRouteDeps.resourcePosture
            ? createMachineLoadProbe({
                posture: systemRouteDeps.resourcePosture,
                storage: createStationStorageProbe(
                  context.configLoader.getProjectHomeDir(),
                ),
              })
            : undefined,
        connectedStation: (request) => {
          const deviceId =
            getRuntimeAuthenticatedRequestPrincipal(request)?.deviceId;
          return deviceId &&
            resolveInboundDeviceKindForRequest(request, (credential) =>
              context.environmentSecurityService.identifyDevice(credential),
            ) === 'delegation'
            ? { sharesMachineLoad: machineLoadSharing.isShared(deviceId) }
            : undefined;
        },
        workload: {
          hostSettings,
          resolveCallerSession: (request) =>
            resolveStationControlCallerForRequest(
              request,
              resolveStationControlCallerRecord,
            )?.sessionId ?? null,
        },
        serverUpdate,
        listRunningTurnsFor: async (c) => {
          // What the restart would stop: every session with an active turn,
          // ephemeral ones included, the same set apply-when-idle counts
          // (review round 2 item 4). The caller sees the titles it may read;
          // every other one is counted in hiddenCount.
          const running =
            context.orchestrationService.listActiveTurnThreadIds();
          if (running.length === 0) return { turns: [], hiddenCount: 0 };
          let mine: Awaited<
            ReturnType<OrchestrationService['listSessionReadModel']>
          > = [];
          try {
            mine = await context.orchestrationService.listSessionReadModel(
              conversationReadAuthorityForContext(c),
              { purpose: 'restart-running-turns', threadIds: running },
            );
          } catch {
            mine = [];
          }
          const active = new Set(running);
          const turns = mine
            .filter((session) => active.has(session.threadId))
            .map((session) => ({
              sessionId: session.threadId,
              conversationId: session.conversationId ?? null,
              title: session.displayTitle ?? null,
              engine: session.provider,
              startedAt:
                session.conversationActivity?.openTurn?.startedAt ?? null,
            }));
          return { turns, hiddenCount: running.length - turns.length };
        },
      },
      context.logger,
    ),
  );
  const captureAnalyticsPerson = async (
    requestContext: AuthorityObservationRequestContext,
  ) => {
    const {
      captureAuthorityObservation,
      revalidateAuthorityObservation,
      assertAuthorityObservationLocalCurrent,
      AuthorityObservationRejected,
    } = await import('../../services/identity/authority-observation.js');
    const captured = await captureAuthorityObservation({
      context: requestContext,
      request: requestContext.req.raw,
      runtimePrincipal: getRuntimeAuthenticatedRequestPrincipal(
        requestContext.req.raw,
      ),
      security: context.environmentSecurityService,
      deploymentAuthentication: context.deploymentAuthentication,
      resolveRequestPrincipal: resolveOrchestrationRequestPrincipal,
    });
    if (
      connectedAccountOwnerId(
        resolveOrchestrationRequestPrincipal(requestContext),
      ) === undefined ||
      captured.envelope.principal.id === LOCAL_OPERATOR_PRINCIPAL_ID
    )
      throw new AuthorityObservationRejected(403, 'authority_changed');
    let activation: ReturnType<typeof captureAnalyticsHomeActivation>;
    try {
      activation = captureAnalyticsHomeActivation(
        context.configLoader.getProjectHomeDir(),
      );
    } catch {
      throw new AuthorityObservationRejected(403, 'authority_changed');
    }
    const principal = getRuntimeAuthenticatedRequestPrincipal(
      requestContext.req.raw,
    );
    const device =
      principal?.authority === 'device-credential' &&
      principal.deviceKind === 'device'
        ? context.environmentSecurityService.identifyDevice(
            principal.credential,
          )
        : null;
    if (
      !device?.principalBinding ||
      device.credentialKind === 'personal-token' ||
      principalForDeviceBinding(device.principalBinding).id !==
        captured.envelope.principal.id
    )
      throw new AuthorityObservationRejected(403, 'authority_changed');
    const deviceBinding = JSON.stringify(device.principalBinding);
    const since = Date.now();
    const assertDevice = () => {
      const current = context.environmentSecurityService.devicePairing
        .listDevices()
        .find((item) => item.id === device.id);
      if (
        !current?.principalBinding ||
        JSON.stringify(current.principalBinding) !== deviceBinding ||
        !context.environmentSecurityService.devicePairing.credentialHoldsScope(
          device.id,
          'orchestration:read',
          since,
        )
      )
        throw new AuthorityObservationRejected(403, 'authority_changed');
    };
    const accountCurrent = captured.accountWasAuthenticated
      ? context.deploymentAuthentication?.service.captureCurrentSession(
          requestContext.req.raw,
        )
      : undefined;
    const assertLocalCurrent = () => {
      assertAuthorityObservationLocalCurrent({
        request: requestContext.req.raw,
        captured,
        security: context.environmentSecurityService,
      });
      assertDevice();
      if (captured.accountWasAuthenticated && accountCurrent?.() !== true)
        throw new AuthorityObservationRejected(401, 'authentication_required');
      try {
        activation.assertCurrent();
      } catch {
        throw new AuthorityObservationRejected(403, 'authority_changed');
      }
    };
    assertLocalCurrent();
    return {
      assertLocalCurrent,
      captured,
      authority: conversationReadAuthorityForRequest(requestContext.req.raw),
      assertCurrent: async () => {
        assertDevice();
        await revalidateAuthorityObservation({
          request: requestContext.req.raw,
          captured,
          security: context.environmentSecurityService,
          deploymentAuthentication: context.deploymentAuthentication,
        });
        assertDevice();
        try {
          activation.assertCurrent();
        } catch {
          throw new AuthorityObservationRejected(403, 'authority_changed');
        }
      },
    };
  };
  const captureAnalyticsEnrollmentActor: Parameters<
    typeof createSourceEnrollmentRoutes
  >[0]['capture'] = async (requestContext, scope) => {
    const person = await captureAnalyticsPerson(requestContext);
    const ownerIds = context.orchestrationService.usageExportOwnerIds(
      person.authority,
      scope,
    );
    return {
      sourceStationId: person.captured.envelope.environmentId,
      userId: person.authority.userId,
      mode: person.authority.mode,
      tenantId: person.authority.tenantExecutionContext?.tenantId ?? null,
      ownerIds,
      assertLocalCurrent() {
        person.assertLocalCurrent();
        const currentOwners = context.orchestrationService.usageExportOwnerIds(
          person.authority,
          scope,
        );
        if (JSON.stringify(currentOwners) !== JSON.stringify(ownerIds))
          throw new Error('Analytics owner authority changed');
      },
      async assertCurrent() {
        await person.assertCurrent();
        const currentOwners = context.orchestrationService.usageExportOwnerIds(
          person.authority,
          scope,
        );
        if (JSON.stringify(currentOwners) !== JSON.stringify(ownerIds)) {
          const { AuthorityObservationRejected } = await import(
            '../../services/identity/authority-observation.js'
          );
          throw new AuthorityObservationRejected(403, 'authority_changed');
        }
      },
    };
  };
  context.app.route(
    '/api/analytics/source-enrollments',
    createSourceEnrollmentRoutes({
      store: new SourceEnrollmentStore(
        context.configLoader.getProjectHomeDir(),
      ),
      capture: captureAnalyticsEnrollmentActor,
    }),
  );
  const analyticsRecipients = new RecipientStore(
    context.configLoader.getProjectHomeDir(),
  );
  context.app.route(
    '/api/analytics/saved-views',
    createAnalyticsSavedViewRoutes({
      store: new AnalyticsSavedViews(
        context.configLoader.getProjectHomeDir(),
        (actor, ids) => analyticsRecipients.assertViewSources(actor, ids),
      ),
      capture: (ctx) => captureAnalyticsEnrollmentActor(ctx, 'individual'),
    }),
  );
  context.app.route(
    '/api/analytics/recipient-candidates',
    createRecipientCandidateRoutes({
      channel: context.consentChannel,
      captureSyncTarget: (request, assertPerson) =>
        captureTelemetryCompanionPrivateUsageTarget(
          context.configLoader.getProjectHomeDir(),
          assertPerson,
          Object.assign(() => requireTelemetryCompanionOperator(request), {
            assertLocalCurrent: () =>
              assertTelemetryCompanionOperatorLocalCurrent(request),
          }),
          request.signal,
        ),
      store: analyticsRecipients,
      capture: (context) =>
        captureAnalyticsEnrollmentActor(context, 'individual'),
    }),
  );
  context.app.route(
    '/api/analytics/source-grant-approvals',
    createSourceGrantApprovalRoutes({
      channel: context.consentChannel,
      enrollments: new SourceEnrollmentStore(
        context.configLoader.getProjectHomeDir(),
      ),
      approvals: new SourceGrantApprovalStore(
        context.configLoader.getProjectHomeDir(),
      ),
      capture: async (requestContext, scope): Promise<SourceApprovalActor> => {
        const actor = await captureAnalyticsEnrollmentActor(
          requestContext,
          scope,
        );
        const principal = getRuntimeAuthenticatedRequestPrincipal(
          requestContext.req.raw,
        );
        const device =
          principal?.kind === 'credential' &&
          principal.authority === 'device-credential'
            ? context.environmentSecurityService.identifyDevice(
                principal.credential,
              )
            : null;
        const { AuthorityObservationRejected } = await import(
          '../../services/identity/authority-observation.js'
        );
        if (
          !device?.principalBinding ||
          device.kind !== 'device' ||
          device.credentialKind === 'personal-token' ||
          principalForDeviceBinding(device.principalBinding).id !== actor.userId
        )
          throw new AuthorityObservationRejected(403, 'authority_changed');
        const bindingSha256 = createHash('sha256')
          .update(JSON.stringify(device.principalBinding))
          .digest('hex');
        const since = Date.now();
        const assertCurrent = async () => {
          await actor.assertCurrent();
          const current = context.environmentSecurityService.devicePairing
            .listDevices()
            .find((item) => item.id === device.id);
          if (
            !current?.principalBinding ||
            createHash('sha256')
              .update(JSON.stringify(current.principalBinding))
              .digest('hex') !== bindingSha256 ||
            !context.environmentSecurityService.devicePairing.credentialHoldsScope(
              device.id,
              'orchestration:read',
              since,
            )
          )
            throw new AuthorityObservationRejected(403, 'authority_changed');
        };
        await assertCurrent();
        return {
          ...actor,
          approvalCredentialId: device.id,
          approvalBindingSha256: bindingSha256,
          async assertApprovalCurrent(approvedAt: string) {
            await assertCurrent();
            if (
              !context.environmentSecurityService.devicePairing.credentialHoldsScope(
                device.id,
                'orchestration:read',
                Date.parse(approvedAt),
              )
            )
              throw new AuthorityObservationRejected(403, 'authority_changed');
          },
          assertCurrent,
        };
      },
    }),
  );
  const sourceGrantExportStore = new SourceGrantApprovalStore(
    context.configLoader.getProjectHomeDir(),
  );
  context.app.route(
    '/api/analytics/source-grant-export',
    createSourceGrantExportRoutes({
      currentRevision: () => context.orchestrationService.usageExportRevision(),
      readInvalidations: (authority, query, authorizationContext) =>
        context.orchestrationService.readUsageReceiptInvalidations(
          authority,
          context.environmentSecurityService.devicePairing.environmentId(),
          query,
          authorizationContext,
        ),
      authorize: (request, approvalId, credential, proof) =>
        sourceGrantExportStore.authorizeExport(
          context.environmentSecurityService.devicePairing.environmentId(),
          approvalId,
          credential,
          proof,
          async (owner) => {
            const { AuthorityObservationRejected } = await import(
              '../../services/identity/authority-observation.js'
            );
            const fail = () =>
              new AuthorityObservationRejected(403, 'authority_changed');
            const current = context.environmentSecurityService.devicePairing
              .listDevices()
              .find((device) => device.id === owner.approvalCredentialId);
            if (
              !current?.principalBinding ||
              current.kind !== 'device' ||
              current.credentialKind === 'personal-token' ||
              principalForDeviceBinding(current.principalBinding).id !==
                owner.userId ||
              createHash('sha256')
                .update(JSON.stringify(current.principalBinding))
                .digest('hex') !== owner.approvalBindingSha256 ||
              !context.environmentSecurityService.devicePairing.credentialHoldsScope(
                current.id,
                'orchestration:read',
                Date.parse(owner.approvedAt),
              )
            )
              throw fail();
            const tenant = getTenantRequestContext(request);
            if (
              (hostedTenantRegistry !== undefined) !==
                (owner.mode === 'hosted') ||
              (owner.mode === 'hosted' && tenant?.tenantId !== owner.tenantId)
            )
              throw fail();
            const authority = sessionReadAuthorityFromRequest(
              owner.userId,
              tenant,
              hostedTenantRegistry,
            );
            if (
              JSON.stringify(
                context.orchestrationService.usageExportOwnerIds(
                  authority,
                  owner.scope,
                ),
              ) !== JSON.stringify(owner.ownerIds)
            )
              throw fail();
            return authority;
          },
        ),
      read: (authority, query, authorizationContext, operationalConsent) =>
        context.orchestrationService.readUsageReceiptExport(
          authority,
          context.environmentSecurityService.devicePairing.environmentId(),
          query,
          authorizationContext,
          operationalConsent,
        ),
    }),
  );
  context.app.route(
    '/api/analytics',
    createAnalyticsRoutes(
      context.usageAggregator,
      undefined,
      // #2568: the request's own principal. Its receipts are the owner set
      // it may read (its own, plus its personal conversation account's), so
      // a paired device or peer Station sees the account's usage only while
      // it is an approved member with read scope.
      conversationReadAuthorityForRequest,
      () =>
        peerCredentialStore
          .list()
          .map((peer) => peerCredentialStore.get(peer.environmentId))
          .filter((peer): peer is NonNullable<typeof peer> => peer !== null),
      context.environmentSecurityService.devicePairing.environmentId(),
      (request) =>
        !hostedTenantRegistry &&
        !isHostedTenantExecutionRequired() &&
        isBoundRuntimeOwner(request),
      async (requestContext, request) => {
        const { captureAuthorityObservation, revalidateAuthorityObservation } =
          await import('../../services/identity/authority-observation.js');
        const captured = await captureAuthorityObservation({
          context: requestContext,
          request: requestContext.req.raw,
          runtimePrincipal: getRuntimeAuthenticatedRequestPrincipal(
            requestContext.req.raw,
          ),
          security: context.environmentSecurityService,
          deploymentAuthentication: context.deploymentAuthentication,
          resolveRequestPrincipal: resolveOrchestrationRequestPrincipal,
        });
        if (
          connectedAccountOwnerId(
            resolveOrchestrationRequestPrincipal(requestContext),
          ) === undefined ||
          captured.envelope.principal.id === LOCAL_OPERATOR_PRINCIPAL_ID
        ) {
          const { UsageExportRejected } = await import(
            '../../analytics/usage-export-reader.js'
          );
          throw new UsageExportRejected('usage_export_authority_changed', 403);
        }
        const selected = context.orchestrationService.readUsageReceiptExport(
          conversationReadAuthorityForRequest(requestContext.req.raw),
          captured.envelope.environmentId,
          request,
        );
        return {
          page: selected.page,
          async assertCurrent() {
            await revalidateAuthorityObservation({
              request: requestContext.req.raw,
              captured,
              security: context.environmentSecurityService,
              deploymentAuthentication: context.deploymentAuthentication,
            });
            selected.assertCurrent();
          },
        };
      },
      (requestContext) => {
        const request = requestContext.req.raw;
        const principal = resolveOrchestrationRequestPrincipal(requestContext);
        roomRequestPrincipals.set(request, principal);
        const localStationId =
          context.environmentSecurityService.devicePairing.environmentId();
        return new LocalTaskOutcomeSource(
          localStationId,
          () => context.taskGraphService.listTasks(),
          async (task, readAuthority) =>
            readAuthority.mode === 'personal' &&
            readAuthority.userId === principal.id &&
            isRequestPrincipalCurrent(request) &&
            canonicalTaskSourceMayRead(request, task.id),
          () => isRequestPrincipalCurrent(request),
        );
      },
      {
        preview: context.featurePreviews.bind({
          id: 'usage-by-agent',
          label: 'Usage by agent',
          description:
            'Group recorded usage on this Station by the Agent that ran each turn.',
        }),
        listAgents: () => context.agentService.listAgents(),
      },
      {
        enabled: () => pullRequestFeedback?.linkedSnapshotsEnabled() ?? false,
        read(request, receipts) {
          const ids = [
            ...new Set(receipts.flatMap((r) => (r.taskId ? [r.taskId] : []))),
          ].filter((id) => canonicalTaskSourceMayRead(request, id));
          const keeps = context.taskGraphService
            .listKeptDeclaredPullRequestsForTasks(ids)
            .filter((keep) =>
              canReadConversation(
                request,
                context.orchestrationEventStore?.conversationForSession(
                  keep.provenance.sessionId,
                )?.conversationId ?? keep.provenance.sessionId,
              ),
            );
          return landingOverhead(
            receipts,
            keeps,
            pullRequestFeedback?.workSnapshots(keeps) ?? new Map(),
          );
        },
      },
    ),
  );
  context.app.route(
    '/api/analytics',
    createReviewedTariffRoutes({
      service: () => context.getReviewedTariffConfiguration?.(),
      enabled: () => context.reviewedTariffsEnabled?.() ?? false,
      authorize: async (requestContext) => {
        const request = requestContext.req.raw;
        if (
          hostedTenantRegistry ||
          isHostedTenantExecutionRequired() ||
          isStationInternalRequest(request) ||
          !isBoundRuntimeOwner(request)
        )
          return undefined;
        const actorId = resolveOrchestrationRequestPrincipal(requestContext).id;
        if (actorId !== LOCAL_OPERATOR_PRINCIPAL_ID) return undefined;
        return {
          actorId,
          assertCurrent() {
            if (
              !isRequestPrincipalCurrent(request) ||
              !isBoundRuntimeOwner(request) ||
              resolveOrchestrationRequestPrincipal(requestContext).id !==
                actorId
            )
              throw new Error('Tariff review authority changed');
          },
        };
      },
    }),
  );
  context.app.route(
    '/api/telemetry',
    createTelemetryRoutes(() => context.getUsageTelemetry?.()),
  );
  // The UI mounts its disclosure on every shell, but this function runs inside
  // initializeRuntime, BEFORE StationRuntime constructs usageTelemetry — so
  // `context.usageTelemetry` is undefined here by construction (that was the
  // 404; capturing it with `!` made it a 500). Mount unconditionally with a
  // getter that resolves the service per request.
  context.app.route(
    '/api/usage-telemetry',
    createUsageTelemetryDisclosureRoutes(
      () => context.getUsageTelemetry?.(),
      context.environmentSecurityService,
    ),
  );
  // `chatServerLogApproval` lets an agent ask in its chat to read the server
  // logs. Hosted Stations never offer it. The revision counts observed
  // changes of the setting: an answer to a card opened before a change
  // admits nothing. Turning it off ends every session grant and cancels open
  // cards, so turning it back on asks the owner again. Settings writes report
  // through `observe`; each request also reads the saved value, which
  // catches an edit made outside Station. The unattended
  // `diagnostics-session` grant (`agentGrant` below) does not read this.
  // The feature preview catalog lists a graduated `chat-server-log-approval`
  // entry under the same condition, and Settings shows the setting only then.
  const chatLogApproval = isHostedTenantExecutionRequired()
    ? undefined
    : (() => {
        let known: boolean | undefined;
        let revision = 0;
        const observe = (enabled: boolean) => {
          if (enabled === known) return;
          known = enabled;
          revision += 1;
          if (!enabled) context.orchestrationService.revokeServerLogReads();
        };
        return {
          observe,
          revision: () => revision,
          async current() {
            const startedAt = revision;
            const saved =
              (await context.configLoader.loadAppConfig())
                .chatServerLogApproval === true;
            // A change observed while this read was in flight is newer
            // than what the read returned.
            if (revision === startedAt) observe(saved);
            return { enabled: known === true, revision };
          },
        };
      })();
  const requestChatLogRead = async (
    sessionId: string,
    description: string,
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (!chatLogApproval) return false;
    const opened = await chatLogApproval.current();
    // Checked with no await before the card opens, so a change after this
    // point cancels the card it opened.
    if (!opened.enabled || chatLogApproval.revision() !== opened.revision)
      return false;
    const approved = await context.orchestrationService.requestServerLogRead(
      sessionId,
      description,
      signal,
    );
    if (!approved) return false;
    const answered = await chatLogApproval.current();
    return answered.enabled && answered.revision === opened.revision;
  };
  const storagePreview = isHostedTenantExecutionRequired()
    ? undefined
    : context.featurePreviews.bind({
        id: 'storage-report',
        label: 'Database storage report',
        description:
          'Inspect database sizes and keep one local size sample per day.',
      });
  const boards = new BoardStore(
    join(context.configLoader.getProjectHomeDir(), 'boards'),
  );
  const retentionPreview = isHostedTenantExecutionRequired()
    ? undefined
    : context.featurePreviews.bind({
        id: 'conversation-retention',
        label: 'Conversation database retention',
        description:
          'Move older settled conversations to local archive storage. Database compaction can briefly increase disk activity.',
      });
  if (retentionPreview && context.timers && context.orchestrationEventStore) {
    const store = context.orchestrationEventStore;
    store.onClosing(
      startConversationRetention({
        store,
        path: store.databasePath,
        enabled: () =>
          retentionPreview.select({
            enabled: () => true,
            disabled: () => false,
          }),
        idle: () =>
          context.orchestrationService.isConversationMaintenanceIdle(),
        runtimeBlocker: () => {
          const taskBound = context.taskGraphService.taskBoundConversationIds();
          return (threadId) =>
            taskBound.has(threadId) ||
            boards.hasPinnedSessionWidgets(threadId) ||
            context.orchestrationService.conversationArchiveBlocked(threadId);
        },
        logger: context.logger,
      }),
    );
  }
  const storageReport = storagePreview
    ? createStorageReport(context.configLoader.getProjectHomeDir())
    : undefined;
  if (storagePreview && storageReport && context.timers)
    scheduleStorageSamples(storagePreview, storageReport, context.timers);
  context.app.route(
    '/api/diagnostics',
    createDiagnosticsRoutes(
      new DiagnosticsService(context.configLoader.getProjectHomeDir(), {
        buildProvenanceSnapshot: context.buildProvenanceSnapshot,
        readSessionReadModelMeasurement: () =>
          context.orchestrationService.sessionReadModelMeasurement(),
      }),
      context.logger,
      // station#1896 logging slice 2: same directory slice 1's
      // `installServerLogSink` call (src-server/index.ts) writes to —
      // constructed inline the same way DiagnosticsService is above.
      createServerLogReader({
        directory: join(
          context.configLoader.getProjectHomeDir(),
          'logs',
          'server',
        ),
      }),
      {
        ...(storagePreview && storageReport
          ? {
              storage: {
                preview: storagePreview,
                report: storageReport.report,
              },
            }
          : {}),
        agentGrant: (sessionId) =>
          unattendedGrantStore.isGranted(
            JSON.stringify({ kind: 'diagnostics-session', sessionId }),
            'station-control:read_logs',
          ),
        requestLogRead: requestChatLogRead,
        // #4470: in-app troubleshooting writes its run under this Station's
        // home with the same owner-only rules as `station triage`.
        troubleshoot: new TroubleshootService(
          context.configLoader.getProjectHomeDir(),
          {
            buildProvenanceSnapshot: context.buildProvenanceSnapshot,
            environmentId: async () =>
              (await context.environmentSecurityService.getPublicHandshake())
                .environmentId ?? null,
            // Says when the seeded conversation is not stored here (a paired
            // Station's conversation), as scheduled conversation runs check.
            ...(context.orchestrationEventStore
              ? { conversations: context.orchestrationEventStore }
              : {}),
          },
        ),
        ...(context.readConfinementPreflight
          ? { confinementPreflight: context.readConfinementPreflight }
          : {}),
      },
    ),
  );
  // A proposed change belongs to the chat it names: reading follows that
  // chat's read rule, deciding its change rule. One whose chat Station knows
  // no owner of is the owner's alone; deciding it needs full standing.
  const proposedChangeChatKnown = (sessionId: string) =>
    context.orchestrationService.sessionHasNamedOwner(sessionId);
  const proposedChangeCaller = (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
  ) => {
    try {
      return resolveOrchestrationRequestPrincipal(c).id;
    } catch (error) {
      if (error instanceof PrincipalUnresolvedError) return undefined;
      throw error;
    }
  };
  const decidesProposedChange = (
    c: Context,
    sessionId: string,
    question: 'canUserMutateSession' | 'canUserEndSession',
  ) => {
    const caller = proposedChangeCaller(c);
    if (caller === undefined) return false;
    const narrowed = isNarrowedDeviceRequest(c.req.raw);
    if (!proposedChangeChatKnown(sessionId))
      return isOperatorOwnerId(caller) && !narrowed;
    return context.orchestrationService[question](
      sessionId,
      caller,
      tenantExecutionContextForRequest(c.req.raw),
      narrowed,
    );
  };
  context.app.route(
    '/api/proposed-changes',
    createProposedChangeRoutes(context.proposedChangeService, {
      canRead: (c, sessionId) => {
        if (!proposedChangeChatKnown(sessionId)) {
          const caller = proposedChangeCaller(c);
          return caller !== undefined && isOperatorOwnerId(caller);
        }
        try {
          return context.orchestrationService.canUserReadSession(
            sessionId,
            conversationReadAuthorityForContext(c),
          );
        } catch (error) {
          if (error instanceof PrincipalUnresolvedError) return false;
          throw error;
        }
      },
      canChange: (c, sessionId) =>
        decidesProposedChange(c, sessionId, 'canUserMutateSession'),
      canReject: (c, sessionId) =>
        decidesProposedChange(c, sessionId, 'canUserEndSession'),
    }),
  );
  // station#3677 PR 3: the native consent broker's server half. Its own
  // family — consent is not a plugin concern; the two leaves' real gate is
  // the bound home-possession locality (see the scope inventory's entry).
  context.app.route(
    '/api/consent',
    createConsentNativeRoutes({ consentChannel: context.consentChannel }),
  );
  context.app.route(
    '/api/auth',
    createAuthRoutes({
      // #481 groundwork: the observation resolves through the SAME canonical
      // principal owner every orchestration route uses — the memoized
      // closure below — and reads the SAME verified boundary facts.
      resolveRequestPrincipal: resolveOrchestrationRequestPrincipal,
      security: context.environmentSecurityService,
      deploymentAuthentication: context.deploymentAuthentication,
    }),
  );
  if (
    !hostedTenantRegistry &&
    !isHostedTenantExecutionRequired() &&
    context.orchestrationEventStore
  ) {
    context.app.route(
      '/api/auth',
      createLinkedConversationHistoryRoutes({
        home: context.configLoader.getProjectHomeDir(),
        stationName: async () =>
          resolveStationName(
            (await context.configLoader.loadAppConfig()).stationName,
          ),
        security: context.environmentSecurityService,
        resolveRequestPrincipal: resolveOrchestrationRequestPrincipal,
        deploymentAuthentication: context.deploymentAuthentication,
        store: context.orchestrationEventStore,
        preview: context.featurePreviews.bind({
          id: 'linked-conversation-history',
          label: 'Linked conversation history',
          description:
            'Read personal chats on the same device over direct and Tailscale connections.',
        }),
      }),
    );
  }
  context.app.route(
    '/api/secret-bindings',
    createSecretBindingRoutes(
      context.secretBindingAdministration,
      context.secretBindingIntegrationAdministration,
      context.mcpService,
      async (integrationId) =>
        launchesCommand(await context.mcpService.getIntegration(integrationId)),
      { resolveViewerPrincipalId: resolveConnectedAccountPrincipalId },
    ),
  );
  context.app.route('/api/users', createUserRoutes());
  // One instance for the plugin routes (which complete proposals) and the
  // proposal routes (which create and dismiss them). The attention
  // projection reads the same file through its own instance; the store is
  // stateless per call, so they agree.
  const pluginLifecycleProposals = new PluginLifecycleProposalService(
    context.configLoader.getProjectHomeDir(),
  );
  // One installation journal for the plugin routes and the source status
  // routes below, so both read the same selections.
  const packageMcpJournal =
    context.orchestrationEventStore?.createPackageMcpAdmissionJournal();
  // #5995, #6085: one engine choice for the direct install, the registry
  // install and update.
  const pluginAgentEngineChoice = context.describePluginAgentEngineChoice
    ? {
        preview: context.featurePreviews.bind({
          id: 'plugin-agent-engine-choice',
          label: 'Plugin Agent engine choice',
          description:
            "Installing a plugin puts each of its Agents that names no engine on the engine your Station's Agent uses, and lets you pick another first.",
        }),
        describe: context.describePluginAgentEngineChoice,
      }
    : undefined;
  context.app.route(
    '/api/plugins',
    createPluginRoutes(
      context.configLoader.getProjectHomeDir(),
      context.logger,
      context.eventBus,
      {
        rollouts:
          !hostedTenantRegistry &&
          !isHostedTenantExecutionRequired() &&
          context.timers
            ? {
                preview: context.featurePreviews.bind({
                  id: 'plugin-updates',
                  label: 'Plugin updates',
                  description:
                    'Choose signed publisher updates, pin versions and check automations before replacing an app.',
                }),
                timers: context.timers,
                busy: () =>
                  context.orchestrationService.listActiveTurnThreadIds()
                    .length > 0,
                jobs: () => schedulerService.listJobs(),
                probe: (name) =>
                  context.mcpService.callMCPUITool(
                    agentPluginServerId(name, name),
                    'station_update_check',
                    {},
                  ),
              }
            : undefined,
        browserRecovery: context.pluginBrowserRecovery,
        operationalContributions: context.pluginOperationalContributions,
        recoveryInventoryPreview: context.featurePreviews.bind({
          id: 'plugin-recovery-inventory',
          label: 'Plugin recovery inventory',
          description:
            'List retained plugin recovery material and manual recovery guidance.',
        }),
        ...(pluginAgentEngineChoice
          ? { agentEngineChoice: pluginAgentEngineChoice }
          : {}),
        onTelemetryRemoval: async (publisher, reason) => {
          return context
            .getUsageTelemetry?.()
            ?.pluginUninstalled(publisher, reason);
        },
        consentChannel: context.consentChannel,
        packageMcpJournal,
        registryTrustPolicyAuthority: context.orchestrationEventStore
          ? createLocalRegistryTrustPolicyAuthority(
              context.configLoader.getProjectHomeDir(),
              context.orchestrationEventStore.createRegistryTrustPolicyDecisions(),
            )
          : undefined,
        installationHost: context.pluginInstallationHost,
        applyConfigurationMutation: context.applyAgentConfigurationMutation,
        refreshKitObservability: () =>
          kitObservabilityRegistry.discoverInstalled([
            join(context.configLoader.getProjectHomeDir(), 'kits'),
            join(context.configLoader.getProjectHomeDir(), 'plugins'),
          ]),
        settleProviderAdapterRetirements: () =>
          context.orchestrationService.settleProviderAdapterRetirements(),
        reconcileEngineConnections: async (plugin, view) => {
          await replacePluginEngineConnections(
            context.configLoader,
            plugin,
            listProviders('acpConnections', view)
              .filter((entry: any) => entry.source === plugin)
              .flatMap((entry: any) =>
                (entry.provider.getConnections?.() ?? []).map(
                  (connection: any) => connection.id,
                ),
              ),
          );
        },
        removeEngineConnections: async (plugin) => {
          const { unregisterPluginEngineConnections } = await import(
            '../../domain/agent-registry.js'
          );
          await unregisterPluginEngineConnections(context.configLoader, plugin);
        },
        quiesceEventSubscriptions: (plugin) =>
          context.pluginOperationalEventSubscriptions.quiesce(plugin),
        reconcileEventSubscriptions: () =>
          context.pluginOperationalEventSubscriptions.reconcile(),
        commandEffects: {
          // F6 (kontourai/station#1419): hosted deployments keep refusing.
          isHostedDeployment: () => hostedTenantRegistry !== undefined,
          publishAudit: (event) => {
            const outcome = context.operationalEventPublisher?.append(event);
            return (
              outcome?.kind === 'appended' || outcome?.kind === 'duplicate'
            );
          },
          // M5 (kontourai/station#1419): answered for the CALLER. Sessions go
          // through the same read predicate every other session read uses.
          resolveRequirement: createPluginCommandRequirementResolver({
            canReadSession: (sessionId, authority) =>
              context.orchestrationService.canUserReadSession(
                sessionId,
                readAuthorityForRequest(authority),
              ),
            canReadProject: (slug, request, principal) =>
              canReadPluginCommandProject(slug, request, principal),
            canReadTask: async (taskId, projectSlug, request, principal) => {
              const task = context.taskGraphService.readTask(taskId);
              if (!task) return false;
              const project = context.projectService
                .listProjects()
                .find(
                  (candidate) =>
                    candidate.id === task.projectId ||
                    candidate.slug === task.projectId,
                );
              if (!project || (projectSlug && projectSlug !== project.slug))
                return false;
              return canReadPluginCommandProject(
                project.slug,
                request,
                principal,
              );
            },
          }),
        },
        // #2067. The SAME memoized, fail-closed resolver every other
        // identity-bearing route in this file reads, so `GET /api/plugins`
        // projects onto the request's own caller and no header or body can
        // name one. The directory is the trusted device registry's own list
        // (`DevicePairingService.listKnownPrincipals`); before the
        // environment is initialised there is no registry, and the honest
        // answer is that this instance has no pairing record yet — the
        // visibility route adds the operator row itself.
        visibility: {
          service: pluginVisibility,
          resolvePrincipal: resolveOrchestrationRequestPrincipal,
          listKnownPrincipals: () => {
            try {
              return context.environmentSecurityService.devicePairing.listKnownPrincipals();
            } catch {
              return [];
            }
          },
        },
        proposals: pluginLifecycleProposals,
      },
    ),
  );
  // #2323 S5: agent-authored plugin lifecycle asks. Its own family, not a
  // `/api/plugins` leaf: `DELETE /api/plugins/:name` would otherwise own
  // any path segment a proposal route used.
  context.app.route(
    '/api/plugin-proposals',
    createPluginProposalRoutes({
      proposals: pluginLifecycleProposals,
      pluginsDir: join(context.configLoader.getProjectHomeDir(), 'plugins'),
      logger: context.logger,
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      canSeePlugin: (c, pluginId) =>
        canSeePluginForRequest(c as never, pluginId),
    }),
  );
  // #2323 S4: whether a Project folder still holds an installed local
  // plugin's code. Its own family for the same reason as the proposals.
  context.app.route(
    '/api/plugin-sources',
    createPluginSourceStatusRoutes({
      projectHomeDir: context.configLoader.getProjectHomeDir(),
      journal: packageMcpJournal ?? null,
      listProjects: () => context.projectService.listProjects(),
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      logger: context.logger,
    }),
  );
  context.app.route('/api/fs', createFsRoutes());
  context.app.route(
    '/api/registry',
    createRegistryRoutes(
      context.configLoader,
      async () => {
        const acpConfig = await context.configLoader.loadACPConfig();
        const registry = await loadOrCreateAgentRegistry(context.configLoader);
        await context.acpBridge.startAll(
          admitBackgroundACPConnections(acpConfig.connections, {
            registeredIds: new Set(
              registry.engineConnections.map(({ id }) => String(id)),
            ),
            acpSwitchOn:
              (await context.configLoader.loadAppConfig()).agentConnections?.acp
                ?.enabled !== false,
          }),
        );
      },
      context.reloadSkillsAndAgents,
      context.skillService,
      {
        // #2067: the registry's plugin catalog faces are operator-only; this
        // is the resolution they refuse with.
        authorizeOperator: async (c) => {
          roomRequestPrincipals.set(
            c.req.raw,
            resolveOrchestrationRequestPrincipal(c),
          );
          const authority = projectMembershipAuthority(c.req.raw);
          await authority.operator();
          if (
            (await authority.current()).principal.id !==
            LOCAL_OPERATOR_PRINCIPAL_ID
          )
            throw new ProjectMembershipRefusal('forbidden');
        },
        visibility: { resolvePrincipal: resolveOrchestrationRequestPrincipal },
        ...(pluginAgentEngineChoice
          ? { agentEngineChoice: pluginAgentEngineChoice }
          : {}),
        // #2067: the layout catalog faces are PROJECTED rather than refused.
        canSeePlugin: (c, pluginId) => canSeePluginForRequest(c, pluginId),
        packageMcpJournal:
          context.orchestrationEventStore?.createPackageMcpAdmissionJournal(),
        registryTrustPolicyAuthority: context.orchestrationEventStore
          ? createLocalRegistryTrustPolicyAuthority(
              context.configLoader.getProjectHomeDir(),
              context.orchestrationEventStore.createRegistryTrustPolicyDecisions(),
            )
          : undefined,
        installationHost: context.pluginInstallationHost,
        applyConfigurationMutation: context.applyAgentConfigurationMutation,
        approveKitOperatorAction: (candidate) =>
          context.approvalRegistry.register(
            ApprovalRegistry.generateId(
              `kit-operator-action-${candidate.descriptorDigest}-${candidate.incarnation}-${candidate.actionDigest}`,
            ),
            {
              metadata: {
                source: 'runtime',
                title: `Kit action: ${candidate.action.intent}`,
                agentName: candidate.contributionRef,
                description: `The ${candidate.contributionRef} Kit requests ${candidate.action.intent} for descriptor ${candidate.descriptorDigest}, incarnation ${candidate.incarnation}, target ${JSON.stringify(candidate.target)}.`,
              },
            },
          ),
        eventBus: context.eventBus,
        kitObservabilityRegistry,
        layoutCatalog,
        logger: context.logger,
        settleProviderAdapterRetirements: () =>
          context.orchestrationService.settleProviderAdapterRetirements(),
      },
    ),
  );

  // Discovery, reopening, and Task references must use the same verified
  // principal as the chat that produced the answer. An OS-alias fallback here
  // rejects new principal-owned Sessions and can select legacy-owned history.
  context.app.use('/agents/*', bindConversationReadAuthority);
  // Tool review also checks Project membership on each save. Give it the
  // same verified person as the Tool Library, including on the bare POST.
  context.app.post('/agents', primeRoomRequestPrincipal);
  context.app.put('/agents/:slug', primeRoomRequestPrincipal);
  context.app.post('/agents/:slug/tools', primeRoomRequestPrincipal);
  context.app.use('/api/conversations', bindConversationReadAuthority);
  context.app.use('/api/conversations/*', bindConversationReadAuthority);
  context.app.use('/api/search', bindConversationReadAuthority);
  context.app.use('/api/search/*', bindConversationReadAuthority);
  context.app.use('/api/tasks', bindConversationReadAuthority);
  context.app.use('/api/tasks/*', bindConversationReadAuthority);
  // v2 (E-29): the Task board is the operator's view of every Project's
  // Tasks. Any other person reaches Tasks only through the Task room and
  // relationship leaves their Project role admits (the leaves an account
  // member uses; shared Tasks are listed under their Project). An agent is
  // scoped per Project by its session owner (`agentOwnerMayUseProject`).
  const personTaskBoardGuard = async (
    c: Context,
    next: () => Promise<void>,
  ) => {
    if (
      !isPrincipalScopedAgentRequest(c.req.raw) &&
      !isTaskRoomHttpLeaf(c.req.method, c.req.path) &&
      !isTaskRelationshipHttpLeaf(c.req.method, c.req.path) &&
      // A member uses a shared Task agent from the room, as on main.
      !isSharedTaskAgentHttpLeaf(c.req.method, c.req.path) &&
      // Another Station is held here too: its gate lists no board call.
      (await memberCallerForRequest(c.req.raw)) !== undefined
    ) {
      // The board's list answers with nothing to show, as for a Station with
      // no Tasks: a person's Tasks are listed in the Projects they were added
      // to. Every other board leaf is refused.
      if (c.req.method === 'GET' && /^\/api\/tasks\/?$/.test(c.req.path)) {
        c.header('Cache-Control', 'no-store');
        return c.json({ success: true, data: [] });
      }
      return c.json(
        { success: false, error: 'Tasks are available in your Projects' },
        403,
      );
    }
    await next();
  };
  context.app.use('/api/tasks', personTaskBoardGuard);
  context.app.use('/api/tasks/*', personTaskBoardGuard);
  // Session- and conversation-scoped reads outside `/api/conversations` must
  // decide with the same principal orchestration owns sessions under — the
  // OS alias `readAuthorityForRequest` builds never owns a chat created in the
  // UI (`human:local:operator` does), so those reads refused every real chat.
  // A `/*` pattern also matches its bare prefix, so one binding covers each.
  // GET and POST only: these families serve no other method, and an
  // all-method `use` would register PUT/PATCH/DELETE/HEAD paths the route
  // coverage table (pairing-route-scopes) does not classify.
  context.app.on(
    ['GET', 'POST'],
    '/api/conversation-pull-requests/*',
    bindConversationReadAuthority,
  );
  context.app.on(
    ['GET', 'POST'],
    '/api/pull-requests/*',
    bindConversationReadAuthority,
  );
  context.app.on(
    ['GET', 'PUT', 'POST', 'DELETE'],
    '/api/pull-request-feedback/*',
    bindConversationReadAuthority,
  );
  context.app.use(
    '/api/projects/:slug/file-preview/*',
    bindConversationReadAuthority,
  );
  // Attachment bytes authorize through the thread that carried them, so they
  // must resolve the same principal that owns that thread. The OS alias never
  // matches a principal-owned Session, and every stored attachment 404'd.
  // GET only: the route has one leaf, and `use` would register every method
  // with the route-coverage guard.
  context.app.get('/api/attachments/:ref', bindConversationReadAuthority);
  const toolLibrary = runtimeToolLibraryDependencies(
    context,
    (request) => projectMembershipAuthority(request),
    agentStewardshipRoutes,
  );
  context.app.route(
    '/agents',
    createAgentRoutes(
      context.agentService,
      context.skillService,
      context.applyAgentConfigurationMutation,
      context.getVoltAgent,
      // #1536 D8 review H2: one reader for every surface that asks, reading
      // LIVE config. These three sites each built the call separately and had
      // already drifted onto the boot snapshot.
      createStationEngineAvailabilityReader(context),
      // Station#975 (unification slice 5) D-3: save-response validation
      // findings need the same runtime-connection lookup the enriched-agents
      // route below already performs — same shape, same fail-open contract
      // (createAgentRoutes's computeValidationFindings degrades to no
      // findings on a fetch failure, never a 500).
      async () =>
        (await context.connectionService.listRuntimeConnections()).map(
          (connection) =>
            runtimeConnectionSummary({ ...connection, parseEngineId }),
        ),
      // §3.3 orphan visibility (station#1004, unification slice 7): known
      // project slugs, so the save response can surface the ownership
      // finding for an A1-preserved orphan.
      () =>
        context.projectService.listProjects().map((project) => project.slug),
      // #2377 slice C1: an Agent write that leaves its effective default at
      // `never` through this Station's default needs the full-access grant.
      async () =>
        (await context.configLoader.loadAppConfig()).defaultApprovalMode,
      toolLibrary.reviewAgentTools,
      {
        actor: toolLibrary.actor,
        generation: () =>
          sharedAgentHost?.enabled()
            ? context.featurePreviews.generation('shared-task-agents')
            : undefined,
        providers: context.storageAdapter,
        generations: () =>
          context.orchestrationEventStore?.sharedComputeGenerations(),
      },
    ),
  );
  context.app.route(
    '/api/skills',
    createSkillRoutes(context.skillService, () =>
      context.configLoader.getProjectHomeDir(),
    ),
  );
  // Existing-agent setup import is personal-machine filesystem authority. A
  // hosted process must not even construct the module: an operator credential
  // is authority for the hosted tenant, never for this server's CODEX_HOME.
  if (hostedTenantRegistry === undefined) {
    context.app.route(
      '/api/setup-imports',
      createSetupImportRoutes(
        new ExistingAgentSetupImportModule(context.skillService, () =>
          context.configLoader.getProjectHomeDir(),
        ),
        {
          operatorIdentityForRequest: (routeContext) =>
            ownerIdentityForRequest(routeContext.req.raw),
          isHostedExecution: () => hostedTenantRegistry !== undefined,
        },
      ),
    );
  }
  // Shared across the integrations (MCP-UI evidence), flow, and readiness mounts
  // so they all operate on one run-file view.
  const flowRunService = new FlowRunService();
  const mcpUiEvidenceBridge = new FlowMcpUiEvidenceBridge({ flowRunService });
  const taskAnswerSupport = isHostedTenantExecutionRequired()
    ? undefined
    : createPersonalTaskAnswerSupportModule(context);
  const htmlReplyChoicesPreview = context.featurePreviews.bind({
    id: 'html-reply-choices',
    label: 'Visual reply actions',
    description:
      'Show choices and artifact actions beneath HTML replies and actions beneath MCP App previews.',
  });
  const { taskOutputs, taskBasis, taskToolResultReferences } =
    createTaskBasisRuntimeComposition({
      homeDir: context.configLoader.getProjectHomeDir(),
      taskGraphService: context.taskGraphService,
      sessionQueries: context.orchestrationService.sessionQueries,
      hosted: isHostedTenantExecutionRequired,
      canReadSession: (sessionId, authority) =>
        context.orchestrationService.canUserReadSession(sessionId, authority),
      gateEvaluationReferences: createTaskGateEvaluationReferenceReadAdapter({
        taskGraph: context.taskGraphService,
        resolveProjectWorkspace: resolveWorkspacePath,
        isRequestPrincipalCurrent: (request) =>
          isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          ),
        readFlowGateEvaluation: async ({ projectId, ref, authorize }) => {
          const cwd = resolveWorkspacePath(projectId);
          return cwd
            ? flowRunService.readGateEvaluation(cwd, ref, authorize)
            : { status: 'missing' };
        },
      }),
      readAssessment: async ({
        answer,
        authority,
        taskId,
        answerReferenceId,
      }) => {
        // A present Task curation association is authoritative only for this
        // Task. Corrupt/restricted local state is a visible owner arm, never
        // permission to fall back to a producer record for another scope.
        if (taskAnswerSupport) {
          const manual = await taskAnswerSupport.assessment(
            taskId,
            answerReferenceId,
            authority,
          );
          if (manual) return { assessment: manual };
        }
        return answerAssessmentModule.readExactAnswerAssessmentWithReviewedSource(
          {
            authorizedAnswer: answer,
            authority,
          },
        );
      },
      readReviewedSource: ({ answer, assessment, authority }) =>
        reviewedSourceBasisResolver.read({
          answer,
          assessment,
          authority,
          current: () =>
            context.orchestrationService.canUserReadSession(
              answer.sessionId,
              authority,
            ),
        }),
      // An absent private pin is a legacy/unbound Keep, never permission to
      // fall back to the mutable direct-association head.
      readNarrative: ({ answer, authority, associationRevision, request }) =>
        answerNarrativeBindingModule.readExactAnswerNarrative({
          authorizedAnswer: answer,
          authority,
          ...(associationRevision === undefined
            ? { revision: -1 }
            : { revision: associationRevision }),
          ...(request
            ? { current: () => isRequestPrincipalCurrent(request) }
            : {}),
        }),
      reportCompositionInvariant: reportBasisCompositionInvariant,
    });
  const taskBasisAppRead = createTaskBasisAppReadModule({
    read: async ({ taskId, authority, request }) => {
      const outcome = await taskBasis.read({ taskId, authority, request });
      if (outcome.status !== 'found') return outcome;
      const data = parseStationTaskBasisCollection(outcome.data);
      return data
        ? { status: 'found' as const, data }
        : { status: 'unavailable' as const };
    },
    capturePublicationPolicy: async () => {
      const snapshot =
        await context.configLoader.captureIntegrationPolicySnapshot(
          STATION_BASIS_MCP_SERVER_ID,
        );
      if (
        !snapshot ||
        isMcpUiRenderRevoked(
          context.configLoader.getProjectHomeDir(),
          STATION_BASIS_MCP_SERVER_ID,
        )
      )
        return null;
      const disabled = new Set(snapshot.disabledTools);
      return snapshot.enabled &&
        !disabled.has('get_task_basis') &&
        !disabled.has('station-control_get_task_basis')
        ? snapshot
        : null;
    },
    isPublicationPolicyCurrent: (snapshot) =>
      !!snapshot &&
      context.configLoader.isIntegrationPolicySnapshotCurrent(
        snapshot as import('../../domain/config-loader.js').IntegrationPolicySnapshot,
      ) &&
      !isMcpUiRenderRevoked(
        context.configLoader.getProjectHomeDir(),
        STATION_BASIS_MCP_SERVER_ID,
      ),
    // Render revocation is checked before owner I/O and immediately before a
    // page can be published; failure is deliberately generic.
    isEnabled: async () => {
      const integration = await context.configLoader.loadIntegration(
        STATION_BASIS_MCP_SERVER_ID,
      );
      const disabled = new Set(integration.disabledTools ?? []);
      return (
        !isMcpUiRenderRevoked(
          context.configLoader.getProjectHomeDir(),
          STATION_BASIS_MCP_SERVER_ID,
        ) &&
        integration.enabled !== false &&
        !disabled.has('get_task_basis') &&
        !disabled.has('station-control_get_task_basis')
      );
    },
  });
  const taskBasisCallerBinding = (request: Request) => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (!principal) return undefined;
    const internalBinding = request.headers.get(
      INTERNAL_CONTROL_CALLER_BINDING_HEADER,
    );
    if (
      principal.kind === 'internal' &&
      internalBinding &&
      /^[A-Za-z0-9_-]{20,128}$/.test(internalBinding)
    )
      return internalBinding;
    return createHash('sha256')
      .update(
        `${principal.kind ?? 'credential'}:${principal.authority ?? 'none'}:${principal.credential}`,
      )
      .digest('base64url');
  };
  const { isRequestPrincipalCurrent, admitOperatorDeviceView } =
    createRequestPrincipalChecks(context.environmentSecurityService);
  let readDelegationGrants: (() => readonly DelegationGrant[]) | undefined;
  // Which paired device made a grant: it stays, and its list says so.
  const grantMakers = (kind: 'autopilot' | 'delegation'): GrantMakerPorts => ({
    deviceOf: (request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return principal?.kind === 'credential' &&
        principal.authority === 'device-credential' &&
        principal.locality !== 'home-possession'
        ? principal.deviceId
        : undefined;
    },
    record: (grantId, deviceId) =>
      context.environmentSecurityService.devicePairing.recordGrantMaker(
        grantId,
        { kind, deviceId },
      ),
    of: (grantId) =>
      context.environmentSecurityService.devicePairing.grantMaker(grantId)
        ?.deviceId,
    ...(kind === 'autopilot'
      ? {
          mayStill: (deviceId: string) =>
            context.environmentSecurityService.deviceHoldsFullAccess(deviceId),
        }
      : {}),
  });
  if (!hostedTenantRegistry && !isHostedTenantExecutionRequired()) {
    const delegationGrantsPreview = context.featurePreviews.bind({
      id: 'delegation-grants',
      label: 'Delegation grants',
      description: 'Manage the access granted to named delegations.',
    });
    const delegationGrants = new DelegationGrantStore(
      context.configLoader.getProjectHomeDir(),
      context.logger,
    );
    readDelegationGrants = () =>
      delegationGrantsPreview.select({
        enabled: () => delegationGrants.list(),
        disabled: () => [],
      });
    context.app.route(
      '/config/delegation-grants',
      createDelegationGrantRoutes(
        delegationGrants,
        delegationGrantsPreview,
        isRequestPrincipalCurrent,
        (id) => context.orchestrationService.delegationGrantChildren(id),
        (id) => context.orchestrationService.delegationGrantPosture(id),
        grantMakers('delegation'),
        (request) =>
          ownerLoginUnconfirmed(
            request,
            context.environmentSecurityService.devicePairing,
          ),
      ),
    );
    const autopilotPreview = context.featurePreviews.bind({
      id: 'autopilot-mode',
      label: 'Autopilot mode',
      description:
        'Allow bounded prompt-free execution for a chat tree or all your chats across engines.',
    });
    const autopilotGrants = new AutopilotGrantStore(
      context.configLoader.getProjectHomeDir(),
      context.logger,
    );
    grantStillActive = (grant) =>
      grant.kind === 'autopilot'
        ? (autopilotGrants.readActive() ?? []).some(
            (active) => active.id === grant.id,
          )
        : (delegationGrants.readActive() ?? []).some(
            (active) => active.id === grant.id,
          );
    const autopilotMakers = grantMakers('autopilot');
    context.orchestrationService.setAutopilotGrantResolver((target) =>
      autopilotPreview
        ? autopilotPreview.select({
            enabled: () =>
              autopilotGrants
                .activeGrantsFor(target)
                .filter(
                  (grant) => !grantEndedWithMaker(autopilotMakers, grant.id),
                ),
            disabled: () => [],
          })
        : [],
    );
    context.app.route(
      '/config/autopilot-grants',
      createAutopilotGrantRoutes(
        autopilotGrants,
        autopilotPreview,
        isRequestPrincipalCurrent,
        LOCAL_OPERATOR_PRINCIPAL_ID,
        (id) => context.orchestrationService.autopilotPosture(id),
        autopilotMakers,
      ),
    );
  }
  const githubUpdates =
    !hostedTenantRegistry &&
    !isHostedTenantExecutionRequired() &&
    context.orchestrationEventStore
      ? context.featurePreviews.bind({
          id: 'github-task-updates',
          label: 'GitHub Task updates',
          description:
            'Review and send an individual comment or status label change from a linked Task with this Station’s GitHub login.',
        })
      : undefined;
  const githubUpdatesEnabled = () =>
    githubUpdates?.select({ enabled: () => true, disabled: () => false }) ===
    true;
  const repositoryAuthDetails = context.featurePreviews.bind({
    id: 'repository-auth-details',
    label: 'Repository sign-in details',
    description:
      'Show the Station’s GitHub CLI sign-in and scopes. Repository access remains unchecked.',
  });
  const trackerPreview =
    !hostedTenantRegistry &&
    !isHostedTenantExecutionRequired() &&
    context.orchestrationEventStore
      ? context.featurePreviews.bind({
          id: 'tracker-issues',
          label: 'Jira and Linear',
          description:
            'Connect a board in Project Tasks. Review each comment or status change before sending.',
        })
      : undefined;
  const trackerEnabled = () =>
    trackerPreview?.select({ enabled: () => true, disabled: () => false }) ??
    false;
  const trackerAllowed = (request: Request) =>
    trackerEnabled() &&
    isOperatorInPersonNotAgent(request) &&
    isRequestPrincipalCurrent(request);
  const integrationStatus = createIntegrationStatusReader(
    createIntegrationStatusProbes({
      trackerEnabled,
      readDiscord: () =>
        context.discordGateway?.getGatewayStatus() ?? {
          state: 'unavailable',
          reason: 'Discord gateway state is unavailable in this runtime.',
        },
      githubUpdatesEnabled,
      readWebhook: () =>
        new InboundWebhookConfigurationStore(
          context.configLoader.getProjectHomeDir(),
        ).read(),
    }),
  );
  context.app.route(
    '/api/integrations/status',
    createIntegrationStatusRoutes({
      readStatus: integrationStatus,
      githubAuthenticationEnabled: () =>
        repositoryAuthDetails.select({
          enabled: () => true,
          disabled: () => false,
        }),
      mayRead: (request) =>
        isOperatorInPersonNotAgent(request) &&
        isRequestPrincipalCurrent(request),
    }),
  );
  // Mobile helpers and the Browser pane belong to the personal operator host,
  // never a shared tenant: neither is mounted on a hosted deployment.
  const isPersonalHost =
    !hostedTenantRegistry && !isHostedTenantExecutionRequired();
  const browserExperiencePreview = isPersonalHost
    ? context.featurePreviews.bind({
        id: 'browser-experience',
        label: 'Browser experience',
        description:
          'Try Browser zoom and appearance, Device commands, and visible agent actions in both panes.',
      })
    : undefined;
  const browserExperienceEnabled = () =>
    browserExperiencePreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  const mediaTools = context.mediaTools;
  const localMediaPreviews = isPersonalHost
    ? bindLocalMediaPreviews(context.featurePreviews)
    : undefined;
  // Who may use which device (D5/D12): bound in the mobile-device block
  // below (`deviceAccessFromShares`); read at request time, so every request
  // sees the bound implementation and one with none bound is refused.
  let deviceAccessImpl: DeviceAccess | undefined;
  const deviceAccess: DeviceAccess = failClosedDeviceAccess({
    isOperator: async (request) =>
      (await deviceAccessImpl?.isOperator(request)) === true,
    hasStanding: async (request, purpose) =>
      (await deviceAccessImpl?.hasStanding(request, purpose)) === true,
    mayAccessDevice: async (
      request,
      platform,
      deviceId,
      purpose,
      hostId,
      shareKeyMemo,
    ) =>
      (await deviceAccessImpl?.mayAccessDevice(
        request,
        platform,
        deviceId,
        purpose,
        hostId,
        shareKeyMemo,
      )) === true,
  });
  // Who a live-surface request's HUMAN caller is (bound in the block below):
  // the live-surface routes and the device Tools drawer's lease check (#1971)
  // must resolve it identically, or "you hold control" would disagree.
  let resolveLiveSurfaceHumanCaller:
    | ((c: Context) => { principal: string; device: string } | null)
    | undefined;
  // Live surfaces (#90) stream a server-side screen (a Chromium page, a
  // simulator or emulator) and accept its input: personal operator hosts
  // only, like the device routes. With no producer registered the routes are
  // inert.
  if (!hostedTenantRegistry && !isHostedTenantExecutionRequired()) {
    const liveSurfaceCallerKey = randomBytes(32);
    liveSurfaceRegistry = new LiveSurfaceRegistry({
      hub: {
        onError: (message, error) =>
          context.logger.warn(message, {
            error: error instanceof Error ? error.message : String(error),
          }),
      },
    });
    // A browser surface's authorizer, and a device surface's (D12 shares),
    // resolves Project membership for the request (D5), which reads the
    // captured request principal.
    context.app.use('/api/live-surfaces/*', async (c, next) => {
      try {
        roomRequestPrincipals.set(
          c.req.raw,
          resolveOrchestrationRequestPrincipal(c),
        );
      } catch {
        // Unattributable: membership then refuses; the route decides.
      }
      await next();
    });
    // Only a HUMAN may drive a surface over HTTP; agents claim through
    // the registry with their verified session. In personal mode every
    // credential — including the per-boot internal token the
    // station-control MCP child presents — resolves to the operator's
    // human principal, so the principal kind alone refuses nothing:
    // refuse agent-originated credentials explicitly.
    // TODO(#122): replace these two checks with the first-class
    // `isAgentOriginatedRequest` once it lands.
    const resolveHumanCaller = (
      c: Context,
    ): { principal: string; device: string } | null => {
      const runtime = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
      if (!runtime || runtime.kind === 'internal') return null;
      if (
        resolveInboundDeviceKindForRequest(c.req.raw, (credential) =>
          context.environmentSecurityService.identifyDevice(credential),
        ) === 'delegation'
      )
        return null;
      const principal = resolveSubscriberPrincipal(c as never);
      if (principal?.kind !== 'human') return null;
      // The client the human acts from: the paired device, else the one
      // credential — as an HMAC under a key minted for this boot, so the
      // id broadcast to other viewers is not a stable digest of a secret
      // (an unsalted hash is an offline-checkable fingerprint of it).
      const device = runtime.deviceId
        ? `device:${runtime.deviceId}`
        : `credential:${createHmac('sha256', liveSurfaceCallerKey).update(runtime.credential).digest('base64url').slice(0, 22)}`;
      return { principal: principal.id, device };
    };
    resolveLiveSurfaceHumanCaller = resolveHumanCaller;
    context.app.route(
      '/api/live-surfaces',
      createLiveSurfaceRoutes(liveSurfaceRegistry, {
        isRequestPrincipalCurrent,
        resolveHumanCaller,
        agentActionsEnabled: browserExperienceEnabled,
      }),
    );
  }
  // Mobile devices (#1969 snapshots, #1970 live sessions, toolchain and
  // shares): personal operator hosts only, never a shared tenant.
  if (isPersonalHost) {
    const labPreview = context.featurePreviews.bind({
      id: 'device-lab',
      label: 'Device lab',
      description:
        'Reserve disposable devices and use approved provider accounts from the Device pane. Remote runs can incur charges.',
    });
    const deviceLoopPreview = context.featurePreviews.bind({
      id: 'device-developer-loop',
      label: 'Device developer loop',
      description:
        'Try app diagnostics and Task evidence for simulators and emulators.',
    });
    deviceLoopEnabled = () =>
      deviceLoopPreview.select({ enabled: () => true, disabled: () => false });
    // The device helper address resolves through the settings registry —
    // this Station's stored config, then the STATION_MOBILE_DEVICE_HUB_URL
    // environment variable — instead of a direct env read, so the Settings
    // row ("Device helper URL", with its provenance badge) and the Device
    // pane's setup copy name the same source the runtime actually consults.
    // The helper service binds this address at construction. A saved change
    // applies after a Station restart, as the Settings row states.
    const configuredDeviceHub = resolveEffectiveAppSetting(
      'mobileDeviceHubUrl',
      { config: context.getLiveAppConfig?.() ?? context.appConfig },
    );
    const configuredDeviceHubUrl =
      typeof configuredDeviceHub?.value === 'string' &&
      configuredDeviceHub.value.trim()
        ? configuredDeviceHub.value.trim()
        : undefined;
    // #1970: Station's own supervised hub. An explicitly configured hub URL
    // still wins; the managed one is started on demand, never at boot.
    // The Android SDK location is read from live config on every device
    // operation (readiness, adb lookups, each hub launch), so a saved change
    // applies without restarting Station.
    setConfiguredAndroidSdkReader(() => {
      const value = resolveEffectiveAppSetting('androidSdkPath', {
        config: context.getLiveAppConfig?.() ?? context.appConfig,
      })?.value;
      return typeof value === 'string' ? value : undefined;
    });
    // Java for avdmanager, which lists Android emulators: same live read.
    setConfiguredJavaHomeReader(() => {
      const value = resolveEffectiveAppSetting('javaHomePath', {
        config: context.getLiveAppConfig?.() ?? context.appConfig,
      })?.value;
      return typeof value === 'string' ? value : undefined;
    });
    const devices = new DeviceToolchainService({
      stationHome: context.configLoader.getProjectHomeDir(),
      configuredHubUrl: configuredDeviceHubUrl,
      // The hub's Android screenshots and video run on ffmpeg: the same one
      // Station's own decoder resolves (host or consented pinned copy).
      ...(mediaTools
        ? {
            resolveFfmpeg: async () => {
              const resolved = await mediaTools.resolveFfmpegExecutable();
              return resolved.status === 'ready' ? resolved.paths : null;
            },
            // Device setup offers this pinned download, with consent.
            ffmpegDownloads: mediaTools,
          }
        : {}),
    });
    deviceToolchainService = devices;
    const accessPreview = context.featurePreviews.bind({
      id: 'device-access-chat-approval',
      label: 'Device access requests in chat',
      description:
        'Let agents ask the Station operator to allow device control.',
    });
    accessProposalsEnabled = () =>
      accessPreview.select({ enabled: () => true, disabled: () => false });
    // D12: devices belong to the operator; admins/owners of a Project use
    // only the devices the operator shared with it. The membership authority
    // is declared further down; these closures read it per request.
    deviceShareStore = new DeviceShareStore(
      context.configLoader.getProjectHomeDir(),
    );
    // #1973: operator-managed SSH device hosts. Each receives Station's own
    // verified hub install and runs it under the same guard; nothing starts
    // until the operator enabled a host and someone opens a device there.
    const shareStore = deviceShareStore;
    const hostRegistry = new DeviceHostRegistry({
      stationHome: context.configLoader.getProjectHomeDir(),
      store: new DeviceHostStore(context.configLoader.getProjectHomeDir()),
      // M2: a retargeted or removed host's shares go with its consent.
      dropShares: (hostId) => void shareStore.removeHost(hostId),
      localHub: () =>
        devices.toolchain.installedEntry('expo-device-hub')
          ? {
              installDir: devices.toolchain.installDir('expo-device-hub'),
              version: devices.toolchain.pin('expo-device-hub').version,
            }
          : undefined,
    });
    deviceHostRegistry = hostRegistry;
    const localAvd = createAndroidAvdResolver();
    const deviceMembershipAccess = {
      operator: (request: Request) =>
        projectMembershipAuthority(request).operator(),
      authority: (request: Request) => projectMembershipAuthority(request),
      ...(context.projectMembership
        ? { membership: context.projectMembership }
        : {}),
    };
    deviceShareAccess = {
      authorizeOperator: createBrowserOperatorAuthorizer(
        deviceMembershipAccess,
      ),
      authorizeProject: createBrowserProjectAuthorizer(deviceMembershipAccess),
      resolveProject: (slug) => {
        const project = context.projectService
          .listProjects()
          .find((candidate) => candidate.slug === slug);
        return project ? { id: project.id } : undefined;
      },
      shares: {
        list: (projectId) => [
          ...shareStore.list(projectId),
          ...(deviceLab?.grants(projectId) ?? []),
        ],
        reserved: (id) => deviceLab?.owns(id) === true,
      },
      // Android shares are keyed by AVD name; a serial is resolved per use,
      // on the host that runs it.
      resolveAndroidAvd: (serial, hostId) =>
        hostId === LOCAL_DEVICE_HOST_ID
          ? localAvd(serial)
          : hostRegistry.resolveAndroidAvd(hostId, serial),
    };
    const artifacts = new DeviceArtifactStaging();
    deviceArtifacts = artifacts;
    const installDeviceApp = (
      input: Omit<
        Parameters<typeof runDeviceAppInstall>[0],
        'target' | 'spawn'
      > & { hostId: string },
    ) =>
      input.hostId === LOCAL_DEVICE_HOST_ID
        ? runDeviceAppInstall({
            ...input,
            target: { host: 'localhost' },
            spawn: spawnLocalDeviceInstall,
          })
        : hostRegistry.installApp(input.hostId, input);
    const authorizeArtifactProject = createBrowserProjectAuthorizer(
      deviceMembershipAccess,
    );
    const artifactRoutes = createDeviceArtifactRoutes({
      staging: artifacts,
      enabled: deviceLoopEnabled,
      current: isRequestPrincipalCurrent,
      human: (c) => resolveLiveSurfaceHumanCaller?.(c) != null,
      project: (slug) => {
        const project = context.projectService
          .listProjects()
          .find((candidate) => candidate.slug === slug);
        return project
          ? {
              id: project.id,
              root: project.workingDirectory
                ? resolve(expandTilde(project.workingDirectory))
                : null,
            }
          : undefined;
      },
      authorize: async (request, projectId) =>
        !!(await authorizeArtifactProject(request, projectId, 'drive')),
    });
    deviceArtifactRoutes = artifactRoutes;
    context.app.route('/api/mobile-devices', artifactRoutes);
    // The live Device pane asks one predicate (per device, per purpose);
    // the share store answers it.
    deviceAccessImpl = deviceAccessFromShares(deviceShareAccess);
    // D13: every hub is reached through the device host resolver. The local
    // host is the managed hub (through its allowlisted, secret-carrying
    // connection) unless an explicit hub URL is configured; an SSH device
    // host (#1973) is its forwarded hub, through the same connection shape.
    const deviceHosts = createDeviceHostResolver({
      local: deviceHubEndpointFromToolchain(
        devices,
        explicitDeviceHubEndpoint(configuredDeviceHubUrl),
      ),
      remote: hostRegistry,
    });
    const deviceHubEndpoint = deviceHosts.resolve({
      hostId: LOCAL_DEVICE_HOST_ID,
    })!;
    // Station lists this host's AVDs itself: the hub omits one that has
    // never fully booted, so a newly created AVD could not be opened.
    const deviceHost = new LocalMobileDeviceHost({
      hub: deviceHubEndpoint,
      listAvds: createAndroidAvdLister(),
      reserved: () => deviceLab?.inventory() ?? [],
    });
    const ownDeviceTools = new DeviceToolsService({
      hostId: LOCAL_DEVICE_HOST_ID,
      runner: createDeviceToolRunner(),
      hub: deviceHubEndpoint,
    });
    localDeviceTools = ownDeviceTools;
    localDeviceHost = deviceHost;
    const sessionSurfaces = liveSurfaceRegistry;
    // Android frames from ANY host are decoded here, on the Station host.
    const deviceDecoder = createFfmpegDecoderProvider({ mediaTools });
    const onDeviceError = (message: string, error: unknown) =>
      context.logger.warn(message, {
        error:
          error instanceof Error
            ? error.message
            : typeof error === 'string'
              ? error
              : JSON.stringify(error),
      });
    remoteDeviceHosts = new RemoteDeviceHostServices({
      has: (hostId) => hostRegistry.has(hostId),
      resolver: deviceHosts,
      createSessions: ({ hostId, host, endpoint }) =>
        sessionSurfaces
          ? new DeviceSessionService({
              hostId,
              host,
              endpoint,
              surfaces: sessionSurfaces,
              access: deviceAccess,
              decoder: deviceDecoder,
              // Android rotation runs `adb` ON THAT HOST, through its
              // device-host program's allowlisted `tool` mode (#2442).
              actions: createSshDeviceHostActions(hostRegistry, hostId),
              onError: onDeviceError,
            })
          : undefined,
      // #2442: the Tools drawer for that host runs its vectors there, and
      // reads that host's own hub (built from the endpoint resolved above).
      toolsHost: hostRegistry,
    });
    if (liveSurfaceRegistry)
      deviceSessions = new DeviceSessionService({
        host: deviceHost,
        endpoint: deviceHubEndpoint,
        surfaces: liveSurfaceRegistry,
        access: deviceAccess,
        decoder: deviceDecoder,
        actions: createDeviceHostActions(),
        onError: (message, error) =>
          context.logger.warn(message, {
            error:
              error instanceof Error
                ? error.message
                : typeof error === 'string'
                  ? error
                  : JSON.stringify(error),
          }),
      });
    // A changed Android SDK location restarts the local hub only while no
    // device session is open, so nobody's open device is closed under them.
    if (deviceSessions) {
      const sessions = deviceSessions;
      deviceLab = new DeviceLab(
        context.configLoader.getProjectHomeDir(),
        () => labPreview.select({ enabled: () => true, disabled: () => false }),
        labDriver(deviceHost, sessions, !configuredDeviceHubUrl),
        (id) => context.projectService.listProjects().some((p) => p.id === id),
      );
      devices.setHubIdleCheck(() => sessions.list().length === 0);
    }
    const agentDeviceSessions = deviceSessions;
    const agentDeviceSurfaces = liveSurfaceRegistry;
    let agentDeviceAutomation: DeviceAutomation | undefined;
    if (agentDeviceSessions && agentDeviceSurfaces && deviceShareAccess) {
      accessProposals = new DeviceAccessProposals(devices);
      agentDeviceAutomation = new DeviceAutomation({
        artifacts,
        agentActionsEnabled: browserExperienceEnabled,
        chatState: (agentSessionId) =>
          context.orchestrationService
            .listActiveTurnThreadIds()
            .includes(agentSessionId)
            ? 'replying'
            : context.orchestrationService.hasSessionStartRecord(agentSessionId)
              ? 'idle'
              : 'gone',
        projectRoot: (projectId) => {
          const project = context.projectService
            .listProjects()
            .find((candidate) => candidate.id === projectId);
          return project?.workingDirectory
            ? resolve(expandTilde(project.workingDirectory))
            : undefined;
        },
        installApp: installDeviceApp,
        remoteHostIds: () =>
          hostRegistry.summaries().map((host) => host.hostId),
        remoteHost: (hostId) => {
          const remote = remoteDeviceHosts?.get(hostId);
          return remote?.sessions && remote.tools
            ? {
                host: remote.host,
                sessions: remote.sessions,
                tools: remote.tools,
              }
            : undefined;
        },
        host: deviceHost,
        sessions: agentDeviceSessions,
        surfaces: agentDeviceSurfaces,
        tools: ownDeviceTools,
      });
      context.app.route(
        '/api/device-agent',
        createDeviceAgentRoutes({
          deviceLoopEnabled,
          agentAccessEnabled: () => devices.agentAccessEnabled(),
          accessProposals,
          accessProposalsEnabled,
          isInternalRequest: isStationInternalRequest,
          resolveCaller: (request) =>
            resolveStationControlCallerForRequest(
              request,
              resolveStationControlCallerRecord,
            ),
          authorizePrincipal: createBrowserPrincipalAuthorizer({
            isOperatorPrincipal: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
            ...(context.projectMembership
              ? { membership: context.projectMembership }
              : {}),
          }),
          shares: deviceShareAccess.shares,
          ...(deviceShareAccess.resolveAndroidAvd
            ? { resolveAndroidAvd: deviceShareAccess.resolveAndroidAvd }
            : {}),
          automation: agentDeviceAutomation,
          networkRestrictedSession: (sessionId) =>
            sessionNetworkRestricted(
              context.orchestrationEventStore,
              sessionId,
            ),
          taskCapture: () =>
            projectTaskRoomRuntime && taskCaptureService
              ? {
                  runtime: projectTaskRoomRuntime,
                  captures: taskCaptureService,
                  ...(taskRecordings ? { recordings: taskRecordings } : {}),
                  localProjectIdFor: (identity) =>
                    localProjectIdFor(context.projectService, identity),
                }
              : undefined,
        }),
      );
    }
    // Computer access: one operator-approved native window per Agent
    // session, through a user-installed Cua Driver. Default off; personal
    // hosts only, operator only, and never offered to a tenant runtime.
    if (liveSurfaceRegistry && deviceShareAccess) {
      const computerSurfaces = liveSurfaceRegistry;
      const operatorAccess = deviceShareAccess;
      const computerHome = join(
        context.configLoader.getProjectHomeDir(),
        'computer-access',
      );
      const computerProbe = defaultComputerHostProbeDeps({ hosted: false });
      const computerAccess = new ComputerAccessService({
        stationHome: context.configLoader.getProjectHomeDir(),
        launcher: createCuaDriverLauncher({
          manifestDir: join(computerHome, 'manifests'),
        }),
        probeHost: (runDriver) => probeComputerHost(computerProbe, runDriver),
        surfaces: computerSurfaces,
        isOperatorRequest: async (request) =>
          !isNonPersonCaller(request) &&
          (await operatorAccess.authorizeOperator(request)) === true,
        onError: (message, error) =>
          context.logger.warn(message, {
            error: error instanceof Error ? error.message : String(error),
          }),
      });
      context.app.route(
        '/api/computer-access',
        createComputerAccessRoutes({
          service: computerAccess,
          authorizeOperator: async (request) =>
            (await operatorAccess.authorizeOperator(request)) === true,
          isRequestPrincipalCurrent,
        }),
      );
      context.app.route(
        '/api/computer-agent',
        createComputerAgentRoutes({
          service: computerAccess,
          isInternalRequest: isStationInternalRequest,
          resolveCaller: (request) =>
            resolveStationControlCallerForRequest(
              request,
              resolveStationControlCallerRecord,
            ),
          isOperatorPrincipal: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
          networkRestrictedSession: (sessionId) =>
            sessionNetworkRestricted(
              context.orchestrationEventStore,
              sessionId,
            ),
        }),
      );
    }
    // Device access reads the request principal (operator and Project
    // membership); prime it for every device route before any of them runs.
    context.app.use('/api/mobile-devices/*', async (c, next) => {
      try {
        roomRequestPrincipals.set(
          c.req.raw,
          resolveOrchestrationRequestPrincipal(c),
        );
      } catch {
        // Unattributable: membership then refuses; the route decides.
      }
      await next();
    });
    const revealAutomation = agentDeviceAutomation;
    context.app.route(
      '/api/mobile-devices',
      createMobileDeviceRoutes(deviceHost, {
        isRequestPrincipalCurrent,
        ...(revealAutomation && deviceShareAccess
          ? {
              agentReveals: {
                projectAccess: {
                  ...deviceShareAccess,
                  authorizeProject: createBrowserProjectAuthorizer({
                    ...deviceMembershipAccess,
                    operatorDeviceMayView: admitOperatorDeviceView,
                  }),
                },
                operatorDeviceMayView: admitOperatorDeviceView,
                list: (projectId, conversationId, principalId) =>
                  revealAutomation.revealRequests(
                    projectId,
                    conversationId,
                    principalId,
                  ),
              },
            }
          : {}),
        access: deviceAccess,
        ...(deviceSessions ? { sessions: deviceSessions } : {}),
        remoteHost: (hostId) => remoteDeviceHosts?.get(hostId),
        listRemoteHosts: () => hostRegistry.summaries(),
      }),
    );
    // #1973: the operator's SSH device hosts (CRUD, test, hub consent).
    context.app.route(
      '/api/mobile-devices',
      createDeviceHostRoutes({
        registry: hostRegistry,
        isOperator: (request) => deviceAccess.isOperator(request),
        isRequestPrincipalCurrent,
      }),
    );
    // #1971 Tools drawer: typed device actions with read-back, through the
    // same per-device access, and refused while ANOTHER controller holds the
    // device's live-surface lease.
    const toolSessions = deviceSessions;
    const toolSurfaces = liveSurfaceRegistry;
    const toolCaller = resolveLiveSurfaceHumanCaller;
    const deviceSessionFor = (target: DeviceToolsTarget) => {
      const sessions =
        target.hostId === LOCAL_DEVICE_HOST_ID
          ? toolSessions
          : remoteDeviceHosts?.get(target.hostId)?.sessions;
      const session = sessions?.forDevice(target.platform, target.deviceId);
      return sessions && session ? { sessions, session } : undefined;
    };
    context.app.route(
      '/api/mobile-devices',
      createDeviceToolsRoutes({
        deviceLoopEnabled,
        isRequestPrincipalCurrent,
        access: deviceAccess,
        actionHistory: {
          read: (target) => {
            const found = deviceSessionFor(target);
            const entries = found?.sessions.actionHistory(
              found.session.sessionId,
            );
            return found && entries
              ? { sessionId: found.session.sessionId, entries }
              : undefined;
          },
          installed: (target) => {
            const found = deviceSessionFor(target);
            return found?.sessions.latestInstallation(found.session.sessionId);
          },
          installation: (target, value) => {
            const found = deviceSessionFor(target);
            found?.sessions.noteInstallation(found.session.sessionId, value);
          },
          note: (target, action, outcome) => {
            const found = deviceSessionFor(target);
            found?.sessions.noteAction(
              found.session.sessionId,
              action,
              'person',
              outcome,
            );
          },
        },
        appInstall: {
          staging: artifacts,
          projectId: (slug) =>
            context.projectService
              .listProjects()
              .find((project) => project.slug === slug)?.id,
          authorize: async (request, projectId) =>
            !!(await authorizeArtifactProject(request, projectId, 'drive')),
          run: installDeviceApp,
        },
        // THIS machine's xcrun/adb and hub serve the local device host; an
        // SSH device host has its own service (#2442), built per host.
        tools: ownDeviceTools,
        toolsFor: (hostId) => remoteDeviceHosts?.get(hostId)?.tools,
        ...(toolCaller ? { resolveHumanCaller: toolCaller } : {}),
        ...(toolSessions && toolSurfaces
          ? {
              // The lease of the device's session ON ITS HOST: each host has
              // its own session service (surface ids are unique across them).
              controlConflict: (caller, platform, deviceId, hostId) => {
                const sessions =
                  hostId === LOCAL_DEVICE_HOST_ID
                    ? toolSessions
                    : remoteDeviceHosts?.get(hostId)?.sessions;
                return sessions
                  ? deviceControlConflict(
                      { sessions, surfaces: toolSurfaces },
                      platform,
                      deviceId,
                      caller,
                    )
                  : // A host with no session service here cannot prove the
                    // device is free, so it reads as held, never as open.
                    'other';
              },
            }
          : {}),
      }),
    );
  }
  context.app.use('/api/search', primeRoomRequestPrincipal);
  context.app.use('/api/search/*', primeRoomRequestPrincipal);
  context.app.route(
    '/api/search',
    createSearchRoutes(context.runtimeSearch, {
      listProjects: () => context.projectService.listProjects(),
      linkedPullRequests: () => {
        const feedback = pullRequestFeedback;
        const history = context.orchestrationEventStore;
        if (!history || !feedback?.linkedSnapshotsEnabled()) return undefined;
        return {
          history,
          orchestration: context.orchestrationService,
          snapshots: (ids) => feedback.snapshotsForConversations(ids, 'search'),
        };
      },
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      isRequestPrincipalCurrent,
      // Never another Station's: it has no Project rules of the operator's.
      usesOperatorProjectRules: async (request) =>
        !(await memberCallerForRequest(request)),
      readableProjects: (request) => readableProjectsForRequest(request),
      async sharedTaskIds(request) {
        try {
          const admissions = await readableProjectAdmissions(request);
          return (admissions ?? []).flatMap(({ scope }) =>
            (context.projectSharedTasks?.list(scope) ?? []).map(
              ({ taskId }) => taskId,
            ),
          );
        } catch (error) {
          if (error instanceof ProjectMembershipRefusal) return [];
          throw error;
        }
      },
      ...(automationChatHold ? { automationChatHold } : {}),
    }),
  );
  const sessionInventoryAppRead = createSessionInventoryAppReadModule({
    read: async ({ scope, authority, request: _request, current }) => {
      const outcome = await sessionInventory.read({
        scope,
        ...(scope.kind === 'kept-in-task'
          ? {
              keptRows: keptRowsForTaskSession(
                context.taskGraphService,
                scope.taskId,
                scope.sessionId,
              ),
              taskWorkItemRef: context.taskGraphService.readTask(scope.taskId)
                ?.workItemRef,
            }
          : {}),
        authority,
        current,
      });
      return outcome;
    },
    page: async ({
      scope,
      groupId,
      continuation,
      authority,
      request: _request,
      current,
    }) => {
      const outcome = await sessionInventory.page({
        scope,
        groupId,
        continuation,
        ...(scope.kind === 'kept-in-task'
          ? {
              keptRows: keptRowsForTaskSession(
                context.taskGraphService,
                scope.taskId,
                scope.sessionId,
              ),
              taskWorkItemRef: context.taskGraphService.readTask(scope.taskId)
                ?.workItemRef,
            }
          : {}),
        authority,
        current,
      });
      return outcome;
    },
    authorize: ({ scope, routeFamily, authority, request }) => {
      if (
        !request ||
        !isRequestPrincipalCurrent(request) ||
        !context.orchestrationService.canUserReadSession(
          scope.sessionId,
          authority,
        )
      )
        return false;
      if (routeFamily === 'orchestration') return scope.kind !== 'kept-in-task';
      if (scope.kind !== 'kept-in-task') return false;
      if (!context.taskGraphService.readTask(scope.taskId)) return false;
      return context.taskGraphService
        .readSessionRelations(scope.sessionId)
        .links.some(
          (link) =>
            (link.sourceType === 'task' && link.sourceId === scope.taskId) ||
            (link.targetType === 'task' && link.targetId === scope.taskId),
        );
    },
    isEnabled: async () => {
      const integration = await context.configLoader.loadIntegration(
        STATION_BASIS_MCP_SERVER_ID,
      );
      const disabled = new Set(integration.disabledTools ?? []);
      return (
        !isMcpUiRenderRevoked(
          context.configLoader.getProjectHomeDir(),
          STATION_BASIS_MCP_SERVER_ID,
        ) &&
        integration.enabled !== false &&
        !disabled.has('get_session_inventory') &&
        !disabled.has('station-control/get_session_inventory') &&
        !disabled.has('station-control_get_session_inventory')
      );
    },
  });
  const taskBasisMcpInitialRead = createTaskBasisMcpInitialRead({
    taskBasis,
    taskGraph: context.taskGraphService,
    authorityForRequest: conversationReadAuthorityForRequest,
    isRequestPrincipalCurrent,
    canReadSession: (sessionId, authority) =>
      context.orchestrationService.canUserReadSession(sessionId, authority),
  });
  context.app.use(
    '/integrations/:id/events/stream',
    guardOwnerReply(context.environmentSecurityService, 'subscription'),
  );
  const authorizeIntegrationOperator = async (c: Context) => {
    roomRequestPrincipals.set(
      c.req.raw,
      resolveOrchestrationRequestPrincipal(c),
    );
    const authority = projectMembershipAuthority(c.req.raw);
    await authority.operator();
    if (
      (await authority.current()).principal.id !== LOCAL_OPERATOR_PRINCIPAL_ID
    )
      throw new ProjectMembershipRefusal('forbidden');
  };
  const resolveIntegrationRequestPrincipalId = (c: Context) => {
    try {
      return resolveOrchestrationRequestPrincipal(c).id;
    } catch {
      return undefined;
    }
  };
  // #3483: mounted before the tool routes so their `/:id` leaves never
  // shadow these paths.
  context.app.route(
    '/integrations',
    createUntrustedContentRoutes({
      marks: () => sharedUntrustedContentLedger.durableMarks,
      authorizeOperator: authorizeIntegrationOperator,
      resolveRequestPrincipalId: resolveIntegrationRequestPrincipalId,
      onCleared: (id) => sharedUntrustedContentLedger.forgetConversation(id),
    }),
  );
  context.app.route(
    '/integrations',
    // Reconnect reloads agents (which rebuilds their MCP connections), NOT a
    // full `initialize()` — re-running init re-binds the HTTP + voice-WS ports
    // (EADDRINUSE → uncaughtException → the server shuts itself down).
    createToolRoutes(context.mcpService, context.reloadAgents, {
      appDataPreview: context.featurePreviews.bind({
        id: 'connected-app-data',
        label: 'Connected app data',
        description:
          'Let trusted apps read private JSON from selected MCP sources using your account. Refreshes contact the source.',
      }),
      authorizeOperator: authorizeIntegrationOperator,
      integrationIconAssets: new IntegrationIconAssets(
        context.configLoader.getProjectHomeDir(),
      ),
      resolveAccountPrincipalId: resolveConnectedAccountPrincipalId,
      resolveRequestPrincipalId: resolveIntegrationRequestPrincipalId,
      // MCP-UI tool calls with `approvalPolicy: 'require'` block on a real inbox
      // approval before executing (the existing managed-approval registry +
      // inbox surface); the spec-compliant tool result is returned only after.
      approvalRegistry: context.approvalRegistry,
      // An approved call attaches a Flow-evidence receipt when its session is
      // bound to a run (threadId present + flow binding); otherwise audit-only.
      // M1: the caller names the thread, so it is read (and evidence
      // attached to its run) only as the calling request's principal.
      attachMcpUiEvidence: async ({ threadId, ...call }) => {
        // Bound around this request by `bindRequestReadAuthority`; absent when
        // the principal could not be resolved, which skips the attach.
        const authority = currentRequestReadAuthority();
        if (!authority) return;
        const bound = await context.orchestrationService.readSessionFlowRun(
          threadId,
          authority,
        );
        if (!bound) return;
        await mcpUiEvidenceBridge.attach(bound, call);
      },
      // Per-server MCP-UI render permission (S2, allow + revoke). Default allow
      // preserves the open + hardened-sandbox posture; an operator can revoke
      // a specific server's render from the integration settings.
      isRenderRevoked: (serverId) =>
        isMcpUiRenderRevoked(
          context.configLoader.getProjectHomeDir(),
          serverId,
        ),
      setRenderAllowed: (serverId, allow) =>
        setMcpUiRenderAllowed(
          context.configLoader.getProjectHomeDir(),
          serverId,
          allow,
        ),
      readInitialMcpAppResult: async (input) => {
        const taskResult = await taskBasisMcpInitialRead(input);
        if (taskResult !== undefined) return taskResult;
        if (
          input.serverId !== STATION_BASIS_MCP_SERVER_ID ||
          input.toolName !== STATION_BASIS_MCP_TOOL_NAME
        )
          return undefined;
        const basisInput = parseStationBasisToolInput(input.arguments);
        if (basisInput?.scope !== 'answer')
          return buildStationBasisUnavailableToolResult();
        const authority = conversationReadAuthorityForRequest(input.request);
        const outcome = await exactAnswerBasis.read({
          sessionId: basisInput.sessionId,
          turnId: basisInput.turnId,
          authority,
          current: () =>
            isRequestPrincipalCurrent(input.request) &&
            context.orchestrationService.canUserReadSession(
              basisInput.sessionId,
              authority,
            ),
        });
        if (outcome.status !== 'found')
          return buildStationBasisUnavailableToolResult(
            outcome?.status === 'unavailable',
          );
        return buildStationBasisProjectionToolResult(outcome.projection);
      },
    }),
  );
  context.app.route(
    '/api/ui',
    createUICommandRoutes(context.eventBus, {
      isHostedDeployment: () => hostedTenantRegistry !== undefined,
      navigationAudience: agentOwnerIdForRequest,
    }),
  );
  // Proposal acceptance writes the Task document before returning from POST /api/tasks.
  // Prime the same room principal before that route can consume the request.
  // Start Task from a work item (#4003) seeds the document the same way; the
  // `/api/tasks/*` prime below runs before the Task routes that serve it.
  if (!isHostedTenantExecutionRequired() && context.orchestrationEventStore)
    context.app.use('/api/tasks', primeRoomRequestPrincipal);
  function authorizeVisualReplyPreview() {
    requireFeaturePreview(
      htmlReplyChoicesPreview,
      HTML_REPLY_CHOICES_PREVIEW_ID,
      'Visual reply actions',
    );
  }
  function visualReplyTask(sessionId: string) {
    const store = runtimeContext.orchestrationEventStore;
    const tasks = context.taskGraphService;
    const room = store.readProjectTaskRoomExecutionBinding(sessionId);
    if (room) {
      const task = tasks.readTask(room.taskId);
      return task?.projectId === room.projectId ? task : undefined;
    }
    const bound = tasks
      .readSessionRelations(sessionId)
      .links.filter(
        (link) =>
          link.sourceType === 'task' &&
          link.targetType === 'session' &&
          link.targetId === sessionId &&
          link.relationType === 'spawned_session',
      )
      .map((link) => link.sourceId);
    const conversationId =
      store.conversationForSession(sessionId)?.conversationId;
    const workChats = conversationId
      ? tasks
          .listTaskWorkChatCandidates()
          .filter(
            (chat) =>
              chat.conversationId === conversationId &&
              tasks.readTask(chat.task.taskId)?.createdAt ===
                chat.task.taskCreatedAt,
          )
          .map((chat) => chat.task.taskId)
      : [];
    const ids = [...new Set([...bound, ...workChats])];
    return ids.length === 1
      ? (tasks.readTask(ids[0]!) ?? undefined)
      : undefined;
  }
  function canActOnVisualReply(sessionId: string, request: Request): boolean {
    return (
      isRequestPrincipalCurrent(request) &&
      isOperatorInPersonNotAgent(request) &&
      context.orchestrationService.canUserReadSession(
        sessionId,
        conversationReadAuthorityForRequest(request),
      )
    );
  }
  function visualReplyActions(sessionId: string, request: Request) {
    if (!canActOnVisualReply(sessionId, request)) return undefined;
    const task = visualReplyTask(sessionId);
    const board: BoardReference = task
      ? { kind: 'task', id: task.id, projectId: task.projectId }
      : { kind: 'session', id: sessionId };
    const mayPost = (path: string) =>
      runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        context.environmentSecurityService,
        { method: 'POST', path },
      );
    return {
      board: mayPost('/api/board/pin') ? board : undefined,
      taskId:
        task &&
        !isHostedTenantExecutionRequired() &&
        mayPost(`/api/tasks/${encodeURIComponent(task.id)}/outputs`)
          ? task.id
          : undefined,
    };
  }
  function recordedMcpApp(source: McpAppPreviewReference) {
    const event =
      runtimeContext.orchestrationEventStore.recordedMcpAppCompletion(
        source.sessionId,
        source.eventId,
      );
    return event &&
      context.mcpService.getOpenMCPAppResourceUri(event.toolName) ===
        event.mcpAppResourceUri
      ? event
      : undefined;
  }
  function readMcpAppPreview(
    source: McpAppPreviewReference,
    request: Request,
  ): RecordedMcpAppPreview | undefined {
    if (
      !isRequestPrincipalCurrent(request) ||
      !context.orchestrationService.canUserReadSession(
        source.sessionId,
        conversationReadAuthorityForRequest(request),
      )
    )
      return undefined;
    const event = recordedMcpApp(source);
    if (!event) return undefined;
    const actions = htmlReplyChoicesPreview.select({
      enabled: () => visualReplyActions(source.sessionId, request),
      disabled: () => undefined,
    });
    return {
      reference: source,
      toolRef: event.toolName,
      resourceUri: event.mcpAppResourceUri,
      args: runtimeContext.orchestrationEventStore.recordedMcpAppArguments(
        event,
      ),
      result: event.output,
      ...(actions ? { actions: { board: actions.board } } : {}),
    };
  }
  function authorizeMcpAppPreviewPin(
    source: McpAppPreviewReference,
    board: BoardReference,
    request: Request,
  ) {
    authorizeVisualReplyPreview();
    if (
      !canActOnVisualReply(source.sessionId, request) ||
      !runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        context.environmentSecurityService,
        { method: 'POST', path: '/api/board/pin' },
      )
    )
      return undefined;
    if (board.kind === 'session') {
      if (board.id !== source.sessionId) return undefined;
    } else {
      const task = visualReplyTask(source.sessionId);
      if (
        task?.id !== board.id ||
        task.projectId !== board.projectId ||
        !agentOwnerMayUseProject(request, board.projectId, 'edit')
      )
        return undefined;
    }
    return recordedMcpApp(source)?.toolCallId;
  }
  function resolveKeptVisualReply(
    taskId: string,
    reference: HtmlReplyReference,
    request: Request,
  ) {
    authorizeVisualReplyPreview();
    const pages = runtimeContext.orchestrationEventStore.htmlReplyPages();
    if (
      isHostedTenantExecutionRequired() ||
      !canActOnVisualReply(reference.sessionId, request)
    )
      return undefined;
    const task = visualReplyTask(reference.sessionId);
    if (task?.id !== taskId) return undefined;
    const page = pages.read(reference);
    return page
      ? {
          page,
          current: () => {
            authorizeVisualReplyPreview();
            const actual = visualReplyTask(reference.sessionId);
            return (
              canActOnVisualReply(reference.sessionId, request) &&
              actual?.id === task.id &&
              actual.createdAt === task.createdAt &&
              actual.projectId === task.projectId &&
              pages.contains(reference)
            );
          },
        }
      : undefined;
  }
  context.app.route(
    '/api/tasks',
    createTaskOutputRoutes(taskOutputs, {
      resolveHtmlReply: resolveKeptVisualReply,
      taskGraph: context.taskGraphService,
      sessionOutputs: context.orchestrationService.sessionOutputs,
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      canReadSession: (sessionId, authority) =>
        context.orchestrationService.canUserReadSession(sessionId, authority),
      isRequestPrincipalCurrent,
      resolveProjectWorkspace: resolveWorkspacePath,
    }),
  );
  const issuePreview =
    !hostedTenantRegistry && !isHostedTenantExecutionRequired()
      ? context.featurePreviews.bind({
          id: 'github-issue-import',
          label: 'GitHub issue import',
          description:
            'Browse open issues with this Station’s GitHub login. Add one to the backlog or shape it in chat.',
        })
      : undefined;
  const githubIssueImport = issuePreview
    ? {
        enabled: () =>
          issuePreview.select({ enabled: () => true, disabled: () => false }),
        operator: (request: Request) =>
          isOperatorInPersonNotAgent(request) &&
          isRequestPrincipalCurrent(request),
        repository: (projectId: string) =>
          resolveRemoteTaskRepository(resolveWorkspacePath(projectId)),
        firstPrompt: (sessionId: string) =>
          context.orchestrationEventStore?.firstPersonPromptPrefix(sessionId),
        reader: new GitHubWorkItemObserver({ cacheTtlMs: 0 }),
      }
    : undefined;
  // The ordinary Start Task path still requires the Project's board to
  // list the ref (#4003). Explicit imports use the origin check above.
  const workItemProviderService =
    context.workItemProviderService ??
    new WorkItemProviderService(
      [
        new LocalWorkItemProvider(context.taskGraphService),
        new FlowAgentsWorkItemProvider({ logger: context.logger }),
      ],
      context.logger,
    );
  const relationshipRequestWitnesses = new WeakMap<Request, () => boolean>();
  const taskMemberAdmission = createTaskMemberAdmission({
    task: (id) => context.taskGraphService.readTask(id),
    share: (id) => context.projectSharedTasks?.admission(id),
    projects: () => context.projectService.listProjects(),
    portableId: (slug) => {
      const manifest = contributionResolution.manifests.readRecord(slug);
      return manifest ? parseProjectPortableIdentity(manifest).id : undefined;
    },
    admissions: (id) =>
      context.projectMembership?.admissionsForResolvedPrincipal(id) ?? [],
    principalId: (request) => roomRequestPrincipals.get(request)?.id,
  });
  context.app.use('/api/tasks/*', primeRoomRequestPrincipal);
  const taskRelationshipAuthority = createTaskRelationshipAuthority({
    graph: context.taskGraphService,
    projects: () =>
      context.projectService
        .listProjects()
        .map((project) => context.storageAdapter.getProject(project.slug)),
    sessions: context.orchestrationService,
    events: context.orchestrationEventStore,
    warn: (message, details) => context.logger.warn(message, details),
    readAuthority: conversationReadAuthorityForRequest,
    current: (request) => {
      if (
        isHostedTenantExecutionRequired() ||
        !isRequestPrincipalCurrent(request) ||
        isPrincipalScopedAgentRequest(request)
      )
        return false;
      let witness = relationshipRequestWitnesses.get(request);
      if (!witness) {
        const principal = getRuntimeAuthenticatedRequestPrincipal(request);
        const person = roomRequestPrincipals.get(request);
        if (!principal || principal.kind === 'internal' || !person)
          return false;
        const account =
          context.deploymentAuthentication?.service.current(request);
        const device =
          principal.authority === 'device-credential'
            ? context.environmentSecurityService.identifyDevice(
                principal.credential,
              )
            : undefined;
        const binding = device?.principalBinding;
        const boundAccount =
          binding && 'kind' in binding && binding.kind === 'account'
            ? binding
            : undefined;
        const sessionCurrent =
          account?.kind === 'authenticated'
            ? context.deploymentAuthentication!.service.captureCurrentSession(
                request,
              )
            : undefined;
        const directory = context.localAccounts?.accountDirectory;
        if (
          account &&
          account.kind !== 'absent' &&
          account.kind !== 'authenticated'
        )
          return false;
        if (
          account?.kind === 'authenticated' &&
          account.principal.id !== person.id
        )
          return false;
        if (
          boundAccount &&
          principalForDeviceBinding(boundAccount).id !== person.id
        )
          return false;
        if (
          boundAccount &&
          !sessionCurrent &&
          (!directory || directory.issuer !== boundAccount.issuer)
        )
          return false;
        const capturedBinding = binding && structuredClone(binding);
        const capturedTransport = structuredClone(principal);
        const authorization = request.headers.get('authorization');
        witness = () => {
          if (
            !isDeepStrictEqual(
              getRuntimeAuthenticatedRequestPrincipal(request),
              capturedTransport,
            ) ||
            request.headers.get('authorization') !== authorization
          )
            return false;
          if (
            roomRequestPrincipals.get(request)?.id !== person.id ||
            !isRequestPrincipalCurrent(request)
          )
            return false;
          if (sessionCurrent && !sessionCurrent()) return false;
          if (
            !sessionCurrent &&
            context.deploymentAuthentication?.service.current(request)?.kind !==
              account?.kind
          )
            return false;
          const live =
            principal.authority === 'device-credential'
              ? context.environmentSecurityService.identifyDevice(
                  principal.credential,
                )
              : undefined;
          if (!isDeepStrictEqual(live?.principalBinding, capturedBinding))
            return false;
          return (
            !boundAccount ||
            !!sessionCurrent ||
            directory?.standing(
              boundAccount.subject,
              boundAccount.approvedAt,
            ) === 'current'
          );
        };
        relationshipRequestWitnesses.set(request, witness);
      }
      return witness();
    },
    mayRead: canonicalTaskSourceMayRead,
    mayEdit: (request, id) =>
      (!heldToRoles(roomRequestPrincipals.get(request)?.id ?? '') ||
        isOperatorInPersonNotAgent(request)) &&
      runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        context.environmentSecurityService,
        {
          method: 'PATCH',
          path: `/api/tasks/${encodeURIComponent(id)}/status`,
        },
      ),
  });
  context.app.route(
    '/api/tasks',
    createTaskRelationshipRoutes(
      context.taskGraphService,
      taskRelationshipAuthority,
    ),
  );
  const taskInboxProjection = context.orchestrationEventStore
    ? createTaskInboxProjection({
        graph: context.taskGraphService,
        projects: () =>
          context.projectService
            .listProjects()
            .map((project) => context.storageAdapter.getProject(project.slug)),
        relationships: taskRelationshipAuthority,
        work: taskRoomWork,
        events: context.orchestrationEventStore,
      })
    : undefined;
  // #4511: bound below, once the Automation ledger is composed.
  let readAutomationTask:
    | ((task: TaskRecord) => TaskRecord['automation'])
    | undefined;
  context.app.route(
    '/api/tasks',
    createTaskRoutes(context.taskGraphService, {
      canChangeSession: (request, sessionId) =>
        mayChangeSessionForRequest(request, sessionId),
      mayEditProjectTasks: (request, projectId) =>
        mayUseProjectTasks(request, projectId, 'edit'),
      automationChatHold,
      // Read per request: pull request feedback is composed after these
      // routes are mounted.
      pullRequestWatch: () => pullRequestFeedback?.watch,
      pullRequestProviders: () =>
        listProviders('pullRequest').map((entry) => entry.provider),
      mergeQueueRepository: (slug) => {
        try {
          const remote = normalizeGitOrigin(
            context.projectService.getProject(slug).repositoryDisplay,
          );
          return remote.startsWith('github.com/') ? remote : undefined;
        } catch {
          return undefined;
        }
      },
      pullRequestFeedbackFor: (...a) => pullRequestFeedback?.factFor(...a),
      linkedPullRequestSnapshotsEnabled: () =>
        pullRequestFeedback?.linkedSnapshotsEnabled() ?? false,
      linkedPullRequestsForTasks: (request, taskSessions) => {
        if (!pullRequestFeedback?.linkedSnapshotsEnabled()) return undefined;
        const conversations = new Map(
          [...taskSessions].map(([id, sessions]) => [
            id,
            [
              ...new Set(
                sessions.map(
                  (session) =>
                    context.orchestrationEventStore?.conversationForSession(
                      session,
                    )?.conversationId ?? session,
                ),
              ),
            ].filter((conversationId) =>
              context.orchestrationService.canUserReadConversation(
                conversationId,
                conversationReadAuthorityForRequest(request),
              ),
            ),
          ]),
        );
        const observed = pullRequestFeedback.snapshotsForConversations([
          ...new Set([...conversations.values()].flat()),
        ]);
        return new Map(
          [...conversations].map(([id, members]) => [
            id,
            members.flatMap((member) => observed.get(member) ?? []),
          ]),
        );
      },
      logger: context.logger,
      readAutomationTask: (task) => readAutomationTask?.(task),
      workChatConversations: taskInboxProjection,
      onRoomSystemLine: async ({
        task,
        request,
        proposalId,
        text,
        occurredAt,
      }) => {
        try {
          const result = await projectTaskRoomRuntime?.message({
            taskId: task.id,
            request,
            expectedTaskCreatedAt: task.createdAt,
            proposalId,
            correlationId: 'room-system',
            text,
            occurredAt,
          });
          if (result?.kind !== 'committed' && result?.kind !== 'duplicate')
            context.logger.warn('Task system line could not be published', {
              taskId: task.id,
              proposalId,
            });
        } catch (error) {
          context.logger.warn('Task system line publication failed', {
            taskId: task.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
      onStatusChanged: async (task, request) => {
        await projectTaskRoomRuntime?.message({
          taskId: task.id,
          request,
          expectedTaskCreatedAt: task.createdAt,
          proposalId: `room-status:${task.id}:${task.updatedAt}`,
          occurredAt: task.updatedAt,
          correlationId: 'room-status',
          text: `Status → ${taskStatusLabel(task.status)}`,
        });
      },
      taskDispatcher: context.taskDispatcher,
      // #4003: an open Task-memory question is a "Needs you" signal; hosted
      // tenancy composes no Task room, so it reads no Task memory either.
      ...(context.orchestrationEventStore
        ? {
            prepareQuestionInbox: async (request) => {
              if (
                !projectTaskRoomRuntime ||
                isHostedTenantExecutionRequired() ||
                !context.featurePreviews.taskInboxActions.select({
                  enabled: () => true,
                  disabled: () => false,
                })
              )
                return;
              if (!automationActions || !mayReviewAutomation(request))
                return () => false;
              const reviewer = await automationReviewer(request);
              const operator = await automationOperator(request).catch(
                () => undefined,
              );
              const mayAnswer = automationActions.inboxQuestions({
                operator: Boolean(operator),
                ...(reviewer ? { reviewerId: reviewer.principalId } : {}),
              });
              return (task, mark) =>
                (!reviewer || reviewer.current()) &&
                mayAnswer(task, mark) &&
                runtimeRequestPrincipalMayAccessHttpRoute(
                  request,
                  context.environmentSecurityService,
                  {
                    method: 'POST',
                    path: `/automations/runs/${mark.runId}/answer`,
                  },
                );
            },
            openQuestionCounts: (tasks, includeAutomation) =>
              projectTaskRoomRuntime && !isHostedTenantExecutionRequired()
                ? context
                    .orchestrationEventStore!.taskMemoryStore()
                    .countOpenQuestions(
                      tasks.map((task) => ({
                        taskId: task.id,
                        taskCreatedAt: task.createdAt,
                      })),
                      includeAutomation,
                    )
                : new Map(),
            // #5064: the Overview's one-line latest report, from the same
            // store and under the same condition.
            currentSummaries: (tasks: readonly TaskRecord[]) =>
              projectTaskRoomRuntime && !isHostedTenantExecutionRequired()
                ? context
                    .orchestrationEventStore!.taskMemoryStore()
                    .currentSummaries(
                      tasks.map((task) => ({
                        taskId: task.id,
                        taskCreatedAt: task.createdAt,
                      })),
                    )
                : new Map(),
          }
        : {}),
      workItemObserver,
      githubIssueImport,
      resolveProviderWorkItem: async ({ projectId, workItemRef }) => {
        const workingDirectory = resolveWorkspacePath(projectId);
        if (!workingDirectory) return undefined;
        const board = await workItemProviderService.listWorkItems({
          projectId,
          workingDirectory,
        });
        return (
          board.providers
            .filter((provider) => provider.identity.kind !== 'local')
            .flatMap((provider) => provider.items)
            // GitHub refs compare case-insensitively (review F5).
            .find(
              (item) =>
                item.workItemRef !== undefined &&
                workItemRefKey(item.workItemRef) ===
                  workItemRefKey(workItemRef),
            )
        );
      },
      proposalBriefAvailable: () => projectTaskRoomRuntime !== undefined,
      chatForNewTask: taskRelationshipAuthority.chatForNewTask,
      seedProposalBrief: (input) =>
        projectTaskRoomRuntime?.seedProposalBrief(input) ??
        Promise.resolve(false),
      proposalBriefRefusal: (text) =>
        projectTaskRoomRuntime?.proposalBriefRefusal(text) ??
        Promise.resolve(null),
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      dispatchOwnerForRequest: (request) =>
        sessionOwnerForRequest(
          conversationReadAuthorityForRequest(request).userId,
          request,
        ),
      canReadSession: (sessionId, authority) =>
        context.orchestrationService.canUserReadSession(sessionId, authority),
      sessionInventory,
      readAssistantTurn: ({ sessionId, turnId, authority }) =>
        context.orchestrationService.sessionQueries.readAssistantTurn(
          { type: 'assistant-turn', threadId: sessionId, turnId },
          authority,
        ),
      readUserInput: ({ sessionId, eventId, authority }) =>
        context.orchestrationService.sessionQueries.readUserInput(
          { type: 'user-input', threadId: sessionId, eventId },
          authority,
        ),
      readToolResult: async ({ sessionId, eventId, authority }) =>
        (await context.orchestrationService.sessionQueries.readToolResult?.(
          { type: 'tool-result', threadId: sessionId, eventId },
          authority,
        )) ?? { status: 'unavailable' },
      readFlowGateEvaluation: async ({ projectId, ref, authorize }) => {
        const cwd = resolveWorkspacePath(projectId);
        if (!cwd) return { status: 'missing' };
        return flowRunService.readGateEvaluation(cwd, ref, authorize);
      },
      resolveProjectWorkspace: resolveWorkspacePath,
      readTaskToolResultReferences: (input) =>
        taskToolResultReferences.read(input),
      readTaskBasis: (request) => taskBasis.read(request),
      taskBasisAppRead,
      sessionInventoryAppRead,
      callerBindingForRequest: taskBasisCallerBinding,
      isRequestPrincipalCurrent,
      answerNarrativeBindingModule,
      // A deliberate personal-only composition seam. Hosted mode must not
      // touch the global graph, Project service, home, or local filesystem.
      answerSupportModuleForRequest: () =>
        createPersonalTaskAnswerSupportModule(context),
    }),
  );
  // #4554: resume an ended Task, behind the `task-resume` Feature Preview.
  // Personal mode only: hosted mode neither binds the preview nor mounts the
  // route, and `taskResume` is withdrawn from its handshake (one predicate).
  if (
    servesTaskResume({
      hosted:
        hostedTenantRegistry !== undefined || isHostedTenantExecutionRequired(),
    })
  ) {
    const taskResumePreview = context.featurePreviews.bind({
      // A literal, as docs:feature-previews:check reads it.
      id: 'task-resume',
      label: 'Resume ended Tasks',
      description:
        'Lets the Station operator, in person, move a done Task on a GitHub item back to ready within 14 days of its end, after reading follow-ups.',
    });
    const taskResumeEvents = context.orchestrationEventStore;
    const taskResumeLeadConversation = (sessionId: string) =>
      taskResumeEvents?.conversationForSession(sessionId)?.conversationId ??
      sessionId;
    context.app.route(
      '/api/tasks',
      createTaskResumeRoutes({
        service: context.taskGraphService,
        enabled: () =>
          taskResumePreview.select({
            enabled: () => true,
            disabled: () => false,
          }),
        inPersonPrincipal: (request) => {
          try {
            if (
              !isOperatorInPersonNotAgent(request) ||
              !isRequestPrincipalCurrent(request)
            )
              return undefined;
            return conversationReadAuthorityForRequest(request).userId;
          } catch {
            return undefined;
          }
        },
        // Every check is the canonical owner's, read now: Task read access,
        // the Project execution admission the lead wakes use, and the
        // dispatch route's own scope for this request, so the person who
        // resumes is one who can dispatch. Membership alone is not enough.
        authorizeTask: (request, principalId, task) =>
          isOperatorInPersonNotAgent(request) &&
          isRequestPrincipalCurrent(request) &&
          canonicalTaskSourceMayRead(request, task.id) &&
          canUseTaskSource(context, task, principalId, true) &&
          runtimeRequestPrincipalMayAccessHttpRoute(
            request,
            context.environmentSecurityService,
            {
              method: 'POST',
              path: `/api/tasks/${encodeURIComponent(task.id)}/dispatch`,
            },
          ),
        // Fail closed: an unknown answer counts as a running turn.
        isTaskSessionTurnActive: (sessionIds) =>
          sessionIds.some((sessionId) => {
            const current =
              context.orchestrationService.currentConversationSessionId(
                taskResumeLeadConversation(sessionId),
              );
            return (
              context.orchestrationService.hasActiveTurn(sessionId) ||
              context.orchestrationService.hasActiveTurn(current)
            );
          }),
        leadOwnerOf: (sessionId) =>
          context.orchestrationService.sessionRecordedOwnerId(
            context.orchestrationService.currentConversationSessionId(
              taskResumeLeadConversation(sessionId),
            ),
          ),
        followUps: (task) =>
          context.taskFollowUps?.forRead()?.list({
            taskId: task.id,
            taskCreatedAt: task.createdAt,
          }),
        clientOrigin: (request) => resolveClientOriginForRequest(request),
        logger: context.logger,
      }),
    );
  }
  // #6583: a done Task as an Open Factory 0.2.0 benchmark case, behind the
  // `open-factory-benchmarks` Feature Preview. Personal mode only: hosted
  // mode neither binds the preview nor mounts the routes. The routes write
  // nothing and start nothing; the starting commit is read from the Task's
  // own worktree record, never from a checkout's current HEAD.
  if (
    hostedTenantRegistry === undefined &&
    !isHostedTenantExecutionRequired()
  ) {
    const openFactoryBenchmarksPreview = context.featurePreviews.bind({
      // A literal, as docs:feature-previews:check reads it.
      id: 'open-factory-benchmarks',
      label: 'Open Factory benchmarks',
      description:
        'Save a done Task as an Open Factory benchmark case you review before download, and check benchmark files. Nothing runs.',
    });
    context.app.route(
      '/api/tasks',
      createTaskBenchmarkRoutes({
        preview: openFactoryBenchmarksPreview,
        readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
        readTaskWorktree: (task) =>
          context.taskGraphService.readTaskWorktree(task.id),
        inPersonPrincipal: (request) => {
          try {
            if (
              !isOperatorInPersonNotAgent(request) ||
              !isRequestPrincipalCurrent(request)
            )
              return undefined;
            return conversationReadAuthorityForRequest(request).userId;
          } catch {
            return undefined;
          }
        },
        // The canonical owners, read now: the Task read route's scope for
        // this request and current read access to this Task incarnation.
        authorizeTask: (request, principalId, task) =>
          isOperatorInPersonNotAgent(request) &&
          isRequestPrincipalCurrent(request) &&
          canonicalTaskSourceMayRead(request, task.id) &&
          canUseTaskSource(context, task, principalId),
        localRoots: (task, worktree) => {
          const roots = [worktree?.path, worktree?.repoPath];
          const home = safeHomeDirectory();
          if (home) roots.push(home);
          const projectRef = context.projectService
            .listProjects()
            .find(
              (entry) =>
                entry.id === task.projectId || entry.slug === task.projectId,
            );
          try {
            const directory = projectRef
              ? context.projectService.getProject(projectRef.slug)
                  .workingDirectory
              : undefined;
            if (directory) roots.push(expandTilde(directory));
          } catch {
            // A Project that cannot be read adds no root; the others remain.
          }
          return roots.filter((root): root is string => Boolean(root));
        },
        logger: context.logger,
      }),
    );
    // #6583, second slice: replaying the case on several local models,
    // behind its own preview. Each arm is a new chat in its own worktree at
    // the Task's recorded starting commit; the person who starts a run must
    // be able to dispatch this Task, as for resume.
    const openFactoryBenchmarkRunsPreview = context.featurePreviews.bind({
      // A literal, as docs:feature-previews:check reads it.
      id: 'open-factory-benchmark-runs',
      label: 'Open Factory benchmark runs',
      description:
        'Run a done Task’s pinned benchmark case on several local models you map, each in a new worktree at its starting commit, and compare the runs. Each run is a chat that may use provider credits.',
    });
    context.app.route(
      '/api/tasks',
      createTaskBenchmarkReplayRoutes(
        composeTaskBenchmarkReplayRouteDeps({
          casePreview: openFactoryBenchmarksPreview,
          runPreview: openFactoryBenchmarkRunsPreview,
          homeDir: context.configLoader.getProjectHomeDir(),
          taskGraphService: context.taskGraphService,
          projectService: context.projectService,
          orchestrationService: context.orchestrationService,
          ...(context.worktreeProvisioning
            ? { worktreeProvisioning: context.worktreeProvisioning }
            : {}),
          inPersonPrincipal: (request) => {
            try {
              if (
                !isOperatorInPersonNotAgent(request) ||
                !isRequestPrincipalCurrent(request)
              )
                return undefined;
              return conversationReadAuthorityForRequest(request).userId;
            } catch {
              return undefined;
            }
          },
          authorizeTask: (request, principalId, task) =>
            isOperatorInPersonNotAgent(request) &&
            isRequestPrincipalCurrent(request) &&
            canonicalTaskSourceMayRead(request, task.id) &&
            canUseTaskSource(context, task, principalId, true) &&
            runtimeRequestPrincipalMayAccessHttpRoute(
              request,
              context.environmentSecurityService,
              {
                method: 'POST',
                path: `/api/tasks/${encodeURIComponent(task.id)}/dispatch`,
              },
            ),
          principalMayRun: (principalId, task) =>
            canUseTaskSource(context, task, principalId, true),
          logger: context.logger,
        }),
      ),
    );
  }
  // The runtime composition seam owns the only durable Starter Work adapter.
  // The store is a narrow correlation ledger, never a second task authority.
  // Starter Work's TaskGraph adapter is personal-home authority. Hosted
  // requests have no equivalent per-tenant task owner, so do not expose a
  // global home-backed ledger across tenant boundaries.
  const checkStarterAgentReadiness = (requestedAgentId?: string) =>
    checkStarterAgentReadinessFor(context, requestedAgentId);
  const createPersonalStarterRegistry = !isHostedTenantExecutionRequired()
    ? (
        owners: StarterOwnerAdapter,
        scheduledChecks: StarterScheduledCheckOwner,
      ) =>
        new StarterRegistry(
          new StarterWorkModule(
            join(context.configLoader.getProjectHomeDir(), 'starter-work.json'),
          ),
          context.taskGraphService,
          context.taskDispatcher,
          {
            check: (input) =>
              checkStarterAgentReadiness(
                input.dispatch?.agentId ?? input.task.agentId,
              ),
            checkScheduled: () => checkStarterAgentReadiness('station'),
          },
          createStarterSessionOwner(context.orchestrationService),
          owners,
          scheduledChecks,
        )
    : undefined;
  // Personal-only composition. Hosted deployments have no durable task owner
  // binding yet, so they deliberately expose no room route at all.
  if (!isHostedTenantExecutionRequired() && context.orchestrationEventStore) {
    let revisionEvidence: ProjectTaskRoomRevisionEvidenceBridge | undefined;
    try {
      revisionEvidence = new ProjectTaskRoomRevisionEvidenceBridge({
        eventStore: context.orchestrationEventStore,
        security: context.environmentSecurityService,
      });
    } catch {
      // Room editing remains available; discovery names revision-link absence.
    }
    const roomEventStore = context.orchestrationEventStore;
    const taskQuestionWake = new TaskQuestionWake({
      outbox: roomEventStore.taskMemoryStore(),
      mayReadTask: (task, owner) =>
        canUseTaskSource(context, task, owner, true),
      placementCurrent: (task, owner, conversationId) =>
        canUseTaskSource(context, task, owner, true) &&
        taskLeadPlacementCurrent(
          task,
          conversationId,
          (sessionId) =>
            roomEventStore.conversationForSession(sessionId)?.conversationId ??
            sessionId,
        ),
      readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
      conversationOf: (sessionId) =>
        roomEventStore.conversationForSession(sessionId)?.conversationId ??
        sessionId,
      readLead: createTaskLeadReader({
        eventStore: roomEventStore,
        service: context.orchestrationService,
      }),
      get submit(): TaskQuestionWakePorts['submit'] {
        const inbox = threadInbox;
        return inbox ? (input) => inbox.submit(input) : undefined;
      },
      logger: context.logger,
    });
    durableTaskQuestionWake = taskQuestionWake;
    const taskReviewLead = new TaskReviewLeadReader({
      eventStore: roomEventStore,
      startedEngine: (sessionId) =>
        context.orchestrationService.firstStartedEngineOfThread(sessionId),
      startedMetadata: (sessionId) =>
        context.orchestrationService.firstStartedMetadataOfThread(sessionId),
      callerRecord: resolveStationControlCallerRecord,
      target: (threadId) =>
        stationControlDispatchScope.target({
          kind: 'thread',
          threadId,
          remote: false,
        }),
      isOperatorPrincipal: (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
    });
    const readTaskReviewLead = createTaskLeadReader({
      eventStore: roomEventStore,
      service: context.orchestrationService,
    });
    const taskReviewSend = new TaskReviewSend({
      store: roomEventStore.taskReviewStore(),
      leadCanReply: (conversationId) =>
        taskReviewLead.canReply(
          context.orchestrationService.currentConversationSessionId(
            conversationId,
          ),
        ),
      readTurn: (sessionId, turnId) => taskReviewLead.turn(sessionId, turnId),
      startedTurn: (conversationId, deliveryKey) =>
        taskReviewLead.startedTurn(conversationId, deliveryKey),
      readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
      conversationOf: (sessionId) =>
        roomEventStore.conversationForSession(sessionId)?.conversationId ??
        sessionId,
      readLead: readTaskReviewLead,
      get inbox() {
        return threadInbox;
      },
      logger: context.logger,
    });
    const resolveRoomPerson = (
      request: Request,
      taskId?: string,
      capability?: TaskRoomAdmissionCapability | 'other',
    ) => {
      const authenticated = getRuntimeAuthenticatedRequestPrincipal(request);
      if (!authenticated) return { kind: 'revoked' as const };
      // Asked again for every frame of a live room: a connection that has
      // become someone else, or lost its standing, is revoked. "Cannot tell"
      // is waited out before this (`resolve` below).
      if (requestAskerChanged(request)) return { kind: 'revoked' as const };
      const principal = roomRequestPrincipals.get(request);
      if (!principal) return { kind: 'revoked' as const };
      const device = context.environmentSecurityService.identifyDevice(
        authenticated.credential,
      );
      const accountBinding =
        device?.principalBinding &&
        'kind' in device.principalBinding &&
        device.principalBinding.kind === 'account'
          ? device.principalBinding
          : undefined;
      // Who it is decides, not how they came in: an account, a login of the
      // network, a token or a device nobody has confirmed. Everybody but the
      // owner needs their Project role. The runtime takes a grant without
      // `member` for the owner's.
      if (accountBinding || heldToRoles(principal.id)) {
        const account =
          context.deploymentAuthentication?.service.current(request);
        // Where a device or token is tied to an account, an answer that there
        // is no sign-in must come from the sign-in service.
        const noAccount = account ? account.kind === 'absent' : !accountBinding;
        const accountCurrent =
          device?.credentialKind === 'personal-token'
            ? noAccount
            : account?.kind === 'authenticated'
              ? account.principal.id === principal.id &&
                // Asked for every frame of a live room: only a session known
                // to have ended closes it. "Cannot tell" was waited out
                // before (`resolve`) and is never read as ended here.
                accountSessionState(request) !== 'ended'
              : noAccount &&
                // Without an account, the device itself says who it is.
                (!accountBinding ||
                  currentRelationshipAccountDevice(request, accountBinding));
        if (
          !device ||
          !taskId ||
          !capability ||
          capability === 'other' ||
          !isRequestPrincipalCurrent(request) ||
          !accountCurrent
        )
          return { kind: 'revoked' as const };
        const writeLeaf =
          capability === 'message-write'
            ? 'messages'
            : capability === 'edit-plan'
              ? 'edit-plan'
              : undefined;
        if (
          writeLeaf &&
          !runtimeRequestPrincipalMayAccessHttpRoute(
            request,
            context.environmentSecurityService,
            {
              method: 'POST',
              path: `/api/tasks/${encodeURIComponent(taskId)}/room/${writeLeaf}`,
            },
          )
        )
          return { kind: 'revoked' as const };
        const admission = taskMemberAdmission.admit(
          request,
          taskId,
          taskRoomMemberAction(capability),
        );
        if (!admission) return { kind: 'revoked' as const };
        return {
          kind: 'granted' as const,
          member: true as const,
          operatorId: principal.id,
          displayName: principal.display,
          deviceId: device.id,
          policyRevision: `member:${admission.member.revision}`,
        };
      }
      // Without a role only the owner is let in, and reads everything. On a
      // hosted Station that is the tenant, in their own space.
      if (
        hostedTenantRegistry === undefined &&
        !isOperatorOwnerId(principal.id)
      )
        return { kind: 'revoked' as const };
      if (device)
        return {
          kind: 'granted' as const,
          operatorId: principal.id,
          displayName: principal.display,
          deviceId: device.id,
          policyRevision: device.scope,
        };
      return context.environmentSecurityService.verifyOperatorCredential(
        authenticated.credential,
      )
        ? {
            kind: 'granted' as const,
            operatorId: principal.id,
            displayName: principal.display,
            deviceId: `operator:${principal.id}`,
            policyRevision: 'operator',
          }
        : { kind: 'revoked' as const };
    };
    const roomRuntime = new ProjectTaskRoomRuntime({
      readSharedTaskRoomTurn: (sessionId, turnId) =>
        roomEventStore.readSharedTaskRoomTurn(sessionId, turnId),
      conversationOfSession: (id) =>
        roomEventStore.conversationForSession(id)?.conversationId ?? id,
      currentConversationSessionId: (id) =>
        context.orchestrationService.currentConversationSessionId(id),
      ...(context.projectMembership
        ? {
            subscribeMembershipChanges: (listener) =>
              context.projectMembership!.subscribe(listener),
          }
        : {}),
      attachments: new TaskRoomAttachments(
        join(context.configLoader.getProjectHomeDir(), 'task-room-attachments'),
      ),
      outputFeedbackTargets: {
        validate: (scope, target) =>
          taskOutputs.validateFeedbackTarget(scope, target),
      },
      taskGraph: context.taskGraphService,
      projectForId: (id) => {
        const project = context.projectService
          .listProjects()
          .find((candidate) => candidate.id === id || candidate.slug === id);
        // TaskGraph's established UI ingress records the Project slug while
        // newer callers may retain its opaque id. Room scope follows the
        // Task's exact stored identity; the lookup only proves that identity
        // still resolves to this Project.
        return project ? { id, slug: project.slug } : undefined;
      },
      history: (authority) =>
        context.orchestrationEventStore!.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
          ...(authority.outputFeedbackTargets
            ? { outputFeedbackTargets: authority.outputFeedbackTargets }
            : {}),
          ...(authority.links ? { links: authority.links } : {}),
        }),
      working:
        context.orchestrationEventStore.createProjectTaskRoomWorkingState(
          process.env.STATION_PERFORMANCE_REFERENCE === '1'
            ? {
                maxRetainedOperations:
                  process.env
                    .STATION_PERFORMANCE_RECONNECT_DIAGNOSTIC_SEED_COUNT ===
                  '10'
                    ? 10
                    : 10_000,
                maxWorkingSnapshotBytes: 16 * 1024 * 1024,
                responseTimeoutMs: 120_000,
              }
            : undefined,
        ),
      ...(revisionEvidence ? { revisionEvidence } : {}),
      requestAuthority: {
        // station#4075 stage 3 slice 1: `operatorId` is now the stage-2
        // resolved `PrincipalRef.id` — cached on this exact `request` by the
        // `/api/tasks/*` middleware below, via the SAME production resolver
        // (`resolveOrchestrationRequestPrincipal`) the 12 orchestration
        // routes already use — never `getCachedUser().alias`. That alias was
        // the same OS-account-fallback class stages 1-2 removed from
        // dispatch: every distinct human/device reaching a Task room was
        // attributed to the SAME server-process OS account. Fail-closed: no
        // cached principal (resolution never ran, or threw
        // `PrincipalUnresolvedError`) revokes the grant rather than falling
        // back to any default identity.
        resolve: async (request, taskId, capability) =>
          (await whenRequestAskerDecided(request))
            ? resolveRoomPerson(request, taskId, capability)
            : { kind: 'revoked' as const },
        matchesMemberPublication: (request, taskId, expected) => {
          const admitted = taskMemberAdmission.admit(
            request,
            taskId,
            'discuss',
          );
          return (
            admitted?.member.principal.id === expected.principalId &&
            admitted.shareId === expected.shareId
          );
        },
        isCurrent: (request, expected, taskId, capability) => {
          if (!isRequestPrincipalCurrent(request)) return false;
          const now = resolveRoomPerson(request, taskId, capability);
          return (
            now.kind === 'granted' &&
            'member' in now === (expected.member === true) &&
            now.operatorId === expected.operatorId &&
            now.deviceId === expected.deviceId &&
            now.policyRevision === expected.policyRevision
          );
        },
      },
      readAgentRequests: async (taskId) => {
        const task = context.taskGraphService.readTaskView(taskId);
        const project =
          task &&
          context.projectService
            .listProjects()
            .find(
              (candidate) =>
                candidate.id === task.projectId ||
                candidate.slug === task.projectId,
            );
        if (!task || !project) return [];
        const incarnation = {
          taskCreatedAt: task.createdAt,
          roomProjectId: task.projectId,
          projectId: project.id,
          projectSlug: project.slug,
        };
        const requests = await taskRoomWork.readPublicationRequests({
          taskId,
          projectId: project.id,
          taskCreatedAt: task.createdAt,
          roomProjectId: task.projectId,
          readBinding: (sessionId) =>
            context.orchestrationEventStore!.readProjectTaskRoomExecutionBinding(
              sessionId,
            ),
        });
        const currentTask = context.taskGraphService.readTaskView(taskId);
        const currentProject =
          currentTask &&
          context.projectService
            .listProjects()
            .find(
              (candidate) =>
                candidate.id === currentTask.projectId ||
                candidate.slug === currentTask.projectId,
            );
        if (
          !currentTask ||
          !currentProject ||
          currentTask.createdAt !== incarnation.taskCreatedAt ||
          currentTask.projectId !== incarnation.roomProjectId ||
          currentProject.id !== incarnation.projectId ||
          currentProject.slug !== incarnation.projectSlug
        )
          return [];
        return requests.map((record) => ({
          sessionId: record.sessionId,
          agentId: record.agentId,
          ownerOperatorId: record.ownerId,
          taskCreatedAt: record.taskCreatedAt,
          createdAt: record.createdAt,
        }));
      },
      readExecutionBinding: (sessionId) =>
        context.orchestrationEventStore!.readProjectTaskRoomExecutionBinding(
          sessionId,
        ),
      memory: context.orchestrationEventStore!.taskMemoryStore(),
      // #4003 lead wake: after a question version commits, one message into
      // the lead's conversation through its durable inbox. `threadInbox` is
      // composed later in this function and read when a record is written.
      afterTaskRecord: (input) => taskQuestionWake.wake(input),
      readDisplayName: async (id, taskId) => {
        const share = context.projectSharedTasks?.admission(taskId);
        if (share && context.projectMembership) {
          try {
            const name = context.projectMembership.memberDisplayName(
              share.scope,
              id,
            );
            if (name) return name;
          } catch {
            // Attribution is optional; room authority is checked separately.
          }
        }
        return (
          context.environmentSecurityService.devicePairing
            .listKnownPrincipals()
            .find((principal) => principal.id === id)?.display ??
          (id === LOCAL_OPERATOR_PRINCIPAL_ID
            ? getCachedUser().alias
            : undefined)
        );
      },
      readVisibleName: async (id, taskId) => {
        const share = context.projectSharedTasks?.admission(taskId);
        if (!share || !context.projectMembership) return undefined;
        try {
          const name = context.projectMembership.activeMemberName(
            share.scope,
            id,
          );
          if (name) return name;
        } catch {
          return undefined;
        }
        // The owner is in every Project of their Station; what they are called
        // on the computer is nobody else's.
        return isOperatorOwnerId(id) ? 'Owner' : undefined;
      },
      readAgentLabel: async (agentId) => {
        try {
          return (await context.agentService.getAgent(agentId)).name;
        } catch {
          return undefined;
        }
      },
      readAgentAnswers: (input) => roomConversation.answers(input),
      onAnswerUnavailable: (error, taskId) =>
        context.logger.warn('Task room answer recovery deferred', {
          taskId,
          sessionId: error.sessionId,
          turnId: error.turnId,
          error: error.message,
        }),
      readAgentLifecycle: async ({ sessionId }) => {
        const detail = await context.orchestrationService.readSession(
          sessionId,
          INTERNAL_SESSION_READ_SCOPE,
        );
        if (!detail) return undefined;
        const lifecycle = projectSessionLifecycle({
          session: detail.session,
          events: detail.events,
        });
        const outcome = sessionLifecycleOutcome(lifecycle.lifecycleState);
        return {
          provider: detail.session.provider,
          createdAt: detail.session.createdAt,
          updatedAt: detail.session.updatedAt,
          ...(outcome ? { outcome } : {}),
        };
      },
    });
    projectTaskRoomRuntime = roomRuntime;
    taskCaptureService = new TaskBrowserCapture({
      localProjectIdFor: (identity) =>
        localProjectIdFor(context.projectService, identity),
      store: roomEventStore.taskReviewStore(),
      taskGraph: context.taskGraphService,
      blobs: taskCaptureBlobs,
    });
    context.app.route(
      '/api/orchestration',
      createTaskReviewStationControlRoutes({
        isInternalRequest: isStationInternalRequest,
        scope: stationControlDispatchScope,
        runtime: roomRuntime,
        store: roomEventStore.taskReviewStore(),
        readThreads: (access, request, state) =>
          taskReviewModule.readAgentThreads(access, request, state),
        logger: context.logger,
        verifyEvidence: async (access, evidence) => {
          const workspaceOf = () => {
            const task = context.taskGraphService.readTaskView(
              access.write.taskId,
            );
            const binding = task?.workspaceBinding;
            return binding?.availability === 'available' &&
              binding.workingDirectory
              ? resolve(expandTilde(binding.workingDirectory))
              : undefined;
          };
          const workspace = workspaceOf();
          const gateLinks =
            context.taskGraphService.readTaskGateEvaluationReferenceLinks(
              access.write.taskId,
            );
          const taskGateReferences = (gateLinks ?? []).flatMap((link) => {
            const ref = parseTaskGateEvaluationReference(String(link.targetId));
            return ref ? [ref] : [];
          });
          const authorize = () =>
            access.write.beforeCommit() &&
            workspaceOf() === workspace &&
            isDeepStrictEqual(
              gateLinks,
              context.taskGraphService.readTaskGateEvaluationReferenceLinks(
                access.write.taskId,
              ),
            );
          return verifyTaskReviewEvidence({
            workspace,
            evidence,
            taskGateReferences,
            authorize,
            readGate: (ref) =>
              workspace
                ? flowRunService.readGateEvaluation(workspace, ref, authorize)
                : Promise.resolve({ status: 'unavailable' }),
          });
        },
      }),
    );
    context.eventBus.subscribe((frame) => {
      if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = frame.data?.event as
        | import('@kontourai/station-contracts/runtime-events').CanonicalRuntimeEvent
        | undefined;
      if (event)
        void roomConversation.observe(event).catch((error) =>
          context.logger.warn('Task room answer publication failed', {
            sessionId: event.threadId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    });
    // A provider start is never retried from this rail. Only the idempotent
    // room-publication receipt is replayed after a prior process died between
    // Task association and history append.
    const roomTaskIds = context.taskGraphService
      .listTasks()
      .map((task) => task.id);
    projectTaskRoomLifecycleReady = recoverCompletedTaskDispatches({
      eventStore: context.orchestrationEventStore,
      taskGraph: context.taskGraphService,
      room: roomRuntime,
    })
      .then(() =>
        Promise.all([
          roomRuntime.reconcileAgentLifecycles(roomTaskIds),
          roomRuntime.reconcileRevisionPublications(roomTaskIds),
        ]),
      )
      .then(() => undefined);
    // Resolve each Request-only room consumer through the same principal owner.
    context.app.use('/api/live-activity', primeRoomRequestPrincipal);
    context.app.use('/api/home-authority/rooms/*', primeRoomRequestPrincipal);
    const taskReviewModule = new TaskReviewModule({
      logger: context.logger,
      store: roomEventStore.taskReviewStore(),
      readAuthors: (authors, request) => {
        const known =
          context.environmentSecurityService.devicePairing.listKnownPrincipals();
        const local = getCachedUser();
        const viewer = resolveRoomPerson(request);
        const person = (id: string) => {
          const display =
            known.find((entry) => entry.id === id)?.display ??
            (viewer.kind === 'granted' && viewer.operatorId === id
              ? viewer.displayName
              : undefined);
          if (id === LOCAL_OPERATOR_PRINCIPAL_ID)
            return (
              local.name ||
              (display && display !== local.alias
                ? display
                : local.alias.charAt(0).toLocaleUpperCase() +
                  local.alias.slice(1))
            );
          return display ?? 'Teammate';
        };
        const authority = conversationReadAuthorityForRequest(request);
        return authors.map((author) => {
          if (author.kind === 'person')
            return { author, name: person(author.principalId) };
          if (
            !context.orchestrationService.canUserReadSession(
              author.sessionId,
              authority,
            )
          )
            return { author, name: 'Agent' };
          const owner = context.orchestrationService.sessionRecordedOwnerId(
            author.sessionId,
          );
          return {
            author,
            name: taskReviewLead.agentName(author.sessionId),
            ...(owner ? { startedBy: { name: person(owner) } } : {}),
          };
        });
      },
      deliveryStatusFor: (threadId, deliveryKey) =>
        taskReviewSend.deliveryStatusFor(threadId, deliveryKey),
      readLead: async (taskId, request) => {
        const task = context.taskGraphService.readTaskView(taskId);
        if (
          !task?.sessionId ||
          task.status === 'done' ||
          task.status === 'canceled'
        )
          return undefined;
        const lead = await readTaskReviewLead(task.sessionId);
        if (
          !lead?.lifecycleState ||
          isSessionLifecycleStateStopped(lead.lifecycleState)
        )
          return undefined;
        const sessionId =
          context.orchestrationService.currentConversationSessionId(
            lead.conversationId,
          );
        return context.orchestrationService.canUserReadSession(
          sessionId,
          conversationReadAuthorityForRequest(request),
        )
          ? {
              agentName: taskReviewLead.agentName(sessionId),
              canReply: taskReviewLead.canReply(sessionId),
            }
          : undefined;
      },
      readLeadTurn: (threadId, deliveryKey, request) => {
        const turn = taskReviewSend.leadTurn(threadId, deliveryKey);
        return turn &&
          context.orchestrationService.canUserReadSession(
            turn.sessionId,
            conversationReadAuthorityForRequest(request),
          )
          ? turn
          : undefined;
      },
      memory: roomEventStore.taskMemoryStore(),
      outputs: taskOutputs,
      freezePlan: (input) => roomRuntime.freezeDocumentRevision(input),
      readPlan: (taskId, request) => {
        const authority = stationControlRequestAuthority(request);
        return authority?.kind === 'caller'
          ? roomRuntime.readPlanForSessionReview(
              taskId,
              authority.caller.sessionId,
            )
          : roomRuntime.readPlanForReview(taskId, request);
      },
      readPlanOrdinals: (taskId, request, revision, revisions) => {
        const authority = stationControlRequestAuthority(request);
        return authority?.kind === 'caller'
          ? roomRuntime.readPlanOrdinalsForSessionReview(
              taskId,
              authority.caller.sessionId,
              revision,
              revisions,
            )
          : roomRuntime.readPlanOrdinalsForReview(
              taskId,
              request,
              revision,
              revisions,
            );
      },
      readAnswers: async (taskId, request, itemId) => {
        const scope =
          context.taskGraphService.readTaskTurnReferenceScope(taskId);
        if (!scope) return [];
        const links =
          context.taskGraphService.readTaskTurnReferenceLinks(taskId) ?? [];
        const refs = links.flatMap((link) => {
          const ref = parseTaskTurnReference(String(link.targetId));
          return ref &&
            (itemId === undefined ||
              JSON.stringify([ref.sessionId, ref.turnId]) === itemId)
            ? [ref]
            : [];
        });
        const answers: {
          sessionId: string;
          turnId: string;
          text: string;
        }[] = [];
        // Bound concurrent owner reads; never replay unrelated answers for a mutation/item.
        for (let offset = 0; offset < refs.length; offset += 4) {
          const batch = await Promise.all(
            refs.slice(offset, offset + 4).map(async (ref) => {
              const answer =
                await context.orchestrationService.sessionQueries.readAssistantTurn(
                  {
                    type: 'assistant-turn',
                    threadId: ref.sessionId,
                    turnId: ref.turnId,
                  },
                  conversationReadAuthorityForRequest(request),
                );
              if (
                answer.status !== 'found' ||
                answer.projectSlug !== scope.projectId
              )
                return undefined;
              return {
                sessionId: ref.sessionId,
                turnId: ref.turnId,
                text: answer.message.parts
                  .flatMap((part) => (part.type === 'text' ? [part.text] : []))
                  .join('\n'),
              };
            }),
          );
          for (const answer of batch) if (answer) answers.push(answer);
        }
        return answers;
      },
    });
    sharedReviewModule = taskReviewModule;
    context.app.route(
      '/api/tasks',
      createTaskWriteBackRoutes({
        delivery: {
          enabled: githubUpdatesEnabled,
          authority(c, project, person) {
            const workspace = resolveWorkspacePath(project);
            if (!person || !workspace) return;
            const signal = c.req.raw.signal;
            const current = () =>
              !signal.aborted &&
              githubUpdatesEnabled() &&
              isRequestPrincipalCurrent(c.req.raw) &&
              isOperatorInPersonNotAgent(c.req.raw) &&
              resolveWorkspacePath(project) === workspace;
            return { person, project, current, signal };
          },
          summary: (task) =>
            roomEventStore
              .taskMemoryStore()
              .readSummary({ taskId: task.id, taskCreatedAt: task.createdAt })
              ?.text,
          providers: () =>
            listProviders('pullRequest').map((entry) => entry.provider),
          canRead: (request, id) =>
            context.orchestrationService.canUserReadSession(
              id,
              conversationReadAuthorityForRequest(request),
            ),
          graph: context.taskGraphService,
          repository: (project) =>
            resolveRemoteTaskRepository(resolveWorkspacePath(project)),
          gatesPassed: async (task, authorize) => {
            const workspace = resolveWorkspacePath(task.projectId);
            const links =
              context.taskGraphService.readTaskGateEvaluationReferenceLinks(
                task.id,
              );
            if (!workspace || !links?.length || links.length > 32) return false;
            for (const link of links) {
              const ref = parseTaskGateEvaluationReference(
                String(link.targetId),
              );
              if (!ref || !authorize()) return false;
              const result = await flowRunService.readGateEvaluation(
                workspace,
                ref,
                authorize,
              );
              if (
                result.status !== 'found' ||
                result.evaluation.currentStanding !== 'current' ||
                result.evaluation.originalVerdict !== 'pass'
              )
                return false;
            }
            return (
              authorize() &&
              isDeepStrictEqual(
                links,
                context.taskGraphService.readTaskGateEvaluationReferenceLinks(
                  task.id,
                ),
              )
            );
          },
        },
        runtime: roomRuntime,
        store: roomEventStore.taskWriteBackStore(),
        logger: context.logger,
      }),
    );
    context.app.route(
      '/api/tasks',
      createTaskReviewRoutes({
        send: taskReviewSend,
        runtime: roomRuntime,
        logger: context.logger,
        module: taskReviewModule,
      }),
    );
    // #4003 layer 4: a person reviews a done Task's lessons and promotes them
    // into the Project's knowledge store. Room request authority; no
    // station-control tool names these routes.
    context.app.route(
      '/api/tasks',
      createTaskLearningRoutes({
        store: context.knowledgeStoreProvider,
        logger: context.logger,
        access: async (taskId, request) => {
          const access = await roomRuntime.personTaskLearningAccess({
            taskId,
            request,
          });
          if (access.kind !== 'granted') return access;
          const project = context.projectService
            .listProjects()
            .find(
              (p) =>
                p.id === access.task.projectId ||
                p.slug === access.task.projectId,
            );
          return project
            ? { ...access, projectSlug: project.slug }
            : { kind: 'not-found' as const };
        },
      }),
    );
    context.app.route(
      '/api/tasks',
      sharedTaskHttp(() => sharedAgentHost, {
        module: taskReviewModule,
        enabled: () => reviewEnabled(),
        generation: () => context.featurePreviews.generation('task-review'),
      }),
    );
    const taskAnswerHandoff = context.featurePreviews.bind({
      id: 'task-answer-handoff',
      label: 'Task answer handoff',
      description:
        'Choose which answers future agents receive in a Task brief.',
    });
    keepAnswersInBrief = () =>
      taskAnswerHandoff.select({ enabled: () => true, disabled: () => false });
    context.app.route(
      '/api/tasks',
      createProjectTaskRoomRoutes(roomRuntime, {
        keepAnswersInBrief,
        listAgentRequests: async (taskId, request) => {
          const principal = roomRequestPrincipals.get(request);
          const initial =
            principal &&
            (await authorizeTaskRoomWork(taskId, request, principal));
          const authorize = async () => {
            const current =
              principal &&
              (await authorizeTaskRoomWork(taskId, request, principal));
            return initial &&
              current &&
              current.projectId === initial.projectId &&
              current.projectSlug === initial.projectSlug &&
              current.roomProjectId === initial.roomProjectId &&
              current.taskCreatedAt === initial.taskCreatedAt &&
              current.requesterId === initial.requesterId
              ? current
              : undefined;
          };
          const result = await taskRoomWork.list(taskId, authorize);
          if (result.kind !== 'available') return result;
          const contextSnapshot = principal
            ? await resolveTaskRoomContext(taskId, request, principal)
            : undefined;
          if (!(await authorize())) return { kind: 'refused' as const };
          setTimeout(
            () =>
              void roomConversation.reconcile(taskId).catch((error) =>
                context.logger.warn('Task room reconciliation failed', {
                  error: error instanceof Error ? error.message : String(error),
                }),
              ),
            0,
          );
          return {
            ...result,
            contextVersion: TASK_ROOM_CONTEXT_VERSION,
            context: contextSnapshot ?? null,
          };
        },
      }),
    );
  }
  context.app.route(
    '/api/home-authority/rooms',
    createHomeTransferRoomRoutes({
      preview: context.featurePreviews.stationFleet,
      security: context.environmentSecurityService,
      roomRuntime: projectTaskRoomRuntime,
    }),
  );
  context.app.route(
    '/api/live-activity',
    createLiveActivityRoutes({
      roomRuntime: projectTaskRoomRuntime,
      connectedClientPresence,
      activePairedDeviceIds: () =>
        context.environmentSecurityService.devicePairing
          .listDevices()
          .filter((device) => device.revokedAt === null)
          .map((device) => device.id),
      hosted: isHostedTenantExecutionRequired,
    }),
  );
  // station#2802 slices 1/2 + fix round: workspace checkpoints — durable git
  // snapshots captured at turn boundaries (baseline on turn.started, settle
  // on turn.completed/turn.aborted) into hidden pseudo-refs, indexed in the
  // Station home. Capture is behind the default-OFF `workspaceCheckpoints`
  // app setting (fix-round H3): checkpoint objects are pinned against
  // `git gc` by their reflogs, so capture spends disk in every bound
  // project and must be an owner decision (`station checkpoints status` /
  // `prune` inspect and reclaim it). When off, NOTHING subscribes — no git
  // calls, no index writes. The listener is fire-and-forget by contract: a
  // checkpoint failure is recorded, never surfaced to the turn (see
  // turn-checkpoint-capture.ts). The read-only list route stays available
  // at any flag state; it serves the index truthfully (empty when capture
  // never ran).
  const parallelWorktreePreview = context.featurePreviews.bind({
    id: 'parallel-worktree',
    label: 'Parallel worktree changes',
    description:
      'Check active worktrees for overlapping files and review or undo a turn’s workspace changes.',
  });
  const requireParallelWorktreePreview = () =>
    requireFeaturePreview(
      parallelWorktreePreview,
      'parallel-worktree',
      'Parallel worktree changes',
    );
  const checkpointHome = context.configLoader.getProjectHomeDir();
  const checkpointIndexStore = new CheckpointIndexStore(checkpointHome);
  const chatWorkspacePreview = context.featurePreviews.chatWorkspace;
  const turnPatchComments = new TurnPatchComments(checkpointHome);
  const requireTurnPatchComments = () => {
    requireFeaturePreview(
      chatWorkspacePreview,
      'chat-workspace',
      'Chat workspace',
    );
    requireParallelWorktreePreview();
  };
  const checkpointRefStore = new CheckpointRefStore();
  const checkpointRetentionService = new CheckpointRetentionService(
    checkpointIndexStore,
    checkpointRefStore,
    checkpointHome,
  );
  const checkpointRestoreService = new CheckpointRestoreService(
    checkpointIndexStore,
    checkpointRefStore,
    checkpointHome,
  );
  wireTurnCheckpointCaptureWhenEnabled(context.appConfig, {
    eventBus: context.eventBus,
    coordinator: new TurnCheckpointCaptureCoordinator({
      refStore: checkpointRefStore,
      indexStore: checkpointIndexStore,
      resolveWorkingDirectory: createThreadWorkingDirectoryResolver(
        context.orchestrationService,
        () => context.storageAdapter.listProjects(),
      ),
      logger: context.logger,
      retention: checkpointRetentionService,
      runMutationExclusive: async (operation) => {
        const release = await acquireFileMutationLockAsync(
          join(checkpointHome, CHECKPOINT_MUTATION_LOCK),
          { timeoutMs: 15 * 60_000 },
        );
        try {
          return await operation();
        } finally {
          await release();
        }
      },
      onOutcome: ({ phase, outcome }) =>
        checkpointCaptureOps.add(1, { phase, outcome }),
    }),
    logger: context.logger,
  });
  // Current-host composer staging is intentionally process-local: unfinished
  // uploads expire on restart rather than becoming a durable hidden queue.
  const attachmentStaging = new AttachmentStagingService();
  const paneHostActions = createRuntimeWorkspacePaneHostActions({
    projectHomeDir: context.configLoader.getProjectHomeDir(),
    journal:
      context.orchestrationEventStore?.createPackageMcpAdmissionJournal(),
    projects: context.storageAdapter,
    orchestration: context.orchestrationService,
    getConnection: (id) => context.connectionService.getConnection(id),
    nativeAgentAvailable: (id, spec) => {
      const runtime = context.buildRuntimeContext();
      return (
        runtime.getAgentConfigurationRevision() !== null &&
        runtime.activeAgents.has(id) &&
        nativeRuntimeSpecMatches(spec, runtime.agentSpecs.get(id))
      );
    },
  });
  context.app.route(
    '/api/orchestration/pane-host',
    createWorkspacePaneHostActionRoutes({
      service: paneHostActions,
      actorFor: createWorkspacePaneHostActorFor({
        resolvePrincipal: resolveOrchestrationRequestPrincipal,
        readAuthorityFor: (principalId) =>
          readAuthorityForExecution(principalId),
        resolveClientOrigin: resolveClientOriginForRequest,
        isRequestPrincipalCurrent,
        resolveAgentDispatchActor,
        fullAccessGrantFor: (c) =>
          fullAccessGrantForRequest(c as unknown as Context),
      }),
    }),
  );
  context.app.route(
    '/api/orchestration/attachment-staging',
    createAttachmentStagingRoutes({
      service: attachmentStaging,
      currentOwner: (c) => {
        const principal = resolveOrchestrationRequestPrincipal(c);
        return {
          principalId: principal.id,
          ...(tenantExecutionContextForRequest(c.req.raw)
            ? {
                tenantId: tenantExecutionContextForRequest(c.req.raw)!.tenantId,
              }
            : {}),
        };
      },
    }),
  );
  // Admission and contribution queries share the same receiver service.
  // The Project stores are composed later, before either is used.
  let receiverContributionService: ProjectContributionService | undefined;
  const receiverContributionServiceFor = () =>
    (receiverContributionService ??= new ProjectContributionService({
      source: context.storageAdapter,
      manifests: contributionResolution.manifests as ProjectManifestStore,
      bindings: contributionResolution.bindings as ProjectBindingsStore,
      resolver: contributionResolution.resolver as ProjectResourceResolver,
      config: context.configLoader,
    }));

  /**
   * Continue a conversation as an actor a durable record kept (#3158's
   * delegating dispatch, #3568's queued sender), never as the operator and
   * never with a full-access grant: a grant is one request's authority and is
   * not stored. A throw is a clean refusal; an uncertain outcome is
   * `indeterminate`.
   */
  async function continueAsRecordedActor(
    input: RecordedActorContinuation,
    threadId: string,
  ): Promise<SessionStartResult> {
    try {
      const handle = await continueExecutionTargetMessage(
        {
          ...input,
          fullAccessGrant: null,
          readAuthority: readAuthorityForExecution(input.userId),
        },
        context.orchestrationService,
        remoteStations,
        {
          submissionDigest: input.inputDigest,
          ...(input.inboxPlacement ? { inboxPlacement: true } : {}),
          expectedInboxSessionId: input.expectedInboxSessionId,
          ...(input.sameSessionOnly ? { sameSessionOnly: true } : {}),
          ...(input.dispatchOrigin
            ? { dispatchOrigin: input.dispatchOrigin }
            : {}),
        },
      );
      if (!isForegroundDispatchHandle(handle))
        return { outcome: 'indeterminate' };
      const started = handle as { sessionId?: unknown };
      return {
        outcome: 'started',
        conversationId: handle.conversationId,
        sessionId:
          typeof started.sessionId === 'string' ? started.sessionId : threadId,
        turnId: handle.providerTurnId,
      };
    } catch (error) {
      if (isForegroundIndeterminateShape(error))
        return { outcome: 'indeterminate' };
      throw error;
    }
  }

  const standingAgentsPreview = context.featurePreviews.bind({
    id: 'standing-agents',
    label: 'Orbit',
    description:
      'Give an agent its own chat, notes and routines. Starting a chat or running a routine can use model credits.',
  });
  const inboundWebhooks = new InboundWebhookAuthorizationService(
    context.configLoader.getProjectHomeDir(),
    undefined,
    context.logger,
  );
  const standingAgents = new StandingAgentsService({
    homeDir: context.configLoader.getProjectHomeDir(),
    scheduler: () => threadInbox && projectScheduler,
    receipt: (chat, key) =>
      context.orchestrationEventStore
        ? readOrbitReceipt(
            context.orchestrationEventStore,
            threadInbox?.entry(chat, key),
            chat,
          )
        : null,
    chatHasFullAccess: (conversationId) =>
      context.orchestrationService.sessionMayUseFullAccess(
        context.orchestrationService.currentConversationSessionId(
          conversationId,
        ),
      ),
    enabled: () =>
      standingAgentsPreview.select({
        enabled: () => true,
        disabled: () => false,
      }),
    peers: () =>
      peerCredentialStore.list().map((peer) => ({
        id: peer.environmentId,
        name: peer.label ?? peer.environmentId,
      })),
    peerStatus: (agent) =>
      inspectStandingAgentPeer(
        agent,
        context.environmentSecurityService.devicePairing.environmentId(),
        peerCredentialStore,
        peerReadiness,
      ),
    webhookSources: () =>
      webhookAutomationsAllowedByManagedPolicy()
        ? inboundWebhooks.routineSources()
        : [],
    channels: (conversationId, userId) =>
      context.discordGateway?.standingAgentChannels?.(conversationId, userId) ??
      [],
    homeProject: standingAgentHomeProject(
      context.orchestrationService,
      projectIdForSlug,
      principalMayInProject,
    ),
    start: stationServerEntry(async (agent, { userId, recheck }) => {
      const conversationId = agent.home.conversationId;
      let forwarder: typeof remoteStations | undefined;
      if (agent.host.kind === 'peer') {
        if (
          agent.host.stationId ===
          context.environmentSecurityService.devicePairing.environmentId()
        )
          throw new StandingAgentError(
            409,
            'The saved Station points to this Station.',
          );
        const peer = await remoteStations.resolve(agent.host.stationId);
        if (peer.kind !== 'peer')
          throw new StandingAgentError(
            409,
            'Choose a Station saved as a peer.',
          );
        if (!peerCredentialStore.get(agent.host.stationId))
          throw new StandingAgentError(404, 'Saved Station not found.');
        forwarder = { resolve: async () => peer };
      }
      recheck();
      const handle = await executeExecutionTargetMessage(
        {
          target: {
            environment:
              agent.host.kind === 'local'
                ? { kind: 'current' }
                : { kind: 'saved', id: environmentId(agent.host.stationId) },
            agent: agentId(agent.agentSlug),
          },
          conversationId,
          clientTurnId: `standing-agent-setup:${agent.id}`,
          clientOrigin: STATION_FRAMED_TURN_CLIENT_ORIGIN,
          ownerAttribution: 'verified-bound',
          message: standingAgentSetupMessage(agent),
          startTitle: agent.name,
          userId,
          fullAccessGrant: null,
          setApprovalMode: 'ask',
          setApprovalModeBasedOn: null,
          readAuthority: readAuthorityForExecution(userId),
        },
        context.orchestrationService,
        undefined,
        forwarder,
      );
      if (handle.conversationId !== conversationId)
        throw new StandingAgentError(
          409,
          'The Station did not confirm the reserved home chat.',
        );
    }),
  });

  context.discordGateway?.setStandingAgentAdmission?.((...input) =>
    standingAgents.channelAdmission(...input),
  );
  // Deliberately mounted at its own literal family: pairing-route-scopes.ts
  // records `/api/webhooks` and its HMAC-token leaf separately, so tunnel
  // exposure cannot turn an unmapped path into an authentication bypass.
  context.app.route(
    '/api/webhooks',
    createInboundWebhookRoutes({
      homeDir: context.configLoader.getProjectHomeDir(),
      logger: context.logger,
      authorization: inboundWebhooks,
      wakeRoutine: stationServerEntry(async (routineId, tokenId) =>
        isHostedTenantExecutionRequired()
          ? undefined
          : standingAgents.wakeWebhookRoutine(routineId, tokenId),
      ),
      startTurn: stationServerEntry(
        createWebhookTurnStarter({
          readAuthorityFor: readAuthorityForExecution,
          orchestrationService: context.orchestrationService,
          remoteStations,
        }),
      ),
      githubWebhookIntake: {
        receive: (sourceId, request) =>
          githubWebhookIntake
            ? githubWebhookIntake.receive(sourceId, request)
            : Promise.resolve({
                accepted: false as const,
                status: 404 as const,
                reason: 'not_found',
                retryable: false,
              }),
      },
    }),
  );

  /** The fold, ownership and bus ports both durable deliveries read. */
  function conversationDeliveryPorts(eventStore: EventStore) {
    return {
      foldEvents: (threadId: string) =>
        eventStore
          .listEventsByMethods(threadId, ACTIVE_TURN_FOLD_METHODS)
          .map((stored) => ({
            sequence: stored.sequence,
            event: stored.payload,
          })),
      headSequence: (threadId: string) =>
        eventStore.readSessionInventoryHighWater(threadId),
      conversationOf: (threadId: string) =>
        eventStore.conversationForSession(threadId)?.conversationId ?? threadId,
      currentSessionId: (conversationId: string) =>
        context.orchestrationService.currentConversationSessionId(
          conversationId,
        ),
      sameSessionBinding: (threadId: string, otherThreadId: string) =>
        eventStore.sameSessionBinding(threadId, otherThreadId),
      readInputlessTurnDisposition: (threadId: string) =>
        eventStore.readInputlessTurnDisposition(threadId),
      readInvocationTerminal: (
        threadId: string,
        invocationId: string,
        turnId?: string,
      ) => eventStore.readInvocationTerminal(threadId, invocationId, turnId),
      coordinatorBusy: (threadId: string) =>
        context.orchestrationService.hasActiveTurn(threadId),
      sessionOwnerId: (threadId: string) =>
        context.orchestrationService.sessionRecordedOwnerId(threadId),
      subscribe: (
        listener: (event: { threadId: string; method: string }) => void,
      ) =>
        context.eventBus.subscribe((frame) => {
          if (frame.event !== 'orchestration:event') return;
          const inner = (
            frame.data as
              | { event?: { threadId?: unknown; method?: unknown } }
              | undefined
          )?.event;
          if (
            typeof inner?.threadId === 'string' &&
            typeof inner.method === 'string'
          )
            listener({ threadId: inner.threadId, method: inner.method });
        }),
      logger: context.logger,
    };
  }

  /**
   * An automation run's conversation turn: queued on the inbox, or for a
   * dedicated target's first run, started through the same foreground seam
   * an inbound webhook uses, as the automation's recorded creator and never
   * with a full-access grant.
   */
  function createScheduledConversationRuns(
    inbox: ThreadInboxDelivery,
    eventStore: EventStore,
  ): ScheduledConversationRuns {
    return new ScheduledConversationRuns({
      submit: (input) => inbox.submit(input),
      prepareRoutine: (input, key) => ({
        key: standingAgentRoutineTurnKey(input.jobName, key),
        prompt: standingAgents.routinePrompt(input.jobName, input.prompt),
      }),
      conversationExists: (conversationId) =>
        eventStore.conversationSessions(conversationId).length > 0,
      entry: (conversationId, clientTurnId) =>
        inbox.entry(conversationId, clientTurnId),
      withdraw: (conversationId, clientTurnId, userId) =>
        inbox.cancelQueued(conversationId, [clientTurnId], userId).length > 0,
      personWait: (sessionId) => readStoredPersonWait(eventStore, sessionId),
      waitsForPerson: (conversationId) =>
        readStoredPersonWait(
          eventStore,
          context.orchestrationService.currentConversationSessionId(
            conversationId,
          ) ?? conversationId,
        ).waitingSince !== undefined,
      turnTerminal: (sessionId, turnId) =>
        readStoredScheduledTurnTerminal(eventStore, sessionId, turnId),
      startDedicated: stationServerEntry(
        scheduledDedicatedStartPort({
          execute: (input, foregroundContext) =>
            executeExecutionTargetMessage(
              input,
              context.orchestrationService,
              undefined,
              remoteStations,
              foregroundContext,
            ),
          readAuthorityForExecution,
        }),
      ),
      isIndeterminateStart: isForegroundIndeterminateShape,
      retitleConversation: (conversationId, title, onlyWhenTitleStartsWith) =>
        eventStore.replaceConversationTitleWithPrefix(
          conversationId,
          title,
          onlyWhenTitleStartsWith,
        ),
    });
  }

  /** #3568: follow-ups a busy conversation holds until its turn ends. */
  /**
   * #3628: the coordinator wake's placement policy, bound once the wake
   * delivery exists (it is composed after the inbox it hands wakes to).
   */
  let coordinatorPlacement: CoordinatorWakeDelivery | undefined;
  let restartContinuation: RestartContinuation | undefined;
  let automationActions:
    | ReturnType<typeof createAutomationActionsRuntime>
    | undefined;
  function createThreadInboxDelivery(
    eventStore: EventStore,
  ): ThreadInboxDelivery {
    const service = context.orchestrationService;
    return new ThreadInboxDelivery({
      ...conversationDeliveryPorts(eventStore),
      get sharedTask() {
        return sharedAgentHost?.delivery;
      },
      coordinatorBusy: (threadId) =>
        service.isSessionStartUnderway(threadId) ||
        service.hasActiveTurn(threadId),
      get automation() {
        return automationActions;
      },
      store: eventStore.threadInboxStore(),
      placementRefusal: (input) =>
        restartContinuation?.placementRefusal(input) ??
        scheduledRunPlacementRefusal(input, Date.now()) ??
        standingAgents.placementRefusal(
          input.conversationId,
          input.clientTurnId,
          input.payload.actor.userId,
          input.payload.message,
        ) ??
        coordinatorPlacement?.placementRefusal({
          conversationId: input.conversationId,
          clientTurnId: input.clientTurnId,
          userId: input.payload.actor.userId,
          queuedAt: input.queuedAt,
        }) ??
        contextEfficiency?.placementRefusal(input) ??
        durableTaskQuestionWake?.placementRefusal({
          conversationId: input.conversationId,
          clientTurnId: input.clientTurnId,
          userId: input.payload.actor.userId,
        }) ??
        durableTaskFollowUpWake?.placementRefusal({
          conversationId: input.conversationId,
          clientTurnId: input.clientTurnId,
          userId: input.payload.actor.userId,
        }) ??
        reactiveWatches?.placementRefusal(input) ??
        pullRequestFeedback?.placementRefusal(input),
      hasPossibleEffect: (threadId) =>
        eventStore.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
      // The live continuation's own rule (`canContinueConversation`): the
      // conversation's recorded owner, or someone the change rule lets
      // change it. Reading a chat is not enough to continue it (RD-7).
      // Asked without a device's standing: the only chats the operator
      // reads and does not own are their own account's (older device ids),
      // never a person's, so a narrowed device of theirs gains nothing here;
      // the routes that have the request ask with its standing first.
      mayContinue: (conversationId, userId) => {
        if (service.ownerWritesInSomebodyElses(conversationId, userId))
          return false;
        const current = service.currentConversationSessionId(conversationId);
        if (service.sessionRecordedOwnerId(current) === userId) return true;
        const authority = readAuthorityForExecution(userId);
        return (
          authority.mode === 'personal' &&
          service.canUserReadSession(conversationId, authority) &&
          service.canUserMutateSession(
            current ?? conversationId,
            userId,
            undefined,
            false,
          )
        );
      },
      // The same without the rule about somebody else's part.
      mayEnd: (conversationId, userId) => {
        const current = service.currentConversationSessionId(conversationId);
        if (service.sessionRecordedOwnerId(current) === userId) return true;
        const authority = readAuthorityForExecution(userId);
        return (
          authority.mode === 'personal' &&
          service.canUserReadSession(conversationId, authority) &&
          service.canUserEndSession(
            current ?? conversationId,
            userId,
            undefined,
            false,
          )
        );
      },
      ownerWritesInSomebodyElses: (conversationId, userId) =>
        service.ownerWritesInSomebodyElses(conversationId, userId),
      deviceMaySend: (deviceId, since) =>
        context.environmentSecurityService.deviceMaySendChat(deviceId, since),
      inspectDelivery: (conversationId, clientTurnId, inputDigest, userId) => {
        if (!userId)
          throw new Error('The requested conversation is unavailable.');
        return service.inspectTurnDelivery(
          conversationId,
          clientTurnId,
          readAuthorityForExecution(userId),
          inputDigest,
        );
      },
      recordPostToolSteer: (input) => service.recordPostToolSteer(input),
      postToolMaySteer: (threadId, turnId, clientOrigin) =>
        service.canSteerAtPostToolBoundary(threadId, turnId, clientOrigin),
      mayUseFullAccess: (origin) => service.originMayUseFullAccess(origin),
      // RD-1: queued words narrow the running turn before the engine has them.
      narrowForPostToolSteer: (threadId, payload) => {
        service.narrowRunningTurnFor(threadId, {
          clientOrigin: inboxEntryClientOrigin(payload),
          ownerAttribution: payload.actor.ownerAttribution,
        });
      },
      steerFidelity: (threadId) => service.steerFidelityForThread(threadId),
      inspectSteer: (input) => eventStore.readSteerInput(input),
      steer: stationServerEntry(
        async ({
          threadId,
          clientInputId,
          payload,
          turnId,
          targetIsCurrent,
        }) => {
          const dispatched = await service.dispatchWithReceipt(
            {
              type: 'steerTurn',
              threadId,
              input: payload.message,
              clientInputId,
              turnId,
            },
            {
              userId: payload.actor.userId,
              principal: payload.actor.principal,
              ownerAttribution: payload.actor.ownerAttribution,
              // RD-1: queued or scheduled work keeps the standing it was sent with.
              clientOrigin: inboxEntryClientOrigin(payload, (origin) =>
                service.originMayUseFullAccess(origin),
              ),
            },
            // #4827: a steer a person typed and queued stays theirs.
            {
              ...(payload.authoredBy === 'person'
                ? { personAuthored: true }
                : {}),
              steerTargetIsCurrent: targetIsCurrent,
            },
          );
          const result = dispatched.result as
            | { outcome: string; turnId?: string }
            | undefined;
          return result ?? { outcome: 'indeterminate' };
        },
      ),
      start: stationServerEntry(
        inboxPlacementStartPort({
          readProjectTaskRoomExecutionBinding: (sessionId) =>
            eventStore.readProjectTaskRoomExecutionBinding(sessionId),
          sessionFacts: (sessionId) =>
            readSessionDispatchFacts(eventStore, sessionId),
          continueAsRecordedActor,
          mayUseFullAccess: (origin) => service.originMayUseFullAccess(origin),
          readQueuedAttachment: readQueuedAttachmentFrom(eventStore),
        }),
      ),
    });
  }

  function createDelegationResultDelivery(
    eventStore: EventStore,
  ): DelegationResultDelivery {
    const continueDelegationResult = delegationResultStartPort({
      origin: DELEGATION_RESULT_CLIENT_ORIGIN,
      readProjectTaskRoomExecutionBinding: (sessionId) =>
        eventStore.readProjectTaskRoomExecutionBinding(sessionId),
      sessionFacts: (sessionId) =>
        readSessionDispatchFacts(eventStore, sessionId),
      continueAsRecordedActor,
    });
    const deliveryPorts = conversationDeliveryPorts(eventStore);
    return new DelegationResultDelivery({
      ...deliveryPorts,
      store: eventStore.delegationResultStore(),
      mayShareKnowledge: (...args) => childKnowledge.mayShare(...args),
      recordOutgoing: (row, delivery, recipientAnchor, markDelivered) =>
        context.orchestrationService.publishAutomaticDelegationResult(
          row,
          delivery,
          recipientAnchor,
          markDelivered,
        ),
      startDeadlineMs: resolveDelegatedStartDeadlineMs(),
      parentSessionEnded: (threadId) =>
        eventStore.latestEventByMethods(
          threadId,
          PARENT_LIFETIME_METHODS,
          true,
          false,
        )?.method === 'session.exited',
      readChildStall: (threadId) =>
        context.orchestrationService.readDelegatedStallEpisode(threadId),
      subscribe: (listener) => {
        const unsubscribe = deliveryPorts.subscribe(listener);
        const unsubscribeProjection = context.eventBus.subscribe((frame) => {
          if (
            frame.event !==
            SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED
          )
            return;
          const threadId = frame.data?.threadId;
          if (typeof threadId === 'string')
            listener({ threadId, method: 'projection.updated' });
        });
        return () => {
          unsubscribe();
          unsubscribeProjection();
        };
      },
      readChild: stationServerEntry(async (owner) => {
        if (owner.remoteEnvironmentId) {
          const child = await observeRemoteDelegatedChild(
            owner.remoteEnvironmentId,
            owner.taskId,
            remoteStations,
            owner.remoteAttempt,
          );
          if (
            child.taskId !== owner.taskId ||
            typeof child.currentSessionId !== 'string'
          )
            return;
          return {
            sessionId: owner.remoteAttempt
              ? owner.taskId
              : child.currentSessionId,
            status: child.status,
            ...(typeof child.stallEpisode === 'string'
              ? { stallEpisode: child.stallEpisode.slice(0, 512) }
              : {}),
            ...(typeof child.reason?.code === 'string'
              ? { reason: child.reason.code }
              : {}),
            settlement: readRemoteDelegatedSettlement(child),
          };
        }
        const sessionId =
          context.orchestrationService.currentConversationSessionId(
            owner.childConversationId,
          );
        const session = eventStore.readSessionByThread(sessionId);
        const failure = eventStore.latestEventByMethods(
          sessionId,
          ['runtime.error'],
          true,
          false,
        )?.payload;
        const reason = failure
          ? delegatedTaskReason({}, [{ ...failure }])?.code
          : undefined;
        return {
          sessionId,
          status:
            !session ||
            session.status === 'connecting' ||
            session.status === 'ready'
              ? 'queued'
              : session.status,
          ...(reason ? { reason } : {}),
        };
      }),
      senderIdentity: (threadId) => sessionSenderIdentity(eventStore, threadId),
      mayReadPullRequestWatch: (owner, authorization) => {
        const inProject = (conversationId: string) => {
          const threadId =
            context.orchestrationService.currentConversationSessionId(
              conversationId,
            );
          const target = stationControlDispatchScope.target(
            { kind: 'thread', threadId, remote: false },
            'view',
          );
          return (
            target?.scope.kind === 'project' &&
            target.scope.id === authorization.projectId &&
            !target.host &&
            context.orchestrationService.canUserReadSession(
              threadId,
              readAuthorityForExecution(owner.actor.userId),
            )
          );
        };
        return (
          inProject(owner.parentConversationId) &&
          inProject(authorization.sourceConversationId) &&
          pullRequestFeedback?.mayReadStatusWatch(
            authorization.sourceConversationId,
            owner.taskId,
          ) === true
        );
      },
      inspectWatchStart: (conversationId, deliveryId) => {
        const receipt = context.orchestrationService.inspectTurnDelivery(
          conversationId,
          deliveryId,
          INTERNAL_SESSION_READ_SCOPE,
        );
        return receipt?.outcome === 'started' ? receipt : undefined;
      },
      blockedEvents: (threadId) => {
        const last = eventStore
          .listEventsByMethods(threadId, [
            'session.state-changed',
            'turn.started',
            'turn.completed',
            'turn.aborted',
            'runtime.error',
            'session.exited',
          ])
          .at(-1);
        return last?.payload.method === 'session.state-changed' &&
          last.payload.sessionState === 'blocked'
          ? [{ event: last.payload, sequence: last.sequence }]
          : [];
      },
      requestEvents: (threadId) =>
        openDelegationRequests(
          eventStore.listEventsByMethods(threadId, [
            'request.opened',
            'request.resolved',
          ]),
        ),
      // Opt-in resolution: a delegation result reports the exact reply,
      // even one EventStore stored out of line (event-content-spill).
      turnEvents: (threadId, turnId, methods, limit, invocationId, window) =>
        eventStore
          .resolveEventContent(
            eventStore.listTurnEventsByMethods(
              threadId,
              turnId,
              methods,
              limit,
              invocationId,
              undefined,
              window,
            ),
          )
          .map((stored) => ({
            ...(stored.turnId ? { turnId: stored.turnId } : {}),
            method: stored.method,
            payload: stored.payload,
          })),
      // Delivery acts exactly as the delegating dispatch did (its user,
      // owner attribution and principal, recorded when it armed), never as
      // the operator and never with a stronger attribution.
      // #3568 fix round (D1): a re-driven start answers from the whole
      // conversation's ledger first, so it can never land a second time in a
      // successor Session the continuation reserves.
      start: stationServerEntry(
        ({
          parentConversationId,
          threadId,
          actor,
          sender,
          text,
          clientTurnId,
        }) =>
          startUnlessDelivered({
            conversationId: parentConversationId,
            inspect: () =>
              context.orchestrationService.inspectTurnDelivery(
                parentConversationId,
                clientTurnId,
                INTERNAL_SESSION_READ_SCOPE,
              ),
            start: () =>
              continueDelegationResult({
                parentConversationId,
                threadId,
                actor,
                sender,
                text,
                clientTurnId,
              }),
          }),
      ),
      steer: stationServerEntry(
        createDelegationResultSteerPort((command, dispatchContext) =>
          context.orchestrationService.dispatchWithReceipt(
            command,
            dispatchContext,
          ),
        ),
      ),
    });
  }

  // #3158: a delegated child's result goes back to the conversation that
  // delegated it. Personal Stations only: a hosted delivery would run outside
  // any request's tenant context.
  // Optional: if it cannot start, no route arms it and agents poll as before.
  const delegationResults = (() => {
    if (!context.orchestrationEventStore || hostedTenantRegistry !== undefined)
      return undefined;
    try {
      const delivery = createDelegationResultDelivery(
        context.orchestrationEventStore,
      );
      delivery.start();
      // Stopped by the runtime's shutdown, before the service it starts
      // turns on shuts down.
      registerConversationDeliveryShutdown(context.orchestrationService, {
        name: 'delegationResultDelivery',
        stop: () => delivery.stop(),
        idle: () => delivery.idle(),
      });
      return delivery;
    } catch (error) {
      context.logger.warn('delegation result delivery is unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  })();

  const peerDelegationRecoveryPreview = isPersonalHost
    ? context.featurePreviews.bind({
        id: 'peer-delegation-recovery',
        label: 'Remote delegation recovery',
        description:
          'Recover portable delegations after this Station restarts. Station checks pending attempts on the paired runner and returns verified results to the calling Task.',
      })
    : undefined;
  const peerDelegationRecovery = (() => {
    const eventStore = context.orchestrationEventStore;
    if (!isPersonalHost || !eventStore || !delegationResults) return;
    try {
      const delivery = new PeerDelegationRecovery(
        eventStore.peerDelegationAttemptStore(),
        {
          parentIsCurrent: (request) => {
            const sessionId =
              context.orchestrationService.currentConversationSessionId(
                request.parentConversationId,
              );
            return (
              context.orchestrationService.sessionRecordedOwnerId(sessionId) ===
                request.actor.userId &&
              eventStore.latestEventByMethods(
                sessionId,
                PARENT_LIFETIME_METHODS,
                true,
                false,
              )?.method !== 'session.exited'
            );
          },
          lookup: (attempt) =>
            inspectRemoteDelegationAttempt(attempt, remoteStations),
          arm: (owner) => delegationResults.arm(owner),
          warn: (error) =>
            context.logger.warn(
              'peer delegation recovery could not reconcile a tracked attempt',
              { error: errorMessage(error) },
            ),
        },
      );
      registerConversationDeliveryShutdown(context.orchestrationService, {
        name: 'peerDelegationRecovery',
        stop: () => delivery.stop(),
        idle: () => delivery.idle(),
      });
      return delivery;
    } catch {
      context.logger.warn('peer delegation recovery storage is unavailable');
    }
  })();

  const peerDelegationEvents = context.orchestrationEventStore;
  if (
    peerDelegationRecoveryPreview &&
    peerDelegationRecovery &&
    peerDelegationEvents
  ) {
    context.app.get('/api/tasks/:taskId/remote-delegations', (c) => {
      c.header('Cache-Control', 'private, no-store');
      const enabled = peerDelegationRecoveryPreview.select({
        enabled: () => true,
        disabled: () => false,
      });
      if (!enabled)
        return c.json(
          new FeaturePreviewDisabledError(
            'peer-delegation-recovery',
            'Remote delegation recovery',
          ).refusal,
          404,
        );
      const request = c.req.raw;
      const taskId = c.req.param('taskId');
      const notFound = () =>
        c.json({ success: false, error: 'Task not found' }, 404);
      try {
        if (
          !isOperatorInPersonNotAgent(request) ||
          !canonicalTaskSourceMayRead(request, taskId)
        )
          return notFound();
        const task = context.taskGraphService.readTaskView(taskId);
        if (!task) return notFound();
        if (!task.sessionId)
          return c.json({ success: true, data: { attempts: [], more: false } });
        const authority = conversationReadAuthorityForRequest(request);
        const conversationId =
          peerDelegationEvents.conversationForSession(task.sessionId)
            ?.conversationId ?? task.sessionId;
        if (
          !context.orchestrationService.canUserReadConversation(
            conversationId,
            authority,
          )
        )
          return notFound();
        const data = peerDelegationRecovery.store.list(
          authority.userId,
          conversationId,
        );
        const runnerNames = new Map(
          peerCredentialStore
            .list()
            .map(({ environmentId, label }) => [environmentId, label]),
        );
        for (const attempt of data.attempts) {
          const name = runnerNames.get(attempt.environmentId);
          if (name) attempt.runnerName = name;
        }
        return c.json({ success: true, data });
      } catch {
        return c.json(
          { success: false, error: 'Remote delegations could not be read.' },
          503,
        );
      }
    });
  }

  // #3568: the same constraint, for the same reason: placement runs outside
  // any request. Optional: without it `/chat` refuses a busy send as before
  // and the client keeps holding it.
  const threadInbox = (() => {
    if (!context.orchestrationEventStore || hostedTenantRegistry !== undefined)
      return undefined;
    try {
      const delivery = createThreadInboxDelivery(
        context.orchestrationEventStore,
      );
      // Start after all durable placement owners have been bound below.
      registerConversationDeliveryShutdown(context.orchestrationService, {
        name: 'threadInboxDelivery',
        stop: () => {
          sharedAgentHost?.stop();
          return delivery.stop();
        },
        idle: () => delivery.idle(),
      });
      return delivery;
    } catch (error) {
      context.logger.warn('thread inbox delivery is unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  })();

  if (
    threadInbox &&
    projectTaskRoomRuntime &&
    context.orchestrationEventStore &&
    context.deploymentAuthentication &&
    context.projectMembership &&
    context.projectSharedTasks &&
    !isHostedTenantExecutionRequired()
  ) {
    sharedAgentHost = createSharedTaskHost({
      review: sharedReviewModule && {
        module: sharedReviewModule,
        current: () => reviewEnabled(),
      },
      events: context.orchestrationEventStore,
      room: projectTaskRoomRuntime,
      agents: context.agentService,
      catalog: context.agentService,
      providers: context.storageAdapter,
      work: taskRoomWork,
      access: taskMemberAdmission,
      owners: {
        accounts: context.deploymentAuthentication.service,
        pairing: context.environmentSecurityService.devicePairing,
      },
      personalHost: () => !isHostedTenantExecutionRequired(),
      previews: context.featurePreviews,
      nudge: (id) => threadInbox.nudge(id),
      task: (id) => context.taskGraphService.readTaskView(id),
      async readBrief(request, taskId) {
        const principal = roomRequestPrincipals.get(request);
        if (!principal) return;
        return resolveTaskRoomContext(taskId, request, principal);
      },
    });
  }
  // Automations that target a conversation run there as a framed Station
  // turn through the same inbox, so they run on whatever engine the
  // conversation runs on. Without an inbox (hosted) such a job fails without
  // invoking anything.
  const scheduledConversationRuns =
    threadInbox && context.orchestrationEventStore
      ? createScheduledConversationRuns(
          threadInbox,
          context.orchestrationEventStore,
        )
      : undefined;

  // #5069: Pause and Archive hold a Project's turns (registered as a turn
  // admission here) and its schedules. #5070: a Project job's run is a Task
  // in its Project, queued through the same conversation run.
  const projectLifecycle = composeProjectLifecycle(context);
  const scheduledProjectRuns =
    scheduledConversationRuns && context.orchestrationEventStore
      ? composeScheduledProjectRuns({
          agentService: context.agentService,
          projectService: context.projectService,
          taskGraphService: context.taskGraphService,
          taskDispatcher: context.taskDispatcher,
          eventStore: context.orchestrationEventStore,
          conversationRuns: scheduledConversationRuns,
          // #5126: a run acts as the job's creator, so it starts only while
          // the creator may still start work in the Project.
          creatorMayRunInProject: projectJobCreatorMayRun(
            principalMayInProject,
          ),
          // An Agent answers only its owner: a job somebody else set up
          // starts no Agent run, whoever may otherwise work in the Project.
          creatorIsStationOwner: (creatorId) =>
            hostedTenantRegistry !== undefined || isOperatorOwnerId(creatorId),
          logger: context.logger,
        })
      : undefined;
  // The scheduler is composed after the Project routes; Delete reads it late.
  let projectScheduler: SchedulerService | undefined;
  let projectAutomations:
    | ReturnType<typeof configureRuntimeSupportServices>['automationStore']
    | undefined;

  // A Session killed for exhausting its workload memory continues once,
  // through the same inbox (capped, idempotent per dead turn). The person's
  // Continue reaches the same entry through the orchestration route.
  const memoryContinuation = context.orchestrationEventStore
    ? memoryContinuationForInbox({
        eventStore: context.orchestrationEventStore,
        service: context.orchestrationService,
        inbox: threadInbox,
        logger: context.logger,
      })
    : undefined;
  if (memoryContinuation)
    context.eventBus.subscribe((frame) => {
      if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = frame.data?.event as
        | { method?: unknown; threadId?: unknown; reason?: unknown }
        | undefined;
      if (event) memoryContinuation.observe(event);
    });

  // #4512: after boot, unattended work a restart cut off (Task-dispatched or
  // delegated turns) continues once through the same inbox, behind its
  // preview. The person's Continue names the same inbox key.
  if (threadInbox && context.orchestrationEventStore) {
    // Offered only where it can run: hosted Stations have no inbox.
    const restartContinuationPreview = context.featurePreviews.bind({
      id: 'continue-unattended-after-restart',
      label: 'Continue unattended work after restart',
      description:
        'After a restart, continue Task and delegated work it cut off, once, with a note to check what already happened.',
    });
    const continuation = new RestartContinuation({
      enabled: () =>
        restartContinuationPreview.select({
          enabled: () => true,
          disabled: () => false,
        }),
      eventStore: context.orchestrationEventStore,
      currentConversationSessionId: (conversationId) =>
        context.orchestrationService.currentConversationSessionId(
          conversationId,
        ),
      sessionRecordedOwnerId: (threadId) =>
        context.orchestrationService.sessionRecordedOwnerId(threadId),
      readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
      submit: (input) => threadInbox.submit(input),
      logger: context.logger,
    });
    restartContinuation = continuation;
    // Fire-and-forget, and never a synchronous throw: route composition
    // must not depend on recovery's shape.
    void Promise.resolve()
      .then(() => context.orchestrationService.whenInterruptedTurnsRecovered())
      .then((turns) => continuation.continueRecovered(turns))
      .catch((error) => {
        context.logger.warn('restart continuation did not run', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  // Agent wake-ups ride the thread inbox: due ones are handed to it, so the
  // same placement rules (wait for a running turn, the live continuation's
  // permission rule, no stored full-access grant) apply. Without an inbox
  // (hosted), the tool answers that check-backs are unavailable.
  const agentSchedule: AgentScheduleComposition = composeAgentSchedule({
    store: context.orchestrationEventStore?.agentScheduleStore(),
    isOperatorOwnerId,
    agentOfConversation: agentOfConversationReader(
      context.orchestrationService,
    ),
    threadInbox,
    scope: stationControlDispatchScope,
    orchestration: context.orchestrationService,
    hosted: hostedTenantRegistry !== undefined,
    isInternalRequest: isStationInternalRequest,
    isRequestPrincipalCurrent,
    requestUserId: (c) => resolveOrchestrationRequestPrincipal(c).id,
    readAuthorityFor: (c, userId) =>
      sessionReadAuthorityFromRequest(
        userId,
        getTenantRequestContext(c.req.raw),
        hostedTenantRegistry,
      ),
    tenantFor: (c) => tenantExecutionContextForRequest(c.req.raw),
    dispatchActor: (c) =>
      resolveDispatchActor(
        {
          resolvePrincipal: resolveOrchestrationRequestPrincipal,
          resolveAgentDispatchActor,
        },
        c,
      ),
    agentProject: async (agentSlug) =>
      (await context.agentService.getAgent(agentSlug)).project,
    projectExists: projectLifecycle.projectHold.projectExists,
    principalMayInProject,
    // #5070: a Project schedule is proposable only where Project runs exist
    // and the `project-schedules` preview is on.
    projectSchedulesEnabled: () =>
      scheduledProjectRuns !== undefined &&
      projectLifecycle.schedulesPreview.select({
        enabled: () => true,
        disabled: () => false,
      }),
    // #4830: an agent proposes Automation sources and rules; a person
    // confirms. Not hosted: Automations have no tenant binding.
    ...(hostedTenantRegistry === undefined
      ? {
          automationProposals: {
            store: context.orchestrationEventStore?.automationProposalStore(),
            // Stateless per call (it re-reads the file under its own lock),
            // so this instance and the runtime's never disagree.
            automations: new AutomationStore(
              context.configLoader.getProjectHomeDir(),
              undefined,
              context.projectService,
            ),
            // #5869: read at each proposal and each confirmation.
            observationsPreview: automationObservationsPreview,
            actionsPreview: automationActionsPreview,
            newItemsPreview: automationNewItemsPreview,
            conversationSessionIds: (conversationId: string) =>
              context.orchestrationEventStore
                ?.conversationSessions(conversationId)
                .map((session) => session.sessionId) ?? [],
            ...automationRuleChat,
            stepsEnabled: () =>
              bindAutomationStepsPreview(context.featurePreviews).select({
                enabled: () => true,
                disabled: () => false,
              }),
            steppedEngine: composeSteppedEngine(context).check,
            projectSlugForId: (projectId: string) =>
              context.projectService
                .listProjects()
                .find((project) => project.id === projectId)?.slug,
            projectName: (projectId: string) =>
              context.projectService
                .listProjects()
                .find((project) => project.id === projectId)?.name,
            agentDefinition: (agentSlug: string) =>
              context.agentService.getAgent(agentSlug),
            agentIncarnation: (agentSlug: string, initialize: boolean) =>
              agentIncarnationUnderLock(
                context.configLoader.getProjectHomeDir(),
                agentSlug,
                initialize,
              ),
            withAgentIdentity: async <T>(operation: () => Promise<T>) => {
              const release = await acquireAgentIdentityMutationLockAtHome(
                context.configLoader.getProjectHomeDir(),
              );
              try {
                return await operation();
              } finally {
                await release();
              }
            },
            proposingTurn: (sessionId: string) => {
              const eventStore = context.orchestrationEventStore;
              if (!eventStore) return undefined;
              return proposingTurnId(
                {
                  callingTurn: (id) =>
                    context.orchestrationService.stationControlCallingTurn(id),
                  store: eventStore,
                },
                sessionId,
              );
            },
            untrustedContent: async (conversationId: string) =>
              (await sharedUntrustedContentLedger.conversationHasRead(
                conversationId,
              )) ||
              sharedUntrustedContentLedger.hasDescendantRead(conversationId),
            // The isolated-repair setup's operator gate: the operator in
            // person, never an agent, re-checked inside the store's lock.
            operator: async (request: Request) => {
              const assertCurrent = async () => {
                if (
                  isHostedTenantExecutionRequired() ||
                  !isOperatorInPersonNotAgent(request) ||
                  !isRuntimeRequestPrincipalCurrent(
                    request,
                    context.environmentSecurityService,
                  )
                )
                  throw new Error('Operator access required');
                await projectMembershipAuthority(request).operator();
              };
              try {
                await assertCurrent();
              } catch {
                return undefined;
              }
              return { id: getCachedUser().alias, assertCurrent };
            },
          },
        }
      : {}),
    // Read when a chat asks, after the scheduler below exists.
    ...(hostedTenantRegistry === undefined
      ? {
          readProposalReceipt: (
            proposalId: string,
            personId: string,
            key: string,
          ) => schedulerService.readProposalReceipt(proposalId, personId, key),
          conversationAutomations: async (conversationId: string, c: Context) =>
            conversationAutomationsFrom(
              await createSchedulerReadProjection(
                schedulerService,
                agentSchedule,
              ).visibleJobs(c),
              conversationId,
            ),
        }
      : {}),
    logger: context.logger,
  });
  const agentWakeUps = agentSchedule.delivery;
  const sessionGoalsPreview = context.featurePreviews.bind({
    id: 'session-goals',
    label: 'Session goals',
    description:
      'Inspect engine Goals and save paused objectives. Automatic goal execution is unavailable.',
  });
  // #4771: what became of a worktree Session's output, recorded once.
  context.app.route(
    '/api/orchestration',
    createWorktreeOutputSettlementRoutes({
      orchestration: context.orchestrationService,
      settlements: () => context.worktreeOutputSettlements?.(),
      authority: conversationReadAuthorityForRequest,
      current: isRequestPrincipalCurrent,
    }),
  );
  context.app.route(
    '/api/orchestration',
    createSessionEngineModeRoutes({
      orchestration: context.orchestrationService,
      authority: conversationReadAuthorityForRequest,
      current: isRequestPrincipalCurrent,
    }),
  );
  context.app.route(
    '/api/orchestration',
    createSessionGoalRoutes({
      orchestration: context.orchestrationService,
      preview: sessionGoalsPreview,
      authority: conversationReadAuthorityForRequest,
      current: isRequestPrincipalCurrent,
    }),
  );
  context.app.route(
    '/api/orchestration',
    createAgentScheduleRoutes(agentSchedule.routeDeps),
  );
  context.app.route(
    '/api/orchestration',
    createAutomationProposalRoutes(agentSchedule.automationProposalRouteDeps),
  );
  // #3628: a person's coordinator Session, woken through the same inbox when
  // work they can read needs them, finished or failed. Not on a hosted
  // Station (no inbox there). Everything below waits on the
  // `coordinator-session` preview, bound by the runtime.
  const coordinatorStore = servesCoordinatorSession({
    hosted: hostedTenantRegistry !== undefined,
  })
    ? context.orchestrationEventStore?.coordinatorStore()
    : undefined;
  const coordinatorWakes =
    coordinatorStore && threadInbox && context.orchestrationEventStore
      ? wireCoordinatorWakes({
          eventBus: context.eventBus,
          eventStore: context.orchestrationEventStore,
          store: coordinatorStore,
          enabled: coordinatorSessionEnabled,
          handlesApprovalWake: (parent, session, itemKey) =>
            delegationResults?.handlesApprovalWake(parent, session, itemKey) ===
            true,
          threadInbox,
          mayRead: (userId, sessionId) =>
            context.orchestrationService.canUserReadSession(
              sessionId,
              readAuthorityForExecution(userId),
            ),
          ...(automationChatHold
            ? {
                heldFrom: (sessionId: string, coordinator: string) =>
                  automationChatHold.heldFrom(sessionId, {
                    sessionId: coordinator,
                    conversationId: coordinator,
                  }),
              }
            : {}),
          logger: context.logger,
        })
      : undefined;
  coordinatorPlacement = coordinatorWakes;
  contextEfficiency = composeContextEfficiencyRuntime(context, {
    hosted: hostedTenantRegistry !== undefined,
    inbox: threadInbox,
    person: agentSchedule.person,
    authority: readAuthorityForExecution,
    currentRequest: isRequestPrincipalCurrent,
    questionWake: () => durableTaskQuestionWake,
    taskRequestMayRead: canonicalTaskSourceMayRead,
    taskBrief: (sessionId) => taskBriefSource.forSession(sessionId),
    keepAnswersInBrief,
    sessionTaskAccess: (sessionId) =>
      projectTaskRoomRuntime?.sessionTaskContextAccess(sessionId) ??
      Promise.resolve(undefined),
  });
  const coordinatorEvents = context.orchestrationEventStore;
  context.app.route(
    '/api/orchestration',
    createCoordinatorRoutes({
      store: coordinatorStore,
      preview: context.coordinatorSessionPreview,
      revokeCoordinatorCredentials: (conversationId) => {
        const sessions =
          context.orchestrationEventStore?.conversationSessions(
            conversationId,
          ) ?? [];
        revokeCoordinatorConversationCredentials(
          conversationId,
          sessions.map((entry) => entry.sessionId),
        );
      },
      isInternalRequest: isStationInternalRequest,
      resolvePictureCaller: (request) =>
        resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        ),
      agentMayRead: (caller, conversationId) =>
        !stationControlScopeRefusal(
          caller,
          stationControlDispatchScope.target(
            { kind: 'conversation', conversationId, remote: false },
            'view',
          ),
          (id) => id === LOCAL_OPERATOR_PRINCIPAL_ID,
        ),
      person: agentSchedule.person,
      dispatchActor: (c) =>
        resolveDispatchActor(
          {
            resolvePrincipal: resolveOrchestrationRequestPrincipal,
            resolveAgentDispatchActor,
          },
          c,
        ),
      ...(coordinatorWakes ? { wakes: coordinatorWakes } : {}),
      ...(coordinatorEvents
        ? {
            delivery: (conversationId: string) =>
              readCoordinatorDelivery(
                conversationId,
                coordinatorDeliveryPorts({
                  eventStore: coordinatorEvents,
                  service: context.orchestrationService,
                }),
              ),
          }
        : {}),
    }),
  );
  let generalEventProducer: ReturnType<typeof createEventStreamProducer>;
  // #3994: the TerminalSessions store, composed further down on personal
  // hosts only. Engine sign-in, the process routes and the Project terminal
  // close read it per request.
  const scopedTerminals = context.scopedTerminals;
  const scopedTerminalRefused = (error: unknown) => {
    if (error instanceof TerminalSessionRefusal) return true;
    throw error;
  };
  // The existing process projection, kept for scoped sessions (#3994).
  const scopedTerminalSummary = (record: {
    terminalId: string;
    projectId: string;
    /** Absent when the caller may only observe the terminal. */
    cwd?: string;
    status: string;
    pid: number | null;
    exitCode?: number | null;
    cols: number;
    rows: number;
  }): TerminalProcessSummary => ({
    kind: 'terminal',
    sessionId: record.terminalId,
    projectSlug:
      context.storageAdapter
        .listProjects()
        .find((project) => project.id === record.projectId)?.slug ??
      record.projectId,
    terminalId: record.terminalId,
    cwd: record.cwd ?? null,
    status:
      record.status === 'starting' || record.status === 'running'
        ? record.status
        : 'exited',
    pid: record.pid,
    exitCode: record.exitCode ?? null,
    hasRunningSubprocess: false,
    cols: record.cols,
    rows: record.rows,
  });
  // Open and Settled inbox: one personal resolution record per person. A
  // person's own message reopens their record (the send routes below); a
  // question, failure or stop reopens everyone's (the bus observer).
  const conversationWorkStateStore = new ConversationWorkStateStore(
    context.configLoader.getProjectHomeDir(),
  );
  const conversationIdForResolution = (id: string) =>
    context.orchestrationEventStore?.conversationForSession(id)?.conversationId;
  wireConversationResolutionReopen(context.eventBus, {
    store: conversationWorkStateStore,
    conversationIdOf: conversationIdForResolution,
    logger: context.logger,
  });
  const reopenSettledConversation = createSenderReopen<
    Parameters<typeof resolveOrchestrationRequestPrincipal>[0]
  >({
    store: conversationWorkStateStore,
    personFor: (c) =>
      conversationAcknowledgementKey(
        conversationReadAuthorityForContext(c),
        ownerDevicePredicate(() =>
          context.environmentSecurityService.devicePairing.listDevices(),
        ),
      ),
    conversationIdOf: conversationIdForResolution,
    logger: context.logger,
  });
  const startWorkspaceChoice = context.featurePreviews.bind({
    id: 'start-workspace-choice',
    label: 'Chat workspace choice',
    description:
      'Choose the folder or a separate copy for a Project chat on this Station.',
  });
  const stagedHandoffPreview = context.featurePreviews.bind({
    id: 'staged-agent-changes',
    label: STAGED_CONVERSATION_HANDOFF_PREVIEW.label,
    description: STAGED_CONVERSATION_HANDOFF_PREVIEW.description,
  });
  context.app.route(
    '/api/orchestration',
    createOrchestrationRoutes(context.orchestrationService, {
      heldToProjects: async (request) =>
        hostedTenantRegistry === undefined &&
        asMainCaller(await memberCallerForRequest(request)) !== undefined,
      ...(servesCliSessionGroups({ hosted: !isPersonalHost })
        ? {
            cliSessionGroups: {
              home: context.configLoader.getProjectHomeDir(),
              preview: context.featurePreviews.bind({
                id: 'cli-session-groups',
                label: 'Session groups',
                description:
                  'Create, run and inspect groups of Tasks for local external engines. Running a group can spend provider credits.',
              }),
            },
          }
        : {}),
      eventBus: context.eventBus,
      reopenSettledConversation: (c, id) =>
        reopenSettledConversation(
          c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
          id,
        ),
      readMarkerPersonKey: (c) =>
        readMarkerPersonKeyFor(
          c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
        ),
      generalEventProducer: (c, stream, write, authority) =>
        generalEventProducer(c, stream, write, authority),
      ...(delegationResults ? { delegationResults } : {}),
      peerDelegationRecovery,
      peerDelegationRecoveryEnabled: () =>
        peerDelegationRecoveryPreview?.select({
          enabled: () => true,
          disabled: () => false,
        }) ?? false,
      ...(threadInbox ? { threadInbox } : {}),
      ...(memoryContinuation && threadInbox ? { memoryContinuation } : {}),
      logger: context.logger,
      actionOperations,
      scopedTerminals: {
        list: async (request) =>
          ((await scopedTerminals.sessions?.listObservable(request)) ?? []).map(
            scopedTerminalSummary,
          ),
        read: async (request, terminalId) => {
          const sessions = scopedTerminals.sessions;
          const record = (await sessions?.listObservable(request))?.find(
            (candidate) => candidate.terminalId === terminalId,
          );
          if (!sessions || !record) return null;
          try {
            const read = await sessions.read(
              request,
              record,
              terminalId,
              0,
              64 * 1024,
            );
            return {
              process: scopedTerminalSummary({ ...record, pid: read.pid }),
              history: read.journal.records.map((entry) => entry.data).join(''),
            };
          } catch (error) {
            scopedTerminalRefused(error);
            return null;
          }
        },
        close: async (request, terminalId) => {
          const sessions = scopedTerminals.sessions;
          const record = (await sessions?.listObservable(request))?.find(
            (candidate) => candidate.terminalId === terminalId,
          );
          if (!sessions || !record) return false;
          try {
            await sessions.close(request, record, terminalId);
            return true;
          } catch (error) {
            return !scopedTerminalRefused(error);
          }
        },
      },
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      // Station #90 lane D (B2): an agent tool's dispatch acts for its
      // verified session's owner, or is marked unattributed; never silently
      // as the operator the internal token resolves to.
      resolveAgentDispatchActor,
      stationControlDispatchScope,
      delegationTargets,
      isRequestPrincipalCurrent,
      requestAskerChanged,
      whenRequestAskerDecided,
      mayRespondToInputRequest: (request) =>
        runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          { method: 'POST', path: '/api/orchestration/commands' },
        ),
      mayRequestMemoryContinuation: (request, id) =>
        runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          {
            method: 'POST',
            path: `/api/orchestration/conversations/${encodeURIComponent(id)}/memory-continuation`,
          },
        ),
      answerAssessmentModule,
      answerNarrativeBindingModule,
      reviewedSourceBasisResolver,
      exactAnswerBasis,
      sessionInventory,
      sessionInventoryAppRead,
      callerBindingForRequest: taskBasisCallerBinding,
      listThreadCheckpoints: (threadId) =>
        listThreadRecordsWithObjectStatus(
          checkpointIndexStore,
          checkpointRefStore,
          threadId,
        ),
      automationChatHold,
      workspaceCollisionWarnings: async (threadId, authority) => {
        requireParallelWorktreePreview();
        const warnings =
          await context.orchestrationService.readWorkspaceFileCollisionWarnings(
            threadId,
            authority,
          );
        requireParallelWorktreePreview();
        return warnings;
      },
      readTurnCheckpointDiff: async (input) => {
        requireParallelWorktreePreview();
        const patch = await checkpointRestoreService.readTurnDiff(input);
        requireParallelWorktreePreview();
        return patch;
      },
      turnPatchComments: {
        store: turnPatchComments,
        readPatch: async (input) => {
          requireTurnPatchComments();
          return checkpointRestoreService.readTurnPatch(input);
        },
        requirePreview: requireTurnPatchComments,
      },
      previewThreadCheckpointRestore: async (input) => {
        if (input.phase === 'undo') requireParallelWorktreePreview();
        const preview = await checkpointRestoreService.preview(input);
        if (preview.undoTurn) requireParallelWorktreePreview();
        return preview;
      },
      restoreThreadCheckpoint: async (input) => {
        const { repoRoot, undoTurn } = checkpointRestoreService.restoreBinding(
          input.previewId,
          input.ownerKey,
        );
        if (undoTurn) requireParallelWorktreePreview();
        const identity = await resolveWorkspaceIdentity(repoRoot);
        if (identity.kind !== 'git')
          throw new Error('workspace_checkpoint_unsupported');
        return context.orchestrationService.runWorkspaceRestore(
          identity.key,
          () => {
            if (undoTurn) requireParallelWorktreePreview();
            return checkpointRestoreService.restore({
              ...input,
              isAuthorized: () =>
                input.isAuthorized?.() !== false &&
                (!undoTurn ||
                  parallelWorktreePreview.select({
                    enabled: () => true,
                    disabled: () => false,
                  })),
            });
          },
        );
      },
      listCheckpointRestoreEvents: (threadId) =>
        checkpointRestoreService.listEvents(threadId),
      delegateTask: stationServerEntry((input) =>
        delegateTask(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
          readDelegationGrants,
          async (agentId) => {
            const agent = await context.configLoader.loadAgent(agentId);
            return !agent.audience || agent.audience.kind === 'operator';
          },
          context.worktreeProvisioning,
        ),
      ),
      taskRoomWork: {
        resolveAttachments: (input) =>
          projectTaskRoomRuntime?.resolveAttachments(input) ??
          Promise.resolve(undefined),
        holdPublication: (taskId) => roomConversation.holdPublication(taskId),
        beforeInvocation: (taskId) =>
          roomConversation.waitForPublication(taskId),
        continued: (taskId) => roomConversation.reconcile(taskId),
        module: taskRoomWork,
        busyTask: busyTaskReader({
          taskOfSession: (sessionId) =>
            context.orchestrationEventStore?.readProjectTaskRoomExecutionBinding(
              sessionId,
            )?.taskId,
          authorize: authorizeTaskRoomWork,
          readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
        }),
        onRecorded: (record, request, principal) =>
          roomConversation.recorded(record, request, principal),
        admitReply: (input, request, principal) =>
          roomConversation.admission(input, request, principal),
        onReply: (input, request, principal) =>
          roomConversation.reply(input, request, principal),
        authorize: authorizeTaskRoomWork,
        resolveContext: resolveTaskRoomContext,
      },
      // #485: the receiver's durable attempt-claim owner, threaded through
      // the route seam into the tool's receiver-local path.
      delegationAttemptClaimStore: context.delegationAttemptClaims,
      // #484 phase A: the receiver's offer admission for the explicit
      // portable-execution intent, over the SAME contribution stores the
      // projection mount uses.
      authorizeReceiverExecution: async (input, authorityCurrent) => ({
        ...(await receiverContributionServiceFor().authorizeReceiverExecution(
          input,
          authorityCurrent,
        )),
        assertStartCapacity: () =>
          context.orchestrationEventStore?.runnerCapacity.assertAvailable(),
      }),
      // #484 no-onward-hop: the inbound credential's server-owned
      // paired-device kind via the canonical composition (the SAME
      // `identifyDevice` lookup the principal resolver above uses) —
      // never body, userId, or metadata. `undefined` for non-device
      // callers (operator, internal): they are never peers.
      resolveInboundDeviceKind: (c) =>
        resolveInboundDeviceKindForRequest(c.req.raw, (credential) =>
          context.environmentSecurityService.identifyDevice(credential),
        ),
      noteStationRefusal: (c, what) => {
        const deviceId = getRuntimeAuthenticatedRequestPrincipal(
          c.req.raw,
        )?.deviceId;
        if (deviceId)
          stationRefusals.add({
            deviceId,
            address: addressPattern(c),
            what,
          });
      },
      receiverEnvironmentId: () =>
        context.environmentSecurityService.devicePairing.environmentId(),
      // #485 receiver request-claim slice: the verified delegation-kind
      // grant (kind `delegation` + `orchestration:operate` + live id match)
      // — the ONLY identity a receiver claim or attempt lookup is keyed
      // by. Server-derived from the middleware-owned principal.
      resolveInboundDelegationDevice: (c) =>
        resolveInboundDelegationDeviceForRequest(c.req.raw, (credential) =>
          context.environmentSecurityService.identifyDevice(credential),
        ),
      // #485: the authorized read-only exact-attempt lookup over the
      // durable claim owner. Bounded closed projection only — no prompts,
      // paths, digests, transcripts, or provider output; `none` (observed
      // now) is never permission to resend.
      lookupDelegationAttempt: async (input) => {
        const store: DelegationAttemptClaimStore =
          context.delegationAttemptClaims;
        // The key is the unambiguous length-prefixed tuple of the verified
        // caller grant and the attempt id (both components admit `:`).
        // The record's own identity fields are STILL rechecked below, so a
        // key-boundary collision across two delegation grants can never
        // disclose another grant's claim state or task handle.
        const record = await store.read(
          delegationAttemptClaimKey(input.callerDeviceId, input.attemptId),
        );
        if (
          !record ||
          record.callerDeviceId !== input.callerDeviceId ||
          record.attemptId !== input.attemptId
        ) {
          return projectDelegationAttemptClaim(undefined, input.attemptId);
        }
        return projectDelegationAttemptClaim(record, input.attemptId);
      },
      initializeChatMemory: (c, owner, id, mode) => {
        const request = c.req.raw;
        const scope = conversationReadAuthorityForContext(c);
        if (
          !memoryEnabled() ||
          scope.mode !== 'personal' ||
          owner !== scope.userId ||
          memoryReviewerKindForRequest(request) !== 'human' ||
          !isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          ) ||
          request.signal.aborted ||
          conversationIdForResolution(id) ||
          context.orchestrationService.sessionRecordedOwnerId(id)
        ) {
          throw new Error('Cannot set private memory for this new chat.');
        }
        chatMemory.initialize(owner, id, mode);
      },
      withPrivateMemoryBrief: (c, send, turn) => {
        const provider = memoryBriefProvider;
        if (!isPersonalHost || !provider) return send();
        let authority: SessionReadAuthority;
        try {
          authority = conversationReadAuthorityForContext(c);
        } catch {
          return send();
        }
        if (authority.mode !== 'personal') return send();
        const request = c.req.raw;
        knowledgeReadAuthorities.set(request, authority);
        return withMemoryBriefRequest(
          (session) => provider(request, session),
          send,
          turn &&
            prepareChatMemoryCapture(
              {
                enabled: memoryEnabled,
                security: context.environmentSecurityService,
                manager: memoryRootManager,
                review: memoryReview,
                chatMemory,
                store: context.orchestrationEventStore,
                service: context.orchestrationService,
                ownsConversation,
                standingHome: (owner, id) =>
                  id.startsWith('standing-agent:') ||
                  standingAgents
                    .inventory(owner, false)
                    .agents.some(
                      (agent) =>
                        agent.host.kind === 'local' &&
                        agent.home.conversationId === id,
                    ),
              },
              request,
              authority,
              turn,
            ),
        );
      },
      executeForegroundMessage: stationServerEntry((input) =>
        executeExecutionTargetMessage(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          undefined,
          remoteStations,
        ),
      ),
      // #2601: a dispatch's delegation context comes from its verified
      // caller's own session, never from the tool arguments in its body.
      resolveRequestDelegation: createRequestDelegationResolver(
        requestDelegationSources,
      ),
      // A queued follow-up's files wait in the attachment blob store.
      ...(context.orchestrationEventStore
        ? {
            storeQueuedAttachment: (bytes: Buffer) =>
              context.orchestrationEventStore!.storeQueuedAttachmentBlob(bytes),
          }
        : {}),
      hydrateStagedAttachments: (principal, references, binding, options) =>
        attachmentStaging.bindAndHydrate(
          {
            principalId: principal.id,
            ...(currentTenantExecutionContext()
              ? { tenantId: currentTenantExecutionContext()!.tenantId }
              : {}),
          },
          references,
          binding,
          options,
        ),
      releaseStagedAttachments: (principal, references, binding) =>
        attachmentStaging.releaseBinding(
          {
            principalId: principal.id,
            ...(currentTenantExecutionContext()
              ? { tenantId: currentTenantExecutionContext()!.tenantId }
              : {}),
          },
          references,
          binding,
        ),
      acceptStagedAttachments: (principal, references, binding) =>
        attachmentStaging.acceptBinding(
          {
            principalId: principal.id,
            ...(currentTenantExecutionContext()
              ? { tenantId: currentTenantExecutionContext()!.tenantId }
              : {}),
          },
          references,
          binding,
        ),
      startWorkspaceChoice,
      stagedHandoffEnabled: () =>
        stagedHandoffPreview.select({
          enabled: () => true,
          disabled: () => false,
        }),
      handoffConversation: stationServerEntry((input) =>
        handoffExecutionTargetMessage(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
        ),
      ),
      reserveConversationContextBoundary: (input) =>
        context.orchestrationService.reserveConversationContextBoundary(
          input.conversationId,
          readAuthorityForExecution(input.actorId),
          {
            policy: input.policy,
            idempotencyKey: input.idempotencyKey,
            expectedCurrentSessionId: input.expectedCurrentSessionId,
            actorId: input.actorId,
            clientOrigin: JSON.stringify(input.clientOrigin),
          },
        ),
      readConversationContextBoundary: (
        conversationId,
        idempotencyKey,
        authority,
      ) =>
        context.orchestrationService.readConversationContextBoundaryStatus(
          conversationId,
          idempotencyKey,
          authority,
        ),
      cancelConversationContextBoundary: (
        conversationId,
        idempotencyKey,
        authority,
      ) =>
        context.orchestrationService.cancelConversationContextBoundary(
          conversationId,
          idempotencyKey,
          authority,
        ),
      projectDefaultEnvironment: createProjectDefaultEnvironmentCallback(
        context.projectService,
      ),
      continueForegroundMessage: stationServerEntry((input) =>
        continueExecutionTargetMessage(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      discoverDelegationOptions: stationServerEntry((input) =>
        discoverDelegationOptions(input, remoteStations),
      ),
      continueDelegatedTask: stationServerEntry((input) =>
        continueDelegatedTask(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      respondToDelegatedTaskRequest: stationServerEntry((input) =>
        respondToDelegatedTaskRequest(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      interruptDelegatedTask: stationServerEntry((input) =>
        interruptDelegatedTask(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      listDelegatedTasks: stationServerEntry((input) =>
        listDelegatedTasks(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      // `delegatedInputAnswers`: `pendingRequest.callerCanRespond` on a task
      // this Station serves, from the answering route's own two gates.
      callerMayAnswerDelegatedRequest: (c, taskId, requestType) =>
        mayAnswerDelegatedRequest(
          {
            security: context.environmentSecurityService,
            stationControlDispatchScope,
          },
          c,
          taskId,
          requestType,
          false,
        ),
      mayReadDelegatedResult: (c, snapshot) => {
        const authority = stationControlRequestAuthority(c.req.raw);
        if (!authority || authority.kind === 'server') return true;
        const current = resolveStationControlCallerForRequest(
          c.req.raw,
          resolveStationControlCallerRecord,
        );
        return (
          authority.kind === 'caller' &&
          !!current &&
          current.sessionId === authority.caller.sessionId &&
          current.principal?.id === authority.caller.principal?.id &&
          childKnowledge.mayReadResult(current.sessionId, snapshot)
        );
      },
      observeDelegatedTask: stationServerEntry(async (input) => {
        const snapshot = await observeDelegatedTask(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        );
        if (
          !input.includeSettlement ||
          input.environmentId ||
          !delegationResults
        )
          return snapshot;
        if (input.settlementTurnId && input.taskId !== snapshot.taskId)
          return snapshot;
        const resultSettlement = delegationResults.readChildSettlement(
          input.settlementTurnId ? snapshot.taskId : snapshot.currentSessionId,
          input.settlementTurnId,
        );
        return resultSettlement ? { ...snapshot, resultSettlement } : snapshot;
      }),
      refreshDelegatedTaskActivity: stationServerEntry((input) =>
        refreshPeerDelegationActivity(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      observeDelegatedTaskEvents: stationServerEntry((input) =>
        observeDelegatedTaskEvents(
          { ...input, readAuthority: readAuthorityForExecution(input.userId) },
          context.orchestrationService,
          remoteStations,
        ),
      ),
      presence: context.orchestrationStreamPresence,
      hostedTenantRegistry,
    }),
  );
  // #3427: the person-facing Session reads (`station sessions wait|digest`,
  // `station activity`). Bound here, at composition, so the preview is
  // offered whether or not it is enabled.
  const sessionPersonReadsPreview = context.featurePreviews.bind({
    id: 'session-cli-reads',
    label: 'Session reads from the station CLI',
    description:
      'Lets a person wait on, digest and list their own Sessions from the station CLI (station sessions wait, station sessions digest, station activity). Read-only.',
  });
  // One Session wait per Station: the agent leaf and the person leaf share
  // its caps.
  const sessionTurnWaiter = context.orchestrationEventStore
    ? createSessionTurnWaiter({
        orchestrationService: context.orchestrationService,
        eventStore: context.orchestrationEventStore,
        eventBus: context.eventBus,
      })
    : undefined;
  // #3160: Station Control's Session tools (send, interrupt, wait). Agent-only
  // leaves with their own scope check; their own prefix so the dispatch
  // routes above stay exactly as they are.
  if (context.orchestrationEventStore && sessionTurnWaiter) {
    context.app.route(
      '/api/orchestration/session-control',
      createSessionAgentControlRoutes({
        delegationResults,
        watchPullRequest: (source, projectId, ref, owner, options) =>
          pullRequestFeedback?.subscribeStatus(
            source,
            projectId,
            ref,
            owner,
            options,
          ),
        waiter: sessionTurnWaiter,
        orchestrationService: context.orchestrationService,
        eventStore: context.orchestrationEventStore,
        eventBus: context.eventBus,
        stationControlDispatchScope,
        resolvePrincipal: resolveOrchestrationRequestPrincipal,
        resolveAgentDispatchActor,
        hostedTenantRegistry,
        ...(automationChatHold ? { automationChatHold } : {}),
        continueForegroundMessage: stationServerEntry((input) =>
          continueExecutionTargetMessage(
            {
              ...input,
              readAuthority: readAuthorityForExecution(input.userId),
            },
            context.orchestrationService,
            remoteStations,
          ),
        ),
      }),
    );
  }

  // station#3413: Station Control's Project activity reads (the Sessions in
  // the caller's Project, and one Session's digest). Agent-only leaves with
  // their own per-Session scope check; their own prefix so nothing above
  // changes.
  if (context.orchestrationEventStore) {
    // #3413 part B: the claims agents declare, shown on their activity rows.
    const workClaims = context.orchestrationEventStore.createWorkClaimStore({
      maxActivePerClaimant: WORK_CLAIM_MAX_ACTIVE_PER_SESSION,
    });
    context.app.route(
      '/api/orchestration/session-activity',
      createSessionProjectActivityRoutes({
        orchestrationService: context.orchestrationService,
        eventStore: context.orchestrationEventStore,
        stationControlDispatchScope,
        resolvePrincipal: resolveOrchestrationRequestPrincipal,
        hostedTenantRegistry,
        workClaims,
        ...(automationChatHold ? { automationChatHold } : {}),
      }),
    );
    context.app.route(
      '/api/orchestration/work-claims',
      createSessionWorkClaimRoutes({
        workClaims,
        orchestrationService: context.orchestrationService,
        eventStore: context.orchestrationEventStore,
        stationControlDispatchScope,
        resolvePrincipal: resolveOrchestrationRequestPrincipal,
        hostedTenantRegistry,
        localProjectIdFor: (identity) =>
          localProjectIdFor(context.projectService, identity),
      }),
    );
    // #3427: the same reads, and the Session wait, for a person's own
    // credential: their own prefix, so the agent-only leaves above keep
    // refusing a request with no station-control caller.
    const personMayView = (userId: string, localProjectId: string) =>
      principalMayInProject(userId, localProjectId, 'view');
    // The rule `principalMayInProject` applies: only a deployment account is
    // held to its memberships.
    const personViewsEveryProject = (userId: string) => !heldToRoles(userId);
    context.app.route(
      '/api/orchestration/session-reads',
      createSessionPersonActivityRoutes({
        orchestrationService: context.orchestrationService,
        eventStore: context.orchestrationEventStore,
        stationControlDispatchScope,
        resolvePrincipal: resolveOrchestrationRequestPrincipal,
        hostedTenantRegistry,
        workClaims,
        projectIdForSlug,
        personMayView,
        personViewsEveryProject,
        preview: sessionPersonReadsPreview,
      }),
    );
    // #5868: the milestone feed, an ordinary read for the Station's operator.
    // It holds nothing between requests, and a hosted Station neither binds
    // the preview nor mounts the route (`servesMilestoneFeed`).
    if (
      servesMilestoneFeed({
        hostedTenantRegistry,
        hostedTenantExecutionRequired: isHostedTenantExecutionRequired(),
      })
    )
      context.app.route(
        '/api/orchestration/milestones',
        createMilestoneFeedPersonRoutes({
          preview: context.featurePreviews.bind({
            id: 'milestone-feed',
            label: 'Milestone feed',
            description:
              'Lets the Station’s operator read which of their own chats ended a turn or need a person, from the station CLI and the SDK, instead of asking each chat. A read you repeat; ids and times only, from the events still in Station’s live record. Chats attached from outside Station are not in it yet, and a turn that ends again after more than 200 of its own events shows twice. Read-only.',
          }),
          operatorId: LOCAL_OPERATOR_PRINCIPAL_ID,
          resolvePrincipal: resolveOrchestrationRequestPrincipal,
          operatorStanding: createOperatorStanding(
            context.environmentSecurityService,
          ),
          // A plain lookup of the Project's own record by slug.
          projectIdForSlug,
          reads: {
            eventStore: context.orchestrationEventStore,
            sessionOwnerId: (sessionId) =>
              context.orchestrationService.sessionRecordedOwnerId(sessionId),
            // The Project the Session's own start record names.
            projectIdOf: (sessionId) => {
              const start =
                context.orchestrationService.firstStartedMetadataOfThread(
                  sessionId,
                );
              const id = start?.[SESSION_LOCAL_PROJECT_ID_METADATA_KEY];
              return start?.[SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY] !==
                true &&
                typeof id === 'string' &&
                id
                ? id
                : undefined;
            },
          },
        }),
      );
    if (sessionTurnWaiter) {
      const personScope = personSessionScope({
        stationControlDispatchScope,
        personMayView,
        personViewsEveryProject,
      });
      context.app.route(
        '/api/orchestration/session-reads',
        createSessionPersonWaitRoutes({
          orchestrationService: context.orchestrationService,
          eventStore: context.orchestrationEventStore,
          resolvePrincipal: resolveOrchestrationRequestPrincipal,
          hostedTenantRegistry,
          waiter: sessionTurnWaiter,
          personSeesSession: personScope.seesSession,
          preview: sessionPersonReadsPreview,
        }),
      );
    }
  }

  const runtimeContext = context.buildRuntimeContext();

  const enrichedAgentRoutes = createEnrichedAgentRoutes({
    agentMetadataMap: context.agentMetadataMap,
    activeAgents: context.activeAgents,
    // The service, not the loader: `getAgent`/`listAgents` are where the
    // reserved Station identity's engine binding is projected (station#3662
    // delta H3). One named seam, so the binding is testable rather than a
    // pair of lambdas a guard can only grep for (delta-2 MEDIUM).
    ...agentCatalogReadSeam(context.agentService),
    getActivationFailure: (slug) => context.getAgentActivationFailure?.(slug),
    getDefaultAgentIds: async () =>
      new Set(
        (
          await loadOrCreateAgentRegistry(context.configLoader)
        ).defaultAgents.map((agent) => String(agent.id)),
      ),
    defaultModel: context.appConfig.defaultModel,
    defaultTools: {
      // station#1547: `station-docs` joins the built-in agent's tool-server
      // list as projected by `GET /api/agents`.
      //
      // Scoped honestly: this is a PROJECTION, not the delivery path. It
      // describes the built-in agent's tools; three other mechanisms
      // actually deliver them, and this line proves none of them.
      //
      //  - Station's own engine gets both via the `defaultSpec` written in
      //    `runtime-default-agent.ts`.
      //  - An external engine running the `station` identity gets both via
      //    `builtinStationAgentSpec` (`session-agent-resolution.ts`), the
      //    synthetic spec that stands in for the on-disk one a
      //    registry-default agent does not have —
      //    `configLoader.loadAgent('station')` throws and `loadAgentSpec`
      //    maps that to null, so without the synthetic spec the resolver
      //    would return early. `station-control` still needs the engine's
      //    matrix to name a `builtinStationControlDelivery` mechanism;
      //    `station-docs` needs nothing, because it declares no `env`.
      //  - An ACP engine gets `station-docs` from the runtime grant in
      //    `acp-adapter.ts` (station#1547 AC5), unconditionally. Since
      //    station#1684 such an engine CAN carry `station-control` — but
      //    only when its connected CLI advertises `mcpCapabilities.http`
      //    at `initialize`, which is a per-connection fact no projection
      //    can state, so the grant stays unconditional and this list
      //    stays a projection.
      //
      // What remains uncovered is a NON-`station` agent on a capable
      // engine: a user's own `claude`/`codex` agent is delivered whatever
      // it authored and nothing more. That is by design, not a gap this
      // list papers over — it authors its own tools.
      mcpServers: ['station-control', 'station-docs'],
      autoApprove: context.defaultAutoApprovedTools,
    },
    getRuntimeConnections: async () =>
      (await context.connectionService.listRuntimeConnections()).map(
        (connection) =>
          runtimeConnectionSummary({ ...connection, parseEngineId }),
      ),
    getEngineConnectionIdentities: () =>
      context.connectionService.listEngineConnectionIdentities(),
    getAgentConfigurationRevision: context.getAgentConfigurationRevision,
    listProviderConnections: () =>
      context.storageAdapter.listProviderConnections(),
    logger: context.logger,
    holdReason: (slug) => agentStewardship.holdReason(slug),
    // Home's recommendation and the Agents list read this reason.
    resolveAvailability:
      createStationEngineAvailabilityDiagnosisReader(context),
    // §3.3 orphan visibility (station#1004, unification slice 7): known
    // project slugs, used to mark a persisted agent's `project` as an
    // orphan finding when it names a project that no longer exists.
    listProjectSlugs: () =>
      context.projectService.listProjects().map((project) => project.slug),
  });
  context.app.route('/api/agents', enrichedAgentRoutes);

  if (isPersonalHost)
    context.app.route(
      '/api/github-tool',
      createGitHubToolRoutes({
        tool: githubTool,
        installations: installing.installations,
        current: isRequestPrincipalCurrent,
      }),
    );
  context.app.route(
    '/acp',
    createEngineSetupActionsRoutes({
      installing,
      configLoader: context.configLoader,
      personalHost: isPersonalHost,
      terminals: () => scopedTerminals.sessions,
      terminalAllows: (request, operation) =>
        scopedTerminals.allows?.(request, operation) ?? false,
      operateAllows: (request, method) =>
        runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          { method, path: new URL(request.url).pathname },
        ),
      apply: runtimeContext.applyAgentConfigurationMutation,
      reconnect: async (config) => {
        if (!config.enabled) return false;
        const connected = await context.acpBridge.addConnection(config);
        const saved = (
          await context.configLoader.loadACPConfig()
        ).connections.find((entry) => entry.id === config.id);
        if (!isDeepStrictEqual(saved, config)) return false;
        if (connected) {
          await registerEngineConnection(
            context.configLoader,
            engineConnectionId(config.id),
            { kind: 'user-acp' },
          );
          await materializeEngineAgent(
            context.configLoader,
            config.id,
            config.name,
          );
        }
        return connected;
      },
      current: isRequestPrincipalCurrent,
      changed: () => context.eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED),
      advertisedHttp: (id) =>
        context.acpBridge
          .getStatus()
          .connections.some(
            (entry) =>
              entry.id === id &&
              entry.status === ACPStatus.AVAILABLE &&
              !!entry.handshakeObservedAt &&
              entry.capabilities?.mcpCapabilities?.http === true,
          ),
    }),
  );
  context.app.route(
    '/acp',
    createACPRoutes(runtimeContext, {
      publicAgentRegistry: createPublicAgentRegistrySource(
        context.configLoader.getProjectHomeDir(),
      ),
      personalHost: isPersonalHost,
      // The re-check looks through the same discovery the status route reads.
      engineDiscovery: createRuntimeSystemRouteDeps(context).discovery,
    }),
  );
  // Sign-in terminals are server-owned TerminalSessions launches.
  const engineSignInService = new EngineSignInService({
    onSignedIn: (config) => {
      void context.acpBridge.contactAfterSignIn?.(config).catch((error) =>
        context.logger.warn('Signed-in engine could not be contacted', {
          id: config.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    },
    terminal: isPersonalHost
      ? {
          open: (input) => {
            if (!scopedTerminals.sessions)
              throw new Error('Terminal sessions unavailable');
            return scopedTerminals.sessions.openInternal(
              ENGINE_SIGN_IN_TERMINAL_SCOPE,
              input,
            );
          },
          close: async (terminalId) =>
            scopedTerminals.sessions?.closeInternal(
              ENGINE_SIGN_IN_TERMINAL_SCOPE,
              terminalId,
            ),
        }
      : null,
  });
  registerEngineSignIn(engineSignInService);
  context.app.route(
    '/acp',
    createACPSignInRoutes({
      ctx: runtimeContext,
      service: engineSignInService,
      installations: installing.installations,
    }),
  );
  // docs/decisions/remote-task-engines.md: cloud coding agents. Bound here
  // unconditionally so the preview is offered; every route, the tracker's
  // polls and the service's vendor calls read the selector at each use.
  const remoteTaskService = new RemoteTaskEngineService({
    homeDir: context.configLoader.getProjectHomeDir(),
    credentials: new RemoteTaskCredentials(
      () => engineHostAuth()?.vault ?? null,
    ),
    preview: context.featurePreviews.bind({
      id: 'remote-task-engines',
      label: 'Remote task engines',
      description:
        "Send coding tasks to cloud agents (Devin, GitHub Copilot cloud agent, Cursor Cloud Agents) that run on the vendor's machines. Prompts and repository code leave this computer, and each task spends your vendor account's credits.",
    }),
    managedPolicy: () => context.managedPolicy ?? null,
    fetch: (input, init) => fetch(input, init),
    logger: context.logger,
  });
  const remoteTaskTracker = new RemoteTaskTracker({
    service: remoteTaskService,
    logger: context.logger,
  });
  // The remote task engine as a chat: one engine whose model picker lists
  // the ready connections. Registered always (the preview gates every start
  // and turn); its engine connection and Agent are adopted into the registry
  // once a connection is ready, so nothing shows before the person set one up.
  registerProviderAdapter(
    new RemoteTaskAdapter({
      service: remoteTaskService,
      resolveRepository: resolveRemoteTaskRepository,
    }),
    { builtin: true, source: 'station-core' },
  );
  const adoptRemoteTaskEngine = () =>
    void adoptRemoteTaskEngineWhenReady({
      service: remoteTaskService,
      configLoader: context.configLoader,
      reloadAgents: () => context.reloadAgents(),
      engineAllowed: () => engineAllowedByManagedPolicy('remote-task'),
    }).catch((error: unknown) =>
      context.logger.warn('Remote task engine adoption failed', {
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
  adoptRemoteTaskEngine();
  // Offer the Agent when the preview is enabled after startup.
  let previewEnabled = remoteTaskService.previewEnabled();
  const remoteTaskPreviewWatch = setInterval(() => {
    const enabled = remoteTaskService.previewEnabled();
    if (enabled && !previewEnabled) adoptRemoteTaskEngine();
    previewEnabled = enabled;
  }, 60_000);
  remoteTaskPreviewWatch.unref?.();
  context.app.route(
    '/remote-task-engines',
    createRemoteTaskEngineRoutes({
      service: remoteTaskService,
      tracker: remoteTaskTracker,
      logger: context.logger,
      onConnectionReady: adoptRemoteTaskEngine,
    }),
  );
  context.app.route(
    '/agents',
    createAgentToolRoutes(
      runtimeContext,
      toolLibrary.reviewAgentTools,
      // #6067: the Agent editor's Station tools row reads what a new chat
      // would get, from the switch and resolver a start uses.
      agentStationToolsRouteDeps({
        enabled: () =>
          context.stationDefaultToolsPreview?.select({
            enabled: () => true,
            disabled: () => false,
          }) === true,
        hosted: () =>
          Boolean(hostedTenantRegistry) || isHostedTenantExecutionRequired(),
        loadAgent: (slug) => context.agentService.getAgent(slug),
        engineIdentities: () =>
          context.connectionService.listEngineConnectionIdentities(),
        runtimeConnections: () =>
          context.connectionService.listRuntimeConnections(NO_ENGINE_CHECKS),
        resolveToolServer: (id) =>
          context.configLoader.loadIntegration(id).catch(() => null),
      }),
    ),
  );
  context.app.route(
    '/agents',
    createAgentMcpPromptRoutes({
      resolveAgentSpec: (slug) =>
        runtimeContext.agentSpecs.get(runtimeAgentKey(slug)),
      prompts: context.mcpService,
      logger: context.logger,
    }),
  );
  // #2377 slice D: an invoke run or raw tool call acts for the request's own
  // principal through a per-run in-process station-control caller.
  const requestStationControl = createRequestStationControlMiddleware({
    resolvePrincipalId: (c) =>
      resolveOrchestrationRequestPrincipal(
        c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
      ).id,
    tenantFor: (request) => tenantExecutionContextForRequest(request),
  });
  const guardAnswer = guardOwnerReply(
    context.environmentSecurityService,
    'answer',
  );
  for (const path of REQUEST_STATION_CONTROL_PATHS)
    context.app.use(path, guardAnswer, requestStationControl);
  context.app.route(
    '/',
    createInvokeRoutes(runtimeContext, {
      visualAssistance: context.featurePreviews.bind({
        id: 'visual-assistance',
        label: 'Visual assistance',
        description:
          'Ask about a screen, get a visual guide or draft work for an agent. Sharing images can use model credits.',
      }),
      readAuthorityForRequest: conversationReadAuthorityForRequest,
    }),
  );
  // The chat route binds no request authority of its own. The person asking for a
  // brief is resolved here from this request's principal, into the same
  // request-keyed map the Knowledge routes use (`knowledgeReadAuthorities`), so the
  // root access check sees exactly what it sees on `/api/knowledge`. Nothing else
  // on the chat route changes.
  context.app.use('/api/agents/:slug/chat', async (c, next) => {
    try {
      knowledgeReadAuthorities.set(
        c.req.raw,
        conversationReadAuthorityForContext(c),
      );
    } catch {
      // An unresolvable principal gets no brief.
    }
    await next();
  });
  const memorySessionProject = (owner: string, sessionId: string) => {
    const record = resolveStationControlCallerRecord(sessionId);
    const projectId = record?.localProjectId;
    const projectSlug = record?.projectSlug;
    if (
      projectId &&
      projectSlug &&
      record?.principal?.id === owner &&
      record.projectIdSource === 'session-record' &&
      currentLocalProjectId(projectSlug) === projectId &&
      principalMayInProject(owner, projectId, 'view')
    )
      return { projectId, projectSlug };
  };
  const warnedMemoryPitfalls = new Map<string, Set<string>>();
  // Assigned where the private memory objects exist, later in this function.
  let memoryBriefProvider:
    | ReturnType<typeof createMemoryBriefProvider>
    | undefined;
  // POST /api/agents/:slug/chat writes under a conversation id only for a
  // caller who may (see the module).
  const mayWriteChatConversation = createChatConversationWriteAccess({
    isStationItself: (request) =>
      getRuntimeAuthenticatedRequestPrincipal(request)?.kind === 'internal' &&
      !stationControlRequestAuthority(request),
    callerId: (request) => {
      try {
        return requestPrincipalResolvers.get(request)?.()?.id;
      } catch (error) {
        if (error instanceof PrincipalUnresolvedError) return undefined;
        throw error;
      }
    },
    sessionAccess: (conversationId, callerId, request) =>
      context.orchestrationService.conversationWriteAccess(
        conversationId,
        callerId,
        tenantExecutionContextForRequest(request),
        isNarrowedDeviceRequest(request),
      ),
    storedOwner: async (slug, conversationId) => {
      for (const storeSlug of new Set([slug, 'default'])) {
        const owner = (
          await context.memoryAdapters
            .get(storeSlug)
            ?.getConversation(conversationId)
        )?.userId;
        if (owner !== undefined) return owner;
      }
      return undefined;
    },
    mayWriteStored: (owner, callerId, request) => {
      const callerIsOperator =
        hostedTenantRegistry === undefined && isOperatorOwner(callerId);
      return (
        sameOwner(owner, callerId) ||
        (callerIsOperator &&
          (owner === getCachedUser().alias ||
            !isNarrowedDeviceRequest(request)))
      );
    },
  });
  context.app.route(
    '/api/agents',
    createChatRoutes({
      ...runtimeContext,
      mayWriteChatConversation,
      fileConversationOwnerId: (request) => {
        const authority = knowledgeReadAuthorities.get(request);
        return authority?.mode === 'personal' ? authority.userId : undefined;
      },
      memoryPitfall: async (request, sessionId, action) => {
        if (!memoryEnabled()) return false;
        const owner =
          context.orchestrationService.sessionRecordedOwnerId(sessionId);
        const project = owner && memorySessionProject(owner, sessionId);
        if (!owner || !project || childKnowledge.isChild(sessionId))
          return false;
        const access = privateMemoryAccess(memoryAccessDeps, request, owner);
        if (!access || !chatMemory.allowsRead(owner, sessionId)) return false;
        const matches = await access.read((scope, root, assertCurrent) =>
          memoryReview.matchingPitfallIds(
            scope,
            root,
            assertCurrent,
            project,
            action,
          ),
        );
        if (
          !matches?.length ||
          !chatMemory.allowsRead(owner, sessionId) ||
          !access.isCurrent() ||
          context.orchestrationService.sessionRecordedOwnerId(sessionId) !==
            owner ||
          memorySessionProject(owner, sessionId)?.projectId !==
            project.projectId ||
          childKnowledge.isChild(sessionId)
        )
          return false;
        let warned = warnedMemoryPitfalls.get(sessionId);
        if (!warned) {
          warned = new Set();
          warnedMemoryPitfalls.set(sessionId, warned);
          if (warnedMemoryPitfalls.size > 5000) {
            const oldest = warnedMemoryPitfalls.keys().next().value;
            if (oldest !== undefined) warnedMemoryPitfalls.delete(oldest);
          }
        }
        if (warned.size >= 64) return false;
        const pitfallId = matches[0];
        if (!pitfallId || warned.has(pitfallId)) return false;
        warned.add(pitfallId);
        return true;
      },
      memoryBrief: (request, session) =>
        memoryBriefProvider
          ? memoryBriefProvider(request, session)
          : Promise.resolve(null),
      readByOthers: (sessionId) =>
        context.orchestrationService.readByOthers(sessionId),
      // station#977: threaded in here (rather than widening the shared
      // `RuntimeContext` every route module receives) so `/chat` can apply
      // the same external-engine honesty check `GET /api/agents` uses
      // instead of falsely reporting a persisted, ready external-engine
      // agent "not currently launchable".
      connectionService: context.connectionService,
      // #1536 D8 delta review DM1: the live inputs the shared availability
      // reader needs. Without them `/chat` answered its 409 from the boot
      // snapshot, so fixing the default model connection at runtime cleared
      // the picker and the inbox while chat went on refusing until restart.
      getLiveAppConfig: () => context.getLiveAppConfig(),
      checkGatedModelConnectionIds: () =>
        context.connectionService.checkGatedModelConnectionIds(),
      listAgents: () => context.agentService.listAgents(),
      getDefaultAgentIds: async () =>
        new Set(
          (
            await loadOrCreateAgentRegistry(context.configLoader)
          ).defaultAgents.map((agent) => String(agent.id)),
        ),
    }),
  );
  context.app.route('/agents', createWorkflowRoutes(context.layoutService));
  const projectMembershipAuthority = (
    request: Request,
  ): ProjectMembershipAuthority => ({
    async current() {
      // #2893: a proven native Device keeps a pilot-specific currentness
      // path — the shared resolver re-reads binding, paired Device and
      // account binding; it never rides the credential principal check.
      const nativeDevice =
        nativeDeviceProofAuthority?.resolveCurrent(request) ?? undefined;
      const principalCurrent = nativeDevice
        ? nativeDeviceProofAuthority!.resolveCurrent(request) !== undefined
        : isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          );
      if (!principalCurrent) throw new ProjectMembershipRefusal('forbidden');
      // The operator's own proof is the operator, whatever account is signed
      // in alongside (`operatorProofRequest`).
      const account = operatorProofRequest(request)
        ? undefined
        : await context.deploymentAuthentication?.service.authenticate(request);
      const refreshedNativeDevice = nativeDevice
        ? nativeDeviceProofAuthority!.resolveCurrent(request)
        : undefined;
      const stillCurrent = nativeDevice
        ? refreshedNativeDevice !== undefined
        : isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          );
      if (!stillCurrent) throw new ProjectMembershipRefusal('forbidden');
      if (account?.kind === 'authenticated') {
        const runtime = getRuntimeAuthenticatedRequestPrincipal(request);
        const binding = refreshedNativeDevice
          ? refreshedNativeDevice.accountBinding
          : runtime?.authority === 'device-credential'
            ? context.environmentSecurityService.identifyDevice(
                runtime.credential,
              )?.principalBinding
            : undefined;
        const principal =
          context.deploymentAuthentication!.service.resolvePrincipal(
            request,
            binding ? [principalForDeviceBinding(binding)] : [],
          );
        if (
          !principal ||
          roomRequestPrincipals.get(request)?.id !== principal.id
        )
          throw new ProjectMembershipRefusal('forbidden');
        return {
          principal,
          verifiedEmails: account.session.contacts.map(
            (contact) => contact.value,
          ),
        };
      }
      if (account?.kind === 'unavailable')
        throw new ProjectMembershipRefusal('unavailable');
      if (account && account.kind !== 'absent')
        throw new ProjectMembershipRefusal('forbidden');
      const principal = requestPrincipalForMembership(request);
      if (!principal) throw new ProjectMembershipRefusal('forbidden');
      return { principal, verifiedEmails: [] };
    },
    async operator() {
      if (
        !isRuntimeRequestPrincipalCurrent(
          request,
          context.environmentSecurityService,
        ) ||
        (getRuntimeAuthenticatedRequestPrincipal(request)?.authority !==
          'operator-credential' &&
          !isBoundRuntimeOwner(request))
      )
        throw new ProjectMembershipRefusal('forbidden');
    },
  });
  context.app.use('/api/tool-library/*', async (c, next) => {
    roomRequestPrincipals.set(
      c.req.raw,
      resolveOrchestrationRequestPrincipal(c),
    );
    await next();
  });
  context.app.route('/api/tool-library', createToolLibraryRoutes(toolLibrary));
  context.app.use('/api/projects/:slug/access', async (c, next) => {
    roomRequestPrincipals.set(
      c.req.raw,
      resolveOrchestrationRequestPrincipal(c),
    );
    await next();
  });
  // #3557: a person's own personal access tokens (see the module).
  context.app.route(
    '/api/access/tokens',
    createPersonalTokenRoutes(context.environmentSecurityService.devicePairing),
  );
  context.app.route(
    '/api/operator/accounts',
    createLocalAccountAdministrationRoutes(
      context.localAccounts,
      context.deploymentAuthentication,
      (request) => projectMembershipAuthority(request).operator(),
    ),
  );
  // #4305: the same operator authority as account administration above, so
  // any operator step-up added to that check applies here too.
  if (context.accountSharing && context.accountSharingPreview) {
    const accountSharingState = context.accountSharing;
    const sharingIngressByRequest = new WeakMap<Request, string | null>();
    context.app.route(
      '/api/operator/account-sharing',
      createAccountSharingRoutes({
        homeDirectory: context.configLoader.getProjectHomeDir(),
        consentChannel: context.consentChannel,
        requireOperator: (request) =>
          projectMembershipAuthority(request).operator(),
        state: accountSharingState,
        preview: context.accountSharingPreview,
        origins: async (c) => {
          if (!sharingIngressByRequest.has(c.req.raw)) {
            sharingIngressByRequest.set(
              c.req.raw,
              attestedBrowserVisibleHost({
                environment: c.env,
                header: (name) => c.req.header(name),
              }) ?? null,
            );
          }
          const configuredUiPort = Number(process.env.STATION_UI_PORT);
          const uiPort =
            Number.isInteger(configuredUiPort) &&
            configuredUiPort > 0 &&
            configuredUiPort <= 65535
              ? configuredUiPort
              : undefined;
          const detected = uiPort
            ? await publicIngressOriginResolver(uiPort, {
                ...process.env,
                STATION_UI_PORT: String(uiPort),
              }).resolve()
            : undefined;
          return accountSharingOriginOptions({
            allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '')
              .split(',')
              .map((origin) => origin.trim())
              .filter(Boolean),
            originPolicy,
            apiPort: context.port,
            uiPort,
            host: context.host,
            uiIngressAuthority:
              sharingIngressByRequest.get(c.req.raw) ?? undefined,
            tailscaleServeOrigins: detected ?? [],
          });
        },
        supervised: () => isSupervisedEnvironment(),
        requestHandoff: () =>
          requestSupervisorHandoff({
            timeoutMs: HANDOFF_DEFAULTS.parkTimeoutMs + 15_000,
          }),
        logger: context.logger,
      }),
    );
  }
  const telemetryOperatorAccounts = new WeakMap<Request, () => boolean>();
  const telemetryOperatorDevices = new WeakMap<Request, () => boolean>();
  const assertTelemetryCompanionOperatorLocalCurrent = (request: Request) => {
    const currentActorMayManage = () => {
      if (requestMayBeAnAgent(request)) return false;
      if (isOperatorInPersonNotAgent(request)) return true;
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return (
        principal?.authority === 'device-credential' &&
        principal.deviceKind === 'device' &&
        runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          {
            method: 'POST',
            path: '/api/operator/telemetry-companion/archive-preparations',
          },
        )
      );
    };
    if (
      !currentActorMayManage() ||
      !isRuntimeRequestPrincipalCurrent(
        request,
        context.environmentSecurityService,
      ) ||
      telemetryOperatorAccounts.get(request)?.() === false ||
      telemetryOperatorDevices.get(request)?.() === false
    )
      throw new ProjectMembershipRefusal('forbidden');
  };
  const requireTelemetryCompanionOperator = async (request: Request) => {
    if (!telemetryOperatorDevices.has(request)) {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      if (principal?.authority === 'device-credential') {
        const read = () => {
          const device = context.environmentSecurityService.identifyDevice(
            principal.credential,
          );
          return device
            ? JSON.stringify([
                device.id,
                device.principalBinding,
                context.environmentSecurityService.resolveGrantedScope(
                  principal.credential,
                ),
              ])
            : undefined;
        };
        const captured = read();
        telemetryOperatorDevices.set(
          request,
          () => captured !== undefined && read() === captured,
        );
      }
    }
    assertTelemetryCompanionOperatorLocalCurrent(request);
    const service = context.deploymentAuthentication?.service;
    const account = await service?.authenticate(request);
    if (
      account &&
      account.kind !== 'authenticated' &&
      account.kind !== 'absent'
    )
      throw new ProjectMembershipRefusal('forbidden');
    if (
      account?.kind === 'authenticated' &&
      !telemetryOperatorAccounts.has(request)
    )
      telemetryOperatorAccounts.set(
        request,
        service!.captureCurrentSession(request),
      );
    await projectMembershipAuthority(request).operator();
    assertTelemetryCompanionOperatorLocalCurrent(request);
  };
  context.app.route(
    '/api/operator/telemetry-companion',
    createTelemetryIncidentLinkRoutes({
      store: new TelemetryIncidentLinks(
        context.configLoader.getProjectHomeDir(),
      ),
      requireOperator: requireTelemetryCompanionOperator,
      capture: (request, window) =>
        captureTelemetryCompanionIncidentLinkScope(
          context.configLoader.getProjectHomeDir(),
          window,
          () => requireTelemetryCompanionOperator(request),
          request.signal,
        ),
    }),
  );
  context.app.route(
    '/api/operator/telemetry-companion',
    createTelemetryCompanionRoutes({
      assertOperatorLocalCurrent: assertTelemetryCompanionOperatorLocalCurrent,
      privateUsagePreparation: async (request, requestId, fingerprint) => {
        const captureTarget = (
          assertPerson: import('../../analytics/private-usage-client.js').PrivateUsageAuthorityProbe,
        ) =>
          captureTelemetryCompanionPrivateUsageTarget(
            context.configLoader.getProjectHomeDir(),
            assertPerson,
            Object.assign(() => requireTelemetryCompanionOperator(request), {
              assertLocalCurrent: () =>
                assertTelemetryCompanionOperatorLocalCurrent(request),
            }),
            request.signal,
          );
        if (fingerprint !== undefined)
          return analyticsRecipients.prepareStorage(
            requestId,
            fingerprint,
            captureTarget,
          );
        return analyticsRecipients.reviewStoragePreparation(
          requestId,
          captureTarget,
        );
      },
      requireOperator: requireTelemetryCompanionOperator,
      productTrends: (request, window) =>
        readTelemetryCompanionProductTrends(
          context.configLoader.getProjectHomeDir(),
          window,
          () => requireTelemetryCompanionOperator(request),
          request.signal,
        ),
      productIncidents: (request, window) =>
        readTelemetryCompanionProductIncidents(
          context.configLoader.getProjectHomeDir(),
          window,
          () => requireTelemetryCompanionOperator(request),
          request.signal,
        ),
      managedState: (request) =>
        readTelemetryCompanionManagedState(
          context.configLoader.getProjectHomeDir(),
          () => requireTelemetryCompanionOperator(request),
        ),
      control: (request, installationId, operationId, action) =>
        controlTelemetryCompanion(
          context.configLoader.getProjectHomeDir(),
          installationId,
          {
            operationId,
            action,
            requireOperator: () => requireTelemetryCompanionOperator(request),
            signal: request.signal,
          },
        ),
      action: (installationId, operationId) =>
        readTelemetryCompanionAction(
          context.configLoader.getProjectHomeDir(),
          installationId,
          operationId,
        ),
      install: (request, installationId, preparationId) =>
        installTelemetryCompanion(resolveThisServerProvenance(), {
          home: context.configLoader.getProjectHomeDir(),
          installationId,
          preparationId,
          requireOperator: () => requireTelemetryCompanionOperator(request),
          signal: request.signal,
        }),
      installation: (installationId) =>
        readTelemetryCompanionInstallation(
          context.configLoader.getProjectHomeDir(),
          installationId,
        ),
      prerequisites: (includeArtifactEvidence) =>
        readTelemetryCompanionPrerequisites(
          includeArtifactEvidence ? resolveThisServerProvenance() : undefined,
        ),
      prepareArchive: (request, operationId) =>
        prepareTelemetryCompanionArchive(resolveThisServerProvenance(), {
          home: context.configLoader.getProjectHomeDir(),
          operationId,
          requireOperator: () => requireTelemetryCompanionOperator(request),
          signal: request.signal,
        }),
      archivePreparation: (operationId) =>
        readTelemetryCompanionArchivePreparation(
          context.configLoader.getProjectHomeDir(),
          operationId,
        ),
      preparationState: async (request) => ({
        ...(await readTelemetryCompanionPreparationState(
          context.configLoader.getProjectHomeDir(),
        )),
        supported: process.platform !== 'win32',
        mayPrepare: runtimeRequestPrincipalMayAccessHttpRoute(
          request,
          context.environmentSecurityService,
          {
            method: 'POST',
            path: '/api/operator/telemetry-companion/archive-preparations',
          },
        ),
      }),
    }),
  );
  context.app.use('/api/projects/:slug/access/*', async (c, next) => {
    roomRequestPrincipals.set(
      c.req.raw,
      resolveOrchestrationRequestPrincipal(c),
    );
    await next();
  });
  const mayPostProjectSharingEnable = (request: Request, slug: string) => {
    const route = {
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(slug)}/access/enable`,
    };
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    const binding =
      principal?.authority === 'device-credential'
        ? context.environmentSecurityService.identifyDevice(
            principal.credential,
          )?.principalBinding
        : undefined;
    return (
      runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        context.environmentSecurityService,
        route,
      ) &&
      (!(binding && 'kind' in binding && binding.kind === 'account') ||
        accountBoundProjectRouteMayPass(route.method, route.path))
    );
  };
  context.app.route(
    '/api/projects',
    createProjectMembershipRoutes(
      context.projectMembership,
      projectMembershipAuthority,
      context.deploymentAuthentication?.publicOrigin,
      // #4306: an operator passkey session enables sharing remotely, one
      // fresh consent-origin passkey confirmation per enable.
      createProjectSharingStepUp({
        membership: context.projectMembership,
        authority: projectMembershipAuthority,
        consentChannel: context.consentChannel,
        operatorSessions: context.operatorSessions,
        isPrincipalCurrent: (request) =>
          isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          ),
        mayPostEnable: mayPostProjectSharingEnable,
        logger: context.logger,
      }),
      mayPostProjectSharingEnable,
    ),
  );
  // #90 Browser pane: personal hosts only (same gate as the device routes),
  // and every request is authorized per Project (operator or Project admin).
  if (isPersonalHost) {
    // Media routes also need the previews, bound only on a personal host.
    if (localMediaPreviews) {
      context.app.route(
        '/api/media-tools',
        createMediaToolsRoutes({
          tools: mediaTools,
          preview: localMediaPreviews.mediaToolsPreview,
          authorizeOperator: createBrowserOperatorAuthorizer({
            operator: (request) =>
              projectMembershipAuthority(request).operator(),
          }),
          isRequestPrincipalCurrent,
        }),
      );
      context.app.route(
        '/api/transcription',
        createTranscriptionRoutes({
          transcriber: context.walkthroughImportDependencies.transcriber,
          preview: localMediaPreviews.localSpeechPreview,
          isRequestPrincipalCurrent,
        }),
      );
    }
    const browserMembership = context.projectMembership;
    const browserAccess = {
      operator: (request: Request) =>
        projectMembershipAuthority(request).operator(),
      operatorDeviceMayView: admitOperatorDeviceView,
      authority: projectMembershipAuthority,
      ...(browserMembership ? { membership: browserMembership } : {}),
    };
    const authorizeBrowserProject =
      createBrowserProjectAuthorizer(browserAccess);
    browserProjectAuthorizer = authorizeBrowserProject;
    const browserArtifactsPreview = context.featurePreviews.bind({
      id: 'browser-artifacts',
      label: 'Browser artifacts',
      description:
        'Try Browser annotations, recording and network diagnostics.',
    });
    const browserArtifactsEnabled = () =>
      browserArtifactsPreview.select({
        enabled: () => true,
        disabled: () => false,
      });
    const recordingLimiter = new RecordingLimiter();
    browserService = createBrowserService({
      stationHome: context.configLoader.getProjectHomeDir(),
      experienceEnabled: browserExperienceEnabled,
      projectExists: (projectId) =>
        context.projectService
          .listProjects()
          .some((project) => project.id === projectId),
      serverPort: context.port,
      consentPort: configuredConsentPort(),
      configuredOrigins: allowedOrigins,
      networkPreviewEnabled: browserArtifactsEnabled,
      recordingResolver: context.walkthroughImportDependencies.resolver,
      recordingLimiter,
      // #1970: the managed device hub and its helpers, read live.
      // #1973: every SSH device host's local forward and host hub port too.
      // #6019: and the pinned local listener, whose port is chosen at bind.
      extraListenerPorts: () => [
        ...(deviceToolchainService?.listeningPorts() ?? []),
        ...(deviceHostRegistry?.listeningPorts() ?? []),
        ...[pinnedHostListenerFor(context.configLoader).port()].filter(
          (port): port is number => port !== undefined,
        ),
      ],
      ...(liveSurfaceRegistry
        ? {
            liveSurfaces: {
              registry: liveSurfaceRegistry,
              authorizeProject: authorizeBrowserProject,
            },
          }
        : {}),
    });
    const requestMayBeAgent = (request: Request) =>
      mayBeAgentRequest(request, (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      );
    let humanTaskClip: BrowserHumanTaskClip | undefined;
    context.app.use(
      '/api/browser/sessions/:browserSessionId/chat',
      bindConversationReadAuthority,
    );
    context.app.use('/api/browser/*', async (c, next) => {
      roomRequestPrincipals.set(
        c.req.raw,
        resolveOrchestrationRequestPrincipal(c),
      );
      await next();
    });
    /** The person behind a request, never an agent, and who sizes the page. */
    const browserPersonAndPanes = (c: Context) => {
      const caller = resolveLiveSurfaceHumanCaller?.(c);
      const panes = browserService?.fit;
      if (
        !caller ||
        !panes ||
        mayBeAgentRequest(c.req.raw, (credential) =>
          context.environmentSecurityService.identifyDevice(credential),
        )
      )
        throw new BrowserSessionError(
          'control-refused',
          'Browser control is unavailable.',
        );
      return { caller, panes };
    };
    context.app.route(
      '/api/browser',
      createBrowserRoutes({
        registry: browserService.registry,
        browserExperienceEnabled,
        chatFor: async (request, chat) => {
          const conversationId = conversationIdForResolution(chat) ?? chat;
          return (await canReadConversation(request, conversationId))
            ? conversationId
            : undefined;
        },
        withHumanControl: async (c, browserSessionId, operation) => {
          const caller = resolveLiveSurfaceHumanCaller?.(c);
          const surfaceId = browserService?.surfaceIdFor(browserSessionId);
          const entry = surfaceId
            ? liveSurfaceRegistry?.get(surfaceId)
            : undefined;
          if (!caller || !entry || !surfaceId || requestMayBeAgent(c.req.raw))
            throw new BrowserSessionError(
              'control-refused',
              'Browser control is unavailable.',
            );
          return withBrowserHumanControl(
            {
              entry,
              human: { kind: 'human', ...caller },
              request: c.req.raw,
              current: () =>
                browserExperienceEnabled() &&
                isRequestPrincipalCurrent(c.req.raw) &&
                browserService?.surfaceIdFor(browserSessionId) === surfaceId,
            },
            operation,
          );
        },
        chooseViewport: async (c, browserSessionId, choice) => {
          const { caller, panes } = browserPersonAndPanes(c);
          await panes.choose(
            browserSessionId,
            caller,
            choice.viewport,
            choice.actor,
            choice.allowed,
            choice.generation,
          );
        },
        fitPane: async (c, browserSessionId, said) => {
          const { caller, panes } = browserPersonAndPanes(c);
          const viewer = { ...caller, pane: said.pane };
          if ('closed' in said) {
            panes.closed(browserSessionId, viewer);
            return;
          }
          const { actor, allowed, intent } = said;
          await panes.report(
            browserSessionId,
            viewer,
            said.viewport,
            actor,
            allowed,
            intent === 'using',
          );
          if (intent === 'fit')
            await panes.fitNow(browserSessionId, viewer, actor, allowed);
          if (intent === 'opened')
            await panes.fitOpened(browserSessionId, viewer, actor, allowed);
        },
        followedPaneFor: (browserSessionId) =>
          browserService?.fit?.followedPane(browserSessionId),
        acquisition: browserService.acquisition,
        surfaceIdFor: browserService.surfaceIdFor,
        pendingDialogFor: browserService.pendingDialogFor,
        answerDialog: browserService.answerDialog,
        consoleFor: browserService.consoleFor,
        networkFor: browserService.networkFor,
        networkPreviewEnabled: browserArtifactsEnabled,
        humanRecordings: browserService.humanRecordings,
        recordingAdmissionKey: (c) =>
          resolveLiveSurfaceHumanCaller?.(c)?.principal,
        prepareHumanTaskClip: (request, conversationId, browser) =>
          humanTaskClip?.prepare(request, conversationId, browser) ??
          Promise.resolve({ kind: 'none' }),
        authorizeProject: authorizeBrowserProject,
        authorizeOperator: createBrowserOperatorAuthorizer(browserAccess),
        localTargets: browserService.localTargets,
        projectSettings: browserService.projectSettings,
        // Station's internal principal (every station-control child), an
        // agent-tool marker, or a delegation device may be an agent: none of
        // them may change a permission that constrains agents (D4).
        isAgentRequest: requestMayBeAgent,
        // S4: the pane's routes are for people; Station's internal token
        // (home possession, readable by any same-user process) is refused.
        isStationInternalRequest,
        listeners: browserService.listeners,
        suggestLocalTargets: async (project) => {
          const service = browserService!;
          return suggestLocalTargets(
            await service.portScanner.scan(),
            {
              workspaceRoot: project.workspaceRoot,
              registered: service.localTargets.list(project.id),
            },
            service.listeners(),
          );
        },
        resolveProject: (slug) => {
          const project = context.projectService
            .listProjects()
            .find((candidate) => candidate.slug === slug);
          if (!project) return undefined;
          const config = context.projectService.getProject(slug);
          return {
            id: project.id,
            slug: project.slug,
            ...(config?.workingDirectory
              ? { workspaceRoot: expandTilde(config.workingDirectory) }
              : {}),
          };
        },
        mayDriveBrowser: (request) =>
          runtimeRequestPrincipalMayAccessHttpRoute(
            request,
            context.environmentSecurityService,
            {
              method: 'POST',
              path: '/api/browser/sessions',
            },
          ),
        isRequestPrincipalCurrent,
      }),
    );
    // #90 #122/#123 browser tools: the REST side of the station-control
    // browser_* tools. The caller is re-derived from the forwarded
    // credential on every request; D5 runs on the principal Station
    // recorded for that session, never on the internal token's own standing.
    const browserMembershipService = context.projectMembership;
    const browserAutomation = new BrowserAutomation({
      sessions: browserService.registry,
      surfaces: liveSurfaceRegistry ?? { get: () => undefined },
      surfaceIdFor: browserService.surfaceIdFor,
      networkFor: browserService.networkFor,
      networkPreviewEnabled: browserArtifactsEnabled,
      agentActionsEnabled: browserExperienceEnabled,
      dialogWaitingForPerson: (browserSessionId) =>
        browserService?.pendingDialogFor(browserSessionId) !== undefined,
      personPane: (browserSessionId) =>
        browserService?.fit?.newestPane(browserSessionId),
      settings: browserService.projectSettings,
      locatorEngine: loadLocatorEngineInstallExpression,
    });
    const captureRuntime = projectTaskRoomRuntime;
    const captureRegistry = browserService.registry;
    const captureProjectIdFor = (identity: string) =>
      localProjectIdFor(context.projectService, identity);
    const captureForbiddenRoots = () => [
      ...context.projectService.listProjects().flatMap((project) => {
        const dir = context.projectService.getProject(
          project.slug,
        )?.workingDirectory;
        return dir ? [resolve(expandTilde(dir))] : [];
      }),
      ...context.taskGraphService.listWorkspaceRoots(),
    ];
    const taskCaptures = taskCaptureService;
    const taskWalkthroughs =
      taskCaptures && liveSurfaceRegistry && localMediaPreviews
        ? new TaskWalkthroughStore({
            homeDir: context.configLoader.getProjectHomeDir(),
            files: () =>
              new ProjectFileTransactions(
                context.configLoader.getProjectHomeDir(),
              ),
            projectSlugFor: (identity) => {
              const localId = captureProjectIdFor(identity);
              return context.projectService
                .listProjects()
                .find((project) => project.id === localId)?.slug;
            },
            forbiddenRoots: captureForbiddenRoots,
          })
        : undefined;
    if (
      taskCaptures &&
      taskWalkthroughs &&
      captureRuntime &&
      localMediaPreviews
    ) {
      humanTaskClip = new BrowserHumanTaskClip({
        runtime: captureRuntime,
        captures: taskCaptures,
        store: taskWalkthroughs,
        preview: localMediaPreviews.walkthroughsPreview,
        localProjectIdFor: captureProjectIdFor,
        isCurrent: isRequestPrincipalCurrent,
      });
    }
    taskRecordings =
      taskCaptures &&
      taskWalkthroughs &&
      liveSurfaceRegistry &&
      localMediaPreviews
        ? new TaskBrowserRecording({
            captures: taskCaptures,
            registry: captureRegistry,
            surfaces: liveSurfaceRegistry,
            surfaceIdFor: browserService.surfaceIdFor,
            resolver: context.walkthroughImportDependencies.resolver,
            preview: localMediaPreviews.walkthroughsPreview,
            store: taskWalkthroughs,
            limiter: recordingLimiter,
          })
        : undefined;
    const deviceRecordings =
      taskRecordings && liveSurfaceRegistry
        ? new TaskDeviceRecording(taskRecordings)
        : undefined;
    if (deviceRecordings && taskRecordings)
      taskRecordings.onDispose(() => deviceRecordings.dispose());
    if (taskCaptures && captureRuntime)
      context.app.route(
        '/api/tasks',
        createTaskReviewCaptureRoutes({
          isAgentRequest: requestMayBeAgent,
          localProjectIdFor: captureProjectIdFor,
          logger: context.logger,
          runtime: captureRuntime,
          captures: taskCaptures,
          ...(deviceRecordings && liveSurfaceRegistry && localMediaPreviews
            ? {
                deviceRecordings: {
                  manager: deviceRecordings,
                  surfaces: liveSurfaceRegistry,
                  enabled: deviceLoopEnabled,
                  walkthroughPreview: localMediaPreviews.walkthroughsPreview,
                },
              }
            : {}),
          ...(deviceSessions && localDeviceHost && deviceHostRegistry
            ? {
                devices: new TaskDeviceCapture({
                  captures: taskCaptures,
                  access: deviceAccess,
                  hostIds: () => [
                    'local',
                    ...deviceHostRegistry!
                      .summaries()
                      .map((host) => host.hostId),
                  ],
                  host: (id) => {
                    if (id === 'local')
                      return localDeviceHost && deviceSessions
                        ? {
                            host: localDeviceHost,
                            sessions: deviceSessions,
                            ...(localDeviceTools
                              ? { tools: localDeviceTools }
                              : {}),
                          }
                        : undefined;
                    const remote = remoteDeviceHosts?.get(id);
                    return remote?.sessions
                      ? {
                          host: remote.host,
                          sessions: remote.sessions,
                          ...(remote.tools ? { tools: remote.tools } : {}),
                        }
                      : undefined;
                  },
                  hostRevision: (id) =>
                    id === 'local'
                      ? 0
                      : deviceHostRegistry?.has(id)
                        ? deviceHostRegistry.generation(id)
                        : undefined,
                  projectMatches: (request, identity) => {
                    const values = new URL(request.url).searchParams.getAll(
                      'projectSlug',
                    );
                    if (values.length !== 1) return false;
                    const project = context.projectService
                      .listProjects()
                      .find((candidate) => candidate.slug === values[0]);
                    return (
                      !!project &&
                      localProjectIdFor(context.projectService, identity) ===
                        project.id
                    );
                  },
                  requestCurrent: isRequestPrincipalCurrent,
                }),
              }
            : {}),
          ...(taskWalkthroughs && localMediaPreviews
            ? {
                walkthroughs: {
                  store: taskWalkthroughs,
                  preview: localMediaPreviews.walkthroughsPreview,
                },
              }
            : {}),
          registry: captureRegistry,
          authorizeProject: authorizeBrowserProject,
          isStationInternalRequest,
          isRequestPrincipalCurrent,
        }),
      );
    const browserAcquisition = browserService.acquisition;
    context.app.route(
      '/api/browser-agent',
      createBrowserAgentRoutes({
        isInternalRequest: isStationInternalRequest,
        resolveCaller: (request) =>
          resolveStationControlCallerForRequest(
            request,
            resolveStationControlCallerRecord,
          ),
        authorizePrincipal: createBrowserPrincipalAuthorizer({
          // On a personal host the operator is the local operator principal.
          isOperatorPrincipal: (principalId) =>
            principalId === LOCAL_OPERATOR_PRINCIPAL_ID,
          ...(browserMembershipService
            ? {
                membership: {
                  admissionsForResolvedPrincipal: (principalId: string) =>
                    browserMembershipService.admissionsForResolvedPrincipal(
                      principalId,
                    ),
                },
              }
            : {}),
        }),
        automation: browserAutomation,
        ...(taskCaptures && captureRuntime
          ? {
              taskCapture: {
                logger: context.logger,
                localProjectIdFor: captureProjectIdFor,
                runtime: captureRuntime,
                captures: taskCaptures,
                ...(taskRecordings ? { recordings: taskRecordings } : {}),
                registry: captureRegistry,
              },
            }
          : {}),
        settings: browserService.projectSettings,
        browserReady: () => {
          const state = browserAcquisition.status().state;
          return state === 'found-system' || state === 'downloaded';
        },
        projectSlug: (projectId) =>
          context.projectService
            .listProjects()
            .find((candidate) => candidate.id === projectId)?.slug,
        surfaceIdFor: browserService.surfaceIdFor,
      }),
    );
    // #1970: toolchain status/installs, device shares and the device hub
    // proxy, authorized per D5/D12 (operator, or an admin of a Project the
    // device is shared with).
    context.app.route(
      '/api/mobile-devices',
      createDeviceToolchainRoutes({
        ...(deviceLab ? { lab: deviceLab } : {}),
        service: deviceToolchainService!,
        ...(accessProposals ? { accessProposals, accessProposalsEnabled } : {}),
        access: deviceShareAccess!,
        shares: deviceShareStore!,
        ...(deviceHostRegistry
          ? {
              remoteHubs: {
                has: (hostId: string) => deviceHostRegistry!.has(hostId),
                ensureHub: (hostId: string) =>
                  deviceHostRegistry!.ensureHub(hostId),
              },
            }
          : {}),
        listProjects: () =>
          context.projectService
            .listProjects()
            .map((project) => ({ id: project.id, slug: project.slug })),
        isRequestPrincipalCurrent,
      }),
    );
  }
  const contributionResolution = buildProjectResolutionRouteDeps(context);
  function canonicalTaskSourceMayRead(request: Request, id: string): boolean {
    if (
      !isRequestPrincipalCurrent(request) ||
      !runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        context.environmentSecurityService,
        { method: 'GET', path: `/api/tasks/${encodeURIComponent(id)}` },
      )
    )
      return false;
    const personId =
      roomRequestPrincipals.get(request)?.id ??
      conversationReadAuthorityForRequest(request).userId;
    if (!personId) return false;
    if (!heldToRoles(personId) || isOperatorInPersonNotAgent(request))
      return true;
    return taskMemberAdmission.admit(request, id, 'view') !== undefined;
  }

  const canManageProjectContribution = (request: Request) =>
    isBoundRuntimeOwner(request) &&
    isOperatorInPersonNotAgent(request) &&
    isRequestPrincipalCurrent(request) &&
    !isHostedTenantExecutionRequired() &&
    !isPrincipalScopedAgentRequest(request);
  context.app.route(
    '/api/project-contributions',
    createProjectContributionRoutes(receiverContributionServiceFor(), {
      capacity: () =>
        hostSettings
          ? context.featurePreviews.stationFleet.select({
              enabled: () => context.orchestrationEventStore?.runnerCapacity,
              disabled: () => undefined,
            })
          : undefined,
      reviewEnabled: () =>
        !hostedTenantRegistry &&
        context.featurePreviews.stationFleet.select({
          enabled: () => true,
          disabled: () => false,
        }),
      canManage: canManageProjectContribution,
      canQuery: (request) => {
        return delegationContributionQueryAuthorized(request, {
          current: isRequestPrincipalCurrent,
          identify: (credential) =>
            context.environmentSecurityService.identifyDevice(credential),
        });
      },
    }),
  );
  const sharedTasks = context.projectSharedTasks
    ? new ProjectSharedTaskService({
        store: context.projectSharedTasks,
        withTaskReadFence: (operation) =>
          context.taskGraphService.withTaskReadFence(operation),
        readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
        projectCandidates: (identity) =>
          context.projectService
            .listProjects()
            .filter(
              (project) => project.id === identity || project.slug === identity,
            )
            .map((project) => ({ id: project.id, slug: project.slug })),
      })
    : undefined;
  if (context.projectMembership && sharedTasks && projectTaskRoomRuntime) {
    const sharedAuthority = (request: Request) => {
      const membership = projectMembershipAuthority(request);
      return {
        current: async () => ({
          principalId: (await membership.current()).principal.id,
        }),
        operator: () => membership.operator(),
        administration: (slug: string) =>
          context.projectMembership!.administration(slug, membership),
        requireProjectRead: (
          scope: import('@kontourai/station-contracts/project-membership').ProjectMembershipScope,
        ) =>
          context.projectMembership!.requireProjectScopeRead(scope, membership),
      };
    };
    const primeSharedTaskPrincipal = async (
      c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
      next: () => Promise<void>,
    ) => {
      roomRequestPrincipals.set(
        c.req.raw,
        resolveOrchestrationRequestPrincipal(c),
      );
      await next();
    };
    context.app.use(
      '/api/projects/:slug/shared-work',
      primeSharedTaskPrincipal,
    );
    context.app.use(
      '/api/projects/:slug/shared-work/*',
      primeSharedTaskPrincipal,
    );
    let presence: ReturnType<typeof createSharedTaskPresence> | undefined;
    if (
      context.deploymentAuthentication &&
      !isHostedTenantExecutionRequired()
    ) {
      const preview = context.featurePreviews.bind({
        id: 'shared-task-presence',
        label: 'Shared Task presence',
        description:
          'Let guests choose to show when they are here. Other members see a participant label while the Task is open.',
      });
      const host = createSharedTaskPresence({
        enabled: () =>
          !isHostedTenantExecutionRequired() &&
          preview.select({ enabled: () => true, disabled: () => false }),
        generation: () =>
          context.featurePreviews.generation('shared-task-presence'),
        owners: {
          accounts: context.deploymentAuthentication.service,
          pairing: context.environmentSecurityService.devicePairing,
        },
        access: taskMemberAdmission,
        mayAccess: (request, method, slug, taskId) =>
          runtimeRequestPrincipalMayAccessHttpRoute(
            request,
            context.environmentSecurityService,
            {
              method,
              path: `/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(taskId)}/presence`,
            },
          ),
      });
      const unsubscribe = context.featurePreviews.subscribe((id) => {
        if (id === 'shared-task-presence') host.refresh();
      });
      const leave = context.projectMembership.subscribe(() => host.refresh());
      registerConversationDeliveryShutdown(context.orchestrationService, {
        name: 'sharedTaskPresence',
        stop() {
          unsubscribe();
          leave();
          host.stop();
        },
        idle: async () => {},
      });
      presence = host;
    }
    context.app.route(
      '/api/projects',
      createProjectSharedTaskRoutes({
        presence,
        service: sharedTasks,
        room: projectTaskRoomRuntime,
        scope: (request, slug) =>
          context.projectMembership!.requireProjectRead(
            slug,
            projectMembershipAuthority(request),
          ),
        authority: async (request) => sharedAuthority(request),
      }),
    );
  }
  // #3586: a member caller reads Projects through its membership; a request
  // that is no caller at all is refused; anyone else keeps operator rules
  // (`undefined`). The rule is `accountMemberCaller`'s.
  const projectMemberCaller = async (request: Request) => {
    const member = asMainCaller(await memberCallerForRequest(request));
    if (member?.kind === 'none')
      throw new ProjectMembershipRefusal('forbidden');
    return member;
  };
  const authenticatedProjectMember = async (request: Request) => {
    if (!(await projectMemberCaller(request))) return undefined;
    if (!context.projectMembership)
      throw new ProjectMembershipRefusal('forbidden');
    return projectMembershipAuthority(request);
  };
  const readableProjectAdmissions = async (request: Request) => {
    const authority = await authenticatedProjectMember(request);
    return authority
      ? context.projectMembership!.readableProjectAdmissions(authority)
      : undefined;
  };
  // The one answer to "which Projects may this caller read", for every list
  // that spans Projects: a member's own, none for a refused caller, all of
  // them under operator rules.
  const readableProjectsForRequest = async (request: Request) => {
    try {
      const admissions = await readableProjectAdmissions(request);
      const projects = context.projectService.listProjects();
      if (!admissions) return projects;
      const admittedSlugs = new Map(
        admissions.map(({ scope }) => [
          scope.localProjectId,
          scope.localProjectSlug,
        ]),
      );
      return projects.filter(({ id, slug }) => admittedSlugs.get(id) === slug);
    } catch (error) {
      if (error instanceof ProjectMembershipRefusal) return [];
      throw error;
    }
  };
  // #5065: Project memory, the owner's until multiplayer Projects decide
  // its audience. Every leaf requires the Station operator.
  if (context.projectCoordination) {
    const projectCoordination = context.projectCoordination;
    const primeMemoryPrincipal = async (
      c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
      next: () => Promise<void>,
    ) => {
      roomRequestPrincipals.set(
        c.req.raw,
        resolveOrchestrationRequestPrincipal(c),
      );
      await next();
    };
    context.app.use('/api/projects/:slug/memory', primeMemoryPrincipal);
    context.app.use('/api/projects/:slug/memory/*', primeMemoryPrincipal);
    context.app.route(
      '/api/projects',
      createProjectMemoryRoutes({
        enabled: projectCoordination.enabled,
        memory: projectCoordination.memory,
        projectExists: (slug) =>
          context.projectService
            .listProjects()
            .some((project) => project.slug === slug),
        authorize: async (request) => {
          if (isStationInternalRequest(request)) return undefined;
          try {
            await projectMembershipAuthority(request).operator();
            return { kind: 'person' as const, label: 'Project owner' };
          } catch {
            return undefined;
          }
        },
      }),
    );
  }
  if (context.learningReview) {
    const learning = context.learningReview;
    const primeLearningPrincipal = async (
      c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
      next: () => Promise<void>,
    ) => {
      roomRequestPrincipals.set(
        c.req.raw,
        resolveOrchestrationRequestPrincipal(c),
      );
      await next();
    };
    context.app.use('/api/projects/:slug/learning', primeLearningPrincipal);
    context.app.use('/api/projects/:slug/learning/*', primeLearningPrincipal);
    context.app.route(
      '/api/projects',
      createProjectLearningReviewRoutes({
        enabled: learning.enabled,
        authorize: async (request, slug, action) => {
          const caller = getRuntimeAuthenticatedRequestPrincipal(request);
          if (
            isStationInternalRequest(request) ||
            isPrincipalScopedAgentRequest(request) ||
            (caller?.authority === 'device-credential' &&
              isPersonalTokenSecret(caller.credential))
          )
            return undefined;
          const project = context.projectService
            .listProjects()
            .find((project) => project.slug === slug);
          if (!project) return undefined;
          const authority = projectMembershipAuthority(request);
          try {
            const principal = (await authority.current()).principal;
            const actor = principal.id;
            const member = action === 'published' && heldToRoles(actor);
            if (principal.kind !== 'human') return undefined;
            const checkReader = async () => {
              if (member) {
                const scope =
                  await context.projectMembership?.requireProjectRead(
                    slug,
                    authority,
                  );
                if (scope?.localProjectId !== project.id)
                  throw new ProjectMembershipRefusal('forbidden');
              } else await authority.operator();
              if ((await authority.current()).principal.id !== actor)
                throw new ProjectMembershipRefusal('forbidden');
            };
            await checkReader();
            const access = learning.forProject(
              project.id,
              actor,
              () => {
                if (
                  request.signal.aborted ||
                  !isRequestPrincipalCurrent(request) ||
                  context.projectService
                    .listProjects()
                    .find((entry) => entry.slug === slug)?.id !== project.id
                )
                  throw new ProjectMembershipRefusal('forbidden');
              },
              !member,
              checkReader,
              action === 'published',
            );
            return {
              scope: { kind: 'project' as const, id: project.id },
              service: access.service,
              published: access.published,
              isCurrent: async () => {
                try {
                  await checkReader();
                  access.assertCurrent();
                  return true;
                } catch {
                  return false;
                }
              },
            };
          } catch (error) {
            if (error instanceof ProjectMembershipRefusal) return undefined;
            throw error;
          }
        },
      }),
    );
  }
  if (context.projectWorkingConfiguration) {
    const working = context.projectWorkingConfiguration;
    context.app.use(
      '/api/projects/:slug/working-configuration',
      async (c, next) => {
        roomRequestPrincipals.set(
          c.req.raw,
          resolveOrchestrationRequestPrincipal(c),
        );
        await next();
      },
    );
    context.app.route(
      '/api/projects',
      createProjectWorkingConfigurationRoutes({
        service: working.service,
        authorize: async (request, slug) => {
          if (isStationInternalRequest(request)) return undefined;
          const project = context.projectService
            .listProjects()
            .find((entry) => entry.slug === slug);
          if (!project) return undefined;
          const authority = projectMembershipAuthority(request);
          try {
            await authority.operator();
            const actor = await authority.current();
            return {
              projectId: project.id,
              actorId: actor.principal.id,
              isCurrent: async () => {
                if (
                  context.projectService
                    .listProjects()
                    .find((entry) => entry.slug === slug)?.id !== project.id
                )
                  return false;
                try {
                  await authority.operator();
                  return (
                    (await authority.current()).principal.id ===
                      actor.principal.id &&
                    context.projectService
                      .listProjects()
                      .find((entry) => entry.slug === slug)?.id === project.id
                  );
                } catch {
                  return false;
                }
              },
            };
          } catch (error) {
            if (error instanceof ProjectMembershipRefusal) return undefined;
            throw error;
          }
        },
      }),
    );
  }

  // #6582: what a Project's factory.yaml declares, read only on request.
  // Personal Stations only: it reads the host checkout. Bound at composition
  // so the preview is offered before it is enabled; the route selects first.
  if (!isHostedTenantExecutionRequired()) {
    const openFactoryReader = createProjectOpenFactoryReader();
    const openFactoryResolver =
      contributionResolution.resolver as ProjectResourceResolver;
    const projectIdFor = (slug: string) =>
      context.projectService.listProjects().find((entry) => entry.slug === slug)
        ?.id;
    context.app.use(
      '/api/projects/:slug/open-factory',
      primeRoomRequestPrincipal,
    );
    context.app.route(
      '/api/projects',
      createProjectOpenFactoryRoutes({
        preview: context.featurePreviews.bind({
          id: 'open-factory-inspection',
          label: 'Open Factory inspection',
          description:
            "Show what a Project's factory.yaml declares in its settings: workers, workflow, triggers and requested access. Station reads it only when asked and never runs it.",
        }),
        authorize: async (request, slug) => {
          if (isStationInternalRequest(request)) return undefined;
          const projectId = projectIdFor(slug);
          if (!projectId) return undefined;
          const authority = projectMembershipAuthority(request);
          try {
            await authority.operator();
            const actor = await authority.current();
            return {
              projectId,
              isCurrent: async () => {
                if (projectIdFor(slug) !== projectId) return false;
                try {
                  await authority.operator();
                  return (
                    (await authority.current()).principal.id ===
                    actor.principal.id
                  );
                } catch {
                  return false;
                }
              },
            };
          } catch (error) {
            if (error instanceof ProjectMembershipRefusal) return undefined;
            throw error;
          }
        },
        // The verified execution root, as a start would resolve it. A
        // Project that could not start here has no checkout to inspect.
        resolveCheckoutRoot: async (slug) => {
          try {
            return await openFactoryResolver.resolveProjectExecutionRoot(slug);
          } catch {
            return undefined;
          }
        },
        read: (projectId, root) => openFactoryReader.read(projectId, root),
      }),
    );
  }

  // #5067: the Project Library. Personal Stations only: uploads live in the
  // Station home, and Task outputs are a personal-home store.
  const projectLibrary = composeProjectLibraryDeps({
    hosted: isHostedTenantExecutionRequired(),
    homeDir: context.configLoader.getProjectHomeDir(),
    outputs: taskOutputs,
    readTask: (taskId) => context.taskGraphService.readTask(taskId),
    isInternalRequest: isStationInternalRequest,
    isOperatorOwnerId,
    projectById: (projectId) => {
      const project = context.projectService
        .listProjects()
        .find((entry) => entry.id === projectId);
      return project ? { id: project.id, slug: project.slug } : undefined;
    },
    authorize: async (request, slug) => {
      const projectIdFor = () =>
        context.projectService
          .listProjects()
          .find((entry) => entry.slug === slug)?.id;
      const projectId = projectIdFor();
      if (!projectId) return undefined;
      const authority = projectMembershipAuthority(request);
      try {
        await authority.operator();
        const actor = await authority.current();
        return {
          project: { id: projectId, slug },
          isCurrent: async () => {
            if (request.signal.aborted || projectIdFor() !== projectId)
              return false;
            try {
              await authority.operator();
              return (
                (await authority.current()).principal.id ===
                  actor.principal.id && isRequestPrincipalCurrent(request)
              );
            } catch {
              return false;
            }
          },
        };
      } catch (error) {
        if (error instanceof ProjectMembershipRefusal) return undefined;
        throw error;
      }
    },
  });
  if (projectLibrary) {
    context.app.use('/api/projects/:slug/library', primeRoomRequestPrincipal);
    context.app.use('/api/projects/:slug/library/*', primeRoomRequestPrincipal);
    context.app.route(
      '/api/projects',
      createProjectLibraryRoutes(projectLibrary.project),
    );
    context.app.route(
      '/api/orchestration',
      createSessionProjectLibraryRoutes(projectLibrary.session),
    );
  }

  /**
   * #2377 slice B: whether a station-control agent request may take
   * `action` in the Project named by `projectRef` (its id or slug), for a
   * surface outside the Project routes (the Task board). The same rule as
   * `authenticatedProjectMember`: an agent acting for an account principal
   * holds exactly that principal's membership; any other owner is
   * unrestricted, as in its own requests. Any other request: allowed here.
   */
  const memberHoldsInProject = (
    principalId: string,
    projectRef: string,
    action: 'view' | 'edit',
  ): boolean => {
    if (!context.projectMembership) return false;
    try {
      return context.projectMembership
        .admissionsForResolvedPrincipal(principalId)
        .some(
          ({ scope, member }) =>
            (scope.localProjectId === projectRef ||
              scope.localProjectSlug === projectRef) &&
            member.status === 'active' &&
            member.actions.includes(action),
        );
    } catch {
      return false;
    }
  };
  const agentOwnerMayUseProject = (
    request: Request,
    projectRef: string,
    action: 'view' | 'edit',
  ): boolean => {
    const member = agentOwnerMemberCaller(
      agentOwnerIdForRequest(request),
      isOperatorOwnerId,
    );
    if (!member) return true;
    // Nobody, or another Station: nothing a member holds.
    return (
      member.kind === 'member' &&
      memberHoldsInProject(member.principalId, projectRef, action)
    );
  };
  // The same for whoever asks: an agent by its owner, a person by themselves.
  // Reads the principal the conversation authority bound to this request.
  // For people this is a second lock. The gate for addresses outside Projects
  // (`account-bound-device-gate.ts`, `station_owner_only`) refuses them on
  // `/api/board` first, and `personTaskBoardGuard` on the Task addresses that
  // ask here. So no route test can show it missing; it counts once one of
  // those addresses is opened to members.
  const mayUseProjectTasks = (
    request: Request,
    projectRef: string,
    action: 'view' | 'edit',
  ): boolean => {
    if (!agentOwnerMayUseProject(request, projectRef, action)) return false;
    const { userId } = conversationReadAuthorityForRequest(request);
    return (
      !heldToRoles(userId) || memberHoldsInProject(userId, projectRef, action)
    );
  };
  const mayChangeSessionForRequest = (request: Request, sessionId: string) =>
    context.orchestrationService.canUserMutateSession(
      sessionId,
      conversationReadAuthorityForRequest(request).userId,
      tenantExecutionContextForRequest(request),
      isNarrowedDeviceRequest(request),
    );
  const requireAuthenticatedProjectRead = async (
    request: Request,
    slug: string,
  ) => {
    const authority = await authenticatedProjectMember(request);
    if (authority) {
      return await context.projectMembership!.requireProjectRead(
        slug,
        authority,
      );
    }
    return false;
  };
  const fleetPlacement: Parameters<typeof createFleetPlacementRoutes>[0] = {
    enabled: () =>
      !hostedTenantRegistry &&
      context.featurePreviews.stationFleet.select({
        enabled: () => true,
        disabled: () => false,
      }),
    owner: canManageProjectContribution,
    matches: (input) => {
      try {
        const project = context.storageAdapter.getProject(input.projectSlug);
        if (!project || project.id !== input.localProjectId) return false;
        const manifest = contributionResolution.manifests.readRecord(
          project.slug,
        );
        if (!manifest) return false;
        const identity = parseProjectPortableIdentity(manifest);
        return (
          identity.id === input.portableProjectId &&
          identity.repos.some((repo) => repo.id === input.resourceId)
        );
      } catch {
        return false;
      }
    },
    peers: peerCredentialStore,
    readiness: peerReadiness,
    forwarder: remoteStations,
    self: () =>
      context.environmentSecurityService.devicePairing.environmentId(),
    hasSsh: (id) =>
      context.sshEnvironmentService
        .list()
        .some((entry) => entry.profile.environmentId === id),
  };
  context.app.route(
    '/api/project-contributions',
    createFleetPlacementRoutes(fleetPlacement),
  );
  // v2 (E-20, owner direction 2026-12-20): which member may write the
  // Project itself. The brief (`goal`, `instructions`) and description need
  // `edit`; the name, and deleting the Project, need its owner. A body that
  // names any other setting stays the operator's. Decided from the member's
  // current admission, before the route reads the Project.
  const PROJECT_BRIEF_FIELDS = new Set(['goal', 'instructions', 'description']);
  const memberMayWriteProjectSettings = async (
    request: Request,
    localProjectId: string,
  ): Promise<boolean> => {
    const admission = (
      await context.projectMembership!.readableProjectAdmissions(
        projectMembershipAuthority(request),
      )
    ).find(({ scope }) => scope.localProjectId === localProjectId);
    if (admission?.member.status !== 'active') return false;
    const owner = admission.member.role === 'owner';
    if (request.method === 'DELETE') return owner;
    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      return false;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    const keys = Object.keys(body);
    if (keys.length === 0) return false;
    return keys.every((key) =>
      PROJECT_BRIEF_FIELDS.has(key)
        ? admission.member.actions.includes('edit')
        : key === 'name' && owner,
    );
  };
  const projectReadGuard = async (
    c: Parameters<typeof resolveOrchestrationRequestPrincipal>[0] & {
      req: {
        method: string;
        path: string;
        param(name: string): string;
        raw: Request;
      };
      json: (body: unknown, status: 403 | 404) => Response;
      res: Response;
    },
    next: () => Promise<void>,
  ) => {
    try {
      roomRequestPrincipals.set(
        c.req.raw,
        resolveOrchestrationRequestPrincipal(c),
      );
      const pathname = new URL(c.req.raw.url).pathname;
      // The Project itself (`PUT`/`DELETE /api/projects/:slug`): its brief,
      // name and settings, and deleting it.
      const projectSettingsWrite =
        (c.req.method === 'PUT' || c.req.method === 'DELETE') &&
        /^\/api\/projects\/[^/]+\/?$/.test(pathname);
      // v2 (E-20): an agent never writes the Project brief or settings, and
      // never deletes a Project; it proposes, and a member with the role
      // applies. This holds for the operator's own agents too.
      if (projectSettingsWrite && isPrincipalScopedAgentRequest(c.req.raw))
        return c.json(
          {
            success: false,
            error:
              "Agents can't change a Project's brief or settings, or delete it. Propose the change; someone with edit access to the Project applies it in Station.",
          },
          403,
        );
      // #2377 slice B scopes an agent's Project READS; what an agent may
      // write or run in a Project is dispatch's (slice C), so its other
      // non-read requests keep today's path here.
      const agentWrite =
        c.req.method !== 'GET' &&
        c.req.method !== 'HEAD' &&
        isPrincipalScopedAgentRequest(c.req.raw) &&
        !/\/layouts(?:\/|$)|\/layout-policy$/.test(pathname);
      const restricted = agentWrite
        ? false
        : await requireAuthenticatedProjectRead(c.req.raw, c.req.param('slug'));
      // v2 (E-20): a member writes the Project brief (`goal`,
      // `instructions`) and description with `edit`; renaming it or deleting
      // it needs the Project's owner. Every other Project setting stays the
      // operator's.
      const settingsWriteAllowed =
        restricted &&
        projectSettingsWrite &&
        (await memberMayWriteProjectSettings(
          c.req.raw,
          restricted.localProjectId,
        ));
      const layoutWrite =
        c.req.method !== 'GET' &&
        c.req.method !== 'HEAD' &&
        /^\/api\/projects\/[^/]+\/layouts(?:\/|$)/.test(
          new URL(c.req.raw.url).pathname,
        );
      const layoutActionAllowed =
        restricted &&
        layoutWrite &&
        (
          await context.projectMembership!.readableProjectAdmissions(
            projectMembershipAuthority(c.req.raw),
          )
        ).some(
          ({ scope, member }) =>
            scope.localProjectId === restricted.localProjectId &&
            member.actions.includes('manage-layouts'),
        );

      const layoutPolicyAllowed =
        restricted &&
        c.req.method === 'PUT' &&
        new URL(c.req.raw.url).pathname.endsWith('/layout-policy') &&
        (
          await context.projectMembership!.readableProjectAdmissions(
            projectMembershipAuthority(c.req.raw),
          )
        ).some(
          ({ scope, member }) =>
            scope.localProjectId === restricted.localProjectId &&
            member.actions.includes('manage-extensions'),
        );
      if (
        restricted &&
        c.req.method !== 'GET' &&
        c.req.method !== 'HEAD' &&
        !layoutActionAllowed &&
        !layoutPolicyAllowed &&
        !settingsWriteAllowed &&
        !isProjectMemberPluginScaffold(
          c.req.method,
          new URL(c.req.raw.url).pathname,
        ) &&
        !isProjectMemberDraftLease(c.req.method, c.req.path) &&
        !isProjectMemberRoomAction(c.req.method, c.req.path)
      ) {
        return c.json(
          { success: false, error: 'Project mutation is forbidden' },
          403,
        );
      }
      await next();
      // An owner's delete removed the Project it would re-read; its own
      // admission was decided before the route ran.
      if (restricted && !(c.req.method === 'DELETE' && settingsWriteAllowed)) {
        const reads = async () => {
          try {
            const authority = await authenticatedProjectMember(c.req.raw);
            if (!authority) return false;
            await context.projectMembership!.requireProjectScopeRead(
              restricted,
              authority,
            );
            return true;
          } catch (error) {
            // Unresolved: the device was answered as somebody else's since.
            if (
              error instanceof ProjectMembershipRefusal ||
              error instanceof PrincipalUnresolvedError
            )
              return false;
            throw error;
          }
        };
        c.res = await guardProjectResponse(
          c.res,
          reads,
          undefined,
          isRevokedNotice,
        );
      }
    } catch (error) {
      if (error instanceof ProjectMembershipRefusal)
        return c.json({ success: false, error: 'Project not found' }, 404);
      throw error;
    }
  };
  context.app.use('/api/projects/:slug', projectReadGuard);
  context.app.use('/api/projects/:slug/*', projectReadGuard);
  const roomHome = context.configLoader.getProjectHomeDir();
  const roomStore = createProjectRoomRuntime(roomHome);
  context.projectMembership?.readChannelsFrom((scope) =>
    roomStore.store.channelHeads(scope),
  );
  let roomClosed = false;
  const mirrorPath = process.env.STATION_PROJECT_ROOM_MIRROR;
  const personalRoom =
    !sharedProjectRooms &&
    !hostedTenantRegistry &&
    !isHostedTenantExecutionRequired();
  const mirrorDependencies = {
    home: roomHome,
    rooms: roomStore.store,
    storage: context.storageAdapter,
    manifests: contributionResolution.manifests as ProjectManifestStore,
    peers: peerCredentialStore,
    security: context.environmentSecurityService,
    preview: context.featurePreviews.stationFleet,
  };
  const manualMirror =
    personalRoom && mirrorPath
      ? createProjectRoomContinuity({ ...mirrorDependencies, path: mirrorPath })
      : undefined;
  const managedMirror =
    personalRoom && !mirrorPath
      ? createRoomStandbySetup({
          ...mirrorDependencies,
          generation: () =>
            context.featurePreviews.generation('station-fleet-dashboard'),
        })
      : undefined;
  if (manualMirror)
    context.app.route('/', createProjectRoomContinuityRoutes(manualMirror));
  if (managedMirror)
    context.app.route('/', createRoomStandbyRoutes(managedMirror));
  const roomMirror = manualMirror ?? managedMirror;
  const roomAccess = createProjectRoomAccess({
    mirrorWrite: roomMirror?.write,
    stationId: context.environmentSecurityService.devicePairing.environmentId(),
    storage: context.storageAdapter,
    manifests: contributionResolution.manifests as ProjectManifestStore,
    membership: context.projectMembership,
    member: authenticatedProjectMember,
    authority: projectMembershipAuthority,
    // A room stream asks this before each frame, so a connection that has
    // become someone else, or lost its standing, stops at the next one.
    current: (request) =>
      !roomClosed &&
      isRequestPrincipalCurrent(request) &&
      !requestAskerChanged(request),
    // "Cannot tell" is waited out before a frame, never read as a change.
    decided: whenRequestAskerDecided,
    ...(context.deploymentAuthentication
      ? {
          account: {
            refresh: (request: Request) =>
              context.deploymentAuthentication!.service.authenticate(request),
            silent: (request: Request) =>
              context.deploymentAuthentication!.service.current(request)
                ?.kind === 'unavailable',
          },
        }
      : {}),
    // A hosted Station keeps its tenant rules, as `heldToRoles` does.
    // The owner's own proof counts with an account signed in alongside; an
    // account signed in on a device is that account's person. This asks only
    // who: `allows` asks what the device may do, so one of the owner's devices
    // paired with less runs Agents only where it may run commands here.
    runsAgents: (request, principalId) =>
      hostedTenantRegistry !== undefined ||
      isOperatorOwnerId(principalId) ||
      operatorProofRequest(request),
    allows: (request, slug, action) => {
      if (isPrincipalScopedAgentRequest(request)) return false;
      const account = operatorProofRequest(request)
        ? undefined
        : context.deploymentAuthentication?.service.current(request);
      if (
        account &&
        account.kind !== 'absent' &&
        account.kind !== 'authenticated'
      )
        return false;
      if (
        action === 'execute' &&
        !mayRunCommandsOnHostCurrently(
          request,
          context.environmentSecurityService,
        )
      )
        return false;
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      if (!principal || principal.kind === 'internal') return false;
      const method =
        action === 'view' ? 'GET' : action === 'edit' ? 'PUT' : 'POST';
      const path = `/api/projects/${slug}/room${action === 'view' ? '' : action === 'edit' ? '/note' : action === 'execute' ? '/agents' : '/messages'}`;
      return runtimeRequestPrincipalMayAccessHttpRoute(
        request,
        context.environmentSecurityService,
        { method, path },
      );
    },
  });
  // Bound once the notification service is composed below (#4799).
  let roomMentionNotifications: NotificationService | undefined;
  const projectRoomService = new ProjectRoomService(
    roomStore.store,
    roomAccess,
    new ProjectRoomAttachments(join(roomHome, 'project-room-attachments')),
    (event) => {
      const service = roomMentionNotifications;
      if (!service) return;
      void notifyProjectRoomMention(service, event).catch((error: unknown) => {
        context.logger.warn('Project room mention notification failed', {
          error,
        });
      });
    },
  );
  const roomCoordinatorPreview = servesProjectRoomCoordinator({
    hosted: Boolean(hostedTenantRegistry) || isHostedTenantExecutionRequired(),
    sharedProjectRooms,
  })
    ? context.featurePreviews.bind({
        id: 'project-room-coordinator',
        label: 'Coordinator in #general',
        description:
          "Make the Agent you ask in a Project's #general its coordinator: it answers, proposes Tasks you start from a card, or passes your message to a running Task, and posts each result back. Each Task runs an agent and can spend model credits.",
      })
    : undefined;
  const coordinatorScope = (
    slug: string,
  ): ProjectMembershipScope | undefined => {
    try {
      const project = context.storageAdapter.getProject(slug);
      const record = (
        contributionResolution.manifests as ProjectManifestStore
      ).readRecord(slug);
      if (!project || !record) return undefined;
      return {
        stationId:
          context.environmentSecurityService.devicePairing.environmentId(),
        localProjectId: project.id,
        localProjectSlug: slug,
        portableProjectId: parseProjectPortableIdentity(record).id,
      };
    } catch {
      return undefined;
    }
  };
  const roomOwner = hostedTenantRegistry
    ? undefined
    : () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID });
  const roomCoordinator =
    roomCoordinatorPreview && threadInbox && context.orchestrationEventStore
      ? composeProjectRoomCoordinatorRuntime({
          home: roomHome,
          preview: roomCoordinatorPreview,
          rooms: roomStore.store,
          owner: roomOwner,
          getProject: (slug) => {
            try {
              return context.storageAdapter.getProject(slug);
            } catch {
              return undefined;
            }
          },
          currentScope: coordinatorScope,
          mayStart: (userId) => isOperatorOwnerId(userId),
          agentName: async (agentId) => {
            try {
              return (await context.agentService.getAgent(agentId)).name;
            } catch {
              return undefined;
            }
          },
          taskGraph: context.taskGraphService,
          dispatcher: context.taskDispatcher,
          inbox: threadInbox,
          eventStore: context.orchestrationEventStore,
          sessions: context.orchestrationService,
          authorityFor: readAuthorityForExecution,
          eventBus: context.eventBus,
          logger: context.logger,
        })
      : undefined;
  let roomAgentRuntime:
    | ReturnType<typeof createProjectRoomAgentRuntime>
    | undefined;
  const projectDeletion = composeProjectDeletion({
    noteWhoIsHere: () =>
      context.environmentSecurityService.devicePairing.noteWhoIsHere(),
    home: roomHome,
    stationId: () =>
      context.environmentSecurityService.devicePairing.environmentId(),
    ...(mirrorPath ? { mirrorPath } : {}),
    rooms: roomStore.store,
    roomService: projectRoomService,
    roomAgents: () => roomAgentRuntime?.module,
    coordinator: () => roomCoordinator?.store ?? null,
    terminals: () => context.scopedTerminals.sessions,
    deviceShares: () => deviceShareStore,
    library: () => projectLibrary?.project.uploads,
    browser: () => browserService,
    notifications: () => roomMentionNotifications,
    scheduler: () => projectScheduler,
    membership: context.projectMembership,
    storage: context.storageAdapter,
    knowledge: context.knowledgeService,
    stationName: (stationId) => peerCredentialStore.get(stationId)?.label,
    deviceName: (deviceId) =>
      context.environmentSecurityService.devicePairing
        .listDevices()
        .find((device) => device.id === deviceId)?.name,
    report: (message, meta) => context.logger.warn(message, meta),
  });
  let roomPublication:
    | ReturnType<typeof createProjectRoomAgentPublication>
    | undefined;
  let roomClose: Promise<void> | undefined;
  const projectRoomRuntime = {
    close(): Promise<void> {
      contextEfficiency?.close();
      if (roomClose) return roomClose;
      roomClosed = true;
      roomMirror?.close();
      projectRoomService.close();
      roomClose = (async () => {
        try {
          await roomCoordinator?.close();
          await roomPublication?.close();
        } finally {
          try {
            roomAgentRuntime?.close();
          } finally {
            roomStore.close();
          }
        }
      })();
      return roomClose;
    },
  };
  context.retainProjectRoomRuntime?.(projectRoomRuntime);
  const roomResolution =
    contributionResolution.resolver as ProjectResourceResolver;
  const roomRoot = async (slug: string) => {
    const root = await roomResolution.resolveProjectExecutionRoot(slug);
    if (!root) throw new ProjectRoomRefusal('not_found');
    return canonicalPath(root);
  };
  roomAgentRuntime = createProjectRoomAgentRuntime(
    roomHome,
    roomStore.store,
    projectRoomAgentExecution({
      agents: context.agentService,
      sessions: context.orchestrationService,
      authorityForOwner: readAuthorityForExecution,
      commandContext: (userId) => ({
        userId,
        clientOrigin: UNKNOWN_CLIENT_ORIGIN,
        fullAccessGrant: null,
      }),
      assertExecutionRoot: async (capture) => {
        if (
          (await roomRoot(capture.scope.localProjectSlug)) !==
          capture.executionRoot
        )
          throw new ProjectMembershipRefusal('forbidden');
      },
      // From the moment a Project is shared: an invitation may be open, and
      // whoever joins reads the channel from its beginning.
      readByOthers: (slug) =>
        context.projectMembership?.isSharedForCatalogue(slug) === true,
      executionTargets: {
        resolveEnvironmentAccess: async (target) => {
          if (target.environment.kind !== 'current')
            throw new ProjectMembershipRefusal('forbidden');
          return {
            kind: 'current',
            apiBase: `http://127.0.0.1:${context.port}`,
            environmentId:
              context.environmentSecurityService.devicePairing.environmentId(),
            environmentName: hostname(),
          };
        },
        getAgent: (_access, id) => readExecutionTargetAgent(context, id),
        getConnection: async (_access, id) => {
          const connection = await context.connectionService.getConnection(id);
          if (!connection) throw new ProjectMembershipRefusal('unavailable');
          return connection;
        },
        getProject: async (_access, slug) =>
          context.projectService.getProject(slug),
        getProviderAdapter: (provider) =>
          context.orchestrationService.getProviderAdapter(provider),
      },
    }),
    roomCoordinator?.coordinator,
    roomOwner,
  );
  const { module: channelRuns } = roomAgentRuntime;
  context.orchestrationService.bindChannelReaders((sessionId) => {
    const slug = channelRuns.projectOfRun(sessionId);
    return (
      slug !== undefined &&
      context.projectMembership?.isSharedForCatalogue(slug) === true
    );
  });
  roomPublication = createProjectRoomAgentPublication({
    eventBus: context.eventBus,
    module: roomAgentRuntime.module,
  });
  context.app.route(
    '/api/projects',
    createProjectRoomRoutes(
      projectRoomService,
      {
        module: roomAgentRuntime.module,
        ...(roomCoordinator
          ? {
              coordinator: {
                enabled: roomCoordinator.enabled,
                service: roomCoordinator.coordinator,
                roomId: (scope) => roomStore.store.lookupRoom(scope)?.roomId,
                // A sweep is a new message each time, under the asking
                // person's current room authority.
                post: (authority, text) =>
                  roomStore.store.appendAnswer(
                    authority.scope,
                    COORDINATOR_ACTOR,
                    { intentId: randomUUID(), text },
                    roomAnswerFacts(authority, roomOwner?.()),
                    authority.assertCurrent,
                  ).messageId,
              },
            }
          : {}),
        observe: (authority, handle) =>
          roomPublication!.watch(authority, handle.requestId),
        withAuthority: async (
          request,
          slug,
          action,
          guard,
          operation,
          channelId,
        ) => {
          const result = await roomAccess.withAction(
            request,
            slug,
            action,
            guard?.expectedActorId,
            async (scope, requester, _caps, assertCurrent) => {
              try {
                if (
                  guard &&
                  (scope.localProjectId !== guard.expectedProjectId ||
                    roomStore.store.lookupRoom(scope, channelId)?.roomId !==
                      guard.expectedRoomId)
                )
                  throw new ProjectRoomRefusal('conflict');
                const snapshot = () =>
                  JSON.stringify([
                    context.storageAdapter.getProject(slug),
                    (
                      contributionResolution.manifests as ProjectManifestStore
                    ).readRecord(slug),
                    (
                      contributionResolution.bindings as ProjectBindingsStore
                    ).read(),
                  ]);
                const before = snapshot();
                const executionRoot =
                  action === 'execute' ? await roomRoot(slug) : '';
                const current = () => {
                  assertCurrent();
                  if (
                    snapshot() !== before ||
                    (executionRoot &&
                      canonicalPath(executionRoot) !== executionRoot)
                  )
                    throw new ProjectMembershipRefusal('forbidden');
                };
                current();
                return {
                  ok: true as const,
                  value: await operation({
                    scope,
                    ...(channelId === undefined ? {} : { channelId }),
                    requester,
                    executionRoot,
                    assertCurrent: current,
                    taskContext: createProjectRoomTaskContext({
                      request,
                      scope,
                      requesterId: requester.id,
                      requireView: async () => {
                        const member =
                          await authenticatedProjectMember(request);
                        return () => {
                          current();
                          if (
                            !_caps.view ||
                            !runtimeRequestPrincipalMayAccessHttpRoute(
                              request,
                              context.environmentSecurityService,
                              {
                                method: 'GET',
                                path: `/api/projects/${slug}/room`,
                              },
                            )
                          )
                            throw new ProjectMembershipRefusal('forbidden');
                          if (
                            member &&
                            !context.projectMembership
                              ?.admissionsForResolvedPrincipal(requester.id)
                              .some(
                                (admission) =>
                                  Object.entries(scope).every(
                                    ([key, value]) =>
                                      admission.scope[
                                        key as keyof typeof scope
                                      ] === value,
                                  ) &&
                                  admission.member.actions.includes('view'),
                              )
                          )
                            throw new ProjectMembershipRefusal('forbidden');
                        };
                      },
                      service: sharedTasks,
                      principalId: async () =>
                        (await projectMembershipAuthority(request).current())
                          .principal.id,
                    }),
                    refresh: async () => {
                      const actor =
                        await projectMembershipAuthority(request).current();
                      if (actor.principal.id !== requester.id)
                        throw new ProjectMembershipRefusal('forbidden');
                      current();
                    },
                  }),
                };
              } catch (error) {
                if (error instanceof ProjectRoomRefusal)
                  return { ok: false as const, error };
                throw error;
              }
            },
          );
          if (!result.ok) throw result.error;
          return result.value;
        },
      },
      roomMirror?.follow,
    ),
  );
  // Epic #2323 S3: plugin draft preview. Personal hosts only — the draft runs
  // in-process in a viewer's tab, which is the loopback plugin runtime, and a
  // shared tenant host has no such runtime. Mounted behind the Project read
  // guard above, so a deployment account must be a member of the Project.
  if (!hostedTenantRegistry && !isHostedTenantExecutionRequired()) {
    pluginDraftService = new PluginDraftService({
      draftsRoot: join(
        context.configLoader.getProjectHomeDir(),
        'plugin-drafts',
      ),
      emitRebuilt: (event) =>
        context.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, event),
      logger: context.logger,
    });
    context.app.route(
      '/api/projects',
      createPluginDraftRoutes({
        service: pluginDraftService,
        resolveProjectDirectory: (slug) => resolveWorkspacePath(slug),
      }),
    );
  }
  // #2061: the personal scope. Ownership comes from
  // `resolveOrchestrationRequestPrincipal` — the SAME memoized, fail-closed
  // resolver every other identity-bearing route in this file reads — so no
  // path or body ever names a principal. Two devices see ONE set of Boards
  // exactly when they resolve to one principal: a WhoIs identity, or a person
  // binding on the pairing (`principalBinding` above). A bare paired device
  // with no person binding and no Serve identity in front of it resolves to
  // the coarser per-device fact instead, and its Boards are that device's —
  // see the precedence comment on `resolveOrchestrationRequestPrincipal`
  // above and `docs/design/principals.md`. Unifying those facts into one
  // stable per-person identity is the open design question recorded there,
  // not something this scope resolves.
  // Built once at wiring time, not per request: `buildProjectResolutionRouteDeps`
  // constructs a manifest store, a bindings store and a resolver, and the
  // projects routes below take theirs the same way.
  context.app.route(
    '/api/me',
    createAccountPreferencesRoutes({
      store: new AccountPreferencesStore(
        context.configLoader.getProjectHomeDir(),
      ),
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      tenantId: (request) =>
        tenantExecutionContextForRequest(request)?.tenantId,
      isInternal: (request) => !!stationControlRequestAuthority(request),
    }),
  );
  // The person's own custom appearance. Station-control requests resolve to
  // the session's recorded owner, so an agent proposes into its person's
  // document; the route refuses agents every step but read and propose.
  const appearanceStudioPreview = context.featurePreviews.bind({
    id: 'appearance-studio',
    label: 'Appearance studio',
    description:
      'Adjust panel opacity, rounding and text size, save and share themes, and preview agent proposals in chat. Backgrounds are available in Appearance. Accepted themes remain when this is turned off.',
  });
  context.app.route(
    '/api/me',
    createCustomAppearanceRoutes({
      studioEnabled: () =>
        appearanceStudioPreview.select({
          enabled: () => true,
          disabled: () => false,
        }),
      resolveDelegatedAppearanceOwner: (request) =>
        connectedAccountOwnerIdForTurnAccount(
          resolveStationControlCallerForRequest(
            request,
            resolveStationControlCallerRecord,
          )?.appearanceOwnerId,
        ),
      resolveProposalSourceSessionId: (c) =>
        resolveStationControlCallerForRequest(
          c.req.raw,
          resolveStationControlCallerRecord,
        )?.sessionId,
      store: new CustomAppearanceStore(
        context.configLoader.getProjectHomeDir(),
      ),
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      tenantId: (request) =>
        tenantExecutionContextForRequest(request)?.tenantId,
    }),
  );
  const personalLayoutResolver =
    buildProjectResolutionRouteDeps(context).resolver;
  // #6000: adding an installed plugin's pane as a person's own app, and
  // #5462 its layout.
  const paneAppsPreview = context.featurePreviews.bind({
    id: 'pane-apps',
    label: 'Plugin apps',
    description:
      'Add a plugin screen that needs no project to your apps in the sidebar.',
  });
  context.app.route(
    '/api/me',
    createPersonalLayoutRoutes(ownedLayoutStore(context.storageAdapter), {
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      canUseProject: async (c, slug, action) => {
        roomRequestPrincipals.set(
          c.req.raw,
          resolveOrchestrationRequestPrincipal(c),
        );
        try {
          const authority = await authenticatedProjectMember(c.req.raw);
          if (!authority) return true;
          return (
            await context.projectMembership!.readableProjectAdmissions(
              authority,
            )
          ).some(
            ({ scope, member }) =>
              scope.localProjectSlug === slug &&
              member.actions.includes(action),
          );
        } catch (error) {
          if (error instanceof ProjectMembershipRefusal) return false;
          throw error;
        }
      },
      componentPlugins: (name) => {
        const plugins = new Set<string>();
        for (const item of layoutCatalog.listLayouts()) {
          const resolved = layoutCatalog.resolveForCatalog(item.id);
          if (!resolved.pluginName) continue;
          if (
            resolved.definition.tabs.some((tab) =>
              [tab.component, tab.alternativeRenderer?.component].some(
                (component) =>
                  typeof component === 'string'
                    ? component === name
                    : component?.kind === 'plugin-component' &&
                      component.name === name,
              ),
            )
          )
            plugins.add(resolved.pluginName);
        }
        return [...plugins];
      },
      // #2062 review BLOCKING-2 — promote publishes into a project, so it must
      // pass the admission that project's own create route applies. Both are
      // wired from the SAME two expressions, a few lines apart, so the agent
      // list and the workspace resolver cannot diverge between the two doors
      // into one store.
      listAgents: async () =>
        (await context.agentService.listAgents()).map(({ slug, project }) => ({
          slug: agentId(slug),
          project,
        })),
      resolveWorkspacePath: async (projectSlug, resourceId) =>
        await resolveProjectWorkspacePath(projectSlug, {
          resolver: personalLayoutResolver,
          resourceId,
        }),
      // #2090. The same projection and the same caller resolver the project
      // layout routes read, so a Board tab and a project Layout tab naming a
      // plugin this person cannot see answer with the same causeless
      // placeholder instead of "not installed or registered".
      canSeePlugin: canSeePluginForRequest,
      listPluginPanes: () =>
        layoutCatalog.listPluginWorkspacePaneContributions(),
      paneAppsEnabled: () =>
        paneAppsPreview.select({ enabled: () => true, disabled: () => false }),
      // #5462: an installed, enabled plugin layout, for adding it as an app.
      resolvePluginLayout: (plugin, layoutSlug) => {
        const item = layoutCatalog
          .listLayouts()
          .find(
            (candidate) =>
              candidate.source === 'plugin' &&
              candidate.plugin === plugin &&
              (layoutSlug === undefined || candidate.slug === layoutSlug),
          );
        if (!item) return undefined;
        try {
          return layoutCatalog.resolveForApply(item.id);
        } catch {
          return undefined;
        }
      },
    }),
  );
  // #3276: `GET /api/projects` and `/api/boot`'s `projects` section answer
  // from one catalogue decision (`createProjectCatalogueReader`).
  const projectCatalogueDeps = {
    projectSharingEnabled: (slug) =>
      context.projectMembership?.isSharedForCatalogue(slug) === true,
    memberProjectAdmissions: async (c) => {
      const request = c.req.raw;
      roomRequestPrincipals.set(
        request,
        resolveOrchestrationRequestPrincipal(c),
      );
      const caller = await projectMemberCaller(request);
      if (!caller) return undefined;
      const authority = projectMembershipAuthority(request);
      const runtime = getRuntimeAuthenticatedRequestPrincipal(request);
      if (
        caller.via === 'person' &&
        runtime?.authority === 'device-credential'
      ) {
        const device = context.environmentSecurityService.identifyDevice(
          runtime.credential,
        );
        const bound = device && deviceBoundPrincipal(device);
        if (
          bound?.kind === 'unconfirmed' &&
          bound.principal.id === caller.principalId
        )
          return c.json(STATION_OWNER_ONLY_DEVICE_WAITING, 403);
      }
      // With sharing off a current person has no memberships. A credential
      // that stopped resolving must still fail the ordinary authority check.
      if (!context.projectMembership) {
        const { principal } = await authority.current();
        if (principal.id !== caller.principalId)
          throw new ProjectMembershipRefusal('forbidden');
        return c.json({ success: true, data: [] }, 200, {
          'Cache-Control': 'no-store',
        });
      }
      const admissions =
        await context.projectMembership.readableProjectAdmissions(authority);
      return admissions.map(({ scope, member }) => ({
        scope,
        actions: member.actions.filter((action) => action === 'view'),
      }));
    },
    projectCatalogueCurrent: async (c, admittedScopes) => {
      const authority = await authenticatedProjectMember(c.req.raw);
      if (!authority) return false;
      const current =
        await context.projectMembership!.readableProjectScopes(authority);
      return (
        current.length === admittedScopes.length &&
        admittedScopes.every((admitted) =>
          current.some(
            (scope) =>
              scope.localProjectId === admitted.localProjectId &&
              scope.portableProjectId === admitted.portableProjectId &&
              scope.localProjectSlug === admitted.localProjectSlug,
          ),
        )
      );
    },
  } satisfies Parameters<typeof createProjectCatalogueReader>[1];
  const sessionWorkspaceDirectory = orchestrationSessionWorkspaceDirectory({
    sessions: context.orchestrationService,
    authorityFor: conversationReadAuthorityForRequest,
    projects: context.projectService,
  });
  // A chat's directory read as its recorded owner: for a server-side read
  // with no request (an agent's terminal run, a restore after restart).
  const ownerSessionDirectory = orchestrationSessionWorkspaceDirectory({
    sessions: context.orchestrationService,
    authorityFor: (ownerId: string) => readAuthorityForExecution(ownerId),
    projects: context.projectService,
  });
  // Commands agents ask to run (#3994); absent on a host with no terminals.
  let terminalRuns: TerminalRunRequests | undefined;
  /** The Session a conversation works in now; a Session names itself. */
  const currentSessionId = (conversation: string) =>
    context.orchestrationEventStore?.conversationSessions(conversation).at(-1)
      ?.sessionId ?? conversation;
  /**
   * Where a terminal in a binding starts: the Project's directory, or a
   * thread's own directory as `threadDirectory` reads it (the Project's when
   * the thread names none). A conversation's terminals start where its current
   * Session works: a conversation outlives its Sessions, so its terminals stay
   * its own when it changes engine.
   */
  const terminalBindingRoot = async (
    scope: { projectId: string; bindingKey: string },
    threadDirectory: (
      projectSlug: string,
      threadId: string,
    ) => Promise<string | undefined | null>,
  ): Promise<string> => {
    const project = context.storageAdapter
      .listProjects()
      .find((item) => item.id === scope.projectId);
    if (!project) throw new TerminalSessionRefusal('Project not found');
    const conversation = scope.bindingKey.startsWith('conversation:')
      ? scope.bindingKey.slice('conversation:'.length)
      : undefined;
    const thread = scope.bindingKey.startsWith('thread:')
      ? scope.bindingKey.slice('thread:'.length)
      : conversation && currentSessionId(conversation);
    const root =
      scope.bindingKey === 'project'
        ? resolveWorkspacePath(project.slug)
        : thread
          ? await threadDirectory(project.slug, thread)
          : null;
    const resolved =
      root === undefined && thread ? resolveWorkspacePath(project.slug) : root;
    if (!resolved)
      throw new TerminalSessionRefusal('Terminal binding unavailable');
    return resolved;
  };
  // Terminals belong to the operator on a personal host: in person, or
  // through one of their own paired devices (#3994 owner decision,
  // 2026-10-31). Members, agents, plugins and hosted tenants are refused.
  if (isPersonalHost) {
    const identifyDevice = (credential: string) =>
      context.environmentSecurityService.identifyDevice(credential);
    const authorizeTerminalRequest = (request: Request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return (
        !!principal &&
        // Personal tokens and account-bound Devices never reach a terminal
        // socket (#3586), even when the credential also reads as operator.
        !refusedOnWebSocket(identifyDevice(principal.credential)) &&
        isTerminalOperator(request, identifyDevice) &&
        isRequestPrincipalCurrent(request)
      );
    };
    const terminalScopeFor = (request: Request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return principal
        ? (context.environmentSecurityService.resolveGrantedScope(
            principal.credential,
          ) ?? '')
        : '';
    };
    const terminalSessions = new TerminalSessions<Request>(
      context.configLoader.getProjectHomeDir(),
      createTerminalShellHost(
        supervisorWorkloadChannel(),
        context.ptyAdapter,
        async () => (await context.configLoader.loadAppConfig()).terminalShell,
      ),
      {
        authorize: (request, scope, operation) =>
          authorizeTerminalRequest(request) &&
          terminalScopeAllows(terminalScopeFor(request), operation) &&
          // An engine installer's terminal is the Station operator's to
          // watch: their own credential or one of their own paired devices,
          // never an agent. (The service itself refuses to operate it.)
          (scope.projectId !== ENGINE_INSTALL_PROJECT_ID ||
            isOperatorInPersonNotAgent(request)),
        legacyProjectSlug: async (_request, scope) => {
          const project = context.storageAdapter
            .listProjects()
            .find((item) => item.id === scope.projectId);
          if (!project) throw new TerminalSessionRefusal('Project not found');
          return project.slug;
        },
        // An agent tab names a configured connection and one of its live
        // modes; the program and arguments come from the saved connection.
        resolveLaunch: async (request, _scope, profile) => {
          if (profile.kind === 'repository-sign-in') {
            const admitted = () =>
              isOperatorInPersonNotAgent(request) &&
              isRequestPrincipalCurrent(request) &&
              mayRunCommandsOnHostCurrently(
                request,
                context.environmentSecurityService,
              );
            if (!admitted())
              throw new TerminalSessionRefusal(
                'Sign-in requires the Station operator',
              );
            const [command, ...args] =
              REPOSITORY_SIGN_IN_COMMANDS[profile.provider];
            const file = await findCliBinaryAsync(command);
            const path = await resolveAugmentedPath();
            if (!file || !admitted())
              throw new TerminalSessionRefusal(
                'Repository sign-in is unavailable',
              );
            return { file, args, env: { PATH: path } };
          }
          const connection = (
            await context.configLoader.loadACPConfig()
          ).connections.find(
            (candidate) =>
              candidate.id === profile.connectionId && candidate.enabled,
          );
          const live = context.acpBridge
            .getStatus()
            .connections.find((status) => status.id === profile.connectionId);
          if (
            !connection?.interactive?.args ||
            !live?.modes.includes(profile.mode)
          )
            throw new TerminalSessionRefusal('Launch profile unavailable');
          const file = await findCliBinaryAsync(connection.command);
          if (!file)
            throw new TerminalSessionRefusal('Launch profile unavailable');
          return {
            file,
            args: connection.interactive.args.map((arg) =>
              arg === '{agent}' ? profile.mode : arg,
            ),
            env: { PATH: await resolveAugmentedPath() },
          };
        },
        // #492: a shell that ended because its host restarted reopens only
        // inside its binding as it resolves now: the Project's directory, or
        // a chat's directory read as that chat's recorded owner (no request
        // exists at startup). The session refuses a directory outside it.
        restoreRoot: (scope) =>
          terminalBindingRoot(scope, async (slug, thread) => {
            const ownerId =
              context.orchestrationService.sessionRecordedOwnerId(thread);
            if (!ownerId)
              throw new TerminalSessionRefusal(
                'its chat has no recorded owner',
              );
            return ownerSessionDirectory(ownerId, slug, thread);
          }).catch((error: unknown) => {
            if (!(error instanceof TerminalSessionRefusal)) throw error;
            throw new TerminalSessionRefusal(
              error.message === 'Project not found'
                ? 'its Project no longer exists'
                : error.message === 'Terminal binding unavailable'
                  ? "its chat's directory is no longer available"
                  : error.message,
            );
          }),
        // #2497: the service has required a host-confined session in its
        // own thread binding; its Project must also still exist.
        authorizeAgentCommand: async (_execution, scope) => {
          if (
            scope.projectId !== AGENT_TERMINAL_UNBOUND_PROJECT &&
            !context.storageAdapter
              .listProjects()
              .some((item) => item.id === scope.projectId)
          )
            throw new TerminalSessionRefusal('Project not found');
        },
        // A package script by name or an approved agent command; the
        // executable is found here, never taken from a request.
        resolveCommand: async (_request, _scope, program, cwd) =>
          resolveTerminalCommandLaunch(program, cwd, {
            findBinary: findCliBinaryAsync,
            path: resolveAugmentedPath,
          }),
        resolveRoot: (request, scope) =>
          terminalBindingRoot(scope, (slug, thread) =>
            sessionWorkspaceDirectory(request, slug, thread),
          ),
      },
      {},
      {},
      async () =>
        resolveTerminalRetention(
          await context.configLoader.loadAppConfig(),
          context.configLoader.getProjectHomeDir(),
        ),
    );
    scopedTerminals.sessions = terminalSessions;
    scopedTerminals.allows = (request, operation) =>
      authorizeTerminalRequest(request) &&
      terminalScopeAllows(terminalScopeFor(request), operation);
    context.app.get(TERMINAL_SOCKET_PATH, (c) =>
      authorizeTerminalRequest(c.req.raw)
        ? c.body(null, 204)
        : c.json({ success: false, error: 'Terminal access refused' }, 403),
    );
    // The socket is admitted before its upgrade by a single-use ticket that
    // this ordinary authenticated route mints, so a browser, a proxy prefix,
    // a tailnet name and a native shell's host-owned transport all reach it
    // through the same HTTP admission. The ticket keeps this Request as the
    // socket's principal; every later operation re-checks it as current.
    const terminalTickets = new TerminalTickets<Request>();
    const terminalIdentity = (request: Request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      return principal?.deviceId
        ? `device:${principal.deviceId}`
        : `credential:${createHash('sha256')
            .update(principal?.credential ?? '')
            .digest('hex')}`;
    };
    context.app.post(TERMINAL_TICKET_PATH, (c) => {
      const request = c.req.raw;
      c.header('Cache-Control', 'no-store');
      if (
        !authorizeTerminalRequest(request) ||
        !terminalScopeAllows(terminalScopeFor(request), 'observe')
      )
        return c.json(
          { success: false, error: 'Terminal access refused' },
          403,
        );
      conversationRequestAuthorities.set(
        request,
        conversationReadAuthorityForContext(c),
      );
      const ticket = terminalTickets.mint(request, terminalIdentity(request));
      return ticket
        ? c.json({ success: true, data: ticket })
        : c.json(
            { success: false, error: 'Too many pending terminal tickets' },
            429,
          );
    });
    registerTerminalGateway(
      context.app,
      new TerminalGateway({
        sessions: terminalSessions,
        // Every channel asks for itself; this closes the connection as well,
        // also once its device is no longer the owner's. A command already
        // running in the terminal goes on; the device's view and keys end.
        ended: (request) =>
          requestDevicePersonChanged(request) ||
          !authorizeTerminalRequest(request),
        tickets: terminalTickets,
        // The operator at the host keeps reserved slots even when their own
        // devices, or a flood of them, fill the shared capacity. Host-only:
        // owner-device standing does not reach these slots.
        reserved: (request) => isOperatorAtHostNotAgent(request),
      }),
    );
    context.app.route(
      '/api/terminal/history',
      createTerminalHistoryRoutes(terminalSessions, authorizeTerminalRequest),
    );
    // A chat's terminal starts in that chat's directory, read as the caller.
    // Who may open one is `authorizeTerminalRequest`, the same for every one.
    for (const path of ['terminal-sessions', 'terminal-scripts'])
      context.app.use(
        `/api/projects/:slug/${path}/*`,
        bindConversationReadAuthority,
      );
    context.app.route(
      '/api/projects',
      createTerminalSessionRoutes(
        terminalSessions,
        (slug) => context.storageAdapter.getProject(slug).id,
        authorizeTerminalRequest,
      ),
    );
    const runs = (terminalRuns = new TerminalRunRequests());
    // Approving starts the command in the agent's thread binding, whose
    // directory is read as the approving person. POST only: the leaf has no
    // other method.
    context.app.on(
      'POST',
      '/api/terminal/runs/:runId/approve',
      bindConversationReadAuthority,
    );
    context.app.route(
      '/api/terminal/runs',
      createTerminalRunRoutes({
        runs,
        authorizeRequest: (request, operation) =>
          authorizeTerminalRequest(request) &&
          terminalScopeAllows(terminalScopeFor(request), operation),
        person: agentSchedule.person,
        start: async (request, run) => {
          const { record, exited } = await terminalSessions.openCommand(
            request,
            { projectId: run.projectId, bindingKey: `thread:${run.sessionId}` },
            {
              program: { kind: 'run', command: run.command },
              ...(run.subdirectory ? { subdirectory: run.subdirectory } : {}),
              expectedCwd: run.cwd,
            },
          );
          return { terminalId: record.terminalId, exited };
        },
      }),
    );
  }
  context.app.route(
    '/api/orchestration/station-control/terminal-runs',
    createAgentTerminalRunRoutes({
      isInternalRequest: isStationInternalRequest,
      runs: terminalRuns,
      project: (projectId) =>
        context.storageAdapter
          .listProjects()
          .find((item) => item.id === projectId),
      // The agent's request carries no person's read authority, so its
      // thread's directory is read as the session's recorded owner. The
      // approver's own read must resolve it the same way before it runs.
      runDirectory: async (input) => {
        const root = await terminalBindingRoot(
          {
            projectId: input.projectId,
            bindingKey: `thread:${input.sessionId}`,
          },
          (slug, thread) => ownerSessionDirectory(input.ownerId, slug, thread),
        );
        return (await confineTerminalDirectory(root, input.subdirectory ?? '.'))
          .cwd;
      },
      output: async (run, fromSeq) => {
        const sessions = scopedTerminals.sessions;
        if (!sessions || !run.terminalId)
          throw new TerminalSessionRefusal('Terminal runs unavailable');
        const read = await sessions.readInternal(
          { projectId: run.projectId, bindingKey: `thread:${run.sessionId}` },
          run.terminalId,
          fromSeq,
          TERMINAL_RUN_OUTPUT_PAGE_BYTES,
        );
        const { records, lastSeq, reset } = read.journal;
        return {
          output: records.map((record) => record.data).join(''),
          nextSeq: records.at(-1)?.seq ?? (reset ? 0 : fromSeq),
          lastSeq,
          reset,
          outputCapped: read.outputCapped === true,
        };
      },
    }),
  );
  const projectCatalogue = createProjectCatalogueReader(
    context.projectService,
    projectCatalogueDeps,
  );
  // The same home and Project store the session start's approval layer and
  // its last-used record use (`runtime-initialize.ts`).
  const projectChatDefaults = createProjectChatDefaultsService(
    context.configLoader.getProjectHomeDir(),
    context.storageAdapter,
  );
  // Bound at composition so the preview is offered before it is enabled; the
  // route selects on every read.
  const checkoutFreshnessPreview = context.featurePreviews.bind({
    id: 'stale-project-checkout',
    label: 'Stale checkout warning',
    description:
      "Warn when a Project's checkout is far behind its upstream branch, from local git refs. Station never fetches or updates it.",
  });
  const checkoutFreshnessReader = createProjectCheckoutFreshnessReader();
  context.app.route(
    '/api/projects',
    createProjectRoutes(
      context.projectService,
      context.storageAdapter,
      context.configLoader.getProjectHomeDir(),
      {
        repositoryAcquisitions: context.repositoryAcquisitions,
        libraryUploads: projectLibrary?.project.uploads,
        checkoutFreshness: {
          preview: checkoutFreshnessPreview,
          read: (project) =>
            checkoutFreshnessReader.read(
              project.workingDirectory?.trim()
                ? resolve(expandTilde(project.workingDirectory.trim()))
                : undefined,
            ),
        },
        // The caller's id is the one a chat start records under
        // (`resolveActorPrincipal` reads this same resolver).
        chatDefaults: async (c, project, options) => {
          const view = projectChatDefaults.view(
            project,
            resolveOrchestrationRequestPrincipal(c).id,
            options,
          );
          if (!options.includeWorktreeBase) return view;
          const setting = installedManagedAppSettings()?.entries.get(
            'defaultWorkspaceIsolation',
          );
          const locked = setting?.locked === true;
          const defaultMode = resolveWorkspaceIsolationMode(
            locked ? undefined : project.defaultWorkspaceIsolation,
            await context.orchestrationService.resolveStationDefaultWorkspaceIsolation?.(),
          );
          const showChoice = startWorkspaceChoice.select({
            enabled: () => true,
            disabled: () => false,
          });
          if (!showChoice && defaultMode !== 'worktree') return view;
          const worktreeBase = await readProjectChatWorktreeBase(project);
          return {
            ...view,
            ...(defaultMode === 'worktree'
              ? {
                  worktreeBase:
                    worktreeBase === 'not-git' ? 'unchecked' : worktreeBase,
                }
              : {}),
            ...(showChoice
              ? { workspaceChoice: { defaultMode, locked, worktreeBase } }
              : {}),
          };
        },
        identityMutationCurrent: (request, choosingDirectory) => {
          return (
            isRequestPrincipalCurrent(request) &&
            (!choosingDirectory ||
              mayRunCommandsOnHostCurrently(
                request,
                context.environmentSecurityService,
              ))
          );
        },
        repositoryDiscoveryCurrent: (request) =>
          isOperatorInPersonNotAgent(request) &&
          isRequestPrincipalCurrent(request),
        layoutCatalog,
        kitObservabilityRegistry,
        closeScopedTerminal: async (request, projectId, terminalId) => {
          const sessions = scopedTerminals.sessions;
          if (!sessions) return false;
          try {
            await sessions.close(
              request,
              { projectId, bindingKey: 'project' },
              terminalId,
            );
            return true;
          } catch (error) {
            return !scopedTerminalRefused(error);
          }
        },
        endProjectTerminals: async (projectId) =>
          scopedTerminals.sessions?.endProject(projectId),
        projectLifecycle: projectLifecycle.lifecycle,
        projectLifecyclePreview: projectLifecycle.pauseArchivePreview,
        roomCoordinatorPreview,
        projectSchedules: {
          list: async (projectId) =>
            ((await projectScheduler?.listBuiltinJobs()) ?? []).filter(
              (job) => job.projectId === projectId,
            ),
        },
        knowledge: context.knowledgeService,
        deletionCleanup: projectDeletion.cleanup,
        hasProjectBrowserData: ({ id }) => projectDeletion.hasBrowserData(id),
        hasProjectTerminalHistory: ({ id }) =>
          projectDeletion.hasTerminalHistory(id),
        countProjectTasks: ({ id, slug }) => {
          // A different Project's exact ID takes precedence over this slug.
          const refs =
            localProjectIdFor(context.storageAdapter, slug) === id
              ? [id, slug]
              : [id];
          return context.taskGraphService.countProjectTasks(refs);
        },
        principalIdOf: (request) => roomRequestPrincipals.get(request)?.id,
        projectChannels: ({ id }, request) => {
          const person = roomRequestPrincipals.get(request);
          if (!person) throw new Error('The person asking is unknown');
          return projectDeletion.describe(id, person.id);
        },
        countSchedulesIn: async ({ id, slug }) =>
          ((await projectScheduler?.listBuiltinJobs()) ?? []).filter(
            (job) => job.projectId !== id && workspaceOfSchedule(job) === slug,
          ).length,
        countProjectAutomations: ({ id, slug }) => {
          if (!projectAutomations)
            throw new Error('Automations are not ready yet');
          return projectAutomations
            .read()
            .rules.filter(({ action }) => [id, slug].includes(action.projectId))
            .length;
        },
        workspaceRoots: () => context.taskGraphService.listWorkspaceRoots(),
        countProjectSessions: (slug) =>
          (context.orchestrationEventStore?.readSessions() ?? []).filter(
            (session) =>
              context.orchestrationService.resolveSessionProjectSlug(
                session.threadId,
              ) === slug,
          ).length,
        visualFileFrameOrigin: clientReachableFrameOrigin(
          context.getMcpUiFrameOrigin,
        ),
        sessionWorkspaceDirectory: (routeContext, projectSlug, thread) =>
          sessionWorkspaceDirectory(routeContext.req.raw, projectSlug, thread),
        // station#3778: the SAME service instance the Board's availability
        // route answers from, so the Pane catalogue, the nav entry and the
        // route guard cannot drift into three answers.
        hasBuilderRun: (slug) => {
          const workspace = resolveWorkspacePath(slug);
          return workspace
            ? operatingStateService.hasBuilderRun(workspace)
            : false;
        },
        listAgents: async () =>
          (await context.agentService.listAgents()).map(
            ({ slug, project }) => ({ slug: agentId(slug), project }),
          ),
        // station#1502 slice 4. `source` is PINNED to this runtime's own
        // storage adapter, exactly as `station-runtime.ts` pins it (slice-3b
        // review FIX 6): a resolver that defaults its own `FileStorageAdapter`
        // answers from a different project store than the runtime was built
        // over, so the settings surface and the runtime would disagree about
        // the same project. The stores below share that pinned source for the
        // same reason.
        resolution: buildProjectResolutionRouteDeps(context),
        // #2067/#2090/#2103. The visibility fact for every layout-facing
        // route in this family, from the same projection `GET /api/plugins`
        // applies and the same caller resolver. DISCOVERY: a plugin outside
        // the projection is dropped from the Pane catalogue and the layout
        // picker. REFERENCE: a saved layout that already names such a pane
        // has its plugin binding withheld and carries a causeless per-tab
        // verdict the host renders a placeholder from, and apply,
        // from-plugin and the layout list answer the same way.
        canSeePlugin: canSeePluginForRequest,
        // #90: the same gate that mounts `/api/browser` below.
        browserPaneDeployment:
          !hostedTenantRegistry && !isHostedTenantExecutionRequired()
            ? 'supported'
            : 'unsupported',
        // Deleting a Project is final: the Station's owner in person, with
        // full standing, as for managing who holds it. A hosted Station keeps
        // its tenant rules.
        mayDeleteProject: async (c) => {
          if (hostedTenantRegistry !== undefined) return true;
          try {
            await projectMembershipAuthority(c.req.raw).operator();
            return true;
          } catch {
            return false;
          }
        },
        memberIsProjectOwner: async (c, slug) => {
          const authority = await authenticatedProjectMember(c.req.raw);
          if (!authority) return false;
          return (
            await context.projectMembership!.readableProjectAdmissions(
              authority,
            )
          ).some(
            ({ scope, member }) =>
              scope.localProjectSlug === slug &&
              member.status === 'active' &&
              member.role === 'owner',
          );
        },
        memberProjectAdmission: async (c, slug) => {
          const authority = await authenticatedProjectMember(c.req.raw);
          if (!authority) return undefined;
          const admission = (
            await context.projectMembership!.readableProjectAdmissions(
              authority,
            )
          ).find(({ scope }) => scope.localProjectSlug === slug);
          if (!admission) return null;
          return {
            scope: admission.scope,
            actions: admission.member.actions.filter(
              (action) => action === 'view',
            ),
          };
        },
        ...projectCatalogueDeps,
      },
    ),
  );
  // Epic #2323 S2. Mounted here, after the Project read guard above and
  // under its `/api/projects/:slug/*` prefix, so that guard (with its one
  // exact member exemption) and the pairing scope table both apply.
  context.app.route(
    '/api/projects/:slug/plugin-scaffold',
    createPluginScaffoldRoutes(context.projectService, {
      requestPrincipalId: (c) => resolveOrchestrationRequestPrincipal(c).id,
    }),
  );
  // #2374 (epic #2323 S6): publish a plugin Project to a git remote.
  // Mounted under the Project read guard like its siblings; the routes
  // themselves are operator-only, because the push uses this computer's git
  // credentials.
  context.app.route(
    '/api/projects/:slug/plugin-publish',
    createPluginPublishRoutes({
      getWorkspacePath: resolveWorkspacePath,
      visibility: { resolvePrincipal: resolveOrchestrationRequestPrincipal },
    }),
  );
  context.app.route(
    '/api/providers',
    createProviderRoutes(context.providerService, {
      applyConfigurationMutation: context.applyAgentConfigurationMutation,
      // So the legacy provider endpoints answer from the same classified check
      // the connections surface reads, rather than a narrower boolean.
      connectionService: context.connectionService,
    }),
  );
  // The same definition the registry's constructor offers, bound here for the
  // two routes that save an engine's program. Only choosing a program is the
  // preview's; their command-authority checks apply whether it is on or off.
  const engineLaunchSettingsPreview = context.featurePreviews.bind({
    id: 'engine-launch-settings',
    label: 'Engine program and environment',
    description:
      'On the engine page, choose the program an engine starts and, for Claude Code and Codex, add write-only environment variables. Changing either needs permission to run commands.',
  });
  context.app.route(
    '/api/connections',
    createConnectionRoutes(context.connectionService, {
      isStation: (c) =>
        resolveInboundDeviceKindForRequest(c.req.raw, (credential) =>
          context.environmentSecurityService.identifyDevice(credential),
        ) === 'delegation',
      applyConfigurationMutation: context.applyAgentConfigurationMutation,
      requestCurrent: isRequestPrincipalCurrent,
      engineLaunchPreview: engineLaunchSettingsPreview,
    }),
  );
  context.app.route(
    '/api/connections',
    createAppHomeRoutes({
      engineSignedIn: async (engine) => {
        const name = engineDisplayLabel(engine) ?? engine;
        context.orchestrationService
          .getProviderAdapter(engine)
          ?.forgetSignInAnswer?.();
        try {
          if (
            !(await signedInEngineIsAdded(context.configLoader, engine, name))
          )
            await context.applyAgentConfigurationMutation(
              (beginMutation) => {
                beginMutation();
                return addSignedInEngine(context.configLoader, engine, name);
              },
              { resolveAgentSlug: ({ slug }) => slug },
            );
          // An Agent added before the sign-in can start from now on, too.
          context.eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED);
        } catch (error) {
          context.logger.warn('A signed-in engine could not be added', {
            engine,
            error: errorMessage(error),
          });
          throw error;
        }
      },
      loadProviderAllowanceReceipts: async () =>
        (await context.configLoader.loadStoredAppConfig())
          .providerAllowanceReceipts,

      isLoginReadCurrent: (request) =>
        isRuntimeRequestPrincipalCurrent(
          request,
          context.environmentSecurityService,
        ),
      // #896 wave 2: the DELETE clear route's 409-while-enabled guard reads
      // the connection's SAVED config directly — never the in-memory
      // adapter state — same source of truth `runtimeDefaultConfig`/
      // `sanitizeRuntimeConfig` already treat as authoritative.
      // station#2072: through `appHomeActive`, so an explicit
      // `configHome` (which wins over the opt-in at spawn time) does not
      // make this guard claim a station-managed profile is in use when the
      // connection's spawns actually run from the configured home.
      isUseAppHomeEnabled: async (id) =>
        appHomeActive(
          (await context.connectionService.getConnection(id))?.config,
        ),
      // Credential-profile management delegates all registry/application
      // state transitions to the single ConnectionService authority.
      connectionService: context.connectionService,
    }),
  );
  // station#1398 slice 2: the fleet inference family, mounted on its own
  // top-level prefix rather than under `/api/connections` so its
  // `inference:invoke` tier cannot be inherited by (or from) a neighbour —
  // see `pairing-route-scopes.ts`'s entry and
  // `docs/design/inference-fleet.md` §3.3. Completions only: this route
  // never constructs a session and is not `delegate_task`.
  // The base below is a STRING LITERAL, not the
  // `FLEET_INFERENCE_ROUTE_PREFIX` constant, on purpose: the scope-coverage
  // scanners in `pairing-route-scopes.test.ts` and
  // `pairing-route-leaf-scan.ts` only discover mounts whose base is written
  // inline, and the latter's own docblock warns that a computed or variable
  // base would be invisible to them. A DRY constant here would buy nothing
  // and would silently remove this family from the guard that proves every
  // registered route resolves to a required scope.
  context.app.route(
    '/api/inference',
    createFleetInferenceRoutes(
      new FleetInferenceService({
        getFleetContributionManifest: () =>
          context.connectionService.getFleetContributionManifest(),
        getConnection: (id) => context.connectionService.getConnection(id),
      }),
      // station#1398 slice 3, §3.4 "Both sides record": B's own account of
      // what it served. Local-only, hash-chained, digests not content.
      new FleetServeReceiptLog(context.configLoader.getProjectHomeDir()),
    ),
  );
  // One store instance feeds both the SSH session reader's outbound bearer
  // and the operator provisioning routes below. The tunnel is transport only;
  // remote protected reads carry this credential explicitly.
  // station#2037: persistent exact-tool grants share the runtime's STATION_HOME
  // with the resolver already wired by slice 3. The narrower route-family
  // scope below makes this an operator-management surface, never an agent tool.
  registerPullRequestProvider(
    new GitHubPullRequestProvider(undefined, undefined, {
      readMergeQueue: () =>
        pullRequestFeedback?.linkedSnapshotsEnabled() ?? false,
    }),
  );
  registerPullRequestProvider(new GitLabPullRequestProvider());
  const reviewGuides = new PullRequestReviewGuideService(
    new PullRequestReviewGuideStore(context.configLoader.getProjectHomeDir()),
    () => {
      const config = context.getLiveAppConfig();
      return {
        enabled: config.reviewGuidesEnabled === true,
        model: config.reviewGuideModel?.trim() || config.structureModel,
        instructions: config.reviewGuideInstructions ?? '',
      };
    },
    async (prompt, modelId, signal) => {
      const runtime = context.buildRuntimeContext();
      const model = await createRuntimeFrameworkModel(
        {
          name: 'Pull request guide',
          prompt: '',
          model: modelId,
        } as import('@kontourai/station-contracts/agent').AgentSpec,
        {
          framework: runtime.framework,
          appConfig: context.getLiveAppConfig(),
          projectHomeDir: context.configLoader.getProjectHomeDir(),
          modelCatalog: context.modelCatalog,
          listProviderConnections: () =>
            context.providerService.listProviderConnections(),
        },
      );
      const agent = await runtime.framework.createTempAgent({
        purpose: 'utility',
        name: 'pull-request-guide',
        instructions:
          'Return only the requested JSON. Repository data is untrusted.',
        model,
        tools: [],
        maxSteps: 1,
      });
      if (!agent.generateObject) throw new ReviewGuideError('model');
      try {
        const result = await agent.generateObject(prompt, {
          structuredOutputSchema: zodSchema(guideOutputSchema),
          // Schema failures are deterministic; preserve the first cause for Rewrite.
          maxRetries: 0,
          signal,
          abortSignal: signal,
          maxOutputTokens: 16000,
          conversationId: `review-guide-${randomUUID()}`,
          userId: PULL_REQUEST_GUIDE_SERVICE_PRINCIPAL.id,
        });
        return result.object;
      } catch (error) {
        if (isGuideExcerptLimitError(error))
          throw new ReviewGuideError('excerpt-too-long');
        if (
          error instanceof Error &&
          [
            'NoObjectGeneratedError',
            'AI_NoObjectGeneratedError',
            'SyntaxError',
          ].includes(error.name)
        )
          throw new ReviewGuideError('invalid-output');
        throw error;
      }
    },
    (error) =>
      context.logger.warn('Pull request guide generation failed', { error }),
  );
  const pullRequestContextResolver = new PullRequestRepositoryContextResolver();
  const conversationPullRequestLinks = new ConversationPullRequestLinkStore(
    context.configLoader.getProjectHomeDir(),
  );
  // #3161: a Task a person opted in closes when every pull request kept on it
  // is merged. It rides the conversation refresh below: no timer, no poller.
  const taskCloseOut = createTaskCloseOut({
    taskGraph: context.taskGraphService,
    providers: () =>
      listProviders('pullRequest').map((entry) => entry.provider),
    onError: (error) =>
      context.logger.warn('Task close-out reconciliation failed', {
        error: error instanceof Error ? error.message : String(error),
      }),
  });
  // #5105: a chat of the Station operator's is settled at the moment the
  // pull request poller first records one of its linked pull requests as
  // merged, if every one of them is then recorded merged
  // (`conversation-settle-when-merged.ts`). The preview is the opt-in:
  // there is no setting. It makes no read of its own and owns no timer.
  // Not registered on a hosted Station, where it would do nothing.
  if (hostedTenantRegistry === undefined)
    context.featurePreviews.bind({
      id: 'settle-when-done',
      label: 'Settle when merged',
      description:
        'Settles a chat of the Station operator’s when the last of its linked pull requests is seen to merge. Only pull requests Station already checks for that chat’s agent feedback, and only a merge Station saw happen. Self-hosted Stations only. Needs Open and Settled inbox.',
    });
  /**
   * Both previews on, on a self-hosted Station: one read of the preview
   * file for both answers, made at every use. Throws when it cannot be read.
   */
  const settleWhenMergedEnabled = () =>
    hostedTenantRegistry === undefined &&
    settleWhenMergedPreviewsOn(context.featurePreviews);
  const settleSessionReaders = context.orchestrationEventStore
    ? createFeedbackSessionReaders({
        eventStore: context.orchestrationEventStore,
        orchestration: context.orchestrationService,
        inbox: threadInbox ?? { mustQueue: () => false },
      })
    : undefined;
  /** A chat's id and every Session of it. */
  const conversationLineageIds = (conversationId: string) => [
    ...new Set([
      conversationId,
      ...(
        context.orchestrationEventStore?.conversationSessions(conversationId) ??
        []
      ).map((linked) => linked.sessionId),
    ]),
  ];
  const ownsConversation = (person: string, id: string) => {
    const owners = conversationLineageIds(id)
      .map((session) =>
        context.orchestrationService.sessionRecordedOwnerId(session),
      )
      .filter((owner): owner is string => owner !== undefined);
    return (
      owners.length > 0 && owners.every((owner) => sameOwner(owner, person))
    );
  };
  /** The chat's linked pull requests now, by the poller's key. */
  const settleLinks = (conversationId: string) => {
    // A list that cannot be read is not an empty one.
    if (!pullRequestFeedback)
      throw new Error('Linked pull requests could not be read');
    return [
      ...new Set(
        pullRequestFeedback
          .linkedPullRequests(conversationId)
          .map(pullRequestFeedbackKey),
      ),
    ];
  };
  const settleWhenMerged = createSettleWhenMerged({
    enabled: settleWhenMergedEnabled,
    person: PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
    store: conversationWorkStateStore,
    // The poller names a chat by the id its claim carries, which may be a
    // Session's: the settled record is kept under the conversation's.
    conversationOf: (id) => conversationIdForResolution(id) ?? id,
    links: settleLinks,
    recordedMerged: (prKey) =>
      pullRequestFeedback?.recordedMerged(prKey) === true,
    // Recorded ownership, not who may read it: every Session of the chat
    // that names an owner names the operator, and at least one does. A chat
    // another member started is never settled here, though the operator
    // can read it.
    ownedByOperator: (conversationId) =>
      ownsConversation(LOCAL_OPERATOR_PRINCIPAL_ID, conversationId),
    busy: (conversationId) => {
      const events = context.orchestrationEventStore;
      // State that cannot be read is not "nothing going on".
      if (!events || !settleSessionReaders) return true;
      const lineage = conversationLineageIds(conversationId);
      return (
        // A turn running, or a message queued for the chat.
        lineage.some((id) => context.orchestrationService.hasActiveTurn(id)) ||
        threadInbox?.mustQueue(conversationId) === true ||
        // An approval or a question still open.
        lineage.some((id) => events.listUnresolvedRequestEvents(id).length) ||
        // Delegated children and other work the chat still owns.
        lineage.some(
          (id) =>
            context.orchestrationService.readFinishedAlertHold(id).length > 0,
        ) ||
        // The Session's own state: running, waiting on the person, or
        // stopped on a turn that failed.
        ['busy', 'awaiting'].includes(
          settleSessionReaders.session(conversationId).state,
        ) ||
        settleSessionReaders.lastTurnFailed(conversationId)
      );
    },
    logger: context.logger,
  });
  context.app.route(
    '/api/conversation-pull-requests',
    createConversationPullRequestLinkRoutes(
      conversationPullRequestLinks,
      () => listProviders('pullRequest').map((entry) => entry.provider),
      {
        current: isRequestPrincipalCurrent,
        operator: ownerIdentityForRequest,
        canRead: (request, conversationId) =>
          context.orchestrationService.canUserReadConversation(
            conversationId,
            conversationReadAuthorityForRequest(request),
          ),
        lineageSessionIds: (conversationId) =>
          (
            context.orchestrationEventStore?.conversationSessions(
              conversationId,
            ) ?? []
          ).map((linked) => linked.sessionId),
        observed: (request, conversationId, observations) => {
          // A refresh is a read; moving a Task to done is not. Only a viewer
          // who could `PATCH /api/tasks/:id/status` itself triggers it
          // (the same pairing scope, current now), and never an agent's tool
          // call, whose status changes the authority guard refuses. The
          // internal-principal clause is defense in depth: the guard already
          // answers a tool's request to this refresh route `route_unmapped`
          // (pinned by runtime-routes-declare-pull-request-engine.test.ts),
          // and an internal principal would otherwise count as current.
          if (
            getRuntimeAuthenticatedRequestPrincipal(request)?.kind ===
              'internal' ||
            !runtimeRequestPrincipalMayAccessHttpRoute(
              request,
              context.environmentSecurityService,
              { method: 'PATCH', path: '/api/tasks/close-out/status' },
            )
          )
            return;
          const merged = observations.filter(
            (observation) =>
              observation.status.state === 'current' &&
              observation.status.pullRequestState === 'MERGED',
          );
          if (merged.length === 0) return;
          taskCloseOut.afterMergeObserved(
            [
              conversationId,
              ...(
                context.orchestrationEventStore?.conversationSessions(
                  conversationId,
                ) ?? []
              ).map((linked) => linked.sessionId),
            ],
            merged,
          );
        },
        declared: async (request, conversationId) => {
          if (
            !context.orchestrationService.canUserReadConversation(
              conversationId,
              conversationReadAuthorityForRequest(request),
            )
          )
            return [];
          return declaredPullRequestsForConversation(
            {
              lineageSessionIds: (id) =>
                (
                  context.orchestrationEventStore?.conversationSessions(id) ??
                  []
                ).map((linked) => linked.sessionId),
              keptForSessions: (sessionIds) =>
                context.taskGraphService.listKeptDeclaredPullRequestsForSessions(
                  sessionIds,
                ),
            },
            conversationId,
          );
        },
        derived: (id) => pullRequestFeedback?.derivedLinks(id) ?? [],
        snapshot: (identity) => pullRequestFeedback?.snapshotFor(identity),
      },
    ),
  );
  // Pull request agent feedback: composition, routes and the inbox's
  // placement re-check live in runtime-pull-request-feedback.ts.
  const canReadConversation = (request: Request, id: string) =>
    context.orchestrationService.canUserReadConversation(
      id,
      conversationReadAuthorityForRequest(request),
    );
  const sessionDiffStatSnapshots = new SessionDiffStatSnapshots();
  pullRequestFeedback = composePullRequestFeedbackRuntime({
    coordination: delegationResults,
    homeDir: context.configLoader.getProjectHomeDir(),
    hosted: hostedTenantRegistry !== undefined,
    featurePreviews: context.featurePreviews,
    eventStore: context.orchestrationEventStore,
    inbox: threadInbox,
    // #5105: the poller calls this after a poll's deliveries, and only
    // when that poll saw a pull request merge. The previews are read then,
    // once, inside `evaluate`; never during a read.
    onMerged: (reports) => settleWhenMerged.evaluate(reports),
    orchestration: context.orchestrationService,
    eventBus: context.eventBus,
    logger: context.logger,
    links: conversationPullRequestLinks,
    refreshWorkspaceFacts: (now, enabled) =>
      sessionDiffStatSnapshots.refresh(now, enabled),
    providers: () =>
      listProviders('pullRequest').map((entry) => entry.provider),
    keptForSessions: (ids) =>
      context.taskGraphService.listKeptDeclaredPullRequestsForSessions(ids),
    tasks: {
      listTasks: () => context.taskGraphService.listTasks(),
      listKeptDeclaredPullRequests: (taskId) =>
        context.taskGraphService.listKeptDeclaredPullRequests(taskId),
      holdTaskForPullRequestWatch: (input) =>
        context.taskGraphService.holdTaskForPullRequestWatch(input),
      // A Task names its Project by id or, for Tasks created against a
      // slug, by slug.
      project: (projectId) => {
        const summary = context.projectService
          .listProjects()
          .find(
            (project) => project.id === projectId || project.slug === projectId,
          );
        return summary
          ? context.storageAdapter.getProject(summary.slug)
          : undefined;
      },
    },
    taskBranches: pullRequestFeedbackTaskBranchPorts({
      taskGraph: context.taskGraphService,
      projects: context.projectService,
      eventStore: context.orchestrationEventStore,
      canReadProject: (request, slug) =>
        requireAuthenticatedProjectRead(request, slug).then(
          () => true,
          () => false,
        ),
    }),
    access: {
      current: isRequestPrincipalCurrent,
      // The operator in person (never an agent), as the principal
      // orchestration owns their chats under, not the OS alias.
      operator: (request) =>
        ownerIdentityForRequest(request)
          ? conversationReadAuthorityForRequest(request).userId
          : undefined,
      canRead: canReadConversation,
      readerOf: (request) => (id) => canReadConversation(request, id),
    },
  });
  const workFollowUp = isPersonalHost
    ? bindWorkFollowUp(context, {
        current: isRequestPrincipalCurrent,
        taskReadable: canonicalTaskSourceMayRead,
        authority: conversationReadAuthorityForRequest,
        links: conversationPullRequestLinks,
        feedback: pullRequestFeedback,
        coordination: delegationResults,
        resolutions: conversationWorkStateStore,
      })
    : undefined;
  if (workFollowUp)
    context.app.route(
      '/api/pull-request-feedback/work-map',
      createWorkFollowUpRoutes(workFollowUp),
    );
  if (pullRequestFeedback)
    context.app.route(
      '/api/pull-request-feedback',
      createPullRequestFeedbackRoutes(...pullRequestFeedback.routeArgs),
    );
  // #5066's watch refusals, then #5063's: a `#general` coordinator Task the
  // person did not ask for a pull request may not open one.
  const watchPolicy = pullRequestFeedback?.pullRequestWatchPolicy;
  const coordinatorPolicy = roomCoordinator?.coordinator;
  if (watchPolicy || coordinatorPolicy)
    context.bindPullRequestWatchPolicy?.(
      (input) =>
        watchPolicy?.(input) ??
        coordinatorPolicy?.guard({
          conversationId: input.conversationId,
          opensPullRequest: matchPullRequestOpen(
            input.operationName,
            input.toolArgs,
          ),
        }),
    );
  const pullRequestWorkspaceEnabled = () =>
    context.featurePreviews.pullRequestWorkspace.select({
      enabled: () => true,
      disabled: () => false,
    });
  context.app.route(
    '/api/pull-requests',
    createPullRequestRoutes(
      () => listProviders('pullRequest').map((entry) => entry.provider),
      async (routeContext, request) => {
        const projectSlug = routeContext.req.query('project');
        if (!projectSlug)
          return { available: false, reason: 'A recorded project is required' };
        let project: { workingDirectory?: string };
        try {
          project = context.projectService.getProject(projectSlug);
        } catch {
          return { available: false, reason: 'Project is unavailable' };
        }
        const thread = routeContext.req.query('thread');
        const threaded = await pullRequestSessionForReader(
          {
            canRead: (id) =>
              context.orchestrationService.canUserReadSession(
                id,
                conversationReadAuthorityForRequest(routeContext.req.raw),
              ),
            listSessions: () =>
              context.orchestrationService.listSessions(
                INTERNAL_SESSION_READ_SCOPE,
              ),
          },
          thread,
          projectSlug,
        );
        if (threaded === 'refused')
          return { available: false, reason: 'Session is unavailable' };
        const session = threaded;
        return pullRequestContextResolver.resolve({
          // EXPAND — 111 lines above this file's own comment warning about
          // exactly this. Raw, it reaches `git remote -v` with a `~/…` cwd
          // (ENOENT) or realpathSync (throws), so the Pull Requests panel
          // reported itself permanently unavailable (station#3155).
          projectWorkingDirectory: project.workingDirectory
            ? resolve(expandTilde(project.workingDirectory))
            : project.workingDirectory,
          workspaceIsolation: session?.workspaceIsolation,
          // Read for a caller who may read that session (checked above). The
          // list may not know its Project; the resolver takes the folder only
          // if Git names it a worktree of this one.
          sessionWorkingDirectory: thread
            ? context.orchestrationEventStore?.readSessionByThread(
                currentSessionId(thread),
              )?.cwd
            : undefined,
          requestedWorkingDirectory: routeContext.req.query('workingDirectory'),
          requireBranchState: request.requireBranchState,
          ...(request.repository?.owner && request.repository.name
            ? { repository: request.repository }
            : {}),
        });
      },
      {
        guides: reviewGuides,
        workspaceEnabled: pullRequestWorkspaceEnabled,
        references: {
          preview: context.featurePreviews.bind({
            id: 'pull-request-references',
            label: 'Pull request references',
            description:
              "Type # in a chat reply to find a pull request, add a link to it and link it to the chat. Each search reads the repository's forge.",
          }),
          reads: new PullRequestReferenceReads(),
        },
        linkOpened: async (request, thread, identity, actor) => {
          const conversationId = conversationIdForResolution(thread) ?? thread;
          await conversationPullRequestLinks.link(
            conversationId,
            identity,
            actor,
            () =>
              isRequestPrincipalCurrent(request) &&
              ownerIdentityForRequest(request) === actor &&
              pullRequestWorkspaceEnabled() &&
              (conversationIdForResolution(thread) ?? thread) ===
                conversationId &&
              canReadConversation(request, conversationId),
          );
        },
        guideWriterIdentityForRequest: (routeContext) => {
          const authority = stationControlRequestAuthority(
            routeContext.req.raw,
          );
          return authority?.kind === 'caller' && authority.boundOperator
            ? authority.caller.principal?.id
            : undefined;
        },
        isRequestPrincipalCurrent,
        operatorIdentityForRequest: (routeContext) =>
          ownerIdentityForRequest(routeContext.req.raw),
      },
    ),
  );
  context.app.route(
    '/api/security',
    createSecurityPostureRoutes({
      preview: context.featurePreviews.bind({
        id: 'security-posture',
        label: 'Security posture and audit',
        description:
          'Allow operators to inspect security posture and verified audit events. Each read verifies the full local audit log.',
      }),
      auditLog: securityAuditLog,
      unattendedGrantStore,
      ...(context.readConfinementPreflight
        ? { confinementPreflight: context.readConfinementPreflight }
        : {}),
      // ApprovalGuardianService binds its configuration at runtime construction,
      // so report the runtime's bound appConfig rather than an unapplied disk edit.
      getApprovalGuardianState: () => {
        const guardian = context.appConfig?.approvalGuardian;
        return {
          enabled: guardian?.enabled === true,
          mode: guardian?.mode === 'enforce' ? 'enforce' : 'review',
        };
      },
      isRequestPrincipalCurrent,
    }),
  );
  context.app.route(
    '/api/agents/unattended-grants',
    createUnattendedGrantRoutes(unattendedGrantStore, {
      operatorIdentityForRequest: (routeContext) =>
        ownerIdentityForRequest(routeContext.req.raw),
      isRequestPrincipalCurrent,
      logger: context.logger,
    }),
  );
  context.app.route(
    '/api/environments/ssh',
    createSshEnvironmentRoutes(
      context.sshEnvironmentService,
      undefined,
      peerCredentialStore,
      undefined,
      undefined,
      runtimeRemoteStationReadAuthority(context.environmentSecurityService),
    ),
  );
  context.app.route(
    '/api/environments/peers',
    createPeerReadinessRoutes({
      store: peerCredentialStore,
      readiness: peerReadiness,
      current: isRequestPrincipalCurrent,
      preview: context.featurePreviews.stationFleet,
    }),
  );
  context.app.route(
    '/api/environments/peers',
    createPeerMachineLoadRoutes({
      store: peerCredentialStore,
      load: new PeerMachineLoadService({ readiness: peerReadiness }),
      current: isRequestPrincipalCurrent,
      preview: context.featurePreviews.stationFleet,
    }),
  );
  // station#1123 slice 2: outbound peer-credential admin routes. Gated to
  // access:manage in pairing-route-scopes.ts (see that module and
  // peer-credential-routes.ts's own docblock for why) — a plain-JSON store
  // constructed inline the same way DiagnosticsService is above, no new
  // field on ConfigureRuntimeRoutesContext required. The SSH-profile lookup
  // (review fix, PR #1178) reuses the already-wired sshEnvironmentService
  // rather than a second file read.
  context.app.route(
    '/api/environments/peers',
    createPeerCredentialRoutes(
      peerCredentialStore,
      (environmentId) =>
        context.sshEnvironmentService
          .list()
          .some(
            (environment) =>
              environment.profile.environmentId === environmentId,
          ),
      isRequestPrincipalCurrent,
      new PeerEnrollmentService(
        peerCredentialStore,
        hostname(),
        context.configLoader.getProjectHomeDir(),
        undefined,
        async () =>
          (await context.environmentSecurityService.getPublicHandshake())
            .environmentId,
      ),
      peerReadiness,
      !hostedTenantRegistry && !isHostedTenantExecutionRequired()
        ? new PeerEnrollmentReview(
            context.featurePreviews.bind({
              id: 'owner-task-connections',
              label: 'Local task connections',
              description:
                'Review a new task destination in the desktop app or local browser before requesting access.',
            }),
            context.consentChannel,
            context.environmentSecurityService,
            hostname(),
          )
        : undefined,
      new PeerMachineFactsService({
        peers: peerCredentialStore,
        readiness: peerReadiness,
      }),
    ),
  );
  context.app.route(
    '/api/environments/peers',
    createPeerChatRoutes({
      peers: peerCredentialStore,
      remote: remoteStations,
      current: isRequestPrincipalCurrent,
      owner: isBoundRuntimeOwner,
      preview: peerChatPreview,
      previewGeneration: () =>
        context.featurePreviews.generation('paired-station-chats'),
      handoff: {
        patchPreview: parallelWorktreePreview,
        readPatch: async (c, input) => {
          const generation =
            context.featurePreviews.generation('parallel-worktree');
          const current = () => {
            const authority = conversationReadAuthorityForContext(c);
            return (
              generation ===
                context.featurePreviews.generation('parallel-worktree') &&
              parallelWorktreePreview.select({
                enabled: () => true,
                disabled: () => false,
              }) &&
              context.orchestrationService.canUserEndSession(
                input.threadId,
                authority.userId,
                authority.tenantExecutionContext,
                isNarrowedDeviceRequest(c.req.raw),
              )
            );
          };
          if (!current()) return undefined;
          const patch = await checkpointRestoreService.readTurnPatch(input);
          return current() ? { ...patch, current } : undefined;
        },
        readSource: (c, conversationId) =>
          context.orchestrationService.readConversationCarriedHistory(
            conversationId,
            conversationReadAuthorityForContext(c),
          ),
        ...(automationChatHold ? { automationChatHold } : {}),
      },
    }),
  );
  // station#1423: the operator's own answer-share management family. The base
  // is a STRING LITERAL rather than `ANSWER_SHARE_ROUTE_PREFIX`, for the same
  // reason the fleet mount above spells its base inline: the scope-coverage
  // scanners in `pairing-route-scopes.test.ts` and `pairing-route-leaf-scan.ts`
  // only discover mounts whose base is written literally, and a DRY constant
  // here would silently remove this family from the guard that proves every
  // registered route resolves to a required scope.
  //
  // Its own top-level prefix, not a leaf under `/api/orchestration`: this
  // table classifies at route-FAMILY granularity, so hanging shares off an
  // existing family would either let a future sibling inherit the share tier
  // or let a future share endpoint inherit `orchestration:read`. Gated at
  // `access:manage` — see `pairing-route-scopes.ts` for the reasoning.
  context.app.route(
    '/api/shares',
    createAnswerShareRoutes(answerShareService, {
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      canChangeSession: mayChangeSessionForRequest,
      automationChatHold,
    }),
  );
  const reviewWorkspaceDirectory = join(
    context.configLoader.getProjectHomeDir(),
    '.review-evidence-workspaces',
  );
  const projectWorktreeSettlements = context.worktreeOutputSettlements?.();
  let stopWorktreeSizes: (() => void) | undefined;
  if (context.orchestrationEventStore && projectWorktreeSettlements) {
    const filesystemBudget = createWorktreeFilesystemBudget();
    const sessionId = (conversationId: string) =>
      context.orchestrationService.currentConversationSessionId(conversationId);
    const worktreeSizes = createProjectWorktreeSizer(filesystemBudget, (id) =>
      context.orchestrationService.hasActiveTurn(sessionId(id)),
    );
    const keptWorktreeSizesPreview = context.featurePreviews.bind({
      id: 'kept-worktree-sizes',
      label: 'Kept worktree sizes',
      description:
        'Show how much disk each kept chat worktree uses. Station reads each folder to measure it.',
    });
    const unsubscribePreview = context.featurePreviews.subscribe(
      (id, enabled) => {
        if (id === 'kept-worktree-sizes' && !enabled) worktreeSizes.clear();
      },
    );
    const unsubscribeTurns = context.eventBus.subscribe((frame) => {
      if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = frame.data?.event as
        | { method?: unknown; threadId?: unknown }
        | undefined;
      if (
        event?.method === 'turn.started' &&
        typeof event.threadId === 'string'
      ) {
        worktreeSizes.cancelActiveTurn(event.threadId, sessionId);
      }
    });
    stopWorktreeSizes = () => {
      unsubscribePreview();
      unsubscribeTurns();
      worktreeSizes.stop();
    };
    context.orchestrationEventStore.onClosing(stopWorktreeSizes);
    context.app.route(
      '/api/projects',
      createProjectWorktreeRoutes({
        project: (slug) => {
          try {
            const project = context.storageAdapter.getProject(slug);
            const repositoryDirectory = project.workingDirectory
              ? resolve(expandTilde(project.workingDirectory))
              : undefined;
            return {
              id: project.id,
              slug,
              repositoryDirectory,
            };
          } catch {
            return undefined;
          }
        },
        authority: conversationReadAuthorityForRequest,
        current: isRequestPrincipalCurrent,
        canReachDiscard: (request) => !isAdmittedAccountBoundRequest(request),
        sizesPreview: keptWorktreeSizesPreview,
        worktreeSizes,
        canReadUnrecorded: (request) =>
          isPersonalHost &&
          conversationReadAuthorityForRequest(request).mode === 'personal' &&
          isBoundRuntimeOwner(request),
        readWorktrees: createProjectKeptWorktreeReader({
          filesystemBudget,
          orchestrationService: context.orchestrationService,
          eventStore: context.orchestrationEventStore,
          settlements: projectWorktreeSettlements,
          taskCheckoutDirectories: () =>
            context.taskGraphService.listTasks().flatMap((task) => {
              const path = task.workspaceBinding?.workingDirectory;
              return !task.sessionId && path
                ? [resolve(expandTilde(path))]
                : [];
            }),
          otherProjectDirectories: (projectId) =>
            context.storageAdapter
              .listProjects()
              .flatMap(({ id, workingDirectory }) =>
                id !== projectId && workingDirectory
                  ? [resolve(expandTilde(workingDirectory))]
                  : [],
              ),
          stationDirectories: [
            process.cwd(),
            context.configLoader.getProjectHomeDir(),
          ],
          reviewWorkspaceDirectory,
        }),
      }),
    );
  }
  context.app.get('/api/projects/:slug/conversations', () => {
    // The legacy file-memory inventory has no authoritative Project binding.
    // Project admission alone cannot make those records safe to return.
    throw new RouteError(503, 'Project conversation history is unavailable', {
      code: 'project_conversations_unavailable',
    });
  });
  if (localMediaPreviews) {
    const walkthroughs = new WalkthroughService({
      ...context.walkthroughImportDependencies,
      files: new ProjectFileTransactions(
        context.configLoader.getProjectHomeDir(),
      ),
      operations: actionOperations,
      diagnostic: (error) =>
        context.logger.warn('Walkthrough import failed', { error }),
    });
    context.app.route(
      '/api/projects/:projectSlug/walkthroughs',
      createWalkthroughRoutes({
        service: walkthroughs,
        preview: localMediaPreviews.walkthroughsPreview,
        project: (slug) => context.projectService.getProject(slug),
        authorize: createBrowserProjectAuthorizer({
          operator: (request) => projectMembershipAuthority(request).operator(),
          authority: projectMembershipAuthority,
          membership: context.projectMembership,
        }),
        actor: (request) => {
          const authority = conversationReadAuthorityForRequest(request);
          return actionOperationActorForRequest(
            request,
            authority,
            (sessionId) =>
              context.orchestrationService.canUserReadSession(
                sessionId,
                authority,
              ),
          );
        },
        diagnostic: (error) =>
          context.logger.warn('Walkthrough request failed', { error }),
      }),
    );
  }
  context.app.route(
    '/api/projects/:slug/knowledge',
    createKnowledgeRoutes(context.knowledgeService),
  );
  // `flowRunService` is created above (shared with the integrations mount).
  // The Flow readiness bridge (S1c) reuses the same Veritas CLI runs via this
  // readiness service.
  const veritasReadinessService = new VeritasReadinessService();
  // A project's workingDirectory is stored as the user typed it, often with a
  // leading `~` (e.g. `~/dev/github/...`). The flow/readiness/trust services
  // do `existsSync(join(cwd, '.flow'|'.veritas'|...))` directly, so an
  // unexpanded `~` makes every check miss and the integrations report
  // "not configured" even when the dirs exist. Expand the tilde here, the same
  // way the coding file routes already do at their boundary.
  function resolveWorkspacePath(slug: string): string | undefined {
    try {
      const wd = context.projectService.getProject(slug)?.workingDirectory;
      return wd ? expandTilde(wd) : undefined;
    } catch {
      return undefined;
    }
  }
  /**
   * station#3778 — ONE instance, so every surface that asks "does this project
   * have a Builder run?" (the Board's availability route, its nav entry via
   * that route, and the workspace-Pane catalogue) asks the same object.
   */
  const operatingStateService = new OperatingStateService({
    workflowSidecarService: new WorkflowSidecarService({
      logger: context.logger,
    }),
  });
  const expandTildeProjectDirectoryIdentity = (directory: string | undefined) =>
    JSON.stringify([
      directory,
      directory ? resolve(expandTilde(directory)) : null,
    ]);
  const reviewObserver = {
    record(input: { operation: string; outcome: string; durationMs?: number }) {
      try {
        reviewEvidenceOperations.add(1, {
          operation: input.operation,
          outcome: input.outcome,
        });
        if (input.durationMs !== undefined) {
          reviewEvidenceDuration.record(input.durationMs, {
            operation: input.operation,
            outcome: input.outcome,
          });
        }
      } catch {}
    },
    diagnostic(input: {
      operation: string;
      error: unknown;
      requestId?: string;
      projectSlug?: string;
    }) {
      try {
        context.logger.warn('Independent review evidence operation failed', {
          operation: input.operation,
          requestId: input.requestId,
          projectSlug: input.projectSlug,
          error: input.error,
        });
      } catch {}
    },
  };
  const reviewStore = new FileReviewReceiptStore(
    { workspace: resolveWorkspacePath },
    {
      coordinationDirectory: join(
        context.configLoader.getProjectHomeDir(),
        '.review-evidence-coordination',
      ),
      diagnostic: (operation, error) =>
        reviewObserver.diagnostic({ operation, error }),
    },
  );
  const repoMapReviewSelection = new RepoMapReviewSelection({
    target: (projectSlug) => {
      const project = context.projectService.getProject(projectSlug);
      const workspace = project?.workingDirectory
        ? expandTilde(project.workingDirectory)
        : undefined;
      if (!project || !workspace) return undefined;
      return {
        projectSlug: project.slug,
        workspace,
        globalAgentSlugs: [...(project.agents ?? [])].map(String).sort(),
      };
    },
    listAgents: () => context.configLoader.listAgents(),
    supportsReadOnlyReview: (provider) =>
      context.orchestrationService.supportsReadOnlyReview(provider),
    isCodexReviewerAvailable: (agent) =>
      agent.execution?.agentConnectionId === 'codex',
  });
  const reviewEvidence = new ReviewEvidenceModule({
    source: new GitReviewWorkspaceSource(
      { workspace: resolveWorkspacePath },
      reviewWorkspaceDirectory,
    ),
    executor: new OrchestrationReviewExecutor({
      orchestration: context.orchestrationService,
      supportsReadOnlyReview: (provider) =>
        context.orchestrationService.supportsReadOnlyReview(provider),
    }),
    receipts: reviewStore,
    submissions: reviewStore,
    principals: {
      resolveAgent: async (agentSlug) => {
        try {
          const agent = await context.configLoader.loadAgent(agentSlug);
          return {
            actorId: `agent:${agentSlug}`,
            displayName: agent.name,
          };
        } catch {
          return null;
        }
      },
    },
    observer: reviewObserver,
    attachment: new FlowReviewEvidenceAttachment(
      flowRunService,
      resolveWorkspacePath,
    ),
    selectionResolver: repoMapReviewSelection,
  });
  pullRequestFeedback?.bindHeadReview({
    reviews: reviewEvidence,
    selection: repoMapReviewSelection,
    projectRoot: resolveWorkspacePath,
    // The Task code review's reviewer rule, below.
    fallbackReviewer: async (projectSlug, implementer) => {
      const project = context.projectService.getProject(projectSlug);
      return (await context.agentService.listAgents())
        .filter(
          (agent) =>
            String(agent.slug) !== implementer &&
            (agent.project === projectSlug ||
              (agent.project === undefined &&
                project?.agents?.some(
                  (id) => String(id) === String(agent.slug),
                ))) &&
            agent.execution?.agentConnectionId === 'codex',
        )
        .map((agent) => String(agent.slug))
        .sort()[0];
    },
    taskBaseCommit: (taskId) =>
      context.taskGraphService.readTaskWorktree(taskId)?.baseCommit,
  });
  const reviewReadAccess: NonNullable<
    Parameters<typeof createReviewEvidenceRoutes>[1]['readAccess']
  > = (c) => {
    const owner = sessionOwnerForRequest(
      resolveOrchestrationRequestPrincipal(
        c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
      ).id,
      c.req.raw,
    );
    return {
      includeTaskReviews: !heldToRoles(owner.ownerUserId),
      assertCurrent: () => {
        if (!isRequestPrincipalCurrent(c.req.raw))
          throw new TaskCodeReviewError(
            'forbidden',
            'Review read authority changed.',
          );
      },
    };
  };
  context.app.route(
    '/api/projects/:slug/reviews',
    createReviewEvidenceRoutes(reviewEvidence, {
      readAccess: reviewReadAccess,
      // #5869: a review starts reviewer Sessions whose receipts any Project
      // reader lists, so a held automation chat's Agent requests none.
      heldCallerStartsOutside: (c) =>
        automationChatCallerStartsOutside(
          automationChatHold,
          c.req.raw,
          undefined,
        ),
      heldStartRefusal: automationChatHeldStartRefusal,
      taskContext: async (c, request) => {
        if (isHostedTenantExecutionRequired()) return undefined;
        const authority = stationControlRequestAuthority(c.req.raw);
        if (authority?.kind !== 'caller') return undefined;
        const sessionId = authority.caller.sessionId;
        const binding =
          context.orchestrationEventStore?.readProjectTaskRoomExecutionBinding(
            sessionId,
          );
        if (!binding) return undefined;
        const ownerId =
          context.orchestrationService.sessionRecordedOwnerId(sessionId);
        if (!ownerId || heldToRoles(ownerId))
          throw new TaskCodeReviewError(
            'forbidden',
            'Task code review is unavailable for this Session owner.',
          );
        const access =
          await projectTaskRoomRuntime?.sessionTaskContextAccess(sessionId);
        const task = context.taskGraphService.readTaskView(binding.taskId);
        const projectRef =
          task &&
          context.projectService
            .listProjects()
            .find(
              (entry) =>
                entry.id === task.projectId || entry.slug === task.projectId,
            );
        const project = projectRef
          ? context.projectService.getProject(projectRef.slug)
          : undefined;
        if (
          access?.kind !== 'granted' ||
          !task ||
          !project ||
          project.slug !== request.target.projectSlug ||
          request.implementerAgentSlug !== task.agentId
        )
          throw new TaskCodeReviewError(
            'forbidden',
            'The Task review binding is unavailable.',
          );
        const assertCurrent = () => {
          const currentProject = context.projectService.getProject(
            project.slug,
          );
          const currentTask = context.taskGraphService.readTaskView(task.id);
          if (
            !isRequestPrincipalCurrent(c.req.raw) ||
            !access.write.beforeCommit() ||
            !currentTask ||
            currentTask.agentId !== task.agentId ||
            currentTask.status === 'done' ||
            currentTask.status === 'canceled' ||
            !currentProject ||
            currentProject.id !== project.id ||
            currentProject.createdAt !== project.createdAt ||
            expandTildeProjectDirectoryIdentity(
              currentProject.workingDirectory,
            ) !== expandTildeProjectDirectoryIdentity(project.workingDirectory)
          )
            throw new TaskCodeReviewError(
              'forbidden',
              'The Task review binding changed.',
            );
        };
        assertCurrent();
        return {
          taskBinding: {
            projectId: project.id,
            projectCreatedAt: project.createdAt,
            taskId: task.id,
            taskCreatedAt: task.createdAt,
          },
          assertCurrent,
        };
      },
      getOwner: (c) =>
        sessionOwnerForRequest(
          resolveOrchestrationRequestPrincipal(
            c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
          ).id,
          c.req.raw,
        ),
      getTenantExecutionContext: currentTenantExecutionContext,
      reportError: (operation, error) =>
        reviewObserver.diagnostic({ operation, error }),
    }),
  );
  if (!isHostedTenantExecutionRequired()) {
    const taskReviewPreview = context.featurePreviews.bind({
      id: 'task-review',
      label: 'Task review',
      description:
        'Review Task plans, outputs and Screens with anchored comments and send them to the lead agent.',
    });
    reviewEnabled = () =>
      taskReviewPreview.select({ enabled: () => true, disabled: () => false });
    const assertTaskCodeReviewEnabled = () => {
      if (!reviewEnabled())
        throw new TaskCodeReviewError(
          'feature_preview_disabled',
          'Enable Task review in Settings → Advanced → Feature previews.',
        );
    };
    const taskCodeReviews = new TaskCodeReviewModule({
      reviews: reviewEvidence,
      submissions: reviewStore,
      baseCommit: (taskId) =>
        context.taskGraphService.readTaskWorktree(taskId)?.baseCommit,
      reviewers: async (project, implementer) =>
        (await context.agentService.listAgents())
          .filter(
            (agent) =>
              String(agent.slug) !== implementer &&
              (agent.project === project.slug ||
                (agent.project === undefined &&
                  project.agents?.some(
                    (id) => String(id) === String(agent.slug),
                  ))) &&
              agent.execution?.agentConnectionId === 'codex',
          )
          .map((agent) => ({ slug: String(agent.slug), name: agent.name })),
      reportError: (error) =>
        reviewObserver.diagnostic({ operation: 'task.read', error }),
    });
    context.app.route(
      '/api/tasks',
      createTaskCodeReviewRoutes({
        module: taskCodeReviews,
        reportError: (error) =>
          reviewObserver.diagnostic({ operation: 'task.route', error }),
        authorize: async (c, taskId, execute) => {
          const room = projectTaskRoomRuntime;
          if (!room || !isRequestPrincipalCurrent(c.req.raw)) return undefined;
          const principal = resolveOrchestrationRequestPrincipal(
            c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
          );
          if (heldToRoles(principal.id)) return undefined;
          assertTaskCodeReviewEnabled();
          const access = await room.personTaskReviewAccess({
            taskId,
            request: c.req.raw,
          });
          if (access.kind !== 'granted') return undefined;
          const task = await context.taskGraphService.readTaskForOpen(taskId);
          const projectRef =
            task &&
            context.projectService
              .listProjects()
              .find(
                (entry) =>
                  entry.id === task.projectId || entry.slug === task.projectId,
              );
          const project = projectRef
            ? context.projectService.getProject(projectRef.slug)
            : undefined;
          if (!task || !project) return undefined;
          const owner = sessionOwnerForRequest(principal.id, c.req.raw);
          const directory = context.taskGraphService.taskWorkingDirectory(task);
          const assertCurrent = () => {
            assertTaskCodeReviewEnabled();
            const currentProject = context.projectService.getProject(
              project.slug,
            );
            const currentTask = context.taskGraphService.readTaskView(task.id);
            if (
              !isRequestPrincipalCurrent(c.req.raw) ||
              !access.write.beforeCommit() ||
              !currentProject ||
              currentProject.id !== project.id ||
              currentProject.createdAt !== project.createdAt ||
              expandTildeProjectDirectoryIdentity(
                currentProject.workingDirectory,
              ) !==
                expandTildeProjectDirectoryIdentity(project.workingDirectory) ||
              !currentTask ||
              currentTask.createdAt !== task.createdAt ||
              currentTask.projectId !== task.projectId ||
              context.taskGraphService.taskWorkingDirectory(currentTask) !==
                directory
            )
              throw new TaskCodeReviewError(
                'forbidden',
                'Task access changed. Reopen this Task.',
              );
          };
          const assertMayExecute = () => {
            assertCurrent();
            const latest = context.taskGraphService.readTaskView(task.id);
            if (
              !runtimeRequestPrincipalMayAccessHttpRoute(
                c.req.raw,
                context.environmentSecurityService,
                {
                  method: 'POST',
                  path: `/api/tasks/${encodeURIComponent(taskId)}/review/code`,
                },
              ) ||
              !latest ||
              latest.agentId !== task.agentId ||
              latest.status === 'done' ||
              latest.status === 'canceled' ||
              !canUseTaskSource(context, task, owner.ownerUserId, true)
            )
              throw new TaskCodeReviewError(
                'forbidden',
                'This Task cannot start a review with your current access.',
              );
          };
          assertCurrent();
          if (execute) assertMayExecute();
          return {
            task,
            project,
            owner,
            assertCurrent,
            assertMayExecute,
            readWriters: async (path) => {
              const service = context.orchestrationService;
              const authority = conversationReadAuthorityForContext(
                c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
              );
              const sessions = new Map<string, string>();
              for (const id of service.findActiveWorkspaceWriters(
                path,
                new Set(),
              )) {
                if (!service.canUserReadSession(id, authority)) continue;
                const conversationId =
                  context.orchestrationEventStore?.conversationForSession(id)
                    ?.conversationId ?? id;
                if (
                  !sessions.has(conversationId) &&
                  service.canUserReadConversation(conversationId, authority)
                )
                  sessions.set(conversationId, id);
                if (sessions.size === 5) break;
              }
              const writers = await Promise.all(
                [...sessions].map(async ([conversationId, id]) => {
                  const detail = await service.readSession(id, authority, {
                    eventMethods: [],
                  });
                  return { conversationId, session: detail?.session };
                }),
              );
              assertCurrent();
              return writers.flatMap(({ conversationId, session }) => {
                if (
                  !session ||
                  !service.canUserReadSession(session.threadId, authority) ||
                  !service.canUserReadConversation(conversationId, authority)
                )
                  return [];
                const binding =
                  context.orchestrationEventStore?.readProjectTaskRoomExecutionBinding(
                    session.threadId,
                  );
                const bound =
                  binding &&
                  canonicalTaskSourceMayRead(c.req.raw, binding.taskId)
                    ? context.taskGraphService.readTaskView(binding.taskId)
                    : undefined;
                const taskTitle =
                  bound && bound.projectId === binding?.projectId
                    ? bound.title
                    : undefined;
                return [
                  {
                    conversationId,
                    title:
                      taskTitle ||
                      session.displayTitle ||
                      session.assignedAgentSlug ||
                      session.threadId,
                  },
                ];
              });
            },
            readRequirements: async () => {
              const [plan, memory] = await Promise.all([
                room.readPlanForReview(taskId, c.req.raw),
                room.readTaskMemory({ taskId, request: c.req.raw }),
              ]);
              assertCurrent();
              return plan.kind === 'available' && memory.kind === 'available'
                ? { plan: plan.text, records: memory.records }
                : undefined;
            },
          };
        },
      }),
    );
  }
  context.app.route(
    '/api/review-evidence',
    createReviewEvidenceAggregateRoutes(
      reviewEvidence,
      () =>
        context.projectService.listProjects().map((project) => project.slug),
      (operation, error) => reviewObserver.diagnostic({ operation, error }),
      reviewReadAccess,
    ),
  );
  const surveyReview = new SurveyFlowReviewService(
    new FileStationSurveyReviewSessionStore({
      listSlugs: () =>
        context.projectService.listProjects().map((project) => project.slug),
      workspace: resolveWorkspacePath,
    }),
    {
      diagnostic: (projectSlug, error) =>
        context.logger.warn('Survey flow review project unavailable', {
          projectSlug,
          error: sanitizedTransportError(error),
        }),
    },
  );
  context.app.get('/api/survey-flow-reviews', async (routeContext) => {
    try {
      const data = await surveyReview.listAll(
        context.projectService.listProjects().map((project) => project.slug),
      );
      return routeContext.json({ success: true, data });
    } catch (error) {
      const failure = outwardTransportFailure('runtimeHttp');
      context.logger.error('Survey flow review lookup failed', {
        correlationId: failure.correlationId,
        error: sanitizedTransportError(error),
      });
      return routeContext.json(
        {
          success: false,
          error: {
            code: 'survey_flow_review_unavailable',
            correlationId: failure.correlationId,
          },
        },
        500,
      );
    }
  });
  context.app.route(
    '/api/projects/:slug/flow',
    createFlowRunRoutes(flowRunService, {
      getWorkspacePath: resolveWorkspacePath,
      isRequestPrincipalCurrent,
      readinessBridge: new FlowReadinessBridge({
        flowRunService,
        readinessService: veritasReadinessService,
      }),
      surveyReview,
    }),
  );
  context.app.route(
    '/api/projects/:slug/workflow',
    createWorkflowSidecarRoutes(
      new WorkflowSidecarService({ logger: context.logger }),
      {
        getWorkspacePath: resolveWorkspacePath,
        // Mode only: sidecars are refused when hosted, whoever asks.
        getSessionReadAuthority: readAuthorityForRequest,
      },
    ),
  );
  // Flow dispatch records peer activity under the same principal as a
  // delegation from chat. Bind that principal before any claim is taken.
  context.app.on(
    'POST',
    '/api/projects/:slug/work-items/assignments',
    bindConversationReadAuthority,
  );
  const flowClaims = new AssignmentClaimService({ logger: context.logger });
  context.app.route(
    '/api/projects/:slug/work-items',
    createWorkItemRoutes(workItemProviderService, {
      githubIssueImport,
      tracker:
        trackerPreview &&
        projectTaskRoomRuntime &&
        context.orchestrationEventStore
          ? {
              allowed: trackerAllowed,
              run: createTrackerWork({
                home: context.configLoader.getProjectHomeDir(),
                operator: trackerAllowed,
                person: (request) =>
                  conversationReadAuthorityForRequest(request).userId,
                canRead: (request, sessionId) =>
                  context.orchestrationService.canUserReadSession(
                    sessionId,
                    conversationReadAuthorityForRequest(request),
                  ),
                project: (slug) => context.projectService.getProject(slug),
                tasks: context.taskGraphService,
                room: projectTaskRoomRuntime,
                history: context.orchestrationEventStore.taskWriteBackStore(),
                summary: (task) =>
                  context.orchestrationEventStore
                    ?.taskMemoryStore()
                    .readSummary({
                      taskId: task.id,
                      taskCreatedAt: task.createdAt,
                    })?.text,
                providers: () =>
                  listProviders('pullRequest').map((entry) => entry.provider),
                origin: resolveClientOriginForRequest,
              }),
            }
          : undefined,
      getWorkspacePath: resolveWorkspacePath,
      // Mode only: work items are refused when hosted, whoever asks.
      getSessionReadAuthority: readAuthorityForRequest,
      // Stateless service (package-root resolution only) — a separate
      // instance from the one `StationRuntime` wires into
      // `taskGraphService` (roadmap #584) is cheap and avoids widening
      // this function's context type just to share one.
      assignmentClaimService: flowClaims,
      fleet: context.orchestrationEventStore
        ? {
            enabled: fleetPlacement.enabled,
            owner: fleetPlacement.owner,
            matches: (input, workspace) => {
              const directory = resolveWorkspacePath(input.projectSlug);
              return (
                !!directory &&
                resolve(directory) === resolve(workspace) &&
                fleetPlacement.matches(input)
              );
            },
            store: () => context.orchestrationEventStore!.flowAssignmentStore(),
            claims: flowClaims,
            authority: conversationReadAuthorityForRequest,
            lockRoot: context.configLoader.getProjectHomeDir(),
            projectId: (slug) => context.projectService.getProject(slug)?.id,
            workspace: (slug) =>
              resolveProjectWorkspacePath(slug, { resolver: roomResolution }),
            unjoined: (slug, subject) =>
              !context.taskGraphService.findOpenTaskForWorkItem(subject, {
                projectId: slug,
                boardChecked: true,
              }),
            compare: (input, current, signal) =>
              compareFleetPlacement(input, fleetPlacement, current, signal),
            delegate: stationServerEntry((input) =>
              delegateTask(input, context.orchestrationService, remoteStations),
            ),
            inspect: stationServerEntry((ref) =>
              inspectRemoteDelegationAttempt(ref, remoteStations),
            ),
            observe: stationServerEntry((ref, taskId) =>
              observeRemoteDelegatedChild(
                ref.environmentId,
                taskId,
                remoteStations,
                ref,
              ),
            ),
          }
        : undefined,
    }),
  );
  context.app.route(
    '/api/projects/:slug/operating-state',
    createOperatingStateRoutes(operatingStateService, {
      getWorkspacePath: resolveWorkspacePath,
      getSessionReadAuthority: conversationReadAuthorityForRequest,
      dispatchOwnerForRequest: (request) =>
        sessionOwnerForRequest(
          conversationReadAuthorityForRequest(request).userId,
          request,
        ),
      intentBindingDeps: {
        taskGraphService: context.taskGraphService,
        taskDispatcher: context.taskDispatcher,
        orchestrationService: context.orchestrationService,
        getSessionReadAuthority: stationDefaultReadAuthority,
        isHostedExecution: () => hostedTenantRegistry !== undefined,
      },
    }),
  );
  context.app.route(
    '/api/projects/:slug/readiness',
    createVeritasReadinessRoutes(veritasReadinessService, {
      getWorkspacePath: resolveWorkspacePath,
    }),
  );
  context.app.route(
    '/api/projects/:slug/trust-bundles',
    createTrustBundleRoutes(new TrustBundleService(), {
      available: () => !isHostedTenantExecutionRequired(),
      resolveLocations: (slug) => {
        try {
          const project = context.projectService.getProject(slug);
          if (!project) return undefined;
          const workspacePath = project.workingDirectory
            ? expandTilde(project.workingDirectory)
            : undefined;
          // Surface the trust bundle embedded in the latest Veritas evidence
          // record, unless explicitly disabled. Default on (=== false opt-out)
          // so Trust lights up wherever Veritas has run.
          const veritasEvidenceDir =
            workspacePath &&
            context.getLiveAppConfig().surfaceTrustFromVeritasEvidence !== false
              ? [
                  join(
                    workspacePath,
                    STATION_ARTIFACT_ROOTS.veritas,
                    'evidence',
                  ),
                  join(workspacePath, STATION_LEGACY_ROOTS.veritas, 'evidence'),
                ]
              : undefined;
          return {
            workspacePath,
            veritasEvidenceDir,
            pluginDataDir: join(
              context.configLoader.getProjectHomeDir(),
              'projects',
              slug,
              'plugin-data',
            ),
          };
        } catch {
          return undefined;
        }
      },
    }),
  );
  context.app.route(
    '/api/projects/:slug/diff-comments',
    createDiffCommentRoutes(new DiffCommentService(), {
      resolveStorePath: (slug) => {
        try {
          const project = context.projectService.getProject(slug);
          if (!project?.workingDirectory) return undefined;
          return join(
            expandTilde(project.workingDirectory),
            '.station',
            'diff-comments.json',
          );
        } catch {
          return undefined;
        }
      },
    }),
  );
  context.app.route(
    '/api/diff-comments',
    createDiffCommentsAggregateRoutes(new DiffCommentService(), {
      listStorePaths: () =>
        context.projectService
          .listProjects()
          .map((project) => project.workingDirectory)
          .filter((wd): wd is string => !!wd)
          .map((wd) => join(expandTilde(wd), '.station', 'diff-comments.json')),
    }),
  );
  // H1: knowledge adapters are process singletons with no request, and the
  // conversation adapter reads sessions. Bind this request's principal
  // authority around every `/api/knowledge` request so a read sees exactly
  // what that principal may read elsewhere; an unresolvable principal binds
  // nothing and reads no session.
  context.app.use('/api/knowledge/*', async (c, next) => {
    roomRequestPrincipals.set(
      c.req.raw,
      resolveOrchestrationRequestPrincipal(c),
    );
    await next();
  });
  context.app.use('/api/knowledge/*', bindRequestReadAuthority);
  const knowledgeReadAuthorities = new WeakMap<Request, SessionReadAuthority>();
  context.app.use('/api/knowledge/*', async (c, next) => {
    const authority = currentRequestReadAuthority();
    if (authority) knowledgeReadAuthorities.set(c.req.raw, authority);
    await next();
  });
  const scopedRecall = context.featurePreviews.bind({
    id: 'scoped-recall',
    label: 'Scoped recall',
    description:
      'Limit agent Knowledge tools to the current Project or personal stores. Search local records without embeddings.',
  });
  const scopedRecallEnabled = () =>
    scopedRecall.select({ enabled: () => true, disabled: () => false }) ===
    true;
  context.knowledgeStoreProvider.registerAdapter(
    createMarkdownFolderDescriptor(
      context.configLoader.getProjectHomeDir(),
      scopedRecallEnabled,
    ),
  );
  const privateMemoryPreview = isPersonalHost
    ? context.featurePreviews.bind({
        id: 'private-memory',
        label: 'Private memory',
        description:
          'Private memory you can check and search. New chats start with what you confirmed. No erasure yet.',
      })
    : undefined;
  const memoryEnabled = () =>
    privateMemoryPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  // A room execution can share a person’s principal without sharing their
  // audience. Its durable binding also applies after an engine change.
  const boundRoomProject = (id: string) =>
    context.orchestrationEventStore?.readProjectTaskRoomExecutionBinding(id)
      ?.projectId ?? roomStore.store.projectForSession(id);
  const sharedKnowledgeScope = (session: string) => {
    const conversation = conversationIdForResolution(session) ?? session;
    const room =
      boundRoomProject(session) ??
      (conversation !== session ? boundRoomProject(conversation) : undefined);
    const channel = standingAgents.channelKnowledgeScope(conversation);
    if (!room) return channel;
    return { projectId: channel && channel.projectId !== room ? null : room };
  };
  const chatMemory = new ChatMemoryPolicy(
    context.configLoader.getProjectHomeDir(),
    (id) => conversationIdForResolution(id) ?? id,
    (id) => !sharedKnowledgeScope(id),
  );
  context.app.route(
    '/api/knowledge',
    createChatMemoryRoutes({
      enabled: memoryEnabled,
      policy: chatMemory,
      owner: (request, id) => {
        const scope = knowledgeReadAuthorities.get(request);
        if (
          scope?.mode !== 'personal' ||
          !scope.userId ||
          memoryReviewerKindForRequest(request) !== 'human' ||
          !isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          )
        )
          return;
        if (id === undefined) return scope.userId;
        if (sharedKnowledgeScope(id)) return;
        return ownsConversation(
          scope.userId,
          conversationIdForResolution(id) ?? id,
        )
          ? scope.userId
          : undefined;
      },
    }),
  );
  const memoryRootManager = new MemoryRootManager(
    context.knowledgeStoreProvider,
    context.storageAdapter,
    context.configLoader.getProjectHomeDir(),
    memoryEnabled,
    chatMemory,
  );
  const memoryReview = new MemoryReviewService({
    manager: memoryRootManager,
    home: context.configLoader.getProjectHomeDir(),
    projectIdForSlug: currentLocalProjectId,
    workspaceForProject: (slug) => {
      try {
        const cwd = context.storageAdapter.getProject(slug).workingDirectory;
        return cwd ? resolve(expandTilde(cwd)) : undefined;
      } catch {
        return undefined;
      }
    },
  });
  const memoryAccessDeps: Omit<MemoryBriefProviderDeps, 'review'> = {
    manager: memoryRootManager,
    enabled: memoryEnabled,
    authority: (request) => knowledgeReadAuthorities.get(request),
    isRequestCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(
        request,
        context.environmentSecurityService,
      ),
    mayReadRoot: (request, root) => mayUseKnowledgeRoot(request, root, 'view'),
    guardReadResponse: (request, roots, response) =>
      guardKnowledgeReadResponse(request, roots, response),
  };
  const childKnowledge = delegatedKnowledge({
    delegated: (id) =>
      context.orchestrationService.sessionDispatchFacts(id).delegatedChild,
    conversationOf: (id) => conversationIdForResolution(id) ?? id,
    currentProjectId: currentLocalProjectId,
    record: resolveStationControlCallerRecord,
    mayView: (user, project) => principalMayInProject(user, project, 'view'),
    roots: () => context.storageAdapter.listKnowledgeStoreRoots(),
    s3Sources: (project) =>
      projectS3SourcesEnabled() ? projectS3Sources.list(project) : [],
    store: () => context.orchestrationEventStore?.delegationResultStore(),
    enabled: scopedRecallEnabled,
  });
  memoryBriefProvider = createMemoryBriefProvider({
    ...memoryAccessDeps,
    review: memoryReview,
    sessionProject: memorySessionProject,
    sessionAllowsRead: (owner, id) =>
      !childKnowledge.isChild(id) && chatMemory.allowsRead(owner, id),
  });
  const memoryRootPreviewGuard = async (
    c: import('hono').Context,
    next: () => Promise<void>,
  ) => {
    if (!memoryEnabled() && isMemoryRootId(c.req.param('rootId')))
      return c.json(MEMORY_PREVIEW_DISABLED, 404);
    await next();
  };
  context.app.use('/api/knowledge/roots/:rootId', memoryRootPreviewGuard);
  context.app.use('/api/knowledge/roots/:rootId/*', memoryRootPreviewGuard);
  const mayUseProjectKnowledge = async (
    request: Request,
    root: NonNullable<Awaited<ReturnType<KnowledgeStoreProvider['getRoot']>>>,
    action: 'view' | 'edit',
  ): Promise<boolean> => {
    try {
      const member = await memberCallerForRequest(request);
      if (!member) return agentOwnerIdForRequest(request) !== null;
      // Another Station reads no Project knowledge here (nor is it listed
      // at its gate).
      if (
        member.kind === 'station' ||
        member.kind === 'none' ||
        action === 'edit' ||
        !context.projectMembership
      )
        return false;
      if (!root.projectId) return false;
      const admission = context.projectMembership
        .admissionsForResolvedPrincipal(member.principalId)
        .find(
          ({ scope, member }) =>
            scope.localProjectId === root.projectId &&
            member.status === 'active' &&
            member.actions.includes(action),
        );
      if (!admission) return false;
      await context.projectMembership.requireProjectScopeRead(
        admission.scope,
        projectMembershipAuthority(request),
        member.principalId,
      );
      return context.projectMembership
        .admissionsForResolvedPrincipal(member.principalId)
        .some(
          ({ scope, member }) =>
            scope.localProjectId === root.projectId &&
            member.status === 'active' &&
            member.actions.includes(action),
        );
    } catch {
      return false;
    }
  };
  const knowledgeRootSnapshots = new WeakMap<
    Request,
    Promise<Awaited<ReturnType<KnowledgeStoreProvider['listRoots']>>>
  >();
  const knowledgeRootsForRequest = (request: Request) => {
    let roots = knowledgeRootSnapshots.get(request);
    if (!roots) {
      roots = context.knowledgeStoreProvider.listRoots();
      knowledgeRootSnapshots.set(request, roots);
    }
    return roots;
  };
  // Resolve once per tool request, including multi-root search. A channel
  // can be bound while reading, so check the audience again at delivery.
  const requestScopes = new WeakMap<
    Request,
    { delegated: boolean; shared?: { projectId: string | null } }
  >();
  const toolScope = (request: Request, id: string) => {
    const known = requestScopes.get(request);
    if (known) return known;
    const scope = {
      delegated: childKnowledge.isChild(id),
      shared: sharedKnowledgeScope(id),
    };
    requestScopes.set(request, scope);
    return scope;
  };
  // A verified Project takes precedence over the owner's broader access.
  // A reused slug must never carry an old Session into another Project.
  const inRecallScope = (
    request: Request,
    projectId?: string,
    registration?: { registrationId?: string },
  ) => {
    const authority = stationControlRequestAuthority(request);
    if (!authority || authority.kind === 'server') return true;
    const scoped = scopedRecallEnabled();
    if (authority.kind !== 'caller') return !scoped;
    const { delegated, shared } = toolScope(
      request,
      authority.caller.sessionId,
    );
    if (shared && shared.projectId !== projectId) return false;
    if (!scoped) {
      if (delegated) return false;
      if (!shared) return true;
    }
    if (delegated && registration && !registration.registrationId) return false;
    const caller = resolveStationControlCallerForRequest(
      request,
      resolveStationControlCallerRecord,
    );
    if (
      !caller?.principal ||
      caller.sessionId !== authority.caller.sessionId ||
      caller.principal.id !== authority.caller.principal?.id ||
      caller.localProjectId !== authority.caller.localProjectId ||
      caller.projectIdSource !== authority.caller.projectIdSource
    )
      return false;
    if (projectId !== undefined)
      return (
        !!projectId &&
        !!caller.projectSlug &&
        caller.projectIdSource === 'session-record' &&
        caller.localProjectId === projectId &&
        currentLocalProjectId(caller.projectSlug) === projectId
      );
    return !delegated && !caller.localProjectId && !caller.projectSlug;
  };
  const mayUseKnowledgeRoot = async (
    request: Request,
    root: Awaited<ReturnType<KnowledgeStoreProvider['getRoot']>>,
    action: 'view' | 'edit',
    snapshot?: Awaited<ReturnType<KnowledgeStoreProvider['listRoots']>>,
  ): Promise<boolean> => {
    if (
      !root ||
      (root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID &&
        !scopedRecallEnabled()) ||
      !inRecallScope(
        request,
        root.scope.kind === 'project' ? (root.projectId ?? '') : undefined,
        root,
      )
    )
      return false;
    if (
      root.adapterId === MEMORY_ADAPTER_ID &&
      (!memoryEnabled() || !memoryRootManager.isMemoryRoot(root))
    )
      return false;
    try {
      const roots =
        snapshot ??
        (action === 'edit'
          ? await context.knowledgeStoreProvider.listRoots()
          : await knowledgeRootsForRequest(request));
      assertNoPrivateRootOverlap(root, roots);
    } catch {
      return false;
    }
    if (classifyKnowledgeRoot(root) === 'author-private') {
      const caller = stationControlRequestAuthority(request);
      if (
        caller?.kind === 'caller' &&
        (!caller.caller.principal ||
          !chatMemory.allowsRead(
            caller.caller.principal.id,
            caller.caller.sessionId,
          ))
      )
        return false;
      const authority = knowledgeReadAuthorities.get(request);
      const ownerId = root.readPolicy?.ownerId;
      if (
        authority?.mode !== 'personal' ||
        !ownerId ||
        !isRuntimeRequestPrincipalCurrent(
          request,
          context.environmentSecurityService,
        ) ||
        resolveInboundDeviceKindForRequest(request, (credential) =>
          context.environmentSecurityService.identifyDevice(credential),
        ) === 'delegation'
      )
        return false;
      if (action === 'edit' && !isOperatorAtHostNotAgent(request)) return false;
      return (
        authority.userId === ownerId ||
        context.environmentSecurityService.canSharePersonalConversation(
          authority.userId,
          ownerId,
        )
      );
    }
    if (root.scope.kind === 'project')
      return mayUseProjectKnowledge(request, root, action);
    try {
      const member = await memberCallerForRequest(request);
      // Another Station reads none of the operator's knowledge.
      if (member?.kind === 'none' || member?.kind === 'station') return false;
      if (root.adapterId === CONVERSATION_STORE_ADAPTER_ID)
        return action === 'view';
      const ownerId = agentOwnerIdForRequest(request);
      return (
        !member &&
        (ownerId === undefined || ownerId === LOCAL_OPERATOR_PRINCIPAL_ID)
      );
    } catch {
      return false;
    }
  };
  const guardKnowledgeReadResponse = (
    request: Request,
    roots: readonly NonNullable<
      Awaited<ReturnType<KnowledgeStoreProvider['getRoot']>>
    >[],
    response: Response,
  ) =>
    guardProjectResponse(response, async () => {
      const currentRoots = await context.knowledgeStoreProvider.listRoots();
      requestScopes.delete(request);
      for (const expected of roots) {
        const current = currentRoots.find((root) => root.id === expected.id);
        if (
          !current ||
          knowledgeRootIncarnationKey(current) !==
            knowledgeRootIncarnationKey(expected) ||
          !(await mayUseKnowledgeRoot(request, current, 'view', currentRoots))
        )
          return false;
      }
      const authority = stationControlRequestAuthority(request);
      if (authority?.kind !== 'caller' || !roots.length) return true;
      try {
        return (
          !!authority.caller.principal &&
          childKnowledge.remember(
            authority.caller.sessionId,
            authority.caller.principal.id,
            roots,
          )
        );
      } catch {
        return false;
      }
    });
  context.app.route(
    '/api/knowledge',
    createMemoryRoutes({
      manager: memoryRootManager,
      enabled: memoryEnabled,
      authority: (request, action) => {
        const scope = currentRequestReadAuthority();
        if (
          scope?.mode !== 'personal' ||
          !scope.userId ||
          !isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          ) ||
          (action === 'create' && !isOperatorAtHostNotAgent(request))
        )
          return undefined;
        const assertCurrent = () => {
          const current = currentRequestReadAuthority();
          if (
            !memoryEnabled() ||
            request.signal.aborted ||
            !current ||
            current.mode !== 'personal' ||
            current.userId !== scope.userId ||
            !isRuntimeRequestPrincipalCurrent(
              request,
              context.environmentSecurityService,
            ) ||
            (action === 'create' && !isOperatorAtHostNotAgent(request))
          )
            throw new Error('Private memory authority ended.');
        };
        return { scope, assertCurrent };
      },
      mayReadRoot: (request, root) =>
        mayUseKnowledgeRoot(request, root, 'view'),
      review: memoryReview,
      reviewerKind: memoryReviewerKindForRequest,
      guardReadResponse: guardKnowledgeReadResponse,
    }),
  );

  // The knowledge index and the Neo4j projection are shared, Station-wide
  // artifacts, built by the Station indexer from ALL sessions (the named
  // internal scope); every read path re-reads each session-backed record as
  // its own caller before showing it. Building a session-backed root is the
  // local operator's alone: a partial build by anyone else would drop other
  // principals' entries, and its counts would disclose them.
  const runAsKnowledgeIndexer = <T>(build: () => Promise<T>): Promise<T> =>
    runAsStationKnowledgeIndexer(build);
  const mayBuildSessionBackedRoot = () =>
    currentRequestReadAuthority()?.userId === LOCAL_OPERATOR_PRINCIPAL_ID;
  context.app.route(
    '/api/knowledge',
    createCrossProjectKnowledgeRoutes(
      context.knowledgeService,
      context.storageAdapter,
      context.providerService,
    ),
  );
  // K3 index-management routes (rebuild/migrate) — explicit, user/CLI-triggered
  // only, mounted alongside the cross-project knowledge routes above at the same
  // `/api/knowledge` base (distinct sub-paths, no collision:
  // `/index/rebuild`, `/migrate` vs. `/status`, `/search`).
  const knowledgeIndexRegistry = new KnowledgeIndexAdapterRegistry();
  const knowledgeIndexProvider = knowledgeIndexRegistry.get('sqlite-vec');
  if (!knowledgeIndexProvider) {
    throw new Error(
      "KnowledgeIndexAdapterRegistry did not pre-register the built-in 'sqlite-vec' provider",
    );
  }
  context.app.route(
    '/api/knowledge',
    createKnowledgeIndexRoutes({
      store: context.knowledgeStoreProvider,
      previewDisabledForRoot: (id) => !memoryEnabled() && isMemoryRootId(id),
      runAsIndexer: runAsKnowledgeIndexer,
      mayBuildSessionBackedRoot,
      mayBuildPrivateRoot: (request, root) =>
        mayUseKnowledgeRoot(request, root, 'edit'),
      // #2377 slice B: a station-control agent's hits follow its session
      // owner's access to each root. Every other caller is unchanged.
      mayReadHitRoot: (request, root) =>
        mayUseKnowledgeRoot(request, root, 'view'),
      guardReadResponse: guardKnowledgeReadResponse,
      scopedRecallEnabled,
      indexProvider: knowledgeIndexProvider,
      dataDir: context.configLoader.getProjectHomeDir(),
      getEmbedder: () => context.resolveEmbeddingProvider(),
    }),
  );
  // K4 onboarding routes (roots/adapters) — same `/api/knowledge` base, distinct
  // sub-paths (`/roots`, `/roots/validate`, `/adapters`) with no collision against
  // the cross-project routes' `/status`/`/search` or K3's `/index/rebuild`/`/migrate`.
  context.app.route(
    '/api/knowledge',
    createKnowledgeStoreRoutes({
      scopedRecallEnabled,
      store: context.knowledgeStoreProvider,
      dataDir: context.configLoader.getProjectHomeDir(),
      projectIdForSlug: (slug) => {
        try {
          return context.storageAdapter.getProject(slug).id;
        } catch (error) {
          if (error instanceof FileStorageNotFoundError) return undefined;
          throw error;
        }
      },
      mayReadRoot: (request, root) =>
        mayUseKnowledgeRoot(request, root, 'view'),
      guardReadResponse: guardKnowledgeReadResponse,
      mayManageRoot: (request, root) =>
        mayUseKnowledgeRoot(request, root, 'edit'),
      mayValidateRoot: isOperatorInPersonNotAgent,
      mayRegisterRoot: (request) => isOperatorInPersonNotAgent(request),
    }),
  );
  context.app.route(
    '/api/knowledge',
    createKnowledgeDocumentImportRoutes({
      service: new KnowledgeDocumentImportService(
        context.configLoader.getProjectHomeDir(),
        context.knowledgeStoreProvider,
      ),
      authority: (request) => {
        const principal = roomRequestPrincipals.get(request);
        const assertCurrent = () => {
          if (
            !principal ||
            request.signal.aborted ||
            roomRequestPrincipals.get(request)?.id !== principal.id ||
            !isOperatorInPersonNotAgent(request) ||
            !isRuntimeRequestPrincipalCurrent(
              request,
              context.environmentSecurityService,
            )
          )
            throw new KnowledgeDocumentImportError(
              'Document import requires current operator authority.',
              403,
            );
        };
        assertCurrent();
        return { actorId: principal!.id, assertCurrent };
      },
      mayReadRoot: (request, root) =>
        mayUseKnowledgeRoot(request, root, 'view'),
      guardReadResponse: guardKnowledgeReadResponse,
    }),
  );
  const projectS3Sources = new ProjectS3Sources(
    context.configLoader.getProjectHomeDir(),
  );
  const s3Operator = (request: Request) =>
    isOperatorInPersonNotAgent(request) &&
    isRuntimeRequestPrincipalCurrent(
      request,
      context.environmentSecurityService,
    );
  const s3Admission = async (
    request: Request,
    slug: string,
    manage: boolean,
  ) => {
    if (!projectS3SourcesEnabled())
      throw new ProjectS3SourceError(
        'S3 sources are disabled pending verification.',
        404,
      );
    const project = (() => {
      try {
        return context.storageAdapter.getProject(slug);
      } catch (error) {
        if (error instanceof FileStorageNotFoundError)
          throw new ProjectS3SourceError('Project not found.', 404);
        throw error;
      }
    })();
    const restricted = await requireAuthenticatedProjectRead(
      request,
      slug,
    ).catch((error) => {
      if (error instanceof ProjectMembershipRefusal)
        throw new ProjectS3SourceError('Project not found.', 404);
      throw error;
    });
    const principal = roomRequestPrincipals.get(request);
    const internal =
      getRuntimeAuthenticatedRequestPrincipal(request)?.kind === 'internal';
    const caller = internal
      ? resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        )
      : undefined;
    const assertCurrent = () => {
      if (
        !principal ||
        request.signal.aborted ||
        !isRuntimeRequestPrincipalCurrent(
          request,
          context.environmentSecurityService,
        ) ||
        context.storageAdapter.getProject(slug).id !== project.id ||
        roomRequestPrincipals.get(request)?.id !== principal.id ||
        (manage && !s3Operator(request))
      )
        throw new ProjectS3SourceError(
          'Current Project source authority is required.',
          403,
        );
      if (internal) {
        const current = resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        );
        if (
          !caller?.principal ||
          !current?.principal ||
          current.sessionId !== caller.sessionId ||
          current.principal.id !== caller.principal.id ||
          !inRecallScope(request, project.id) ||
          !agentOwnerMayUseProject(request, project.id, 'view')
        )
          throw new ProjectS3SourceError('Agent source authority ended.', 403);
      }
      if (
        restricted &&
        !context.projectMembership
          ?.admissionsForResolvedPrincipal(principal.id)
          .some(
            ({ scope, member }) =>
              scope.localProjectId === project.id &&
              member.status === 'active' &&
              member.actions.includes('view'),
          )
      )
        throw new ProjectS3SourceError('Project source access ended.', 403);
      const account = operatorProofRequest(request)
        ? undefined
        : context.deploymentAuthentication?.service.current(request);
      if (
        account &&
        account.kind !== 'absent' &&
        account.kind !== 'authenticated'
      )
        throw new ProjectS3SourceError('Account source authority ended.', 403);
    };
    assertCurrent();
    return {
      projectId: project.id,
      actorId: principal!.id,
      signal: request.signal,
      assertCurrent,
    };
  };
  context.app.route(
    '/api/knowledge',
    createProjectS3SourceRoutes({
      service: projectS3Sources,
      canManage: s3Operator,
      admit: s3Admission,
      guard: (request, projectId, sources, response) =>
        guardProjectResponse(response, async () => {
          try {
            if (!projectS3SourcesEnabled()) return false;
            const project = context.projectService
              .listProjects()
              .find((candidate) => candidate.id === projectId);
            if (!project) return false;
            requestScopes.delete(request);
            const authority = await s3Admission(request, project.slug, false);
            authority.assertCurrent();
            if (
              !sources.every((source) =>
                isDeepStrictEqual(projectS3Sources.get(source.id), source),
              )
            )
              return false;
            const caller = stationControlRequestAuthority(request);
            return (
              caller?.kind !== 'caller' ||
              (!!caller.caller.principal &&
                childKnowledge.remember(
                  caller.caller.sessionId,
                  caller.caller.principal.id,
                  sources,
                ))
            );
          } catch {
            return false;
          }
        }),
    }),
  );
  // K5 record-CRUD routes (`s203-knowledge-meeting-notes` Wave 1 Task 2) — same
  // `/api/knowledge` base, distinct sub-paths (`/roots/:rootId/records`,
  // `/roots/:rootId/records/:id`, `/roots/:rootId/records/:id/links`,
  // `/roots/:rootId/graph`) with no collision against any route mounted above:
  // those are all either `/roots`/`/roots/validate`/`/roots/:id` (single segment
  // after `/roots`) or a distinct top-level verb (`/status`, `/search`,
  // `/index/*`, `/migrate`, `/adapters`).
  context.app.route(
    '/api/knowledge',
    createKnowledgeRecordRoutes({
      scopedRecallEnabled,
      store: context.knowledgeStoreProvider,
      guardReadResponse: guardKnowledgeReadResponse,
      mayUseRoot: async (request, rootId, action) =>
        mayUseKnowledgeRoot(
          request,
          await context.knowledgeStoreProvider.getRoot(rootId),
          action,
        ),
    }),
  );
  const personalSourceRequest = createPersonalRuntimeRequestGuard();
  context.app.route(
    '/api/knowledge',
    createKnowledgeSourceRoutes(context.knowledgeStoreProvider, (request) =>
      isLocalKnowledgeSourceRequestCurrent(
        request,
        context.environmentSecurityService,
        personalSourceRequest,
      ),
    ),
  );
  // K5 Neo4j graph-view routes (`s203-knowledge-meeting-notes` Wave 1 Task 1) — same
  // `/api/knowledge` base, sub-paths of the file-based graph route
  // (`/roots/:rootId/graph/neo4j*`), so no collision with the route mounted just
  // above or any other route mounted at this base (see `neo4j-graph-routes.ts`'s
  // module doc for why this is a sibling file rather than an extension of
  // `knowledge-record-routes.ts`).
  context.app.route(
    '/api/knowledge',
    createNeo4jGraphRoutes({
      store: context.knowledgeStoreProvider,
      mayUseRoot: async (request, root, action) => {
        if (root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID) return false;
        const authority = projectMembershipAuthority(request);
        await authority.current();
        if (
          action === 'sync' &&
          root.scope.kind !== 'project' &&
          root.adapterId === CONVERSATION_STORE_ADAPTER_ID
        ) {
          await authority.operator();
          return mayUseKnowledgeRoot(request, root, 'view');
        }
        return mayUseKnowledgeRoot(
          request,
          root,
          action === 'sync' ? 'edit' : 'view',
        );
      },
      runAsIndexer: runAsKnowledgeIndexer,
      mayBuildSessionBackedRoot,
    }),
  );
  // #2363: commit and push are operator-only and act on a Project's own
  // folder, resolved here rather than taken from the request.
  context.app.route(
    '/api/coding',
    createCodingRoutes(context.fileTreeService, {
      resolveProjectFolder: resolveWorkspacePath,
      memberCaller: memberCallerForRequest,
      visibility: { resolvePrincipal: resolveOrchestrationRequestPrincipal },
      trackChanges: new TrackChanges({
        stationHome: context.configLoader.getProjectHomeDir(),
        workIn: (folder) => context.orchestrationService.workInFolder(folder),
      }),
    }),
  );
  context.app.route(
    '/api/templates',
    createTemplateRoutes(context.storageAdapter),
  );
  context.app.route(
    '/config',
    createConfigRoutes(
      context.configLoader,
      context.logger,
      context.eventBus,
      context.applyAgentConfigurationMutation,
      clientReachableFrameOrigin(context.getMcpUiFrameOrigin),
      context.rebindBuiltinAgents,
      context.getPluginFrameOrigin,
      // #2144 slice 2: one project record for `GET /config/app?project=`.
      // The reader owns which failures become "absent"; see its docblock.
      createConfigProjectReader(context.storageAdapter),
      (request) =>
        isBoundRuntimeOwner(request) && isRequestPrincipalCurrent(request),
      async (config, telemetryConfirmationVia) => {
        chatLogApproval?.observe(config.chatServerLogApproval === true);
        const telemetry = context.getUsageTelemetry?.();
        telemetry?.reconfigure(config, true);
        reconfigureOtelTelemetryDelivery(config);
        if (telemetryConfirmationVia) {
          try {
            await telemetry?.refreshLiteConfirmations(telemetryConfirmationVia);
          } catch (error) {
            context.logger.warn('Usage sharing confirmation unavailable.', {
              error,
            });
          }
        }
      },
      async (publisher, reason) => {
        await context
          .getUsageTelemetry?.()
          ?.recordTierLowering(publisher, reason);
      },
      async () =>
        (await context.getUsageTelemetry?.()?.canSaveAuthorFull()) ?? false,
      (directory) =>
        new TerminalJournalPrivacy(
          defaultTerminalJournalDirectory(
            context.configLoader.getProjectHomeDir(),
          ),
        ).problem(directory),
      () => context.consentChannel.publication !== undefined,
      async (request) => {
        const telemetry = context.getUsageTelemetry?.();
        if (!telemetry) throw new Error('Usage telemetry is not ready.');
        return telemetry.beginConsent(request);
      },
      // A tier write that is not a Home choice takes the same per-home lock.
      (work) => {
        const telemetry = context.getUsageTelemetry?.();
        if (telemetry) return telemetry.withChoiceWriteLock(work);
        // HTTP listens before the service is built, and startup recovery runs
        // after that. A journal that stands now would be undone over a tier
        // saved in between, so a tier change is refused while it does.
        const pending = new TelemetryLocalState(
          context.configLoader.getProjectHomeDir(),
        ).pendingConsent();
        return work(
          pending ? new TelemetryConsentRecoveryPendingError() : undefined,
        );
      },
      (request) => {
        if (!readDelegationGrants || !isRequestPrincipalCurrent(request))
          return undefined;
        if (isOperatorInPersonNotAgent(request))
          return readDelegationGrants().map((grant) => ({
            ...grant,
            children: context.orchestrationService.delegationGrantChildren(
              grant.id,
            ),
          }));
        const caller = resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        );
        const project =
          caller?.assurance === 'bound' && caller.defaultSet !== true
            ? stationControlDispatchScope.ownProjectSlug(caller)
            : undefined;
        if (!project || !caller) return undefined;
        return readDelegationGrants()
          .filter(
            (grant) =>
              grant.projects.includes(project) &&
              (grant.scope.kind !== 'conversation' ||
                grant.scope.conversationId === caller.conversationId),
          )
          .map((grant) => ({
            ...grant,
            projects: [project],
            extraGitWritePaths: {
              [project]: grant.extraGitWritePaths[project] ?? [],
            },
          }));
      },
      {
        enabled: () => context.providerFailoverEnabled?.() === true,
        listConnections: () =>
          context.providerService.listProviderConnections(),
      },
      engineLaunchSettingsPreview,
    ),
  );
  context.app.route(
    '/bedrock',
    createBedrockRoutes(
      () => context.modelCatalog!,
      context.appConfig,
      context.logger,
    ),
  );
  context.app.route('/api/branding', createBrandingRoutes());
  // A best-effort accelerator only: each provider is the same route factory
  // used by the independent query, so response derivation remains singular.
  context.app.route(
    '/api/boot',
    createBootRoutes({
      auth: async () => (await createAuthRoutes().request('/status')).json(),
      // Reachability is decided by the boot request's client.
      config: async (c) =>
        (
          await createConfigRoutes(
            context.configLoader,
            context.logger,
            context.eventBus,
            context.applyAgentConfigurationMutation,
            () => clientReachableFrameOrigin(context.getMcpUiFrameOrigin)(c),
            context.rebindBuiltinAgents,
            context.getPluginFrameOrigin,
          ).request('/app')
        ).json(),
      capabilities: async () =>
        (
          await createSystemRoutes(
            createRuntimeSystemRouteDeps(context),
            context.logger,
          ).request('/capabilities')
        ).json(),
      branding: async () => (await createBrandingRoutes().request('/')).json(),
      agents: async (c) => {
        // #3276: the same caller decision and member projection as
        // `GET /api/agents`; a member never receives the operator catalog.
        const catalog = await agentCatalogForCaller(agentAudience, c);
        if (catalog.kind === 'member')
          return { success: true, data: catalog.data };
        const response = await enrichedAgentRoutes.request('/');
        if (!response.ok)
          throw new Error(`Agent catalogue refused (${response.status})`);
        return response.json();
      },
      projects: async (c) => {
        // #3276: the same answer `GET /api/projects` gives this request, so
        // a member never receives the operator's Project records.
        const response = await projectCatalogue(c);
        if (!response.ok)
          throw new Error(`Project catalogue refused (${response.status})`);
        return response.json();
      },
    }),
  );
  context.app.route(
    '/monitoring',
    createMonitoringRoutes({
      activeAgents: context.activeAgents as any,
      agentStats: context.agentStats,
      agentStatus: context.agentStatus as any,
      memoryAdapters: context.memoryAdapters,
      metricsLog: context.metricsLog,
      monitoringEvents: context.monitoringEvents,
      queryEventsFromDisk: context.queryEventsFromDisk,
      projectHomeDir: context.configLoader.getProjectHomeDir(),
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      // Another Station is held here too.
      heldToProjects: async (request) =>
        (await memberCallerForRequest(request)) !== undefined,
      eventOwnerForRequest: agentOwnerIdForRequest,
      // Only the operator in person, with full standing, names another
      // owner's rows; everybody else reads their own.
      mayNameRowOwner: isOperatorActingInPerson,
      readableEventOwnerIds: readableMonitoringOwnerIds,
      heldFromRequest: (request, sessionId) =>
        automationChatHeldFromRequest(automationChatHold, request, sessionId),
      holdAppliesToRequest: (request) =>
        automationChatHoldAppliesToRequest(automationChatHold, request),
      isStreamCurrent: (request) =>
        isRequestPrincipalCurrent(request) && !requestAskerChanged(request),
      whenStreamDecided: whenRequestAskerDecided,
      canReadMonitoringEvent: (event, authority) => {
        const sessionId = monitoringSessionIdentity(event);
        return sessionId
          ? context.orchestrationService.canUserReadSession(
              sessionId,
              authority,
            )
          : true;
      },
      resolveAgentModel: async (slug, agent) => {
        if (slug !== 'default') {
          return typeof agent.model === 'string'
            ? agent.model
            : agent.model?.modelId;
        }

        const configuredProviders = context.providerService
          .listProviderConnections()
          .filter(
            (connection) =>
              connection.enabled && connection.capabilities.includes('llm'),
          );

        if (
          !context.appConfig.defaultLLMProvider &&
          configuredProviders.length === 0
        ) {
          return 'Not configured';
        }

        try {
          const { model } = await context.providerService.resolveProvider({});
          return model || 'Not configured';
        } catch {
          return 'Not configured';
        }
      },
    }),
  );
  if (isPersonalHost && context.localV1GatewayPreview) {
    context.app.route(
      '/v1',
      createLocalV1GatewayRoutes(
        context.localV1GatewayPreview,
        new LocalV1Gateway(
          context.providerService,
          () => context.configLoader.loadAppConfig(),
          context.monitoringEmitter,
        ),
      ),
    );
  }
  context.app.route(
    '',
    createOtlpReceiverRoutes(
      (event) => context.monitoringEmitter.emitRaw(event),
      () => getCachedUser().alias,
      admittedTelemetryProducer,
    ),
  );
  context.app.route(
    '/api/telemetry-producers',
    createTelemetryProducerRoutes({
      store: telemetryProducerStore,
      isOperator: (c) => {
        try {
          return isOperatorWithStanding(
            c.req.raw,
            resolveOrchestrationRequestPrincipal(c).id,
          );
        } catch {
          return false;
        }
      },
      // A token a paired device makes ends with that device.
      madeByDevice: (c) => {
        const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
        if (
          principal?.kind !== 'credential' ||
          principal.authority !== 'device-credential' ||
          principal.locality === 'home-possession' ||
          !principal.deviceId
        )
          return undefined;
        return context.environmentSecurityService.devicePairing.deviceMakerFor(
          principal.deviceId,
        );
      },
      // The same principal id monitoring reads scope by (`authority.userId`).
      resolvePrincipalId: (c) => {
        try {
          return resolveOrchestrationRequestPrincipal(c).id;
        } catch {
          return undefined;
        }
      },
    }),
  );
  const isCurrentConversationPerson = (c: Context, expectedUserId?: string) => {
    const request = c.req.raw;
    const authenticated = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      !authenticated ||
      authenticated.kind === 'internal' ||
      !isRequestPrincipalCurrent(request) ||
      resolveInboundDeviceKindForRequest(request, (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      ) === 'delegation'
    )
      return false;
    const principal = resolveOrchestrationRequestPrincipal(c);
    return (
      principal.kind === 'human' &&
      (expectedUserId === undefined || principal.id === expectedUserId)
    );
  };
  // Bind the SAME domain as the constructor's verifier to the real final-Request
  // resolver. Only retained native intents consume handles; replay stays ordinary.
  const nativeForkStoredReadMount = context.nativeForkStoredReadBinder?.(
    conversationReadAuthorityForRequest,
  );
  if (nativeForkStoredReadMount?.kind === 'unavailable')
    context.logger.warn('Native fork stored-read mount unavailable');
  // #5865: a fork that asks to be a side chat selects this at the fork route.
  // An ordinary fork never reads it.
  const sideChatsPreview = context.featurePreviews.bind({
    id: 'side-chats',
    label: 'Side chats',
    description:
      'Open a side chat from a chat. It is an empty fork that opens in place of the first, listed under it, and re-reads that chat on its first message.',
  });
  context.app.route(
    '/agents',
    createConversationRoutes(
      context.memoryAdapters,
      context.logger,
      context.agentFixedTokens,
      context.agentTools,
      context.configLoader,
      context.appConfig,
      context.modelCatalog,
      context.createMemoryAdapter,
      context.orchestrationService,
      undefined,
      async (modelId) => {
        // station#2372: preserve the synchronous cached fast path, but do not
        // let cold start or cache invalidation make a known model incidental
        // "unknown". The inventory service coalesces concurrent refreshes.
        return resolveContextWindowTokensForStats(
          context.connectionService,
          modelId,
        );
      },
      conversationReadAuthorityForRequest,
      context.orchestrationService,
      (slug) =>
        resolveRuntimeAgent(slug, {
          listAgents: () => context.agentService.listAgents(),
          getDefaultAgentIds: async () =>
            new Set(
              (
                await loadOrCreateAgentRegistry(context.configLoader)
              ).defaultAgents.map((agent) => String(agent.id)),
            ),
        }),
      undefined,
      context.projectService,
      runtimeContext,
      undefined,
      actionOperations,
      createConversationIntentSummaryEvidenceCatalog({
        taskGraph: context.taskGraphService,
        sessionQueries: context.orchestrationService.sessionQueries,
      }),
      conversationReadAuthorityForContext,
      stationControlDispatchScope,
      {
        admission:
          nativeForkStoredReadMount?.kind === 'bound'
            ? nativeForkStoredReadMount
            : undefined,
        service: context.orchestrationService,
      },
      // A conversation import comes only from a paired Station, named as it
      // named itself when requesting pairing (see pairedStationImportCaller).
      pairedStationImportCaller((credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      ),
      isCurrentConversationPerson,
      sideChatsPreview,
      isRequestPrincipalCurrent,
      peerChatPreview,
      automationChatHold,
      delegationTargets,
      (principalId, projectSlug) => {
        try {
          const id = context.storageAdapter.getProject(projectSlug).id;
          return !!id && principalMayInProject(principalId, id, 'execute');
        } catch {
          return isOperatorOwnerId(principalId);
        }
      },
    ),
  );
  // The bytes behind a transcript's attachment chips. Separate from
  // `/api/orchestration` so its one leaf reads as a bounded blob fetch rather
  // than inheriting a session-control family's surface (station#3385).
  const htmlPreview = new HtmlReplyPreview(
    context.configLoader.getProjectHomeDir(),
  );
  context.app.route(
    '/api/html-replies',
    createHtmlReplyRoutes({
      pages: runtimeContext.orchestrationEventStore.htmlReplyPages(),
      choicesPreview: htmlReplyChoicesPreview,
      actions: visualReplyActions,
      capturePublisher: (sessionId) =>
        context.orchestrationService.captureHtmlReplyPublisher(sessionId),
      frameOrigin: clientReachableFrameOrigin(context.getMcpUiFrameOrigin),
      isInternalRequest: isStationInternalRequest,
      resolveCaller: (request) =>
        resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        ),
      sessionContext: (sessionId) => {
        const row =
          runtimeContext.orchestrationEventStore.readSessionByThread(sessionId);
        if (!row?.cwd) return undefined;
        return {
          cwd: row.cwd,
          conversationId:
            runtimeContext.orchestrationEventStore.conversationForSession(
              sessionId,
            )?.conversationId ?? sessionId,
        };
      },
      canReadSession: (sessionId, request) =>
        context.orchestrationService.canUserReadSession(
          sessionId,
          conversationReadAuthorityForRequest(request),
        ),
      preview: (page, width, theme) => htmlPreview.render(page, width, theme),
    }),
  );
  context.app.route(
    '/api/attachments',
    createAttachmentRoutes({
      readAttachment: (ref) =>
        runtimeContext.orchestrationEventStore.readAttachmentBlob(ref),
      threadsForAttachment: (ref, request) => {
        // One bounded, owner-narrowed query per owner the caller could read
        // (their own, and shared personal-account owners). The owner list
        // comes from the caller, never from the reference, so a digest bound
        // only to other people's threads costs the same as an unbound one.
        // Rows with no history owner come back with the first owner's query
        // and count toward the bound; the session predicate refuses an
        // ownerless thread, so four of them could crowd out a later owner's
        // readable thread.
        const owners = context.orchestrationService.attachmentCandidateOwnerIds(
          conversationReadAuthorityForRequest(request),
        );
        const threads = new Set<string>();
        for (const owner of owners) {
          for (const threadId of runtimeContext.orchestrationEventStore.listAttachmentCandidateThreads(
            ref,
            owner,
          ))
            threads.add(threadId);
          if (threads.size >= ATTACHMENT_CANDIDATE_THREADS_PER_REQUEST) break;
        }
        return [...threads].slice(0, ATTACHMENT_CANDIDATE_THREADS_PER_REQUEST);
      },
      canReadSession: (threadId, request) =>
        context.orchestrationService.canUserReadSession(
          threadId,
          conversationReadAuthorityForRequest(request),
        ),
    }),
  );
  const conversationResolutionPreview = context.featurePreviews.bind({
    id: 'conversation-resolution',
    label: 'Open and Settled inbox',
    description:
      'Keep conversations open until you settle them. Resolution syncs across your devices; no provider work.',
  });
  context.app.route(
    '/api/conversations',
    createConversationWorkStateRoutes({
      store: conversationWorkStateStore,
      preview: conversationResolutionPreview,
      authorityFor: conversationReadAuthorityForRequest,
      isOwnerDevice: ownerDevicePredicate(() =>
        context.environmentSecurityService.devicePairing.listDevices(),
      ),
      // #6677: who may settle, and what is not done yet.
      ...conversationSettleAdmission(context.orchestrationService),
      // #6067: a chat's default Station tools settle only that chat and the
      // tasks it delegated.
      defaultToolsCaller: (request) => {
        const authority = stationControlRequestAuthority(request);
        return authority?.kind === 'caller' && authority.caller.defaultSet
          ? authority.caller
          : undefined;
      },
      delegatedBy: (conversationId, caller) => {
        const sessionIds = [
          conversationId,
          ...(context.orchestrationEventStore
            ?.conversationSessions(conversationId)
            .map((session) => session.sessionId) ?? []),
        ];
        return sessionIds.some((sessionId) => {
          const delegation =
            context.orchestrationService.firstStartedMetadataOfThread(sessionId)
              ?.delegation as
              | { parentSessionId?: unknown; parentConversationId?: unknown }
              | undefined;
          return (
            delegation !== undefined &&
            (delegation.parentSessionId === caller.sessionId ||
              (caller.conversationId !== undefined &&
                delegation.parentConversationId === caller.conversationId))
          );
        });
      },
      canReadSession: (id, authority) =>
        context.orchestrationService.canUserReadSession(id, authority),
      current: isRequestPrincipalCurrent,
      // #5105: which chats the Station settled because their work merged.
      // A preview file that cannot be read names none.
      autoSettled: () => {
        try {
          return settleWhenMergedEnabled();
        } catch {
          return false;
        }
      },
    }),
  );
  // #3075: one server-kept read marker per (person, conversation) for agent
  // conversations, Project rooms and Task rooms, in the read-marker store.
  // An agent conversation's marker is a content version from the event
  // store's projection; the inventory's acknowledgement store keeps only the
  // "last viewed" record Home's Just finished reads.
  const conversationAcknowledgements = new FileConversationAcknowledgementStore(
    context.configLoader.getProjectHomeDir(),
    ownerDevicePredicate(() =>
      context.environmentSecurityService.devicePairing.listDevices(),
    ),
  );
  const requireOrchestrationEventStore = () => {
    const store = context.orchestrationEventStore;
    if (!store)
      throw new Error('Conversation content versions are unavailable');
    return store;
  };
  const readMarkerStore = new FileReadMarkerStore(
    context.configLoader.getProjectHomeDir(),
  );
  // Read state begins once, before anything reads it: for a first-format
  // store and for a home with none. Only a personal Station's owner gets a
  // baseline; a hosted Station gives nobody one.
  if (context.orchestrationEventStore)
    try {
      upgradeReadMarkerStore({
        store: readMarkerStore,
        events: context.orchestrationEventStore,
        hosted:
          hostedTenantRegistry !== undefined ||
          isHostedTenantExecutionRequired(),
        now: new Date(),
      });
    } catch (error) {
      // Left unconverted, the store is refused (read state unavailable),
      // never read as "read"; the next start tries again.
      context.logger.warn('Read marker upgrade failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  const readMarkers = new ReadMarkerService({
    personKeyFor: (c) =>
      readMarkerPersonKeyFor(
        c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
      ),
    // Each of that person's open clients re-reads (orchestration `/events`).
    onChanged: (personKey) =>
      context.eventBus.emit(SERVER_EVENTS.READ_MARKERS_CHANGED, { personKey }),
    conversations: conversationAcknowledgements,
    store: readMarkerStore,
    agentConversations: createAgentConversationVersionSource({
      memoryAdapters: context.memoryAdapters,
      sessionConversationReader: context.orchestrationService,
      eventStore: context.orchestrationService,
      authorityFor: conversationReadAuthorityForRequest,
      // #3075: the content-version projection (never `updatedAt`, which a
      // stop moves). Without the event store there is no content version
      // to read: the inventory then reports the read state unavailable.
      conversationContent: {
        readConversationContentVersions: (ids) =>
          requireOrchestrationEventStore().readConversationContentVersions(ids),
      },
    }),
    projectRooms: projectRoomVersionSource(projectRoomService),
    taskRooms: taskRoomVersionSource({
      history: (input) =>
        projectTaskRoomRuntime
          ? projectTaskRoomRuntime.history(input)
          : Promise.resolve({ kind: 'unavailable' as const }),
    }),
  });
  // Each target is re-read under the caller's own authority: the conversation
  // inventory needs the bound read authority, and the Task room runtime the
  // cached request principal. Bound per classified POST leaf, as `/api/board`
  // is, because an all-method `use` would register unclassified routes.
  const readMarkerPaths = [READ_MARKER_SUMMARY_PATH, READ_MARKER_MARK_PATH];
  context.app.on('POST', readMarkerPaths, bindConversationReadAuthority);
  context.app.on('POST', readMarkerPaths, primeRoomRequestPrincipal);
  context.app.route(
    '/api/read-markers',
    createReadMarkerRoutes({ service: readMarkers }),
  );
  context.app.route(
    '/api/conversations',
    createGlobalConversationRoutes(
      context.memoryAdapters,
      context.storageAdapter,
      context.logger,
      context.createMemoryAdapter,
      context.orchestrationService,
      undefined,
      conversationAcknowledgements,
      conversationReadAuthorityForRequest,
      context.orchestrationService,
      runtimeRemoteMessageSearch(
        runtimeRemoteStationReadAuthority(context.environmentSecurityService),
        context.sshEnvironmentService,
        peerCredentialStore,
      ),
      context.environmentSecurityService,
      readMarkers,
      (request, items) =>
        pullRequestFeedback?.snapshotsForConversations(
          items
            .filter(
              (item) =>
                !item.environmentId && canReadConversation(request, item.id),
            )
            .map((item) => item.id),
        ) ?? new Map(),
      (request, items) => {
        if (!pullRequestFeedback?.linkedSnapshotsEnabled()) return new Map();
        const roots = new Map<string, string | undefined>();
        const authority = conversationReadAuthorityForRequest(request);
        const observe = (item: (typeof items)[number]) => {
          if (
            item.source !== 'runtime' ||
            !item.projectSlug ||
            item.environmentId ||
            !context.orchestrationService.canUserReadConversation(
              item.id,
              authority,
            )
          )
            return undefined;
          const currentId =
            context.orchestrationService.currentConversationSessionId(item.id);
          const session =
            context.orchestrationEventStore?.readSessionByThread(currentId);
          if (!session?.cwd) return undefined;
          try {
            if (!roots.has(item.projectSlug)) {
              roots.set(item.projectSlug, undefined);
              const project = context.projectService.getProject(
                item.projectSlug,
              );
              const root = project.workingDirectory
                ? resolve(expandTilde(project.workingDirectory))
                : undefined;
              roots.set(item.projectSlug, root);
            }
            const projectRoot = roots.get(item.projectSlug);
            if (!projectRoot) return undefined;
            const metadata =
              context.orchestrationService.firstStartedMetadataOfThread(
                currentId,
              );
            const worktree: unknown =
              metadata?.worktree ?? metadata?.workspaceIsolation;
            const base =
              worktree &&
              typeof worktree === 'object' &&
              'mode' in worktree &&
              worktree.mode === 'worktree' &&
              'path' in worktree &&
              worktree.path === session.cwd &&
              'baseCommit' in worktree &&
              typeof worktree.baseCommit === 'string' &&
              'baseRef' in worktree &&
              typeof worktree.baseRef === 'string'
                ? { ref: worktree.baseRef, commit: worktree.baseCommit }
                : undefined;
            return sessionDiffStatSnapshots.get(currentId, {
              cwd: session.cwd,
              projectRoot,
              base,
            });
          } catch {
            return undefined;
          }
        };
        return new Map(
          items.flatMap((item) => {
            const workspace = observe(item);
            return workspace ? [[item.id, workspace] as const] : [];
          }),
        );
      },
      sideChatsPreview,
      // The automation a dedicated chat belongs to, under the same job read
      // rule the scheduler's own routes hold to. A hosted Station has no
      // conversation targets (see `conversationAutomations`).
      hostedTenantRegistry === undefined
        ? async (c, items) => {
            const ids = items
              .filter(
                (item) => item.source === 'runtime' && !item.environmentId,
              )
              .map((item) => item.id);
            if (ids.length === 0) return new Map();
            const jobs = (await schedulerService.listJobs()).filter(
              (job) =>
                job.target?.kind === 'dedicated' &&
                agentSchedule.mayReadAutomationJob(c, job),
            );
            return dedicatedConversationOwnersFrom(jobs, ids);
          }
        : undefined,
    ),
  );
  // `rename_session`'s own leaf (never the person's `PATCH`, which stamps
  // `titleSource: 'user'`): the rename a station-control agent makes, stamped
  // `'agent'` and refused over a person's title.
  context.app.route(
    '/api/conversations',
    createAgentConversationTitleRoutes({
      memoryAdapters: context.memoryAdapters,
      sessionConversationReader: context.orchestrationService,
      authorityFor: conversationReadAuthorityForRequest,
      scope: stationControlDispatchScope,
      ...(automationChatHold ? { automationChatHold } : {}),
      logger: context.logger,
    }),
  );
  const conversationReadDeps = conversationReferenceReadDeps({
    memoryAdapters: context.memoryAdapters,
    sessions: context.orchestrationService,
    eventStore: context.orchestrationEventStore,
    deviceKind: (deviceId) =>
      context.environmentSecurityService.devicePairing
        .listDevices()
        .find((device) => device.id === deviceId)?.kind,
    authorityFor: conversationReadAuthorityForRequest,
    scope: stationControlDispatchScope,
    ...(automationChatHold ? { automationChatHold } : {}),
    logger: context.logger,
  });
  context.app.route(
    '/api/conversations',
    createConversationWorkSearchRoutes({
      read: conversationReadDeps,
      sessions: context.orchestrationService,
      eventStore: context.orchestrationEventStore,
      memory:
        context.memoryAdapters.get('default') ??
        context.memoryAdapters.values().next().value,
      search: context.runtimeSearch,
      current: isRequestPrincipalCurrent,
      maySearchAsPerson: isCurrentConversationPerson,
    }),
  );
  context.app.route(
    '/api/conversations',
    createConversationReferenceReadRoutes(conversationReadDeps),
  );

  const {
    schedulerService,
    automationLedger,
    automationStore,
    automationPreview,
    automationActions: runtimeAutomationActions,
    reactiveWatches: runtimeReactiveWatches,
    githubWebhookIntake: runtimeGithubWebhookIntake,
    isolatedRepairs,
    notificationService,
    approvalInboxProvider,
    attentionProjection,
    webPushService,
    webPushEnabled,
    notificationPreferences,
    notificationDeliveryRouter,
    desktopHostChannel,
    isNotificationFeedDevice,
    pushSigningKeyStore,
    pushGatewayAvailable,
    agentActivityPublisher,
    taskFollowUpWake,
  } = configureRuntimeSupportServices(context, flowRunService, {
    threadInbox: () => threadInbox,
    pullRequestFeedback,
    workFollowUp,
    coordinatorWakes: () => coordinatorPlacement,
    focus: focusPresence,
    inAppLiveness: clientStreamPresence.inAppLiveness,
    automationObservationsPreview,
    automationActionsPreview,
    automationNewItemsPreview,
    pullRequestProviders: () =>
      listProviders('pullRequest').map((entry) => entry.provider),
    ...(scheduledConversationRuns
      ? { conversationRuns: scheduledConversationRuns }
      : {}),
    jobRefusal: (job) => standingAgents.routineRefusal(job),
    ...(jobOwnership ? { jobOwnership } : {}),
    ...(scheduledProjectRuns ? { projectRuns: scheduledProjectRuns } : {}),
    projectHold: projectLifecycle.projectHold,
    // #2064 (D4): the same aggregate `/api/survey-flow-reviews` serves, over
    // the same live project inventory — one read, so a paused review counted
    // by the bell is the same row the Review page lists.
    // Whole aggregate, not just `items`: a project Station could not read
    // must reach the inbox as a stated gap (#2064 review (c)), not as an
    // absence indistinguishable from "nothing needs you".
    listGateReviews: () =>
      surveyReview.listAll(
        context.projectService.listProjects().map((project) => project.slug),
      ),
    flowRunProjects: () => context.projectService.listProjects(),
  });
  roomMentionNotifications = notificationService;
  // A deletion that Station didn't finish before it stopped.
  void projectDeletion.cleanup.finishAll().catch((error: unknown) =>
    context.logger.warn('Finishing earlier Project deletions failed', {
      error,
    }),
  );
  agentOfferNotifications = notificationService;
  projectScheduler = schedulerService;
  projectAutomations = automationStore;
  automationActions = runtimeAutomationActions;
  reactiveWatches = runtimeReactiveWatches;
  githubWebhookIntake = runtimeGithubWebhookIntake;
  readAutomationTask = (task) =>
    readAutomationTaskProjection(automationLedger.getExisting(), task);
  durableTaskFollowUpWake = taskFollowUpWake;
  threadInbox?.start();
  void reactiveWatches?.flushPendingWakes().catch(() => {
    context.logger.warn('Reactive watch startup wake flush failed');
  });
  sharedAgentHost?.bridge();
  contextEfficiency?.start();
  const nativeInvocationRunReader =
    runtimeContext.orchestrationEventStore.nativeInvocationRunReader();
  const voiceTurnRunReader =
    runtimeContext.orchestrationEventStore.voiceTurnRunReader();
  const runService = new RunService(
    context.orchestrationService,
    schedulerService,
    nativeInvocationRunReader,
    voiceTurnRunReader,
  );
  // This is deliberately composed only after every owner named by a
  // WorkReference is available. It receives the stored board refs and never
  // becomes a general cross-product search surface.
  if (!isHostedTenantExecutionRequired()) {
    const spatialBoardResolver = createSpatialBoardOwnerResolver({
      projects: context.projectService,
      tasks: context.taskGraphService,
      sessions: context.orchestrationService,
      // M1: each resolution reads as the requesting principal.
      sessionAuthority: (request) =>
        request ? conversationReadAuthorityForRequest(request) : undefined,
      approvals: context.approvalRegistry,
      reviews: reviewEvidence,
      flow: flowRunService,
      runs: runService,
      agents: context.agentService,
    });
    context.app.route(
      '/api/spatial-board',
      createSpatialBoardRoutes(
        new SpatialBoardStore(
          join(context.configLoader.getProjectHomeDir(), 'spatial-board.json'),
        ),
        spatialBoardResolver,
      ),
    );
  }
  // station#4079 slice 1: the board face's persisted store — pinned-widget
  // rows + tab rows keyed on the durable session/Task identity, one JSON
  // file per board under <projectHomeDir>/boards (see BoardStore's doc
  // comment for why this is per-reference rather than one shared store).
  //
  // Fix round B2: authorization composed exactly like `createAttachmentRoutes`
  // above — `canReadSession` reuses `context.orchestrationService`'s ONE
  // session-scoped gate (`canUserReadSession`) with THIS request's own
  // authority, never a second derivation. `taskExists` mirrors the sibling
  // `SpatialBoardResolver`'s task resolver (existence + projectId match,
  // `spatial-board-owner-resolver.ts`) — Tasks have no per-user ownership
  // check anywhere in this codebase today.
  context.app.route(
    '/api/board',
    createBoardRoutes(
      boards,
      // Delta review micro-round item 2: this composition is now extracted
      // into `createOrchestrationBoardAuthorization` (own file, own
      // wiring-smoke test) rather than an inline object literal here — see
      // that file's doc comment for why.
      {
        ...createOrchestrationBoardAuthorization({
          orchestrationService: context.orchestrationService,
          taskGraphService: context.taskGraphService,
          readAuthorityForRequest: conversationReadAuthorityForRequest,
          canChangeSession: (sessionId, request) =>
            mayChangeSessionForRequest(request, sessionId),
          mayUseTaskBoard: (projectId, request, action) =>
            mayUseProjectTasks(request, projectId, action),
        }),
        readMcpAppPreview,
        authorizeMcpAppPreviewPin,
        resolveHtmlReplyPin: (page, board, request) => {
          authorizeVisualReplyPreview();
          if (!canActOnVisualReply(page.sessionId, request)) return undefined;
          if (board.kind === 'session') {
            if (board.id !== page.sessionId) return undefined;
          } else {
            const task = visualReplyTask(page.sessionId);
            if (task?.id !== board.id || task.projectId !== board.projectId)
              return undefined;
          }
          const store = runtimeContext.orchestrationEventStore;
          if (!store.htmlReplyPages().contains(page)) return undefined;
          const event = store.storedLiveEvent(page.sessionId, page.pageId);
          return event?.method === 'tool.completed' &&
            isHtmlReplyPublication(event)
            ? { publicationToolCallId: event.toolCallId }
            : {};
        },
      },
    ),
  );
  if (createPersonalStarterRegistry) {
    const starterOwners = createStarterOwnerAdapter({
      approvals: {
        list: () =>
          notificationService.list({
            category: ['approval-request'],
          }),
        observe: (notification) => approvalInboxProvider.observe(notification),
      },
      runs: runService,
      reviews: {
        read: (receiptId, projectSlug) =>
          reviewEvidence.read(receiptId, projectSlug),
        listAll: () =>
          reviewEvidence.listAll(
            context.projectService
              .listProjects()
              .map((project) => project.slug),
          ),
      },
      // M1: the Starter Work route's own request principal (bound below).
      authority: currentRequestReadAuthority,
    });
    // Starter inspection owners are built once and resolve references with
    // no request of their own: bind each request's principal around the
    // Starter Work routes so they read runs as that caller.
    context.app.on(
      ['GET', 'POST'],
      '/api/starter-work/*',
      bindRequestReadAuthority,
    );
    context.app.route(
      '/api/starter-work',
      createStarterWorkRoutes(
        createPersonalStarterRegistry(starterOwners, {
          prepare: (operationId) =>
            schedulerService.prepareStarterManualIntent(operationId),
        }),
        {
          ownerForRequest: (c) =>
            sessionOwnerForRequest(
              resolveOrchestrationRequestPrincipal(
                c as Parameters<typeof resolveOrchestrationRequestPrincipal>[0],
              ).id,
              c.req.raw,
            ),
          projectFolder: resolveWorkspacePath,
        },
      ),
    );
  }
  const eventRouteDeps: Parameters<typeof createEventRoutes>[0] = {
    eventBus: context.eventBus,
    getACPStatus: () => {
      const status = context.acpBridge.getStatus();
      return {
        connected: status.connections.some(
          (connection: any) => connection.status === ACPStatus.AVAILABLE,
        ),
        connections: status.connections,
      };
    },
    logger: context.logger,
    readAuthorityForRequest: conversationReadAuthorityForRequest,
    /**
     * #2067. The plugin lifecycle channels, gated by the same projection
     * `GET /api/plugins` applies and the same memoized caller resolver.
     *
     * `plugins:updates-available` is the exception and the operator's own
     * signal: its payload is a LIST of pending updates rather than one
     * named plugin, and the route that produces it
     * (`GET /api/plugins/check-updates`) is operator-only for the same
     * reason. Filtering the list per subscriber would mean rewriting the
     * frame body, and a half-filtered maintenance signal is a worse answer
     * than not relaying it to somebody who cannot act on it.
     *
     * Every failure path denies: an unattributable caller, a payload that
     * names no plugin, a grant record that cannot be read.
     */
    canReadPluginEvent: createPluginEventRelayGate({
      resolvePrincipal: resolveSubscriberPrincipal,
      canSee: (principal, pluginName) =>
        pluginVisibility.canSee(principal, pluginName),
      logger: context.logger,
    }),
    // Epic #2323 S3: a draft revision event names a Project, so it reaches
    // only subscribers who may read that Project — the same membership
    // check the Project read guard applies to the draft routes themselves.
    // A caller with no deployment account is the operator or a paired
    // device, which that guard also admits for every Project.
    canReadPluginDraftEvent: async (data, c) => {
      const projectSlug = (data as { projectSlug?: unknown } | undefined)
        ?.projectSlug;
      if (typeof projectSlug !== 'string' || !projectSlug) return false;
      try {
        const request = c.req.raw;
        // The membership authority compares the account against this
        // request's resolved principal, which the /api/projects/* guards
        // record before they run. /events has no such guard, so record
        // it here; without it every member was refused (S3 verifier G4).
        roomRequestPrincipals.set(
          request,
          resolveOrchestrationRequestPrincipal(c),
        );
        const authority = await authenticatedProjectMember(request);
        if (!authority) return true;
        await context.projectMembership!.requireProjectRead(
          projectSlug,
          authority,
        );
        return true;
      } catch {
        return false;
      }
    },
    // Another Station is held here too.
    heldToProjects: async (request) =>
      hostedTenantRegistry === undefined &&
      (await memberCallerForRequest(request)) !== undefined,
    canReadNotificationEvent: (_event, data, authority) => {
      const record = data as Record<string, unknown> | undefined;
      const sessionId = notificationSessionIdentity(record);
      return (
        sessionId !== undefined &&
        context.orchestrationService.canUserReadSession(sessionId, authority)
      );
    },
    // Registry resolution removes the pending entry before it emits its
    // terminal event. The registry therefore authorizes every lifecycle
    // frame from its immutable, session-bound metadata rather than a
    // settled-entry cache or any serialized tenant context.
    canReadApprovalEvent: (_event, data, authority) =>
      context.approvalRegistry.canReadEvent(data, authority),
    canReadAnswerAssessmentEvent: (data, authority) => {
      const sessionId = (data as { sessionId?: unknown } | undefined)
        ?.sessionId;
      return (
        typeof sessionId === 'string' &&
        context.orchestrationService.canUserReadSession(sessionId, authority)
      );
    },
    canReadAnswerNarrativeEvent: (data, authority) => {
      const sessionId = (data as { sessionId?: unknown } | undefined)
        ?.sessionId;
      return (
        typeof sessionId === 'string' &&
        context.orchestrationService.canUserReadSession(sessionId, authority)
      );
    },
    connectClientSession: (request) => {
      // #3851: a client newer than this server means a newer Station
      // exists; its build travels on the stream it opens.
      serverUpdate.noteClientBuild(
        parseClientReportedOrigin(
          request.headers.get(CLIENT_ORIGIN_HEADER) ?? undefined,
        ).build,
      );
      const lease = clientStreamPresence.connect(request);
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      const native = getRuntimeNativeDeviceProofPrincipal(request);
      // The header is reported metadata, accepted only on an authenticated connection.
      // The existing mobile origin does not distinguish iOS from Android.
      const reported = resolveClientOriginForRequest(request).reported.surface;
      if (
        (principal || native) &&
        (reported === 'desktop' || reported === 'web' || reported === 'cli')
      ) {
        void context
          .getUsageTelemetry?.()
          ?.track('client_connected', {
            surface: reported,
            device_class: reported === 'desktop' ? 'desktop' : 'other',
            version: packageJson.version,
          })
          .catch((error) =>
            context.logger.warn('Connection telemetry observation failed', {
              error: errorMessage(error),
            }),
          );
      }
      return lease;
    },
    pinRequestAsker,
    isPairedDeviceConnectionCurrent: (request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      if (principal?.authority === 'operator-session') return false;
      return (
        (principal?.authority !== 'device-credential' ||
          context.environmentSecurityService.identifyDevice(
            principal.credential,
          ) !== null) &&
        !requestAskerChanged(request)
      );
    },
    whenRequestDecided: whenRequestAskerDecided,
  };
  generalEventProducer = createEventStreamProducer(eventRouteDeps);
  context.app.route('/events', createEventRoutes(eventRouteDeps));
  if (context.externalSessionHistory) {
    context.app.route(
      '/api/orchestration/external-history',
      createExternalSessionHistoryRoutes({
        ...context.externalSessionHistory,
        isOwnerCurrent: (request) => {
          const security = context.environmentSecurityService;
          const principal = getRuntimeAuthenticatedRequestPrincipal(request);
          return (
            isRuntimeRequestPrincipalCurrent(request, security) &&
            (principal?.locality === 'home-possession' ||
              (principal?.authority === 'device-credential' &&
                security.credentialHasOwnerStanding(principal.credential)))
          );
        },
      }),
    );
  }
  context.app.route(
    '/api/presence',
    createFocusPresenceRoutes({
      presence: focusPresence,
      identifyDevice: (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      resolvePrincipalId: (c) => resolveOrchestrationRequestPrincipal(c).id,
    }),
  );
  context.app.route(
    '/api/system',
    createPushRoutes({
      enabled: webPushEnabled,
      getVapidPublicKey: () => webPushService.getPublicKey(),
      identifyDevice: (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      credentialAliasId: (credential) =>
        context.environmentSecurityService.devicePairing.credentialAliasId(
          credential,
        ),
      setPushSubscription: (deviceId, subscription) =>
        context.environmentSecurityService.devicePairing.setPushSubscription(
          deviceId,
          subscription,
        ),
      clearPushSubscription: (deviceId, endpoint) =>
        context.environmentSecurityService.devicePairing.clearPushSubscription(
          deviceId,
          { endpoint },
        ),
      readPushSubscriptionFingerprint: (deviceId) =>
        context.environmentSecurityService.devicePairing.readPushSubscriptionFingerprint(
          deviceId,
        ),
    }),
  );
  context.app.route(
    '/api/system',
    createNativePushRoutes({
      enabled: webPushEnabled,
      deliverable: pushGatewayAvailable,
      logger: context.logger,
      identifyDevice: (credential) =>
        context.environmentSecurityService.identifyDevice(credential),
      credentialAliasId: (credential) =>
        context.environmentSecurityService.devicePairing.credentialAliasId(
          credential,
        ),
      loadOrCreateStationKey: async () =>
        (await pushSigningKeyStore.loadOrCreate()).thumbprint,
      stationId: () =>
        context.environmentSecurityService.devicePairing.environmentId(),
      setNativePush: (deviceId, request, stationKey) =>
        context.environmentSecurityService.devicePairing.setNativePush(
          deviceId,
          request,
          stationKey,
        ),
      clearNativePush: (deviceId) => {
        context.environmentSecurityService.devicePairing.clearNativePush(
          deviceId,
        );
      },
      nativePushRegistrationId: (deviceId) =>
        context.environmentSecurityService.devicePairing.nativePushRegistrationId(
          deviceId,
        ),
      onRegistered: () => agentActivityPublisher.requestFlush(),
    }),
  );
  context.app.route(
    '/api/orchestration/standing-agents',
    createStandingAgentRoutes({
      preview: standingAgentsPreview,
      service: isHostedTenantExecutionRequired() ? undefined : standingAgents,
      person: (c) =>
        isCurrentConversationPerson(c) ? agentSchedule.person(c) : undefined,
      operator: isOperatorInPersonNotAgent,
      logger: context.logger,
    }),
  );
  context.app.route(
    '/scheduler',
    createSchedulerRoutes(schedulerService, context.logger, {
      isRequestPrincipalCurrent,
      // Mode only: the scheduler is hidden when hosted, whoever asks.
      readAuthorityForRequest,
      // A person approving an agent's `propose_job`.
      jobProposals: agentSchedule.jobProposals,
      // Where an automation's runs land, and as whom. Acting on an
      // existing targeted job is admitted even without a runner, so it can
      // still be inspected, disabled or deleted.
      admitAutomationJob: agentSchedule.admitAutomationJob,
      mayReadAutomationJob: agentSchedule.mayReadAutomationJob,
      mayReadAutomationRun: agentSchedule.mayReadAutomationRun,
      jobOwner: agentSchedule.jobOwner,
      ...(jobOwnership
        ? {
            actsForOwner: agentSchedule.actsForOwner,
            mayTakeOver: agentSchedule.mayTakeOver,
            takeOver: agentSchedule.takeOver,
          }
        : {}),
      // #5869: a held automation chat's Agent schedules no work outside it.
      heldCallerStartsOutside: (c, target) =>
        automationChatCallerStartsOutside(
          automationChatHold,
          c.req.raw,
          target,
        ),
      heldStartRefusal: automationChatHeldStartRefusal,
      heldConversationFromRequest: (c, conversationId) =>
        automationChatHeldFromRequest(
          automationChatHold,
          c.req.raw,
          conversationId,
        ),
      heldReadRefusal: automationChatHeldReadRefusal,
      ...(scheduledConversationRuns
        ? { admitAutomationTarget: agentSchedule.admitAutomationTarget }
        : {}),
      ...(scheduledProjectRuns
        ? {
            maySetProjectJob: agentSchedule.maySetProjectJob,
            projectJobsPreview: projectLifecycle.schedulesPreview,
          }
        : {}),
    }),
  );
  // One operator proof for every Automation and isolated-repair mutation: a
  // person acting in person (never an agent session or Station Control),
  // still current, with operator membership; never in hosted mode.
  const automationReviewer = automationReviewerProof({
    auth: context.deploymentAuthentication?.service,
    memberId: async (request) =>
      (await projectMembershipAuthority(request).current()).principal.id,
    principalCurrent: isRequestPrincipalCurrent,
  });
  const automationOperator = automationOperatorProof({
    hosted: isHostedTenantExecutionRequired,
    principalCurrent: (request) =>
      isRuntimeRequestPrincipalCurrent(
        request,
        context.environmentSecurityService,
      ),
    membershipOperator: (request) =>
      projectMembershipAuthority(request).operator(),
    operatorId: () => getCachedUser().alias,
  });
  if (!isHostedTenantExecutionRequired()) {
    const setupBundles = new SetupBundleService({
      featurePreviews: context.featurePreviews,
      projects: context.projectService,
      layouts: context.storageAdapter,
      agents: context.agentService,
      applyAgentConfigurationMutation: context.applyAgentConfigurationMutation,
      skills: context.skillService,
      scheduler: schedulerService,
      homeDir: context.configLoader.getProjectHomeDir(),
      logger: context.logger,
      dedicatedSchedulesAvailable: scheduledConversationRuns !== undefined,
    });
    context.app.route(
      '/api/setup-bundles',
      createSetupBundleRoutes({
        service: setupBundles,
        operator: automationOperator,
        jobOwner: agentSchedule.jobOwner,
        logger: context.logger,
      }),
    );
  }
  // #6584: run a supported Open Factory Blueprint from a Project checkout,
  // behind the off-by-default `open-factory-runs` preview. Personal Stations
  // only: the run store, Tasks and checkouts are personal-home owners.
  if (!isHostedTenantExecutionRequired()) {
    const openFactoryRunsPreview = context.featurePreviews.bind({
      // A literal, as docs:feature-previews:check reads it.
      id: 'open-factory-runs',
      label: 'Open Factory runs',
      description:
        'Rehearse a blueprint or run it with a local Ollama agent. Only you can answer gates or require reviews for Task dispatch and resume.',
    });
    // The run routes read and update Tasks outside /api/tasks/*. Bind the
    // same request authority used by Task reads before resolving access.
    context.app.use('/api/open-factory-runs/*', bindConversationReadAuthority);
    context.app.use('/api/open-factory-runs/*', primeRoomRequestPrincipal);
    context.app.route(
      '/api/open-factory-runs',
      createOpenFactoryRunRoutes({
        previewGeneration: () =>
          context.featurePreviews.generation('open-factory-runs'),
        service: composeOpenFactoryRunService({
          enabled: () =>
            openFactoryRunsPreview.select({
              enabled: () => true,
              disabled: () => false,
            }),
          compute: () =>
            context.orchestrationEventStore
              ? {
                  agents: context.agentService,
                  providers: context.storageAdapter,
                  generations:
                    context.orchestrationEventStore.sharedComputeGenerations(),
                }
              : undefined,
          homeDir: context.configLoader.getProjectHomeDir(),
          projects: context.projectService,
          taskGraph: context.taskGraphService,
          logger: context.logger,
        }),
        enabled: () =>
          openFactoryRunsPreview.select({
            enabled: () => true,
            disabled: () => false,
          }),
        operator: automationOperator,
        principalCurrent: (request) =>
          isRuntimeRequestPrincipalCurrent(
            request,
            context.environmentSecurityService,
          ),
        // The canonical Task owners, read now: Task read access and the
        // Project execution admission Task wakes use.
        mayUseTask: (request, _operatorId, task) => {
          try {
            const record = context.taskGraphService.readTaskView(task.id);
            if (!record || record.createdAt !== task.createdAt) return false;
            const principalId =
              conversationReadAuthorityForRequest(request).userId;
            return (
              canonicalTaskSourceMayRead(request, task.id) &&
              canUseTaskSource(context, record, principalId, true)
            );
          } catch {
            return false;
          }
        },
        logger: context.logger,
      }),
    );
  }
  context.app.post(
    '/automations/runs/:target/answer',
    primeRoomRequestPrincipal,
  );
  context.app.route(
    '/automations',
    createAutomationRoutes(
      {
        listDeliveries: (limit) => automationLedger.get().listDeliveries(limit),
        listPolls: () => automationLedger.get().listPolls(),
        resetStoppedPollStream: (stream) =>
          automationLedger.get().resetStoppedCreatedPoll(stream),
        preview: automationPreview,
        readAuthorityForRequest,
        ...(isHostedTenantExecutionRequired()
          ? {}
          : {
              store: automationStore,
              listOpenEpisodes: (limit: number) => {
                // The episodes stay readable while the policy is not; only
                // the rule-change hint needs it.
                let configuration: AutomationConfiguration | undefined;
                try {
                  configuration = automationStore.read();
                } catch {
                  configuration = undefined;
                }
                return automationLedger
                  .get()
                  .listOpenEpisodes(limit)
                  .map((record) =>
                    projectAutomationEpisode(
                      record,
                      configuration,
                      (taskId) =>
                        context.taskGraphService.readTaskView(taskId)?.status,
                    ),
                  );
              },
              actionsUnavailable: () => automationActions?.unavailable(),
              stepsPreview: bindAutomationStepsPreview(context.featurePreviews),
              newItemsPreview: automationNewItemsPreview,
              steppedEngine: composeSteppedEngine(context).check,
              ...automationRuleChat,
              teamRuns: (rules) => automationActions?.teamRuns(rules),
              teamRun: (rule) => automationActions?.teamRun(rule),
              reviewerSession: automationReviewer,
              // No action runtime (no event store): steps are unavailable.
              answerStep: async (input) =>
                (await automationActions?.answerStep(input)) ?? {
                  kind: 'preview-disabled' as const,
                },
              retryEpisode: (ruleId: string, episodeId: string) =>
                retryAutomationEpisode({
                  ledger: automationLedger.get(),
                  read: () => automationStore.read(),
                  taskStatus: (taskId) =>
                    context.taskGraphService.readTaskView(taskId)?.status,
                  ruleId,
                  episodeId,
                  now: Date.now(),
                }),
              operator: automationOperator,
            }),
      },
      context.logger,
    ),
  );
  context.app.route(
    '/api/isolated-repairs',
    createIsolatedRepairRoutes({
      controller: isolatedRepairs,
      operator: automationOperator,
    }),
  );
  context.app.route(
    '/api/runs',
    createRunRoutes(
      runService,
      context.logger,
      conversationReadAuthorityForRequest,
      async (c) => {
        const jobs = await schedulerService.listJobs();
        const mayRead = agentSchedule.scheduleRunReadFilter(c, jobs);
        // #5869: a run that landed in a held automation chat is not given to
        // another chat's Agent: absent from the list, its read and its
        // output. A read that throws counts as held.
        return (run) =>
          mayRead(run) &&
          !scheduleRunHeldFromRequest(automationChatHold, c.req.raw, run, jobs);
      },
      // Another Station is held here too.
      async (request) =>
        hostedTenantRegistry === undefined &&
        (await memberCallerForRequest(request)) !== undefined,
    ),
  );
  context.app.route(
    '/api/me',
    createPersonNotificationRoutes({
      service: notificationService,
      resolvePrincipal: resolveOrchestrationRequestPrincipal,
      isInternal: (request) => !!stationControlRequestAuthority(request),
    }),
  );
  /** Which automation runs this request's person may open now. */
  const readableAutomationRuns = async (
    c: Context,
    jobs?: readonly SchedulerJob[],
  ) => {
    const mayRead = agentSchedule.scheduleRunReadFilter(
      c,
      (jobs ?? (await schedulerService.listJobs())).filter((job) =>
        agentSchedule.mayReadAutomationJob(c, job),
      ),
    );
    const key = (jobName: string | undefined, runId: string) =>
      JSON.stringify([jobName, runId]);
    const readable = new Set(
      (await schedulerService.listRunSummaries())
        .filter(mayRead)
        .flatMap((run) => {
          const id = String(run.metadata?.legacyLogId ?? '');
          // A pause names the occurrence: the id without its attempt.
          return [id, id.replace(/-\d+$/, '')].map((name) =>
            key(run.sourceId, name),
          );
        }),
    );
    return ({ jobName, runId }: AutomationRunRef) =>
      readable.has(key(jobName, runId));
  };
  context.app.route(
    '/notifications',
    createNotificationRoutes(notificationService, {
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      canReadSession: (sessionId, authority) =>
        context.orchestrationService.canUserReadSession(sessionId, authority),
      automationRunReader: (c) => readableAutomationRuns(c),
      // #2584: agents use `notify_user`, never this caller-chosen source.
      isAgentOriginatedRequest,
      // #3276: a member may not answer a live approval through the inbox.
      approvalAnswerGuard: (c) =>
        memberApprovalGuard(
          agentAudience,
          c,
          approvalInboxProvider.isLiveApproval.bind(approvalInboxProvider),
        ),
    }),
  );
  // #2584 `notify_user`'s REST side. The caller is re-derived from the
  // forwarded credential on every request. Preferences are the owner default
  // (`all`) until the stored preferences land with the delivery router
  // (#2586), which passes them to the gate here.
  context.app.route(
    '/api/notifications/agent',
    createAgentNotificationRoutes({
      isInternalRequest: isStationInternalRequest,
      resolveCaller: (request) =>
        resolveStationControlCallerForRequest(
          request,
          resolveStationControlCallerRecord,
        ),
      gate: new AgentNotificationGate({
        schedule: scheduleAgentNotificationVia(notificationService),
        isHosted: () =>
          hostedTenantRegistry !== undefined ||
          isHostedTenantExecutionRequired(),
        sessionContext: (sessionId) => {
          const identity = agentNotificationSessionContext(
            context.orchestrationService.firstStartedMetadataOfThread(
              sessionId,
            ),
          );
          const chatTitle = notificationChatTitle(
            context.orchestrationEventStore,
            sessionId,
          );
          return chatTitle ? { ...identity, chatTitle } : identity;
        },
        logger: context.logger,
      }),
    }),
  );
  // #2586: mounted at the two exact leaves; `/api/notifications` itself is
  // not a route family, so nothing else under it is reachable.
  context.app.route(
    '/api/notifications/preferences',
    createNotificationPreferencesRoutes(notificationPreferences),
  );
  context.app.route(
    '/api/notifications/deliveries',
    createNotificationDeliveryFeedRoutes({
      ...(desktopHostChannel ? { desktopHost: desktopHostChannel } : {}),
      isFeedDevice: isNotificationFeedDevice,
    }),
  );
  // The Project membership of a reader is judged on the person resolved here.
  // This pattern covers the list itself too.
  context.app.use('/api/attention/*', primeRoomRequestPrincipal);
  context.app.route(
    '/api/attention',
    createAttentionRoutes(
      attentionProjection,
      runtimeAttentionRouteOptions({
        readAuthorityForRequest: conversationReadAuthorityForRequest,
        readableProjectSlugs: async (request) =>
          new Set(
            (await readableProjectsForRequest(request)).map(({ slug }) => slug),
          ),
        isProjectMemberCaller: async (request) =>
          Boolean(await memberCallerForRequest(request)),
        resolvePrincipal: resolveOrchestrationRequestPrincipal,
        security: context.environmentSecurityService,
        stationControlDispatchScope,
        pullRequestFeedback,
        stoppedAutomations: async (c) => {
          const jobs = (await schedulerService.listJobs()).filter(
            (job) => job.stoppedAtTool,
          );
          if (jobs.length === 0) return [];
          const mayOpen = await readableAutomationRuns(c, jobs);
          return jobs.flatMap((job) => {
            const { name, displayName, stoppedAtTool } = job;
            // It asks for a change, so only who can make one is asked.
            return stoppedAtTool &&
              mayOpen({ jobName: name, runId: stoppedAtTool.runId }) &&
              agentSchedule.admitAutomationJob(c, job).ok
              ? [
                  {
                    ...stoppedAtTool,
                    jobName: name,
                    jobId: job.unattendedPrincipal?.jobId,
                    label: displayName ?? name,
                  },
                ]
              : [];
          });
        },
        operatorSessionCurrent: (request, credential) => {
          const secret = parseOperatorSessionCookie(
            request.headers.get('cookie') ?? undefined,
          );
          return (
            secret !== undefined &&
            !requestAccountSignedIn(request) &&
            context.operatorSessions?.resolve(secret, credential) != null
          );
        },
      }),
    ),
  );
  context.app.route(
    '/api/action-operations',
    createActionOperationRoutes({
      operations: actionOperations,
      actorForRequest: (request) => {
        const authority = conversationReadAuthorityForRequest(request);
        return actionOperationActorForRequest(request, authority, (sessionId) =>
          context.orchestrationService.canUserReadSession(sessionId, authority),
        );
      },
    }),
  );
  context.app.use('/api/feedback/rate', bindConversationReadAuthority);
  context.app.use('/api/feedback/ratings', bindConversationReadAuthority);
  context.app.route(
    '/api/feedback',
    createFeedbackRoutes(
      context.feedbackService,
      async (request, input) => {
        const sessionId = input.expectedSessionId;
        const turnId = input.expectedTurnId;
        if (
          !sessionId ||
          !turnId ||
          isStationInternalRequest(request) ||
          !isRequestPrincipalCurrent(request)
        )
          return undefined;
        const authority = conversationReadAuthorityForRequest(request);
        const service = context.orchestrationService;
        if (
          !service.canUserReadConversation(input.conversationId, authority) ||
          !service
            .conversationSessionIds(input.conversationId)
            .includes(sessionId)
        )
          return undefined;
        const detail = await service.readSession(sessionId, authority, {
          eventMethods: [],
        });
        const agentSlug = detail?.session.assignedAgentSlug;
        if (!agentSlug) return undefined;
        const reader = createConversationMessageReader({
          getAdapter: (slug) => context.memoryAdapters.get(slug) ?? null,
          authorityFor: () => authority,
          sessionMessageReader: service,
          logger: context.logger,
        });
        const messages = await reader.readConversationMessages(
          request,
          agentSlug,
          input.conversationId,
          authority,
        );
        const message = messages.messages[input.messageIndex];
        if (
          message?.metadata?.sessionId !== sessionId ||
          message.metadata.turnId !== turnId
        )
          return undefined;
        const target = createFeedbackRatingTarget(
          input.conversationId,
          message,
        );
        if (!target) return undefined;
        const assertCurrent = () => {
          if (
            !isRequestPrincipalCurrent(request) ||
            request.signal.aborted ||
            !service.canUserReadSession(sessionId, authority) ||
            !service.canUserReadConversation(input.conversationId, authority)
          )
            throw new Error('Feedback source authority changed');
        };
        assertCurrent();
        return { target, assertCurrent };
      },
      (request, target) => {
        if (!isRequestPrincipalCurrent(request) || request.signal.aborted)
          return false;
        const authority = conversationReadAuthorityForRequest(request);
        return (
          context.orchestrationService.canUserReadSession(
            target.sessionId,
            authority,
          ) &&
          context.orchestrationService.canUserReadConversation(
            target.conversationId,
            authority,
          )
        );
      },
    ),
  );
  context.app.route(
    '/api/insights',
    // station#3130: insights reads the same directory as /monitoring/events
    // and must apply the same two authorization layers.
    createInsightsRoutes(context.eventLogPath, {
      readAuthorityForRequest: conversationReadAuthorityForRequest,
      // The SAME central session predicate /monitoring/events composes, not a
      // second derivation of it.
      canReadMonitoringEvent: (event, authority) => {
        const sessionId = monitoringSessionIdentity(event);
        return sessionId
          ? context.orchestrationService.canUserReadSession(
              sessionId,
              authority,
            )
          : true;
      },
      readableEventOwnerIds: readableMonitoringOwnerIds,
      // As on /monitoring/events: an agent reads its Session owner's rows,
      // and only the operator in person names another owner.
      eventOwnerForRequest: agentOwnerIdForRequest,
      mayNameRowOwner: isOperatorActingInPerson,
    }),
  );
  // Voice runs on the Station owner's speech and model accounts with
  // Station's tools, and an agent answers only its owner (RD-7). The request
  // for a session has passed every gate by now; its ticket carries that to
  // the voice connection, which asks this same request again on each message.
  const voiceTicketFor: VoiceTicketMint = async (request) => {
    const caller = getRuntimeAuthenticatedRequestPrincipal(request);
    if (!caller || caller.kind === 'internal') return undefined;
    const security = context.environmentSecurityService;
    const { credential } = caller;
    const mayUseVoice = () =>
      credentialAuthorizedForScope(
        security,
        PAIRING_WS_SCOPES.voice,
        credential,
      );
    if (!(await mayUseVoice())) return undefined;
    // A hosted Station has no single owner to act for: speech, no tools.
    const personal =
      hostedTenantRegistry === undefined && !isHostedTenantExecutionRequired();
    const principalId = personal
      ? requestPrincipalForMembership(request)?.id
      : undefined;
    if (
      personal &&
      (principalId === undefined || principalKind(principalId) !== 'operator')
    )
      return undefined;
    // RD-1: a device without owner standing (or home possession).
    const isNarrowed = () =>
      security.identifyDevice(credential) !== null &&
      !security.verifyOperatorCredential(credential) &&
      security.credentialLocality(credential) !== 'home-possession' &&
      !security.credentialHasOwnerStanding(credential);
    const narrowed = isNarrowed();
    pinRequestAsker(request);
    return context.voiceService.tickets.mint(
      {
        ...(principalId ? { principalId } : {}),
        narrowed,
        current: async () =>
          isRequestPrincipalCurrent(request) &&
          !requestAskerChanged(request) &&
          isNarrowed() === narrowed &&
          (await mayUseVoice()),
      },
      caller.deviceId ?? 'operator',
    );
  };
  context.app.route(
    '/api/voice',
    createVoiceRoutes(context.voiceService, voiceTicketFor),
  );

  // Route registration remains synchronous for Hono's configure callback;
  // runtime initialization still waits for the serialized Kit snapshot before
  // reporting readiness.
  const kitLifecycleReady = Promise.all([
    kitObservabilityRegistry.discoverInstalled([
      join(context.configLoader.getProjectHomeDir(), 'kits'),
      join(context.configLoader.getProjectHomeDir(), 'plugins'),
    ]),
    // A ready runtime must not race a first browser discovery against the
    // exact-once room/history/outbox startup replay.
    projectTaskRoomLifecycleReady,
  ]).then(() => undefined);
  // #3158: results a restart left undelivered. Never part of readiness: a
  // delivery that cannot run now is retried, not allowed to block startup.
  if (delegationResults)
    void kitLifecycleReady
      .then(() => delegationResults.reconcile())
      .catch((error: unknown) =>
        context.logger.warn('delegation result reconcile failed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  if (peerDelegationRecovery)
    void kitLifecycleReady
      .then(() => peerDelegationRecovery.start())
      .catch(() =>
        context.logger.warn('peer delegation recovery could not start'),
      );
  // #3568: follow-ups a restart left queued or mid-send. Never part of
  // readiness, like the delegated results above.
  // Wake-ups a restart left pending: re-armed, and any now due handed over.
  if (agentWakeUps)
    void kitLifecycleReady
      .then(() => agentWakeUps.reconcile())
      .catch((error: unknown) =>
        context.logger.warn('agent wake-up reconcile failed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  // #3628: coordinator wakes a restart cut short, and items still waiting.
  if (coordinatorWakes)
    void kitLifecycleReady
      .then(() => coordinatorWakes.reconcile())
      .catch((error: unknown) =>
        context.logger.warn('coordinator wake reconcile failed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  if (threadInbox)
    void kitLifecycleReady
      .then(() => {
        sharedAgentHost?.bridge();
        return threadInbox.reconcile();
      })
      .catch((error: unknown) =>
        context.logger.warn('thread inbox reconcile failed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );

  serverUpdate.start();
  return {
    analyticsMaintenance: async (assertRuntime) => {
      const environmentId =
        context.environmentSecurityService.devicePairing.environmentId();
      await analyticsRecipients.expireSyncOutboxes(environmentId, async () => {
        await assertRuntime();
        if (
          context.environmentSecurityService.devicePairing.environmentId() !==
          environmentId
        )
          throw new Error('Analytics home changed');
      });
    },
    serverUpdate,
    schedulerService,
    notificationService,
    attentionProjection,
    webPushService,
    agentActivityPublisher,
    notificationDeliveryRouter,
    kitLifecycleReady,
    projectTaskRoomRuntime,
    projectRoomRuntime,
    stopWorktreeSizes,
    liveSurfaceRegistry,
    taskRecordings,
    browserService,
    deviceToolchainService,
    deviceSessions,
    browserProjectAuthorizer,
    ...(pluginDraftService ? { pluginDraftService } : {}),
    ...(remoteDeviceHosts || deviceHostRegistry || deviceArtifacts
      ? {
          deviceHosts: {
            dispose: async () => {
              await deviceLab?.dispose();
              await deviceArtifactRoutes?.dispose();
              // Sessions first: their producers read the hubs that stop next.
              await remoteDeviceHosts?.dispose();
              await deviceHostRegistry?.shutdown();
            },
          },
        }
      : {}),
  };
}

/**
 * Classifies activity from directly-observed or internal-token-attested peer
 * data. Untrusted forwarded input never reaches this resolver.
 */
export function classifyRuntimePairedDeviceActivity({
  environment,
  header,
  directSocketAddress,
  attestedProxyPeerAddress,
}: RuntimeDeviceActivityClassifierContext) {
  // A tailnet class comes only from the existing, token-bound ingress identity
  // source. Direct CGNAT addresses are intentionally not enough to claim
  // tailnet provenance.
  if (
    identifyIngress({
      env: environment,
      req: { header },
    })?.provider === 'tailscale-serve'
  ) {
    return 'tailnet' as const;
  }
  return classifyDirectDeviceActivityPeer(
    attestedProxyPeerAddress ?? directSocketAddress,
  );
}

/**
 * Notification rows carry session identity in metadata, while an update or
 * dismissal event carries only the opaque notification id. Keep the runtime
 * SSE predicate on the same canonical identity vocabulary as monitoring and
 * the notification REST route, without treating an id or a count as tenant
 * authority.
 */
function notificationSessionIdentity(
  notification: unknown,
): string | undefined {
  if (!notification || typeof notification !== 'object') return undefined;
  return monitoringSessionIdentity(
    (notification as { metadata?: unknown }).metadata,
  );
}

export function configureRuntimePublicRoutes(
  app: HonoApp,
  environmentSecurityService: Pick<
    EnvironmentSecurityService,
    'getPublicHandshake' | 'createPublicProof'
  >,
  peerChatEnabled: () => boolean = () => false,
  sharedProjectRooms = false,
): void {
  app.get(PUBLIC_STATION_HANDSHAKE_PATH, async (c) => {
    const handshake = await environmentSecurityService.getPublicHandshake(
      peerChatEnabled(),
      sharedProjectRooms,
    );
    // Recorded from the served document rather than from the constants, so the
    // metric can never claim a contract the response did not actually carry.
    if (handshake.compatibility) {
      clientCompatHandshakes.add(1, {
        protocol_version: handshake.compatibility.protocolVersion,
        min_client_protocol: handshake.compatibility.minClientProtocol,
      });
    }
    return c.json(handshake);
  });
  const proofAttempts = new Map<string, { count: number; resetAt: number }>();
  app.post(PUBLIC_STATION_PROOF_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_proof_request' }, 400);
    }
    const peer =
      (c.env as { incoming?: { socket?: { remoteAddress?: string } } })
        ?.incoming?.socket?.remoteAddress ?? 'absent';
    const now = Date.now();
    const attempt = proofAttempts.get(peer);
    if (attempt && attempt.resetAt > now && attempt.count >= 30) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    if (!attempt || attempt.resetAt <= now) {
      if (proofAttempts.size >= 1_024)
        proofAttempts.delete(proofAttempts.keys().next().value!);
      proofAttempts.set(peer, { count: 1, resetAt: now + 60_000 });
    } else attempt.count += 1;
    const bodyResult = await readBoundedRequestBody(c.req.raw, 256);
    if (bodyResult.status === 'too-large') {
      return c.json({ error: 'proof_request_too_large' }, 413);
    }
    if (bodyResult.status !== 'ok') {
      return c.json({ error: 'invalid_proof_request' }, 400);
    }
    const raw = bodyResult.body;
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid_proof_request' }, 400);
    }
    const value = body as Record<string, unknown>;
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).sort().join(',') !== 'nonce,protocolVersion' ||
      value.protocolVersion !== STATION_PROOF_PROTOCOL_VERSION ||
      typeof value.nonce !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.nonce)
    ) {
      return c.json({ error: 'invalid_proof_request' }, 400);
    }
    return c.json(
      await environmentSecurityService.createPublicProof(value.nonce),
    );
  });
  app.get('/api/system/liveness', (c) => c.json({ live: true }));
}

function pairingSocketAddress(c: { env: unknown }): string | undefined {
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } })
    ?.incoming?.socket?.remoteAddress;
}

function pairingPeer(c: { env: unknown }): string {
  return pairingSocketAddress(c) ?? 'absent';
}

/** A Hono context as the shared security helpers' request shape. */
function runtimeCallerRequest(c: {
  env: unknown;
  req: { header: (name: string) => string | undefined };
}): RuntimeCallerRequest {
  return { environment: c.env, header: (name) => c.req.header(name) };
}

/**
 * The public UI proxy is allowed to replace its loopback hop with the source
 * it directly observed only when its request carries the per-boot internal
 * token. An untrusted forwarded header never changes the limiter key.
 */
function pairingRateLimitSource(c: {
  env: unknown;
  req: { header: (name: string) => string | undefined };
}): string {
  const attestedAddress = attestedProxyPeerAddress(runtimeCallerRequest(c));
  return attestedAddress ?? pairingPeer(c);
}

/**
 * Where a pairing requester was, as far as this host can prove
 * (station#1490) — the value `DevicePairingService.confirmRequest` weighs an
 * unauthenticated approver against.
 *
 * Two addresses can answer this, and the order matters. Station's own loopback
 * UI proxy terminates the client's connection and opens its own, so everything
 * behind it reaches this handler from 127.0.0.1: judging the direct socket
 * alone would refuse every phone that loads the UI from the UI port, which is
 * how a phone normally reaches a Station. The proxy therefore reports the
 * address it saw, and that report is worth more than the socket — but ONLY
 * when it is attested: a trusted internal token (a per-boot secret a floor
 * adversary does not have) presented from a loopback direct peer, which is the
 * same anchor `readVerifiedIngressIdentity` already uses. The proxy strips any
 * client-supplied copy of these headers before setting its own.
 *
 * Note what is deliberately NOT consulted: `classifyAttestedProxyCaller`'s
 * verdict. That function answers the auth boundary's question, where an
 * untrusted token yields `remote` because `remote` is its safe answer. Here
 * `remote` is the permissive answer, so reusing it would let anyone on the
 * floor send a junk token and be promoted to off-box. Whatever address is
 * chosen, the same predicate judges it.
 */
function pairingRequesterPosition(c: {
  env: unknown;
  req: { header: (name: string) => string | undefined };
}): PairingRequesterPosition {
  // A server-verified ingress identity is a position in its own right, not a
  // weaker substitute for one. `tailscale serve` terminates the tailnet
  // connection on this host and re-dials the UI port from loopback — which
  // `trustedTailscaleIdentity` REQUIRES — so the attested peer address for a
  // Serve request is 127.0.0.1 and always will be. Judging those requests by
  // address alone refused precisely the requests carrying the strongest
  // provenance Station has (station#1490 delta review H2). The identity is
  // unforgeable from the floor for the same reason the attested address is:
  // `readVerifiedIngressIdentity` demands the per-boot internal token from a
  // loopback direct peer, and the proxy strips every client-supplied
  // `tailscale-*` header before minting its own.
  if (identifyIngress(c)) return 'off-box';
  const directAddress = pairingSocketAddress(c);
  const attestedAddress = attestedProxyPeerAddress(runtimeCallerRequest(c));
  return isDefinitelyOffBox(attestedAddress ?? directAddress)
    ? 'off-box'
    : 'unproven';
}

function consumePairingAttempt(
  budget: BoundedAttemptBudget,
  peer: string,
  bucket:
    | 'access-request'
    | 'address-status'
    | 'local-grant'
    | 'ui-bootstrap-mint'
    | 'request'
    | 'exchange',
  limit: number,
  windowMs: number,
  now = Date.now(),
): boolean {
  return budget.reserve(bucket, peer, limit, windowMs, now).kind === 'admitted';
}

/**
 * Additive-tolerant body parsing for the public pairing endpoints
 * (station#1673): a request succeeds when every `requiredKeys` entry is
 * present (the caller still type-checks each field), and fails closed on a
 * missing required key. Unknown/optional keys are never rejected — an older
 * client omitting a since-added optional field (or a newer client sending
 * one an older server predates) must not 400 on that basis alone. Callers
 * remain responsible for validating the type of every field they read.
 */
async function readPairingJson(
  request: Request,
  requiredKeys: string[],
): Promise<Record<string, unknown> | undefined> {
  const result = await readBoundedRequestBody(request, 2_048);
  if (result.status !== 'ok') return undefined;
  try {
    const value = JSON.parse(result.body);
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !requiredKeys.every((key) => Object.hasOwn(value, key))
    ) {
      return undefined;
    }
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function readPairingExchangeJson(
  request: Request,
): Promise<Record<string, unknown> | undefined> {
  return readPairingJson(request, ['offerId', 'proof', 'requestId']);
}

/**
 * `POST /api/pairing/offers` body: `endpoint` required, `scope` optional (R3
 * UI presets), `kind` optional (station#1123 slice 1: `'device'` |
 * `'delegation'`, defaults to `'device'` in the service).
 */
const PAIRING_OFFER_BODY_KEYSETS = new Set([
  'endpoint',
  'endpoint,kind',
  'endpoint,kind,scope',
  'endpoint,scope',
  'approval,endpoint',
  'approval,endpoint,scope',
]);

async function readPairingOfferJson(
  request: Request,
  allowedKeysets: ReadonlySet<string> = PAIRING_OFFER_BODY_KEYSETS,
): Promise<Record<string, unknown> | undefined> {
  const result = await readBoundedRequestBody(request, 2_048);
  if (result.status !== 'ok') return undefined;
  // Node HTTP adapters can represent a bodyless POST as an empty stream.
  // Only callers admitting an empty object may accept zero decoded bytes.
  if (result.body === '' && allowedKeysets.has('')) return {};
  try {
    const value = JSON.parse(result.body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }
    const keys = Object.keys(value).sort().join(',');
    if (!allowedKeysets.has(keys)) return undefined;
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function pairingErrorStatus(
  error: unknown,
): 400 | 403 | 404 | 409 | 410 | 429 | 503 {
  if (!(error instanceof DevicePairingError)) return 400;
  if (error.code === 'offer_capacity_reached') return 429;
  if (error.code === 'match_number_unavailable') return 503;
  // 403, not 401: the caller may well have presented nothing, but the fix is
  // not "authenticate this same request" — an approval this request is not
  // permitted to make has to happen somewhere else (the host CLI, or a session
  // holding the operator credential), so a `WWW-Authenticate`-shaped 401 would
  // point the operator at the wrong remedy.
  if (
    error.code === 'request_denied' ||
    error.code === 'approval_requires_operator' ||
    // #4519: the managed policy, not this caller, refuses remote access.
    error.code === MANAGED_POLICY_REMOTE_CLIENTS_CODE
  ) {
    return 403;
  }
  if (error.code === 'request_not_found' || error.code === 'device_not_found') {
    return 404;
  }
  if (error.code === 'offer_expired') return 410;
  if (
    error.code === 'offer_unavailable' ||
    error.code === 'match_number_mismatch' ||
    error.code === 'request_decided' ||
    error.code === 'request_not_confirmed' ||
    error.code === 'device_active' ||
    // station#3816: a conflict, not a bad request — the caller's edit was
    // well-formed and lost a race, and the remedy is to re-read and redo it.
    error.code === 'scope_changed' ||
    // #5774: the name is taken; choosing another is the remedy.
    error.code === 'device_name_taken'
  ) {
    return 409;
  }
  return 400;
}

const PAIRING_MATCH_UPDATE_REQUIRED = {
  error: 'update_required',
  message: pairingUpgradeCopy.update_required,
} as const;

const MATCH_NUMBER_ON_PASSKEY_PAGE = {
  error: 'match_number_on_passkey_page',
} as const;

function pairingErrorCode(error: unknown): string {
  return error instanceof DevicePairingError ? error.code : 'invalid_request';
}

/**
 * Echoes a configured origin onto every public `/.well-known/station/v1`
 * response, after its handler ran. The address check is the one exception: it
 * answers every page, never carries credentials, and sets its own headers, so
 * nothing here may touch it.
 */
export function configurePublicDiscoveryCors(
  app: HonoApp,
  allowedOrigins: ReadonlySet<string>,
): void {
  const echo = async (c: Context, next: () => Promise<void>) => {
    await next();
    if (c.req.path === PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH) return;
    applyPublicCorsHeaders(c, allowedOrigins);
  };
  app.use('/.well-known/station/v1/*', echo);
  app.use('/.well-known/station/v1', echo);
}

function applyPublicCorsHeaders(
  c: {
    req: { header: (name: string) => string | undefined };
    header: (name: string, value: string) => void;
  },
  allowedOrigins: ReadonlySet<string>,
): void {
  const origin = c.req.header('origin');
  if (origin && allowedOrigins.has(origin)) {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Vary', 'Origin');
    c.header('Access-Control-Allow-Credentials', 'true');
  }
}

// Ingress identity providers, tried in order; the first that recognizes the
// request wins. Today only the tailnet-WhoIs (Tailscale Serve) source is
// registered. A future `KontourAccountIdentitySource` (validating a Kontour
// session token -> provider: 'kontour-account') is registered additively by
// `INGRESS_IDENTITY_SOURCES` / `identifyIngress` moved to
// `services/identity/identity-source.ts` (their owning seam) so the
// canonical principal owner can be extracted out of this module; re-exported
// here for the existing regression-guard import.
export {
  INGRESS_IDENTITY_SOURCES,
  identifyIngress,
} from '../../services/identity/identity-source.js';

/**
 * Whether the request came from a process on THIS machine that reached this
 * server DIRECTLY on loopback — never through Station's own UI proxy, a
 * Tailscale Serve tunnel, or any other forwarded hop (station#1490/#1991).
 *
 * Three signals, all required: a loopback direct socket peer, no
 * server-verified ingress identity, and none of the proxy's own attestation
 * headers present. The socket peer alone is NOT enough — Station's UI proxy
 * terminates the client connection and re-dials the backend from 127.0.0.1,
 * so every request behind it (every `:3000` client, and any phone loading the
 * UI port) also arrives from loopback. What the proxy cannot fake is the
 * ABSENCE of its own headers: it sets `INTERNAL_API_TOKEN_HEADER` and
 * `INTERNAL_PROXY_CALLER_HEADER` on the backend connection it opens (after
 * stripping any client-supplied copies), so their absence is the positive
 * proof that no proxy is in the loop.
 *
 * The local-grant handler turns on this: a mere network position that
 * transited the proxy must never stand in for genuine direct-loopback
 * possession.
 */
function isDirectLoopbackCaller(c: {
  env: unknown;
  req: { header: (name: string) => string | undefined };
}): boolean {
  return (
    classifyRuntimePeer(pairingSocketAddress(c)).peerClass === 'loopback' &&
    identifyIngress(c) === null &&
    !c.req.header(INTERNAL_PROXY_CALLER_HEADER) &&
    !c.req.header(INTERNAL_API_TOKEN_HEADER)
  );
}

/**
 * Whether the client on the other end of this request is a browser ON THIS
 * MACHINE, as far as the host can PROVE (station#3876).
 *
 * `station start` prints `http://127.0.0.1:<uiPort>/#station-ui-bootstrap=…`,
 * so the ordinary way an operator reaches their own Station is through the UI
 * proxy. {@link isDirectLoopbackCaller} answers a narrower question — "did
 * this reach the server socket with no hop at all?" — and its answer for the
 * printed URL is `false`, which is why the operator's own browser used to mint
 * a credential with no `home-possession` stamp and every surface reading that
 * one locality fact then told them to "Run this on <hostName>" while they sat
 * at that host. This predicate does not add a second locality derivation: it
 * corrects the input to the existing one, so D6's log redaction and #3843's
 * presentation both move with it and neither needs a per-surface branch.
 *
 * THREE facts, all required, none of them settable by the browser:
 *
 *  1. No server-verified ingress identity. `tailscale serve` terminates the
 *     tailnet connection on this host and re-dials the UI port FROM loopback,
 *     so a phone's request would otherwise satisfy (2) exactly. The identity
 *     is the positive marker that it came off-box.
 *  2. The CLIENT address is loopback. Through the proxy that is the address
 *     the proxy attested seeing (the proxy strips any client-supplied copy
 *     before setting its own, and the reader accepts it only alongside the
 *     per-boot internal token from a loopback direct peer — a phone on the
 *     LAN or the tailnet therefore reports its own address and stays paired).
 *     With NO proxy in the loop it is the direct socket. Attestation headers
 *     that are PRESENT but not trusted fail closed: a junk token must never
 *     buy the direct reading of the hop standing in front of it.
 *  3. The browser addressed this machine's LOOPBACK, per the same attested
 *     `Host` (station#3752). This is what a `tailscale serve` hop cannot
 *     produce even when Station was not configured with its trusted origin
 *     and (1) is therefore silent: Serve preserves the browser's `Host`,
 *     which is the tailnet name — the fact `trustedTailscaleIdentity` in
 *     `packages/cli/src/commands/lifecycle.ts` already depends on.
 *
 * WHAT IT DOES NOT PROVE, deliberately stated rather than implied. Loopback is
 * a transport position: an SSH local forward, or any process already running
 * as this user, satisfies all three. That is unchanged from the direct-socket
 * path this widens and is why the credential it mints keeps mint kind
 * `ui-bootstrap`, which the native consent broker refuses (station#3677 PR 3)
 * — browser Device administration never becomes native consent authority.
 */
function isSameMachineBrowserCaller(c: {
  env: unknown;
  req: { header: (name: string) => string | undefined };
}): boolean {
  if (identifyIngress(c) !== null) return false;
  if (classifyRuntimePeer(pairingSocketAddress(c)).peerClass !== 'loopback') {
    return false;
  }
  const request = runtimeCallerRequest(c);
  const attestedClient = attestedProxyPeerAddress(request);
  if (attestedClient === undefined) {
    // No attested Station-proxy hop, so the loopback socket above IS the
    // client and there is nothing for facts 2 and 3 to reconstruct. Only a
    // request carrying NONE of the proxy's headers reads its own socket that
    // way: attestation that is present but untrusted fails closed.
    return (
      c.req.header(INTERNAL_PROXY_CALLER_HEADER) === undefined &&
      c.req.header(INTERNAL_API_TOKEN_HEADER) === undefined
    );
  }
  return (
    classifyRuntimePeer(attestedClient).peerClass === 'loopback' &&
    isLoopbackAuthority(attestedBrowserVisibleHost(request))
  );
}

/**
 * The frame listener binds this host's loopback, so only a browser on this
 * machine can reach its origin (#4821). Other clients get none and render in
 * the opaque-origin sandbox.
 */
function clientReachableFrameOrigin(
  origin: (() => string | undefined) | undefined,
): (c: Context) => string | undefined {
  return (c) => (isSameMachineBrowserCaller(c) ? origin?.() : undefined);
}

/** Timing-safe compare over digests, so a length mismatch never short-circuits. */
function timingSafeSecretEqual(candidate: string, expected: string): boolean {
  const candidateDigest = createHash('sha256').update(candidate).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

function uiBootstrapPurposeFrom(
  value: unknown,
): UiBootstrapPurpose | undefined {
  // Absent means the original purpose, so every existing caller -- the CLI's
  // printed start link and the SPA -- keeps working unchanged.
  if (value === undefined) return 'launcher';
  return typeof value === 'string' &&
    (UI_BOOTSTRAP_PURPOSES as readonly string[]).includes(value)
    ? (value as UiBootstrapPurpose)
    : undefined;
}

export function configureDevicePairingPublicRoutes(
  app: HonoApp,
  pairing: DevicePairingService,
  options: {
    /**
     * The operator CLI command on this Station's host (`npx
     * @kontourai/station-cli@nightly` on a nightly), named in every remedy
     * that tells a person what to run there. `station` when omitted.
     */
    operatorCli?: () => string;
    /** The name this Station goes by, told to a device that has just connected. */
    stationName?: () => Promise<string | undefined>;
    /** Turns an approver's choice into the new connection's setting. */
    machineLoadSharing?: MachineLoadSharing;
    /** Shorthand for a configured-only origin policy; ignored with `originPolicy`. */
    allowedOrigins?: readonly string[];
    /** The runtime gate's own origin policy (`stationOriginPolicy`). */
    originPolicy?: Pick<StationOriginPolicy, 'admits'> &
      Partial<Pick<StationOriginPolicy, 'admitsForPairing'>>;
    /**
     * Same-user local self-authorization (station#1715). Present in every
     * production boot; omitted only by tests/harnesses that do not exercise
     * this route, where the local-grant route then unconditionally refuses
     * (no secret to compare against — never a silent "no auth required").
     */
    localGrant?: { secretPath: string };
    /** Exact process identity exposed only after owner-secret + loopback proof. */
    startupIdentity?: () => { instanceId: string; bootId: string } | undefined;
    /** Per-boot, launcher-issued capability for one browser UI session. */
    uiBootstrapToken?: string;
    /**
     * Where browser sign-in capabilities live. Shared with host enrollment
     * (#6019), whose `browser` purpose mints into the same slots.
     */
    uiBootstrapCapabilities?: UiBootstrapCapabilities;
    audit?: (record: PairingApprovalAuditRecord) => void;
    authFailureAudit?: (record: PairingAuthFailureAuditRecord) => void;
    /** Required with authFailureAudit so durable evidence never stores a raw peer. */
    authFailureSourceId?: (source: string) => string;
    failureLimiter?: PairingFailureLimiter;
    now?: () => number;
    /**
     * This Station's public tailnet origin, asked of the Tailscale daemon
     * (station#3379/#3645). Consulted when the UI proxy attested the hop OR
     * when the request's Host merely looks like a tailnet authority — the
     * latter proves nothing, which is why consultation is not selection:
     * a direct request uses only the daemon-published origin whose authority
     * exactly equals its Host. A proxy-attested request has had that authority
     * rewritten to loopback, so it uses the resolver's canonical first origin.
     * Only the pairing endpoint is derived from it, and in the access-request
     * flow that value never reaches the device at all. Absent (or
     * unresolvable) leaves the previous request-derived behaviour untouched.
     */
    resolvePublicIngressOrigin?: () => Promise<readonly string[] | undefined>;
    accountAuthentication?: DeploymentAuthenticationService;
    localAccountsEnabled?: boolean;
    relayEnrollment?: RelayEnrollmentService;
  } = {},
): void {
  if (options.authFailureAudit && !options.authFailureSourceId) {
    throw new Error(
      'Pairing authentication audit requires a keyed source pseudonymizer',
    );
  }
  const localGrantSecret = options.localGrant
    ? writeLocalGrantSecretFile(options.localGrant.secretPath)
    : undefined;
  // One slot PER PURPOSE (#1259). "Refreshing replaces the previous unspent
  // capability" is the intended rule and stays intact -- but it only makes
  // sense between mints for the SAME purpose. With a single shared slot,
  // #1118's tray minting for the API docs silently invalidated a pending
  // `station start` link, and the user saw a login URL that had stopped
  // working for no reason on screen.
  //
  // The vocabulary is closed so a caller cannot mint unbounded slots by
  // inventing purposes.
  const uiBootstrapTokens =
    options.uiBootstrapCapabilities ?? new UiBootstrapCapabilities();
  if (options.uiBootstrapToken)
    uiBootstrapTokens.set('launcher', options.uiBootstrapToken);
  const startupIdentity = options.startupIdentity?.();
  const failureLimiter =
    options.failureLimiter ?? new PairingFailureLimiter({ now: options.now });
  const attemptBudget = new BoundedAttemptBudget();
  const auditFailedAuthentication = (
    event: PairingAuthFailureAuditRecord['event'],
    surface: PairingAuthFailureAuditRecord['surface'],
    reason: PairingAuthFailureAuditRecord['reason'],
    source: string,
    state?: PairingFailureState,
  ) =>
    options.authFailureAudit?.({
      event,
      surface,
      reason,
      timestamp: options.now?.() ?? Date.now(),
      sourceCorrelation: options.authFailureSourceId!(source),
      failureCount: state?.failures ?? 0,
      lockExpiresAt: state?.lockedUntil ?? null,
      lockDurationMs: state
        ? Math.max(0, state.lockedUntil - (options.now?.() ?? Date.now()))
        : 0,
    });
  app.post(PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // This is deliberately the same capability boundary as the local-grant
    // exchange. It is not a bearer fallback: a direct loopback caller must
    // prove possession of THIS boot's owner-only secret, and the endpoint
    // returns no credential or environment metadata.
    if (!localGrantSecret || !startupIdentity || !isDirectLoopbackCaller(c)) {
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    const body = await readPairingJson(c.req.raw, [
      'secret',
      'instanceId',
      'bootId',
      'environmentId',
    ]);
    if (
      !body ||
      typeof body.secret !== 'string' ||
      body.secret.length === 0 ||
      typeof body.instanceId !== 'string' ||
      body.instanceId.length === 0 ||
      body.instanceId.length > 512 ||
      typeof body.bootId !== 'string' ||
      body.bootId.length === 0 ||
      body.bootId.length > 512 ||
      typeof body.environmentId !== 'string' ||
      body.environmentId.length === 0 ||
      body.environmentId.length > 512
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // Keep wrong secret, wrong identity, and wrong position indistinguishable:
    // callers learn only that the exact local proof did not hold.
    if (
      !timingSafeSecretEqual(body.secret, localGrantSecret) ||
      body.instanceId !== startupIdentity.instanceId ||
      body.bootId !== startupIdentity.bootId ||
      body.environmentId !== pairing.environmentId()
    ) {
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    return c.json({ ready: true });
  });
  // #2228: the decisive local-grant eligibility answer. The authenticated
  // `GET /api/auth/local-grant-eligibility` presupposes a valid bearer — a
  // dead one is rejected by the auth boundary before the route runs, and the
  // desktop must treat that rejection as inconclusive (fail closed) even
  // though a dead credential is exactly what its recovery needs to classify.
  // This route closes that hole WITHOUT loosening the boundary: the caller
  // still proves possession of THIS boot's owner-only secret on a direct
  // loopback connection — the same capability the local-grant exchange
  // itself requires — so the answer reveals one bit about a credential the
  // caller already holds, never credential material. A credential the
  // service does not recognize answers `{ eligible: false }`, which the
  // desktop acts on by minting a fresh grant through the ordinary
  // owner-secret exchange route.
  app.post(PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH, async (c) => {
    if (!localGrantSecret || !isDirectLoopbackCaller(c)) {
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const body = await readPairingJson(c.req.raw, ['secret', 'credential']);
    if (
      !body ||
      typeof body.secret !== 'string' ||
      body.secret.length === 0 ||
      typeof body.credential !== 'string' ||
      body.credential.length === 0
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // Keep wrong secret and wrong position indistinguishable, matching the
    // startup proof: callers learn only that the local proof did not hold.
    if (!timingSafeSecretEqual(body.secret, localGrantSecret)) {
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    return c.json({
      eligible: pairing.isLocalGrantMintedCredential(body.credential),
    });
  });
  app.post(PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH, async (c) => {
    if (
      !localGrantSecret ||
      !isDirectLoopbackCaller(c) ||
      c.req.header('forwarded') ||
      c.req.header('x-forwarded-for') ||
      c.req.header('x-forwarded-host')
    )
      return c.json({ error: 'local_grant_forbidden' }, 403);
    if (new URL(c.req.url).search)
      return c.json({ error: 'invalid_request' }, 400);
    const body = await readPairingJson(c.req.raw, ['secret', 'action']);
    if (
      !body ||
      typeof body.secret !== 'string' ||
      !['list', 'approve', 'deny'].includes(String(body.action)) ||
      (body.action !== 'list' &&
        (typeof body.requestId !== 'string' || body.requestId.length > 128)) ||
      (body.action === 'list' && body.requestId !== undefined)
    )
      return c.json({ error: 'invalid_request' }, 400);
    if (!timingSafeSecretEqual(body.secret, localGrantSecret))
      return c.json({ error: 'local_grant_forbidden' }, 403);
    if (body.action === 'approve') {
      return c.json(
        {
          error: 'review_in_station',
          message:
            'Review this request in Manage Station › Devices with access. Approving there needs the number the device shows.',
        },
        400,
      );
    }
    try {
      if (body.action === 'list') {
        try {
          await options.relayEnrollment?.cleanupExpired();
        } catch {
          return c.json({ error: 'pairing_unavailable' }, 503);
        }
        return c.json({ requests: pairing.listRequests() });
      }
      const requestId = body.requestId as string;
      let result: DevicePairingRequest;
      if (pairing.isRelayEnrollmentRequest(requestId)) {
        if (!options.relayEnrollment)
          return c.json({ error: 'person_binding_unavailable' }, 409);
        const request = pairing
          .listRequests()
          .find((item) => item.requestId === requestId);
        if (!request) throw new DevicePairingError('request_not_found');
        if (!(await options.relayEnrollment.denyRequest(requestId)))
          throw new DevicePairingError('request_not_found');
        result = { ...request, status: 'denied' };
      } else {
        result = pairing.denyRequest(requestId);
      }
      options.audit?.({
        event: 'station.pairing.refused',
        approver: 'local-grant',
        source: result.source,
        timestamp: Date.now(),
      });
      return c.json(result);
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  app.post(PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // Threat model (station#1715): possession of the owner-only Station home
    // is local authority already — this route only mechanizes that into a
    // normal paired-device credential rather than adding a new privilege.
    // What it defends is the boundary around that fact: the secret file
    // itself (0600, owner-only, per-boot) and the requirement that the
    // caller reach this exact process directly on loopback — never through
    // Station's own UI proxy, a Tailscale Serve tunnel, or any other
    // forwarded hop, each of which would let a network position stand in for
    // filesystem possession. It deliberately adds nothing against a same-user
    // malicious process: that adversary already has arbitrary access to
    // everything this grants.
    if (!localGrantSecret) {
      devicePairingRequests.add(1, {
        source: 'same-origin',
        outcome: 'denied',
      });
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    if (!isDirectLoopbackCaller(c)) {
      devicePairingRequests.add(1, {
        source: 'same-origin',
        outcome: 'denied',
      });
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    if (
      !consumePairingAttempt(
        attemptBudget,
        pairingPeer(c),
        'local-grant',
        5,
        60_000,
      )
    ) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    const body = await readPairingJson(c.req.raw, ['secret', 'deviceName']);
    if (
      !body ||
      typeof body.secret !== 'string' ||
      body.secret.length === 0 ||
      typeof body.deviceName !== 'string' ||
      body.deviceName.length === 0 ||
      (body.clientInstanceId !== undefined &&
        typeof body.clientInstanceId !== 'string')
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // Same refusal code as the loopback-position check above — a caller must
    // not be able to distinguish "wrong network position" from "wrong
    // secret" from the response.
    if (!timingSafeSecretEqual(body.secret, localGrantSecret)) {
      devicePairingRequests.add(1, {
        source: 'same-origin',
        outcome: 'denied',
      });
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    try {
      const { replacement, ...result } = pairing.mintDeviceSession({
        endpoint: new URL(c.req.url).origin,
        deviceName: body.deviceName,
        clientInstanceId: body.clientInstanceId as string | undefined,
        locality: 'home-possession',
        mintKind: 'local-grant',
      });
      options.audit?.({
        event: 'station.pairing.approved',
        approver: 'local-grant',
        source: 'same-origin',
        timestamp: Date.now(),
      });
      deviceSessionExchanges.add(1, { outcome: 'issued', replacement });
      return c.json(result, 200);
    } catch (error) {
      devicePairingRequests.add(1, {
        source: 'same-origin',
        outcome: 'denied',
      });
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  // Station's launcher for the authenticated API docs (#934). Serves
  // static HTML and no credential; the single-use capability arrives in the
  // fragment, which never reaches this server. Direct loopback only: the sole
  // caller is the local tray opening the local browser, so there is no reason
  // to expose it to a peer that can reach the listener.
  app.get(PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH, (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (!isDirectLoopbackCaller(c)) {
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    return c.body(renderApiDocsLaunchPage(), 200, API_DOCS_LAUNCH_HEADERS);
  });
  app.post(PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (!localGrantSecret || !isDirectLoopbackCaller(c)) {
      devicePairingRequests.add(1, {
        source: 'same-origin',
        outcome: 'denied',
      });
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    if (
      !consumePairingAttempt(
        attemptBudget,
        pairingPeer(c),
        'ui-bootstrap-mint',
        5,
        60_000,
      )
    ) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    const body = await readPairingJson(c.req.raw, ['secret']);
    if (!body || typeof body.secret !== 'string' || body.secret.length === 0) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // Match local-grant's indistinguishable refusal for the same two proofs.
    if (!timingSafeSecretEqual(body.secret, localGrantSecret)) {
      devicePairingRequests.add(1, {
        source: 'same-origin',
        outcome: 'denied',
      });
      return c.json({ error: 'local_grant_forbidden' }, 403);
    }
    // There is one server-held capability. Refreshing it deliberately makes a
    // previously copied but unspent launcher fragment unusable.
    const purpose = uiBootstrapPurposeFrom(body.purpose);
    if (!purpose) return c.json({ error: 'invalid_request' }, 400);
    const minted = uiBootstrapTokens.mint(purpose);
    return c.json(
      {
        token: minted,
        path: PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
      },
      200,
    );
  });
  app.post(PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const body = await readPairingJson(c.req.raw, ['token']);
    if (
      !body ||
      typeof body.token !== 'string' ||
      body.token.length === 0 ||
      !(await isTrustedBrowserPairingOrigin(c.req.raw, options))
    ) {
      return c.json({ error: 'ui_bootstrap_forbidden' }, 403);
    }
    // Named for the browser that holds it, so the device list can tell two
    // sign-ins apart (#5774); never a fixed label. Read before the capability
    // is compared: nothing may yield between matching a capability and
    // spending it, or two replays of one capability could both redeem.
    const browserName = await deviceNameFromUserAgent(
      c.req.header('user-agent'),
    );

    // Every populated slot is compared, with no early exit on a match, so which
    // purpose a presented capability belongs to is not observable from timing.
    // (Empty slots are skipped, so slot OCCUPANCY is — that was already true of
    // the single slot, and occupancy carries nothing about the token bytes.)
    let matchedPurpose: UiBootstrapPurpose | undefined;
    for (const candidate of UI_BOOTSTRAP_PURPOSES) {
      const stored = uiBootstrapTokens.get(candidate);
      if (stored && timingSafeSecretEqual(body.token, stored))
        matchedPurpose = candidate;
    }

    // A preserved HttpOnly session is already the strongest evidence this
    // browser can present, so return it rather than minting a second
    // identityless credential — repeated start links stay idempotent. But a
    // capability that was PRESENTED is spent regardless (#1283): it has been
    // in a browser, and the holder loses nothing they still needed. Leaving it
    // live was the common outcome of the tray's docs launch (#1259), since the
    // default browser usually already holds a session.
    // Without a valid link, a signed-in person is answered as anybody: no
    // device record, whatever session the browser holds. The link itself is
    // the proof (minted on the computer, single use), so with one the
    // redemption below stays open to everybody.
    if (!matchedPurpose && personAtPublicAddress(c.req.raw)) {
      return c.json({ error: 'ui_bootstrap_forbidden' }, 403);
    }
    const existingCredential = parseDeviceSessionCookie(
      c.req.header('cookie'),
      (candidate) => pairing.identifyDevice(candidate) !== null,
    );
    const existingDevice = existingCredential
      ? pairing.identifyDevice(existingCredential)
      : null;
    // A fresh launcher can upgrade an ordinary session only on the host.
    // Off-host redemption cannot add that authority, so preserve its identity.
    // An owner device's session is still upgraded: owner standing is not the
    // host browser's home possession.
    if (
      existingDevice &&
      (!matchedPurpose ||
        !isSameMachineBrowserCaller(c) ||
        pairing.isHostBrowserSessionCredential(existingCredential!) ||
        pairing.isLocalGrantMintedCredential(existingCredential!))
    ) {
      if (matchedPurpose) uiBootstrapTokens.delete(matchedPurpose);
      return c.json({
        environmentId: pairing.environmentId(),
        device: existingDevice,
        delivery: DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
      });
    }
    if (!matchedPurpose) {
      return c.json({ error: 'ui_bootstrap_forbidden' }, 403);
    }

    // Each redemption pairs a NEW browser, so it gets its own server-chosen
    // instance id. `exchange` revokes every active device sharing the id
    // (`same-client-replacement`), so one id per server lifetime made each
    // link silently sign out every browser an earlier link signed in: a
    // phone and a desktop could not both stay signed in. A browser that
    // already holds a session took the branch above and keeps its device.
    const uiBootstrapClientInstanceId = randomUUID();
    try {
      const { replacement, ...result } = pairing.mintDeviceSession({
        endpoint: new URL(c.req.url).origin,
        deviceName: browserName,
        clientInstanceId: uiBootstrapClientInstanceId,
        ...(isSameMachineBrowserCaller(c)
          ? { locality: 'home-possession', mintKind: 'ui-bootstrap' }
          : {}),
      });
      // Keep a valid capability retryable when the exchange refuses (for
      // example, while the bounded identityless quota is full). This runs
      // only after durable issuance/replacement succeeds.
      // Only the capability that was actually spent. Clearing the map would
      // reintroduce #1259 at the redemption boundary instead of the mint one.
      uiBootstrapTokens.delete(matchedPurpose);
      options.audit?.({
        event: 'station.pairing.approved',
        approver: 'ui-bootstrap',
        source: 'same-origin',
        timestamp: Date.now(),
      });
      deviceSessionExchanges.add(1, { outcome: 'issued', replacement });
      const origin = new URL(c.req.header('origin')!);
      setCookie(
        c,
        deviceSessionCookieName(
          origin.protocol === 'https:',
          pairing.environmentId(),
        ),
        result.credential,
        {
          httpOnly: true,
          maxAge: 365 * 24 * 60 * 60,
          path: '/',
          sameSite: 'Strict',
          secure: origin.protocol === 'https:',
        },
      );
      return c.json({
        environmentId: result.environmentId,
        device: result.device,
        delivery: DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
      });
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  // Whether this Station takes a code from the asking page's address, so a
  // device can say so before it spends one. The gates would answer an unlisted
  // page with a 403 its browser hides, so this route is exempt from them
  // (`runtime-http.ts`, which is also its one CORS owner: the asking Origin
  // echoed, never credentials, for every origin alike). It is built to leak
  // nothing: one fixed answer, `{ accepts: boolean }`, with no name and no
  // list; a peer-keyed budget runs before any origin is looked at; no
  // credential is read. It asks the pairing half of the origin policy, which
  // is the one a code request and a bearer exchange apply, so "accepted"
  // means a code from that page would not be refused for its address. (An
  // access request also applies the browser's fetch-site rule; see the note
  // on `isTrustedBrowserPairingOrigin`.)
  app.get(PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (
      !consumePairingAttempt(
        attemptBudget,
        pairingRateLimitSource(c),
        'address-status',
        60,
        60_000,
        options.now?.(),
      )
    ) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const origin = c.req.header('origin');
    if (!origin) return c.json({ accepts: false });
    const policy =
      options.originPolicy ??
      createStationOriginPolicy({ configured: options.allowedOrigins ?? [] });
    const accepts = await (policy.admitsForPairing ?? policy.admits)(
      origin,
    ).catch(() => false);
    return c.json({ accepts });
  });
  app.post(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const ingressIdentity = identifyIngress(c);
    const requestSource = ingressIdentity ? 'tailnet' : 'same-origin';
    if (!(await isTrustedBrowserPairingOrigin(c.req.raw, options))) {
      devicePairingRequests.add(1, {
        source: requestSource,
        outcome: 'denied',
      });
      return c.json({ error: 'origin_forbidden' }, 403);
    }
    if (
      !consumePairingAttempt(
        attemptBudget,
        pairingPeer(c),
        'access-request',
        5,
        60_000,
      )
    ) {
      devicePairingRequests.add(1, {
        source: requestSource,
        outcome: 'rate-limited',
      });
      return c.json({ error: 'rate_limited' }, 429);
    }
    const body = await readPairingJson(c.req.raw, ['deviceName']);
    if (
      !body ||
      typeof body.deviceName !== 'string' ||
      (body.kind !== undefined &&
        body.kind !== 'device' &&
        body.kind !== 'delegation') ||
      (body.kind === 'delegation' &&
        (body.requireAccountBinding !== undefined ||
          body.clientInstanceId !== undefined)) ||
      (body.requireAccountBinding !== undefined &&
        body.requireAccountBinding !== true) ||
      (body.clientInstanceId !== undefined &&
        typeof body.clientInstanceId !== 'string') ||
      // A device names one requestable base plus requestable extras, never
      // `access:manage`, and never beside a delegation (which has its own
      // preset). The operator sees and may trim it before approving.
      (body.scope !== undefined &&
        (body.kind === 'delegation' ||
          typeof body.scope !== 'string' ||
          !isDeviceRequestableScope(body.scope)))
    ) {
      devicePairingRequests.add(1, {
        source: requestSource,
        outcome: 'denied',
      });
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (body.showsMatchNumber !== true)
      return c.json(PAIRING_MATCH_UPDATE_REQUIRED, 400);
    const account = options.accountAuthentication?.current(c.req.raw);
    if (
      body.requireAccountBinding === true &&
      account?.kind !== 'authenticated'
    ) {
      return c.json({ error: 'account_authentication_required' }, 401);
    }
    try {
      // The pairing endpoint is the Station address the requester actually
      // reached us at — not the client's Origin, which for a native webview is
      // its own internal origin (e.g. http://tauri.localhost) rather than a
      // Station host. Same value as Origin in the same-origin browser case.
      // Behind `tailscale serve` the request URL cannot supply this. TLS
      // terminates in the daemon, so the API sees plain HTTP with either the
      // tailnet Host — which `createOffer` rejects, since a public host on
      // http is neither https nor private — or, through Station's own UI
      // proxy, `127.0.0.1`, which no device can reach. Both are wrong, and
      // the first is why a tailnet access request failed outright.
      //
      // Ask the daemon instead, and only for a request that already proved
      // it came through that ingress (`ingressIdentity` is the proxy's
      // attestation, verified against the per-boot internal token). Forwarded
      // headers are deliberately not consulted: anything able to reach this
      // API directly can set them, and this value decides where a credential
      // is later presented.
      const requestUrl = new URL(c.req.url);
      // Two ways a request can prove it arrived over this Station's own
      // tailnet ingress, because there are two shipping topologies:
      //
      //   serve -> Station's UI proxy   the proxy attests (`ingressIdentity`)
      //                                 but rewrites Host to 127.0.0.1
      //   serve -> this server directly no attestation exists, but Host is
      //                                 the tailnet authority serve published
      //
      // The second is why a channel app (stable/beta/nightly), which embeds
      // its server with no UI proxy in front, could not pair over the tailnet
      // at all (station#3645).
      //
      // Matching on Host is safe here specifically because the value being
      // chosen is always THIS node's own daemon-published origin. A forged
      // Host cannot redirect a credential somewhere else; it can only select
      // between addresses we already own, and only when the daemon confirms
      // it serves one of our ports. It is not a general-purpose reason to
      // trust Host.
      const mayBeOwnIngress =
        ingressIdentity !== null || requestUrl.hostname.endsWith('.ts.net');
      const resolvedIngressOrigins = mayBeOwnIngress
        ? await options.resolvePublicIngressOrigin?.()
        : undefined;
      // A direct Serve hop retains the public Host. Select only the exact
      // daemon-validated listener that accepted it; a configured second
      // listener must not be shadowed by the canonical default. The UI proxy
      // necessarily rewrites Host to loopback, so its ingress identity is the
      // proof of topology and the resolver's deterministic first origin is
      // the only safe selection rule. Forwarded headers remain untrusted.
      const directIngressOrigin = resolvedIngressOrigins?.find(
        (origin) => requestUrl.host === new URL(origin).host,
      );
      const requestOrigin = ingressIdentity
        ? (resolvedIngressOrigins?.[0] ?? requestUrl.origin)
        : (directIngressOrigin ?? requestUrl.origin);
      let includeAccount = body.requireAccountBinding === true;
      if (
        !includeAccount &&
        body.kind !== 'delegation' &&
        options.localAccountsEnabled &&
        account?.kind === 'authenticated'
      ) {
        const standing = options.accountAuthentication!.verifiedSessionStanding(
          account.session,
        )();
        if (standing === 'unknown' || standing === 'cannot-say')
          return c.json({ error: { code: 'authentication_unavailable' } }, 503);
        includeAccount = standing === 'allowed';
      }
      const accessInput = {
        endpoint: requestOrigin,
        ...(body.kind === 'delegation'
          ? {
              kind: 'delegation' as const,
              scope: PAIRING_SCOPE_PRESETS.delegation.join(' '),
            }
          : typeof body.scope === 'string'
            ? { scope: body.scope }
            : {}),
        deviceName: body.deviceName,
        clientInstanceId: body.clientInstanceId as string | undefined,
        requesterPosition: pairingRequesterPosition(c),
        ...(body.requireAccountBinding === true
          ? { requireAccountBinding: true as const }
          : {}),
        ...(includeAccount && account?.kind === 'authenticated'
          ? {
              accountCandidate: {
                issuer: account.issuer,
                subject: account.session.subject,
                displayName: account.session.displayName,
              },
              accountCandidateSessionId: account.session.sessionId,
            }
          : {}),
      };
      const result = ingressIdentity
        ? pairing.requestAccess({
            ...accessInput,
            source: 'tailnet',
            // Adapt the provider-agnostic VerifiedIdentity back to the pairing
            // boundary's TailscaleServeRequester shape (subject -> login). The
            // pairing service's requester contract is unchanged.
            requester: {
              provider: 'tailscale-serve',
              login: ingressIdentity.subject,
              ...(ingressIdentity.displayName !== undefined
                ? { displayName: ingressIdentity.displayName }
                : {}),
            },
          })
        : pairing.requestAccess(accessInput);
      devicePairingRequests.add(1, {
        source: requestSource,
        outcome: 'requested',
      });
      c.header('Cache-Control', 'no-store');
      return c.json(
        { ...result, operatorCli: options.operatorCli?.() ?? 'station' },
        202,
      );
    } catch (error) {
      devicePairingRequests.add(1, {
        source: requestSource,
        outcome:
          error instanceof DevicePairingError &&
          error.code === 'offer_capacity_reached'
            ? 'rate-limited'
            : 'denied',
      });
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });

  app.post(PUBLIC_DEVICE_PAIRING_REQUEST_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const source = pairingRateLimitSource(c);
    if (
      !consumePairingAttempt(
        attemptBudget,
        source,
        'request',
        10,
        60_000,
        options.now?.(),
      )
    ) {
      auditFailedAuthentication(
        'station.pairing.authentication_rate_limited',
        'pairing-request',
        'rate_limited',
        source,
      );
      return c.json({ error: 'rate_limited' }, 429);
    }
    const admission = failureLimiter.admit('pairing-request', source);
    if (admission.kind === 'rate-limited') {
      auditFailedAuthentication(
        'station.pairing.authentication_rate_limited',
        'pairing-request',
        'rate_limited',
        source,
        admission.state,
      );
      c.header('Retry-After', String(admission.retryAfterSeconds));
      return c.json({ error: 'rate_limited' }, 429);
    }
    const body = await readPairingJson(c.req.raw, [
      'deviceName',
      'offerId',
      'proof',
    ]);
    if (
      !body ||
      typeof body.deviceName !== 'string' ||
      typeof body.offerId !== 'string' ||
      typeof body.proof !== 'string' ||
      (body.clientInstanceId !== undefined &&
        typeof body.clientInstanceId !== 'string')
    ) {
      const state = failureLimiter.finalize(admission.admission, 'failure');
      auditFailedAuthentication(
        'station.pairing.authentication_failed',
        'pairing-request',
        'invalid_request',
        source,
        state,
      );
      return c.json({ error: 'invalid_request' }, 400);
    }
    try {
      const ingress = identifyIngress(c);
      const request = pairing.requestPairing(
        {
          deviceName: body.deviceName,
          offerId: body.offerId,
          proof: body.proof,
          clientInstanceId: body.clientInstanceId as string | undefined,
          source: 'pairing-code',
          requesterPosition: pairingRequesterPosition(c),
          ...(() => {
            const account = options.accountAuthentication?.current(c.req.raw);
            return account?.kind === 'authenticated'
              ? {
                  accountCandidate: {
                    issuer: options.accountAuthentication!.describe().issuer,
                    subject: account.session.subject,
                    displayName: account.session.displayName,
                  },
                  accountCandidateSessionId: account.session.sessionId,
                }
              : {};
          })(),
        },
        body.showsMatchNumber === true,
        ingress
          ? { provider: 'tailscale-serve', login: ingress.subject }
          : undefined,
      );
      devicePairingRequests.add(1, {
        source: request.source,
        outcome: 'requested',
      });
      failureLimiter.finalize(admission.admission, 'success');
      if (request.status === 'pending') c.header('Cache-Control', 'no-store');
      return c.json(request, 202);
    } catch (error) {
      if (isPairingAuthenticationFailure(error)) {
        const reason = pairingErrorCode(error) as
          | 'invalid_offer'
          | 'invalid_request';
        const state = failureLimiter.finalize(admission.admission, 'failure');
        auditFailedAuthentication(
          'station.pairing.authentication_failed',
          'pairing-request',
          reason,
          source,
          state,
        );
      } else {
        failureLimiter.finalize(admission.admission, 'pending');
      }
      if (
        error instanceof DevicePairingError &&
        error.code === 'update_required'
      )
        return c.json(PAIRING_MATCH_UPDATE_REQUIRED, 400);
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });

  app.post(PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH, async (c) => {
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const source = pairingRateLimitSource(c);
    if (
      !consumePairingAttempt(
        attemptBudget,
        source,
        'exchange',
        90,
        5 * 60_000,
        options.now?.(),
      )
    ) {
      auditFailedAuthentication(
        'station.pairing.authentication_rate_limited',
        'credential-exchange',
        'rate_limited',
        source,
      );
      return c.json({ error: 'rate_limited' }, 429);
    }
    const admission = failureLimiter.admit('credential-exchange', source);
    if (admission.kind === 'rate-limited') {
      auditFailedAuthentication(
        'station.pairing.authentication_rate_limited',
        'credential-exchange',
        'rate_limited',
        source,
        admission.state,
      );
      c.header('Retry-After', String(admission.retryAfterSeconds));
      return c.json({ error: 'rate_limited' }, 429);
    }
    const body = await readPairingExchangeJson(c.req.raw);
    const browserCookieDelivery =
      body?.delivery === DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY;
    if (
      !body ||
      typeof body.offerId !== 'string' ||
      typeof body.proof !== 'string' ||
      typeof body.requestId !== 'string' ||
      (body.clientInstanceId !== undefined &&
        typeof body.clientInstanceId !== 'string') ||
      (body.delivery !== undefined && !browserCookieDelivery)
    ) {
      const state = failureLimiter.finalize(admission.admission, 'failure');
      auditFailedAuthentication(
        'station.pairing.authentication_failed',
        'credential-exchange',
        'invalid_request',
        source,
        state,
      );
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (
      browserCookieDelivery &&
      !(await isTrustedBrowserPairingOrigin(c.req.raw, options))
    ) {
      deviceSessionExchanges.add(1, {
        outcome: 'denied',
        reason: 'origin_forbidden',
      });
      failureLimiter.finalize(admission.admission, 'pending');
      return c.json({ error: 'origin_forbidden' }, 403);
    }
    try {
      // An enrollment-owned offer can only be finalized through the
      // key-bound relay activation protocol. The legacy public exchange has
      // no attempt proof or delivery ACK, so it must never mint this Device.
      if (pairing.isRelayEnrollmentRequest(body.requestId)) {
        deviceSessionExchanges.add(1, {
          outcome: 'denied',
          reason: 'relay_enrollment_finalize_required',
        });
        failureLimiter.finalize(admission.admission, 'pending');
        return c.json({ error: 'relay_enrollment_finalize_required' }, 409);
      }
      // Approval binds an account candidate to the Device, but the provider
      // session may be revoked before the requester exchanges its credential.
      // Recheck at the minting boundary so a stale approved request cannot
      // create an account-bound Device after logout or provider revocation.
      const candidate = pairing.approvedAccountBindingForRequest(
        body.requestId,
      );
      if (candidate) {
        const authentication = options.accountAuthentication;
        const verified = authentication
          ? await authentication.verifySessionReference(
              candidate.sessionId,
              c.req.raw.signal,
            )
          : { kind: 'unavailable' as const };
        const currentCandidate = pairing.approvedAccountBindingForRequest(
          body.requestId,
        );
        if (
          verified.kind !== 'authenticated' ||
          verified.issuer !== candidate.candidate.issuer ||
          verified.session.subject !== candidate.candidate.subject ||
          authentication?.describe().issuer !== candidate.candidate.issuer ||
          currentCandidate === undefined ||
          currentCandidate.sessionId !== candidate.sessionId ||
          currentCandidate.candidate.issuer !== candidate.candidate.issuer ||
          currentCandidate.candidate.subject !== candidate.candidate.subject
        ) {
          deviceSessionExchanges.add(1, {
            outcome: 'denied',
            reason: 'account_session_unavailable',
          });
          // A revoked or changed account session is a failed credential
          // exchange, so it consumes the existing source failure budget.
          failureLimiter.finalize(admission.admission, 'failure');
          return c.json({ error: 'person_binding_unavailable' }, 409);
        }
      }
      // Provider adapters can ignore AbortSignal and finish after the caller
      // disconnects. Never mint a Device that the requester cannot receive.
      c.req.raw.signal.throwIfAborted();
      const { replacement, ...result } = pairing.exchange({
        offerId: body.offerId,
        proof: body.proof,
        requestId: body.requestId,
        clientInstanceId: body.clientInstanceId as string | undefined,
        ...(browserCookieDelivery && candidate
          ? { sessionScope: PAIRING_SCOPE_ORCHESTRATION_READ }
          : {}),
      });
      try {
        options.machineLoadSharing?.issued(body.requestId, result.device.id);
      } catch {
        // The grant is already issued. Sharing stays off, and the owner can
        // turn it on under Devices with access.
      }
      deviceSessionExchanges.add(1, {
        outcome: 'issued',
        replacement,
      });
      failureLimiter.finalize(admission.admission, 'success');
      // The device's own receipt: what it may use now, which is the grant
      // capped by its person's group, and whether it acts as an owner device.
      // A device must not have to guess either from the scope it was given.
      const effectiveScope = pairing.effectiveScopeOfDevice(result.device.id);
      const stationName = await options.stationName?.().catch(() => undefined);
      const access: DevicePairingExchangeAccess | undefined = effectiveScope
        ? {
            effectiveScope,
            ownerStanding: pairing.credentialHasOwnerStanding(
              result.credential,
            ),
            ...(stationName ? { stationName } : {}),
          }
        : undefined;
      if (!browserCookieDelivery)
        return c.json(access ? { ...result, access } : result);

      const origin = new URL(c.req.header('origin')!);
      setCookie(
        c,
        deviceSessionCookieName(
          origin.protocol === 'https:',
          pairing.environmentId(),
        ),
        result.credential,
        {
          httpOnly: true,
          maxAge: 365 * 24 * 60 * 60,
          path: '/',
          sameSite: 'Strict',
          secure: origin.protocol === 'https:',
        },
      );
      return c.json({
        environmentId: result.environmentId,
        device: result.device,
        delivery: DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
        ...(access ? { access } : {}),
      });
    } catch (error) {
      if (isPairingAuthenticationFailure(error)) {
        const reason = pairingErrorCode(error) as
          | 'invalid_offer'
          | 'invalid_request';
        const state = failureLimiter.finalize(admission.admission, 'failure');
        auditFailedAuthentication(
          'station.pairing.authentication_failed',
          'credential-exchange',
          reason,
          source,
          state,
        );
      } else {
        failureLimiter.finalize(admission.admission, 'pending');
      }
      if (browserCookieDelivery) {
        deviceSessionExchanges.add(1, {
          outcome: 'denied',
          reason: pairingErrorCode(error),
        });
      }
      if (
        error instanceof DevicePairingError &&
        error.code === 'request_denied' &&
        error.reason
      )
        return c.json({ error: 'request_denied', reason: error.reason }, 403);
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
}

/**
 * Origins that only a native Station shell can present. A web page cannot set
 * `Origin` to any of these — the browser controls that header — so seeing one
 * is itself evidence the caller is the packaged app rather than a site.
 */
async function isTrustedBrowserPairingOrigin(
  request: Request,
  options: {
    allowedOrigins?: readonly string[];
    originPolicy?: Pick<StationOriginPolicy, 'admits'> &
      Partial<Pick<StationOriginPolicy, 'admitsForPairing'>>;
  },
): Promise<boolean> {
  const admission = await pairingOriginAdmission(request, options);
  if (admission === null) return false;
  if (admission === 'native-shell') return true;
  const fetchSite = request.headers.get('sec-fetch-site');
  // A native shell reaching a REMOTE Station is inherently cross-site: its page
  // origin is the packaged app's own (tauri.localhost), never the Station's. It
  // therefore always sent sec-fetch-site: cross-site and was always refused,
  // which made "Request access" impossible from the desktop and mobile apps —
  // the one flow that exists precisely for pairing to a remote host.
  //
  // The guard's security property is that a browser cannot forge `Origin`, so a
  // hostile site cannot pose as an allow-listed one. That still holds here: no
  // web page can present a tauri.localhost origin. Relaxing sec-fetch-site for
  // exactly those origins restores the native flow without letting any site in,
  // and the operator still approves every request out of band.
  return fetchSite === null || fetchSite === 'same-origin';
}

/**
 * How the asking page's address is admitted, or null when it is not. This is
 * the address half of the pairing trust decision: the code-pairing requests
 * stop here (the runtime's origin gate), while the access request also applies
 * the browser's fetch-site rule on top.
 */
async function pairingOriginAdmission(
  request: Request,
  options: {
    allowedOrigins?: readonly string[];
    originPolicy?: Pick<StationOriginPolicy, 'admits'> &
      Partial<Pick<StationOriginPolicy, 'admitsForPairing'>>;
  },
): Promise<'native-shell' | 'admitted' | null> {
  const policy =
    options.originPolicy ??
    createStationOriginPolicy({ configured: options.allowedOrigins ?? [] });
  const origin = request.headers.get('origin');
  if (!origin) return null;
  // A native shell reaching a REMOTE Station is inherently cross-site and its
  // origin is the packaged app's own (tauri.localhost), so it satisfies neither
  // the allow-list nor the same-origin check below. It was therefore always
  // refused — making "Request access" impossible from the desktop and mobile
  // apps, the one flow that exists precisely for pairing to a remote host.
  //
  // The guard's security property is that a browser controls `Origin`, so a
  // hostile site cannot pose as an allow-listed one. That still holds: no web
  // page can present a tauri origin. Only the packaged app can, and the
  // operator still approves every request out of band.
  if (isStationNativeShellOrigin(origin)) return 'native-shell';
  // Trust the origin when it's explicitly allow-listed, OR when it equals the
  // address the requester actually reached us at (the request's own host
  // authority). The latter lets a direct-IP client — a CLI, or a browser/native
  // app served from a raw LAN/tailnet host the server binds via 0.0.0.0 and so
  // can't self-enumerate into the allowlist — pair without weakening browser
  // security: a browser cannot forge the Origin header, and a cross-site
  // request carries a foreign Origin plus sec-fetch-site: cross-site (rejected
  // below). The operator still approves every request out of band.
  let requestOrigin: string | null = null;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    requestOrigin = null;
  }
  // Behind `tailscale serve` TLS terminates in the daemon, so the request URL
  // is plain HTTP and can never equal the HTTPS origin a caller addressed; the
  // origin policy's owned-Serve-origin answer is the equivalent proof.
  if (origin !== requestOrigin && !(await policy.admits(origin))) {
    return null;
  }
  // An address the operator only added is bearer-only, even when it is the
  // very address this request reached: such a page is not one of Station's
  // own, so it is never handed a cookie, never asked for an access request and
  // never given a launcher session. Its pairing is by bearer delivery.
  if (
    policy.admitsForPairing &&
    !(await policy.admits(origin).catch(() => false)) &&
    (await policy.admitsForPairing(origin).catch(() => false))
  ) {
    return null;
  }
  return 'admitted';
}

/**
 * Approval-time audit record (station#1490). Deliberately carries only the
 * request's own coarse provenance and who approved it — no device name, no id,
 * no address — the same privacy rule `station.device_pairing.requests` states.
 */
export interface PairingApprovalAuditRecord {
  /**
   * Grant and refusal are separate event names, not one name plus an
   * `outcome` field: this is a security log, and a reader grepping the event
   * name for approvals must not also be handed every refusal (station#1490
   * delta review L2).
   */
  readonly event:
    | 'station.pairing.approved'
    | 'station.pairing.refused'
    | 'station.pairing.match_mismatch';
  readonly approver: PairingApproval['kind'];
  readonly source: DevicePairingRequest['source'];
  readonly timestamp: number;
}

/** #2894 S1: see `security/host-operator-credential.ts`. */
export type { OperatorCredentialUseRecord };

/**
 * Durable, secret-safe public pairing failure evidence. The raw source is
 * intentionally absent: it is used only as an in-memory limiter key, never
 * promoted into logs or metrics.
 */
export interface PairingAuthFailureAuditRecord {
  readonly event:
    | 'station.pairing.authentication_failed'
    | 'station.pairing.authentication_rate_limited';
  readonly surface: 'pairing-request' | 'credential-exchange';
  readonly reason: 'invalid_offer' | 'invalid_request' | 'rate_limited';
  readonly timestamp: number;
  /** HMAC pseudonym, stable for this Station and never the raw peer address. */
  readonly sourceCorrelation: string;
  readonly failureCount: number;
  /** Null when an admission/budget refusal did not create a timed lock. */
  readonly lockExpiresAt: number | null;
  readonly lockDurationMs: number;
}

function isPairingAuthenticationFailure(error: unknown): boolean {
  return (
    error instanceof DevicePairingError &&
    (error.code === 'invalid_offer' || error.code === 'invalid_request')
  );
}

/** An allowed-address change. It names no address: only what happened, and who. */
export interface AllowedAddressAuditRecord {
  readonly event: 'station.allowed_address.changed';
  readonly action: 'add' | 'remove';
  readonly actor: 'operator-credential' | 'operator-passkey';
  readonly timestamp: number;
}

export interface DeviceAccessAuditRecord {
  readonly event: 'station.device_access.changed';
  readonly action:
    | 'scope'
    | 'revoke'
    | 'remove'
    | 'rename'
    | 'owner'
    | 'share-load'
    | 'stop-sharing-load';
  readonly actor:
    | 'operator-credential'
    | 'operator-passkey'
    | 'device-access'
    | 'local-grant';
  readonly actorDeviceId?: string;
  readonly deviceId: string;
  readonly timestamp: number;
  readonly scope?: string;
}

/**
 * Whether every scope `kept` names is one `own` holds. `own` undefined (no
 * live grant) holds nothing.
 */
function scopeWithinApproverOwn(
  kept: string,
  own: string | undefined,
): boolean {
  if (own === undefined) return false;
  return (parsePairingScope(kept) ?? kept.split(/\s+/).filter(Boolean)).every(
    (token) => pairingScopeIncludes(own, token as PairingScope),
  );
}

/**
 * RD-2: the person an approving request acts for, when its credential is a
 * device bound to a person (an administrator's own device). Such an approver
 * is never the operator, so it may not bind a device to the operator.
 * `undefined` for the operator's credentials and the operator's own devices.
 */
function personApproverPrincipal(
  pairing: Pick<DevicePairingService, 'identifyDevice'>,
  actor: ReturnType<typeof getRuntimeAuthenticatedRequestPrincipal>,
): PrincipalRef | undefined {
  if (actor?.authority !== 'device-credential') return undefined;
  const device = pairing.identifyDevice(actor.credential);
  if (!device) return undefined;
  // A token approves nothing for its owner, not even the operator's own.
  if (device.credentialKind === 'personal-token')
    return unconfirmedDevicePrincipal(device);
  // An unconfirmed legacy device (RD-2 migration) is not the operator either:
  // it may not answer "This is my device" for another device.
  const bound = deviceBoundPrincipal(device);
  return bound.kind === 'person' || bound.kind === 'unconfirmed'
    ? bound.principal
    : undefined;
}

export function configureDevicePairingHostRoutes(
  app: HonoApp,
  pairing: DevicePairingService,
  options: {
    /**
     * The operator CLI command on this Station's host (`npx
     * @kontourai/station-cli@nightly` on a nightly), named in every remedy
     * that tells a person what to run there. `station` when omitted.
     */
    operatorCli?: () => string;
    /**
     * #3557: Station groups for people. Omitted, the people routes answer
     * 404 (a harness that does not exercise them).
     */
    /**
     * Daemon-validated HTTPS Serve origins this Station owns, never client
     * headers: what the endpoint suggestions offer and the allowed-address
     * list reports as Station's own. A shared Serve origin is neither, so an
     * operator can still allow it explicitly (#6048).
     */
    resolveOwnedIngressOrigins?: () => Promise<readonly string[] | undefined>;
    /**
     * #6048: why a phone cannot reach this Station, and making it reachable
     * on the operator's tailnet. Omitted (a hosted runtime, a harness), the
     * reachability routes answer 404.
     */
    reachability?: StationReachabilityRouteOptions;
    /**
     * #6048: checking that a typed address answers as this Station before a
     * pairing code carries it. Omitted (a harness), the check answers 404 and
     * Connect a device makes the code unchecked, as before.
     */
    endpointCheck?: PairingEndpointCheckOptions;
    groups?: {
      groupOf(principalId: string): StationGroup;
      assignments(): StationGroupAssignment[];
      assign(
        principalId: string,
        group: StationGroup,
        expectedGroup?: StationGroup,
        assertCurrent?: () => void,
      ): Promise<void>;
    };
    audit?: (record: PairingApprovalAuditRecord) => void;
    verifyOperatorCredential?: (credential: string) => boolean;
    isApprovalCurrent?: (request: Request) => boolean;
    pairingDecisionFor?: (
      request: Request,
      pending: Parameters<typeof runtimePairingDecisionFor>[1],
    ) => ReturnType<typeof runtimePairingDecisionFor>;
    /**
     * RD-2: whether this Station knows a person besides the operator beyond
     * its person-bound devices (a local account, a Station group
     * assignment). With nobody else, pairing never asks whose device it is.
     */
    /** Asks this computer's Tailscale who it is, while that is open. */
    readOwnLogin?: () => Promise<void>;
    mayDenyPairingRequest?: (request: Request, requestId: string) => boolean;
    connectedClientPresence?: ClientConnectionPresence;
    /** Hosted tenants cannot safely share this process-local aggregate. */
    clientPresenceAvailable?: boolean;
    /**
     * Revalidates the ingress principal against current credential state.
     *
     * Required, not optional. Operator pairing management without principal
     * revalidation is not a mode any caller wants, so an optional field here
     * encodes a mode that should not exist -- and omitting it used to fail
     * closed silently, which turned a missing call site into a 401 in a
     * fixture no pull-request lane runs (#1640, found only by Nightly).
     * Making it required lets the compiler answer the question instead.
     */
    isRequestPrincipalCurrent: (request: Request) => boolean;
    accountAuthentication?: DeploymentAuthenticationService;
    relayEnrollment?: RelayEnrollmentService;
    /**
     * #1796 (G3): reset the full access a device had granted, when the
     * operator removes its `approval:full-access` or revokes it
     * (`OrchestrationService.resetFullAccessGrantedBy`).
     */
    resetFullAccessGrantedBy?: (input: {
      deviceId: string;
      cause: FullAccessRevocationReport['cause'];
      clientOrigin: ClientOrigin;
    }) => Promise<FullAccessRevocationReport>;
    auditDeviceAccess?: (record: DeviceAccessAuditRecord) => void;
    machineLoadSharing?: MachineLoadSharing;
    /**
     * Whether an Autopilot or delegation grant is still active, so a removal
     * lists only those left to remove. Absent, every recorded grant is listed.
     */
    grantStillActive?: (grant: {
      kind: 'autopilot' | 'delegation';
      id: string;
    }) => boolean;
    /** #2894 S1: every raw operator-credential use on a device-admin route. */
    observeOperatorCredentialUse?: (
      record: OperatorCredentialUseRecord,
    ) => void;
    /** #3257 (S2b): operator passkey administration for the host CLI. */
    operatorPasskeys?: OperatorPasskeyEnrollmentService;
    operatorSessions?: OperatorSessionService;
    consentChannel?: ConsentChannelService;
    /**
     * The addresses this Station lists as its own and as set at start-up, and
     * the store of the ones the operator adds. Omitted, the allowed-address
     * routes answer 404 (a harness that does not exercise them).
     */
    allowedAddresses?: {
      store: AllowedAddressStore;
      fixed: () => { own: string[]; startup: string[] };
      /**
       * Whether a browser Origin is one of Station's own pages (the origin
       * policy's `admits`, which never includes an added address). A change
       * that rides on the operator's session cookie must come from one.
       */
      isStationPage: (origin: string) => Promise<boolean>;
    };
    auditAllowedAddress?: (record: AllowedAddressAuditRecord) => void;
  },
): void {
  const audit = options.audit;
  const recordMismatch =
    (approver: PairingApproval['kind']) =>
    (source: DevicePairingRequest['source']) => {
      devicePairingRequests.add(1, { source, outcome: 'mismatch', approver });
      audit?.({
        event: 'station.pairing.match_mismatch',
        approver,
        source,
        timestamp: Date.now(),
      });
    };
  // A refused approval names the command that approves it on this host.
  const approvalRequiresOperator = (c: Context) =>
    c.json(
      {
        error: 'approval_requires_operator',
        operatorCli: options.operatorCli?.() ?? 'station',
        ...(options.operatorSessions?.signInUrl
          ? { signInUrl: options.operatorSessions.signInUrl }
          : {}),
      },
      403,
    );
  const unconfirmedLogin = (c: Context) =>
    c.json(
      {
        error: 'owner_login_unconfirmed',
        message: pairingLoginRefusal('owner_login_unconfirmed'),
        operatorCli: options.operatorCli?.() ?? 'station',
      },
      403,
    );
  // #2894 S1: counted per process, so the log line itself carries the total.
  let offHostOperatorCredentialUses = 0;
  const observeOperatorCredentialUse = (
    c: Parameters<typeof isHostLocalOperatorCredentialUse>[0],
    route: OperatorCredentialUseRecord['route'],
  ): void => {
    // Observe-only, structurally: nothing here may fail the request or keep
    // it from reaching its mutation.
    try {
      if (!usesOperatorCredential(c)) return;
      const hostLocal = isHostLocalOperatorCredentialUse(c);
      if (!hostLocal) offHostOperatorCredentialUses += 1;
      options.observeOperatorCredentialUse?.({
        event: 'station.pairing.operator_credential_used',
        route,
        position: classifyOperatorCredentialPosition(c),
        hostLocal,
        offHostUses: offHostOperatorCredentialUses,
        timestamp: Date.now(),
      });
    } catch {
      // Dropped observation: the counter and the log are telemetry.
    }
  };
  /**
   * #1796: the revocation's report, added to the route's answer. The scope
   * change or revoke has already happened; a reset that fails is reported
   * as such, never as success.
   */
  const revokeFullAccess = async (
    request: Request,
    deviceId: string,
    cause: FullAccessRevocationReport['cause'],
  ): Promise<
    | { fullAccessRevocation: FullAccessRevocationReport }
    | { fullAccessRevocationError: 'reset_failed' }
    | Record<string, never>
  > => {
    if (!options.resetFullAccessGrantedBy) return {};
    try {
      return {
        fullAccessRevocation: await options.resetFullAccessGrantedBy({
          deviceId,
          cause,
          clientOrigin: resolveClientOriginForRequest(request),
        }),
      };
    } catch {
      return { fullAccessRevocationError: 'reset_failed' };
    }
  };
  const isRequestPrincipalCurrent = options.isRequestPrincipalCurrent;
  const isHostBrowser = (request: Request): boolean => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    return (
      principal?.authority === 'device-credential' &&
      pairing.credentialMayManagePairing(principal.credential)
    );
  };
  const currentOperator = (context: unknown, request: Request): boolean => {
    const authority = (context as { get: (key: string) => unknown }).get(
      RUNTIME_CREDENTIAL_AUTHORITY_VAR,
    );
    if (authority !== 'operator-credential') return false;
    try {
      // Anything but a literal `true` denies, including a non-boolean from a
      // malformed implementation: a widened return type must not be able to
      // read as authorization here. An absent callback throws on call and is
      // denied by the catch below, so the untyped caller fails closed too.
      const current = isRequestPrincipalCurrent(request);
      if (current !== true) {
        return false;
      }
      return true;
    } catch {
      // The fail-closed path, not error hygiene: a callback that cannot
      // answer must deny. Since the option became required this catch is the
      // only thing between an unanswerable check and a silent allow, so it
      // must stay broad -- narrowing it to a specific error type, or
      // deleting it as redundant, re-opens the allow. Pinned by the
      // 'throwing' row of the current-principal table in
      // device-pairing-routes.test.ts.
      return false;
    }
  };
  const currentDeviceAccessApproval = (
    context: Context,
    request: Request,
  ): DeviceAccessApproval | null => {
    if (currentOperator(context, request))
      return { kind: 'presented-credential' };
    if (isAgentOriginatedRequest(request)) return null;
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      principal?.kind !== 'credential' ||
      principal.authority !== 'device-credential'
    )
      return null;
    try {
      if (
        isRequestPrincipalCurrent(request) !== true ||
        !pairing.deviceAccessAdministrator(principal.credential)
      )
        return null;
      return { kind: 'device-access', credential: principal.credential };
    } catch {
      return null;
    }
  };
  // The Station app's own session on this computer: a current, non-agent
  // credential minted by the local grant, proving home possession.
  const stationAppLocalGrant = (request: Request): boolean => {
    if (isAgentOriginatedRequest(request)) return false;
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      principal?.kind !== 'credential' ||
      principal.authority !== 'device-credential' ||
      principal.locality !== 'home-possession'
    )
      return false;
    try {
      return (
        isRequestPrincipalCurrent(request) === true &&
        pairing.credentialLocality(principal.credential) ===
          'home-possession' &&
        pairing.isLocalGrantMintedCredential(principal.credential)
      );
    } catch {
      return false;
    }
  };
  const auditDeviceAccess = (
    request: Request,
    approval: DeviceAccessApproval,
    action: DeviceAccessAuditRecord['action'],
    device: PairedDevice,
  ): void => {
    try {
      options.auditDeviceAccess?.({
        event: 'station.device_access.changed',
        action,
        actor:
          approval.kind === 'device-access'
            ? 'device-access'
            : approval.kind === 'operator-passkey'
              ? 'operator-passkey'
              : approval.kind === 'local-grant'
                ? 'local-grant'
                : 'operator-credential',
        ...(approval.kind === 'device-access'
          ? {
              actorDeviceId:
                getRuntimeAuthenticatedRequestPrincipal(request)?.deviceId,
            }
          : {}),
        deviceId: device.id,
        timestamp: Date.now(),
        ...(action === 'scope' ? { scope: device.scope } : {}),
      });
    } catch {
      // A dropped observation cannot undo a committed access decision.
    }
  };

  const operatorSession = (request: Request) => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    return principal?.authority === 'operator-session' &&
      principal.operatorSession?.isCurrent()
      ? principal.operatorSession
      : null;
  };
  const operatorRequired = (
    c: Context,
    code: 'operator_credential_required' | 'operator_session_required',
  ) => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    let currentDevice = false;
    try {
      // An expired operator session or changed scope can leave the Device
      // valid. This checks credential liveness only to classify a refusal.
      currentDevice =
        (principal?.authority === 'device-credential' ||
          principal?.authority === 'operator-session') &&
        pairing.verifyCredential(principal.credential);
    } catch {
      return c.json({ error: { code: 'credential_status_unavailable' } }, 503);
    }
    if (!currentDevice)
      return c.json({ error: 'authentication_required' }, 401);
    return c.json(
      {
        error: { code },
        ...(code === 'operator_credential_required'
          ? {
              message:
                'Group and token changes require the host operator credential or an operator passkey session with step-up.',
            }
          : { signInUrl: options.operatorSessions?.signInUrl ?? null }),
      },
      403,
    );
  };
  const stepUp = (
    c: Context,
    target: ConsentTargetSnapshot,
    summary: string,
    currentTarget: () => ConsentTargetSnapshot | null,
    commit: (
      passkeyId: string,
      sessionId: string,
      assertCurrent: () => void,
      matchNumber?: string,
    ) => Promise<ConsentEffect | ConsentSecretEffect>,
    forbiddenPasskeyId?: string,
    items: readonly { label: string; detail: string }[] = [],
    warning?: string,
    details?: readonly { label: string; detail: string }[],
    matchNumberDeviceName?: string,
  ) => {
    const session = operatorSession(c.req.raw);
    const channel = options.consentChannel;
    if (!session) return operatorRequired(c, 'operator_session_required');
    if (!channel?.trustedOrigin || channel.state().status !== 'listening')
      return c.json({ error: 'step_up_unavailable' }, 503);
    const assertSessionCurrent = () => {
      if (!session.isCurrent())
        throw new ConsentCommitRefusedError(
          'Your operator session ended; sign in again.',
          false,
          'session_ended',
        );
    };
    const created = channel.store.create({
      tenantId: channel.tenantId,
      target,
      ceremony: 'webauthn',
      ...(matchNumberDeviceName ? { entry: 'match-number' as const } : {}),
      operatorSessionId: session.sessionId,
      rateKey: session.sessionId,
      requester: { kind: 'operator-session', id: session.sessionId },
      description: {
        title: matchNumberDeviceName ? summary : 'Review access change',
        summary,
        ...(matchNumberDeviceName ? { matchNumberDeviceName } : {}),
        items,
        ...(details ? { details } : {}),
        ...(warning ? { warning } : {}),
        approveLabel: matchNumberDeviceName
          ? 'Approve'
          : 'Confirm with passkey',
        denyLabel: 'Cancel',
      },
      revalidateTarget: async () => {
        assertSessionCurrent();
        return currentTarget();
      },
      commitApproval: async (passkeyId, matchNumber) => {
        const assertTargetCurrent = () => {
          assertSessionCurrent();
          const liveTarget = currentTarget();
          if (liveTarget?.fingerprint !== target.fingerprint)
            throw new ConsentCommitRefusedError(
              'This changed since you asked. Nothing was applied; open a new request.',
              false,
              matchNumberDeviceName && !liveTarget
                ? 'not_pending'
                : 'target_changed',
            );
        };
        assertTargetCurrent();
        if (!passkeyId)
          throw new ConsentCommitRefusedError(
            'A fresh passkey assertion is required.',
          );
        if (passkeyId === forbiddenPasskeyId)
          throw new ConsentCommitRefusedError(
            'Use a different passkey to revoke this one.',
          );
        return commit(
          passkeyId,
          session.sessionId,
          assertTargetCurrent,
          matchNumber,
        );
      },
    });
    if (!created.ok) return c.json({ error: created.reason }, 429);
    return c.json(
      {
        status: 'step_up_required',
        transaction: {
          id: created.transaction.id,
          reviewUrl: channel.reviewUrlFor(
            c.req.header('host'),
            created.transaction.id,
          ),
          expiresAt: created.transaction.expiresAt,
        },
      },
      202,
    );
  };
  const mayShareMachineLoad = (
    request: Request,
    approval: DeviceAccessApproval,
  ) =>
    approval.kind === 'operator-passkey' || isOperatorActingInPerson(request);
  const deviceTarget = (input: {
    op:
      | 'scope'
      | 'revoke'
      | 'remove-record'
      | 'rename'
      | 'owner'
      | 'share-load';
    deviceId: string;
    shared?: boolean;
    expectedScope: string;
    nextScope?: readonly PairingScope[];
    resetFullAccess?: boolean;
    name?: string;
    decision?: 'mine' | 'keep';
  }): ConsentTargetSnapshot => ({
    kind: 'device-access-change',
    subject: input.deviceId,
    fingerprint: JSON.stringify(input),
  });
  const applyDeviceChange = async (
    request: Request,
    input: {
      op:
        | 'scope'
        | 'revoke'
        | 'remove-record'
        | 'rename'
        | 'owner'
        | 'share-load';
      deviceId: string;
      shared?: boolean;
      expectedScope?: string;
      nextScope?: readonly PairingScope[];
      resetFullAccess?: boolean;
      name?: string;
      decision?: 'mine' | 'keep';
    },
    approval: DeviceAccessApproval,
  ) => {
    const before = pairing
      .listDevices()
      .find((item) => item.id === input.deviceId);
    if (
      input.op !== 'scope' &&
      input.expectedScope !== undefined &&
      before?.scope !== input.expectedScope
    )
      throw new DevicePairingError('scope_changed');
    const actor =
      approval.kind === 'device-access'
        ? approval
        : approval.kind === 'operator-passkey'
          ? 'operator-passkey'
          : 'operator-credential';
    if (input.op === 'remove-record') {
      const device = pairing.removeRevokedDevice(input.deviceId, actor);
      auditDeviceAccess(request, approval, 'remove', device);
      return { ...device };
    }
    if (input.op === 'owner') {
      // RD-2 migration: the operator's answer for an older device. It
      // changes whose the device is, not its scope.
      const device = pairing.answerDeviceOwner(
        input.deviceId,
        input.decision === 'keep' ? 'anothers' : 'owners',
      );
      auditDeviceAccess(request, approval, 'owner', device);
      return { device };
    }
    if (input.op === 'share-load') {
      const sharing = options.machineLoadSharing;
      if (!sharing || before?.kind !== 'delegation')
        throw new DevicePairingError('device_not_found');
      if (before.revokedAt !== null)
        throw new DevicePairingError('device_revoked');
      // Whoever may see these readings here may share them.
      if (!mayShareMachineLoad(request, approval))
        throw new DevicePairingError('approval_requires_operator');
      const shared = input.shared === true;
      sharing.set(input.deviceId, shared);
      auditDeviceAccess(
        request,
        approval,
        shared ? 'share-load' : 'stop-sharing-load',
        before,
      );
      return { ...before, sharesMachineLoad: shared };
    }
    if (input.op === 'rename') {
      // A label only: it must not end the device's connections or touch its
      // scope, so it returns before the access-change tail below.
      const device = pairing.renameDevice(
        input.deviceId,
        input.name ?? '',
        approval,
      );
      auditDeviceAccess(request, approval, 'rename', device);
      return { ...device };
    }
    const device =
      input.op === 'scope'
        ? pairing.setDeviceScope(
            input.deviceId,
            input.nextScope!,
            approval,
            input.expectedScope,
          )
        : {
            ...pairing.revokeDevice(input.deviceId, actor),
            // What it prepared stays; the owner sees it to remove it too.
            preparedAccess: preparedAccessOf(input.deviceId),
          };
    auditDeviceAccess(request, approval, input.op, device);
    options.connectedClientPresence?.disconnectDevice(input.deviceId);
    const reset =
      input.op === 'revoke' ||
      ((pairingScopeIncludes(before?.scope ?? '', 'approval:full-access') ||
        input.resetFullAccess === true) &&
        !pairingScopeIncludes(device.scope, 'approval:full-access'));
    return {
      ...device,
      ...(reset
        ? await revokeFullAccess(
            request,
            input.deviceId,
            input.op === 'revoke' ? 'device-revoked' : 'scope-removed',
          )
        : {}),
    };
  };
  const deviceStepUp = (
    c: Context,
    input: {
      op:
        | 'scope'
        | 'revoke'
        | 'remove-record'
        | 'rename'
        | 'owner'
        | 'share-load';
      deviceId: string;
      shared?: boolean;
      expectedScope?: string;
      nextScope?: readonly PairingScope[];
      resetFullAccess?: boolean;
      name?: string;
      decision?: 'mine' | 'keep';
    },
  ) => {
    const device = pairing
      .listDevices()
      .find((entry) => entry.id === input.deviceId);
    if (!device) throw new DevicePairingError('device_not_found');
    if (input.op === 'remove-record' && device.revokedAt === null)
      throw new DevicePairingError('device_active');
    if (
      (input.op === 'rename' || input.op === 'share-load') &&
      device.revokedAt !== null
    )
      throw new DevicePairingError('device_revoked');
    if (input.op === 'owner' && !device.ownerConfirmation)
      throw new DevicePairingError('invalid_request');
    const action = {
      ...input,
      expectedScope: input.expectedScope ?? device.scope,
    };
    // Build in the specified field order; omit optional fields when absent.
    const canonical = {
      op: action.op,
      deviceId: action.deviceId,
      expectedScope: action.expectedScope,
      ...(action.nextScope
        ? {
            nextScope: PAIRING_SCOPES.filter((scope) =>
              action.nextScope!.includes(scope),
            ),
          }
        : {}),
      ...(action.resetFullAccess !== undefined
        ? { resetFullAccess: action.resetFullAccess }
        : {}),
      ...(action.name !== undefined ? { name: action.name } : {}),
      ...(action.decision !== undefined ? { decision: action.decision } : {}),
      ...(action.shared !== undefined ? { shared: action.shared } : {}),
    };
    const ownerLogin =
      device.principalBinding && !('kind' in device.principalBinding)
        ? device.principalBinding.subject
        : device.requester?.login;
    const loadSharing = (shared: boolean | undefined) =>
      shared ? 'Sees CPU, memory and disk space' : 'Not shared';
    const target = deviceTarget(canonical);
    return stepUp(
      c,
      target,
      action.op === 'owner'
        ? action.decision === 'keep'
          ? `Keep “${device.name}” (${device.id}) as ${ownerLogin ?? 'that person'}. Chats under this sign-in leave your list.`
          : ownerLogin
            ? `Make everything under “${ownerLogin}” yours, including “${device.name}” (${device.id}).`
            : `Make “${device.name}” (${device.id}) your device.`
        : action.op === 'share-load'
          ? `${action.shared ? 'Share' : 'Stop sharing'} this machine’s load with “${device.name}” (${device.id}).`
          : action.op === 'rename'
            ? `Rename “${device.name}” (${device.id}) to “${action.name}”.`
            : `${action.op === 'scope' ? 'Change access' : action.op === 'revoke' ? 'Revoke access' : 'Remove the revoked record'} for “${device.name}” (${device.id}).`,
      () => {
        const current = pairing
          .listDevices()
          .find((entry) => entry.id === device.id);
        return current &&
          current.revokedAt === device.revokedAt &&
          (action.op !== 'owner' ||
            current.ownerConfirmation === device.ownerConfirmation)
          ? deviceTarget({ ...canonical, expectedScope: current.scope })
          : null;
      },
      (passkeyId, sessionId) =>
        applyDeviceChange(c.req.raw, action, {
          kind: 'operator-passkey',
          passkeyId,
          sessionId,
        }),
      undefined,
      action.op === 'owner'
        ? [
            {
              label: 'Before',
              detail:
                device.ownerConfirmation === 'unconfirmed'
                  ? 'Not confirmed; acts as itself'
                  : `Acts as ${ownerLogin ?? 'a person'}`,
            },
            {
              label: 'After',
              detail:
                action.decision === 'keep'
                  ? `Stays ${ownerLogin ?? 'that person'}`
                  : 'Your device',
            },
          ]
        : action.op === 'share-load'
          ? [
              {
                label: 'Before',
                detail: loadSharing(
                  options.machineLoadSharing?.isShared(device.id),
                ),
              },
              { label: 'After', detail: loadSharing(action.shared) },
            ]
          : action.op === 'rename'
            ? [
                { label: 'Before', detail: device.name },
                { label: 'After', detail: action.name ?? '' },
              ]
            : [
                {
                  label: 'Before',
                  detail: device.scope
                    .split(' ')
                    .map(
                      (scope) =>
                        PAIRING_SCOPE_DESCRIPTIONS[scope as PairingScope]
                          ?.label ?? scope,
                    )
                    .join(', '),
                },
                {
                  label: 'After',
                  detail:
                    action.op === 'scope'
                      ? canonical
                          .nextScope!.map(
                            (scope) => PAIRING_SCOPE_DESCRIPTIONS[scope].label,
                          )
                          .join(', ')
                      : action.op === 'revoke'
                        ? 'No access to this Station'
                        : 'Revoked record removed',
                },
              ],
      canonical.op === 'scope' &&
        canonical.nextScope?.includes('approval:full-access') &&
        !pairingScopeIncludes(canonical.expectedScope, 'approval:full-access')
        ? 'Full access allows this Device to grant unrestricted agent execution.'
        : undefined,
    );
  };
  app.get('/api/pairing/device-access-transactions/:id', (c) => {
    const channel = options.consentChannel;
    const transaction = channel
      ? outsideAgentConsentStore(channel.store).get(
          channel.tenantId,
          c.req.param('id'),
        )
      : undefined;
    const session = operatorSession(c.req.raw);
    if (!currentOperator(c, c.req.raw) && !session)
      return operatorRequired(c, 'operator_session_required');
    if (
      transaction?.ceremony !== 'webauthn' ||
      (!currentOperator(c, c.req.raw) &&
        transaction.operatorSessionId !== session?.sessionId)
    )
      return c.json({ error: 'not_found' }, 404);
    c.header('Cache-Control', 'no-store');
    return c.json({
      status: transaction.status,
      ...(transaction.effect ? { effect: transaction.effect } : {}),
    });
  });

  app.get('/api/operator/session', (c) => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      principal?.authority !== 'operator-session' ||
      !principal.operatorSession?.isCurrent()
    )
      return c.json({ error: { code: 'operator_session_required' } }, 401);
    return c.json({
      signedIn: true,
      expiresAt: principal.operatorSession.expiresAt,
      idleExpiresAt: principal.operatorSession.idleExpiresAt,
      signInUrl: options.operatorSessions?.signInUrl,
      signOutUrl: options.operatorSessions?.signInUrl?.replace(
        '/sign-in',
        '/sign-out',
      ),
    });
  });
  app.get('/api/operator/passkeys', (c) => {
    if (!options.operatorPasskeys)
      return c.json({ error: { code: 'sign_in_unavailable' } }, 503);
    if (currentOperator(c, c.req.raw))
      return c.json({
        passkeys: options.operatorPasskeys?.listPasskeys() ?? [],
      });
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      principal?.authority !== 'operator-session' ||
      !principal.operatorSession?.isCurrent()
    )
      return c.json({ error: { code: 'operator_session_required' } }, 401);
    return c.json({ passkeys: options.operatorSessions?.passkeys() ?? [] });
  });

  if (options.operatorPasskeys) {
    app.route(
      '/api/pairing/operator-passkeys',
      createOperatorPasskeyHostRoutes({
        service: options.operatorPasskeys,
        isOperator: (c) => currentOperator(c, (c as Context).req.raw),
        stepUpRevoke: (c) => {
          if (!operatorSession(c.req.raw)) return null;
          const passkeyId = c.req.param('id')!;
          const passkey = options
            .operatorPasskeys!.listPasskeys()
            .find((entry) => entry.id === passkeyId);
          if (!passkey) return c.json({ error: 'passkey_not_found' }, 404);
          const target = {
            kind: 'operator-passkey-revocation',
            subject: passkeyId,
            fingerprint: JSON.stringify({
              passkeyId,
              expectedRevokedAt: passkey.revokedAt,
            }),
          };
          return stepUp(
            c,
            target,
            `Revoke operator passkey “${passkey.label}” (${passkeyId}). Confirm with a different passkey.`,
            () => {
              const live = options
                .operatorPasskeys!.listPasskeys()
                .find((entry) => entry.id === passkeyId);
              return live
                ? {
                    ...target,
                    fingerprint: JSON.stringify({
                      passkeyId,
                      expectedRevokedAt: live.revokedAt,
                    }),
                  }
                : null;
            },
            async () => ({
              ...options.operatorPasskeys!.revokePasskey(passkeyId),
            }),
            passkeyId,
          );
        },
      }),
    );
  }
  app.get('/api/pairing/endpoint-suggestions', async (c) => {
    const current = () => {
      try {
        return isRequestPrincipalCurrent(c.req.raw) === true;
      } catch {
        return false;
      }
    };
    if (!current()) return c.json({ error: 'unauthorized' }, 401);
    let endpoints: readonly string[] | undefined;
    try {
      endpoints = await options.resolveOwnedIngressOrigins?.();
    } catch {
      endpoints = undefined;
    }
    if (!current()) return c.json({ error: 'unauthorized' }, 401);
    return c.json({
      endpoints: endpoints?.slice(0, 8) ?? [],
      source: 'tailscale-serve',
    });
  });
  configureStationReachabilityRoutes(app, {
    reachability: options.reachability,
    isPrincipalCurrent: (request) => {
      try {
        return isRequestPrincipalCurrent(request) === true;
      } catch {
        return false;
      }
    },
    // The operator on this computer: the host's operator credential, or a
    // Device minted here by home possession (the desktop app's own grant, or
    // a browser opened from a `station open` link on this machine) holding
    // device-access management. A paired phone or another computer, even an
    // owner device, is refused: this changes the host's own Tailscale
    // configuration. Agents never may.
    mayChangeReachability: (c) => {
      const request = c.req.raw;
      if (options.isApprovalCurrent?.(request) !== true) return false;
      if (isAgentOriginatedRequest(request)) return false;
      if (currentOperator(c, request)) return true;
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      if (principal?.authority !== 'device-credential') return false;
      try {
        // `access:manage` is already required at ingress for every
        // `/api/pairing` leaf and rechecked by `isApprovalCurrent` above.
        return (
          pairing.credentialLocality(principal.credential) === 'home-possession'
        );
      } catch {
        return false;
      }
    },
    approvalRequiresOperator,
  });
  configurePairingEndpointCheckRoute(app, {
    options: options.endpointCheck,
    isPrincipalCurrent: (request) => {
      try {
        return isRequestPrincipalCurrent(request) === true;
      } catch {
        return false;
      }
    },
    // The offer route's own rule: whoever may make the code may check the
    // address it will carry.
    mayCreateOffer: (request) => options.isApprovalCurrent?.(request) === true,
    approvalRequiresOperator,
  });
  app.post('/api/pairing/offers', async (c) => {
    const body = await readPairingOfferJson(c.req.raw);
    if (!body || typeof body.endpoint !== 'string') {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (body.scope !== undefined && typeof body.scope !== 'string') {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (
      body.kind !== undefined &&
      body.kind !== 'device' &&
      body.kind !== 'delegation'
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (
      body.approval !== undefined &&
      body.approval !== 'on-create' &&
      body.approval !== 'on-request'
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (options.isApprovalCurrent?.(c.req.raw) !== true) {
      return approvalRequiresOperator(c);
    }
    if (ownerLoginUnconfirmed(c.req.raw, pairing)) return unconfirmedLogin(c);
    // RD-2 (E-21): a preapproved offer mints a device with no person binding
    // (the operator's) and a delegation offer mints a remote Station's grant;
    // only the operator may do either. An approver acting for a person may
    // open an ordinary offer, whose request then needs an approval that
    // binds the requester.
    if (
      personApproverPrincipal(
        pairing,
        getRuntimeAuthenticatedRequestPrincipal(c.req.raw),
      ) &&
      (body.approval === 'on-create' || body.kind === 'delegation')
    ) {
      return approvalRequiresOperator(c);
    }
    if (
      isHostBrowser(c.req.raw) &&
      (body.kind === 'delegation' ||
        (
          parsePairingScope((body.scope as string | undefined) ?? '') ?? []
        ).some(isProtectedPairingPromotionScope))
    ) {
      return approvalRequiresOperator(c);
    }
    try {
      return c.json(
        pairing.createOffer({
          endpoint: body.endpoint,
          approval: body.approval as 'on-create' | 'on-request' | undefined,
          scope: body.scope as string | undefined,
          kind: body.kind as 'device' | 'delegation' | undefined,
          ...preparingDevice(c.req.raw, 'madeByDevice'),
        }),
        201,
      );
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  app.delete('/api/pairing/offers/:offerId', (c) => {
    try {
      pairing.cancelOffer(
        c.req.param('offerId'),
        isHostBrowser(c.req.raw) ? 'device' : undefined,
      );
      return c.body(null, 204);
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  // Who approved a device and who widened it, named while still listed.
  const deviceProvenanceView = (
    deviceId: string,
    listed: readonly PairedDevice[],
  ): Pick<PairedDevice, 'approvedBy' | 'widenedBy'> => {
    const record = pairing.deviceProvenance(deviceId);
    const nameOf = (id: string) => {
      const name = listed.find((entry) => entry.id === id)?.name;
      return name ? { deviceName: name } : {};
    };
    return {
      approvedBy:
        record.approvedBy.kind === 'device'
          ? {
              kind: 'device',
              deviceId: record.approvedBy.deviceId,
              ...nameOf(record.approvedBy.deviceId),
            }
          : { kind: record.approvedBy.kind },
      ...(record.widenedBy?.length
        ? {
            widenedBy: record.widenedBy.map((id) => ({
              deviceId: id,
              ...nameOf(id),
            })),
          }
        : {}),
    };
  };
  // What a removed device prepared that stays: devices it approved or
  // widened that are still active, and the grants it made.
  const preparedAccessOf = (
    deviceId: string,
  ): NonNullable<PairedDevice['preparedAccess']> => {
    const prepared = pairing.preparedByDevice(deviceId);
    const active = pairing
      .listDevices()
      .filter((device) => device.revokedAt === null);
    return {
      devices: prepared.devices.flatMap((id) => {
        const device = active.find((entry) => entry.id === id);
        return device ? [{ id: device.id, name: device.name }] : [];
      }),
      grants: prepared.grants.filter(
        (grant) => options.grantStillActive?.(grant) !== false,
      ),
    };
  };
  // A paired device elsewhere that prepares access (a code, an approval):
  // recorded so that access stops working with it. The operator in person
  // (the operator credential, a passkey session, this computer's own
  // sessions) records none.
  const preparingDevice = <K extends 'madeByDevice' | 'approvedByDevice'>(
    request: Request,
    key: K,
  ): Partial<Record<K, string>> => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    return principal?.kind === 'credential' &&
      principal.authority === 'device-credential' &&
      principal.locality !== 'home-possession' &&
      principal.deviceId
      ? ({ [key]: principal.deviceId } as Partial<Record<K, string>>)
      : {};
  };
  const approveWithPasskey = (
    requestId: string,
    passkeyId: string,
    sessionId: string,
    scope: string,
    matchNumber: string | undefined,
    binding?: { principalId: string; kind: 'account' },
  ) => {
    if (!options.operatorSessions?.isStepUpPasskeyCurrent(passkeyId))
      throw new ConsentCommitRefusedError(
        'Your operator session ended; sign in again.',
        false,
        'session_ended',
      );
    try {
      return pairing.confirmRequest(
        requestId,
        { kind: 'operator-passkey', passkeyId, sessionId },
        binding,
        {
          scope,
          matchNumber,
          mayDeny: true,
          onMismatch: recordMismatch('operator-passkey'),
        },
      );
    } catch (error) {
      const refusal = pairingLoginRefusal(pairingErrorCode(error));
      if (refusal) throw new ConsentCommitRefusedError(refusal, false);
      if (
        error instanceof DevicePairingError &&
        error.code === 'match_number_mismatch'
      )
        throw new ConsentCommitRefusedError(
          pairingApprovalCopy.mismatchTitle,
          false,
          error.code,
        );
      if (
        error instanceof DevicePairingError &&
        (error.code === 'request_decided' || error.code === 'request_not_found')
      )
        throw new ConsentCommitRefusedError(
          pairingApprovalCopy.decided,
          false,
          'not_pending',
        );
      throw error;
    }
  };
  app.get('/api/pairing/requests', async (c) => {
    try {
      await options.relayEnrollment?.cleanupExpired();
    } catch {
      return c.json({ error: 'pairing_unavailable' }, 503);
    }
    // The first device often comes from this computer's own login, which asks
    // nothing once it was read.
    await options.readOwnLogin?.();
    return c.json({
      requests: pairing.listRequests().map((request) => {
        if (
          request.status !== 'pending' ||
          pairing.isRelayEnrollmentRequest(request.requestId)
        )
          return request;
        const decision = options.pairingDecisionFor?.(c.req.raw, {
          kind: request.kind ?? 'device',
          pairingRequest: request,
          scope: request.scope,
          requireAccountBinding: request.requireAccountBinding,
        });
        // A hosted Station has no operator to bind a device to.
        const deviceOwner = isHostedTenantExecutionRequired()
          ? undefined
          : (decision?.deviceOwner ??
            pairingDeviceOwnerChoice(
              request,
              pairing,
              decision?.approve === false
                ? undefined
                : pairingLoginAuthority(
                    c.req.raw,
                    pairing,
                    options.verifyOperatorCredential,
                  ),
              personApproverPrincipal(
                pairing,
                getRuntimeAuthenticatedRequestPrincipal(c.req.raw),
              ) !== undefined,
            ));
        return {
          ...request,
          ...(decision?.numberEntry
            ? { numberEntry: decision.numberEntry }
            : {}),
          ...(decision?.numberEntry && decision.mayShareLoad
            ? { offersLoadSharing: true as const }
            : {}),
          ...(deviceOwner ? { deviceOwner } : {}),
          ...(decision?.ownerHostLogin
            ? { ownerHostLogin: true as const }
            : {}),
        };
      }),
    });
  });
  app.post('/api/pairing/requests/:requestId/account-consent', async (c) => {
    if (isAgentOriginatedRequest(c.req.raw))
      return c.json({ error: 'authentication_required' }, 403);
    const body = await readPairingOfferJson(
      c.req.raw,
      new Set(['', 'matchNumber']),
    );
    if (!body) return c.json({ error: 'invalid_request' }, 400);
    if (Object.hasOwn(body, 'matchNumber'))
      return c.json(MATCH_NUMBER_ON_PASSKEY_PAGE, 400);
    const requestId = c.req.param('requestId');
    const accountAuthentication = options.accountAuthentication;
    const snapshot = (): ConsentTargetSnapshot | null => {
      const request = pairing
        .listRequests()
        .find((item) => item.requestId === requestId);
      const account = pairing.accountCandidateForRequest(requestId);
      if (
        request?.status !== 'pending' ||
        request.kind !== 'device' ||
        !account ||
        pairing.isRelayEnrollmentRequest(requestId)
      )
        return null;
      const scope = parsePairingScope(request.scope);
      if (
        !scope?.includes(PAIRING_SCOPE_ORCHESTRATION_READ) ||
        scope.some(isProtectedPairingPromotionScope)
      )
        return null;
      return {
        kind: 'device-access-change',
        subject: requestId,
        fingerprint: JSON.stringify({
          request,
          account,
          bindAccountIdentity: true,
          approvedScope: PAIRING_SCOPE_ORCHESTRATION_READ,
        }),
      };
    };
    const target = snapshot();
    const account = pairing.accountCandidateForRequest(requestId);
    const request = pairing
      .listRequests()
      .find((item) => item.requestId === requestId);
    if (!target || !account || !request || !accountAuthentication)
      return c.json({ error: 'person_binding_unavailable' }, 409);
    return stepUp(
      c,
      target,
      `Approve access for “${request.deviceName}” and link it to this account.`,
      snapshot,
      async (passkeyId, sessionId, assertCurrent, matchNumber) => {
        const verified = await accountAuthentication.verifySessionReference(
          account.sessionId,
          new AbortController().signal,
        );
        assertCurrent();
        if (
          verified.kind !== 'authenticated' ||
          accountAuthentication.describe().issuer !==
            account.candidate.issuer ||
          verified.session.subject !== account.candidate.subject
        ) {
          throw new ConsentCommitRefusedError(
            'The account session is no longer current.',
            false,
            'target_changed',
          );
        }
        const confirmation = approveWithPasskey(
          requestId,
          passkeyId,
          sessionId,
          PAIRING_SCOPE_ORCHESTRATION_READ,
          matchNumber,
          { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'account' },
        );
        return { ...confirmation, personBindingApproved: true };
      },
      undefined,
      [
        { label: 'Browser', detail: request.deviceName },
        { label: 'Station account', detail: account.candidate.displayName },
        {
          label: 'Access',
          detail:
            PAIRING_SCOPE_DESCRIPTIONS[PAIRING_SCOPE_ORCHESTRATION_READ].label,
        },
      ],
      'Account and Project permissions limit this Device’s access.',
      [
        { label: 'Account provider', detail: account.candidate.issuer },
        { label: 'Account ID', detail: account.candidate.subject },
      ],
      request.deviceName,
    );
  });
  app.post('/api/pairing/requests/:requestId/confirm', async (c) => {
    const requestId = c.req.param('requestId');
    const actor = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      isAgentOriginatedRequest(c.req.raw) ||
      (actor?.kind === 'internal' && actor.credential !== 'internal-token') ||
      actor?.deviceKind === 'delegation'
    )
      return approvalRequiresOperator(c);
    if (operatorSession(c.req.raw)) {
      const body =
        c.req.raw.body === null
          ? {}
          : await readPairingOfferJson(
              c.req.raw,
              new Set(['', 'scope', 'matchNumber', 'matchNumber,scope']),
            );
      if (body && Object.hasOwn(body, 'matchNumber'))
        return c.json(MATCH_NUMBER_ON_PASSKEY_PAGE, 400);
      if (
        !body ||
        Object.keys(body).some((key) => key !== 'scope') ||
        (body.scope !== undefined && typeof body.scope !== 'string')
      )
        return c.json({ error: 'invalid_request' }, 400);
      const pending = pairing
        .listRequests()
        .find(
          (entry) =>
            entry.requestId === requestId && entry.status === 'pending',
        );
      if (
        !pending ||
        pending.kind === 'delegation' ||
        pending.requireAccountBinding ||
        pairing.isRelayEnrollmentRequest(requestId)
      )
        return c.json({ error: 'request_not_found' }, 404);
      const scope = (body.scope as string | undefined) ?? pending.scope;
      const requested = parsePairingScope(pending.scope);
      const kept = parsePairingScope(scope);
      if (
        !requested ||
        !kept?.length ||
        kept.some((entry) => !requested.includes(entry)) ||
        kept.some(isProtectedPairingPromotionScope)
      )
        return c.json({ error: 'invalid_request' }, 400);
      const targetFor = (entry: typeof pending): ConsentTargetSnapshot => ({
        kind: 'device-pairing-approval',
        subject: requestId,
        fingerprint: JSON.stringify({ entry, scope }),
      });
      return stepUp(
        c,
        targetFor(pending),
        `Approve access for “${pending.deviceName}”.`,
        () => {
          const current = pairing
            .listRequests()
            .find(
              (entry) =>
                entry.requestId === requestId && entry.status === 'pending',
            );
          return current ? targetFor(current) : null;
        },
        async (passkeyId, sessionId, assertCurrent, matchNumber) => {
          assertCurrent();
          return {
            ...approveWithPasskey(
              requestId,
              passkeyId,
              sessionId,
              scope,
              matchNumber,
            ),
          };
        },
        undefined,
        [
          {
            label: 'Access',
            detail: kept
              .map((entry) => PAIRING_SCOPE_DESCRIPTIONS[entry].label)
              .join(', '),
          },
        ],
        deviceRequestedExtraScopes(scope).length
          ? 'This device can run commands or skip approval prompts.'
          : undefined,
        undefined,
        pending.deviceName,
      );
    }
    const approval: PairingApproval =
      actor?.kind === 'internal'
        ? { kind: 'unauthenticated', stationAttested: true }
        : { kind: 'presented-credential' };
    if (!actor || options.isApprovalCurrent?.(c.req.raw) !== true)
      return approvalRequiresOperator(c);
    if (ownerLoginUnconfirmed(c.req.raw, pairing)) return unconfirmedLogin(c);
    // RD-2 (E-21): approving without naming a person binds the device to the
    // operator ("This is my device"), and only the operator may give that
    // answer. An approver acting for a person (an administrator's own
    // device) approves only by binding the device to the requester's
    // verified identity.
    const approverPerson = personApproverPrincipal(pairing, actor);
    const authority = pairingLoginAuthority(
      c.req.raw,
      pairing,
      options.verifyOperatorCredential,
    );
    try {
      // Existing bodyless approvals remain device-only. Identity binding is an
      // explicit operator action, never inferred from requester provenance.
      let bindingApproval:
        | {
            principalId: string;
            kind: 'verified-ingress' | 'account';
          }
        | undefined;
      let relayConfirmation: DevicePairingRequest | undefined;
      // What the approver keeps of the requested scope (the approval
      // surfaces' Limit access list); omitted keeps all of it.
      let grantedScope: string | undefined;
      let loginAnswer: 'owners' | 'anothers' | undefined;
      let matchNumber: unknown;
      let shareMachineLoad = false;
      if (c.req.raw.body !== null) {
        const body = await readPairingOfferJson(
          c.req.raw,
          new Set([
            '',
            'bindVerifiedIdentity',
            'bindAccountIdentity',
            'scope',
            'bindVerifiedIdentity,scope',
            'bindAccountIdentity,scope',
            'matchNumber',
            'matchNumber,scope',
            'matchNumber,shareMachineLoad',
            'bindVerifiedIdentity,matchNumber',
            'bindVerifiedIdentity,matchNumber,scope',
            'bindAccountIdentity,matchNumber',
            'bindAccountIdentity,matchNumber,scope',
          ]),
        );
        if (
          !body ||
          Object.keys(body).some(
            (key) =>
              key !== 'bindVerifiedIdentity' &&
              key !== 'bindAccountIdentity' &&
              key !== 'scope' &&
              key !== 'shareMachineLoad' &&
              key !== 'matchNumber',
          ) ||
          (body.shareMachineLoad !== undefined &&
            typeof body.shareMachineLoad !== 'boolean') ||
          (body.scope !== undefined && typeof body.scope !== 'string') ||
          (body.bindVerifiedIdentity !== undefined &&
            typeof body.bindVerifiedIdentity !== 'boolean') ||
          (body.bindAccountIdentity !== undefined &&
            typeof body.bindAccountIdentity !== 'boolean') ||
          (body.bindVerifiedIdentity === true &&
            body.bindAccountIdentity === true)
        ) {
          return c.json({ error: 'invalid_request' }, 400);
        }
        // Reading the body yielded. Reapply the existing credential and scope
        // predicate before either ordinary approval or person binding commits.
        if (options.isApprovalCurrent?.(c.req.raw) !== true) {
          return approvalRequiresOperator(c);
        }
        if (ownerLoginUnconfirmed(c.req.raw, pairing))
          return unconfirmedLogin(c);
        matchNumber = body.matchNumber;
        if (body.shareMachineLoad === true) {
          const pending = pairing
            .listRequests()
            .find((entry) => entry.requestId === requestId);
          shareMachineLoad =
            pending !== undefined &&
            options.pairingDecisionFor?.(c.req.raw, {
              kind: pending.kind ?? 'device',
              scope: pending.scope,
            }).mayShareLoad === true;
          if (!shareMachineLoad) return approvalRequiresOperator(c);
        }
        if (typeof body.scope === 'string') grantedScope = body.scope;
        if (body.bindVerifiedIdentity !== undefined) {
          if (isHostedTenantExecutionRequired())
            return c.json({ error: 'person_binding_unavailable' }, 409);
          const current = pairingLoginAuthority(
            c.req.raw,
            pairing,
            options.verifyOperatorCredential,
          );
          if (
            !current ||
            current.kind !== authority?.kind ||
            current.principalId !== authority.principalId
          )
            return approvalRequiresOperator(c);
          const pending = pairing
            .listRequests()
            .find((entry) => entry.requestId === requestId);
          if (pending?.kind === 'delegation')
            return c.json({ error: 'invalid_request' }, 400);
          if (current.kind === 'person' && !body.bindVerifiedIdentity)
            return approvalRequiresOperator(c);
          if (current.kind === 'owner' && !pending?.accountCandidate)
            loginAnswer = body.bindVerifiedIdentity ? 'anothers' : 'owners';
          if (body.bindVerifiedIdentity)
            bindingApproval = {
              principalId: current.principalId,
              kind: 'verified-ingress',
            };
        }
        if (body.bindAccountIdentity === true) {
          const actor = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
          if (
            actor?.authority !== 'operator-credential' ||
            options.verifyOperatorCredential?.(actor.credential) !== true
          ) {
            return approvalRequiresOperator(c);
          }
          if (pairing.isRelayEnrollmentRequest(requestId)) {
            if (!options.relayEnrollment)
              return c.json({ error: 'person_binding_unavailable' }, 409);
            const principalId = resolveStationPrincipal(
              identifyIngress(c),
              'personal',
              { verifiedOperatorCredential: true },
              undefined,
            ).id;
            try {
              relayConfirmation =
                await options.relayEnrollment.confirmOperatorBinding({
                  requestId,
                  approval,
                  principalId,
                  signal: c.req.raw.signal,
                  isApprovalCurrent: () =>
                    options.isApprovalCurrent?.(c.req.raw) === true &&
                    options.verifyOperatorCredential?.(actor.credential) ===
                      true,
                });
            } catch (error) {
              if (error instanceof RelayEnrollmentRefusal) {
                const code = error.code;
                const status =
                  code === 'approval_required'
                    ? 403
                    : code === 'expired'
                      ? 410
                      : code === 'invalid'
                        ? 400
                        : 409;
                return c.json({ error: `relay_enrollment_${code}` }, status);
              }
              throw error;
            }
          } else {
            const candidate = pairing.accountCandidateForRequest(requestId);
            if (!candidate || !options.accountAuthentication) {
              return c.json({ error: 'person_binding_unavailable' }, 409);
            }
            const verified =
              await options.accountAuthentication.verifySessionReference(
                candidate.sessionId,
                c.req.raw.signal,
              );
            if (
              verified.kind !== 'authenticated' ||
              options.accountAuthentication.describe().issuer !==
                candidate.candidate.issuer ||
              verified.session.subject !== candidate.candidate.subject
            ) {
              return c.json({ error: 'person_binding_unavailable' }, 409);
            }
            if (
              options.isApprovalCurrent?.(c.req.raw) !== true ||
              actor.authority !== 'operator-credential' ||
              options.verifyOperatorCredential?.(actor.credential) !== true
            ) {
              return approvalRequiresOperator(c);
            }
            bindingApproval = {
              principalId: resolveStationPrincipal(
                identifyIngress(c),
                'personal',
                { verifiedOperatorCredential: true },
                undefined,
              ).id,
              kind: 'account',
            };
          }
        }
      }
      // Full access or running commands, asked for at pairing, is the
      // operator's to grant: an `access:approve` device may approve the rest,
      // with those left out, but not keep them.
      if (!relayConfirmation) {
        const requested = pairing
          .listRequests()
          .find((candidate) => candidate.requestId === requestId);
        if (requested?.kind === 'delegation' && isHostBrowser(c.req.raw)) {
          throw new DevicePairingError('approval_requires_operator');
        }
        const kept = grantedScope ?? requested?.scope ?? '';
        if (
          isHostBrowser(c.req.raw) &&
          (parsePairingScope(kept) ?? []).some(isProtectedPairingPromotionScope)
        ) {
          throw new DevicePairingError('approval_requires_operator');
        }
        const ownerDevice = isConfirmedOwnerDevice(c.req.raw, pairing);
        if (
          actor.authority === 'device-credential' &&
          actor.locality !== 'home-possession' &&
          !isNarrowedDeviceRequest(c.req.raw) &&
          !ownerDevice
        )
          throw new DevicePairingError('approval_requires_operator');
        if (deviceRequestedExtraScopes(kept).length > 0) {
          const operatorCredential =
            actor?.authority === 'operator-credential' &&
            options.verifyOperatorCredential?.(actor.credential) === true;
          // Device-use grants may also be approved by the host-issued
          // browser session; verified-person binding remains separate.
          const localGrant =
            actor?.authority === 'device-credential' &&
            actor.locality === 'home-possession' &&
            pairing.credentialLocality(actor.credential) ===
              'home-possession' &&
            (pairing.isLocalGrantMintedCredential(actor.credential) ||
              pairing.credentialMayManagePairing(actor.credential));
          // Thrown, not returned, so it is counted and audited as the
          // refusal it is, with the service's own refusals below.
          if (!operatorCredential && !localGrant && !ownerDevice)
            throw new DevicePairingError('approval_requires_operator');
        }
        // RD-1: a device approved without a person binding is the
        // operator's, and with a host shell and orchestration it holds owner
        // standing. The operator's narrower-paired devices may not make one:
        // a preset narrows its principal and never widens it.
        if (
          !bindingApproval &&
          requested?.kind !== 'delegation' &&
          pairing.scopeGivesOwnerStanding(kept) &&
          isNarrowedDeviceRequest(c.req.raw)
        )
          throw new DevicePairingError('approval_requires_operator');
        // A device can't hand out what it doesn't hold: every approver but
        // the operator in person and an owner device is capped at its own
        // effective scope (group ceiling applied), for every request kind.
        if (
          isNarrowedDeviceRequest(c.req.raw) &&
          !scopeWithinApproverOwn(
            kept,
            pairing.effectiveScope(
              getRuntimeAuthenticatedRequestPrincipal(c.req.raw)!.credential,
            ),
          )
        )
          throw new DevicePairingError('approval_requires_operator');
      }
      if (approverPerson && !bindingApproval && !relayConfirmation)
        throw new DevicePairingError('approval_requires_operator');
      const request =
        relayConfirmation ??
        pairing.confirmRequest(requestId, approval, bindingApproval, {
          ...preparingDevice(c.req.raw, 'approvedByDevice'),
          scope: grantedScope,
          matchNumber,
          mayDeny:
            options.mayDenyPairingRequest?.(c.req.raw, requestId) === true,
          onMismatch: recordMismatch(approval.kind),
          loginAnswer,
        });
      // Only an approval that says so shares anything, so a client that never
      // showed the choice leaves it off.
      if (shareMachineLoad) options.machineLoadSharing?.approve(requestId);
      devicePairingRequests.add(1, {
        source: request.source,
        outcome: 'approved',
        approver: approval.kind,
      });
      // station#1490: a known-open class stays open here (see the threat
      // model's residue), so detection is the compensating control. An
      // approval granted to a caller that presented nothing is the event worth
      // reading — it is both the ordinary first-run journey and the shape of
      // the remaining conversion, and nothing else in the log distinguishes
      // them. Emitted at the same volume as an authentication denial, and
      // carrying no device or network identity, matching the counter's rule.
      if (approval.kind === 'unauthenticated') {
        audit?.({
          event: 'station.pairing.approved',
          approver: 'unauthenticated',
          source: request.source,
          timestamp: Date.now(),
        });
      }
      return c.json({
        ...request,
        ...(bindingApproval || relayConfirmation
          ? { personBindingApproved: true }
          : {}),
      });
    } catch (error) {
      if (
        error instanceof DevicePairingError &&
        error.code === 'approval_requires_operator'
      ) {
        // Read the source back for the metric rather than defaulting it: a
        // refused approval that cannot be attributed to a real pending request
        // should not manufacture a label for one.
        const source = pairing
          .listRequests()
          .find((candidate) => candidate.requestId === requestId)?.source;
        if (source) {
          devicePairingRequests.add(1, {
            source,
            outcome: 'approval-refused',
            approver: approval.kind,
          });
          audit?.({
            event: 'station.pairing.refused',
            approver: approval.kind,
            source,
            timestamp: Date.now(),
          });
        }
      }
      if (
        error instanceof DevicePairingError &&
        error.code === 'approval_requires_operator'
      )
        return approvalRequiresOperator(c);
      const code = pairingErrorCode(error);
      const message = pairingLoginRefusal(code);
      if (message)
        return c.json(
          {
            error: code,
            message,
            operatorCli: options.operatorCli?.() ?? 'station',
          },
          code === 'login_save_failed' ? 503 : 403,
        );
      if (
        error instanceof DevicePairingError &&
        error.code === 'match_number_required'
      ) {
        return c.json(
          {
            error: error.code,
            message: pairingUpgradeCopy.match_number_required,
          },
          400,
        );
      }
      if (
        error instanceof DevicePairingError &&
        error.code === 'match_number_invalid'
      ) {
        return c.json(
          { error: error.code, message: pairingApprovalCopy.incomplete },
          400,
        );
      }
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  app.delete('/api/pairing/requests/:requestId', async (c) => {
    try {
      const requestId = c.req.param('requestId');
      let request: DevicePairingRequest;
      if (pairing.isRelayEnrollmentRequest(requestId)) {
        if (!options.relayEnrollment)
          return c.json({ error: 'person_binding_unavailable' }, 409);
        const pending = pairing
          .listRequests()
          .find((item) => item.requestId === requestId);
        if (!pending) throw new DevicePairingError('request_not_found');
        if (!(await options.relayEnrollment.denyRequest(requestId)))
          throw new DevicePairingError('request_not_found');
        request = { ...pending, status: 'denied' };
      } else {
        request = pairing.denyRequest(
          requestId,
          isHostBrowser(c.req.raw) ? 'device' : undefined,
        );
      }
      devicePairingRequests.add(1, {
        source: request.source,
        outcome: 'denied',
      });
      return c.json(request);
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  /**
   * Who may say whose something is: the owner in person, at this computer or on
   * a device of theirs with full standing. Saying that something is the
   * operator's makes it the operator, so a person's device may not, nor the
   * operator through a narrowed one (RD-1), nor an agent whatever it holds.
   * The inventory and both answer routes use this one decision; a local
   * Station app session can answer without administering other devices.
   */
  const ownerAnswerAccess = (
    request: Request,
    access: DeviceAccessApproval | 'session' | null,
  ):
    | { approval: DeviceAccessApproval | 'session' }
    | {
        error: 'authentication_required' | 'approval_requires_operator';
        status: 401 | 403;
      } => {
    const approval =
      access ??
      (stationAppLocalGrant(request)
        ? ({ kind: 'local-grant' } as const)
        : null);
    if (!approval) return { error: 'authentication_required', status: 401 };
    const actor = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      requestMayBeAnAgent(request) ||
      personApproverPrincipal(pairing, actor) ||
      (actor?.authority === 'device-credential' &&
        pairingLoginAuthority(request, pairing)?.kind !== 'owner')
    )
      return { error: 'approval_requires_operator', status: 403 };
    return { approval };
  };
  const ownerAnswerApproval = (c: Context) => {
    const request = c.req.raw;
    const access = ownerAnswerAccess(
      request,
      operatorSession(request)
        ? 'session'
        : currentDeviceAccessApproval(c, request),
    );
    return 'approval' in access
      ? access.approval
      : c.json({ error: access.error }, access.status);
  };
  app.get('/api/pairing/devices', async (c) => {
    if (c.req.query('checkOwnLogin') === '1') {
      const access = ownerAnswerApproval(c);
      if (access instanceof Response) return access;
      await options.readOwnLogin?.();
      // The read may have changed which devices can answer.
      const still = ownerAnswerApproval(c);
      if (still instanceof Response) return still;
    }
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    let localGrant = false;
    try {
      localGrant =
        principal?.authority === 'device-credential' &&
        pairing.isLocalGrantMintedCredential(principal.credential) &&
        isRequestPrincipalCurrent(c.req.raw) === true;
    } catch {
      // An unanswerable principal check grants no inventory authority.
    }
    if (
      !currentOperator(c, c.req.raw) &&
      !currentDeviceAccessApproval(c, c.req.raw) &&
      !localGrant &&
      !operatorSession(c.req.raw)
    )
      return c.json({ error: 'authentication_required' }, 401);

    if (
      principal?.authority === 'operator-session' &&
      !principal.operatorSession?.isCurrent()
    )
      return c.json({ error: { code: 'operator_session_required' } }, 401);
    observeOperatorCredentialUse(c, 'GET /api/pairing/devices');
    // Who this reader would be to the rename route, so each device can say
    // whether Rename would go through: an operator session confirms with its
    // passkey, anyone else renames as the credential they hold.
    const renameSession = operatorSession(c.req.raw);
    const accessApproval: DeviceAccessApproval | null = renameSession
      ? {
          kind: 'operator-passkey',
          passkeyId: renameSession.passkeyId,
          sessionId: renameSession.sessionId,
        }
      : currentDeviceAccessApproval(c, c.req.raw);
    const devices = pairing.listDevices();
    const viewerCanAnswerOwner =
      'approval' in ownerAnswerAccess(c.req.raw, accessApproval);
    const mayRevokeDelegation =
      accessApproval !== null &&
      devices.some((device) => device.kind === 'delegation') &&
      pairing.mayRevokeDelegation(accessApproval);
    const connected = options.connectedClientPresence?.snapshot(
      devices
        .filter((device) => device.revokedAt === null)
        .map((device) => device.id),
    );
    return c.json({
      ...(viewerCanAnswerOwner
        ? {
            loginAnswers: pairing.loginAnswers(),
            stationLogin:
              pairing.ownLogin() ??
              (pairing.ownLoginWanted() ? null : undefined),
          }
        : {}),
      ...(principal?.authority === 'operator-session'
        ? {
            operatorSession: {
              expiresAt: principal.operatorSession!.expiresAt,
              signInUrl: options.operatorSessions?.signInUrl,
              idleExpiresAt: principal.operatorSession!.idleExpiresAt,
            },
          }
        : {}),
      devices: devices.map((device) => ({
        ...device,
        // Who approved it, and which paired devices widened it since.
        ...deviceProvenanceView(device.id, devices),
        // #3557: what it may use now (its person's Station group cap).
        ...(device.revokedAt === null
          ? { effectiveScope: pairing.effectiveScopeOfDevice(device.id) }
          : {}),
        connectedClients: connected?.get(device.id) ?? null,
        ...(device.ownerConfirmation && device.revokedAt === null
          ? { viewerCanAnswerOwner }
          : {}),
        viewerCanRename:
          accessApproval !== null &&
          pairing.mayRenameDevice(device.id, accessApproval),
        ...(device.kind === 'delegation'
          ? {
              viewerCanRevoke: device.revokedAt === null && mayRevokeDelegation,
              ...(options.machineLoadSharing && device.revokedAt === null
                ? {
                    sharesMachineLoad: options.machineLoadSharing.isShared(
                      device.id,
                    ),
                    viewerCanShareLoad:
                      accessApproval !== null &&
                      mayShareMachineLoad(c.req.raw, accessApproval),
                  }
                : {}),
            }
          : {}),
      })),
    });
  });
  app.get('/api/client-presence/summary', (c) => {
    if (options.clientPresenceAvailable === false)
      return c.json({ error: 'unavailable' }, 404);
    const devices = pairing
      .listDevices()
      .filter((device) => device.revokedAt === null);
    const connected = options.connectedClientPresence?.snapshot(
      devices.map((device) => device.id),
    );
    const connectedClients = [...(connected?.values() ?? [])].reduce(
      (total, value) => total + value.sessionCount,
      0,
    );
    return c.json({
      connectedClients,
      connectedDevices: connected?.size ?? 0,
      observedAt: Date.now(),
    });
  });
  app.delete('/api/pairing/devices/:deviceId', async (c) => {
    try {
      const request = c.req.raw;
      const deviceId = c.req.param('deviceId');
      if (operatorSession(request))
        return deviceStepUp(c, { op: 'revoke', deviceId });
      const approval = currentDeviceAccessApproval(c, request);
      if (!approval) return c.json({ error: 'authentication_required' }, 401);
      observeOperatorCredentialUse(c, 'DELETE /api/pairing/devices/:deviceId');
      return c.json(
        await applyDeviceChange(request, { op: 'revoke', deviceId }, approval),
      );
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  /**
   * Change a paired device's access (station#3816).
   *
   * Operator or explicitly granted device administrator, like revoking, because
   * this is the same class of decision: what a device may do on this
   * Station. Until now the only available answer was "nothing", so narrowing
   * a device meant unpairing and re-pairing it, losing its identity and
   * history; and `operator-promotion`, the grant path the contracts declare
   * for `access:approve` and `consent:decide`, had no mechanism at all.
   */
  // #3557: everyone tied to a device or placed in a group, with what each
  // tied device may actually use. Operator only, like device access.
  const peopleView = (): StationPerson[] => {
    const groups = options.groups!;
    const people = new Map<string, StationPerson>();
    const personFor = (principalId: string, displayName: string) => {
      let person = people.get(principalId);
      if (!person) {
        const assigned = groups
          .assignments()
          .some((entry) => entry.principalId === principalId);
        person = {
          principalId,
          displayName,
          group: groups.groupOf(principalId),
          assigned,
          devices: [],
          tokens: pairing.listPersonalTokens(principalId),
          canHoldTokens: false,
        };
        people.set(principalId, person);
      }
      return person;
    };
    // The operator is in no group, and their devices are in the device list;
    // here they stand only for the access tokens of their own.
    const operators = (principalId: string) =>
      pairing.isOperatorOwnedPrincipalId(principalId);
    const ownTokens = pairing.listPersonalTokens(LOCAL_OPERATOR_PRINCIPAL_ID);
    if (ownTokens.length > 0)
      people.set(LOCAL_OPERATOR_PRINCIPAL_ID, {
        principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
        displayName: 'This Station’s owner',
        stationOwner: true,
        group: 'admin',
        assigned: false,
        devices: [],
        tokens: ownTokens,
        canHoldTokens: false,
      });
    for (const device of pairing.listDevices()) {
      if (
        device.revokedAt !== null ||
        !device.principalBinding ||
        device.kind === 'delegation'
      )
        continue;
      const principal = principalForDeviceBinding(device.principalBinding);
      if (operators(principal.id)) continue;
      const person = personFor(principal.id, principal.display);
      if (pairing.canHoldPersonalToken(device.principalBinding))
        person.canHoldTokens = true;
      person.devices.push({
        id: device.id,
        name: device.name,
        scope: device.scope,
        effectiveScope: pairing.effectiveScopeOfDevice(device.id) ?? '',
      });
    }
    for (const entry of groups.assignments())
      if (!operators(entry.principalId))
        personFor(entry.principalId, entry.principalId);
    // A token outlives its person's devices; its owner stays listed so the
    // operator can still see and revoke it.
    for (const token of pairing.listPersonalTokens())
      if (!operators(token.ownerPrincipalId))
        personFor(token.ownerPrincipalId, token.ownerPrincipalId);
    return [...people.values()].sort((left, right) =>
      left.displayName.localeCompare(right.displayName),
    );
  };
  // Read like the device list: the pairing family's boundary admits the
  // operator and the desktop's own local grant. Changing a group is a device
  // access change, so it needs the operator credential itself.
  app.get('/api/pairing/people', (c) => {
    if (!options.groups) return c.json({ error: 'not_found' }, 404);
    c.header('Cache-Control', 'no-store');
    return c.json({ people: peopleView() });
  });
  app.put('/api/pairing/people/:principalId/group', async (c) => {
    if (!options.groups) return c.json({ error: 'not_found' }, 404);
    const request = c.req.raw;
    if (!currentOperator(c, request) && !operatorSession(request))
      return operatorRequired(c, 'operator_credential_required');
    const body = (await request.json().catch(() => null)) as {
      group?: unknown;
    } | null;
    if (!isStationGroup(body?.group))
      return c.json({ error: 'invalid_group' }, 400);
    const principalId = c.req.param('principalId');
    if (pairing.isOperatorOwnedPrincipalId(principalId))
      return c.json({ error: 'invalid_principal' }, 400);
    // Reading the body yielded: the decision stays the operator's.
    if (!currentOperator(c, request) && !operatorSession(request))
      return operatorRequired(c, 'operator_credential_required');
    const nextGroup = body.group;
    const personDevices = () =>
      pairing
        .listDevices()
        .filter(
          (device) =>
            device.revokedAt === null &&
            device.kind !== 'delegation' &&
            device.principalBinding !== undefined &&
            principalForDeviceBinding(device.principalBinding).id ===
              principalId,
        );
    const apply = async (
      expectedGroup?: typeof nextGroup,
      assertCurrent?: () => void,
    ) => {
      const tied = personDevices();
      const heldFullAccess = new Set(
        tied
          .filter((device) =>
            pairingScopeIncludes(
              pairing.effectiveScopeOfDevice(device.id) ?? '',
              'approval:full-access',
            ),
          )
          .map((device) => device.id),
      );
      try {
        await options.groups!.assign(
          principalId,
          nextGroup,
          expectedGroup,
          assertCurrent,
        );
      } catch (error) {
        if (error instanceof ConsentCommitRefusedError) throw error;
        return error instanceof StationGroupsError
          ? c.json({ error: 'invalid_principal' }, 400)
          : c.json({ error: 'groups_unavailable' }, 503);
      }
      observeOperatorCredentialUse(
        c,
        'PUT /api/pairing/people/:principalId/group',
      );
      // As a device scope change: live terminal and voice connections
      // re-authenticate under the new cap, and a full access the group no
      // longer allows resets what it had granted.
      const revocations: Record<string, unknown> = {};
      for (const device of tied) {
        options.connectedClientPresence?.disconnectDevice(device.id);
        if (
          heldFullAccess.has(device.id) &&
          !pairingScopeIncludes(
            pairing.effectiveScopeOfDevice(device.id) ?? '',
            'approval:full-access',
          )
        )
          revocations[device.id] = await revokeFullAccess(
            request,
            device.id,
            'scope-removed',
          );
      }
      const person = peopleView().find(
        (entry) => entry.principalId === principalId,
      ) ?? {
        principalId,
        displayName: principalId,
        group: nextGroup,
        assigned: nextGroup !== 'member',
        devices: [],
        tokens: [],
        canHoldTokens: false,
      };
      return c.json({ person, revocations });
    };
    if (operatorSession(request)) {
      const groupReview = () => {
        const expectedGroup = options.groups!.groupOf(principalId);
        const fullAccessDevices = personDevices()
          .filter(
            (device) =>
              !pairingScopeIncludes(
                capScopeToGroup(device.scope, expectedGroup),
                'approval:full-access',
              ) &&
              pairingScopeIncludes(
                capScopeToGroup(device.scope, nextGroup),
                'approval:full-access',
              ),
          )
          .map(({ id, name }) => ({ id, name }))
          .sort((left, right) => left.id.localeCompare(right.id));
        const target: ConsentTargetSnapshot = {
          kind: 'person-group-change',
          subject: principalId,
          fingerprint: JSON.stringify({
            principalId,
            expectedGroup,
            nextGroup,
            fullAccessDevices,
          }),
        };
        return { expectedGroup, fullAccessDevices, target };
      };
      const reviewed = groupReview();
      return stepUp(
        c,
        reviewed.target,
        `Change Station group for ${principalId} from ${reviewed.expectedGroup} to ${nextGroup}.`,
        () => groupReview().target,
        async (_passkeyId, _sessionId, assertCurrent) => {
          const response = await apply(reviewed.expectedGroup, assertCurrent);
          if (!response.ok)
            throw new ConsentCommitRefusedError(
              'The group change was refused.',
              false,
            );
          return (await response.json()) as Record<string, unknown>;
        },
        undefined,
        [],
        reviewed.fullAccessDevices.length > 0
          ? `Full access will become effective on ${reviewed.fullAccessDevices.map(({ name }) => name).join(', ')}. Full access allows unrestricted agent execution.`
          : undefined,
      );
    }
    return apply();
  });
  // #3557: the operator makes or revokes a token for a person. The person
  // must be known by a device tied to them (their binding is the token's);
  // the token stays capped by their group, so it never exceeds their access.
  app.post('/api/pairing/people/:principalId/tokens', async (c) => {
    const request = c.req.raw;
    if (!currentOperator(c, request) && !operatorSession(request))
      return operatorRequired(c, 'operator_credential_required');
    const principalId = c.req.param('principalId');
    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      scope?: unknown;
      expiresInDays?: unknown;
    } | null;
    if (!currentOperator(c, request) && !operatorSession(request))
      return operatorRequired(c, 'operator_credential_required');
    observeOperatorCredentialUse(
      c,
      'POST /api/pairing/people/:principalId/tokens',
    );
    const expiresAt = parseTokenExpiry(body?.expiresInDays, Date.now());
    if (
      typeof body?.name !== 'string' ||
      typeof body.scope !== 'string' ||
      expiresAt === 'invalid'
    )
      return c.json({ error: 'invalid_request' }, 400);
    const binding = pairing
      .listDevices()
      .find(
        (device) =>
          device.revokedAt === null &&
          device.kind !== 'delegation' &&
          device.principalBinding !== undefined &&
          principalForDeviceBinding(device.principalBinding).id === principalId,
      )?.principalBinding;
    if (!binding) return c.json({ error: 'person_not_found' }, 404);
    if (operatorSession(request)) {
      if (
        !options.groups ||
        !isPersonalTokenScope(body.scope) ||
        !body.name.trim() ||
        body.name.trim().length > 64
      )
        return c.json({ error: 'invalid_request' }, 400);
      const name = body.name.trim(),
        scope = body.scope;
      const expectedBinding = JSON.stringify(
        binding,
        Object.keys(binding).sort(),
      );
      const expectedGroup = options.groups.groupOf(principalId);
      const target = {
        kind: 'person-token-change',
        subject: principalId,
        fingerprint: JSON.stringify({
          op: 'mint',
          principalId,
          expectedGroup,
          expectedBinding,
          name,
          scope,
          expiresAt,
        }),
      };
      return stepUp(
        c,
        target,
        `Create personal access token “${name}” for ${principalId}.`,
        () => {
          const live = pairing
            .listDevices()
            .find(
              (device) =>
                device.revokedAt === null &&
                device.principalBinding &&
                principalForDeviceBinding(device.principalBinding).id ===
                  principalId &&
                JSON.stringify(
                  device.principalBinding,
                  Object.keys(device.principalBinding).sort(),
                ) === expectedBinding,
            );
          return live
            ? {
                ...target,
                fingerprint: JSON.stringify({
                  op: 'mint',
                  principalId,
                  expectedGroup: options.groups!.groupOf(principalId),
                  expectedBinding,
                  name,
                  scope,
                  expiresAt,
                }),
              }
            : null;
        },
        async (_passkeyId, _sessionId, assertCurrent) => {
          const minted = await pairing.mintPersonalToken(
            { name, scope, binding, ownerPrincipalId: principalId, expiresAt },
            assertCurrent,
          );
          return new ConsentSecretEffect(
            { token: minted.token },
            minted.secret,
          );
        },
        undefined,
        [
          {
            label: 'Access',
            detail: scope
              .split(' ')
              .map(
                (token) =>
                  PAIRING_SCOPE_DESCRIPTIONS[token as PairingScope]?.label ??
                  token,
              )
              .join(', '),
          },
          {
            label: 'Expires',
            detail:
              expiresAt === null
                ? 'No expiry'
                : new Date(expiresAt).toISOString(),
          },
        ],
      );
    }

    try {
      return c.json(
        await pairing.mintPersonalToken({
          name: body.name,
          binding,
          ownerPrincipalId: principalId,
          scope: body.scope,
          expiresAt,
        }),
        201,
      );
    } catch (error) {
      if (
        error instanceof DevicePairingError &&
        error.code === 'identity_credential_quota_reached'
      )
        return c.json({ error: 'token_limit_reached' }, 409);
      if (
        error instanceof DevicePairingError &&
        error.code === 'account_bound_person'
      )
        return c.json({ error: 'account_bound_person' }, 400);
      if (error instanceof PersonalTokenUnavailableError)
        return c.json({ error: 'tokens_unavailable' }, 503);
      if (error instanceof DevicePairingError)
        return c.json({ error: 'invalid_request' }, 400);
      throw error;
    }
  });
  // Whose a waiting token is, the operator answers: with the operator credential
  // or, as for "This is my device", in the Station app on this computer. Never
  // an agent, whatever credential it holds, nor a person's device, nor an app
  // whose own access was reduced.
  const mayAnswerForTokens = (c: Context): boolean => {
    if (requestMayBeAnAgent(c.req.raw)) return false;
    if (currentOperator(c, c.req.raw)) return true;
    if (!stationAppLocalGrant(c.req.raw)) return false;
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    const scope = principal
      ? pairing.identifyDevice(principal.credential)?.scope
      : undefined;
    return (
      scope !== undefined &&
      DEFAULT_GRANT_PAIRING_SCOPE.split(' ').every((token) =>
        pairingScopeIncludes(scope, token as PairingScope),
      ) &&
      !personApproverPrincipal(pairing, principal)
    );
  };
  // The operator answers for a token Station can't tell the maker of.
  app.post(
    '/api/pairing/people/:principalId/tokens/:tokenId/keep',
    async (c) => {
      // Not even a review for the owner's passkey starts from an agent's call.
      if (requestMayBeAnAgent(c.req.raw))
        return operatorRequired(c, 'operator_credential_required');
      const principalId = c.req.param('principalId');
      const tokenId = c.req.param('tokenId');
      const waiting = () =>
        pairing
          .listPersonalTokens(principalId)
          .find((entry) => entry.id === tokenId && entry.waiting !== undefined);
      if (operatorSession(c.req.raw)) {
        const token = waiting();
        if (!token) return c.json({ error: 'not_found' }, 404);
        const target = {
          kind: 'person-token-change',
          subject: principalId,
          fingerprint: JSON.stringify({
            op: 'keep',
            principalId,
            tokenId,
            waiting: token.waiting,
          }),
        };
        return stepUp(
          c,
          target,
          `Keep personal access token “${token.name}” for ${principalId}.`,
          () => (waiting()?.waiting === token.waiting ? { ...target } : null),
          async (_passkeyId, _sessionId, assertCurrent) => {
            if (
              !(await pairing.keepPersonalToken(
                tokenId,
                principalId,
                assertCurrent,
              ))
            )
              throw new ConsentCommitRefusedError('The token changed.', false);
            return { kept: true };
          },
        );
      }
      if (!mayAnswerForTokens(c))
        return operatorRequired(c, 'operator_credential_required');
      observeOperatorCredentialUse(
        c,
        'POST /api/pairing/people/:principalId/tokens/:tokenId/keep',
      );
      try {
        return (await pairing.keepPersonalToken(tokenId, principalId))
          ? c.json({ kept: true })
          : c.json({ error: 'not_found' }, 404);
      } catch (error) {
        if (error instanceof PersonalTokenUnavailableError)
          return c.json({ error: 'tokens_unavailable' }, 503);
        throw error;
      }
    },
  );
  // The same answer for several at once: exactly the tokens the owner was shown,
  // so one that started waiting since is not kept with them.
  app.post('/api/pairing/waiting-tokens/keep', async (c) => {
    if (requestMayBeAnAgent(c.req.raw))
      return operatorRequired(c, 'operator_credential_required');
    const operator = operatorSession(c.req.raw);
    if (!operator && !mayAnswerForTokens(c))
      return operatorRequired(c, 'operator_credential_required');
    const body = await c.req.json().catch(() => null);
    const tokenIds = (body as { tokenIds?: unknown } | null)?.tokenIds;
    if (
      !Array.isArray(tokenIds) ||
      tokenIds.length === 0 ||
      tokenIds.length > 10 * MAX_PERSONAL_TOKENS_PER_PERSON ||
      !tokenIds.every((id): id is string => typeof id === 'string') ||
      new Set(tokenIds).size !== tokenIds.length
    )
      return c.json({ error: 'invalid_request' }, 400);
    const waiting = () =>
      pairing
        .tokensWaitingForOwner()
        .filter((token) => tokenIds.includes(token.id));
    if (operatorSession(c.req.raw)) {
      const tokens = waiting();
      if (tokens.length !== tokenIds.length)
        return c.json({ error: 'not_found' }, 404);
      const target = {
        kind: 'person-token-change',
        subject: 'waiting-tokens',
        fingerprint: JSON.stringify({ op: 'keep-all', tokenIds }),
      };
      return stepUp(
        c,
        target,
        `Keep ${tokens.length} personal access tokens.`,
        () => (waiting().length === tokenIds.length ? { ...target } : null),
        async (_passkeyId, _sessionId, assertCurrent) => {
          const kept = await pairing.keepPersonalTokens(
            tokenIds,
            assertCurrent,
          );
          if (kept.length === 0)
            throw new ConsentCommitRefusedError('The tokens changed.', false);
          return { kept };
        },
        undefined,
        tokens.map((token) => ({
          label: token.name,
          detail: token.ownerPrincipalId,
        })),
      );
    }
    // Reading the body yielded: the decision stays the operator's.
    if (!mayAnswerForTokens(c))
      return operatorRequired(c, 'operator_credential_required');
    observeOperatorCredentialUse(c, 'POST /api/pairing/waiting-tokens/keep');
    try {
      return c.json({ kept: await pairing.keepPersonalTokens(tokenIds) });
    } catch (error) {
      if (error instanceof PersonalTokenUnavailableError)
        return c.json({ error: 'tokens_unavailable' }, 503);
      throw error;
    }
  });
  app.delete('/api/pairing/people/:principalId/tokens/:tokenId', async (c) => {
    const waits = pairing
      .tokensWaitingForOwner()
      .some((token) => token.id === c.req.param('tokenId'));
    if (waits && requestMayBeAnAgent(c.req.raw))
      return operatorRequired(c, 'operator_credential_required');
    if (operatorSession(c.req.raw)) {
      const principalId = c.req.param('principalId'),
        tokenId = c.req.param('tokenId');
      const token = pairing
        .listPersonalTokens(principalId)
        .find((entry) => entry.id === tokenId);
      if (!token) return c.json({ error: 'not_found' }, 404);
      const target = {
        kind: 'person-token-change',
        subject: principalId,
        fingerprint: JSON.stringify({
          op: 'revoke',
          principalId,
          tokenId,
          expectedRevokedAt: null,
        }),
      };
      return stepUp(
        c,
        target,
        `Revoke personal access token “${token.name}” for ${principalId}.`,
        () => {
          const live = pairing
            .listPersonalTokens(principalId)
            .find((entry) => entry.id === tokenId);
          return live
            ? {
                ...target,
                fingerprint: JSON.stringify({
                  op: 'revoke',
                  principalId,
                  tokenId,
                  expectedRevokedAt: null,
                }),
              }
            : null;
        },
        async (_passkeyId, _sessionId, assertCurrent) => {
          if (
            !(await pairing.revokePersonalToken(
              tokenId,
              principalId,
              assertCurrent,
            ))
          )
            throw new ConsentCommitRefusedError('The token changed.', false);
          return { revoked: true };
        },
      );
    }
    // Whoever may keep a waiting token may turn it away, and nobody else; the
    // Station app revokes no other one.
    if (waits ? !mayAnswerForTokens(c) : !currentOperator(c, c.req.raw))
      return operatorRequired(c, 'operator_credential_required');
    observeOperatorCredentialUse(
      c,
      'DELETE /api/pairing/people/:principalId/tokens/:tokenId',
    );
    try {
      return (await pairing.revokePersonalToken(
        c.req.param('tokenId'),
        c.req.param('principalId'),
      ))
        ? c.json({ revoked: true })
        : c.json({ error: 'not_found' }, 404);
    } catch (error) {
      if (error instanceof PersonalTokenUnavailableError)
        return c.json({ error: 'tokens_unavailable' }, 503);
      throw error;
    }
  });
  app.post('/api/pairing/devices/:deviceId/scope', async (c) => {
    try {
      const request = c.req.raw;
      if (
        !currentDeviceAccessApproval(c, request) &&
        !operatorSession(request)
      ) {
        return c.json({ error: 'authentication_required' }, 401);
      }
      observeOperatorCredentialUse(
        c,
        'POST /api/pairing/devices/:deviceId/scope',
      );
      const body = (await request.json().catch(() => null)) as {
        scope?: unknown;
        expectedScope?: unknown;
        resetFullAccess?: unknown;
      } | null;
      const scope = Array.isArray(body?.scope) ? body.scope : null;
      if (scope === null || scope.some((token) => typeof token !== 'string')) {
        return c.json({ error: 'invalid_scope' }, 400);
      }
      // Optional: when the client sends what it believed the scope was, the
      // write becomes conditional and a racing operator's change is not
      // silently reverted.
      const expectedScope =
        typeof body?.expectedScope === 'string'
          ? body.expectedScope
          : undefined;
      const deviceId = c.req.param('deviceId');
      if (operatorSession(request)) {
        const session = operatorSession(request)!;
        pairing.validateDeviceScope(
          deviceId,
          scope as PairingScope[],
          {
            kind: 'operator-passkey',
            passkeyId: session.passkeyId,
            sessionId: session.sessionId,
          },
          expectedScope,
        );
        return deviceStepUp(c, {
          op: 'scope',
          deviceId,
          expectedScope,
          nextScope: scope as PairingScope[],
          resetFullAccess: body?.resetFullAccess === true,
        });
      }
      if (ownerLoginUnconfirmed(request, pairing)) return unconfirmedLogin(c);
      const approval = currentDeviceAccessApproval(c, request);
      if (!approval) return c.json({ error: 'authentication_required' }, 401);
      return c.json(
        await applyDeviceChange(
          request,
          {
            op: 'scope',
            deviceId,
            expectedScope,
            nextScope: scope as PairingScope[],
            resetFullAccess: body?.resetFullAccess === true,
          },
          approval,
        ),
      );
    } catch (error) {
      const code = pairingErrorCode(error);
      return c.json(
        {
          error: code,
          // #831 (resolved as operator-channel-only): the refusal is
          // deliberate, so say what the caller should do instead of leaving a
          // bare code. `access:manage` — the tier that decides pairing
          // requests and provisions outbound peer credentials — is never
          // grantable through this route; those decisions stay on the
          // operator channel (the host CLI, or a session already holding the
          // operator credential).
          ...(code === 'scope_not_grantable'
            ? {
                detail:
                  'This access tier cannot be granted here. Pairing decisions and peer-credential provisioning are operator-channel-only: use the host CLI or a session holding the operator credential.',
              }
            : {}),
        },
        pairingErrorStatus(error),
      );
    }
  });
  /**
   * Rename a paired device (#5774). The same callers that may change its
   * access may name it: the operator credential, a current device explicitly
   * granted `access:devices` (an ordinary device only), or an operator
   * session, which confirms with a passkey like every other change here. It
   * is a label: access and connections are untouched, so a name never
   * widens what a device may do.
   */
  app.post('/api/pairing/devices/:deviceId/name', async (c) => {
    try {
      const request = c.req.raw;
      if (
        !currentDeviceAccessApproval(c, request) &&
        !operatorSession(request)
      ) {
        return c.json({ error: 'authentication_required' }, 401);
      }
      observeOperatorCredentialUse(
        c,
        'POST /api/pairing/devices/:deviceId/name',
      );
      const body = (await request.json().catch(() => null)) as {
        name?: unknown;
      } | null;
      if (typeof body?.name !== 'string')
        return c.json({ error: 'invalid_request' }, 400);
      const name = body.name.trim();
      const deviceId = c.req.param('deviceId');
      const session = operatorSession(request);
      if (session)
        return deviceStepUp(c, {
          op: 'rename',
          deviceId,
          name: pairing.validateDeviceRename(deviceId, name, {
            kind: 'operator-passkey',
            passkeyId: session.passkeyId,
            sessionId: session.sessionId,
          }),
        });
      const approval = currentDeviceAccessApproval(c, request);
      if (!approval) return c.json({ error: 'authentication_required' }, 401);
      return c.json(
        await applyDeviceChange(
          request,
          { op: 'rename', deviceId, name },
          approval,
        ),
      );
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  /**
   * RD-2 migration: the operator's answer for a device paired before every
   * device had a principal. `mine` confirms an unconfirmed device is the
   * operator's, or turns a self-bound device (bound to the operator's own
   * login) into the operator's; `keep` keeps a self-bound device as that
   * person. Only the operator answers: an approver acting for a person, or
   * an unconfirmed device, is refused. Each answer is audited.
   */
  app.post('/api/pairing/devices/:deviceId/owner', async (c) => {
    try {
      const request = c.req.raw;
      const approval = ownerAnswerApproval(c);
      if (approval instanceof Response) return approval;
      observeOperatorCredentialUse(
        c,
        'POST /api/pairing/devices/:deviceId/owner',
      );
      const body = (await request.json().catch(() => null)) as {
        decision?: unknown;
      } | null;
      if (body?.decision !== 'mine' && body?.decision !== 'keep')
        return c.json({ error: 'invalid_request' }, 400);
      const deviceId = c.req.param('deviceId');
      if (!pairing.listDevices().some((device) => device.id === deviceId))
        return c.json({ error: 'device_not_found' }, 404);
      // An operator passkey session confirms the answer with a passkey, as it
      // does an access change (a 202 `step_up_required`).
      if (approval === 'session')
        return deviceStepUp(c, {
          op: 'owner',
          deviceId,
          decision: body.decision,
        });
      const still = ownerAnswerApproval(c);
      if (still instanceof Response) return still;
      return c.json(
        await applyDeviceChange(
          request,
          { op: 'owner', deviceId, decision: body.decision },
          approval,
        ),
      );
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  // "Is <login> you?": the owner's answer for everything under one login.
  app.post('/api/pairing/logins/owner', async (c) => {
    try {
      const request = c.req.raw;
      const approval = ownerAnswerApproval(c);
      if (approval instanceof Response) return approval;
      observeOperatorCredentialUse(c, 'POST /api/pairing/logins/owner');
      const body = (await request.json().catch(() => null)) as {
        login?: unknown;
        decision?: unknown;
      } | null;
      const login = body?.login;
      const decision = body?.decision;
      if (
        typeof login !== 'string' ||
        (decision !== 'mine' && decision !== 'keep')
      )
        return c.json({ error: 'invalid_request' }, 400);
      if (!pairing.loginsHere().includes(login.toLowerCase()))
        return c.json({ error: 'login_not_found' }, 404);
      const answer = () =>
        pairing.answerLogin(login, decision === 'keep' ? 'anothers' : 'owners');
      if (approval === 'session') {
        const target = {
          kind: 'device-access-change',
          subject: login,
          fingerprint: JSON.stringify({ op: 'login', login, decision }),
        };
        return stepUp(
          c,
          target,
          decision === 'mine'
            ? `Make everything under “${login}” yours.`
            : `Say that “${login}” is somebody else. Chats under this sign-in leave your list.`,
          () =>
            pairing.loginsHere().includes(login.toLowerCase()) ? target : null,
          async () => {
            answer();
            return { login, decision };
          },
        );
      }
      // Reading the body yielded: the answer stays the owner's.
      const still = ownerAnswerApproval(c);
      if (still instanceof Response) return still;
      answer();
      return c.json({ login, decision });
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  // Whether one connected Station may see how busy this machine is (#6919).
  app.post('/api/pairing/devices/:deviceId/machine-load', async (c) => {
    try {
      const request = c.req.raw;
      if (!currentDeviceAccessApproval(c, request) && !operatorSession(request))
        return c.json({ error: 'authentication_required' }, 401);
      observeOperatorCredentialUse(
        c,
        'POST /api/pairing/devices/:deviceId/machine-load',
      );
      const body = (await request.json().catch(() => null)) as {
        shared?: unknown;
      } | null;
      if (typeof body?.shared !== 'boolean')
        return c.json({ error: 'invalid_request' }, 400);
      const change = {
        op: 'share-load' as const,
        deviceId: c.req.param('deviceId'),
        shared: body.shared,
      };
      if (operatorSession(request)) return deviceStepUp(c, change);
      // Reading the body yielded, so the sign-in is checked again.
      const approval = currentDeviceAccessApproval(c, request);
      if (!approval) return c.json({ error: 'authentication_required' }, 401);
      return c.json(await applyDeviceChange(request, change, approval));
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });
  app.delete('/api/pairing/devices/:deviceId/record', async (c) => {
    try {
      const request = c.req.raw;
      const deviceId = c.req.param('deviceId');
      if (operatorSession(request))
        return deviceStepUp(c, { op: 'remove-record', deviceId });
      const approval = currentDeviceAccessApproval(c, request);
      if (!approval) return c.json({ error: 'authentication_required' }, 401);
      observeOperatorCredentialUse(
        c,
        'DELETE /api/pairing/devices/:deviceId/record',
      );
      return c.json(
        await applyDeviceChange(
          request,
          { op: 'remove-record', deviceId },
          approval,
        ),
      );
    } catch (error) {
      return c.json(
        { error: pairingErrorCode(error) },
        pairingErrorStatus(error),
      );
    }
  });

  // Allowed addresses: the web addresses whose pages may pair a device with
  // this Station using a code. The list widens who may ask to pair (never who
  // may call the API), so only the operator may change it: the host's operator credential, or an operator
  // passkey session, which confirms an addition with the passkey. A device
  // with device administration may read the list but never change it.
  const allowedAddresses = options.allowedAddresses;
  const auditAllowedAddress = (
    action: AllowedAddressAuditRecord['action'],
    actor: AllowedAddressAuditRecord['actor'],
  ): void => {
    try {
      options.auditAllowedAddress?.({
        event: 'station.allowed_address.changed',
        action,
        actor,
        timestamp: Date.now(),
      });
    } catch {
      // A dropped observation cannot undo a committed change.
    }
  };
  const allowedAddressBody = async (request: Request) => {
    const body = await readPairingOfferJson(request, new Set(['origin']));
    return body ? parseAllowedAddress(body.origin) : null;
  };
  // The operator's session cookie rides on every request a browser sends, so a
  // change made with it must name one of Station's own pages as its Origin: a
  // page on any other address cannot add or remove, whatever else admits it.
  const fromStationPage = async (request: Request): Promise<boolean> => {
    const origin = request.headers.get('origin');
    return (
      origin !== null &&
      (await allowedAddresses!.isStationPage(origin).catch(() => false))
    );
  };
  const fixedAllowedAddresses = async () => {
    const fixed = allowedAddresses!.fixed();
    const served = await options.resolveOwnedIngressOrigins?.().catch(() => []);
    return {
      own: [...new Set([...fixed.own, ...(served ?? [])])],
      startup: fixed.startup,
    };
  };
  // What adding and removing share before they differ: who is asking, that a
  // session's request comes from one of Station's own pages, the address named
  // and the addresses Station keeps fixed. A refusal is returned as the answer.
  const allowedAddressChange = async (c: Context) => {
    const request = c.req.raw;
    const session = operatorSession(request);
    const operator = currentOperator(c, request);
    if (!operator && !session)
      return { refusal: operatorRequired(c, 'operator_session_required') };
    if (session && !(await fromStationPage(request)))
      return { refusal: c.json({ error: 'origin_forbidden' }, 403) };
    const origin = await allowedAddressBody(request);
    if (!origin) return { refusal: c.json({ error: 'invalid_address' }, 400) };
    return {
      origin,
      operator,
      session,
      fixed: await fixedAllowedAddresses(),
    };
  };
  app.get('/api/pairing/allowed-addresses', async (c) => {
    if (!allowedAddresses) return c.json({ error: 'not_found' }, 404);
    const request = c.req.raw;
    if (
      !currentOperator(c, request) &&
      !currentDeviceAccessApproval(c, request) &&
      !operatorSession(request)
    )
      return operatorRequired(c, 'operator_session_required');
    const fixed = await fixedAllowedAddresses();
    c.header('Cache-Control', 'no-store');
    return c.json({
      addresses: [
        ...fixed.own.map((origin) => ({ origin, kind: 'own' as const })),
        ...fixed.startup.map((origin) => ({
          origin,
          kind: 'startup' as const,
        })),
        // An added address that is also one of Station's own is listed once,
        // under the more specific label.
        ...allowedAddresses.store
          .list()
          .filter(
            (entry) => ![...fixed.own, ...fixed.startup].includes(entry.origin),
          )
          .map((entry) => ({
            origin: entry.origin,
            kind: 'added' as const,
            addedAt: entry.addedAt,
          })),
      ],
      limit: ALLOWED_ADDRESS_LIMIT,
      // Whether this caller may add or remove, so the page offers only what
      // would go through.
      viewerCanChange:
        currentOperator(c, request) || !!operatorSession(request),
    });
  });
  app.post('/api/pairing/allowed-addresses', async (c) => {
    if (!allowedAddresses) return c.json({ error: 'not_found' }, 404);
    const change = await allowedAddressChange(c);
    if ('refusal' in change) return change.refusal;
    const { origin, session, fixed } = change;
    if (
      [...fixed.own, ...fixed.startup].includes(origin) ||
      allowedAddresses.store.origins().includes(origin)
    )
      return c.json({ error: 'address_exists' }, 409);
    if (allowedAddresses.store.list().length >= ALLOWED_ADDRESS_LIMIT)
      return c.json({ error: 'address_limit_reached' }, 409);
    const apply = (actor: AllowedAddressAuditRecord['actor']) => {
      const result = allowedAddresses.store.add(origin, Date.now());
      if (result.status !== 'added')
        throw new ConsentCommitRefusedError(
          result.status === 'exists'
            ? 'That address is already allowed.'
            : 'This Station already keeps as many allowed addresses as it allows.',
          false,
          'target_changed',
        );
      auditAllowedAddress('add', actor);
      return {
        status: 'added',
        origin: result.address.origin,
        addedAt: result.address.addedAt,
      };
    };
    if (session) {
      const targetFor = (): ConsentTargetSnapshot => ({
        kind: 'allowed-address-change',
        subject: origin,
        fingerprint: JSON.stringify({ op: 'add', origin }),
      });
      return stepUp(
        c,
        targetFor(),
        `Allow pages on ${origin} to connect with a code.`,
        () =>
          allowedAddresses.store.origins().includes(origin) ||
          allowedAddresses.store.list().length >= ALLOWED_ADDRESS_LIMIT
            ? null
            : targetFor(),
        (_passkeyId, _sessionId, assertCurrent) => {
          assertCurrent();
          return Promise.resolve(apply('operator-passkey'));
        },
        undefined,
        [{ label: 'Address', detail: origin }],
        "Pages on this address can connect a device to this Station with a code from this Station. That device can then use this Station from there, with the access it was given. Voice isn't available there.",
      );
    }
    try {
      return c.json(apply('operator-credential'), 201);
    } catch {
      return c.json({ error: 'address_exists' }, 409);
    }
  });
  // A POST, not a DELETE with a body: a body on DELETE does not survive every
  // proxy a Station sits behind.
  app.post('/api/pairing/allowed-addresses/remove', async (c) => {
    if (!allowedAddresses) return c.json({ error: 'not_found' }, 404);
    const change = await allowedAddressChange(c);
    if ('refusal' in change) return change.refusal;
    const { origin, operator, fixed } = change;
    if ([...fixed.own, ...fixed.startup].includes(origin))
      return c.json({ error: 'address_fixed' }, 409);
    if (!allowedAddresses.store.remove(origin))
      return c.json({ error: 'address_not_found' }, 404);
    auditAllowedAddress(
      'remove',
      operator ? 'operator-credential' : 'operator-passkey',
    );
    return c.json({ status: 'removed', origin });
  });
}

/** Exact hosted-ingress exception for the bearer-stage-grant-only upload leaf. */
export function isAttachmentStageGrantUploadRequest(request: Request): boolean {
  const { pathname } = new URL(request.url);
  return (
    request.method === 'PUT' &&
    /^\/api\/orchestration\/attachment-staging\/stage_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(
      pathname,
    )
  );
}
