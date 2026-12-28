import { WORKSPACE_BASIS_PANE_RENDERER_NAME } from '@kontourai/station-basis-pane/workspace-basis-pane';
import { WORKSPACE_BOARD_PANE_RENDERER_NAME } from '@kontourai/station-board-pane/workspace-board-pane';
import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import { WORKSPACE_AGENTS_PANE_RENDERER_NAME } from '@kontourai/station-contracts/workspace-agents-pane';
import { WORKSPACE_BROWSER_PREVIEW_PANE_RENDERER_NAME } from '@kontourai/station-contracts/workspace-browser-preview';
import {
  isCanonicalWorkspaceChatPaneInstance,
  WORKSPACE_CHAT_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-chat-pane';
import {
  isCanonicalWorkspaceCodingDiffPaneInstance,
  isCanonicalWorkspaceCodingFileBrowserPaneInstance,
  isCanonicalWorkspaceCodingTerminalPaneInstance,
  WORKSPACE_CODING_DIFF_PANE_RENDERER_NAME,
  WORKSPACE_CODING_FILE_BROWSER_PANE_RENDERER_NAME,
  WORKSPACE_CODING_TERMINAL_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  isCanonicalWorkspaceDevicePaneInstance,
  WORKSPACE_DEVICE_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-device-pane';
import {
  isCanonicalWorkspacePlanPaneInstance,
  isCanonicalWorkspaceReadinessPaneInstance,
  isCanonicalWorkspaceTrustPaneInstance,
  WORKSPACE_PLAN_PANE_RENDERER_NAME,
  WORKSPACE_READINESS_PANE_RENDERER_NAME,
  WORKSPACE_TRUST_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { WORKSPACE_FILE_PREVIEW_PANE_RENDERER_NAME } from '@kontourai/station-contracts/workspace-file-preview';
import { WORKSPACE_HOME_PANE_RENDERER_NAME } from '@kontourai/station-contracts/workspace-home-pane';
import { WORKSPACE_LAYOUT_PANE_RENDERER_NAME } from '@kontourai/station-contracts/workspace-layout-pane';
import type {
  WorkspacePaneDescriptor,
  WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import type { WorkspacePaneAvailability } from '@kontourai/station-contracts/workspace-pane-availability';
import {
  isCanonicalWorkspacePluginDraftPaneInstance,
  WORKSPACE_PLUGIN_DRAFT_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-plugin-draft-pane';
import {
  isCanonicalWorkspacePullRequestPaneInstance,
  parseWorkspacePullRequestPaneId,
  pullRequestProviderForHost,
  WORKSPACE_PULL_REQUEST_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-pull-request-pane';
import {
  isCanonicalWorkspaceSpatialBoardPaneInstance,
  WORKSPACE_SPATIAL_BOARD_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-spatial-board';
import {
  isCanonicalTaskRoomWorkspacePaneInstance,
  WORKSPACE_TASK_ROOM_CHAT_DESCRIPTOR,
  WORKSPACE_TASK_ROOM_EDITOR_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-task-room';
import {
  isCanonicalWorkspaceTerminalPaneInstance,
  WORKSPACE_TERMINAL_PANE_RENDERER_NAME,
} from '@kontourai/station-contracts/workspace-terminal-pane';
import {
  useFlowDefinitionsQuery,
  useProjectLayoutQuery,
  useTaskGraphQuery,
} from '@kontourai/station-sdk';
import {
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button } from '../components/Button';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { CodingDiffPaneBody } from '../components/coding-layout/CodingDiffPaneBody';
import {
  ReadinessInspectorContent,
  TrustInspectorContent,
  WorkflowPlanInspectorContent,
} from '../components/coding-layout/CodingInspectorPanel';
import { DockedTerminalPane } from '../components/coding-layout/DockedTerminalPane';
import { FileTreePanel } from '../components/coding-layout/FileTreePanel';
import { selectWorkflowPlanSession } from '../components/coding-layout/planSession';
import { FlowRunConsole } from '../components/flow/FlowRunConsole';
import {
  deriveWorkflowPlanArtifact,
  toWorkflowPlanArtifact,
} from '../components/flow/WorkflowPlanPanel';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonBlock,
} from '../components/state';
import { useNavigation } from '../contexts/NavigationContext';
import {
  describeRelatedOpenRefusal,
  useOpenRelatedFilePreview,
} from '../contexts/openRelatedFilePreview';
import { usePaneRelations } from '../contexts/PaneRelationsContext';
import { toastStore } from '../contexts/ToastContext';
import { UnsavedGuardOwnerContext } from '../contexts/UnsavedGuardOwnerContext';
import { useOpenPullRequestInRegion } from '../contexts/useOpenInRegion';
import { useDerivedSessions } from '../hooks/useDerivedSessions';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { filesOpener } from '../regions/pane-opener';
import type { PaneOpener } from '../regions/pane-relations';
import { BrowserPreviewWorkspacePane } from './BrowserPreviewWorkspacePane';
import {
  type BuiltinWorkspacePaneRendererName,
  isCanonicalBuiltinCodingOccurrence,
  isCanonicalBuiltinWorkspacePaneDescriptor,
} from './builtinWorkspacePaneCanonical';
import { ChatElsewhere, ChatFolderUnknown, GoneCopy } from './ChatFolderStates';
import { CodingChatPane } from './CodingChatPane';
import {
  createFilePreviewPaneInstance,
  isCanonicalFilePreviewPaneInstance,
} from './filePreviewPaneInstance';
import {
  createFilePreviewPaneStatePreparation,
  filePreviewPaneStateSnapshot,
  subscribeFilePreviewPaneState,
} from './filePreviewPaneStateStorage';
import type { OpenFilePreviewIntent } from './openFilePreviewIntent';
import { isSeparateCopy, PlacedTool } from './PanelPlace';
import { ProjectTaskRoomConversation } from './ProjectTaskRoomConversation';
import {
  FencedRelatedPane,
  RelatedPaneStrip,
  usePhoneChatPreview,
} from './RelatedPaneStrip';
import { TaskRoomEditorPane } from './TaskRoomEditorPane';
import { usePanelFolder } from './usePanelFolder';
import { usePanelThread } from './usePanelThread';
import { useWorkspacePaneBoundIdentity } from './useWorkspacePaneBoundIdentity';
import { WorkspacePaneBindingUnavailable } from './WorkspacePaneBindingUnavailable';
import { useWorkspacePaneHostOpenAction } from './WorkspacePaneHostOpenContext';
import { workspacePaneDirectRoute } from './workspacePaneDirectRoute';
import { describeWorkspacePaneOpenRefusal } from './workspacePaneHostOpenOutcome';

export {
  isCanonicalBuiltinBrowserPreviewDescriptor,
  isCanonicalBuiltinCodingOccurrence,
} from './builtinWorkspacePaneCanonical';

import type { ChatSession } from '../types';
import {
  chatWaitsOnUser,
  requestsWaitingOnUser,
} from '../utils/waiting-approvals';

import { VISUAL_REPLY_PANE_RENDERER } from './visual-reply-pane';

const VisualReplyPane = lazy(() =>
  import('./VisualReplyPane').then(({ VisualReplyPane }) => ({
    default: VisualReplyPane,
  })),
);

const LazyFilePreviewPane = lazy(() =>
  import('./FilePreviewPane').then(({ FilePreviewPane }) => ({
    default: FilePreviewPane,
  })),
);

export interface BuiltinWorkspacePaneProps {
  descriptor: WorkspacePaneDescriptor;
  instance: WorkspacePaneInstance;
  /** Catalog-resolved only; never inferred by a renderer from platform globals. */
  browserPreviewAvailability?: WorkspacePaneAvailability;
}

type BuiltinWorkspacePaneComponent = (
  props: BuiltinWorkspacePaneProps,
) => ReactNode;

function BoundTaskRoomConversation({
  taskId,
  projectSlug,
}: {
  taskId: string;
  projectSlug: string;
}) {
  const graph = useTaskGraphQuery(taskId);
  return (
    <ProjectTaskRoomConversation
      taskId={taskId}
      projectSlug={projectSlug}
      taskCreatedAt={graph.data?.task.createdAt}
    />
  );
}

function useResolvedPaneIdentity(
  instance: WorkspacePaneInstance,
  needsLayout: boolean,
) {
  return useWorkspacePaneBoundIdentity(instance, needsLayout);
}

function FlowRunConsolePane({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(instance, false);
  // The console's own missing-descriptor check is intentionally left to archive#3261's follow-up.
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  return <FlowRunConsole projectSlug={identity.project.slug} />;
}

function ChatPane({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(
    instance,
    Boolean(instance.boundContext?.layoutId),
  );
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (instance.descriptorId === WORKSPACE_TASK_ROOM_CHAT_DESCRIPTOR.id) {
    const taskId = instance.boundContext?.taskId;
    if (
      !taskId ||
      !isCanonicalTaskRoomWorkspacePaneInstance(
        identity.project.id,
        taskId,
        instance,
      )
    )
      return (
        <WorkspacePaneBindingUnavailable
          identity={{ state: 'pane-instance-invalid' }}
        />
      );
    return (
      <BoundTaskRoomConversation
        taskId={taskId}
        projectSlug={identity.project.slug}
      />
    );
  }
  if (!isCanonicalWorkspaceChatPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <ChatWorkspacePane
      placement="fullscreen"
      projectSlug={identity.project.slug}
      {...(identity.layout ? { layoutSlug: identity.layout.slug } : {})}
    />
  );
}

function TaskRoomEditor({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(instance, false);
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  const taskId = instance.boundContext?.taskId;
  if (
    !taskId ||
    !isCanonicalTaskRoomWorkspacePaneInstance(
      identity.project.id,
      taskId,
      instance,
    )
  )
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return <TaskRoomEditorPane taskId={taskId} />;
}

function CodingPane({
  descriptor,
  instance,
  browserPreviewAvailability,
}: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(instance, true);
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalBuiltinCodingOccurrence(instance, descriptor))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <CodingChatPane
      projectId={identity.project.id}
      projectSlug={identity.project.slug}
      browserPreviewAvailability={browserPreviewAvailability}
    />
  );
}

/**
 * A coding pane's `boundContext.layoutId` is OPTIONAL (#2047 D5): a pane in
 * a coding layout binds the layout it was placed in; a pane in a dock region
 * is the PROJECT's and binds none (`REGION_SURFACE_PANES` mints it that way).
 * The same rule `ChatPane` already applies. A layout binding that IS present
 * still has to resolve — a dangling one is `layout-unresolvable`, not
 * silently a project pane.
 */
function codingPaneNeedsLayout(instance: WorkspacePaneInstance): boolean {
  return Boolean(instance.boundContext?.layoutId);
}

/**
 * Where a coding pane works (#2047 D5): the layout's `workingDirectory`
 * where the pane is layout-bound and the layout says, else the project's —
 * one derivation for all three panes, so a docked Terminal, Diff and Files
 * agree on the directory. Empty when neither names one (the panes render
 * "Workspace directory needed"). `project` is the resolved identity's; a
 * pane still resolving passes none and reads as empty, which the panes gate
 * on `identity.state` before showing.
 */
function codingWorkingDirectory(
  layout: { config?: Record<string, unknown> } | undefined,
  project: { workingDirectory?: string } | undefined,
): string {
  const fromLayout = layout?.config?.workingDirectory;
  if (typeof fromLayout === 'string' && fromLayout.trim())
    return fromLayout.trim();
  return project?.workingDirectory?.trim() ?? '';
}

/**
 * Review, and the sharpest instance of it in the app: a FAILED layout read
 * leaves `layout` undefined, `codingWorkingDirectory` returns `''`, and all
 * three coding panes rendered "Workspace directory needed — set this Project's
 * working directory". That is not merely an empty state, it is WRONG GUIDANCE:
 * it sends a user whose read hit a transient 500 off to reconfigure a project
 * that is already configured. Shared by the three panes so the distinction is
 * derived once, not re-decided per pane.
 */
function CodingLayoutReadFailure({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <ErrorState
      variant="compact"
      title="Couldn't load this Project's layout"
      description={describeReadFailure(error)}
      action={
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      }
    />
  );
}

function CodingFileBrowserPane({
  descriptor,
  instance,
}: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(
    instance,
    codingPaneNeedsLayout(instance),
  );
  const projectSlug =
    identity.state === 'resolved' ? identity.project.slug : '';
  const layoutSlug =
    identity.state === 'resolved' ? (identity.layout?.slug ?? '') : '';
  const projectId = identity.state === 'resolved' ? identity.project.id : '';
  const {
    data: layout,
    error: layoutError,
    refetch: refetchLayout,
  } = useProjectLayoutQuery(projectSlug, layoutSlug, {
    enabled: identity.state === 'resolved',
  });
  const paneHostOpen = useWorkspacePaneHostOpenAction();
  const filesOwner = useContext(UnsavedGuardOwnerContext);
  const projectName =
    identity.state === 'resolved' ? identity.project.name : undefined;
  // A direct Files tree lives under the phone layer. Returning to docked
  // Files instead would open a second tree, possibly in a different folder.
  const route =
    layoutSlug && !paneHostOpen
      ? workspacePaneDirectRoute(projectSlug, descriptor, instance, layoutSlug)
      : null;
  const opener = useMemo<PaneOpener | null>(() => {
    if (!projectId || !projectSlug) return null;
    const files = filesOpener(filesOwner ?? 'coding:file-browser', {
      projectId,
      projectSlug,
      projectName,
    });
    return route
      ? {
          occurrenceId: String(instance.instanceId),
          label: files.label,
          source: { kind: 'route', pathname: route, search: '' },
        }
      : files;
  }, [
    filesOwner,
    instance.instanceId,
    projectId,
    projectName,
    projectSlug,
    route,
  ]);
  const openPreviewInRegion = useOpenRelatedFilePreview(opener);
  // Up remounts a docked tree. Restore only its own Project's file, and only
  // beside the folder it was opened from.
  const relations = usePaneRelations();
  const target =
    !layoutSlug && opener ? relations.transientFor(opener)?.target : undefined;
  const related =
    target?.kind === 'file' &&
    target.projectId === projectId &&
    target.projectSlug === projectSlug
      ? { path: target.path, thread: target.thread }
      : null;
  const { openFilePreviewIntent, setLayout } = useNavigation();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const workingDir = codingWorkingDirectory(
    layout,
    identity.state === 'resolved' ? identity.project : undefined,
  );
  useEffect(() => {
    if (openFilePreviewIntent?.projectSlug === projectSlug)
      setSelectedPath(openFilePreviewIntent.path);
  }, [openFilePreviewIntent, projectSlug]);
  const openFile = useCallback(
    (intent: OpenFilePreviewIntent, thread: string | null) => {
      setSelectedPath(intent.path);
      // Docked Files and a direct Files route both lack a layout host
      // for the preview. Keep the current route intact.
      if ((!layoutSlug || !paneHostOpen) && openPreviewInRegion) {
        void openPreviewInRegion({
          projectId,
          projectSlug: intent.projectSlug,
          path: intent.path,
          ...(intent.lineRange ? { lineRange: intent.lineRange } : {}),
          ...(thread ? { thread } : {}),
        }).then((outcome) => {
          // A refused open says why; Cancel on an unsaved-changes guard is
          // the user's own answer and needs no notice.
          if (!outcome.ok && outcome.reason !== 'guard-cancelled')
            toastStore.show(describeRelatedOpenRefusal(outcome.reason), {
              tone: 'warning',
            });
        });
        return;
      }
      if (!paneHostOpen) return;
      // Compact layouts unmount inactive renderers. Only their host needs
      // the row in navigation, marked so Chat does not open another preview.
      if (layoutSlug)
        setLayout(projectSlug, layoutSlug, {
          openFilePreviewIntent: intent,
          from: 'pane',
        });
      const preview = createFilePreviewPaneInstance(
        {
          version: '1.0',
          projectSlug: intent.projectSlug,
          path: intent.path,
          ...(intent.lineRange ? { lineRange: intent.lineRange } : {}),
          wrap: true,
        },
        projectId,
      );
      if (!preview) return;
      const outcome = paneHostOpen.open(
        preview,
        createFilePreviewPaneStatePreparation(
          window.localStorage,
          preview.stateKey,
          {
            version: '1.0',
            projectSlug: intent.projectSlug,
            path: intent.path,
            ...(intent.lineRange ? { lineRange: intent.lineRange } : {}),
            ...(thread ? { thread } : {}),
            wrap: true,
          },
        ),
      );
      if (!outcome.ok)
        toastStore.show(describeWorkspacePaneOpenRefusal(outcome.reason), {
          tone: 'warning',
        });
    },
    [
      layoutSlug,
      openPreviewInRegion,
      paneHostOpen,
      projectId,
      projectSlug,
      setLayout,
    ],
  );
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspaceCodingFileBrowserPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  if (layoutError) {
    return (
      <CodingLayoutReadFailure
        error={layoutError}
        onRetry={() => void refetchLayout()}
      />
    );
  }
  if (!workingDir) {
    return (
      <Empty
        variant="compact"
        label="Workspace directory needed"
        description="Set this Project’s working directory before browsing files."
      />
    );
  }
  const files = (
    folder: string,
    { thread = null, onFolderMissing }: Partial<ToolPlacement> = {},
  ) => (
    <FileTreePanel
      projectSlug={projectSlug}
      workingDir={folder}
      onFolderMissing={onFolderMissing}
      {...(thread ? { thread } : {})}
      selectedPath={
        selectedPath ??
        // The same path in another folder is another file.
        (related?.thread === thread ? related.path : null)
      }
      onFileSelect={(intent) => openFile(intent, thread)}
    />
  );
  return (
    <DockedTool projectSlug={projectSlug} projectFolder={workingDir}>
      {files}
    </DockedTool>
  );
}

function CodingDiffPane({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(
    instance,
    codingPaneNeedsLayout(instance),
  );
  const projectSlug =
    identity.state === 'resolved' ? identity.project.slug : '';
  const layoutSlug =
    identity.state === 'resolved' ? (identity.layout?.slug ?? '') : '';
  const {
    data: layout,
    error: layoutError,
    refetch: refetchLayout,
  } = useProjectLayoutQuery(projectSlug, layoutSlug, {
    enabled: identity.state === 'resolved',
  });
  // #2049: a layout-less Diff pane is a dock region's, where a linked pull
  // request has somewhere better to go than this panel's own inner view —
  // its own tab, beside the conversation that linked it. In a coding layout
  // `layoutSlug` is set and this stays undefined, so the list keeps the
  // back-and-forth it was built for.
  const openPullRequest = useOpenPullRequestInRegion();
  const projectId = identity.state === 'resolved' ? identity.project.id : '';
  const openLinkedAsPane =
    !layoutSlug && openPullRequest
      ? (link: ConversationPullRequestLinkObservation) =>
          // The outcome is the answer to "did a tab open?", and the panel
          // falls back to its own inline review when it did not. Discarding
          // it would make a refusal a click that does nothing, where before
          // #2049 the row always opened the review.
          //
          // With no region named, the model does not refuse a surface it can
          // resolve: on a fine pointer it reveals or places the pane by the
          // surface's own rule (the first free dock region, else joining its
          // default), and on a bottom-only device it opens the pane over
          // Chat (the phone layer). So the reachable refusal is `no-surface`
          // — a key the pull-request id grammar cannot mint. NOT the `''`
          // projectId sentinel above: this callback is
          // only ever invoked from JSX rendered past the
          // `identity.state !== 'resolved'` early return, so `projectId` is
          // a real id by the time anyone can click. (Were it reachable the
          // opener would answer `no-surface`, not `unsupplied` — that name
          // is reserved for a `null` project, and `''` falls through to the
          // instance factory's own guard.)
          openPullRequest(
            {
              host: link.host,
              owner: link.repository.owner,
              repository: link.repository.name,
              ref: link.ref,
            },
            projectId,
          ).ok
      : undefined;
  const workingDir = codingWorkingDirectory(
    layout,
    identity.state === 'resolved' ? identity.project : undefined,
  );
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspaceCodingDiffPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  if (layoutError) {
    return (
      <CodingLayoutReadFailure
        error={layoutError}
        onRetry={() => void refetchLayout()}
      />
    );
  }
  if (!workingDir) {
    return (
      <Empty
        variant="compact"
        label="Workspace directory needed"
        description="Set this Project’s working directory before reviewing its diff."
      />
    );
  }
  const changes = (
    folder: string,
    { thread, onFolderMissing }: Partial<ToolPlacement> = {},
  ) => (
    <CodingDiffPaneBody
      projectSlug={projectSlug}
      workingDir={folder}
      {...(thread ? { thread } : {})}
      onFolderMissing={onFolderMissing}
      onOpenLinkedAsPane={openLinkedAsPane}
    />
  );
  return (
    <DockedTool projectSlug={projectSlug} projectFolder={workingDir}>
      {changes}
    </DockedTool>
  );
}

interface ToolPlacement {
  /** The chat's Session, when it works outside the Project's own folder. */
  thread: string | null;
  /** Its folder is no longer on the disk. */
  onFolderMissing: (() => void) | undefined;
}

interface DockedToolProps {
  projectSlug: string;
  projectFolder: string;
  children: (folder: string, placement?: ToolPlacement) => ReactNode;
}

/**
 * Files or Changes: they work where the open chat beside them works, and in
 * the Project's folder when there is none (`usePanelThread`).
 */
function DockedTool(props: DockedToolProps) {
  const thread = usePanelThread();
  if (thread?.elsewhere) return <ChatElsewhere />;
  if (thread?.pending)
    return <SkeletonBlock count={3} label="Finding this chat’s folder" />;
  if (thread?.unknown) return <ChatFolderUnknown {...thread.unknown} />;
  if (thread && thread.projectSlug === props.projectSlug)
    return <ChatTool conversationId={thread.conversationId} {...props} />;
  const { children, ...place } = props;
  return (
    <PlacedTool {...place} folder={place.projectFolder}>
      {children(place.projectFolder)}
    </PlacedTool>
  );
}

function ChatTool({
  conversationId,
  children,
  ...project
}: DockedToolProps & { conversationId: string }) {
  const place = usePanelFolder(conversationId, project.projectFolder);
  const [missing, setMissing] = useState<string | null>(null);
  if (place.state === 'pending')
    return <SkeletonBlock count={3} label="Finding this chat’s folder" />;
  if (place.state === 'failed')
    return <ChatFolderUnknown error={place.error} retry={place.retry} />;
  const { folder, thread, chatTitle } = place;
  const copy = isSeparateCopy(folder, project.projectFolder);
  return (
    <PlacedTool {...project} folder={folder} chatTitle={chatTitle}>
      {copy && missing === folder ? (
        <GoneCopy
          projectSlug={project.projectSlug}
          folder={folder}
          onBack={() => setMissing(null)}
        />
      ) : (
        // One instance for each folder: a tool remembers what was chosen in
        // it, and that must not carry over to another chat's copy.
        <Fragment key={folder}>
          {children(folder, {
            thread,
            // The tools explain a missing Project folder themselves.
            onFolderMissing: copy ? () => setMissing(folder) : undefined,
          })}
        </Fragment>
      )}
    </PlacedTool>
  );
}

function CodingTerminalWorkspacePane({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(
    instance,
    codingPaneNeedsLayout(instance),
  );
  const projectSlug =
    identity.state === 'resolved' ? identity.project.slug : '';
  const layoutSlug =
    identity.state === 'resolved' ? (identity.layout?.slug ?? '') : '';
  const {
    data: layout,
    error: layoutError,
    refetch: refetchLayout,
  } = useProjectLayoutQuery(projectSlug, layoutSlug, {
    enabled: identity.state === 'resolved',
  });
  const workingDir = codingWorkingDirectory(
    layout,
    identity.state === 'resolved' ? identity.project : undefined,
  );
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspaceCodingTerminalPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  if (layoutError) {
    return (
      <CodingLayoutReadFailure
        error={layoutError}
        onRetry={() => void refetchLayout()}
      />
    );
  }
  if (!workingDir) {
    return (
      <Empty
        variant="compact"
        label="Workspace directory needed"
        description="Set this Project’s working directory before opening a terminal."
      />
    );
  }
  return (
    <DockedTerminalPane projectSlug={projectSlug} workingDir={workingDir} />
  );
}

/**
 * What the plan panel shows of its chat's runtime: the status word and how
 * many requests of each kind still wait on the USER (a request already answered
 * from the queue stays open on the server but no longer waits on them).
 */
export function workflowPlanRuntimeState(
  planSession: ChatSession | null | undefined,
) {
  const waiting = planSession ? requestsWaitingOnUser(planSession) : [];
  const pendingInputs = waiting.filter(
    (id) => planSession?.pendingRequestKinds?.[id] === 'input',
  ).length;
  return {
    status: planSession?.orchestrationStatus ?? planSession?.status ?? null,
    pendingApprovals: waiting.length - pendingInputs,
    pendingInputs,
    waitingOnUser: planSession ? chatWaitsOnUser(planSession) : false,
    isProcessingStep: planSession?.isProcessingStep ?? false,
  };
}

function WorkspacePlanPane(props: BuiltinWorkspacePaneProps) {
  const developerFeatures = useDeveloperFeatures();
  if (!developerFeatures.flow)
    return (
      <Empty
        label="Experimental tool is off"
        description="Enable Flow delivery preview in Settings → Advanced → Developer tools."
      />
    );
  return <EnabledWorkspacePlanPane {...props} />;
}

function EnabledWorkspacePlanPane({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(instance, false);
  const projectSlug =
    identity.state === 'resolved' ? identity.project.slug : '';
  const activeChat = useNavigation((state) => state.activeChat);
  const projectSessions = useDerivedSessions('', null, projectSlug, {
    withPlan: true,
  });
  const flow = useFlowDefinitionsQuery(projectSlug);
  const planSession = useMemo(
    () => selectWorkflowPlanSession(projectSessions, activeChat),
    [activeChat, projectSessions],
  );
  const artifact = useMemo(
    () =>
      toWorkflowPlanArtifact(planSession?.planArtifact) ??
      deriveWorkflowPlanArtifact(planSession?.messages || []),
    [planSession],
  );
  const runtimeState = useMemo(
    () => workflowPlanRuntimeState(planSession),
    [planSession],
  );

  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspacePlanPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <WorkflowPlanInspectorContent
      projectSlug={projectSlug}
      artifact={artifact}
      sessionTitle={planSession?.title ?? null}
      runtimeState={runtimeState}
      configured={Boolean(flow.data?.initialized)}
    />
  );
}

function WorkspaceReadinessPane({ instance }: BuiltinWorkspacePaneProps) {
  const developerFeatures = useDeveloperFeatures();
  const identity = useResolvedPaneIdentity(instance, false);
  if (!developerFeatures.readiness)
    return (
      <Empty
        label="Experimental tool is off"
        description="Enable this tool in Settings → Advanced → Developer tools on this device."
      />
    );
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspaceReadinessPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <ReadinessInspectorContent
      key={identity.project.id}
      projectId={identity.project.id}
      projectSlug={identity.project.slug}
    />
  );
}

function WorkspaceTrustPane({ instance }: BuiltinWorkspacePaneProps) {
  const developerFeatures = useDeveloperFeatures();
  const identity = useResolvedPaneIdentity(instance, false);
  if (!developerFeatures.trust)
    return (
      <Empty
        label="Experimental tool is off"
        description="Enable this tool in Settings → Advanced → Developer tools on this device."
      />
    );
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspaceTrustPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return <TrustInspectorContent projectSlug={identity.project.slug} />;
}

/**
 * A File Preview occurrence: gated by its Station fence before anything below
 * reads its identity or its file (`FencedRelatedPane`).
 */
function FilePreviewWorkspacePane(props: BuiltinWorkspacePaneProps) {
  return (
    <FencedRelatedPane instanceId={String(props.instance.instanceId)}>
      <FilePreviewWorkspaceReader {...props} />
    </FencedRelatedPane>
  );
}

function FilePreviewWorkspaceReader({ instance }: BuiltinWorkspacePaneProps) {
  const phonePreview = usePhoneChatPreview(String(instance.instanceId));
  const identity = useResolvedPaneIdentity(instance, false);
  const stateKey = instance.stateKey;
  // SUBSCRIBED, not read at render time (#2085). The read was never stale —
  // it is the re-render that was missing. `openFilePreviewInRegion` writes a
  // newly requested line range onto a preview it already holds and then
  // reveals it; when that pane is already the selected tab of an
  // already-visible region the reveal produces an identical arrangement and
  // the region model's setters bail, so nothing rendered and the new range
  // waited for an unrelated render. The write is what notifies now, and the
  // write-then-roll-back discipline on the opener side is unchanged.
  const readState = useCallback(
    () => filePreviewPaneStateSnapshot(window.localStorage, stateKey),
    [stateKey],
  );
  const state = useSyncExternalStore(subscribeFilePreviewPaneState, readState);
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (
    !state ||
    !isCanonicalFilePreviewPaneInstance(instance, state) ||
    state.projectSlug !== identity.project.slug
  )
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-state-mismatch' }}
      />
    );
  return (
    <div className="related-pane">
      {!phonePreview && (
        <RelatedPaneStrip instanceId={String(instance.instanceId)} />
      )}
      <Suspense
        fallback={
          <SkeletonBlock count={3} label="Loading bounded file preview" />
        }
      >
        <LazyFilePreviewPane
          onKeepOpen={phonePreview?.keep}
          projectSlug={identity.project.slug}
          stateKey={instance.stateKey}
          state={state}
        />
      </Suspense>
    </div>
  );
}

const LazyPullRequestReviewPanel = lazy(() =>
  import('../components/coding-layout/PullRequestReviewPanel').then(
    ({ PullRequestReviewPanel }) => ({ default: PullRequestReviewPanel }),
  ),
);

/**
 * One pull request as its own pane (#2049): the SAME review surface the Diff
 * pane's list opens, given a target rebuilt from the pane's identity rather
 * than from a selected row. Everything in that target comes from the instance
 * — host, owner, repository and number from its id, the Project from its
 * binding, the provider from the host by Station's own two rules
 * (`pullRequestProviderForHost`) — so the pane is a function of what the
 * region holds and nothing on screen.
 *
 * No `onBack`: there is no list behind a tab. No `repositoryRootHint`
 * either — that hint is the Diff pane's observed repository root, and a link
 * click has no such observation to offer; inventing the Project's own root
 * would be a claim about where the repository is that nothing here made.
 */
function PullRequestWorkspacePane({ instance }: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(instance, false);
  const key = parseWorkspacePullRequestPaneId(String(instance.instanceId));
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!key || !isCanonicalWorkspacePullRequestPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <Suspense fallback={<SkeletonBlock label="Opening pull request review" />}>
      <LazyPullRequestReviewPanel
        target={{
          provider: pullRequestProviderForHost(key.host),
          host: key.host,
          owner: key.owner,
          repository: key.repository,
          ref: key.ref,
          project: identity.project.slug,
        }}
      />
    </Suspense>
  );
}

const LazyLayoutWorkspacePane = lazy(() =>
  import('./LayoutWorkspacePane').then(({ LayoutWorkspacePane }) => ({
    default: LayoutWorkspacePane,
  })),
);

/**
 * One Board or project Layout as a dock tab (#2157). Lazy because the
 * renderer imports the whole layout graph (`LayoutRenderer`, `SDKAdapter`)
 * — the same chunk the main region's `LayoutView` rides — and a host that
 * never docks a Layout should not download it to have it in the table.
 */
function LayoutWorkspacePaneEntry({ instance }: BuiltinWorkspacePaneProps) {
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading Layout" />}>
      <LazyLayoutWorkspacePane instance={instance} />
    </Suspense>
  );
}

const LazyAgentsWorkspacePane = lazy(() =>
  import('./AgentsWorkspacePane').then(({ AgentsWorkspacePane }) => ({
    default: AgentsWorkspacePane,
  })),
);

/**
 * The Agents pane (#2050). It takes no instance data — the conversation it
 * lists is navigation state, not pane identity — so unlike every pane above
 * it there is nothing here to resolve or refuse.
 */
function AgentsWorkspacePaneEntry() {
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading Agents" />}>
      <LazyAgentsWorkspacePane />
    </Suspense>
  );
}

const LazyDeviceWorkspacePane = lazy(() =>
  import('./DeviceWorkspacePane').then(({ DeviceWorkspacePane }) => ({
    default: DeviceWorkspacePane,
  })),
);

/**
 * The Device pane (#1969). It takes no instance ARGUMENTS — which device it
 * shows is bounded pane state the renderer reads, not part of the occurrence
 * — but it still refuses a non-canonical occurrence, the way the Work Board's
 * entry does: an occurrence carrying a Project is not this pane, and
 * rendering it as though it were would place a Station-wide device list under
 * a tab that claims to be a Project's.
 *
 * Lazy for the reason Home and Activity are, with one extra: the pane pulls
 * the mobile-device SDK client and its own stylesheet, and a region holding
 * only a Terminal must not download either to have this row in the table.
 */
function DeviceWorkspacePaneEntry(props: BuiltinWorkspacePaneProps) {
  if (!isCanonicalWorkspaceDevicePaneInstance(props.instance))
    return (
      <ErrorState
        title="Device is unavailable"
        description="This pane isn’t set up as the Device snapshot view."
      />
    );
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading Device" />}>
      <LazyDeviceWorkspacePane />
    </Suspense>
  );
}

const LazyHomeWorkspacePane = lazy(() =>
  import('../views/home/HomeWorkspacePane').then(({ HomeWorkspacePane }) => ({
    default: HomeWorkspacePane,
  })),
);

const LazyBoardWorkspacePane = lazy(() =>
  import('../views/board/BoardWorkspacePane').then(
    ({ BoardWorkspacePane }) => ({
      default: BoardWorkspacePane,
    }),
  ),
);

const LazySpatialBoardWorkspacePane = lazy(() =>
  import('./SpatialBoardWorkspacePane').then(
    ({ SpatialBoardWorkspacePane }) => ({
      default: SpatialBoardWorkspacePane,
    }),
  ),
);

// Basis is a task-local disclosure pane. Keep its Surface viewer and SDK
// dependencies out of every workspace host that merely enumerates built-ins.
const LazyBasisWorkspacePane = lazy(() =>
  import('./BasisWorkspacePane').then(({ BasisWorkspacePane }) => ({
    default: BasisWorkspacePane,
  })),
);

// Epic #2323 S3. Lazy for two reasons: the preview (and the in-process
// draft loader behind it) is its own chunk that a host which never opens it
// should not download, and nothing about a draft may load before its pane is
// actually opened.
const LazyPluginDraftPreviewPane = lazy(() =>
  import('./PluginDraftPreviewPane').then(({ PluginDraftPreviewPane }) => ({
    default: PluginDraftPreviewPane,
  })),
);

function PluginDraftWorkspacePaneEntry({
  instance,
}: BuiltinWorkspacePaneProps) {
  const identity = useResolvedPaneIdentity(instance, false);
  if (identity.state !== 'resolved')
    return <WorkspacePaneBindingUnavailable identity={identity} />;
  if (!isCanonicalWorkspacePluginDraftPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <Suspense
      fallback={<SkeletonBlock count={3} label="Loading Plugin preview" />}
    >
      <LazyPluginDraftPreviewPane projectSlug={identity.project.slug} />
    </Suspense>
  );
}

function BasisWorkspacePaneEntry(props: BuiltinWorkspacePaneProps) {
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading Basis" />}>
      <LazyBasisWorkspacePane {...props} />
    </Suspense>
  );
}

function SpatialBoardWorkspacePaneEntry(props: BuiltinWorkspacePaneProps) {
  if (!isCanonicalWorkspaceSpatialBoardPaneInstance(props.instance))
    return (
      <ErrorState
        title="Work Board is unavailable"
        description="This pane isn’t set up as the Work Board."
      />
    );
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading Work Board" />}>
      <LazySpatialBoardWorkspacePane {...props} />
    </Suspense>
  );
}

// Home binds no Project, so it never consults `useWorkspacePaneBoundIdentity`
// there is no captured identity to resolve. Its own renderer still refuses
// a non-canonical occurrence. It is lazy for the same reason the file preview
// is: Home is the root route's own chunk, and a Project host that never
// mounts Home should not download it to have it in the table.
function HomeWorkspacePaneEntry(props: BuiltinWorkspacePaneProps) {
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading Home" />}>
      <LazyHomeWorkspacePane {...props} />
    </Suspense>
  );
}

// The Console Board (archive#4142): the component lives in
// `@kontourai/station-board-pane`, and this lazy entry — via the wrapper
// that supplies its shell affordances — is core's ONE import of that
// package's component (`board-surface-single-mounter.test.ts`). Lazy for
// the same reason Home and Activity are: the Board is its own route's
// chunk (Console Kit's BoardView and board.css ride in it), and a host
// that never mounts it should not download it to have it in the table.
function BoardWorkspacePaneEntry(props: BuiltinWorkspacePaneProps) {
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading the Board" />}>
      <LazyBoardWorkspacePane {...props} />
    </Suspense>
  );
}

const LazyTerminalSessionPane = lazy(() =>
  import('./TerminalSessionPane').then((m) => ({
    default: m.TerminalSessionPane,
  })),
);
function TerminalSessionWorkspacePaneEntry({
  instance,
}: BuiltinWorkspacePaneProps) {
  if (!isCanonicalWorkspaceTerminalPaneInstance(instance))
    return (
      <WorkspacePaneBindingUnavailable
        identity={{ state: 'pane-instance-invalid' }}
      />
    );
  return (
    <Suspense fallback={<SkeletonBlock count={3} label="Loading terminal" />}>
      <LazyTerminalSessionPane instance={instance} />
    </Suspense>
  );
}

const builtinWorkspacePaneRegistry: Record<
  BuiltinWorkspacePaneRendererName,
  BuiltinWorkspacePaneComponent
> = {
  'flow-run-console': FlowRunConsolePane,
  [WORKSPACE_CHAT_PANE_RENDERER_NAME]: ChatPane,
  [WORKSPACE_TASK_ROOM_EDITOR_RENDERER_NAME]: TaskRoomEditor,
  coding: CodingPane,
  [WORKSPACE_CODING_FILE_BROWSER_PANE_RENDERER_NAME]: CodingFileBrowserPane,
  [WORKSPACE_CODING_DIFF_PANE_RENDERER_NAME]: CodingDiffPane,
  [WORKSPACE_CODING_TERMINAL_PANE_RENDERER_NAME]: CodingTerminalWorkspacePane,
  [WORKSPACE_PLAN_PANE_RENDERER_NAME]: WorkspacePlanPane,
  [WORKSPACE_READINESS_PANE_RENDERER_NAME]: WorkspaceReadinessPane,
  [WORKSPACE_TRUST_PANE_RENDERER_NAME]: WorkspaceTrustPane,
  [WORKSPACE_BROWSER_PREVIEW_PANE_RENDERER_NAME]: BrowserPreviewWorkspacePane,
  [WORKSPACE_FILE_PREVIEW_PANE_RENDERER_NAME]: FilePreviewWorkspacePane,
  [VISUAL_REPLY_PANE_RENDERER]: (props) => (
    <Suspense fallback={<SkeletonBlock label="Loading visual reply" />}>
      <VisualReplyPane instance={props.instance} />
    </Suspense>
  ),
  [WORKSPACE_PLUGIN_DRAFT_PANE_RENDERER_NAME]: PluginDraftWorkspacePaneEntry,
  [WORKSPACE_PULL_REQUEST_PANE_RENDERER_NAME]: PullRequestWorkspacePane,
  [WORKSPACE_LAYOUT_PANE_RENDERER_NAME]: LayoutWorkspacePaneEntry,
  [WORKSPACE_HOME_PANE_RENDERER_NAME]: HomeWorkspacePaneEntry,
  [WORKSPACE_AGENTS_PANE_RENDERER_NAME]: AgentsWorkspacePaneEntry,
  [WORKSPACE_DEVICE_PANE_RENDERER_NAME]: DeviceWorkspacePaneEntry,
  [WORKSPACE_TERMINAL_PANE_RENDERER_NAME]: TerminalSessionWorkspacePaneEntry,
  [WORKSPACE_SPATIAL_BOARD_PANE_RENDERER_NAME]: SpatialBoardWorkspacePaneEntry,
  [WORKSPACE_BOARD_PANE_RENDERER_NAME]: BoardWorkspacePaneEntry,
  [WORKSPACE_BASIS_PANE_RENDERER_NAME]: BasisWorkspacePaneEntry,
};

/** The host admits only direct, stable built-ins; plugin and MCP hosting wait for their own boundary. */
export function getBuiltinWorkspacePaneRenderer(
  descriptor: WorkspacePaneDescriptor,
  instance?: WorkspacePaneInstance,
): BuiltinWorkspacePaneComponent | null {
  if (descriptor.renderer.kind !== 'builtin-component') return null;
  if (!isCanonicalBuiltinWorkspacePaneDescriptor(descriptor, instance)) {
    return null;
  }
  return (
    builtinWorkspacePaneRegistry[
      descriptor.renderer.name as BuiltinWorkspacePaneRendererName
    ] ?? null
  );
}
