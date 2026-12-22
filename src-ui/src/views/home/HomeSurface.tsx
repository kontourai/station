import { useRef, useState } from 'react';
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
import {
  HomeActionSection,
  HomeContinueCard,
} from '../../components/home/HomeActionSection';
import { HomeCardSlot } from '../../components/home/HomeCardSlot';
import { HomeCoordinatorCard } from '../../components/home/HomeCoordinatorCard';
import { HomeStartComposer } from '../../components/home/HomeStartComposer';
import { useInstallCheck } from '../../components/home/install-check';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ListRefreshPull } from '../../components/refresh/ListRefresh';
import { SkeletonBlock } from '../../components/state';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { OVERVIEW_PRODUCT_NAME } from '../../lib/productNames';
import type { NavigationView } from '../../types';
import type { HeatRow } from './blocks/activity-bars';
import type { HomeViewNavigation, useHomeViewModel } from './useHomeViewModel';
import { useHomeWorkLanes } from './useHomeWorkLanes';
import { canContinue } from './work-status';

export type HomeViewModel = ReturnType<typeof useHomeViewModel>;

// The installer's terminal is far larger than Home: the dialog that holds it
// loads only when someone starts an install.
const loadHomeInstallDialog = () =>
  import('../../components/home/HomeInstallDialog').then((module) => ({
    default: module.HomeInstallDialog,
  }));
// Recent work is the list under the composer. It loads in the first idle
// period after that composer paints, so a cold Home does not wait on it.
const loadHomeRecentWorkSection = () =>
  import('../../components/home/HomeRecentWorkSection').then((module) => ({
    default: module.HomeRecentWorkSection,
  }));
// The figures and charts load after the first view, like Recent work: a cold
// Home waits on neither their code nor their reads.
const loadHomeDashboard = () =>
  import('./dashboard/HomeDashboard').then((module) => ({
    default: module.HomeDashboard,
  }));
const INSTALL_SURFACE = { id: 'home-install', label: 'the installer' };
/** Work items past which Home's action cards leave the page. */
const PLENTY_OF_WORK = 6;
/** How long Home waits to learn whether this is a first run. */
const FIRST_RUN_ANSWER_WAIT_MS = 3_000;

export interface HomeSurfaceProps {
  /** The shared Home model. This renders it; it does not own it. */
  model: HomeViewModel;
  /** Best safe project continuation, or null when there is nothing to resume. */
  continuation: HomeViewNavigation | null;
  onNavigate: (view: NavigationView) => void;
}

/** The recent-work section's id: the skip target (U2). */
const RECENT_WORK_SECTION_ID = 'home-recent-work';
/** Continue leads the work, so the skip link lands there when it shows. */
const CONTINUE_SECTION_ID = 'home-continue';

/**
 * The one Home (archive#3122's experiment, concluded).
 *
 * Reading order: the start form, the newest work to continue, the figures
 * with what needs the person under them, the charts, then the rest of the
 * work. An empty Station has none of the figures or charts: it leads with the
 * action cards. The shared composer owns the visible start heading; Home
 * keeps an accessible page title.
 *
 * There is exactly ONE list of recent work on this page, and that is a
 * constraint rather than an accident: the composed variant carried its own
 * recency-bucketed feed of the same rows, which would have rendered every
 * item twice beside the lanes. The lanes won because they carry the
 * affordances the feed had none of — snooze, wake, the snoozed shelf,
 * paging — and the counts above them describe those exact lanes. The feed's
 * recency bucketing was absorbed into the tail of that list instead
 * (`HomeSettledTail`), not added next to it.
 */
export function HomeSurface({
  model,
  continuation,
  onNavigate,
}: HomeSurfaceProps) {
  // Derived ONCE, here, and handed down. `HomeRecentWorkSection` used to
  // derive its own; a second `useHomeWorkLanes` instance carries its own
  // snooze snapshot, so the counts and the list they caption could disagree
  // about what is snoozed.
  const lanes = useHomeWorkLanes(model.workItems, model.workFacts);
  const openProject = projectOpener(model, onNavigate);
  const hasWork = model.workItems.length > 0;
  const hasEstablishedWork = hasWork || model.projects.length > 0;
  const [welcomeStatus, setWelcomeStatus] = useState<
    'pending' | 'engaged' | 'opened'
  >('pending');
  const hasRunnableAgent =
    model.firstSession &&
    model.agents.some((agent) => agentRunnability(agent).runnable);
  const showWelcome =
    model.firstSession && (welcomeStatus !== 'engaged' || !hasRunnableAgent);
  if (showWelcome && welcomeStatus !== 'opened') setWelcomeStatus('opened');
  const keepComposerInPlace = () => {
    if (welcomeStatus === 'pending' && !hasEstablishedWork) {
      setWelcomeStatus('engaged');
    }
  };
  // First run: what Station found on the computer stands where the action
  // cards do, and its lede sits under the heading. Read only on a first
  // session, so a Home with work asks nothing about engines.
  const found = useFoundEngines(model.firstSession, hasRunnableAgent);
  const awaitingFirstRun =
    !hasEstablishedWork &&
    (model.workLoading ||
      model.actionsLoading ||
      (model.firstSession && found.checkingAvailability));
  // Until Home knows whether this is a first run, it shows one placeholder
  // rather than the ordinary Home it may replace with the engine choice a
  // moment later. Only the first answer is waited for, and not for long: once
  // a Home has shown it stays, so a composer is never taken away.
  const [homeShown, setHomeShown] = useState(false);
  const [tables, setTables] = useState(false);
  const firstAnswer = useDegradedQueryState({
    isPending: !homeShown && awaitingFirstRun,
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
      onSetUpEngine={(providerId) =>
        onNavigate({ type: 'connections-engine-new', providerId })
      }
      nothingInstalled={
        choosingEngine
          ? { onCheckAgain: checkAgain, checking, failed: checkFailed }
          : undefined
      }
    />
  ) : model.actionsLoading ? (
    <SkeletonBlock count={1} label="Finding available ways to help" />
  ) : (
    <HomeActionSection
      continuation={continuation}
      model={model}
      onNavigate={onNavigate}
      // With work on the page Continue leads the work (above Recent work,
      // which leaves its item out); an empty page has nothing to continue.
      showPrimary={false}
    />
  );
  // The Continue card shows its item as the full work row; the list beside
  // it leaves that item out rather than show it twice. Counts in the chart
  // still read every item.
  const setAside = ({ id }: { id: string }) =>
    lanes.snoozedUntil.has(id) || lanes.done?.some((item) => item.id === id);
  // Work the person put away does not lead the page; the next newest does.
  const continueItem = model.actionsLoading
    ? undefined
    : model.primaryWorkItem && setAside(model.primaryWorkItem)
      ? model.workItems.find(
          (item) =>
            !setAside(item) && canContinue(item, model.workFacts?.get(item.id)),
        )
      : model.primaryWorkItem;
  const continued = continueItem?.id;
  const listedLanes = continued ? withoutItem(lanes, continued) : lanes;
  const recentLanes = { ...listedLanes, needsYou: [] };
  // With Continue holding the only item, Recent work would be a heading
  // over nothing, so omit it while retaining loading and failure notes.
  // Loading, failure and remote notes still need the section.
  const hasRemoteWorkNotice =
    Boolean(model.remoteReadError) ||
    model.remoteUnavailable.length > 0 ||
    model.remoteAuthenticationRequired.length > 0;
  const showWork = hasWork || !showWelcome || hasRemoteWorkNotice;
  const showRecentWork =
    !continued ||
    model.workLoading ||
    model.workDegraded ||
    model.workError ||
    hasRemoteWorkNotice ||
    [
      listedLanes.running,
      listedLanes.idle,
      listedLanes.external ?? [],
      listedLanes.drafts ?? [],
      listedLanes.recentlyFinished,
      listedLanes.snoozed,
      listedLanes.settled,
      listedLanes.done ?? [],
    ].some((items) => items.length > 0);
  const continueCard = continueItem ? (
    <HomeContinueCard
      model={model}
      primary={continueItem}
      childrenById={lanes.childrenById}
      id={CONTINUE_SECTION_ID}
      offerRefresh={!showRecentWork}
    />
  ) : null;
  const recentWork = showRecentWork && (
    <AfterFirstView>
      <LazyBoundary
        load={loadHomeRecentWorkSection}
        pending={
          <section
            id={RECENT_WORK_SECTION_ID}
            aria-label="Recent work"
            aria-busy="true"
          />
        }
        componentProps={{
          id: RECENT_WORK_SECTION_ID,
          lanes: recentLanes,
          workItems: model.workItems,
          workFacts: model.workFacts,
          workLoading: model.workLoading,
          workDegraded: model.workDegraded,
          workError: model.workError,
          workHeld: model.workHeld,
          agents: model.agents,
          remoteReadError: model.remoteReadError,
          remoteRead: model.remoteRead,
          remoteUnavailable: model.remoteUnavailable,
          remoteAuthenticationRequired: model.remoteAuthenticationRequired,
          onOpen: model.continueWork,
          onRetry: model.retryWork,
          refresh: model.refreshWork,
          updating: model.workUpdating,
        }}
      />
    </AfterFirstView>
  );
  // The figures count every item; what needs the person is listed beside them,
  // so Recent work leaves that lane out. Continue is drawn at once, between
  // the two parts that load after the first view.
  const dashboard = (part: 'lead' | 'rest') => (
    <AfterFirstView>
      <LazyBoundary
        load={loadHomeDashboard}
        shareAcrossMounts
        pending={null}
        surface={{ id: `home-dashboard-${part}`, label: 'your figures' }}
        componentProps={{
          part,
          lanes,
          listedLanes,
          continueId: continueCard ? CONTINUE_SECTION_ID : undefined,
          model,
          resolveProjectOpen: openProject,
          tables,
          onTables: setTables,
        }}
      />
    </AfterFirstView>
  );
  const board = (
    <div className="home-view__dash">
      <div
        className="home-view__board"
        data-calm={listedLanes.needsYou.length === 0 || undefined}
      >
        {dashboard('lead')}
        {continueCard}
        {dashboard('rest')}
      </div>
    </div>
  );

  // The one card under the composer. On a first visit it follows the found
  // engines and their links; with work on the page it follows the composer.
  const card = <HomeCardSlot fresh={showWelcome} onNavigate={onNavigate} />;

  const pageRef = useRef<HTMLDivElement>(null);
  const page = (
    <>
      {/* U2: the first inbox row sat 35 tab stops in. A keyboard reader lands
          on the work in one. */}
      {hasWork && (
        <a
          className="home-view__skip"
          href={`#${continueCard ? CONTINUE_SECTION_ID : RECENT_WORK_SECTION_ID}`}
        >
          Skip to recent work
        </a>
      )}
      {!showWelcome && <h1 className="sr-only">{OVERVIEW_PRODUCT_NAME}</h1>}
      {choosingEngine && (
        <EngineChoice
          hostName={found.hostName}
          installCheck={installCheck}
          onInstall={setInstalling}
          onConnectProvider={() =>
            onNavigate({ type: 'connections-model-edit', id: 'new' })
          }
        />
      )}
      {/* A plain wrapper: the form is the one "Start work" landmark. A
          section named the same nested a second landmark with one name. */}
      <div
        className={`home-view__start${showWelcome ? ' home-view__welcome' : ' home-view__start--compact'}`}
        onFocusCapture={keepComposerInPlace}
        onPointerDownCapture={keepComposerInPlace}
      >
        <HomeStartComposer
          compact={!showWelcome}
          firstSession={showWelcome}
          chooseEngineFirst={choosingEngine}
          allowSetupHandoff={!awaitingFirstRun}
          lede={found.lede}
        />
      </div>
      {hasWork ? (
        <>
          {card}
          {board}
          {recentWork}
          {/* The cards are ways in for a Station with little on it. With
              plenty of work, the sidebar's Projects, its New Project and
              Customize already hold everything they open. */}
          {(model.workItems.length < PLENTY_OF_WORK ||
            model.projects.length === 0) &&
            actions}
          <HomeCoordinatorCard />
        </>
      ) : (
        <>
          {actions}
          {card}
          <HomeCoordinatorCard />
          {showWork && recentWork}
        </>
      )}
    </>
  );
  // First run: the composer and the engine rows start one message together.
  // The wrapper is always there, so the composer and an open sign-in are not
  // remounted when first run ends; it only stops offering the shared start.
  return (
    <FirstRunStartProvider found={found} enabled={model.firstSession}>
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

/** The lanes without one item (by id), every other field as derived. */
function withoutItem<
  L extends {
    needsYou: { id: string }[];
    running: { id: string }[];
    idle: { id: string }[];
    external?: { id: string }[];
    drafts?: { id: string }[];
    recentlyFinished: { id: string }[];
    snoozed: { id: string }[];
    settled: { id: string }[];
  },
>(lanes: L, id: string): L {
  const keep = <T extends { id: string }>(items: T[]) =>
    items.filter((item) => item.id !== id);
  return {
    ...lanes,
    needsYou: keep(lanes.needsYou),
    running: keep(lanes.running),
    idle: keep(lanes.idle),
    ...(lanes.external ? { external: keep(lanes.external) } : {}),
    ...(lanes.drafts ? { drafts: keep(lanes.drafts) } : {}),
    recentlyFinished: keep(lanes.recentlyFinished),
    snoozed: keep(lanes.snoozed),
    settled: keep(lanes.settled),
  };
}

/**
 * Turns a chart row into a project opener, or `null` when it does not name a
 * project this Station has.
 *
 * Two independent conditions, both required, because a row's NAME and a row's
 * SLUG are different facts:
 *
 * - the row's items must agree on one slug (`HeatRow.projectSlug`), and that
 *   slug must exist in the configured project catalog — `/projects/<slug>`
 *   for a slug no project answers to is not a destination;
 * - the row's visible label must be exactly that project's slug or name.
 *   `projectLabel` also carries `sessionProjectLabel`'s caveats — "beacon
 *   (unverified name match)" — and a session can hold a delegated project
 *   slug alongside a different local one. Linking a caveated label to the
 *   local project would answer a question the label explicitly says is open.
 *
 * The destination itself is verified: `{type:'project', slug}` renders
 * `ProjectPage`, whose Live work section filters sessions through
 * `matchesProjectFilter(session, projectSlug)`. It is genuinely project
 * scoped — which `/activity` is not, at any URL.
 */
function projectOpener(
  model: HomeViewModel,
  onNavigate: (view: NavigationView) => void,
): (row: HeatRow) => (() => void) | null {
  // While the catalog is still loading this is empty and no row links. That
  // is the intended answer, not a placeholder: nothing has yet confirmed the
  // project exists. (`useProjectsQuery` is untyped in the SDK, so the two
  // fields this decision reads are named here rather than inferred as `any`.)
  const projects: { slug: string; name?: string }[] = model.projects ?? [];
  return (row) => {
    if (!row.projectSlug) return null;
    const project = projects.find((entry) => entry.slug === row.projectSlug);
    if (!project) return null;
    if (row.project !== project.slug && row.project !== project.name) {
      return null;
    }
    return () => onNavigate({ type: 'project', slug: project.slug });
  };
}
