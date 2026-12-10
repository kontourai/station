import { useQuery } from '@tanstack/react-query';
import { type RefObject, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useProject } from '../../contexts/ProjectsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { Button } from '../Button';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from '../chat-dock/SessionContextCard';
import { ChatDetailsUsage } from '../conversation-stats/ContextPercentage';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { DiffPanel } from './DiffPanel';
import { FileContentViewer } from './FileContentViewer';
import { FileTreePanel } from './FileTreePanel';
import { TerminalPanel } from './TerminalPanel';
import { useTerminalSessionStore } from './terminalSessionStore';
import './ChatCodingInspectorPanel.css';

const chatInspectorTabs = [
  { key: 'details', label: 'Details' },
  { key: 'usage', label: 'Usage' },
  { key: 'changes', label: 'Changes' },
  { key: 'files', label: 'Files' },
  { key: 'terminal', label: 'Terminal' },
] as const;

export type ChatInspectorTab = (typeof chatInspectorTabs)[number]['key'];

export function ChatInspectorPanel({
  id,
  tab,
  onSelect,
  details,
  project,
  inline,
  anchorRef,
  returnFocusTarget,
  onClose,
}: {
  id: string;
  tab: ChatInspectorTab;
  onSelect: (tab: ChatInspectorTab) => void;
  details: SessionContextCardProps;
  project: { slug: string; workingDir: string; threadId?: string } | null;
  inline: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}) {
  const [filePath, setFilePath] = useState<string | null>(null);
  const usageOnPhone = useIsMobile() && tab === 'usage';
  const content = (
    <>
      {usageOnPhone ? (
        <div className="responsive-dialog-header">
          <Button variant="ghost" onClick={onClose}>
            ‹ Chat
          </Button>
        </div>
      ) : (
        <ResponsiveDialogHeader
          title="This chat"
          closeLabel="Close inspector"
          onClose={onClose}
        />
      )}
      <Tabs
        id={id}
        items={chatInspectorTabs}
        activeKey={tab}
        onSelect={(key) => {
          const selected = chatInspectorTabs.find((entry) => entry.key === key);
          if (selected) onSelect(selected.key);
        }}
        activation="manual"
        aria-label="Chat inspector"
        fill
      />
      {chatInspectorTabs.map(({ key }) => (
        <div
          key={key}
          id={tabPanelElementId(id, key)}
          role="tabpanel"
          aria-labelledby={tabElementId(id, key)}
          className={`chat-inspector__panel${key === 'usage' ? ' chat-inspector__panel--usage' : ''}`}
          hidden={tab !== key}
        >
          {tab !== key ? null : key === 'details' ? (
            <div className="session-context-card chat-inspector__details">
              <SessionContextRows
                {...details}
                onOpenChanges={() => onSelect('changes')}
              />
            </div>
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
            <DiffPanel
              projectSlug={project.slug}
              workingDir={project.workingDir}
            />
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
      ariaLabel="This chat"
      onClose={onClose}
      anchorRef={anchorRef}
      returnFocusTarget={returnFocusTarget}
      overlayClassName="session-context-sheet-overlay"
      panelClassName={`session-context-sheet-panel chat-inspector chat-inspector--overlay${usageOnPhone ? ' chat-inspector--usage-page' : ''}`}
      sheetGesture={!usageOnPhone}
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
