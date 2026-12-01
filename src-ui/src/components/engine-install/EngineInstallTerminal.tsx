import type { EngineInstallFailure } from '@kontourai/station-contracts/acp';
import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { openExternalLink } from '../../platform/openExternalLink';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { TerminalPanel } from '../coding-layout/TerminalPanel';
import { WarningGlyph } from '../icons/Glyph';
import { ConfirmModal } from '../modals/ConfirmModal';
import { PageCallout } from '../PageCallout';
import { ErrorState, SkeletonBlock } from '../state';
import { describeInstallFailure } from './engine-install-failure';
import '../engine-sign-in/EngineSignInPanel.css';
import './EngineInstallTerminal.css';

export function EngineInstallTerminal({
  id,
  onFinished,
  installNeeded = true,
  onRunningChange,
}: {
  id: string;
  onFinished: () => void;
  installNeeded?: boolean;
  onRunningChange?: (running: boolean) => void;
}) {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <ScopedInstaller
      key={`${scope.apiBase}:${scope.authorityKey}:${id}`}
      id={id}
      scope={scope}
      onFinished={onFinished}
      installNeeded={installNeeded}
      onRunningChange={onRunningChange}
    />
  ) : null;
}
function ScopedInstaller({
  id,
  scope,
  onFinished,
  installNeeded,
  onRunningChange,
}: {
  id: string;
  installNeeded: boolean;
  onRunningChange?: (running: boolean) => void;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onFinished: () => void;
}) {
  const { query, start, stop, offered } = useEngineInstallTerminal(id, scope);
  const { navigate } = useNavigationActions();
  const request = useRef<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    command: string;
    operationId: string;
  } | null>(null);
  const activeTerminal = useRef<string | null>(null);
  const view = query.data;
  const terminal = view?.terminal;
  const running =
    terminal?.status === 'running' || terminal?.status === 'starting';
  useEffect(() => {
    onRunningChange?.(query.isPending || running);
    return () => onRunningChange?.(false);
  }, [query.isPending, running, onRunningChange]);
  useEffect(() => {
    if (
      start.error &&
      terminal &&
      terminal.operationId === request.current &&
      (terminal.status === 'running' || terminal.exitCode === 0)
    )
      start.reset();
  }, [terminal, start.error, start.reset]);
  useEffect(() => {
    if (running && terminal) activeTerminal.current = terminal.terminalId;
    if (
      terminal?.status === 'exited' &&
      terminal.exitCode === 0 &&
      (activeTerminal.current === terminal.terminalId ||
        request.current === terminal.operationId)
    ) {
      activeTerminal.current = null;
      request.current = null;
      onFinished();
    }
  }, [terminal, running, onFinished]);
  if ((!offered && !terminal) || (!installNeeded && !running)) return null;
  if (query.isPending) return <SkeletonBlock />;
  if (query.isError)
    return (
      <ErrorState
        title="Couldn't load installer"
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  if (!view) return null;
  // The installer's own end, said in words. A host that does not classify
  // what the installer printed sends nothing here, and the old line stands.
  const failure =
    !running && terminal?.exitCode !== 0 ? view.failure : undefined;
  const explained = Boolean(failure) && view.allowed;
  const chooseAnother = () => navigate('/customize/engines');
  const review = () => {
    if (
      !request.current ||
      (terminal &&
        terminal.operationId === request.current &&
        (terminal.status === 'exited' || terminal.status === 'failed'))
    )
      request.current = randomCorrelationId();
    setConfirmation({
      command: view.command,
      operationId: request.current,
    });
  };

  return (
    <div className="editor-field">
      <ConfirmModal
        isOpen={confirmation !== null}
        title={`Install ${view.name}`}
        message={`Downloads and runs this installer on the Station computer:\n\n${confirmation?.command ?? ''}`}
        confirmLabel="Install"
        cancelLabel="Cancel"
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) start.mutate(confirmation);
          setConfirmation(null);
        }}
      />
      {!view.allowed && !terminal ? (
        <p className="editor-help">
          Allow this device to run and view terminals to install here.
          <Button
            size="sm"
            onClick={() => navigate('/settings?view=devices&highlight=pairing')}
          >
            Device access
          </Button>
        </p>
      ) : (
        <>
          <p className="editor-help">
            Review and run this installer on the Station computer.
          </p>
          {running && view.canStop ? (
            <Button
              pending={stop.isPending}
              onClick={() => {
                if (terminal?.operationId)
                  stop.mutate({
                    terminalId: terminal.terminalId,
                    operationId: terminal.operationId,
                  });
              }}
            >
              Stop installation
            </Button>
          ) : view.allowed && !running && !explained ? (
            <Button pending={start.isPending} onClick={review}>
              {terminal
                ? 'Retry installation'
                : `Install ${view.name} on Station`}
            </Button>
          ) : null}
          {terminal ? (
            <>
              {failure ? (
                <InstallFailureNotice
                  failure={failure}
                  engineName={view.name}
                  actions={
                    view.allowed
                      ? { pending: start.isPending, review, chooseAnother }
                      : undefined
                  }
                />
              ) : (
                <p role="status">
                  {running
                    ? 'Installing…'
                    : terminal.exitCode === 0
                      ? 'Installer finished.'
                      : 'Installation ended. Review the terminal before retrying.'}
                </p>
              )}
              <div className="engine-sign-in__terminal">
                <TerminalPanel
                  projectSlug={terminal.projectSlug}
                  target={{
                    projectId: terminal.projectId,
                    bindingKey: terminal.bindingKey,
                  }}
                  terminalId={terminal.terminalId}
                  workingDir="~"
                  attachOnly
                  isActive
                />
              </div>
            </>
          ) : null}
        </>
      )}
      {start.error || stop.error ? (
        <ErrorState
          title="Check installation status"
          description={(start.error ?? stop.error)?.message}
          action={
            <Button onClick={() => void query.refetch()}>Check status</Button>
          }
        />
      ) : null}
    </div>
  );
}

/**
 * The cause and the ways forward when an installer ended badly, with a line
 * introducing the terminal that holds what it printed.
 */
function InstallFailureNotice({
  failure,
  engineName,
  actions,
}: {
  failure: EngineInstallFailure;
  engineName: string;
  /** Absent when this device may watch the installer but not run it again. */
  actions?: { pending: boolean; review: () => void; chooseAnother: () => void };
}) {
  const hostName = useDevicePresentation()?.hostName || 'the Station computer';
  const words = describeInstallFailure({ failure, engineName, hostName });
  const nodeDownload = words.nodeDownload;
  return (
    <div className="engine-install-failure">
      <PageCallout
        calloutId="engine-install-failure"
        tone="error"
        role="alert"
        icon={<WarningGlyph />}
        ariaLabel="Installer failure"
        title={words.title}
      >
        {words.body}
      </PageCallout>
      {actions ? (
        <ActionRow
          overflowLabel="More install options"
          primary={
            <Button
              variant="primary"
              pending={actions.pending}
              onClick={actions.review}
            >
              Try again
            </Button>
          }
          secondary={
            nodeDownload ? (
              <Button onClick={() => void openExternalLink(nodeDownload)}>
                Get Node.js
              </Button>
            ) : (
              <Button onClick={actions.chooseAnother}>
                Choose another engine
              </Button>
            )
          }
          overflow={
            nodeDownload
              ? [
                  {
                    key: 'another',
                    label: 'Choose another engine',
                    onSelect: actions.chooseAnother,
                  },
                ]
              : []
          }
        />
      ) : null}
      <p className="editor-help">
        What the installer printed
        {failure.exitCode === null ? '' : ` · exit code ${failure.exitCode}`}
      </p>
    </div>
  );
}
