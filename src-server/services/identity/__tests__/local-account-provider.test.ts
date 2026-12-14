import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PairedDevice } from '@kontourai/station-contracts';
import {
  AGENT_AUDIENCE_VERSION,
  AGENT_SHARED_TURNS_VERSION,
  type AgentSpec,
} from '@kontourai/station-contracts/agent';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type {
  ProjectTaskRoomGrant,
  ProjectTaskRoomGrantKind,
} from '@kontourai/station-contracts/project-task-room';
import {
  type SharedResultRef,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { serializeSignedCookie } from 'better-call';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import * as models from '../../../runtime/frameworks/framework-model-factory.js';
import { createTaskMemberAdmission } from '../../../runtime/routes/task-member-admission.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createLogger } from '../../../utils/logger.js';
import { agentDefinitionFingerprint } from '../../agents/agent-definition-fingerprint.js';
import { AgentService } from '../../agents/agent-service.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { EventStore } from '../../orchestration/event-store.js';
import { ProjectTaskRoomRuntime } from '../../orchestration/project-task-room-runtime.js';
import { hasPendingProjectTaskRoomExecution } from '../../orchestration/project-task-room-source-seal.js';
import { sharedRoomAnswerIdentity } from '../../orchestration/shared-room-answer-identity.js';
import { ProjectMembershipStore } from '../../projects/project-membership-store.js';
import { ProjectSharedTaskStore } from '../../projects/project-shared-task-store.js';
import { TaskReviewModule } from '../../projects/task-review-module.js';
import { createTaskRoomContext } from '../../projects/task-room-context.js';
import {
  recoverSharedAgentApproval,
  reserveSharedTaskAgent,
  validSharedAgentBinding,
} from '../../projects/task-room-shared-admission.js';
import { createSharedTaskHost } from '../../projects/task-room-shared-host.js';
import { createSharedTaskInbox } from '../../projects/task-room-shared-inbox.js';
import { runSharedTaskInference } from '../../projects/task-room-shared-inference.js';
import { sharedPublicationReader } from '../../projects/task-room-shared-publication.js';
import { sharedTaskRequester } from '../../projects/task-room-shared-service.js';
import { TaskRoomWorkModule } from '../../projects/task-room-work-module.js';
import { DevicePairingService } from '../../ssh/device-pairing-service.js';
import { localAccountDirectory } from '../account-directory.js';
import { DeploymentAuthenticationService } from '../deployment-authentication-service.js';
import {
  createLocalAccountProvider,
  type LocalAccountEmail,
} from '../local-account-provider.js';
import {
  captureSharedTaskStanding,
  recoverSharedTaskStanding,
} from '../shared-task-standing.js';

function barrier() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { entered, enter, release, waiting };
}

const roots: string[] = [];
const services: DeploymentAuthenticationService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
  vi.useRealTimers();
});
const origin = 'https://station.example.test';
const basePath = '/api/account-auth';
const password = 'Local fixture password 12345';
async function harness(
  mode: 'email-password' | 'username-password' = 'email-password',
  existingStateDirectory?: string,
  testHooks?: {
    beforePendingSessionCreate?: (enrollmentId: string) => Promise<void>;
  },
  secret = randomBytes(32).toString('hex'),
) {
  const stateDirectory =
    existingStateDirectory ??
    (await mkdtemp(join(tmpdir(), 'station-local-account-')));
  if (!existingStateDirectory) roots.push(stateDirectory);
  const mail: LocalAccountEmail[] = [];
  const provider = await createLocalAccountProvider(
    {
      stationId: 'local-account-test',
      publicOrigin: origin,
      stateDirectory,
      basePath,
    },
    secret,
    {
      mayRegister: async ({ invitation, email }) =>
        invitation === 'valid-invitation' &&
        (mode === 'username-password' || email === 'invitee@example.test'),
      deliver: async (message) => {
        mail.push(message);
      },
    },
    mode,
    [],
    testHooks,
  );
  const service = new DeploymentAuthenticationService(provider);
  services.push(service);
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    service.handle(
      new Request(`${origin}${basePath}${path}`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      path,
    );
  return {
    service,
    provider,
    mail,
    post,
    administration: provider.administration,
    stateDirectory,
    secret,
  };
}

function usernameLoginRequest(username: string, signal?: AbortSignal): Request {
  return new Request(`${origin}${basePath}/pending-enrollment-login`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ username, password }),
    signal,
  });
}

function readAccountSession(
  stateDirectory: string,
  sessionId: string,
): { token: string; pendingEnrollmentId: string | null } | undefined {
  const database = new DatabaseSync(
    join(stateDirectory, 'local-accounts.sqlite'),
  );
  try {
    const row = database
      .prepare(
        'SELECT token, stationPendingEnrollmentId FROM session WHERE id = ?',
      )
      .get(sessionId);
    if (typeof row?.token !== 'string') return undefined;
    return {
      token: row.token,
      pendingEnrollmentId:
        typeof row.stationPendingEnrollmentId === 'string'
          ? row.stationPendingEnrollmentId
          : null,
    };
  } finally {
    database.close();
  }
}

function countPendingSessions(
  stateDirectory: string,
  enrollmentId: string,
): number {
  const database = new DatabaseSync(
    join(stateDirectory, 'local-accounts.sqlite'),
  );
  try {
    return Number(
      database
        .prepare(
          'SELECT COUNT(*) AS count FROM session WHERE stationPendingEnrollmentId = ?',
        )
        .get(enrollmentId)?.count,
    );
  } finally {
    database.close();
  }
}

async function usernameHarness(testHooks?: {
  beforePendingSessionCreate?: (enrollmentId: string) => Promise<void>;
}) {
  const fixture = await harness('username-password', undefined, testHooks);
  const registered = await fixture.post(
    '/sign-up/username',
    { username: 'markeruser', password, name: 'Marker User' },
    { 'x-station-invitation': 'valid-invitation' },
  );
  expect(registered.status, await registered.clone().text()).toBe(200);
  return fixture;
}

function localAccountCookieRequest(
  provider: Awaited<ReturnType<typeof createLocalAccountProvider>>,
  stateDirectory: string,
  sessionId: string,
  secret: string,
): Promise<Request> {
  const row = readAccountSession(stateDirectory, sessionId);
  if (!row) throw new Error('Expected a persisted local-account session.');
  return serializeSignedCookie(
    provider.sessionCookies[0]!,
    row.token,
    secret,
  ).then((serialized) => {
    const cookie = serialized.split(';', 1)[0];
    return new Request(`${origin}${basePath}/session`, {
      headers: { Cookie: cookie },
    });
  });
}

function accountRequest(response: Response): Request {
  expect(response.status).toBe(200);
  const cookies = response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
  expect(cookies).toContain('session_token=');
  return new Request(`${origin}/api/account-auth/session`, {
    headers: { Cookie: cookies },
  });
}

describe('maintained Station-local email/password provider', () => {
  test('requires invitation eligibility and a separate delivered email verification before password sign-in', async () => {
    const { service, mail, post } = await harness();
    const user = { email: 'invitee@example.test', name: 'Invitee', password };
    const denied = await post('/sign-up/email', user);
    expect(denied.status).toBe(403);
    expect(mail).toHaveLength(0);

    const registered = await post('/sign-up/email', user, {
      'x-station-invitation': 'valid-invitation',
    });
    expect(registered.status, await registered.clone().text()).toBe(200);
    expect(registered.headers.get('set-cookie') ?? '').not.toContain(
      'session_token',
    );
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({
      kind: 'verify-email',
      recipient: 'invitee@example.test',
    });
    const premature = await post('/sign-in/email', {
      email: user.email,
      password,
    });
    expect(premature.status).toBe(403);
    const verification = await service.handle(
      new Request(mail[0]!.url),
      '/verify-email',
    );
    expect(
      verification.ok || verification.status === 302,
      await verification.clone().text(),
    ).toBe(true);
    const signedIn = await post('/sign-in/email', {
      email: user.email,
      password,
    });
    expect(signedIn.status, await signedIn.clone().text()).toBe(200);
    expect(await signedIn.clone().json()).toEqual({ success: true });
    const cookies = signedIn.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ');
    expect(cookies).toContain('session_token=');
    const request = new Request(`${origin}/api/account-auth/session`, {
      headers: { Cookie: cookies },
    });
    const principal = await service.authenticate(request);
    expect(principal.kind).toBe('authenticated');
    if (principal.kind !== 'authenticated')
      throw new Error('Verified local account did not authenticate');
    expect(principal.session.contacts[0]?.value).toBe(user.email);
    expect(principal.principal.id).not.toContain(user.email);
    expect((await post('/sign-out', {}, { Cookie: cookies })).ok).toBe(true);
    expect((await service.authenticate(request)).kind).toBe('invalid');
  });

  test('never exposes the maintained library admin surface through the provider', async () => {
    const { post } = await harness();
    expect(
      (
        await post('/admin/create-user', {
          email: 'outsider@example.test',
          password,
          name: 'Outsider',
        })
      ).status,
    ).toBe(404);
  });

  test('password recovery consumes the delivered token once and revokes existing sessions', async () => {
    const { service, post, mail } = await harness();
    const login = { email: 'invitee@example.test', password };
    expect(
      (
        await post(
          '/sign-up/email',
          { ...login, name: 'Invitee' },
          { 'x-station-invitation': 'valid-invitation' },
        )
      ).ok,
    ).toBe(true);
    const verified = await service.handle(
      new Request(mail[0]!.url),
      '/verify-email',
    );
    expect(verified.status).toBe(302);
    const old = accountRequest(await post('/sign-in/email', login));
    expect((await service.authenticate(old)).kind).toBe('authenticated');
    expect(
      (await post('/request-password-reset', { email: login.email })).ok,
    ).toBe(true);
    const recovery = mail.find((message) => message.kind === 'reset-password');
    expect(recovery?.recipient).toBe(login.email);
    const token = new URLSearchParams(new URL(recovery!.url).hash.slice(1)).get(
      'token',
    );
    expect(token).toBeTruthy();
    const newPassword = 'Replacement fixture password 67890';
    expect((await post('/reset-password', { token, newPassword })).ok).toBe(
      true,
    );
    expect((await service.authenticate(old)).kind).toBe('invalid');
    expect((await post('/reset-password', { token, newPassword })).ok).toBe(
      false,
    );
    const fresh = accountRequest(
      await post('/sign-in/email', {
        email: login.email,
        password: newPassword,
      }),
    );
    expect((await service.authenticate(fresh)).kind).toBe('authenticated');
    expect((await post('/sign-in/email', login)).ok).toBe(false);
  });

  test('operator policy revokes every account session and disabling/re-enabling never revives old credentials', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, post, mail, administration } = await harness();
    const login = { email: 'invitee@example.test', password };
    expect(
      (
        await post(
          '/sign-up/email',
          { ...login, name: 'Invitee' },
          { 'x-station-invitation': 'valid-invitation' },
        )
      ).ok,
    ).toBe(true);
    const verified = await service.handle(
      new Request(mail[0]!.url),
      '/verify-email',
    );
    expect(verified.status, await verified.clone().text()).toBe(302);
    expect(verified.headers.get('location')).toBe('/');
    const first = accountRequest(await post('/sign-in/email', login));
    const second = accountRequest(await post('/sign-in/email', login));
    const initial = await service.authenticate(first);
    const other = await service.authenticate(second);
    if (initial.kind !== 'authenticated' || other.kind !== 'authenticated')
      throw new Error('Local account setup failed');
    expect(initial.principal.id).toBe(other.principal.id);
    expect(administration.list()).toEqual([
      {
        accountId: initial.session.subject,
        name: 'Invitee',
        email: login.email,
        emailVerified: true,
        disabled: false,
      },
    ]);
    administration.revokeSessions(initial.session.subject);
    expect((await service.authenticate(first)).kind).toBe('invalid');
    expect((await service.authenticate(second)).kind).toBe('invalid');
    vi.setSystemTime(Date.now() + 11_000);
    const fresh = accountRequest(await post('/sign-in/email', login));
    expect((await service.authenticate(fresh)).kind).toBe('authenticated');
    administration.setDisabled(initial.session.subject, true);
    expect((await service.authenticate(fresh)).kind).toBe('invalid');
    const disabledLogin = await post('/sign-in/email', login);
    expect(disabledLogin.ok).toBe(false);
    expect(disabledLogin.status).not.toBe(429);
    expect(administration.list()[0]?.disabled).toBe(true);
    // The maintained library allows three sign-in attempts per ten seconds.
    // A later legitimate retry must cross that window, not disable its limit.
    vi.setSystemTime(Date.now() + 11_000);
    administration.setDisabled(initial.session.subject, false);
    expect((await service.authenticate(fresh)).kind).toBe('invalid');
    expect((await service.authenticate(first)).kind).toBe('invalid');
    vi.setSystemTime(Date.now() + 1);
    const replacement = accountRequest(await post('/sign-in/email', login));
    expect((await service.authenticate(replacement)).kind).toBe(
      'authenticated',
    );
  });

  test('provider-owned pending enrollment stays outside generic session authority until promoted', async () => {
    const emailProvider = await harness();
    expect(
      emailProvider.provider.sessionReferences?.pendingEnrollment,
    ).toBeUndefined();

    const fixture = await usernameHarness();
    const pending = fixture.provider.sessionReferences?.pendingEnrollment;
    if (!pending || !fixture.provider.sessionReferences?.verify)
      throw new Error('Username provider did not expose pending enrollment.');

    const publicLogin = await fixture.post(
      '/sign-in/username',
      {
        username: 'markeruser',
        password,
        stationPendingEnrollmentId: 'attacker-body-marker',
      },
      { 'x-station-pending-enrollment-id': 'attacker-header-marker' },
    );
    expect(publicLogin.status, await publicLogin.clone().text()).toBe(200);
    const publicCookies = publicLogin.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const ordinary = await fixture.provider.authenticate(
      new Request(`${origin}${basePath}/session`, {
        headers: { Cookie: publicCookies },
      }),
    );
    expect(ordinary.kind).toBe('authenticated');
    if (ordinary.kind !== 'authenticated')
      throw new Error('Public local username login did not authenticate.');
    expect(
      readAccountSession(fixture.stateDirectory, ordinary.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBeNull();

    const enrollmentId = 'enrollment-attempt-0001';
    const created = await pending.create(
      enrollmentId,
      usernameLoginRequest('markeruser'),
    );
    expect(created.kind).toBe('pending');
    if (created.kind !== 'pending')
      throw new Error('Expected a provider-owned pending session.');
    expect(created.session).toMatchObject({ enrollmentId });
    expect(created.session).not.toHaveProperty('token');
    expect(
      readAccountSession(fixture.stateDirectory, created.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBe(enrollmentId);
    expect(
      await fixture.provider.sessionReferences.verify(
        created.session.sessionId,
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'invalid', reason: 'revoked' });
    const pendingCookieRequest = await localAccountCookieRequest(
      fixture.provider,
      fixture.stateDirectory,
      created.session.sessionId,
      fixture.secret,
    );
    expect(
      (await fixture.provider.authenticate(pendingCookieRequest)).kind,
    ).toBe('invalid');
    expect(
      await pending.verify(
        enrollmentId,
        created.session.sessionId,
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'pending', session: created.session });

    const abortedPromotion = new AbortController();
    abortedPromotion.abort(new Error('cancel before promotion commit'));
    await expect(
      pending.promote(
        enrollmentId,
        created.session.sessionId,
        abortedPromotion.signal,
      ),
    ).rejects.toThrow('Pending enrollment promotion is unavailable.');
    expect(
      readAccountSession(fixture.stateDirectory, created.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBe(enrollmentId);

    const promotionSignal = new AbortController();
    await pending.promote(
      enrollmentId,
      created.session.sessionId,
      promotionSignal.signal,
    );
    promotionSignal.abort(new Error('cancel after promotion commit'));
    expect(
      readAccountSession(fixture.stateDirectory, created.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBeNull();
    expect(
      (
        await fixture.provider.sessionReferences.verify(
          created.session.sessionId,
          new AbortController().signal,
        )
      ).kind,
    ).toBe('authenticated');
    expect(
      (await fixture.provider.authenticate(pendingCookieRequest)).kind,
    ).toBe('authenticated');
    expect(
      await pending.create(enrollmentId, usernameLoginRequest('markeruser')),
    ).toEqual({ kind: 'invalid', reason: 'conflicting-identity' });
    expect(
      await pending.verify(
        enrollmentId,
        created.session.sessionId,
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'invalid', reason: 'revoked' });
    await pending.discard(
      enrollmentId,
      created.session.sessionId,
      new AbortController().signal,
    );
    expect(
      (await fixture.provider.authenticate(pendingCookieRequest)).kind,
    ).toBe('authenticated');

    const discardedId = 'enrollment-attempt-discard';
    const discarded = await pending.create(
      discardedId,
      usernameLoginRequest('markeruser'),
    );
    expect(discarded.kind).toBe('pending');
    if (discarded.kind !== 'pending')
      throw new Error('Expected a second provider-owned pending session.');
    await expect(
      pending.discard(
        discardedId,
        'wrong-pending-session-id',
        new AbortController().signal,
      ),
    ).rejects.toThrow('Pending enrollment cleanup is unconfirmed.');
    expect(
      readAccountSession(fixture.stateDirectory, discarded.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBe(discardedId);
    await pending.discard(
      discardedId,
      discarded.session.sessionId,
      new AbortController().signal,
    );
    expect(
      readAccountSession(fixture.stateDirectory, discarded.session.sessionId),
    ).toBeUndefined();
    expect(
      await pending.create(discardedId, usernameLoginRequest('markeruser')),
    ).toEqual({ kind: 'invalid', reason: 'conflicting-identity' });

    const deleteFailureId = 'enrollment-attempt-delete-failure';
    const deleteFailure = await pending.create(
      deleteFailureId,
      usernameLoginRequest('markeruser'),
    );
    expect(deleteFailure.kind).toBe('pending');
    if (deleteFailure.kind !== 'pending')
      throw new Error('Expected a pending session for delete-failure test.');
    const triggerDb = new DatabaseSync(
      join(fixture.stateDirectory, 'local-accounts.sqlite'),
    );
    try {
      triggerDb.exec(`CREATE TRIGGER fail_pending_cleanup
        BEFORE DELETE ON session
        WHEN OLD.stationPendingEnrollmentId = '${deleteFailureId}'
        BEGIN SELECT RAISE(ABORT, 'injected pending cleanup failure'); END`);
      await expect(
        pending.discard(
          deleteFailureId,
          deleteFailure.session.sessionId,
          new AbortController().signal,
        ),
      ).rejects.toThrow('Pending enrollment cleanup is unconfirmed.');
    } finally {
      triggerDb.exec('DROP TRIGGER IF EXISTS fail_pending_cleanup');
      triggerDb.close();
    }
    expect(countPendingSessions(fixture.stateDirectory, deleteFailureId)).toBe(
      1,
    );
    await pending.discard(
      deleteFailureId,
      deleteFailure.session.sessionId,
      new AbortController().signal,
    );
    expect(countPendingSessions(fixture.stateDirectory, deleteFailureId)).toBe(
      0,
    );
  });

  test('concurrent pending logins keep their ALS identities and discard wins over an in-flight verify', async () => {
    const fixture = await usernameHarness();
    const pending = fixture.provider.sessionReferences?.pendingEnrollment;
    if (!pending)
      throw new Error('Username provider lacks pending enrollment.');
    const enrollmentA = 'enrollment-attempt-parallel-a';
    const enrollmentB = 'enrollment-attempt-parallel-b';
    const [createdA, createdB] = await Promise.all([
      pending.create(enrollmentA, usernameLoginRequest('markeruser')),
      pending.create(enrollmentB, usernameLoginRequest('markeruser')),
    ]);
    expect(createdA.kind).toBe('pending');
    expect(createdB.kind).toBe('pending');
    if (createdA.kind !== 'pending' || createdB.kind !== 'pending')
      throw new Error('Concurrent pending local logins did not complete.');
    expect(
      readAccountSession(fixture.stateDirectory, createdA.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBe(enrollmentA);
    expect(
      readAccountSession(fixture.stateDirectory, createdB.session.sessionId)
        ?.pendingEnrollmentId,
    ).toBe(enrollmentB);

    const verification = pending.verify(
      enrollmentA,
      createdA.session.sessionId,
      new AbortController().signal,
    );
    const discard = pending.discard(
      enrollmentA,
      createdA.session.sessionId,
      new AbortController().signal,
    );
    const [verified] = await Promise.all([verification, discard]);
    expect(verified.kind).toBe('invalid');
    expect(
      readAccountSession(fixture.stateDirectory, createdA.session.sessionId),
    ).toBeUndefined();
    expect(
      await pending.verify(
        enrollmentB,
        createdB.session.sessionId,
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'pending', session: createdB.session });
    const genericAuthentication = fixture.provider.authenticate(
      await localAccountCookieRequest(
        fixture.provider,
        fixture.stateDirectory,
        createdB.session.sessionId,
        fixture.secret,
      ),
    );
    const discardB = pending.discard(
      enrollmentB,
      createdB.session.sessionId,
      new AbortController().signal,
    );
    const [authentication] = await Promise.all([
      genericAuthentication,
      discardB,
    ]);
    expect(authentication.kind).toBe('invalid');
    expect(
      readAccountSession(fixture.stateDirectory, createdB.session.sessionId),
    ).toBeUndefined();
  });

  test('discard joins aborted late creates, reports timeout, and startup sweeps pending sessions', async () => {
    const abortAttempt = 'enrollment-attempt-after-abort';
    const timeoutAttempt = 'enrollment-attempt-cleanup-timeout';
    const abortBarrier = barrier();
    const timeoutBarrier = barrier();
    const barriers = new Map([
      [abortAttempt, abortBarrier],
      [timeoutAttempt, timeoutBarrier],
    ]);
    const fixture = await usernameHarness({
      beforePendingSessionCreate: async (enrollmentId) => {
        const current = barriers.get(enrollmentId);
        if (!current) return;
        current.enter();
        await current.waiting;
      },
    });
    const pending = fixture.provider.sessionReferences?.pendingEnrollment;
    if (!pending)
      throw new Error('Username provider lacks pending enrollment.');
    const controller = new AbortController();
    const creation = pending.create(
      abortAttempt,
      usernameLoginRequest('markeruser', controller.signal),
    );
    await abortBarrier.entered;
    controller.abort(new Error('caller aborted after session creation'));
    expect(await creation).toEqual({ kind: 'unavailable' });
    let discardSettled = false;
    const abortDiscard = pending
      .discard(abortAttempt, undefined, new AbortController().signal)
      .then(() => {
        discardSettled = true;
      });
    await Promise.resolve();
    expect(discardSettled).toBe(false);
    abortBarrier.release();
    await abortDiscard;
    expect(countPendingSessions(fixture.stateDirectory, abortAttempt)).toBe(0);

    const timedCreation = pending.create(
      timeoutAttempt,
      usernameLoginRequest('markeruser'),
    );
    await timeoutBarrier.entered;
    await expect(
      pending.discard(timeoutAttempt, undefined, new AbortController().signal),
    ).rejects.toThrow('Pending enrollment cleanup is unconfirmed.');
    timeoutBarrier.release();
    expect(await timedCreation).toEqual({ kind: 'unavailable' });
    expect(countPendingSessions(fixture.stateDirectory, timeoutAttempt)).toBe(
      0,
    );

    const restartId = 'enrollment-attempt-crash-reopen';
    const beforeRestart = await pending.create(
      restartId,
      usernameLoginRequest('markeruser'),
    );
    expect(beforeRestart.kind).toBe('pending');
    if (beforeRestart.kind !== 'pending')
      throw new Error('Expected a pending session before provider restart.');
    await fixture.service.close();
    const reopened = await harness('username-password', fixture.stateDirectory);
    expect(
      readAccountSession(
        reopened.stateDirectory,
        beforeRestart.session.sessionId,
      ),
    ).toBeUndefined();
    const reopenedPending =
      reopened.provider.sessionReferences?.pendingEnrollment;
    if (!reopenedPending)
      throw new Error('Reopened username provider lacks pending enrollment.');
    expect(
      await reopenedPending.verify(
        restartId,
        beforeRestart.session.sessionId,
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'invalid', reason: 'revoked' });
  }, 30_000);
});

test.each([
  'revoked',
  'disabled',
  'expired',
  'pending enrollment',
  'subject mismatch',
])(
  'synchronous local session witness refuses %s after a real provider login',
  async (change) => {
    const h = await usernameHarness();
    const authenticated = await h.service.loginVirtualSession(
      usernameLoginRequest('markeruser'),
    );
    if (authenticated.kind !== 'authenticated')
      throw new Error('Missing local session');
    const request = await localAccountCookieRequest(
      h.provider,
      h.stateDirectory,
      authenticated.session.sessionId,
      h.secret,
    );
    expect((await h.service.authenticate(request)).kind).toBe('authenticated');
    const current = h.service.captureCurrentSession(request);
    expect(current()).toBe(true);
    if (change === 'revoked')
      await h.service.revokeSessionReference(
        authenticated.session.sessionId,
        request.signal,
      );
    if (change === 'disabled')
      h.administration.setDisabled(authenticated.session.subject, true);
    if (change === 'expired' || change === 'pending enrollment') {
      const database = new DatabaseSync(
        join(h.stateDirectory, 'local-accounts.sqlite'),
      );
      try {
        if (change === 'expired')
          database
            .prepare('UPDATE session SET expiresAt = ? WHERE id = ?')
            .run(
              new Date(Date.now() - 1).toISOString(),
              authenticated.session.sessionId,
            );
        else
          database
            .prepare(
              'UPDATE session SET stationPendingEnrollmentId = ? WHERE id = ?',
            )
            .run('pending-witness-refusal', authenticated.session.sessionId);
      } finally {
        database.close();
      }
    }
    if (change === 'subject mismatch') {
      expect(
        h.provider.isVerifiedSessionCurrent!({
          ...authenticated.session,
          subject: 'another-person',
        }),
      ).toBe(false);
    } else expect(current()).toBe(false);
  },
);

test('a direct account survives provider restart but a new login by the same person cannot replace a revoked session', async () => {
  const h = await usernameHarness();
  const original = await h.service.loginVirtualSession(
    usernameLoginRequest('markeruser'),
  );
  if (original.kind !== 'authenticated')
    throw new Error('Missing original login');
  const request = await localAccountCookieRequest(
    h.provider,
    h.stateDirectory,
    original.session.sessionId,
    h.secret,
  );
  expect((await h.service.authenticate(request)).kind).toBe('authenticated');
  const captured = h.service.captureSharedTaskSession(request);
  if (!captured) throw new Error('Missing direct login reference');
  expect(captured.current()).toBe(true);
  const persisted: unknown = JSON.parse(JSON.stringify(captured.reference));
  await h.service.close();
  expect(captured.current()).toBe(false);
  const reopened = await harness('username-password', h.stateDirectory);
  const recover = () =>
    reopened.service.recoverSharedTaskSession(persisted, request.signal);
  const recovered = await recover();
  expect(recovered?.principalId).toBe(original.principal.id);
  expect(recovered?.current()).toBe(true);
  await reopened.service.revokeSessionReference(
    original.session.sessionId,
    request.signal,
  );
  expect(recovered?.current()).toBe(false);
  const successor = await reopened.service.loginVirtualSession(
    usernameLoginRequest('markeruser'),
  );
  if (successor.kind !== 'authenticated')
    throw new Error('Missing successor login');
  expect(successor.principal.id).toBe(original.principal.id);
  expect(successor.session.sessionId).not.toBe(original.session.sessionId);
  expect(await recover()).toBeUndefined();
});

const participation = ['orchestration:read', 'orchestration:operate'] as const;

function localPairing(
  h: Awaited<ReturnType<typeof harness>>,
  options: {
    localClientsOnly?: boolean;
    capScope?: (device: PairedDevice) => string;
  } = {},
) {
  const pairing = new DevicePairingService({
    homeDir: h.stateDirectory,
    environmentId: 'local-account-test',
    ...options,
  });
  pairing.setAccountDirectory(
    localAccountDirectory(h.service.describe().issuer, h.administration),
  );
  return pairing;
}

async function sharedTaskFixture() {
  const h = await usernameHarness();
  await mkdir(join(h.stateDirectory, 'security'), { mode: 0o700 });
  const pairing = localPairing(h);
  return participatingBrowser(h, pairing, 'markeruser');
}

function stampBrowser(request: Request, credential: string, deviceId: string) {
  setRuntimeAuthenticatedRequestPrincipal(request, {
    kind: 'credential',
    authority: 'device-credential',
    source: 'bearer',
    credential,
    deviceId,
    deviceKind: 'device',
  });
}

async function participatingBrowser(
  h: Awaited<ReturnType<typeof usernameHarness>>,
  pairing: DevicePairingService,
  username: string,
) {
  const login = await h.service.loginVirtualSession(
    usernameLoginRequest(username),
  );
  if (login.kind !== 'authenticated') throw new Error('Missing local sign-in');
  const { principal, session } = login;
  const request = await localAccountCookieRequest(
    h.provider,
    h.stateDirectory,
    session.sessionId,
    h.secret,
  );
  expect((await h.service.authenticate(request)).kind).toBe('authenticated');
  const clientInstanceId = randomUUID();
  const pair = () => {
    const offer = pairing.createOffer({
      endpoint: origin,
      scope: participation.join(' '),
    });
    const proof = {
      offerId: offer.offerId,
      proof: offer.challenge,
      clientInstanceId,
    };
    const pending = pairing.requestPairing({
      ...proof,
      deviceName: 'Member browser',
      requesterPosition: 'unproven',
      source: 'same-origin',
      accountCandidate: {
        issuer: h.service.describe().issuer,
        subject: session.subject,
        displayName: session.displayName,
      },
      accountCandidateSessionId: session.sessionId,
      requireAccountBinding: true,
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      { kind: 'account', principalId: principal.id },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    return pairing.exchange({ ...proof, requestId: pending.requestId });
  };
  const paired = pair();
  const stamp = (credential = paired.credential, deviceId = paired.device.id) =>
    stampBrowser(request, credential, deviceId);
  const owners = { accounts: h.service, pairing };
  const capture = () => captureSharedTaskStanding(owners, request);
  expect(capture()).toBeUndefined();
  stamp();
  const captured = capture();
  if (!captured) throw new Error('Missing approved Device and session');
  expect(captured.current()).toBe(true);
  return {
    h,
    owners,
    pairing,
    paired,
    stamp,
    pair,
    captured,
    request,
    session,
    capture,
  };
}

test('only the original direct session and approved Device survive reopening both stores', async () => {
  const { h, paired, captured, session, request } = await sharedTaskFixture();
  const serialized = JSON.stringify(captured.reference);
  expect(serialized).not.toContain(paired.credential);
  expect(serialized).not.toContain(session.subject);
  const record = JSON.parse(serialized);
  await h.service.close();
  const reopened = await harness('username-password', h.stateDirectory);
  const owners = {
    accounts: reopened.service,
    pairing: localPairing(reopened),
  };
  const recover = (value: unknown = record) =>
    recoverSharedTaskStanding(owners, value, request.signal);
  const restored = await recover();
  expect(restored?.current()).toBe(true);
  expect(restored?.principalId).toBe(captured.principalId);
  for (const change of [
    { environmentId: 'another-station' },
    { approvalId: randomUUID() },
    { grantId: randomUUID() },
    { approvedAt: record.device.approvedAt + 1 },
    { credential: paired.credential },
  ])
    expect(
      await recover({ ...record, device: { ...record.device, ...change } }),
    ).toBeUndefined();
  expect(
    await recoverSharedTaskStanding(
      {
        ...owners,
        pairing: localPairing(reopened, { localClientsOnly: true }),
      },
      record,
      request.signal,
    ),
  ).toBeUndefined();
  await reopened.service.revokeSessionReference(
    session.sessionId,
    request.signal,
  );
  expect(restored?.current()).toBe(false);
  expect(await recover()).toBeUndefined();
});

test.each(participation)(
  'narrowing to %s and restoring both scopes cannot revive old work',
  async (remaining) => {
    const { h, paired, pairing, captured, request, capture } =
      await sharedTaskFixture();
    const { id } = paired.device;
    const approval = { kind: 'presented-credential' } as const;
    expect(pairing.identifyDevice(paired.credential)).not.toHaveProperty(
      'sharedTaskGrantId',
    );
    pairing.setDeviceScope(id, participation, approval);
    expect(captured.current()).toBe(true);
    pairing.setDeviceScope(id, [remaining], approval);
    expect(captured.current()).toBe(false);
    expect(capture()).toBeUndefined();
    pairing.setDeviceScope(id, participation, approval);
    expect(captured.current()).toBe(false);
    const fresh = capture();
    if (!fresh) throw new Error('Restored grant cannot start fresh work');
    expect(fresh.reference.device.grantId).not.toBe(
      captured.reference.device.grantId,
    );
    const owners = { accounts: h.service, pairing: localPairing(h) };
    expect(
      await recoverSharedTaskStanding(
        owners,
        captured.reference,
        request.signal,
      ),
    ).toBeUndefined();
    expect(
      (
        await recoverSharedTaskStanding(owners, fresh.reference, request.signal)
      )?.current(),
    ).toBe(true);
  },
);

test('a replacement browser for the same account and client cannot adopt an earlier approval', async () => {
  const { pair, paired, pairing, captured, owners, stamp, capture, request } =
    await sharedTaskFixture();
  const replacement = pair();
  expect(replacement.replacement).toBe('superseded');
  expect(replacement.device.id).not.toBe(paired.device.id);
  expect(captured.current()).toBe(false);
  stamp(replacement.credential, replacement.device.id);
  const fresh = capture();
  expect(fresh?.current()).toBe(true);
  expect(
    await recoverSharedTaskStanding(owners, captured.reference, request.signal),
  ).toBeUndefined();
  pairing.revokeDevice(replacement.device.id, 'operator-credential');
  expect(fresh?.current()).toBe(false);
  expect(capture()).toBeUndefined();
});

test('rejects an alias, personal token, mismatched principal, group cap or missing account directory', async () => {
  const { paired, pairing, captured, stamp, capture, h, session } =
    await sharedTaskFixture();
  const { device, credential } = paired;
  const alias = pairing.issueRelayCredentialAlias(credential, device.id);
  expect(pairing.identifyDevice(alias.credential)?.id).toBe(device.id);
  stamp(alias.credential);
  expect(capture()).toBeUndefined();
  const token = await pairing.mintPersonalToken({
    name: 'Member script',
    binding: device.principalBinding!,
    ownerPrincipalId: captured.principalId,
    scope: participation.join(' '),
    expiresAt: null,
  });
  expect(pairing.identifyDevice(token.secret)?.credentialKind).toBe(
    'personal-token',
  );
  stamp(token.secret, token.token.id);
  expect(capture()).toBeUndefined();
  stamp(credential, randomUUID());
  expect(capture()).toBeUndefined();
  expect(
    pairing.captureSharedTaskDevice(credential, device.id, {
      ...captured.reference.session,
      principalId: 'another-account',
    }),
  ).toBeUndefined();
  const capped = localPairing(h, { capScope: () => 'orchestration:read' });
  expect(
    capped.captureSharedTaskDevice(
      credential,
      device.id,
      captured.reference.session,
    ),
  ).toBeUndefined();
  stamp();
  expect(capture()?.current()).toBe(true);
  pairing.setAccountDirectory(undefined);
  expect(capture()).toBeUndefined();
  pairing.setAccountDirectory(
    localAccountDirectory(h.service.describe().issuer, h.administration),
  );
  h.administration.setDisabled(session.subject, true);
  h.administration.setDisabled(session.subject, false);
  expect(
    pairing.sharedTaskDeviceCurrent(
      captured.reference.device,
      captured.reference.session,
    ),
  ).toBe(false);
});

function openMemberStores(
  h: Awaited<ReturnType<typeof harness>>,
  project: { id: string; slug: string; name: string },
) {
  const home = h.stateDirectory;
  const events = new EventStore(join(home, 'orchestration.sqlite'));
  const generations = events.sharedComputeGenerations();
  const loader = new ConfigLoader({
    projectHomeDir: home,
    sharedComputePublication: generations,
  });
  const db = new DatabaseSync(join(home, 'membership.sqlite'));
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    db.close();
    await loader.dispose();
    expect(events.close()).toEqual({ kind: 'closed' });
  };
  onTestFinished(close);
  const providers = new FileStorageAdapter(home, undefined, generations);
  const agents = new AgentService(
    loader,
    providers,
    new Map(),
    new Map(),
    new Map(),
    {},
  );
  const scope = {
    stationId: 'local-account-test',
    localProjectId: project.id,
    localProjectSlug: project.slug,
    portableProjectId: 'prj_support',
  };
  const members = new ProjectMembershipStore(db, scope.stationId);
  const shares = new ProjectSharedTaskStore(db);
  const task = {
    projectId: project.id,
    taskId: 'checklist',
    taskCreatedAt: '2026-12-12T15:30:00.000Z',
  };
  const access = createTaskMemberAdmission({
    task: (id) =>
      id === task.taskId
        ? { projectId: project.id, createdAt: task.taskCreatedAt }
        : null,
    share: (id) => shares.admission(id),
    projects: () => [project],
    portableId: (slug) =>
      slug === project.slug ? scope.portableProjectId : undefined,
    admissions: (id) => members.readableProjectAdmissionsForPrincipalId(id),
    principalId: (raw) => h.service.resolvePrincipal(raw)?.id,
  });
  return {
    events,
    generations,
    loader,
    providers,
    agents,
    scope,
    members,
    shares,
    task,
    access,
    close,
  };
}

async function memberAgentFixture() {
  const { h, owners, paired, pairing, request } = await sharedTaskFixture();
  const guest = h.service.resolvePrincipal(request);
  if (!guest) throw new Error('Expected a signed-in member.');
  const home = h.stateDirectory;
  const project = { id: randomUUID(), slug: 'support', name: 'Support' };
  const directory = join(home, 'projects', project.slug);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'project.json'), JSON.stringify(project));
  const stores = openMemberStores(h, project);
  const {
    generations,
    loader,
    providers,
    agents,
    scope,
    members,
    shares,
    task,
    access,
  } = stores;
  const provider: ProviderConnectionConfig = {
    id: 'local-writer',
    name: 'Office model',
    type: 'ollama',
    enabled: true,
    capabilities: ['llm'],
    config: {},
  };
  await providers.saveProviderConnection(provider);
  const modelId = 'writer:local';
  const spec: AgentSpec = {
    name: 'Writer',
    prompt: 'Private configuration instructions',
    project: project.slug,
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'view',
    },
    execution: {
      modelConnectionId: provider.id,
      sharedTurns: {
        version: AGENT_SHARED_TURNS_VERSION,
        mode: 'model-only',
        allowedModelIds: [modelId],
      },
    },
  };
  const { slug: agentId } = await loader.createAgent(spec);
  const admin = humanPrincipal('deployment', 'owner', 'Owner');
  members.enable(scope, admin);
  const invitation = members.invite(scope, admin, {
    email: null,
    role: 'contributor',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  members.accept(invitation.token, guest, []);
  const { shareId } = shares.share({
    taskId: task.taskId,
    taskCreatedAt: task.taskCreatedAt,
    scope,
    sharedBy: admin.id,
  });
  const brief = createTaskRoomContext(task, {
    title: 'Support checklist',
    description: 'Published task',
    documentRevision: 'first',
    text: 'Step one.',
  });
  if (!brief) throw new Error('Expected a published Brief.');
  const readBrief = vi.fn(async () => brief);
  const thread = {
    ...task,
    conversationId: 'conversation',
    originSessionId: 'origin',
  };
  const selection = {
    scope,
    shareId,
    taskId: task.taskId,
    taskCreatedAt: task.taskCreatedAt,
    expectedActorId: guest.id,
    agentId,
    modelId,
  };
  const file = join(home, 'room-work.json');
  const reserve = (operationId: string, target = thread) =>
    reserveSharedTaskAgent({
      request,
      owners,
      access,
      agents,
      providers,
      generations,
      selection,
      work: new TaskRoomWorkModule(file),
      thread: target,
      currentThread: () => true,
      readBrief,
      resultAuthority: () => undefined,
      intent: {
        version: TASK_ROOM_SHARED_WORK_VERSION,
        expectedActorId: guest.id,
        agentId,
        modelId,
        expectedDefinitionFingerprint: agentDefinitionFingerprint(
          spec,
          agentId,
        ),
        operationId,
        taskCreatedAt: task.taskCreatedAt,
        target: { kind: 'thread', thread: target },
        prompt: 'Summarize the next step.',
        context: {
          version: TASK_ROOM_SHARED_CONTEXT_VERSION,
          brief: {
            documentRevision: brief.documentRevision,
            digest: brief.digest,
          },
          results: [],
        },
      },
    });
  return {
    h,
    request,
    owners,
    paired,
    pairing,
    ...stores,
    project,
    guest,
    spec,
    admin,
    shareId,
    agentId,
    modelId,
    file,
    reserve,
    readBrief,
    thread,
    brief,
    provider,
  };
}

test('a member can replay a shared reservation only with the original Device grant and configuration generations', async () => {
  const {
    owners,
    paired,
    pairing,
    access,
    providers,
    agents,
    generations,
    loader,
    task,
    scope,
    guest,
    spec,
    admin,
    shareId,
    file,
    reserve,
    readBrief,
    thread,
    brief,
    members,
    shares,
    provider,
    agentId,
  } = await memberAgentFixture();
  const first = await reserve('original');
  expect(first).toMatchObject({
    kind: 'reserved',
    replayed: false,
    ordinal: 1,
    binding: { actorId: guest.id, shareId, thread },
    context: { brief, results: [] },
  });
  expect(await reserve('original')).toEqual({ ...first, replayed: true });
  expect(readBrief).toHaveBeenCalledOnce();
  if (first.kind !== 'reserved')
    throw new Error('Expected an accepted request.');
  const release = new AbortController();
  let threadCurrent = true;
  const recover = (binding = first.binding) =>
    recoverSharedAgentApproval(
      {
        owners,
        agents,
        providers,
        generations,
        access,
        currentThread: () => threadCurrent,
      },
      binding,
      first.intent,
      release.signal,
    );
  const original = await recover();
  expect(original?.instructions).toBe(spec.prompt);
  expect(original?.current(first.binding, first.intent)).toBe(true);
  expect(
    original?.current(first.binding, {
      ...first.intent,
      prompt: 'Replace the request',
    }),
  ).toBe(false);
  expect(
    await recover({ ...first.binding, computeDigest: '0'.repeat(64) }),
  ).toBeUndefined();
  threadCurrent = false;
  expect(original?.current(first.binding, first.intent)).toBe(false);
  expect(await recover()).toBeUndefined();
  threadCurrent = true;
  const retained = await readFile(file, 'utf8');
  expect(retained).not.toContain(paired.credential);
  expect(retained).not.toContain(spec.prompt);

  const approval = { kind: 'presented-credential' } as const;
  pairing.setDeviceScope(paired.device.id, ['orchestration:read'], approval);
  expect(await reserve('withdrawn')).toEqual({
    kind: 'refused',
    reason: 'access',
  });
  pairing.setDeviceScope(paired.device.id, participation, approval);
  expect(await reserve('original')).toEqual({ kind: 'unconfirmed' });
  expect(original?.current(first.binding, first.intent)).toBe(false);
  expect(await recover()).toBeUndefined();
  expect(await readFile(file, 'utf8')).toBe(retained);

  expect(await reserve('restored')).toMatchObject({
    kind: 'reserved',
    replayed: false,
    ordinal: 2,
  });
  await providers.saveProviderConnection({ ...provider, enabled: false });
  expect(await reserve('disabled')).toEqual({
    kind: 'refused',
    reason: 'access',
  });
  await providers.saveProviderConnection(provider);
  expect(await reserve('restored')).toEqual({ kind: 'unconfirmed' });

  expect(await reserve('incompatible')).toEqual({
    kind: 'refused',
    reason: 'thread',
  });
  const freshThread = (id: string) => ({
    ...task,
    conversationId: id,
    originSessionId: `origin-${id}`,
  });
  const secondThread = freshThread('second');
  const thirdThread = freshThread('third');
  const fourthThread = freshThread('fourth');
  expect(await reserve('new-grant', secondThread)).toMatchObject({
    kind: 'reserved',
    replayed: false,
    ordinal: 3,
  });
  await loader.updateAgent(agentId, { prompt: 'Different instructions' });
  expect(await reserve('stale-choice', thirdThread)).toEqual({
    kind: 'refused',
    reason: 'definition',
  });
  await loader.saveAgent(agentId, spec);
  expect(await reserve('new-grant', secondThread)).toEqual({
    kind: 'unconfirmed',
  });
  expect(await reserve('current', thirdThread)).toMatchObject({
    kind: 'reserved',
    replayed: false,
    ordinal: 4,
  });

  const beforeChange = await readFile(file, 'utf8');
  members.changeMember(scope, admin, guest.id, 1, {
    role: 'commenter',
    status: 'active',
  });
  expect(await reserve('commenter', thirdThread)).toEqual({
    kind: 'refused',
    reason: 'access',
  });
  members.changeMember(scope, admin, guest.id, 2, {
    role: 'contributor',
    status: 'active',
  });
  expect(await reserve('current', thirdThread)).toEqual({
    kind: 'unconfirmed',
  });

  readBrief.mockImplementationOnce(async () => {
    await providers.saveProviderConnection({ ...provider, enabled: false });
    await providers.saveProviderConnection(provider);
    return brief;
  });
  expect(await reserve('during-read', fourthThread)).toMatchObject({
    kind: 'refused',
  });
  expect(await readFile(file, 'utf8')).toBe(beforeChange);
  expect(await reserve('during-read', fourthThread)).toMatchObject({
    kind: 'reserved',
    ordinal: 5,
    replayed: false,
  });
  shares.unshare(task.taskId, shareId);
  expect(await reserve('during-read', fourthThread)).toEqual({
    kind: 'unconfirmed',
  });
});

// The grant issuer and inbox claim are controlled. Membership, account,
// configuration, journal, room history and the model SDK are real owners.
async function receiverFixture() {
  const fixture = await memberAgentFixture();
  const {
    owners,
    agents,
    access,
    providers,
    generations,
    events,
    project,
    task,
    scope,
    guest,
    spec,
    admin,
    shareId,
    agentId,
    modelId,
    file,
    reserve,
    thread,
  } = fixture;
  const sessionId = thread.originSessionId;
  const room = {
    projectId: project.id,
    projectSlug: project.slug,
    taskId: task.taskId,
  };
  const agent = {
    kind: 'agent' as const,
    agentId,
    ownerOperatorId: admin.id,
    deviceId: sharedRoomAnswerIdentity({ sessionId, turnId: 'turn-1' })
      .deviceId,
    authorizationReceiptId: 'agent-receipt',
  };
  const grant = <K extends ProjectTaskRoomGrantKind>(capability: K) =>
    Object.freeze({
      schemaVersion: 'station.project-task-room-grant/v1',
      capability,
      opaqueToken: capability === 'agent-publish' ? agentId : guest.id,
    }) as ProjectTaskRoomGrant<K>;
  const history = events.createProjectTaskRoomHistory({
    capabilities: {
      async resolve({ grant: presented, required }) {
        if (
          presented.capability !== required ||
          presented.opaqueToken !== grant(required).opaqueToken ||
          !access.admitPrincipal(
            guest.id,
            task.taskId,
            'view',
            new Map([[task.taskId, shareId]]),
          )
        )
          return { kind: 'denied' };
        return {
          kind: 'granted',
          receipt: {
            receiptId: `grant-${required}`,
            capability: required,
            scope: room,
            principal:
              required === 'agent-publish'
                ? agent
                : {
                    kind: 'member',
                    principalId: guest.id,
                    deviceId: 'browser',
                  },
            policyRevision: 'v1',
          },
        };
      },
    },
    agents: {
      revalidate: async () => ({ kind: 'authorized', principal: agent }),
    },
  });
  onTestFinished(async () => {
    await history.close();
  });
  expect((await history.open({ grant: grant('discover') })).kind).toBe(
    'opened',
  );
  const references = new Map<string, SharedResultRef>();
  const lookup = (proposalId: string) =>
    history.findByProposal({ grant: grant('history-read'), proposalId });
  const publish = vi.fn(
    async (turnId: string, text: string, current: () => boolean) => {
      if (!current()) throw Error('Lost authorization');
      const { proposalId, correlationId } = sharedRoomAnswerIdentity({
        sessionId,
        turnId,
      });
      const result = await history.append({
        grant: grant('agent-publish'),
        intent: {
          proposalId,
          correlationId,
          causationId: turnId,
          occurredAt: task.taskCreatedAt,
          body: { kind: 'human-message', text },
        },
      });
      if (result.kind !== 'committed') throw Error('Missing publication');
      const record = await lookup(proposalId);
      if (!record) throw Error('Missing history');
      const reference: SharedResultRef = {
        ...thread,
        version: TASK_ROOM_SHARED_RESULT_VERSION,
        sessionId,
        turnId,
        sequence: result.receipt.coordinate.seq,
        proposalDigest: record.envelope.proposalDigest,
        contentDigest: createHash('sha256').update(text).digest('hex'),
      };
      references.set(turnId, reference);
      return reference;
    },
  );
  const answer = '## Check the launch time';
  const send = vi.fn<typeof fetch>(async () =>
    Response.json({
      model: modelId,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: answer,
            reasoning: 'Never publish this trace.',
          },
          finish_reason: 'stop',
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', send);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const claim = vi.fn(
    async ({ operationId: turnId }: { operationId: string }) => ({
      sessionId,
      turnId,
      current: () => true,
      publish: (text: string, current: () => boolean) =>
        publish(turnId, text, current),
    }),
  );
  const accept = async (id: string) => {
    const reservation = await reserve(id);
    if (reservation.kind !== 'reserved') throw Error('Reservation failed');
    return reservation;
  };
  const receiver: Parameters<typeof runSharedTaskInference>[0] = {
    localModels: async () => new Set([modelId]),
    owners,
    agents,
    access,
    providers,
    generations,
    currentThread: () => true,
    signal: new AbortController().signal,
    work: new TaskRoomWorkModule(file),
    claim,
    resultAuthority: ({ turnId }) => {
      const reference = references.get(turnId);
      if (!reference) return;
      return {
        current: () => ({ reference, room, scope, shareId, agentId }),
        findByProposal: lookup,
      };
    },
  };
  const run = (original: Awaited<ReturnType<typeof accept>>) =>
    runSharedTaskInference(receiver, original);
  const store = events.threadInboxStore();
  const nudge = vi.fn();
  const inbox = () =>
    createSharedTaskInbox({
      ...receiver,
      work: new TaskRoomWorkModule(file),
      store,
      nudge,
      events,
      roomProjectId: () => room.projectId,
      publish: (turn, text, current) => publish(turn.turnId, text, current),
    });
  return {
    ...fixture,
    store,
    nudge,
    inbox,
    answer,
    claim,
    send,
    publish,
    accept,
    run,
    references,
    spec,
  };
}

test('a queued member refinement waits for the actual published answer and reopening cannot resend', async () => {
  const { accept, run, send, claim, publish, answer, spec } =
    await receiverFixture();
  const first = await accept('first');
  const next = await accept('next');
  expect(await run(next)).toEqual({ kind: 'waiting', reason: 'predecessor' });
  expect(claim).not.toHaveBeenCalled();
  expect(await run(first)).toEqual({ kind: 'settled' });
  expect(await run(first)).toEqual({ kind: 'settled' });
  expect(await run(next)).toEqual({ kind: 'settled' });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
  const system = { role: 'system', content: spec.prompt };
  const user = {
    role: 'user',
    content: JSON.stringify({
      brief: {
        title: 'Support checklist',
        description: 'Published task',
        text: 'Step one.',
      },
      selectedAnswers: [],
      request: 'Summarize the next step.',
    }),
  };
  expect(
    send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).messages),
  ).toEqual([
    [system, user],
    [system, { role: 'assistant', content: answer }, user],
  ]);
});

test('an earlier identical answer cannot settle another turn or cause a retry', async () => {
  const { accept, run, send, publish, references } = await receiverFixture();
  expect(await run(await accept('first'))).toEqual({ kind: 'settled' });
  const second = await accept('second');
  publish.mockImplementationOnce(async () => references.get('first')!);
  expect(await run(second)).toEqual({ kind: 'unconfirmed' });
  expect(await run(second)).toEqual({ kind: 'unconfirmed' });
  expect(send).toHaveBeenCalledTimes(2);
  expect(await run(await accept('later'))).toEqual({
    kind: 'waiting',
    reason: 'predecessor',
  });
});

test('a transport failure after sending never confirms that a request was withheld', async () => {
  const { accept, run, send, publish } = await receiverFixture();
  const request = await accept('lost-response');
  send.mockRejectedValueOnce(new Error('Connection closed'));
  expect(await run(request)).toEqual({ kind: 'unconfirmed' });
  expect(await run(request)).toEqual({ kind: 'unconfirmed' });
  expect(send).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
});

test('a Device downgrade during the model request prevents delivery and a replacement grant cannot retry', async () => {
  const { accept, run, send, publish, paired, pairing } =
    await receiverFixture();
  const first = await accept('first');
  const respond = send.getMockImplementation()!;
  send.mockImplementationOnce(async (...args) => {
    pairing.setDeviceScope(paired.device.id, ['orchestration:read'], {
      kind: 'presented-credential',
    });
    return respond(...args);
  });
  expect(await run(first)).toEqual({ kind: 'unconfirmed' });
  pairing.setDeviceScope(paired.device.id, participation, {
    kind: 'presented-credential',
  });
  expect(await run(first)).toEqual({ kind: 'denied', reason: 'access' });
  expect(send).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
});

test('the SQLite inbox restores journal order, holds concurrent placement and never puts a prompt into its queue', async () => {
  const {
    accept,
    inbox,
    store,
    nudge,
    send,
    publish,
    guest,
    spec,
    events,
    thread,
  } = await receiverFixture();
  const first = await accept('first');
  await accept('next');
  expect(store.listOpen()).toEqual([]);
  expect(inbox().bridge()).toBe(true);
  expect(inbox().bridge()).toBe(true);
  const rows = store.listOpen();
  expect(rows).toHaveLength(2);
  const [one, two] = rows;
  if (!one || !two) throw Error('Expected both held requests');
  expect(nudge).toHaveBeenCalledWith(one.inboxId);
  for (const privateText of [
    first.intent.prompt,
    first.context.brief.text,
    guest.id,
    spec.prompt!,
  ])
    expect(JSON.stringify(rows)).not.toContain(privateText);
  expect(await inbox().drive(two)).toBe('waiting');
  expect(store.read(two.inboxId, two.key)).toEqual(two);
  const gate = barrier();
  const respond = send.getMockImplementation()!;
  send.mockImplementationOnce(async (...args) => {
    gate.enter();
    await gate.waiting;
    return respond(...args);
  });
  const running = inbox().drive(one);
  try {
    await Promise.race([
      gate.entered,
      running.then(() => {
        throw Error('Expected model dispatch');
      }),
    ]);
    expect(await inbox().drive(one)).toBe('held');
    expect(store.read(one.inboxId, one.key)?.state).toBe('placing');
    expect(
      events.readSharedTaskRoomTurn(thread.originSessionId, one.key),
    ).toMatchObject({
      actorId: guest.id,
      thread,
      operationId: 'first',
      inputDigest: first.inputDigest,
      inferenceDigest: store.read(one.inboxId, one.key)?.placement,
      compute: first.binding.compute,
      agent: first.binding.agent,
    });
    expect(
      events.readProjectTaskRoomExecutionBinding(thread.originSessionId),
    ).toBeUndefined();
    expect(await inbox().drive(two)).toBe('waiting');
  } finally {
    gate.release();
  }
  expect(await running).toBe('advanced');
  expect(await inbox().drive(two)).toBe('advanced');
  expect(inbox().bridge()).toBe(true);
  expect(store.listOpen()).toEqual([]);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
});

test('a downgraded Device leaves a durable refusal before claim and a later approved request can proceed', async () => {
  const { accept, inbox, store, send, paired, pairing, file } =
    await receiverFixture();
  await accept('before');
  expect(inbox().bridge()).toBe(true);
  const [row] = store.listOpen();
  if (!row) throw Error('Expected waiting request');
  pairing.setDeviceScope(paired.device.id, ['orchestration:read'], {
    kind: 'presented-credential',
  });
  expect(await inbox().drive(row)).toBe('advanced');
  expect(store.read(row.inboxId, row.key)).toMatchObject({
    state: 'refused',
    placement: null,
  });
  expect(await readFile(file, 'utf8')).toContain('"reason": "access"');
  expect(send).not.toHaveBeenCalled();
  pairing.setDeviceScope(paired.device.id, participation, {
    kind: 'presented-credential',
  });
  await accept('after');
  expect(inbox().bridge()).toBe(true);
  const [next] = store.listOpen();
  if (!next) throw Error('Expected approved request');
  expect(await inbox().drive(next)).toBe('advanced');
  expect(send).toHaveBeenCalledOnce();
});

test('the next model sees exactly the published prefix without the private tail or a full-run link', async () => {
  const { accept, run, publish, send, modelId, file } = await receiverFixture();
  const tail = 'unpublished tail';
  send.mockResolvedValueOnce(
    Response.json({
      model: modelId,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: '🌐'.repeat(2400) + tail },
          finish_reason: 'stop',
        },
      ],
    }),
  );
  expect(await run(await accept('long'))).toEqual({ kind: 'settled' });
  const published = publish.mock.calls[0]![1];
  expect(published).toMatch(/_Answer shortened for the room\._$/);
  expect(published).not.toMatch(/Open full run|unpublished tail|�/);
  expect(Buffer.byteLength(published)).toBeLessThanOrEqual(8192);
  expect(await run(await accept('refine'))).toEqual({ kind: 'settled' });
  const body = JSON.parse(String(send.mock.calls[1]![1]?.body));
  expect(body.messages[1]).toEqual({ role: 'assistant', content: published });
  expect(JSON.stringify(body)).not.toContain(tail);
  expect(await readFile(file, 'utf8')).not.toContain(tail);
});

test('a full inbox pauses only its own thread and bridging can resume in journal order', async () => {
  const { accept, reserve, thread, inbox, store, nudge } =
    await receiverFixture();
  await accept('blocked');
  await accept('waiting');
  expect(
    await reserve('independent', {
      ...thread,
      conversationId: 'other',
      originSessionId: 'other-session',
    }),
  ).toMatchObject({ kind: 'reserved' });
  const submit = vi
    .spyOn(store, 'submitShared')
    .mockReturnValueOnce({ kind: 'capacity', limit: 1 });
  try {
    expect(inbox().bridge()).toBe(false);
    expect(submit).toHaveBeenCalledTimes(2);
    const blocked = submit.mock.calls[0]![0].inboxId;
    const other = submit.mock.calls[1]![0].inboxId;
    expect(other).not.toBe(blocked);
    expect(store.list(blocked)).toHaveLength(0);
    expect(nudge).toHaveBeenCalledWith(other);
    expect(inbox().bridge()).toBe(true);
    expect(store.list(blocked).map((row) => row.key)).toEqual([
      submit.mock.calls[0]![0].key,
      submit.mock.calls[3]![0].key,
    ]);
    expect(store.list(other)).toHaveLength(1);
  } finally {
    submit.mockRestore();
  }
});

test('the requester can reopen a lost acknowledgement and withdraw only the exact waiting operation', async () => {
  const f = await memberAgentFixture();
  const work = new TaskRoomWorkModule(f.file);
  const bridge = vi.fn(() => true);
  const open = (shareId = f.shareId) =>
    sharedTaskRequester(
      {
        ...f,
        work,
        enabled: () => true,
        catalog: f.agents,
        localModels: async () => new Set([f.modelId]),
        bridge,
        currentThread: () => true,
        resultAuthority: () => undefined,
      },
      f.request,
      f.task.taskId,
      shareId,
    );
  const operationId = 'return-later';
  const input = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    operationId,
    taskCreatedAt: f.task.taskCreatedAt,
    agentId: f.agentId,
    modelId: f.modelId,
    expectedDefinitionFingerprint: agentDefinitionFingerprint(
      f.spec,
      f.agentId,
    ),
    expectedActorId: f.guest.id,
    target: { kind: 'new-thread' },
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: {
        documentRevision: f.brief.documentRevision,
        digest: f.brief.digest,
      },
      results: [],
    },
    prompt: 'Write one next step.',
  } as const;
  expect(open('old-publication')).toBeUndefined();
  const sender = open();
  if (!sender) throw Error('Expected current requester');
  expect(
    await sender.submit({ ...input, expectedActorId: f.admin.id }),
  ).toBeUndefined();
  expect(
    await sender.submit({
      ...input,
      target: { kind: 'thread', thread: f.thread },
    }),
  ).toBeUndefined();
  expect(bridge).not.toHaveBeenCalled();
  const accepted = await sender.submit(input);
  if (accepted?.kind !== 'accepted') throw Error('Expected a waiting request');
  expect(accepted).toMatchObject({
    kind: 'accepted',
    replayed: false,
    record: { state: 'waiting', requesterId: f.guest.id },
  });
  const reopened = open();
  if (!reopened) throw Error('Expected current requester');
  expect(await reopened.submit(input)).toEqual({ ...accepted, replayed: true });
  expect(
    await reopened.submit({ ...input, prompt: 'Different instructions' }),
  ).toBeUndefined();
  expect(f.readBrief).toHaveBeenCalledOnce();
  const list = reopened.list();
  expect(list?.records).toEqual([accepted.record]);
  const projection = JSON.stringify(list);
  for (const hidden of [
    f.spec.prompt!,
    f.paired.credential,
    input.prompt,
    'approvalId',
    'grantId',
    'computeDigest',
  ])
    expect(projection).not.toContain(hidden);
  const command = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: f.guest.id,
    ...f.task,
    operationId,
    inputDigest: accepted.record.inputDigest,
  } as const;
  expect(await reopened.withdraw('different', command)).toBeUndefined();
  expect(
    await reopened.withdraw(operationId, {
      ...command,
      expectedActorId: f.admin.id,
    }),
  ).toBeUndefined();
  expect(
    await reopened.withdraw(operationId, {
      ...command,
      inputDigest: '0'.repeat(64),
    }),
  ).toBeUndefined();
  expect(reopened.list()?.records[0]?.state).toBe('waiting');
  expect(await reopened.withdraw(operationId, command)).toMatchObject({
    replayed: false,
    record: { state: 'withdrawn' },
  });
  expect(await reopened.withdraw(operationId, command)).toMatchObject({
    replayed: true,
    record: { state: 'withdrawn' },
  });
  expect(await reopened.submit(input)).toMatchObject({
    replayed: true,
    record: { state: 'withdrawn' },
  });
  f.shares.unshare(f.task.taskId, f.shareId);
  expect(reopened.list()).toBeUndefined();
  expect(await reopened.submit(input)).toBeUndefined();
  expect(open()).toBeUndefined();
});

async function twoWriters() {
  const f = await memberAgentFixture();
  const { guest, h, members, scope } = f;
  const signup = await h.post(
    '/sign-up/username',
    { username: 'secondwriter', name: 'Second Writer', password },
    { 'x-station-invitation': 'valid-invitation' },
  );
  expect(signup.status).toBe(200);
  const second = await participatingBrowser(h, f.pairing, 'secondwriter');
  const other = h.service.resolvePrincipal(second.request);
  if (!other || other.id === guest.id)
    throw Error('Missing independent principal');
  expect(second.paired.device.id).not.toBe(f.paired.device.id);
  members.accept(
    members.invite(scope, f.admin, {
      email: null,
      role: 'contributor',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }).token,
    other,
    [],
  );
  return { f, other, second };
}

type AgentFixture = Awaited<ReturnType<typeof memberAgentFixture>>;

type AnswerRoomOwners = ReturnType<typeof openMemberStores> &
  Pick<AgentFixture, 'project' | 'admin' | 'brief'>;

function openAnswerRoom({
  task,
  events,
  project,
  admin,
  brief,
}: AnswerRoomOwners) {
  const room = new ProjectTaskRoomRuntime({
    taskGraph: {
      readTaskView: (id) =>
        id === task.taskId
          ? {
              id,
              projectId: project.slug,
              createdBy: admin.id,
              title: brief.title,
              description: '',
              priority: 'normal',
              status: 'ready',
              createdAt: task.taskCreatedAt,
              updatedAt: task.taskCreatedAt,
            }
          : null,
    },
    projectForId: (id) =>
      id === project.id || id === project.slug
        ? { id, slug: project.slug }
        : undefined,
    history: (authority) => events.createProjectTaskRoomHistory(authority),
    working: events.createProjectTaskRoomWorkingState(),
    readSharedTaskRoomTurn: events.readSharedTaskRoomTurn.bind(events),
    requestAuthority: { resolve: async () => ({ kind: 'revoked' }) },
  });
  let closing: ReturnType<typeof room.close> | undefined;
  const closeRoom = async () => {
    closing ??= room.close();
    await closing;
  };
  onTestFinished(closeRoom);
  const unexpected = (): never => {
    throw Error('Unexpected private review source');
  };
  const reviews = new TaskReviewModule({
    store: events.taskReviewStore(),
    logger: { warn: unexpected },
    memory: { readSummary: unexpected },
    outputs: { list: unexpected, read: unexpected, readContent: unexpected },
    readPlan: unexpected,
    freezePlan: unexpected,
    readAnswers: unexpected,
  });
  return { room, reviews, closeRoom };
}

function stubWriter(modelId: string) {
  let invocation = 0;
  const send = vi.fn<typeof fetch>(async () =>
    Response.json({
      model: modelId,
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: ++invocation === 1 ? 'Friday at 10.' : 'Friday at 10 am.',
          },
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
    url.endsWith('/api/tags')
      ? Promise.resolve(
          Response.json({
            models: [{ name: modelId, model: modelId, size: 1 }],
          }),
        )
      : send(url, options),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return send;
}

function initialRequest(f: AgentFixture) {
  return {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    taskCreatedAt: f.task.taskCreatedAt,
    operationId: 'same-key',
    agentId: f.agentId,
    modelId: f.modelId,
    expectedDefinitionFingerprint: agentDefinitionFingerprint(
      f.spec,
      f.agentId,
    ),
    expectedActorId: f.guest.id,
    target: { kind: 'new-thread' },
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      results: [],
      brief: {
        documentRevision: f.brief.documentRevision,
        digest: f.brief.digest,
      },
    },
    prompt: 'First private request',
  } as const;
}

test('two approved accounts refine a published answer without adopting the other request or its Device', async () => {
  const { f, other, second } = await twoWriters();
  const { events, task, project, shareId, guest, h } = f;
  const { room, reviews } = openAnswerRoom(f);
  const send = stubWriter(f.modelId);
  const sources = {
    review: { module: reviews, current: () => true },
    ...f,
    work: new TaskRoomWorkModule(f.file),
    enabled: () => true,
    catalog: f.agents,
    localModels: async () => new Set([f.modelId]),
    currentThread: () => true,
    resultAuthority: sharedPublicationReader(events, room),
  };
  const store = events.threadInboxStore();
  const restoreInbox = () =>
    createSharedTaskInbox({
      ...sources,
      work: new TaskRoomWorkModule(f.file),
      signal: new AbortController().signal,
      store,
      roomProjectId: () => project.slug,
      publish: room.publishSharedAnswer.bind(room),
      nudge: vi.fn(),
    });
  const inbox = restoreInbox();
  const open = (request: Request) =>
    sharedTaskRequester(
      { ...sources, bridge: inbox.bridge },
      request,
      task.taskId,
      shareId,
    );
  const a = open(f.request);
  const b = open(second.request);
  if (!a || !b) throw Error('Expected independently admitted requesters');
  expect(await b.capabilities()).toMatchObject({
    kind: 'available',
    agents: [{ agentId: f.agentId, modelIds: [f.modelId] }],
  });
  const input = initialRequest(f);
  const first = await a.submit(input);
  if (first?.kind !== 'accepted') throw Error('Missing first request');
  expect(b.list()?.records).toEqual([]);
  expect(
    await b.withdraw(input.operationId, {
      ...task,
      version: input.version,
      expectedActorId: other.id,
      operationId: input.operationId,
      inputDigest: first.record.inputDigest,
    }),
  ).toBeUndefined();
  const drive = async () => {
    const [head] = store.listOpen();
    if (!head) throw Error('Expected bridged request');
    expect(await inbox.drive(head)).toBe('advanced');
  };
  await drive();
  const publish = vi.spyOn(room, 'readSharedAnswer');
  const published = () => {
    const ref = sources.work
      .readSharedTurns(validSharedAgentBinding)
      ?.at(-1)?.disposition;
    if (ref?.kind !== 'published') throw Error('Missing published answer');
    return ref.reference;
  };
  const original = published();
  expect(b.publications()).toEqual([
    {
      reference: original,
      requesterId: guest.id,
      agentId: f.agentId,
      modelId: f.modelId,
    },
  ]);
  expect(await b.result(original)).toEqual({
    reference: original,
    markdown: 'Friday at 10.',
  });
  expect(
    await b.result({ ...original, sequence: original.sequence + 1 }),
  ).toBeUndefined();
  expect(publish).toHaveBeenCalledOnce();
  const retry = await b.submit({
    ...input,
    expectedActorId: other.id,
    prompt: 'Add am or pm.',
    target: { kind: 'thread', thread: first.record.thread },
    context: { ...input.context, results: [original] },
  });
  expect(retry).toMatchObject({
    kind: 'accepted',
    record: { requesterId: other.id },
  });
  await drive();
  expect(send).toHaveBeenCalledTimes(2);
  const secondBody = String(send.mock.calls[1]![1]?.body);
  expect(secondBody).toContain('Friday at 10.');
  expect(secondBody).not.toContain(input.prompt);
  const revised = published();
  expect(revised.turnId).not.toBe(original.turnId);
  expect(await a.result(revised)).toEqual({
    reference: revised,
    markdown: 'Friday at 10 am.',
  });
  expect(await b.result(revised)).toEqual(await a.result(revised));
  expect(a.list()?.records.map((r) => r.requesterId)).toEqual([guest.id]);
  expect(b.list()?.records.map((r) => r.requesterId)).toEqual([other.id]);
  const access = {
    actorId: guest.id,
    shareId,
    reference: original,
    current: a.current,
    read: () => a.result(original),
  };
  const body = 'Include Denver time.';
  const { threadId } = await reviews.createSharedAnswer(access, {
    operationId: 'zone',
    anchor: { kind: 'whole' },
    body,
  });
  const ask = (operationId: string) =>
    ({
      ...input,
      operationId,
      expectedActorId: other.id,
      prompt: 'Address this comment.',
      target: { kind: 'thread', thread: first.record.thread },
      context: { ...input.context, results: [original] },
      review: [{ threadId, ordinal: 1, body }],
    }) as const;
  const waiting = await b.submit(ask('withdraw-feedback'));
  if (waiting?.kind !== 'accepted')
    throw Error('Missing selected feedback request');
  expect(JSON.stringify(store.listOpen())).not.toContain(body);
  expect(
    await b.withdraw('withdraw-feedback', {
      version: input.version,
      ...task,
      expectedActorId: other.id,
      operationId: 'withdraw-feedback',
      inputDigest: waiting.record.inputDigest,
    }),
  ).toMatchObject({ record: { state: 'withdrawn' } });
  await drive();
  expect(send).toHaveBeenCalledTimes(2);
  const stale = await b.submit(ask('resolved-in-queue'));
  expect(stale).toMatchObject({
    kind: 'accepted',
    record: { state: 'waiting' },
  });
  await reviews.appendSharedAnswer(access, threadId, {
    kind: 'resolved',
    operationId: 'resolve',
    reason: 'Agreed offline.',
  });
  await drive();
  expect(b.list()?.records.at(-1)?.state).toBe('refused');
  expect(send).toHaveBeenCalledTimes(2);
  await reviews.appendSharedAnswer(access, threadId, {
    kind: 'reopened',
    operationId: 'reopen',
  });
  const db = new DatabaseSync(join(h.stateDirectory, 'orchestration.sqlite'), {
    readOnly: true,
  });
  onTestFinished(() => db.close());
  const pendingExecution = () =>
    hasPendingProjectTaskRoomExecution(db, {
      projectId: project.slug,
      taskId: task.taskId,
    });
  const resolveDuring = async (
    operationId: string,
    pause: ReturnType<typeof barrier>,
  ) => {
    const requested = ask(operationId);
    expect(await b.submit(requested)).toMatchObject({
      kind: 'accepted',
      replayed: false,
    });
    const recovered = restoreInbox();
    expect(recovered.bridge()).toBe(true);
    const [queued] = store.listOpen();
    if (!queued) throw Error('Expected the restored review request');
    const running = recovered.drive(queued);
    try {
      await Promise.race([
        pause.entered,
        running.then(() => {
          throw Error(`Expected to reach ${operationId}`);
        }),
      ]);
      expect(pendingExecution()).toBe(true);
      await reviews.appendSharedAnswer(access, threadId, {
        kind: 'resolved',
        operationId: `resolve-${operationId}`,
        reason: 'Already handled.',
      });
    } finally {
      pause.release();
    }
    expect(await running).toBe('advanced');
    expect(pendingExecution()).toBe(false);
    expect(await open(second.request)?.submit(requested)).toMatchObject({
      kind: 'accepted',
      replayed: true,
    });
    expect(restoreInbox().bridge()).toBe(true);
    expect(store.listOpen()).toEqual([]);
  };
  const generation = barrier();
  const respond = send.getMockImplementation()!;
  send.mockImplementationOnce(async (...args) => {
    generation.enter();
    await generation.waiting;
    return respond(...args);
  });
  await resolveDuring('during-generation', generation);
  expect(send).toHaveBeenCalledTimes(3);
  expect(String(send.mock.calls[2]![1]?.body)).toContain(body);
  expect(String(send.mock.calls[2]![1]?.body)).not.toContain('Agreed offline.');
  const history = await reviews.readSharedAnswer(access);
  expect(history[0]?.state).toBe('resolved');
  expect(a.reviewedThreads(original, history)?.[0]?.agentReplies).toEqual([
    {
      reference: published(),
      agentId: f.agentId,
      requesterId: other.id,
      ordinals: [1],
    },
  ]);
  const addressed = published();
  await reviews.appendSharedAnswer(access, threadId, {
    kind: 'reopened',
    operationId: 'reopen-before-preparation',
  });
  const preparation = barrier();
  const createModel = models.createSharedOllamaModel;
  const factory = vi
    .spyOn(models, 'createSharedOllamaModel')
    .mockImplementationOnce((modelId, guarded) => {
      const model = createModel(modelId, guarded);
      Object.defineProperty(model, 'supportedUrls', {
        get() {
          preparation.enter();
          return preparation.waiting.then(() => ({}));
        },
      });
      return model;
    });
  try {
    await resolveDuring('during-preparation', preparation);
  } finally {
    factory.mockRestore();
  }
  expect(send).toHaveBeenCalledTimes(3);
  expect(b.list()?.records.at(-1)?.state).toBe('refused');
  expect(b.publications()).toHaveLength(3);
  const followUp = await a.submit({
    ...input,
    operationId: 'after-resolution',
    prompt: 'Confirm the schedule.',
    target: { kind: 'thread', thread: first.record.thread },
    context: { ...input.context, results: [addressed] },
  });
  expect(followUp).toMatchObject({
    kind: 'accepted',
    record: { state: 'waiting' },
  });
  const [next] = store.listOpen();
  if (!next) throw Error('Missing follow-up on the same thread');
  expect(await restoreInbox().drive(next)).toBe('advanced');
  expect(send).toHaveBeenCalledTimes(4);
  expect(store.listOpen()).toEqual([]);
  expect(pendingExecution()).toBe(false);
  const read = room.readSharedAnswer.bind(room);
  const held = barrier();
  publish.mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    held.enter();
    await held.waiting;
    return result;
  });
  const pending = b.result(original);
  await held.entered;
  f.pairing.revokeDevice(second.paired.device.id, 'operator-credential');
  held.release();
  expect(await pending).toBeUndefined();
  expect(b.list()).toBeUndefined();
  expect(await a.result(original)).toMatchObject({ markdown: 'Friday at 10.' });
  await f.loader.updateAgent(f.agentId, { prompt: 'Ask about the venue.' });
  const updated = await a.capabilities();
  if (updated?.kind !== 'available')
    throw Error('Expected a replacement Agent');
  const expectedDefinitionFingerprint =
    updated.agents[0]!.definitionFingerprint;
  expect(expectedDefinitionFingerprint).not.toBe(
    input.expectedDefinitionFingerprint,
  );
  const followUpAfterEdit = {
    ...input,
    expectedDefinitionFingerprint,
    operationId: 'after-edit',
    target: { kind: 'thread', thread: first.record.thread },
    context: { ...input.context, results: [original] },
  } as const;
  expect(await a.submit(followUpAfterEdit)).toMatchObject({
    kind: 'not-sent',
    reason: 'thread',
    operationId: 'after-edit',
  });
  expect(await a.result(original)).toMatchObject({ markdown: 'Friday at 10.' });
  expect(send).toHaveBeenCalledTimes(4);
  expect(store.listOpen()).toEqual([]);
});

// Leave scheduling under test control so the first host can stop after
// acceptance and before anyone claims the durable inbox entry.
function reviewHost(
  stores: AnswerRoomOwners &
    Pick<AgentFixture, 'h' | 'pairing' | 'file' | 'shareId'>,
) {
  const { h, pairing, file, project, shareId, brief } = stores;
  const { room, reviews, closeRoom } = openAnswerRoom(stores);
  const previews = new FeaturePreviewRegistry(
    h.stateDirectory,
    createLogger({ name: 'review-restart', level: 'error' }),
  );
  const nudge = vi.fn();
  const { events, agents, providers, access, task } = stores;
  const host = createSharedTaskHost({
    events,
    agents,
    providers,
    access,
    catalog: agents,
    owners: { accounts: h.service, pairing },
    room,
    work: new TaskRoomWorkModule(file),
    nudge,
    previews,
    personalHost: () => true,
    review: {
      module: reviews,
      current: () =>
        previews.list().some((p) => p.id === 'task-review' && p.enabled),
    },
    task: (id) =>
      id === task.taskId
        ? { projectId: project.slug, createdAt: task.taskCreatedAt }
        : null,
    readBrief: async () => brief,
  });
  onTestFinished(host.stop);
  const open = (request: Request) => {
    const writer = host.open(request, task.taskId, shareId);
    if (!writer) throw Error('Expected the original account and browser');
    return writer;
  };
  const store = events.threadInboxStore();
  const drive = async () => {
    const entries = store.listOpen();
    expect(entries).toHaveLength(1);
    const [head] = entries;
    if (!head) throw Error('Missing queued request');
    expect(nudge).toHaveBeenCalledWith(head.inboxId);
    expect(await host.delivery.drive(head)).toBe('advanced');
    expect(store.listOpen()).toEqual([]);
  };
  return {
    reviews,
    previews,
    store,
    open,
    drive,
    bridge: host.bridge,
    async close() {
      host.stop();
      expect(host.enabled()).toBe(false);
      await closeRoom();
      await stores.close();
      await h.service.close();
    },
  };
}

test('a pending feedback selection survives host shutdown and a lost acknowledgement produces one attributed revision', async () => {
  const { f, second, other } = await twoWriters();
  const send = stubWriter(f.modelId);
  const first = reviewHost(f);
  await first.previews.setEnabled('task-review', true);
  await first.previews.setEnabled('shared-task-agents', true);
  const author = first.open(f.request);
  const input = initialRequest(f);
  const accepted = await author.submit(input);
  if (accepted?.kind !== 'accepted') throw Error('Missing original request');
  await first.drive();
  const original = author.publications()?.[0]?.reference;
  if (!original) throw Error('Missing original answer');
  const access = {
    actorId: f.guest.id,
    shareId: f.shareId,
    reference: original,
    current: author.current,
    read: () => author.result(original),
  };
  const body = 'Make the time explicit.';
  const { threadId } = await first.reviews.createSharedAnswer(access, {
    operationId: 'time',
    anchor: { kind: 'whole' },
    body,
  });
  const excluded = 'An unselected suggestion.';
  await first.reviews.appendSharedAnswer(access, threadId, {
    operationId: 'another',
    kind: 'reply',
    body: excluded,
  });
  const command = {
    ...input,
    operationId: 'address-time',
    expectedActorId: other.id,
    prompt: 'Use the selected comment.',
    target: { kind: 'thread', thread: accepted.record.thread },
    context: { ...input.context, results: [original] },
    review: [{ threadId, ordinal: 1, body }],
  } as const;
  // Discard the acknowledgement. Only the client command and existing
  // browser credentials survive on the requester side.
  await first.open(second.request).submit(command);
  const queued = first.store.listOpen();
  expect(queued).toMatchObject([{ state: 'queued' }]);
  expect(send).toHaveBeenCalledOnce();
  await first.close();

  const h = await harness(
    'username-password',
    f.h.stateDirectory,
    undefined,
    f.h.secret,
  );
  const reopened = reviewHost({
    ...openMemberStores(h, f.project),
    h,
    pairing: localPairing(h),
    project: f.project,
    admin: f.admin,
    brief: f.brief,
    shareId: f.shareId,
    file: f.file,
  });
  expect(reopened.store.listOpen()).toEqual(queued);
  expect(reopened.bridge()).toBe(true);
  const request = new Request(second.request.url, {
    headers: second.request.headers,
  });
  expect((await h.service.authenticate(request)).kind).toBe('authenticated');
  stampBrowser(request, second.paired.credential, second.paired.device.id);
  const writer = reopened.open(request);
  const records = writer.list()?.records;
  expect(records).toMatchObject([
    { operationId: command.operationId, state: 'waiting' },
  ]);
  const pending = records?.[0];
  if (!pending) throw Error('Missing journal entry');
  const history = await reopened.reviews.readSharedAnswer({
    actorId: other.id,
    shareId: f.shareId,
    reference: original,
    current: writer.current,
    read: () => writer.result(original),
  });
  expect(history).toMatchObject([
    {
      threadId,
      events: [{ actorId: f.guest.id, body }, { body: excluded }],
    },
  ]);
  await reopened.drive();
  const dispatched = String(send.mock.calls[1]?.[1]?.body);
  expect(dispatched).toContain(body);
  expect(dispatched).not.toContain(excluded);
  const placed = { ...pending, state: 'placed' };
  expect(await writer.submit(command)).toEqual({
    kind: 'accepted',
    replayed: true,
    record: placed,
  });
  expect(writer.list()?.records).toEqual([placed]);
  expect(reopened.bridge()).toBe(true);
  expect(reopened.store.listOpen()).toEqual([]);
  expect(send).toHaveBeenCalledTimes(2);
  const publications = writer.publications();
  expect(publications).toHaveLength(2);
  const revision = publications?.[1]?.reference;
  if (!revision) throw Error('Missing revision');
  expect(revision.turnId).not.toBe(original.turnId);
  expect(await writer.result(revision)).toEqual({
    reference: revision,
    markdown: 'Friday at 10 am.',
  });
  expect(writer.reviewedThreads(original, history)?.[0]?.agentReplies).toEqual([
    {
      agentId: f.agentId,
      requesterId: other.id,
      ordinals: [1],
      reference: revision,
    },
  ]);
});
