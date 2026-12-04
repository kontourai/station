import type { TelemetryPublisherId } from '@kontourai/station-contracts/product-telemetry';
import { telemetrySendingForbidden } from '@kontourai/station-contracts/product-telemetry';
import { authenticatedFetch, mutateJson } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
} from '@kontourai/station-sdk/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useOptionalRecoveryScope } from '../contexts/RecoveryQueryBoundary';
import { type TelemetryStatus, useTelemetryStatus } from './useTelemetryStatus';

/** Capture a visible notice at interaction time; persist it only after any choice write. */
export function useTelemetryNotice(
  enabled: boolean,
  /**
   * `remember`: once the choices were on screen at the current wording, keep
   * that for the save. Only Home's explicit Save choice asks for it, because it
   * saves nothing else; Settings checks at the moment of Save, so an edit made
   * offscreen cannot record a notice for choices the person scrolled past.
   */
  { remember = false }: { remember?: boolean } = {},
) {
  const { apiBase: protectedBase } = useApiBase();
  const scope = useOptionalRecoveryScope();
  const apiBase = scope?.apiBase ?? protectedBase;
  const targetKey = `${apiBase}:${scope?.identityKey ?? 'protected'}`;
  const status = useTelemetryStatus(enabled);
  const client = useQueryClient();
  const element = useRef<HTMLElement>(null);
  const inFlight = useRef(new Set<string>());
  const receipt = useMutation({
    mutationFn: async (target: {
      publisher: TelemetryPublisherId;
      revision: string;
      apiBase: string;
      identityKey: string | undefined;
      requestScope: ApiRequestScope | null;
    }) => {
      const body = {
        publisher: target.publisher,
        inventoryRevision: target.revision,
      };
      const response =
        target.identityKey !== undefined
          ? await mutateJson(
              `${target.apiBase}/api/usage-telemetry/lite-notices`,
              'POST',
              {
                timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
                ...(target.requestScope
                  ? { requestScope: target.requestScope }
                  : {}),
              },
              body,
            )
          : await authenticatedFetch(
              `${target.apiBase}/api/usage-telemetry/lite-notices`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              },
            );
      if (!response.ok)
        throw new Error('The notice receipt could not be saved.');
    },
    onSuccess: async (_result, target) => {
      await client.cancelQueries({
        queryKey: ['telemetry-status', target.apiBase, target.identityKey],
        exact: true,
      });
      client.setQueryData<TelemetryStatus>(
        ['telemetry-status', target.apiBase, target.identityKey],
        (current) => {
          if (!current || current.liteInventoryRevision !== target.revision)
            return current;
          return {
            ...current,
            liteNotices: {
              ...current.liteNotices,
              [target.publisher]: {
                publisher: target.publisher,
                inventoryRevision: target.revision,
                shownAt: new Date().toISOString(),
              },
            },
          };
        },
      );
    },
  });
  /** Whether the element is on screen now, uncovered, in a visible document. */
  const visibleNow = useCallback((): boolean => {
    const node = element.current;
    if (
      !node ||
      document.visibilityState !== 'visible' ||
      [...document.querySelectorAll('[aria-modal="true"]')].some(
        (modal) => !modal.contains(node),
      )
    )
      return false;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return !(
      style.visibility === 'hidden' ||
      style.display === 'none' ||
      rect.width <= 0 ||
      rect.right <= 0 ||
      rect.left >= window.innerWidth ||
      rect.height <= 0 ||
      rect.top >= window.innerHeight ||
      rect.bottom <= 0
    );
  }, []);
  // The notice wording this element was last seen on screen for. A person who
  // saw the choices and then scrolled to a button below them has still seen
  // them, so that fact is kept for the save instead of re-measured at the click.
  const presentedRevision = useRef<string | undefined>(undefined);
  const revisionNow = status.data?.liteInventoryRevision;
  useEffect(() => {
    if (!enabled || !remember || !revisionNow) return;
    const check = () => {
      if (visibleNow()) presentedRevision.current = revisionNow;
    };
    check();
    window.addEventListener('scroll', check, true);
    window.addEventListener('resize', check);
    document.addEventListener('visibilitychange', check);
    const observer =
      typeof IntersectionObserver === 'undefined' || !element.current
        ? undefined
        : new IntersectionObserver(check);
    if (element.current) observer?.observe(element.current);
    return () => {
      window.removeEventListener('scroll', check, true);
      window.removeEventListener('resize', check);
      document.removeEventListener('visibilitychange', check);
      observer?.disconnect();
    };
  }, [enabled, remember, revisionNow, visibleNow]);
  /**
   * The receipts a visibly presented notice may record now, or `undefined`
   * when it was not presented (nothing may be recorded, and the caller must
   * say so rather than treat the missing receipt as recorded).
   */
  const shownTargets = useCallback(() => {
    const current = status.data;
    if (!enabled || !current || !element.current) return undefined;
    const revision = current.liteInventoryRevision;
    if (!(remember && presentedRevision.current === revision) && !visibleNow())
      return undefined;
    return (['kontour', 'operator'] as const)
      .filter((publisher) => {
        const state = current.publishers[publisher];
        return (
          state &&
          // DNT, or a managed policy that turns telemetry off (#4521).
          !telemetrySendingForbidden(state) &&
          current.liteNotices?.[publisher]?.inventoryRevision !== revision
        );
      })
      .map((publisher) => ({ publisher, inventoryRevision: revision }));
  }, [enabled, remember, status.data, visibleNow]);
  const prepareShown = useCallback(() => {
    const shown = shownTargets();
    if (!shown) return undefined;
    const targets = shown.map((target) => ({
      publisher: target.publisher,
      revision: target.inventoryRevision,
      apiBase,
      identityKey: scope?.identityKey,
      requestScope: scope?.requestScope ?? null,
    }));
    return async () => {
      for (const target of targets) {
        const key = `${targetKey}:${target.publisher}:${target.revision}`;
        if (inFlight.current.has(key)) continue;
        inFlight.current.add(key);
        try {
          await receipt.mutateAsync(target);
        } finally {
          inFlight.current.delete(key);
        }
      }
    };
  }, [
    shownTargets,
    targetKey,
    apiBase,
    scope?.identityKey,
    scope?.requestScope,
    receipt.mutateAsync,
  ]);
  const recordShown = useCallback(async () => {
    await prepareShown()?.();
  }, [prepareShown]);
  return {
    element,
    isError: receipt.isError,
    prepareShown,
    recordShown,
    shownTargets,
  };
}
