import { randomBytes, randomUUID } from 'node:crypto';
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
import {
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { serializeSignedCookie } from 'better-call';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createTaskMemberAdmission } from '../../../runtime/routes/task-member-admission.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { AgentService } from '../../agents/agent-service.js';
import { EventStore } from '../../orchestration/event-store.js';
import { ProjectMembershipStore } from '../../projects/project-membership-store.js';
import { ProjectSharedTaskStore } from '../../projects/project-shared-task-store.js';
import { createTaskRoomContext } from '../../projects/task-room-context.js';
import { reserveSharedTaskAgent } from '../../projects/task-room-shared-admission.js';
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
) {
  const stateDirectory =
    existingStateDirectory ??
    (await mkdtemp(join(tmpdir(), 'station-local-account-')));
  if (!existingStateDirectory) roots.push(stateDirectory);
  const mail: LocalAccountEmail[] = [];
  const secret = randomBytes(32).toString('hex');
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
  const login = await h.service.loginVirtualSession(
    usernameLoginRequest('markeruser'),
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
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      authority: 'device-credential',
      source: 'bearer',
      credential,
      deviceId,
      deviceKind: 'device',
    });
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

test('a member can replay a shared reservation only with the original Device grant and configuration generations', async () => {
  const { h, owners, paired, pairing, request } = await sharedTaskFixture();
  const guest = h.service.resolvePrincipal(request);
  if (!guest) throw new Error('Expected a signed-in member.');
  const home = h.stateDirectory;
  const project = { id: 'support-id', slug: 'support', name: 'Support' };
  const directory = join(home, 'projects', project.slug);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'project.json'), JSON.stringify(project));
  const events = new EventStore(join(home, 'orchestration.sqlite'));
  const generations = events.sharedComputeGenerations();
  const loader = new ConfigLoader({
    projectHomeDir: home,
    sharedComputePublication: generations,
  });
  const db = new DatabaseSync(join(home, 'membership.sqlite'));
  try {
    const providers = new FileStorageAdapter(home, undefined, generations);
    const agents = new AgentService(
      loader,
      providers,
      new Map(),
      new Map(),
      new Map(),
      {},
    );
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
    const scope = {
      stationId: 'local-account-test',
      localProjectId: project.id,
      localProjectSlug: project.slug,
      portableProjectId: 'prj_support',
    };
    const admin = humanPrincipal('deployment', 'owner', 'Owner');
    const members = new ProjectMembershipStore(db, scope.stationId);
    members.enable(scope, admin);
    const invitation = members.invite(scope, admin, {
      email: null,
      role: 'contributor',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    members.accept(invitation.token, guest, []);
    const shares = new ProjectSharedTaskStore(db);
    const task = {
      projectId: project.id,
      taskId: 'checklist',
      taskCreatedAt: '2026-12-12T15:30:00.000Z',
    };
    const { shareId } = shares.share({
      taskId: task.taskId,
      taskCreatedAt: task.taskCreatedAt,
      scope,
      sharedBy: admin.id,
    });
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
    const reserve = (operationId: string) =>
      reserveSharedTaskAgent({
        request,
        owners,
        access,
        agents,
        providers,
        generations,
        selection,
        work: new TaskRoomWorkModule(file),
        thread,
        currentThread: () => true,
        readBrief,
        resultAuthority: () => undefined,
        intent: {
          version: TASK_ROOM_SHARED_WORK_VERSION,
          expectedActorId: guest.id,
          agentId,
          modelId,
          operationId,
          taskCreatedAt: task.taskCreatedAt,
          target: { kind: 'thread', thread },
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

    expect(await reserve('new-grant')).toMatchObject({
      kind: 'reserved',
      replayed: false,
      ordinal: 3,
    });
    await loader.updateAgent(agentId, { prompt: 'Different instructions' });
    await loader.saveAgent(agentId, spec);
    expect(await reserve('new-grant')).toEqual({ kind: 'unconfirmed' });
    expect(await reserve('current')).toMatchObject({
      kind: 'reserved',
      replayed: false,
      ordinal: 4,
    });

    const beforeChange = await readFile(file, 'utf8');
    members.changeMember(scope, admin, guest.id, 1, {
      role: 'commenter',
      status: 'active',
    });
    expect(await reserve('commenter')).toEqual({
      kind: 'refused',
      reason: 'access',
    });
    members.changeMember(scope, admin, guest.id, 2, {
      role: 'contributor',
      status: 'active',
    });
    expect(await reserve('current')).toEqual({ kind: 'unconfirmed' });

    readBrief.mockImplementationOnce(async () => {
      await providers.saveProviderConnection({ ...provider, enabled: false });
      await providers.saveProviderConnection(provider);
      return brief;
    });
    expect(await reserve('during-read')).toMatchObject({ kind: 'refused' });
    expect(await readFile(file, 'utf8')).toBe(beforeChange);
    expect(await reserve('during-read')).toMatchObject({
      kind: 'reserved',
      ordinal: 5,
      replayed: false,
    });
    shares.unshare(task.taskId, shareId);
    expect(await reserve('during-read')).toEqual({ kind: 'unconfirmed' });
  } finally {
    db.close();
    await loader.dispose();
    events.close();
  }
});
