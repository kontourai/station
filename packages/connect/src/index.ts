// Core (framework-agnostic)

export {
  createDirectHttpAccessMethod,
  createHostTunnelAccessMethod,
} from './core/accessMethods';

export type {
  ConnectionHealthCheckResult,
  ConnectionHealthCoordinatorOptions,
  ConnectionHealthFailureEvidence,
  ConnectionHealthSnapshot,
  ConnectionRouteResult,
} from './core/ConnectionHealthCoordinator';
export { ConnectionHealthCoordinator } from './core/ConnectionHealthCoordinator';
export { ConnectionStore } from './core/ConnectionStore';
export type {
  ConnectionAttemptResult,
  ConnectionSupervisorOptions,
  ConnectionSupervisorSignal,
  ConnectionSupervisorSnapshot,
  ConnectionSupervisorState,
  ConnectionSupervisorTelemetryEvent,
  FailureClassification,
  SyncStatus,
} from './core/ConnectionSupervisor';
export { ConnectionSupervisor } from './core/ConnectionSupervisor';
export { hasCameraApi } from './core/cameraSupport';
export type {
  ConnectionCandidateDiscoveryResult,
  ConnectionCandidateProviderResult,
  ConnectionCandidateProviderStatus,
} from './core/connectionCandidates';
export {
  ConnectionCandidateProviderError,
  connectionCandidateProviderCount,
  connectionCandidateProviderRevision,
  countAvailableConnectionCandidateProviders,
  discoverConnectionCandidates,
  registerConnectionCandidateProvider,
  subscribeConnectionCandidateProviders,
} from './core/connectionCandidates';
export {
  classifyConnectionFailure,
  classifyHttpFailureResponse,
  classifyNativeTransportRefusal,
  connectionFailureNeedsDecision,
  isNativeTransportSaturation,
} from './core/connectionFailureClassification';
export type { ConnectionIndicatorState } from './core/connectionIndicator';
export {
  connectionIndicatorActionLabel,
  connectionIndicatorLabel,
  connectionIndicatorState,
} from './core/connectionIndicator';
export type { ConnectionRouteKind } from './core/connectionRoutes';
export {
  CONNECTION_ROUTE_LABELS,
  connectionAcceptsRoutes,
  connectionRouteKind,
  connectionRouteRemovable,
} from './core/connectionRoutes';
export {
  briefDeviceAccess,
  DEVICE_ACCESS_LEVELS,
  describeConnectedAccess,
  describeDevicePowers,
  describeRequestedPowers,
} from './core/deviceAccessLevels';
export {
  describeDeviceAccountBinding,
  describeDeviceActivity,
  describeDeviceScope,
} from './core/deviceActivity';
export type {
  NativePairingExchangeTransport,
  PendingPairingApproval,
  PendingPairingExchange,
} from './core/devicePairing';
export {
  accessRequestNeedsOwnAddress,
  clearPendingExchange,
  decodeDevicePairingPayload,
  encodeCompactPairingPayload,
  encodeDevicePairingPayload,
  exchangeDevicePairing,
  isTransportFailure,
  knownOperatorCli,
  loadPendingExchange,
  observePendingPairingApproval,
  PENDING_EXCHANGE_CHANGE_EVENT,
  requestCurrentStationAccess,
  requestDevicePairing,
  retirePendingExchangeAfterReview,
  savePendingExchange,
  setNativePairingExchangeTransport,
} from './core/devicePairing';
export type {
  EndpointCompatibility,
  EndpointCompatibilityContext,
} from './core/environmentProfiles';
export {
  classifyEndpoint,
  connectionFailureCopy,
  createAccessEndpoint,
  endpointId,
  inferEndpointKind,
  rankCompatibleEndpoints,
} from './core/environmentProfiles';
export { HEALTH_PROBE_TIMEOUT_MS } from './core/healthProbe';
export {
  httpDevelopmentOrigin,
  isCleartextNonLoopback,
  normalizeHostInput,
} from './core/hostInput';
export type {
  AttemptLocalSelfProvisionDeps,
  LocalSelfProvisionAttempt,
} from './core/localSelfProvision';
export {
  attemptLocalSelfProvision,
  attemptLocalSelfProvisionOnce,
  attemptLocalSelfProvisionOnceWithOutcome,
  attemptLocalSelfProvisionWithOutcome,
  retryLocalSelfProvisionAfterRejection,
} from './core/localSelfProvision';
export type {
  PairingCodeReading,
  PairingDeepLinkChannel,
  PairingDeepLinkParseResult,
} from './core/pairingDeepLink';
export {
  encodePairingDeepLink,
  PAIRING_DEEP_LINK_VERSION,
  PAIRING_LINK_REMEDY,
  pairingDeepLinkScheme,
  parsePairingDeepLink,
  readPairingCode,
} from './core/pairingDeepLink';
export { checkPairingEndpoint } from './core/pairingEndpointCheck';
export {
  describeAccessRequestFailure,
  stationAddressForDisplay,
} from './core/pairingFailureCopy';
export type {
  CompletePaired,
  CompletePendingPairingOptions,
  PendingPairingCompletion,
  PendingPairingExchangeResult,
  PendingPairingProgress,
} from './core/pendingPairingCompletion';
export type { CompletePendingPairing } from './core/pendingPairingCompletionLoader';
export { completePendingPairing } from './core/pendingPairingCompletionLoader';
export { restoreHeldPairingExchanges } from './core/pendingPairingExchangeJournal';
// KnownEnvironmentRegistry (station#1096 R2) is intentionally NOT re-exported
// from this bare entry point — only from the dedicated
// `@kontourai/station-connect/known-environment` subpath. This entry is
// reachable from the app's eager root bundle (`ApiBaseContext` →
// `ConnectionsProvider`/`useConnections`); the registry is only used from
// the Connections hub's lazily-loaded route chunk, and re-exporting it here
// too pulled its code into the eager bundle and broke the UI bundle budget
// (`npm run ui-bundle:budget`) even though nothing in the eager path ever
// referenced it. See `./core/knownEnvironmentRegistry.ts` for the module.
export {
  defaultCredentialStorage,
  defaultStorage,
  LocalStorageAdapter,
  RejectingCredentialStorage,
  SessionStorageAdapter,
} from './core/storage';
export type {
  AccessEndpoint,
  AccessEndpointKind,
  ConnectionCandidate,
  ConnectionCandidateProvider,
  ConnectionCandidateProviderContext,
  ConnectionCandidateSource,
  ConnectionCredentialProvider,
  ConnectionFailure,
  ConnectionFailureReason,
  ConnectionStatus,
  CredentialRef,
  DirectHttpAccessMethod,
  DiscoveredServer,
  EnvironmentAccessMethod,
  EnvironmentCapabilities,
  EnvironmentConnectionState,
  HostTunnelAccessMethod,
  InjectedConnection,
  InjectedConnectionStatus,
  SavedConnection,
  SavedStationEdit,
  SavedStationRemoval,
  StationHandshakeIdentity,
  StorageAdapter,
} from './core/types';
export { ConnectionManagerDiscoverPanel } from './react/ConnectionManagerDiscoverPanel';
export type {
  ConnectionManagerModalProps,
  ConnectionManagerPageProps,
} from './react/ConnectionManagerModal';
export {
  ConnectionManagerModal,
  ConnectionManagerPage,
} from './react/ConnectionManagerModal';
export type { ConnectionStatusDotProps } from './react/ConnectionStatusDot';
export { ConnectionStatusDot } from './react/ConnectionStatusDot';
export type { RequestCredentialEvidence } from './react/ConnectionsContext';
// React
export {
  ConnectionsProvider,
  DEFAULT_CONNECTION_CREDENTIAL_KEY,
  useConnections,
} from './react/ConnectionsContext';
export {
  COLLABORATOR_MANAGEMENT_CHOICE,
  closestBasePreset,
  type ScopeBaseChoice,
  scopeChoiceTokens,
} from './react/connection-manager-modal/DeviceScopeEditor';
export { PairedDevicesPanel } from './react/connection-manager-modal/PairedDevicesPanel';
export type { PairingResult } from './react/DevicePairingPanel';
export {
  approvalRefusalRemedy,
  JoinDevicePairingPanel,
} from './react/DevicePairingPanel';
export { HttpsPreferenceHint } from './react/HttpsPreferenceHint';
export type {
  PairedDeviceSummary,
  PairingCompletionDeps,
  PairingCompletionTarget,
} from './react/pairingCompletion';
export { completeVerifiedPairing } from './react/pairingCompletion';
export type { QRDisplayProps } from './react/QRDisplay';
export { QRDisplay } from './react/QRDisplay';
export type { QRScannerProps } from './react/QRScanner';
export { QRScanner } from './react/QRScanner';
export {
  awaitsAccessChoice,
  defaultKeptScope,
  describeDeviceGrant,
  elevatedLabels,
  keptScopeForApproval,
  MatchNumber,
  MatchNumberApprovalLocations,
  MatchNumberField,
  RequestedScopeChecklist,
  requestedScopeTokens,
  ShareMachineLoadChoice,
} from './react/RequestedAccess';
export {
  type RequestAuthorityScope,
  type RequestAuthorityScopeOptions,
  requestAuthorityScopeFromCredentialEvidence,
} from './react/request-authority';
export type {
  UseConnectionCandidatesOptions,
  UseConnectionCandidatesResult,
} from './react/useConnectionCandidates';
export { useConnectionCandidates } from './react/useConnectionCandidates';
export type {
  ConnectionStatusResult,
  UseConnectionStatusOptions,
} from './react/useConnectionStatus';
export { useConnectionStatus } from './react/useConnectionStatus';
export type { UseHostUrlOptions, UseHostUrlResult } from './react/useHostUrl';
export { useHostUrl } from './react/useHostUrl';
export type {
  UseNetworkDiscoveryOptions,
  UseNetworkDiscoveryResult,
} from './react/useNetworkDiscovery';
export { useNetworkDiscovery } from './react/useNetworkDiscovery';
export { usePairedDeviceCompletion } from './react/usePairedDeviceCompletion';
export { usePendingPairingApproval } from './react/usePendingPairingApproval';
