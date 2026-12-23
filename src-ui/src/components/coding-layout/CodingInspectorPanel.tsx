import {
  type ReadinessInitResultVM,
  useInitFlowMutation,
  useInitReadinessMutation,
} from '@kontourai/station-sdk';
import { type ReactNode, useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import { describeStationFailure } from '../../utils/stationFailure';
import { viewerTerminalAuthority } from '../../workspace-panes/relatedTerminalSessions';
import { useDockProject } from '../../workspace-panes/useDockProject';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import {
  type WorkflowPlanArtifact,
  WorkflowPlanPanel,
} from '../flow/WorkflowPlanPanel';
import { FolderGlyph, TerminalGlyph } from '../icons/Glyph';
import { ConfirmModal } from '../modals/ConfirmModal';
import { ReadinessPanel } from '../readiness/ReadinessPanel';
import { Empty } from '../state';
import { TerminalCommandCard } from '../TerminalCommandCard';
import { TrustPanel } from '../trust/TrustPanel';
import { requestProjectShell } from './terminalShellRequest';
import './CodingInspectorPanel.css';

const FLOW_DOCS_URL = 'https://kontourai.io/flow';
const VERITAS_DOCS_URL = 'https://kontourai.io/veritas';
const TRUST_DOCS_URL = 'https://kontourai.io/surface';

function setupError(error: unknown, refusal: string) {
  if (!error) return null;
  return describeStationFailure(error, undefined, undefined, undefined, {
    kind: 'write',
    refusal,
  }).body;
}

function SetupCta({
  label,
  helper,
  confirmation,
  pending,
  error,
  docsUrl,
  children,
}: {
  label: string;
  helper?: string;
  confirmation?: {
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  };
  pending?: boolean;
  error?: string | null;
  docsUrl: string;
  children?: ReactNode;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <div className="coding-inspector__cta">
      {children}
      <ActionRow
        overflowLabel="More setup actions"
        primary={
          confirmation && (
            <Button
              variant="primary"
              onClick={() => setConfirmOpen(true)}
              pending={pending}
              pendingLabel="Working…"
            >
              {label}
            </Button>
          )
        }
        secondary={
          <a
            className="coding-inspector__cta-link"
            href={docsUrl}
            target="_blank"
            rel="noreferrer"
          >
            {helper ?? 'Learn more'}
          </a>
        }
      />
      {confirmation && (
        <ConfirmModal
          {...confirmation}
          isOpen={confirmOpen}
          onConfirm={() => {
            setConfirmOpen(false);
            confirmation.onConfirm();
          }}
          onCancel={() => setConfirmOpen(false)}
        />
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
  const initFlow = useInitFlowMutation(projectSlug);

  // A plan artifact can still arrive from chat even without a `.flow/` layout;
  // only show the setup CTA when neither a flow layout nor a live artifact
  // exists, so we never hide a real plan behind the empty state.
  if (!configured && !artifact) {
    return (
      <Empty
        variant="prominent"
        label="No delivery flow"
        description="Track gates, evidence and steps that need another pass."
        action={
          <SetupCta
            key={projectSlug}
            label="Add a delivery flow"
            helper="What is Flow?"
            docsUrl={FLOW_DOCS_URL}
            pending={initFlow.isPending}
            error={setupError(initFlow.error, 'add a delivery flow')}
            confirmation={{
              title: 'Add a delivery flow?',
              message: 'Writes a starter .flow/ folder to your project.',
              confirmLabel: 'Add flow',
              onConfirm: () => initFlow.mutate(),
            }}
          />
        }
      />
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

function VeritasInstall({
  projectId,
  projectSlug,
  command,
}: {
  projectId: string;
  projectSlug: string;
  command?: string;
}) {
  const dock = useDockProject();
  const { observation } = useAuthorityPersistence();
  const showSurface = useShowSurface();
  const canOpen =
    !dock.pending &&
    dock.projectId === projectId &&
    dock.projectSlug === projectSlug &&
    viewerTerminalAuthority(observation) === 'operate';
  // Older hosts suggested a temporary, unscoped npx package.
  const install =
    command &&
    /^(npm install|pnpm add( -w)?|yarn add|bun add) -D @kontourai\/veritas$/.test(
      command,
    );
  return (
    <>
      <p className="coding-inspector__cta-note">
        {install
          ? 'Install Veritas in the project, then retry setup.'
          : 'Add @kontourai/veritas as a development dependency in this project, then retry setup.'}
      </p>
      {install && (
        <TerminalCommandCard
          label={
            <>
              <FolderGlyph /> {projectSlug}
            </>
          }
          command={command}
          action={
            canOpen ? (
              <Button
                variant="ghost"
                aria-label="Open project terminal"
                title="Open project terminal"
                onClick={() => {
                  requestProjectShell(projectSlug);
                  showSurface('coding:terminal', undefined, {
                    region: 'bottom',
                  });
                }}
              >
                <TerminalGlyph />
              </Button>
            ) : undefined
          }
        />
      )}
    </>
  );
}

export function ReadinessInspectorContent({
  projectSlug,
  projectId,
}: {
  projectSlug: string;
  projectId: string;
}) {
  const initReadiness = useInitReadinessMutation(projectSlug);
  const result = initReadiness.data as ReadinessInitResultVM | undefined;
  const noCli = result?.outcome === 'no-cli';

  return (
    <ReadinessPanel
      projectSlug={projectSlug}
      renderSetup={() => (
        <SetupCta
          key={projectSlug}
          label={noCli ? 'Retry setup' : 'Set up readiness'}
          helper={noCli ? 'Docs' : 'What is Veritas?'}
          docsUrl={VERITAS_DOCS_URL}
          pending={initReadiness.isPending}
          error={setupError(initReadiness.error, 'set up readiness')}
          confirmation={{
            title: 'Set up merge readiness?',
            message:
              'Runs `veritas init` if the project needs a .veritas/ folder.',
            confirmLabel: 'Set up',
            onConfirm: () => initReadiness.mutate(),
          }}
        >
          {noCli && (
            <VeritasInstall
              projectId={projectId}
              projectSlug={projectSlug}
              command={result.command}
            />
          )}
        </SetupCta>
      )}
    />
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
