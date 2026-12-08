import { type RefObject, useEffect, useId, useState } from 'react';
import { Button } from '../Button';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from '../chat-dock/SessionContextCard';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { CodingTerminalPane } from './CodingTerminalPane';
import { DiffPanel } from './DiffPanel';
import { FileContentViewer } from './FileContentViewer';
import { FileTreePanel } from './FileTreePanel';
import './ChatCodingInspectorPanel.css';

const chatInspectorTabs = [
  { key: 'details', label: 'Details' },
  { key: 'changes', label: 'Changes' },
  { key: 'files', label: 'Files' },
  { key: 'terminal', label: 'Terminal' },
] as const;

export type CodingInspectorTab = (typeof chatInspectorTabs)[number]['key'];

export function CodingInspectorPanel({
  tab,
  onSelect,
  details,
  project,
  inline,
  anchorRef,
  returnFocusTarget,
  onClose,
}: {
  tab: CodingInspectorTab;
  onSelect: (tab: CodingInspectorTab) => void;
  details: SessionContextCardProps;
  project: { slug: string; workingDir: string; gitDir: string } | null;
  inline: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
}) {
  const id = useId();
  const [filePath, setFilePath] = useState<string | null>(null);
  const [terminalMounted, setTerminalMounted] = useState(tab === 'terminal');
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
          {key === 'terminal' && project && (terminalMounted || tab === key) ? (
            <CodingTerminalPane
              presentation="pane"
              projectSlug={project.slug}
              workingDir={project.workingDir}
              hidden={tab !== key}
            />
          ) : tab !== key ? null : key === 'details' ? (
            <div className="session-context-card chat-inspector__details">
              <SessionContextRows
                {...details}
                onOpenChanges={() => onSelect('changes')}
              />
            </div>
          ) : !project ? (
            <Empty variant="compact" label="This chat has no project folder" />
          ) : key === 'changes' ? (
            <DiffPanel projectSlug={project.slug} workingDir={project.gitDir} />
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
  useEffect(() => {
    if (tab === 'terminal') setTerminalMounted(true);
  }, [tab]);

  return inline ? (
    <aside className="chat-inspector" aria-label="This chat">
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
