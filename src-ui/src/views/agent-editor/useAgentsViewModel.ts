import { requiresAuthoredAgentPrompt } from '@kontourai/station-contracts/agent-validation';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  isAgentToolsActivatingError,
  useAgentQuery,
  useAgentToolsQuery,
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useMaterializeEngineAgentMutation,
  useModelConnectionsQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { AgentFixRoute } from '../../components/AgentReadinessCell';
import {
  type AgentRunnability,
  agentRunnability,
} from '../../components/agent-runnability';
import {
  type AgentData,
  useAgentActions,
  useAgentCatalogReconciling,
  useAgents,
} from '../../contexts/AgentsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useAIEnrich } from '../../hooks/useAIEnrich';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { useUrlSelection } from '../../hooks/useUrlSelection';
import type { NavigationView, Tool } from '../../types';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  defaultSelectableManagedRuntimeConnection,
  isAgentConnectionSelectable,
} from '../../utils/execution';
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
  createIsBlocked,
  createNewAgentForm,
  formFromAgent,
  groupAgentToolsByServer,
  isAgentFormDirty,
  resolveStationModelBinding,
  validateAgentForm,
} from './agentsViewUtils';
import type { AgentFormData } from './types';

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
  const liveAgents = useAgents();
  const readinessKnown = !useAgentCatalogReconciling();
  const appConfig = useConfig();
  const { createAgent, updateAgent, deleteAgent } = useAgentActions();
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
  /**
   * DESIGN.md §4 — creation is a two-beat flow: choose a starting point, then
   * fill the form it prepared. `startingPointChosen` is beat two, and
   * `copyPicking` is the "Copy an existing agent" detour between them.
   */
  const [startingPointChosen, setStartingPointChosen] = useState(false);
  const [copyPicking, setCopyPicking] = useState(false);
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
  /**
   * §3.2's engine question when the ANSWER is not derivable from the binding
   * "an installed agent CLI" chosen with none named yet. `null` means
   * "derive it", which is every persisted agent.
   */
  const [engineKindOverride, setEngineKindOverride] =
    useState<EngineKind | null>(null);
  /** A created Agent waiting for the form to read clean before we open it. */
  const [pendingCreatedSlug, setPendingCreatedSlug] = useState<string | null>(
    null,
  );
  const { data: agentConnections = [] } = useEngineConnectionsQuery() as {
    data?: ConnectionConfig[];
  };
  const { data: modelConnections = [] } = useModelConnectionsQuery() as {
    data?: ConnectionConfig[];
  };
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
  const [enableError, setEnableError] = useState<string | null>(null);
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
  const selectedCatalogAgent = agents.find(
    (agent) => agent.slug === selectedAgentSlug,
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
  const exposesStationTools =
    readinessKnown && selectedCatalogAgent?.engineId === 'station';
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
      setStartingPointChosen(false);
      setCopyPicking(false);
      setEngineKindOverride(null);
      setForm(blank);
      setSavedForm(blank);
      setIsLocked(true);
      setActionError(null);
      setValidationErrors({});
      setEnableError(null);
      return;
    }

    setIsCreating(true);
    if (createNavigationRef.current) {
      createNavigationRef.current = false;
      return;
    }

    const base = createNewAgentForm(undefined, defaultManagedRuntimeId);
    setStartingPointChosen(false);
    setCopyPicking(false);
    setEngineKindOverride(null);
    setForm(base);
    setSavedForm(base);
    setActionError(null);
    setValidationErrors({});
    setEnableError(null);
  }, [defaultManagedRuntimeId, urlSlug]);

  useEffect(() => {
    if (!authoritativeLoadedAgent || isCreating || draftDirty.current) {
      return;
    }

    const nextForm = formFromAgent(authoritativeLoadedAgent);
    setForm(nextForm);
    setSavedForm(nextForm);
    setIsLocked(true);
  }, [authoritativeLoadedAgent, isCreating]);

  // archive#3662: CREATE ONLY. A new Agent's form is built
  // before the connections query resolves, so it legitimately picks up the
  // managed runtime once it does. Applying the same fill to a LOADED Agent
  // re-created the binding the heal had just removed — an absent binding on a
  // persisted record is Station's own engine, not a form that has not loaded
  // yet, and the two are indistinguishable from inside this effect.
  useEffect(() => {
    if (!isCreating || !defaultManagedRuntimeId) {
      return;
    }
    setForm((current) =>
      current.execution.agentConnectionId
        ? current
        : {
            ...current,
            execution: {
              ...current.execution,
              agentConnectionId: defaultManagedRuntimeId,
            },
          },
    );
    setSavedForm((current) =>
      current.execution.agentConnectionId
        ? current
        : {
            ...current,
            execution: {
              ...current.execution,
              agentConnectionId: defaultManagedRuntimeId,
            },
          },
    );
  }, [defaultManagedRuntimeId, isCreating]);

  /**
   * Whether THIS engine delivers a system prompt of its own — the matrix
   * answer `validateAgentForm` needs. Hoisted out of `validate` because the
   * form has to say the field is required BEFORE the button is pressed
   * (archive#3741), and the button has to be gated on the same answer.
   */
  const engineDeliversNativePrompt =
    resolveEngineCapabilityMatrix(
      form.execution.agentConnectionId,
      agentConnections.find(
        (connection) => connection.id === form.execution.agentConnectionId,
      ),
    ).systemPrompt.state === 'native';
  /**
   *.and whether this particular agent must author one. The reserved
   * `station` Agent runs on Station's own prompt, so the same predicate the
   * save applies is the one the asterisk reads.
   */
  const promptIsRequired = requiresAuthoredAgentPrompt(
    form.slug,
    engineDeliversNativePrompt,
  );

  const formErrors = validateAgentForm(form, isCreating, {
    requiresPrompt: engineDeliversNativePrompt,
  });

  const validate = (): boolean => {
    // DESIGN.md §4: engine readiness is NOT a post-submit validation any
    // more. Create is disabled until an engine is chosen and that engine is
    // Ready (`createEngineReady` below), with the fixing action shown inline
    // beside the unready engine — so the state this error described can no
    // longer be reached by pressing the button. Since archive#3741 the same
    // holds for the required fields: Create is disabled while any of them is
    // empty, so these messages are reachable only from Save on a loaded
    // agent, never as the answer to pressing Create.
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
  const agentSave = useConfirmedWrite({
    write: (input: {
      slug: string;
      visit: number;
      snapshot: AgentFormData;
      patch: typeof patch;
    }) =>
      authority
        ? updateAgent(input.slug, input.patch, authority)
        : updateAgent(input.slug, input.patch),
    readBack: async (input) => {
      if (
        input.visit !== selectionVisitRef.current ||
        (authority && !authority.isCurrent())
      )
        return 'unknown';
      const result = await refetchAgent();
      if (result.isError || result.data?.slug !== input.slug) return 'unknown';
      const stored = formFromAgent(result.data as AgentData);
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
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'STATION_ENGINE_IS_APP_SETTING'
        ? { said: agentSaveErrorMessage(error) }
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
      destination.type === 'agent-edit' &&
      destination.slug === selectedSlug &&
      (authority?.isCurrent() ?? true),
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

  function handleNew(initialForm?: Partial<AgentFormData>) {
    if (dirty && !initialForm && urlSlug !== 'new') {
      // Same single decision; the URL effect prepares the blank form.
      urlSelect('new');
      return;
    }
    guard(() => {
      // When this action changes the URL, the URL effect must retain the form
      // prepared below instead of replacing the starting point just chosen.
      createNavigationRef.current = urlSlug !== 'new';
      urlSelect('new');
      setIsCreating(true);
      setStartingPointChosen(false);
      setCopyPicking(false);
      setEngineKindOverride(null);
      const base = createNewAgentForm(initialForm, defaultManagedRuntimeId);
      setForm(base);
      setSavedForm(base);
      setActionError(null);
      setValidationErrors({});
    });
  }

  /** §4 "Run it on Station": Station's engine, Basics + §3.3 + Instructions. */
  function handleStartWithModel() {
    setEngineKindOverride('model');
    setForm((current) => ({
      ...current,
      execution: {
        ...current.execution,
        agentConnectionId: defaultManagedRuntimeId,
        // Deliberately unset: "use the app default", the §3.3 picker's own
        // default option. This used to capture whichever connection was ready
        // AT THIS INSTANT, which wrote an empty id whenever the connections
        // query had not resolved yet and left Create permanently disabled
        // beside a picker listing a Ready connection (archive#3743).
        // `resolveStationModelBinding` reads the live list instead.
        modelConnectionId: '',
        runtimeOptions: {},
        modelOptions: {},
      },
    }));
    setStartingPointChosen(true);
  }

  /**
   * §4 "Wrap an installed agent CLI": the CLI is chosen in §3.2's radio list,
   * NOT here — binding the first enabled engine would create an agent on an
   * engine nobody named, and Create is gated on the choice being made.
   */
  function handleStartWithCli() {
    setEngineKindOverride('cli');
    setForm((current) => ({
      ...current,
      execution: {
        ...current.execution,
        agentConnectionId: '',
        modelConnectionId: '',
        runtimeOptions: {},
        modelOptions: {},
      },
    }));
    setStartingPointChosen(true);
  }

  /** §4 "Copy an existing agent": every field, name "<original> copy". */
  function handleCopyAgent(source: AgentData) {
    const copied = cloneableAgentFields(source);
    const next: AgentFormData = {
      ...createEmptyAgentForm(defaultManagedRuntimeId),
      ...copied,
      name: `${source.name} copy`,
      slug: `${source.slug}-copy`,
    };
    setEngineKindOverride(null);
    setForm(next);
    setSavedForm(next);
    setCopyPicking(false);
    setStartingPointChosen(true);
  }

  function handleDuplicate(source: AgentData) {
    guard(() => {
      setIsCreating(true);
      setStartingPointChosen(true);
      setCopyPicking(false);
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
    urlDeselect();
    // As in `handleSelect`: a dirty form's exit is the route guard's decision.
    if (dirty) return;
    setIsCreating(false);
    setEngineKindOverride(null);
    setActionError(null);
  }

  async function handleSave() {
    // Existing writes require the detail read for this exact route. A list
    // row alone cannot authorize a blank or mismatched form to overwrite it.
    if (!isCreating && !authoritativeLoadedAgent) return;
    if (authority && !authority.isCurrent()) {
      setActionError('Your access changed. Reopen this agent.');
      return;
    }
    // Keyboard/form submission reaches this handler without consulting the
    // disabled button. Do not create an Agent on an explicitly unready
    // connection just because another connection happens to be ready.
    if (isCreating && !createEngineReady) return;
    if (isSaving || !validate()) return;
    if (!isCreating) {
      if (
        !selectedSlug ||
        !unsavedCount ||
        agentSave.state.kind === 'unconfirmed'
      )
        return;
      await agentSave.run({
        slug: selectedSlug,
        visit: selectionVisitRef.current,
        snapshot: form,
        patch,
      });
      return;
    }
    const savedDuringVisit = selectionVisitRef.current;
    const stillOnSavedRecord = () =>
      selectionVisitRef.current === savedDuringVisit;
    try {
      setCreatingSave(true);
      setActionError(null);
      const savedSnapshot = structuredClone(form);
      if (isCreating) {
        const payload = buildAgentPayload(savedSnapshot, { isCreating: true });
        // Select the slug the SERVER assigned, not the one typed into the
        // form: the create response carries the persisted identity, and the
        // mutation has already invalidated the agents query — so the list
        // gains the row and this selects it, with no reload.
        const { data } = await createAgent(payload as any);
        const createdSlug = (data as { slug?: string })?.slug ?? form.slug;
        // The write landed and the list gains the row either way; only a
        // reader still on the create form is taken to the new Agent.
        if (!stillOnSavedRecord()) return;
        setSavedForm(savedSnapshot);
        setIsCreating(false);
        // §4: the editor opens on the new agent with one line saying so.

        // NOT `urlSelect(createdSlug)` here. `useUnsavedGuard` has a live
        // navigation guard registered for as long as the form reads dirty,
        // and it is still dirty in THIS tick — `setSavedForm` has not
        // rendered yet. `navigationStore.navigate` sees a guard, hands the
        // navigation to the discard prompt, and returns: the write landed,
        // the row appeared, and the app sat on `/agents/new` with the create
        // form already torn down — a blank pane after a successful create.
        // Caught live; the unit test could not see it because it does not
        // mount the guard. The effect below navigates on the first render
        // where the form is clean, so the guard has nothing to intercept.
        setPendingCreatedSlug(createdSlug);
      }
    } catch (err: unknown) {
      if (stillOnSavedRecord()) setActionError(agentSaveErrorMessage(err));
    } finally {
      setCreatingSave(false);
    }
  }

  async function handleDelete() {
    try {
      await deleteAgent(selectedSlug!);
      urlDeselect();
      setIsCreating(false);
    } catch (err: unknown) {
      setActionError(userFacingErrorMessage(err));
    }
  }

  // The collection is a projection, not the authority for whether an exact
  // persisted Agent exists. Immediately after a durable write its row can be
  // absent while the runtime catalog reconciles, even though the detail read
  // has already returned the complete enriched Agent projection. Use that
  // exact-slug detail as the bounded fallback so the editor keeps its actions
  // without guessing ownership from the route. The detail projection carries
  // the same plugin/engineConnectionType facts as the collection, so ACP and
  // plugin Agents remain locked; a missing or mismatched detail fails closed.
  const selectedAgent =
    authoritativeLoadedAgent ??
    allAgents.find((agent) => agent.slug === selectedSlug);
  const isPlugin = !!selectedAgent?.plugin && !isCreating;
  const isAcp = selectedAgent?.engineConnectionType === 'acp';
  // (archive#3027 follow-up): `engineDefault` is NOT a lock any more.
  // It used to be, and the result was a six-tab editor with every field
  // disabled, a Delete that did nothing, and a Save styled as an active
  // primary that could never save — for the only four agents a fresh install
  // had. Engine agents are now materialized as ordinary files
  // (`materializeEngineAgent`), so they are editable and deletable like any
  // other Agent, and the Skills tab's `+ Add` (which keys off this same
  // `locked`) is finally reachable on a fresh home.
  //
  // What remains: a PLUGIN-owned agent (unlockable, and it says so) and an
  // ACP-connection-owned one (genuinely read-only — its configuration lives
  // in the connection, and the pane renders the ownership sentence plus a
  // "Configure in Customize" action rather than a dead primary).
  const locked = !!(isPlugin && isLocked) || !!isAcp;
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
  const error = actionError ?? visibleRefreshError;
  const editorId = isCreating ? '__new__' : (selectedSlug ?? null);

  // one predicate, shared with the New Chat picker and Home's
  // recommendation card. A row this pane calls Not set up is by construction
  // the same row the picker calls Not set up.
  // The runtime tried to activate this Agent and gave up, and said why. A
  // different state from "still activating" and from a plain unavailable row:
  // it has a cause and a retry, and the pane owes the user both.
  const activationFailure = !isCreating
    ? (selectedCatalogAgent?.activationFailure ??
      selectedAgent?.activationFailure)
    : undefined;

  const selectedRunnability: AgentRunnability | undefined =
    !isCreating && selectedAgent ? agentRunnability(selectedAgent) : undefined;
  // An engine identity with no file behind it has nothing to edit — the
  // detail read 404s. Render its state and its ONE action instead of an
  // "Agent not found" dead end.
  const selectedIsUnmaterializedEngine =
    !isCreating && selectedAgent?.engineDefault === true;
  const materializeEngineAgent = useMaterializeEngineAgentMutation();
  async function handleEnableSelected() {
    const enable =
      selectedRunnability && !selectedRunnability.runnable
        ? selectedRunnability.enable
        : undefined;
    if (!enable) return;
    setEnableError(null);
    try {
      const { data } = await materializeEngineAgent.mutateAsync(
        enable.engineConnectionId,
      );
      const slug = (data as { slug?: string })?.slug;
      if (slug) urlSelect(slug);
    } catch (err: any) {
      setEnableError(userFacingErrorMessage(err));
    }
  }

  /**
   * §3.2's engine answer. Derived from the binding for every persisted agent
   * Station's own engine is an ABSENT binding, not a missing one — and
   * taken from the explicit override only while creating, where "a CLI, not
   * yet named" is a state the binding cannot represent.
   */
  const formBoundConnection = agentConnections.find(
    (connection) => connection.id === form.execution.agentConnectionId,
  );
  const stationModelBinding = resolveStationModelBinding({
    modelConnectionId: form.execution.modelConnectionId,
    modelConnections,
    appConfig,
  });
  const derivedEngineKind: EngineKind =
    resolveEngineCapabilityMatrix(
      form.execution.agentConnectionId,
      formBoundConnection,
    ).engineId === 'station'
      ? 'model'
      : 'cli';
  const engineKind: EngineKind = engineKindOverride ?? derivedEngineKind;

  /**
   * DESIGN.md §4: Create is disabled until an engine is chosen AND that
   * engine is Ready. Both halves are the SERVER's: a Station-engine agent
   * needs a selectable managed runtime connection
   * (`defaultSelectableManagedRuntimeConnection` reads `status`), a CLI agent
   * needs its own chosen connection selectable. Nothing here re-derives
   * readiness from anything the server did not compute.
   */
  const createEngineReady = createEngineIsReady({
    engineKind,
    // Station's own engine runs on a MODEL connection — that, not the
    // presence of a managed agent-runtime connection, is what decides whether
    // it can answer. The first cut asked for the latter and disabled Create
    // on a home with a perfectly ready model connection  It is
    // the same question §3.3's inline repair answers, and now literally the
    // same derivation: §3.3 renders `stationModelBinding.reason` when this is
    // false, so the gate and the explanation beside it cannot disagree
    // (archive#3743).
    stationEngineSelectable: stationModelBinding.kind === 'resolved',
    namedCliEngineSelectable: isAgentConnectionSelectable(formBoundConnection),
  });
  /**
   * archive#3741: Create refused with "System prompt is required" for a field
   * the form never marked, on a section the person was not looking at. The
   * field says it is required now, and pressing Create is not how you find
   * out — the button is disabled while the form is incomplete, exactly as it
   * already was for an unready engine.
   */
  const createBlocked = createIsBlocked({
    isCreating,
    engineReady: createEngineReady,
    formErrors,
  });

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
    checkSave: agentSave.check,
    editorId,
    enrich,
    error,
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
    isAcp,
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
    notFound: notFound && !selectedIsUnmaterializedEngine,
    enableError,
    enableInFlight: materializeEngineAgent.isPending,
    handleEnableSelected: () => void handleEnableSelected(),
    handleConfigureConnection,
    selectedRunnability,
    selectedIsUnmaterializedEngine,
    toolsActivating,
    toolsActivationTimedOut,
    activationFailure,
    onRetryActivation: () => {
      bumpLoadRetry();
      void refetchAgent();
      void refetchAgentTools?.();
    },
    onNavigate,
    selectedAgent,
    selectedSlug,
    setForm,
    setIsLocked,
    setSavedForm,
    startingPointChosen,
    copyPicking,
    setCopyPicking,
    handleStartWithModel,
    handleStartWithCli,
    handleCopyAgent,
    handleDuplicate,
    handleFixAgent: navigateFix,
    engineKind,
    setEngineKindOverride,
    createBlocked,
    promptIsRequired,
    createdNotice:
      createdParam && !isCreating && form.name ? `${form.name} created.` : null,
    stationConnectionId: defaultManagedRuntimeId,
    validationErrors,
  };
}
