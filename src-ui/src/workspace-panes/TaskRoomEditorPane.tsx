import type { WorkspacePaneInstanceId } from '@kontourai/station-contracts/workspace-pane';
import {
  adoptCommittedProjectTaskRoomDocument,
  type ProjectTaskRoomDocument,
  ProjectTaskRoomProtocolError,
  projectTaskRoomQueries,
  refetchAuthoritativeProjectTaskRoomDocument,
  usePlanProjectTaskRoomEditMutation,
  useProjectTaskRoomDiscoveryQuery,
  useProjectTaskRoomDocumentQuery,
  useSubmitProjectTaskRoomBatchMutation,
} from '@kontourai/station-sdk/project-task-rooms';
import { carryOffset, mergeText } from '@kontourai/station-shared/merge-text';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import { LazyMarkdown } from '../components/chat/LazyMarkdown';
import { SkeletonBlock } from '../components/state';
import { WarningNote } from '../components/state/WarningNote';
import { navigationStore } from '../contexts/navigation-store';
import { UnsavedGuardOwnerContext } from '../contexts/UnsavedGuardOwnerContext';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import {
  browserEpochMs,
  clearInteractiveWorkspacePerformanceBookkeeping,
  emitRemoteCursorCommitPerformanceMark,
  emitTaskCommitPerformanceMark,
  emitTaskDocumentApplyPerformanceMark,
  emitTaskInputPerformanceMark,
  INTERACTIVE_WORKSPACE_REMOTE_CURSOR_NONCE_EVENT,
  registerInteractiveWorkspaceTaskRoomListener,
  setInteractiveWorkspacePerformanceBookkeeping,
} from '../performance/interactive-workspace-performance-hooks';
import { useProjectTaskRoomContext } from './ProjectTaskRoomContext';
import { projectTaskRoomEditorPaneId } from './ProjectTaskRoomPresence';
import { TaskPlanNotice } from './TaskPlanNotice';
import type { WorkspacePaneHostRuntime } from './workspacePaneHostRuntime';

import './TaskRoomComposer.css';

type AuthoritativeRoomDocument = Extract<
  ProjectTaskRoomDocument,
  { kind: 'snapshot' | 'delta' }
>;

/**
 * Browser adapter over the server's private edit planning capability. It never
 * receives operations, atoms, an epoch, or a write grant: only an opaque plan
 * receipt can be submitted, including after an indeterminate response.
 */
export function TaskRoomEditorPane({
  taskId,
  runtime,
  instanceId,
  startInPreview = false,
  BriefMarkdown = LazyMarkdown,
}: {
  taskId: string;
  startInPreview?: boolean;
  BriefMarkdown?: React.ComponentType<{
    children: string;
    loadingProjection?: React.ReactNode;
    softBreaks?: boolean;
  }>;
  runtime?: WorkspacePaneHostRuntime;
  instanceId?: WorkspacePaneInstanceId;
}) {
  const discovery = useProjectTaskRoomDiscoveryQuery(taskId);
  const shared = useProjectTaskRoomContext(taskId);
  const authorizationCurrent = shared?.stream !== 'terminal';
  const document = useProjectTaskRoomDocumentQuery(taskId);
  const queryClient = useQueryClient();
  const plan = usePlanProjectTaskRoomEditMutation(taskId);
  const batch = useSubmitProjectTaskRoomBatchMutation(taskId);
  const [text, setText] = useState('');
  /** `text` as of now, also between two renders. */
  const latestText = useRef('');
  const putText = useCallback((value: string) => {
    latestText.current = value;
    setText(value);
  }, []);
  const [editing, setEditing] = useState(!startInPreview);
  const [authoritativeText, setAuthoritativeText] = useState('');
  const [appliedDocument, setAppliedDocument] =
    useState<AuthoritativeRoomDocument>();
  const [rejection, setRejection] = useState<string>();
  /**
   * Set when the room refused the edit for capacity (#4007). Retrying the
   * same text cannot succeed, so no retry is offered or attempted.
   */
  const [capacityRefusal, setCapacityRefusal] = useState<RoomCapacityRefusal>();
  const [possibleEffect, setPossibleEffect] = useState<{
    intentId: string;
    intentDigest: string;
    observedDocument: object;
    submittedText: string;
    /** Tries of this exact edit that ended without a clear answer. */
    unanswered: number;
  }>();
  /**
   * When Station last refused this brief to the person, and how often in a
   * row. One refusal can be a passing one, so the room is read again: only
   * when that also says no has the access ended, and it is back as soon as a
   * later reading says so.
   */
  const [refused, setRefused] = useState<{ at: number }>();
  /** Refusals since the last answer, for the pause before the next try. */
  const refusals = useRef(0);
  const [settlement, setSettlement] = useState<
    'unchanged' | 'committed' | 'duplicate'
  >();
  const id = useId().replaceAll(':', '');
  const operationGeneration = useRef(0);
  const documentAuthorityGeneration = useRef(0);
  const authorizationRef = useRef(true);
  const documentAuthorityRef = useRef(true);
  const displayedTaskId = useRef(taskId);
  const sharedStreamPresentRef = useRef(shared !== undefined);
  const queryApplicationInitialized = useRef(false);
  const authoritativeTextRef = useRef(authoritativeText);
  const lastDocumentIdentity = useRef<string | undefined>(undefined);
  const pendingPerformanceApply = useRef<
    | {
        workingRevision: string;
        text: string;
      }
    | undefined
  >(undefined);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const caret = useRef<{ text: string; start: number; end: number }>(undefined);
  /** The text of an edit whose answer is still missing. */
  const inFlightText = useRef<string>(undefined);
  /** The newest document that came meanwhile. */
  const heldDocument = useRef<AuthoritativeRoomDocument>(undefined);
  /** The person and somebody else changed the same words. */
  const [bothChanged, setBothChanged] = useState(false);
  const cursorSampleNonces = useRef(new Map<string, string>());
  const cursorContext = useRef('');
  const cursorFlight = useRef<string | undefined>(undefined);
  const queuedCursor = useRef<
    | {
        key: string;
        context: string;
        generation: number;
        send(): Promise<unknown>;
      }
    | undefined
  >(undefined);
  if (authorizationRef.current !== authorizationCurrent) {
    authorizationRef.current = authorizationCurrent;
    operationGeneration.current += 1;
  }
  sharedStreamPresentRef.current = shared !== undefined;
  authoritativeTextRef.current = authoritativeText;
  useLayoutEffect(() => {
    // Task identity defines the lifetime, even though only the generation is read.
    void taskId;
    operationGeneration.current += 1;
    return () => {
      operationGeneration.current += 1;
    };
  }, [taskId]);
  const isCurrentOperation = (generation: number) =>
    authorizationRef.current && operationGeneration.current === generation;
  /**
   * `text` holds this person's changes to `base`; the document now says
   * `next`. Their changes are applied to it, and the caret stays where it is.
   */
  const takeOthersChanges = (base: string, next: string) => {
    const merged = mergeText(base, latestText.current, next);
    if (merged.both) setBothChanged(true);
    const field = editorRef.current;
    if (
      field &&
      field.value !== merged.text &&
      field.ownerDocument.activeElement === field
    )
      caret.current = {
        text: merged.text,
        start: carryOffset(field.value, merged.text, field.selectionStart),
        end: carryOffset(field.value, merged.text, field.selectionEnd),
      };
    putText(merged.text);
  };
  useLayoutEffect(() => {
    const wanted = caret.current;
    caret.current = undefined;
    const field = editorRef.current;
    if (wanted && field?.value === wanted.text)
      field.setSelectionRange(wanted.start, wanted.end);
  });
  const applyAuthoritativeDocument = (
    nextDocument: AuthoritativeRoomDocument,
    requireCurrentStream = true,
  ) => {
    if (
      (requireCurrentStream && !authorizationRef.current) ||
      displayedTaskId.current !== taskId
    )
      return;
    const identity = `${nextDocument.kind}\u0000${nextDocument.revision}\u0000${nextDocument.text}`;
    if (lastDocumentIdentity.current === identity) return;
    // An edit of this person is on its way, and the new text may contain it
    // or not. Its answer settles that, and then brings the newest text.
    if (inFlightText.current !== undefined) {
      heldDocument.current = nextDocument;
      return;
    }
    lastDocumentIdentity.current = identity;
    const previousAuthoritativeText = authoritativeTextRef.current;
    if (
      import.meta.env.MODE === 'test' ||
      import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE === '1'
    ) {
      pendingPerformanceApply.current = {
        workingRevision: nextDocument.revision,
        text: nextDocument.text,
      };
      emitTaskDocumentApplyPerformanceMark({
        taskId,
        workingRevision: nextDocument.revision,
        appliedEpochMs: browserEpochMs(),
      });
    }
    takeOthersChanges(previousAuthoritativeText, nextDocument.text);
    setAppliedDocument(nextDocument);
    authoritativeTextRef.current = nextDocument.text;
    setAuthoritativeText(nextDocument.text);
  };
  const applyAuthoritativeDocumentRef = useRef(applyAuthoritativeDocument);
  applyAuthoritativeDocumentRef.current = applyAuthoritativeDocument;
  const dirty = text !== authoritativeText;
  // Station repeats an exact edit by itself; the person is only told once
  // that did not help either.
  const room = shared?.discovery ?? discovery;
  const roomCapabilities =
    !room.isError &&
    (room.data?.kind === 'opened' || room.data?.kind === 'existing')
      ? room.data.capabilities
      : undefined;
  // Only a clear no counts: a reading that merely failed says nothing.
  const accessEnded =
    refused !== undefined &&
    Math.max(room.dataUpdatedAt, room.errorUpdatedAt) >= refused.at &&
    (room.isError
      ? refusesAccess(room.error)
      : roomCapabilities?.documentWrite !== true);
  const saveOverdue =
    authorizationCurrent &&
    !accessEnded &&
    (possibleEffect?.unanswered ?? 0) > QUIET_EDIT_RETRIES;
  const savingGeneration = useRef<number | undefined>(undefined);
  const pendingNavigation = useRef<(() => void) | undefined>(undefined);
  const navigationIdentity = useRef(Symbol('brief-save-navigation'));
  const navigationOwner = useContext(UnsavedGuardOwnerContext);
  const retryCount = useRef(0);
  useEffect(() => {
    if (!dirty && !possibleEffect) {
      const proceed = pendingNavigation.current;
      pendingNavigation.current = undefined;
      proceed?.();
    }
  }, [dirty, possibleEffect]);
  // Waiting for a save makes sense only while one can still succeed.
  const guardNeeded = (dirty || !!possibleEffect) && !accessEnded;
  const { DiscardModal } = useUnsavedGuard(dirty && accessEnded);
  useEffect(() => {
    if (!guardNeeded) return;
    return navigationStore.registerNavigationGuard(
      navigationIdentity.current,
      (proceed) => {
        pendingNavigation.current = proceed;
        void saveLatest.current();
      },
      navigationOwner,
    );
  }, [guardNeeded, navigationOwner]);
  useLayoutEffect(() => {
    if (!guardNeeded) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      void saveLatest.current();
      event.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [guardNeeded]);
  useLayoutEffect(() => {
    if (displayedTaskId.current === taskId) return;
    displayedTaskId.current = taskId;
    lastDocumentIdentity.current = undefined;
    pendingPerformanceApply.current = undefined;
    queryApplicationInitialized.current = false;
    setPossibleEffect(undefined);
    inFlightText.current = undefined;
    heldDocument.current = undefined;
    setBothChanged(false);
    setRefused(undefined);
    setRejection(undefined);
    setSettlement(undefined);
    if (document.data?.kind === 'snapshot' || document.data?.kind === 'delta') {
      const next = document.data.text;
      lastDocumentIdentity.current = `${document.data.kind}\u0000${document.data.revision}\u0000${next}`;
      putText(next);
      setAppliedDocument(document.data);
      authoritativeTextRef.current = next;
      setAuthoritativeText(next);
    } else {
      putText('');
      setAppliedDocument(undefined);
      authoritativeTextRef.current = '';
      setAuthoritativeText('');
    }
  }, [document.data, taskId, putText]);
  useEffect(() => {
    if (!runtime || !instanceId) return;
    runtime.setBeforeClose(instanceId, () =>
      dirty ? { confirm: 'dirty' } : 'allow',
    );
    return () => {
      runtime.setBeforeClose(instanceId, undefined);
    };
  }, [dirty, instanceId, runtime]);
  useLayoutEffect(() => {
    if (!shared) return;
    return shared.subscribeDocument((nextDocument) =>
      applyAuthoritativeDocumentRef.current(nextDocument),
    );
  }, [shared]);
  useLayoutEffect(() => {
    if (
      !document.isError &&
      (document.data?.kind === 'snapshot' || document.data?.kind === 'delta')
    ) {
      const requireCurrentStream =
        sharedStreamPresentRef.current && queryApplicationInitialized.current;
      queryApplicationInitialized.current = true;
      applyAuthoritativeDocumentRef.current(
        document.data,
        requireCurrentStream,
      );
    } else {
      queryApplicationInitialized.current = true;
    }
  }, [document.data, document.isError]);
  const queryDocument =
    document.data?.kind === 'snapshot' || document.data?.kind === 'delta'
      ? document.data
      : undefined;
  const displayedDocument = appliedDocument ?? queryDocument;
  const documentLoaded = displayedDocument !== undefined;
  const documentRevision = displayedDocument?.revision;
  cursorContext.current = JSON.stringify([
    taskId,
    shared?.ownActorId,
    shared?.live?.generation,
    documentRevision,
  ]);
  // A stream-applied document may remain visible while recovery is needed,
  // but gap/unavailable/error query truth revokes edit authority immediately.
  // Display continuity is not authority to plan or save from stale text.
  const documentAuthorityCurrent =
    !document.isError &&
    document.data?.kind !== 'gap' &&
    document.data?.kind !== 'unavailable';
  if (documentAuthorityRef.current !== documentAuthorityCurrent) {
    documentAuthorityRef.current = documentAuthorityCurrent;
    // A gap invalidates unsent plans. Submitted exact receipts can still be
    // reconciled through a fresh read while task/authorization stay current.
    documentAuthorityGeneration.current += 1;
  }
  useLayoutEffect(() => {
    if (
      import.meta.env.MODE !== 'test' &&
      import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1'
    )
      return;
    if (!documentRevision || !editorRef.current) return;
    const pending = pendingPerformanceApply.current;
    if (
      pending &&
      (pending.workingRevision !== documentRevision ||
        pending.text !== text ||
        editorRef.current.value !== pending.text)
    )
      return;
    editorRef.current.getBoundingClientRect();
    emitTaskCommitPerformanceMark({
      taskId,
      workingRevision: documentRevision,
      text,
      committedEpochMs: browserEpochMs(),
    });
    if (pending) pendingPerformanceApply.current = undefined;
  });
  const roomAvailable =
    room.data?.kind === 'opened' || room.data?.kind === 'existing';
  const capabilities =
    room.data?.kind === 'opened' || room.data?.kind === 'existing'
      ? room.data.capabilities
      : undefined;
  const readable =
    documentLoaded &&
    documentAuthorityCurrent &&
    capabilities?.documentRead === true;
  const writable =
    readable &&
    capabilities?.documentWrite === true &&
    authorizationCurrent &&
    !accessEnded;
  const paneId = projectTaskRoomEditorPaneId(taskId);
  const livePane = shared?.live?.panes.find(
    (pane) => pane.paneId === paneId && pane.actorId === shared.ownActorId,
  );
  const remoteCursors =
    shared?.live?.cursors.filter(
      (cursor) =>
        cursor.actorId !== shared.ownActorId &&
        cursor.workingRevision === documentRevision,
    ) ?? [];
  const followedCursor =
    livePane?.state === 'following'
      ? remoteCursors.find(
          (cursor) => cursor.actorId === livePane.targetActorId,
        )
      : undefined;
  useEffect(() => {
    if (
      import.meta.env.MODE !== 'test' &&
      import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1'
    )
      return;
    const arm = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const value = event.detail;
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      const detail = value as Record<string, unknown>;
      if (
        detail.taskId !== taskId ||
        typeof detail.actorId !== 'string' ||
        typeof detail.workingRevision !== 'string' ||
        !Number.isSafeInteger(detail.anchor) ||
        !Number.isSafeInteger(detail.focus) ||
        typeof detail.nonce !== 'string' ||
        !/^[A-Za-z0-9_-]{8,64}$/.test(detail.nonce)
      )
        return;
      cursorSampleNonces.current.set(
        `${detail.actorId}\u0000${detail.workingRevision}\u0000${detail.anchor}\u0000${detail.focus}`,
        detail.nonce,
      );
      setInteractiveWorkspacePerformanceBookkeeping(
        taskId,
        cursorSampleNonces.current.size,
      );
    };
    window.addEventListener(
      INTERACTIVE_WORKSPACE_REMOTE_CURSOR_NONCE_EVENT,
      arm,
    );
    const unregister = registerInteractiveWorkspaceTaskRoomListener(
      `${taskId}:remote-cursor-nonce`,
    );
    return () => {
      window.removeEventListener(
        INTERACTIVE_WORKSPACE_REMOTE_CURSOR_NONCE_EVENT,
        arm,
      );
      unregister();
      clearInteractiveWorkspacePerformanceBookkeeping(taskId);
    };
  }, [taskId]);
  useLayoutEffect(() => {
    if (
      import.meta.env.MODE !== 'test' &&
      import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1'
    )
      return;
    for (const cursor of remoteCursors) {
      const key = `${cursor.actorId}\u0000${cursor.workingRevision}\u0000${cursor.selection.anchor}\u0000${cursor.selection.focus}`;
      const sampleNonce = cursorSampleNonces.current.get(key);
      if (sampleNonce) {
        cursorSampleNonces.current.delete(key);
        setInteractiveWorkspacePerformanceBookkeeping(
          taskId,
          cursorSampleNonces.current.size,
        );
      }
      emitRemoteCursorCommitPerformanceMark({
        taskId,
        actorId: cursor.actorId,
        workingRevision: cursor.workingRevision,
        anchor: cursor.selection.anchor,
        focus: cursor.selection.focus,
        ...(sampleNonce ? { sampleNonce } : {}),
        committedEpochMs: browserEpochMs(),
      });
    }
  }, [remoteCursors, taskId]);
  useEffect(() => {
    if (!followedCursor || !editorRef.current) return;
    editorRef.current.setSelectionRange(
      followedCursor.selection.anchor,
      followedCursor.selection.focus,
    );
  }, [followedCursor]);
  function stopWatching() {
    if (shared && livePane)
      void shared.command({ command: 'stop', paneId }).catch(() => {});
  }
  function publishCursor(selection: { anchor: number; focus: number }) {
    if (
      !shared?.live?.generation ||
      shared.stream === 'terminal' ||
      !documentRevision
    )
      return;
    const bound = authoritativeText.length;
    const generation = operationGeneration.current;
    const context = cursorContext.current;
    const key = `${generation}:${context}`;
    queuedCursor.current = {
      key,
      context,
      generation,
      send: () =>
        shared.command({
          command: 'cursor',
          generation: shared.live!.generation,
          workingRevision: documentRevision,
          selection: {
            anchor: Math.min(selection.anchor, bound),
            focus: Math.min(selection.focus, bound),
          },
        }),
    };
    if (cursorFlight.current === key) return;
    cursorFlight.current = key;
    // Ephemeral cursor updates have one in-flight request and one latest
    // pending value. Older HTTP responses cannot overtake the newest intent.
    void (async () => {
      try {
        while (
          cursorFlight.current === key &&
          queuedCursor.current?.key === key
        ) {
          const pending = queuedCursor.current;
          queuedCursor.current = undefined;
          if (
            !isCurrentOperation(pending.generation) ||
            pending.context !== cursorContext.current
          )
            continue;
          try {
            await pending.send();
          } catch {
            /* The authoritative live result owns availability. */
          }
        }
      } finally {
        if (cursorFlight.current === key) cursorFlight.current = undefined;
      }
    })();
  }

  async function adoptSettledText(
    settled: {
      kind: 'committed' | 'duplicate';
      revision: string;
      text: string;
    },
    observedDocument: object,
    settledTaskId: string,
    generation: number,
    submittedText: string,
  ) {
    if (!isCurrentOperation(generation)) return;
    let adopted =
      settled.kind === 'committed'
        ? adoptCommittedProjectTaskRoomDocument(
            queryClient,
            settledTaskId,
            observedDocument,
            {
              kind: 'committed',
              revision: settled.revision,
              text: settled.text,
            },
          )
        : undefined;
    // A duplicate receipt is proof of an earlier exact batch, not authority for
    // the current document. Gaps, missing cache entries, and malformed cache
    // values are likewise resolved only by a no-cache authoritative read.
    if (!adopted) {
      try {
        const refreshed = await refetchAuthoritativeProjectTaskRoomDocument(
          queryClient,
          settledTaskId,
        );
        if (refreshed.kind === 'snapshot' || refreshed.kind === 'delta')
          adopted = refreshed;
      } catch {}
    }
    if (!isCurrentOperation(generation)) return;
    if (!adopted) return;
    setPossibleEffect(undefined);
    authoritativeTextRef.current = adopted.text;
    setRejection(undefined);
    setSettlement(settled.kind);
    setAppliedDocument(adopted);
    setAuthoritativeText(adopted.text);
    inFlightText.current = undefined;
    heldDocument.current = undefined;
    takeOthersChanges(submittedText, adopted.text);
  }
  /** The edit was not stored: what others wrote meanwhile comes in now. */
  function endWithoutStoring() {
    inFlightText.current = undefined;
    const held = heldDocument.current;
    heldDocument.current = undefined;
    if (held) applyAuthoritativeDocumentRef.current(held);
  }
  function askRoomAgain() {
    refusals.current += 1;
    setRefused({ at: Date.now() });
    void room.refetch();
  }
  function countUnanswered(intentId: string) {
    setPossibleEffect((current) =>
      current?.intentId === intentId
        ? { ...current, unanswered: current.unanswered + 1 }
        : current,
    );
  }
  async function save() {
    const generation = operationGeneration.current;
    if (
      !writable ||
      refused ||
      text === authoritativeTextRef.current ||
      possibleEffect ||
      savingGeneration.current === generation ||
      plan.isPending ||
      batch.isPending
    )
      return;
    // Immediate stream application owns display, not the cache CAS token.
    // React Query structural sharing may copy that object on publication;
    // capture its exact canonical identity before planning the save instead.
    const observedDocument = queryClient.getQueryData<ProjectTaskRoomDocument>(
      projectTaskRoomQueries.document(taskId).queryKey,
    );
    if (
      observedDocument?.kind !== 'snapshot' &&
      observedDocument?.kind !== 'delta'
    )
      return;
    // A newer cache publication that the pane has not displayed yet is not
    // authority to save an older draft against that unseen document. Keep the
    // draft and wait for the ordinary query/stream display to catch up.
    if (
      observedDocument.kind !== displayedDocument?.kind ||
      observedDocument.revision !== displayedDocument.revision ||
      observedDocument.text !== displayedDocument.text
    ) {
      setRejection('The brief changed. Review it before retrying.');
      return;
    }
    if (!isCurrentOperation(generation)) return;
    const submittedText = text;
    const baseText = authoritativeTextRef.current;
    inFlightText.current = submittedText;
    const saveTaskId = taskId;
    const plannedDocumentGeneration = documentAuthorityGeneration.current;
    savingGeneration.current = generation;
    setRejection(undefined);
    setSettlement(undefined);
    const selection = { anchor: text.length, focus: text.length };
    let intent:
      | {
          intentId: string;
          intentDigest: string;
          observedDocument: object;
          submittedText: string;
          unanswered: number;
        }
      | undefined;
    /** Sent and not answered with a no: it may be stored. */
    let open = false;
    try {
      const planned = await plan.mutateAsync({
        intentId: randomCorrelationId(),
        desiredText: text,
        baseText,
        selection,
      });
      if (
        !isCurrentOperation(generation) ||
        documentAuthorityGeneration.current !== plannedDocumentGeneration
      )
        return;
      if (planned.kind === 'unchanged') {
        setPossibleEffect(undefined);
        // What the document says may differ: others changed it since.
        const stored = planned.text ?? submittedText;
        takeOthersChanges(submittedText, stored);
        authoritativeTextRef.current = stored;
        setAuthoritativeText(stored);
        setSettlement('unchanged');
        return;
      }
      if (planned.kind !== 'planned') {
        setPossibleEffect(undefined);
        setRejection(
          planned.reason ??
            (planned.kind === 'refused' || planned.kind === 'rejected'
              ? 'Station refused this edit.'
              : 'Station could not prepare this edit.'),
        );
        return;
      }
      intent = {
        intentId: planned.intentId,
        intentDigest: planned.digest,
        observedDocument,
        submittedText,
        unanswered: 0,
      };
      setPossibleEffect(intent);
      open = true;
      if (planned.bothChanged) setBothChanged(true);
      if (!isCurrentOperation(generation)) return;
      const settled = await batch.mutateAsync({
        intentId: intent.intentId,
        intentDigest: intent.intentDigest,
      });
      refusals.current = 0;
      if (settled.kind === 'committed' || settled.kind === 'duplicate') {
        await adoptSettledText(
          settled,
          intent.observedDocument,
          saveTaskId,
          generation,
          submittedText,
        );
      } else if (settled.kind === 'rejected') {
        open = false;
        if (!isCurrentOperation(generation)) return;
        setPossibleEffect(undefined);
        rejectSettlement(settled.reason);
      }
    } catch (error) {
      if (!isCurrentOperation(generation)) return;
      if (refusesAccess(error)) askRoomAgain();
      else if (!intent) {
        setPossibleEffect(undefined);
        setRejection('Station could not prepare this edit.');
      }
      /* A submitted exact receipt remains available for identical retry. */
    } finally {
      if (savingGeneration.current === generation)
        savingGeneration.current = undefined;
      if (!open && displayedTaskId.current === saveTaskId) endWithoutStoring();
      if (intent) countUnanswered(intent.intentId);
    }
  }
  async function retry() {
    if (!possibleEffect || batch.isPending) return;
    const generation = operationGeneration.current;
    if (!isCurrentOperation(generation)) return;
    try {
      const settled = await batch.mutateAsync({
        intentId: possibleEffect.intentId,
        intentDigest: possibleEffect.intentDigest,
      });
      refusals.current = 0;
      if (settled.kind === 'committed' || settled.kind === 'duplicate') {
        await adoptSettledText(
          settled,
          possibleEffect.observedDocument,
          taskId,
          generation,
          possibleEffect.submittedText,
        );
      } else if (settled.kind === 'rejected') {
        if (!isCurrentOperation(generation)) return;
        setPossibleEffect(undefined);
        endWithoutStoring();
        rejectSettlement(settled.reason);
      }
    } catch (error) {
      if (isCurrentOperation(generation) && refusesAccess(error))
        askRoomAgain();
      /* Keep the identical receipt; its effect is unknown. */
    } finally {
      countUnanswered(possibleEffect.intentId);
    }
  }
  function rejectSettlement(reason: string | undefined) {
    const capacity = roomCapacityRefusal(reason);
    setCapacityRefusal(capacity);
    setRejection(
      capacity
        ? ROOM_CAPACITY_REFUSAL_COPY[capacity]
        : (reason ?? 'Station refused this exact edit.'),
    );
  }
  const saveLatest = useRef(save);
  saveLatest.current = save;
  const retryLatest = useRef(retry);
  retryLatest.current = retry;
  const unanswered = possibleEffect?.unanswered ?? 0;
  const roomLatest = useRef(room);
  roomLatest.current = room;
  useEffect(() => {
    if (!refused) return;
    // Reading the room goes on while it says no, and a save while it says yes.
    const timer = window.setTimeout(
      () => {
        if (accessEnded) {
          refusals.current += 1;
          setRefused({ at: refused.at });
          void roomLatest.current.refetch();
        } else setRefused(undefined);
      },
      Math.min(450 * 2 ** refusals.current, 15_000),
    );
    return () => window.clearTimeout(timer);
  }, [refused, accessEnded]);
  useEffect(() => {
    if (!unanswered || !authorizationCurrent || refused) return;
    // The same edit under the same id is stored once, however often it is sent.
    const timer = window.setTimeout(
      () => void retryLatest.current(),
      Math.min(450 * 2 ** (unanswered - 1), 15_000),
    );
    return () => window.clearTimeout(timer);
  }, [unanswered, authorizationCurrent, refused]);
  useEffect(() => {
    if (
      !rejection ||
      capacityRefusal ||
      !dirty ||
      !writable ||
      possibleEffect ||
      retryCount.current >= 3
    )
      return;
    const timer = window.setTimeout(async () => {
      retryCount.current += 1;
      try {
        const refreshed = await refetchAuthoritativeProjectTaskRoomDocument(
          queryClient,
          taskId,
        );
        if (refreshed.kind === 'snapshot' || refreshed.kind === 'delta')
          applyAuthoritativeDocumentRef.current(refreshed);
        setRejection(undefined);
      } catch {
        setRejection('Autosave couldn’t refresh the brief.');
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [
    rejection,
    capacityRefusal,
    dirty,
    writable,
    possibleEffect,
    queryClient,
    taskId,
  ]);
  useEffect(() => {
    void text;
    if (
      !dirty ||
      !writable ||
      possibleEffect ||
      rejection ||
      refused ||
      plan.isPending ||
      batch.isPending
    )
      return;
    const timer = window.setTimeout(() => void saveLatest.current(), 450);
    return () => window.clearTimeout(timer);
  }, [
    text,
    dirty,
    writable,
    possibleEffect,
    rejection,
    refused,
    plan.isPending,
    batch.isPending,
  ]);
  const status =
    document.isLoading || room.isLoading
      ? 'Loading brief…'
      : !authorizationCurrent
        ? 'You no longer have access to this Task. The document is read-only.'
        : accessEnded
          ? 'This brief is read-only now.'
          : possibleEffect
            ? 'Saving brief…'
            : document.isError
              ? 'This brief is read-only until it refreshes.'
              : document.data?.kind === 'gap'
                ? 'The brief is out of date. Reload it before editing.'
                : document.data?.kind === 'unavailable'
                  ? 'The brief is unavailable. Editing is disabled.'
                  : !roomAvailable
                    ? 'The Task room is unavailable. This document is read-only.'
                    : !readable
                      ? 'You don’t have access to read this document.'
                      : !writable
                        ? 'This document is read-only.'
                        : settlement === 'unchanged'
                          ? 'Your draft matches the saved brief.'
                          : settlement === 'committed'
                            ? 'Saved'
                            : settlement === 'duplicate'
                              ? 'Saved'
                              : capacityRefusal
                                ? 'Not saved.'
                                : rejection
                                  ? 'Save refused. Your draft is retained for retry.'
                                  : dirty
                                    ? 'Saving brief…'
                                    : '';
  const saidBelow = saveOverdue || (accessEnded && dirty);
  const saveStatus = (hidden: string) => (
    <p
      className={`task-room-inline-status${saidBelow ? ` ${hidden}` : ''}`}
      id={`task-room-editor-status-${id}`}
      role="status"
    >
      {status}
    </p>
  );
  return (
    <section className="task-room-editor" aria-label="Task room editor">
      <div className="task-room-brief-heading">
        {startInPreview && <h2>Brief</h2>}
        {startInPreview && (
          <Button
            onClick={() => {
              if (editing) void saveLatest.current();
              setEditing(!editing);
            }}
          >
            {editing ? 'View brief' : 'Edit brief'}
          </Button>
        )}
        {(document.isError || document.data?.kind === 'unavailable') && (
          <TaskPlanNotice
            title="Couldn't load the latest brief"
            attempt={document.errorUpdateCount}
            action={
              // While editing, Reload brief below does this.
              editing ? undefined : (
                <Button
                  size="sm"
                  disabled={document.isFetching}
                  onClick={() => void document.refetch()}
                >
                  Retry
                </Button>
              )
            }
          />
        )}
      </div>
      {startInPreview && editing ? (
        <div className="task-room-save-line">
          {writable && (!status || saidBelow) && (
            <p>Changes save automatically.</p>
          )}
          {saveStatus('sr-only')}
        </div>
      ) : (
        saveStatus('task-room-inline-status--said-below')
      )}
      {rejection ? (
        <p className="task-room-inline-status" role="alert">
          {rejection}
        </p>
      ) : null}
      {!editing && (
        <div className="task-room-brief-rendered">
          {text ? (
            <BriefMarkdown
              softBreaks={false}
              loadingProjection={<SkeletonBlock label="Loading brief" />}
            >
              {text}
            </BriefMarkdown>
          ) : !documentLoaded || !documentAuthorityCurrent ? null : (
            <p>
              Add a goal and a Done when checklist to give this Task direction.
            </p>
          )}
        </div>
      )}
      <div hidden={!editing}>
        <label
          className={startInPreview ? 'sr-only' : undefined}
          htmlFor={`task-room-editor-${id}`}
        >
          Task brief
        </label>
        <textarea
          id={`task-room-editor-${id}`}
          ref={editorRef}
          data-station-performance-surface="task-editor"
          data-station-task-id={taskId}
          data-station-working-revision={documentRevision}
          value={text}
          onChange={(event) => {
            const enteredEpochMs = browserEpochMs();
            const nextText = event.currentTarget.value;
            retryCount.current = 0;
            putText(nextText);
            setRejection(undefined);
            setCapacityRefusal(undefined);
            setSettlement(undefined);
            setBothChanged(false);
            stopWatching();
            if (shared)
              void shared
                .command({ command: 'typing', active: true })
                .catch(() => {});
            publishCursor({
              anchor: event.currentTarget.selectionStart,
              focus: event.currentTarget.selectionEnd,
            });
            if (
              documentRevision &&
              (import.meta.env.MODE === 'test' ||
                import.meta.env
                  .VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE === '1')
            )
              emitTaskInputPerformanceMark({
                taskId,
                workingRevision: documentRevision,
                text: nextText,
                enteredEpochMs,
                exitedEpochMs: browserEpochMs(),
              });
          }}
          onBlur={() => void saveLatest.current()}
          onPointerDown={stopWatching}
          onKeyDown={stopWatching}
          onSelect={(event) =>
            publishCursor({
              anchor: event.currentTarget.selectionStart,
              focus: event.currentTarget.selectionEnd,
            })
          }
          readOnly={!writable}
          aria-describedby={`task-room-editor-status-${id}`}
        />
        <aside aria-label="Remote selections" hidden={!remoteCursors.length}>
          {remoteCursors.length ? (
            <ul>
              {remoteCursors.map((cursor) => {
                const participant = shared?.live?.participants.find(
                  (candidate) => candidate.actor.actorId === cursor.actorId,
                );
                return (
                  <li key={cursor.actorId} data-actor-id={cursor.actorId}>
                    {participant?.actor.kind === 'agent' ? 'Agent' : 'Human'}{' '}
                    {participant?.actor.label ?? 'participant'}: selection{' '}
                    {cursor.selection.anchor}–{cursor.selection.focus}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </aside>
        {(document.isError || rejection || document.data?.kind === 'gap') && (
          <button
            type="button"
            onClick={() => void document.refetch()}
            disabled={document.isFetching}
          >
            Reload brief
          </button>
        )}
      </div>
      {rejection && !capacityRefusal ? (
        <button
          type="button"
          onClick={() => void save()}
          disabled={!writable || plan.isPending || batch.isPending}
        >
          Retry autosave
        </button>
      ) : null}
      {accessEnded && dirty ? (
        <div className="task-room-editor__note">
          <WarningNote>
            You can’t change this Task any more. Copy your unsaved text if you
            still need it.
          </WarningNote>
        </div>
      ) : null}
      {bothChanged && !accessEnded && !saveOverdue ? (
        <div className="task-room-editor__note">
          <WarningNote>
            Somebody else changed the same words. Both versions are in the text.
          </WarningNote>
        </div>
      ) : null}
      <DiscardModal />
      {saveOverdue ? (
        <div className="task-room-editor__note">
          <WarningNote>
            Your last change isn’t saved yet. Keep this page open, Station keeps
            trying.
          </WarningNote>
        </div>
      ) : null}
    </section>
  );
}

/** No access, or no such Task; Station also says so when it cannot tell. */
function refusesAccess(error: unknown): boolean {
  return (
    error instanceof ProjectTaskRoomProtocolError &&
    (error.status === 403 || error.status === 404)
  );
}

/** After this many tries, about three seconds, the person hears about it. */
const QUIET_EDIT_RETRIES = 3;

type RoomCapacityRefusal = 'document-full' | 'evidence-ledger-full';

function roomCapacityRefusal(
  reason: string | undefined,
): RoomCapacityRefusal | undefined {
  return reason === 'document-full' || reason === 'evidence-ledger-full'
    ? reason
    : undefined;
}

/**
 * Plain words for the room's capacity refusals (#4007). Both are refused
 * before anything is written. A Task document keeps every character ever
 * typed in it, deleted ones included, so deleting never makes room; and the
 * revision history is shared by every Task on this Station (#4055).
 */
const ROOM_CAPACITY_REFUSAL_COPY: Record<RoomCapacityRefusal, string> = {
  'document-full':
    'Not saved: this Task document is full, and deleting text does not make room. Your unsaved text is only in this editor.',
  'evidence-ledger-full':
    "Not saved: Station's revision history is full, so no Task document edits can be saved. Your unsaved text is only in this editor.",
};
