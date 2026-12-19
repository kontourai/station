import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import './ProviderSettingsView.css';
import { isLlmModelConnection } from '@kontourai/station-contracts/model-inventory';
import {
  ConnectionModelSelectionError,
  StationHttpError,
  useConnectionQuery,
  useDeleteModelConnectionMutation,
  useModelConnectionsQuery,
  useSaveModelConnectionMutation,
  useSystemStatusQuery,
  useTestModelConnectionMutation,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../components/ActionRow';
import { Button } from '../components/Button';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { PageCallout } from '../components/PageCallout';
import { useNavigation } from '../contexts/NavigationContext';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import type { NavigationView } from '../types';
import { describeStationFailure } from '../utils/stationFailure';
import {
  CONNECTION_ADDRESS_REQUIRED_ID,
  connectionAddressReason,
  ProviderConnectionForm,
} from './provider-settings/ProviderConnectionForm';
import type { ProviderConnection } from './provider-settings/types';
import {
  capabilitiesForType,
  type DirtyFieldPath,
  defaultConfig,
  finalizeConnectionConfig,
  isConnectionConfigValid,
  mergeServerIntoEdit,
  readFormPath,
  WHOLE_CONFIG_DIRTY,
} from './provider-settings/utils';
import { AddProviderPage } from './providers/AddProviderPage';
import { ProviderDetail } from './providers/ProviderDetail';
import { ProvidersPage } from './providers/ProvidersPage';
import {
  checkRefusalWords,
  deleteRefusalUnknownWords,
  deleteRefusalWords,
  deleteUnconfirmedWords,
  saveRefusalWords,
} from './providers/provider-check-words';
import { useProviderCheck } from './providers/useProviderCheck';

/**
 * What reading one provider by its own id answered. `elsewhere` is a row that
 * is not a provider (an engine, or a connection that cannot serve a model): the
 * id is held, but not by anything this page can operate on.
 */
interface ProviderRead {
  outcome: 'gone' | 'there' | 'unknown' | 'elsewhere';
  row?: ProviderConnection;
  /** The failure of a read that settled nothing, so the page can describe it. */
  error?: unknown;
  /** The row an `elsewhere` read found is an engine. */
  engine?: boolean;
}

/** The same membership the model inventory applies before it lists a row. */
function isProviderRow(row: unknown): row is ProviderConnection {
  const candidate = row as Partial<ProviderConnection> | null | undefined;
  return (
    candidate?.kind === 'model' &&
    Array.isArray(candidate.capabilities) &&
    isLlmModelConnection({ capabilities: candidate.capabilities })
  );
}

interface Props {
  selectedProviderId?: string;
  onNavigate: (view: NavigationView) => void;
}

export function ProviderSettingsView({
  selectedProviderId,
  onNavigate,
}: Props) {
  const { navigate } = useNavigation();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Omit<ProviderConnection, 'id'> | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteCompleted, setDeleteCompleted] = useState(false);
  /** What a delete that did not remove the provider said, and for which one. */
  const [deleteError, setDeleteError] = useState<{
    id: string;
    words: string;
    unconfirmed: boolean;
    /** The Station's own refusal, kept so a later read can quote it. */
    refusal?: Error;
  } | null>(null);
  const deleteErrorRef = useRef(deleteError);
  deleteErrorRef.current = deleteError;
  const [settlingDelete, setSettlingDelete] = useState(false);

  const {
    data: providers = [],
    isLoading,
    isFetching: isFetchingProviders,
    error: providersError,
    refetch: refetchProviders,
  } = useModelConnectionsQuery();
  // Read on demand only (after a delete whose outcome is unknown), by id and
  // once: a retry would hide the status the answer settles it with.
  const { refetch: readConnectionById } = useConnectionQuery(
    selectedProviderId && selectedProviderId !== 'new'
      ? selectedProviderId
      : undefined,
    { enabled: false, retry: false },
  );
  const { data: systemStatus } = useSystemStatusQuery();
  const modelProviders = providers as ProviderConnection[];

  // The provider this page is about. The saved list is one source and not an
  // authority on absence: a partial read lists the rows it could read and
  // leaves out the rest. So a row the list once held is kept, and the list
  // omitting it sends a read of the provider by its own id, whose 404 alone
  // says it is gone.
  const inventoryRow = modelProviders.find((p) => p.id === selectedProviderId);
  const lastKnownRow = useRef<ProviderConnection | null>(null);
  if (inventoryRow) lastKnownRow.current = inventoryRow;
  const [byId, setById] = useState<({ id: string } & ProviderRead) | null>(
    null,
  );
  const byIdHere = byId?.id === selectedProviderId ? byId : null;
  const gone =
    !inventoryRow &&
    (byIdHere?.outcome === 'gone' || byIdHere?.outcome === 'elsewhere');
  const knownRow =
    lastKnownRow.current?.id === selectedProviderId
      ? lastKnownRow.current
      : undefined;
  const provider = gone
    ? undefined
    : (inventoryRow ?? knownRow ?? byIdHere?.row);
  const lookupWanted =
    !!selectedProviderId &&
    selectedProviderId !== 'new' &&
    !isLoading &&
    !inventoryRow;
  const hasOllamaProvider = modelProviders.some(
    (provider) => provider.type === 'ollama',
  );
  const hasBedrockProvider = modelProviders.some(
    (provider) => provider.type === 'bedrock',
  );

  // Which provider the form currently holds, and which of its fields the user
  // has edited since it was seeded. Refs, not state: they steer the sync effect
  // and must not themselves retrigger it.
  const seededProviderId = useRef<string | null>(null);
  const dirtyFields = useRef<Set<DirtyFieldPath>>(new Set());
  // What was actually sent, by dirty path. The payload is snapshotted when Save
  // is pressed, so anything edited while the request is in flight was never
  // sent. Clearing dirt by path alone cannot tell "dirty at submit" from
  // "edited again since" for the same field, so the submitted VALUE is kept and
  // compared — a field only stops being dirty if it still holds what the server
  // was given.
  const submittedValues = useRef<Map<DirtyFieldPath, unknown>>(new Map());
  // onSuccess fires after the round trip, so it must read the form as it is
  // then, not as it was when the handler closed over it.
  const formRef = useRef<Omit<ProviderConnection, 'id'> | null>(null);
  const isAddingProvider = selectedProviderId === 'new';

  formRef.current = form;

  const dirty = dirtyFields.current.size > 0;
  const { guard, DiscardModal } = useUnsavedGuard(dirty);

  // Let this editor's dirty guard unregister before leaving the deleted record.
  useEffect(() => {
    if (!deleteCompleted || dirty) return;
    setDeleteCompleted(false);
    onNavigate({ type: 'connections-models' });
  }, [deleteCompleted, dirty, onNavigate]);

  function guardedNavigate(view: NavigationView) {
    guard(() => onNavigate(view));
  }

  function markDirty(...paths: DirtyFieldPath[]) {
    for (const path of paths) dirtyFields.current.add(path);
  }

  // Keep the form in sync with server state without discarding in-progress
  // edits.
  //
  // The provider dependency (the saved row, from the list) is load-bearing: the query can resolve after
  // the selection is already set, so without it the form never seeds on a cold
  // load. But React Query returns a new array identity on every refetch, and a
  // refetch follows every Test Connection (a background one can also land
  // shortly after page load). Re-seeding wholesale therefore reset config to
  // the server copy — which still had no defaultModel, because the user had not
  // saved yet — and Save then persisted the pre-edit config (archive#794).
  //
  // Selection change: seed fresh and drop the dirty set. Same selection with
  // new data: merge, so untouched fields still track the server and edited
  // fields survive.
  useEffect(() => {
    if (!selectedProviderId || selectedProviderId === 'new') {
      setForm(null);
      seededProviderId.current = null;
      dirtyFields.current.clear();
      return;
    }
    const conn = provider;
    if (!conn) return;

    const isNewSelection = seededProviderId.current !== selectedProviderId;
    if (isNewSelection) dirtyFields.current.clear();
    seededProviderId.current = selectedProviderId;

    const fromServer: Omit<ProviderConnection, 'id'> = {
      kind: 'model',
      type: conn.type,
      name: conn.name,
      config: { ...conn.config },
      enabled: conn.enabled,
      capabilities: [...conn.capabilities],
      status: conn.status,
      prerequisites: [...conn.prerequisites],
      lastCheckedAt: conn.lastCheckedAt ?? null,
      // RT-06: never a form field — the server's derivation, carried so the
      // summary rail can render what was observed instead of what was saved.
      ...(conn.readinessEvidence
        ? { readinessEvidence: conn.readinessEvidence }
        : {}),
    };

    setForm((current) =>
      isNewSelection || !current
        ? fromServer
        : mergeServerIntoEdit(fromServer, current, dirtyFields.current),
    );
  }, [provider, selectedProviderId]);

  // A provider refetch follows a connection test. Clear transient feedback
  // only when the user changes selection, not when fresh provider data lands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectedProviderId is the intentional reset signal.
  useEffect(() => {
    setTestError(null);
    setError(null);
  }, [selectedProviderId]);

  const testMutation = useTestModelConnectionMutation({
    onSuccess: () => setTestError(null),
    onError: (err: Error) => setTestError(describeStationFailure(err).body),
  });

  // A field stops needing protection only if it still holds exactly what was
  // submitted. Anything changed during the round trip stays dirty.
  function settleSubmittedFields() {
    setError(null);
    for (const [path, sent] of submittedValues.current) {
      if (Object.is(readFormPath(formRef.current, path), sent)) {
        dirtyFields.current.delete(path);
      }
    }
    submittedValues.current.clear();
  }
  const { checkedSave } = useProviderCheck();
  const [checkedSaving, setCheckedSaving] = useState(false);

  const saveMutation = useSaveModelConnectionMutation({
    onSuccess: settleSubmittedFields,
    onError: (err: Error) => {
      if (err instanceof ConnectionModelSelectionError) {
        // These options came from the failed save, not from the providers
        // query — a refetch would otherwise drop the list the user needs in
        // order to resolve the error.
        markDirty('config.modelOptions');
        setForm((current) =>
          current
            ? {
                ...current,
                config: {
                  ...current.config,
                  modelOptions: err.modelOptions,
                },
              }
            : current,
        );
      }
      setError(
        err instanceof ConnectionModelSelectionError
          ? 'Choose which installed Ollama model to use.'
          : err instanceof StationHttpError && err.persisted === false
            ? // The Station answered that it stored nothing: say so in its own
              // words, never as a failure to reach it.
              saveRefusalWords(err, {
                name: formRef.current?.name ?? 'this provider',
                change: 'edit',
              })
            : describeStationFailure(err).body,
      );
    },
  });

  const deleteMutation = useDeleteModelConnectionMutation({
    onSuccess: (_, id) => {
      if (id !== selectedProviderId) return;
      dirtyFields.current.clear();
      setShowDeleteModal(false);
      setForm(null);
      setDeleteCompleted(true);
    },
    onError: (err: Error, id) => {
      if (id !== selectedProviderId) return;
      deleteRepliedAfterRead.current = readSeq.current;
      setShowDeleteModal(false);
      // The saved name, never an edit that has not been saved.
      const name = provider?.name || 'this provider';
      // The Station said it deleted nothing, which says nothing about whether
      // the id exists: another client may have deleted it already. So even this
      // answer reads the provider by its id before it says what is still true.
      // Any other failure may have followed the delete, so the person is told
      // what is true only once the provider itself has been read the same way.
      void settleUnconfirmedDelete(
        id,
        name,
        err instanceof StationHttpError && err.persisted === false
          ? err
          : undefined,
      );
    },
  });

  const inFlightRead = useRef<{
    id: string;
    seq: number;
    read: Promise<ProviderRead>;
  } | null>(null);
  const readSeq = useRef(0);
  /**
   * How many reads had begun when the delete's reply arrived. A read that began
   * before the reply, even one begun while the delete was still pending, can
   * answer from before the delete took effect, so settling never reuses it.
   */
  const deleteRepliedAfterRead = useRef(0);
  /**
   * The provider by its own id, asked fresh: only a 404 says it is gone and
   * only a 200 says it is still there. Absence from the saved list proves
   * nothing, as a partial read lists the rows it could read and leaves out
   * the ones it could not; any other answer, or none, is unknown. A read
   * already under way is joined: a second refetch of the same query would
   * cancel it and leave one of the two callers with no answer. A read `after`
   * a sequence number never joins one that started at or before it: a read
   * that began before a delete's reply can answer from before it, so it is
   * waited out and a new read is asked. A row that is not a provider is never
   * handed back as one.
   */
  async function readProviderById(
    id: string,
    options: { after?: number } = {},
  ): Promise<ProviderRead> {
    for (;;) {
      const earlier = inFlightRead.current;
      if (earlier?.id !== id) break;
      if (options.after === undefined || earlier.seq > options.after)
        return earlier.read;
      await earlier.read;
    }
    const entry = {
      id,
      seq: ++readSeq.current,
      read: Promise.resolve<ProviderRead>({ outcome: 'unknown' }),
    };
    inFlightRead.current = entry;
    entry.read = (async (): Promise<ProviderRead> => {
      try {
        const answer = await readConnectionById();
        if (answer.isError) {
          const failure = answer.error;
          return failure instanceof StationHttpError && failure.status === 404
            ? { outcome: 'gone' }
            : { outcome: 'unknown', error: failure };
        }
        const row = answer.data;
        if (!row || row.id !== id) return { outcome: 'unknown' };
        return isProviderRow(row)
          ? { outcome: 'there', row }
          : { outcome: 'elsewhere', engine: row.kind === 'agent' };
      } catch (error) {
        return { outcome: 'unknown', error };
      } finally {
        if (inFlightRead.current === entry) inFlightRead.current = null;
      }
    })();
    return entry.read;
  }

  function finishDelete(id: string) {
    // It is gone: the delete went through, whatever the answer said. A refusal
    // skips the invalidation a delete's own success makes, so the saved list
    // is told here, or the row stays on the Providers page it returns to.
    queryClient.setQueriesData(
      { queryKey: ['connections', 'models'] },
      (rows: unknown) =>
        Array.isArray(rows)
          ? rows.filter((row) => (row as { id?: string })?.id !== id)
          : rows,
    );
    void queryClient.invalidateQueries({ queryKey: ['connections'] });
    dirtyFields.current.clear();
    setForm(null);
    setDeleteError(null);
    setDeleteCompleted(true);
  }

  /**
   * Settles a delete whose result is not known: after an error that may have
   * followed the delete, a refusal, or a Refresh. The result stays on the
   * provider's page until a read by id replaces it; nothing about the saved
   * list clears it. `refusal` is the Station's own refusal, whose reason is
   * quoted only when the read says the provider is still there.
   */
  async function settleUnconfirmedDelete(
    id: string,
    name: string,
    refusal?: Error,
  ) {
    setSettlingDelete(true);
    let read: ProviderRead;
    try {
      // A read that began before the delete's reply can answer from before the
      // delete took effect, so it is never reused here.
      read = await readProviderById(id, {
        after: deleteRepliedAfterRead.current,
      });
    } finally {
      setSettlingDelete(false);
    }
    if (read.outcome === 'gone' || read.outcome === 'elsewhere') {
      finishDelete(id);
      return;
    }
    // Shown on the provider's own page, where the person chose Delete, never
    // under Advanced. The failure's own text is never shown here.
    setDeleteError({
      id,
      words:
        read.outcome === 'there'
          ? deleteRefusalWords(name, refusal)
          : refusal
            ? deleteRefusalUnknownWords(name)
            : deleteUnconfirmedWords(name),
      unconfirmed: read.outcome === 'unknown',
      refusal,
    });
  }

  // Asking about the provider by its id when the saved list leaves it out. The
  // latest answer wins: a slower, earlier one is dropped.
  const lookupSeq = useRef(0);
  function lookUpProvider(id: string) {
    const seq = ++lookupSeq.current;
    setById(null);
    void readProviderById(id).then((read) => {
      if (seq !== lookupSeq.current) return;
      setById({ id, ...read });
      // A delete that could not be confirmed, and now the provider is not
      // held: the delete went through.
      if (
        (read.outcome === 'gone' || read.outcome === 'elsewhere') &&
        deleteErrorRef.current?.id === id
      )
        finishDelete(id);
    });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list omitting the provider is the signal; the read is an on-demand refetch.
  useEffect(() => {
    if (!lookupWanted || deleteCompleted || !selectedProviderId) return;
    lookUpProvider(selectedProviderId);
  }, [lookupWanted, deleteCompleted, selectedProviderId]);

  function handleSelect(id: string) {
    if (id === selectedProviderId) return;
    guardedNavigate({ type: 'connections-model-edit', id });
  }

  function setField<K extends keyof Omit<ProviderConnection, 'id'>>(
    key: K,
    value: Omit<ProviderConnection, 'id'>[K],
  ) {
    markDirty(key as string);
    setForm((f) => (f ? { ...f, [key]: value } : f));
  }

  function setConfigField(key: string, value: unknown) {
    // A baseUrl edit deliberately clears the model selection: that reset is
    // itself an edit, so mark those fields dirty too or a refetch would put
    // the stale model back.
    markDirty(
      `config.${key}`,
      ...(key === 'baseUrl'
        ? ['config.defaultModel', 'config.modelOptions']
        : []),
    );
    setForm((f) =>
      f
        ? {
            ...f,
            config: {
              ...f.config,
              [key]: value,
              ...(key === 'baseUrl'
                ? { defaultModel: '', modelOptions: undefined }
                : {}),
            },
          }
        : f,
    );
  }

  function handleTypeChange(type: string) {
    // Changing type replaces the whole config with that type's defaults.
    markDirty('type', 'capabilities', WHOLE_CONFIG_DIRTY);
    setForm((f) =>
      f
        ? {
            ...f,
            type,
            config: defaultConfig(type),
            capabilities: capabilitiesForType(type),
          }
        : f,
    );
  }

  function handleSave() {
    if (!form || !selectedProviderId) return;
    submittedValues.current = new Map(
      [...dirtyFields.current].map((path) => [path, readFormPath(form, path)]),
    );
    const { modelOptions: _modelOptions, ...rest } = form.config;
    const persistedConfig = finalizeConnectionConfig(form.type, rest);
    const connection = {
      id: selectedProviderId,
      ...form,
      config: persistedConfig,
    };
    // A real key replacement goes through the same checked operation as the
    // inline fix: the key is checked before it overwrites the saved one. Any
    // other edit saves as it always has.
    if (
      typeof persistedConfig.apiKey === 'string' &&
      persistedConfig.apiKey.trim() !== ''
    ) {
      void saveCheckedKey(connection as ProviderConnection);
      return;
    }
    saveMutation.mutate({ connection, isNew: false });
  }

  async function saveCheckedKey(connection: ProviderConnection) {
    setCheckedSaving(true);
    setError(null);
    try {
      const outcome = await checkedSave(connection, { isNew: false });
      switch (outcome.kind) {
        case 'cancelled':
          return;
        case 'refused':
          setError(
            checkRefusalWords(outcome.check, {
              name: connection.name,
              address:
                typeof connection.config.baseUrl === 'string'
                  ? connection.config.baseUrl
                  : undefined,
            }),
          );
          return;
        case 'error':
          setError(outcome.message);
          return;
        case 'choose-model':
          setError(
            'Choose which installed Ollama model to use. Nothing was saved.',
          );
          return;
        case 'unconfirmed':
          setError(
            'Station could not confirm whether the new key was saved. Choose Retry check to see where the provider stands.',
          );
          return;
        case 'saved':
          settleSubmittedFields();
          if (outcome.recheck.state !== 'passed')
            setError(
              'The new key is saved, but Station could not confirm it afterwards. Choose Retry check to see where the provider stands.',
            );
          return;
        default:
          return;
      }
    } finally {
      setCheckedSaving(false);
    }
  }

  const addressReason = form ? connectionAddressReason(form, false) : null;
  const detectedActions = [
    systemStatus?.providers?.detected.ollama && !hasOllamaProvider
      ? {
          type: 'ollama',
          name: 'Local Ollama',
          label: 'Add Ollama',
          detail: 'A local Ollama server is reachable right now.',
        }
      : null,
    systemStatus?.providers?.detected.bedrock && !hasBedrockProvider
      ? {
          type: 'bedrock',
          name: 'Amazon Bedrock',
          label: 'Add Bedrock',
          detail: 'AWS credentials are available for Bedrock.',
        }
      : null,
  ].filter(Boolean) as Array<{
    type: string;
    name: string;
    label: string;
    detail: string;
  }>;

  // The list is its own page: nothing is selected, so there is no editor to
  // keep a rail beside. Opening a provider, or adding one, moves to its page.
  if (!selectedProviderId) {
    return (
      <ProvidersPage
        detected={detectedActions}
        addDisabled={false}
        onAddDetected={(found) =>
          navigate(
            `/customize/providers/new?service=${encodeURIComponent(found.type)}`,
          )
        }
        onOpenProvider={handleSelect}
      />
    );
  }

  // Adding one: choose a service, add its key, check it, then use it. Nothing
  // is saved until the check passes.
  if (isAddingProvider) {
    return (
      <AddProviderPage
        saved={modelProviders}
        detected={{
          ollama: systemStatus?.providers?.detected.ollama,
          bedrock: systemStatus?.providers?.detected.bedrock,
        }}
      />
    );
  }

  // A saved provider has a page of its own: what is wrong, what uses it, the
  // models it lists. Its settings form is that page's Advanced section.
  return (
    <>
      <ProviderDetail
        provider={provider}
        // Waiting until the list, or the read by id that follows a list that
        // leaves the provider out, has answered.
        loading={isLoading || (!provider && !gone && !byIdHere)}
        loadError={
          !provider && byIdHere?.outcome === 'unknown'
            ? (byIdHere.error ?? providersError ?? true)
            : null
        }
        gone={gone}
        elsewhere={
          byIdHere?.outcome === 'elsewhere'
            ? byIdHere.engine
              ? { engineId: byIdHere.id }
              : 'other'
            : null
        }
        onReload={() => {
          void refetchProviders();
          if (selectedProviderId) lookUpProvider(selectedProviderId);
        }}
        onSettleDelete={() => {
          if (!deleteError) return;
          void refetchProviders();
          void settleUnconfirmedDelete(
            deleteError.id,
            provider?.name || 'this provider',
            deleteError.refusal,
          );
        }}
        settlingDelete={settlingDelete}
        onRetryCheck={() => testMutation.mutate(selectedProviderId)}
        retrying={testMutation.isPending}
        retryError={testError}
        onDelete={() => {
          setDeleteError(null);
          setShowDeleteModal(true);
        }}
        deleting={deleteMutation.isPending}
        deleteError={
          deleteError?.id === selectedProviderId ? deleteError : null
        }
        advanced={
          form ? (
            <>
              {error && (
                <PageCallout
                  calloutId="provider-save-error"
                  tone="error"
                  role="alert"
                  ariaLabel="The provider was not saved"
                >
                  {error}
                </PageCallout>
              )}
              <ProviderConnectionForm
                embedded
                form={form}
                isNew={false}
                selectedProviderId={selectedProviderId}
                testResult={null}
                testError={null}
                isTesting={testMutation.isPending}
                onSetField={setField}
                onSetConfigField={setConfigField}
                onTypeChange={handleTypeChange}
                onTestConnection={(id) => testMutation.mutate(id)}
                isLoadingModels={isFetchingProviders}
                // RT-18: the catalogue load is the same live request the
                // connections listing performs; refetching it re-asks the
                // provider rather than reading a cached answer.
                onLoadModels={() => {
                  void refetchProviders();
                }}
              />
              <ActionRow
                overflowLabel="More settings actions"
                primary={
                  <Button
                    variant="primary"
                    onClick={handleSave}
                    aria-describedby={
                      addressReason ? CONNECTION_ADDRESS_REQUIRED_ID : undefined
                    }
                    disabled={
                      saveMutation.isPending ||
                      checkedSaving ||
                      !form.name ||
                      (!isConnectionConfigValid(form.type, form.config) &&
                        addressReason?.blocksSave !== false)
                    }
                  >
                    {saveMutation.isPending || checkedSaving
                      ? 'Saving…'
                      : 'Save'}
                  </Button>
                }
              />
            </>
          ) : null
        }
      />
      {/*
        RT-17: provider delete was a single unconfirmed click that removed the
        connection and its saved API key from disk immediately, while agent
        delete has always confirmed. Same shared modal, same danger variant.
      */}
      <ConfirmModal
        isOpen={showDeleteModal}
        title="Delete provider"
        message={`Are you sure you want to delete "${form?.name || selectedProviderId}"? Its saved credentials are removed from ${currentDeviceNoun().stationComputer}. This cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        role="alertdialog"
        pending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate(selectedProviderId)}
        onCancel={() => setShowDeleteModal(false)}
      />
      <DiscardModal />
    </>
  );
}
