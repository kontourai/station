/** @vitest-environment jsdom */
import { DEPLOYMENT_AUTHENTICATION_VERSION } from '@kontourai/station-contracts/deployment-authentication';
import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  PUBLIC_STATION_HANDSHAKE_PATH,
  REMOTE_AUTH_PROTOCOL_VERSION,
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { PROJECT_MEMBER_ROLES } from '@kontourai/station-contracts/project-membership';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { type ComponentProps, StrictMode } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { AccountEntryPage, AccountEntryView } from '../AccountEntryView';
import {
  INVITATION_STATE_KEY,
  readAccountEntryContinuation,
} from '../account-entry-continuation';

// The browser's WebAuthn boundary: the page's own requests stay real.
const webauthn = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => webauthn);

const apiBase = 'https://station.example.test';
const invitation = 'i'.repeat(43);
const descriptor = {
  version: DEPLOYMENT_AUTHENTICATION_VERSION,
  issuer: 'station:test',
  displayName: 'Example Station',
  sessionCookies: ['account_session'],
  login: {
    kind: 'email-password',
    signInPath: '/sign-in/email',
    signUpPath: '/sign-up/email',
  },
  endpoints: [
    { path: '/sign-in/email', methods: ['POST'], operation: 'begin-login' },
    { path: '/sign-up/email', methods: ['POST'], operation: 'register' },
    {
      path: '/request-password-reset',
      methods: ['POST'],
      operation: 'request-recovery',
    },
    {
      path: '/reset-password',
      methods: ['POST'],
      operation: 'complete-recovery',
    },
    { path: '/sign-out', methods: ['POST'], operation: 'logout' },
  ],
};
const account = {
  principal: humanPrincipal('deployment', 'invitee', 'Invited person'),
  issuer: descriptor.issuer,
  expiresAt: '2099-01-01T00:00:00.000Z',
  contacts: [
    {
      kind: 'email',
      value: 'invitee@example.test',
      verifiedAt: '2026-09-12T00:00:00.000Z',
    },
  ],
};
const clients: QueryClient[] = [];
const calls: { path: string; headers: Headers; body: unknown }[] = [];
let signedIn: boolean;
let signInFails: boolean;
let signInInvalid: boolean;
let joinFails: boolean;
let previewFails: boolean;
let recipientEmail: string | null;
let offeredRole: 'viewer' | 'admin';
let provider: unknown;
let externalLogin: { url: string; signInReturn?: string };
let pairingMode: 'none' | 'approve' | 'deny' | 'personal';
let deviceReady: boolean;
let projectFailureStatus: number | undefined;
let passkeys: {
  id: string;
  name?: string;
  createdAt: string;
  synced: boolean;
}[];
let sessionAccount: typeof account;
let removePasskey: ((id: string) => Response | Promise<Response>) | undefined;

// Invitation tests exercise onboarding after the account action, not chunk loading.
beforeAll(async () => {
  await import('../GuestDeviceOnboarding');
  await import('../GuestSharedTaskView');
});

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  localStorage.clear();
  calls.length = 0;
  signedIn = false;
  signInFails = false;
  signInInvalid = false;
  joinFails = false;
  previewFails = false;
  recipientEmail = null;
  offeredRole = 'viewer';
  provider = descriptor;
  externalLogin = { url: 'javascript:alert(1)' };
  pairingMode = 'none';
  deviceReady = false;
  projectFailureStatus = undefined;
  passkeys = [];
  sessionAccount = account;
  removePasskey = undefined;
  webauthn.startRegistration.mockReset();
  webauthn.startAuthentication.mockReset();
  sessionStorage.clear();
  setClientCredentialResolver(() => ({
    origin: apiBase,
    credential: 'private-operator-credential',
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({
        path,
        headers: new Headers(init?.headers),
        body,
      });
      const reply = (data: unknown) => Response.json({ data });
      if (path === '/api/account-auth') return reply(provider);
      if (path.endsWith('/invitation-preview'))
        return previewFails
          ? Response.json(
              { error: { message: 'Invitation unavailable.' } },
              { status: 409 },
            )
          : reply({
              projectName: 'Example Project',
              inviterName: 'Project owner',
              role: offeredRole,
              actions: PROJECT_MEMBER_ROLES[offeredRole],
              expiresAt: '2099-01-01T00:00:00.000Z',
              recipientEmail,
            });
      if (path.endsWith('/session'))
        return signedIn
          ? reply(sessionAccount)
          : new Response(null, { status: 401 });
      if (
        path.endsWith('/sign-in/email') ||
        path.endsWith('/sign-in/username')
      ) {
        if (signInInvalid)
          return Response.json(
            {
              success: false,
              error: 'Validation failed',
              details: {
                formErrors: [],
                fieldErrors: { email: ['Enter a valid email address.'] },
              },
            },
            { status: 400 },
          );
        if (signInFails)
          return Response.json(
            { error: { message: 'Sign-in failed.' } },
            { status: 401 },
          );
        signedIn = true;
        return reply({});
      }
      if (path.endsWith('/accept-invitation')) {
        if (!signedIn || body?.expectedActor !== sessionAccount.principal.id)
          return Response.json(
            { error: { code: 'project_access_forbidden' } },
            { status: 403 },
          );
        return joinFails
          ? Response.json(
              { error: { message: 'Invitation cannot be accepted.' } },
              { status: 403 },
            )
          : reply({
              scope: {
                localProjectId: 'project-1',
                localProjectSlug: 'example',
              },
              grantsDeviceAccess: false,
            });
      }
      if (path === PUBLIC_STATION_HANDSHAKE_PATH && pairingMode !== 'none')
        return Response.json({
          schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
          environmentId: 'environment-account',
          authentication: {
            scheme: 'bearer',
            protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
          },
          transports: {
            http: REMOTE_AUTH_PROTOCOL_VERSION,
            sse: REMOTE_AUTH_PROTOCOL_VERSION,
            websocket: REMOTE_AUTH_PROTOCOL_VERSION,
          },
          compatibility: {
            serverVersion: '1.0.0',
            protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
            minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
          },
          capabilities: { accessRequestMatchNumberV1: true },
        });
      if (
        path === '/.well-known/station/v1/pairing/access-request' &&
        pairingMode !== 'none'
      )
        return Response.json(
          {
            environmentId: 'environment-account',
            offerId: 'account-offer',
            proof: 'account-proof',
            requestId: 'account-request',
            matchNumber: '482913',
            expiresAt: Date.now() + 60_000,
            ...(pairingMode === 'personal'
              ? {}
              : { requireAccountBinding: true }),
            accountCandidate: {
              issuer: descriptor.issuer,
              subject: 'invitee',
              displayName: 'Invited person',
            },
          },
          { status: 202 },
        );
      if (
        path === '/.well-known/station/v1/pairing/exchange' &&
        pairingMode !== 'none'
      ) {
        if (pairingMode === 'deny')
          return Response.json({ error: 'request_denied' }, { status: 403 });
        deviceReady = pairingMode === 'approve';
        return Response.json({
          environmentId: 'environment-account',
          delivery: 'browser-cookie',
          device: {
            id: 'fresh-account-device',
            name: 'This browser',
            kind: 'device',
            scope: 'orchestration:read',
            createdAt: Date.now(),
            revokedAt: null,
            ...(pairingMode === 'approve'
              ? {
                  principalBinding: {
                    kind: 'account',
                    issuer: descriptor.issuer,
                    subject: 'invitee',
                    displayName: 'Invited person',
                    approvedAt: Date.now(),
                    approvalId: 'approval-1',
                    approvedBy: 'human:deployment:operator',
                  },
                }
              : {}),
          },
        });
      }
      if (path === '/api/projects')
        return projectFailureStatus
          ? Response.json(
              { error: { code: 'unavailable' } },
              { status: projectFailureStatus },
            )
          : deviceReady
            ? Response.json({
                success: true,
                data: [
                  {
                    version: 'station.member-project/v1',
                    kind: 'member-project',
                    id: 'project-1',
                    slug: 'example',
                    name: 'Example Project',
                    description: 'Shared project details',
                    actions: ['view'],
                  },
                ],
              })
            : new Response(null, { status: 401 });
      if (path === '/api/projects/example')
        return Response.json({
          success: true,
          data: {
            version: 'station.member-project/v1',
            kind: 'member-project',
            id: 'project-1',
            slug: 'example',
            name: 'Example Project',
            description: 'Shared project details',
            actions: ['view'],
          },
        });
      if (path.includes('/passkey/')) {
        if (path.endsWith('/passkey/list')) return reply({ passkeys });
        if (path.endsWith('/passkey/remove'))
          return removePasskey
            ? removePasskey(body.id)
            : Response.json(
                { error: { code: 'last_sign_in_method' } },
                { status: 409 },
              );
        if (body.step === 'options')
          return reply({ options: { challenge: `challenge:${path}` } });
        if (!path.endsWith('/passkey/add')) signedIn = true;
        return reply({ success: true });
      }
      if (path.endsWith('/oidc/test/begin')) return reply(externalLogin);
      if (path.endsWith('/sign-out')) signedIn = false;
      return reply({});
    }),
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
function mount(
  initialFlow: ComponentProps<typeof AccountEntryView>['initialFlow'] = {
    invitation,
  },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <AccountEntryView apiBase={apiBase} initialFlow={initialFlow} />
    </QueryClientProvider>,
  );
}
async function enterCredentials() {
  fireEvent.change(await screen.findByLabelText('Email address'), {
    target: { value: 'invitee@example.test' },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'example-test-password' },
  });
}

describe('invitation entry through real account SDK requests', () => {
  test('switches exact member links in one tab only after resolving an unsent reply', async () => {
    signedIn = true;
    deviceReady = true;
    const shares = ['First', 'Second'].map((title, index) => ({
      version: 'station.shared-project-task/v1',
      project: {
        stationId: 'station-1',
        localProjectId: 'project-1',
        localProjectSlug: 'example',
        portableProjectId: 'portable-1',
      },
      task: {
        id: `task-${index}`,
        title,
        status: 'in_progress',
        createdAt: '2026-09-20T00:00:00.000Z',
      },
      shareId: `11111111-1111-4111-8111-11111111111${index}`,
      sharedAt: '2026-09-20T00:01:00.000Z',
    }));
    const request = globalThis.fetch;
    const readShares = new Set<string>();
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(input);
      const ok = (data: unknown) => Response.json({ success: true, data });
      if (pathname === '/api/projects/example/shared-work') return ok(shares);
      for (const item of shares) {
        const path = `/api/projects/example/shared-work/${item.task.id}`;
        if (pathname === `${path}/document` || pathname === `${path}/history`) {
          readShares.add(`${item.task.id}:${searchParams.get('share')}`);
          return ok({ kind: 'unavailable' });
        }
        if (pathname === `/api/tasks/${item.task.id}/room`)
          return ok({
            kind: 'existing',
            scope: {
              projectId: item.project.localProjectId,
              taskId: item.task.id,
            },
            channelId: 'room',
            assurance: 'L0',
            capabilities: {
              historyRead: true,
              messageWrite: true,
              live: true,
              documentRead: true,
              documentWrite: false,
              revisionLinks: false,
            },
          });
      }
      return request(input, init);
    });
    const navigate = (shareId: string, discussion = '') => {
      const oldURL = window.location.href;
      window.history.replaceState(
        null,
        '',
        `/account#project=project-1&share=${shareId}${discussion}`,
      );
      fireEvent(
        window,
        new HashChangeEvent('hashchange', {
          oldURL,
          newURL: window.location.href,
        }),
      );
    };
    window.history.replaceState(null, '', '/account');
    render(<AccountEntryPage apiBase={apiBase} />);
    await screen.findByRole('heading', { name: 'Available Projects' });
    navigate(shares[0]!.shareId);
    const composer = await screen.findByRole('textbox', {
      name: 'Reply to this Task',
    });
    fireEvent.change(composer, { target: { value: 'Keep this draft here' } });
    navigate(shares[0]!.shareId);
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(screen.getByDisplayValue('Keep this draft here')).toBe(composer);
    navigate(shares[0]!.shareId, `&discussion=${'d'.repeat(64)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(window.location.hash).toBe(
      `#project=project-1&share=${shares[0]!.shareId}`,
    );
    expect(screen.getByDisplayValue('Keep this draft here')).toBe(composer);
    // A decision in the same publication changes the destination, too.
    navigate(shares[0]!.shareId, `&accepted=${'a'.repeat(64)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(window.location.hash).toBe(
      `#project=project-1&share=${shares[0]!.shareId}`,
    );
    expect(screen.getByDisplayValue('Keep this draft here')).toBe(composer);
    navigate(shares[1]!.shareId);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(window.location.hash).toBe(
      `#project=project-1&share=${shares[0]!.shareId}`,
    );
    expect(screen.getByDisplayValue('Keep this draft here')).toBe(composer);
    expect([...readShares]).toEqual([`task-0:${shares[0]!.shareId}`]);
    navigate(shares[1]!.shareId);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await screen.findByRole('region', { name: 'Second shared content' });
    expect(
      await screen.findByRole('textbox', { name: 'Reply to this Task' }),
    ).toHaveProperty('value', '');
    expect(screen.queryByDisplayValue('Keep this draft here')).toBeNull();
    expect(window.location.hash).toBe(
      `#project=project-1&share=${shares[1]!.shareId}`,
    );
    await waitFor(() =>
      expect([...readShares]).toEqual(
        shares.map((item) => `${item.task.id}:${item.shareId}`),
      ),
    );
    expect(calls.some(({ path }) => path.includes('invitation'))).toBe(false);
    window.history.replaceState(null, '', '/');
  });

  test('a new same-document invitation replaces the preview and clears private form state', async () => {
    render(
      <StrictMode>
        <AccountEntryPage apiBase={apiBase} />
      </StrictMode>,
    );
    await screen.findByLabelText('Email address');
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'draft-that-must-not-move' },
    });
    window.history.replaceState(
      null,
      '',
      `/account/join#invitation=${invitation}`,
    );
    fireEvent(window, new HashChangeEvent('hashchange'));
    await screen.findByRole('heading', { name: 'Join Example Project' });
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(
      '',
    );
    window.history.replaceState(
      null,
      '',
      '/account/join#invitation=invalid-new-link',
    );
    fireEvent(window, new HashChangeEvent('hashchange'));
    await screen.findByText('Invitation unavailable');
    expect(
      screen.queryByRole('heading', { name: 'Join Example Project' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Accept invitation' }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Project invitation' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Open shared Projects' }),
    );
    await screen.findByLabelText('Email address');
    expect(window.location.pathname).toBe('/account');
    expect(window.location.hash).toBe('');
    expect(
      screen.queryByRole('button', { name: 'Create an account' }),
    ).toBeNull();
    expect(
      calls.filter(({ path }) => path.endsWith('/invitation-preview')),
    ).toHaveLength(1);
    window.history.replaceState(null, '', '/');
  });
  test('shows the offered Project and role before sign-in and never places invitation proof in a URL', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Join Example Project' });
    expect(screen.getByText(/Project owner invited you/)).toBeTruthy();
    expect(screen.getByText('Viewer')).toBeTruthy();
    expect(
      screen.getByText(/messages and files in Project rooms/),
    ).toBeTruthy();
    expect(screen.queryByText(/Manage members/)).toBeNull();
    expect(
      screen.getByText(/all published Tasks in this Project/),
    ).toBeTruthy();
    expect(screen.getByLabelText('Email address')).toBeTruthy();
    expect(
      calls.find((call) => call.path.endsWith('/invitation-preview'))?.body,
    ).toEqual({ token: invitation });
    expect(calls.every((call) => !call.path.includes(invitation))).toBe(true);
    expect(calls.some((call) => call.path.endsWith('/accept-invitation'))).toBe(
      false,
    );
  });
  test('previews admin responsibilities and separate compute access before sign-in', async () => {
    offeredRole = 'admin';
    mount();
    await screen.findByRole('heading', { name: 'Join Example Project' });
    expect(screen.getByText('Project admin')).toBeTruthy();
    expect(
      screen.getByText(
        'Manage members and shared layouts. Only the operator approves browsers.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/separate compute access/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Accept invitation' }),
    ).toBeNull();
  });
  test('an invalid invitation shows a recovery state before account registration or acceptance', async () => {
    previewFails = true;
    mount();
    await screen.findByText('Invitation unavailable');
    expect(
      screen.queryByRole('button', { name: 'Create an account' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Accept invitation' }),
    ).toBeNull();
  });
  test.each([
    { signedInAlready: true, approved: true, malformed: false },
    { signedInAlready: false, approved: true, malformed: false },
    { signedInAlready: true, approved: false, malformed: false },
    { signedInAlready: true, approved: true, malformed: true },
  ])(
    'leaves an unavailable invitation for the current account (signed in: $signedInAlready, browser approved: $approved, malformed: $malformed)',
    async ({ signedInAlready, approved, malformed }) => {
      const previous = window.location.href;
      signedIn = signedInAlready;
      deviceReady = approved;
      previewFails = true;
      try {
        window.history.replaceState(
          null,
          '',
          `/account/join#invitation=${malformed ? 'incomplete' : invitation}&share=previous-publication`,
        );
        mount(readAccountEntryContinuation());
        const open = await screen.findByRole('button', {
          name: 'Open shared Projects',
        });
        expect(
          screen.getByRole('heading', { name: 'Project invitation' }),
        ).toBeTruthy();
        expect(sessionStorage.getItem(INVITATION_STATE_KEY) === null).toBe(
          malformed,
        );
        expect(
          calls.some(({ path }) => path.endsWith('/invitation-preview')),
        ).toBe(!malformed);
        expect(calls.some(({ path }) => path === '/api/projects')).toBe(false);
        fireEvent.click(open);
        expect(window.location.pathname).toBe('/account');
        expect(window.location.hash).toBe('');
        expect(sessionStorage.getItem(INVITATION_STATE_KEY)).toBeNull();
        if (!signedInAlready) {
          await enterCredentials();
          expect(
            screen.queryByRole('button', { name: 'Create an account' }),
          ).toBeNull();
          expect(calls.some(({ path }) => path === '/api/projects')).toBe(
            false,
          );
          fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
        }
        if (approved) {
          await screen.findByRole('heading', { name: 'Available Projects' });
          expect(screen.getByText('Example Project')).toBeTruthy();
        } else {
          await screen.findByRole('button', {
            name: 'Set up browser',
          });
          expect(screen.queryByText('Example Project')).toBeNull();
        }
        expect(calls.some(({ path }) => path === '/api/projects')).toBe(true);
        expect(
          calls.some(
            ({ path }) =>
              path.endsWith('/accept-invitation') ||
              path.endsWith('/pairing/access-request') ||
              path.startsWith('/api/projects/'),
          ),
        ).toBe(false);
        expect(
          calls.every(({ headers }) => !headers.has('authorization')),
        ).toBe(true);
      } finally {
        window.history.replaceState(null, '', previous);
      }
    },
  );

  test('the production page boots under StrictMode with its own query provider', async () => {
    render(
      <StrictMode>
        <AccountEntryPage apiBase={apiBase} />
      </StrictMode>,
    );
    await screen.findByLabelText('Email address');
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(
      calls.every(
        (call) =>
          call.path.startsWith('/api/account-auth') &&
          !call.headers.has('authorization'),
      ),
    ).toBe(true);
  });
  function offerExternalSignIn() {
    provider = {
      ...descriptor,
      externalLogins: [
        {
          id: 'test',
          displayName: 'Example identity',
          startPath: '/oidc/test/begin',
        },
      ],
      endpoints: [
        ...descriptor.endpoints,
        {
          path: '/oidc/test/begin',
          methods: ['POST'],
          operation: 'begin-login',
        },
      ],
    };
  }

  test('opening a Task through external sign-in sends no destination and returns to the same publication', async () => {
    offerExternalSignIn();
    const destination = { projectId: 'p/private', shareId: 'specific' };
    const signInReturn = '1abcdb9f-ed1d-43af-ade1-7ee663920bee';
    // A same-document stand-in lets jsdom observe the real location.assign.
    externalLogin = {
      url: new URL('#provider', window.location.href).href,
      signInReturn,
    };
    const initial = window.location.href;
    try {
      const view = mount({ destination });
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Continue with Example identity',
        }),
      );
      await waitFor(() => expect(window.location.hash).toBe('#provider'));
      const request = calls.find((call) =>
        call.path.endsWith('/oidc/test/begin'),
      );
      expect(request?.body).toEqual({});
      expect(request?.headers.has('x-station-invitation')).toBe(false);
      view.unmount();
      window.history.replaceState(
        null,
        '',
        '/account?signInReturn=' + signInReturn,
      );
      expect(readAccountEntryContinuation().destination).toEqual(destination);
      expect(window.location.hash).toBe('#project=p%2Fprivate&share=specific');
    } finally {
      window.history.replaceState(null, '', initial);
    }
  });

  test('offers configured identity choices without operator credentials and refuses unsafe redirects', async () => {
    offerExternalSignIn();
    mount();
    await screen.findByLabelText('Email address');
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Continue with Example identity',
      }),
    );
    await screen.findByText(
      'The sign-in provider returned an unsupported destination.',
    );
    const request = calls.find((call) =>
      call.path.endsWith('/oidc/test/begin'),
    );
    expect(request?.body).toEqual({});
    expect(request?.headers.get('x-station-invitation')).toBe(invitation);
    expect(request?.headers.has('authorization')).toBe(false);
    expect(screen.getByLabelText('Email address')).toBeTruthy();
  });

  test('a failed provider return explains recovery while keeping the invitation', async () => {
    mount({ invitation, authenticationError: true });
    await screen.findByLabelText('Email address');
    expect(screen.getByRole('alert').textContent).toContain(
      'Sign-in could not be completed',
    );
    expect(
      screen.getByRole('button', { name: 'Create an account' }),
    ).toBeTruthy();
  });

  test('switching account mode keeps the identifier but clears the password and never submits', async () => {
    mount();
    await screen.findByLabelText('Email address');
    await enterCredentials();
    const password = screen.getByLabelText('Password') as HTMLInputElement;
    expect(password.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password.type).toBe('text');
    expect(password.value).toBe('example-test-password');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password.type).toBe('password');
    expect(password.value).toBe('example-test-password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    const create = screen.getByRole('button', { name: 'Create an account' });
    const existing = screen.getByRole('button', { name: 'Existing account' });
    expect(existing.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(create);
    expect(create.getAttribute('aria-pressed')).toBe('true');
    expect(
      (screen.getByLabelText('Email address') as HTMLInputElement).value,
    ).toBe('invitee@example.test');
    expect(password.type).toBe('password');
    expect(password.value).toBe('');
    expect(password.autocomplete).toBe('new-password');
    fireEvent.change(password, { target: { value: 'new-example-password' } });
    fireEvent.click(existing);
    expect(existing.getAttribute('aria-pressed')).toBe('true');
    expect(password.value).toBe('');
    expect(password.autocomplete).toBe('current-password');
    expect(
      calls.some((call) => /sign-(up|in)|accept-invitation/.test(call.path)),
    ).toBe(false);
  });

  test.each([false, true])(
    'username registration signs in once and waits for acceptance (sign-in failure %s)',
    async (fails) => {
      signInFails = fails;
      provider = {
        ...descriptor,
        login: {
          kind: 'username-password',
          signInPath: '/sign-in/username',
          signUpPath: '/sign-up/username',
        },
        endpoints: [
          {
            path: '/sign-in/username',
            methods: ['POST'],
            operation: 'begin-login',
          },
          {
            path: '/sign-up/username',
            methods: ['POST'],
            operation: 'register',
          },
          { path: '/sign-out', methods: ['POST'], operation: 'logout' },
        ],
      };
      mount();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Create an account' }),
      );
      fireEvent.change(screen.getByLabelText('Username'), {
        target: { value: 'collaborator' },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'a local test password' },
      });
      expect(screen.queryByLabelText('Email address')).toBeNull();
      const create = screen.getByRole('button', {
        name: 'Create account and sign in',
      });
      expect(create.textContent).toBe('Create account');
      fireEvent.click(create);
      if (fails) {
        await screen.findByRole('alert');
        expect(
          screen.getByText(
            'Account created. Sign in to accept your invitation.',
          ),
        ).toBeTruthy();
        expect(
          (screen.getByLabelText('Password') as HTMLInputElement).value,
        ).toBe('');
        expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
      } else {
        await screen.findByRole('button', { name: 'Accept invitation' });
      }
      const logins = calls.filter((call) =>
        call.path.endsWith('/sign-in/username'),
      );
      expect(logins).toHaveLength(1);
      expect(logins[0].headers.has('x-station-invitation')).toBe(false);
      expect(logins[0].headers.has('authorization')).toBe(false);
      expect(logins[0].body).toEqual({
        username: 'collaborator',
        password: 'a local test password',
      });
      expect(
        calls.find((call) => call.path.endsWith('/sign-up/username'))?.body,
      ).toEqual({
        username: 'collaborator',
        password: 'a local test password',
      });
      expect(
        calls.some((call) => call.path.endsWith('/accept-invitation')),
      ).toBe(false);
      expect(screen.queryByText('Forgot password?')).toBeNull();
    },
  );

  test.each(['missing', 'different'])(
    'switching accounts keeps the invitation when the verified email is %s',
    async (contact) => {
      recipientEmail = 'invitee@example.test';
      signedIn = true;
      sessionAccount = {
        ...account,
        principal: humanPrincipal('deployment', 'other', 'Other person'),
        contacts:
          contact === 'missing'
            ? []
            : [{ ...account.contacts[0]!, value: 'other@example.test' }],
      };
      mount();
      await screen.findByText(/Switch to an account verified for/);
      expect(screen.getByText('Other person')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Accept invitation' }),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      await screen.findByRole('button', { name: 'Create an account' });
      sessionAccount = {
        ...account,
        contacts: [{ ...account.contacts[0]!, value: 'Invitee@Example.test' }],
      };
      await enterCredentials();
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      const accept = await screen.findByRole('button', {
        name: 'Accept invitation',
      });
      expect(screen.queryByText('Other person')).toBeNull();
      expect(screen.getByText('Invited person')).toBeTruthy();
      expect(
        calls.some((call) => call.path.endsWith('/accept-invitation')),
      ).toBe(false);
      fireEvent.click(accept);
      await screen.findByRole('heading', { name: 'You joined the Project' });
      expect(
        calls.find((call) => call.path.endsWith('/accept-invitation'))?.body,
      ).toEqual({ token: invitation, expectedActor: account.principal.id });
    },
  );

  test('sign-in leaves acceptance explicit and never uses ambient operator credentials', async () => {
    mount();
    await enterCredentials();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const accept = await screen.findByRole('button', {
      name: 'Accept invitation',
    });
    expect(calls.some((call) => call.path.endsWith('/accept-invitation'))).toBe(
      false,
    );
    fireEvent.click(accept);
    await screen.findByRole('heading', { name: 'You joined the Project' });
    expect(
      calls.find((call) => call.path.endsWith('/accept-invitation'))?.body,
    ).toEqual({ token: invitation, expectedActor: account.principal.id });
    expect(
      await screen.findByRole('button', { name: 'Request access' }),
    ).toBeTruthy();
    expect(
      calls.some((call) => call.path.endsWith('/pairing/access-request')),
    ).toBe(false);
    expect(calls.every((call) => !call.headers.has('authorization'))).toBe(
      true,
    );
  });

  test('requests and consumes a fresh account-bound Device after explicit invitation acceptance', async () => {
    pairingMode = 'approve';
    mount();
    await enterCredentials();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Accept invitation' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Request access' }),
    );
    expect((await screen.findByRole('status')).textContent).toMatch(
      /approval|waiting/i,
    );
    expect(screen.getByText('482 913')).toBeTruthy();
    expect(screen.getByText(/only with the Station owner/)).toBeTruthy();
    expect(screen.queryByText('Approve using a terminal')).toBeNull();
    expect(screen.queryByText('Where to approve it')).toBeNull();
    expect(
      await screen.findByRole(
        'button',
        { name: 'All shared Projects' },
        {
          timeout: 5_000,
        },
      ),
    ).toBeTruthy();
    expect(
      (
        await screen.findByRole('region', {
          name: 'Example Project details',
        })
      ).textContent,
    ).toContain('Shared project details');
    deviceReady = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Project' }));
    expect(
      await screen.findByRole('button', {
        name: 'Set up browser',
      }),
    ).toBeTruthy();
    const request = calls.find((call) =>
      call.path.endsWith('/pairing/access-request'),
    );
    const exchange = calls.find((call) =>
      call.path.endsWith('/pairing/exchange'),
    );
    expect(request).toBeDefined();
    expect(exchange).toBeDefined();
    expect(request?.body).toMatchObject({
      requireAccountBinding: true,
      showsMatchNumber: true,
    });
    expect(exchange?.body).toMatchObject({
      clientInstanceId: (request!.body as { clientInstanceId: string })
        .clientInstanceId,
    });
    expect(calls.every((call) => !call.headers.has('authorization'))).toBe(
      true,
    );
  });

  test('an existing account can request an independent browser Device without a new invitation', async () => {
    const getRandomValues = globalThis.crypto.getRandomValues.bind(
      globalThis.crypto,
    );
    vi.stubGlobal('crypto', { getRandomValues });
    pairingMode = 'approve';
    signedIn = true;
    mount({});
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Set up browser',
      }),
    );
    await screen.findByLabelText('Browser name');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      calls.some(({ path }) => path.endsWith('/pairing/access-request')),
    ).toBe(false);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Set up browser' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Request access' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Available Projects' }),
    ).toBeTruthy();
    expect(
      calls.find((call) => call.path.endsWith('/pairing/access-request'))?.body,
    ).toMatchObject({ requireAccountBinding: true });
  });

  test('provider uncertainty offers retry instead of Device approval', async () => {
    signedIn = true;
    projectFailureStatus = 503;
    mount({});
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up browser' })).toBeNull();
  });

  test('keeps denied guest Device approval separate from accepted membership', async () => {
    pairingMode = 'deny';
    signedIn = true;
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Accept invitation' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Request access' }),
    );
    expect(
      await screen.findByText(/declined this access request/, undefined, {
        timeout: 5_000,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'You joined the Project' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', {
        level: 2,
        name: 'Available Projects',
      }),
    ).toBeNull();
  });

  test('refuses a personal Device receipt instead of falling back to host access', async () => {
    pairingMode = 'personal';
    signedIn = true;
    mount({});
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Set up browser',
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Request access' }),
    );
    expect(
      await screen.findByText(
        'This Station did not confirm the signed-in account for Device approval.',
        undefined,
        { timeout: 5_000 },
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', {
        level: 2,
        name: 'Available Projects',
      }),
    ).toBeNull();
    expect(deviceReady).toBe(false);
    expect(calls.some((call) => call.path.endsWith('/pairing/exchange'))).toBe(
      false,
    );
  });

  test('failed sign-in clears the password and does not accept the invitation', async () => {
    signInFails = true;
    mount();
    await enterCredentials();
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((screen.getByLabelText('Password') as HTMLInputElement).type).toBe(
      'password',
    );
    await screen.findByRole('alert');
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Password') as HTMLInputElement).value,
      ).toBe(''),
    );
    expect(calls.some((call) => call.path.endsWith('/accept-invitation'))).toBe(
      false,
    );
    expect(screen.queryByText('You joined the Project')).toBeNull();
  });

  // #2708 A-3b: the account fetcher's validation refusal names each field in
  // its message; the page shows the server's reason, not the schema key.
  test('a sign-in refused by validation reads as its reason, not its field key', async () => {
    signInInvalid = true;
    mount();
    await enterCredentials();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Enter a valid email address.');
    expect(alert.textContent).not.toContain('Validation failed');
    expect(alert.textContent).not.toMatch(/\bemail Enter\b/);
  });

  test('registration sends invitation eligibility separately and waits for email verification', async () => {
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create an account' }),
    );
    fireEvent.change(screen.getByLabelText('Your name'), {
      target: { value: 'Invited person' },
    });
    await enterCredentials();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByText(/Check your email to verify your account/);
    const registration = calls.find((call) =>
      call.path.endsWith('/sign-up/email'),
    );
    expect(registration?.headers.get('x-station-invitation')).toBe(invitation);
    expect(registration?.body).toEqual({
      name: 'Invited person',
      email: 'invitee@example.test',
      password: 'example-test-password',
    });
    expect(calls.some((call) => call.path.endsWith('/accept-invitation'))).toBe(
      false,
    );
  });

  test('an account switch during acceptance requires a fresh decision on the same invitation', async () => {
    signedIn = true;
    mount();
    const accept = await screen.findByRole('button', {
      name: 'Accept invitation',
    });
    sessionAccount = {
      ...account,
      principal: humanPrincipal('deployment', 'other', 'Other person'),
      contacts: [],
    };
    fireEvent.click(accept);
    await screen.findByText(/Your account changed/);
    expect(screen.getByText('Other person')).toBeTruthy();
    expect(screen.queryByText('Invited person')).toBeNull();
    expect(screen.queryByText('You joined the Project')).toBeNull();
    const attempts = () =>
      calls
        .filter((call) => call.path.endsWith('/accept-invitation'))
        .map((call) => call.body);
    expect(attempts()).toEqual([
      { token: invitation, expectedActor: account.principal.id },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await screen.findByRole('heading', { name: 'You joined the Project' });
    expect(attempts()).toEqual([
      { token: invitation, expectedActor: account.principal.id },
      { token: invitation, expectedActor: sessionAccount.principal.id },
    ]);
  });

  test('a sign-out during acceptance returns to sign-in with the invitation intact', async () => {
    signedIn = true;
    mount();
    const accept = await screen.findByRole('button', {
      name: 'Accept invitation',
    });
    signedIn = false;
    fireEvent.click(accept);
    await screen.findByText('Sign in again to accept this invitation.');
    expect(screen.queryByText('Invited person')).toBeNull();
    await enterCredentials();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('button', { name: 'Accept invitation' });
    expect(
      calls.filter((call) => call.path.endsWith('/accept-invitation')),
    ).toHaveLength(1);
  });

  test('refused acceptance retains the invitation for a deliberate retry', async () => {
    signedIn = true;
    joinFails = true;
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Accept invitation' }),
    );
    await screen.findByRole('alert');
    expect(screen.queryByText('You joined the Project')).toBeNull();
    joinFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await screen.findByRole('heading', { name: 'You joined the Project' });
  });

  test('an adapter without standard login UI does not invent a password form', async () => {
    const { login: _login, ...withoutLogin } = descriptor;
    provider = withoutLogin;
    mount({});
    await screen.findByText(/provider uses its own sign-in interface/);
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(calls).toHaveLength(2);
  });

  test('password reset consumes its exact email token and returns to sign-in', async () => {
    mount({ resetToken: 'reset-proof-token-1234567890' });
    fireEvent.change(await screen.findByLabelText('New password'), {
      target: { value: 'new-example-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));
    await screen.findByText(
      'Password updated. Sign in with your new password.',
    );
    expect(
      calls.find((call) => call.path.endsWith('/reset-password'))?.body,
    ).toEqual({
      token: 'reset-proof-token-1234567890',
      newPassword: 'new-example-password',
    });
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(
      '',
    );
  });
});

describe('account sign-out and appearance', () => {
  test('signing out releases the cached account appearance', async () => {
    // The account path has no account boundary; the startup path painted the
    // previous account's appearance from the cache.
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({ version: 1, values: { theme: 'dark' } }),
    );
    localStorage.setItem(
      'station-appearance-v1',
      JSON.stringify({
        version: 1,
        source: 'account',
        theme: 'light',
        colorTheme: 'nord',
        colorThemeFlavor: null,
        colorThemeAccent: null,
      }),
    );
    deviceSettingsStore.reloadFromStorage();
    try {
      expect(deviceSettingsStore.getAppearanceSource()).toBe('cache');
      signedIn = true;
      mount();
      fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
      await waitFor(() =>
        expect(calls.some((call) => call.path.endsWith('/sign-out'))).toBe(
          true,
        ),
      );
      await waitFor(() =>
        expect(deviceSettingsStore.getAppearanceSource()).toBe('device'),
      );
      const { theme, colorTheme } = deviceSettingsStore.getSnapshot();
      expect({ theme, colorTheme }).toEqual({
        theme: 'dark',
        colorTheme: 'station',
      });
    } finally {
      localStorage.clear();
      deviceSettingsStore.reloadFromStorage();
    }
  });
});

describe('member passkeys (#4303)', () => {
  const passkeyProvider = {
    ...descriptor,
    login: {
      kind: 'username-password',
      signInPath: '/sign-in/username',
      signUpPath: '/sign-up/username',
    },
    endpoints: [
      {
        path: '/sign-in/username',
        methods: ['POST'],
        operation: 'begin-login',
      },
      { path: '/sign-up/username', methods: ['POST'], operation: 'register' },
      {
        path: '/reset-password',
        methods: ['POST'],
        operation: 'complete-recovery',
      },
      { path: '/sign-out', methods: ['POST'], operation: 'logout' },
      {
        path: '/passkey/sign-in',
        methods: ['POST'],
        operation: 'passkey-sign-in',
      },
      {
        path: '/passkey/sign-up',
        methods: ['POST'],
        operation: 'passkey-register',
      },
      { path: '/passkey/add', methods: ['POST'], operation: 'passkey-add' },
      {
        path: '/passkey/recover',
        methods: ['POST'],
        operation: 'passkey-recover',
      },
      { path: '/passkey/list', methods: ['POST'], operation: 'passkey-list' },
      {
        path: '/passkey/remove',
        methods: ['POST'],
        operation: 'passkey-remove',
      },
    ],
  };
  const credential = { id: 'credential-1', type: 'public-key' };
  beforeEach(() => {
    provider = passkeyProvider;
    vi.stubGlobal('PublicKeyCredential', class {});
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {},
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'credentials');
  });
  const passkeyCalls = (endpoint: string) =>
    calls.filter((call) => call.path.endsWith(endpoint));

  test.each([true, false])(
    'a verified email invite keeps existing sign-in and skips local registration (provider available %s)',
    async (available) => {
      recipientEmail = 'invitee@example.test';
      provider = {
        ...passkeyProvider,
        externalLogins: [
          {
            id: 'test',
            displayName: 'Example identity',
            startPath: '/oidc/test/begin',
            available,
          },
        ],
        endpoints: [
          ...passkeyProvider.endpoints,
          {
            path: '/oidc/test/begin',
            methods: ['POST'],
            operation: 'begin-login',
          },
        ],
      };
      mount();
      const username = await screen.findByLabelText('Username');
      if (available) {
        const more = screen.getByText('Other sign-in methods');
        const panel = more.closest('details')!;
        expect(panel.open).toBe(false);
        expect(panel.contains(username)).toBe(true);
        fireEvent.click(more);
        expect(panel.open).toBe(true);
      } else {
        expect(screen.queryByText('Other sign-in methods')).toBeNull();
      }
      expect(
        screen.queryByRole('button', { name: 'Create an account' }),
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Sign in with a passkey' }),
      ).toBeTruthy();
      if (available) {
        const external = screen.getByRole('button', {
          name: 'Continue with Example identity',
        });
        expect(
          external.compareDocumentPosition(username) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        fireEvent.click(external);
        await waitFor(() =>
          expect(
            calls
              .find((call) => call.path.endsWith('/oidc/test/begin'))
              ?.headers.get('x-station-invitation'),
          ).toBe(invitation),
        );
      } else {
        expect(
          screen.getByText(/Ask the sender which account to use/),
        ).toBeTruthy();
        expect(
          (
            screen.getByRole('button', {
              name: 'Example identity is unavailable',
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(true);
      }
    },
  );

  test('signs in with a passkey through the declared two-step ceremony', async () => {
    webauthn.startAuthentication.mockResolvedValue(credential);
    mount({});
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in with a passkey' }),
    );
    await screen.findByText('Signed in as');
    expect(webauthn.startAuthentication).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'challenge:/api/account-auth/passkey/sign-in' },
    });
    expect(passkeyCalls('/passkey/sign-in').map((call) => call.body)).toEqual([
      { step: 'options' },
      { step: 'verify', response: credential },
    ]);
    expect(
      passkeyCalls('/passkey/sign-in').some((call) =>
        call.headers.has('authorization'),
      ),
    ).toBe(false);
  });

  test('an invited person creates an account with a passkey: no password, invitation sent at both steps', async () => {
    webauthn.startRegistration.mockResolvedValue(credential);
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create an account' }),
    );
    fireEvent.change(screen.getByLabelText('Username'), {
      target: { value: 'passkey.person' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Create account with a passkey' }),
    );
    await screen.findByRole('button', { name: 'Accept invitation' });
    const sent = passkeyCalls('/passkey/sign-up');
    expect(sent.map((call) => call.body)).toEqual([
      { step: 'options', username: 'passkey.person' },
      { step: 'verify', response: credential },
    ]);
    expect(
      sent.map((call) => call.headers.get('x-station-invitation')),
    ).toEqual([invitation, invitation]);
    expect(calls.some((call) => call.path.endsWith('/sign-up/username'))).toBe(
      false,
    );
    expect(calls.some((call) => call.path.endsWith('/accept-invitation'))).toBe(
      false,
    );
    // Signing out returns to passkey sign-in, not to an orphaned sign-up form.
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(
      await screen.findByRole('button', { name: 'Sign in with a passkey' }),
    ).toBeTruthy();
  });

  test('a passkey registration needs a valid username before any request', async () => {
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create an account' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Create account with a passkey' }),
    );
    await screen.findByText(
      'Choose a username: 3 to 32 letters, digits, dots, dashes or underscores.',
    );
    expect(passkeyCalls('/passkey/sign-up')).toEqual([]);
    expect(webauthn.startRegistration).not.toHaveBeenCalled();
  });

  test('an operator recovery link enrols a passkey with its token and signs in', async () => {
    webauthn.startRegistration.mockResolvedValue(credential);
    mount({ resetToken: 'recovery-proof-token-1234567890' });
    expect(
      await screen.findByRole('heading', { name: 'Recover your account' }),
    ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add a passkey instead' }),
    );
    await screen.findByText('Passkey added. You are signed in.');
    expect(passkeyCalls('/passkey/recover').map((call) => call.body)).toEqual([
      { step: 'options', token: 'recovery-proof-token-1234567890' },
      {
        step: 'verify',
        token: 'recovery-proof-token-1234567890',
        response: credential,
      },
    ]);
    expect(calls.some((call) => call.path.endsWith('/reset-password'))).toBe(
      false,
    );
  });

  test('a cancelled passkey prompt explains itself and creates no session', async () => {
    webauthn.startAuthentication.mockRejectedValue(
      Object.assign(
        new Error('The operation either timed out or was not allowed.'),
        {
          name: 'NotAllowedError',
        },
      ),
    );
    mount({});
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in with a passkey' }),
    );
    await screen.findByText('The passkey request was cancelled or timed out.');
    expect(passkeyCalls('/passkey/sign-in').map((call) => call.body)).toEqual([
      { step: 'options' },
    ]);
    expect(screen.queryByText('Signed in as')).toBeNull();
  });

  test('a browser without WebAuthn is not offered passkeys', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    mount({});
    await screen.findByRole('button', { name: 'Sign in' });
    expect(
      screen.queryByRole('button', { name: 'Sign in with a passkey' }),
    ).toBeNull();
  });

  test('late removal of A preserves the confirmation opened for B after Cancel', async () => {
    signedIn = true;
    passkeys = ['A', 'B', 'C'].map((id) => ({
      id,
      name: `Laptop ${id}`,
      createdAt: '2026-10-01T00:00:00.000Z',
      synced: false,
    }));
    let finishA!: (response: Response) => void;
    removePasskey = (id) => {
      if (id === 'A')
        return new Promise<Response>((resolve) => {
          finishA = resolve;
        });
      passkeys = passkeys.filter((entry) => entry.id !== id);
      return Response.json({ data: {} });
    };
    mount({});
    const rowA = (await screen.findByText('Laptop A')).closest('li')!;
    fireEvent.click(within(rowA).getByRole('button', { name: 'Remove' }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect(passkeyCalls('/passkey/remove')).toEqual([]);
    expect(screen.getByText('Laptop A')).toBeTruthy();

    fireEvent.click(within(rowA).getByRole('button', { name: 'Remove' }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Remove passkey',
      }),
    );
    await waitFor(() =>
      expect(passkeyCalls('/passkey/remove').map((call) => call.body)).toEqual([
        { id: 'A' },
      ]),
    );
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Cancel',
      }),
    );
    fireEvent.click(
      within(screen.getByText('Laptop B').closest('li')!).getByRole('button', {
        name: 'Remove',
      }),
    );
    await screen.findByRole('alertdialog');
    await act(async () => {
      passkeys = passkeys.filter((entry) => entry.id !== 'A');
      finishA(Response.json({ data: {} }));
    });
    await waitFor(() => expect(screen.queryByText('Laptop A')).toBeNull());
    const confirmationB = screen.getByRole('alertdialog');
    expect(screen.getByText('Laptop C')).toBeTruthy();
    fireEvent.click(
      within(confirmationB).getByRole('button', {
        name: 'Remove passkey',
      }),
    );
    await waitFor(() =>
      expect(passkeyCalls('/passkey/remove').map((call) => call.body)).toEqual([
        { id: 'A' },
        { id: 'B' },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText('Laptop B')).toBeNull());
    expect(screen.getByText('Laptop C')).toBeTruthy();
  });

  test('a removal failure keeps its confirmation and retries only that passkey', async () => {
    signedIn = true;
    passkeys = ['A', 'B'].map((id) => ({
      id,
      name: `Laptop ${id}`,
      createdAt: '2026-10-01T00:00:00.000Z',
      synced: false,
    }));
    let attempts = 0;
    removePasskey = (id) => {
      if (++attempts === 1)
        return Response.json(
          {
            error: {
              message: 'Passkey removal unavailable.',
              code: 'account_operation_unavailable',
            },
          },
          { status: 503 },
        );
      passkeys = passkeys.filter((entry) => entry.id !== id);
      return Response.json({ data: {} });
    };
    mount({});
    fireEvent.click(
      within((await screen.findByText('Laptop A')).closest('li')!).getByRole(
        'button',
        { name: 'Remove' },
      ),
    );
    const confirmation = await screen.findByRole('alertdialog');
    fireEvent.click(
      within(confirmation).getByRole('button', {
        name: 'Remove passkey',
      }),
    );
    expect(
      await within(confirmation).findByText('Try again in a moment.'),
    ).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBe(confirmation);
    const retry = within(confirmation).getByRole('button', {
      name: 'Remove passkey',
    });
    expect(retry.hasAttribute('disabled')).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText('Laptop A')).toBeNull());
    expect(screen.getByText('Laptop B')).toBeTruthy();
    expect(await screen.findByText('Passkey removed.')).toBeTruthy();
    expect(passkeyCalls('/passkey/remove').map((call) => call.body)).toEqual([
      { id: 'A' },
      { id: 'A' },
    ]);
  });

  test('a principal-key remount retires an old member removal outcome', async () => {
    signedIn = true;
    passkeys = [
      {
        id: 'A',
        name: 'Old member laptop',
        createdAt: '2026-10-01T00:00:00.000Z',
        synced: false,
      },
    ];
    let finishA!: (response: Response) => void;
    removePasskey = () =>
      new Promise<Response>((resolve) => {
        finishA = resolve;
      });
    mount({});
    fireEvent.click(
      within(
        (await screen.findByText('Old member laptop')).closest('li')!,
      ).getByRole('button', { name: 'Remove' }),
    );
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Remove passkey',
      }),
    );
    await waitFor(() =>
      expect(passkeyCalls('/passkey/remove')).toHaveLength(1),
    );
    await act(async () => {
      sessionAccount = {
        ...account,
        principal: humanPrincipal(
          'deployment',
          'replacement',
          'Replacement member',
        ),
      };
      passkeys = [
        {
          id: 'B',
          name: 'New member laptop',
          createdAt: '2026-10-01T00:00:00.000Z',
          synced: false,
        },
      ];
      await clients[clients.length - 1].invalidateQueries({
        queryKey: ['account', apiBase, 'session'],
      });
    });
    expect(await screen.findByText('Replacement member')).toBeTruthy();
    fireEvent.click(
      within(
        (await screen.findByText('New member laptop')).closest('li')!,
      ).getByRole('button', { name: 'Remove' }),
    );
    const newConfirmation = await screen.findByRole('alertdialog');
    await act(async () => {
      finishA(Response.json({ data: {} }));
    });
    await waitFor(() =>
      expect(clients[clients.length - 1].isMutating()).toBe(0),
    );
    expect(screen.getByRole('alertdialog')).toBe(newConfirmation);
    expect(screen.getByText('New member laptop')).toBeTruthy();
    expect(screen.queryByText('Passkey removed.')).toBeNull();
    expect(passkeyCalls('/passkey/remove').map((call) => call.body)).toEqual([
      { id: 'A' },
    ]);
    fireEvent.click(
      within(newConfirmation).getByRole('button', {
        name: 'Cancel',
      }),
    );
  });

  test('a signed-in member lists, adds and is told why the last passkey stays', async () => {
    signedIn = true;
    passkeys = [
      {
        id: 'passkey-1',
        name: 'Work laptop',
        createdAt: '2026-10-01T00:00:00.000Z',
        synced: true,
      },
    ];
    webauthn.startRegistration.mockResolvedValue(credential);
    mount({});
    await screen.findByText('Work laptop');
    fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
    await screen.findByText('Passkey added.');
    expect(passkeyCalls('/passkey/add').map((call) => call.body)).toEqual([
      { step: 'options' },
      { step: 'verify', response: credential },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove passkey' }),
    );
    await screen.findByText('Keep at least one way to sign in.');
    expect(passkeyCalls('/passkey/remove').map((call) => call.body)).toEqual([
      { id: 'passkey-1' },
    ]);
  });
});
