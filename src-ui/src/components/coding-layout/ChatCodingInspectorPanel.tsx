import { openOrAdoptProjectShell } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { type RefObject, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useProject } from '../../contexts/ProjectsContext';
import { Button } from '../Button';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from '../chat-dock/SessionContextCard';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { CodingDiffPaneBody } from './CodingDiffPaneBody';
import { FileContentViewer } from './FileContentViewer';
import { FileTreePanel } from './FileTreePanel';
import { TerminalPanel } from './TerminalPanel';
import './ChatCodingInspectorPanel.css';

const chatInspectorTabs = [
  { key: 'details', label: 'Details' },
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
  const content = (
    <>
      <ResponsiveDialogHeader
        title="This chat"
        closeLabel="Close inspector"
        onClose={onClose}
      />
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
          className="chat-inspector__panel"
          hidden={tab !== key}
        >
          {tab !== key ? null : key === 'details' ? (
            <div className="session-context-card chat-inspector__details">
              <SessionContextRows
                {...details}
                onOpenChanges={() => onSelect('changes')}
              />
            </div>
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
            <CodingDiffPaneBody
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
  const { apiBase } = useApiBase();
  const { project } = useProject(projectSlug);
  const bindingKey = `thread:${threadId}`;
  const shell = useQuery({
    queryKey: ['chat-inspector-shell', apiBase, project?.id, bindingKey],
    queryFn: () =>
      openOrAdoptProjectShell(apiBase, projectSlug, {
        cols: 80,
        rows: 24,
        bindingKey,
      }),
    enabled: !!project?.id,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 0,
    gcTime: 0,
  });

  if (!project || shell.isPending || shell.isFetching)
    return <SkeletonBlock count={1} label="Opening terminal" />;
  if (shell.isError)
    return (
      <ErrorState
        variant="compact"
        title="Could not open terminal"
        action={<Button onClick={() => void shell.refetch()}>Retry</Button>}
      />
    );

  return (
    <TerminalPanel
      projectSlug={projectSlug}
      workingDir={workingDir}
      target={{ projectId: project.id, bindingKey }}
      terminalId={shell.data?.terminalId}
      isActive
    />
  );
}
