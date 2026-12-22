import { agentId } from '@kontourai/station-contracts/agent-identity';
import { environmentId as toEnvironmentId } from '@kontourai/station-contracts/execution-target';
import type { ProjectIdentityView } from '@kontourai/station-contracts/project-identity';
import {
  type DelegatedTaskHandle,
  type DelegationTargetOption,
  isApiRequestScope,
  useDelegateOrchestrationTaskMutation,
  useDelegationOptionsQuery,
  useFeaturePreviewsQuery,
  usePeerCredentialsQuery,
  useSshEnvironmentsQuery,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  useScopedProjectIdentityQuery,
  useScopedProjectQuery,
} from '../../contexts/ProjectsContext';
import { useTaskConnectionAccess } from '../../hooks/useTaskConnectionAccess';
import {
  CONNECTION_SETUP_RETURN_EVENT,
  openConnectionsModal,
} from '../../lib/connectionModalEvents';
import {
  executionRoutes,
  peerPlacementRefusals,
  peerStationLabel,
  sshPlacementRefusals,
} from '../../utils/executionPlacement';
import {
  AMBIGUOUS_SSH_NOTICE,
  ENVIRONMENTS_UNAVAILABLE_NOTICE,
  MISSING_ENVIRONMENT_NOTICE,
} from '../../utils/executionPlacementNotices';
import { describeStationFailure } from '../../utils/stationFailure';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { ErrorState } from '../state';
import { FleetPlacement } from './FleetPlacement';
import { PortableProjectNotices } from './PortableProjectNotices';
import { useFleetPlacement } from './useFleetPlacement';

interface DelegationLauncherProps {
  isOpen: boolean;
  apiBase: string;
  projectSlug?: string;
  projectName?: string | null;
  currentAgentId?: string;
  currentModel?: string | null;
  initialEnvironmentId?: string;
  executionAgentId?: string;
  expectedDefinitionFingerprint?: string;
  providerOptions?: Record<string, unknown>;
  parentTaskId?: string;
  parentTaskLabel?: string;
  initialPrompt?: string;
  onDraftChange?: (prompt: string) => void;
  title?: string;
  submitLabel?: string;
  routingExpanded?: boolean;
  onClose: () => void;
  onDelegated: (
    task: DelegatedTaskHandle,
    targetName: string,
    placement: { stationName: string; prompt: string },
  ) => void;
}

type TargetOption = {
  id: DelegationTargetOption['id'];
  value: string;
  name: string;
  detail: string;
  ready: boolean;
  unavailableReason?: string;
  defaultModel?: string;
  models: DelegationTargetOption['models'];
};

/**
 * Named placement states for personal-peer portable execution (#480/#1964).
 * Every state names what is known; none guesses a target and none falls back
 * to receiver-local slug/path or local execution when portable intent cannot
 * be formed. A comparison is advisory. The receiver admits each turn.
 */
const PORTABLE_RESOURCE_CHOICE_NOTICE =
  'Choose which Project resource to place on the selected Station.';
const PORTABLE_SSH_UNSUPPORTED_NOTICE =
  'This Project can\u2019t be placed on an SSH Station in this flow.';
const PEER_CANNOT_OPERATE_NOTICE =
  'This paired Station\u2019s credential can\u2019t start work there. Pair it again with permission to run work, or choose another Station.';
const PORTABLE_SSH_UNSUPPORTED_GUIDANCE =
  'Choose a paired Station, or This Station to run it here.';
const PORTABLE_OFFER_UNVERIFIED_NOTICE =
  'Offer not verified from here; the selected Station confirms it on submit.';
const PORTABLE_AUTHORITY_STALE_NOTICE =
  'Station access changed before the task could start. The draft is kept; choose the Station again and retry.';

type PlacementResource = {
  id: string;
  name: string;
};

/** Public repo labels/ids only — never paths, slugs or credentials. */
function placementResources(
  identity: ProjectIdentityView | undefined,
): PlacementResource[] {
  return (identity?.identity.repos ?? []).map((repo) => ({
    id: repo.id,
    name: repo.label ?? repo.id,
  }));
}

export function DelegationLauncher({
  isOpen,
  apiBase,
  projectSlug,
  projectName,
  currentAgentId,
  currentModel,
  initialEnvironmentId,
  executionAgentId,
  expectedDefinitionFingerprint,
  providerOptions,
  parentTaskId,
  parentTaskLabel,
  initialPrompt = '',
  onDraftChange,
  title = 'Delegate a task',
  submitLabel = 'Delegate',
  routingExpanded = false,
  onClose,
  onDelegated,
}: DelegationLauncherProps) {
  const formId = useId();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const wasOpenRef = useRef(false);
  const {
    data: environments,
    isSuccess: environmentsLoaded,
    isError: environmentsFailed,
    refetch: refreshSsh,
  } = useSshEnvironmentsQuery({
    enabled: isOpen,
  });
  const {
    data: project,
    isSuccess: projectLoaded,
    isError: projectFailed,
    refetch: retryProject,
  } = useScopedProjectQuery(projectSlug ?? '', {
    enabled: isOpen && Boolean(projectSlug),
  });
  // #790 (#765 D4): Stations paired via `station environment peers add` are
  // selectable delegation targets. The server's `resolveTarget` already falls
  // back from SSH to the outbound peer-credential store for a
  // `{ kind: 'saved' }` environment id, so listing peers here is the only
  // missing wiring. `GET /api/environments/peers` is `access:manage`-gated
  // for a remote caller — a non-operator browser session 403s, so peers are
  // rendered only on success, exactly like the Computers page.
  const requestScope = useHostRequestAuthorityScope();
  const { canEnroll } = useTaskConnectionAccess(requestScope, isOpen);
  const peerCredentialsQuery = usePeerCredentialsQuery({
    enabled: isOpen && !!requestScope,
    requestScope,
  });
  const fleet = useFeaturePreviewsQuery(
    apiBase,
    { enabled: isOpen && !!requestScope && !!projectSlug },
    requestScope,
  ).data?.some((item) => item.id === STATION_FLEET_PREVIEW && item.enabled);
  const { peerStations, ambiguous: ambiguousSsh } = useMemo(
    () =>
      executionRoutes(
        environments,
        environmentsLoaded && peerCredentialsQuery.isSuccess
          ? peerCredentialsQuery.data
          : undefined,
      ),
    [
      environments,
      environmentsLoaded,
      peerCredentialsQuery.data,
      peerCredentialsQuery.isSuccess,
    ],
  );
  // Portable identity loads under the CAPTURED current Home/authority +
  // Project scope, keyed by all three — a late response for a previous
  // Home/authority/Project can never satisfy the current selection. The
  // browser reads the prepared identity only; it never uses a stored peer
  // secret and never prepares/attaches implicitly.
  const {
    data: projectIdentity,
    isSuccess: identityLoaded,
    isError: identityFailed,
    error: identityError,
    refetch: retryIdentity,
  } = useScopedProjectIdentityQuery(projectSlug ?? '', {
    enabled: isOpen && Boolean(projectSlug),
    // Identity-lifetime binding (#480 review): the selected Project's local
    // id joins the cache key and validates the response, so a same-Home
    // same-slug delete/recreate can never serve the previous incarnation's
    // portable id or resources from cache or a late response.
    expectedProjectId: project?.id,
  });
  const configuredEnvironmentId =
    project?.defaultEnvironment?.kind === 'saved'
      ? project.defaultEnvironment.id
      : 'current';
  const mutation = useDelegateOrchestrationTaskMutation(apiBase);
  // The saved connection changed after the recheck, so the server started
  // nothing. The recovery is the one the recheck itself offers.
  const destinationRefused =
    mutation.error instanceof Error &&
    'code' in mutation.error &&
    mutation.error.code === 'receiver_execution_authority_changed';

  // Null follows the Project default; an explicit choice survives inventory
  // refreshes. Missing inventory must never substitute the current machine.
  const [chosenEnvironmentId, setEnvironmentId] = useState<string | null>(
    initialEnvironmentId ?? null,
  );
  const environmentId = chosenEnvironmentId ?? configuredEnvironmentId;
  // Only an unset choice follows the default. An unavailable explicit choice
  // stays selected until the user chooses a replacement.
  const [chosenResourceId, setChosenResourceId] = useState<string | null>(null);
  // Set when Home/authority went stale across the submit await: the draft,
  // Project, resource and machine choice are kept; nothing is redispatched.
  const [authorityStale, setAuthorityStale] = useState(false);
  const projectDefaultsUnavailable =
    Boolean(projectSlug) &&
    (!projectLoaded || !project) &&
    chosenEnvironmentId === null;
  const {
    data: delegationOptions,
    error: discoveryError,
    isFetching: isDiscovering,
    refetch: retryDiscovery,
  } = useDelegationOptionsQuery(
    environmentId === 'current'
      ? { ...(projectSlug ? { projectSlug } : {}) }
      : { environmentId },
    apiBase,
    { enabled: isOpen && !projectDefaultsUnavailable, requestScope },
  );

  const discoveryMatchesEnvironment =
    environmentId === 'current'
      ? delegationOptions?.environment.kind === 'current'
      : delegationOptions?.environment.id === environmentId;
  const targets = useMemo<TargetOption[]>(() => {
    if (projectDefaultsUnavailable || !discoveryMatchesEnvironment) return [];
    return (delegationOptions?.targets ?? []).map((option) => ({
      id: option.id,
      value: `agent:${option.id}`,
      name: option.name,
      detail: 'Agent',
      ready: option.ready,
      unavailableReason: option.unavailableReason,
      defaultModel: option.defaultModel,
      models: option.models,
    }));
  }, [
    delegationOptions,
    discoveryMatchesEnvironment,
    projectDefaultsUnavailable,
  ]);

  const currentTargetId = currentAgentId;
  const currentTarget = currentTargetId
    ? `agent:${currentTargetId}`
    : undefined;

  const defaultTarget = useMemo(() => {
    const current = currentTarget
      ? targets.find((target) => target.value === currentTarget)
      : undefined;
    return (
      current?.value ?? targets.find((target) => target.ready)?.value ?? ''
    );
  }, [currentTarget, targets]);

  const [prompt, setPrompt] = useState(initialPrompt);
  const [target, setTarget] = useState(defaultTarget);
  const [model, setModel] = useState(currentModel ?? '');
  const [showRouting, setShowRouting] = useState(routingExpanded);
  const [setupRequestId, setSetupRequestId] = useState<string | null>(null);
  useEffect(() => {
    if (!setupRequestId) return;
    const resume = (event: Event) => {
      if (
        !(event instanceof CustomEvent) ||
        event.detail?.setupRequestId !== setupRequestId
      )
        return;
      setSetupRequestId(null);
      void peerCredentialsQuery.refetch();
      void retryDiscovery();
    };
    window.addEventListener(CONNECTION_SETUP_RETURN_EVENT, resume);
    return () =>
      window.removeEventListener(CONNECTION_SETUP_RETURN_EVENT, resume);
  }, [setupRequestId, peerCredentialsQuery.refetch, retryDiscovery]);
  // Public repo labels/ids for the portable placement selector. The declared
  // execution-root repo wins; a sole repo is unambiguous; anything else
  // requires an explicit choice — never a guess.
  const identityResources = useMemo(
    () => placementResources(projectIdentity),
    [projectIdentity],
  );
  const declaredDefaultResourceId =
    projectIdentity?.identity.executionRoot &&
    identityResources.some(
      (resource) =>
        resource.id === projectIdentity.identity.executionRoot?.repoId,
    )
      ? projectIdentity.identity.executionRoot.repoId
      : null;
  const defaultResourceId =
    declaredDefaultResourceId ??
    (identityResources.length === 1 ? identityResources[0].id : null);
  const resourceId = chosenResourceId ?? defaultResourceId;
  const resourceAvailable = identityResources.some(
    (resource) => resource.id === resourceId,
  );
  const resourceChoiceUnavailable =
    chosenResourceId !== null && !resourceAvailable;

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setPrompt(initialPrompt);
      setTarget(defaultTarget);
      setEnvironmentId(initialEnvironmentId ?? null);
      setChosenResourceId(null);
      setAuthorityStale(false);
      setModel(defaultTarget === currentTarget ? (currentModel ?? '') : '');
      setShowRouting(routingExpanded);
      mutation.reset();
      requestAnimationFrame(() => promptRef.current?.focus());
    }
    if (!isOpen) {
      setSetupRequestId(null);
      setEnvironmentId(null);
      setChosenResourceId(null);
    }
    wasOpenRef.current = isOpen;
  }, [
    currentModel,
    currentTarget,
    defaultTarget,
    initialEnvironmentId,
    initialPrompt,
    isOpen,
    mutation.reset,
    routingExpanded,
  ]);

  useEffect(() => {
    if (!isOpen || target || !defaultTarget) return;
    setTarget(defaultTarget);
    setModel(
      environmentId === 'current' && defaultTarget === currentTarget
        ? (currentModel ?? '')
        : '',
    );
  }, [
    currentModel,
    currentTarget,
    defaultTarget,
    environmentId,
    isOpen,
    target,
  ]);

  const selectedTarget = targets.find((option) => option.value === target);
  const unavailableTargets = targets.filter((option) => !option.ready);
  const selectedEnvironment =
    environmentsLoaded && !ambiguousSsh.has(environmentId)
      ? environments?.find(
          (environment) => environment.profile.environmentId === environmentId,
        )
      : undefined;
  const selectedPeer = peerStations.find(
    (peer) => peer.environmentId === environmentId,
  );
  const selectedEnvironmentName =
    environmentId === 'current'
      ? 'This Station'
      : (selectedEnvironment?.profile.name ??
        (selectedPeer ? peerStationLabel(selectedPeer) : undefined) ??
        (discoveryMatchesEnvironment
          ? delegationOptions?.environment.name
          : undefined) ??
        'Selected Station');
  // Personal-peer portable placement is ONLY the paired-peer selection for an
  // already-linked Project. Current-Station execution keeps its explicit
  // local workspace semantics. A Project selected for an SSH Station is
  // REFUSED with a named repair state — choosing a transport is not consent
  // to substitute a different same-named Project, so no slug/path/local
  // dispatch is possible there. No-Project SSH delegation is unaffected.
  const isPeerEnvironment = selectedPeer !== undefined;
  const isSshEnvironment =
    selectedEnvironment !== undefined && !isPeerEnvironment;
  const portablePlacement = Boolean(projectSlug) && isPeerEnvironment;
  // SSH + linked Project: blocked outright, never dispatched. The start
  // composer's Station list reads the same rule and never offers it.
  const sshRefusals =
    isSshEnvironment && selectedEnvironment
      ? sshPlacementRefusals(selectedEnvironment.profile, Boolean(projectSlug))
      : [];
  const sshProjectBlocked = sshRefusals.includes('ssh-with-project');
  const peerCannotOperate =
    selectedPeer !== undefined &&
    peerPlacementRefusals(selectedPeer).includes('peer-cannot-operate');
  const portableProjectId = portablePlacement
    ? projectIdentity?.identity.id
    : undefined;
  const portableIdentityPending =
    portablePlacement && !identityLoaded && !identityFailed;
  const portableIdentityFailure = portablePlacement && identityFailed;
  const portableResourceMissing =
    portablePlacement && identityLoaded && identityResources.length === 0;
  const portableResourceChoiceRequired =
    portablePlacement &&
    identityLoaded &&
    ((identityResources.length > 1 && !resourceId) ||
      resourceChoiceUnavailable);
  const portableProjectUnavailable =
    portablePlacement && (!projectLoaded || !project?.id);
  const portableProjectInvalid =
    portableProjectUnavailable && (projectFailed || projectLoaded);
  const portableReady =
    portablePlacement &&
    !portableProjectUnavailable &&
    identityLoaded &&
    Boolean(portableProjectId) &&
    resourceAvailable;
  // Defense-in-depth over the SDK key/response binding: cached success data
  // (or a hook caller that did not pass expectedProjectId) could still name
  // a previous incarnation of the SAME slug. The selected Project record is
  // the owner of the answer — mismatch is a named blocked state, never a
  // dispatch and never a fallback to slug/path/local.
  const identityIncarnationMismatch = Boolean(
    portablePlacement &&
      identityLoaded &&
      typeof project?.id === 'string' &&
      projectIdentity?.association.localProjectId !== project.id,
  );
  const portableBlocked =
    portablePlacement && (!portableReady || identityIncarnationMismatch);
  const portableResourceName = portableReady
    ? (identityResources.find((resource) => resource.id === resourceId)?.name ??
      resourceId)
    : null;
  const overrideSelected = Boolean(
    executionAgentId && selectedTarget?.id === currentAgentId,
  );
  const engineBinding = overrideSelected
    ? delegationOptions?.targets.find(
        (entry) => entry.id === executionAgentId && entry.executionDefault,
      )
    : undefined;
  const targetModels = overrideSelected
    ? (engineBinding?.models ?? [])
    : (selectedTarget?.models ?? []);
  const overrideUnavailable =
    overrideSelected &&
    (!engineBinding?.executionReady ||
      (expectedDefinitionFingerprint &&
        delegationOptions?.targets.find((entry) => entry.id === currentAgentId)
          ?.definitionFingerprint !== expectedDefinitionFingerprint));
  const resolvedModelId =
    model.trim() ||
    (overrideSelected
      ? engineBinding?.defaultModel
      : selectedTarget?.defaultModel) ||
    '';
  const resolvedModelName = resolvedModelId
    ? (targetModels.find(
        (option) =>
          option.id === resolvedModelId ||
          option.originalId === resolvedModelId,
      )?.name ?? resolvedModelId)
    : null;
  const missingDestination =
    environmentId !== 'current' && !selectedEnvironment && !selectedPeer;
  const danglingDefaultEnvironment =
    missingDestination &&
    environmentId === configuredEnvironmentId &&
    environmentsLoaded &&
    peerCredentialsQuery.isSuccess &&
    !ambiguousSsh.has(environmentId);
  const environmentUnavailable = Boolean(
    projectDefaultsUnavailable ||
      missingDestination ||
      sshRefusals.includes('ssh-unverified') ||
      peerCannotOperate,
  );

  const comparisonIntent =
    fleet &&
    projectSlug &&
    project?.id &&
    projectLoaded &&
    identityLoaded &&
    projectIdentity?.association.localProjectId === project.id &&
    resourceAvailable &&
    resourceId &&
    selectedTarget
      ? {
          projectSlug,
          localProjectId: project.id,
          portableProjectId: projectIdentity.identity.id,
          resourceId,
          agentId: selectedTarget.id,
          ...(model.trim() ? { model: model.trim() } : {}),
          ...(overrideSelected && executionAgentId
            ? { executionAgentId, expectedDefinitionFingerprint }
            : {}),
        }
      : undefined;
  const {
    pin,
    checking,
    pinInvalid,
    comparisonFailed,
    authority,
    choose: choosePlacement,
    reviewConnection,
    recheckDestination,
  } = useFleetPlacement(
    isOpen,
    requestScope,
    comparisonIntent,
    selectedPeer,
    selectedEnvironment?.profile,
    refreshSsh,
  );
  if (!isOpen || setupRequestId) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      !selectedTarget?.ready ||
      pinInvalid ||
      checking ||
      mutation.isPending ||
      overrideUnavailable ||
      !prompt.trim() ||
      environmentUnavailable ||
      portableBlocked ||
      sshProjectBlocked ||
      isDiscovering ||
      discoveryError
    )
      return;
    // Capture every intent scalar BEFORE the await: a late Home/authority
    // switch must refuse the dispatch, never redirect it, and a stale
    // response after the await must not open a result for the new scope.
    // apiBase + requestScope are frozen as immutable PER-INVOCATION values
    // (scalars only — never the isCurrent function or any credential) and
    // passed through the SDK transport's authority guards, so a rotation
    // across the awaits refuses instead of dispatching the old intent under
    // new credentials, and a late hook re-render cannot redirect it.
    const capturedScope = requestScope;
    const invocationScope = isApiRequestScope(capturedScope)
      ? {
          apiBase: capturedScope.apiBase,
          authorityKey: capturedScope.authorityKey,
        }
      : undefined;
    const invocationApiBase = invocationScope?.apiBase ?? apiBase;
    const capturedDraft = prompt;
    const capturedPrompt = prompt.trim();
    const capturedEnvironmentId = environmentId;
    const capturedTargetId = selectedTarget.id;
    const capturedTargetName = selectedTarget.name;
    const capturedStationName = selectedEnvironmentName;
    const capturedModel = model.trim();
    const capturedParentTaskId = parentTaskId;
    const capturedWorkspace = projectSlug
      ? portablePlacement && portableProjectId && resourceId
        ? {
            kind: 'project-portable' as const,
            portableProjectId,
            resourceId,
          }
        : { kind: 'project' as const, projectSlug }
      : undefined;
    if (capturedScope?.isCurrent() === false) {
      setAuthorityStale(true);
      return;
    }
    try {
      if (pin || selectedEnvironment) {
        const confirmed = await recheckDestination();
        if (!capturedScope?.isCurrent()) {
          setAuthorityStale(true);
          return;
        }
        if (!confirmed) return;
      }
      const task = await mutation.mutateAsync({
        input: {
          prompt: capturedPrompt,
          ...(selectedPeer
            ? { expectedPeerUpdatedAt: selectedPeer.updatedAt }
            : {}),
          // The entry the recheck above confirmed. It can still be replaced
          // before the server resolves it.
          ...(selectedEnvironment
            ? { expectedSshProfileId: selectedEnvironment.profile.id }
            : {}),
          target: {
            environment:
              capturedEnvironmentId === 'current'
                ? { kind: 'current' }
                : { kind: 'saved', id: toEnvironmentId(capturedEnvironmentId) },
            agent:
              overrideSelected && executionAgentId
                ? {
                    kind: 'agent-execution-override',
                    agent: capturedTargetId,
                    executionAgent: agentId(executionAgentId),
                    ...(expectedDefinitionFingerprint
                      ? { expectedDefinitionFingerprint }
                      : {}),
                  }
                : capturedTargetId,
            ...(capturedModel
              ? {
                  model: {
                    override: capturedModel,
                    ...(providerOptions ? { options: providerOptions } : {}),
                  },
                }
              : {}),
            ...(capturedWorkspace ? { workspace: capturedWorkspace } : {}),
          },
          ...(capturedParentTaskId
            ? { parentTaskId: capturedParentTaskId }
            : {}),
        },
        apiBase: invocationApiBase,
        ...(invocationScope ? { requestScope: invocationScope } : {}),
      });
      if (capturedScope?.isCurrent() === false) {
        // The dispatch already happened under the captured authority; the
        // late UI effect must not: keep the draft and name the staleness.
        setAuthorityStale(true);
        return;
      }
      // A child Session is a local navigation target only for a local launch.
      // A saved destination may reuse an ID that exists here.
      onDelegated(
        capturedEnvironmentId === 'current'
          ? { ...task, activityThreadId: task.sessionId }
          : task,
        capturedTargetName,
        {
          stationName: capturedStationName,
          prompt: capturedDraft,
        },
      );
    } catch {
      // React Query exposes the actionable error inline and keeps the draft,
      // Project/resource and machine choice: no automatic redispatch, and a
      // transport failure is never labeled 'not offered'.
    }
  };

  return (
    <Dialog
      title={title}
      subtitle={`Start resumable work${projectName ? ` for ${projectName}` : ''}.`}
      closeLabel="Close delegation"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={
              mutation.isPending ||
              checking ||
              pinInvalid ||
              isDiscovering ||
              Boolean(discoveryError) ||
              !prompt.trim() ||
              !selectedTarget?.ready ||
              overrideUnavailable ||
              environmentUnavailable ||
              portableBlocked ||
              sshProjectBlocked
            }
          >
            {checking
              ? 'Checking Station…'
              : mutation.isPending
                ? 'Starting…'
                : submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.stopPropagation();
          void submit(event);
        }}
      >
        <div className="delegation-launcher__body">
          {parentTaskId && (
            <div className="delegation-launcher__parent">
              <span>Child worker of</span>
              <strong title={parentTaskLabel ?? parentTaskId}>
                {parentTaskLabel ?? 'this task'}
              </strong>
            </div>
          )}

          <label>
            Task
            <textarea
              ref={promptRef}
              disabled={checking}
              value={prompt}
              rows={5}
              placeholder="Implement the next bounded backlog item and verify it locally…"
              onChange={(event) => {
                setPrompt(event.target.value);
                onDraftChange?.(event.target.value);
              }}
            />
          </label>

          <div className="delegation-launcher__routing-summary">
            <div aria-live="polite">
              <span>Running with</span>
              <strong>
                {selectedTarget?.name ??
                  (isDiscovering
                    ? 'Checking available workers…'
                    : 'No ready worker')}
              </strong>
              <small>
                {[
                  resolvedModelName,
                  selectedEnvironmentName,
                  portableResourceName,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
            <Button
              variant="secondary"
              size="sm"
              aria-expanded={showRouting}
              aria-controls="delegation-launcher-routing"
              onClick={() => setShowRouting((value) => !value)}
            >
              {showRouting ? 'Hide routing' : 'Change routing'}
            </Button>
          </div>

          {comparisonIntent &&
            requestScope &&
            peerStations.length > 0 &&
            !checking &&
            !mutation.isPending && (
              <FleetPlacement
                key={JSON.stringify([
                  authority,
                  comparisonIntent,
                  environmentId,
                  peerStations.map((peer) => [
                    peer.environmentId,
                    peer.updatedAt,
                  ]),
                ])}
                scope={requestScope}
                peers={peerStations}
                intent={comparisonIntent}
                resourceName={
                  identityResources.find((repo) => repo.id === resourceId)
                    ?.name ?? comparisonIntent.resourceId
                }
                onChoose={(input) => {
                  reviewConnection();
                  choosePlacement(input);
                  if (destinationRefused) mutation.reset();
                  setEnvironmentId(input.destinations[0]!.environmentId);
                  setChosenResourceId(input.resourceId);
                  setAuthorityStale(false);
                }}
              />
            )}
          {(pinInvalid || comparisonFailed || destinationRefused) && (
            <ErrorState
              variant="compact"
              title="This destination could not be confirmed."
              description={
                ambiguousSsh.has(environmentId)
                  ? AMBIGUOUS_SSH_NOTICE
                  : 'Your draft is saved here. Check availability or choose another Station.'
              }
            />
          )}
          {canEnroll && (
            <Button
              disabled={checking}
              onClick={() => {
                const id = randomCorrelationId();
                setSetupRequestId(id);
                openConnectionsModal({
                  mode: 'connect-station',
                  setupRequestId: id,
                  projectName: projectName ?? undefined,
                  peerOnly: true,
                });
              }}
            >
              Connect a Station for this task
            </Button>
          )}

          {discoveryError && (
            <ErrorState
              variant="compact"
              title={describeStationFailure(discoveryError).body}
              onRetry={() => void retryDiscovery()}
            />
          )}
          {(projectDefaultsUnavailable || portableProjectUnavailable) && (
            <p
              className="delegation-launcher__hint"
              role={
                projectFailed || portableProjectInvalid ? 'alert' : 'status'
              }
            >
              {portableProjectUnavailable
                ? portableProjectInvalid
                  ? 'Project details could not be verified. Retry before placing this task.'
                  : 'Checking Project details before placing this task.'
                : projectFailed
                  ? "Couldn't load the Project's execution defaults."
                  : 'Checking Project execution defaults before choosing a Station.'}
              {(projectFailed || portableProjectInvalid) && (
                <Button
                  variant="ghost"
                  tone="link"
                  size="sm"
                  onClick={() => void retryProject()}
                >
                  Retry Project
                </Button>
              )}
            </p>
          )}
          {missingDestination &&
            !pinInvalid &&
            !danglingDefaultEnvironment &&
            !environmentsFailed && (
              <p className="delegation-launcher__hint" role="status">
                {ambiguousSsh.has(environmentId)
                  ? AMBIGUOUS_SSH_NOTICE
                  : environmentsLoaded &&
                      (peerCredentialsQuery.isSuccess ||
                        peerCredentialsQuery.isError)
                    ? 'This task connection is unavailable. Choose a different Station or reconnect.'
                    : 'Checking the task connection…'}
              </p>
            )}
          {danglingDefaultEnvironment && (
            <p className="delegation-launcher__hint" role="status">
              {MISSING_ENVIRONMENT_NOTICE}
            </p>
          )}
          {environmentsFailed && environmentId !== 'current' && !pinInvalid && (
            <p className="delegation-launcher__hint" role="alert">
              {ENVIRONMENTS_UNAVAILABLE_NOTICE}
            </p>
          )}
          {peerCannotOperate && (
            <p className="delegation-launcher__hint" role="alert">
              {PEER_CANNOT_OPERATE_NOTICE}
            </p>
          )}
          {sshProjectBlocked && (
            <div className="delegation-launcher__discovery-error" role="alert">
              <span>{PORTABLE_SSH_UNSUPPORTED_NOTICE}</span>
              <span className="delegation-launcher__hint">
                {PORTABLE_SSH_UNSUPPORTED_GUIDANCE}
              </span>
            </div>
          )}
          <PortableProjectNotices
            pending={portableIdentityPending}
            failed={portableIdentityFailure}
            error={identityError}
            mismatch={identityIncarnationMismatch}
            missingResource={portableResourceMissing}
            setupSlug={fleet ? projectSlug : undefined}
            retry={() => void retryIdentity()}
          />
          {portableResourceChoiceRequired && (
            <p className="delegation-launcher__hint" role="status">
              {PORTABLE_RESOURCE_CHOICE_NOTICE}
            </p>
          )}
          {portableReady && (
            <p className="delegation-launcher__hint" role="status">
              {pin && !pinInvalid
                ? 'Station selected. Availability is checked again when you send.'
                : PORTABLE_OFFER_UNVERIFIED_NOTICE}
            </p>
          )}
          {portablePlacement &&
            identityLoaded &&
            (identityResources.length > 1 || resourceChoiceUnavailable) && (
              <label className="delegation-launcher__resource">
                Project resource
                <select
                  aria-label="Project resource"
                  value={resourceId ?? ''}
                  disabled={checking}
                  onChange={(event) => {
                    choosePlacement();
                    setChosenResourceId(event.target.value || null);
                  }}
                >
                  <option value="">Choose a resource…</option>
                  {resourceChoiceUnavailable && (
                    <option value={chosenResourceId!} disabled>
                      Selected resource is no longer available
                    </option>
                  )}
                  {identityResources.map((resource) => (
                    <option key={resource.id} value={resource.id}>
                      {resource.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          {authorityStale && (
            <p className="delegation-launcher__error" role="alert">
              {PORTABLE_AUTHORITY_STALE_NOTICE}
            </p>
          )}
          {showRouting && (
            <div
              id="delegation-launcher-routing"
              className="delegation-launcher__routing"
            >
              <div className="delegation-launcher__grid">
                <label>
                  Worker
                  <select
                    value={target}
                    disabled={checking}
                    onChange={(event) => {
                      choosePlacement();
                      const nextTarget = event.target.value;
                      setTarget(nextTarget);
                      setModel(
                        nextTarget === currentTarget
                          ? (currentModel ?? '')
                          : '',
                      );
                    }}
                  >
                    {(isDiscovering || targets.length === 0) && (
                      <option value="">
                        {isDiscovering
                          ? 'Checking this Station…'
                          : 'No ready workers'}
                      </option>
                    )}
                    {targets.map((option) => (
                      <option
                        key={option.value}
                        value={option.value}
                        disabled={!option.ready}
                      >
                        {option.name} — {option.detail}
                        {!option.ready ? ' (unavailable)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Station
                  <select
                    value={environmentId}
                    disabled={checking}
                    onChange={(event) => {
                      choosePlacement();
                      reviewConnection();
                      if (destinationRefused) mutation.reset();
                      setEnvironmentId(event.target.value);
                      setTarget('');
                      setModel('');
                      setAuthorityStale(false);
                    }}
                  >
                    <option value="current">This Station</option>
                    {missingDestination && (
                      <option value={environmentId}>
                        {environmentId} — saved environment
                      </option>
                    )}
                    {(environmentsLoaded ? (environments ?? []) : [])
                      .filter(
                        (environment) =>
                          environment.profile.environmentId &&
                          !ambiguousSsh.has(environment.profile.environmentId),
                      )
                      .map((environment) => (
                        <option
                          key={environment.profile.id}
                          value={environment.profile.environmentId!}
                          disabled={sshPlacementRefusals(
                            environment.profile,
                            false,
                          ).includes('ssh-unverified')}
                        >
                          {environment.profile.name} — SSH
                          {!environment.profile.verifiedProjectPath
                            ? ' (verify first)'
                            : environment.state.phase === 'connected'
                              ? ' (connected)'
                              : ' (connects to check)'}
                        </option>
                      ))}
                    {peerStations.map((peer) => (
                      <option
                        key={`peer:${peer.environmentId}`}
                        value={peer.environmentId}
                        disabled={peerPlacementRefusals(peer).length > 0}
                      >
                        {peerStationLabel(peer)} — Paired Station
                        {peerPlacementRefusals(peer).length > 0
                          ? ' (can\u2019t start work)'
                          : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label>
                Model
                <input
                  aria-label="Model"
                  value={model}
                  disabled={checking}
                  placeholder="Use worker configuration"
                  list="delegation-launcher-models"
                  onChange={(event) => {
                    choosePlacement();
                    setModel(event.target.value);
                  }}
                />
                {targetModels.length ? (
                  <datalist id="delegation-launcher-models">
                    {targetModels.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </datalist>
                ) : null}
                <span className="delegation-launcher__hint">
                  {resolvedModelName
                    ? `Resolved model: ${resolvedModelName}`
                    : 'The worker chooses from its configured models.'}
                </span>
              </label>

              {unavailableTargets.length > 0 && (
                <details className="delegation-launcher__unavailable">
                  <summary>
                    {unavailableTargets.length} unavailable on{' '}
                    {delegationOptions?.environment.name ?? 'this Station'}
                  </summary>
                  <ul>
                    {unavailableTargets.map((option) => (
                      <li key={option.value}>
                        <strong>{option.name}:</strong>{' '}
                        {option.unavailableReason ?? 'Setup is required.'}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {mutation.error && !destinationRefused && (
            <p className="delegation-launcher__error" role="alert">
              {describeStationFailure(mutation.error).body}
            </p>
          )}
        </div>
      </form>
    </Dialog>
  );
}
