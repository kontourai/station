import {
  type ReadinessInitResultVM,
  useInitFlowMutation,
  useInitReadinessMutation,
} from '@kontourai/station-sdk';
import { type RefObject, useEffect, useId, useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import {
  type SessionContextCardProps,
  SessionContextRows,
} from '../chat-dock/SessionContextCard';
import {
  type WorkflowPlanArtifact,
  WorkflowPlanPanel,
} from '../flow/WorkflowPlanPanel';
import { ConfirmModal } from '../modals/ConfirmModal';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { ReadinessPanel } from '../readiness/ReadinessPanel';
import { Empty } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { TrustPanel } from '../trust/TrustPanel';
import { CodingTerminalPane } from './CodingTerminalPane';
import { DiffPanel } from './DiffPanel';
import { FileContentViewer } from './FileContentViewer';
import { FileTreePanel } from './FileTreePanel';
import './CodingInspectorPanel.css';

const FLOW_DOCS_URL = 'https://kontourai.io/flow';
const VERITAS_DOCS_URL = 'https://kontourai.io/veritas';
const TRUST_DOCS_URL = 'https://kontourai.io/surface';

function SetupCta({
  label,
  helper,
  onAction,
  pending,
  error,
  docsUrl,
  command,
  commandNote,
}: {
  label: string;
  helper?: string;
  onAction?: () => void;
  pending?: boolean;
  error?: string | null;
  docsUrl: string;
  /** When set, show a copyable command instead of a one-click action. */
  command?: string;
  /**
   * Why the copy-command fallback exists instead of the one-click action, so
   * the bare command does not read as an instruction to leave the app for a
   * terminal the reader may not have open.
   */
  commandNote?: string;
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  useEffect(() => {
    if (copyState === 'idle') return;
    const t = window.setTimeout(() => setCopyState('idle'), 1500);
    return () => window.clearTimeout(t);
  }, [copyState]);

  return (
    <div className="coding-inspector__cta">
      {command ? (
        <>
          {commandNote && (
            <p className="coding-inspector__cta-note">{commandNote}</p>
          )}
          <code className="coding-inspector__cta-command">{command}</code>
          <div className="coding-inspector__cta-row">
            <button
              type="button"
              className={`coding-inspector__cta-action${
                copyState === 'failed' ? ' copy-affordance--failed' : ''
              }`}
              title={
                copyState === 'failed'
                  ? 'This browser refused clipboard access — select the command above to copy it manually.'
                  : undefined
              }
              onClick={() => {
                void copyToClipboard(command).then((copied) => {
                  setCopyState(copied ? 'copied' : 'failed');
                });
              }}
            >
              {copyState === 'copied'
                ? 'Copied'
                : copyState === 'failed'
                  ? "Can't copy"
                  : 'Copy command'}
            </button>
            <a
              className="coding-inspector__cta-link"
              href={docsUrl}
              target="_blank"
              rel="noreferrer"
            >
              Docs
            </a>
          </div>
        </>
      ) : (
        <>
          {onAction && (
            <button
              type="button"
              className="coding-inspector__cta-action"
              onClick={onAction}
              disabled={pending}
            >
              {pending ? 'Working…' : label}
            </button>
          )}
          <a
            className="coding-inspector__cta-link"
            href={docsUrl}
            target="_blank"
            rel="noreferrer"
          >
            {helper ?? 'Learn more'}
          </a>
        </>
      )}
      {error && (
        <p className="coding-inspector__cta-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function WorkflowPlanInspectorContent({
  projectSlug,
  artifact,
  sessionTitle,
  runtimeState,
  configured,
}: {
  projectSlug: string;
  artifact: WorkflowPlanArtifact | null;
  sessionTitle?: string | null;
  runtimeState?: {
    status?: string | null;
    pendingApprovals?: number;
    isProcessingStep?: boolean;
  };
  configured: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const initFlow = useInitFlowMutation(projectSlug);
  const initError = initFlow.error
    ? describeStationFailure(initFlow.error).body
    : null;

  // A plan artifact can still arrive from chat even without a `.flow/` layout;
  // only show the setup CTA when neither a flow layout nor a live artifact
  // exists, so we never hide a real plan behind the empty state.
  if (!configured && !artifact) {
    return (
      <>
        <Empty
          variant="compact"
          label="No delivery flow"
          description="Add a Flow delivery definition to track gated steps, evidence, and route-backs as this project ships."
          action={
            <SetupCta
              label="Add a delivery flow"
              helper="What is Flow?"
              docsUrl={FLOW_DOCS_URL}
              pending={initFlow.isPending}
              error={initError}
              onAction={() => setConfirmOpen(true)}
            />
          }
        />
        <ConfirmModal
          isOpen={confirmOpen}
          title="Add a delivery flow?"
          message="Writes a starter .flow/ folder to your project."
          confirmLabel="Add flow"
          onConfirm={() => {
            setConfirmOpen(false);
            initFlow.mutate();
          }}
          onCancel={() => setConfirmOpen(false)}
        />
      </>
    );
  }

  return (
    <WorkflowPlanPanel
      artifact={artifact}
      sessionTitle={sessionTitle}
      runtimeState={runtimeState}
    />
  );
}

export function ReadinessInspectorContent({
  projectSlug,
}: {
  projectSlug: string;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const initReadiness = useInitReadinessMutation(projectSlug);
  const initError = initReadiness.error
    ? describeStationFailure(initReadiness.error).body
    : null;
  const result = initReadiness.data as ReadinessInitResultVM | undefined;
  const noCli = result?.outcome === 'no-cli';

  return (
    <>
      <ReadinessPanel
        projectSlug={projectSlug}
        renderSetup={() =>
          noCli ? (
            <SetupCta
              label="Set up readiness"
              docsUrl={VERITAS_DOCS_URL}
              command={result?.command ?? 'npx veritas init --non-interactive'}
              commandNote="The Veritas CLI isn't installed here. Run this in the project; it downloads the CLI and writes a .veritas/ folder."
            />
          ) : (
            <SetupCta
              label="Set up readiness"
              helper="What is Veritas?"
              docsUrl={VERITAS_DOCS_URL}
              pending={initReadiness.isPending}
              error={initError}
              onAction={() => setConfirmOpen(true)}
            />
          )
        }
      />
      <ConfirmModal
        isOpen={confirmOpen}
        title="Set up merge readiness?"
        message="Runs `veritas init`, which writes a .veritas/ folder to your project."
        confirmLabel="Set up"
        onConfirm={() => {
          setConfirmOpen(false);
          initReadiness.mutate();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

export function TrustInspectorContent({
  projectSlug,
}: {
  projectSlug: string;
}) {
  return (
    <div className="coding-inspector__trust">
      <TrustPanel projectSlug={projectSlug} />
      <SetupCta
        label="Trust bundles"
        helper="How trust bundles work"
        docsUrl={TRUST_DOCS_URL}
      />
    </div>
  );
}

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
            <Empty variant="compact" label="No project folder for this chat" />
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
