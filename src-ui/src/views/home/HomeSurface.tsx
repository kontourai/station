import { useEffect, useMemo, useRef, useState } from 'react';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { agentRunnability } from '../../components/agent-runnability';
import {
  EngineChoice,
  type NativeInstallEngine,
} from '../../components/home/EngineChoice';
import {
  FoundEngines,
  useFoundEngines,
} from '../../components/home/FoundEngines';
import { FirstRunStartProvider } from '../../components/home/first-run-start';
import { HomeCardSlot } from '../../components/home/HomeCardSlot';
import { HomeCoordinatorCard } from '../../components/home/HomeCoordinatorCard';
import { HomeStartComposer } from '../../components/home/HomeStartComposer';
import { useInstallCheck } from '../../components/home/install-check';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ListRefreshPull } from '../../components/refresh/ListRefresh';
import { SkeletonBlock } from '../../components/state';
import { rememberOpener } from '../../hooks/sectionFocusIntent';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import { OVERVIEW_PRODUCT_NAME } from '../../lib/productNames';
import type { NavigationView } from '../../types';
import { finishedChats, finishedRoom } from './finished-chats';
import { HomeBoardFrame } from './HomeBoardFrame';
import { clearCardSizes, hadWork, readCardSizes } from './home-card-sizes';
import { guessedRows, useHomeRooms } from './useHomeRooms';
import type { useHomeViewModel } from './useHomeViewModel';
import { useHomeWorkLanes } from './useHomeWorkLanes';

export type HomeViewModel = ReturnType<typeof useHomeViewModel>;

// The installer's terminal is far larger than Home: the dialog that holds it
// loads only when someone starts an install.
const loadHomeInstallDialog = () =>
  import('../../components/home/HomeInstallDialog').then((module) => ({
    default: module.HomeInstallDialog,
  }));
// Everything under the message box loads after the first view: a cold Home
// waits on neither its code nor its reads.
const loadHomeBoard = () =>
  import('./dashboard/HomeBoard').then((module) => ({
    default: module.HomeBoard,
  }));
const HOME_BOARD_SURFACE = { id: 'home-board', label: 'your work' };
const INSTALL_SURFACE = { id: 'home-install', label: 'the installer' };
/** How long Home waits to learn whether this is a first run. */
const FIRST_RUN_ANSWER_WAIT_MS = 3_000;

export interface HomeSurfaceProps {
  /** The shared Home model. This renders it; it does not own it. */
  model: HomeViewModel;
  onNavigate: (view: NavigationView) => void;
}

/**
 * The one Home (archive#3122's experiment, concluded).
 *
 * Reading order: the message box, what waits for the person beside what is
 * running, where to pick up in each Project, then how the last days went
 * (`HomeBoard`). A first run leads with the engines it found instead.
 *
 * Each thing is on this page once. Finished, snoozed and older work is the
 * chat list's, a Task its Project's; Home does not keep a second list of them.
 */
export function HomeSurface({ model, onNavigate }: HomeSurfaceProps) {
  // Derived ONCE, here, and handed down: a second `useHomeWorkLanes` instance
  // carries its own snooze snapshot, so the counts and the list they caption
  // could disagree about what is snoozed.
  const lanes = useHomeWorkLanes(model.workItems, model.workFacts);
  // Shared agents are catalogue entries only: the audience gate refuses
  // member turns, including for an agent shared with their Project.
  const member = useIsStationMember();
  const firstSession = !member && model.firstSession;
  const hasWork = model.workItems.length > 0;
  const hasEstablishedWork = hasWork || model.projects.length > 0;
  const [welcomeStatus, setWelcomeStatus] = useState<
    'pending' | 'engaged' | 'opened'
  >('pending');
  const hasRunnableAgent =
    firstSession &&
    model.agents.some((agent) => agentRunnability(agent).runnable);
  const showWelcome =
    firstSession && (welcomeStatus !== 'engaged' || !hasRunnableAgent);
  if (showWelcome && welcomeStatus !== 'opened') setWelcomeStatus('opened');
  const keepComposerInPlace = () => {
    if (welcomeStatus === 'pending' && !hasEstablishedWork) {
      setWelcomeStatus('engaged');
    }
  };
  // First run: what Station found on the computer stands where the action
  // cards do, and its lede sits under the heading. Read only on a first
  // session, so a Home with work asks nothing about engines.
  const found = useFoundEngines(firstSession, hasRunnableAgent);
  const awaitingFirstRun =
    !hasEstablishedWork &&
    (model.workLoading ||
      model.actionsLoading ||
      (firstSession && found.checkingAvailability));
  // Until Home knows whether this is a first run, it shows one placeholder
  // rather than the ordinary Home it may replace with the engine choice a
  // moment later. Only the first answer is waited for, and not for long: once
  // a Home has shown it stays, so a composer is never taken away.
  const [homeShown, setHomeShown] = useState(false);
  // What the page held last time, read before any of it loads.
  const held = useMemo(() => readCardSizes(model.apiBase), [model.apiBase]);
  // Somebody who had work here gets the message box at once. A Station that
  // has been emptied since says so with its answer, and is new again.
  const returning = hadWork(held);
  useEffect(() => {
    if (returning && model.firstSession) clearCardSizes(model.apiBase);
  }, [returning, model.firstSession, model.apiBase]);
  const firstAnswer = useDegradedQueryState({
    isPending: !homeShown && awaitingFirstRun && !returning,
    timeoutMs: FIRST_RUN_ANSWER_WAIT_MS,
  });
  if (!homeShown && firstAnswer !== 'loading') setHomeShown(true);
  // Nothing installed, and nothing else that can run chats (Station's own
  // engine with a provider can): the one choice is made before anything is
  // typed. A Station whose own engine already runs keeps the ordinary Home.
  const choosingEngine =
    showWelcome && found.nothingInstalled && !hasRunnableAgent;
  const [installing, setInstalling] = useState<NativeInstallEngine | null>(
    null,
  );
  // Outlives the dialog: closing it does not stop the install.
  const [installedHere, setInstalledHere] = useState<string>();
  const [checking, setChecking] = useState(false);
  // The look saw nothing (it failed, ran out of time, or the host reported no
  // look): that is not "no engine is installed", so Home says it could not check.
  const [checkFailed, setCheckFailed] = useState(false);
  const checkAgain = () => {
    setChecking(true);
    setCheckFailed(false);
    void found
      .recheck()
      .then(
        (look) => setCheckFailed(!look.observed),
        () => setCheckFailed(true),
      )
      .finally(() => setChecking(false));
  };
  // A finished install is looked for here, not in the dialog, so closing the
  // dialog during an install does not lose it.
  const installCheck = useInstallCheck(found.recheck);

  // The skeleton stands where the cards will stand. It used to sit under the
  // start form, which put a 150px placeholder above the work it had nothing
  // to do with (Q3).
  const actions = showWelcome ? (
    <FoundEngines
      found={found}
      onAddProject={() => onNavigate({ type: 'project-new' })}
      onConnectElse={() => onNavigate({ type: 'connections-engines' })}
      installedHere={installedHere}
      nothingInstalled={
        choosingEngine
          ? { onCheckAgain: checkAgain, checking, failed: checkFailed }
          : undefined
      }
    />
  ) : null;
  const showWork = hasWork || !showWelcome;
  // Work of no Project, or of one that is gone, has a row of its own.
  const loose = [
    ...lanes.needsYou,
    ...lanes.running,
    ...lanes.idle,
    ...lanes.recentlyFinished,
    ...lanes.settled,
    ...(lanes.done ?? []),
  ].some(
    (item) =>
      !item.environmentId &&
      model.projects.every(({ slug }) => slug !== item.projectSlug),
  );
  const guessed = guessedRows(held);
  const known = {
    needs: guessed.needs,
    elsewhere: held.elsewhere,
    working: model.sessionsPending ? guessed.working : lanes.running.length,
    finished: model.sessionsPending
      ? guessed.finished
      : model.unreadPending
        ? finishedRoom(held, lanes, model.workFacts)
        : finishedChats(lanes, model.workFacts).length,
    projects: model.projectsPending
      ? guessed.projects
      : model.projects.length +
        (model.sessionsPending ? held.loose : Number(loose)),
  };
  const standing = useHomeRooms(model.apiBase, known);
  const rooms = standing.rooms ?? known;
  const frame = (
    <HomeBoardFrame
      rooms={rooms}
      none={
        rooms.projects === 1 &&
        (model.projectsPending ? held.projects : model.projects.length) === 0
      }
      charts={held.charts}
    />
  );
  const board = (
    <div
      className="home-view__dash"
      data-wait={standing.rooms === undefined || undefined}
    >
      <AfterFirstView before={frame}>
        <LazyBoundary
          load={loadHomeBoard}
          pending={frame}
          surface={HOME_BOARD_SURFACE}
          componentProps={{
            lanes,
            model,
            held,
            standing,
            onNewProject: () => {
              rememberOpener('home-new-project');
              onNavigate({ type: 'project-new' });
            },
          }}
        />
      </AfterFirstView>
    </div>
  );

  // The one card under the composer. On a first visit it follows the found
  // engines and their links; with work on the page it follows the composer.
  const card = <HomeCardSlot fresh={showWelcome} onNavigate={onNavigate} />;

  const pageRef = useRef<HTMLDivElement>(null);
  const page = (
    <>
      {/* U2: the first row of work sat 35 tab stops in. A keyboard reader
          lands on it in one. */}
      {showWork && (
        <a className="home-view__skip" href="#home-needs-you-heading">
          Skip to what needs you
        </a>
      )}
      {!showWelcome && <h1 className="sr-only">{OVERVIEW_PRODUCT_NAME}</h1>}
      {choosingEngine && (
        <EngineChoice
          hostName={found.hostName}
          installCheck={installCheck}
          onInstall={(engine) => {
            setInstalling(engine);
            setInstalledHere(engine.id);
          }}
          onConnectProvider={() =>
            onNavigate({ type: 'connections-model-edit', id: 'new' })
          }
        />
      )}
      {member ? (
        <p>
          {model.firstSession
            ? 'You haven’t been added to a Project yet. Ask the Station’s owner to add you.'
            : 'You can use the Projects you’ve been added to.'}
        </p>
      ) : (
        <div
          className={`home-view__start${showWelcome ? ' home-view__welcome' : ' start-line'}`}
          onFocusCapture={keepComposerInPlace}
          onPointerDownCapture={keepComposerInPlace}
        >
          <HomeStartComposer
            compact={!showWelcome}
            firstSession={showWelcome}
            newcomer={held.chats ? undefined : model}
            chooseEngineFirst={choosingEngine}
            allowSetupHandoff={!awaitingFirstRun}
            lede={found.lede}
          />
        </div>
      )}
      {showWork ? (
        <>
          {board}
          {card}
        </>
      ) : (
        <>
          {actions}
          {card}
        </>
      )}
      <HomeCoordinatorCard />
    </>
  );
  // First run: the composer and the engine rows start one message together.
  // The wrapper is always there, so the composer and an open sign-in are not
  // remounted when first run ends; it only stops offering the shared start.
  return (
    <FirstRunStartProvider found={found} enabled={firstSession}>
      {homeShown ? (
        <div ref={pageRef}>
          <ListRefreshPull
            surfaceRef={pageRef}
            refresh={model.refreshWork}
            enabled={showWork}
          >
            {page}
          </ListRefreshPull>
        </div>
      ) : (
        <SkeletonBlock count={3} label="Loading your Home" />
      )}
      {/* Closes by itself once the engine is found: the choice is made and
          the page moves on to its sign-in. */}
      {choosingEngine && installing && (
        <LazyBoundary
          load={loadHomeInstallDialog}
          surface={INSTALL_SURFACE}
          pending={null}
          componentProps={{
            engine: installing,
            hostName: found.hostName,
            onClose: () => setInstalling(null),
            lookup: {
              looking: installCheck.checks[installing.id] === 'looking',
              couldNotCheck:
                installCheck.checks[installing.id] === 'could-not-check' ||
                installCheck.checks[installing.id] === 'settings-unreadable',
              settingsUnreadable:
                installCheck.checks[installing.id] === 'settings-unreadable',
              checkAgain: () => installCheck.look(installing.id),
            },
          }}
        />
      )}
    </FirstRunStartProvider>
  );
}
