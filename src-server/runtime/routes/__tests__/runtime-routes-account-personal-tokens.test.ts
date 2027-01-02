/**
 * #3586: personal access tokens for account-tied people, through the
 * PRODUCTION composition (real `configureRuntimeRoutes`, real pairing-scope
 * enforcement, the real account-bound device gate, real Project membership
 * and real Station local accounts: sign-up, sign-in, disable and "sign out
 * everywhere" go through the same provider production loads).
 *
 * The only composition step done by hand is the one `station-runtime.ts`
 * does when local accounts load: installing their account directory on the
 * device pairing service. Account registration is admitted by a permissive
 * enrollment policy (registration is not under test); Project membership is
 * granted over the real invitation routes.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { SoftwareAuthenticator } from '../../../__test-utils__/software-authenticator.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { usageExportOwnerIds } from '../../../analytics/usage-export-reader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { installRequestAccountSignedIn } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createApplicationSessionRuntime } from '../../../services/identity/application-session-runtime.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { MEMBER_PASSKEYS_PREVIEW_ID } from '../../../services/identity/local-account-passkeys.js';
import {
  type LoadedLocalAccounts,
  loadLocalAccounts,
} from '../../../services/identity/local-account-runtime.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import * as gitExec from '../../../utils/git-exec.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
} from '../../../utils/internal-api-token.js';
import { configureRuntimeRoutes as configureRuntimeRoutesProduction } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

vi.mock('../runtime-route-support.js', () => {
  const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: runtimeSupportStub,
      notificationService: notificationServiceForFixture ?? runtimeSupportStub,
      attentionProjection: runtimeSupportStub,
      webPushService: runtimeSupportStub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupportStub,
  };
});

function deepCallable(): unknown {
  return new Proxy(() => undefined, {
    get: (_target, property) =>
      property === 'then' ? undefined : deepCallable(),
    apply: () => deepCallable(),
  });
}

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      return deepCallable();
    },
  }) as T;
}

const ORIGIN = 'https://station.example.test';
const STATION_ID = 'account-token-fixture';
const GRANT = 'orchestration:read orchestration:operate';
const operatorApproval = { kind: 'presented-credential' } as const;
let notificationServiceForFixture: NotificationService | undefined;

describe('account-tied personal access tokens over the production composition', () => {
  // Created first, so its after-hook removes the homes after the account
  // stores below have closed.
  const makeTempDir = trackTempDirs();
  const directories: string[] = [];
  const loaded: LoadedLocalAccounts[] = [];
  const ambientHome = process.env.STATION_HOME;
  const ambientRoot = process.env.STATION_ROOT;
  const ambientOrigins = process.env.ALLOWED_ORIGINS;
  beforeEach(() => {
    const owned = makeTempDir('station-account-tokens-');
    directories.push(owned);
    mkdirSync(join(owned, 'home'));
    mkdirSync(join(owned, 'root'));
    mkdirSync(join(owned, 'data'));
    process.env.STATION_HOME = join(owned, 'home');
    process.env.STATION_ROOT = join(owned, 'root');
    process.env.ALLOWED_ORIGINS = ORIGIN;
  });
  afterEach(async () => {
    await notificationServiceForFixture?.shutdown();
    notificationServiceForFixture = undefined;
    for (const accounts of loaded.splice(0)) await accounts.service.close();
    if (ambientHome === undefined) delete process.env.STATION_HOME;
    else process.env.STATION_HOME = ambientHome;
    if (ambientRoot === undefined) delete process.env.STATION_ROOT;
    else process.env.STATION_ROOT = ambientRoot;
    if (ambientOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = ambientOrigins;
    vi.restoreAllMocks();
    directories.splice(0);
  });

  async function setup(options: { realFeaturePreviews?: boolean } = {}) {
    const owned = directories[directories.length - 1];
    const homeDir = join(owned, 'data');
    mkdirSync(join(homeDir, 'security'), { mode: 0o700, recursive: true });
    const security = new EnvironmentSecurityService({ homeDir });
    const { credential: operatorCredential } = await security.initialize();
    const storage = new FileStorageAdapter(homeDir);
    const manifests = new ProjectManifestStore(homeDir, storage);
    const projectService = new ProjectService(storage, manifests);
    const membership = createProjectMembershipRuntime(
      homeDir,
      STATION_ID,
      storage,
    );
    // #4303: member passkeys are a Feature Preview; this Station opts in.
    const previews = new FeaturePreviewRegistry(homeDir, {
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as never);
    const memberPasskeys = previews.bind({
      id: MEMBER_PASSKEYS_PREVIEW_ID,
      label: 'Member passkeys',
      description: 'Member passkeys under test.',
    });
    await previews.setEnabled(MEMBER_PASSKEYS_PREVIEW_ID, true);
    const eventBus = new EventBus();
    const notifications = new NotificationService(eventBus, homeDir, 999_999, {
      projectMembership: membership.service,
    });
    notificationServiceForFixture = notifications;
    const localAccounts = await loadLocalAccounts(
      { publicOrigin: ORIGIN },
      { stationId: STATION_ID, homeDirectory: homeDir },
      { mayRegister: async () => true },
      [],
      { memberPasskeys },
    );
    loaded.push(localAccounts);
    // What station-runtime.ts does once local accounts load.
    security.devicePairing.setAccountDirectory(localAccounts.accountDirectory);
    const issuer = localAccounts.accountDirectory.issuer;
    const applicationSessions = createApplicationSessionRuntime(
      homeDir,
      STATION_ID,
      localAccounts,
      (value: string) => security.devicePairing.identifyDevice(value),
    );

    const app = new Hono();
    let appConfig: Record<string, unknown> = {};
    const context = deepStub({
      ...(options.realFeaturePreviews ? { featurePreviews: previews } : {}),
      discordGateway: {
        getGatewayStatus: () => ({
          state: 'unavailable' as const,
          reason: 'Gateway is not configured.',
        }),
      },
      projectMembership: membership.service,
      projectSharedTasks: membership.sharedTasks,
      deploymentAuthentication: localAccounts,
      localAccounts,
      applicationSessions,
      storageAdapter: storage,
      projectService,
      app,
      port: 4321,
      host: '127.0.0.1',
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: async () => ({ ...appConfig }),
        mutateAppConfig: async (
          mutate: (current: Record<string, unknown>) => Record<string, unknown>,
        ) => {
          appConfig = { ...appConfig, ...mutate({ ...appConfig }) };
          return { ...appConfig };
        },
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: { listAgents: () => [] },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      orchestrationEventStore: new Proxy(
        {
          sessionTurnBoundaryAuthority: () => ({
            reconcile: () => ({ kind: 'available', interrupted: [] }),
          }),
        },
        {
          get(target, property) {
            if (property in target) return Reflect.get(target, property);
            return deepCallable();
          },
        },
      ),
      environmentSecurityService: security,
      orchestrationService: deepStub({
        usageExportOwnerIds: (
          authority: Parameters<typeof usageExportOwnerIds>[0],
          scope: Parameters<typeof usageExportOwnerIds>[1],
        ) => usageExportOwnerIds(authority, scope, () => undefined),
      }),
      eventBus,
      taskGraphService: routeTaskGraphStub(),
    });
    const result = configureRuntimeRoutesProduction(
      context as unknown as Parameters<
        typeof configureRuntimeRoutesProduction
      >[0],
    );
    await result.kitLifecycleReady;

    const request = (path: string, init: RequestInit = {}, peer?: string) =>
      app.request(
        `${ORIGIN}${path}`,
        init,
        peer ? { incoming: { socket: { remoteAddress: peer } } } : undefined,
      );
    const accountAuth = (path: string, body: unknown) =>
      localAccounts.service.handle(
        new Request(`${ORIGIN}/api/account-auth${path}`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            // Enrollment is admitted by the permissive policy above.
            'x-station-invitation': 'fixture-enrollment',
          },
          body: JSON.stringify(body),
        }),
        path,
      );

    /** A real local account, signed in: its id and session cookie. */
    const createAccount = async (username: string) => {
      const password = `${username} password 12345`;
      const registered = await accountAuth('/sign-up/username', {
        username,
        password,
      });
      expect(registered.status, await registered.clone().text()).toBe(200);
      const login = await accountAuth('/sign-in/username', {
        username,
        password,
      });
      expect(login.status, await login.clone().text()).toBe(200);
      const cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
      const account = localAccounts.administration
        .list()
        .find((entry) => entry.username === username);
      if (!account) throw new Error(`account ${username} was not created`);
      return {
        accountId: account.accountId,
        cookie,
        principalId: deploymentAccountPrincipal(
          issuer,
          account.accountId,
          username,
        ).id,
      };
    };

    /**
     * #4303: a real account created with a passkey (no password), then
     * signed in afresh with that passkey: its id and passkey session cookie.
     */
    const createPasskeyAccount = async (username: string) => {
      const authenticator = new SoftwareAuthenticator();
      const ceremony = async (
        path: string,
        options: Record<string, unknown>,
        respond: (options: never) => unknown,
      ) => {
        const begun = await accountAuth(path, { step: 'options', ...options });
        expect(begun.status, await begun.clone().text()).toBe(200);
        const challenge = begun.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ');
        const published = (await readJson<{ data: { options: never } }>(begun))
          .data.options;
        const finished = await localAccounts.service.handle(
          new Request(`${ORIGIN}/api/account-auth${path}`, {
            method: 'POST',
            headers: {
              Origin: ORIGIN,
              'Content-Type': 'application/json',
              'x-station-invitation': 'fixture-enrollment',
              Cookie: challenge,
            },
            body: JSON.stringify({
              step: 'verify',
              response: respond(published),
            }),
          }),
          path,
        );
        expect(finished.status, await finished.clone().text()).toBe(200);
        return finished;
      };
      await ceremony('/passkey/sign-up', { username }, (options) =>
        authenticator.register(options, { origin: ORIGIN }),
      );
      const signedIn = await ceremony('/passkey/sign-in', {}, (options) =>
        authenticator.authenticate(options, { origin: ORIGIN, counter: 1 }),
      );
      const cookie = signedIn.headers
        .getSetCookie()
        .filter((value) => value.includes('session_token='))
        .map((value) => value.split(';')[0])
        .join('; ');
      expect(cookie).not.toBe('');
      const account = localAccounts.administration
        .list()
        .find((entry) => entry.username === username);
      if (!account) throw new Error(`account ${username} was not created`);
      return {
        accountId: account.accountId,
        cookie,
        principalId: deploymentAccountPrincipal(
          issuer,
          account.accountId,
          username,
        ).id,
      };
    };

    /** An account-bound device for `account`, with its own credential. */
    const pairAccountDevice = (
      account: { accountId: string; principalId: string },
      name: string,
      scope = GRANT,
    ) => {
      const pairing = security.devicePairing;
      const offer = pairing.createOffer({ endpoint: ORIGIN, scope });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
        requesterPosition: 'unproven',
        source: 'same-origin',
        accountCandidate: {
          issuer,
          subject: account.accountId,
          displayName: name,
        },
        accountCandidateSessionId: 'candidate-proof',
        requireAccountBinding: true,
      });
      pairing.confirmRequest(
        pending.requestId,
        { ...operatorApproval },
        { principalId: account.principalId, kind: 'account' },
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }).credential;
    };

    const withHeaders =
      (headers: Record<string, string>) =>
      (init: RequestInit = {}): RequestInit => ({
        ...init,
        headers: {
          ...((init.headers as Record<string, string>) ?? {}),
          ...headers,
        },
      });
    const operator = withHeaders({
      Authorization: `Bearer ${operatorCredential}`,
    });
    /** A signed-in person: their account-bound device and session. */
    const person = async (username: string) => {
      const account = await createAccount(username);
      const credential = pairAccountDevice(account, `${username}-laptop`);
      return {
        ...account,
        credential,
        device: withHeaders({
          Authorization: `Bearer ${credential}`,
          Cookie: account.cookie,
          Origin: ORIGIN,
        }),
      };
    };
    const owner = await person('owner');
    const ownerOperator = withHeaders({
      Authorization: `Bearer ${operatorCredential}`,
      Cookie: owner.cookie,
      Origin: ORIGIN,
    });
    /** The person makes a token from their own device (self-service). */
    const mintToken = async (
      device: (init?: RequestInit) => RequestInit,
      scope = 'orchestration:read',
    ) => {
      const minted = await request(
        '/api/access/tokens',
        device({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Script', scope }),
        }),
      );
      return minted;
    };
    const bearer = (secret: string) =>
      withHeaders({ Authorization: `Bearer ${secret}` });

    /** The owner shares `slug` and `member` joins as `role`. */
    const shareWith = async (
      slug: string,
      member: Awaited<ReturnType<typeof person>>,
      role: 'viewer' | 'admin',
      additionalMembers: Awaited<ReturnType<typeof person>>[] = [],
    ) => {
      const project = await projectService.createProject({ name: slug, slug });
      const enabled = await request(
        `/api/projects/${slug}/access/enable`,
        operator({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
          body: JSON.stringify({ localProjectId: project.id }),
        }),
      );
      expect(enabled.status, await enabled.clone().text()).toBe(200);
      const scope = (await readJson<{ data: { scope: unknown } }>(enabled)).data
        .scope;
      for (const invitee of [member, ...additionalMembers]) {
        const invited = await request(
          `/api/projects/${slug}/access/invitations`,
          operator({
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
            body: JSON.stringify({
              scope,
              email: null,
              role,
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
          }),
        );
        expect(invited.status, await invited.clone().text()).toBe(200);
        const token = (await readJson<{ data: { token: string } }>(invited))
          .data.token;
        const accepted = await request(
          '/api/account-auth/accept-invitation',
          invitee.device({
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
            body: JSON.stringify({ token }),
          }),
        );
        expect(accepted.status, await accepted.clone().text()).toBe(200);
      }
      return project;
    };
    const slugs = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(200);
      const body = await readJson<{ data: { slug: string }[] }>(response);
      return body.data.map((project) => project.slug).sort();
    };

    return {
      security,
      localAccounts,
      request,
      operator,
      person,
      createPasskeyAccount,
      withHeaders,
      operatorCredential,
      pairAccountDevice,
      mintToken,
      bearer,
      shareWith,
      slugs,
      projectService,
      homeDir,
      notifications,
      owner,
      ownerOperator,
      previews,
    };
  }

  test('integration status composes operator authority and the live probe', async () => {
    const exec = vi
      .spyOn(gitExec, 'execGitContextCommand')
      .mockResolvedValue({ stdout: '', stderr: '' });
    const h = await setup();
    const response = await h.request('/api/integrations/status', h.operator());
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await readJson<{
      data: { connections: Array<{ provider: string }> };
    }>(response);
    expect(
      body.data.connections.map((connection) => connection.provider),
    ).toEqual(['github', 'discord', 'slack', 'webhook', 'linear', 'jira']);
    expect(exec).toHaveBeenCalledOnce();
    expect(exec.mock.calls[0]?.[1]).toEqual([
      'auth',
      'status',
      '--hostname',
      'github.com',
      '--no-refresh',
    ]);
  });

  test('repository sign-in details reach gh only for the in-person operator with the preview on, and never refresh', async () => {
    const exec = vi.spyOn(gitExec, 'execGitContextCommand').mockResolvedValue({
      stdout: JSON.stringify({
        hosts: {
          'github.com': [
            {
              state: 'success',
              active: true,
              login: 'station-owner',
              scopes: 'repo',
              token: 'gho_private_token',
            },
          ],
        },
      }),
      stderr: '',
    });
    const h = await setup({ realFeaturePreviews: true });
    const member = await h.person('authdetailsmember');
    await h.shareWith('demo', member, 'admin');
    const path = '/api/integrations/status?include=github-authentication';
    const metadata = async () => {
      const response = await h.request(path, h.operator());
      return {
        status: response.status,
        body: await readJson<{
          code?: string;
          data?: {
            connections: Array<{
              provider: string;
              authentication?: unknown;
            }>;
          };
        }>(response),
      };
    };

    const off = await metadata();
    expect(off.status).toBe(404);
    expect(off.body.code).toBe('feature_preview_disabled');
    expect(exec).not.toHaveBeenCalled();

    await h.previews.setEnabled('repository-auth-details', true);
    const refused = await h.request(path, member.device());
    expect(refused.status, await refused.clone().text()).toBe(403);
    expect(exec).not.toHaveBeenCalled();
    const on = await metadata();
    expect(on.status).toBe(200);
    expect(
      on.body.data?.connections.find(({ provider }) => provider === 'github')
        ?.authentication,
    ).toMatchObject({
      state: 'signed-in',
      account: 'station-owner',
      scopes: ['repo'],
    });
    expect(JSON.stringify(on.body)).not.toContain('gho_private_token');
    expect(exec).toHaveBeenCalledOnce();
    expect(exec.mock.calls[0]?.[1]).toEqual([
      'auth',
      'status',
      '--hostname',
      'github.com',
      '--json',
      'hosts',
      '--no-refresh',
    ]);

    await h.previews.setEnabled('repository-auth-details', false);
    expect((await metadata()).status).toBe(404);
    expect(exec).toHaveBeenCalledOnce();
  });

  test('person notifications isolate paired accounts and persist their read and dismiss state', async () => {
    const h = await setup();
    const alice = await h.person('notificationalice');
    const bob = await h.person('notificationbob');
    const aliceProject = await h.shareWith('alice-project', alice, 'viewer', [
      h.owner,
    ]);
    const bobProject = await h.shareWith('bob-project', bob, 'viewer');
    const send = async (
      principalId: string,
      projectId: string,
      title: string,
    ) => {
      const result = await h.notifications.scheduleEnveloped(
        'review',
        { category: 'review-request', title },
        {
          v: 1,
          source: { kind: 'system', subsystem: 'review' },
          audience: { kind: 'principal', principalId, projectId },
          urgency: 'info',
          interrupt: 'default',
        },
      );
      expect(result.outcome).toBe('created');
      if (!result.notification)
        throw new Error('Expected principal notification');
      return result.notification;
    };
    const aliceNotice = await send(
      alice.principalId,
      aliceProject.id,
      'Alice only',
    );
    const bobNotice = await send(bob.principalId, bobProject.id, 'Bob only');
    const ownerNotice = await send(
      h.owner.principalId,
      aliceProject.id,
      'Owner personally',
    );
    const globalNotice = await h.notifications.schedule('fixture', {
      category: 'test',
      title: 'Owner global',
    });
    const list = async (request: RequestInit, query = '') => {
      const response = await h.request(
        `/api/me/notifications${query}`,
        request,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      return (await readJson<{ data: Array<{ id: string }> }>(response)).data;
    };
    // Naming another person is refused before anything is read; without it,
    // a person reads only their own.
    const named = await h.request(
      `/api/me/notifications?principalId=${encodeURIComponent(bob.principalId)}`,
      alice.device(),
    );
    expect(named.status, await named.clone().text()).toBe(403);
    expect(await list(alice.device())).toEqual([aliceNotice]);
    expect(await list(bob.device())).toEqual([bobNotice]);
    // At the computer the owner's credential is the owner: the
    // view shows the owner's notices, not those of a local account signed in
    // beside it. That account on its own device reads its own.
    // (This line expected the account's notice in the owner's view before.)
    expect(await list(h.ownerOperator())).not.toContainEqual(ownerNotice);
    expect(await list(h.owner.device())).toEqual([ownerNotice]);
    const minted = await h.mintToken(alice.device, GRANT);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    expect(await list(token())).toEqual([aliceNotice]);
    expect(
      (
        await h.request(
          `/api/me/notifications/${bobNotice.id}/read`,
          token({ method: 'POST' }),
        )
      ).status,
    ).toBe(404);
    const ownerFeed = await h.request('/notifications', h.ownerOperator());
    expect(ownerFeed.status, await ownerFeed.clone().text()).toBe(200);
    expect(
      (await readJson<{ data: Array<{ id: string }> }>(ownerFeed)).data,
    ).toEqual([globalNotice]);
    expect((await h.request('/notifications', alice.device())).status).toBe(
      403,
    );

    for (const [method, suffix] of [
      ['POST', '/read'],
      ['DELETE', ''],
    ] as const) {
      const forbiddenRow = await h.request(
        `/api/me/notifications/${bobNotice.id}${suffix}`,
        alice.device({ method }),
      );
      expect(forbiddenRow.status).toBe(404);
      expect(await readJson(forbiddenRow)).toEqual({
        success: false,
        error: 'Notification not found',
      });
    }
    const read = await h.request(
      `/api/me/notifications/${aliceNotice.id}/read`,
      alice.device({ method: 'POST' }),
    );
    expect(read.status, await read.clone().text()).toBe(200);
    expect(await readJson(read)).toEqual({
      success: true,
      data: { outcome: 'read' },
    });
    const readAgain = await h.request(
      `/api/me/notifications/${aliceNotice.id}/read`,
      alice.device({ method: 'POST' }),
    );
    expect(await readJson(readAgain)).toEqual({
      success: true,
      data: { outcome: 'already-read' },
    });
    const dismiss = await h.request(
      `/api/me/notifications/${aliceNotice.id}`,
      alice.device({ method: 'DELETE' }),
    );
    expect(dismiss.status, await dismiss.clone().text()).toBe(200);
    const aliceAfter = await list(alice.device());
    expect(aliceAfter[0]).toMatchObject({
      status: 'dismissed',
      metadata: {
        envelope: {
          readBy: expect.stringMatching(/^device:/),
          dismissedBy: expect.stringMatching(/^device:/),
        },
      },
    });
    expect(await list(bob.device())).toEqual([bobNotice]);
    const reopened = new NotificationService(new EventBus(), h.homeDir);
    try {
      expect(await reopened.listForPrincipal(alice.principalId)).toEqual(
        aliceAfter,
      );
      expect(await reopened.listForPrincipal(bob.principalId)).toEqual([
        bobNotice,
      ]);
    } finally {
      await reopened.shutdown();
    }
    expect((await h.request('/api/me/notifications')).status).toBe(401);
  });

  test('telemetry person leaves compose account session, Device scope, principal ownership and operator separation', async () => {
    const h = await setup();
    const alice = await h.person('analyticsalice');
    const bob = await h.person('analyticsbob');
    const base = '/api/analytics/source-enrollments';
    const operationId = '02234567-89ab-4cde-8fab-0123456789ab';
    const create = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId,
        proposedDestination: {
          stationId: 'receiver',
          origin: 'https://receiver.example.test',
        },
        scope: 'individual',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        retention: { mode: 'live-mirror' },
      }),
    };
    const created = await h.request(base, alice.device(create));
    expect(created.status, await created.clone().text()).toBe(200);
    const own = await h.request(`${base}/${operationId}`, alice.device());
    expect(own.status, await own.clone().text()).toBe(200);
    expect(await own.json()).toMatchObject({
      data: { operationId, exportAuthority: false },
    });
    expect(
      (await h.request(`${base}/${operationId}`, bob.device())).status,
    ).toBe(404);
    const noRead = h.pairAccountDevice(alice, 'no-read', 'inference:invoke');
    const deniedScope = await h.request(base, {
      headers: { Authorization: `Bearer ${noRead}`, Cookie: alice.cookie },
    });
    expect(deniedScope.status).toBe(403);
    expect(await deniedScope.json()).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    const missingSession = await h.request(base, h.bearer(alice.credential)());
    expect(missingSession.status).toBe(401);
    expect(await missingSession.json()).toMatchObject({
      error: { code: 'account_authentication_required' },
    });
    const conflict = await h.request(base, {
      headers: {
        Authorization: `Bearer ${alice.credential}`,
        Cookie: bob.cookie,
      },
    });
    expect(conflict.status).toBe(401);
    expect(await conflict.json()).toMatchObject({
      error: { code: 'account_identity_conflict' },
    });
    const minted = await h.mintToken(alice.device);
    expect(minted.status).toBe(201);
    const token = (await readJson<{ secret: string }>(minted)).secret;
    const tokenRead = await h.request(base, h.bearer(token)());
    expect(tokenRead.status).toBe(403);
    expect(await tokenRead.json()).toMatchObject({
      error: { code: 'account_bound_device_route_forbidden' },
    });
    const agent = await h.request(
      base,
      alice.device({ headers: { 'x-station-control-origin': 'agent-tool' } }),
    );
    expect(agent.status).toBe(403);
    const management = await h.request(
      `/api/operator/telemetry-companion/private-usage-preparations/${operationId}`,
      alice.device(),
    );
    expect(management.status).toBe(403);
    expect(await management.json()).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    const generic = await h.request('/api/analytics/usage', alice.device());
    expect(generic.status).toBe(403);
    expect(await generic.json()).toMatchObject({
      error: { code: 'account_bound_device_route_forbidden' },
    });
    const revoked = h.security.devicePairing.identifyDevice(alice.credential);
    expect(revoked).not.toBeNull();
    if (!revoked) throw new Error('Missing paired device');
    h.security.devicePairing.revokeDevice(revoked.id, 'operator-credential');
    expect((await h.request(base, alice.device())).status).toBe(401);
  });

  // The operator's credential is the operator whatever account is
  // signed in alongside. (This test expected the mixed request refused as an
  // identity conflict before.)
  test('sharing bootstrap succeeds as the operator, with an account signed in alongside or alone', async () => {
    const h = await setup();
    const account = await h.person('operatorfixture');
    const project = await h.projectService.createProject({
      name: 'Owner control',
      slug: 'owner-control',
    });
    const input = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: account.cookie,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ localProjectId: project.id }),
    };
    const mixed = await h.request(
      '/api/projects/owner-control/access/enable',
      h.operator(input),
    );
    expect(mixed.status, await mixed.clone().text()).toBe(200);
    const operator = await h.request(
      '/api/projects/owner-control/access/enable',
      h.operator({
        ...input,
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      }),
    );
    expect(operator.status, await operator.clone().text()).toBe(200);
  });

  test('a member token reads its Project; a non-member token gets 404 and an empty catalogue', async () => {
    const h = await setup();
    const member = await h.person('member');
    const outsider = await h.person('outsider');
    await h.shareWith('demo', member, 'viewer');
    await h.projectService.createProject({ name: 'Private', slug: 'private' });

    const memberMint = await h.mintToken(member.device);
    expect(memberMint.status, await memberMint.clone().text()).toBe(201);
    const memberToken = h.bearer(
      (await readJson<{ secret: string }>(memberMint)).secret,
    );
    const outsiderMint = await h.mintToken(outsider.device);
    expect(outsiderMint.status, await outsiderMint.clone().text()).toBe(201);
    const outsiderToken = h.bearer(
      (await readJson<{ secret: string }>(outsiderMint)).secret,
    );

    const read = await h.request('/api/projects/demo', memberToken());
    expect(read.status, await read.clone().text()).toBe(200);
    const unshared = await h.request('/api/projects/private', memberToken());
    expect(unshared.status, await unshared.clone().text()).toBe(404);
    expect(
      await h.slugs(await h.request('/api/projects', memberToken())),
    ).toEqual(['demo']);

    const refused = await h.request('/api/projects/demo', outsiderToken());
    expect(refused.status, await refused.clone().text()).toBe(404);
    expect(
      await h.slugs(await h.request('/api/projects', outsiderToken())),
    ).toEqual([]);

    // The operator still reads every Project.
    expect(
      await h.slugs(await h.request('/api/projects', h.operator())),
    ).toEqual(['demo', 'private']);
  });

  test("a member token reads its Project's shared work; a non-member token gets 404", async () => {
    const h = await setup();
    const member = await h.person('member');
    const outsider = await h.person('outsider');
    await h.shareWith('demo', member, 'viewer');
    const tokenOf = async (device: (init?: RequestInit) => RequestInit) => {
      const minted = await h.mintToken(device);
      expect(minted.status, await minted.clone().text()).toBe(201);
      return h.bearer((await readJson<{ secret: string }>(minted)).secret);
    };
    const memberRead = await h.request(
      '/api/projects/demo/shared-work',
      (await tokenOf(member.device))(),
    );
    expect(memberRead.status, await memberRead.clone().text()).toBe(200);
    expect(await memberRead.json()).toMatchObject({ success: true, data: [] });
    const outsiderRead = await h.request(
      '/api/projects/demo/shared-work',
      (await tokenOf(outsider.device))(),
    );
    expect(outsiderRead.status, await outsiderRead.clone().text()).toBe(404);
  });

  test('a token acts as its account: the observed principal is the account principal', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    const observed = await h.request('/api/auth/authority', token());
    expect(observed.status, await observed.clone().text()).toBe(200);
    const body = await readJson<{ principal: { id: string } }>(observed);
    expect(body.principal.id).toBe(member.principalId);
  });

  test('disabling the account makes its token 401', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    expect((await h.request('/api/projects', token())).status).toBe(200);
    h.localAccounts.administration.setDisabled(member.accountId, true);
    const refused = await h.request('/api/projects', token());
    expect(refused.status, await refused.clone().text()).toBe(401);
  });

  test('signing the account out everywhere after the token was made makes it 401', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    expect((await h.request('/api/projects', token())).status).toBe(200);
    // The revocation is stamped in milliseconds; make it strictly later.
    await new Promise((settle) => setTimeout(settle, 5));
    h.localAccounts.administration.revokeSessions(member.accountId);
    const refused = await h.request('/api/projects', token());
    expect(refused.status, await refused.clone().text()).toBe(401);
  });

  test('a passkey-only account signed in with its passkey: its token stops on disable and on sign-out everywhere (#4303)', async () => {
    const h = await setup();
    const account = await h.createPasskeyAccount('passkey-member');
    const credential = h.pairAccountDevice(account, 'passkey-laptop');
    const device = h.withHeaders({
      Authorization: `Bearer ${credential}`,
      Cookie: account.cookie,
      Origin: ORIGIN,
    });
    const minted = await h.mintToken(device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    const observed = await h.request('/api/auth/authority', token());
    expect(
      (await readJson<{ principal: { id: string } }>(observed)).principal.id,
    ).toBe(account.principalId);
    expect((await h.request('/api/projects', token())).status).toBe(200);
    // The revocation is stamped in milliseconds; make it strictly later.
    await new Promise((settle) => setTimeout(settle, 5));
    h.localAccounts.administration.revokeSessions(account.accountId);
    expect((await h.request('/api/projects', token())).status).toBe(401);
    expect((await h.request('/api/projects', device())).status).toBe(401);

    const second = await h.createPasskeyAccount('passkey-other');
    const secondDevice = h.pairAccountDevice(second, 'other-laptop');
    const secondMinted = await h.mintToken(
      h.withHeaders({
        Authorization: `Bearer ${secondDevice}`,
        Cookie: second.cookie,
        Origin: ORIGIN,
      }),
    );
    const secondToken = h.bearer(
      (await readJson<{ secret: string }>(secondMinted)).secret,
    );
    expect((await h.request('/api/projects', secondToken())).status).toBe(200);
    h.localAccounts.administration.setDisabled(second.accountId, true);
    expect((await h.request('/api/projects', secondToken())).status).toBe(401);
  });

  test('a member passkey session and its device never carry operator authority (#4303)', async () => {
    const h = await setup();
    const account = await h.createPasskeyAccount('passkey-guest');
    const credential = h.pairAccountDevice(account, 'guest-laptop');
    for (const init of [
      { headers: { Cookie: account.cookie, Origin: ORIGIN } },
      {
        headers: {
          Cookie: account.cookie,
          Authorization: `Bearer ${credential}`,
          Origin: ORIGIN,
        },
      },
    ]) {
      const refused = await h.request('/api/operator/accounts', init);
      expect(refused.status, await refused.clone().text()).not.toBe(200);
      expect([401, 403]).toContain(refused.status);
    }
    // Control: the same route answers the operator credential.
    const allowed = await h.request('/api/operator/accounts', h.operator());
    expect(allowed.status, await allowed.clone().text()).toBe(200);
  });

  test('re-enabling a disabled account does not revive tokens made before it was disabled', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    await new Promise((settle) => setTimeout(settle, 5));
    h.localAccounts.administration.setDisabled(member.accountId, true);
    h.localAccounts.administration.setDisabled(member.accountId, false);
    const refused = await h.request('/api/projects', token());
    expect(refused.status, await refused.clone().text()).toBe(401);
  });

  // Station has no account-deletion route; the account store's own user row
  // is what a deletion removes, so the test removes it there.
  test('a token for an account that no longer exists is 401', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    expect((await h.request('/api/projects', token())).status).toBe(200);
    const database = (
      h.localAccounts.administration as unknown as {
        database: import('node:sqlite').DatabaseSync;
      }
    ).database;
    database.exec('PRAGMA foreign_keys=OFF');
    database.prepare('DELETE FROM user WHERE id = ?').run(member.accountId);
    const refused = await h.request('/api/projects', token());
    expect(refused.status, await refused.clone().text()).toBe(401);
  });

  test('a token is refused, not served, once the account store is closed', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const { secret } = await readJson<{ secret: string }>(minted);
    expect((await h.request('/api/projects', h.bearer(secret)())).status).toBe(
      200,
    );
    // The provider's own close, which closes its account database.
    await h.localAccounts.service.close();
    loaded.splice(loaded.indexOf(h.localAccounts), 1);
    // The token stops resolving (the standing read fails closed); the
    // request itself is answered by the closed authentication service.
    expect(h.security.identifyDevice(secret)).toBeNull();
    expect(h.security.verifyCredential(secret)).toBe(false);
    const refused = await h.request('/api/projects', h.bearer(secret)());
    expect(refused.status, await refused.clone().text()).toBe(503);
  });

  test('a token presented with another account cookie is an identity conflict', async () => {
    const h = await setup();
    const member = await h.person('member');
    const other = await h.person('other');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const { secret } = await readJson<{ secret: string }>(minted);
    const conflicted = await h.request('/api/projects', {
      headers: {
        Authorization: `Bearer ${secret}`,
        Cookie: other.cookie,
        Origin: 'https://station.example.test',
      },
    });
    expect(conflicted.status, await conflicted.clone().text()).toBe(401);
    expect(await conflicted.json()).toEqual({
      error: { code: 'account_identity_conflict' },
    });
  });

  test('a token presented with its own account cookie, or behind a verified ingress identity, is an identity conflict', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const { secret } = await readJson<{ secret: string }>(minted);
    const ownCookie = await h.request('/api/projects', {
      headers: {
        Authorization: `Bearer ${secret}`,
        Cookie: member.cookie,
        Origin: ORIGIN,
      },
    });
    expect(ownCookie.status, await ownCookie.clone().text()).toBe(401);
    expect(await ownCookie.json()).toEqual({
      error: { code: 'account_identity_conflict' },
    });
    // The loopback UI proxy's attested Tailscale identity, as it forwards it.
    const ingress = await h.request(
      '/api/projects',
      {
        headers: {
          Authorization: `Bearer ${secret}`,
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
            JSON.stringify({
              provider: 'tailscale-serve',
              login: 'casey@example.test',
              displayName: 'Casey',
            }),
          ).toString('base64url'),
        },
      },
      '127.0.0.1',
    );
    expect(ingress.status, await ingress.clone().text()).toBe(401);
    expect(await ingress.json()).toEqual({
      error: { code: 'account_identity_conflict' },
    });
  });

  test('a token never takes the native Device receipt self-read shortcut', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    const receipt = await h.request(
      '/api/auth/native-device-bindings/0b9d3c3e-6a1f-4c2e-9d7a-2f1e8b6c4a10/receipt',
      token(),
    );
    expect(receipt.status, await receipt.clone().text()).toBe(403);
    expect(await receipt.json()).toEqual({
      error: { code: 'account_bound_device_route_forbidden' },
    });
  });

  test('a token is held to the narrowed account-bound allowlist', async () => {
    const h = await setup();
    const member = await h.person('member');
    await h.shareWith('demo', member, 'admin');
    const minted = await h.mintToken(
      member.device,
      'orchestration:read orchestration:operate',
    );
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    // The same person's device reads the Project's access as its admin.
    const deviceAccess = await h.request(
      '/api/projects/demo/access',
      member.device(),
    );
    expect(deviceAccess.status, await deviceAccess.clone().text()).toBe(200);

    const integrationStatus = await h.request(
      '/api/integrations/status',
      member.device(),
    );
    expect(
      integrationStatus.status,
      await integrationStatus.clone().text(),
    ).toBe(403);
    expect(await integrationStatus.json()).toEqual({
      error: { code: 'account_bound_device_route_forbidden' },
    });

    // Each refusal names the layer that made it: the pairing-scope table
    // refuses tokens on the Project access leaves (`personalTokens:
    // 'refused'`) before the account-bound gate runs; the gate refuses the
    // rest. Both layers refuse the access leaves; only the first is seen.
    for (const [path, init, code] of [
      ['/api/agents', {}, 'account_bound_device_route_forbidden'],
      ['/api/integrations/status', {}, 'account_bound_device_route_forbidden'],
      ['/api/projects/demo/access', {}, 'insufficient_scope'],
      [
        '/api/projects/demo/access/invitations',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        },
        'insufficient_scope',
      ],
      ['/api/access/tokens', {}, 'account_bound_device_route_forbidden'],
    ] as const) {
      const refused = await h.request(path, token(init as RequestInit));
      expect(refused.status, `${path}: ${await refused.clone().text()}`).toBe(
        403,
      );
      expect(await refused.json(), path).toEqual({ error: { code } });
    }
    // The account surface reads only account credentials: a token is not
    // a session there, so it cannot see or extend one.
    const session = await h.request('/api/account-auth/session', token());
    expect(session.status, await session.clone().text()).toBe(401);
    expect(await session.json()).toEqual({
      error: { code: 'authentication_required' },
    });
    const read = await h.request('/api/projects/demo', token());
    expect(read.status, await read.clone().text()).toBe(200);
  });

  test('People offers tokens for an account-tied person only while the account directory answers for them', async () => {
    const h = await setup();
    const member = await h.person('member');
    const canHold = async () => {
      const response = await h.request('/api/pairing/people', h.operator());
      expect(response.status, await response.clone().text()).toBe(200);
      const { people } = await readJson<{
        people: { principalId: string; canHoldTokens: boolean }[];
      }>(response);
      return people.find((entry) => entry.principalId === member.principalId)
        ?.canHoldTokens;
    };
    expect(await canHold()).toBe(true);
    const minted = await h.request(
      `/api/pairing/people/${encodeURIComponent(member.principalId)}/tokens`,
      h.operator({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ops', scope: 'orchestration:read' }),
      }),
    );
    expect(minted.status, await minted.clone().text()).toBe(201);
    h.security.devicePairing.setAccountDirectory(undefined);
    expect(await canHold()).toBe(false);
  });

  test('without an account directory, no token is made for an account-tied person and existing ones stop', async () => {
    const h = await setup();
    const member = await h.person('member');
    const minted = await h.mintToken(member.device);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const token = h.bearer((await readJson<{ secret: string }>(minted)).secret);
    h.security.devicePairing.setAccountDirectory(undefined);
    const refused = await h.mintToken(member.device);
    expect(refused.status, await refused.clone().text()).toBe(400);
    expect(await refused.json()).toEqual({
      error: { code: 'account_bound_person' },
    });
    const stale = await h.request('/api/projects', token());
    expect(stale.status, await stale.clone().text()).toBe(401);
  });
  describe("tokens on the owner's phone with somebody else's account signed in", () => {
    /** One of the owner's own phones: paired by the owner, tied to nobody. */
    const pairOwnerPhone = (h: Awaited<ReturnType<typeof setup>>) => {
      const pairing = h.security.devicePairing;
      const offer = pairing.createOffer({ endpoint: ORIGIN, scope: GRANT });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Owner phone',
        requesterPosition: 'unproven',
        source: 'same-origin',
      });
      pairing.confirmRequest(
        pending.requestId,
        { ...operatorApproval },
        undefined,
        {
          matchNumber: pending.matchNumber,
          mayDeny: true,
        },
      );
      const credential = pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }).credential;
      expect(pairing.identifyDevice(credential)?.principalBinding).toBe(
        undefined,
      );
      return credential;
    };
    const tokenIds = (h: Awaited<ReturnType<typeof setup>>) =>
      h.security.devicePairing.listPersonalTokens().map((token) => token.id);

    test('the phone alone makes, lists and revokes the owner’s tokens as before', async () => {
      const h = await setup();
      const phone = h.withHeaders({
        Authorization: `Bearer ${pairOwnerPhone(h)}`,
        Origin: ORIGIN,
      });
      const minted = await h.mintToken(phone);
      expect(minted.status, await minted.clone().text()).toBe(201);
      const { token } = await readJson<{ token: { id: string } }>(minted);
      const listed = await h.request('/api/access/tokens', phone());
      expect(listed.status, await listed.clone().text()).toBe(200);
      expect(
        (await readJson<{ tokens: { id: string }[] }>(listed)).tokens.map(
          (entry) => entry.id,
        ),
      ).toEqual([token.id]);
      const revoked = await h.request(
        `/api/access/tokens/${token.id}`,
        phone({ method: 'DELETE' }),
      );
      expect(revoked.status, await revoked.clone().text()).toBe(200);
    });

    test('a signed-in person neither sees, makes nor revokes the owner’s tokens', async () => {
      const h = await setup();
      const credential = pairOwnerPhone(h);
      const phone = h.withHeaders({
        Authorization: `Bearer ${credential}`,
        Origin: ORIGIN,
      });
      const ownerMinted = await h.mintToken(phone);
      expect(ownerMinted.status, await ownerMinted.clone().text()).toBe(201);
      const owners = await readJson<{ token: { id: string }; secret: string }>(
        ownerMinted,
      );
      const guest = await h.person('guest');
      const guestOnPhone = h.withHeaders({
        Authorization: `Bearer ${credential}`,
        Cookie: guest.cookie,
        Origin: ORIGIN,
      });

      const listed = await h.request('/api/access/tokens', guestOnPhone());
      expect(listed.status, await listed.clone().text()).toBe(403);
      expect(await listed.clone().text()).not.toContain(owners.token.id);

      const made = await h.mintToken(guestOnPhone);
      expect(made.status, await made.clone().text()).toBe(403);
      expect(tokenIds(h)).toEqual([owners.token.id]);

      const revoked = await h.request(
        `/api/access/tokens/${owners.token.id}`,
        guestOnPhone({ method: 'DELETE' }),
      );
      expect(revoked.status, await revoked.clone().text()).toBe(403);
      expect(tokenIds(h)).toEqual([owners.token.id]);
      const stillWorks = await h.request(
        '/api/auth/authority',
        h.bearer(owners.secret)(),
      );
      expect(stillWorks.status, await stillWorks.clone().text()).toBe(200);
    });

    test('an account that signs in while the token is being made gets none', async () => {
      const h = await setup();
      const phone = h.withHeaders({
        Authorization: `Bearer ${pairOwnerPhone(h)}`,
        Origin: ORIGIN,
      });
      let signedIn = false;
      installRequestAccountSignedIn(() => signedIn);
      const pairing = h.security.devicePairing;
      const mint = pairing.mintPersonalToken.bind(pairing);
      const spy = vi
        .spyOn(pairing, 'mintPersonalToken')
        .mockImplementation(async (...args) => {
          // The first check has answered; the account signs in before storing.
          signedIn = true;
          return mint(...args);
        });
      try {
        const made = await h.mintToken(phone);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(made.status, await made.clone().text()).not.toBe(201);
        expect(tokenIds(h)).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
