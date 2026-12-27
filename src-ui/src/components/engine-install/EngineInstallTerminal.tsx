import type { EngineInstallFailure } from '@kontourai/station-contracts/acp';
import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { openExternalLink } from '../../platform/openExternalLink';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { TerminalPanel } from '../coding-layout/TerminalPanel';
import { DisclosureToggle } from '../DisclosureToggle';
import { hostLabel } from '../host-action/host-action-copy';
import { WarningGlyph } from '../icons/Glyph';
import { ConfirmModal } from '../modals/ConfirmModal';
import { PageCallout } from '../PageCallout';
import { ErrorState, SkeletonBlock } from '../state';
import { useInstallStepMode } from './EngineNotInstalledStep';
import { describeInstallFailure } from './engine-install-failure';
import {
  CouldNotCheckInstall,
  InstalledButNotFound,
} from './InstalledButNotFound';
import { LookingForEngine } from './LookingForEngine';
import '../engine-sign-in/EngineSignInPanel.css';
import './EngineInstallHint.css';
import './EngineInstallTerminal.css';

export function EngineInstallTerminal({
  id,
  onFinished,
  lookup,
  installNeeded = true,
  installedButFailing = false,
  engineOn = true,
  onRunningChange,
  inDialog = false,
  onChooseAnother,
  named = false,
  fallback,
  pageLevel = false,
}: {
  id: string;
  /**
   * On an engine's own page: the folded "What the installer printed" is one of
   * the page's disclosures, at their size and their 44px phone target.
   */
  pageLevel?: boolean;
  /**
   * The page's own title already names the engine: the offer is the primary
   * "Install on {host}", and the line that introduces it is not repeated.
   */
  named?: boolean;
  /** What to show when Station cannot run an installer for this engine here. */
  fallback?: ReactNode;
  /**
   * The installer exited 0 while this view was watching it. Absent when the
   * page that owns the view looks for the program itself (Home does, so the
   * look happens once per attempt even when this view is closed).
   */
  onFinished?: () => void;
  /**
   * The owner looks for the program after a good install and says so here:
   * while it looks the status line says so, and once it has looked and the
   * program is still not found the "installed but not found" notice replaces
   * Retry installation. Absent, no such notice is shown.
   */
  lookup?: Lookup;
  installNeeded?: boolean;
  /**
   * Shown inside a dialog the person opened to install this engine: the exact
   * command is on screen and one press of Install starts it, which is the
   * confirmation (no second dialog), and "Choose another engine" closes the
   * dialog (`onChooseAnother`) instead of leaving the page. Try again returns
   * to that review, so every start from the dialog goes through it.
   */
  inDialog?: boolean;
  onChooseAnother?: () => void;
  /**
   * False for an engine that is turned off: what the installer printed stays
   * readable and a running install can be stopped, but no install starts.
   */
  engineOn?: boolean;
  /**
   * The installer finished, and Station finds the program but it will not
   * start when checked: say that, not "installed".
   */
  installedButFailing?: boolean;
  onRunningChange?: (running: boolean) => void;
}) {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <ScopedInstaller
      key={`${scope.apiBase}:${scope.authorityKey}:${id}`}
      id={id}
      named={named}
      pageLevel={pageLevel}
      fallback={fallback}
      scope={scope}
      onFinished={onFinished}
      lookup={lookup}
      installNeeded={installNeeded}
      installedButFailing={installedButFailing}
      engineOn={engineOn}
      onRunningChange={onRunningChange}
      inDialog={inDialog}
      onChooseAnother={onChooseAnother}
    />
  ) : (
    <>{fallback ?? null}</>
  );
}

interface Lookup {
  looking: boolean;
  /**
   * The look ended without seeing the engine's lookup complete (it failed, ran
   * out of time, or the host reported nothing from it). That is not "not
   * found": the view says it could not check and offers to try again.
   */
  couldNotCheck?: boolean;
  /** With `couldNotCheck`: the host could not read its own settings. */
  settingsUnreadable?: boolean;
  checkAgain: () => void;
}

function ScopedInstaller({
  id,
  scope,
  onFinished,
  lookup,
  installNeeded,
  installedButFailing,
  engineOn,
  onRunningChange,
  inDialog,
  onChooseAnother,
  named,
  fallback,
  pageLevel,
}: {
  id: string;
  named: boolean;
  pageLevel: boolean;
  fallback: ReactNode | undefined;
  installNeeded: boolean;
  installedButFailing: boolean;
  engineOn: boolean;
  inDialog: boolean;
  onChooseAnother?: (() => void) | undefined;
  onRunningChange?: (running: boolean) => void;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onFinished: (() => void) | undefined;
  lookup: Lookup | undefined;
}) {
  const { query, start, stop } = useEngineInstallTerminal(id, scope);
  const { navigate } = useNavigationActions();
  const hostName = hostLabel(useDevicePresentation());
  const request = useRef<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    command: string;
    operationId: string;
  } | null>(null);
  // The host looked for what the installer needs and started nothing.
  const cannotStart =
    start.error &&
    'code' in start.error &&
    start.error.code === 'engine-installer-unavailable'
      ? start.error
      : null;
  const activeTerminal = useRef<string | null>(null);
  const view = query.data;
  const terminal = view?.terminal;
  const running =
    terminal?.status === 'running' || terminal?.status === 'starting';
  // The installer ended well, or badly but with its program there and starting.
  // A good exit code with a failure beside it is a download that never came.
  const finishedWell =
    !running &&
    ((terminal?.status === 'exited' &&
      terminal.exitCode === 0 &&
      !view?.failure) ||
      (Boolean(terminal) && view?.installed === true));
  // Try again in the dialog returns to its review instead of stacking a second
  // dialog. It remembers which attempt was on screen when it was pressed, and
  // the review lasts for exactly that attempt: a different one (running, or
  // already over by the first read that sees it) ends the review, while a start
  // the host refused leaves the same attempt in place and the review standing.
  const shownAttempt = terminal
    ? `${terminal.terminalId}:${terminal.operationId ?? ''}`
    : null;
  const [reviewedAfter, setReviewedAfter] = useState<{
    attempt: string | null;
  } | null>(null);
  const reviewAgain =
    reviewedAfter !== null && reviewedAfter.attempt === shownAttempt;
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
      terminal &&
      finishedWell &&
      (activeTerminal.current === terminal.terminalId ||
        request.current === terminal.operationId)
    ) {
      activeTerminal.current = null;
      request.current = null;
      onFinished?.();
    }
  }, [terminal, running, finishedWell, onFinished]);
  const errorReconcile = useBackgroundStatusReconciliation({
    active: Boolean((start.error && !cannotStart) || stop.error),
    resetKey: `${scope.apiBase}:${scope.authorityKey}:${id}:${Boolean(start.error)}:${Boolean(stop.error)}`,
    initialDelayMs: 1_500,
    intervalsMs: [3_000],
    check: async () => {
      const result = await query.refetch();
      const next = result.data?.terminal;
      if (
        start.error &&
        next &&
        next.operationId === request.current &&
        (next.status === 'running' || next.exitCode === 0)
      )
        return 'settled';
      if (stop.error && (!next || next.status === 'exited')) return 'settled';
      return 'pending';
    },
  });
  const attempt = Boolean(lookup) && finishedWell && installNeeded;
  useInstallStepMode(
    !query.isError && (running || attempt) ? 'managed' : 'offer',
  );
  // An engine that is already installed shows nothing while it loads.
  if (query.isPending) return installNeeded ? <SkeletonBlock /> : null;
  if (query.isError)
    return (
      <ErrorState
        title="Couldn't load installer"
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  // No data: the setup is not this viewer's (the host answered operator-only,
  // or has no installer for this engine), so there is nothing to show.
  if (!view) return <>{fallback ?? null}</>;
  // An installed engine keeps only what its last installer printed.
  if (!installNeeded && !running && !terminal) return null;
  // The installer's own end, said in words. A host that does not classify
  // what the installer printed sends nothing here, and the old line stands.
  const failure = !running && !finishedWell ? view.failure : undefined;
  const explained = Boolean(failure) && view.allowed;
  const chooseAnother =
    onChooseAnother ?? (() => navigate('/customize/engines'));
  // One number per attempt, from the host: a request that was lost is pressed
  // again with the same one, and only an attempt that has ended, or that the
  // host knows nothing of any more, gets a new one.
  const operation = () => {
    if (
      !request.current ||
      (start.error &&
        'code' in start.error &&
        start.error.code === 'engine-install-look-again') ||
      (terminal &&
        terminal.operationId === request.current &&
        (terminal.status === 'exited' || terminal.status === 'failed'))
    )
      request.current = view.operation ?? randomCorrelationId();
    return { command: view.command, operationId: request.current };
  };
  // In a dialog the review is the dialog itself: the command is on screen and
  // its Install is the confirmation. Elsewhere a confirm dialog opens over the
  // page.
  const review = inDialog
    ? () => setReviewedAfter({ attempt: shownAttempt })
    : () => setConfirmation(operation());
  // The host still checks that what runs is exactly the reviewed command.
  const reviewedHere =
    inDialog &&
    view.allowed &&
    engineOn &&
    !running &&
    (!terminal || reviewAgain);
  // The installer ended well and the program is still not found. Until the
  // look for it has ended the line says so, and only then the notice: a
  // program that is found never sees it flash by. Nothing in this derivation
  // waits on an effect, so there is no frame between the exit and the line.
  const looking =
    attempt &&
    (lookup?.looking === true ||
      activeTerminal.current === terminal?.terminalId ||
      request.current === terminal?.operationId);
  const couldNotCheck = attempt && !looking && lookup?.couldNotCheck === true;
  const notFound = attempt && !looking && !couldNotCheck;

  /** Started from another view, or from this one before it was opened again. */
  const onTheWay = !running && !start.isPending ? view.preparing : null;
  const stopButton = (
    <Button
      pending={stop.isPending}
      onClick={() => {
        if (onTheWay) stop.mutate({ operationId: onTheWay });
        else if (terminal?.operationId)
          stop.mutate({
            terminalId: terminal.terminalId,
            operationId: terminal.operationId,
          });
      }}
    >
      Stop installation
    </Button>
  );
  /** The installer is what the page is about: its state, Stop, its output. */
  const showsRunning =
    running &&
    !reviewedHere &&
    !failure &&
    !looking &&
    !couldNotCheck &&
    !notFound;
  return (
    <div className={`editor-field${inDialog ? ' engine-install--dialog' : ''}`}>
      <ConfirmModal
        isOpen={confirmation !== null}
        title={`Install ${view.name} on ${hostName}`}
        message={`Station downloads and runs this installer on ${hostName}.`}
        details={
          <code className="provider-detail__code">
            {confirmation?.command ?? ''}
          </code>
        }
        confirmLabel="Install"
        cancelLabel="Cancel"
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) start.mutate(confirmation);
          setConfirmation(null);
        }}
      />
      {!installNeeded && !running && terminal ? (
        <>
          {installedButFailing && finishedWell ? (
            <InstalledButFailing
              engineName={view.name}
              hostName={hostName}
              docsUrl={view.docsUrl}
              onCheckAgain={onFinished ?? (() => undefined)}
            />
          ) : null}
          <InstallerOutput
            terminal={terminal}
            output={view.output}
            exitCode={finishedWell ? null : terminal.exitCode}
            collapsed
            pageLevel={pageLevel}
          />
        </>
      ) : !view.allowed && !terminal ? (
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
          {/* A dialog opened to install already says what it is for; once an
              attempt has run, the notice and the output below say the rest. */}
          {(inDialog && terminal && !reviewedHere) ||
          (named && !reviewedHere && (engineOn || running)) ? null : (
            <p className="editor-help">
              {reviewedHere
                ? `Station will download and run ${view.name}’s official installer on ${hostName}:`
                : engineOn || running
                  ? `Review and run this installer on ${hostName}.`
                  : `Turn this engine on to install it on ${hostName}.`}
            </p>
          )}
          {reviewedHere ? (
            <code className="engine-install-hint__command">{view.command}</code>
          ) : null}
          {onTheWay ? (
            <p className="editor-help" role="status">
              Preparing the installer…
            </p>
          ) : null}
          {(onTheWay || (running && !showsRunning)) && view.canStop ? (
            stopButton
          ) : view.allowed &&
            !running &&
            !onTheWay &&
            (!explained || reviewedHere) &&
            engineOn &&
            !looking &&
            !couldNotCheck &&
            !notFound ? (
            <Button
              {...(reviewedHere || named
                ? { variant: 'primary' as const }
                : {})}
              pending={start.isPending}
              onClick={reviewedHere ? () => start.mutate(operation()) : review}
            >
              {start.isPending
                ? 'Preparing the installer…'
                : reviewedHere
                  ? 'Install'
                  : terminal
                    ? 'Retry installation'
                    : named
                      ? `Install on ${hostName}`
                      : `Install ${view.name} on ${hostName}`}
            </Button>
          ) : null}
          {terminal && !reviewedHere ? (
            <>
              {failure ? (
                <InstallFailureNotice
                  failure={failure}
                  engineName={view.name}
                  hostName={hostName}
                  docsUrl={view.docsUrl}
                  actions={
                    view.allowed && engineOn
                      ? { pending: start.isPending, review, chooseAnother }
                      : undefined
                  }
                />
              ) : looking ? (
                <LookingForEngine engineName={view.name} hostName={hostName} />
              ) : couldNotCheck ? (
                <CouldNotCheckInstall
                  hostName={hostName}
                  onTryAgain={lookup?.checkAgain ?? (() => undefined)}
                  settingsUnreadable={lookup?.settingsUnreadable === true}
                />
              ) : notFound ? (
                <InstalledButNotFound
                  engineName={view.name}
                  hostName={hostName}
                  docsUrl={view.docsUrl}
                  onCheckAgain={lookup?.checkAgain ?? (() => undefined)}
                />
              ) : showsRunning && view.canStop ? (
                <div className="engine-install-running">
                  <span role="status">Installing…</span>
                  {stopButton}
                </div>
              ) : (
                <p role="status">
                  {running
                    ? 'Installing…'
                    : finishedWell
                      ? 'Installer finished.'
                      : 'Installation ended. Review the terminal before retrying.'}
                </p>
              )}
              <InstallerOutput
                // Open while it runs; the notice says what matters after that.
                key={failure ? 'failed' : 'open'}
                terminal={terminal}
                output={view.output}
                exitCode={failure ? terminal.exitCode : null}
                folded={Boolean(failure)}
              />
            </>
          ) : null}
        </>
      )}
      {cannotStart ? (
        <ErrorState
          title="Installer not started"
          description={cannotStart.message}
          action={
            view.docsUrl ? (
              <Button
                onClick={() => void openExternalLink(view.docsUrl as string)}
              >
                Install guide
              </Button>
            ) : undefined
          }
        />
      ) : start.error || stop.error ? (
        <ErrorState
          title="Installation status unconfirmed"
          description={(start.error ?? stop.error)?.message}
          action={
            errorReconcile.exhausted ? (
              <Button onClick={() => void query.refetch()}>Check status</Button>
            ) : undefined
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
  hostName,
  docsUrl,
  actions,
}: {
  failure: EngineInstallFailure;
  engineName: string;
  hostName: string;
  /** The vendor's install guide, when the host sent one. */
  docsUrl?: string | undefined;
  /** Absent when this device may watch the installer but not run it again. */
  actions?: { pending: boolean; review: () => void; chooseAnother: () => void };
}) {
  const words = describeInstallFailure({ failure, engineName, hostName });
  const nodeDownload = words.nodeDownload;
  // A failure only the person can fix points at the vendor's guide first.
  const guide = words.installGuide && docsUrl ? docsUrl : undefined;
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
        guide ? (
          <ActionRow
            overflowLabel="More install options"
            primary={
              <Button
                variant="primary"
                onClick={() => void openExternalLink(guide)}
              >
                Install guide
              </Button>
            }
            secondary={
              <Button onClick={actions.chooseAnother}>
                Choose another engine
              </Button>
            }
            overflow={[
              { key: 'again', label: 'Try again', onSelect: actions.review },
            ]}
          />
        ) : (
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
        )
      ) : null}
    </div>
  );
}

/**
 * The installer finished, but when Station checked the program it did not
 * start: said as that, with the two things a person can do.
 */
function InstalledButFailing({
  engineName,
  hostName,
  docsUrl,
  onCheckAgain,
}: {
  engineName: string;
  hostName: string;
  docsUrl: string | undefined;
  onCheckAgain: () => void;
}) {
  return (
    <div className="engine-install-failure">
      <PageCallout
        calloutId="engine-install-not-starting"
        tone="warning"
        role="status"
        icon={<WarningGlyph />}
        ariaLabel="Installed but not starting"
        title={`Station found ${engineName} on ${hostName}, but it didn’t start when Station checked it.`}
      >
        Check again, or reinstall it from its install guide.
      </PageCallout>
      <ActionRow
        overflowLabel="More install options"
        primary={
          <Button variant="primary" onClick={onCheckAgain}>
            Check again
          </Button>
        }
        secondary={
          docsUrl ? (
            <Button onClick={() => void openExternalLink(docsUrl)}>
              Install guide
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

/**
 * What the installer printed: the terminal, read only, headed by what Station
 * kept of it. After a good install the pane is folded away but stays reachable
 * (the page that shows it can be reopened after a sign-in).
 */
function InstallerOutput({
  terminal,
  output,
  exitCode,
  collapsed = false,
  folded = collapsed,
  pageLevel = false,
}: {
  terminal: {
    projectSlug: string;
    projectId: string;
    bindingKey: string;
    terminalId: string;
  };
  output: 'complete' | 'truncated' | 'unavailable' | undefined;
  /** Named in the caption when the installer ended badly. */
  exitCode: number | null;
  /** After a good install: folded, and output that wasn't kept says nothing. */
  collapsed?: boolean;
  /** Starts closed behind its heading. */
  folded?: boolean;
  /** A page-level disclosure: its toggle is a direct child of `.page-disclosure`. */
  pageLevel?: boolean;
}) {
  const [open, setOpen] = useState(!folded);
  const label = 'What the installer printed';
  const heading =
    exitCode === null || exitCode === 0
      ? label
      : `${label} · exit code ${exitCode}`;
  const notDirect = 'Station didn’t keep what the installer printed.';
  // After a good install nothing was asked about the output, so output Station
  // did not keep says nothing: there is no pane to open and no line to read.
  if (collapsed && output === 'unavailable') return null;
  if (output === 'unavailable')
    return (
      <div className="engine-install-output">
        <p className="editor-help">{notDirect}</p>
      </div>
    );
  const notice = output === 'truncated' ? 'Earlier output wasn’t kept.' : null;
  return (
    <div
      className={
        collapsed && pageLevel
          ? 'engine-install-output page-disclosure'
          : 'engine-install-output'
      }
    >
      {folded ? (
        <DisclosureToggle
          {...(pageLevel ? {} : { className: 'engine-install-output__toggle' })}
          expanded={open}
          onToggle={() => setOpen((value) => !value)}
          controls="engine-install-output-pane"
        >
          {heading}
        </DisclosureToggle>
      ) : (
        <p className="editor-help">{heading}</p>
      )}
      {/* Folded, the notice describes the pane, so it shows with the pane. */}
      {notice && open ? <p className="editor-help">{notice}</p> : null}
      {open ? (
        <div
          className="engine-sign-in__terminal"
          id="engine-install-output-pane"
        >
          <TerminalPanel
            projectSlug={terminal.projectSlug}
            target={{
              projectId: terminal.projectId,
              bindingKey: terminal.bindingKey,
            }}
            terminalId={terminal.terminalId}
            workingDir="~"
            attachOnly
            readOnly
            quietEnd
            isActive
          />
        </div>
      ) : null}
    </div>
  );
}
