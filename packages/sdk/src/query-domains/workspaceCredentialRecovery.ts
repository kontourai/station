import type {
  AllowanceRoutingPreference,
  CredentialProfileApplicationProjection,
  CredentialRecoveryGroupProjection,
} from '@kontourai/station-contracts/connection-recovery';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { apiErrorMessage } from '../api-core';
import { envelopeError } from '../client/api-error-message';
import { type ApiRequestScope, authenticatedFetch } from '../client/http';
import {
  captureConnectionReadTarget,
  captureConnectionWriteScope,
  connectionReadTargetKey,
} from '../connection-read-target';
import {
  type MutationOptions,
  type QueryConfig,
  useApiQuery,
} from '../query-core';
export const credentialRecoveryQueryKey = (id: string) =>
  ['connections', 'agent', id, 'credential-recovery'] as const;

export interface CredentialProfileInput {
  id: string;
  ref: string;
  label?: string;
}

export interface CredentialProfileEnrollmentInput {
  id: string;
  ref: string;
  enrolled: boolean;
}

export interface CredentialRecoveryPolicyInput {
  id: string;
  automatic: boolean;
  allowancePreference?: AllowanceRoutingPreference | null;
}

export interface ImportCredentialProfileSnapshotInput {
  id: string;
  ref: string;
  includeCredentials?: boolean;
}

/** Candidate import reports relative entry names only; it never exposes an
 * absolute provider profile directory or credential material. */
export interface ImportCredentialProfileSnapshotResult {
  outcome: 'completed';
  copied: string[];
  skipped: Array<{ path: string; reason: string }>;
  provenanceUpdated: boolean;
}

export interface ApplyCredentialProfileInput {
  id: string;
  ref: string;
  confirmed: true;
  timeoutMs?: number;
}

function invalidateCredentialRecoveryQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
): void {
  queryClient.invalidateQueries({ queryKey: ['connections'] });
  queryClient.invalidateQueries({ queryKey: ['connections', 'runtimes'] });
  queryClient.invalidateQueries({ queryKey: ['connections', id] });
  queryClient.invalidateQueries({ queryKey: credentialRecoveryQueryKey(id) });
}

type RecoveryOptions<Result, Input> = MutationOptions<Result, Input> & {
  requestScope?: ApiRequestScope;
};

function useCredentialRecoveryMutation<
  TResult,
  TVariables extends { id: string },
>(
  request: (
    apiBase: string,
    variables: TVariables,
    requestScope?: ApiRequestScope,
  ) => Promise<Response>,
  failureMessage: string,
  options?: RecoveryOptions<TResult, TVariables>,
) {
  const queryClient = useQueryClient();
  const requestScope = captureConnectionWriteScope(options?.requestScope);
  return useMutation({
    mutationKey: ['credential-recovery', requestScope],
    mutationFn: async (variables: TVariables) => {
      const response = await request(
        requestScope?.apiBase ?? (await _getApiBase()),
        variables,
        requestScope,
      );
      const result = await response.json();
      // Keeps the status and whether anything was stored: a refusal must not
      // look like an answer that got lost.
      if (!result.success)
        throw envelopeError(response, result, failureMessage);
      return result.data as TResult;
    },
    onSuccess: (data, variables) => {
      invalidateCredentialRecoveryQueries(queryClient, variables.id);
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function useCredentialRecoveryQuery(
  id: string | undefined,
  config?: QueryConfig<CredentialRecoveryGroupProjection | null>,
) {
  const target = captureConnectionReadTarget(config?.readTarget);
  return useApiQuery(
    [
      ...credentialRecoveryQueryKey(id ?? ''),
      ...connectionReadTargetKey(target),
    ],
    async (signal) => {
      if (!id) return null;
      const apiBase = target?.targetApiBase ?? (await _getApiBase());
      const response = await authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery`,
        { requestScope: target?.requestScope, signal },
      );
      const result = await response.json();
      if (!result.success) {
        throw new Error(
          apiErrorMessage(result, 'Failed to load credential recovery'),
        );
      }
      return result.data as CredentialRecoveryGroupProjection;
    },
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

export function useUpsertCredentialProfileMutation(
  options?: RecoveryOptions<
    CredentialRecoveryGroupProjection,
    CredentialProfileInput
  >,
) {
  return useCredentialRecoveryMutation<
    CredentialRecoveryGroupProjection,
    CredentialProfileInput
  >(
    (apiBase, { id, ref, label }, requestScope) =>
      authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/profiles`,
        {
          requestScope,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ref,
            ...(label === undefined ? {} : { label }),
          }),
        },
      ),
    'Failed to save credential profile',
    options,
  );
}

export function useDeleteCredentialProfileMutation(
  options?: RecoveryOptions<
    CredentialRecoveryGroupProjection,
    CredentialProfileInput
  >,
) {
  return useCredentialRecoveryMutation<
    CredentialRecoveryGroupProjection,
    CredentialProfileInput
  >(
    (apiBase, { id, ref }, requestScope) =>
      authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/profiles/${encodeURIComponent(ref)}`,
        { method: 'DELETE', requestScope },
      ),
    'Failed to delete credential profile',
    options,
  );
}

export function useSetCredentialProfileEnrollmentMutation(
  options?: RecoveryOptions<
    CredentialRecoveryGroupProjection,
    CredentialProfileEnrollmentInput
  >,
) {
  return useCredentialRecoveryMutation<
    CredentialRecoveryGroupProjection,
    CredentialProfileEnrollmentInput
  >(
    (apiBase, { id, ref, enrolled }, requestScope) =>
      authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/profiles/${encodeURIComponent(ref)}/enrollment`,
        {
          requestScope,
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enrolled }),
        },
      ),
    'Failed to update credential enrollment',
    options,
  );
}

export function useSetCredentialRecoveryAutomaticPolicyMutation(
  options?: RecoveryOptions<
    CredentialRecoveryGroupProjection,
    CredentialRecoveryPolicyInput
  >,
) {
  return useCredentialRecoveryMutation<
    CredentialRecoveryGroupProjection,
    CredentialRecoveryPolicyInput
  >(
    (apiBase, { id, automatic, allowancePreference }, requestScope) =>
      authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/policy`,
        {
          requestScope,
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            automatic,
            ...(allowancePreference === undefined
              ? {}
              : { allowancePreference }),
          }),
        },
      ),
    'Failed to update credential recovery policy',
    options,
  );
}

export function useImportCredentialProfileSnapshotMutation(
  options?: RecoveryOptions<
    ImportCredentialProfileSnapshotResult,
    ImportCredentialProfileSnapshotInput
  >,
) {
  return useCredentialRecoveryMutation<
    ImportCredentialProfileSnapshotResult,
    ImportCredentialProfileSnapshotInput
  >(
    (apiBase, { id, ref, includeCredentials }, requestScope) =>
      authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/profiles/${encodeURIComponent(ref)}/import`,
        {
          requestScope,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            includeCredentials: includeCredentials === true,
          }),
        },
      ),
    'Failed to import credential profile',
    options,
  );
}

export function useApplyCredentialProfileMutation(
  options?: RecoveryOptions<
    CredentialProfileApplicationProjection,
    ApplyCredentialProfileInput
  >,
) {
  return useCredentialRecoveryMutation<
    CredentialProfileApplicationProjection,
    ApplyCredentialProfileInput
  >(
    (apiBase, { id, ref, confirmed, timeoutMs }, requestScope) =>
      authenticatedFetch(
        `${apiBase}/api/connections/agent/${encodeURIComponent(id)}/credential-recovery/profiles/${encodeURIComponent(ref)}/apply`,
        {
          requestScope,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            confirmed,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
          }),
        },
      ),
    'Credential profile application failed',
    options,
  );
}
