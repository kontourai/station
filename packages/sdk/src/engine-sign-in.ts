import type {
  HostAuthLoginRequest,
  HostAuthLoginStart,
} from '@kontourai/station-contracts/engine-credential-provider';
import type {
  EngineSignInView,
  ManagedInstallStateView,
} from '@kontourai/station-contracts/engine-sign-in';
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { z } from 'zod';
import { envelopeError } from './client/api-error-message';
import { type ApiRequestScope, getJson, mutateJson } from './client/http';
import { unlessDeadline } from './client/request-deadline';
import {
  forgetEngineReadiness,
  invalidateEngineReadiness,
} from './server-events';

export type {
  EngineHostAuthStatus,
  HostAuthLoginRequest,
  HostAuthLoginStart,
} from '@kontourai/station-contracts/engine-credential-provider';
export type {
  EngineHostAuthView,
  EngineSignInAttempt,
  EngineSignInMethod,
  EngineSignInStatus,
  EngineSignInView,
  ManagedInstallStateView,
} from '@kontourai/station-contracts/engine-sign-in';

const termsNotice = z
  .object({ provider: z.string(), termsUrl: z.string().url() })
  .strict();
const kind = z.enum(['terminal', 'agent']);
const installStateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('not-installed') }).strict(),
  z
    .object({
      kind: z.literal('installing'),
      startedAt: z.string(),
      receivedBytes: z.number().optional(),
      totalBytes: z.number().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('installed'), version: z.string() }).strict(),
  z
    .object({
      kind: z.literal('failed'),
      reason: z.enum([
        'manifest-digest-mismatch',
        'artifact-digest-mismatch',
        'artifact-size-mismatch',
        'unsafe-entry-name',
        'tree-verification-failed',
        'runtime-refused',
        'download-failed',
        'consent-required',
      ]),
      detail: z.string().optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal('unsupported-platform'), platform: z.string() })
    .strict(),
]);
const hostAuthSchema = z
  .object({
    status: z
      .object({
        owner: z.enum(['station', 'engine']),
        state: z.enum([
          'signed-in',
          'signed-out',
          'refresh-rejected',
          'unknown',
        ]),
        identity: z
          .object({
            kind: z.enum([
              'builder-id',
              'identity-center',
              'external-idp',
              'social',
            ]),
            provider: z.string().optional(),
            startUrl: z.string().optional(),
            region: z.string().optional(),
          })
          .strict()
          .optional(),
        accessExpiresAt: z.string().optional(),
        lastIssuedAt: z.string().optional(),
        issueCount24h: z.number().optional(),
      })
      .strict()
      .optional(),
    identities: z.array(z.enum(['builder-id', 'identity-center', 'social'])),
    socialSignIn: z.literal('needs-browser-on-host').optional(),
    policy: z.enum(['allowed', 'off']),
    install: z
      .object({
        installId: z.string(),
        version: z.string(),
        state: installStateSchema,
        number: z.string().optional(),
        other: z.string().optional(),
      })
      .strict()
      .optional(),
    allowed: z.object({ install: z.boolean() }).strict(),
  })
  .strict();
const hostAuthLoginSchema = z
  .object({
    kind: z.enum(['kiro.oidc-access-token', 'openai.chatgpt-auth-tokens']),
    phase: z.enum([
      'starting',
      'awaiting-approval',
      'verifying',
      'completed',
      'failed',
      'cancelled',
    ]),
    startedAt: z.string(),
    expiresAt: z.string(),
    verificationUri: z.string().url().optional(),
    userCode: z.string().optional(),
    authorizationUrl: z.string().url().optional(),
    reason: z.string().optional(),
    failure: z.enum(['refused', 'expired', 'unavailable']).optional(),
  })
  .strict();
const signInViewSchema = z
  .object({
    connectionId: z.string(),
    engineName: z.string(),
    status: z
      .object({
        state: z.enum(['authenticated', 'unauthenticated', 'unknown']),
        source: z.enum([
          'status-command',
          'refusal',
          'sign-in',
          'station-vault',
          'none',
        ]),
        observedAt: z.string().optional(),
        checkable: z.boolean(),
      })
      .strict(),
    signInHint: z.string().optional(),
    methods: z
      .array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            description: z.string().optional(),
            kind,
            operation: z.literal('sign-out').optional(),
            accountName: z.string().optional(),
            termsNotice: termsNotice.optional(),
          })
          .strict(),
      )
      .optional(),
    methodsObservedAt: z.string().optional(),
    methodsError: z.string().optional(),
    credentials: z.array(
      z.object({ name: z.string(), configured: z.boolean() }).strict(),
    ),
    termsNotice: termsNotice.optional(),
    allowed: z.object({ signIn: z.boolean(), terminal: z.boolean() }).strict(),
    hostAuth: hostAuthSchema.optional(),
  })
  .strict();
const attemptSchema = z
  .object({
    id: z.string(),
    methodId: z.string(),
    kind,
    operation: z.literal('sign-out').optional(),
    state: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'timed-out']),
    startedAt: z.string(),
    terminal: z
      .object({
        projectSlug: z.string(),
        terminalId: z.string(),
        // Hosts with the terminal socket name the scope to attach under.
        projectId: z.string().optional(),
        bindingKey: z.string().optional(),
      })
      .strict()
      .optional(),
    links: z.array(z.string().url()).optional(),
    message: z.string().optional(),
  })
  .strict();

function base(scope: ApiRequestScope, connectionId: string): string {
  return `${scope.apiBase}/acp/connections/${encodeURIComponent(connectionId)}`;
}

async function readBody(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(unlessDeadline(() => null));
  if (
    !response.ok ||
    !body ||
    typeof body !== 'object' ||
    !('success' in body) ||
    body.success !== true
  )
    throw envelopeError(
      response,
      body,
      'This Station could not complete the sign-in request.',
    );
  return 'data' in body ? body.data : null;
}

function viewKey(scope: ApiRequestScope, connectionId: string) {
  return [
    'engine-sign-in',
    scope.apiBase,
    scope.authorityKey,
    connectionId,
    'view',
  ];
}
function attemptKey(scope: ApiRequestScope, connectionId: string) {
  return [
    'engine-sign-in',
    scope.apiBase,
    scope.authorityKey,
    connectionId,
    'attempt',
  ];
}

// An attempt can finish while an earlier read or manual check is in flight.
// Give both the waiting caller and the cache the replacement in that case.
function keepNewerAnswer<T>(client: QueryClient, key: string[]) {
  const before = client.getQueryData<T>(key);
  return (answer: T) => {
    const current = client.getQueryData<T>(key);
    return current !== undefined && current !== before ? current : answer;
  };
}

function publishCompletion(
  client: QueryClient,
  scope: ApiRequestScope,
  connectionId: string,
  attempt: z.infer<typeof attemptSchema>,
) {
  const signedOut = attempt.operation === 'sign-out';
  client.setQueryData<EngineSignInView>(
    viewKey(scope, connectionId),
    (view) =>
      view && {
        ...view,
        status: {
          state: signedOut ? 'unauthenticated' : 'authenticated',
          source: signedOut ? 'status-command' : 'sign-in',
          checkable: view.status.checkable,
        },
      },
  );
}

export function useEngineSignInQuery(
  connectionId: string,
  scope: ApiRequestScope,
  enabled: boolean,
) {
  const client = useQueryClient();
  const key = viewKey(scope, connectionId);
  return useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const latest = keepNewerAnswer<EngineSignInView>(client, key);
      return latest(
        signInViewSchema.parse(
          await readBody(
            await getJson(`${base(scope, connectionId)}/sign-in`, {
              requestScope: scope,
              signal,
            }),
          ),
        ) as EngineSignInView,
      );
    },
    enabled,
    staleTime: 15000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    // A managed install reports its progress through the view, and so does
    // the end of another installation that this one waits for.
    refetchInterval: (query) => {
      const install = query.state.data?.hostAuth?.install;
      return install?.state.kind === 'installing' || install?.other
        ? 1500
        : false;
    },
  });
}

/** Re-runs the status command and the sign-in handshake. */
export function useEngineSignInCheckMutation(
  connectionId: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const key = viewKey(scope, connectionId);
      const latest = keepNewerAnswer<EngineSignInView>(client, key);
      const view = latest(
        signInViewSchema.parse(
          await readBody(
            await mutateJson(
              `${base(scope, connectionId)}/sign-in/check`,
              'POST',
              { requestScope: scope },
              {},
            ),
          ),
        ) as EngineSignInView,
      );
      client.setQueryData(key, view);
      return view;
    },
    onSuccess: (view) => {
      if (view.status.state === 'authenticated')
        invalidateEngineReadiness(client);
    },
    retry: false,
  });
}

/**
 * The engine's current sign-in attempt. It is read once whenever `enabled`,
 * and re-read every two seconds while it runs only when `poll` is true: an
 * engine that is turned off keeps its one read and stops asking.
 */
export function useEngineSignInAttemptQuery(
  connectionId: string,
  scope: ApiRequestScope,
  enabled: boolean,
  poll = true,
) {
  const client = useQueryClient();
  return useQuery({
    queryKey: attemptKey(scope, connectionId),
    queryFn: async ({ signal }) => {
      const key = attemptKey(scope, connectionId);
      const latest = keepNewerAnswer<z.infer<typeof attemptSchema> | null>(
        client,
        key,
      );
      const data = await readBody(
        await getJson(`${base(scope, connectionId)}/sign-in/attempt`, {
          requestScope: scope,
          signal,
        }),
      );
      const attempt = latest(data === null ? null : attemptSchema.parse(data));
      const before = client.getQueryData<z.infer<typeof attemptSchema> | null>(
        key,
      );
      // A finished attempt first seen on mount is history. Only a transition
      // we observed can replace the engine's current status.
      if (
        !signal.aborted &&
        attempt?.state === 'succeeded' &&
        before?.state === 'running' &&
        before.id === attempt.id
      )
        publishCompletion(client, scope, connectionId, attempt);
      // A sign-in that finished here emits no engine status event, so this
      // client re-reads readiness itself; the default for new chats waits on
      // it (#5401).
      if (attempt?.state === 'succeeded' && before?.state !== 'succeeded') {
        if (attempt.operation === 'sign-out')
          forgetEngineReadiness(client, connectionId);
        else invalidateEngineReadiness(client);
      }
      return attempt;
    },
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      poll && query.state.data?.state === 'running' ? 2000 : false,
  });
}

export function useEngineSignInMutation(
  connectionId: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (
      action:
        | { kind: 'start' | 'sign-out'; methodId: string }
        | { kind: 'cancel' },
    ) => {
      const data = await readBody(
        await mutateJson(
          `${base(scope, connectionId)}/sign-in/${action.kind === 'cancel' ? 'attempt' : 'start'}`,
          action.kind === 'cancel' ? 'DELETE' : 'POST',
          { requestScope: scope },
          action.kind === 'cancel'
            ? undefined
            : {
                methodId: action.methodId,
                ...(action.kind === 'sign-out'
                  ? { confirmedSignOut: true }
                  : {}),
              },
        ),
      );
      return data === null ? null : attemptSchema.parse(data);
    },
    onSuccess: (attempt, action) => {
      if (action.kind !== 'cancel' && attempt?.state === 'succeeded')
        publishCompletion(client, scope, connectionId, attempt);
      client.setQueryData(attemptKey(scope, connectionId), attempt);
    },
    // Another window may have one running: then its link and "Cancel" are here.
    onError: () =>
      client.invalidateQueries({
        queryKey: attemptKey(scope, connectionId),
      }),
    retry: false,
    gcTime: 0,
  });
}

/** Sets (value) or clears (null) one engine key. The value is never read back. */
export function useEngineCredentialMutation(
  connectionId: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { name: string; value: string | null }) =>
      signInViewSchema.parse(
        await readBody(
          await mutateJson(
            `${base(scope, connectionId)}/credentials/${encodeURIComponent(input.name)}`,
            input.value === null ? 'DELETE' : 'PUT',
            { requestScope: scope },
            input.value === null ? undefined : { value: input.value },
          ),
        ),
      ) as EngineSignInView,
    onSuccess: (view) => {
      client.setQueryData(viewKey(scope, connectionId), view);
      forgetEngineReadiness(client, connectionId);
    },
    retry: false,
    gcTime: 0,
  });
}

function hostAuthLoginKey(scope: ApiRequestScope, connectionId: string) {
  return [
    'engine-sign-in',
    scope.apiBase,
    scope.authorityKey,
    connectionId,
    'host-auth-login',
  ];
}

const HOST_AUTH_LOGIN_RUNNING = new Set([
  'starting',
  'awaiting-approval',
  'verifying',
]);

/** A Station-run sign-in for an engine Station signs in itself. Carries the device code. */
export function useEngineHostAuthLoginQuery(
  connectionId: string,
  scope: ApiRequestScope,
  enabled: boolean,
) {
  const client = useQueryClient();
  return useQuery({
    queryKey: hostAuthLoginKey(scope, connectionId),
    queryFn: async ({ signal }) => {
      const data = await readBody(
        await getJson(`${base(scope, connectionId)}/host-auth/login`, {
          requestScope: scope,
          signal,
        }),
      );
      const login =
        data === null
          ? null
          : (hostAuthLoginSchema.parse(data) as HostAuthLoginStart);
      const before = client.getQueryData<HostAuthLoginStart | null>(
        hostAuthLoginKey(scope, connectionId),
      );
      if (login?.phase === 'completed' && before?.phase !== 'completed')
        invalidateEngineReadiness(client);
      return login;
    },
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data && HOST_AUTH_LOGIN_RUNNING.has(query.state.data.phase)
        ? 2000
        : false,
  });
}

export function useEngineHostAuthLoginMutation(
  connectionId: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (
      action:
        | { kind: 'start'; request: HostAuthLoginRequest }
        | { kind: 'cancel' },
    ) => {
      const data = await readBody(
        await mutateJson(
          `${base(scope, connectionId)}/host-auth/login`,
          action.kind === 'start' ? 'POST' : 'DELETE',
          { requestScope: scope },
          action.kind === 'start' ? action.request : undefined,
        ),
      );
      return data === null
        ? null
        : (hostAuthLoginSchema.parse(data) as HostAuthLoginStart);
    },
    onSuccess: (login) =>
      client.setQueryData(hostAuthLoginKey(scope, connectionId), login),
    retry: false,
    gcTime: 0,
  });
}

/** Removes Station's own sign-in for this engine. */
export function useEngineHostAuthSignOutMutation(
  connectionId: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      signInViewSchema.parse(
        await readBody(
          await mutateJson(
            `${base(scope, connectionId)}/host-auth/sign-out`,
            'POST',
            { requestScope: scope },
            {},
          ),
        ),
      ) as EngineSignInView,
    onSuccess: (view) => {
      client.setQueryData(viewKey(scope, connectionId), view);
      forgetEngineReadiness(client, connectionId);
    },
    retry: false,
    gcTime: 0,
  });
}

/**
 * Installs a managed engine. `consent` is the literal `true` a person gave,
 * and `number` the one of the view they saw.
 */
export function useManagedEngineInstallMutation(
  connectionId: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { consent: true; number: string | undefined }) =>
      installStateSchema.parse(
        await readBody(
          await mutateJson(
            `${base(scope, connectionId)}/managed-install`,
            'POST',
            { requestScope: scope },
            input,
          ),
        ),
      ) as ManagedInstallStateView,
    // Refused as well: how it stands by now is in the view.
    onSettled: () =>
      void client.invalidateQueries({
        queryKey: viewKey(scope, connectionId),
      }),
    retry: false,
    gcTime: 0,
  });
}
