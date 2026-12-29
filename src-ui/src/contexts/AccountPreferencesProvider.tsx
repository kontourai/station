import type {
  AccountPreferences,
  AccountPreferencesPatch,
  AccountPreferencesUpdate,
  AccountPreferencesView,
} from '@kontourai/station-contracts/account-preferences';
import {
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  getAccountPreferences,
  patchAccountPreferences,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import {
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  type ContextType,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react';
import { idleAfterFirstView } from '../app-shell/after-home-paint';
import { StationConnectingScreen } from '../components/StationConnectingScreen';
import { useRetainedReadFailure } from '../components/state';
import { applyAccentColor } from '../lib/accent-contrast';
import { applyAccountPreferencePatch } from '../lib/account-preference-values';
import { PreferenceOvertakenError } from '../lib/confirmed-writes/preference-overtaken';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { applyThemeMode, subscribeSystemThemeMode } from '../lib/theme-mode';
import { AccountPreferencesContext } from './AccountPreferencesContext';
import { useApiBase, useHostRequestAuthorityScope } from './ApiBaseContext';
import { useAuthorityPersistence } from './AuthorityPersistenceContext';
import { activeChatsStore } from './active-chats-store';
import { toastStore } from './ToastContext';

/** How long a caller waits on the preference writes in flight. */
const SAVE_WAIT_MS = 8_000;

/**
 * The Stations that refused a pin operation as a preference they do not know,
 * for this session. A Station's answer does not change under a running page,
 * so it is remembered rather than asked again with every press.
 */
const stationsRefusingPins = new Set<string>();

/** Asked for after first view: once Station is away it cannot serve this. */
const loadSettle = () =>
  import('../lib/confirmed-writes/settle-account-preference').catch(
    () => undefined,
  );

const isOvertaken = (error: unknown) =>
  error instanceof PreferenceOvertakenError ||
  (error instanceof StationHttpError && error.status === 409);

/** Mounted inside the verified authority boundary; no account values persist to device storage. */
export function AccountPreferencesProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  const authority = useAuthorityPersistence();
  const queryClient = useQueryClient();
  const principal = authority.observation?.principal;
  const eligible =
    authority.status === 'verified' &&
    principal?.kind === 'human' &&
    !principal.id.startsWith('human:device:');
  const queryKey = useMemo(
    () =>
      [
        'account-preferences',
        authority.namespace,
        scope?.authorityKey,
      ] as const,
    [authority.namespace, scope?.authorityKey],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: each request authority owns a separate pending-write queue.
  const pending = useMemo<PendingWrites>(
    () => new Map<number, PendingWrite>(),
    [queryKey],
  );
  const nextWrite = useRef(0);
  const importedAnswers = useRef<typeof queryKey | null>(null);
  const [pendingVersion, publishPending] = useReducer(
    (value: number) => value + 1,
    0,
  );
  interface PendingWrites extends Map<number, PendingWrite> {
    pickerRevision?: string;
  }
  type PendingWrite = AccountPreferencesUpdate & {
    apiBase: string;
    scope: NonNullable<typeof scope>;
    queryKey: typeof queryKey;
    client: typeof queryClient;
    pending: PendingWrites;
    id: number;
    picker?: { revision?: string };
    /** Its answer got lost and Station is finding out how it ended. */
    slow?: { stationAway: boolean };
    /** Nobody chose it, so its failure is nobody's to repair. */
    unasked?: boolean;
    onResult?: (saved: boolean, overtaken?: boolean) => unknown;
  };
  const query = useQuery({
    queryKey,
    enabled: eligible && !!scope,
    queryFn: ({ signal }) =>
      getAccountPreferences(apiBase, {
        signal,
        requestScope: scope,
        timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
      }),
    // A local Station can answer even when the device reports no internet.
    networkMode: 'always',
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
    retry: false,
  });
  const readFailure = useRetainedReadFailure(query);
  const mutation = useMutation({
    mutationKey: queryKey,
    scope: { id: JSON.stringify(queryKey) },
    // Preferences are designed to wait for the connection (see
    // `waitingForConnection`), unlike the app's fail-fast mutation default.
    networkMode: 'online',
    mutationFn: async (write: PendingWrite) => {
      if (!write.scope.isCurrent()) throw new Error('Account access changed.');
      const before = write.client.getQueryData<AccountPreferencesView>(
        write.queryKey,
      )?.values;
      const patch = () =>
        patchAccountPreferences(
          write.apiBase,
          write.patch,
          {
            requestScope: write.scope,
            ...(write.picker?.revision
              ? { headers: { 'If-Match': write.picker.revision } }
              : {}),
          },
          write.onlyMissing,
        );
      // The choice goes out at once; only finding out how it ended may have to
      // wait for its code.
      const sent = patch();
      sent.catch(() => {});
      const settling = await loadSettle();
      if (!settling) return sent;
      let first: typeof sent | undefined = sent;
      return settling.settleAccountPreference({
        send: () => {
          const sending = first ?? patch();
          first = undefined;
          return sending;
        },
        read: () =>
          getAccountPreferences(write.apiBase, { requestScope: write.scope }),
        patch: write.patch,
        onlyMissing: write.onlyMissing === true,
        before,
        isCurrent: write.scope.isCurrent,
        onSlow: (stationAway) => {
          write.slow = { stationAway };
          if (write.scope.isCurrent()) publishPending();
        },
      });
    },
    onMutate: async (write) => {
      await write.client.cancelQueries({ queryKey: write.queryKey });
    },
    onSuccess: async (data, write) => {
      await write.client.cancelQueries({ queryKey: write.queryKey });
      write.pending.delete(write.id);
      write.onResult?.(true);
      if (write.picker) write.picker.revision = data.revision;
      if (write.scope.isCurrent()) {
        if (write.picker) write.pending.pickerRevision = data.revision;
        write.client.setQueryData(write.queryKey, data);
        publishPending();
      }
    },
    onError: (error, write) => {
      write.pending.delete(write.id);
      const told = write.onResult?.(false, isOvertaken(error));
      write.unasked = told === 'unasked';
      const shown = told === 'shown' || write.unasked;
      if (write.scope.isCurrent()) {
        publishPending();
        // Show what the Station holds now: another device may have changed it,
        // which is often why a choice was refused.
        const pinWrite = Object.hasOwn(write.patch, 'customizePinOp');
        void write.client.invalidateQueries({ queryKey: write.queryKey });
        // A schema refusal of a pin operation means this Station cannot store
        // pins. The card now says so, so no toast repeats it.
        if (
          pinWrite &&
          error instanceof StationHttpError &&
          error.status === 400 &&
          error.code === 'invalid_account_preferences'
        ) {
          stationsRefusingPins.add(write.apiBase);
          return;
        }
        // The row that was changed says so itself; a toast would repeat it.
        if (shown) return;
        toastStore.show(
          isOvertaken(error)
            ? 'Your preference wasn’t saved: it was changed on another device.'
            : 'Your preference isn’t saved. Choose it again.',
          undefined,
          0,
          undefined,
          undefined,
          'error',
        );
      }
    },
  });
  const mutate = mutation.mutate;
  // Callers waiting for the writes in flight to settle (`whenSaved`).
  const waiters = useRef(new Set<() => void>());
  useEffect(() => idleAfterFirstView(() => void loadSettle()), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingVersion marks the queue changing in place.
  useEffect(() => {
    if (pending.size > 0) return;
    for (const resolve of [...waiters.current]) resolve();
  }, [pending, pendingVersion]);
  const whenSaved = useCallback(
    (waitMs = SAVE_WAIT_MS) =>
      new Promise<boolean>((resolve) => {
        if (pending.size === 0) {
          resolve(true);
          return;
        }
        const settled = () => {
          clearTimeout(timer);
          waiters.current.delete(settled);
          resolve(true);
        };
        const timer = setTimeout(() => {
          waiters.current.delete(settled);
          resolve(false);
        }, waitMs);
        waiters.current.add(settled);
      }),
    [pending],
  );
  const available = eligible && query.isSuccess && query.isFetchedAfterMount;
  const save = useCallback(
    (
      patch: AccountPreferencesPatch,
      onlyMissing = false,
      onResult?: (saved: boolean, overtaken?: boolean) => unknown,
    ) => {
      if (!eligible || !scope?.isCurrent()) {
        onResult?.(false);
        return;
      }
      const id = ++nextWrite.current;
      const receipt = pending.pickerRevision;
      // Continue from our receipt while React still binds the optimistic
      // picker. Use the rendered revision if the cache holds a different read.
      const picker = Object.hasOwn(patch, 'modelPickerPreferences')
        ? ([...pending.values()].find((write) => write.picker)?.picker ?? {
            revision:
              receipt &&
              receipt ===
                queryClient.getQueryData<AccountPreferencesView>(queryKey)
                  ?.revision
                ? receipt
                : query.data?.revision,
          })
        : undefined;
      const write: PendingWrite = {
        patch,
        onlyMissing,
        apiBase,
        scope,
        queryKey,
        client: queryClient,
        pending,
        id,
        onResult,
        picker,
      };
      pending.set(id, write);
      publishPending();
      mutate(write);
    },
    [
      eligible,
      scope,
      apiBase,
      queryKey,
      queryClient,
      pending,
      query.data?.revision,
      mutate,
    ],
  );
  useEffect(() => {
    if (
      !available ||
      !scope?.isCurrent() ||
      importedAnswers.current === queryKey
    )
      return;
    const local = deviceSettingsStore.getEnvelope().values.replySignature;
    if (!local) return;
    importedAnswers.current = queryKey;
    if (query.data?.values.replySignature) {
      deviceSettingsStore.finishAnswerImport(local);
      return;
    }
    // onlyMissing is checked under the server's file lock, including when two
    // devices make their first connection at the same time.
    save({ replySignature: local }, true, (saved) => {
      if (saved && scope.isCurrent())
        deviceSettingsStore.finishAnswerImport(local);
      // It stays on this device and is tried again with the next opening.
      return 'unasked';
    });
  }, [available, query.data, queryKey, save, scope]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingVersion invalidates this projection after in-place queue mutations.
  const projected = useMemo(() => {
    if (!query.data) return undefined;
    let values: AccountPreferences = query.data.values;
    for (const write of pending.values())
      values = applyAccountPreferencePatch(
        values,
        write.patch,
        write.onlyMissing,
      );
    return { ...query.data, values };
  }, [query.data, pending, pendingVersion]);
  useLayoutEffect(() => {
    // No person here: this device's own appearance applies, not the account
    // appearance the startup path painted from its cache. Only definite
    // answers count: a refused credential (401), or a verified authority whose
    // principal is not a person. 'unavailable' without a refusal also covers
    // states still resolving (no connection yet, a native relay account not
    // ready), and 'unverified' (offline, an older server) may still be the
    // same person; the cached appearance stays for those.
    const definite =
      authority.refused === true || authority.status === 'verified';
    if (!eligible && definite) deviceSettingsStore.releaseBootAppearance();
  }, [eligible, authority.refused, authority.status]);
  useLayoutEffect(() => {
    if (!eligible || !scope?.isCurrent()) return;
    return deviceSettingsStore.bindAccountPreferences(
      query.isFetchedAfterMount ? projected?.values : undefined,
      available
        ? save
        : () => {
            toastStore.show(
              'Account preferences are unavailable. Reload them in Settings before changing a personal preference.',
              undefined,
              0,
              undefined,
              undefined,
              'error',
            );
          },
      available,
      // Keys any appearance held after this binding ends to this account.
      authority.namespace ?? undefined,
    );
  }, [
    eligible,
    available,
    projected,
    query.isFetchedAfterMount,
    save,
    scope,
    authority.namespace,
  ]);
  useLayoutEffect(() => {
    if (authority.status !== 'verified' || !authority.namespace) return;
    for (const [sessionId, chat] of Object.entries(
      activeChatsStore.getSnapshot(),
    ))
      if (
        chat.queuedApprovalDefaultNamespace &&
        chat.queuedApprovalDefaultNamespace !== authority.namespace
      )
        activeChatsStore.updateChat(sessionId, {
          queuedApprovalMode: undefined,
          queuedApprovalDefaultNamespace: undefined,
        });
  }, [authority.namespace, authority.status]);
  useLayoutEffect(() => {
    let failureShown = false;
    const apply = () => {
      const settings = deviceSettingsStore.getSnapshot();
      applyThemeMode(document.documentElement, settings.theme);
      applyAccentColor(document.documentElement, settings.accentColor);
      if (deviceSettingsStore.isPersistenceFailed() && !failureShown) {
        toastStore.show(
          'This device could not save its preferences. Changes may be lost when you reload.',
          undefined,
          0,
          undefined,
          undefined,
          'error',
        );
      }
      failureShown = deviceSettingsStore.isPersistenceFailed();
    };
    apply();
    const stopSystem = subscribeSystemThemeMode(apply);
    const stopSettings = deviceSettingsStore.subscribe(apply);
    return () => {
      stopSystem();
      stopSettings();
    };
  }, []);
  // About 30 components read this context. A value rebuilt on every render
  // re-rendered all of them whenever this provider did, changed or not.
  const status = !eligible
    ? 'device'
    : query.isError || readFailure
      ? 'error'
      : available
        ? 'account'
        : 'loading';
  const saving = pending.size > 0;
  const savingNonPickerPreferences = [...pending.values()].some(({ patch }) =>
    Object.keys(patch).some((key) => key !== 'modelPickerPreferences'),
  );
  const retrying = eligible && query.fetchStatus !== 'idle';
  const waitingForConnection =
    pending.size > 0 && mutation.isPaused && !onlineManager.isOnline();
  const error = mutation.isError && !mutation.variables.unasked;
  const conflict = error && isOvertaken(mutation.error);
  const slowWrite = [...pending.values()].find((write) => write.slow)?.slow;
  const slow = slowWrite
    ? slowWrite.stationAway
      ? 'station-away'
      : 'looking'
    : undefined;
  const data = available ? projected : undefined;
  const pinsRefused = stationsRefusingPins.has(apiBase);
  const resetMutation = mutation.reset;
  const refetch = query.refetch;
  const retry = useCallback(() => {
    resetMutation();
    void refetch();
  }, [resetMutation, refetch]);
  const value = useMemo<ContextType<typeof AccountPreferencesContext>>(
    () => ({
      status,
      saving,
      savingNonPickerPreferences,
      retrying,
      waitingForConnection,
      slow,
      error,
      conflict,
      data,
      pinsRefused,
      save,
      whenSaved,
      requestScope: scope,
      retry,
    }),
    [
      status,
      saving,
      savingNonPickerPreferences,
      retrying,
      waitingForConnection,
      slow,
      error,
      conflict,
      data,
      pinsRefused,
      save,
      whenSaved,
      scope,
      retry,
    ],
  );
  if (
    eligible &&
    !readFailure &&
    (query.isPending || (query.isFetching && !query.isFetchedAfterMount))
  )
    return (
      <StationConnectingScreen
        step="Loading your preferences"
        answered
        onRetry={() => {
          // A refetch would join the first request while it is still in flight.
          if (scope?.isCurrent())
            void queryClient.resetQueries({ queryKey, exact: true });
        }}
      />
    );
  return (
    <AccountPreferencesContext.Provider value={value}>
      {children}
    </AccountPreferencesContext.Provider>
  );
}
