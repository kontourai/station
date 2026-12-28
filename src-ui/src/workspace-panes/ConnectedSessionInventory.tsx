import { SessionInventory } from '@kontourai/station-basis-pane/session-inventory';
import {
  buildSessionInventoryViewModel,
  mergeSessionInventoryGroupPages,
  type SessionInventoryAction,
  type SessionInventorySelection,
  type SessionInventoryViewItem,
} from '@kontourai/station-basis-pane/session-inventory-view';
import { BasisStandingAssessmentSummary } from '@kontourai/station-basis-pane/station-basis-pane';
import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type AnySessionInventoryGroupPage,
  type AnySessionInventoryProjection,
  deriveSessionWorkItemGithubUrl,
  type SessionInventoryScope,
  type SessionInventoryV2GroupId,
  type StationSessionOutputRow,
  type StationSessionWorkItemRow,
} from '@kontourai/station-contracts/session-inventory';
import {
  useSessionInventoryGroupPage,
  useSessionInventoryQuery,
} from '@kontourai/station-sdk/session-inventory';
import { useKeepSessionOutputMutation } from '@kontourai/station-sdk/session-output-actions';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { buildBasisPanelViewModel } from '@kontourai/surface/basis/view';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useMarkdownLinkContext } from '../components/chat/MarkdownLinkContext';
import { useConversationFileOpener } from '../components/chat/useConversationFileOpener';
import {
  releaseSessionInventoryLiveBinding,
  useSessionInventoryLiveBinding,
} from '../components/chat-dock/sessionInventoryLiveBinding';
import {
  sessionInventoryLiveItems,
  useSessionInventoryLive,
} from '../components/chat-dock/useSessionInventoryLive';
import { SkeletonBlock } from '../components/state';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { KeepAnswerInTask } from './KeepAnswerInTask';
import { outputName } from './outputName';
import { SessionInventoryItemDetails } from './SessionInventoryItemDetails';
import {
  clearSessionInventorySelectionsForAuthority,
  commitSessionInventorySelection,
  readSessionInventoryKnownScopes,
  readSessionInventorySelection,
  sessionInventoryScopeKey,
  useSessionInventorySelection,
} from './sessionInventorySelection';
import './SessionInventory.css';

const LazySessionOutputInspector = lazy(() =>
  import('./SessionOutputInspector').then(({ SessionOutputInspector }) => ({
    default: SessionOutputInspector,
  })),
);
const LazySessionInventoryTaskPicker = lazy(() =>
  import('./SessionInventoryTaskPicker').then(
    ({ SessionInventoryTaskPicker }) => ({
      default: SessionInventoryTaskPicker,
    }),
  ),
);

export function ConnectedSessionInventory({
  sessionId,
  currentProjectId,
  initialScope,
  onDismiss,
  titleOwner,
}: {
  sessionId: string;
  currentProjectId?: string;
  /** A caller-captured occurrence is authoritative over this surface's old whole-session default. */
  initialScope?: SessionInventoryScope;
  onDismiss?(): void;
  /** `host` when the caller's chrome already titles this surface (#4176). */
  titleOwner?: 'pane' | 'host';
}) {
  const requestScope = useHostRequestAuthorityScope();
  const previousAuthority = useRef(requestScope);
  useEffect(() => {
    const previous = previousAuthority.current;
    if (
      previous &&
      (!requestScope ||
        previous.apiBase !== requestScope.apiBase ||
        previous.authorityKey !== requestScope.authorityKey)
    )
      clearSessionInventorySelectionsForAuthority(
        previous.apiBase,
        previous.authorityKey,
      );
    previousAuthority.current = requestScope;
  }, [requestScope]);
  if (!requestScope)
    return (
      <section role="alert">
        Chat inventory is unavailable until this Station is authorized.
      </section>
    );
  return (
    <ConnectedSessionInventorySurface
      key={`${requestScope.apiBase}\u0000${requestScope.authorityKey}\u0000${sessionId}`}
      sessionId={sessionId}
      currentProjectId={currentProjectId}
      initialScope={initialScope}
      onDismiss={onDismiss}
      requestScope={requestScope}
      titleOwner={titleOwner}
    />
  );
}

function ConnectedSessionInventorySurface({
  sessionId,
  currentProjectId,
  requestScope,
  initialScope,
  onDismiss,
  titleOwner,
}: {
  sessionId: string;
  currentProjectId?: string;
  requestScope: { apiBase: string; authorityKey: string };
  initialScope?: SessionInventoryScope;
  onDismiss?(): void;
  titleOwner?: 'pane' | 'host';
}) {
  const initial = useMemo<SessionInventorySelection>(
    () => ({
      scope: initialScope ?? { kind: 'whole-session', sessionId },
      groupId: 'inputs',
    }),
    [initialScope, sessionId],
  );
  const selectionKey = useMemo(
    () => ({ ...requestScope, sessionId }),
    [requestScope, sessionId],
  );
  const observedSelection = useSessionInventorySelection(selectionKey, initial);
  const storedSelection = readSessionInventorySelection(selectionKey);
  // A caller-provided exact scope replaces a previous scope before any query
  // sees it; the ordinary whole-session default and a same-scope reopen both
  // preserve the existing group and item.
  const selection =
    !initialScope ||
    (storedSelection &&
      sessionInventoryScopeKey(storedSelection.scope) ===
        sessionInventoryScopeKey(initial.scope))
      ? observedSelection
      : initial;
  useEffect(() => {
    if (
      initialScope &&
      (!storedSelection ||
        sessionInventoryScopeKey(storedSelection.scope) !==
          sessionInventoryScopeKey(initial.scope))
    )
      commitSessionInventorySelection(selectionKey, initial);
  }, [initial, initialScope, selectionKey, storedSelection]);
  const [focusGroupToken, setFocusGroupToken] = useState(0);
  const inventory = useSessionInventoryQuery(selection.scope, { requestScope });
  const registryBinding = useSessionInventoryLiveBinding(
    requestScope,
    sessionId,
  );
  useEffect(() => {
    if (!registryBinding?.hostId.startsWith('hosted:')) return;
    return () =>
      releaseSessionInventoryLiveBinding(
        requestScope.apiBase,
        requestScope.authorityKey,
        sessionId,
        registryBinding,
      );
  }, [registryBinding, requestScope, sessionId]);
  const live = useSessionInventoryLive(
    requestScope,
    sessionId,
    registryBinding?.chatStoreId,
  );
  const [nextPage, setNextPage] = useState<{
    groupId: SessionInventoryV2GroupId;
    continuation: string;
    scopeKey: string;
  } | null>(null);
  const selectedScopeKey = sessionInventoryScopeKey(selection.scope);
  const previousScopeKey = useRef(selectedScopeKey);
  const [loadedPages, setLoadedPages] = useState<
    readonly { key: string; page: AnySessionInventoryGroupPage }[]
  >([]);
  useEffect(() => {
    if (previousScopeKey.current === selectedScopeKey) return;
    previousScopeKey.current = selectedScopeKey;
    setNextPage(null);
    setLoadedPages([]);
  }, [selectedScopeKey]);
  const page = useSessionInventoryGroupPage(
    selection.scope,
    nextPage?.groupId ?? 'inputs',
    nextPage?.continuation,
    {
      enabled: nextPage?.scopeKey === selectedScopeKey,
      requestScope,
    },
  );
  useEffect(() => {
    const received = page.data;
    if (
      !received ||
      sessionInventoryScopeKey(received.scope) !== selectedScopeKey
    )
      return;
    const key = `${selectedScopeKey}\u0000${received.group.id}\u0000${nextPage?.continuation ?? ''}`;
    setLoadedPages((current) =>
      current.some((entry) => entry.key === key)
        ? current
        : [...current, { key, page: received }],
    );
  }, [nextPage?.continuation, page.data, selectedScopeKey]);
  const projection = mergeSessionInventoryGroupPages(
    inventory.data,
    loadedPages.map((entry) => entry.page),
    selection.scope,
  );
  const model = projection
    ? buildSessionInventoryViewModel(
        projection,
        selection,
        'full',
        sessionInventoryLiveItems(live),
      )
    : null;
  useEffect(() => {
    if (model?.repairedSelection)
      commitSessionInventorySelection(selectionKey, model.selection);
  }, [model, selectionKey]);
  const pageFailed = Boolean(
    page.error && nextPage?.scopeKey === selectedScopeKey,
  );
  // A failed refresh of an inventory already on screen keeps it, marked as
  // not refreshed; only a read with nothing to show is unavailable. Lost
  // authority tombstones the data in the SDK, so it lands here too.
  const unavailable = Boolean(
    (inventory.error && !inventory.data) || pageFailed,
  );
  if (unavailable) {
    return (
      <section role="alert">
        Chat inventory is unavailable.
        {pageFailed ? (
          <button type="button" onClick={() => void page.refetch()}>
            Retry page
          </button>
        ) : (
          <button type="button" onClick={() => void inventory.refetch()}>
            Retry
          </button>
        )}
      </section>
    );
  }
  if (inventory.isLoading || !model)
    return <SkeletonBlock count={4} label="Loading Chat inventory" />;
  return (
    <>
      {inventory.error ? (
        <p role="status">
          Couldn’t refresh this inventory; showing the last read.{' '}
          <button type="button" onClick={() => void inventory.refetch()}>
            Retry
          </button>
        </p>
      ) : null}
      {model.scope.kind === 'current-answer' &&
      projection?.scope.kind === 'current-answer' &&
      projection.basis ? (
        <CurrentAnswerStanding
          key={currentAnswerStandingIdentity(model.scope, requestScope)}
          scope={model.scope}
          requestScope={requestScope}
          basis={projection.basis}
        />
      ) : null}
      {model.scope.kind === 'current-answer' &&
      projection?.scope.kind === 'current-answer' &&
      projection.basisBinding ? (
        <KeepAnswerInTask
          key={JSON.stringify([requestScope, model.scope])}
          sessionId={model.scope.sessionId}
          turnId={model.scope.turnId}
          currentProjectId={currentProjectId}
          requestScope={requestScope}
        />
      ) : null}
      <SessionInventory
        model={model}
        titleOwner={titleOwner}
        onSelect={(next) => commitSessionInventorySelection(selectionKey, next)}
        scopeOptions={[
          { kind: 'whole-session', sessionId: selection.scope.sessionId },
          ...readSessionInventoryKnownScopes(selectionKey).filter(
            (scope) => scope.kind !== 'whole-session',
          ),
        ]}
        onScopeChange={(scope) =>
          commitSessionInventorySelection(selectionKey, {
            scope,
            groupId: 'inputs',
          })
        }
        onLoadMore={(groupId, continuation) =>
          setNextPage({ groupId, continuation, scopeKey: selectedScopeKey })
        }
        renderAction={({ action, item }) => (
          <InventoryAction
            action={action}
            item={item}
            scope={model.scope}
            currentProjectId={currentProjectId}
            requestScope={requestScope}
            onDismiss={onDismiss}
            onUnavailable={() => {
              commitSessionInventorySelection(selectionKey, {
                scope: model.scope,
                groupId: 'outputs',
              });
              setFocusGroupToken((current) => current + 1);
            }}
          />
        )}
        renderDetails={(item) => (
          <SessionInventoryItemDetails
            key={item.key}
            item={item}
            requestScope={requestScope}
            onDismiss={onDismiss}
          />
        )}
        repairFocus={model.repairedSelection}
        focusGroupToken={focusGroupToken || undefined}
      />
    </>
  );
}

function CurrentAnswerStanding({
  scope,
  requestScope,
  basis,
}: {
  scope: Extract<SessionInventoryScope, { kind: 'current-answer' }>;
  requestScope: { apiBase: string; authorityKey: string };
  basis: Extract<
    AnySessionInventoryProjection,
    { scope: { kind: 'current-answer' } }
  >['basis'];
}) {
  const identity = currentAnswerStandingIdentity(scope, requestScope);
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [visibleItemWindows, setVisibleItemWindows] = useState<
    Readonly<Record<string, number>>
  >({});
  const model = basis ? buildBasisPanelViewModel(basis) : null;
  if (!model)
    return <section role="alert">Current answer Basis is unavailable.</section>;
  return (
    <BasisStandingAssessmentSummary
      identity={identity}
      model={model}
      assessmentOpen={assessmentOpen}
      onAssessmentOpenChange={setAssessmentOpen}
      visibleItemCount={(resetKey) => visibleItemWindows[resetKey] ?? 20}
      onVisibleItemCountChange={(resetKey, count) =>
        setVisibleItemWindows((current) => ({ ...current, [resetKey]: count }))
      }
    />
  );
}

function currentAnswerStandingIdentity(
  scope: Extract<SessionInventoryScope, { kind: 'current-answer' }>,
  requestScope: { apiBase: string; authorityKey: string },
) {
  return JSON.stringify([
    requestScope.apiBase,
    requestScope.authorityKey,
    scope.sessionId,
    scope.turnId,
  ]);
}

export function InventoryAction(props: {
  action: SessionInventoryAction;
  item: SessionInventoryViewItem;
  scope: SessionInventoryScope;
  currentProjectId?: string;
  requestScope: { apiBase: string; authorityKey: string };
  /** Closes the surface this list is in, where that one covers the chat. */
  onDismiss?(): void;
  onUnavailable(): void;
}) {
  if (props.action === 'open-work-item')
    return (
      <OpenWorkItem
        row={
          props.item.row?.kind === 'station-session-work-item'
            ? props.item.row
            : null
        }
      />
    );
  return <OutputAction {...props} />;
}

function OutputAction({
  action,
  item,
  scope,
  currentProjectId,
  requestScope,
  onDismiss,
  onUnavailable,
}: {
  action: SessionInventoryAction;
  item: SessionInventoryViewItem;
  scope: SessionInventoryScope;
  currentProjectId?: string;
  requestScope: { apiBase: string; authorityKey: string };
  onDismiss?(): void;
  onUnavailable(): void;
}) {
  const row = item.row?.kind === 'station-session-output' ? item.row : null;
  const trigger = useRef<HTMLButtonElement>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  // While Station looks where the file opens there is no window yet, so the
  // pressed button itself says that something happens.
  const [looking, setLooking] = useState(false);
  const closeInspect = useCallback(() => {
    setInspectOpen(false);
    setLooking(false);
  }, []);
  const link = useMarkdownLinkContext();
  // The list can be of another chat than the one whose links these are, and a
  // path alone names a file in the wrong folder then.
  const ownLink =
    link &&
    [link.threadId, link.conversationId].includes(row?.output.ref.sessionId)
      ? link
      : null;
  const openFile = useConversationFileOpener(ownLink);
  if (!row) return null;
  const { descriptor } = row.output;
  const isFile = descriptor.kind === 'workspace-file';
  if (action === 'inspect-output')
    return (
      <>
        <button
          ref={trigger}
          type="button"
          onClick={() => {
            setInspectOpen(true);
            setLooking(openFile !== null && isFile);
          }}
          aria-busy={looking || undefined}
          aria-label={
            isFile
              ? `${looking ? 'Opening' : 'Open'} ${outputName(row.output)}`
              : 'Inspect output'
          }
        >
          {looking ? 'Opening…' : isFile ? 'Open' : 'Inspect'}
        </button>
        {inspectOpen ? (
          <Suspense
            fallback={
              looking ? null : (
                <SkeletonBlock count={2} label="Loading output" />
              )
            }
          >
            <LazySessionOutputInspector
              row={row}
              requestScope={requestScope}
              returnFocusTarget={trigger.current}
              openInFolder={
                openFile && isFile
                  ? () => {
                      const from = trigger.current;
                      if (!from) return;
                      // It would open under a surface that covers the chat.
                      onDismiss?.();
                      openFile(descriptor.relativePath, from);
                    }
                  : undefined
              }
              onShown={() => setLooking(false)}
              onClose={closeInspect}
              onUnavailable={() => {
                closeInspect();
                onUnavailable();
              }}
            />
          </Suspense>
        ) : null}
      </>
    );
  return (
    <KeepOutput
      row={row}
      scope={scope}
      currentProjectId={currentProjectId}
      requestScope={requestScope}
      label={
        isFile
          ? 'Keep file'
          : `Keep ${pullRequestWording(descriptor).abbreviation}`
      }
    />
  );
}

function OpenWorkItem({ row }: { row: StationSessionWorkItemRow | null }) {
  const href = row ? deriveSessionWorkItemGithubUrl(row) : null;
  if (!row || !href) return null;
  const providerContext = `${row.provider.id} ${row.repository.owner}/${row.repository.name}`;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open work item ${row.workItemRef} in ${providerContext}`}
    >
      Open work item
    </a>
  );
}

function KeepOutput({
  row,
  scope,
  currentProjectId,
  requestScope,
  label,
}: {
  row: StationSessionOutputRow;
  scope: SessionInventoryScope;
  currentProjectId?: string;
  requestScope: { apiBase: string; authorityKey: string };
  label: string;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const taskId = scope.kind === 'kept-in-task' ? scope.taskId : null;
  if (taskId)
    return (
      <KeepOutputInTask
        key={JSON.stringify([
          taskId,
          row.output.ref.sessionId,
          row.output.ref.eventId,
          requestScope.apiBase,
          requestScope.authorityKey,
        ])}
        row={row}
        taskId={taskId}
        label={label}
        requestScope={requestScope}
      />
    );
  return (
    <>
      <button type="button" onClick={() => setPickerOpen(true)}>
        {label}
      </button>
      {pickerOpen ? (
        <Suspense
          fallback={<SkeletonBlock count={2} label="Loading Task picker" />}
        >
          <LazySessionInventoryTaskPicker
            row={row}
            currentProjectId={currentProjectId}
            requestScope={requestScope}
            onClose={() => setPickerOpen(false)}
          />
        </Suspense>
      ) : null}
    </>
  );
}

function KeepOutputInTask({
  row,
  taskId,
  label,
  requestScope,
}: {
  row: StationSessionOutputRow;
  taskId: string;
  label: string;
  requestScope: { apiBase: string; authorityKey: string };
}) {
  const keep = useKeepSessionOutputMutation();
  const [outcome, setOutcome] = useState<string | null>(null);
  const generation = useRef(0);
  const operationTarget = JSON.stringify([
    taskId,
    row.output.ref.sessionId,
    row.output.ref.eventId,
    requestScope.apiBase,
    requestScope.authorityKey,
  ]);
  useEffect(() => {
    if (!operationTarget) return;
    return () => {
      generation.current += 1;
    };
  }, [operationTarget]);
  return (
    <>
      <button
        type="button"
        aria-disabled={keep.isPending || undefined}
        onClick={() => {
          if (keep.isPending) return;
          const capturedGeneration = generation.current;
          void keep
            .mutateAsync({
              taskId,
              sessionId: row.output.ref.sessionId,
              eventId: row.output.ref.eventId,
              operationId: randomCorrelationId(),
              requestScope,
            })
            .then(
              (result) =>
                capturedGeneration === generation.current &&
                setOutcome(
                  result.outcome === 'already-kept' ? 'Already kept' : 'Kept',
                ),
            )
            .catch(
              () =>
                capturedGeneration === generation.current &&
                setOutcome('Unable to keep this output.'),
            );
        }}
      >
        {label}
      </button>
      {row.output.descriptor.kind === 'workspace-file' ? (
        <small>Kept files are immutable snapshots.</small>
      ) : (
        <small>
          Keeping this {pullRequestWording(row.output.descriptor).noun} saves a
          live reference.
        </small>
      )}
      {outcome ? <span role="status">{outcome}</span> : null}
    </>
  );
}
