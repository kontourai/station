import type { ApiRequestScope } from './client/http';

/** The fetch destination is distinct from the credential authority for a relay. */
export interface ConnectionReadTarget {
  targetApiBase: string;
  runtimeKey?: string;
  requestScope: ApiRequestScope;
}

export function connectionQueryKey(
  root: string,
  target?: ConnectionReadTarget,
  ...parameters: (string | number | object)[]
) {
  return target
    ? [
        root,
        target.targetApiBase,
        target.requestScope.authorityKey,
        ...(target.runtimeKey ? [target.runtimeKey] : []),
        ...parameters,
      ]
    : [root, ...parameters];
}

/** Ends a key whose engine-wide prefix must keep matching for invalidation. */
export function connectionReadTargetKey(target?: ConnectionReadTarget) {
  return target
    ? [
        target.targetApiBase,
        target.requestScope.authorityKey,
        target.runtimeKey ?? null,
      ]
    : [];
}

export function captureConnectionReadTarget(
  target?: ConnectionReadTarget,
): ConnectionReadTarget | undefined {
  return target
    ? Object.freeze({
        targetApiBase: target.targetApiBase,
        ...(target.runtimeKey ? { runtimeKey: target.runtimeKey } : {}),
        requestScope: Object.freeze({ ...target.requestScope }),
      })
    : undefined;
}

// A new mutation key detaches the observer instead of replacing a queued
// write's options when the selected Station or account changes.
export function captureConnectionWriteScope(scope?: ApiRequestScope) {
  return scope && { apiBase: scope.apiBase, authorityKey: scope.authorityKey };
}
