import { useQuery } from '@tanstack/react-query';
import { type RefObject, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useProject } from '../../contexts/ProjectsContext';
import { Button } from '../Button';
import { ChoiceMenu } from '../ChoiceMenu';
import type { ChatTurnPatchTarget } from '../chat/ChatTurnPatchContext';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from '../chat-dock/SessionContextCard';
import { ChatDetailsUsage } from '../conversation-stats/ChatDetailsUsage';
import {
  BranchGlyph,
  ChartGlyph,
  FolderGlyph,
  InfoGlyph,
  TerminalGlyph,
} from '../icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { ChatInspectorTurnPatch } from './ChatInspectorTurnPatch';
import { DiffPanel } from './DiffPanel';
import { FileContentViewer } from './FileContentViewer';
import { FileTreePanel } from './FileTreePanel';
import { TerminalPanel } from './TerminalPanel';
import { useTerminalSessionStore } from './terminalSessionStore';
import './ChatCodingInspectorPanel.css';

const detailsTab = {
  key: 'details',
  label: 'Details',
  icon: <InfoGlyph />,
} as const;
const usageTab = {
  key: 'usage',
  label: 'Usage',
  icon: <ChartGlyph />,
} as const;
const filesTab = {
  key: 'files',
  label: 'Files',
  icon: <FolderGlyph />,
} as const;
const changesTab = {
  key: 'changes',
  label: 'Changes',
  icon: <BranchGlyph />,
} as const;
const terminalTab = {
  key: 'terminal',
  label: 'Terminal',
  icon: <TerminalGlyph />,
} as const;
const classicTabs = [detailsTab, usageTab, changesTab, filesTab, terminalTab];
// With Chat workspace, Setup, Usage, Work and Delegated are sections of the
// one Details scroll (N-1), so the switch holds only what Details is not.
const workspaceTabs = [detailsTab, filesTab, changesTab, terminalTab] as const;

export type ChatInspectorTab =
  | typeof usageTab.key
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
  onSelect,
  details,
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
  onSelect: (tab: ChatInspectorTab) => void;
  details: SessionContextCardProps;
  patch?: ChatTurnPatchTarget;
  onClearPatch: () => void;
  project: { slug: string; workingDir: string; threadId?: string } | null;
  inline: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}) {
  const [filePath, setFilePath] = useState<string | null>(null);
  const git = details.gitStatus;
  const tabs = chatWorkspace
    ? workspaceTabs.map((item) =>
        item.key === 'changes' && git?.isRepo && git.changes.length
          ? { ...item, count: git.changes.length }
          : item,
      )
    : classicTabs;
  // With Chat workspace, Usage is a section of Details; its route opens
  // Details at that section.
  const routed =
    chatWorkspace && selectedTab === 'usage' ? 'details' : selectedTab;
  const selected = tabs.find((item) => item.key === routed) ?? detailsTab;
  const tab = selected.key;
  const renderPanel = (key: ChatInspectorTab) =>
    key === 'details' ? (
      <div className="session-context-card chat-inspector__details">
        <SessionContextRows
          {...details}
          onOpenChanges={() => onSelect('changes')}
        />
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
      <ResponsiveDialogHeader
        title={
          <ChoiceMenu<ChatInspectorTab>
            label="Chat inspector"
            value={tab}
            onChange={onSelect}
            options={tabs.map((item) => ({
              id: item.key,
              icon: item.icon,
              label:
                'count' in item ? `${item.label} (${item.count})` : item.label,
            }))}
          />
        }
        closeLabel="Close inspector"
        onClose={onClose}
      />
      <section
        key={tab}
        className={`chat-inspector__panel${tab === 'usage' ? ' chat-inspector__panel--usage' : ''}`}
        aria-label={selected.label}
      >
        {renderPanel(tab)}
      </section>
    </>
  );
  return inline ? (
    <aside
      id={id}
      className="chat-inspector"
      aria-label={chatWorkspace ? 'Details' : 'This chat'}
      data-summary={chatWorkspace && tab === 'details' ? '' : undefined}
    >
      {content}
    </aside>
  ) : (
    <ResponsiveDialogSurface
      layer="popover"
      historyMode="entry"
      ariaLabel={chatWorkspace ? 'Details' : 'This chat'}
      onClose={onClose}
      anchorRef={anchorRef}
      returnFocusTarget={returnFocusTarget}
      overlayClassName="session-context-sheet-overlay responsive-sheet"
      panelClassName="session-context-sheet-panel chat-inspector chat-inspector--overlay"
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
