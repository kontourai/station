import type { PluginLifecycleProposal } from '@kontourai/station-contracts/plugin';
import {
  usePluginAgentEnginesCapability,
  usePluginRegistryAgentEnginesCapability,
} from '@kontourai/station-sdk';
import { type ReactNode, useState } from 'react';
import { Checkbox } from '../../components/Checkbox';
import { CheckGlyph, WarningGlyph } from '../../components/icons/Glyph';
import { PluginProposalSummary } from '../../components/plugins/PluginProposalSummary';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../../components/ResponsiveDialogSurface';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { compareProposalDigest } from '../../utils/pluginProposal';
import {
  agentEnginesForInstall,
  InstallPreviewAgentEngine,
  initialAgentEngineChoices,
} from './InstallPreviewAgentEngine';
import { PluginRegistryTrustSection } from './PluginRegistryTrustSection';
import { ReinstallDelta } from './ReinstallDelta';
import type { PreviewData, ReinstallFromSource } from './types';

type InstallPreviewModalProps = Omit<
  Parameters<typeof InstallPreviewBody>[0],
  'engineChoiceSupported'
> & {
  /**
   * Which install the confirm sends: `source` (`POST /api/plugins/install`,
   * the default) or `registry` (`POST /api/registry/plugins/install`, #6085).
   * Each takes the engine choice behind its own capability flag.
   */
  installRoute?: 'source' | 'registry';
};

export function InstallPreviewModal({
  installRoute = 'source',
  ...props
}: InstallPreviewModalProps) {
  const offersEngine = props.previewData.components.some(
    (component) => component.type === 'agent' && component.engine,
  );
  return offersEngine ? (
    <InstallPreviewWithEngineChoice {...props} installRoute={installRoute} />
  ) : (
    <InstallPreviewBody {...props} engineChoiceSupported={false} />
  );
}

/** #5995: asks the host whether it installs on the engine chosen here. */
function InstallPreviewWithEngineChoice({
  installRoute,
  ...props
}: Required<Pick<InstallPreviewModalProps, 'installRoute'>> &
  Omit<InstallPreviewModalProps, 'installRoute'>) {
  const source = usePluginAgentEnginesCapability(installRoute === 'source');
  const registry = usePluginRegistryAgentEnginesCapability(
    installRoute === 'registry',
  );
  const supported =
    (installRoute === 'registry' ? registry : source).data === true;
  return <InstallPreviewBody {...props} engineChoiceSupported={supported} />;
}

function InstallPreviewBody({
  engineChoiceSupported,
  previewData,
  previewSkips,
  installPending,
  onClose,
  onToggleSkip,
  onConfirm,
  proposal = null,
  reinstall = null,
  extensionAccess,
}: {
  /**
   * #2323 S4: the installed plugin this preview reinstalls from its source
   * folder, when the person chose "Reinstall from source". Adds the delta
   * against the installed plugin; the confirm and consent are unchanged.
   */
  reinstall?: ReinstallFromSource | null;
  /**
   * #2323 S5: the agent proposal this preview reviews, when the person came
   * from one. Provenance only: the confirm button below is the decision.
   */
  proposal?: PluginLifecycleProposal | null;
  extensionAccess?: ReactNode;
  engineChoiceSupported: boolean;
  previewData: PreviewData;
  previewSkips: Set<string>;
  installPending: boolean;
  onClose: () => void;
  onToggleSkip: (key: string) => void;
  /**
   * `agentEngines`: #5995, the engine each contributed Agent runs on, sent
   * only when the host installs on it (`pluginAgentEngines`, or
   * `pluginRegistryAgentEngines` for a registry install).
   */
  onConfirm: (
    dataPolicy?: 'preserve' | 'retain-and-reset',
    agentEngines?: Record<string, string | null>,
  ) => void;
}) {
  useDecisionSurface('plugin-install-preview');
  const [resetData, setResetData] = useState(false);
  const [engines, setEngines] = useState(() =>
    initialAgentEngineChoices(previewData.components),
  );
  const hasBlockingConflict = previewData.components.some(
    (component) => component.skippable === false && !!component.conflict,
  );
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      ariaLabelledBy="install-preview-title"
      overlayClassName="plugins__modal-overlay"
      panelClassName="plugins__modal"
    >
      <div className="plugins__modal-header">
        <h3 id="install-preview-title" className="plugins__modal-title">
          {reinstall ? 'Reinstall from source' : 'Install Preview'}
        </h3>
        <ResponsiveDialogCloseButton
          onClick={onClose}
          label="Close install preview"
        />
      </div>
      <div className="plugins__modal-body">
        <div className="plugins__preview-header">
          <strong>
            {previewData.manifest?.displayName || previewData.manifest?.name}
          </strong>
          <span className="plugins__card-version plugins__preview-version">
            v{previewData.manifest?.version}
          </span>
          {previewData.git && (
            <span className="plugins__cap plugins__cap--ref plugins__preview-version">
              {previewData.git.branch}@{previewData.git.hash}
            </span>
          )}
          {previewData.manifest?.description && (
            <div className="plugins__card-desc plugins__preview-desc">
              {previewData.manifest.description}
            </div>
          )}
        </div>
        {extensionAccess}
        <PluginRegistryTrustSection
          trust={previewData.registryTrust}
          context="preview"
        />
        {reinstall && (
          <ReinstallDelta reinstall={reinstall} previewData={previewData} />
        )}
        {proposal && (
          <ProposalProvenance
            proposal={proposal}
            previewDigest={previewData.contentDigest}
          />
        )}
        {previewData.conflicts.length > 0 && (
          <div className="plugins__modal-message plugins__message--error plugins__preview-conflicts">
            {previewData.conflicts.length} conflict
            {previewData.conflicts.length > 1 ? 's' : ''} detected — conflicting
            components are unchecked by default
          </div>
        )}
        <div className="plugins__registry-list">
          {previewData.components.map((component) => {
            const key = `${component.type}:${component.id}`;
            const skippable = component.skippable !== false;
            const skipped = skippable && previewSkips.has(key);
            const showEngine =
              engineChoiceSupported &&
              component.type === 'agent' &&
              !!component.engine &&
              !skipped;
            return (
              <div
                key={key}
                className={`plugins__registry-item${skipped ? ' plugins__registry-item--skipped' : ''}${showEngine ? ' plugins__registry-item--engine' : ''}`}
              >
                <div className="plugins__preview-label">
                  <Checkbox
                    checked={!skipped}
                    disabled={!skippable}
                    onChange={() => {
                      if (skippable) onToggleSkip(key);
                    }}
                  >
                    <span
                      className={`plugins__cap plugins__cap--${component.type === 'agent' ? 'agent' : component.type === 'layout' ? 'workspace' : component.type === 'provider' ? 'provider' : 'bundle'}`}
                    >
                      {component.type}
                    </span>
                    <span>{component.name || component.id}</span>
                  </Checkbox>
                </div>
                {showEngine && (
                  <InstallPreviewAgentEngine
                    agentId={component.id}
                    value={engines[component.id] ?? ''}
                    disabled={installPending}
                    onChange={(value) =>
                      setEngines((current) => ({
                        ...current,
                        [component.id]: value,
                      }))
                    }
                  />
                )}
                {component.conflict && (
                  <span className="plugins__preview-conflict-tag">
                    <WarningGlyph /> conflict
                    {component.conflict.existingSource
                      ? ` (${component.conflict.existingSource})`
                      : ''}
                  </span>
                )}
                {/* Non-skippable only means the package cannot install without
                    this declaration. It blocks install only when the server
                    also reported a conflict for it (see hasBlockingConflict). */}
                {!skippable &&
                  (component.conflict ? (
                    <span className="plugins__preview-conflict-tag">
                      Required package declaration — resolve the conflict before
                      install
                    </span>
                  ) : (
                    <span className="plugins__preview-required-tag">
                      Required
                    </span>
                  ))}
              </div>
            );
          })}
        </div>
        {previewData.dependencies && previewData.dependencies.length > 0 && (
          <div className="plugins__preview-deps">
            <div className="plugins__preview-deps-label">
              Dependencies ({previewData.dependencies.length})
            </div>
            <div className="plugins__registry-list">
              {previewData.dependencies.map((dependency) => (
                <div
                  key={dependency.id}
                  className="plugins__registry-item plugins__preview-dep-item"
                >
                  <div className="plugins__preview-dep-row">
                    <span className="plugins__cap plugins__cap--bundle">
                      dep
                    </span>
                    <span>{dependency.id}</span>
                    {dependency.git && (
                      <span className="plugins__cap plugins__cap--ref plugins__cap--sm">
                        {dependency.git.branch}@{dependency.git.hash}
                      </span>
                    )}
                    <span className="plugins__preview-dep-status">
                      {dependency.status === 'installed' ? (
                        <>
                          <CheckGlyph /> installed
                        </>
                      ) : dependency.status === 'will-install' ? (
                        '↓ will install'
                      ) : (
                        <>
                          <WarningGlyph /> missing
                        </>
                      )}
                    </span>
                  </div>
                  {dependency.status !== 'missing' && (
                    <PluginRegistryTrustSection
                      trust={dependency.registryTrust}
                      context={
                        dependency.status === 'installed'
                          ? 'installed'
                          : 'preview'
                      }
                      dependency={dependency.id}
                    />
                  )}
                  {dependency.components &&
                    dependency.components.length > 0 && (
                      <div className="plugins__preview-dep-components">
                        {dependency.components.map((component) => (
                          <span
                            key={`${component.type}:${component.id}`}
                            className={`plugins__cap plugins__cap--sm plugins__cap--${component.type === 'agent' ? 'agent' : component.type === 'layout' ? 'workspace' : 'provider'}`}
                          >
                            {component.type}:{component.id}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              ))}
            </div>
          </div>
        )}
        {previewData.existingDataScope && (
          <div>
            <p>Existing plugin data will be preserved.</p>
            <Checkbox
              checked={resetData}
              onChange={() => setResetData((value) => !value)}
              disabled={installPending}
            >
              Start with new data and retain the current data separately
            </Checkbox>
          </div>
        )}
        <ResponsiveSurfaceActions className="plugins__preview-actions">
          <button
            type="button"
            className="plugins__confirm-cancel"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="plugins__install-btn"
            onClick={() => {
              const dataPolicy =
                previewData.existingDataScope && resetData
                  ? 'retain-and-reset'
                  : 'preserve';
              if (engineChoiceSupported)
                onConfirm(
                  dataPolicy,
                  agentEnginesForInstall(
                    previewData.components,
                    engines,
                    previewSkips,
                  ),
                );
              else onConfirm(dataPolicy);
            }}
            disabled={installPending || hasBlockingConflict}
          >
            {reinstall
              ? installPending
                ? 'Reinstalling…'
                : resetData
                  ? 'Reinstall with New Data'
                  : 'Reinstall'
              : installPending
                ? 'Installing…'
                : resetData
                  ? 'Confirm Install with New Data'
                  : 'Confirm Install'}
          </button>
        </ResponsiveSurfaceActions>
      </div>
    </ResponsiveDialogSurface>
  );
}

function ProposalProvenance({
  proposal,
  previewDigest,
}: {
  proposal: PluginLifecycleProposal;
  previewDigest: string | undefined;
}) {
  const comparison = compareProposalDigest(proposal, previewDigest);
  return (
    <div
      className="plugins__modal-message plugins__preview-proposal"
      data-testid="install-preview-proposal"
    >
      <PluginProposalSummary
        author={proposal.author}
        source={proposal.source}
        rationale={proposal.rationale}
        testId="install-preview-proposal-summary"
      />
      {comparison === 'changed' && (
        <div
          className="plugins__message--warning"
          role="alert"
          data-testid="install-preview-proposal-changed"
        >
          <WarningGlyph /> Changed since proposed: these files are not the ones
          the agent proposed. Review what is here now before installing.
        </div>
      )}
      {comparison === 'not-recorded' && (
        <div data-testid="install-preview-proposal-unrecorded">
          {unrecordedDigestSentence(proposal)}
        </div>
      )}
    </div>
  );
}

/** Why there is nothing to compare, in the words the recorded reason allows. */
function unrecordedDigestSentence(proposal: PluginLifecycleProposal): string {
  switch (proposal.proposedContentDigestUnavailable) {
    case 'remote-source':
      return 'This is a git source. Station did not fetch it when it was proposed, so it cannot tell whether it changed since; review what the preview shows now.';
    case 'too-large':
      return 'The folder was too large for Station to record when it was proposed, so it cannot tell whether the files changed since.';
    default:
      return 'Station did not record the files when this was proposed, so it cannot tell whether they changed since.';
  }
}
