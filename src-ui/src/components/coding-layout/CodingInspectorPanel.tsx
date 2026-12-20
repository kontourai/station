import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  type ReadinessInitResultVM,
  useInitFlowMutation,
  useInitReadinessMutation,
} from '@kontourai/station-sdk';
import { useEffect, useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  type WorkflowPlanArtifact,
  WorkflowPlanPanel,
} from '../flow/WorkflowPlanPanel';
import { ConfirmModal } from '../modals/ConfirmModal';
import { ReadinessPanel } from '../readiness/ReadinessPanel';
import { Empty } from '../state';
import { TrustPanel } from '../trust/TrustPanel';
import './CodingInspectorPanel.css';

const FLOW_DOCS_URL = 'https://kontourai.io/flow';
const VERITAS_DOCS_URL = 'https://kontourai.io/veritas';
const TRUST_DOCS_URL = 'https://kontourai.io/surface';

function SetupCta({
  label,
  helper,
  confirmation,
  pending,
  error,
  docsUrl,
  command,
  commandNote,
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
  /** When set, show a copyable command instead of a one-click action. */
  command?: string;
  /**
   * Why the copy-command fallback exists instead of the one-click action, so
   * the bare command does not read as an instruction to leave the app for a
   * terminal the reader may not have open.
   */
  commandNote?: string;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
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
                  ? `${currentDeviceNoun().sentenceStart} refused clipboard access — select the command above to copy it manually.`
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
          {confirmation && (
            <button
              type="button"
              className="coding-inspector__cta-action"
              onClick={() => setConfirmOpen(true)}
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
  const initError = initFlow.error
    ? describeStationFailure(initFlow.error).body
    : null;

  // A plan artifact can still arrive from chat even without a `.flow/` layout;
  // only show the setup CTA when neither a flow layout nor a live artifact
  // exists, so we never hide a real plan behind the empty state.
  if (!configured && !artifact) {
    return (
      <Empty
        variant="compact"
        label="No delivery flow"
        description="Add a Flow delivery definition to track gated steps, evidence, and route-backs as this project ships."
        action={
          <SetupCta
            key={projectSlug}
            label="Add a delivery flow"
            helper="What is Flow?"
            docsUrl={FLOW_DOCS_URL}
            pending={initFlow.isPending}
            error={initError}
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

export function ReadinessInspectorContent({
  projectSlug,
}: {
  projectSlug: string;
}) {
  const initReadiness = useInitReadinessMutation(projectSlug);
  const initError = initReadiness.error
    ? describeStationFailure(initReadiness.error).body
    : null;
  const result = initReadiness.data as ReadinessInitResultVM | undefined;
  const noCli = result?.outcome === 'no-cli';

  return (
    <ReadinessPanel
      projectSlug={projectSlug}
      renderSetup={() =>
        noCli ? (
          <SetupCta
            key={projectSlug}
            label="Set up readiness"
            docsUrl={VERITAS_DOCS_URL}
            command={result?.command ?? 'npx veritas init --non-interactive'}
            commandNote="The Veritas CLI isn't installed here. Run this in the project; it downloads the CLI and writes a .veritas/ folder."
          />
        ) : (
          <SetupCta
            key={projectSlug}
            label="Set up readiness"
            helper="What is Veritas?"
            docsUrl={VERITAS_DOCS_URL}
            pending={initReadiness.isPending}
            error={initError}
            confirmation={{
              title: 'Set up merge readiness?',
              message:
                'Runs `veritas init`, which writes a .veritas/ folder to your project.',
              confirmLabel: 'Set up',
              onConfirm: () => initReadiness.mutate(),
            }}
          />
        )
      }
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
