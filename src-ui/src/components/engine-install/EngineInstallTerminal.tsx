import type { EngineInstallFailure } from '@kontourai/station-contracts/acp';
import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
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
import { AttachedNotice } from '../state/AttachedNotice';
import { LastingState } from '../state/LastingState';
import { useInstallStepMode } from './EngineNotInstalledStep';
import { describeInstallFailure } from './engine-install-failure';
import {
  CouldNotCheckInstall,
  InstalledButNotFound,
} from './InstalledButNotFound';
import { LookingForEngine } from './LookingForEngine';
import '../engine-sign-in/EngineSignInPanel.css';
import { useOneInstallation } from './useOneInstallation';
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
  const installation = useOneInstallation(id, scope);
  const { record, running, result } = installation;
  const query = useEngineInstallTerminal(id, scope, record);
  const { navigate } = useNavigationActions();
  const hostName = hostLabel(useDevicePresentation());
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  /** The installation this page has seen at work, by its number. */
  const [watched, setWatched] = useState<string>();
  /** The one whose good end has been passed on. */
  const [passedOn, setPassedOn] = useState<string>();
  const view = query.data;
  // It is over: what it printed is read once more, and until that is here the
  // page still has the reading from before.
  const over = result ? record?.number : undefined;
  const end = useRef({ over, at: 0 });
  if (end.current.over !== over) end.current = { over, at: Date.now() };
  const isSettling =
    over !== undefined &&
    over === watched &&
    query.dataUpdatedAt < end.current.at;
  const atWork = running || isSettling;
  // What the record is about has this terminal or none; another one is of an
  // earlier attempt.
  const terminal =
    (running || over !== undefined) &&
    view?.terminal?.terminalId !== record?.terminalId
      ? null
      : view?.terminal;
  // The installer ended well, or badly but with its program there and starting.
  // A good exit code with a failure beside it is a download that never came.
  const finishedWell =
    !atWork &&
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
    onRunningChange?.(query.isPending || atWork);
    return () => onRunningChange?.(false);
  }, [query.isPending, atWork, onRunningChange]);
  useEffect(() => {
    if (running) setWatched(record?.number);
  }, [running, record?.number]);
  const isNews = over !== undefined && over === watched && over !== passedOn;
  useEffect(() => {
    if (!finishedWell || !isNews) return;
    setPassedOn(over);
    onFinished?.();
  }, [finishedWell, isNews, over, onFinished]);
  const attempt = Boolean(lookup) && finishedWell && installNeeded;
  useInstallStepMode(
    !query.isError && (atWork || attempt) ? 'managed' : 'offer',
  );
  // An engine that is already installed shows nothing while it loads.
  if (query.isPending || installation.isAsking)
    return installNeeded ? <SkeletonBlock /> : null;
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
  if (!installNeeded && !atWork && !terminal) return null;
  // The installer's own end, said in words. A host that does not classify
  // what the installer printed sends nothing here, and the old line stands.
  const failure =
    terminal && !atWork && !finishedWell && !installation.stopped
      ? view.failure
      : undefined;
  const explained = Boolean(failure) && view.allowed;
  const chooseAnother =
    onChooseAnother ?? (() => navigate('/customize/engines'));
  // In a dialog the review is the dialog itself: the command is on screen and
  // its Install is the confirmation. Elsewhere a confirm dialog opens over the
  // page.
  const review = inDialog
    ? () => setReviewedAfter({ attempt: shownAttempt })
    : () => setConfirmation(view.command);
  // The host still checks that what runs is exactly the reviewed command.
  const reviewedHere =
    inDialog &&
    view.allowed &&
    engineOn &&
    !atWork &&
    (!terminal || reviewAgain);
  // The installer ended well and the program is still not found. Until the
  // look for it has ended the line says so, and only then the notice: a
  // program that is found never sees it flash by. Nothing in this derivation
  // waits on an effect, so there is no frame between the exit and the line.
  const looking = attempt && (lookup?.looking === true || isNews);
  const couldNotCheck = attempt && !looking && lookup?.couldNotCheck === true;
  const notFound = attempt && !looking && !couldNotCheck;

  const ending = record?.state === 'ending';
  const stopButton = (
    <Button
      pending={ending || installation.pending}
      onClick={installation.stop}
    >
      Stop installation
    </Button>
  );
  const doing = record?.unclear
    ? 'Station can’t tell whether the installer has ended.'
    : ending
      ? 'Ending the installation…'
      : installation.preparing
        ? 'Preparing the installer…'
        : 'Installing…';
  return (
    <div className={`editor-field${inDialog ? ' engine-install--dialog' : ''}`}>
      <ConfirmModal
        isOpen={confirmation !== null}
        title={`Install ${view.name} on ${hostName}`}
        message={`Station downloads and runs this installer on ${hostName}.`}
        details={
          <code className="provider-detail__code">{confirmation ?? ''}</code>
        }
        confirmLabel="Install"
        cancelLabel="Cancel"
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) installation.install(confirmation);
          setConfirmation(null);
        }}
      />
      {!installNeeded && !atWork && terminal ? (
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
          (named && !reviewedHere && (engineOn || atWork)) ? null : (
            <p className="editor-help">
              {reviewedHere
                ? `Station will download and run ${view.name}’s official installer on ${hostName}:`
                : engineOn || atWork
                  ? `Review and run this installer on ${hostName}.`
                  : `Turn this engine on to install it on ${hostName}.`}
            </p>
          )}
          {reviewedHere ? (
            <code className="engine-install-hint__command">{view.command}</code>
          ) : null}
          {atWork ? (
            <InstallationNow
              says={doing}
              startedElsewhere={record?.startedElsewhere}
              stop={
                running &&
                view.canStop &&
                !record?.unclear &&
                !record?.cannotStop
                  ? stopButton
                  : null
              }
            />
          ) : view.allowed &&
            !atWork &&
            (!explained || reviewedHere) &&
            engineOn &&
            !looking &&
            !couldNotCheck &&
            !notFound ? (
            <Button
              {...(reviewedHere || named
                ? { variant: 'primary' as const }
                : {})}
              pending={installation.pending}
              onClick={
                reviewedHere ? () => installation.install(view.command) : review
              }
            >
              {installation.preparing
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
          {running && record?.unclear && view.canStop ? (
            <div className="git-install__actions">
              <Button
                pending={installation.pending}
                onClick={installation.checkAgain}
              >
                Check again
              </Button>
              <Button onClick={() => setClearing(true)}>It has ended</Button>
            </div>
          ) : null}
          {/* What came of the press, at its button. Its line is always there. */}
          <AttachedNotice
            notice={
              installation.said
                ? { tone: 'warning', text: installation.said }
                : null
            }
          />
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
                      ? { pending: installation.pending, review, chooseAnother }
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
              ) : atWork ? null : (
                <p role="status">
                  {finishedWell
                    ? 'Installer finished.'
                    : installation.stopped
                      ? 'Installation stopped.'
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
      {result?.reason ? (
        <ErrorState
          title="Installer not started"
          description={result.reason}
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
      ) : null}
      <ConfirmModal
        isOpen={clearing}
        title={`Has the installer ended on ${hostName}?`}
        message="Station can’t see it any more. If it still runs, another installation could get in its way."
        confirmLabel="It has ended"
        cancelLabel="Cancel"
        onCancel={() => setClearing(false)}
        onConfirm={() => {
          setClearing(false);
          installation.clear();
        }}
      />
    </div>
  );
}

/** What Station does now, from whichever device it began, and the way out. */
function InstallationNow({
  says,
  startedElsewhere,
  stop,
}: {
  says: string;
  startedElsewhere?: true | undefined;
  stop: ReactNode;
}) {
  return (
    <div className="engine-install-running">
      <span role="status">
        {says}
        {startedElsewhere ? ' Started on another device.' : ''}
      </span>
      {stop}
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
      <LastingState>
        {notice && open ? <p className="editor-help">{notice}</p> : null}
      </LastingState>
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
