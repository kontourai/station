import { z } from 'zod/v3';
import { recipientCandidateSchema } from '../../../analytics/recipient-candidate.js';
import { enrollmentIntentSchema } from '../../../analytics/source-enrollment-protocol.js';
import { ConsentChannelService } from '../../../services/consent/consent-channel.js';
/**
 * station#4518: a freshly APPROVED paired-device session (the Android app
 * over tailscale-served HTTPS, exactly the owner-reproduced repro) sent a
 * chat turn and got `Unable to resolve a principal: personal-mode request
 * carries no verified identity and no home-possession authority fact` —
 * device sessions authenticate every other surface but chat's principal
 * resolution treated them as identityless. Root cause: station#4075 stage 2
 * (`bedffd16f`) made `resolveOrchestrationRequestPrincipal`
 * (`runtime-routes.ts`) fail closed instead of silently defaulting to
 * `getCachedUser().alias`, which is correct, but nothing filled the gap for
 * a device-credential caller — `identifyIngress` only recognizes Tailscale
 * Serve's WhoIs header, never a paired-device bearer/cookie, and a device
 * credential deliberately never carries the `home-possession` authority
 * fact (that fact means "this machine", not "this owner's paired phone").
 *
 * The issue's required "missing test class": a route-level test that sends
 * a request through the REAL auth path (real bearer parsing, real
 * `DevicePairingService`-backed credential verification and scope
 * enforcement — never a hand-set `RuntimeAuthenticatedRequestPrincipal`)
 * AS A PAIRED DEVICE SESSION, asserting principal resolution succeeds and
 * the request is ADMITTED. This exercises the exact production composition
 * (`configureRuntimeRoutes`, `configureRuntimeHttp`) — unlike
 * `runtime-routes-project-task-room-principal.test.ts`, which deliberately
 * mocks out `runtime-http.js` and hand-sets the authenticated principal
 * (documented there as testing the room's OWN wiring, not the credential
 * pipeline). Every existing chat/orchestration-route test either injects a
 * bespoke `resolvePrincipal` function directly or hand-sets the
 * authenticated principal — never exercising REAL bearer-credential parsing
 * together with the REAL `resolveOrchestrationRequestPrincipal` closure —
 * which is exactly how this regression shipped invisibly.
 *
 * `/api/orchestration/attachment-staging/prepare` is the observation point,
 * not `/api/orchestration/chat`: both are mounted by the SAME production
 * `configureRuntimeRoutes` call and both reach the identical
 * `resolveOrchestrationRequestPrincipal` closure (`runtime-routes.ts`,
 * `currentOwner`/`resolvePrincipal` deps at the two adjacent
 * `context.app.route(...)` calls), but `/chat` requires a full, heavy
 * `OrchestrationService` to reach "turn admitted" while attachment staging
 * only needs the lightweight, real `AttachmentStagingService` this file
 * already constructs — same principal-resolution seam, far less unrelated
 * setup. `AttachmentStagingService.prototype.prepare` is spied (never
 * mocked-away) to assert the exact resolved `principalId` reached the
 * service, which is the same shape `/chat` stamps onto its dispatched turn.
 */

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';
import { PUBLIC_ANSWER_SHARE_VIEW_PATH } from '@kontourai/station-contracts/answer-share';
import { ACCOUNT_AUTHENTICATION_FAILURE_HEADER } from '@kontourai/station-contracts/application-session';
import {
  DEPLOYMENT_AUTHENTICATION_VERSION,
  type DeploymentAuthenticationProvider,
} from '@kontourai/station-contracts/deployment-authentication';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_PRESETS,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  pairingScopePresetString,
  STATION_CALLER_HEADER,
  STATION_CALLER_HEADER_VALUE,
  STATION_CONNECTION_REFUSED_CODE,
} from '@kontourai/station-contracts/environment-security';
import { INPUT_REQUEST_SCHEMA } from '@kontourai/station-contracts/input-request';
import type { LocalAccountView } from '@kontourai/station-contracts/local-accounts';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import type {
  ProjectAccessAdministrationView,
  ProjectInvitationView,
} from '@kontourai/station-contracts/project-membership';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import {
  ApplicationSessionClient,
  createApplicationSessionKey,
} from '@kontourai/station-sdk/application-session';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createChatRuntimeFixture } from '../../../__test-utils__/chat-runtime-fixture.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import {
  removeTempDirs,
  trackTempDirs,
} from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { UsageAggregator } from '../../../analytics/usage-aggregator.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { FakeNeo4jDriver } from '../../../knowledge-store/__tests__/fake-neo4j-driver.js';
import { registerRuntimeConversationKnowledgeRoot } from '../../../knowledge-store/conversation-root-bootstrap.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import {
  clearNeo4jGraphViewConnection,
  registerNeo4jGraphViewConnection,
} from '../../../knowledge-store/neo4j-connection.js';
import { NEO4J_SYNC_QUERIES } from '../../../knowledge-store/neo4j-graph-sync.js';
import { getCachedUser } from '../../../routes/system/auth.js';
import {
  matchPairingScopeRule,
  PAIRING_SCOPE_ROUTE_TABLE,
  requiredExternalSurfaceCapability,
} from '../../../security/pairing-route-scopes.js';
import { SecurityAuditLog } from '../../../security/security-audit-log.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createApplicationSessionRuntime } from '../../../services/identity/application-session-runtime.js';
import type { LoadedDeploymentAuthentication } from '../../../services/identity/deployment-authentication-loader.js';
import {
  DeploymentAuthenticationService,
  deploymentAccountPrincipal,
} from '../../../services/identity/deployment-authentication-service.js';
import { loadLocalAccounts } from '../../../services/identity/local-account-runtime.js';
import { OPERATOR_SESSION_COOKIE } from '../../../services/identity/operator-sessions.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import {
  ActionOperationService,
  FileActionOperationStore,
} from '../../../services/operations/action-operation-service.js';
import { attachmentBlobRefFor } from '../../../services/orchestration/attachment-blob-store.js';
import { AttachmentStagingService } from '../../../services/orchestration/attachment-staging-service.js';
import { PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY } from '../../../services/orchestration/conversation-acknowledgement-store.js';
import { ConversationWorkStateStore } from '../../../services/orchestration/conversation-work-state-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { RepositoryAcquisitionService } from '../../../services/projects/repository-acquisition-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import * as trackerAccount from '../../../services/projects/tracker-account.js';
import { createRuntimeSearch } from '../../../services/search/runtime-search.js';
import {
  DevicePairingService,
  type PairingApproval,
} from '../../../services/ssh/device-pairing-service.js';
import {
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import {
  accountBoundProjectRouteMayPass,
  installPersonGate,
  PERSON_ADDRESSES,
  PERSON_SCOPE_LEAF_REASONS,
  personRouteAllowed,
  SIGN_IN_NO_LONGER_CURRENT,
  STATION_OWNER_ONLY,
} from '../../bootstrap/account-bound-device-gate.js';
import * as memberCaller from '../../bootstrap/account-member-caller.js';
import { orchestrationUsageRefFor } from '../../bootstrap/orchestration-usage-ref.js';
import {
  RuntimeEventLog,
  type RuntimeEventQueryOptions,
} from '../../conversation/runtime-event-log.js';
import { mintStationControlMcpToken } from '../../mcp/station-control-mcp-token.js';
import type { IAgent } from '../../types.js';
import { configureRuntimeRoutes as configureRuntimeRoutesProduction } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

/**
 * Another Station is stopped at the gate, before these routes. Opened here to
 * show that they refuse it by themselves too.
 */
const stationGate = vi.hoisted(() => ({ open: false }));
vi.mock('../../../security/station-connection-calls.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../security/station-connection-calls.js')
    >();
  return {
    ...actual,
    stationMayCall: (call: Parameters<typeof actual.stationMayCall>[0]) =>
      stationGate.open || actual.stationMayCall(call),
  };
});
afterEach(() => {
  stationGate.open = false;
  personGate.open = false;
});

// The gate for other people. Held open for an address a test adds itself,
// which no list can name.
const personGate = vi.hoisted(() => ({ open: false }));
vi.mock(
  '../../bootstrap/account-bound-device-gate.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../bootstrap/account-bound-device-gate.js')
      >();
    return {
      ...actual,
      installPersonGate: (
        app: Parameters<typeof actual.installPersonGate>[0],
        deps: Parameters<typeof actual.installPersonGate>[1],
      ) =>
        actual.installPersonGate(app, {
          ...deps,
          personHeldToProjects: async (request) =>
            !personGate.open && (await deps.personHeldToProjects(request)),
        }),
    };
  },
);

// Deliberately NOT mocked (unlike the room-principal composition test): this
// suite's entire point is exercising the REAL credential pipeline
// (`configureRuntimeHttp`'s bearer parsing, `verifyCredential`,
// `resolveGrantedScope`, `resolveCredentialLocality`) end to end.
// The production Neo4j route wiring loads a real driver; route it to an
// in-memory fake shared with the test.
const neo4jFake = vi.hoisted(() => ({ driver: undefined as unknown }));
vi.mock(
  '../../../knowledge-store/neo4j-graph-provider.js',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../knowledge-store/neo4j-graph-provider.js')
    >()),
    createNeo4jDriver: async () =>
      neo4jFake.driver
        ? { ok: true, driver: neo4jFake.driver }
        : { ok: false, reason: 'no fake driver' },
  }),
);

vi.mock('../runtime-route-support.js', () => {
  const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: runtimeSupportStub,
      notificationService: runtimeSupportStub,
      attentionProjection: runtimeSupportStub,
      webPushService: runtimeSupportStub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupportStub,
  };
});

// These requests use real device credentials, never the desktop bootstrap
// file. On Windows a source worker's esbuild process can inherit the pipes
// of the concurrent PowerShell ACL check and keep setup waiting for its exit.
vi.mock('../../../security/local-grant-file.js', async (original) => ({
  ...(await original<typeof import('../../../security/local-grant-file.js')>()),
  writeLocalGrantSecretFile: () => randomUUID(),
}));

// Same self-similar stub as the room-principal composition test: answers
// every unlisted member with an inert proxy so upstream context growth
// never forces this file to stub fields the attachment-staging/auth wiring
// under test never reads.
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

const task: TaskRecord = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Room task',
  description: '',
  priority: 'normal',
  status: 'ready',
  createdBy: 'operator',
  createdAt: '2026-08-24T00:00:00.000Z',
  updatedAt: '2026-08-24T00:00:00.000Z',
} as unknown as TaskRecord;

const operatorApproval: PairingApproval = { kind: 'presented-credential' };

/**
 * Every mounted address a person may reach outside Projects, as reviewed by
 * hand against its reason (`PERSON_ADDRESSES`, `PERSON_SCOPE_LEAF_REASONS`).
 * Filled from the coverage test's printed table after review, never by a
 * run. First reviewed 2026-12-23 (182 addresses); Agent management and
 * private memory closed, own staged attachments and running turns opened
 * on 2026-12-24, and a person's own conversations under an Agent reopened,
 * not what runs a model for them, and files in their own chats; standing
 * permission and what changes an Agent's tools closed (183).
 */
const PERSON_REACHABLE_REVIEWED: readonly string[] = [
  'DELETE /agents/x/conversations/x',
  'DELETE /agents/x/conversations/x/owned',
  'DELETE /agents/x/conversations/x/summary',
  'DELETE /api/access/tokens/x',
  'DELETE /api/analytics/recipient-candidates/x',
  'DELETE /api/analytics/saved-views/x',
  'DELETE /api/analytics/source-enrollments/x',
  'DELETE /api/analytics/source-grant-approvals/x',
  'DELETE /api/me/layouts/x',
  'DELETE /api/me/notifications/x',
  'DELETE /api/orchestration/attachment-staging/x',
  'DELETE /api/tasks/x/room/agent-requests/shared/x',
  'DELETE /api/tasks/x/work-chats',
  'DELETE /api/tool-library/projects/x/teams/x',
  'GET /agents',
  'GET /agents/x/conversations',
  'GET /agents/x/conversations/x/export',
  'GET /agents/x/conversations/x/messages',
  'GET /agents/x/conversations/x/stats',
  'GET /agents/x/conversations/x/summary',
  'GET /agents/x/health',
  'GET /agents/x/mcp-prompts',
  'GET /agents/x/station-tools',
  'GET /agents/x/tools',
  'GET /agents/x/workflows/files',
  'GET /agents/x/workflows/x',
  'GET /api/access/tokens',
  'GET /api/account-auth',
  'GET /api/account-auth/continuations',
  'GET /api/account-auth/session',
  'GET /api/account-auth/x',
  'GET /api/action-operations',
  'GET /api/agents',
  'GET /api/agents/x',
  'GET /api/agents/x/binding',
  'GET /api/analytics/recipient-candidates',
  'GET /api/analytics/recipient-candidates/x',
  'GET /api/analytics/recipient-candidates/x/source-confirmation/requests/x',
  'GET /api/analytics/saved-views',
  'GET /api/analytics/saved-views/x',
  'GET /api/analytics/saved-views/x/export',
  'GET /api/analytics/source-enrollments',
  'GET /api/analytics/source-enrollments/x',
  'GET /api/analytics/source-grant-approvals/requests/x',
  'GET /api/analytics/source-grant-approvals/x',
  'GET /api/analytics/usage-export',
  'GET /api/attachments/x',
  'GET /api/auth/authority',
  'GET /api/feature-previews',
  'GET /api/insights',
  'GET /api/knowledge/adapters',
  'GET /api/knowledge/capabilities',
  'GET /api/knowledge/roots',
  'GET /api/knowledge/roots/x/graph',
  'GET /api/knowledge/roots/x/records',
  'GET /api/knowledge/roots/x/records/x',
  'GET /api/knowledge/s3-sources/capabilities',
  'GET /api/knowledge/s3-sources/projects/x',
  'GET /api/knowledge/s3-sources/projects/x/x/object',
  'GET /api/knowledge/s3-sources/projects/x/x/objects',
  'GET /api/me/appearance',
  'GET /api/me/layouts',
  'GET /api/me/layouts/x',
  'GET /api/me/layouts/x/open',
  'GET /api/me/notifications',
  'GET /api/me/preferences',
  'GET /api/orchestration/attachment-staging/capability',
  'GET /api/orchestration/events',
  'GET /api/orchestration/sessions',
  'GET /api/orchestration/sessions/read-model',
  'GET /api/orchestration/sessions/x/event-window',
  'GET /api/orchestration/sessions/x/input-requests/x',
  'GET /api/orchestration/sessions/x/requests/x',
  'GET /api/orchestration/work-claims',
  'GET /api/plugins',
  'GET /api/plugins/safe-mode',
  'GET /api/plugins/x/bundle.css',
  'GET /api/plugins/x/bundle.js',
  'GET /api/runs',
  'GET /api/system/core-update/running-turns',
  'GET /api/system/identity',
  'GET /api/tasks',
  'GET /api/tasks/x/children',
  'GET /api/tasks/x/room',
  'GET /api/tasks/x/room/agent-decisions/shared',
  'GET /api/tasks/x/room/agent-requests/shared',
  'GET /api/tasks/x/room/agent-requests/shared-capabilities',
  'GET /api/tasks/x/room/agent-results/shared',
  'GET /api/tasks/x/room/agent-results/x/x',
  'GET /api/tasks/x/room/agent-results/x/x/review',
  'GET /api/tasks/x/room/document',
  'GET /api/tasks/x/room/events',
  'GET /api/tasks/x/room/history',
  'GET /api/tasks/x/work-chats',
  'GET /api/tasks/x/work-chats/x',
  'GET /api/tool-library/access',
  'GET /api/tool-library/accounts/x',
  'GET /api/tool-library/catalog',
  'GET /api/tool-library/projects/x/agents',
  'GET /api/tool-library/projects/x/stewardship',
  'GET /api/tool-library/projects/x/teams',
  'GET /api/tool-library/requests',
  'GET /events',
  'GET /monitoring/events',
  'GET /monitoring/metrics',
  'GET /monitoring/stats',
  'PATCH /agents/x/conversations/x',
  'PATCH /api/me/preferences',
  // Public: anyone without a session reaches it too, so a signed-in person
  // asking for a device of their own gets nothing more from it.
  'POST /.well-known/station/v1/pairing/access-request',
  'POST /.well-known/station/v1/pairing/exchange',
  'POST /.well-known/station/v1/pairing/request',
  'POST /agents/x/conversations/x/context',
  'POST /agents/x/conversations/x/fork',
  'POST /agents/x/conversations/x/summary/dismiss',
  'POST /agents/x/conversations/x/summary/show',
  'POST /agents/x/invoke',
  'POST /agents/x/invoke/stream',
  'POST /agents/x/mcp-prompts/run',
  'POST /agents/x/tools/x',
  'POST /api/access/tokens',
  'POST /api/account-auth/accept-invitation',
  'POST /api/account-auth/continuations/adopt-cookie/challenge',
  'POST /api/account-auth/continuations/adopt-cookie/complete',
  'POST /api/account-auth/continuations/adopt-cookie/revoke-alias',
  'POST /api/account-auth/continuations/challenge',
  'POST /api/account-auth/continuations/exchange',
  'POST /api/account-auth/continuations/login',
  'POST /api/account-auth/continuations/native/challenge',
  'POST /api/account-auth/continuations/native/exchange',
  'POST /api/account-auth/continuations/native/revoke',
  'POST /api/account-auth/continuations/renew',
  'POST /api/account-auth/continuations/revoke',
  'POST /api/account-auth/invitation-preview',
  'POST /api/account-auth/x',
  'POST /api/agents/x/chat',
  'POST /api/analytics/recipient-candidates',
  'POST /api/analytics/recipient-candidates/x/credentials',
  'POST /api/analytics/recipient-candidates/x/outcomes',
  'POST /api/analytics/recipient-candidates/x/query',
  'POST /api/analytics/recipient-candidates/x/read',
  'POST /api/analytics/recipient-candidates/x/source-confirmation',
  'POST /api/analytics/recipient-candidates/x/storage-preparation',
  'POST /api/analytics/recipient-candidates/x/sync',
  'POST /api/analytics/saved-views',
  'POST /api/analytics/source-enrollments',
  'POST /api/analytics/source-grant-approvals',
  'POST /api/analytics/source-grant-approvals/x/delivery',
  'POST /api/analytics/source-grant-approvals/x/rotate',
  'POST /api/me/layouts',
  'POST /api/me/layouts/clone-project',
  'POST /api/me/layouts/x/clone',
  'POST /api/me/layouts/x/promote',
  'POST /api/me/notifications/x/read',
  'POST /api/orchestration/attachment-staging/prepare',
  'POST /api/orchestration/attachment-staging/reconcile',
  'POST /api/orchestration/chat',
  'POST /api/orchestration/chat/background',
  'POST /api/orchestration/chat/delegated',
  'POST /api/orchestration/chat/x/continue',
  'POST /api/orchestration/commands',
  'POST /api/orchestration/delegations',
  'POST /api/orchestration/delegations/x/continue',
  'POST /api/presence/focus',
  'POST /api/read-markers/mark',
  'POST /api/read-markers/summary',
  'POST /api/search',
  'POST /api/search/resolve-open',
  'POST /api/tasks/x/children',
  'POST /api/tasks/x/room/agent-decisions/shared',
  'POST /api/tasks/x/room/agent-requests/shared',
  'POST /api/tasks/x/room/agent-results/x/x/review',
  'POST /api/tasks/x/room/agent-results/x/x/review/x',
  'POST /api/tasks/x/room/edit-plan',
  'POST /api/tasks/x/room/live',
  'POST /api/tasks/x/room/messages',
  'POST /api/tasks/x/work-chats',
  'POST /api/tool-library/projects/x/agents/x/stewardship',
  'POST /api/tool-library/projects/x/teams',
  'POST /api/tool-library/requests',
  'POST /tool-approval/x',
  'PUT /api/analytics/saved-views/x',
  'PUT /api/me/layouts/x',
  'PUT /api/orchestration/attachment-staging/x',
  'PUT /api/tasks/x/parent',
];

/** The outsiders the operator's records are proved closed to. */
const OUTSIDERS = ['a connected Station', 'another person'] as const;
type Outsider = (typeof OUTSIDERS)[number];

/**
 * RD-2: a device the operator bound to a person (their Tailscale identity).
 * A device approved without naming a person is the operator's, so a fixture
 * that needs "someone else" pairs one of these.
 */
function pairPersonDevice(
  pairing: DevicePairingService,
  login: string,
  scope = pairingScopePresetString('standard'),
) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope,
  });
  const request = pairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: `${login} phone`,
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login },
  });
  pairing.confirmRequest(
    request.requestId,
    operatorApproval,
    { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' },
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}
/** A tailnet-shaped remote peer address — never loopback — matching the
 * owner's real repro (a phone reaching this host over tailscale-served
 * HTTPS), same address shape `pairing-scope-enforcement.test.ts` uses. */
const REMOTE_TAILNET_ENV = {
  incoming: { socket: { remoteAddress: '100.96.12.7' } },
} as never;
/**
 * station#4518 fix round (HIGH-1): the serve→proxy topology
 * (`packages/cli/src/commands/lifecycle.ts`'s `proxyToBackend`) re-dials
 * THIS backend from ITS OWN loopback socket after verifying a Tailscale
 * Serve WhoIs identity — so a request carrying both a device-session
 * credential AND a WhoIs identity arrives here looking exactly like a
 * loopback connection, matching `readVerifiedIngressIdentity`'s own
 * `isLoopbackEnvironment` requirement.
 */
const LOOPBACK_SERVE_PROXY_ENV = {
  incoming: { socket: { remoteAddress: '127.0.0.1' } },
} as never;

const ATTACHMENT_DESCRIPTOR = {
  clientAttachmentId: 'attach-device-1',
  kind: 'file' as const,
  name: 'note.txt',
  mimeType: 'text/plain' as const,
  size: 10,
};

/**
 * station#4518 fix round (HIGH-2/HIGH-3): a fixture operator secret, checked
 * by string equality in `environmentSecurityServiceFor` below — the same
 * shape `verifyOperatorCredential` checks in production (a digest compare
 * against the ONE stored secret), just without the real
 * `EnvironmentSecurityService`'s file-backed record. This is what lets this
 * file model "the operator's own secret, presented over a remote peer with
 * no home-possession proof" (HIGH-3's disclosed, still-open gap) and, via
 * `/api/orchestration/chat`, prove the wire-level `code` (HIGH-2).
 */
const OPERATOR_SECRET = 'operator-secret-remote-fixture';

/**
 * #2460: cleanup that stops at its first throw leaks everything after it —
 * `orchestration.shutdown()` can reject with `Transcript reader retirement is
 * still pending` when a worker takes >100ms to terminate, and the store it
 * preceded was then never closed, leaking into every later test in the file.
 * Every step runs; the FIRST failure is rethrown so the test still reports it.
 */
async function runEveryStep(
  steps: ReadonlyArray<() => unknown>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}

describe('device-session chat principal resolution over the REAL auth path (station#4518)', () => {
  const makeTempDir = trackTempDirs();
  const directories: string[] = [];
  const cleanup: Array<() => unknown> = [];
  afterEach(() =>
    runEveryStep([
      ...cleanup.splice(0),
      () => vi.restoreAllMocks(),
      () => vi.unstubAllEnvs(),
      () => removeTempDirs(directories.splice(0)),
    ]),
  );

  /**
   * Pairs a real device through the REAL `DevicePairingService` — the exact
   * offer/request/confirm/exchange sequence the pairing flow's own tests use
   * (`runtime-request-principal-current.test.ts`) — so the resulting bearer
   * credential is byte-for-byte what a real paired app (e.g. the Android
   * app) receives and sends as `Authorization: Bearer <credential>`. Never
   * `requesterPosition: 'off-box'`'s home-possession stamp: that mint path
   * is reserved for local-grant/UI-bootstrap exchanges
   * (`DevicePairingService.exchange`'s own doc comment), never a remote
   * pairing-code/tailnet device — which is exactly the fact this regression
   * turns on.
   */
  function pairRealDevice(
    answer: 'mine' | 'theirs',
    homePossession: boolean,
    ownerDeviceStanding: boolean | undefined,
  ) {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-device-chat-'));
    directories.push(homeDir);
    mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
    const pairing = new DevicePairingService({
      homeDir,
      environmentId: '22222222-2222-4222-8222-222222222222',
      ownerDeviceStanding,
    });
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    // LOW-2 (station#4518 fix round): the docblock above claims byte-for-
    // byte fidelity with a real paired app's request — that claim was false
    // for `source`/`requester` (left at the default `undefined`) while the
    // owner's actual repro is a phone reaching over tailscale-served HTTPS,
    // which `requestPairing` records as `source: 'tailnet'` with a real
    // `TailscaleServeRequester`. Passing it here means the resulting
    // `PairedDevice.source` on `paired.device` is the true shape too.
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: "Owner's Pixel",
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'owner@github' },
    });
    pairing.confirmRequest(
      request.requestId,
      operatorApproval,
      answer === 'theirs'
        ? { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' }
        : undefined,
      {
        matchNumber: request.matchNumber,
        mayDeny: true,
        loginAnswer: answer === 'theirs' ? 'anothers' : 'owners',
      },
    );
    const paired = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
      ...(homePossession
        ? {
            locality: 'home-possession' as const,
            mintKind: 'local-grant' as const,
          }
        : {}),
    });
    return { pairing, paired };
  }

  /** The same real-credential-pipeline shape `runtimeSecurity` in
   * `runtime-routes.ts` builds from `context.environmentSecurityService`,
   * backed by the REAL `DevicePairingService` paired above — every method
   * delegates to the real pairing store, none of it hand-fakes "this
   * credential belongs to this device". */
  function environmentSecurityServiceFor(pairing: DevicePairingService) {
    return deepStub({
      verifyCredential: (credential: string) =>
        credential === OPERATOR_SECRET || pairing.verifyCredential(credential),
      authorizeCredential: (credential: string) =>
        credential === OPERATOR_SECRET || pairing.verifyCredential(credential),
      // HIGH-3 fix round: recognizes the fixture operator secret — never a
      // device — matching `verifyOperatorCredential`'s real contract
      // (checked independently of transport/locality; only the mint path
      // decides `locality`, never this predicate).
      verifyOperatorCredential: (credential: string) =>
        credential === OPERATOR_SECRET,
      resolveGrantedScope: (credential: string) =>
        credential === OPERATOR_SECRET
          ? DEFAULT_GRANT_PAIRING_SCOPE
          : pairing.identifyDevice(credential)?.scope,
      identifyDevice: (credential: string) =>
        pairing.identifyDevice(credential),
      credentialHasOwnerStanding: (credential: string) =>
        pairing.credentialHasOwnerStanding(credential),
      deviceHasOwnerStanding: (deviceId: string) =>
        pairing.deviceHasOwnerStanding(deviceId),
      canSharePersonalConversation: (requester: string, owner: string) =>
        pairing.canSharePersonalConversation(requester, owner),
      credentialLocality: (credential: string) =>
        pairing.credentialLocality(credential),
      credentialMintKind: (credential: string) =>
        pairing.credentialMintKind(credential),
      groupAssignments: () => [],
      devicePairing: pairing,
      getPublicHandshake: async () => ({
        environmentId: pairing.environmentId(),
      }),
    });
  }

  async function setup(
    searchMode?: 'device' | 'whois' | 'home' | 'operator',
    taskReferences = false,
    deploymentAuthentication?: LoadedDeploymentAuthentication,
    withMembership = false,
    withLocalAccounts = false,
    /**
     * #2561: extra seeded sessions (`[threadId, ownerUserId]`), and whether
     * the runtime's orchestration service exposes the session reads the
     * formerly alias-decided routes call (`readSessionMessages`,
     * `listAgentRuns`) on the real service rather than an inert stub.
     */
    orchestrationExtras: {
      extraOwners?: ReadonlyArray<readonly [string, string]>;
      /** Saved model providers behind `/api/connections/models`. */
      providers?: ConnectionConfig[];
      /** Receives every runtime log call, so a masked 500 stays visible. */
      onLog?: (entry: string) => void;
      /** The monitoring event directory `/api/insights` reads. */
      eventLogPath?: string;
      /** A real event bus, so the `/events` relay can be observed. */
      eventBus?: EventBus;
      /** A real action-operation service behind `/api/action-operations`. */
      actionOperations?: unknown;
      /** Rows `/monitoring/events?start=` reads, before its authorization. */
      monitoringRows?: unknown[];
      /**
       * `/monitoring/events` reads `eventLogPath` through the production
       * RuntimeEventLog reader, owner filter included.
       */
      diskEventLog?: boolean;
      // Extra rows written before the orchestration runtime starts. Writing
      // after it starts races its own connections for the SQLite write lock.
      seed?: (store: EventStore, pairing: DevicePairingService) => void;
      // The production personal-conversation sharing policy
      // (`runtime-initialize.ts` wires it through EnvironmentSecurityService,
      // which delegates 1:1 to this same DevicePairingService).
      personalSharing?: boolean;
      /** The Agents' chat files, and an Agent that every Project offers. */
      chatFiles?: (home: string) => Promise<Map<string, FileMemoryAdapter>>;
      /** Run a turn through the streaming route with this Agent's file store. */
      chatAgent?: IAgent;
      // Extra sessions (thread id, owner) seeded like the fixed ones above.
      extraSessions?: ReadonlyArray<readonly [string, string]>;
      /**
       * #2568: a real UsageAggregator over the real orchestration service,
       * through the production usage ref, behind `/api/analytics`.
       */
      usageRollup?: boolean;
      /**
       * H1: the production conversation knowledge adapter over the real
       * orchestration service, behind `/api/knowledge`.
       */
      knowledge?: boolean;
      /** Resolve a Station Control caller's records from the real service. */
      stationControlCallers?: boolean;
      ownerDeviceStanding?: boolean;
      onKnowledgeEmbed?: (texts: string[]) => void;
      fileMemoryKnowledge?: boolean;
      /**
       * M1: the real session read model and Flow-run read behind the spatial
       * board and MCP-UI evidence attach; each Flow-run read records whether
       * the authority it was asked with can read the thread.
       */
      flowReads?: Array<{ threadId: string; readable: boolean }>;
      /** LOW-1: the Task dispatcher behind the production task routes. */
      taskDispatcher?: unknown;
      /** Managed Agents `/monitoring/stats` lists. */
      activeAgents?: Map<string, unknown>;
      /** What the live `/monitoring/events` stream listens to. */
      monitoringEvents?: EventEmitter;
    } = {},
  ) {
    const { pairing, paired } = pairRealDevice(
      searchMode === 'whois' ? 'theirs' : 'mine',
      searchMode === 'home',
      orchestrationExtras.ownerDeviceStanding,
    );
    let knowledgeProvider: KnowledgeStoreProvider | undefined;
    const roomHomeDir = mkdtempSync(
      join(tmpdir(), 'station-device-chat-room-'),
    );
    directories.push(roomHomeDir);
    const store = new EventStore(join(roomHomeDir, 'orchestration.sqlite'));
    let runtimeSearch: ReturnType<typeof createRuntimeSearch> | undefined;
    let orchestration: OrchestrationService | undefined;
    if (searchMode) {
      for (const [threadId, userId] of [
        ['device-owned', `human:device:${paired.device.id}`],
        ['whois-owned', 'human:tailscale-serve:owner@github'],
        // A row whose recorded owner is this Station's OS display alias:
        // it names no principal, so no caller may read it.
        ['alias-owned', getCachedUser().alias],
        ...(orchestrationExtras.extraOwners ?? []),
        ...(orchestrationExtras.extraSessions ?? []),
      ]) {
        if (taskReferences)
          store.upsertSession({
            threadId,
            provider: 'claude',
            status: 'closed',
            createdAt: '2026-09-04T00:00:00Z',
            updatedAt: '2026-09-04T00:00:00Z',
          });
        store.appendEvent({
          eventId: `${threadId}:start`,
          threadId,
          sessionId: threadId,
          provider: 'claude',
          method: 'session.started',
          createdAt: '2026-09-04T00:00:00Z',
          metadata: {
            userId,
            ...(taskReferences ? { projectSlug: task.projectId } : {}),
          },
        });
        store.appendEvent({
          eventId: `${threadId}:exact`,
          threadId,
          turnId: `${threadId}:turn`,
          provider: 'claude',
          method: 'turn.started',
          createdAt: '2026-09-04T00:00:01Z',
          prompt: 'cobalt receipt',
        });
        if (taskReferences)
          store.appendEvent({
            eventId: `${threadId}:done`,
            threadId,
            turnId: `${threadId}:turn`,
            provider: 'claude',
            method: 'turn.completed',
            createdAt: '2026-09-04T00:00:02Z',
            finishReason: 'stop',
            outputText: 'An exact public answer.',
          });
      }
      orchestrationExtras.seed?.(store, pairing);
      orchestration = new OrchestrationService({
        eventStore: store,
        ...(orchestrationExtras.personalSharing
          ? {
              personalConversationAccess: {
                canRead: (requesterId: string, ownerId: string) =>
                  pairing.canSharePersonalConversation(requesterId, ownerId),
                ownerIds: (requesterId: string) =>
                  pairing.personalConversationOwnerIds(requesterId),
              },
            }
          : {}),
        adoptionLedger: store.createAdoptionLedger(),
        eventBus: new EventBus(),
        adapterRegistry: {
          register() {},
          get: () => undefined,
          list: () => [],
        },
        logger: { debug() {}, warn() {} },
      });
      orchestration.initialize();
      // Registered BEFORE the barrier is awaited. The barrier resolves only
      // from the `finally` in `initialize()`; if that never runs, an `await`
      // placed ahead of this push leaves `afterEach` with nothing to close,
      // so the runtime and its SQLite handle leak into every later test in
      // the file. `runtimeSearch` is deliberately optional here — it does not
      // exist yet, and a barrier that never resolved means it never will.
      cleanup.push(() =>
        runEveryStep([
          () => runtimeSearch?.close(),
          async () => {
            if (!runtimeSearch) return;
            // Runtime search closes its Task reader. Join the same transcript
            // reader it acquired from Orchestration before shutdown checks it.
            const reader = orchestration!.createIsolatedTranscriptSearch();
            const result = await reader.close();
            if (result.state === 'winding-down')
              await expect.poll(() => reader.inspect().phase).toBe('closed');
            else expect(result.state).toBe('closed');
          },
          () => orchestration!.shutdown(),
          () => expect.poll(() => store.close().kind).toBe('closed'),
        ]),
      );
      await awaitSessionAttachmentSettled(orchestration);
      runtimeSearch = createRuntimeSearch({
        stationId: '22222222-2222-4222-8222-222222222222',
        tasks: new TaskGraphService(roomHomeDir, {
          resolveProjectWorkspace: async () => '',
        }),
        transcripts: orchestration,
      });
    }
    const membershipStorage = withMembership
      ? new FileStorageAdapter(roomHomeDir)
      : undefined;
    const membershipProjects = membershipStorage
      ? new ProjectService(
          membershipStorage,
          new ProjectManifestStore(roomHomeDir, membershipStorage),
        )
      : undefined;
    const sharedProject = await membershipProjects?.createProject({
      name: 'Example shared Project',
      slug: 'example',
      workingDirectory: roomHomeDir,
      defaultProviderId: 'private-provider-marker',
      defaultModel: 'private-model-marker',
    });
    const privateProject = await membershipProjects?.createProject({
      name: 'Private marker',
      slug: 'private-project',
    });
    const project = sharedProject ?? {
      id: task.projectId,
      slug: task.projectId,
      name: 'Project',
      workingDirectory: roomHomeDir,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
    const taskGraph =
      taskReferences || withMembership
        ? new TaskGraphService(roomHomeDir, {
            projectService: { getProject: () => project },
            recordedChanges: {
              store: store.recordedChangesStore(),
              stationId: () => 'environment-local',
            },
          })
        : undefined;
    const referenceTask = await taskGraph?.by(TEST_AUTHOR).createTask({
      projectId: project.id,
      title: 'Kept answer',
    });
    const membership = membershipStorage
      ? createProjectMembershipRuntime(
          roomHomeDir,
          'environment-local',
          membershipStorage,
        )
      : undefined;
    if (membership) cleanup.unshift(() => membership.close());
    const localAccounts =
      withLocalAccounts && membership
        ? await loadLocalAccounts(
            { publicOrigin: 'http://localhost:4321' },
            { stationId: 'environment-local', homeDirectory: roomHomeDir },
            membership.service,
          )
        : undefined;
    const app = new Hono();
    const applicationSessions = localAccounts
      ? createApplicationSessionRuntime(
          roomHomeDir,
          'environment-local',
          localAccounts,
          (value) => pairing.identifyDevice(value),
        )
      : undefined;
    const knowledgePersistence =
      membershipStorage ?? new FileStorageAdapter(roomHomeDir);
    const featurePreviews = new FeaturePreviewRegistry(roomHomeDir, {
      info() {},
      warn() {},
      error() {},
      debug() {},
    } as never);
    const consentChannel = new ConsentChannelService();
    consentChannel.markListening(4322);
    const context = deepStub({
      // Let runtime routes build the real people sources from this home.
      stationPeople: undefined,
      consentChannel,
      repositoryAcquisitions: new RepositoryAcquisitionService(
        roomHomeDir,
        () => membershipProjects?.listProjects() ?? [],
      ),
      projectMembership: membership?.service,
      projectSharedTasks: membership?.sharedTasks,
      ...(membershipStorage || orchestrationExtras.knowledge
        ? { storageAdapter: knowledgePersistence }
        : taskReferences && !withMembership
          ? // A Task's own reads look its Project up here.
            { storageAdapter: deepStub({ getProject: () => project }) }
          : {}),
      featurePreviews,
      deploymentAuthentication: localAccounts ?? deploymentAuthentication,
      localAccounts,
      applicationSessions,
      app,
      port: 4321,
      appConfig: {},
      // Monitoring stats name the default Agent's model from these.
      providerService: deepStub({ listProviderConnections: () => [] }),
      configLoader: {
        getProjectHomeDir: () => roomHomeDir,
        loadAppConfig: () => ({}),
        ...(orchestrationExtras.chatFiles
          ? {
              loadAgent: async (slug: string) => ({
                slug,
                name: slug,
                prompt: 'Help.',
                model: 'claude-sonnet-5-6',
              }),
            }
          : {}),
      },
      logger: orchestrationExtras.onLog
        ? Object.fromEntries(
            ['debug', 'info', 'warn', 'error', 'fatal'].map((level) => [
              level,
              (...args: unknown[]) =>
                orchestrationExtras.onLog?.(JSON.stringify(args)),
            ]),
          )
        : { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: orchestrationExtras.activeAgents ?? new Map(),
      agentService: { listAgents: () => [] },
      // The size of a chat's context is looked up among the known models.
      ...(orchestrationExtras.chatFiles
        ? {
            connectionService: deepStub({
              getCachedLaunchableModelInventory: () => ({ models: [] }),
            }),
          }
        : {}),
      ...(orchestrationExtras.providers
        ? {
            connectionService: deepStub({
              savedModelProviders: () =>
                orchestrationExtras.providers!.map(({ id }) => ({
                  id,
                  settings: 'saved',
                })),
              askModelProvider: async () => ({}),
              describeModelProvider: (id: string) =>
                orchestrationExtras.providers!.find((row) => row.id === id),
            }),
          }
        : {}),
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      createMemoryAdapter: () =>
        new FileMemoryAdapter({ projectHomeDir: roomHomeDir }),
      memoryAdapters:
        (await orchestrationExtras.chatFiles?.(roomHomeDir)) ?? new Map(),
      metricsLog: [],
      monitoringEvents: orchestrationExtras.monitoringEvents ?? [],
      orchestrationEventStore: store,
      eventBus: orchestrationExtras.eventBus ?? new EventBus(),
      ...(orchestrationExtras.actionOperations
        ? { actionOperations: orchestrationExtras.actionOperations }
        : {}),
      ...(orchestrationExtras.monitoringRows
        ? {
            queryEventsFromDisk: async () => orchestrationExtras.monitoringRows,
          }
        : {}),
      ...(orchestrationExtras.diskEventLog && orchestrationExtras.eventLogPath
        ? (() => {
            const eventLog = new RuntimeEventLog(
              orchestrationExtras.eventLogPath,
              { debug() {}, info() {}, warn() {}, error() {} },
            );
            return {
              queryEventsFromDisk: (
                start: number,
                end: number,
                owner: string | readonly string[],
                options?: RuntimeEventQueryOptions,
              ) => eventLog.queryEvents(start, end, owner, options ?? {}),
            };
          })()
        : {}),
      ...(orchestrationExtras.eventLogPath
        ? { eventLogPath: orchestrationExtras.eventLogPath }
        : {}),
      // The live relay's first frame to the owner reports ACP status.
      ...(orchestrationExtras.eventLogPath || orchestrationExtras.eventBus
        ? {
            acpBridge: deepStub({ getStatus: () => ({ connections: [] }) }),
          }
        : {}),
      ...(runtimeSearch ? { runtimeSearch } : {}),
      ...(orchestrationExtras.knowledge
        ? {
            resolveEmbeddingProvider: () => ({
              id: 'stub-embedder',
              displayName: 'Stub embedder',
              dimensions: () => 4,
              embed: async (texts: string[]) => {
                orchestrationExtras.onKnowledgeEmbed?.(texts);
                return texts.map(() => [1, 0, 0, 0]);
              },
            }),
            knowledgeStoreProvider: await (async () => {
              const persistence = knowledgePersistence;
              const provider = new KnowledgeStoreProvider(persistence);
              knowledgeProvider = provider;
              // The Station runtime's own registration (station-runtime.ts),
              // so these routes read through production's authority wiring.
              const fileStores = new Map();
              if (orchestrationExtras.fileMemoryKnowledge) {
                const memory = new FileMemoryAdapter({
                  projectHomeDir: roomHomeDir,
                });
                await memory.createConversation({
                  id: 'file-note',
                  resourceId: 'claude',
                  userId: getCachedUser().alias,
                  title: 'File note',
                  metadata: {},
                });
                fileStores.set('claude', memory);
              }
              await registerRuntimeConversationKnowledgeRoot({
                provider,
                persistence,
                sessions: orchestration!,
                fileStores,
                fileMemoryUserId: () => getCachedUser().alias,
                canReadFileOwner: (requester, owner) =>
                  pairing.canSharePersonalConversation(requester, owner),
                projectHomeDir: roomHomeDir,
              });
              return provider;
            })(),
          }
        : {}),
      ...(orchestrationExtras.usageRollup
        ? {
            usageAggregator: new UsageAggregator(
              roomHomeDir,
              orchestrationUsageRefFor(() => orchestration),
            ),
          }
        : {}),
      ...(taskReferences
        ? {
            orchestrationService: deepStub({
              sessionQueries: orchestration!.sessionQueries,
              readableEngineStartWaits:
                orchestration!.readableEngineStartWaits.bind(orchestration),
              canUserReadSession:
                orchestration!.canUserReadSession.bind(orchestration),
              canUserMutateSession:
                orchestration!.canUserMutateSession.bind(orchestration),
              canUserEndSession:
                orchestration!.canUserEndSession.bind(orchestration),
              ownerWritesInSomebodyElses:
                orchestration!.ownerWritesInSomebodyElses.bind(orchestration),
              // The agent chat route's write check (the change rule).
              conversationWriteAccess:
                orchestration!.conversationWriteAccess.bind(orchestration),
              isReadOnlyAttachedSession:
                orchestration!.isReadOnlyAttachedSession.bind(orchestration),
              readSessionEventWindow:
                orchestration!.readSessionEventWindow.bind(orchestration),
              ...(orchestrationExtras.extraOwners
                ? {
                    readSessionMessages:
                      orchestration!.readSessionMessages.bind(orchestration),
                    listAgentRuns:
                      orchestration!.listAgentRuns.bind(orchestration),
                    inspectAttentionRequest:
                      orchestration!.inspectAttentionRequest.bind(
                        orchestration,
                      ),
                  }
                : {}),
              canUserReadConversation:
                orchestration!.canUserReadConversation.bind(orchestration),
              ...(orchestrationExtras.stationControlCallers
                ? {
                    resolveSessionActingPrincipal:
                      orchestration!.resolveSessionActingPrincipal.bind(
                        orchestration,
                      ),
                    stationControlOwnTaskGrant:
                      orchestration!.stationControlOwnTaskGrant.bind(
                        orchestration,
                      ),
                    firstStartedMetadataOfThread:
                      orchestration!.firstStartedMetadataOfThread.bind(
                        orchestration,
                      ),
                    // Knowledge reads ask whether a caller is a delegated
                    // child; the stub's default would answer undefined.
                    sessionDispatchFacts:
                      orchestration!.sessionDispatchFacts.bind(orchestration),
                  }
                : {}),
              listSessions: orchestration!.listSessions.bind(orchestration),
              attachmentCandidateOwnerIds:
                orchestration!.attachmentCandidateOwnerIds.bind(orchestration),
              readableSessionOwnerIds:
                orchestration!.readableSessionOwnerIds.bind(orchestration),
              readUsageReceiptExport:
                orchestration!.readUsageReceiptExport.bind(orchestration),
              usageExportOwnerIds:
                orchestration!.usageExportOwnerIds.bind(orchestration),
              ...(orchestrationExtras.flowReads
                ? {
                    listSessionReadModel:
                      orchestration!.listSessionReadModel.bind(orchestration),
                    readSessionFlowRun: async (
                      threadId: string,
                      authority: never,
                    ) => {
                      orchestrationExtras.flowReads!.push({
                        threadId,
                        readable: orchestration!.canUserReadSession(
                          threadId,
                          authority,
                        ),
                      });
                      return null;
                    },
                  }
                : {}),
            }),
          }
        : {}),
      taskGraphService: taskGraph ?? {
        ...routeTaskGraphStub(),
        readTaskView: (id: string) => (id === task.id ? task : null),
        listKeptDeclaredPullRequestsForSessions: () => [],
      },
      projectService: membershipProjects ?? {
        listProjects: () => [{ id: task.projectId, slug: 'project' }],
        ...(taskReferences ? { getProject: () => project } : {}),
      },
      environmentSecurityService: environmentSecurityServiceFor(pairing),
      ...(orchestrationExtras.taskDispatcher
        ? { taskDispatcher: orchestrationExtras.taskDispatcher }
        : {}),
    });
    const agent = orchestrationExtras.chatAgent;
    if (agent) {
      const files = context.memoryAdapters.get(agent.id);
      if (!files) throw new Error('The chat Agent needs a file store');
      const runtime = createChatRuntimeFixture(roomHomeDir, files, {
        activeAgents: new Map([[agent.id, agent]]),
        memoryAdapters: context.memoryAdapters,
      });
      const chatContext = deepStub({ ...context, ...runtime });
      Reflect.set(context, 'buildRuntimeContext', () => chatContext);
    } else {
      Reflect.set(context, 'buildRuntimeContext', () => context);
    }
    const result = configureRuntimeRoutesProduction(
      context as unknown as Parameters<
        typeof configureRuntimeRoutesProduction
      >[0],
    );
    // Task rooms own a separate history worker. Join both rooms before the
    // stores and temp directories go, even if kit initialization fails.
    // Some callers close the Task room early, before closing their store.
    const taskRoom = result.projectTaskRoomRuntime!;
    let closing: ReturnType<typeof taskRoom.close> | undefined;
    const closeTaskRoom = () => (closing ??= taskRoom.close());
    cleanup.unshift(
      async () => {
        expect((await closeTaskRoom()).kind).toBe('closed');
      },
      () => result.projectRoomRuntime.close(),
    );
    await result.kitLifecycleReady;
    return {
      app,
      store,
      memoryAdapters: context.memoryAdapters,
      membership,
      membershipProjects,
      membershipStorage,
      roomHomeDir,
      localAccounts,
      sharedProject,
      privateProject,
      applicationSessions,
      roomRuntime: { close: closeTaskRoom },
      pairing,
      paired,
      referenceTask,
      taskGraph,
      knowledgeProvider,
      featurePreviews,
      orchestration,
    };
  }

  test('tracker reads and account changes use the signed-in operator at the Project routes', async () => {
    const { app, featurePreviews, roomHomeDir } = await setup('operator', true);
    const key = vi.spyOn(trackerAccount, 'trackerKey').mockResolvedValue({
      read: async () => null,
      write: vi.fn(),
      remove: vi.fn(),
    });
    const call = (op: 'account' | 'disconnect') =>
      app.request(
        '/api/projects/project-1/work-items/tracker' +
          (op === 'account' ? '' : '/account'),
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${OPERATOR_SECRET}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ provider: 'linear', op }),
        },
        REMOTE_TAILNET_ENV,
      );
    expect((await call('account')).status).toBe(404);
    expect(key).not.toHaveBeenCalled();
    await featurePreviews.setEnabled('tracker-issues', true);
    for (const op of ['account', 'disconnect'] as const) {
      const response = await call(op);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(key).toHaveBeenLastCalledWith(
        JSON.stringify([
          roomHomeDir,
          LOCAL_OPERATOR_PRINCIPAL_ID,
          task.projectId,
          task.createdAt,
          'linear',
        ]),
      );
    }
    expect(key).toHaveBeenCalledTimes(2);
  });

  // RD-2: the phone is the operator's, so it reads the operator's personal
  // account: its own device-era history and its requester's, never the OS
  // alias's row.
  test('Task answer pins use the same verified device owner as exact answer reads', async () => {
    const { app, paired, referenceTask } = await setup(
      'device',
      true,
      undefined,
      false,
      false,
      { personalSharing: true },
    );
    const headers = {
      Authorization: `Bearer ${paired.credential}`,
      'Content-Type': 'application/json',
    };
    for (const [sessionId, expected] of [
      ['device-owned', 201],
      ['alias-owned', 404],
      ['whois-owned', 201],
    ] as const) {
      const answer = await app.request(
        `/api/orchestration/sessions/${sessionId}/turns/${sessionId}:turn`,
        { headers },
        REMOTE_TAILNET_ENV,
      );
      expect(answer.status, JSON.stringify(await answer.json())).toBe(
        expected === 201 ? 200 : 404,
      );
      const response = await app.request(
        `/api/tasks/${referenceTask!.id}/references`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            kind: 'turn',
            sessionId,
            turnId: `${sessionId}:turn`,
          }),
        },
        REMOTE_TAILNET_ENV,
      );
      expect(response.status, JSON.stringify(await response.json())).toBe(
        expected,
      );
    }
  });

  /** From which device each change of a field came. Nothing answers with it. */
  const devicesOf = (store: EventStore, field: string) =>
    (Reflect.get(store, 'db') as DatabaseSync)
      .prepare(
        `SELECT d.device_id FROM recorded_changes c
           LEFT JOIN recorded_change_devices d ON d.seq = c.seq
          WHERE c.what = ? AND c.event = 'begun' ORDER BY c.seq`,
      )
      .all(JSON.stringify([field]))
      .map((row) => (row as { device_id: string | null }).device_id);

  test('a change to a Task is recorded for the sign-in that made it, and read back by the one who may', async () => {
    const { app, paired, referenceTask, store } = await setup('device', true);
    const rename = (credential: string, title: string, extra = {}) =>
      app.request(
        `/api/tasks/${referenceTask!.id}/title`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${credential}`,
            ...extra,
          },
          body: JSON.stringify({
            title,
            expectedCreatedAt: referenceTask!.createdAt,
          }),
        },
        REMOTE_TAILNET_ENV,
      );
    for (const [credential, title] of [
      [paired.credential, 'From the phone'],
      [OPERATOR_SECRET, 'From the desk'],
    ] as const) {
      const response = await rename(credential, title);
      expect(response.status, await response.text()).toBe(200);
    }
    const record = store.recordedChangesStore();
    // RD-2: the operator's own phone is the operator, not somebody beside them.
    const owner = record.person(LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(owner).toBeDefined();
    expect(record.person(`human:device:${paired.device.id}`)).toBeUndefined();
    expect(
      record
        .chain({ task: referenceTask! })
        .filter(({ what }) => what.length === 1 && what[0] === 'title')
        .map(({ person }) => person),
    ).toEqual([owner, owner]);

    const history = await app.request(
      `/api/tasks/${referenceTask!.id}/history?taskCreatedAt=${encodeURIComponent(referenceTask!.createdAt)}`,
      { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
      REMOTE_TAILNET_ENV,
    );
    const text = await history.text();
    expect(history.status, text).toBe(200);
    expect(JSON.parse(text).data.entries[0]).toMatchObject({
      by: { kind: 'person', you: true },
      texts: [
        { field: 'title', before: 'From the phone', after: 'From the desk' },
      ],
    });
    // Whose phone it is is known here, and never told.
    expect(text).not.toMatch(/owner@github|human:/);
    // The same person, and yet two devices: the desk is the computer itself.
    expect(devicesOf(store, 'title')).toEqual([paired.device.id, null]);
    expect(text).not.toContain(paired.device.id);

    // It goes with the record of the phone, once that is deleted.
    const device = `/api/pairing/devices/${paired.device.id}`;
    for (const path of [device, `${device}/record`]) {
      const removed = await app.request(
        path,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${OPERATOR_SECRET}` },
        },
        REMOTE_TAILNET_ENV,
      );
      expect(removed.status, `${path}: ${await removed.text()}`).toBe(200);
    }
    expect(devicesOf(store, 'title')).toEqual([null, null]);
  });

  test("a guest who signs in on the owner's browser changes nothing there, and the browser stays the owner's", async () => {
    const issuer = 'urn:station:record-test';
    const account = (subject: string) => ({
      subject,
      email: `${subject}@example.test`,
      principal: deploymentAccountPrincipal(issuer, subject, subject),
    });
    const guest = account('guest');
    const other = account('other');
    const service = new DeploymentAuthenticationService({
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer,
      displayName: 'Fixture accounts',
      sessionCookies: ['test_account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      authenticate: async (request: Request) => {
        const who = [guest, other].find(({ subject }) =>
          request.headers.get('cookie')?.includes(`test_account=${subject}`),
        )!;
        return {
          kind: 'authenticated',
          session: {
            subject: who.subject,
            displayName: who.subject,
            sessionId: `session-${who.subject}`,
            authenticatedAt: new Date(Date.now() - 1000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            contacts: [
              {
                kind: 'email',
                value: who.email,
                verifiedAt: new Date().toISOString(),
              },
            ],
          },
        };
      },
      handle: async () => new Response(null, { status: 204 }),
    });
    const h = await setup(
      'device',
      false,
      { service, publicOrigin: 'https://station.example.test' },
      true,
    );
    const owner = {
      current: async () => ({
        principal: humanPrincipal('fixture', 'operator', 'Operator'),
        verifiedEmails: [],
      }),
      operator: async () => {},
    };
    const membership = h.membership!.service;
    const shared = h.sharedProject!;
    const { scope } = await membership.enable(shared.slug, shared.id, owner);
    for (const { email, principal } of [guest, other]) {
      const offer = await membership.invite(
        scope,
        {
          email,
          role: 'contributor',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
        owner,
      );
      await membership.accept(offer.token, {
        ...owner,
        current: async () => ({ principal, verifiedEmails: [email] }),
      });
    }
    // The guest's own device, tied to their account when it was paired.
    const offer = h.pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    const asked = h.pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: "The guest's phone",
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'guest@github' },
      requireAccountBinding: true,
      accountCandidate: { issuer, subject: 'guest', displayName: 'guest' },
      accountCandidateSessionId: 'session-guest',
    });
    h.pairing.confirmRequest(
      asked.requestId,
      operatorApproval,
      { principalId: guest.principal.id, kind: 'account' },
      { matchNumber: asked.matchNumber, mayDeny: true },
    );
    const guestPhone = h.pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: asked.requestId,
    });

    const task = await h.taskGraph!.by(TEST_AUTHOR).createTask({
      projectId: shared.id,
      title: 'Berths',
    });
    const rename = (
      credential: string,
      as: string | undefined,
      title: string,
    ) =>
      h.app.request(
        `/api/tasks/${task.id}/title`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${credential}`,
            ...(as ? { Cookie: `test_account=${as}` } : {}),
          },
          body: JSON.stringify({ title, expectedCreatedAt: task.createdAt }),
        },
        REMOTE_TAILNET_ENV,
      );
    const record = h.store.recordedChangesStore();
    const people = () =>
      record
        .chain({ task })
        .filter(({ what }) => what.length === 1 && what[0] === 'title')
        .map(({ person }) => person);
    const browser = `human:device:${h.paired.device.id}`;

    const first = await rename(h.paired.credential, undefined, 'By the owner');
    expect(first.status, await first.text()).toBe(200);
    // RD-2: the browser is the owner's, so the change is the owner's own.
    const ownersNumber = record.person(LOCAL_OPERATOR_PRINCIPAL_ID)!;
    expect(ownersNumber).toBeDefined();
    expect(people()).toEqual([ownersNumber]);
    // Beside a guest's account the browser is nobody's proof for the owner:
    // it changes nothing, and the entry from before stays the owner's.
    const second = await rename(h.paired.credential, 'guest', 'By the guest');
    expect(second.status).toBe(403);
    expect(await second.json()).toMatchObject({ code: 'station_owner_only' });
    expect(people()).toEqual([ownersNumber]);
    expect(record.person(guest.principal.id)).toBeUndefined();
    expect(devicesOf(h.store, 'title')).toEqual([h.paired.device.id]);
    expect(record.person(browser)).toBeUndefined();

    // Somebody else on the guest's own phone is refused, and leaves no trace.
    // A device that is somebody's: `request-change-author.test.ts`.
    const stranger = await rename(guestPhone.credential, 'other', 'By nobody');
    expect(stranger.status).toBe(401);
    expect(people()).toHaveLength(1);
    expect(record.person(other.principal.id)).toBeUndefined();
  });

  test.each(['device', 'whois', 'home', 'operator'] as const)(
    'search and exact open use actual %s ingress ownership, not the OS alias',
    async (mode) => {
      const { app, paired } = await setup(
        mode,
        false,
        undefined,
        false,
        false,
        { extraOwners: [['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID]] },
      );
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mode === 'operator' ? OPERATOR_SECRET : paired.credential}`,
        ...(mode === 'whois'
          ? {
              [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                JSON.stringify({
                  provider: 'tailscale-serve',
                  login: 'owner@github',
                }),
              ).toString('base64url'),
              [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            }
          : {}),
      };
      const environment =
        mode === 'whois' ? LOOPBACK_SERVE_PROXY_ENV : REMOTE_TAILNET_ENV;
      const response = await app.request(
        '/api/search',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ version: UNIFIED_SEARCH_V1, query: 'cobalt' }),
        },
        environment,
      );
      const body = (await response.json()) as any;
      expect(response.status, JSON.stringify(body)).toBe(200);
      // The operator's principal owns `operator-owned` whether or not the
      // request also holds the Station home, and (RD-2) from the operator's
      // own paired phone too; the `whois` phone belongs to `owner@github`,
      // who owns `whois-owned`. Nobody reads `alias-owned`.
      const expected = mode === 'whois' ? 'whois-owned' : 'operator-owned';
      // The source states ride in the failure message: a provider that timed
      // out or a read the attachment gate refused answers 200 with an empty
      // list, which reads exactly like a wrong owner filter (station#1707).
      expect(
        body.data.results.map((row: any) => row.scope.sessionId),
        JSON.stringify(body.data.sources),
      ).toEqual([expected]);
      const opened = await app.request(
        '/api/search/resolve-open',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            kind: 'session-message',
            sessionId: expected,
            matchedEventId: `${expected}:exact`,
          }),
        },
        environment,
      );
      expect(await opened.json()).toMatchObject({
        data: {
          state: 'resolved',
          target: {
            sessionId: expected,
            matchedEventId: `${expected}:exact`,
          },
        },
      });
      // The alias-owned row is invisible to every caller, including the
      // home-possession operator that the removed OS-alias bridge admitted.
      const aliasOpen = await app.request(
        '/api/search/resolve-open',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            kind: 'session-message',
            sessionId: 'alias-owned',
            matchedEventId: 'alias-owned:exact',
          }),
        },
        environment,
      );
      expect(await aliasOpen.json()).toMatchObject({
        data: { state: 'not-found' },
      });
    },
  );

  test('search scopes Tasks to a real account member and makes hidden ids, slugs and opens indistinguishable', async () => {
    const issuer = 'urn:station:search-test';
    const subject = 'member-search-fixture';
    const email = 'member@example.test';
    const principal = deploymentAccountPrincipal(issuer, subject, 'Member');
    const service = new DeploymentAuthenticationService({
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer,
      displayName: 'Fixture accounts',
      sessionCookies: ['test_account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      authenticate: async () => ({
        kind: 'authenticated',
        session: {
          subject,
          displayName: 'Member',
          sessionId: 'session-one',
          authenticatedAt: new Date(Date.now() - 1000).toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          contacts: [
            {
              kind: 'email',
              value: email,
              verifiedAt: new Date().toISOString(),
            },
          ],
        },
      }),
      handle: async () => new Response(null, { status: 204 }),
    });
    const h = await setup(
      'device',
      false,
      { service, publicOrigin: 'https://station.example.test' },
      true,
    );
    const membership = h.membership!.service;
    try {
      const shared = h.sharedProject!;
      const hidden = h.privateProject!;
      const owner = {
        current: async () => ({
          principal: humanPrincipal('fixture', 'operator', 'Operator'),
          verifiedEmails: [],
        }),
        operator: async () => {},
      };
      const admission = await membership.enable(shared.slug, shared.id, owner);
      const offer = await membership.invite(
        admission.scope,
        {
          email,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
        owner,
      );
      await membership.accept(offer.token, {
        ...owner,
        current: async () => ({ principal, verifiedEmails: [email] }),
      });
      const sharedTask = await h.taskGraph!.by(TEST_AUTHOR).createTask({
        projectId: shared.id,
        title: 'cobalt release shared',
      });
      h.membership!.sharedTasks.share({
        scope: admission.scope,
        taskId: sharedTask.id,
        taskCreatedAt: sharedTask.createdAt,
        sharedBy: 'operator',
      });
      // In the Project they share, and never shared with anybody.
      const unsharedTask = await h.taskGraph!.by(TEST_AUTHOR).createTask({
        projectId: shared.id,
        title: 'cobalt release draft',
        description: 'cobalt release notes',
      });
      const hiddenTask = await h.taskGraph!.by(TEST_AUTHOR).createTask({
        projectId: hidden.slug,
        title: 'cobalt release private',
      });
      const call = (
        body: unknown,
        suffix = '',
        headers = {
          Authorization: `Bearer ${h.paired.credential}`,
          Cookie: 'test_account=present',
        },
      ) =>
        h.app.request(
          `/api/search${suffix}`,
          {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', ...headers },
          },
          REMOTE_TAILNET_ENV,
        );
      const request = {
        version: UNIFIED_SEARCH_V1,
        query: 'cobalt release',
        filters: { kinds: ['task'] },
      };
      const responses = await Promise.all(
        [hidden.id, hidden.slug, 'missing'].map((projectId) =>
          call({ ...request, filters: { ...request.filters, projectId } }),
        ),
      );
      const refusals = await Promise.all(
        responses.map(async (reply) => ({
          status: reply.status,
          headers: [...reply.headers],
          body: await reply.text(),
        })),
      );
      expect(refusals[0]).toEqual(refusals[1]);
      expect(refusals[0]).toEqual(refusals[2]);
      expect(refusals[0]).toMatchObject({
        status: 400,
        body: '{"success":false,"error":"Unknown project","code":"project_not_found"}',
      });
      const searched = await call(request);
      const result = await responseData<{ results: Array<{ id: string }> }>(
        searched,
      );
      expect(result.results.map(({ id }) => id)).toEqual([sharedTask.id]);

      const locate = (projectId: string, taskId: string) =>
        call({ kind: 'task', projectId, taskId }, '/resolve-open');
      const missing = await locate(shared.id, 'missing-task');
      const privateTask = await locate(hidden.slug, hiddenTask.id);
      const refusal = await missing.text();
      expect(await privateTask.text()).toBe(refusal);
      expect(await (await locate(shared.id, unsharedTask.id)).text()).toBe(
        refusal,
      );
      expect(
        await (await locate(shared.id, sharedTask.id)).json(),
      ).toMatchObject({ data: { state: 'resolved' } });

      const authenticate = service.authenticate.bind(service);
      const resolveOwnerless = vi
        .spyOn(service, 'authenticate')
        .mockImplementation((candidate) => {
          // The bounded HTTP ingress replaces body-bearing Requests. Bind the
          // post-ingress Request as the Station Control guard would.
          bindStationControlRequestAuthority(candidate, {
            kind: 'caller',
            caller: {
              sessionId: 'ownerless-search-session',
              assurance: 'bound',
            },
            boundOperator: false,
          });
          return authenticate(candidate);
        });
      try {
        const noOwner = await call(request, '', {
          Authorization: `Bearer ${h.paired.credential}`,
          Cookie: '',
        });
        expect(await noOwner.json()).toMatchObject({
          data: { results: [], sources: [{ state: 'available' }] },
        });
      } finally {
        resolveOwnerless.mockRestore();
      }

      const readAdmissions =
        membership.readableProjectAdmissions.bind(membership);
      const revokeDuringSearch = vi
        .spyOn(membership, 'readableProjectAdmissions')
        .mockImplementationOnce(async (authority) => {
          const prior = await readAdmissions(authority);
          await membership.changeMember(
            admission.scope,
            principal.id,
            1,
            { status: 'revoked', role: 'viewer' },
            owner,
          );
          return prior;
        });
      try {
        const revoked = await call({
          ...request,
          filters: { ...request.filters, projectId: shared.slug },
        });
        expect(revoked.status).toBe(400);
        expect(await revoked.text()).toBe(refusals[0]?.body);
      } finally {
        revokeDuringSearch.mockRestore();
      }
      const noAdmissions = await call(request);
      expect(await noAdmissions.json()).toMatchObject({
        data: { results: [], sources: [{ state: 'available' }] },
      });
    } finally {
      h.membership?.close();
      await h.roomRuntime.close();
    }
  });

  test('the paired operator can cancel and retry on the tailnet while an agent is refused', async () => {
    const h = await setup('device', false, undefined, true, false, {
      ownerDeviceStanding: true,
    });
    const id = randomUUID();
    const place = realpathSync(makeTempDir('clone-place-'));
    const attempt = (number: number) =>
      join(place, `.station-clone-${id}-${number}`);
    // Somebody's own folder that has just the name the next attempt would take.
    mkdirSync(attempt(2));
    writeFileSync(join(attempt(2), 'notes'), 'theirs');
    const folder = join(h.roomHomeDir, 'repository-acquisitions', id);
    const checkoutPath = join(folder, 'checkout-1');
    mkdirSync(checkoutPath, { recursive: true });
    writeFileSync(
      join(folder, 'operation.json'),
      JSON.stringify({
        schemaVersion: 1,
        request: {
          requestId: id,
          sourceUrl: join(h.roomHomeDir, 'missing-mirror'),
          parentDirectory: place,
        },
        phase: 'failed',
        attempt: 1,
        checkoutPath,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    const control = (action: string, headers: Record<string, string>) =>
      h.app.request(
        `/api/projects/repository-acquisitions/${id}/${action}`,
        { method: 'POST', headers },
        REMOTE_TAILNET_ENV,
      );
    const cancel = vi.spyOn(RepositoryAcquisitionService.prototype, 'cancel');
    const acquire = vi.spyOn(RepositoryAcquisitionService.prototype, 'acquire');
    try {
      expect(h.pairing.deviceHasOwnerStanding(h.paired.device.id)).toBe(true);
      for (const action of ['cancel', 'retry']) {
        const refused = await control(action, {
          Authorization: `Bearer ${OPERATOR_SECRET}`,
          [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
        });
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({
          code: 'repository_operator_required',
        });
      }
      expect(cancel).not.toHaveBeenCalled();
      expect(acquire).not.toHaveBeenCalled();
      expect(existsSync(checkoutPath)).toBe(true);

      const operator = { Authorization: `Bearer ${h.paired.credential}` };
      const retried = await control('retry', operator);
      expect(retried.status, await retried.clone().text()).toBe(200);
      expect(await retried.json()).toMatchObject({
        data: { phase: 'failed', attempt: 3, checkoutPath: attempt(3) },
      });
      // A clone that failed leaves nothing where people look.
      expect(readdirSync(place)).toEqual([basename(attempt(2))]);

      // One that Station couldn't remove then goes when it is canceled.
      mkdirSync(attempt(3));
      writeFileSync(join(attempt(3), 'partial'), 'fixture');
      const cancelled = await control('cancel', operator);
      expect(cancelled.status, await cancelled.clone().text()).toBe(200);
      expect(await cancelled.json()).toMatchObject({
        data: { phase: 'cancelled', attempt: 3 },
      });
      expect(readdirSync(place)).toEqual([basename(attempt(2))]);
      expect(readFileSync(join(attempt(2), 'notes'), 'utf8')).toBe('theirs');
    } finally {
      cancel.mockRestore();
      acquire.mockRestore();
      h.membership?.close();
      await h.roomRuntime.close();
    }
  });

  test('bounded chunked search and open preserve the authenticated Request and cancel over-limit input', async () => {
    // RD-2: the phone is the operator's and finds the operator's chat.
    const { app, paired } = await setup(
      'device',
      false,
      undefined,
      false,
      false,
      { extraOwners: [['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID]] },
    );
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${paired.credential}`,
    };
    for (const [path, body] of [
      ['/api/search', { version: UNIFIED_SEARCH_V1, query: 'cobalt' }],
      [
        '/api/search/resolve-open',
        {
          kind: 'session-message',
          sessionId: 'operator-owned',
          matchedEventId: 'operator-owned:exact',
        },
      ],
    ] as const) {
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, 8));
          controller.enqueue(bytes.slice(8));
          controller.close();
        },
      });
      const response = await app.request(
        path,
        {
          method: 'POST',
          headers,
          body: stream,
          duplex: 'half',
        } as RequestInit,
        REMOTE_TAILNET_ENV,
      );
      expect(response.status).toBe(200);
      const wire = (await response.json()) as any;
      expect(
        path.endsWith('resolve-open')
          ? wire.data.state
          : wire.data.results[0].scope.sessionId,
      ).toBe(path.endsWith('resolve-open') ? 'resolved' : 'operator-owned');
      const cancel = vi.fn();
      const oversized = new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(13 * 1024));
        },
        cancel,
      });
      const refused = await app.request(
        path,
        {
          method: 'POST',
          headers,
          body: oversized,
          duplex: 'half',
        } as RequestInit,
        REMOTE_TAILNET_ENV,
      );
      expect(refused.status).toBe(413);
      expect(cancel).toHaveBeenCalledOnce();
    }
  });

  test('portable execution-root mutation is bounded before its route reads an oversized body', async () => {
    const { app } = await setup('device');
    const cancel = vi.fn();
    const oversized = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(256 * 1024));
      },
      cancel,
    });
    const response = await app.request(
      '/api/projects/example/identity/execution-root',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OPERATOR_SECRET}`,
        },
        body: oversized,
        duplex: 'half',
      } as RequestInit,
      REMOTE_TAILNET_ENV,
    );
    expect(response.status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
  });

  test('explicit operator pairing binds two devices to one person through real HTTP authorization and refuses conflicting identity', async () => {
    const { app, store, roomRuntime, pairing } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');
    const credentials: string[] = [];
    try {
      for (const name of ['Laptop', 'Phone']) {
        const offer = pairing.createOffer({
          endpoint: 'https://station.example.test',
          scope: pairingScopePresetString('standard'),
        });
        const pending = pairing.requestPairing({
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: name,
          requesterPosition: 'off-box',
          source: 'tailnet',
          requester: {
            provider: 'tailscale-serve',
            login: 'collaborator@example.test',
          },
        });
        const approval = await app.request(
          `/api/pairing/requests/${pending.requestId}/confirm`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${OPERATOR_SECRET}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              bindVerifiedIdentity: true,
              matchNumber: pending.matchNumber,
            }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(approval.status, await approval.text()).toBe(200);
        const paired = pairing.exchange({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        });
        credentials.push(paired.credential);
        const response = await app.request(
          '/api/orchestration/attachment-staging/prepare',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${paired.credential}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              ...ATTACHMENT_DESCRIPTOR,
              clientAttachmentId: `attachment-${name}`,
            }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(response.status, await response.text()).toBe(200);
      }
      expect(prepareSpy.mock.calls.map(([owner]) => owner.principalId)).toEqual(
        [
          'human:tailscale-serve:collaborator@example.test',
          'human:tailscale-serve:collaborator@example.test',
        ],
      );
      prepareSpy.mockClear();
      const conflict = await app.request(
        '/api/orchestration/attachment-staging/prepare',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credentials[0]}`,
            'Content-Type': 'application/json',
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
              JSON.stringify({
                provider: 'tailscale-serve',
                login: 'different@example.test',
              }),
            ).toString('base64url'),
          },
          body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
        },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      expect(conflict.status).toBe(400);
      expect(prepareSpy).not.toHaveBeenCalled();
      const device = pairing.identifyDevice(credentials[0]!)!;
      pairing.revokeDevice(device.id, 'operator-credential');
      const revoked = await app.request(
        '/api/orchestration/attachment-staging/prepare',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credentials[0]}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
        },
        REMOTE_TAILNET_ENV,
      );
      expect(revoked.status).toBe(401);
      expect(
        pairing.identifyDevice(credentials[1]!)?.principalBinding?.subject,
      ).toBe('collaborator@example.test');
    } finally {
      await roomRuntime.close();
      store.close();
    }
  });

  // The owner at the computer is the operator, whatever account cookie the
  // browser also sends: none, a valid one of someone's, one that expired or
  // was signed out elsewhere, or one its provider can't be asked about. One
  // address from each place that asked the
  // account by itself.
  test('the owner at the computer gets the same answer with no account, a valid one, an ended one, or one nobody can check alongside', async () => {
    const issuer = 'urn:station:owner-account-test';
    const service = new DeploymentAuthenticationService({
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer,
      displayName: 'Fixture accounts',
      sessionCookies: ['test_account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      authenticate: async (request) => {
        const cookie = request.headers.get('cookie') ?? '';
        if (cookie.includes('test_account=expired'))
          return { kind: 'invalid', reason: 'expired' };
        if (cookie.includes('test_account=revoked'))
          return { kind: 'invalid', reason: 'revoked' };
        if (cookie.includes('test_account=silent'))
          throw new Error('The sign-in service does not answer.');
        return {
          kind: 'authenticated',
          session: {
            subject: 'someone-signed-in',
            displayName: 'Someone',
            sessionId: 'session-one',
            authenticatedAt: new Date(Date.now() - 1000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            contacts: [],
          },
        };
      },
      handle: async () => new Response(null, { status: 204 }),
    });
    const h = await setup(
      'operator',
      true,
      { service, publicOrigin: 'https://station.example.test' },
      true,
    );
    const addresses = [
      '/api/auth/authority',
      `/api/tasks/${task.id}/children`,
      '/api/operator/telemetry-companion/product-incidents/group-1/links',
      '/api/projects',
    ];
    const answer = async (path: string, cookie?: string) => {
      const response = await h.app.request(
        path,
        {
          headers: {
            Authorization: `Bearer ${OPERATOR_SECRET}`,
            ...(cookie ? { Cookie: `test_account=${cookie}` } : {}),
          },
        },
        REMOTE_TAILNET_ENV,
      );
      const text = await response.text();
      return {
        status: response.status,
        principal:
          path === '/api/auth/authority'
            ? (JSON.parse(text) as { principal?: { id?: string } }).principal
                ?.id
            : undefined,
      };
    };
    for (const path of addresses) {
      const without = await answer(path);
      expect([path, without.status]).not.toEqual([path, 401]);
      for (const cookie of ['valid', 'expired', 'revoked', 'silent']) {
        expect([path, cookie, await answer(path, cookie)]).toEqual([
          path,
          cookie,
          without,
        ]);
      }
    }
    expect((await answer('/api/auth/authority', 'valid')).principal).toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    // Anybody else waits for the sign-in service, also when they send
    // something that only looks like the operator's session.
    for (const cookie of [
      'test_account=silent',
      `test_account=silent; ${OPERATOR_SESSION_COOKIE}=made-up`,
    ]) {
      const refused = await h.app.request(
        '/api/projects',
        {
          headers: {
            Authorization: `Bearer ${h.paired.credential}`,
            Cookie: cookie,
          },
        },
        REMOTE_TAILNET_ENV,
      );
      expect([cookie, refused.status]).toEqual([cookie, 503]);
    }
    // The account's own page still reads the account, so the owner sees it
    // and can sign it out.
    const page = await h.app.request(
      '/api/account-auth/session',
      {
        headers: {
          Authorization: `Bearer ${OPERATOR_SECRET}`,
          Cookie: 'test_account=valid',
        },
      },
      REMOTE_TAILNET_ENV,
    );
    expect(page.status).toBe(200);
    expect(
      ((await page.json()) as { data: { issuer: string } }).data.issuer,
    ).toBe(issuer);
  });

  async function responseData<T>(response: Response): Promise<T> {
    return ((await response.json()) as { data: T }).data;
  }

  test('a cookie-free SDK session reaches the real principal owner, rejects replay and survives renewal only while its source remains active', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = await setup(undefined, false, undefined, true, true);
    let producer: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cancelled = vi.fn();
    const streamPath = '/api/orchestration/account-session-stream';
    const expiryPath = '/api/orchestration/account-expiry-result';
    h.app.get(expiryPath, () => {
      const later = Date.now() + 16 * 60_000;
      vi.setSystemTime(later);
      return Response.json({ secret: 'private-result-after-expiry' });
    });
    h.app.get(
      streamPath,
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              producer = controller;
              controller.enqueue(new TextEncoder().encode('first'));
            },
            cancel: cancelled,
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    );
    const origin = 'http://localhost:4321';
    const request = (
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) =>
      h.app.request(
        `${origin}${path}`,
        {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            ...headers,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        REMOTE_TAILNET_ENV,
      );
    try {
      const operator = { Authorization: `Bearer ${OPERATOR_SECRET}` };
      const view = await responseData<ProjectAccessAdministrationView>(
        await request(
          '/api/projects/example/access/enable',
          { localProjectId: h.sharedProject!.id },
          operator,
        ),
      );
      const operatorProject = await request(
        '/api/projects/example',
        undefined,
        operator,
      );
      expect(operatorProject.status).toBe(200);
      expect(JSON.stringify(await operatorProject.json())).toContain(
        'private-provider-marker',
      );
      const offer = await responseData<{ token: string }>(
        await request(
          '/api/projects/example/access/invitations',
          {
            scope: view.scope,
            email: null,
            role: 'viewer',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          operator,
        ),
      );
      const user = {
        username: 'channel-user',
        password: 'Cookie free fixture password 12345',
      };
      const registration = await request(
        '/api/account-auth/sign-up/username',
        user,
        { 'x-station-invitation': offer.token },
      );
      expect(registration.status, await registration.clone().text()).toBe(200);
      const outgoing: Headers[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          outgoing.push(headers);
          const response = await h.app.request(url, init, REMOTE_TAILNET_ENV);
          expect(response.headers.getSetCookie()).toEqual([]);
          return response;
        }),
      );
      const key = await createApplicationSessionKey();
      const onDeviceUnauthorized = vi.fn();
      const onAccountUnauthorized = vi.fn();
      setClientCredentialResolver(() => ({
        credential: h.paired.credential,
        origin,
        onUnauthorized: onDeviceUnauthorized,
        onAccountUnauthorized,
      }));
      expect(key.privateKey.extractable).toBe(false);
      await expect(
        crypto.subtle.exportKey('jwk', key.privateKey),
      ).rejects.toThrow();
      const client = new ApplicationSessionClient(
        origin,
        'environment-local',
        origin,
        {},
        key,
      );
      const session = await client.establish(user);
      expect(session.deviceId).toBe(h.paired.device.id);
      expect(session.principal.id).toMatch(/^human:deployment:/);
      expect(outgoing.every((headers) => !headers.has('Cookie'))).toBe(true);
      const acceptPath = '/api/account-auth/accept-invitation';
      const acceptedMembership = await request(
        acceptPath,
        { token: offer.token },
        {
          ...(await client.headers(session, {
            method: 'POST',
            url: origin + acceptPath,
          })),
          Authorization: `Bearer ${h.paired.credential}`,
        },
      );
      expect(
        acceptedMembership.status,
        await acceptedMembership.clone().text(),
      ).toBe(200);
      const pairingBody = {
        deviceName: 'Bound collaborator',
        requireAccountBinding: true,
        showsMatchNumber: true,
      };
      const pairingRequest = await request(
        PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
        pairingBody,
        {
          ...(await client.headers(session, {
            method: 'POST',
            url: origin + PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
          })),
          Authorization: `Bearer ${h.paired.credential}`,
        },
      );
      expect(pairingRequest.status, await pairingRequest.clone().text()).toBe(
        202,
      );
      const pending = (await pairingRequest.json()) as {
        requestId: string;
        offerId: string;
        proof: string;
        matchNumber: string;
        requireAccountBinding: true;
        accountCandidate: { issuer: string; subject: string };
      };
      expect(pending).toMatchObject({
        requireAccountBinding: true,
        accountCandidate: {
          issuer: h.localAccounts!.service.describe().issuer,
          subject: expect.any(String),
        },
      });
      const confirmed = await request(
        `/api/pairing/requests/${pending.requestId}/confirm`,
        { bindAccountIdentity: true, matchNumber: pending.matchNumber },
        operator,
      );
      expect(confirmed.status, await confirmed.clone().text()).toBe(200);
      expect(await confirmed.json()).toMatchObject({
        principalBinding: {
          kind: 'account',
          issuer: h.localAccounts!.service.describe().issuer,
          approvalId: expect.any(String),
        },
      });
      const replacement = h.pairing.exchange({
        offerId: pending.offerId,
        proof: pending.proof,
        requestId: pending.requestId,
      });
      expect(replacement.device.principalBinding).toMatchObject({
        kind: 'account',
      });
      expect(
        (
          await request('/api/projects/example', undefined, {
            Authorization: `Bearer ${replacement.credential}`,
          })
        ).status,
      ).toBe(401);
      setClientCredentialResolver(() => ({
        credential: replacement.credential,
        origin,
        onUnauthorized: onDeviceUnauthorized,
        onAccountUnauthorized,
      }));
      const boundClient = new ApplicationSessionClient(
        origin,
        'environment-local',
        origin,
        {},
        await createApplicationSessionKey(),
      );
      const boundSession = await boundClient.establish(user);
      const projectRead = async (path: string) =>
        await request(path, undefined, {
          ...(await boundClient.headers(boundSession, {
            method: 'GET',
            url: origin + path,
          })),
          Authorization: `Bearer ${replacement.credential}`,
        });
      const sharedTaskId = h.referenceTask!.id;
      expect(
        (
          await h.app.request(`${origin}/api/tasks/${sharedTaskId}/room`, {
            headers: {
              Origin: origin,
              Authorization: `Bearer ${OPERATOR_SECRET}`,
            },
          })
        ).status,
      ).toBe(200);
      const operatorHeaders = {
        Origin: origin,
        Authorization: `Bearer ${OPERATOR_SECRET}`,
        'Content-Type': 'application/json',
      };
      const messageMarker = 'explicit-shared-room-message';
      expect(
        (
          await h.app.request(
            `${origin}/api/tasks/${sharedTaskId}/room/messages`,
            {
              method: 'POST',
              headers: operatorHeaders,
              body: JSON.stringify({
                proposalId: 'shared-message-1',
                text: messageMarker,
              }),
            },
          )
        ).status,
      ).toBe(200);
      const documentMarker = 'explicit shared document';
      const planResponse = await h.app.request(
        `${origin}/api/tasks/${sharedTaskId}/room/edit-plan`,
        {
          method: 'POST',
          headers: operatorHeaders,
          body: JSON.stringify({
            intentId: 'shared-document-1',
            desiredText: documentMarker,
            selection: { anchor: 0, focus: 0 },
          }),
        },
      );
      const planEnvelope = (await planResponse.json()) as {
        data?: unknown;
      } & Record<string, unknown>;
      const plan = (planEnvelope.data ?? planEnvelope) as {
        kind: string;
        intentId: string;
        digest: string;
      };
      expect(plan.kind).toBe('planned');
      expect(
        (
          await h.app.request(
            `${origin}/api/tasks/${sharedTaskId}/room/batches`,
            {
              method: 'POST',
              headers: operatorHeaders,
              body: JSON.stringify({
                intentId: plan.intentId,
                intentDigest: plan.digest,
              }),
            },
          )
        ).status,
      ).toBe(200);
      const sharedTask = await h.app.request(
        `${origin}/api/projects/example/shared-work/${sharedTaskId}`,
        {
          method: 'PUT',
          headers: {
            Origin: origin,
            Authorization: `Bearer ${OPERATOR_SECRET}`,
          },
        },
      );
      expect(sharedTask.status, await sharedTask.clone().text()).toBe(201);
      const sharedTaskReceipt = (await sharedTask.json()) as {
        data: { shareId: string };
      };
      const operatorPublication = await h.app.request(
        `${origin}/api/projects/example/shared-work/${sharedTaskId}/publication`,
        { headers: operatorHeaders },
      );
      expect(
        operatorPublication.status,
        await operatorPublication.clone().text(),
      ).toBe(200);
      expect(await operatorPublication.json()).toMatchObject({
        data: {
          kind: 'shared',
          publication: {
            project: {
              localProjectId: expect.any(String),
            },
            task: { id: sharedTaskId },
            shareId: sharedTaskReceipt.data.shareId,
          },
        },
      });
      expect(
        (await projectRead('/api/projects/example/shared-work')).status,
      ).toBe(200);
      const sharedHistory = await projectRead(
        `/api/projects/example/shared-work/${sharedTaskId}/history`,
      );
      expect(sharedHistory.status).toBe(200);
      expect(await sharedHistory.text()).toContain(messageMarker);
      const sharedDocument = await projectRead(
        `/api/projects/example/shared-work/${sharedTaskId}/document`,
      );
      expect(sharedDocument.status).toBe(200);
      expect(await sharedDocument.text()).toContain(documentMarker);
      expect(
        (
          await projectRead(
            '/api/projects/example/shared-work/private-task/history',
          )
        ).status,
      ).toBe(404);
      const memberHistory = await projectRead(
        `/api/tasks/${sharedTaskId}/room/history`,
      );
      expect(memberHistory.status).toBe(200);
      expect(await memberHistory.json()).toMatchObject({
        success: true,
        data: {
          kind: 'available',
          records: [{ body: { kind: 'human-message', text: messageMarker } }],
        },
      });
      // #3193: the bound guest reads the publication MemberProjectPage gates
      // history and document on, and sees exactly the shared-work list's
      // summary. An unshared Task and an unknown id are one uniform 404.
      const guestList = await projectRead('/api/projects/example/shared-work');
      const [listedShare] = ((await guestList.json()) as { data: unknown[] })
        .data;
      const guestPublication = await projectRead(
        `/api/projects/example/shared-work/${sharedTaskId}/publication`,
      );
      expect(
        guestPublication.status,
        await guestPublication.clone().text(),
      ).toBe(200);
      expect(await guestPublication.json()).toEqual({
        success: true,
        data: { kind: 'shared', publication: listedShare },
      });
      expect(listedShare).toMatchObject({
        task: { id: sharedTaskId },
        shareId: sharedTaskReceipt.data.shareId,
      });
      const unsharedTask = await h.taskGraph!.by(TEST_AUTHOR).createTask({
        projectId: h.sharedProject!.id,
        title: 'Unshared answer',
      });
      const guestNotFound = async (taskId: string) => {
        const response = await projectRead(
          `/api/projects/example/shared-work/${taskId}/publication`,
        );
        return {
          status: response.status,
          headers: [...response.headers.entries()].sort(),
          body: await response.text(),
        };
      };
      const unknownPublication = await guestNotFound('no-such-task');
      expect(unknownPublication).toMatchObject({
        status: 404,
        body: JSON.stringify({
          success: false,
          error: 'Shared Task not found',
        }),
      });
      expect(await guestNotFound(unsharedTask.id)).toEqual(unknownPublication);
      expect(
        (
          await h.app.request(
            `${origin}/api/projects/example/shared-work/${sharedTaskId}`,
            {
              method: 'DELETE',
              headers: {
                Origin: origin,
                Authorization: `Bearer ${OPERATOR_SECRET}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                shareId: sharedTaskReceipt.data.shareId,
              }),
            },
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await projectRead(
            `/api/projects/example/shared-work/${sharedTaskId}/history`,
          )
        ).status,
      ).toBe(404);
      expect(await guestNotFound(sharedTaskId)).toEqual(unknownPublication);
      const shared = await projectRead('/api/projects/example');
      expect(shared.status, await shared.clone().text()).toBe(200);
      const sharedBody = await shared.json();
      expect(sharedBody).toMatchObject({
        data: {
          version: 'station.member-project/v1',
          kind: 'member-project',
          slug: 'example',
          actions: ['view'],
        },
      });
      expect(JSON.stringify(sharedBody)).not.toMatch(
        /workingDirectory|private-provider-marker|private-model-marker/,
      );
      // Execution offers (review 5, correction 4): the SAME fully
      // authenticated account-bound collaborator — project read admitted,
      // session live, device current — is still NOT a delegation receiver.
      // Shared-human authorization never satisfies the receiver authority,
      // so the contribution query refuses with the route's own 403 (an
      // entirely different sentence from the unauthenticated 401 a bare
      // account-bound bearer earns).
      const contributionQuery = await request(
        '/api/project-contributions/query',
        {
          portableProjectId: 'prj_shared',
          resourceId: 'git.example/acme/repo',
        },
        {
          ...(await boundClient.headers(boundSession, {
            method: 'POST',
            url: origin + '/api/project-contributions/query',
          })),
          Authorization: `Bearer ${replacement.credential}`,
        },
      );
      expect(
        contributionQuery.status,
        await contributionQuery.clone().text(),
      ).toBe(403);
      const guestMutationPath = '/api/projects/example/identity/execution-root';
      const guestMutation = await h.app.request(
        origin + guestMutationPath,
        {
          method: 'PUT',
          headers: {
            ...(await boundClient.headers(boundSession, {
              method: 'PUT',
              url: origin + guestMutationPath,
            })),
            Authorization: `Bearer ${replacement.credential}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            expectedIdentity: {},
            expectedLocalProjectId: h.sharedProject!.id,
            executionRoot: null,
          }),
        },
        REMOTE_TAILNET_ENV,
      );
      expect(guestMutation.status).toBe(403);
      const privateProject = await projectRead('/api/projects/private-project');
      expect(privateProject.status).toBe(404);
      expect(JSON.stringify(await privateProject.json())).not.toContain(
        'Private marker',
      );
      const catalogue = await projectRead('/api/projects');
      expect(catalogue.status, await catalogue.clone().text()).toBe(200);
      expect(await catalogue.json()).toMatchObject({
        data: [
          {
            version: 'station.member-project/v1',
            kind: 'member-project',
            slug: 'example',
            actions: ['view'],
          },
        ],
      });
      const staleDetail = await projectRead('/api/projects/example');
      expect(staleDetail.status).toBe(200);
      // #2996 admits account-bound Devices to exact Layout leaves; Project
      // membership, not the Device gate, now decides what a member reads.
      const boardLayout = (slug: string, owner?: PrincipalRef) => ({
        id: `${slug}-id`,
        slug,
        name: `${slug} marker`,
        type: 'custom' as const,
        config: { tabs: [] },
        createdAt: '2026-09-20T00:00:00.000Z',
        updatedAt: '2026-09-20T00:00:00.000Z',
        ...(owner
          ? {
              owner: { kind: 'principal' as const, principal: owner },
              subject: { kind: 'project' as const, projectSlug: 'example' },
            }
          : { projectSlug: 'example' }),
      });
      await h.membershipStorage!.createLayout(
        'example',
        boardLayout('deleted-project-board'),
      );
      const staleLayouts = await projectRead('/api/projects/example/layouts');
      // Body left unread: reading a clone would pull the guarded stream now.
      expect(staleLayouts.status).toBe(200);
      const membershipDb = new DatabaseSync(
        join(h.roomHomeDir, 'security', 'project-membership.sqlite'),
      );
      membershipDb.exec(
        `DELETE FROM project_invitations;
         DELETE FROM project_members;
         DELETE FROM shared_projects;`,
      );
      membershipDb.close();
      await h.membershipStorage!.projectRevision('example').remove();
      const replacementProject = await h.membershipProjects!.createProject({
        name: 'Replacement shared Project',
        slug: 'example',
        workingDirectory: h.roomHomeDir,
        defaultProviderId: 'replacement-private-provider',
      });
      const replacementAccess =
        await responseData<ProjectAccessAdministrationView>(
          await request(
            '/api/projects/example/access/enable',
            { localProjectId: replacementProject.id },
            operator,
          ),
        );
      const replacementOffer = await responseData<{ token: string }>(
        await request(
          '/api/projects/example/access/invitations',
          {
            scope: replacementAccess.scope,
            email: null,
            role: 'viewer',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          operator,
        ),
      );
      const replacementAcceptPath = '/api/account-auth/accept-invitation';
      const replacementAccepted = await request(
        replacementAcceptPath,
        { token: replacementOffer.token },
        {
          ...(await boundClient.headers(boundSession, {
            method: 'POST',
            url: origin + replacementAcceptPath,
          })),
          Authorization: `Bearer ${replacement.credential}`,
        },
      );
      expect(
        replacementAccepted.status,
        await replacementAccepted.clone().text(),
      ).toBe(200);
      await expect(staleDetail.text()).rejects.toThrow(
        'Project authorization ended before response delivery',
      );
      await expect(staleLayouts.text()).rejects.toThrow(
        'Project authorization ended before response delivery',
      );
      await h.membershipStorage!.createLayout(
        'example',
        boardLayout('replacement-board'),
      );
      const stranger = humanPrincipal('oidc', 'stranger-2996', 'Stranger');
      await h.membershipStorage!.createOwnedLayout(
        { kind: 'principal', principal: stranger },
        boardLayout('stranger-personal-board', stranger),
      );
      const memberLayouts = await projectRead('/api/projects/example/layouts');
      expect(memberLayouts.status, await memberLayouts.clone().text()).toBe(
        200,
      );
      const memberLayoutsText = await memberLayouts.text();
      expect(
        (JSON.parse(memberLayoutsText) as { data: { slug: string }[] }).data
          .map((layout) => layout.slug)
          .sort(),
      ).toEqual(['replacement-board', 'tasks']);
      expect(memberLayoutsText).not.toContain('deleted-project-board');
      expect(memberLayoutsText).not.toContain('stranger-personal-board');
      await h.membershipStorage!.createLayout('private-project', {
        ...boardLayout('private-board'),
        projectSlug: 'private-project',
      });
      const privateLayouts = await projectRead(
        '/api/projects/private-project/layouts',
      );
      expect(privateLayouts.status).toBe(404);
      expect(await privateLayouts.text()).not.toContain('private-board');
      setClientCredentialResolver(() => ({
        credential: h.paired.credential,
        origin,
        onUnauthorized: onDeviceUnauthorized,
        onAccountUnauthorized,
      }));
      const path = '/api/orchestration/attachment-staging/prepare';
      const proof = await client.headers(session, {
        method: 'POST',
        url: origin + path,
      });
      const headers = {
        ...proof,
        Authorization: `Bearer ${h.paired.credential}`,
      };
      const prepare = vi.spyOn(AttachmentStagingService.prototype, 'prepare');
      const accepted = await request(path, ATTACHMENT_DESCRIPTOR, headers);
      expect(accepted.status, await accepted.clone().text()).toBe(200);
      expect(prepare.mock.calls[0]![0].principalId).toBe(session.principal.id);
      expect((await request(path, ATTACHMENT_DESCRIPTOR, headers)).status).toBe(
        401,
      );
      expect(prepare).toHaveBeenCalledOnce();
      const wrongKeyClient = new ApplicationSessionClient(
        origin,
        'environment-local',
        origin,
        { credential: h.paired.credential, credentialOrigin: origin },
        await createApplicationSessionKey(),
      );
      const wrongKeyHeaders = await wrongKeyClient.headers(session, {
        method: 'POST',
        url: origin + path,
      });
      expect(
        (
          await request(path, ATTACHMENT_DESCRIPTOR, {
            ...wrongKeyHeaders,
            Authorization: `Bearer ${h.paired.credential}`,
          })
        ).status,
      ).toBe(401);
      const wrongTargetHeaders = await client.headers(session, {
        method: 'GET',
        url: `${origin}/api/projects`,
      });
      expect(
        (
          await request(path, ATTACHMENT_DESCRIPTOR, {
            ...wrongTargetHeaders,
            Authorization: `Bearer ${h.paired.credential}`,
          })
        ).status,
      ).toBe(401);
      expect(prepare).toHaveBeenCalledOnce();
      const renewed = await client.renew(session);
      expect(renewed.authorityKey).toBe(session.authorityKey);
      expect(renewed.credential).not.toBe(session.credential);
      personGate.open = true;
      const stream = await request(streamPath, undefined, {
        ...(await client.headers(renewed, {
          method: 'GET',
          url: origin + streamPath,
        })),
        Authorization: `Bearer ${h.paired.credential}`,
      });
      expect(
        stream.status,
        stream.status === 200 ? '' : await stream.text(),
      ).toBe(200);
      personGate.open = false;
      const reader = stream.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(
        'first',
      );
      producer!.enqueue(new TextEncoder().encode('must-not-be-delivered'));
      await client.revoke(renewed);
      await expect(reader.read()).rejects.toThrow(
        'Account authorization ended',
      );
      expect(cancelled).toHaveBeenCalledOnce();
      const afterLogout = await request(path, ATTACHMENT_DESCRIPTOR, {
        ...(await client.headers(session, {
          method: 'POST',
          url: origin + path,
        })),
        Authorization: `Bearer ${h.paired.credential}`,
      });
      expect(afterLogout.status).toBe(401);
      expect(
        afterLogout.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER),
      ).toBe('account');
      expect(h.pairing.verifyCredential(h.paired.credential)).toBe(true);
      await expect(client.renew(session)).rejects.toThrow();
      expect(onDeviceUnauthorized).not.toHaveBeenCalled();
      expect(onAccountUnauthorized).toHaveBeenCalledOnce();
      const fresh = await client.establish(user);
      personGate.open = true;
      const expiredResult = await request(expiryPath, undefined, {
        ...(await client.headers(fresh, {
          method: 'GET',
          url: origin + expiryPath,
        })),
        Authorization: `Bearer ${h.paired.credential}`,
      });
      expect(expiredResult.status).toBe(401);
      expect(await expiredResult.text()).not.toContain(
        'private-result-after-expiry',
      );
    } finally {
      vi.useRealTimers();
      setClientCredentialResolver(undefined);
      vi.unstubAllGlobals();
      h.applicationSessions?.close();
      await h.localAccounts?.service.close();
      h.membership?.close();
      await h.roomRuntime.close();
      h.store.close();
    }
  });

  test.each([false, true])(
    'shareable invitation supports local username registration and explicit acceptance (Serve=%s)',
    async (serve) => {
      const h = await setup(undefined, false, undefined, true, true);
      const invoke = (
        path: string,
        body?: unknown,
        headers: Record<string, string> = {},
      ) =>
        h.app.request(
          path,
          {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              Origin: 'http://localhost:4321',
              'Content-Type': 'application/json',
              ...(serve && headers.Authorization !== `Bearer ${OPERATOR_SECRET}`
                ? {
                    [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
                    [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                      JSON.stringify({
                        provider: 'tailscale-serve',
                        login: 'device-owner@example.test',
                      }),
                    ).toString('base64url'),
                  }
                : {}),
              ...headers,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          serve && headers.Authorization !== `Bearer ${OPERATOR_SECRET}`
            ? LOOPBACK_SERVE_PROXY_ENV
            : REMOTE_TAILNET_ENV,
        );
      try {
        const operator = { Authorization: `Bearer ${OPERATOR_SECRET}` };
        const enabled = await invoke(
          '/api/projects/example/access/enable',
          { localProjectId: h.sharedProject!.id },
          operator,
        );
        expect(enabled.status, await enabled.clone().text()).toBe(200);
        const view =
          await responseData<ProjectAccessAdministrationView>(enabled);
        const offered = await invoke(
          '/api/projects/example/access/invitations',
          {
            scope: view.scope,
            email: null,
            role: 'viewer',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          operator,
        );
        expect(offered.status, await offered.clone().text()).toBe(200);
        const { token, invitation } = await responseData<{
          token: string;
          invitation: ProjectInvitationView;
        }>(offered);
        expect(invitation.recipientEmail).toBeNull();
        const preview = await invoke('/api/account-auth/invitation-preview', {
          token,
        });
        expect(preview.status, await preview.clone().text()).toBe(200);
        expect(await responseData<unknown>(preview)).toEqual({
          projectName: 'Example shared Project',
          inviterName: view.members[0]!.principal.display,
          role: 'viewer',
          actions: ['view'],
          expiresAt: invitation.expiresAt,
          recipientEmail: null,
        });
        const devicesBefore = h.pairing.listDevices();
        const user = {
          username: 'collaborator',
          password: 'A local test password 12345',
          name: 'Collaborator',
        };
        expect(
          (await invoke('/api/account-auth/sign-up/username', user)).status,
        ).toBe(403);
        const registration = await invoke(
          '/api/account-auth/sign-up/username',
          user,
          { 'x-station-invitation': token },
        );
        expect(registration.status, await registration.clone().text()).toBe(
          200,
        );
        expect(registration.headers.get('set-cookie') ?? '').not.toContain(
          'session_token',
        );
        const login = await invoke('/api/account-auth/sign-in/username', {
          username: user.username,
          password: user.password,
        });
        expect(login.status, await login.clone().text()).toBe(200);
        expect(await login.clone().json()).toEqual({ success: true });
        const Cookie = login.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ');
        expect(Cookie).toContain('session_token=');
        const identity = await invoke('/api/account-auth/session', undefined, {
          Cookie,
        });
        expect(identity.status, await identity.clone().text()).toBe(200);
        const account = await responseData<{
          principal: PrincipalRef;
          contacts: unknown[];
        }>(identity);
        expect(account.contacts).toEqual([]);
        expect(account.principal.id).not.toBe(LOCAL_OPERATOR_PRINCIPAL_ID);
        const before = await responseData<ProjectAccessAdministrationView>(
          await invoke('/api/projects/example/access', undefined, operator),
        );
        expect(before.members).toHaveLength(1);
        // Neither WhoIs alone nor a foreign unbound Device may consume the invitation.
        const alone = await invoke('/api/account-auth/accept-invitation', {
          token,
        });
        expect(alone.status).not.toBe(200);
        const borrowed = await invoke(
          '/api/account-auth/accept-invitation',
          { token },
          {
            Cookie,
            Authorization: `Bearer ${h.paired.credential}`,
          },
        );
        expect([401, 403]).toContain(borrowed.status);
        const authenticate = vi.spyOn(h.localAccounts!.service, 'authenticate');
        const accept = vi.spyOn(h.membership!.service, 'accept');
        const accepted = await invoke(
          '/api/account-auth/accept-invitation',
          { token },
          { Cookie },
        );
        const authResults = await Promise.allSettled(
          authenticate.mock.results
            .filter((result) => result.type === 'return')
            .map((result) => result.value),
        );
        const acceptance = await Promise.allSettled(
          accept.mock.results
            .filter((result) => result.type === 'return')
            .map((result) => result.value),
        );
        const diagnosis = {
          response: await accepted.clone().text(),
          authentication: authResults.map((result) =>
            result.status === 'fulfilled'
              ? {
                  kind: result.value.kind,
                  reason:
                    'reason' in result.value ? result.value.reason : undefined,
                  samePrincipal:
                    result.value.kind === 'authenticated' &&
                    result.value.principal.id === account.principal.id,
                }
              : { kind: 'thrown' },
          ),
          acceptance: acceptance.map((result) =>
            result.status === 'rejected' && result.reason instanceof Error
              ? {
                  kind: result.reason.name,
                  code: Reflect.get(result.reason, 'code'),
                  stack: result.reason.stack?.split('\n').slice(0, 8),
                }
              : { kind: result.status },
          ),
        };
        expect(accepted.status, JSON.stringify(diagnosis)).toBe(200);
        expect(await responseData<unknown>(accepted)).toEqual({
          scope: view.scope,
          grantsDeviceAccess: false,
        });
        const after = await responseData<ProjectAccessAdministrationView>(
          await invoke('/api/projects/example/access', undefined, operator),
        );
        expect(after.members).toContainEqual(
          expect.objectContaining({
            principal: account.principal,
            role: 'viewer',
            status: 'active',
          }),
        );
        expect(
          h.pairing
            .listDevices()
            .map(({ lastUsedAt: _lastUsedAt, ...grant }) => grant),
        ).toEqual(
          devicesBefore.map(({ lastUsedAt: _lastUsedAt, ...grant }) => grant),
        );
        expect(
          (await invoke('/api/account-auth/invitation-preview', { token }))
            .status,
        ).toBe(409);
        expect(
          (await invoke('/api/projects', undefined, { Cookie })).status,
        ).toBe(401);
        expect(
          (
            await invoke(
              '/api/account-auth/accept-invitation',
              { token },
              { Cookie },
            )
          ).status,
        ).toBe(409);
        // A link does not let the user silently satisfy an email-restricted invitation.
        const restricted = await invoke(
          '/api/projects/example/access/invitations',
          {
            scope: view.scope,
            email: 'someone@example.test',
            role: 'viewer',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          operator,
        );
        const restrictedToken = (
          await responseData<{ token: string }>(restricted)
        ).token;
        expect(
          (
            await invoke(
              '/api/account-auth/accept-invitation',
              { token: restrictedToken },
              { Cookie },
            )
          ).status,
        ).toBe(409);
        const administration = await invoke(
          '/api/operator/accounts',
          undefined,
          operator,
        );
        expect(administration.status, await administration.clone().text()).toBe(
          200,
        );
        const accounts = (
          await responseData<{ accounts: LocalAccountView[] }>(administration)
        ).accounts;
        expect(accounts).toHaveLength(1);
        expect(accounts[0]).toMatchObject({
          username: 'collaborator',
          disabled: false,
          emailVerified: false,
        });
        expect(accounts[0]).not.toHaveProperty('email');
        const accountId = accounts[0]!.accountId;
        const actions = `/api/operator/accounts/${accountId}/actions`;
        expect(
          (await invoke(actions, { action: 'create-recovery' }, { Cookie }))
            .status,
        ).toBe(401);
        expect(
          (
            await invoke(
              actions,
              { action: 'create-recovery' },
              { Authorization: `Bearer ${h.paired.credential}` },
            )
          ).status,
        ).toBe(403);
        const recovery = await invoke(
          actions,
          { action: 'create-recovery' },
          operator,
        );
        expect(recovery.status, await recovery.clone().text()).toBe(200);
        const recoveryUrl = new URL(
          (await responseData<{ recoveryUrl: string }>(recovery)).recoveryUrl,
        );
        const resetToken = new URLSearchParams(recoveryUrl.hash.slice(1)).get(
          'token',
        );
        expect(resetToken).toBeTruthy();
        const newPassword = 'A changed local password 45678';
        const reset = await invoke('/api/account-auth/reset-password', {
          token: resetToken,
          newPassword,
        });
        expect(reset.status, await reset.clone().text()).toBe(200);
        expect(
          (await invoke('/api/account-auth/session', undefined, { Cookie }))
            .status,
        ).toBe(401);
        expect(
          (
            await invoke('/api/account-auth/reset-password', {
              token: resetToken,
              newPassword,
            })
          ).status,
        ).toBe(400);
        const relogin = await invoke('/api/account-auth/sign-in/username', {
          username: user.username,
          password: newPassword,
        });
        expect(relogin.status, await relogin.clone().text()).toBe(200);
        const nextCookie = relogin.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ');
        const recovered = await invoke('/api/account-auth/session', undefined, {
          Cookie: nextCookie,
        });
        expect(
          (await responseData<{ principal: PrincipalRef }>(recovered))
            .principal,
        ).toEqual(account.principal);
        expect(
          (await invoke(actions, { action: 'disable' }, operator)).status,
        ).toBe(200);
        expect(
          (
            await invoke('/api/account-auth/session', undefined, {
              Cookie: nextCookie,
            })
          ).status,
        ).toBe(401);
        expect(
          h.pairing
            .listDevices()
            .map(({ lastUsedAt: _lastUsedAt, ...grant }) => grant),
        ).toEqual(
          devicesBefore.map(({ lastUsedAt: _lastUsedAt, ...grant }) => grant),
        );
      } finally {
        h.applicationSessions?.close();
        await h.localAccounts?.service.close();
        h.membership?.close();
        await h.roomRuntime.close();
        h.store.close();
      }
    },
  );

  test('operator Project administration uses real credentials and membership rather than admitting every paired device', async () => {
    const {
      app,
      store,
      roomRuntime,
      paired,
      pairing,
      membership,
      sharedProject,
    } = await setup(undefined, false, undefined, true);
    // RD-2: a person's own device (not a member) is refused; the operator's
    // own phone reads as the operator but, without owner standing, cannot
    // turn sharing on.
    const person = pairPersonDevice(pairing, 'person@example.test');
    try {
      const base = '/api/projects/example/access';
      const invoke = (credential: string, path: string, body?: unknown) =>
        app.request(
          path,
          {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          REMOTE_TAILNET_ENV,
        );
      const enabled = await invoke(OPERATOR_SECRET, `${base}/enable`, {
        localProjectId: sharedProject!.id,
      });
      expect(enabled.status, await enabled.clone().text()).toBe(200);
      const view = (await enabled.json()) as {
        data: {
          scope: { localProjectId: string };
          members: { principal: { id: string }; role: string }[];
        };
      };
      expect(view.data.scope.localProjectId).toBe(sharedProject!.id);
      expect(view.data.members).toMatchObject([
        { principal: { id: LOCAL_OPERATOR_PRINCIPAL_ID }, role: 'owner' },
      ]);
      expect((await invoke(person.credential, base)).status).toBe(403);
      expect(
        (
          await invoke(person.credential, `${base}/enable`, {
            localProjectId: sharedProject!.id,
          })
        ).status,
      ).toBe(403);
      expect((await invoke(paired.credential, base)).status).toBe(200);
      expect(
        (
          await invoke(paired.credential, `${base}/enable`, {
            localProjectId: sharedProject!.id,
          })
        ).status,
      ).toBe(403);
      const offered = await invoke(OPERATOR_SECRET, `${base}/invitations`, {
        scope: view.data.scope,
        email: 'invitee@example.test',
        role: 'viewer',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      expect(offered.status, await offered.clone().text()).toBe(200);
      const invalid = await invoke('invalid-credential', base);
      expect(invalid.status).toBe(401);
    } finally {
      membership?.close();
      await roomRuntime.close();
      store.close();
    }
  });

  test('an account principal reaches the real staging owner while device admission remains independent', async () => {
    const provider: DeploymentAuthenticationProvider = {
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer: 'urn:station:account-test',
      displayName: 'Test accounts',
      sessionCookies: ['test_account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      authenticate: async () => ({
        kind: 'authenticated',
        session: {
          subject: 'opaque-member',
          displayName: 'Member',
          sessionId: 'session-one',
          authenticatedAt: new Date(Date.now() - 1000).toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          contacts: [],
        },
      }),
      handle: async () => new Response(null, { status: 204 }),
    };
    const service = new DeploymentAuthenticationService(provider);
    const { app, store, roomRuntime, paired } = await setup(undefined, false, {
      service,
      publicOrigin: 'https://station.example.test',
    });
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');
    try {
      const headers = {
        'Content-Type': 'application/json',
        Cookie: 'test_account=present',
      };
      const denied = await app.request(
        '/api/orchestration/attachment-staging/prepare',
        {
          method: 'POST',
          headers,
          body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
        },
        REMOTE_TAILNET_ENV,
      );
      expect(denied.status).toBe(401);
      expect(prepareSpy).not.toHaveBeenCalled();
      const admitted = await app.request(
        '/api/orchestration/attachment-staging/prepare',
        {
          method: 'POST',
          headers: { ...headers, Authorization: `Bearer ${paired.credential}` },
          body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
        },
        REMOTE_TAILNET_ENV,
      );
      expect(admitted.status, await admitted.text()).toBe(200);
      expect(prepareSpy).toHaveBeenCalledOnce();
      const expected = await service.authenticate(
        new Request('https://station.example.test', { headers }),
      );
      if (expected.kind !== 'authenticated')
        throw new Error('Account fixture did not authenticate');
      expect(prepareSpy.mock.calls[0]![0].principalId).toBe(
        expected.principal.id,
      );
      expect(expected.principal.id).not.toBe(
        `human:device:${paired.device.id}`,
      );
      prepareSpy.mockClear();
      const conflict = await app.request(
        '/api/orchestration/attachment-staging/prepare',
        {
          method: 'POST',
          headers: {
            ...headers,
            Authorization: `Bearer ${paired.credential}`,
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
              JSON.stringify({
                provider: 'tailscale-serve',
                login: 'different@github',
              }),
            ).toString('base64url'),
          },
          body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
        },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      expect(conflict.status).toBe(401);
      expect(prepareSpy).not.toHaveBeenCalled();
    } finally {
      await roomRuntime.close();
      store.close();
    }
  });

  test('an approved device session’s credential resolves a principal and its request is ADMITTED — never PrincipalUnresolvedError', async () => {
    const { app, store, roomRuntime, paired } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');

    const response = await app.request(
      '/api/orchestration/attachment-staging/prepare',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${paired.credential}`,
        },
        body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
      },
      REMOTE_TAILNET_ENV,
    );

    // Before the fix this credential — real, valid, and freshly approved —
    // hit `PrincipalUnresolvedError` and the route's generic catch turned it
    // into a 400 with no `code`. A 200 here is proof principal resolution
    // succeeded through the REAL auth pipeline and the request was ADMITTED
    // by the resolvePrincipal-gated route, not that any turn produced model
    // output.
    const body = (await response.json()) as unknown;
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(prepareSpy).toHaveBeenCalledOnce();
    const [owner] = prepareSpy.mock.calls[0]!;
    // RD-2 (inverted from station#4518's per-device identity): every device
    // belongs to a principal, and a device the operator approved without
    // naming a person is the operator's, narrowed by its scope. It is never
    // this process's own OS-account alias (the pre-station#4075 defect the
    // room-principal test guards separately), and it carries no owner
    // standing, so the operator-in-person checks still refuse it.
    expect(owner).toMatchObject({ principalId: LOCAL_OPERATOR_PRINCIPAL_ID });

    await roomRuntime.close();
    store.close();
  });

  /**
   * #3075 review: a person's read-marker changes go to that person's own
   * streams. On a personal Station the owner's key is shared only with a
   * device that holds owner standing (`DevicePairingService
   * .deviceHasOwnerStanding`); a read-only visitor device is its own person.
   * Real credentials, real pairing store, the runtime's own `/events` route.
   */
  // RD-2: every device belongs to a principal. A visitor's phone is the one
  // the operator bound to the visitor; a phone approved without naming a
  // person is the operator's own and shares the owner's key.
  test('#3075 review: a visitor’s device never receives the owner’s read-marker changes; an owner-standing device does', async () => {
    const eventBus = new EventBus();
    const { app, pairing, paired } = await setup(
      'device',
      true,
      undefined,
      false,
      false,
      { eventBus, ownerDeviceStanding: true },
    );
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('read-only'),
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Visitor phone',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'visitor@github' },
    });
    pairing.confirmRequest(
      request.requestId,
      operatorApproval,
      { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' },
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const visitor = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    // The fixture's two devices are what the rule tells apart.
    expect(pairing.deviceHasOwnerStanding(paired.device.id)).toBe(true);
    expect(pairing.deviceHasOwnerStanding(visitor.device.id)).toBe(false);

    const aborts: AbortController[] = [];
    const open = async (credential: string) => {
      const abort = new AbortController();
      aborts.push(abort);
      const response = await app.request(
        '/api/orchestration/events',
        {
          headers: { Authorization: `Bearer ${credential}` },
          signal: abort.signal,
        },
        REMOTE_TAILNET_ENV,
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const until = async (marker: string) => {
        const deadline = Date.now() + 8_000;
        while (!text.includes(marker)) {
          const chunk = await Promise.race([
            reader.read(),
            new Promise<'timeout'>((resolve) =>
              setTimeout(
                () => resolve('timeout'),
                Math.max(0, deadline - Date.now()),
              ),
            ),
          ]);
          if (chunk === 'timeout')
            throw new Error(
              `Missing stream marker ${marker}; received ${JSON.stringify(text.slice(0, 400))}`,
            );
          if (chunk.done) throw new Error(`Stream ended before ${marker}`);
          text += decoder.decode(chunk.value, { stream: true });
        }
        const seen = text;
        text = '';
        return seen;
      };
      await until('orchestration:caughtUp');
      return { until, cancel: () => reader.cancel().catch(() => undefined) };
    };
    // Every stream reads this frame (its payload is empty); it bounds each
    // read below, so "nothing arrived" is observed, not assumed.
    const FENCE = `event: ${SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED}`;
    const liveness = (marker: string) =>
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
        threadId: marker,
        canRead: () => true,
      });
    const owner = await open(paired.credential);
    const guest = await open(visitor.credential);
    try {
      eventBus.emit(SERVER_EVENTS.READ_MARKERS_CHANGED, {
        personKey: PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
      });
      liveness('after-owner-change');
      expect(await owner.until(FENCE), 'owner device, owner change').toContain(
        `event: ${SERVER_EVENTS.READ_MARKERS_CHANGED}`,
      );
      expect(await guest.until(FENCE), 'visitor, owner change').not.toContain(
        SERVER_EVENTS.READ_MARKERS_CHANGED,
      );

      // The visitor's own marker still reaches it: its stream is not deaf.
      eventBus.emit(SERVER_EVENTS.READ_MARKERS_CHANGED, {
        personKey: 'human:tailscale-serve:visitor@github',
      });
      liveness('after-visitor-change');
      expect(await guest.until(FENCE), 'visitor, own change').toContain(
        `event: ${SERVER_EVENTS.READ_MARKERS_CHANGED}`,
      );
      expect(
        await owner.until(FENCE),
        'owner device, visitor change',
      ).not.toContain(SERVER_EVENTS.READ_MARKERS_CHANGED);
    } finally {
      for (const abort of aborts) abort.abort();
      await owner.cancel();
      await guest.cancel();
    }
  });

  /**
   * Authority model v2 (RD-7): the live Session stream carries a change only
   * to readers of that Session. The person's phone, tied to them through
   * Tailscale with read and operate access, connects first; the operator's
   * Session then changes.
   */
  /**
   * Authority model v2 (RD-7): on `/events`, a person's phone carries only
   * the kinds on the person list. Notifications, approvals and navigation are
   * the operator's alone for now, the person's own notification included.
   * The operator's phone keeps every frame it gets today.
   */
  test('the live event stream gives another person’s phone no notification, approval or navigation frame; the operator’s phone keeps them', async () => {
    const eventBus = new EventBus();
    const login = 'someone@example.test';
    const person = `human:tailscale-serve:${login}`;
    const h = await setup('device', true, undefined, false, false, {
      eventBus,
      ownerDeviceStanding: true,
      extraOwners: [
        ['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID],
        ['person-owned', person],
      ],
    });
    const phone = pairPersonDevice(
      h.pairing,
      login,
      pairingScopePresetString('delegation'),
    );
    const aborts: AbortController[] = [];
    const open = async (credential: string) => {
      const abort = new AbortController();
      aborts.push(abort);
      const response = await h.app.request(
        '/events',
        {
          headers: { Authorization: `Bearer ${credential}` },
          signal: abort.signal,
        },
        REMOTE_TAILNET_ENV,
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const until = async (marker: string) => {
        const deadline = Date.now() + 8_000;
        while (!text.includes(marker)) {
          const chunk = await Promise.race([
            reader.read(),
            new Promise<'timeout'>((resolve) =>
              setTimeout(
                () => resolve('timeout'),
                Math.max(0, deadline - Date.now()),
              ),
            ),
          ]);
          if (chunk === 'timeout')
            throw new Error(
              `Missing stream marker ${marker}; received ${JSON.stringify(text.slice(0, 400))}`,
            );
          if (chunk.done) throw new Error(`Stream ended before ${marker}`);
          text += decoder.decode(chunk.value, { stream: true });
        }
        return text;
      };
      await until('data:');
      return { until, cancel: () => reader.cancel().catch(() => undefined) };
    };
    const owner = await open(h.paired.credential);
    const guest = await open(phone.credential);
    const notify = (id: string, sessionId?: string) =>
      eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
        id,
        title: id,
        status: 'delivered',
        ...(sessionId ? { metadata: { sessionId } } : {}),
      });
    try {
      notify('owner-session-note', 'operator-owned');
      notify('station-note');
      eventBus.emit(SERVER_EVENTS.APPROVAL_OPENED, {
        approvalId: 'owner-approval',
        sessionId: 'operator-owned',
      });
      eventBus.emit(SERVER_EVENTS.UI_NAVIGATE, { path: '/owner-path' });
      notify('person-session-note', 'person-owned');
      // The owner's own facts: their engines' health and their Agents.
      eventBus.emit(SERVER_EVENTS.RUNTIME_HEALTH_CHANGED, {
        provider: 'owner-engine',
        status: 'authentication_failed',
      });
      eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED, { count: 7_777 });
      // Last: an ambient frame every stream carries, which bounds each read
      // below, so "nothing arrived" is observed, not assumed.
      eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
        source: 'config',
        marker: 'fence-after',
      });
      const guestSaw = await guest.until('fence-after');
      for (const absent of [
        'owner-session-note',
        'station-note',
        'owner-approval',
        '/owner-path',
        'person-session-note',
        'owner-engine',
        '7777',
      ])
        expect(guestSaw, absent).not.toContain(absent);
      const ownerSaw = await owner.until('fence-after');
      for (const present of [
        'owner-session-note',
        'station-note',
        'owner-engine',
        '7777',
      ])
        expect(ownerSaw, present).toContain(present);
    } finally {
      for (const abort of aborts) abort.abort();
      await owner.cancel();
      await guest.cancel();
    }
  });

  test('the live Session stream never carries the operator’s Session to another person’s phone; their own reaches them', async () => {
    const eventBus = new EventBus();
    const login = 'someone@example.test';
    const person = `human:tailscale-serve:${login}`;
    const h = await setup('device', true, undefined, false, false, {
      eventBus,
      ownerDeviceStanding: true,
      extraOwners: [
        ['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID],
        ['person-owned', person],
      ],
    });
    const phone = pairPersonDevice(
      h.pairing,
      login,
      pairingScopePresetString('delegation'),
    );
    const aborts: AbortController[] = [];
    const open = async (headers: Record<string, string>, env: never) => {
      const abort = new AbortController();
      aborts.push(abort);
      const response = await h.app.request(
        '/api/orchestration/events',
        { headers, signal: abort.signal },
        env,
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const until = async (marker: string) => {
        const deadline = Date.now() + 8_000;
        while (!text.includes(marker)) {
          const chunk = await Promise.race([
            reader.read(),
            new Promise<'timeout'>((resolve) =>
              setTimeout(
                () => resolve('timeout'),
                Math.max(0, deadline - Date.now()),
              ),
            ),
          ]);
          if (chunk === 'timeout')
            throw new Error(
              `Missing stream marker ${marker}; received ${JSON.stringify(text.slice(0, 400))}`,
            );
          if (chunk.done) throw new Error(`Stream ended before ${marker}`);
          text += decoder.decode(chunk.value, { stream: true });
        }
        const seen = text;
        text = '';
        return seen;
      };
      await until('orchestration:caughtUp');
      return { until, cancel: () => reader.cancel().catch(() => undefined) };
    };
    const changed = (threadId: string) =>
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
        threadId,
        canRead: (authority: never) =>
          h.orchestration!.canUserReadSession(threadId, authority),
      });
    // Every stream reads this frame; it bounds each read below, so "nothing
    // arrived" is observed, not assumed.
    const FENCE = '"threadId":"fence"';
    const fence = () =>
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED, {
        frame: { threadId: 'fence' },
        canRead: () => true,
      });
    const owner = await open(
      { Authorization: `Bearer ${h.paired.credential}` },
      REMOTE_TAILNET_ENV,
    );
    const ownerOnTailscale = await open(
      {
        Authorization: `Bearer ${h.paired.credential}`,
        [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
          JSON.stringify({
            provider: 'tailscale-serve',
            login: 'owner@github',
          }),
        ).toString('base64url'),
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      },
      LOOPBACK_SERVE_PROXY_ENV,
    );
    const guest = await open(
      { Authorization: `Bearer ${phone.credential}` },
      REMOTE_TAILNET_ENV,
    );
    const SESSIONS = `event: ${SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED}`;
    try {
      changed('operator-owned');
      fence();
      expect(await owner.until(FENCE), 'operator phone').toContain(SESSIONS);
      expect(
        await ownerOnTailscale.until(FENCE),
        'operator phone on Tailscale',
      ).toContain(SESSIONS);
      expect(await guest.until(FENCE), 'person, owner change').not.toContain(
        SESSIONS,
      );
      changed('person-owned');
      fence();
      expect(await guest.until(FENCE), 'person, own change').toContain(
        SESSIONS,
      );
    } finally {
      for (const abort of aborts) abort.abort();
      await owner.cancel();
      await ownerOnTailscale.cancel();
      await guest.cancel();
    }
  });

  test('#3075 review: a connected device whose owner standing is withdrawn stops receiving the owner’s read-marker changes', async () => {
    const eventBus = new EventBus();
    const { app, pairing, paired } = await setup(
      'device',
      true,
      undefined,
      false,
      false,
      { eventBus, ownerDeviceStanding: true },
    );
    expect(pairing.deviceHasOwnerStanding(paired.device.id)).toBe(true);
    const abort = new AbortController();
    const response = await app.request(
      '/api/orchestration/events',
      {
        headers: { Authorization: `Bearer ${paired.credential}` },
        signal: abort.signal,
      },
      REMOTE_TAILNET_ENV,
    );
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const until = async (marker: string) => {
      const deadline = Date.now() + 8_000;
      while (!text.includes(marker)) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<'timeout'>((resolve) =>
            setTimeout(
              () => resolve('timeout'),
              Math.max(0, deadline - Date.now()),
            ),
          ),
        ]);
        if (chunk === 'timeout')
          throw new Error(`Missing stream marker ${marker}`);
        if (chunk.done) throw new Error(`Stream ended before ${marker}`);
        text += decoder.decode(chunk.value, { stream: true });
      }
      const seen = text;
      text = '';
      return seen;
    };
    const FENCE = `event: ${SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED}`;
    const ownerChangeThenFence = (marker: string) => {
      eventBus.emit(SERVER_EVENTS.READ_MARKERS_CHANGED, {
        personKey: PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
      });
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
        threadId: marker,
        canRead: () => true,
      });
    };
    try {
      await until('orchestration:caughtUp');
      ownerChangeThenFence('while-owner');
      expect(await until(FENCE), 'with owner standing').toContain(
        `event: ${SERVER_EVENTS.READ_MARKERS_CHANGED}`,
      );
      // The operator narrows this connected phone to read-only.
      pairing.setDeviceScope(
        paired.device.id,
        PAIRING_SCOPE_PRESETS['read-only'],
        { kind: 'presented-credential' },
      );
      expect(pairing.deviceHasOwnerStanding(paired.device.id)).toBe(false);
      ownerChangeThenFence('after-narrowing');
      const after = await until(FENCE).catch((error: unknown) =>
        // A stream the server retires on the change is just as private.
        String(error).includes('Stream ended') ? '' : Promise.reject(error),
      );
      expect(after, 'after narrowing').not.toContain(
        SERVER_EVENTS.READ_MARKERS_CHANGED,
      );
    } finally {
      abort.abort();
      await reader.cancel().catch(() => undefined);
    }
  });

  // An open stream is decided as it opens: who asks, with what standing.
  // Each frame asks again whether that is still who the connection is, so
  // the first record published after a change never reaches it; the client
  // reconnects and is decided afresh. Every stream the owner's phone holds
  // open is checked: the general stream, the Session stream and monitoring.
  test.each([
    'removed',
    'narrowed',
    'answered as someone else’s',
    'a Station',
  ] as const)(
    'an open stream of the owner’s phone ends at the first record after the phone is %s',
    async (change) => {
      const eventBus = new EventBus();
      const monitoringEvents = new EventEmitter();
      const login = 'someone@example.test';
      const h = await setup('device', true, undefined, false, false, {
        eventBus,
        monitoringEvents,
        ownerDeviceStanding: true,
        extraOwners: [['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID]],
      });
      const someoneElse = h.pairing.identifyDevice(
        pairPersonDevice(h.pairing, login).credential,
      )!.principalBinding;
      expect(someoneElse, 'the other person’s binding').toBeDefined();
      const aborts: AbortController[] = [];
      const open = async (path: string, first: string) => {
        const abort = new AbortController();
        aborts.push(abort);
        const response = await h.app.request(
          path,
          {
            headers: { Authorization: `Bearer ${h.paired.credential}` },
            signal: abort.signal,
          },
          REMOTE_TAILNET_ENV,
        );
        expect(response.status, path).toBe(200);
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let text = '';
        /** Reads to `marker`; `undefined` when the stream ended first. */
        const until = async (marker: string) => {
          const deadline = Date.now() + 8_000;
          while (!text.includes(marker)) {
            const chunk = await Promise.race([
              reader.read().catch(() => ({ done: true as const })),
              new Promise<'timeout'>((resolve) =>
                setTimeout(
                  () => resolve('timeout'),
                  Math.max(0, deadline - Date.now()),
                ),
              ),
            ]);
            if (chunk === 'timeout')
              throw new Error(
                `${path}: neither ${marker} nor an end; received ${JSON.stringify(text.slice(-400))}`,
              );
            if (chunk.done) {
              const seen = text;
              text = '';
              return { ended: true, seen };
            }
            text += decoder.decode(chunk.value, { stream: true });
          }
          const seen = text;
          text = '';
          return { ended: false, seen };
        };
        await until(first);
        return { until, cancel: () => reader.cancel().catch(() => undefined) };
      };
      const general = await open('/events', 'data:');
      const sessions = await open(
        '/api/orchestration/events',
        'orchestration:caughtUp',
      );
      const monitoring = await open('/monitoring/events', 'connected');
      // The owner's records on each stream, then a frame every reader gets,
      // which bounds each read: "nothing arrived" is observed, not assumed.
      const publish = (round: string) => {
        eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED, {
          marker: `agents-${round}`,
        });
        eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
          source: 'config',
          marker: `fence-${round}`,
        });
        eventBus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
          threadId: 'operator-owned',
          canRead: (authority: never) =>
            h.orchestration!.canUserReadSession('operator-owned', authority),
        });
        eventBus.emit(SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED, {
          frame: { threadId: `fence-${round}` },
          canRead: () => true,
        });
        monitoringEvents.emit('event', {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          'station.system.type': `owner-row-${round}`,
        });
        monitoringEvents.emit('event', {
          'station.system.type': `fence-${round}`,
        });
      };
      const OWNER_SESSIONS = `event: ${SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED}`;
      const restore: Array<() => void> = [];
      try {
        publish('before');
        const generalBefore = await general.until('fence-before');
        expect(generalBefore.seen, 'control: the owner’s own').toContain(
          'agents-before',
        );
        const sessionsBefore = await sessions.until(
          '"threadId":"fence-before"',
        );
        expect(sessionsBefore.seen, 'control: the owner’s Session').toContain(
          OWNER_SESSIONS,
        );
        const monitoringBefore = await monitoring.until('fence-before');
        expect(monitoringBefore.seen, 'control: the owner’s row').toContain(
          'owner-row-before',
        );

        const deviceId = h.paired.device.id;
        if (change === 'removed')
          h.pairing.revokeDevice(deviceId, 'operator-credential');
        else if (change === 'narrowed') {
          h.pairing.setDeviceScope(
            deviceId,
            PAIRING_SCOPE_PRESETS['read-only'],
            {
              kind: 'presented-credential',
            },
          );
          expect(h.pairing.deviceHasOwnerStanding(deviceId)).toBe(false);
        } else {
          // No answer moves a phone of the owner's to another person or makes
          // it a Station yet, so the record says it directly: the device the
          // credential names is now another person's, or a Station's.
          const identify = h.pairing.identifyDevice.bind(h.pairing);
          const spy = vi
            .spyOn(h.pairing, 'identifyDevice')
            .mockImplementation((credential) => {
              const device = identify(credential);
              if (!device || device.id !== deviceId) return device;
              return change === 'a Station'
                ? { ...device, kind: 'delegation' as const }
                : { ...device, principalBinding: someoneElse };
            });
          restore.push(() => spy.mockRestore());
        }
        publish('after');
        for (const [name, stream, fence] of [
          ['general', general, 'fence-after'],
          ['sessions', sessions, '"threadId":"fence-after"'],
          ['monitoring', monitoring, 'fence-after'],
        ] as const) {
          const after = await stream.until(fence);
          expect(after.ended, `${name}: ended`).toBe(true);
          for (const owner of [
            'agents-after',
            OWNER_SESSIONS,
            'owner-row-after',
          ])
            expect(after.seen, `${name}: ${owner}`).not.toContain(owner);
        }
      } finally {
        for (const undo of restore) undo();
        for (const abort of aborts) abort.abort();
        await general.cancel();
        await sessions.cancel();
        await monitoring.cancel();
      }
    },
  );

  // A stream that ends without need would be a new nuisance for somebody
  // working alone. What changes nothing about who is asking leaves every
  // open stream of the owner's phone as it was.
  test.each([
    'renamed',
    'used again by another request',
    'given a push subscription',
    'saved with the access it already has',
  ] as const)(
    'the owner’s open streams stay when the phone is %s',
    async (change) => {
      const eventBus = new EventBus();
      const monitoringEvents = new EventEmitter();
      const h = await setup('device', true, undefined, false, false, {
        eventBus,
        monitoringEvents,
        ownerDeviceStanding: true,
        extraOwners: [['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID]],
      });
      const aborts: AbortController[] = [];
      const open = async (path: string, first: string) => {
        const abort = new AbortController();
        aborts.push(abort);
        const response = await h.app.request(
          path,
          {
            headers: { Authorization: `Bearer ${h.paired.credential}` },
            signal: abort.signal,
          },
          REMOTE_TAILNET_ENV,
        );
        expect(response.status, path).toBe(200);
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let text = '';
        const until = async (marker: string) => {
          const deadline = Date.now() + 8_000;
          while (!text.includes(marker)) {
            const chunk = await Promise.race([
              reader.read().catch(() => ({ done: true as const })),
              new Promise<'timeout'>((resolve) =>
                setTimeout(
                  () => resolve('timeout'),
                  Math.max(0, deadline - Date.now()),
                ),
              ),
            ]);
            if (chunk === 'timeout')
              throw new Error(`${path}: missing ${marker}`);
            if (chunk.done) throw new Error(`${path}: ended before ${marker}`);
            text += decoder.decode(chunk.value, { stream: true });
          }
          const seen = text;
          text = '';
          return seen;
        };
        await until(first);
        return { until, cancel: () => reader.cancel().catch(() => undefined) };
      };
      const general = await open('/events', 'data:');
      const sessions = await open(
        '/api/orchestration/events',
        'orchestration:caughtUp',
      );
      const monitoring = await open('/monitoring/events', 'connected');
      const publish = (round: string) => {
        eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED, {
          marker: `agents-${round}`,
        });
        eventBus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
          threadId: 'operator-owned',
          canRead: (authority: never) =>
            h.orchestration!.canUserReadSession('operator-owned', authority),
        });
        eventBus.emit(SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED, {
          frame: { threadId: `fence-${round}` },
          canRead: () => true,
        });
        monitoringEvents.emit('event', {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          'station.system.type': `owner-row-${round}`,
        });
      };
      try {
        const deviceId = h.paired.device.id;
        if (change === 'renamed')
          h.pairing.renameDevice(deviceId, 'Owner phone, renamed', {
            kind: 'presented-credential',
          });
        else if (change === 'used again by another request') {
          const again = await h.app.request(
            '/api/orchestration/sessions',
            { headers: { Authorization: `Bearer ${h.paired.credential}` } },
            REMOTE_TAILNET_ENV,
          );
          expect(again.status, await again.text()).toBe(200);
        } else if (change === 'given a push subscription')
          h.pairing.setPushSubscription(deviceId, {
            endpoint: 'https://push.example.test/owner-phone',
            keys: { p256dh: 'p-owner', auth: 'a-owner' },
          });
        else
          h.pairing.setDeviceScope(
            deviceId,
            h.pairing
              .identifyDevice(h.paired.credential)!
              .scope.split(' ') as never[],
            { kind: 'presented-credential' },
          );
        expect(h.pairing.deviceHasOwnerStanding(deviceId)).toBe(true);
        publish('after');
        expect(await general.until('agents-after')).toContain('agents-after');
        expect(await sessions.until('"threadId":"fence-after"')).toContain(
          `event: ${SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED}`,
        );
        expect(await monitoring.until('owner-row-after')).toContain(
          'owner-row-after',
        );
      } finally {
        for (const abort of aborts) abort.abort();
        await general.cancel();
        await sessions.cancel();
        await monitoring.cancel();
      }
    },
  );

  // POST /api/agents/:slug/chat writes under a conversation id only for a
  // caller who may change that chat (the change rule). A person's own
  // Session is theirs: the owner, who cannot read it, may not write into it
  // either, with or without owner standing. A refusal is the not-found of a
  // missing chat; the owner's own Session and a new id go on.
  test('the agent chat route writes under a named Session only for a caller who may change it', async () => {
    const person = 'human:tailscale-serve:someone@example.test';
    const h = await setup('device', true, undefined, false, false, {
      ownerDeviceStanding: true,
      extraOwners: [
        ['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID],
        ['person-owned', person],
      ],
    });
    const chat = async (conversationId: string) => {
      const response = await h.app.request(
        '/api/agents/no-such-agent/chat',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${h.paired.credential}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ input: 'ping', options: { conversationId } }),
        },
        REMOTE_TAILNET_ENV,
      );
      return { status: response.status, body: await response.text() };
    };
    const refused = { success: false, error: 'Conversation not found' };
    const check = async () => {
      for (const id of ['operator-owned', 'a-brand-new-chat']) {
        const answer = await chat(id);
        expect(JSON.parse(answer.body), id).not.toEqual(refused);
      }
      const theirs = await chat('person-owned');
      expect(theirs.status, theirs.body).toBe(404);
      expect(JSON.parse(theirs.body)).toEqual(refused);
    };
    await check();
    h.pairing.setDeviceScope(
      h.paired.device.id,
      PAIRING_SCOPE_PRESETS.delegation,
      { kind: 'presented-credential' },
    );
    expect(h.pairing.deviceHasOwnerStanding(h.paired.device.id)).toBe(false);
    await check();
  });

  const COMPUTER_USER = 'the computer user name';
  const MAYAS_OWN = 'human:tailscale-serve:maya@example.test';
  const OWNERS_WAYS = [
    'the operator',
    'the operator’s phone with delegation access',
  ] as const;
  test.each([
    ...OWNERS_WAYS.flatMap((caller) => [
      [caller, 'can', COMPUTER_USER] as const,
      [caller, 'can', 'agent:assistant'] as const,
      [caller, 'can', LOCAL_OPERATOR_PRINCIPAL_ID] as const,
      // Whole, and somebody else's own: the owner starts a chat of theirs.
      [caller, 'cannot', MAYAS_OWN] as const,
    ]),
    ['Maya’s phone', 'can', MAYAS_OWN] as const,
    ['another person’s phone', 'cannot', COMPUTER_USER] as const,
  ])(
    '%s %s continue a file chat saved under %s',
    async (caller, permission, savedUnder) => {
      const conversationId = 'old-file-chat';
      const userId =
        savedUnder === COMPUTER_USER ? getCachedUser().alias : savedUnder;
      expect(getCachedUser().alias).not.toBe(LOCAL_OPERATOR_PRINCIPAL_ID);
      const streamText = vi.fn<IAgent['streamText']>(async () => ({
        fullStream: (async function* () {
          yield { type: 'text-start', id: 'reply' };
          yield { type: 'text-delta', id: 'reply', text: 'Continuing' };
          yield { type: 'text-end', id: 'reply' };
          yield { type: 'finish', finishReason: 'stop' };
        })(),
      }));
      const h = await setup('device', true, undefined, false, false, {
        ownerDeviceStanding: true,
        chatAgent: {
          id: 'assistant',
          name: 'Assistant',
          getMemory: () => null,
          generateText: vi.fn(),
          streamText,
        },
        chatFiles: async (home) => {
          const files = new FileMemoryAdapter({ projectHomeDir: home });
          await files.createConversation({
            id: conversationId,
            resourceId: 'assistant',
            userId,
            title: 'Earlier chat',
            metadata: {},
          });
          await files.addMessage(
            {
              id: 'earlier',
              role: 'user',
              parts: [{ type: 'text', text: 'Earlier message' }],
            },
            userId,
            conversationId,
          );
          return new Map([['assistant', files]]);
        },
      });
      const chat = async (credential: string, id: string) => {
        const response = await h.app.request(
          '/api/agents/assistant/chat',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              input: 'Continue here',
              options: { conversationId: id },
            }),
          },
          REMOTE_TAILNET_ENV,
        );
        return { status: response.status, body: await response.text() };
      };
      if (caller !== 'another person’s phone') {
        let credential = OPERATOR_SECRET;
        if (caller === 'Maya’s phone') {
          credential = pairPersonDevice(
            h.pairing,
            'maya@example.test',
          ).credential;
          // Only the gate in front of the route: people don't chat yet.
          vi.spyOn(
            memberCaller,
            'agentAudienceForMemberCaller',
          ).mockResolvedValue({ kind: 'operator' });
        }
        if (caller === 'the operator’s phone with delegation access') {
          h.pairing.setDeviceScope(
            h.paired.device.id,
            PAIRING_SCOPE_PRESETS.delegation,
            operatorApproval,
          );
          expect(h.pairing.deviceHasOwnerStanding(h.paired.device.id)).toBe(
            false,
          );
          credential = h.paired.credential;
        }
        const stored = h.memoryAdapters.get('assistant')!;
        const before = await stored.getMessages(userId, conversationId);
        const answer = await chat(credential, conversationId);
        if (permission === 'cannot') {
          expect(answer).toEqual({
            status: 404,
            body: JSON.stringify({
              success: false,
              error: 'Conversation not found',
            }),
          });
          expect(streamText).not.toHaveBeenCalled();
          expect(await stored.getMessages(userId, conversationId)).toEqual(
            before,
          );
          return;
        }
        expect(answer.status, answer.body).toBe(200);
        expect(streamText, answer.body).toHaveBeenCalledExactlyOnceWith(
          'Continue here',
          expect.objectContaining({ conversationId }),
        );
        expect(answer.body).toContain('Continuing');
        expect(answer.body).toContain('data: [DONE]');
        return;
      }

      // A never-used id starts a new chat. Delete a chat while its first
      // caller still holds the id to exercise a missing chat on the same POST.
      const files = h.memoryAdapters.get('assistant')!;
      const visitor = pairPersonDevice(h.pairing, 'visitor@example.test');
      const created = await chat(OPERATOR_SECRET, 'missing');
      expect(created.status, created.body).toBe(200);
      expect(await files.getConversation('missing')).not.toBeNull();
      await files.deleteConversation('missing');
      expect(await files.getConversation('missing')).toBeNull();
      streamText.mockClear();
      const before = await files.getMessages(userId, conversationId);
      expect(before).toMatchObject([{ id: 'earlier' }]);
      // The Agent audience gate answers first for another person.
      const hidden = await chat(visitor.credential, conversationId);
      expect(hidden.status, hidden.body).toBe(404);
      expect(JSON.parse(hidden.body)).toEqual({
        success: false,
        error: 'Agent not found',
      });
      expect(streamText).not.toHaveBeenCalled();
      expect(await files.getMessages(userId, conversationId)).toEqual(before);
      expect(await chat(visitor.credential, 'missing')).toEqual(hidden);

      // Hold only that gate open. The chat route still resolves the same
      // paired person and must independently refuse the stored conversation.
      vi.spyOn(memberCaller, 'agentAudienceForMemberCaller').mockResolvedValue({
        kind: 'operator',
      });
      const missing = await chat(visitor.credential, 'missing');
      expect(missing.status, missing.body).toBe(404);
      expect(JSON.parse(missing.body)).toEqual({
        success: false,
        error: 'Conversation not found',
      });
      expect(await chat(visitor.credential, conversationId)).toEqual(missing);
      expect(streamText).not.toHaveBeenCalled();
      expect(await files.getMessages(userId, conversationId)).toEqual(before);
    },
  );

  // station#4529, found building #4537's paired-device journey coverage: the
  // STANDARD E2E fixture authenticates as a verified operator credential
  // with no home-possession fact — the exact "production-reachable
  // unresolvable shape" `runtime-routes-project-task-room-principal.test.ts`
  // used to pin (HIGH-3's disclosed, then-open gap). This is the route-level
  // positive proof that the same seam journey 1
  // (`tests/paired-device-chat.spec.ts`) exercises now resolves this shape
  // too: possession of the operator secret IS operator identity (see
  // `OperatorAuthorityFact`'s doc in `principal-resolver.ts` for the full
  // rationale), so it collapses to the SAME `human:local:operator` principal
  // a home-possessed caller already resolved to — never a distinct
  // per-caller identity the way a paired device gets one.
  test('a verified operator credential with no home-possession fact resolves to the shared local-operator principal — station#4529', async () => {
    const { app, store, roomRuntime } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');

    const response = await app.request(
      '/api/orchestration/attachment-staging/prepare',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OPERATOR_SECRET}`,
        },
        body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
      },
      REMOTE_TAILNET_ENV,
    );

    const body = (await response.json()) as unknown;
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(prepareSpy).toHaveBeenCalledOnce();
    const [owner] = prepareSpy.mock.calls[0]!;
    expect(owner).toMatchObject({ principalId: LOCAL_OPERATOR_PRINCIPAL_ID });

    await roomRuntime.close();
    store.close();
  });

  /**
   * A chat created in the UI is owned by the local-operator principal, while
   * the conversation-scoped routes decided with the cached OS alias — so a
   * conversation's linked pull requests answered "Conversation unavailable"
   * for every real chat.
   */
  // #2567: an id no one owns (a made-up one, or a session recorded without
  // an owner) used to be readable by every personal caller under the
  // single-user ownerless compatibility mode, on every conversation-scoped
  // route. Now it is readable by no caller, however local.
  test.each(['operator', 'home', 'device', 'whois'] as const)(
    'a made-up or ownerless conversation id is refused for the %s caller (#2567)',
    async (mode) => {
      const { app, store, roomRuntime, paired } = await setup(
        mode,
        true,
        undefined,
        false,
        false,
        {
          extraSessions: [['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID]],
          seed: (seedStore) =>
            seedStore.appendEvent({
              eventId: 'ownerless-session:start',
              threadId: 'ownerless-session',
              sessionId: 'ownerless-session',
              provider: 'claude',
              method: 'session.started',
              createdAt: '2026-09-04T00:00:00Z',
            }),
        },
      );
      const headers = {
        Authorization: `Bearer ${mode === 'operator' ? OPERATOR_SECRET : paired.credential}`,
        ...(mode === 'whois'
          ? {
              [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                JSON.stringify({
                  provider: 'tailscale-serve',
                  login: 'owner@github',
                }),
              ).toString('base64url'),
              [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            }
          : {}),
      };
      const environment =
        mode === 'whois' ? LOOPBACK_SERVE_PROXY_ENV : REMOTE_TAILNET_ENV;
      const read = (conversationId: string) =>
        app.request(
          `/api/conversation-pull-requests/${encodeURIComponent(conversationId)}`,
          { headers },
          environment,
        );
      // A person (the WhoIs caller) is told the address is the owner's,
      // the same answer whether the conversation exists or not.
      for (const conversationId of [
        'made-up-conversation',
        'ownerless-session',
      ]) {
        const refused = await read(conversationId);
        const text = await refused.text();
        expect(refused.status, `${conversationId}: ${text}`).toBe(
          mode === 'whois' ? 403 : 404,
        );
        if (mode === 'whois')
          expect(JSON.parse(text), conversationId).toEqual(STATION_OWNER_ONLY);
      }
      // The same caller still reaches a conversation it owns (the operator,
      // with or without home possession) — the refusal is ownership, not the
      // route being unreachable.
      if (mode === 'operator' || mode === 'home') {
        const owned = await read('operator-owned');
        expect(owned.status, await owned.text()).toBe(200);
      }
      await roomRuntime.close();
      store.close();
    },
  );

  test('an operator reads the linked pull requests of the chat it owns', async () => {
    const { app, store, roomRuntime } = await setup(
      'operator',
      true,
      undefined,
      false,
      false,
      { extraSessions: [['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID]] },
    );
    const read = (conversationId: string) =>
      app.request(
        `/api/conversation-pull-requests/${encodeURIComponent(conversationId)}`,
        { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
        REMOTE_TAILNET_ENV,
      );
    const owned = await read('operator-owned');
    expect(owned.status, await owned.clone().text()).toBe(200);
    expect(((await owned.json()) as { data: unknown }).data).toMatchObject({
      conversationId: 'operator-owned',
      links: [],
    });

    // The other session-scoped reads moved onto the same principal must have
    // the authority BOUND for their prefixes: an unbound prefix throws
    // "Conversation request authority was not resolved" (a 500) the moment a
    // request names a thread.
    const bound = [
      await app.request(
        '/api/pull-requests/context?project=project&thread=operator-owned',
        { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
        REMOTE_TAILNET_ENV,
      ),
      await app.request(
        '/api/projects/project/file-preview',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${OPERATOR_SECRET}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            path: 'missing.txt',
            thread: 'operator-owned',
          }),
        },
        REMOTE_TAILNET_ENV,
      ),
    ];
    for (const response of bound) {
      const text = await response.text();
      expect(response.status, text).not.toBe(500);
      expect(text).not.toContain('authority was not resolved');
    }

    await roomRuntime.close();
    store.close();
  });

  test('an unauthenticated remote request still fails closed, never admitted', async () => {
    const { app, store, roomRuntime } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');

    const response = await app.request(
      '/api/orchestration/attachment-staging/prepare',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
      },
      REMOTE_TAILNET_ENV,
    );

    // The REAL auth middleware refuses a credential-less remote request
    // before principal resolution ever runs — fails closed with the
    // ordinary, honest `authentication_required`, never a default identity
    // and never a 200.
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: { code: 'authentication_required' },
    });
    expect(prepareSpy).not.toHaveBeenCalled();

    await roomRuntime.close();
    store.close();
  });

  test('a credential unknown to this environment’s pairing store still fails closed, never admitted', async () => {
    const { app, store, roomRuntime, paired } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');

    const response = await app.request(
      '/api/orchestration/attachment-staging/prepare',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // A credential shaped like a real bearer but never issued by this
          // environment's pairing store — the same class of failure as a
          // revoked device (verifyCredential returns false either way).
          Authorization: `Bearer ${paired.credential}-tampered`,
        },
        body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
      },
      REMOTE_TAILNET_ENV,
    );

    expect(response.status).toBe(401);
    expect(prepareSpy).not.toHaveBeenCalled();

    await roomRuntime.close();
    store.close();
  });

  // station#4518 fix round (HIGH-2), EVOLVED by station#4529: this test used
  // to pin the operator-secret-over-a-remote-peer shape as PERSONAL mode's
  // one remaining production-reachable `principal_unresolved` trigger, to
  // prove `/api/orchestration/chat`'s catch (`orchestration.ts:1148-1152`)
  // forwards `PrincipalUnresolvedError.code` onto the wire — the seam the
  // client's error translator (`chatErrorTranslation.ts`) actually consumes,
  // unlike `/attachment-staging/prepare`'s catch, which swallows the code
  // entirely. Station#4529 closed that exact gap (see `OperatorAuthorityFact`
  // in `principal-resolver.ts`): a verified operator credential now ALWAYS
  // resolves in personal mode, same as a home-possessed one or a paired
  // device — so this test's OWN scenario no longer reproduces an
  // unresolvable caller at all. Verified (not assumed): every verified
  // credential `verifyCredential` accepts is either an operator credential
  // or a recognized device (`resolveCredentialAuthority`'s only two
  // branches — see the room-principal test file's HIGH-3 note for why an
  // unrecognized credential never reaches this seam either), and both now
  // resolve in personal mode. There is no longer a reachable
  // "authenticated, personal mode, principal_unresolved" shape to pin here;
  // the wire-forwarding MECHANISM itself (not this specific trigger) stays
  // proven by `orchestration.routes.test.ts`'s "missing principal fails
  // closed" suite, which throws `PrincipalUnresolvedError` directly from an
  // injected resolver rather than depending on a specific credential shape.
  // This test is repointed to pin the new resolution table instead: the
  // SAME request now resolves and is admitted, exactly like the
  // attachment-staging positive test above.
  test('an operator credential with no home-possession fact on /api/orchestration/chat no longer gets principal_unresolved — station#4529', async () => {
    const { app, store, roomRuntime } = await setup();

    const response = await app.request(
      '/api/orchestration/chat',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OPERATOR_SECRET}`,
        },
        body: JSON.stringify({
          message: 'hello',
          target: { environment: { kind: 'current' }, agent: 'codex' },
        }),
      },
      REMOTE_TAILNET_ENV,
    );

    const body = (await response.json()) as {
      success: boolean;
      error?: string;
      code?: string;
    };
    // This harness wires no real OrchestrationService/engine, so a genuine
    // turn dispatch is out of scope here (see the file-header docblock on
    // why `/attachment-staging/prepare` is the positive-proof route
    // elsewhere in this file) — the only claim this test makes is that
    // principal resolution is no longer what refuses the request.
    //
    // Fix round (review LOW-2): still 400, restored here rather than left
    // unasserted — but for a DIFFERENT, unrelated reason now
    // ("Current Station environment is unavailable", this stripped-down
    // harness's own missing environment wiring), never `principal_unresolved`.
    // Pinning the status alongside the body keeps that distinction explicit
    // instead of only proving the negative.
    expect(response.status, JSON.stringify(body)).toBe(400);
    expect(body.code).not.toBe('principal_unresolved');
    expect(body.error).not.toMatch(/Unable to resolve a principal/);

    await roomRuntime.close();
    store.close();
  });

  // Authority model v2, RD-2 (inverts station#4518 HIGH-1): a device
  // session and a Tailscale Serve WhoIs identity can arrive on the SAME
  // request (the serve→proxy topology re-dials from loopback). The device's
  // bound principal wins and WhoIs is only a proof: a device the operator
  // approved without naming a person stays the operator. A future edit that
  // let WhoIs re-identify it again reds here.
  test('a device bound to the operator stays the operator when a Tailscale Serve WhoIs identity rides along', async () => {
    const { app, store, roomRuntime, paired } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');
    const identityHeader = Buffer.from(
      JSON.stringify({ provider: 'tailscale-serve', login: 'owner@github' }),
    ).toString('base64url');

    const response = await app.request(
      '/api/orchestration/attachment-staging/prepare',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // The device session's OWN credential — proven resolvable on its
          // own by the earlier positive test in this file.
          Authorization: `Bearer ${paired.credential}`,
          [INTERNAL_INGRESS_IDENTITY_HEADER]: identityHeader,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        },
        body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
      },
      LOOPBACK_SERVE_PROXY_ENV,
    );

    const body = (await response.json()) as unknown;
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(prepareSpy).toHaveBeenCalledOnce();
    const [owner] = prepareSpy.mock.calls[0]!;
    // The bound principal wins; the tailnet login is only a proof.
    expect(owner).toMatchObject({ principalId: LOCAL_OPERATOR_PRINCIPAL_ID });

    await roomRuntime.close();
    store.close();
  });

  // Authority model v2, RD-1 (inverts station#4529's WhoIs priority): the
  // operator credential is the operator, whatever Tailscale Serve WhoIs
  // identity the serve→proxy re-dial attaches. A future edit that let the
  // login re-identify the operator reds here.
  test('the operator credential stays the operator when a Tailscale Serve WhoIs identity rides along', async () => {
    const { app, store, roomRuntime } = await setup();
    const prepareSpy = vi.spyOn(AttachmentStagingService.prototype, 'prepare');
    const identityHeader = Buffer.from(
      JSON.stringify({ provider: 'tailscale-serve', login: 'owner@github' }),
    ).toString('base64url');

    const response = await app.request(
      '/api/orchestration/attachment-staging/prepare',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // The operator's OWN secret — proven resolvable on its own by the
          // operator-credential positive test above.
          Authorization: `Bearer ${OPERATOR_SECRET}`,
          [INTERNAL_INGRESS_IDENTITY_HEADER]: identityHeader,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        },
        body: JSON.stringify(ATTACHMENT_DESCRIPTOR),
      },
      LOOPBACK_SERVE_PROXY_ENV,
    );

    const body = (await response.json()) as unknown;
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(prepareSpy).toHaveBeenCalledOnce();
    const [owner] = prepareSpy.mock.calls[0]!;
    // The operator credential is the operator; the login is only a proof.
    expect(owner).toMatchObject({ principalId: LOCAL_OPERATOR_PRINCIPAL_ID });

    await roomRuntime.close();
    store.close();
  });

  /**
   * #2561: these routes used to decide session reads with the cached OS
   * alias, which owns no UI-created chat (those are owned by the local
   * operator principal). The operator's own bearer must now read the
   * operator-owned session, still not read another person's, and a made-up
   * id must stay unreadable.
   */
  describe('formerly OS-alias session reads decide with the request principal (#2561)', () => {
    // Production shares one personal conversation account across the
    // operator and approved devices (`personalConversationAccess`), so these
    // setups wire the real pairing store's membership. The operator can
    // read a login's history until they say it belongs to somebody else.
    const STRANGER_LOGIN = 'stranger@example';
    const STRANGER = `human:tailscale-serve:${STRANGER_LOGIN}`;
    type PrincipalReads = NonNullable<Parameters<typeof setup>[5]>;
    async function principalSetup(
      extra: PrincipalReads = {},
      mode: 'operator' | 'home' = 'operator',
    ) {
      const h = await setup(mode, true, undefined, false, false, {
        ...extra,
        extraOwners: [
          ['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID],
          ['stranger-owned', STRANGER],
        ],
        personalSharing: true,
      });
      return h;
    }
    async function setupWithOtherLogin(extra: PrincipalReads = {}) {
      // Only personal Stations have a store for the operator's answers.
      const h = await principalSetup({ ...extra, ownerDeviceStanding: true });
      h.pairing.answerLogin(STRANGER_LOGIN, 'anothers');
      expect(h.pairing.whoseLogin(STRANGER_LOGIN)).toBe('anothers');
      return h;
    }

    const operatorHeaders = {
      Authorization: `Bearer ${OPERATOR_SECRET}`,
      'Content-Type': 'application/json',
    };

    // Review E: an address that finds no record of a chat must not take that
    // for the caller's own.
    describe('a chat id that is not the caller’s', () => {
      const PERSON = 'visitor@example.test';
      const NEIGHBOR = 'neighbor@example.test';
      const world = async () => {
        const adapters = new Map<string, FileMemoryAdapter>();
        const h = await principalSetup({
          knowledge: true,
          chatFiles: async (home) => {
            const files = new FileMemoryAdapter({ projectHomeDir: home });
            const chat = async (id: string, userId: string) => {
              await files.createConversation({
                id,
                resourceId: 'claude',
                userId,
                title: id,
                metadata: {},
              });
              await files.addMessage(
                {
                  id: `m-${id}`,
                  role: 'user',
                  parts: [{ type: 'text', text: `words of ${id}` }],
                } as never,
                userId,
                id,
              );
            };
            await chat('nobodys-chat', 'agent:claude');
            await chat('visitors-chat', `human:tailscale-serve:${PERSON}`);
            await chat('neighbors-chat', `human:tailscale-serve:${NEIGHBOR}`);
            await chat('owners-chat', LOCAL_OPERATOR_PRINCIPAL_ID);
            // Its messages are there; who it belongs to was never written.
            rmSync(
              join(
                home,
                'agents',
                'claude',
                'memory',
                'conversations',
                'nobodys-chat.json',
              ),
              { force: true },
            );
            return adapters.set('claude', files);
          },
        });
        const visitor = pairPersonDevice(h.pairing, PERSON).credential;
        const neighbor = pairPersonDevice(h.pairing, NEIGHBOR).credential;
        const call = async (
          credential: string,
          path: string,
          method = 'GET',
          body?: object,
        ) => {
          const response = await h.app.request(
            `/agents/claude/conversations/${path}`,
            {
              method,
              headers: {
                Authorization: `Bearer ${credential}`,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            },
            REMOTE_TAILNET_ENV,
          );
          return { status: response.status, text: await response.text() };
        };
        /** The store remembers records; after a start it has only the files. */
        const restartStore = () =>
          adapters.set(
            'claude',
            new FileMemoryAdapter({ projectHomeDir: h.roomHomeDir }),
          );
        return { ...h, visitor, neighbor, call, restartStore };
      };

      test('messages without an owner on record are the operator’s alone', async () => {
        const { call, visitor, paired } = await world();
        for (const path of ['nobodys-chat/messages', 'nobodys-chat/export']) {
          expect((await call(visitor, path)).text, path).not.toContain(
            'words of nobodys-chat',
          );
          expect((await call(paired.credential, path)).text, path).toContain(
            'words of nobodys-chat',
          );
        }
        expect((await call(visitor, 'visitors-chat/messages')).text).toContain(
          'words of visitors-chat',
        );
      });

      test('an invented id tells nothing about the Agent', async () => {
        const { call, visitor, paired } = await world();
        expect((await call(visitor, 'invented/stats')).status).toBe(404);
        expect((await call(visitor, 'operator-owned/stats')).status).toBe(404);
        for (const [credential, path] of [
          [visitor, 'visitors-chat/stats'],
          [paired.credential, 'invented/stats'],
        ] as const) {
          const { status, text } = await call(credential, path);
          expect(status, text).toBe(200);
        }
      });

      test.each([
        ['the number of another person’s chat', { id: 'neighbors-chat' }],
        ['the number of the owner’s chat', { id: 'owners-chat' }],
        ['a number that is a path', { id: 'under/neighbors-chat' }],
        [
          'both of another person',
          {
            id: 'neighbors-chat',
            userId: `human:tailscale-serve:${NEIGHBOR}`,
          },
        ],
        ['another person', { userId: `human:tailscale-serve:${NEIGHBOR}` }],
        ['the Station’s owner', { userId: LOCAL_OPERATOR_PRINCIPAL_ID }],
        [
          'an Agent, a date and messages',
          {
            resourceId: 'other',
            createdAt: '2020-01-01T00:00:00.000Z',
            messages: [],
          },
        ],
        [
          'a Project and marks of Station’s own',
          {
            metadata: {
              projectSlug: 'theirs',
              acpSessionId: 'x',
              titleSource: 'prompt',
            },
          },
        ],
      ])(
        'renaming a chat changes its name alone, whatever else is sent: %s',
        async (_what, more) => {
          const { call, visitor, neighbor, paired, roomHomeDir, restartStore } =
            await world();
          const memory = join(roomHomeDir, 'agents', 'claude', 'memory');
          /** Every record and message there is, by its file. */
          const stored = async () => {
            const files: Record<string, string> = {};
            for (const name of (
              (await readdir(memory, { recursive: true })) as string[]
            ).sort())
              if (/\.(?:nd)?json$/.test(name))
                files[name] = await readFile(join(memory, name), 'utf8');
            return files;
          };
          const own = join('conversations', 'visitors-chat.json');
          const before = await stored();

          const renamed = await call(visitor, 'visitors-chat', 'PATCH', {
            title: 'Moorings',
            ...more,
          });
          expect(renamed.status, renamed.text).toBe(200);

          const { [own]: record, ...others } = await stored();
          const { [own]: old, ...othersBefore } = before;
          expect(others).toEqual(othersBefore);
          expect(JSON.parse(record!)).toEqual({
            ...JSON.parse(old!),
            title: 'Moorings',
            metadata: { titleSource: 'user' },
            updatedAt: expect.any(String),
          });
          // Each still reads their own, and the sender nobody else's; also
          // after a restart.
          for (const start of [() => {}, restartStore]) {
            start();
            for (const [credential, id] of [
              [visitor, 'visitors-chat'],
              [neighbor, 'neighbors-chat'],
              [paired.credential, 'owners-chat'],
            ] as const)
              expect(
                (await call(credential, `${id}/messages`)).text,
                id,
              ).toContain(`words of ${id}`);
            for (const id of ['neighbors-chat', 'owners-chat'])
              expect(
                (await call(visitor, `${id}/messages`)).text,
                id,
              ).not.toContain('words of');
          }
        },
      );

      test('a rename without a name changes nothing', async () => {
        const { call, visitor } = await world();
        const refused = await call(visitor, 'visitors-chat', 'PATCH', {
          metadata: { color: 'blue' },
        });
        expect(refused.status).toBe(409);
        expect(refused.text).toContain('Only the name of this chat');
      });

      test('deleting it clears nobody’s inbox marks', async () => {
        const { call, visitor, roomHomeDir } = await world();
        const marks = new ConversationWorkStateStore(roomHomeDir);
        const kept = () =>
          marks.readHidden(LOCAL_OPERATOR_PRINCIPAL_ID)['operator-owned'];
        const before = '2026-12-01T00:00:00.000Z';
        marks.setHidden(
          LOCAL_OPERATOR_PRINCIPAL_ID,
          'operator-owned',
          true,
          before,
        );
        expect((await call(visitor, 'operator-owned', 'DELETE')).status).toBe(
          404,
        );
        expect(kept()).toBe(before);
        // Their own goes as before.
        expect((await call(visitor, 'visitors-chat', 'DELETE')).status).toBe(
          200,
        );
      });
    });

    /**
     * Authority model v2 (RD-2, E-29): the operator's personal conversations
     * are shared with the operator's own devices only. A person, including
     * one whose device the operator bound to them, reads their own
     * conversations and never the operator's. Before the fix a person who
     * had requested a pairing over the tailnet joined the operator's
     * personal account and read every operator conversation.
     */
    test('a person-bound device never reads the operator’s conversations; the operator’s own device does', async () => {
      const { app, pairing, paired } = await principalSetup();
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: pairingScopePresetString('standard'),
      });
      const request = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Stranger phone',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'stranger@example',
        },
      });
      pairing.confirmRequest(
        request.requestId,
        operatorApproval,
        { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' },
        { matchNumber: request.matchNumber, mayDeny: true },
      );
      const stranger = pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });
      const read = (credential: string, threadId: string) =>
        app.request(
          `/api/orchestration/sessions/${threadId}/event-window`,
          { headers: { Authorization: `Bearer ${credential}` } },
          REMOTE_TAILNET_ENV,
        );
      expect((await read(stranger.credential, 'operator-owned')).status).toBe(
        404,
      );
      expect((await read(stranger.credential, 'stranger-owned')).status).toBe(
        200,
      );
      expect((await read(paired.credential, 'operator-owned')).status).toBe(
        200,
      );
      // The operator passes every check, so their device reads the
      // person's conversation too.
      expect((await read(OPERATOR_SECRET, 'stranger-owned')).status).toBe(200);
    });

    test('the mounted Session window gives the operator the sign-in link', async () => {
      const url = 'https://sign-in.example.test/consent';
      const { app } = await principalSetup({
        seed: (store) => {
          store.appendEvent({
            eventId: 'fixture-sign-in',
            threadId: 'operator-owned',
            turnId: 'operator-owned:turn',
            provider: 'claude',
            createdAt: '2026-09-04T00:00:03Z',
            method: 'request.opened',
            requestId: 'fixture-sign-in',
            requestType: 'approval',
            title: 'Open the sign-in page',
            payload: {
              inputRequest: {
                schema: INPUT_REQUEST_SCHEMA,
                source: 'harness:fixture',
                requester: 'Fixture tool server',
                message: 'Open the sign-in page',
                body: { kind: 'url', purpose: 'mcp-sign-in', url },
              },
            },
          });
        },
      });
      const response = await app.request(
        '/api/orchestration/sessions/operator-owned/event-window',
        { headers: operatorHeaders },
        REMOTE_TAILNET_ENV,
      );
      expect(response.status).toBe(200);
      const window = z
        .object({
          data: z.object({
            events: z.array(
              z.object({
                event: z.object({
                  eventId: z.string(),
                  payload: z.unknown(),
                }),
              }),
            ),
          }),
        })
        .parse(await response.json());
      const opened = window.data.events.find(
        ({ event }) => event.eventId === 'fixture-sign-in',
      );
      const { inputRequest } = z
        .object({ inputRequest: z.object({ body: z.unknown() }) })
        .parse(opened?.event.payload);
      expect(inputRequest.body).toEqual({
        kind: 'url',
        purpose: 'mcp-sign-in',
        url,
      });
    });

    // #2568: the usage rollup reads receipts through the production usage
    // ref, with the request's own principal and the same personal-account
    // owner set transcript reads use. A peer Station calls with its device
    // credential, so it is exactly the paired-device case below.
    test('the usage rollup reports the account’s token usage to the operator and an approved paired peer, never a stranger’s', async () => {
      const usage = (threadId: string) => ({
        eventId: `${threadId}:usage`,
        threadId,
        turnId: `${threadId}:turn`,
        provider: 'claude' as const,
        method: 'token-usage.updated' as const,
        createdAt: new Date().toISOString(),
        promptTokens: 11,
        completionTokens: 7,
      });
      const { app, paired, pairing } = await principalSetup({
        usageRollup: true,
        seed: (seedStore) => {
          for (const threadId of [
            'operator-owned',
            'device-owned',
            'stranger-owned',
            'alias-owned',
          ])
            seedStore.appendEvent(usage(threadId) as never);
        },
      });
      const rollupThreads = async (credential: string) => {
        const response = await app.request(
          '/api/analytics/usage-rollup?days=7&localOnly=1&pageSize=100',
          { headers: { Authorization: `Bearer ${credential}` } },
          REMOTE_TAILNET_ENV,
        );
        const body = (await response.json()) as {
          data?: {
            receipts?: Array<{ threadId: string; inputTokens?: number }>;
          };
        };
        expect(response.status, JSON.stringify(body)).toBe(200);
        return (body.data?.receipts ?? [])
          .map((receipt) => `${receipt.threadId}:${receipt.inputTokens}`)
          .sort();
      };
      // The route discloses paired-Station relationships, so it needs
      // `access:manage` (pairing-route-scopes.ts), which only the default
      // grant carries: a paired peer Station's credential is exactly that.
      const peerOffer = pairing.createOffer({
        endpoint: 'https://station.example.test',
      });
      const peerRequest = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: peerOffer.offerId,
        proof: peerOffer.challenge,
        deviceName: 'Peer Station',
      });
      pairing.confirmRequest(
        peerRequest.requestId,
        {
          kind: 'presented-credential',
        },
        undefined,
        { matchNumber: peerRequest.matchNumber, mayDeny: true },
      );
      const peer = pairing.exchange({
        offerId: peerOffer.offerId,
        proof: peerOffer.challenge,
        requestId: peerRequest.requestId,
      });
      // One personal account: the operator's chat and the paired device's
      // own session. Never the stranger's, and never the OS-alias row: a
      // rollup read as the alias would have reported exactly that one.
      const account = ['device-owned:11', 'operator-owned:11'];
      await expect(rollupThreads(OPERATOR_SECRET)).resolves.toEqual(account);
      await expect(rollupThreads(peer.credential)).resolves.toEqual(account);
      // A device without the route's scope is refused outright.
      const unscoped = await app.request(
        '/api/analytics/usage-rollup?days=7&localOnly=1',
        { headers: { Authorization: `Bearer ${paired.credential}` } },
        REMOTE_TAILNET_ENV,
      );
      expect(unscoped.status).toBe(403);
    });

    test('canonical usage export binds the real request principal and refuses unbound Device attribution', async () => {
      const h = await principalSetup({
        usageRollup: true,
        seed: (store) =>
          store.appendEvent({
            eventId: 'verified-person:usage',
            threadId: 'whois-owned',
            provider: 'claude',
            method: 'token-usage.updated',
            createdAt: new Date().toISOString(),
            promptTokens: 13,
          }),
      });
      try {
        const day = new Date().toISOString().slice(0, 10);
        const path = `/api/analytics/usage-export?from=${day}&to=${day}`;
        const unbound = await h.app.request(
          path,
          { headers: { Authorization: `Bearer ${h.paired.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(unbound.status, await unbound.text()).toBe(403);
        // RD-1: the operator credential is the operator whatever WhoIs rides
        // along, so the verified person reaches the export from the device
        // the operator bound to them.
        const ownerPhone = pairPersonDevice(h.pairing, 'owner@github');
        const headers = {
          Authorization: `Bearer ${ownerPhone.credential}`,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
            JSON.stringify({
              provider: 'tailscale-serve',
              login: 'owner@github',
            }),
          ).toString('base64url'),
        };
        const verified = await h.app.request(
          path,
          { headers },
          LOOPBACK_SERVE_PROXY_ENV,
        );
        const body = (await verified.json()) as {
          data?: {
            observations: Array<{
              receipts: Array<{ threadId?: string; inputTokens?: number }>;
            }>;
          };
        };
        expect(verified.status, JSON.stringify(body)).toBe(200);
        expect(
          body.data?.observations.flatMap((row) =>
            row.receipts.map((receipt) => [
              receipt.threadId,
              receipt.inputTokens,
            ]),
          ),
        ).toEqual([['whois-owned', 13]]);
        const offer = h.pairing.createOffer({
          endpoint: 'https://station.example.test',
        });
        const pending = h.pairing.requestPairing({
          requesterPosition: 'off-box',
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: 'Person-bound analytics reader',
          source: 'tailnet',
          requester: { provider: 'tailscale-serve', login: 'owner@github' },
        });
        const approval = await h.app.request(
          `/api/pairing/requests/${pending.requestId}/confirm`,
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({
              bindVerifiedIdentity: true,
              matchNumber: pending.matchNumber,
            }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(approval.status, await approval.text()).toBe(200);
        const bound = h.pairing.exchange({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        });
        const boundResponse = await h.app.request(
          path,
          { headers: { Authorization: `Bearer ${bound.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(boundResponse.status, await boundResponse.text()).toBe(200);
        const enrollmentPath = '/api/analytics/source-enrollments';
        const enrollmentId = '01234567-89ab-4cde-8fab-0123456789ab';
        const enrollmentBody = JSON.stringify({
          operationId: enrollmentId,
          proposedDestination: {
            stationId: h.pairing.environmentId(),
            origin: 'https://destination.example.test',
          },
          scope: 'individual',
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
          retention: { mode: 'live-mirror' },
        });
        const unboundEnrollment = await h.app.request(
          enrollmentPath,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${h.paired.credential}` },
            body: enrollmentBody,
          },
          REMOTE_TAILNET_ENV,
        );
        expect(unboundEnrollment.status, await unboundEnrollment.text()).toBe(
          403,
        );
        const enrollment = await h.app.request(
          enrollmentPath,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${bound.credential}` },
            body: enrollmentBody,
          },
          REMOTE_TAILNET_ENV,
        );
        const enrollmentResult = await enrollment.json();
        expect(enrollment.status, JSON.stringify(enrollmentResult)).toBe(200);
        expect(enrollmentResult).toMatchObject({
          data: {
            phase: 'prepared',
            destinationVerified: false,
            exportAuthority: false,
          },
        });
        const heldEnrollment = await h.app.request(
          `${enrollmentPath}/${enrollmentId}`,
          {
            headers: { Authorization: `Bearer ${bound.credential}` },
          },
          REMOTE_TAILNET_ENV,
        );
        expect(heldEnrollment.status).toBe(200);
        if (
          !enrollmentResult ||
          typeof enrollmentResult !== 'object' ||
          !('data' in enrollmentResult)
        )
          throw new Error('Missing source intent');
        const recipientPath = '/api/analytics/recipient-candidates';
        const recipientId = '11234567-89ab-4cde-8fab-0123456789ab';
        const recipientBody = JSON.stringify({
          operationId: recipientId,
          proposedSourceOrigin: 'https://station.example.test',
          sourceIntent: enrollmentIntentSchema.parse(enrollmentResult.data),
        });
        const unboundRecipient = await h.app.request(
          recipientPath,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${h.paired.credential}` },
            body: recipientBody,
          },
          REMOTE_TAILNET_ENV,
        );
        expect(unboundRecipient.status, await unboundRecipient.text()).toBe(
          403,
        );
        const recipient = await h.app.request(
          recipientPath,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${bound.credential}` },
            body: recipientBody,
          },
          REMOTE_TAILNET_ENV,
        );
        const recipientResult = await recipient.json();
        expect(recipient.status, JSON.stringify(recipientResult)).toBe(200);
        expect(recipientResult).toMatchObject({
          data: {
            phase: 'candidate',
            verification: 'key-possession-only',
            exportAuthority: false,
            sourceVerified: false,
            candidate: {
              claims: {
                destinationStationId: h.pairing.environmentId(),
                recipientPrincipalId: 'human:tailscale-serve:owner@github',
              },
            },
          },
        });
        const heldRecipient = await h.app.request(
          `${recipientPath}/${recipientId}`,
          {
            headers: { Authorization: `Bearer ${bound.credential}` },
          },
          REMOTE_TAILNET_ENV,
        );
        expect(heldRecipient.status).toBe(200);
        const sourceApprovalBody = JSON.stringify({
          operationId: '21234567-89ab-4cde-8fab-0123456789ab',
          sourceOperationId: enrollmentId,
          recipientCandidate: z
            .object({ data: z.object({ candidate: recipientCandidateSchema }) })
            .parse(recipientResult).data.candidate,
        });
        const sourceApprovalPath = '/api/analytics/source-grant-approvals';
        const unboundApproval = await h.app.request(
          sourceApprovalPath,
          {
            method: 'POST',
            headers: {
              host: 'station.example.test',
              Authorization: `Bearer ${h.paired.credential}`,
            },
            body: sourceApprovalBody,
          },
          REMOTE_TAILNET_ENV,
        );
        expect(unboundApproval.status, await unboundApproval.text()).toBe(403);
        const sourceApproval = await h.app.request(
          sourceApprovalPath,
          {
            method: 'POST',
            headers: {
              host: 'station.example.test',
              Authorization: `Bearer ${bound.credential}`,
            },
            body: sourceApprovalBody,
          },
          REMOTE_TAILNET_ENV,
        );
        const sourceApprovalResult = await sourceApproval.json();
        expect(
          sourceApproval.status,
          JSON.stringify(sourceApprovalResult),
        ).toBe(200);
        expect(sourceApprovalResult).toMatchObject({
          approval: { status: 'pending' },
        });
        expect(sourceApproval.headers.get('set-cookie')).toContain(
          'station-consent=',
        );
        h.pairing.revokeDevice(bound.device.id, 'operator-credential');
        await expect(heldRecipient.text()).rejects.toThrow(
          'Authority observation ended',
        );
        await expect(heldEnrollment.text()).rejects.toThrow(
          'Authority observation ended',
        );
        expect(
          (
            await h.app.request(
              path,
              { headers: { Authorization: `Bearer ${bound.credential}` } },
              REMOTE_TAILNET_ENV,
            )
          ).status,
        ).toBe(401);
      } finally {
        await h.roomRuntime.close();
        h.store.close();
      }
    });

    test('usage export uses the authenticated account and fences its queued body after account revocation', async () => {
      let active = true;
      const provider: DeploymentAuthenticationProvider = {
        version: DEPLOYMENT_AUTHENTICATION_VERSION,
        issuer: 'urn:station:analytics-account-fixture',
        displayName: 'Analytics fixture accounts',
        sessionCookies: ['export_account'],
        endpoints: [
          { path: '/logout', methods: ['POST'], operation: 'logout' },
        ],
        authenticate: async (request) =>
          active && request.headers.get('cookie') === 'export_account=present'
            ? {
                kind: 'authenticated',
                session: {
                  subject: 'export-person',
                  displayName: 'Export person',
                  sessionId: 'export-session',
                  authenticatedAt: new Date(Date.now() - 1000).toISOString(),
                  expiresAt: new Date(Date.now() + 60000).toISOString(),
                  contacts: [],
                },
              }
            : { kind: 'absent' },
        handle: async () => new Response(null, { status: 204 }),
      };
      const service = new DeploymentAuthenticationService(provider);
      const h = await setup('device', true, {
        service,
        publicOrigin: 'https://station.example.test',
      });
      try {
        const headers = {
          Cookie: 'export_account=present',
          Authorization: `Bearer ${h.paired.credential}`,
        };
        const identity = await service.authenticate(
          new Request('https://station.example.test', { headers }),
        );
        if (identity.kind !== 'authenticated')
          throw new Error('Fixture account did not authenticate');
        seedConversations(h.store, [['account-owned', identity.principal.id]]);
        h.store.appendEvent({
          eventId: 'account-owned:usage',
          threadId: 'account-owned',
          provider: 'claude',
          method: 'token-usage.updated',
          createdAt: new Date().toISOString(),
          promptTokens: 17,
        });
        const day = new Date().toISOString().slice(0, 10);
        const path = `/api/analytics/usage-export?from=${day}&to=${day}`;
        const response = await h.app.request(
          path,
          { headers },
          REMOTE_TAILNET_ENV,
        );
        const body = (await response.json()) as {
          data?: {
            observations: Array<{
              receipts: Array<{ threadId?: string; inputTokens?: number }>;
            }>;
          };
        };
        expect(response.status, JSON.stringify(body)).toBe(200);
        expect(
          body.data?.observations.flatMap((row) =>
            row.receipts.map((receipt) => [
              receipt.threadId,
              receipt.inputTokens,
            ]),
          ),
        ).toEqual([['account-owned', 17]]);
        const queued = await h.app.request(
          path,
          { headers },
          REMOTE_TAILNET_ENV,
        );
        active = false;
        await expect(queued.text()).rejects.toThrow(
          'Authority observation ended before response delivery',
        );
        expect(
          (await h.app.request(path, { headers }, REMOTE_TAILNET_ENV)).status,
        ).not.toBe(200);
      } finally {
        await h.roomRuntime.close();
        h.store.close();
      }
    });

    /** Agent conversations (thread id, owner) the knowledge adapter lists. */
    function seedConversations(
      seedStore: EventStore,
      conversations: ReadonlyArray<readonly [string, string]>,
    ) {
      for (const [threadId, userId] of conversations) {
        seedStore.upsertSession({
          threadId,
          provider: 'claude',
          status: 'closed',
          createdAt: '2026-09-04T00:00:00Z',
          updatedAt: '2026-09-04T00:00:00Z',
        });
        seedStore.appendEvent({
          eventId: `${threadId}:started`,
          threadId,
          sessionId: threadId,
          provider: 'claude',
          method: 'session.started',
          createdAt: '2026-09-04T00:00:00Z',
          metadata: { userId, agentSlug: 'claude' },
        } as never);
        seedStore.appendEvent({
          eventId: `${threadId}:prompt`,
          threadId,
          turnId: `${threadId}:turn`,
          provider: 'claude',
          method: 'turn.started',
          createdAt: '2026-09-04T00:00:01Z',
          prompt: `knowledge note for ${threadId}`,
        } as never);
      }
    }
    test('a phone waiting for approval cannot find or read the operator’s chat', async () => {
      const { app, pairing } = await principalSetup({
        knowledge: true,
        seed: (store) =>
          seedConversations(store, [
            ['private-before-pairing', LOCAL_OPERATOR_PRINCIPAL_ID],
          ]),
      });
      const rootId = 'root:conversations';
      const post = (
        path: string,
        body: unknown,
        headers: Record<string, string>,
      ) =>
        app.request(
          '/api/knowledge/index/' + path,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          },
          REMOTE_TAILNET_ENV,
        );
      const built = await post('rebuild', { rootId }, operatorHeaders);
      expect(built.status, await built.text()).toBe(200);
      const query = { query: 'knowledge note', rootIds: [rootId] };
      const control = await post('search', query, operatorHeaders);
      expect(control.status).toBe(200);
      expect(await control.json()).toMatchObject({
        data: [{ recordId: 'private-before-pairing' }],
      });
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: pairingScopePresetString('standard'),
      });
      const pending = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Waiting phone',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'waiting@example.test',
        },
      });
      expect(pending.status).toBe('pending');
      // Neither the pending request nor its offer is a device credential.
      for (const token of [pending.requestId, offer.challenge]) {
        const headers = {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        };
        for (const response of [
          await post('search', query, headers),
          await app.request(
            '/api/knowledge/roots/root:conversations/records/private-before-pairing',
            { headers },
            REMOTE_TAILNET_ENV,
          ),
        ]) {
          expect(response.status).toBe(401);
          expect(await response.text()).not.toContain('private-before-pairing');
        }
      }
    });

    // M1 (round 3): the Neo4j projection is Station-wide; every read re-checks
    // each conversation node as the caller, and a path never crosses one the
    // caller cannot read.
    test.each(OUTSIDERS)(
      'the Neo4j graph and shortest path show a caller only the conversation nodes it may read (outsider: %s)',
      async (outsider) => {
        const driver = new FakeNeo4jDriver();
        neo4jFake.driver = driver;
        registerNeo4jGraphViewConnection({ uri: 'neo4j://localhost:7687' });
        try {
          const { app, pairing } = await setupWithOtherLogin({
            knowledge: true,
            seed: (seedStore) =>
              seedConversations(seedStore, [
                ['op-a', LOCAL_OPERATOR_PRINCIPAL_ID],
                ['op-b', LOCAL_OPERATOR_PRINCIPAL_ID],
                ['op-c', LOCAL_OPERATOR_PRINCIPAL_ID],
                ['str', STRANGER],
              ]),
          });
          // The projection as the Station indexer's sync leaves it: built from
          // ALL sessions (the stranger's included), with op-a and op-b linked
          // only through the stranger's node. Every read re-checks the caller.
          const session = driver.session();
          for (const id of ['op-a', 'op-b', 'op-c', 'str'])
            await session.run(NEO4J_SYNC_QUERIES.mergeNode, {
              rootId: 'root:conversations',
              id,
              type: 'raw',
              title: `title of ${id}`,
              category: 'conversation',
              contentHash: id,
              syncedAt: '2026-09-04T00:00:00Z',
            });
          for (const [sourceId, targetId] of [
            ['op-a', 'str'],
            ['str', 'op-b'],
            ['op-b', 'op-c'],
          ])
            await session.run(NEO4J_SYNC_QUERIES.mergeEdge, {
              rootId: 'root:conversations',
              sourceId,
              targetId,
              kind: 'related',
              label: null,
              contentHash: `${sourceId}-${targetId}`,
            });
          const get = async (credential: string, path: string) => {
            const response = await app.request(
              `/api/knowledge/roots/root:conversations/graph/neo4j${path}`,
              { headers: { Authorization: `Bearer ${credential}` } },
              REMOTE_TAILNET_ENV,
            );
            const body = (await response.json()) as any;
            expect(response.status, JSON.stringify(body)).toBe(200);
            return body.data;
          };
          const operatorGraph = await get(OPERATOR_SECRET, '');
          expect(
            operatorGraph.nodes.map((node: { id: string }) => node.id).sort(),
          ).toEqual(['op-a', 'op-b', 'op-c']);
          expect(operatorGraph.edges).toEqual([
            expect.objectContaining({ source: 'op-b', target: 'op-c' }),
          ]);
          expect(JSON.stringify(operatorGraph)).not.toContain('title of str');
          // The only op-a..op-b route crosses the stranger's node: no path.
          expect(
            await get(OPERATOR_SECRET, '/shortest-path?fromId=op-a&toId=op-b'),
          ).toBeNull();
          expect(
            await get(OPERATOR_SECRET, '/shortest-path?fromId=op-b&toId=op-c'),
          ).toEqual({ nodeIds: ['op-b', 'op-c'], length: 1 });

          // RD-10: a remote Station gets no conversation rules at all.
          const peer = pairOutsider(pairing, outsider);
          for (const path of ['', '/shortest-path?fromId=op-b&toId=op-c']) {
            const refused = await app.request(
              `/api/knowledge/roots/root:conversations/graph/neo4j${path}`,
              { headers: { Authorization: `Bearer ${peer.credential}` } },
              REMOTE_TAILNET_ENV,
            );
            expect(refused.status).toBe(403);
            expect(await refused.text()).not.toMatch(/title of|op-[abc]/);
          }
        } finally {
          clearNeo4jGraphViewConnection();
          neo4jFake.driver = undefined;
        }
      },
    );

    // Building a conversation-backed root's graph is the operator's alone
    // (a peer's sync would disclose counts); the Station indexer builds it
    // from all sessions and every read re-checks the caller.
    test.each(OUTSIDERS)(
      'only the operator may sync the conversation graph, and each caller then reads only its own nodes (outsider: %s)',
      async (outsider) => {
        const driver = new FakeNeo4jDriver();
        neo4jFake.driver = driver;
        registerNeo4jGraphViewConnection({ uri: 'neo4j://localhost:7687' });
        try {
          const { app, pairing } = await setupWithOtherLogin({
            knowledge: true,
            seed: (seedStore) =>
              seedConversations(seedStore, [
                ['operator-note', LOCAL_OPERATOR_PRINCIPAL_ID],
                ['stranger-note', STRANGER],
              ]),
          });
          const peer = pairOutsider(pairing, outsider);
          const sync = (credential: string) =>
            app.request(
              '/api/knowledge/roots/root:conversations/graph/neo4j-sync',
              {
                method: 'POST',
                headers: { Authorization: `Bearer ${credential}` },
              },
              REMOTE_TAILNET_ENV,
            );
          const refused = await sync(peer.credential);
          expect(refused.status).toBe(403);
          expect(await refused.text()).not.toMatch(/nodesWritten|records/);
          const synced = await sync(OPERATOR_SECRET);
          const syncedBody = (await synced.json()) as any;
          expect(synced.status, JSON.stringify(syncedBody)).toBe(200);
          // All sessions, not only the operator's account.
          expect(syncedBody.data.nodesWritten).toBe(2);
          const nodes = async (credential: string) => {
            const response = await app.request(
              '/api/knowledge/roots/root:conversations/graph/neo4j',
              { headers: { Authorization: `Bearer ${credential}` } },
              REMOTE_TAILNET_ENV,
            );
            return ((await response.json()) as any).data.nodes.map(
              (node: { id: string }) => node.id,
            );
          };
          expect(await nodes(OPERATOR_SECRET)).toEqual(['operator-note']);
          // RD-10: a remote Station reads no conversation graph.
          expect(
            (
              await app.request(
                '/api/knowledge/roots/root:conversations/graph/neo4j',
                { headers: { Authorization: `Bearer ${peer.credential}` } },
                REMOTE_TAILNET_ENV,
              )
            ).status,
          ).toBe(403);
        } finally {
          clearNeo4jGraphViewConnection();
          neo4jFake.driver = undefined;
        }
      },
    );

    // (a)+(b): a caller cannot create another conversation-backed root, and
    // a conversation-backed root under ANY id is filtered and build-gated by
    // its adapter, not by its id.
    test.each(OUTSIDERS)(
      'conversation-store roots are neither creatable nor exploitable under another id (outsider: %s)',
      async (outsider) => {
        const driver = new FakeNeo4jDriver();
        neo4jFake.driver = driver;
        registerNeo4jGraphViewConnection({ uri: 'neo4j://localhost:7687' });
        try {
          const { app, pairing, knowledgeProvider } = await principalSetup({
            knowledge: true,
            seed: (seedStore) =>
              seedConversations(seedStore, [
                ['operator-note', LOCAL_OPERATOR_PRINCIPAL_ID],
              ]),
          });
          const peer = pairOutsider(pairing, outsider);
          const peerHeaders = {
            Authorization: `Bearer ${peer.credential}`,
            'Content-Type': 'application/json',
          };
          const adapters = await app.request(
            '/api/knowledge/adapters',
            { headers: peerHeaders },
            REMOTE_TAILNET_ENV,
          );
          expect(
            ((await adapters.json()) as any).data.map(
              (a: { id: string }) => a.id,
            ),
          ).not.toContain('conversation-store');
          const created = await app.request(
            '/api/knowledge/roots',
            {
              method: 'POST',
              headers: peerHeaders,
              body: JSON.stringify({
                scope: { kind: 'personal' },
                adapterId: 'conversation-store',
              }),
            },
            REMOTE_TAILNET_ENV,
          );
          expect(created.status, await created.clone().text()).toBe(403);

          // Such a root existing anyway (not through the API).
          const other = await knowledgeProvider!.createRoot({
            scope: { kind: 'personal' },
            adapterId: 'conversation-store',
            storeRoot: '/unused',
            displayName: 'Other',
          });
          const session = driver.session();
          await session.run(NEO4J_SYNC_QUERIES.mergeNode, {
            rootId: other.id,
            id: 'operator-note',
            type: 'raw',
            title: 'operator secret title',
            category: 'conversation',
            contentHash: 'x',
            syncedAt: '2026-09-04T00:00:00Z',
          });
          const read = await app.request(
            `/api/knowledge/roots/${encodeURIComponent(other.id)}/graph/neo4j`,
            { headers: peerHeaders },
            REMOTE_TAILNET_ENV,
          );
          expect(await read.text()).not.toContain('operator secret title');
          const sync = await app.request(
            `/api/knowledge/roots/${encodeURIComponent(other.id)}/graph/neo4j-sync`,
            { method: 'POST', headers: peerHeaders },
            REMOTE_TAILNET_ENV,
          );
          expect(sync.status).toBe(403);
          const rebuild = await app.request(
            '/api/knowledge/index/rebuild',
            {
              method: 'POST',
              headers: peerHeaders,
              body: JSON.stringify({ rootId: other.id }),
            },
            REMOTE_TAILNET_ENV,
          );
          expect(rebuild.status).toBe(403);
        } finally {
          clearNeo4jGraphViewConnection();
          neo4jFake.driver = undefined;
        }
      },
    );

    // Round 5: the reviewer's scenario. A deregistered root's projection
    // survives in Neo4j; nothing could then check it per caller, so its
    // reads fail closed, and the built-in root cannot be deregistered.
    test.each(OUTSIDERS)(
      'the conversation root cannot be removed, and a deregistered root’s projection is never returned (outsider: %s)',
      async (outsider) => {
        const driver = new FakeNeo4jDriver();
        neo4jFake.driver = driver;
        registerNeo4jGraphViewConnection({ uri: 'neo4j://localhost:7687' });
        try {
          const { app, pairing, knowledgeProvider } = await principalSetup({
            knowledge: true,
            seed: (seedStore) =>
              seedConversations(seedStore, [
                ['operator-note', LOCAL_OPERATOR_PRINCIPAL_ID],
                ['stranger-note', STRANGER],
              ]),
          });
          const synced = await app.request(
            '/api/knowledge/roots/root:conversations/graph/neo4j-sync',
            { method: 'POST', headers: operatorHeaders },
            REMOTE_TAILNET_ENV,
          );
          expect(synced.status, await synced.clone().text()).toBe(200);
          const peer = pairOutsider(pairing, outsider);
          const peerHeaders = { Authorization: `Bearer ${peer.credential}` };
          const removed = await app.request(
            '/api/knowledge/roots/root:conversations',
            { method: 'DELETE', headers: peerHeaders },
            REMOTE_TAILNET_ENV,
          );
          // Another Station gets the not-found; a person is told the
          // address is the Station owner's. Neither removes it.
          expect(removed.status, await removed.clone().text()).toBe(
            outsider === 'another person' ? 403 : 404,
          );
          expect(
            await knowledgeProvider!.getRoot('root:conversations'),
          ).not.toBe(null);

          // Deregistered some other way: the projection is still in Neo4j.
          await knowledgeProvider!.removeRoot('root:conversations');
          for (const path of [
            '',
            '/shortest-path?fromId=operator-note&toId=stranger-note',
          ]) {
            const response = await app.request(
              `/api/knowledge/roots/root:conversations/graph/neo4j${path}`,
              { headers: peerHeaders },
              REMOTE_TAILNET_ENV,
            );
            const text = await response.text();
            // The graph is among the Station owner's addresses too.
            expect(response.status, text).toBe(
              outsider === 'another person' ? 403 : 404,
            );
            expect(text).not.toContain('note');
          }
        } finally {
          clearNeo4jGraphViewConnection();
          neo4jFake.driver = undefined;
        }
      },
    );

    // #5869: a chat an automation rule started is held. Another chat's Agent
    // (a Station Control caller) finds it in no knowledge search, record
    // list or record read; the held chat's own Agent still reads it.
    test("another chat's Agent finds no held automation chat in knowledge search, list or read; its own Agent reads it", async () => {
      const { app } = await principalSetup({
        knowledge: true,
        stationControlCallers: true,
        seed: (seedStore) => {
          seedConversations(seedStore, [
            ['rule-held', LOCAL_OPERATOR_PRINCIPAL_ID],
            ['op-plain', LOCAL_OPERATOR_PRINCIPAL_ID],
            ['op-asker', LOCAL_OPERATOR_PRINCIPAL_ID],
          ]);
          seedStore.recordAutomationRuleSessionStart({
            sessionId: 'rule-held',
            taskId: 'rule-task',
            ruleId: 'rule-1',
            intentId: 'intent-1',
          });
        },
      });
      const as = (sessionId: string) => ({
        'Content-Type': 'application/json',
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpToken(
          sessionId,
          'sdk-in-process',
        ).token,
      });
      // The Station indexer builds the shared index from all sessions.
      const rebuilt = await app.request(
        '/api/knowledge/index/rebuild',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${OPERATOR_SECRET}`,
          },
          body: JSON.stringify({ rootId: 'root:conversations' }),
        },
        REMOTE_TAILNET_ENV,
      );
      expect(rebuilt.status, await rebuilt.clone().text()).toBe(200);
      const call = async (sessionId: string, path: string, body?: unknown) => {
        const response = await app.request(
          `/api/knowledge${path}`,
          {
            method: body === undefined ? 'GET' : 'POST',
            headers: as(sessionId),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          LOOPBACK_SERVE_PROXY_ENV,
        );
        return {
          status: response.status,
          body: (await response.json()) as any,
        };
      };
      const search = (sessionId: string) =>
        call(sessionId, '/index/search', {
          query: 'knowledge note',
          rootIds: ['root:conversations'],
        });
      const ids = (rows: { recordId?: string; id?: string }[]) =>
        rows.map((row) => row.recordId ?? row.id).sort();

      // Another chat's Agent: search, list and read leave the held chat out.
      const found = await search('op-asker');
      expect(found.status, JSON.stringify(found.body)).toBe(200);
      expect(ids(found.body.data)).toEqual(['op-asker', 'op-plain']);
      const listed = await call(
        'op-asker',
        '/roots/root:conversations/records?type=raw',
      );
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      const listedIds = ids(listed.body.data.records ?? listed.body.data);
      expect(listedIds).toContain('op-plain');
      expect(listedIds).not.toContain('rule-held');
      const read = await call(
        'op-asker',
        '/roots/root:conversations/records/rule-held',
      );
      expect(read.status).toBe(404);
      expect(JSON.stringify(read.body)).not.toContain(
        'knowledge note for rule-held',
      );
      const plain = await call(
        'op-asker',
        '/roots/root:conversations/records/op-plain',
      );
      expect(plain.status).toBe(200);

      // The held chat's own Agent reads its own record and finds it.
      const own = await call(
        'rule-held',
        '/roots/root:conversations/records/rule-held',
      );
      expect(own.status, JSON.stringify(own.body)).toBe(200);
      expect(ids((await search('rule-held')).body.data)).toContain('rule-held');

      // A rebuild another chat's Agent starts builds the shared index from
      // every chat, the held one included; that Agent's search still leaves
      // it out, and the held chat's own Agent still finds it.
      const rebuiltByOther = await call('op-asker', '/index/rebuild', {
        rootId: 'root:conversations',
      });
      expect(rebuiltByOther.status, JSON.stringify(rebuiltByOther.body)).toBe(
        200,
      );
      expect(ids((await search('op-asker')).body.data)).toEqual([
        'op-asker',
        'op-plain',
      ]);
      expect(ids((await search('rule-held')).body.data)).toContain('rule-held');
    });

    // Only the operator rebuilds the conversation index; the Station indexer
    // builds it from ALL sessions, so after the operator's rebuild each caller
    // (a non-account WhoIs principal included) finds exactly its own set.
    test.each(OUTSIDERS)(
      'only the operator rebuilds the conversation index, and each caller then finds exactly what it may read (outsider: %s)',
      async (outsider) => {
        const { app, pairing } = await setupWithOtherLogin({
          knowledge: true,
          seed: (seedStore) =>
            seedConversations(seedStore, [
              ['operator-note', LOCAL_OPERATOR_PRINCIPAL_ID],
              ['stranger-note', STRANGER],
            ]),
        });
        const peer = pairOutsider(pairing, outsider);
        const post = (
          headers: Record<string, string>,
          path: string,
          body: unknown,
          env = REMOTE_TAILNET_ENV,
        ) =>
          app.request(
            `/api/knowledge${path}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...headers },
              body: JSON.stringify(body),
            },
            env,
          );
        const bearer = (credential: string) => ({
          Authorization: `Bearer ${credential}`,
        });
        const refused = await post(bearer(peer.credential), '/index/rebuild', {
          rootId: 'root:conversations',
        });
        expect(refused.status).toBe(403);
        expect(await refused.text()).not.toMatch(/records|chunks/);
        const rebuilt = await post(bearer(OPERATOR_SECRET), '/index/rebuild', {
          rootId: 'root:conversations',
        });
        const rebuiltBody = (await rebuilt.json()) as any;
        expect(rebuilt.status, JSON.stringify(rebuiltBody)).toBe(200);
        // All sessions, the stranger's included.
        expect(rebuiltBody.data.roots[0]).toMatchObject({
          status: 'ok',
          records: 2,
        });
        const hits = async (
          headers: Record<string, string>,
          env = REMOTE_TAILNET_ENV,
        ) => {
          const response = await post(
            headers,
            '/index/search',
            { query: 'knowledge note', rootIds: ['root:conversations'] },
            env,
          );
          const body = (await response.json()) as any;
          expect(response.status, JSON.stringify(body)).toBe(200);
          return body.data
            .map((hit: { recordId: string }) => hit.recordId)
            .sort();
        };
        // Knowledge search is the Station owner's: a person is told so,
        // the same answer whatever they search for.
        const refusedSearch = async (
          headers: Record<string, string>,
          env = REMOTE_TAILNET_ENV,
        ) => {
          const response = await post(
            headers,
            '/index/search',
            { query: 'knowledge note', rootIds: ['root:conversations'] },
            env,
          );
          expect(response.status).toBe(403);
          expect(await response.json()).toEqual(STATION_OWNER_ONLY);
        };
        expect(await hits(bearer(OPERATOR_SECRET))).toEqual(['operator-note']);
        if (outsider === 'another person')
          await refusedSearch(bearer(peer.credential));
        else expect(await hits(bearer(peer.credential))).toEqual([]);
        // A Tailscale identity outside the personal account, through the
        // device the operator bound to them (RD-2), is a person too.
        const strangerHeaders = {
          ...bearer(pairPersonDevice(pairing, 'stranger@example').credential),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
            JSON.stringify({
              provider: 'tailscale-serve',
              login: 'stranger@example',
            }),
          ).toString('base64url'),
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        };
        await refusedSearch(strangerHeaders, LOOPBACK_SERVE_PROXY_ENV);
      },
    );

    // LOW-3, closed by default since: a caller whose principal cannot be
    // resolved acts for nobody, so it is refused like a person on an
    // address that is the owner's, and no attach happens.
    test('an MCP-UI call whose principal cannot be resolved is refused and attaches nothing', async () => {
      const flowReads: Array<{ threadId: string; readable: boolean }> = [];
      const { app, pairing, paired } = await principalSetup({ flowReads });
      // The device is bound to one person while the request's ingress names
      // another: the credential authenticates, but principal resolution
      // refuses the conflict.
      const identify = pairing.identifyDevice.bind(pairing);
      vi.spyOn(pairing, 'identifyDevice').mockImplementation((credential) => {
        const device = identify(credential);
        return device
          ? ({
              ...device,
              principalBinding: {
                provider: 'tailscale-serve',
                subject: 'someone-else@github',
              },
            } as never)
          : device;
      });
      const response = await app.request(
        '/integrations/example-server/ui/call',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${paired.credential}`,
            'Content-Type': 'application/json',
            [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
              JSON.stringify({
                provider: 'tailscale-serve',
                login: 'owner@github',
              }),
            ).toString('base64url'),
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          },
          body: JSON.stringify({
            tool: 'example-tool',
            arguments: {},
            threadId: 'operator-owned',
          }),
        },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      expect(response.status, await response.clone().text()).toBe(403);
      expect(await response.json()).toEqual(STATION_OWNER_ONLY);
      expect(flowReads).toEqual([]);
    });

    // LOW-1: through the production runtime-routes composition, Station's
    // internal token (which any agent holding a stdio child's env can
    // present) starts a session that is the operator's to read but acts for
    // no one; the operator's own credential starts an ordinary one.
    test('the production task and board-intent routes refuse an internal-token dispatch and attribute the operator’s own', async () => {
      const dispatch = vi.fn(async () => ({
        kind: 'failed' as const,
        reason: 'test stops at the dispatcher',
      }));
      const { app } = await principalSetup({
        taskDispatcher: { dispatch },
      });
      const internalHeaders = {
        'Content-Type': 'application/json',
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
      };
      // #2377 slice A: no station-control tool reaches either route, so the
      // station-control authority guard refuses the per-boot internal token
      // before the route could even mark it unattributed.
      const internalDispatch = await app.request(
        '/api/tasks/task-1/dispatch',
        { method: 'POST', headers: internalHeaders, body: '{}' },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      await app.request(
        '/api/tasks/task-1/dispatch',
        { method: 'POST', headers: operatorHeaders, body: '{}' },
        REMOTE_TAILNET_ENV,
      );
      const intent = await app.request(
        '/api/projects/project/operating-state/intent',
        {
          method: 'POST',
          headers: internalHeaders,
          body: JSON.stringify({
            consent: true,
            intent: {
              id: 'dispatch-1',
              kind: 'task dispatch',
              authority: { product: 'station', command: 'task dispatch' },
              subjectRefs: [{ product: 'station', kind: 'task', id: 'task-1' }],
            },
          }),
        },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      for (const refused of [internalDispatch, intent]) {
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({
          code: 'station_control_route_unmapped',
        });
      }
      const owners = dispatch.mock.calls.map((call) => {
        const intentArg = (call as unknown[])[1] as {
          ownerUserId: string;
          ownerAttribution?: string;
        };
        return {
          ownerUserId: intentArg.ownerUserId,
          ownerAttribution: intentArg.ownerAttribution,
        };
      });
      expect(owners).toEqual([
        {
          ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
          ownerAttribution: undefined,
        },
      ]);
    });

    /**
     * Who must not read the operator's records here: a connected Station
     * (RD-10) and another person's phone, paired through Tailscale and tied
     * to them, with the same read and operate access (RD-7).
     */
    function pairOutsider(pairing: DevicePairingService, outsider: Outsider) {
      return outsider === 'another person'
        ? pairPersonDevice(
            pairing,
            'someone-else@example.test',
            pairingScopePresetString('delegation'),
          )
        : pairDelegationPeer(pairing);
    }

    function pairDelegationPeer(pairing: DevicePairingService) {
      stationGate.open = true;
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: pairingScopePresetString('delegation'),
        kind: 'delegation',
      });
      const request = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Delegation peer',
      });
      pairing.confirmRequest(
        request.requestId,
        {
          kind: 'presented-credential',
        },
        undefined,
        { matchNumber: request.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });
    }

    // The gate as Station itself mounts it. Everywhere else in this file it is
    // open, so that the routes show what they refuse by themselves.
    test('another Station is stopped before Station’s real routes, and the owner can look it up', async () => {
      const record = vi.spyOn(SecurityAuditLog.prototype, 'recordBestEffort');
      const { app, pairing } = await principalSetup({
        providers: [
          {
            id: 'proxy',
            kind: 'model',
            type: 'openai-compat',
            name: 'Proxy',
            enabled: true,
            status: 'ready',
            capabilities: ['llm'],
            prerequisites: [],
            config: {
              baseUrl: 'https://proxy.example.test/v1',
              defaultModel: 'glm-5.3',
            },
          },
        ],
      });
      const peer = pairDelegationPeer(pairing);
      stationGate.open = false;
      const ask = (path: string, credential: string, body?: unknown) =>
        app.request(
          path,
          {
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
            },
            ...(body
              ? { method: 'POST', body: JSON.stringify(body) }
              : { method: 'GET' }),
          },
          REMOTE_TAILNET_ENV,
        );
      for (const path of [
        '/api/attention',
        '/events',
        '/api/orchestration/events?threadId=operator-owned&includeGeneral=1',
      ]) {
        const answer = await ask(path, peer.credential);
        expect([answer.status, await answer.json()], path).toEqual([
          403,
          expect.objectContaining({ code: STATION_CONNECTION_REFUSED_CODE }),
        ]);
      }
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'station-connection-refused',
          actor: `station-connection:${peer.device.id}`,
          subject: 'GET api/attention',
        }),
      );
      // What the routes further in refuse a Station is there to read as well.
      for (const [path, body, subject] of [
        [
          '/api/orchestration/delegations',
          {
            prompt: 'x',
            clientTurnId: 'k',
            target: {
              environment: { kind: 'saved', id: 'third' },
              agent: 'planner',
            },
          },
          'POST api/orchestration/delegations (for a third Station)',
        ],
        [
          '/api/orchestration/commands',
          {
            type: 'setApprovalMode',
            threadId: 'operator-owned',
            approvalMode: 'auto',
            basedOnSequence: null,
          },
          'POST api/orchestration/commands (command setApprovalMode)',
        ],
      ] as const) {
        const answer = await ask(path, peer.credential, body);
        expect(answer.status, await answer.clone().text()).toBe(403);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'station-connection-refused',
            subject,
          }),
        );
      }
      // It gets the models of a provider, and the owner also where it is.
      const configOf = async (credential: string) =>
        (await readJson(await ask('/api/connections/models', credential)))
          .data[0].config;
      expect(await configOf(peer.credential)).toEqual({
        defaultModel: 'glm-5.3',
      });
      expect(await configOf(OPERATOR_SECRET)).toEqual({
        baseUrl: 'https://proxy.example.test/v1',
        defaultModel: 'glm-5.3',
      });
      // No route answers before the gate: until then there is only middleware.
      const gate = app.routes.findIndex(
        ({ handler }) => handler.name === 'stationGate',
      );
      expect(gate).toBeGreaterThan(0);
      expect(
        app.routes
          .slice(0, gate)
          .filter(({ method, path }) => method !== 'ALL' || !path.endsWith('*'))
          .map(({ method, path }) => `${method} ${path}`),
      ).toEqual([]);
      // The routes are there, and what a Station needs is open.
      expect((await ask('/api/attention', OPERATOR_SECRET)).status).toBe(200);
      expect((await ask('/api/auth/authority', peer.credential)).status).toBe(
        200,
      );
    });

    test('another Station finds out what became of a request in its own chat, and learns nothing of any other', async () => {
      let office!: ReturnType<typeof pairDelegationPeer>;
      let workshop!: ReturnType<typeof pairDelegationPeer>;
      const { app } = await principalSetup({
        seed: (store, pairing) => {
          office = pairDelegationPeer(pairing);
          workshop = pairDelegationPeer(pairing);
          seedConversations(store, [
            ['office-chat', `station:${office.device.id}`],
            ['workshop-chat', `station:${workshop.device.id}`],
          ]);
          for (const threadId of [
            'office-chat',
            'workshop-chat',
            'operator-owned',
            'stranger-owned',
          ])
            store.appendEvent({
              eventId: `${threadId}:asked`,
              threadId,
              turnId: `${threadId}:turn`,
              provider: 'claude',
              createdAt: '2026-09-04T00:00:03Z',
              method: 'request.opened',
              requestId: 'allow',
              requestType: 'approval',
              title: `Run the tests of ${threadId}`,
            });
        },
      });
      stationGate.open = false;
      const read = async (
        credential: string,
        threadId: string,
        query = `?eventId=${encodeURIComponent(`${threadId}:asked`)}`,
      ) => {
        const answer = await app.request(
          `/api/orchestration/sessions/${threadId}/requests/allow${query}`,
          { headers: { Authorization: `Bearer ${credential}` } },
          REMOTE_TAILNET_ENV,
        );
        return [answer.status, await answer.text()] as const;
      };
      const [status, own] = await read(office.credential, 'office-chat');
      expect(status, own).toBe(200);
      expect(JSON.parse(own)).toMatchObject({
        success: true,
        data: { reference: { threadId: 'office-chat', requestId: 'allow' } },
      });
      const nowhere = await read(office.credential, 'no-such-chat');
      expect(nowhere[0]).toBe(404);
      for (const threadId of [
        'operator-owned',
        'stranger-owned',
        'workshop-chat',
      ])
        expect(await read(office.credential, threadId)).toEqual(nowhere);
      // The other Station's chat is there: it reads its own.
      expect((await read(workshop.credential, 'workshop-chat'))[0]).toBe(200);
      // Nothing beside the one parameter comes along.
      const more = await read(
        office.credential,
        'office-chat',
        '?eventId=office-chat%3Aasked&other=1',
      );
      expect([more[0], JSON.parse(more[1]).code]).toEqual([
        403,
        STATION_CONNECTION_REFUSED_CODE,
      ]);
    });

    // M1: the spatial board resolves pinned sessions as the requesting
    // principal, never as a fixed operator authority.
    test.each(OUTSIDERS)(
      'the spatial board resolves an operator session for the operator and as missing for a non-member (outsider: %s)',
      async (outsider) => {
        const { app, pairing } = await principalSetup({ flowReads: [] });
        const pin = await app.request(
          '/api/spatial-board/pins',
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({
              expectedRevision: 0,
              pin: {
                id: 'pin-operator',
                reference: { kind: 'session', id: 'operator-owned' },
                x: 0,
                y: 0,
                width: 320,
                height: 180,
                order: 0,
              },
            }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(pin.status, await pin.clone().text()).toBe(200);
        const boardFor = (credential: string) =>
          app.request(
            '/api/spatial-board/resolved',
            { headers: { Authorization: `Bearer ${credential}` } },
            REMOTE_TAILNET_ENV,
          );
        const stateFor = async (credential: string) => {
          const response = await boardFor(credential);
          const body = (await response.json()) as any;
          expect(response.status, JSON.stringify(body)).toBe(200);
          return JSON.stringify(body.data);
        };
        expect(await stateFor(OPERATOR_SECRET)).toContain('"state":"current"');
        const peer = pairOutsider(pairing, outsider);
        if (outsider === 'another person') {
          // The board is the Station owner's: a person is told so, and sees
          // nothing of the operator's Session.
          const refused = await boardFor(peer.credential);
          expect(refused.status).toBe(403);
          expect(await refused.json()).toEqual(STATION_OWNER_ONLY);
          return;
        }
        const peerView = await stateFor(peer.credential);
        expect(peerView).toContain('"state":"missing"');
        expect(peerView).not.toContain('"state":"current"');
      },
    );

    // M1: an MCP-UI call names its thread; the Flow-run read that decides
    // whether evidence attaches must be the caller's.
    test.each(OUTSIDERS)(
      'MCP-UI evidence attach reads the named thread as the calling principal (outsider: %s)',
      async (outsider) => {
        const flowReads: Array<{ threadId: string; readable: boolean }> = [];
        const { app, pairing } = await principalSetup({ flowReads });
        const call = (credential: string) =>
          app.request(
            '/integrations/example-server/ui/call',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${credential}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                tool: 'example-tool',
                arguments: {},
                threadId: 'operator-owned',
              }),
            },
            REMOTE_TAILNET_ENV,
          );
        const operatorCall = await call(OPERATOR_SECRET);
        const peer = pairOutsider(pairing, outsider);
        const peerCall = await call(peer.credential);
        // A person is refused at the gate (the address is the owner's) and
        // reads nothing; another Station reads it as itself and may not.
        if (outsider === 'another person') {
          expect(peerCall.status).toBe(403);
          expect(await peerCall.clone().json()).toEqual(STATION_OWNER_ONLY);
        }
        expect(
          flowReads,
          `${operatorCall.status} ${await operatorCall.text()} / ${peerCall.status} ${await peerCall.text()}`,
        ).toEqual([
          { threadId: 'operator-owned', readable: true },
          ...(outsider === 'another person'
            ? []
            : [{ threadId: 'operator-owned', readable: false }]),
        ]);
      },
    );

    // H1: the conversation knowledge adapter reads sessions as the principal
    // of the `/api/knowledge` request, never as a fixed operator authority.
    test.each(OUTSIDERS)(
      'knowledge conversation records are the request principal’s: the operator reads the account’s, an outsider reads none of them (outsider: %s)',
      async (outsider) => {
        const agentSession = (threadId: string, userId: string) => [
          {
            eventId: `${threadId}:started`,
            threadId,
            sessionId: threadId,
            provider: 'claude',
            method: 'session.started',
            createdAt: '2026-09-04T00:00:00Z',
            metadata: { userId, agentSlug: 'claude' },
          },
          {
            eventId: `${threadId}:prompt`,
            threadId,
            turnId: `${threadId}:turn`,
            provider: 'claude',
            method: 'turn.started',
            createdAt: '2026-09-04T00:00:01Z',
            prompt: `knowledge note for ${threadId}`,
          },
        ];
        const { app, pairing } = await setupWithOtherLogin({
          knowledge: true,
          seed: (seedStore) => {
            for (const threadId of ['operator-note', 'stranger-note'])
              seedStore.upsertSession({
                threadId,
                provider: 'claude',
                status: 'closed',
                createdAt: '2026-09-04T00:00:00Z',
                updatedAt: '2026-09-04T00:00:00Z',
              });
            for (const event of [
              ...agentSession('operator-note', LOCAL_OPERATOR_PRINCIPAL_ID),
              ...agentSession(
                'stranger-note',
                'human:tailscale-serve:stranger@example',
              ),
            ])
              seedStore.appendEvent(event as never);
          },
        });
        const recordIds = async (credential: string) => {
          const response = await app.request(
            '/api/knowledge/roots/root:conversations/records?type=raw',
            { headers: { Authorization: `Bearer ${credential}` } },
            REMOTE_TAILNET_ENV,
          );
          const body = (await response.json()) as {
            data?: Array<{ id: string }>;
          };
          expect(response.status, JSON.stringify(body)).toBe(200);
          return (body.data ?? []).map((record) => record.id).sort();
        };
        await expect(recordIds(OPERATOR_SECRET)).resolves.toEqual([
          'operator-note',
        ]);
        // A delegation peer holds orchestration read access but is not a
        // member of the personal conversation account; RD-10, a remote
        // Station gets no conversation rules at all.
        const peer = pairOutsider(pairing, outsider);
        const list = await app.request(
          '/api/knowledge/roots/root:conversations/records?type=raw',
          { headers: { Authorization: `Bearer ${peer.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        if (outsider === 'another person') {
          // A person reads their own conversation records: none here, and
          // none of the operator's or the stranger's.
          expect(list.status).toBe(200);
          const listed = (await list.json()) as { data?: unknown[] };
          expect(listed.data ?? []).toEqual([]);
        } else expect(list.status).toBe(403);
        const direct = await app.request(
          '/api/knowledge/roots/root:conversations/records/operator-note',
          { headers: { Authorization: `Bearer ${peer.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(outsider === 'another person' ? [403, 404] : [403]).toContain(
          direct.status,
        );
        expect(await direct.text()).not.toContain('knowledge note');
      },
    );

    test.each(OUTSIDERS)(
      'private memory preview keeps pending proposals out of search (outsider: %s)',
      async (outsider) => {
        const embedded: string[][] = [];
        const {
          app,
          pairing,
          paired,
          knowledgeProvider,
          roomHomeDir,
          featurePreviews,
        } = await principalSetup({
          knowledge: true,
          ownerDeviceStanding: true,
          onKnowledgeEmbed: (texts) => embedded.push(texts),
        });
        vi.stubEnv('STATION_HOME', roomHomeDir);
        const headers = {
          Authorization: `Bearer ${OPERATOR_SECRET}`,
          'Content-Type': 'application/json',
        };
        const request = (path: string, init: RequestInit = {}) =>
          app.request(path, init, REMOTE_TAILNET_ENV);
        expect(
          (
            await request('/api/knowledge/memory/root', {
              method: 'POST',
              headers,
            })
          ).status,
        ).toBe(404);
        expect(
          (await knowledgeProvider!.listRoots()).some(
            (root) => root.adapterId === 'corpus-private-memory',
          ),
        ).toBe(false);
        await featurePreviews.setEnabled('private-memory', true);
        const created = await request('/api/knowledge/memory/root', {
          method: 'POST',
          headers,
        });
        expect(created.status, await created.clone().text()).toBe(200);
        const root = ((await created.json()) as { data: { id: string } }).data;
        const candidate = {
          requestKey: 'opaque-request',
          candidate: {
            type: 'raw',
            title: 'Pending',
            body: 'pending-only-memory',
            category: 'memory',
            provenance: { agent: 'fixture' },
          },
          evidence: { agent: 'fixture', proposal: 'evidence' },
        };
        const createdProposal = await request(
          '/api/knowledge/memory/proposals',
          {
            method: 'POST',
            headers,
            body: JSON.stringify(candidate),
          },
        );
        expect(
          createdProposal.status,
          await createdProposal.clone().text(),
        ).toBe(201);
        const id = ((await createdProposal.json()) as { data: { id: string } })
          .data.id;
        const proposalList = await request('/api/knowledge/memory/proposals', {
          headers,
        });
        expect(await proposalList.json()).toMatchObject({
          success: true,
          data: [{ id, state: 'pending' }],
        });
        const pairedHeaders = {
          Authorization: `Bearer ${paired.credential}`,
          'Content-Type': 'application/json',
        };
        const pairedRoots = await request('/api/knowledge/roots', {
          headers: pairedHeaders,
        });
        expect(
          (
            (await pairedRoots.json()) as { data: Array<{ id: string }> }
          ).data.some((entry) => entry.id === root.id),
        ).toBe(true);
        expect(
          (
            await request(`/api/knowledge/roots/${root.id}/records?type=raw`, {
              headers: pairedHeaders,
            })
          ).status,
        ).toBe(200);
        const pairedProposals = await request(
          '/api/knowledge/memory/proposals',
          {
            headers: pairedHeaders,
          },
        );
        expect(
          pairedProposals.status,
          await pairedProposals.clone().text(),
        ).toBe(200);
        expect(await pairedProposals.json()).toMatchObject({
          success: true,
          data: [{ id, state: 'pending' }],
        });
        const peer = pairOutsider(pairing, outsider);
        for (const credential of [paired.credential, peer.credential]) {
          const deniedCreate = await request('/api/knowledge/memory/root', {
            method: 'POST',
            headers: { Authorization: `Bearer ${credential}` },
          });
          expect(deniedCreate.status).toBe(403);
        }
        const peerHeaders = {
          Authorization: `Bearer ${peer.credential}`,
          'Content-Type': 'application/json',
        };
        const peerRoots = await request('/api/knowledge/roots', {
          headers: peerHeaders,
        });
        expect(
          (
            (await peerRoots.json()) as { data: Array<{ id: string }> }
          ).data.some((entry) => entry.id === root.id),
        ).toBe(false);
        expect(
          (
            await request(`/api/knowledge/roots/${root.id}/records?type=raw`, {
              headers: peerHeaders,
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await request('/api/knowledge/memory/proposals', {
              headers: peerHeaders,
            })
          ).status,
        ).not.toBe(200);
        expect((await request('/api/knowledge/memory/proposals')).status).toBe(
          401,
        );
        const rebuilt = await request('/api/knowledge/index/rebuild', {
          method: 'POST',
          headers,
          body: JSON.stringify({ rootId: root.id }),
        });
        expect(rebuilt.status, await rebuilt.clone().text()).toBe(200);
        expect(embedded.flat()).not.toContain('pending-only-memory');
        for (const auth of [headers, peerHeaders]) {
          const search = await request('/api/knowledge/index/search', {
            method: 'POST',
            headers: auth,
            body: JSON.stringify({ query: 'pending-only-memory' }),
          });
          // Knowledge search is the Station owner's: a person is told so.
          if (auth === peerHeaders && outsider === 'another person') {
            expect(search.status).toBe(403);
            expect(await search.json()).toEqual(STATION_OWNER_ONLY);
            continue;
          }
          expect(search.status).toBe(200);
          const results = (await search.json()) as {
            data: Array<{ title: string; excerpt: string }>;
          };
          expect(
            results.data.some(
              (hit) =>
                hit.title === 'Pending' ||
                hit.excerpt.includes('pending-only-memory'),
            ),
          ).toBe(false);
        }
        await featurePreviews.setEnabled('private-memory', false);
        const disabledRecord = await request(
          `/api/knowledge/roots/${root.id}/records?type=raw`,
          { headers },
        );
        expect(disabledRecord.status).toBe(404);
        expect(await disabledRecord.json()).toMatchObject({
          code: 'feature_preview_disabled',
        });
        for (const [path, body] of [
          ['/api/knowledge/index/rebuild', { rootId: root.id }],
          [
            '/api/knowledge/index/search',
            { query: 'test', rootIds: [root.id] },
          ],
        ] as const) {
          const refused = await request(path, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          });
          expect(refused.status).toBe(404);
          expect(await refused.json()).toMatchObject({
            code: 'feature_preview_disabled',
          });
        }
        const hidden = await request('/api/knowledge/roots', { headers });
        expect(
          ((await hidden.json()) as { data: Array<{ id: string }> }).data.some(
            (entry) => entry.id === root.id,
          ),
        ).toBe(false);
        expect(
          (await request('/api/knowledge/memory/proposals', { headers }))
            .status,
        ).toBe(404);
      },
    );

    test.each(OUTSIDERS)(
      'author-private roots follow the personal account and refuse an outsider (outsider: %s)',
      async (outsider) => {
        const embedded: string[][] = [];
        const { app, pairing, paired, knowledgeProvider, roomHomeDir } =
          await setupWithOtherLogin({
            knowledge: true,
            onKnowledgeEmbed: (texts) => embedded.push(texts),
          });
        expect(pairing.credentialHasOwnerStanding(paired.credential)).toBe(
          true,
        );
        const root = await knowledgeProvider!.createRoot({
          scope: { kind: 'project', projectSlug: 'private' },
          readPolicy: {
            kind: 'author-private',
            ownerId: LOCAL_OPERATOR_PRINCIPAL_ID,
          },
          adapterId: 'kit-default-store',
          storeRoot: makeTempDir('station-private-root-'),
          displayName: 'Private memory',
        });
        const id = await (await knowledgeProvider!.adapterFor(root.id)).create({
          type: 'raw',
          title: 'Private',
          body: 'Private body',
          category: 'test',
          provenance: { agent: 'fixture' },
        });
        const peer = pairOutsider(pairing, outsider);
        const rebuild = await app.request(
          '/api/knowledge/index/rebuild',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${OPERATOR_SECRET}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ rootId: root.id }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(rebuild.status).toBe(200);
        for (const [credential, allowed] of [
          [OPERATOR_SECRET, true],
          [paired.credential, true],
          [peer.credential, false],
        ] as const) {
          const headers = { Authorization: `Bearer ${credential}` };
          const list = await app.request(
            '/api/knowledge/roots',
            { headers },
            REMOTE_TAILNET_ENV,
          );
          expect(list.status).toBe(200);
          const body = (await list.json()) as { data: Array<{ id: string }> };
          expect(body.data.some((entry) => entry.id === root.id)).toBe(allowed);
          for (const path of [
            `/api/knowledge/roots/${root.id}/records?type=raw`,
            `/api/knowledge/roots/${root.id}/records/${id}`,
          ]) {
            const response = await app.request(
              path,
              { headers },
              REMOTE_TAILNET_ENV,
            );
            expect(response.status).toBe(allowed ? 200 : 403);
          }
          const search = await app.request(
            '/api/knowledge/index/search',
            {
              method: 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                query: 'Private body',
                rootIds: [root.id],
              }),
            },
            REMOTE_TAILNET_ENV,
          );
          // Knowledge search is the Station owner's: a person is told so.
          if (credential === peer.credential && outsider === 'another person') {
            expect(search.status).toBe(403);
            expect(await search.json()).toEqual(STATION_OWNER_ONLY);
            continue;
          }
          expect(search.status).toBe(200);
          const results = (await search.json()) as {
            data: Array<{ recordId: string }>;
          };
          expect(results.data.some((hit) => hit.recordId === id)).toBe(allowed);
        }
        const anonymousList = await app.request(
          '/api/knowledge/roots',
          {},
          REMOTE_TAILNET_ENV,
        );
        expect(anonymousList.status).toBe(401);
        for (const [credential, status] of [
          [OPERATOR_SECRET, 201],
          [paired.credential, 403],
          [peer.credential, 403],
        ] as const) {
          const response = await app.request(
            `/api/knowledge/roots/${root.id}/records`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${credential}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                type: 'raw',
                title: 'Write',
                body: 'Owner edit',
                category: 'test',
                provenance: { agent: 'fixture' },
              }),
            },
            REMOTE_TAILNET_ENV,
          );
          expect(response.status).toBe(status);
        }
        const whoisRoot = await knowledgeProvider!.createRoot({
          scope: { kind: 'project', projectSlug: 'private' },
          readPolicy: {
            kind: 'author-private',
            ownerId: 'human:tailscale-serve:owner@github',
          },
          adapterId: 'kit-default-store',
          storeRoot: makeTempDir('station-private-whois-'),
          displayName: 'Person private memory',
        });
        const whoisHeaders = (credential: string, login = 'owner@github') => ({
          Authorization: `Bearer ${credential}`,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
            JSON.stringify({
              provider: 'tailscale-serve',
              login,
            }),
          ).toString('base64url'),
        });
        const foreignRoot = await knowledgeProvider!.createRoot({
          scope: { kind: 'project', projectSlug: 'private' },
          projectId: '11111111-1111-4111-8111-111111111111',
          readPolicy: {
            kind: 'author-private',
            ownerId: 'human:tailscale-serve:stranger@example',
          },
          adapterId: 'kit-default-store',
          storeRoot: makeTempDir('station-private-foreign-'),
          displayName: 'Another person private memory',
        });
        await (await knowledgeProvider!.adapterFor(foreignRoot.id)).create({
          type: 'raw',
          title: 'Foreign',
          body: 'Foreign private content',
          category: 'test',
          provenance: { agent: 'fixture' },
        });
        for (const credential of [OPERATOR_SECRET, paired.credential]) {
          const response = await app.request(
            '/api/knowledge/document-imports',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${credential}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                requestId: randomUUID(),
                expectedRoot: foreignRoot,
                documents: [
                  {
                    filename: 'private.md',
                    contentBase64: Buffer.from('No import').toString('base64'),
                  },
                ],
              }),
            },
            REMOTE_TAILNET_ENV,
          );
          expect(response.status).toBe(400);
        }
        expect(
          await (
            await knowledgeProvider!.adapterFor(foreignRoot.id)
          ).listByType('raw'),
        ).toHaveLength(1);
        const beforeForeignRebuild = embedded.length;
        const foreignRebuild = await app.request(
          '/api/knowledge/index/rebuild',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${OPERATOR_SECRET}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ rootId: foreignRoot.id }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(embedded).toHaveLength(beforeForeignRebuild);
        expect(foreignRebuild.status).toBe(403);
        // Another person's phone arrives with their own login. With the
        // owner's it is refused: one request can't be two people.
        const person = outsider === 'another person';
        if (person) {
          const twoPeople = await app.request(
            '/api/knowledge/roots',
            { headers: whoisHeaders(peer.credential) },
            LOOPBACK_SERVE_PROXY_ENV,
          );
          expect(twoPeople.status).toBe(403);
          expect(await twoPeople.text()).not.toContain(whoisRoot.id);
        }
        for (const [credential, visible, login] of [
          [paired.credential, true, 'owner@github'],
          [
            peer.credential,
            false,
            person ? 'someone-else@example.test' : 'owner@github',
          ],
        ] as const) {
          const list = await app.request(
            '/api/knowledge/roots',
            { headers: whoisHeaders(credential, login) },
            LOOPBACK_SERVE_PROXY_ENV,
          );
          expect(list.status).toBe(200);
          expect(
            ((await list.json()) as { data: Array<{ id: string }> }).data.some(
              (entry) => entry.id === whoisRoot.id,
            ),
          ).toBe(visible);
        }
        const anonymous = await app.request(
          `/api/knowledge/roots/${root.id}/records/${id}`,
          {},
          REMOTE_TAILNET_ENV,
        );
        expect(anonymous.status).toBe(401);
        const pendingRecord = await app.request(
          `/api/knowledge/roots/${root.id}/records/${id}`,
          { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(pendingRecord.status).toBe(200);
        const persistence = new FileStorageAdapter(roomHomeDir);
        await persistence.saveKnowledgeStoreRoot({
          ...root,
          readPolicy: {
            kind: 'author-private',
            ownerId: `human:device:${paired.device.id}`,
          },
        });
        const stillReadable = await app.request(
          '/api/knowledge/roots',
          { headers: { Authorization: `Bearer ${OPERATOR_SECRET}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(
          (
            (await stillReadable.json()) as { data: Array<{ id: string }> }
          ).data.some((entry) => entry.id === root.id),
        ).toBe(true);
        await expect(pendingRecord.text()).rejects.toThrow(
          'authorization ended',
        );
        await persistence.saveKnowledgeStoreRoot(root);
        const pendingSearch = await app.request(
          '/api/knowledge/index/search',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${paired.credential}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ query: 'Private body', rootIds: [root.id] }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(pendingSearch.status).toBe(200);
        pairing.revokeDevice(paired.device.id, 'operator-credential');
        await expect(pendingSearch.text()).rejects.toThrow(
          'authorization ended',
        );
      },
    );

    test.each(OUTSIDERS)(
      'file-memory knowledge reads follow the personal account at the real route (outsider: %s)',
      async (outsider) => {
        const { app, pairing, paired } = await principalSetup({
          knowledge: true,
          fileMemoryKnowledge: true,
        });
        const peer = pairOutsider(pairing, outsider);
        // RD-10: a remote Station gets no conversation rules at all; a person
        // reads their own conversation records, here none of the file notes.
        const peerList = await app.request(
          '/api/knowledge/roots/root:conversations/records?type=raw',
          { headers: { Authorization: `Bearer ${peer.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        if (outsider === 'another person') {
          expect(peerList.status).toBe(200);
          expect(await peerList.text()).not.toContain('file-note');
        } else expect(peerList.status).toBe(403);
        // RD-2: a person's own device reads none of the operator's file notes.
        const person = pairPersonDevice(pairing, 'person@example.test');
        for (const [credential, allowed] of [
          [OPERATOR_SECRET, true],
          [paired.credential, true],
          [person.credential, false],
        ] as const) {
          const headers = { Authorization: `Bearer ${credential}` };
          const list = await app.request(
            '/api/knowledge/roots/root:conversations/records?type=raw',
            { headers },
            REMOTE_TAILNET_ENV,
          );
          expect(list.status).toBe(200);
          const body = (await list.json()) as { data: Array<{ id: string }> };
          expect(body.data.some((record) => record.id === 'file-note')).toBe(
            allowed,
          );
          const direct = await app.request(
            '/api/knowledge/roots/root:conversations/records/file-note',
            { headers },
            REMOTE_TAILNET_ENV,
          );
          expect(direct.status).toBe(allowed ? 200 : 404);
        }
      },
    );

    test('run inventory lists the personal account’s sessions for the operator and the paired device, never a stranger’s', async () => {
      const { app, paired } = await setupWithOtherLogin();
      const runsFor = async (credential: string) => {
        const response = await app.request(
          '/api/runs?source=orchestration',
          {
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
            },
          },
          REMOTE_TAILNET_ENV,
        );
        const body = (await response.json()) as {
          data?: Array<{ sourceId?: string }>;
        };
        expect(response.status, JSON.stringify(body)).toBe(200);
        return (body.data ?? []).map((run) => run.sourceId).sort();
      };
      // One personal account: the operator and the operator's own devices
      // read each other's sessions, including the history of a requester the
      // operator approved. An OS-alias owned row belongs to no one in it.
      const account = ['device-owned', 'operator-owned', 'whois-owned'];
      await expect(runsFor(OPERATOR_SECRET)).resolves.toEqual(account);
      await expect(runsFor(paired.credential)).resolves.toEqual(account);
    });

    /**
     * Authority model v2 (RD-7): a phone tied to another person through
     * Tailscale, with read and operate access, reads its own records outside
     * Projects and none of the operator's, with no Project and as a member
     * of one. The operator's own phone, also over Tailscale Serve, still
     * reads the operator's.
     */
    test.each(['no Project', 'a member of one Project'] as const)(
      'outside Projects another person’s phone (%s) reads its own records and none of the operator’s; the operator’s phones read theirs',
      async (standing) => {
        const login = 'someone@example.test';
        const person = `human:tailscale-serve:${login}`;
        const now = Date.now();
        const eventLogPath = makeTempDir('station-person-sweep-events-');
        const operations = new ActionOperationService(
          new FileActionOperationStore(
            makeTempDir('station-person-sweep-ops-'),
          ),
        );
        for (const [id, owner, sessionId] of [
          ['person-op', person, 'person-owned'],
          ['operator-op', LOCAL_OPERATOR_PRINCIPAL_ID, 'operator-owned'],
        ] as const)
          await operations.create(
            { accountId: owner, canReadSession: () => true },
            {
              id,
              scope: { accountId: owner, sessionId },
              title: 'Fork conversation',
              cancellation: 'unsupported',
              domain: {
                kind: 'conversation-fork',
                sourceConversationId: sessionId,
                targetConversationId: `${sessionId}-fork`,
              },
              reentry: {
                kind: 'conversation',
                agentId: 'codex',
                conversationId: `${sessionId}-fork`,
              },
            },
          );
        const usage = (threadId: string) => ({
          eventId: `${threadId}:usage`,
          threadId,
          turnId: `${threadId}:turn`,
          provider: 'claude' as const,
          method: 'token-usage.updated' as const,
          createdAt: new Date(now).toISOString(),
          promptTokens: 11,
          completionTokens: 7,
        });
        const h = await setup(
          'operator',
          true,
          undefined,
          // Both Projects exist either way; only the member is invited.
          true,
          false,
          {
            extraOwners: [
              ['operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID],
              ['person-owned', person],
            ],
            personalSharing: true,
            ownerDeviceStanding: true,
            // The real Session list (`listSessionReadModel`).
            flowReads: [],
            usageRollup: true,
            knowledge: true,
            actionOperations: operations,
            activeAgents: new Map([
              ['default', { name: 'Default', model: 'claude-3' }],
            ]),
            eventLogPath,
            diskEventLog: true,
            seed: (seedStore) => {
              for (const threadId of ['operator-owned', 'person-owned'])
                seedStore.appendEvent(usage(threadId) as never);
              // Conversation knowledge records, one per owner.
              for (const [threadId, userId] of [
                ['operator-note', LOCAL_OPERATOR_PRINCIPAL_ID],
                ['person-note', person],
              ] as const) {
                seedStore.upsertSession({
                  threadId,
                  provider: 'claude',
                  status: 'closed',
                  createdAt: '2026-09-04T00:00:00Z',
                  updatedAt: '2026-09-04T00:00:00Z',
                });
                seedStore.appendEvent({
                  eventId: `${threadId}:started`,
                  threadId,
                  sessionId: threadId,
                  provider: 'claude',
                  method: 'session.started',
                  createdAt: '2026-09-04T00:00:00Z',
                  metadata: { userId, agentSlug: 'claude' },
                } as never);
                seedStore.appendEvent({
                  eventId: `${threadId}:prompt`,
                  threadId,
                  turnId: `${threadId}:turn`,
                  provider: 'claude',
                  method: 'turn.started',
                  createdAt: '2026-09-04T00:00:01Z',
                  prompt: `knowledge note for ${threadId}`,
                } as never);
              }
            },
          },
        );
        const toolRow = (owner: string, tool: string) => ({
          timestamp: new Date(now).toISOString(),
          'timestamp.ms': now,
          'gen_ai.operation.name': 'execute_tool',
          'span.kind': 'start',
          'gen_ai.tool.name': tool,
          'station.user.id': owner,
        });
        writeFileSync(
          join(
            eventLogPath,
            `events-${new Date(now).toISOString().slice(0, 10)}.ndjson`,
          ),
          `${[
            toolRow(LOCAL_OPERATOR_PRINCIPAL_ID, 'operator-tool'),
            toolRow(person, 'person-tool'),
          ]
            .map((row) => JSON.stringify(row))
            .join('\n')}\n`,
        );
        if (standing === 'a member of one Project') {
          const membership = h.membership!.service;
          const owner = {
            current: async () => ({
              principal: humanPrincipal('fixture', 'operator', 'Operator'),
              verifiedEmails: [],
            }),
            operator: async () => {},
          };
          const admission = await membership.enable(
            h.sharedProject!.slug,
            h.sharedProject!.id,
            owner,
          );
          const offer = await membership.invite(
            admission.scope,
            {
              email: login,
              role: 'contributor',
              expiresAt: new Date(now + 3600_000).toISOString(),
            },
            owner,
          );
          await membership.accept(offer.token, {
            ...owner,
            current: async () => ({
              principal: humanPrincipal('tailscale-serve', login, login),
              verifiedEmails: [login],
            }),
          });
          expect(
            membership
              .admissionsForResolvedPrincipal(person)
              .map(({ scope }) => scope.localProjectSlug),
          ).toEqual(['example']);
        }
        const phone = pairPersonDevice(
          h.pairing,
          login,
          pairingScopePresetString('delegation'),
        );
        const callers = {
          person: {
            headers: { Authorization: `Bearer ${phone.credential}` },
            env: REMOTE_TAILNET_ENV,
          },
          'operator phone': {
            headers: { Authorization: `Bearer ${h.paired.credential}` },
            env: REMOTE_TAILNET_ENV,
          },
          // RD-2: the operator's own phone stays the operator's when it
          // arrives through Tailscale Serve with the operator's login.
          'operator phone on Tailscale': {
            headers: {
              Authorization: `Bearer ${h.paired.credential}`,
              [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                JSON.stringify({
                  provider: 'tailscale-serve',
                  login: 'owner@github',
                }),
              ).toString('base64url'),
              [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            },
            env: LOOPBACK_SERVE_PROXY_ENV,
          },
        } as const;
        type Caller = keyof typeof callers;
        const read = async (caller: Caller, path: string) => {
          const { headers, env } = callers[caller];
          const response = await h.app.request(path, { headers }, env);
          return { status: response.status, text: await response.text() };
        };
        const ids = (text: string, key: string) =>
          [...text.matchAll(new RegExp(`"${key}":"([^"]+)"`, 'g'))]
            .map((match) => match[1]!)
            .sort();
        const owners: Caller[] = [
          'operator phone',
          'operator phone on Tailscale',
        ];

        // Records in a Project: the member finds the Task shared there and
        // never the private one; with no Project the person finds neither;
        // the operator's phones find both.
        const sharedTask = await h.taskGraph!.by(TEST_AUTHOR).createTask({
          projectId: h.sharedProject!.id,
          title: 'cobalt release shared',
        });
        if (standing === 'a member of one Project')
          h.membership!.sharedTasks.share({
            scope:
              h.membership!.service.admissionsForResolvedPrincipal(person)[0]!
                .scope,
            taskId: sharedTask.id,
            taskCreatedAt: sharedTask.createdAt,
            sharedBy: 'operator',
          });
        const hiddenTask = await h.taskGraph!.by(TEST_AUTHOR).createTask({
          projectId: h.privateProject!.slug,
          title: 'cobalt release private',
        });
        const found = async (caller: Caller) => {
          const { headers, env } = callers[caller];
          const response = await h.app.request(
            '/api/search',
            {
              method: 'POST',
              body: JSON.stringify({
                version: UNIFIED_SEARCH_V1,
                query: 'cobalt release',
                filters: { kinds: ['task'] },
              }),
              headers: { 'Content-Type': 'application/json', ...headers },
            },
            env,
          );
          const text = await response.text();
          expect(response.status, `${caller}: ${text}`).toBe(200);
          return [sharedTask.id, hiddenTask.id].filter((id) =>
            text.includes(id),
          );
        };
        expect(await found('person')).toEqual(
          standing === 'a member of one Project' ? [sharedTask.id] : [],
        );
        for (const caller of owners)
          expect(await found(caller), caller).toEqual([
            sharedTask.id,
            hiddenTask.id,
          ]);
        // Conversation knowledge: the person's own record, never the
        // operator's; the operator's phones read the operator's.
        const records =
          '/api/knowledge/roots/root:conversations/records?type=raw';
        const ownRecords = await read('person', records);
        expect(ownRecords.status, ownRecords.text).toBe(200);
        expect(ids(ownRecords.text, 'id')).toEqual(['person-note']);
        for (const caller of owners)
          expect(
            ids((await read(caller, records)).text, 'id'),
            caller,
          ).toContain('operator-note');
        // Knowledge search, memory proposals and private memory are the
        // owner's: closed to the person, saying so.
        for (const [method, path] of [
          ['POST', '/api/knowledge/index/search'],
          ['GET', '/api/knowledge/memory/proposals'],
          ['POST', '/api/knowledge/memory/root'],
        ] as const satisfies ReadonlyArray<
          readonly [string, string | undefined]
        >) {
          const { headers, env } = callers.person;
          const refused = await h.app.request(
            path,
            {
              method,
              headers: { 'Content-Type': 'application/json', ...headers },
              ...(method === 'POST' ? { body: '{}' } : {}),
            },
            env,
          );
          expect(refused.status, `${method} ${path}`).toBe(403);
          expect(await refused.json(), `${method} ${path}`).toEqual(
            STATION_OWNER_ONLY,
          );
        }

        // Run inventory and the Session list (the read model: the stored
        // Sessions; `/api/orchestration/sessions` lists only live engines').
        for (const path of [
          '/api/runs?source=orchestration',
          '/api/orchestration/sessions/read-model',
        ]) {
          const key = path.startsWith('/api/runs') ? 'sourceId' : 'threadId';
          const mine = await read('person', path);
          expect(mine.status, `${path}: ${mine.text}`).toBe(200);
          expect(ids(mine.text, key), path).toContain('person-owned');
          expect(mine.text, path).not.toContain('operator-owned');
          for (const caller of owners) {
            const theirs = await read(caller, path);
            expect(theirs.status, `${caller} ${path}: ${theirs.text}`).toBe(
              200,
            );
            expect(ids(theirs.text, key), `${caller} ${path}`).toContain(
              'operator-owned',
            );
          }
        }
        // The Task board answers the person with nothing; the owner sees it.
        const board = await read('person', '/api/tasks');
        expect(board.status, board.text).toBe(200);
        expect(JSON.parse(board.text).data).toEqual([]);
        for (const caller of owners)
          expect((await read(caller, '/api/tasks')).text, caller).toContain(
            sharedTask.id,
          );
        // A Session's window.
        const window = (id: string) =>
          `/api/orchestration/sessions/${id}/event-window`;
        expect((await read('person', window('operator-owned'))).status).toBe(
          404,
        );
        expect((await read('person', window('person-owned'))).status).toBe(200);
        for (const caller of owners)
          expect(
            (await read(caller, window('operator-owned'))).status,
            caller,
          ).toBe(200);
        // Action operations.
        const ownOps = await read('person', '/api/action-operations');
        expect(ownOps.status, ownOps.text).toBe(200);
        expect(ids(ownOps.text, 'id')).toContain('person-op');
        expect(ownOps.text).not.toContain('operator-op');
        // Monitoring history and the insights rollup.
        const history = await read('person', '/monitoring/events?start=0');
        expect(history.status, history.text).toBe(200);
        expect(history.text).toContain('person-tool');
        expect(history.text).not.toContain('operator-tool');
        const insights = await read('person', '/api/insights?days=1');
        expect(insights.status, insights.text).toBe(200);
        expect(insights.text).toContain('person-tool');
        expect(insights.text).not.toContain('operator-tool');
        // A query name or header that would name another owner, or any
        // name not reviewed for these addresses, is the owner's to send.
        for (const [path, header] of [
          [
            `/monitoring/events?start=0&userId=${LOCAL_OPERATOR_PRINCIPAL_ID}`,
            undefined,
          ],
          [
            `/api/insights?days=1&userId=${LOCAL_OPERATOR_PRINCIPAL_ID}`,
            undefined,
          ],
          ['/monitoring/events?start=0', LOCAL_OPERATOR_PRINCIPAL_ID],
          ['/api/insights?days=1', LOCAL_OPERATOR_PRINCIPAL_ID],
          ['/api/orchestration/sessions?owner=everyone', undefined],
          ['/api/runs?all=1', undefined],
        ] as const) {
          const { headers, env } = callers.person;
          const refused = await h.app.request(
            path,
            {
              headers: {
                ...headers,
                ...(header ? { 'x-user-id': header } : {}),
              },
            },
            env,
          );
          const text = await refused.text();
          expect(refused.status, `${path} ${header ?? ''}: ${text}`).toBe(403);
          expect(JSON.parse(text), path).toEqual(STATION_OWNER_ONLY);
          expect(text, path).not.toContain('operator-tool');
        }
        for (const caller of owners) {
          const ownerHistory = await read(caller, '/monitoring/events?start=0');
          expect(ownerHistory.text, caller).toContain('operator-tool');
        }
        // The agent roster, its conversation counts and the process-wide
        // metrics are the operator's: the person gets the empty projection.
        const stats = await read('person', '/monitoring/stats');
        expect(stats.status, stats.text).toBe(200);
        expect(JSON.parse(stats.text).data.agents).toEqual([]);
        for (const caller of owners) {
          const ownerStats = await read(caller, '/monitoring/stats');
          expect(ownerStats.status, `${caller}: ${ownerStats.text}`).toBe(200);
          expect(
            JSON.parse(ownerStats.text).data.agents.map(
              (agent: { slug: string }) => agent.slug,
            ),
            caller,
          ).toEqual(['default']);
        }
        const metrics = await read('person', '/monitoring/metrics');
        expect(metrics.status, metrics.text).toBe(200);
        expect(JSON.parse(metrics.text).data.metrics).toEqual([]);
        // Usage: the export is the person's own receipts; the rollup names
        // paired Stations, so it needs `access:manage`, which this phone
        // does not hold.
        const day = new Date(now).toISOString().slice(0, 10);
        // The export binds the reader: through Tailscale Serve, as the phone
        // arrives, the person gets exactly their own receipts.
        const exported = await h.app.request(
          `/api/analytics/usage-export?from=${day}&to=${day}`,
          {
            headers: {
              Authorization: `Bearer ${phone.credential}`,
              [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                JSON.stringify({ provider: 'tailscale-serve', login }),
              ).toString('base64url'),
              [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            },
          },
          LOOPBACK_SERVE_PROXY_ENV,
        );
        const exportBody = (await exported.json()) as {
          data?: {
            observations: Array<{ receipts: Array<{ threadId?: string }> }>;
          };
        };
        expect(exported.status, JSON.stringify(exportBody)).toBe(200);
        expect(
          exportBody.data?.observations.flatMap((row) =>
            row.receipts.map((receipt) => receipt.threadId),
          ),
        ).toEqual(['person-owned']);
        expect(
          (
            await read(
              'person',
              '/api/analytics/usage-rollup?days=7&localOnly=1&pageSize=100',
            )
          ).status,
        ).toBe(403);
      },
    );

    /**
     * Authority model v2 (RD-7): outside Projects a person reaches only the
     * reviewed list; every other mounted address is the Station owner's.
     * A new route, or a broader rule, that opens another address fails here
     * until it is reviewed.
     */
    test('outside Projects a person reaches only the reviewed addresses; everything else is closed', async () => {
      const h = await principalSetup();
      const concrete = (path: string) =>
        path.replace(/:[^/]+/g, 'x').replace(/\*+/g, 'x');
      const reachable = [
        ...new Set(
          (
            h.app as unknown as { routes: { method: string; path: string }[] }
          ).routes
            .filter(({ method }) => method !== 'ALL')
            .map(({ method, path }) => ({ method, path: concrete(path) }))
            .filter(
              ({ path }) =>
                path !== '/api/projects' && !path.startsWith('/api/projects/'),
            )
            .filter(
              ({ method, path }) =>
                accountBoundProjectRouteMayPass(method, path) &&
                personRouteAllowed(
                  method,
                  path,
                  new Request(`https://station.example.test${path}`),
                ),
            )
            .map(({ method, path }) => `${method} ${path}`),
        ),
      ].sort();
      // Not shown to filter by person: closed until each one is.
      for (const closed of [
        'GET /integrations',
        'GET /api/skills',
        'GET /api/attention',
        'GET /api/live-activity',
        'GET /api/search',
        'POST /api/knowledge/index/search',
        'GET /api/knowledge/memory/proposals',
        'GET /scheduler/jobs',
        'GET /api/analytics/usage-rollup',
      ])
        expect(reachable, closed).not.toContain(closed);
      // Each reachable address names its reason.
      const reasonFor = (entry: string) => {
        const [method, path] = entry.split(' ') as [string, string];
        const rule = matchPairingScopeRule(method, path);
        if (rule?.exact === true && rule.accountBoundPerson === true)
          return PERSON_SCOPE_LEAF_REASONS.find(({ idPrefix }) =>
            rule.id.startsWith(idPrefix),
          )?.reason;
        return PERSON_ADDRESSES.find((address) =>
          address.matches(
            method,
            path,
            new Request(`https://station.example.test${path}`),
            false,
          ),
        )?.reason;
      };
      const table = reachable.map((entry) => `${entry}  — ${reasonFor(entry)}`);
      console.info(
        `Reachable by a person outside Projects:\n${table.join('\n')}`,
      );
      expect(reachable.filter((entry) => !reasonFor(entry))).toEqual([]);
      // Reviewed by hand against the reasons and committed; never written by
      // a run. A difference is printed above and fails here until reviewed.
      expect(reachable).toEqual(PERSON_REACHABLE_REVIEWED);
    });

    test('the person gate refuses every registered private address outside the person list and exact scope leaves', async () => {
      const { app, pairing } = await principalSetup();
      // A missing body, device scope or record must not stand in for a refusal.
      const gate = new Hono();
      installPersonGate(gate, {
        personHeldToProjects: () => true,
        identifyDevice: (credential) => pairing.identifyDevice(credential),
      });
      gate.all('*', (c) => c.body(null, 204));
      const closed = new Set<string>();
      for (const { method, path: pattern } of app.routes) {
        if (method === 'ALL') continue;
        const path = pattern.replace(/:[^/]+/g, 'x').replace(/\*+/g, 'x');
        const rule = matchPairingScopeRule(method, path);
        if (
          requiredExternalSurfaceCapability('http', method, path)
            ?.capability === 'public' ||
          (rule?.exact && rule.accountBoundPerson) ||
          PERSON_ADDRESSES.some((address) =>
            address.matches(
              method,
              path,
              new Request(`https://station.example.test${path}`, { method }),
              false,
            ),
          )
        )
          continue;
        const key = `${method} ${path}`;
        if (closed.has(key)) continue;
        closed.add(key);
        const response = await gate.request(path, { method });
        expect(response.status, key).toBe(403);
        expect(await response.json(), key).toEqual(STATION_OWNER_ONLY);
      }
      expect(closed.size).toBeGreaterThan(100);
      // PUT /api/browser/sessions/:id/viewport has no handler.
      const unmounted = await gate.request('/api/browser/sessions/x/viewport', {
        method: 'PUT',
      });
      expect(unmounted.status).toBe(403);
      expect(await unmounted.json()).toEqual(STATION_OWNER_ONLY);
    });

    test.each([
      ['PUT', '/api/browser/sessions/:browserSessionId/pane'],
      ['POST', '/api/browser/sessions/:browserSessionId/viewport'],
    ] as const)(
      '%s %s tells a signed-in person it is for the owner',
      async (method, path) => {
        const { app, pairing } = await principalSetup({
          ownerDeviceStanding: true,
        });
        expect(app.routes).toContainEqual(
          expect.objectContaining({ method, path }),
        );
        const phone = pairPersonDevice(pairing, 'someone@example.test');
        const response = await app.request(
          path.replace(':browserSessionId', 'x'),
          {
            method,
            headers: {
              Authorization: `Bearer ${phone.credential}`,
              'Content-Type': 'application/json',
            },
            body: '{}',
          },
          REMOTE_TAILNET_ENV,
        );
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual(STATION_OWNER_ONLY);
      },
    );

    test('every scope-table person leaf has its reason', () => {
      const unexplained = PAIRING_SCOPE_ROUTE_TABLE.filter(
        (rule) => rule.accountBoundPerson === true,
      )
        .filter(
          (rule) =>
            !PERSON_SCOPE_LEAF_REASONS.some(({ idPrefix }) =>
              rule.id.startsWith(idPrefix),
            ),
        )
        .map((rule) => rule.id);
      expect(unexplained).toEqual([]);
    });

    /**
     * A followed Claude Code or Codex chat of a Project's folder comes from the
     * owner's own account and computer, so it is the operator's: recorded with
     * the operator as owner (`attached-session-follow-service.ts`). Being a
     * member of the Project whose folder it is opens nothing; another Station
     * reads none of it; the operator's phone reads it.
     */
    test.each([
      'no Project',
      'a member of that Project',
      'another Station',
    ] as const)(
      'a followed chat of a Project folder is the operator’s alone (%s)',
      async (who) => {
        const login = 'someone@example.test';
        const h = await setup('operator', true, undefined, true, false, {
          personalSharing: true,
          ownerDeviceStanding: true,
          // The real Session list (`listSessionReadModel`).
          flowReads: [],
          knowledge: true,
          seed: (seedStore) => {
            seedStore.upsertSession({
              threadId: 'followed-chat',
              provider: 'claude',
              status: 'closed',
              createdAt: '2026-09-04T00:00:00Z',
              updatedAt: '2026-09-04T00:00:00Z',
            });
            seedStore.appendEvent({
              eventId: 'followed-chat:started',
              threadId: 'followed-chat',
              sessionId: 'followed-chat',
              provider: 'claude',
              method: 'session.started',
              createdAt: '2026-09-04T00:00:00Z',
              metadata: {
                controlMode: 'read-only-attached',
                attachedProvider: 'claude',
                userId: LOCAL_OPERATOR_PRINCIPAL_ID,
                projectSlug: 'example',
              },
            } as never);
            seedStore.appendEvent({
              eventId: 'followed-chat:prompt',
              threadId: 'followed-chat',
              turnId: 'followed-chat:turn',
              provider: 'claude',
              method: 'turn.started',
              createdAt: '2026-09-04T00:00:01Z',
              prompt: 'followed cobalt note',
            } as never);
          },
        });
        if (who === 'a member of that Project') {
          const membership = h.membership!.service;
          const owner = {
            current: async () => ({
              principal: humanPrincipal('fixture', 'operator', 'Operator'),
              verifiedEmails: [],
            }),
            operator: async () => {},
          };
          const admission = await membership.enable(
            h.sharedProject!.slug,
            h.sharedProject!.id,
            owner,
          );
          const offer = await membership.invite(
            admission.scope,
            {
              email: login,
              role: 'contributor',
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            },
            owner,
          );
          await membership.accept(offer.token, {
            ...owner,
            current: async () => ({
              principal: humanPrincipal('tailscale-serve', login, login),
              verifiedEmails: [login],
            }),
          });
        }
        const outsider =
          who === 'another Station'
            ? pairDelegationPeer(h.pairing)
            : pairPersonDevice(
                h.pairing,
                login,
                pairingScopePresetString('delegation'),
              );
        const read = async (
          credential: string,
          path: string,
          body?: unknown,
        ) => {
          const response = await h.app.request(
            path,
            {
              method: body === undefined ? 'GET' : 'POST',
              headers: {
                Authorization: `Bearer ${credential}`,
                ...(body === undefined
                  ? {}
                  : { 'Content-Type': 'application/json' }),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            },
            REMOTE_TAILNET_ENV,
          );
          return { status: response.status, text: await response.text() };
        };
        const search = {
          version: UNIFIED_SEARCH_V1,
          query: 'followed cobalt note',
        };
        // The stored Session list is the read model;
        // `/api/orchestration/sessions` lists only live engines'.
        const paths: Array<[string, unknown?]> = [
          ['/api/orchestration/sessions/read-model'],
          ['/api/orchestration/sessions/followed-chat/event-window'],
          ['/api/knowledge/roots/root:conversations/records?type=raw'],
          // The conversation export lives under the Agent, not the Project.
          ['/agents/claude/conversations/followed-chat/export'],
          ['/api/search', search],
        ];
        for (const [path, body] of paths) {
          const seen = await read(outsider.credential, path, body);
          expect(seen.text, `${who}: ${path}`).not.toContain('followed-chat');
          expect(seen.text, `${who}: ${path}`).not.toContain(
            'followed cobalt note',
          );
        }
        // The operator's phone reads it.
        for (const path of [
          '/api/orchestration/sessions/read-model',
          '/api/orchestration/sessions/followed-chat/event-window',
        ]) {
          const seen = await read(h.paired.credential, path);
          expect(seen.status, `owner: ${path}`).toBe(200);
          expect(seen.text, `owner: ${path}`).toContain('followed-chat');
        }
      },
    );

    /**
     * RD-10: another Station is never a person, and a person is never made a
     * Station by saying so. A call that names itself a Station counts as one
     * only on one of the owner's own devices with owner standing, tied to
     * nobody, where it can only take access away (`stationForRequest`). A
     * phone tied to a person stays that person with the header, and nothing
     * records it as a Station. (This test asserted the opposite before: the
     * header made the person's phone `station:<id>`, which the engine rule
     * lets run coding engines, and noted it as a Station for good.)
     */
    test('a call that names itself a Station is still the person on a credential tied to a person, and a device without owner standing stays itself', async () => {
      const h = await principalSetup();
      const phone = pairPersonDevice(
        h.pairing,
        'someone@example.test',
        pairingScopePresetString('delegation'),
      );
      const authority = async (credential: string, named: boolean) => {
        const response = await h.app.request(
          '/api/auth/authority',
          {
            headers: {
              Authorization: `Bearer ${credential}`,
              ...(named
                ? { [STATION_CALLER_HEADER]: STATION_CALLER_HEADER_VALUE }
                : {}),
            },
          },
          REMOTE_TAILNET_ENV,
        );
        return { status: response.status, text: await response.text() };
      };
      for (const named of [false, true]) {
        const seen = await authority(phone.credential, named);
        expect(seen.status, seen.text).toBe(200);
        expect(seen.text).toContain(
          'human:tailscale-serve:someone@example.test',
        );
        expect(seen.text).not.toContain(`station:${phone.device.id}`);
      }
      expect(h.pairing.isNamedAsStation(phone.device.id)).toBe(false);
      // Only a device with owner standing may name itself a Station (an
      // older Station connected as one of the owner's own devices; the rule's
      // own test). This Station gives no device owner standing, so the
      // owner's phone stays what it is too.
      const ownPhone = await authority(h.paired.credential, true);
      expect(ownPhone.status, ownPhone.text).toBe(200);
      expect(ownPhone.text).not.toContain(`station:${h.paired.device.id}`);
      expect(h.pairing.isNamedAsStation(h.paired.device.id)).toBe(false);
    });

    /**
     * Whatever a call carries, saying it is a Station gives it no more: a
     * person's phone and the owner's limited phone each reach, with the
     * header, nothing they are refused without it. Every mounted address.
     */
    test('a call that names itself a Station reaches nothing a person or a limited device is refused without it', async () => {
      const h = await principalSetup();
      const person = pairPersonDevice(h.pairing, 'someone@example.test');
      const offer = h.pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: 'orchestration:read orchestration:operate',
      });
      const pending = h.pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Kitchen tablet',
        requesterPosition: 'unproven',
        source: 'same-origin',
      });
      h.pairing.confirmRequest(pending.requestId, operatorApproval, undefined, {
        matchNumber: pending.matchNumber,
        mayDeny: true,
      });
      const limited = h.pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      });
      const concrete = (path: string) =>
        path.replace(/:[^/]+/g, 'x').replace(/\*+/g, 'x');
      const routes = [
        ...new Map(
          (
            h.app as unknown as { routes: { method: string; path: string }[] }
          ).routes
            .filter(({ method }) => method !== 'ALL')
            .map(({ method, path }) => {
              const route = { method, path: concrete(path) };
              return [`${route.method} ${route.path}`, route] as const;
            }),
        ).values(),
      ];
      const ask = async (
        credential: string,
        method: string,
        path: string,
        named: boolean,
      ) => {
        const response = await h.app.request(
          path,
          {
            method,
            headers: {
              Authorization: `Bearer ${credential}`,
              ...(named
                ? { [STATION_CALLER_HEADER]: STATION_CALLER_HEADER_VALUE }
                : {}),
            },
          },
          REMOTE_TAILNET_ENV,
        );
        await response.body?.cancel();
        return response.status;
      };
      const refused = (status: number) =>
        [400, 401, 403, 404, 405, 409, 422, 429].includes(status);
      const more: string[] = [];
      // Sent without a body, an address that reads one may refuse it as
      // malformed before any rule is asked: counted, so the report says how
      // much of the walk did not reach the check.
      const unreached: Record<string, number> = {};
      for (const [who, credential] of [
        ['a person', person.credential],
        ['the owner’s limited phone', limited.credential],
      ] as const)
        for (const { method, path } of routes) {
          const named = await ask(credential, method, path, true);
          if (named === 400 || named === 422)
            unreached[who] = (unreached[who] ?? 0) + 1;
          if (refused(named)) continue;
          const plain = await ask(credential, method, path, false);
          if (refused(plain))
            more.push(`${who}: ${method} ${path} ${plain} -> ${named}`);
        }
      console.info(
        `Addresses walked: ${routes.length}; refused as malformed before any rule, per caller: ${JSON.stringify(unreached)}`,
      );
      expect(routes.length).toBeGreaterThan(100);
      expect(more).toEqual([]);
      // And the reads that carry records answer the same with it.
      for (const path of [
        '/api/projects',
        '/api/agents',
        '/api/orchestration/sessions/read-model',
        '/api/orchestration/sessions/operator-owned/event-window',
      ]) {
        const read = async (named: boolean) => {
          const response = await h.app.request(
            path,
            {
              headers: {
                Authorization: `Bearer ${person.credential}`,
                ...(named
                  ? { [STATION_CALLER_HEADER]: STATION_CALLER_HEADER_VALUE }
                  : {}),
              },
            },
            REMOTE_TAILNET_ENV,
          );
          return { status: response.status, text: await response.text() };
        };
        const [plain, named] = [await read(false), await read(true)];
        if (refused(plain.status))
          expect(refused(named.status), `${path} ${named.status}`).toBe(true);
        expect(named.text, path).not.toContain('operator-owned');
      }
      expect(h.pairing.isNamedAsStation(person.device.id)).toBe(false);
      expect(h.pairing.isNamedAsStation(limited.device.id)).toBe(false);
    });

    /**
     * A Tailscale login alone, with no paired device or other credential,
     * resolves to that person but authenticates nothing: every mounted
     * address that is not public to everybody refuses it before its handler.
     */
    test('a Tailscale login with no credential reaches only the addresses public to everybody', async () => {
      const h = await principalSetup();
      const concrete = (path: string) =>
        path.replace(/:[^/]+/g, 'x').replace(/\*+/g, 'x');
      const routes = [
        ...new Map(
          (
            h.app as unknown as { routes: { method: string; path: string }[] }
          ).routes
            .filter(({ method }) => method !== 'ALL')
            .map(({ method, path }) => {
              const route = { method, path: concrete(path) };
              return [`${route.method} ${route.path}`, route] as const;
            }),
        ).values(),
      ];
      const reached: string[] = [];
      for (const { method, path } of routes) {
        if (
          requiredExternalSurfaceCapability('http', method, path)
            ?.capability === 'public'
        )
          continue;
        const response = await h.app.request(
          path,
          {
            method,
            headers: {
              [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
                JSON.stringify({
                  provider: 'tailscale-serve',
                  login: 'someone@example.test',
                }),
              ).toString('base64url'),
              [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            },
          },
          LOOPBACK_SERVE_PROXY_ENV,
        );
        if (![401, 403, 404, 405, 429].includes(response.status))
          reached.push(`${method} ${path} -> ${response.status}`);
      }
      expect(routes.length).toBeGreaterThan(100);
      expect(reached).toEqual([]);
    });

    // What changes Station's Agents, and a chat with the owner's private
    // memory, are the owner's: a person is refused at the gate, before any
    // Agent is looked up, whatever the body says.
    test('a person is refused Agent management, standing permission, Agent policy and private-memory chats at the gate; the owner is not', async () => {
      const h = await principalSetup({ ownerDeviceStanding: true });
      // With every permission these addresses ask of a device, so that it is
      // the person who is refused and not the device's scope.
      const phone = pairPersonDevice(
        h.pairing,
        'someone@example.test',
        `${pairingScopePresetString('delegation')} access:manage`,
      );
      const send = (credential: string, method: string, path: string) =>
        h.app.request(
          path,
          {
            method,
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
            },
            ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }),
          },
          REMOTE_TAILNET_ENV,
        );
      for (const [method, path] of [
        ['POST', '/agents'],
        ['POST', '/agents/materialize-engine'],
        ['PUT', '/agents/default'],
        ['DELETE', '/agents/default'],
        ['POST', '/agents/default/tools'],
        ['DELETE', '/agents/default/tools/web-search'],
        ['PUT', '/agents/default/tools/allowed'],
        ['POST', '/agents/default/workflows'],
        ['PUT', '/agents/default/workflows/review'],
        ['DELETE', '/agents/default/workflows/review'],
        ['POST', '/api/orchestration/chat/with-private-memory'],
        // Standing permission for an Agent's tools.
        ['GET', '/api/agents/unattended-grants'],
        ['POST', '/api/agents/unattended-grants'],
        ['POST', '/api/agents/unattended-grants/revoke'],
        // What an Agent may do, and discovering a source on the computer.
        ['PUT', '/api/tool-library/projects/example/policy'],
        ['POST', '/api/tool-library/projects/example/agents'],
        ['PUT', '/api/tool-library/projects/example/agents/default'],
        ['POST', '/api/tool-library/sources/local/discover'],
      ] as const) {
        const refused = await send(phone.credential, method, path);
        expect(refused.status, `${method} ${path}`).toBe(403);
        expect(await refused.json(), `${method} ${path}`).toEqual(
          STATION_OWNER_ONLY,
        );
        // The owner's own phone isn't refused either; standing permission also
        // asks `access:manage` of a device, which this phone doesn't have.
        for (const credential of path.startsWith(
          '/api/agents/unattended-grants',
        )
          ? [OPERATOR_SECRET]
          : [OPERATOR_SECRET, h.paired.credential]) {
          const owner = await send(credential, method, path);
          expect(owner.status, `owner ${method} ${path}`).not.toBe(403);
        }
      }
      // Reading the member catalogue is still the audience gate's to answer.
      expect((await send(phone.credential, 'GET', '/agents')).status).not.toBe(
        403,
      );
    });

    test('a person’s phone is told an address outside Projects is the Station owner’s; the operator’s phones are not', async () => {
      const h = await principalSetup({ ownerDeviceStanding: true });
      const phone = pairPersonDevice(
        h.pairing,
        'someone@example.test',
        pairingScopePresetString('delegation'),
      );
      for (const path of ['/api/skills', '/api/attention', '/integrations']) {
        const refused = await h.app.request(
          path,
          { headers: { Authorization: `Bearer ${phone.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(refused.status, path).toBe(403);
        expect(await refused.json(), path).toEqual(STATION_OWNER_ONLY);
        const owner = await h.app.request(
          path,
          { headers: { Authorization: `Bearer ${h.paired.credential}` } },
          REMOTE_TAILNET_ENV,
        );
        expect(owner.status, path).not.toBe(403);
      }
      // A public address answers anyone: with no credential, the person's
      // Tailscale identity alone is not held to the list.
      const publicCapabilities = await h.app.request(
        '/.well-known/station/v1',
        {
          headers: {
            [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
              JSON.stringify({
                provider: 'tailscale-serve',
                login: 'someone@example.test',
              }),
            ).toString('base64url'),
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          },
        },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      expect(await publicCapabilities.text()).not.toContain(
        STATION_OWNER_ONLY.code,
      );
    });

    // Sign-in happens as the headers arrive and the body is read after it,
    // so a credential withdrawn in between reaches the gates no longer
    // resolving. Not being able to tell who is asking refuses, never passes:
    // without that, the owner's phone, removed while its body arrived, kept
    // the standing stamped at sign-in and reached the handler as the
    // operator. A real web server, a body sent in two halves.
    test.each([
      ['nothing changes', 'owner', false],
      ['the owner’s phone is removed', 'owner', true],
      ['a person’s phone is removed', 'person', true],
    ] as const)(
      'a write whose body is still arriving when %s is decided after the body is read',
      async (_label, who, remove) => {
        const h = await setup('device', true, undefined, false, false, {
          ownerDeviceStanding: true,
        });
        const person = pairPersonDevice(h.pairing, 'someone@example.test');
        const caller = who === 'owner' ? h.paired : person;
        const prepare = vi.spyOn(AttachmentStagingService.prototype, 'prepare');
        let resolvePort!: (port: number) => void;
        const listening = new Promise<number>((resolve) => {
          resolvePort = resolve;
        });
        const server = serve(
          { fetch: h.app.fetch, hostname: '127.0.0.1', port: 0 },
          (info) => resolvePort((info as AddressInfo).port),
        );
        try {
          const port = await listening;
          const body = JSON.stringify({
            ...ATTACHMENT_DESCRIPTOR,
            clientAttachmentId: `slow-${who}-${remove}`,
          });
          const half = Math.floor(body.length / 2);
          const answer = await new Promise<{ status: number; text: string }>(
            (resolve, reject) => {
              const request = httpRequest(
                {
                  host: '127.0.0.1',
                  port,
                  method: 'POST',
                  path: '/api/orchestration/attachment-staging/prepare',
                  headers: {
                    Authorization: `Bearer ${caller.credential}`,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body),
                  },
                },
                (response) => {
                  let text = '';
                  response.setEncoding('utf8');
                  response.on('data', (chunk) => {
                    text += chunk;
                  });
                  response.on('end', () =>
                    resolve({ status: response.statusCode!, text }),
                  );
                },
              );
              // Release 13's guard may cut the connection instead of
              // answering: as good, so long as nothing was done (below).
              request.on('error', (error) =>
                remove
                  ? resolve({
                      status: 0,
                      text: `connection cut: ${error.message}`,
                    })
                  : reject(error),
              );
              request.write(body.slice(0, half));
              // Signed in on the headers; the rest of the body is still to come.
              setTimeout(() => {
                if (remove)
                  h.pairing.revokeDevice(
                    caller.device.id,
                    'operator-credential',
                  );
                request.end(body.slice(half));
              }, 250);
            },
          );
          if (!remove) {
            expect(answer.status, answer.text).toBe(200);
            expect(prepare).toHaveBeenCalledTimes(1);
          } else {
            // Refused after the body was read, or cut before it was: either
            // way nothing was done.
            if (answer.status !== 0) {
              expect(answer.status, answer.text).toBe(401);
              expect(JSON.parse(answer.text)).toEqual(
                SIGN_IN_NO_LONGER_CURRENT,
              );
            }
            expect(prepare).not.toHaveBeenCalled();
          }
        } finally {
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      },
    );

    test('every moved route family resolves the principal before its handler reads it', async () => {
      const logs: string[] = [];
      const { app } = await principalSetup({
        onLog: (entry) => logs.push(entry),
        eventLogPath: makeTempDir('station-principal-events-'),
      });
      // A route that reads the principal authority without the binding
      // middleware throws `Conversation request authority was not resolved`.
      // The handlers behind these requests run on inert stubs here, and the
      // runtime masks an unexpected throw as `internal_error`, so the check
      // reads both the response and every log line rather than each route's
      // answer.
      const requests: ReadonlyArray<readonly [string, string, unknown?]> = [
        ['GET', '/api/runs'],
        ['GET', '/api/runs/made-up-run'],
        ['GET', '/notifications'],
        ['POST', '/notifications', { title: 'Probe' }],
        ['GET', '/api/attention'],
        ['POST', '/api/attention/made-up/ack'],
        ['GET', '/api/action-operations'],
        ['GET', '/api/insights'],
        ['GET', '/monitoring/stats'],
        ['GET', '/monitoring/metrics'],
        ['GET', `/api/attachments/sha256-${'0'.repeat(64)}`],
        ['GET', '/api/board?kind=session&id=operator-owned'],
        [
          'POST',
          '/api/board/unpin',
          { reference: { kind: 'session', id: 'operator-owned' }, name: 'x' },
        ],
        ['POST', '/tool-approval/made-up', { approved: true }],
        [
          'POST',
          '/api/projects/project-1/operating-state/intent',
          { intent: { id: 'made-up', kind: 'made-up' } },
        ],
        ['GET', '/api/shares'],
      ];
      for (const [method, path, body] of requests) {
        const response = await app.request(
          path,
          {
            method,
            headers: operatorHeaders,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          REMOTE_TAILNET_ENV,
        );
        const text = await response.text();
        expect(
          `${text}\n${logs.join('\n')}`,
          `${method} ${path}`,
        ).not.toContain('Conversation request authority was not resolved');
      }
      // The live relay reads the authority inside its stream, so read its
      // first frame and hang up rather than waiting for the stream to end.
      const abort = new AbortController();
      const stream = await app.request(
        '/events',
        { headers: operatorHeaders, signal: abort.signal },
        REMOTE_TAILNET_ENV,
      );
      const reader = stream.body!.getReader();
      const first = await reader.read();
      abort.abort();
      await reader.cancel().catch(() => undefined);
      const frame = new TextDecoder().decode(first.value ?? new Uint8Array());
      expect(stream.status).toBe(200);
      expect(frame).toContain('data:');
      expect(`${frame}\n${logs.join('\n')}`).not.toContain(
        'Conversation request authority was not resolved',
      );
    });

    test('action operations list the operator’s own operations for the operator bearer', async () => {
      const operations = new ActionOperationService(
        new FileActionOperationStore(makeTempDir('station-principal-ops-')),
      );
      const create = (id: string, accountId: string, sessionId: string) =>
        operations.create(
          { accountId, canReadSession: () => true },
          {
            id,
            scope: { accountId, sessionId },
            title: 'Fork conversation',
            cancellation: 'unsupported',
            domain: {
              kind: 'conversation-fork',
              sourceConversationId: sessionId,
              targetConversationId: `${sessionId}-fork`,
            },
            reentry: {
              kind: 'conversation',
              agentId: 'codex',
              conversationId: `${sessionId}-fork`,
            },
          },
        );
      expect(
        await create(
          'operator-op',
          LOCAL_OPERATOR_PRINCIPAL_ID,
          'operator-owned',
        ),
      ).toBeDefined();
      expect(
        await create(
          'stranger-op',
          'human:tailscale-serve:stranger@example',
          'stranger-owned',
        ),
      ).toBeDefined();
      const { app } = await principalSetup({ actionOperations: operations });
      const response = await app.request(
        '/api/action-operations',
        { headers: operatorHeaders },
        REMOTE_TAILNET_ENV,
      );
      const body = (await response.json()) as {
        data?: { items?: Array<{ id: string }> };
      };
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect((body.data?.items ?? []).map((item) => item.id)).toEqual([
        'operator-op',
      ]);
    });

    test('a Tailscale Serve WhoIs caller owns and lists its own action operation (#2578)', async () => {
      const operations = new ActionOperationService(
        new FileActionOperationStore(makeTempDir('station-principal-ops-')),
      );
      const whoisHeaders = (credential: string) => ({
        // RD-2: the person's own phone behind Tailscale Serve presents its
        // credential; its bound person and the WhoIs identity agree.
        Authorization: `Bearer ${credential}`,
        [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
          JSON.stringify({
            provider: 'tailscale-serve',
            login: 'owner@github',
          }),
        ).toString('base64url'),
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      });
      // The route lists the account it derives from the caller's principal,
      // so the operation is created under exactly that id.
      const accountId = 'human:tailscale-serve:owner@github';
      for (const [id, owner] of [
        ['whois-op', accountId],
        ['operator-op', LOCAL_OPERATOR_PRINCIPAL_ID],
      ] as const)
        await operations.create(
          { accountId: owner, canReadSession: () => true },
          {
            id,
            scope: { accountId: owner, sessionId: 'whois-owned' },
            title: 'Fork conversation',
            cancellation: 'unsupported',
            domain: {
              kind: 'conversation-fork',
              sourceConversationId: 'whois-owned',
              targetConversationId: 'whois-owned-fork',
            },
            reentry: {
              kind: 'conversation',
              agentId: 'codex',
              conversationId: 'whois-owned-fork',
            },
          },
        );
      const { app, pairing } = await principalSetup({
        actionOperations: operations,
      });
      const ownerPhone = pairPersonDevice(pairing, 'owner@github');
      const response = await app.request(
        '/api/action-operations',
        { headers: whoisHeaders(ownerPhone.credential) },
        LOOPBACK_SERVE_PROXY_ENV,
      );
      const body = (await response.json()) as {
        data?: { items?: Array<{ id: string; scope: { accountId: string } }> };
      };
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(body.data?.items?.map((item) => item.id)).toEqual(['whois-op']);
      expect(body.data?.items?.[0]?.scope.accountId).toBe(accountId);
    });

    test.each(OUTSIDERS)(
      'monitoring history and the insights rollup count the whole personal account’s rows, from the operator and from a paired device, and drop a stranger’s (outsider: %s)',
      async (outsider) => {
        // Station's own writers stamp `station.user.id` with the acting
        // principal; OTLP ingest stamps the host's OS alias as the instance's
        // user. Both routes used to compare rows with that alias alone, so every
        // principal-stamped row was dropped and Profile Diagnostics read zero.
        const now = Date.now();
        const stranger = 'human:tailscale-serve:stranger@example';
        const eventLogPath = makeTempDir('station-principal-insights-');
        const { app, paired, pairing } = await setupWithOtherLogin({
          eventLogPath,
          diskEventLog: true,
        });
        const device = `human:device:${paired.device.id}`;
        const toolRow = (owner: string | undefined, tool: string) => ({
          timestamp: new Date(now).toISOString(),
          'timestamp.ms': now,
          'gen_ai.operation.name': 'execute_tool',
          'span.kind': 'start',
          'gen_ai.tool.name': tool,
          ...(owner === undefined ? {} : { 'station.user.id': owner }),
        });
        const sessionRow = (sessionId: string, owner: string) => ({
          timestamp: new Date(now).toISOString(),
          'timestamp.ms': now,
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.conversation.id': sessionId,
          'station.user.id': owner,
        });
        const rows = [
          toolRow(device, 'device-tool'),
          toolRow(LOCAL_OPERATOR_PRINCIPAL_ID, 'operator-tool'),
          toolRow(stranger, 'stranger-tool'),
          toolRow(getCachedUser().alias, 'alias-tool'),
          toolRow(undefined, 'unowned-tool'),
          sessionRow('operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID),
          // An account member's id on a stranger's session: the session
          // predicate still refuses it after the owner check admits it.
          sessionRow('stranger-owned', device),
        ];
        writeFileSync(
          join(
            eventLogPath,
            `events-${new Date(now).toISOString().slice(0, 10)}.ndjson`,
          ),
          `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
        );

        for (const [caller, headers] of [
          ['operator', operatorHeaders],
          ['paired device', { Authorization: `Bearer ${paired.credential}` }],
        ] as const) {
          const history = await app.request(
            '/monitoring/events?start=0',
            { headers },
            REMOTE_TAILNET_ENV,
          );
          const historyBody = (await history.json()) as {
            data?: Array<Record<string, unknown>>;
          };
          expect(
            history.status,
            `${caller}: ${JSON.stringify(historyBody)}`,
          ).toBe(200);
          expect(
            (historyBody.data ?? [])
              .map(
                (event) =>
                  event['gen_ai.tool.name'] ?? event['gen_ai.conversation.id'],
              )
              .sort(),
            caller,
          ).toEqual([
            'alias-tool',
            'device-tool',
            'operator-owned',
            'operator-tool',
          ]);

          const insights = await app.request(
            '/api/insights?days=1',
            { headers },
            REMOTE_TAILNET_ENV,
          );
          const insightsBody = (await insights.json()) as {
            data?: {
              totalToolCalls?: number;
              toolUsage?: Record<string, unknown>;
              hourlyActivity?: number[];
            };
          };
          expect(
            insights.status,
            `${caller}: ${JSON.stringify(insightsBody)}`,
          ).toBe(200);
          expect(insightsBody.data?.totalToolCalls, caller).toBe(3);
          expect(
            Object.keys(insightsBody.data?.toolUsage ?? {}).sort(),
            caller,
          ).toEqual(['alias-tool', 'device-tool', 'operator-tool']);
          expect(
            (insightsBody.data?.hourlyActivity ?? []).reduce(
              (a, b) => a + b,
              0,
            ),
            caller,
          ).toBe(4);
        }

        // A paired principal outside the personal account (a delegation peer)
        // reads none of the account's rows and none of the alias-stamped ones.
        const outsiderHeaders = {
          Authorization: `Bearer ${pairOutsider(pairing, outsider).credential}`,
        };
        const outsiderHistory = await app.request(
          '/monitoring/events?start=0',
          { headers: outsiderHeaders },
          REMOTE_TAILNET_ENV,
        );
        const outsiderHistoryBody = (await outsiderHistory.json()) as {
          data?: unknown[];
        };
        expect(
          outsiderHistory.status,
          JSON.stringify(outsiderHistoryBody),
        ).toBe(200);
        expect(outsiderHistoryBody.data).toEqual([]);
        const outsiderInsights = await app.request(
          '/api/insights?days=1',
          { headers: outsiderHeaders },
          REMOTE_TAILNET_ENV,
        );
        const outsiderInsightsBody = (await outsiderInsights.json()) as {
          data?: { totalToolCalls?: number };
        };
        expect(
          outsiderInsights.status,
          JSON.stringify(outsiderInsightsBody),
        ).toBe(200);
        expect(outsiderInsightsBody.data?.totalToolCalls).toBe(0);
      },
    );

    test('the live relay delivers an answer update for the account’s session and not for a stranger’s', async () => {
      const eventBus = new EventBus();
      const { app } = await setupWithOtherLogin({
        eventBus,
        eventLogPath: makeTempDir('station-principal-relay-'),
      });
      const abort = new AbortController();
      const stream = await app.request(
        '/events',
        { headers: operatorHeaders, signal: abort.signal },
        REMOTE_TAILNET_ENV,
      );
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      // The first frame is written after the relay subscribed.
      let received = decoder.decode((await reader.read()).value);
      eventBus.emit(SERVER_EVENTS.ANSWER_NARRATIVE_UPDATED, {
        sessionId: 'stranger-owned',
      });
      eventBus.emit(SERVER_EVENTS.ANSWER_NARRATIVE_UPDATED, {
        sessionId: 'operator-owned',
      });
      const deadline = Date.now() + 5_000;
      while (!received.includes('operator-owned') && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<{ value?: undefined }>((resolve) =>
            setTimeout(() => resolve({}), 250),
          ),
        ]);
        if (next.value) received += decoder.decode(next.value);
      }
      abort.abort();
      await reader.cancel().catch(() => undefined);
      expect(received).toContain('operator-owned');
      expect(received).not.toContain('stranger-owned');
    });

    test('an answer share mints, lists and opens for the operator-owned session, never for a made-up or foreign one', async () => {
      const { app } = await setupWithOtherLogin();
      const mint = await app.request(
        '/api/shares',
        {
          method: 'POST',
          headers: operatorHeaders,
          body: JSON.stringify({
            sessionId: 'operator-owned',
            turnId: 'operator-owned:turn',
          }),
        },
        REMOTE_TAILNET_ENV,
      );
      const minted = (await mint.json()) as {
        data?: { token?: string; share?: { id?: string } };
      };
      expect(mint.status, JSON.stringify(minted)).toBe(201);

      const list = await app.request(
        '/api/shares',
        { headers: operatorHeaders },
        REMOTE_TAILNET_ENV,
      );
      const listed = (await list.json()) as { data?: Array<{ id?: string }> };
      expect(list.status, JSON.stringify(listed)).toBe(200);
      expect((listed.data ?? []).map((share) => share.id)).toEqual([
        minted.data?.share?.id,
      ]);

      // The public view is anonymous: the token is the capability, and the
      // answer is read as the sharer recorded at mint.
      const view = await app.request(
        PUBLIC_ANSWER_SHARE_VIEW_PATH,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: minted.data?.token }),
        },
        REMOTE_TAILNET_ENV,
      );
      const viewed = (await view.json()) as { state?: string };
      expect(view.status, JSON.stringify(viewed)).toBe(200);
      expect(viewed.state, JSON.stringify(viewed)).toBe('ok');

      for (const sessionId of ['made-up-session', 'stranger-owned']) {
        const refused = await app.request(
          '/api/shares',
          {
            method: 'POST',
            headers: operatorHeaders,
            body: JSON.stringify({ sessionId, turnId: `${sessionId}:turn` }),
          },
          REMOTE_TAILNET_ENV,
        );
        expect(refused.status, sessionId).toBe(404);
      }
    });
  });

  // A stored attachment's bytes authorize through the thread that carried
  // them, so `/api/attachments/:ref` must narrow and authorize with the SAME
  // principal and owner policy that governs that thread. It once used the OS
  // alias (`getCachedUser().alias`) while Sessions are owned by the resolved
  // principal (`human:local:operator` here), so every stored attachment
  // answered 404 on every device; then it narrowed to the caller's own id,
  // which dropped threads the read policy admits through personal sharing.
  // The factory test
  // (`routes/orchestration/__tests__/attachments.routes.test.ts`) injects its
  // own deps and could not see either; these go through the production
  // `configureRuntimeRoutes` wiring and the real credential pipeline.
  describe('GET /api/attachments/:ref through the real wiring', () => {
    function attachmentTurn(
      store: EventStore,
      threadId: string,
      owner: string | undefined,
      bytes: Buffer,
    ) {
      const metadata = owner ? { metadata: { userId: owner } } : {};
      if (owner)
        store.appendEvent({
          eventId: `${threadId}:start`,
          threadId,
          sessionId: threadId,
          provider: 'claude',
          method: 'session.started',
          createdAt: '2026-09-24T00:00:00Z',
          ...metadata,
        });
      store.appendEvent({
        eventId: `${threadId}:turn`,
        threadId,
        turnId: `${threadId}:turn`,
        provider: 'claude',
        method: 'turn.started',
        createdAt: '2026-09-24T00:00:01Z',
        prompt: 'read this note',
        ...metadata,
        attachments: [
          {
            kind: 'file',
            name: `${threadId}.txt`,
            mimeType: 'text/plain',
            size: bytes.length,
            dataUrl: `data:text/plain;base64,${bytes.toString('base64')}`,
          },
        ],
      });
      return attachmentBlobRefFor(bytes);
    }

    async function fetchAttachment(app: Hono, ref: string, credential: string) {
      const response = await app.request(
        `/api/attachments/${ref}`,
        { headers: { Authorization: `Bearer ${credential}` } },
        REMOTE_TAILNET_ENV,
      );
      const body = Buffer.from(await response.arrayBuffer());
      return { status: response.status, body };
    }

    const operatorBytes = Buffer.from('attachment bytes owned by the operator');
    const ownerlessBytes = Buffer.from(
      'attachment bytes on an ownerless thread',
    );
    const aliasBytes = Buffer.from(
      'attachment bytes on a thread whose owner is the OS alias',
    );

    // Whoever may add a file to their own chat sees it: the route reads by
    // the chat's owner, also for a person.
    test('a person reads a file in their own chat; the operator’s stays theirs', async () => {
      const login = 'file-owner@example.test';
      let own = '';
      let operators = '';
      const personBytes = Buffer.from('a file the person attached');
      const { app, pairing } = await setup(
        'operator',
        true,
        undefined,
        false,
        false,
        {
          seed: (seedStore) => {
            own = attachmentTurn(
              seedStore,
              'person-attachment-owned',
              `human:tailscale-serve:${login}`,
              personBytes,
            );
            operators = attachmentTurn(
              seedStore,
              'operator-attachment-kept',
              LOCAL_OPERATOR_PRINCIPAL_ID,
              operatorBytes,
            );
          },
        },
      );
      const phone = pairPersonDevice(pairing, login).credential;
      const mine = await fetchAttachment(app, own, phone);
      expect(mine.status, mine.body.toString()).toBe(200);
      expect(mine.body).toEqual(personBytes);
      const theirs = await fetchAttachment(app, operators, phone);
      expect(theirs.status).toBe(404);
      expect(theirs.body.byteLength).toBe(0);
    });

    test('the chat principal that owns the thread reads its bytes; a device the policy does not admit gets 404', async () => {
      let ref = '';
      let ownerlessRef = '';
      const { app, store, paired, pairing } = await setup(
        'operator',
        true,
        undefined,
        false,
        false,
        {
          seed: (seedStore) => {
            ref = attachmentTurn(
              seedStore,
              'operator-attachment-owned',
              LOCAL_OPERATOR_PRINCIPAL_ID,
              operatorBytes,
            );
            ownerlessRef = attachmentTurn(
              seedStore,
              'ownerless-attachment',
              undefined,
              ownerlessBytes,
            );
          },
        },
      );
      // The discriminating premise: if the alias were the principal, the
      // alias-based narrowing would have found this thread too.
      expect(getCachedUser().alias).not.toBe(LOCAL_OPERATOR_PRINCIPAL_ID);
      expect(store.listAttachmentThreads(ref)).toEqual([
        'operator-attachment-owned',
      ]);
      expect(
        store.listAttachmentCandidateThreads(ref, getCachedUser().alias),
      ).toEqual([]);

      const owner = await fetchAttachment(app, ref, OPERATOR_SECRET);
      expect(owner.status, owner.body.toString()).toBe(200);
      expect(owner.body).toEqual(operatorBytes);

      // RD-2 (inverted): a phone the operator paired without naming a person
      // is the operator's, so it reads the operator's attachment. A person's
      // own device reads nothing it does not own.
      const operatorPhone = await fetchAttachment(app, ref, paired.credential);
      expect(operatorPhone.status, operatorPhone.body.toString()).toBe(200);
      const device = await fetchAttachment(
        app,
        ref,
        pairPersonDevice(pairing, 'person@example.test').credential,
      );
      expect(device.status, device.body.toString()).toBe(404);
      expect(device.body.byteLength).toBe(0);
      // Someone else's file reads exactly as one that does not exist.
      const unknown = await fetchAttachment(
        app,
        attachmentBlobRefFor(Buffer.from('bytes nobody ever stored')),
        pairPersonDevice(pairing, 'person-two@example.test').credential,
      );
      expect([unknown.status, unknown.body.byteLength]).toEqual([
        device.status,
        device.body.byteLength,
      ]);

      // The owner narrowing alone refuses the device above, so that 404
      // cannot tell whether the session-read predicate still runs. The
      // ownerless thread passes the narrowing (`owner_user_id IS NULL`) and is
      // refused ONLY by the predicate: no caller may read an ownerless
      // session.
      expect(
        store.listAttachmentCandidateThreads(
          ownerlessRef,
          `human:device:${paired.device.id}`,
        ),
      ).toEqual(['ownerless-attachment']);
      const refused = await fetchAttachment(
        app,
        ownerlessRef,
        paired.credential,
      );
      expect(refused.status, refused.body.toString()).toBe(404);
      expect(refused.body.byteLength).toBe(0);
    });

    test('a thread owned by the OS alias is readable by no caller, not even the home-possession local operator', async () => {
      let aliasRef = '';
      const { app, paired } = await setup(
        'home',
        true,
        undefined,
        false,
        false,
        {
          seed: (seedStore) => {
            aliasRef = attachmentTurn(
              seedStore,
              'alias-attachment-owned',
              getCachedUser().alias,
              aliasBytes,
            );
          },
        },
      );
      // `setup('home')` mints a home-possession device credential, which
      // resolves to the local operator WITH the home-possession fact: the
      // exact authority the removed OS-alias bridge used to admit.
      const home = await fetchAttachment(app, aliasRef, paired.credential);
      expect(home.status, home.body.toString()).toBe(404);
      expect(home.body.byteLength).toBe(0);
      const remoteOperator = await fetchAttachment(
        app,
        aliasRef,
        OPERATOR_SECRET,
      );
      expect(remoteOperator.status, remoteOperator.body.toString()).toBe(404);
    });

    test('personal conversation sharing admits a paired device to the operator’s thread, and still not to an ownerless one', async () => {
      let ref = '';
      let ownerlessRef = '';
      const { app, paired, pairing } = await setup(
        'operator',
        true,
        undefined,
        false,
        false,
        {
          personalSharing: true,
          seed: (seedStore) => {
            ref = attachmentTurn(
              seedStore,
              'operator-attachment-owned',
              LOCAL_OPERATOR_PRINCIPAL_ID,
              operatorBytes,
            );
            ownerlessRef = attachmentTurn(
              seedStore,
              'ownerless-attachment',
              undefined,
              ownerlessBytes,
            );
          },
        },
      );
      const devicePrincipal = `human:device:${paired.device.id}`;
      // The premise, from the real pairing store: this device is a member of
      // the one personal conversation account and may read the operator's
      // conversations.
      expect(
        pairing.canSharePersonalConversation(
          devicePrincipal,
          LOCAL_OPERATOR_PRINCIPAL_ID,
        ),
      ).toBe(true);

      const shared = await fetchAttachment(app, ref, paired.credential);
      expect(shared.status, shared.body.toString()).toBe(200);
      expect(shared.body).toEqual(operatorBytes);

      const refused = await fetchAttachment(
        app,
        ownerlessRef,
        paired.credential,
      );
      expect(refused.status, refused.body.toString()).toBe(404);
      expect(refused.body.byteLength).toBe(0);
    });
  });
});
