import { useQuery } from '@tanstack/react-query';
import { type RefObject, useContext, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useProject } from '../../contexts/ProjectsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { Button } from '../Button';
import type { ChatTurnPatchTarget } from '../chat/ChatTurnPatchContext';
import { SubagentTranscriptCard } from '../chat/SubagentTranscriptCard';
import { foldTranscriptChildren } from '../chat/transcriptChildProjection';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from '../chat-dock/SessionContextCard';
import { ConversationConnectionProvider } from '../conversation/ConversationConnectionContext';
import { WorkMountContext } from '../conversation/SessionReaderBinding';
import { ChatDetailsUsage } from '../conversation-stats/ChatDetailsUsage';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import {
  type ChatInspectorData,
  ChatInspectorDetails,
} from './ChatInspectorDetails';
import { useChatInspectorLineage } from './ChatInspectorLineage';
import { ChatInspectorSetup } from './ChatInspectorSetup';
import { ChatInspectorTurnPatch } from './ChatInspectorTurnPatch';
import { DiffPanel } from './DiffPanel';
import { FileContentViewer } from './FileContentViewer';
import { FileTreePanel } from './FileTreePanel';
import { TerminalPanel } from './TerminalPanel';
import { useTerminalSessionStore } from './terminalSessionStore';
import './ChatCodingInspectorPanel.css';

const detailTabs = [
  { key: 'details', label: 'Overview' },
  { key: 'setup', label: 'Setup' },
  { key: 'usage', label: 'Usage' },
  { key: 'delegated', label: 'Delegated' },
] as const;

const workTab = { key: 'work', label: 'Work' } as const;
const workspaceTabs = [
  { key: 'details', label: 'Details' },
  { key: 'files', label: 'Files' },
  { key: 'changes', label: 'Changes' },
  { key: 'terminal', label: 'Terminal' },
] as const;

const classicTabs = [
  workspaceTabs[0],
  detailTabs[2],
  workspaceTabs[2],
  workspaceTabs[1],
  workspaceTabs[3],
] as const;

export type ChatInspectorTab =
  | typeof workTab.key
  | (typeof detailTabs)[number]['key']
  | (typeof workspaceTabs)[number]['key'];

export function ChatInspectorFiles({
  project,
}: {
  project: { slug: string; workingDir: string };
}) {
  const [filePath, setFilePath] = useState<string | null>(null);
  return filePath ? (
    <>
      <Button variant="ghost" onClick={() => setFilePath(null)}>
        Back to files
      </Button>
      <FileContentViewer
        projectSlug={project.slug}
        workingDir={project.workingDir}
        filePath={filePath}
        onClose={() => setFilePath(null)}
      />
    </>
  ) : (
    <FileTreePanel
      projectSlug={project.slug}
      workingDir={project.workingDir}
      onFileSelect={(intent) => setFilePath(intent.path)}
    />
  );
}

export function ChatInspectorPanel({
  id,
  tab: selectedTab,
  chatWorkspace,
  canOpenWork,
  onSelect,
  details,
  data,
  patch,
  onClearPatch,
  project,
  inline,
  anchorRef,
  returnFocusTarget,
  onClose,
}: {
  id: string;
  tab: ChatInspectorTab;
  chatWorkspace: boolean;
  canOpenWork?: boolean;
  onSelect: (tab: ChatInspectorTab) => void;
  details: SessionContextCardProps;
  data: ChatInspectorData;
  patch?: ChatTurnPatchTarget;
  onClearPatch: () => void;
  project: { slug: string; workingDir: string; threadId?: string } | null;
  inline: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}) {
  const [filePath, setFilePath] = useState<string | null>(null);
  const redesigned = details.details?.redesigned;
  const tab =
    selectedTab === 'work' && !(chatWorkspace && canOpenWork)
      ? 'details'
      : selectedTab;
  const mountWork = useContext(WorkMountContext);
  const pageOnPhone =
    useIsMobile() && (redesigned || tab === 'usage' || tab === 'work');
  const availableTabs = canOpenWork
    ? [workspaceTabs[0], workTab, ...workspaceTabs.slice(1)]
    : workspaceTabs;
  const git = details.gitStatus;
  const tabs = redesigned
    ? workspaceTabs
    : chatWorkspace
      ? availableTabs.map((item) =>
          item.key === 'changes' && git?.isRepo && git.changes.length
            ? { ...item, count: git.changes.length }
            : item,
        )
      : classicTabs;
  const mainTab =
    (chatWorkspace || redesigned) && detailTabs.some(({ key }) => key === tab)
      ? 'details'
      : tab;
  const detailTabId = `${id}-details`;
  const history = useChatInspectorLineage(
    data.conversationId,
    data.apiBase,
    data.requestScope,
    !redesigned && chatWorkspace && (tab === 'details' || tab === 'delegated'),
  );
  const work =
    tab === 'delegated'
      ? [...foldTranscriptChildren(history.data?.events)].filter(
          ([, child]) =>
            child.item.status !== 'running' || !details.details?.runningWork,
        )
      : [];
  const renderPanel = (key: ChatInspectorTab) =>
    key === 'work' ? (
      <>
        <div className="chat-inspector__work" ref={mountWork} />
        <div className="chat-inspector__work-empty">
          <Empty variant="compact" label="Work appears with loaded messages" />
        </div>
      </>
    ) : key === 'details' && (redesigned || !chatWorkspace) ? (
      <div className="session-context-card chat-inspector__details">
        <SessionContextRows
          {...details}
          onOpenChanges={() => onSelect('changes')}
        />
      </div>
    ) : key === 'details' ? (
      <ChatInspectorDetails
        data={data}
        details={details}
        history={history}
        checkout={
          project
            ? { projectSlug: project.slug, workingDir: project.workingDir }
            : undefined
        }
        onOpenChanges={() => {
          onClearPatch();
          onSelect('changes');
        }}
      />
    ) : key === 'setup' ? (
      <ChatInspectorSetup data={data} details={details} />
    ) : key === 'delegated' ? (
      <div className="chat-inspector__details">
        {details.details?.runningWork}
        {history.isLoading ? (
          <SkeletonBlock count={1} label="Loading delegated work" />
        ) : history.isError ? (
          <ErrorState
            variant="compact"
            title="Couldn’t read delegated work"
            action={
              <Button onClick={() => void history.refetch()}>Retry</Button>
            }
          />
        ) : work.length > 0 ? (
          <ConversationConnectionProvider
            value={{
              apiBase: data.apiBase,
              requestScope: data.requestScope ?? undefined,
              station: data.station,
            }}
          >
            {work.map(([key, child]) => (
              <SubagentTranscriptCard
                key={key}
                child={{ ...child, stationName: data.where }}
              />
            ))}
          </ConversationConnectionProvider>
        ) : !details.details?.runningWork ? (
          <Empty
            variant="compact"
            label="Nothing here yet"
            description="Work this chat delegates to other agents appears here."
          />
        ) : null}
      </div>
    ) : key === 'changes' && patch ? (
      <>
        <div className="chat-inspector__details">
          <h3>Observed turn patch</h3>
          {project && (
            <Button variant="ghost" size="sm" onClick={onClearPatch}>
              Working tree
            </Button>
          )}
        </div>
        <ChatInspectorTurnPatch target={patch} />
      </>
    ) : key === 'usage' ? (
      <ChatDetailsUsage />
    ) : !project ? (
      <Empty variant="compact" label="This chat has no project folder" />
    ) : key === 'terminal' ? (
      project.threadId ? (
        <ChatInspectorTerminal
          projectSlug={project.slug}
          workingDir={project.workingDir}
          threadId={project.threadId}
        />
      ) : (
        <Empty
          variant="compact"
          label="Start the chat before opening its terminal"
        />
      )
    ) : key === 'changes' ? (
      <DiffPanel projectSlug={project.slug} workingDir={project.workingDir} />
    ) : filePath ? (
      <>
        <Button variant="ghost" onClick={() => setFilePath(null)}>
          Back to files
        </Button>
        <FileContentViewer
          projectSlug={project.slug}
          workingDir={project.workingDir}
          filePath={filePath}
          onClose={() => setFilePath(null)}
        />
      </>
    ) : (
      <FileTreePanel
        projectSlug={project.slug}
        workingDir={project.workingDir}
        onFileSelect={(intent) => setFilePath(intent.path)}
      />
    );
  const content = (
    <>
      {pageOnPhone ? (
        <div className="responsive-dialog-header">
          <Button variant="ghost" onClick={onClose}>
            ‹ Chat
          </Button>
        </div>
      ) : (
        <ResponsiveDialogHeader
          title={redesigned ? (data.title ?? 'Details') : 'This chat'}
          closeLabel="Close inspector"
          onClose={onClose}
        />
      )}
      <Tabs
        id={id}
        items={tabs}
        activeKey={mainTab}
        onSelect={(key) => {
          const selected = tabs.find((entry) => entry.key === key);
          if (selected) onSelect(selected.key);
        }}
        activation="manual"
        aria-label="Chat inspector"
        className="chat-inspector__tabs"
      />
      {tabs.map(({ key }) => (
        <div
          key={key}
          id={tabPanelElementId(id, key)}
          role="tabpanel"
          aria-labelledby={tabElementId(id, key)}
          className={`chat-inspector__panel${key === 'usage' ? ' chat-inspector__panel--usage' : ''}`}
          hidden={mainTab !== key}
        >
          {mainTab !== key ? null : !redesigned &&
            chatWorkspace &&
            key === 'details' ? (
            <>
              <Tabs
                id={detailTabId}
                items={detailTabs}
                activeKey={tab}
                onSelect={(selected) => {
                  const detail = detailTabs.find(
                    (item) => item.key === selected,
                  );
                  if (detail) onSelect(detail.key);
                }}
                activation="manual"
                aria-label="Chat details"
                className="chat-inspector__tabs"
              />
              {detailTabs.map(({ key: detail }) => (
                <div
                  key={detail}
                  id={tabPanelElementId(detailTabId, detail)}
                  role="tabpanel"
                  aria-labelledby={tabElementId(detailTabId, detail)}
                  className={
                    detail === 'usage'
                      ? 'chat-inspector__panel--usage'
                      : undefined
                  }
                  hidden={tab !== detail}
                >
                  {tab === detail && renderPanel(detail)}
                </div>
              ))}
            </>
          ) : (
            renderPanel(key)
          )}
        </div>
      ))}
    </>
  );
  return inline ? (
    <aside id={id} className="chat-inspector" aria-label="This chat">
      {content}
    </aside>
  ) : (
    <ResponsiveDialogSurface
      layer="popover"
      historyMode="entry"
      ariaLabel={redesigned ? 'Details' : 'This chat'}
      onClose={onClose}
      anchorRef={anchorRef}
      returnFocusTarget={returnFocusTarget}
      overlayClassName="session-context-sheet-overlay"
      panelClassName={`session-context-sheet-panel chat-inspector chat-inspector--overlay${pageOnPhone ? ' chat-inspector--usage-page' : ''}`}
      sheetGesture={!pageOnPhone}
    >
      {content}
    </ResponsiveDialogSurface>
  );
}

function ChatInspectorTerminal({
  projectSlug,
  workingDir,
  threadId,
}: {
  projectSlug: string;
  workingDir: string;
  threadId: string;
}) {
  const { apiBase, connectionId } = useApiBase();
  const { project } = useProject(projectSlug);
  const store = useTerminalSessionStore();
  const projectId = project?.id;
  const bindingKey = `thread:${threadId}`;
  const sessions = useQuery({
    queryKey: [
      'coding-terminal-sessions',
      apiBase,
      connectionId ?? '',
      projectId ?? '',
      bindingKey,
    ],
    queryFn: () => store.list({ projectId: projectId!, bindingKey }),
    enabled: !!projectId,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 0,
    gcTime: 0,
  });

  if (!projectId || sessions.isPending || sessions.isFetching)
    return <SkeletonBlock count={1} label="Opening terminal" />;
  if (sessions.isError)
    return (
      <ErrorState
        variant="compact"
        title="Could not open terminal"
        action={<Button onClick={() => void sessions.refetch()}>Retry</Button>}
      />
    );

  const shell = sessions.data
    .filter(
      (session) =>
        (session.status === 'running' || session.status === 'starting') &&
        session.kind !== 'command' &&
        (!session.launch || session.launch.kind === 'shell'),
    )
    .at(-1);
  return (
    <TerminalPanel
      projectSlug={projectSlug}
      workingDir={workingDir}
      target={{ projectId, bindingKey }}
      terminalId={shell?.terminalId}
      isActive
    />
  );
}
