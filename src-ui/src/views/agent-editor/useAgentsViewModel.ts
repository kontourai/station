import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  agentQueries,
  isAgentToolsActivatingError,
  StationHttpError,
  useAgentQuery,
  useAgentsQuery,
  useAgentToolsQuery,
  useCreateAgentDetailedMutation,
  useDeleteAgentMutation,
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useMaterializeEngineAgentMutation,
  useModelConnectionsQuery,
  useSkillsQuery,
  useUpdateAgentMutation,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { AgentFixRoute } from '../../components/AgentReadinessCell';
import { isEngineProvenanceAgent } from '../../components/agent-provenance';
import { agentRunnability } from '../../components/agent-runnability';
import type { AgentData } from '../../contexts/AgentsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { navigationStore } from '../../contexts/navigation-store';
import { subscribeSharedOrchestrationStream } from '../../hooks/orchestration/sharedStreamListeners';
import { useAIEnrich } from '../../hooks/useAIEnrich';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { useSettledWrite } from '../../hooks/useSettledWrite';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { useUrlSelection } from '../../hooks/useUrlSelection';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { keptInputKey } from '../../lib/confirmed-writes/kept-input';
import type { NavigationView, Tool } from '../../types';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  defaultSelectableManagedRuntimeConnection,
  isAgentConnectionSelectable,
} from '../../utils/execution';
import { log } from '../../utils/logger';
import { StationUiError } from '../../utils/StationUiError';
import type { EngineKind } from './AgentEditorEngineSelection';
import { resolveAgentEditorReadState } from './agentEditorReadState';
import {
  agentSaveErrorMessage,
  buildAgentPayload,
  buildAgentUpdatePayload,
  cloneableAgentFields,
  createEmptyAgentForm,
  createEngineIsReady,
  formFromAgent,
  groupAgentToolsByServer,
  isAgentFormDirty,
  resolveStationModelBinding,
  validateAgentForm,
} from './agentsViewUtils';
import type { AgentFormData } from './types';
import { useAgentChatReadiness } from './useAgentChatReadiness';
import { buildSystemPromptPrompt } from './utils';

interface UseAgentsViewModelArgs {
  agents: AgentData[];
  onNavigate: (view: NavigationView) => void;
  route?: NavigationView;
  authority?: {
    apiBase: string;
    authorityKey: string;
    isCurrent: () => boolean;
  };
}

export function resolveAuthoritativeLoadedAgent(
  authoritativeDetail: { generation: number; agent: AgentData } | undefined,
  routeGeneration: number,
  selectedAgentSlug: string | undefined,
  successfulMismatch: boolean,
): AgentData | undefined {
  if (successfulMismatch) return undefined;
  return authoritativeDetail?.generation === routeGeneration &&
    authoritativeDetail.agent.slug === selectedAgentSlug
    ? authoritativeDetail.agent
    : undefined;
}

function createdAgentSlug(data: unknown, fallback: string) {
  return data &&
    typeof data === 'object' &&
    'slug' in data &&
    typeof data.slug === 'string'
    ? data.slug
    : fallback;
}

/**
 * One route table for the row's single fixing verb, shared by the list, the
 * copy picker and anything else that offers the repair — the label and the
 * destination must not be decided in two places.
 */
function navigateFix(agent: AgentData, route: AgentFixRoute) {
  if (route === 'models') {
    navigationStore.navigate('/customize/providers');
    return;
  }
  if (route === 'engines') {
    const connectionId =
      agent.unavailableFix?.target || agent.execution?.agentConnectionId;
    navigationStore.navigate(
      connectionId
        ? `/customize/engines/${encodeURIComponent(connectionId)}`
        : '/customize/engines',
    );
    return;
  }
  navigationStore.navigate('/customize');
}

export function useAgentsViewModel({
  agents,
  onNavigate,
  route,
  authority,
}: UseAgentsViewModelArgs) {
  const catalog = useAgentsQuery();
  const liveAgents = catalog.data ?? [];
  const appConfig = useConfig();
  const { mutateAsync: createAgent } = useCreateAgentDetailedMutation({
    requestScope: authority,
    onError: (error) => log.api('Failed to create agent:', error),
  });
  const { mutateAsync: updateAgent } = useUpdateAgentMutation({
    onError: (error) => log.api('Failed to update agent:', error),
  });
  const { mutateAsync: deleteAgent } = useDeleteAgentMutation({
    requestScope: authority,
    onError: (error) => log.api('Failed to delete agent:', error),
  });
  const { enrich, isEnriching } = useAIEnrich();
  const {
    selectedId: selection,
    select: urlSelect,
    deselect: urlDeselect,
  } = useUrlSelection('/agents');

  const urlSlug = route?.type === 'agent-edit' ? route.slug : selection;
  const selectedSlug = urlSlug === 'new' ? null : urlSlug;
  const selectedAgentSlug = selectedSlug ?? undefined;
  const [isCreating, setIsCreating] = useState(urlSlug === 'new');
  const [copySource, setCopySource] = useState<AgentData>();
  /**
   * §4's "one-line success notice" lives in the URL, not in state. Navigating
   * from `/agents/new` to `/agents/<slug>` resets this hook's per-record
   * state, so a `useState` notice was set and then discarded before it could
   * render (`notice: false` in this lane's live capture, on a create that
   * otherwise worked end to end). `?created=1` survives that and is cleared for
   * free: `navigationStore` strips non-shell params on any route change, so
   * selecting another agent drops it without anyone remembering to.
   */
  const createdParam =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('created') === '1';
  /** A created Agent waiting for the form to read clean before we open it. */
  const [pendingCreatedSlug, setPendingCreatedSlug] = useState<string | null>(
    null,
  );
  const engines = useEngineConnectionsQuery();
  const providers = useModelConnectionsQuery();
  const agentConnections = engines.data ?? [];
  const modelConnections = providers.data ?? [];
  // Do not bind a fresh agent to a managed engine that is merely present.
  // Backend readiness includes provider prerequisites such as Bedrock
  // credentials and configuration.
  const defaultManagedRuntimeId =
    defaultSelectableManagedRuntimeConnection(agentConnections)?.id ?? '';
  const [form, setForm] = useState<AgentFormData>(() =>
    createEmptyAgentForm(defaultManagedRuntimeId),
  );
  const [savedForm, setSavedForm] = useState<AgentFormData>(() =>
    createEmptyAgentForm(defaultManagedRuntimeId),
  );
  const [creatingSave, setCreatingSave] = useState(false);
  const draftDirty = useRef(false);
  const [isLocked, setIsLocked] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<
    Record<string, string>
  >({});
  const previousUrlSlugRef = useRef(urlSlug);
  // Counts selections, for work that awaits: a save that settles after the
  // reader moved to another record must not write into that record's state
  // (the hook outlives a selection since #2992). A count rather than the slug,
  // so leaving and coming back to the same record is still a different visit.
  const liveUrlSlugRef = useRef(urlSlug);
  const selectionVisitRef = useRef(0);
  if (liveUrlSlugRef.current !== urlSlug) {
    liveUrlSlugRef.current = urlSlug;
    selectionVisitRef.current += 1;
  }
  const createNavigationRef = useRef(false);

  const { data: availableTools = [] } = useIntegrationsQuery() as {
    data?: Tool[];
  };
  const { data: availableSkills = [] } = useSkillsQuery() as {
    data?: any[];
  };
  const {
    data: loadedAgent,
    dataUpdatedAt,
    isError: agentLoadFailed,
    isFetchedAfterMount,
    isPending,
    isSuccess: agentLoadSucceeded,
    isFetching,
    error: loadError,
    refetch: refetchAgent,
  } = useAgentQuery(selectedAgentSlug, {
    enabled: !!selectedAgentSlug && !isCreating,
    // Agent detail authorizes edits and destructive actions. A persisted
    // pre-update cache entry may render optimistically elsewhere, but the
    // editor must re-establish current detail authority whenever it mounts.
    refetchOnMount: 'always',
  });
  // A route generation prevents an A -> B -> A cycle from reusing A's old
  // authority. Capture the data timestamp already present when each route is
  // selected; only a later successful data update can establish authority for
  // that generation. Query errors do not advance dataUpdatedAt.
  const detailRouteRef = useRef({
    slug: selectedAgentSlug,
    generation: 0,
    baselineDataUpdatedAt: dataUpdatedAt,
    fromNoSelection: true,
  });
  if (detailRouteRef.current.slug !== selectedAgentSlug) {
    const priorSlug = detailRouteRef.current.slug;
    detailRouteRef.current = {
      slug: selectedAgentSlug,
      generation: detailRouteRef.current.generation + 1,
      baselineDataUpdatedAt: dataUpdatedAt,
      fromNoSelection: priorSlug === undefined,
    };
  }
  const detailRoute = detailRouteRef.current;
  const receivedFreshDetail =
    agentLoadSucceeded &&
    !agentLoadFailed &&
    (dataUpdatedAt > detailRoute.baselineDataUpdatedAt ||
      (isFetchedAfterMount && detailRoute.fromNoSelection));
  const successfulMismatch =
    receivedFreshDetail &&
    !!loadedAgent &&
    loadedAgent.slug !== selectedAgentSlug;
  const [authoritativeDetail, setAuthoritativeDetail] = useState<{
    generation: number;
    agent: AgentData;
  }>();
  // `refetchOnMount: 'always'` only covers a mount. Agents keeps this hook
  // mounted across selections (#2992), and a change of query key refetches
  // only when the cached entry is stale — so coming back to a recently read
  // Agent would wait forever for the newer response this generation requires.
  // Ask for it. `cancelRefetch: false` joins a fetch the key change started.
  const refreshedGenerationRef = useRef(0);
  useEffect(() => {
    if (isCreating || !selectedAgentSlug) return;
    if (refreshedGenerationRef.current === detailRoute.generation) return;
    refreshedGenerationRef.current = detailRoute.generation;
    void refetchAgent({ cancelRefetch: false });
  }, [detailRoute.generation, isCreating, refetchAgent, selectedAgentSlug]);
  useEffect(() => {
    if (isCreating || !selectedAgentSlug) {
      setAuthoritativeDetail(undefined);
      return;
    }
    if (!receivedFreshDetail) return;
    if (loadedAgent?.slug === selectedAgentSlug) {
      setAuthoritativeDetail({
        generation: detailRoute.generation,
        agent: loadedAgent as AgentData,
      });
      return;
    }
    // A successful response for the wrong identity actively revokes prior
    // authority. Only a later transport/refresh error may retain an already
    // established exact response.
    setAuthoritativeDetail(undefined);
  }, [
    detailRoute.generation,
    isCreating,
    loadedAgent,
    receivedFreshDetail,
    selectedAgentSlug,
  ]);
  // Suppress stale authority in the same render a successful mismatch lands;
  // the effect below clears the latch for subsequent renders.
  const authoritativeLoadedAgent = resolveAuthoritativeLoadedAgent(
    authoritativeDetail,
    detailRoute.generation,
    selectedAgentSlug,
    successfulMismatch,
  );
  const authoritativeLoadError =
    !isCreating && successfulMismatch
      ? new StationUiError('Agent detail did not match the selected Agent.')
      : loadError;
  const detailAuthorityPending =
    !isCreating &&
    !!selectedAgentSlug &&
    !authoritativeLoadedAgent &&
    !authoritativeLoadError;
  const { readinessAgent, readinessIssue } = useAgentChatReadiness(
    isCreating ? undefined : selectedAgentSlug,
    !!authoritativeLoadedAgent,
    catalog,
    engines,
  );
  // A durable Agent write deliberately returns before the runtime has rebuilt
  // its live Agent map.  The editor used to interpret a missing catalog row as
  // "probably Station-owned" and immediately ask the runtime-only tools
  // endpoint.  That turns an honest, transient 503 into a browser network
  // failure before the catalog has established which engine owns this Agent.
  //
  // The catalog is the seam that publishes both facts this read needs: this
  // exact row exists, and its readiness is current rather than a reconciliation
  // snapshot.  Do not infer either from a missing row.  Once both are known,
  // only a Station-engine row owns a Station tools catalog; external engines
  // own their own tools.
  const exposesStationTools = readinessAgent?.engineId === 'station';
  // a create now returns as soon as its write is durable, so the first
  // tools read after one legitimately lands while the Agent is still
  // activating. The SDK retries that case (and only that case) inside a
  // bounded window; this exposes the two outcomes the pane has to tell apart —
  // still activating, or activation is not coming.
  const {
    data: agentTools,
    isError: agentToolsFailed,
    error: agentToolsError,
    failureReason: agentToolsFailureReason,
    refetch: refetchAgentTools,
  } = useAgentToolsQuery(selectedAgentSlug, {
    enabled: !!selectedAgentSlug && !isCreating && exposesStationTools,
  }) as {
    data?: Tool[];
    isError?: boolean;
    error?: unknown;
    /**
     * The last attempt's error WHILE the query is still retrying. `error`
     * stays null until the retries are spent, so this is the only signal that
     * distinguishes "still becoming available" from "it never arrived".
     */
    failureReason?: unknown;
    refetch?: () => unknown;
  };
  const toolsActivating =
    !agentToolsFailed && isAgentToolsActivatingError(agentToolsFailureReason);
  const toolsActivationTimedOut =
    !!agentToolsFailed && isAgentToolsActivatingError(agentToolsError);
  const integrationTools = useMemo(
    () => groupAgentToolsByServer(agentTools ?? []),
    [agentTools],
  );

  const allAgents = liveAgents.length > 0 ? liveAgents : agents;
  const storedDefault = appConfig?.newChatDefault?.agent;
  const chosenDefault = allAgents.find((agent) => agent.slug === storedDefault);
  const defaultAgent =
    chosenDefault ??
    allAgents.find(
      (agent) => !agent.project && agentRunnability(agent).runnable,
    );
  const defaultExecution = useMemo(() => {
    const fields = defaultAgent
      ? formFromAgent(defaultAgent)
      : createEmptyAgentForm();
    return {
      modelId: fields.modelId,
      execution: {
        ...fields.execution,
        approvalMode: undefined,
        sharedTurns: undefined,
        savedModelBinding: undefined,
      },
    };
  }, [defaultAgent]);
  const blankDraft = useMemo(
    () => ({ ...createEmptyAgentForm(), ...defaultExecution }),
    [defaultExecution],
  );

  // The selection is URL-driven, so browser navigation must restore the
  // editor state as well as its mode. Entering /agents/new outside handleNew
  // (for example via browser Back) must not retain the previously selected
  // agent's form. handleNew already supplies its intended form, including a
  // selected template, so preserve that deliberate transition.
  useEffect(() => {
    if (previousUrlSlugRef.current === urlSlug) {
      return;
    }

    previousUrlSlugRef.current = urlSlug;
    if (urlSlug !== 'new') {
      // The hook outlives a selection now that Agents keeps one surface
      // across its routes (#2992), so what belonged to the previous record
      // is dropped here — for Back/Forward as well as a row click.
      // Until #2992 a remount did this, so it mirrors a fresh mount: an
      // unsaved edit that Back walked away from must not keep the discard
      // guard armed for a form nobody can see.
      const blank = createEmptyAgentForm(defaultManagedRuntimeId);
      setIsCreating(false);
      setCopySource(undefined);
      setForm(blank);
      setSavedForm(blank);
      setIsLocked(true);
      setActionError(null);
      setValidationErrors({});
      return;
    }

    setIsCreating(true);
    if (createNavigationRef.current) {
      createNavigationRef.current = false;
      return;
    }

    const base = blankDraft;
    setCopySource(undefined);
    setForm(base);
    setSavedForm(base);
    setActionError(null);
    setValidationErrors({});
  }, [blankDraft, defaultManagedRuntimeId, urlSlug]);

  useEffect(() => {
    if (!authoritativeLoadedAgent || isCreating || draftDirty.current) {
      return;
    }

    const nextForm = formFromAgent(authoritativeLoadedAgent);
    setForm(nextForm);
    setSavedForm(nextForm);
    setIsLocked(true);
  }, [authoritativeLoadedAgent, isCreating]);

  // The default can arrive after the first words are typed. They stay, and
  // "Runs on" follows it until the person picks something there.
  const offeredDraft = useRef(savedForm);
  useEffect(() => {
    if (!isCreating || copySource) return;
    const offered = offeredDraft.current;
    offeredDraft.current = blankDraft;
    const { modelId, execution } = blankDraft;
    setForm((current) => {
      if (!draftDirty.current) return blankDraft;
      return current.modelId === offered.modelId &&
        JSON.stringify(current.execution) === JSON.stringify(offered.execution)
        ? { ...current, modelId, execution }
        : current;
    });
    setSavedForm(blankDraft);
  }, [blankDraft, copySource, isCreating]);

  const formErrors = useMemo(
    () => validateAgentForm(form, isCreating),
    [form, isCreating],
  );
  const validate = (): boolean => {
    setValidationErrors(formErrors);
    return Object.keys(formErrors).length === 0;
  };

  const patch =
    !isCreating && form.slug && savedForm.slug
      ? buildAgentUpdatePayload(form, savedForm)
      : {};
  const unsavedCount = Object.keys(patch).filter(
    (key) => key !== 'editorSave',
  ).length;
  const dirty = isCreating
    ? isAgentFormDirty(form, savedForm)
    : unsavedCount > 0;
  draftDirty.current = dirty;
  const agentSave = useSettledWrite({
    write: (input: {
      slug: string;
      visit: number;
      snapshot: AgentFormData;
      patch: typeof patch;
    }) =>
      updateAgent({
        slug: input.slug,
        agent: input.patch,
        requestScope: authority,
      }),
    isCurrent: () => authority?.isCurrent() ?? true,
    what: ({ snapshot }) => `The change to ${snapshot.name}`,
    // An agent's read says whether its engine is signed in.
    readsSignIn: true,
    readBack: async (input) => {
      // Another agent may be on screen by now, so this one is read by name.
      let found: unknown;
      if (input.visit === selectionVisitRef.current) {
        const result = await refetchAgent();
        found = result.isError ? undefined : result.data;
      } else
        found = await agentQueries
          .agent(
            input.slug,
            authority && {
              targetApiBase: authority.apiBase,
              requestScope: authority,
            },
          )
          .queryFn();
      const agent = found as AgentData | undefined;
      if (agent?.slug !== input.slug) return 'unknown';
      const stored = formFromAgent(agent);
      const remaining = buildAgentUpdatePayload(
        {
          ...input.snapshot,
          toolSourceReview: undefined,
          toolSourceConsent: undefined,
        },
        stored,
      );
      if (
        Object.entries({
          ...input.snapshot.toolSourceReview,
          ...input.snapshot.toolSourceConsent,
        }).some(
          ([id, instance]) =>
            stored.toolsOriginal?.mcpServerInstances?.[id] !== instance,
        )
      )
        return 'absent';
      return Object.keys(input.patch).every(
        (key) => key === 'editorSave' || !Object.hasOwn(remaining, key),
      )
        ? 'applied'
        : 'absent';
    },
    refusal: (error) =>
      (error instanceof StationHttpError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.persisted === false) ||
      (error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'STATION_ENGINE_IS_APP_SETTING')
        ? { said: agentSaveErrorMessage(error) }
        : undefined,
    // An agent's own `env` can hold a secret, which must not be kept.
    keep:
      authority &&
      selectedSlug &&
      !isCreating &&
      authoritativeLoadedAgent &&
      !Object.hasOwn(form.toolsOriginal ?? {}, 'env')
        ? {
            key: keptInputKey(authority, 'agent', selectedSlug),
            restore: (input) => {
              setForm(input.snapshot);
              return { ...input, visit: selectionVisitRef.current };
            },
          }
        : undefined,
    onSaved: (result, input) => {
      if (input.visit !== selectionVisitRef.current) return;
      const savedTools =
        result && typeof result === 'object' && 'tools' in result
          ? (result.tools as AgentData['toolsConfig'])
          : undefined;
      const toolsOriginal = Object.hasOwn(input.patch, 'tools')
        ? (savedTools ?? buildAgentPayload(input.snapshot).tools)
        : input.snapshot.toolsOriginal;
      const clean = {
        ...input.snapshot,
        toolsOriginal,
        toolSourceReview: undefined,
        toolSourceConsent: undefined,
      };
      setForm((current) =>
        current === input.snapshot ? clean : { ...current, toolsOriginal },
      );
      setSavedForm(clean);
    },
  });
  const { reset: resetAgentSave } = agentSave;
  useEffect(() => {
    if (selectedSlug) resetAgentSave();
  }, [selectedSlug, resetAgentSave]);
  const isSaving = creatingSave || agentSave.pending;

  function discardDraft() {
    if (isSaving) return;
    setForm(
      authoritativeLoadedAgent
        ? formFromAgent(authoritativeLoadedAgent)
        : savedForm,
    );
    setSavedForm(
      authoritativeLoadedAgent
        ? formFromAgent(authoritativeLoadedAgent)
        : savedForm,
    );
    setValidationErrors({});
    setActionError(null);
    resetAgentSave();
  }
  const { guard, DiscardModal } = useUnsavedGuard(
    dirty,
    undefined,
    (destination) =>
      // A save on its way goes on after leaving, and tells the person if it fails.
      agentSave.pending ||
      (destination?.type === 'agent-edit' &&
        destination.slug === selectedSlug &&
        (authority?.isCurrent() ?? true)),
  );

  // See `handleDuplicate`: the prepared copy goes to /agents/new once the
  // form it replaced no longer needs guarding.
  const [pendingNewNavigation, setPendingNewNavigation] = useState(false);
  useEffect(() => {
    if (!pendingNewNavigation || dirty) return;
    setPendingNewNavigation(false);
    if (urlSlug === 'new') return;
    createNavigationRef.current = true;
    urlSelect('new');
  }, [dirty, pendingNewNavigation, urlSelect, urlSlug]);

  // See `handleSave`: navigate to the created Agent only once the guard has
  // nothing to guard.
  useEffect(() => {
    if (!pendingCreatedSlug || dirty) return;
    setPendingCreatedSlug(null);
    navigationStore.navigate(
      `/agents/${encodeURIComponent(pendingCreatedSlug)}`,
      { created: '1' },
    );
  }, [dirty, pendingCreatedSlug]);

  function handleNew() {
    if (!dirty) {
      createNavigationRef.current = urlSlug !== 'new';
      setIsCreating(true);
      handleBlank();
    }
    urlSelect('new');
  }

  function handleBlank() {
    setCopySource(undefined);
    setForm(blankDraft);
    setSavedForm(blankDraft);
    setActionError(null);
    setValidationErrors({});
  }

  /** §4 "Copy an existing agent": every field, name "<original> copy". */
  function handleCopyAgent(source: AgentData) {
    const copied = cloneableAgentFields(source);
    const next: AgentFormData = {
      ...createEmptyAgentForm(),
      ...copied,
      name: `${source.name.slice(0, 95)} copy`,
      slug: `${source.slug.slice(0, 45)}-copy`,
    };
    setForm(next);
    setSavedForm(next);
    setCopySource(source);
    setActionError(null);
    setValidationErrors({});
  }

  function handleDuplicate(source: AgentData) {
    // Copy to customize on the list does not require an open editor.
    if (
      selectedSlug &&
      (isAcpManaged || authoritativeLoadedAgent?.slug !== source.slug)
    )
      return;
    if (authority && !authority.isCurrent()) return;
    guard(() => {
      setIsCreating(true);
      handleCopyAgent(source);
      if (urlSlug === 'new') return;
      // Confirming the discard prompt does not make the form clean in this
      // tick, and the route guard is still registered: navigating now asked
      // "Discard?" a second time for the same decision. Navigate once the
      // prepared copy has rendered clean, as `handleSave` does after a create.
      if (dirty) {
        setPendingNewNavigation(true);
        return;
      }
      createNavigationRef.current = true;
      urlSelect('new');
    });
  }

  function handleDeselect() {
    // Another client may have deleted or replaced the Agent while this
    // client missed the event. Only the current catalog can settle the row.
    if (missingAgent) void catalog.refetch();
    urlDeselect();
    // As in `handleSelect`: a dirty form's exit is the route guard's decision.
    if (dirty) return;
    setIsCreating(false);
    setActionError(null);
  }

  function captureVisit() {
    const visit = selectionVisitRef.current;
    return () => visit === selectionVisitRef.current && authority?.isCurrent();
  }

  function canWrite() {
    if (authority?.isCurrent()) return true;
    setActionError('Your access changed. Reopen this agent.');
    return false;
  }

  async function draftInstructions() {
    if (!canWrite()) return;
    const stillHere = captureVisit();
    setActionError(null);
    try {
      const prompt = (await enrich(buildSystemPromptPrompt(form))).trim();
      if (!stillHere()) return;
      if (prompt) {
        // Typing, discarding or choosing a copy replaces the initiating draft.
        setForm((current) =>
          current === form ? { ...current, prompt } : current,
        );
        return;
      }
    } catch {
      if (!stillHere()) return;
    }
    setActionError(
      'Could not draft instructions. Try again or write your own.',
    );
  }

  async function handleSave() {
    // Existing writes require the detail read for this exact route. A list
    // row alone cannot authorize a blank or mismatched form to overwrite it.
    if (!isCreating && (!authoritativeLoadedAgent || locked)) return;
    if (!canWrite()) return;
    // Create and Enter both validate the selected connection before writing.
    if (isSaving || !validate()) return;
    if (isCreating && !createEngineReady) {
      setActionError(null);
      setValidationErrors({
        engine: 'Choose a ready engine or provider under Runs on.',
      });
      return;
    }
    if (!isCreating) {
      if (!selectedSlug || !unsavedCount) return;
      await agentSave.run({
        slug: selectedSlug,
        visit: selectionVisitRef.current,
        snapshot: form,
        patch,
      });
      return;
    }
    const stillOnSavedRecord = captureVisit();
    try {
      setCreatingSave(true);
      setActionError(null);
      const savedSnapshot = structuredClone({
        ...form,
        name: form.name.trim(),
      });
      const payload = buildAgentPayload(savedSnapshot, { isCreating: true });
      const { data } = await createAgent(payload);
      if (!stillOnSavedRecord()) return;
      setSavedForm(savedSnapshot);
      setIsCreating(false);
      // The navigation guard still sees a dirty form until the next render.
      // Let the effect select the server-assigned slug once the form is clean.
      setPendingCreatedSlug(createdAgentSlug(data, form.slug));
    } catch (err: unknown) {
      if (stillOnSavedRecord()) setActionError(agentSaveErrorMessage(err));
    } finally {
      setCreatingSave(false);
    }
  }

  async function handleDelete() {
    if (
      !authoritativeLoadedAgent ||
      locked ||
      isCreating ||
      authoritativeLoadedAgent.slug === 'station' ||
      !canWrite()
    )
      return;
    const stillHere = captureVisit();
    try {
      await deleteAgent(authoritativeLoadedAgent.slug);
      if (!stillHere()) return;
      urlDeselect();
      setIsCreating(false);
    } catch (err: unknown) {
      if (stillHere()) setActionError(userFacingErrorMessage(err));
    }
  }

  // The collection is a projection, not the authority for whether an exact
  // persisted Agent exists. Immediately after a durable write its row can be
  // absent while the runtime catalog reconciles, even though the detail read
  // has already returned the complete enriched Agent projection. Use that
  // exact-slug detail for ownership. A list row alone never authorizes a write.
  const selectedAgent =
    authoritativeLoadedAgent ??
    allAgents.find((agent) => agent.slug === selectedSlug);
  const isPlugin = !!selectedAgent?.plugin && !isCreating;
  // ACP is also a transport for authored Agents. Only the connection's own
  // generated Agent is managed there. Native materialized Agents stay editable.
  const isAcpManaged =
    selectedAgent?.engineConnectionType === 'acp' &&
    isEngineProvenanceAgent(selectedAgent) &&
    (selectedAgent.engineDefault === true ||
      selectedAgent.provenance?.engineId ===
        selectedAgent.execution?.agentConnectionId);
  const locked = (isPlugin && isLocked) || isAcpManaged;
  // A failed initial read has no trustworthy entity to edit. A later refresh
  // failure may retain a previously loaded entity, so keep that form visible
  // with an honest banner instead of replacing in-progress edits.
  const { blockingLoadError, editorIsLoading, notFound, visibleRefreshError } =
    resolveAgentEditorReadState({
      hasLoadedAgent: !!authoritativeLoadedAgent,
      loadError: authoritativeLoadError,
      // `isLoading` becomes false during a query's retry delay even though no
      // detail has arrived. `isPending` remains true for that whole initial
      // read, preventing an editable blank form from appearing between
      // attempts and becoming an accidental source of truth.
      isPending: isPending || detailAuthorityPending,
      isFetching,
      isCreating,
    });
  // "Loading agent…" is BOUNDED. A detail read that never resolves used
  // to leave that line on screen forever with nothing to press; past the
  // shared degraded window it becomes the same load-failure state a real
  // error produces, which at least offers Retry and Back.
  const [loadRetrySeq, bumpLoadRetry] = useReducer((n: number) => n + 1, 0);
  const detailReadState = useDegradedQueryState({
    isPending: editorIsLoading,
    // A new selection gets a fresh loading window as well as a retry does;
    // the pending flag alone stays true straight across A -> B.
    resetKey: `${loadRetrySeq}:${detailRoute.generation}`,
  });
  const detailReadStalled = detailReadState === 'degraded';
  const editorId = isCreating ? '__new__' : (selectedSlug ?? null);

  // An engine identity with no file behind it has nothing to edit — the
  // detail read 404s. Render its state and its ONE action instead of an
  // "Agent not found" dead end.
  const selectedIsUnmaterializedEngine =
    !isCreating && selectedAgent?.engineDefault === true;
  const missingAgent = notFound && !selectedIsUnmaterializedEngine;
  const materializeEngineAgent = useMaterializeEngineAgentMutation({
    requestScope: authority,
  });
  async function handleEnableSelected() {
    const enable =
      readinessAgent?.available === false ? readinessAgent.enable : undefined;
    if (!enable || materializeEngineAgent.isPending || !canWrite()) return;
    const stillHere = captureVisit();
    setActionError(null);
    try {
      const { data } = await materializeEngineAgent.mutateAsync(
        enable.engineConnectionId,
      );
      const slug = (data as { slug?: string })?.slug;
      if (slug && stillHere()) urlSelect(slug);
    } catch (err: unknown) {
      if (stillHere()) setActionError(userFacingErrorMessage(err));
    }
  }

  const formBoundConnection = agentConnections.find(
    (connection) => connection.id === form.execution.agentConnectionId,
  );
  const stationModelBinding = resolveStationModelBinding({
    modelConnectionId: form.execution.modelConnectionId,
    modelConnections,
    appConfig,
  });
  const engineId = resolveEngineCapabilityMatrix(
    form.execution.agentConnectionId,
    formBoundConnection,
  ).engineId;
  const engineKind: EngineKind = engineId === 'station' ? 'model' : 'cli';
  const inventory = engineKind === 'model' ? providers : engines;
  const { refetch: refreshInventory } = inventory;
  useEffect(() => {
    if (!isCreating || !authority) return;
    // General events start at subscription time. A save in another window
    // can land after the first inventory read but before the stream opens.
    // Later reconnects already invalidate these queries in useServerEventsListener.
    const subscription = subscribeSharedOrchestrationStream(authority.apiBase, {
      onMessage: () => {},
      onOpen: () => {
        subscription.close();
        if (authority.isCurrent()) void refreshInventory();
      },
    });
    return subscription.close;
  }, [authority, isCreating, refreshInventory]);
  const createEngineReady =
    !inventory.isError &&
    createEngineIsReady({
      engineKind,
      stationEngineSelectable: stationModelBinding.kind === 'resolved',
      namedCliEngineSelectable:
        isAgentConnectionSelectable(formBoundConnection),
    });
  const draftConnection = form.execution.agentConnectionId;
  const creationRoute = agentRunsOn(
    {
      engineId,
      execution: {
        ...(draftConnection && {
          agentConnectionId: engineConnectionId(draftConnection),
        }),
        modelConnectionId: form.execution.modelConnectionId,
        credentialProfileRef: form.execution.credentialProfileRef,
        modelId: form.modelId || undefined,
      },
      modelOptions: (copySource ?? defaultAgent)?.modelOptions,
    },
    agentConnections,
    modelConnections,
    {
      providerId: appConfig?.defaultLLMProvider,
      model: appConfig?.defaultModel,
    },
  );
  const defaultRouteSelected =
    !copySource &&
    form.execution.agentConnectionId ===
      blankDraft.execution.agentConnectionId &&
    form.execution.modelConnectionId ===
      blankDraft.execution.modelConnectionId &&
    form.execution.credentialProfileRef ===
      blankDraft.execution.credentialProfileRef &&
    form.modelId === blankDraft.modelId;
  const creationRunsOn = [
    chosenDefault && defaultRouteSelected ? 'Same as new chats' : undefined,
    creationRoute.text,
  ]
    .filter(Boolean)
    .join(' · ');

  function handleConfigureConnection() {
    const connectionId = selectedAgent?.execution?.agentConnectionId;
    if (!connectionId) return;
    navigationStore.navigate(
      `/customize/engines/${encodeURIComponent(connectionId)}`,
    );
  }

  return {
    DiscardModal,
    appConfig,
    availableSkills,
    availableTools,
    dirty,
    discardDraft,
    unsavedCount,
    saveState: agentSave.state,
    retrySave: () => void agentSave.retry(),
    editorId,
    draftInstructions,
    error:
      actionError ??
      (isCreating && !createEngineReady
        ? validationErrors.engine && inventory.isError
          ? 'Could not check readiness. Refresh and try again.'
          : validationErrors.engine
        : undefined) ??
      visibleRefreshError,
    form,
    handleDelete,
    handleDeselect,
    handleNew,
    handleRetryLoad: () => {
      bumpLoadRetry();
      void refetchAgent();
    },
    handleSave,
    integrationTools,
    isAcpManaged,
    isCreating,
    isEnriching,
    isLoading: editorIsLoading && !detailReadStalled,
    isLocked,
    isPlugin,
    isSaving,
    locked,
    loadError:
      blockingLoadError ??
      (detailReadStalled
        ? 'The request is taking longer than expected and has not returned yet.'
        : null),
    notFound: missingAgent,
    enableInFlight: materializeEngineAgent.isPending,
    handleEnableSelected: () => void handleEnableSelected(),
    handleConfigureConnection,
    readinessAgent,
    readinessIssue,
    selectedIsUnmaterializedEngine,
    toolsActivating,
    toolsActivationTimedOut,
    activationFailure: readinessAgent?.activationFailure,
    onRetryActivation: () => {
      bumpLoadRetry();
      void refetchAgent();
      void catalog.refetch();
      void refetchAgentTools?.();
    },
    onNavigate,
    selectedAgent,
    selectedSlug,
    setForm,
    setIsLocked,
    setSavedForm,
    copySource,
    creationRunsOn,
    refreshInventory: () => void refreshInventory(),
    refreshingInventory: inventory.isFetching,
    handleBlank,
    handleCopyAgent,
    handleDuplicate,
    handleFixAgent: navigateFix,
    engineKind,
    createdNotice:
      createdParam && !isCreating && form.name ? `${form.name} created.` : null,
    validationErrors,
  };
}
