import { useMutation, useQuery } from '@tanstack/react-query';
import { z } from 'zod';

const authState = z.enum(['authenticated', 'unauthenticated', 'unknown']);
const engineAccountEngine = z.enum(['claude', 'codex', 'muse']);
const engineAccountsSchema = z
  .object({
    engine: engineAccountEngine,
    activeProfileRef: z.string().nullable(),
    allowed: z.object({ signIn: z.boolean() }).strict().optional(),
    accounts: z.array(
      z
        .object({
          ref: z.string().nullable(),
          label: z.string(),
          authState,
          login: z.enum(['device-code', 'browser-code', 'unavailable']),
          terminalSignIn: z.boolean().optional(),
          signInUnavailable: z
            .enum(['own-folder', 'connect-through', 'connection-key'])
            .optional(),
          signInAllowed: z.boolean().optional(),
          signInExpired: z.boolean().optional(),
          namespace: z.string().optional(),
          providerAllowance: z
            .object({
              accountKey: z.string().regex(/^[a-f0-9]{64}$/),
              provider: z.enum(['Anthropic', 'OpenAI']),
              notice: z.string(),
              noticeRevision: z.string(),
              enabled: z.boolean(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    ),
  })
  .strict();
const providerMoneySchema = z
  .object({
    amountMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/),
    exponent: z.number().int().min(0).max(6),
  })
  .strict();
const usageMetadataSchema = z
  .object({
    identity: z
      .object({
        email: z.string().optional(),
        accountId: z.string().optional(),
        userId: z.string().optional(),
      })
      .strict()
      .optional(),
    credits: z
      .object({
        available: z.boolean().optional(),
        unlimited: z.boolean().optional(),
        balance: z.number().nonnegative().optional(),
        overageLimitReached: z.boolean().optional(),
        approximateLocalMessages: z
          .array(z.number().nonnegative())
          .length(2)
          .optional(),
        approximateCloudMessages: z
          .array(z.number().nonnegative())
          .length(2)
          .optional(),
      })
      .strict()
      .optional(),
    extraUsage: z
      .object({
        enabled: z.boolean().optional(),
        used: z.number().nonnegative().optional(),
        monthlyLimit: z.number().nonnegative().optional(),
        usedPercent: z.number().nonnegative().optional(),
        limitReached: z.boolean().optional(),
        userDisabled: z.boolean().optional(),
        everEnabled: z.boolean().optional(),
        currency: z.string().optional(),
        decimalPlaces: z.number().int().min(0).max(6).optional(),
        disabledReason: z.string().optional(),
      })
      .strict()
      .optional(),
    spending: z
      .object({
        used: providerMoneySchema.optional(),
        limit: providerMoneySchema.optional(),
        balance: providerMoneySchema.optional(),
        cap: providerMoneySchema.optional(),
        usedPercent: z.number().nonnegative().optional(),
        severity: z.string().optional(),
        enabled: z.boolean().optional(),
        disabledReason: z.string().optional(),
        disclaimer: z.string().optional(),
        canPurchaseCredits: z.boolean().optional(),
        canToggle: z.boolean().optional(),
      })
      .strict()
      .optional(),
    limitDetails: z
      .array(
        z
          .object({
            kind: z.string().optional(),
            group: z.string().optional(),
            usedPercent: z.number().nonnegative().optional(),
            severity: z.string().optional(),
            resetsAt: z.string().optional(),
            active: z.boolean().optional(),
            model: z.string().optional(),
            modelId: z.string().optional(),
            surface: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    weeklyBreakdown: z
      .object({
        asOf: z.string().optional(),
        windowStartedAt: z.string().optional(),
        rows: z.array(
          z
            .object({
              key: z.string(),
              label: z.string(),
              usedPercent: z.number().nonnegative().optional(),
            })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    memberDashboardAvailable: z.boolean().optional(),
    resetCredits: z
      .object({
        available: z.number().nonnegative().optional(),
        applicable: z.number().nonnegative().optional(),
      })
      .strict()
      .optional(),
    models: z
      .array(
        z
          .object({
            id: z.string(),
            available: z.boolean().optional(),
            availableAt: z.string().optional(),
            creditsWouldEnable: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    capture: z
      .object({
        source: z.enum(['claude-oauth-usage', 'codex-wham-usage']),
        credentialStorage: z.enum(['secure-store', 'file']).optional(),
        unhandledFields: z.array(z.string()),
        excludedFields: z.array(z.string()),
        truncated: z.boolean(),
      })
      .strict(),
  })
  .strict();
const usageHistorySchema = z
  .object({
    status: z.enum(['ok', 'unavailable']),
    retentionDays: z.number().int().positive(),
    observations: z
      .array(
        z
          .object({
            fetchedAt: z.string().datetime({ offset: true }),
            status: z.enum(['ok', 'unknown']),
            windows: z
              .array(
                z
                  .object({
                    id: z.string(),
                    label: z.string(),
                    usedPercent: z.number().min(0).max(100),
                    resetsAt: z.string().optional(),
                    durationSeconds: z.number().positive().optional(),
                  })
                  .strict(),
              )
              .max(32),
          })
          .strict(),
      )
      .max(720),
  })
  .strict();
const engineAccountUsageSchema = z.union([
  z
    .object({
      status: z.literal('ok'),
      fetchedAt: z.string(),
      planLabel: z.string().optional(),
      windows: z.array(
        z
          .object({
            id: z.string(),
            label: z.string(),
            usedPercent: z.number().min(0).max(100),
            scope: z.literal('account').optional(),
            resetsAt: z.string().optional(),
            durationSeconds: z.number().positive().optional(),
            resetAfterSeconds: z.number().nonnegative().optional(),
            meteredFeature: z.string().optional(),
            allowed: z.boolean().optional(),
            limitReached: z.boolean().optional(),
            model: z.string().optional(),
          })
          .strict(),
      ),
      exhausted: z.boolean(),
      metadata: usageMetadataSchema.optional(),
      history: usageHistorySchema.optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal('unknown'),
      fetchedAt: z.string(),
      planLabel: z.string().optional(),
      reason: z.string(),
      metadata: usageMetadataSchema.optional(),
      history: usageHistorySchema.optional(),
    })
    .strict(),
]);
const engineAccountLoginSchema = z
  .object({
    engine: engineAccountEngine,
    mechanism: z.enum(['browser-code', 'device-code']),
    phase: z.enum([
      'starting',
      'awaiting-approval',
      'awaiting-code',
      'verifying',
      'completed',
      'failed',
      'cancelled',
    ]),
    startedAt: z.string(),
    expiresAt: z.string(),
    verificationUri: z.string().optional(),
    userCode: z.string().optional(),
    reason: z.string().optional(),
  })
  .strict();

import { fetchUsageRollup } from './client/analytics';
import { type ApiRequestScope, getJson, mutateJson } from './client/http';

export type {
  EngineAccount,
  EngineAccountLogin,
  EngineAccounts,
  EngineAccountUsage,
} from '@kontourai/station-contracts/engine-accounts';

/**
 * An account read the server answered with an HTTP refusal or failure. The
 * status survives the read, so a caller can tell "this person may not see
 * accounts" (401 and 403) from "the service failed".
 */
export class EngineAccountRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('This Station could not complete the account request.');
    this.name = 'EngineAccountRequestError';
    this.status = status;
  }
}

function path(
  id: string,
  leaf: string,
  ref: string | null,
  attemptId?: string,
) {
  const query = [
    ...(ref === null ? [] : [`profileRef=${encodeURIComponent(ref)}`]),
    ...(attemptId ? [`attemptId=${encodeURIComponent(attemptId)}`] : []),
  ].join('&');
  return `/api/connections/agent/${encodeURIComponent(id)}/${leaf}${query ? `?${query}` : ''}`;
}
async function readData(
  scope: ApiRequestScope,
  route: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await getJson(`${scope.apiBase}${route}`, {
    requestScope: scope,
    signal,
  });
  if (!response.ok) throw new EngineAccountRequestError(response.status);
  const body: unknown = await response.json();
  if (
    !body ||
    typeof body !== 'object' ||
    !('success' in body) ||
    body.success !== true ||
    !('data' in body)
  )
    throw new Error('This Station could not complete the account request.');
  return body.data;
}
function key(
  scope: ApiRequestScope,
  id: string,
  kind: string,
  ref: string | null,
) {
  return ['engine-accounts', scope.apiBase, scope.authorityKey, id, kind, ref];
}
const queryPolicy = {
  staleTime: 30000,
  gcTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
} as const;
/**
 * Read an engine's accounts now, with no cache: the answer a caller acts on at
 * one moment (a start that is about to be sent), not the one a screen shows.
 */
export async function fetchEngineAccounts(
  id: string,
  scope: ApiRequestScope,
  signal?: AbortSignal,
) {
  return engineAccountsSchema.parse(
    // Asks for the sign-in fields; an older Station ignores the query and
    // answers the shape it always did.
    await readData(
      scope,
      // `expired` on its own: a Station that doesn't know it ignores it.
      `${path(id, 'accounts', null)}?fields=sign-in&expired`,
      signal,
    ),
  );
}
/** The accounts read as query options, so a hook can run several at once. */
export function engineAccountsQueryOptions(
  id: string,
  scope: ApiRequestScope,
  enabled: boolean,
  options: {
    /**
     * A name for this reader's own read: it shares no cache entry with any
     * other, so a successful result is always a read that completed after
     * this reader started, never one another view cached earlier.
     */
    own?: string;
  } = {},
) {
  return {
    queryKey: options.own
      ? [...key(scope, id, 'accounts', null), options.own]
      : key(scope, id, 'accounts', null),
    queryFn: async ({ signal }: { signal?: AbortSignal }) =>
      fetchEngineAccounts(id, scope, signal),
    enabled,
    ...queryPolicy,
  };
}
export function useEngineAccountsQuery(
  id: string,
  scope: ApiRequestScope,
  enabled: boolean,
  options: { own?: string } = {},
) {
  return useQuery(engineAccountsQueryOptions(id, scope, enabled, options));
}
export function engineAccountUsageQueryOptions(
  id: string,
  ref: string | null,
  scope: ApiRequestScope,
  enabled: boolean,
) {
  return {
    queryKey: key(scope, id, 'limits', ref),
    queryFn: async ({ signal }: { signal?: AbortSignal }) =>
      engineAccountUsageSchema.parse(
        await readData(
          scope,
          `${path(id, 'account-usage', ref)}${ref === null ? '?' : '&'}fields=window-scope`,
          signal,
        ),
      ),
    enabled,
    ...queryPolicy,
    refetchInterval: 60000,
  };
}
export function useEngineAccountUsageQuery(
  id: string,
  ref: string | null,
  scope: ApiRequestScope,
  enabled: boolean,
) {
  return useQuery(engineAccountUsageQueryOptions(id, ref, scope, enabled));
}
export function useEngineAccountLoginQuery(
  id: string,
  ref: string | null,
  scope: ApiRequestScope,
  enabled: boolean,
) {
  return useQuery({
    queryKey: key(scope, id, 'login', ref),
    queryFn: async ({ signal }) => {
      const data = await readData(
        scope,
        path(id, 'account-login', ref),
        signal,
      );
      if (!data || typeof data !== 'object' || !('login' in data))
        throw new Error('Sign-in status is unavailable.');
      return data.login === null
        ? null
        : engineAccountLoginSchema.parse(data.login);
    },
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data &&
      ['starting', 'awaiting-code', 'awaiting-approval', 'verifying'].includes(
        query.state.data.phase,
      )
        ? 2000
        : false,
  });
}
const LIVE_PHASES = [
  'starting',
  'awaiting-code',
  'awaiting-approval',
  'verifying',
];
/**
 * Whose a login is, as the server answers a read that names an attempt:
 * `yours` (the attempt this caller sent), `other` (a sign-in somebody else
 * started is running on that account: shown as running, never adopted) or
 * `none`. A server that predates attempt ids says nothing, which reads as none.
 */
type EngineAccountAttemptOwner = 'yours' | 'other' | 'none';
interface EngineAccountAttempt {
  login: z.infer<typeof engineAccountLoginSchema> | null;
  attempt: EngineAccountAttemptOwner;
}
function readAttempt(data: unknown): EngineAccountAttempt {
  if (!data || typeof data !== 'object' || !('login' in data))
    throw new Error('Sign-in status is unavailable.');
  const attempt =
    'attempt' in data &&
    (data.attempt === 'yours' ||
      data.attempt === 'other' ||
      data.attempt === 'none')
      ? data.attempt
      : 'none';
  return {
    login:
      data.login === null ? null : engineAccountLoginSchema.parse(data.login),
    attempt,
  };
}
/**
 * One attempt's own sign-in, by the id its sheet sent. The status of a login on
 * the account that is not this attempt's is reported as `other`, not as the
 * attempt's own.
 */
export function useEngineAccountAttemptQuery(
  id: string,
  scope: ApiRequestScope,
  attemptId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      'engine-accounts',
      scope.apiBase,
      scope.authorityKey,
      id,
      'attempt',
      attemptId,
    ],
    queryFn: async ({ signal }) =>
      readAttempt(
        await readData(
          scope,
          path(id, 'account-login', null, attemptId),
          signal,
        ),
      ),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.login &&
      LIVE_PHASES.includes(query.state.data.login.phase)
        ? 2000
        : false,
  });
}
export function useProviderAllowanceMutation(scope: ApiRequestScope) {
  return useMutation({
    mutationFn: async ({
      accountKey,
      noticeRevision,
    }: {
      accountKey: string;
      noticeRevision: string | null;
    }) => {
      const response = await mutateJson(
        `${scope.apiBase}/config/app`,
        'PUT',
        { requestScope: scope },
        { providerAllowanceReceipts: { [accountKey]: noticeRevision } },
      );
      const body: unknown = await response.json();
      if (
        !response.ok ||
        !body ||
        typeof body !== 'object' ||
        !('success' in body) ||
        body.success !== true
      )
        throw new Error('Provider allowance permission could not be saved.');
    },
    retry: false,
  });
}

export function useEngineAccountLoginMutation(
  id: string,
  ref: string | null,
  scope: ApiRequestScope,
) {
  return useMutation({
    mutationFn: async (
      action: // `attemptId` names one attempt of the sheet that made it: a cancel
      // by id is effective even before the start has registered anything, and
      // never stops a newer attempt on the same account.
        | { kind: 'start'; attemptId?: string; namespace?: string }
        | { kind: 'code'; code: string; attemptId?: string }
        | { kind: 'cancel'; attemptId?: string },
    ): Promise<EngineAccountAttempt> => {
      const response = await mutateJson(
        `${scope.apiBase}${path(id, 'account-login', ref, action.kind === 'cancel' ? action.attemptId : undefined)}`,
        action.kind === 'cancel' ? 'DELETE' : 'POST',
        { requestScope: scope },
        action.kind === 'code'
          ? {
              code: action.code,
              ...(action.attemptId ? { attemptId: action.attemptId } : {}),
            }
          : action.kind === 'start' && action.attemptId
            ? {
                attemptId: action.attemptId,
                ...(action.namespace ? { namespace: action.namespace } : {}),
              }
            : {},
      );
      const body: unknown = await response.json();
      if (
        !response.ok ||
        !body ||
        typeof body !== 'object' ||
        !('success' in body) ||
        body.success !== true
      ) {
        const failure = new Error(
          body &&
            typeof body === 'object' &&
            'error' in body &&
            typeof body.error === 'string'
            ? body.error
            : 'Sign-in could not complete. Check its status before trying again.',
        );
        // The server's stable code, when it sent one, so a caller can tell a
        // namespace that moved from any other refusal.
        if (
          body &&
          typeof body === 'object' &&
          'code' in body &&
          typeof body.code === 'string'
        )
          Object.assign(failure, { code: body.code });
        throw failure;
      }
      return readAttempt('data' in body ? body.data : { login: null });
    },
    retry: false,
    gcTime: 0,
  });
}
export function useCreateEngineAccountMutation(
  id: string,
  scope: ApiRequestScope,
) {
  return useMutation({
    mutationFn: async (profile: { ref: string; label: string }) => {
      const result = await mutateJson(
        `${scope.apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/profiles`,
        'POST',
        { requestScope: scope },
        profile,
      );
      if (!result.ok) throw new Error('The account could not be added.');
      return profile;
    },
    retry: false,
  });
}
export function useEngineActivityQuery(
  engine: string,
  days: 7 | 30,
  scope: ApiRequestScope,
  enabled: boolean,
  credentialProfileRef?: string | null,
) {
  return useQuery({
    queryKey: [
      'engine-activity',
      scope.apiBase,
      scope.authorityKey,
      engine,
      days,
      credentialProfileRef,
    ],
    queryFn: async ({ signal }) => {
      const response = await fetchUsageRollup(
        scope.apiBase,
        {
          days,
          provider: engine,
          credentialProfileRef,
          localOnly: true,
          groupBy: 'day',
          pageSize: 100,
        },
        { requestScope: scope, signal },
      );
      if (!response.success || !response.data)
        throw new Error('Engine activity could not be loaded.');
      return response.data;
    },
    enabled,
    ...queryPolicy,
  });
}
