/**
 * `@kontourai/station-sdk/client` — a React-free entry point (#167).
 *
 * HTTP operations under this barrel are pure `fetch()`-based and take
 * `apiBase` as an explicit plain-string
 * parameter (never the module-level `_apiBase`/`_setApiBase` singleton used
 * by the SDK's hook surface). Pure header utilities also receive their
 * attribution explicitly. This graph never imports `react`, `react-dom`,
 * `@tanstack/react-query`, a `.tsx` file, or a `.css` file, nor reaches back
 * into `../hooks*`, `../providers`, `../components/*`, or `../layout/*`.
 * This is what lets `packages/cli` (a `tsx`-run Node process) and
 * `src-server/tools/station-control-*.ts` (esbuild-bundled into
 * `dist-server/command-station.js`, where `@kontourai/station-sdk` is not in
 * `esbuild.config.mjs`'s `external` list) import this subgraph safely,
 * while the SDK's root `.` export keeps its full hook/provider/component
 * surface unchanged for `src-ui` and plugin consumers.
 *
 * Enforced by `packages/sdk/src/__tests__/client-entry-portability.test.ts`.
 *
 * Scope: one canonical fetcher per operation named in the #167 plan /
 * `.kontourai/flow-agents/cli-harness/cli-coverage-audit.md`'s §3
 * triplication inventory (excluding app config, `#175`, and plugin
 * install/update/remove — genuinely different mechanisms, tracked
 * separately). The credential-aware `getJson` primitive is also available
 * here so optional browser features can read catalogs without importing the
 * SDK's React entry.
 */

export * from './account-preferences';
export * from './agents';
export * from './analytics';
export * from './answer-basis';
export * from './answer-support';
export {
  envelopeDetailsMessage,
  envelopeReasons,
  isAccountRefusal,
} from './api-error-message';
export * from './attachment-staging';
export * from './automations';
export * from './board';
export { StationResponseTooLargeError } from './bounded-response.js';
export { ChatHttpError } from './chatHttpError';
export * from './cli-session-groups';
export { setClientOriginResolver } from './client-origin.js';
export * from './cloud-move';
export { createConnectedAppResource } from './connected-app-resource';
export { resolveChatOpen } from './conversation-open';
export * from './conversationStationHandoff';
export * from './conversations';
export * from './custom-appearance';
export * from './custom-appearance-library';
export * from './custom-appearance-mutations';
export * from './delegations';
export * from './execution';
export * from './fleet-routing';
export * from './followUpAttachments';
export type {
  ApiRequestScope,
  AuthenticatedFetchInit,
  ClientAuthenticatedRequestInit,
  ClientCredential,
  ClientCredentialResolver,
  ClientRawEgressChannel,
  ClientRawEgressPolicy,
  ClientRawEgressPolicyResolver,
  ClientRequestOptions,
  FetchSseConnection,
  FetchSseMessage,
  FetchSseOptions,
} from './http';
export {
  assertClientRawEgressAllowed,
  authenticatedFetch,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  fetchSSE,
  getClientRawEgressPolicy,
  getClientRequestTimeout,
  getJson,
  isApiRequestScope,
  mutateBinary,
  notifyCredentialChanged,
  StationCredentialConflictError,
  StationHttpError,
  StationRawEgressUnavailableError,
  StationReadOnlyError,
  StationRequestAuthorityError,
  StationRequestTimeoutError,
  setClientCredentialResolver,
  setClientRawEgressPolicyResolver,
  setClientRequestTimeout,
} from './http';
export * from './integrations';
export * from './knowledge';
export * from './learning-source';
export type {
  LocalTranscriptionResult,
  LocalTranscriptSegment,
  MediaToolComponent,
  MediaToolDownload,
  MediaToolsStatus,
} from './media-tools';
export {
  downloadMediaTools,
  getMediaToolsStatus,
  transcribeAudio,
} from './media-tools';
export * from './milestone-feed';
export * from './orchestration';
export * from './peer-enrollments';
export * from './personal-boards';
export {
  createPersonalLayout,
  getPersonalLayout,
  listPersonalLayouts,
} from './personal-layouts';
export { getPluginHeaders } from './plugin-headers';
export {
  createPluginTelemetry,
  mountPluginTelemetryPane,
} from './plugin-telemetry';
export * from './plugins';
export * from './project-library';
export * from './project-memory';
export * from './project-task-rooms';
export * from './project-work-facts';
export * from './projects';
export * from './relay-enrollment';
export * from './request-inspection';
export * from './reviews';
export * from './runs';
export * from './runtime-event-content';
export * from './scheduler';
export * from './send-execution-message';
export { sentTurnKey } from './sent-turn-key';
export * from './session-engine-mode';
export * from './session-outputs';
export * from './session-reads';
export * from './skill-experiences';
export * from './skills';
export {
  getSseRelease,
  type SseRelease,
  StationStreamReleasedError,
  setSseRelease,
  subscribeSseRelease,
} from './sse-release';
export * from './task-basis';
export * from './task-outputs';
export {
  acceptSharedAnswer,
  fetchPendingSharedTaskRoomRequests,
  fetchSharedAnswerDecisions,
  fetchSharedTaskRoomCapabilities,
  fetchSharedTaskRoomRequests,
  fetchSharedTaskRoomResult,
  fetchSharedTaskRoomResults,
  fetchTaskRoomAgentRequests,
  type PendingSharedTaskRoomRequest,
  type SharedTaskRoomResultSummary,
  type SharedWorkRequestOptions,
  submitSharedTaskRoomAgentRequest,
  submitTaskRoomAgentRequest,
  TaskRoomWorkNotSentError,
  TaskRoomWorkProtocolError,
  taskRoomModelOptionsDigest,
  withdrawPendingSharedTaskRoomRequest,
  withdrawSharedTaskRoomRequest,
} from './task-room-work';
export * from './task-tool-results';
export * from './task-user-input-references';
export * from './terminal-output-session';
export * from './terminal-runs';
export * from './terminal-session-store';
export * from './troubleshoot';
export * from './unified-search';
export * from './usage-export';
export * from './walkthroughs';
export * from './work-claims';
export * from './workspace-file-preview';
export {
  executeWorkspacePaneHostAction,
  getWorkspacePaneHostActions,
  prepareWorkspacePaneHostAction,
} from './workspace-pane-host-actions';
