import type {
  RepositoryAcquisition,
  RepositoryAcquisitionRequest,
} from '@kontourai/station-contracts/project';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../utils/errorText';

type HostScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

function retainedId(key: string) {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

/**
 * A refusal the server answers before recording anything leaves no operation
 * to read or poll, so its reason belongs beside the URL instead. A 400 names
 * the rule the source broke. A 403 is the route's operator check only when it
 * carries the route's code; the runtime also answers 403 for origin, device
 * scope and sign-in, so any other 403 gets copy that is true for all of them.
 * A 503 can follow a started attempt, so it keeps the operation to inspect.
 */
function refusalBeforeRecording(error: unknown) {
  if (!(error instanceof StationHttpError)) return '';
  if (error.status === 400) return userFacingErrorMessage(error);
  if (error.status !== 403) return '';
  return error.code === 'repository_operator_required'
    ? "Cloning uses this Station's Git credentials, so only its operator can do it."
    : "Station refused this request from this device. Sign in again or check this device's access.";
}

/**
 * One clone of a repository onto the Station: its retained operation id, the
 * requests that start, cancel, retry and reuse it, and the recorded result.
 * The forms that ask for a source own the source fields; this owns the
 * operation, so the Project settings form and New Project clone the same way.
 */
export function useRepositoryAcquisition({
  scope,
  onRestoreSource,
}: {
  scope: HostScope;
  /** A recorded failed clone returns the person to the form with its source. */
  onRestoreSource: (request: RepositoryAcquisitionRequest) => void;
}) {
  const storageKey = JSON.stringify([
    'repository-acquisition',
    scope.apiBase,
    scope.draftRecoveryKey,
  ]);
  const [requestId, setRequestId] = useState(() => retainedId(storageKey));
  const [storageError, setStorageError] = useState(false);
  const [sourceFailure, setSourceFailure] = useState('');
  // The recorded clone that failed, kept after its operation is forgotten so
  // a form can still show which operation it was.
  const [failedRecord, setFailedRecord] =
    useState<RepositoryAcquisition | null>(null);
  const lastRequest = useRef<RepositoryAcquisitionRequest | null>(null);
  const client = useQueryClient();
  const key = [
    'repository-acquisition',
    scope.apiBase,
    scope.authorityKey,
    requestId,
  ];
  const forgetOperation = useCallback(() => {
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      setStorageError(true);
    }
    setRequestId('');
  }, [storageKey]);
  const acquire = useMutation({
    retry: false,
    mutationFn: async (input: {
      request: RepositoryAcquisitionRequest;
      retry: boolean;
    }) => {
      const path = input.retry
        ? `/api/projects/repository-acquisitions/${encodeURIComponent(input.request.requestId)}/retry`
        : '/api/projects/repository-acquisitions';
      const response = await mutateJson(
        `${scope.apiBase}${path}`,
        'POST',
        { requestScope: scope, timeoutMs: 180000 },
        input.retry ? {} : input.request,
      );
      const data = await readEnvelopeOrThrow<RepositoryAcquisition>(response);
      if (!data) throw new Error('Repository operation was not returned.');
      return data;
    },
    onSuccess: (data) =>
      client.setQueryData(
        [
          'repository-acquisition',
          scope.apiBase,
          scope.authorityKey,
          data.request.requestId,
        ],
        data,
      ),
    onError: (error) => {
      const refusal = refusalBeforeRecording(error);
      if (!refusal) return;
      setSourceFailure(refusal);
      forgetOperation();
    },
  });
  const cancel = useMutation({
    retry: false,
    mutationFn: async () => {
      const response = await mutateJson(
        `${scope.apiBase}/api/projects/repository-acquisitions/${encodeURIComponent(requestId)}/cancel`,
        'POST',
        { requestScope: scope },
        {},
      );
      return readEnvelopeOrThrow<RepositoryAcquisition>(response);
    },
    onSuccess: (data) => client.setQueryData(key, data),
  });
  const [reuseSearch, setReuseSearch] = useState<URLSearchParams | null>(null);
  const reusable = useQuery({
    queryKey: [
      'repository-reuse',
      scope.apiBase,
      scope.authorityKey,
      reuseSearch?.toString(),
    ],
    enabled: Boolean(reuseSearch) && !requestId,
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      const response = await getJson(
        `${scope.apiBase}/api/projects/repository-acquisitions?${reuseSearch}`,
        { requestScope: scope },
      );
      return (
        (await readEnvelopeOrThrow<RepositoryAcquisition[]>(response)) ?? []
      );
    },
  });
  const reuse = useMutation({
    retry: false,
    mutationFn: async (id: string) => {
      const response = await mutateJson(
        `${scope.apiBase}/api/projects/repository-acquisitions/${encodeURIComponent(id)}/reuse`,
        'POST',
        { requestScope: scope },
        {},
      );
      const data = await readEnvelopeOrThrow<RepositoryAcquisition>(response);
      if (!data) throw new Error('Verified checkout was not returned.');
      return data;
    },
    onSuccess: (data) => {
      if (!scope.isCurrent()) return;
      // A reused checkout answers the earlier failure; it must not return when
      // the person later chooses another source.
      setSourceFailure('');
      try {
        sessionStorage.setItem(storageKey, data.request.requestId);
      } catch {
        setStorageError(true);
      }
      client.setQueryData(
        [
          'repository-acquisition',
          scope.apiBase,
          scope.authorityKey,
          data.request.requestId,
        ],
        data,
      );
      setRequestId(data.request.requestId);
    },
  });
  const operation = useQuery({
    queryKey: key,
    enabled: Boolean(requestId) && !acquire.isPending,
    retry: false,
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.phase === 'acquiring' ? 2000 : false,
    queryFn: async () => {
      const response = await getJson(
        `${scope.apiBase}/api/projects/repository-acquisitions/${encodeURIComponent(requestId)}`,
        { requestScope: scope },
      );
      const data = await readEnvelopeOrThrow<RepositoryAcquisition>(response);
      if (!data) throw new Error('Repository operation was not returned.');
      return data;
    },
  });
  const record = operation.data;
  // A recorded failed clone returns to the form with the same source filled
  // in, so the person can correct it; a new attempt is a new operation.
  useEffect(() => {
    if (record?.phase !== 'failed' || acquire.isPending) return;
    onRestoreSource(record.request);
    setFailedRecord(record);
    setSourceFailure(
      record.error ??
        'The repository could not be cloned. Check the URL and access.',
    );
    forgetOperation();
  }, [record, acquire.isPending, forgetOperation, onRestoreSource]);

  function begin(source: {
    sourceUrl: string;
    sourceRef?: string;
    subdirectory?: string;
  }): string {
    cancel.reset();
    setSourceFailure('');
    setFailedRecord(null);
    const id = randomCorrelationId();
    // Retain identity before dispatch so a lost response can be inspected.
    try {
      sessionStorage.setItem(storageKey, id);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
    setRequestId(id);
    const request: RepositoryAcquisitionRequest = {
      requestId: id,
      sourceUrl: source.sourceUrl.trim(),
      ...(source.sourceRef?.trim()
        ? { sourceRef: source.sourceRef.trim() }
        : {}),
      ...(source.subdirectory?.trim()
        ? { subdirectory: source.subdirectory.trim() }
        : {}),
    };
    lastRequest.current = request;
    acquire.mutate({ request, retry: false });
    return id;
  }
  /** Asks the server to run the retained operation again, keeping its id. */
  function retry() {
    const request = record?.request ?? lastRequest.current;
    if (!request || !requestId) return;
    acquire.reset();
    acquire.mutate({ request, retry: true });
  }
  function clear() {
    forgetOperation();
    acquire.reset();
    cancel.reset();
    reuse.reset();
    setReuseSearch(null);
    setFailedRecord(null);
    setSourceFailure('');
  }
  return {
    acquire,
    begin,
    cancel,
    clear,
    failedRecord,
    operation,
    record,
    requestId,
    retry,
    reusable,
    reuse,
    reuseSearch,
    setReuseSearch,
    setSourceFailure,
    sourceFailure,
    storageError,
  };
}
