import {
  type DiscoveredRepo,
  useGitBranchesQuery,
  useGitCheckoutMutation,
  useGitPushMutation,
  useOrchestrationSessionsQuery,
  useReposQuery,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useGitStatus } from '../../hooks/useGitStatus';
import { branchLabel } from '../../utils/branchLabel';
import {
  isStationBranch,
  stationBranchLabel,
  titlesByBranchName,
} from '../../utils/station-branches';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  ArrowDownGlyph,
  ArrowRightGlyph,
  ArrowUpGlyph,
  BranchGlyph,
  CheckGlyph,
  PinGlyph,
} from '../icons/Glyph';
import { resolveActiveRepo } from './activeRepo';
import './BranchToolbar.css';
import { Button } from '../Button';
import { SkeletonList } from '../state';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';
import { CommitChooser, type CommitResult } from './CommitChooser';
import { CommitResultNotice } from './CommitResultNotice';

const commits = (count: number) =>
  `${count} ${count === 1 ? 'commit' : 'commits'}`;

/** `work/harbor-tides` is shown by its last part; that names the folder. */
const folderNamed = (openIn: string) =>
  openIn.slice(openIn.lastIndexOf('/') + 1);

/**
 * In-app git toolbar for the coding layout. It is multi-repo aware: it discovers
 * every git repo under the workspace and operates on the *active repo* —
 * (1) a repo pinned via the switcher, else (2) the repo containing the active
 * file (longest-prefix match), else (3) the workspace itself when it is a repo,
 * else (4) the first discovered repo.
 *
 * When the active file changes, the active repo auto-follows it (unless a repo
 * is pinned). Branch switching, status, commit, and push all target the active
 * repo's root. Every mutation invalidates the git-status query so the toolbar
 * reflects the new repository state.
 *
 * Two quiet rows. The first holds the pane's `leading` control (the Diff
 * pane's view switch), the repo switcher where there is a choice, the branch
 * chip and a Push icon that counts the commits ahead. The second is the
 * commit row — the files, a message and one primary Commit — and it is not rendered at all
 * once git has positively said the tree is clean: a pane with nothing to
 * commit shows nothing to commit with.
 */
export function BranchToolbar({
  projectSlug,
  workingDir,
  activeFile,
  onActiveRepoChange,
  leading,
  showCommit = true,
}: {
  /** The Project whose folder commit and push act on (#2363). */
  projectSlug: string;
  workingDir: string;
  activeFile?: string | null;
  // Reports the resolved active-repo root upward so sibling panels (e.g. the
  // diff view) operate on the same repo instead of the raw workspace.
  onActiveRepoChange?: (root: string | null) => void;
  /** The pane's own control at the start of the first row. */
  leading?: ReactNode;
  /**
   * Render the commit row. The Diff pane shows it with the working tree's
   * changes and not above the pull requests view, where a commit field has
   * nothing to do with what is on screen.
   */
  showCommit?: boolean;
}) {
  const reposQuery = useReposQuery(
    workingDir ? { projectSlug, workingDir } : null,
  );
  const reposResult = reposQuery.data;
  const repos = reposResult?.repos ?? [];

  // Pinned repo root (set via the repo switcher). Null = follow the active file.
  const [pinnedRoot, setPinnedRoot] = useState<string | null>(null);

  // If a pinned repo disappears from discovery (e.g. workspace changed), clear
  // the pin so we fall back to auto-follow.
  useEffect(() => {
    if (pinnedRoot && !repos.some((r) => r.root === pinnedRoot)) {
      setPinnedRoot(null);
    }
  }, [pinnedRoot, repos]);

  const activeRepo = useMemo(
    () => resolveActiveRepo(reposResult, activeFile, pinnedRoot),
    [reposResult, activeFile, pinnedRoot],
  );

  // Every git op targets the active repo's root, not the raw workingDir.
  const repoRoot = activeRepo?.root ?? null;

  // Surface the active repo so sibling panels (diff view) follow the same repo.
  useEffect(() => {
    onActiveRepoChange?.(repoRoot);
  }, [repoRoot, onActiveRepoChange]);

  const status = useGitStatus(projectSlug, repoRoot);
  // #2412: every git read and write names the Project and the active repo.
  const repoLocation = repoRoot ? { projectSlug, workingDir: repoRoot } : null;
  // Discovery and status refresh independently. Keep Git actions hidden
  // while either read identifies this checkout as a jj workspace.
  const jj =
    activeRepo?.versionControl === 'jj' ||
    (status.data?.isRepo && status.data.versionControl === 'jj');
  const branchesQuery = useGitBranchesQuery(jj ? null : repoLocation);
  const checkout = useGitCheckoutMutation(repoLocation);
  const push = useGitPushMutation(repoLocation);

  const gitStatus = status.data?.isRepo ? status.data : null;
  const currentBranch = gitStatus?.branch ?? activeRepo?.branch ?? null;
  // A conflicted or partially staged path appears in both status counters.
  const dirtyCount = gitStatus?.changes.length ?? 0;
  // "Clean" is a positive assertion the query must actually have resolved —
  // a loading or errored git-status query knows nothing about the tree, and
  // treating that as "clean" both lies to the user and (via the disabled
  // attributes below) silently takes away their ability to commit. Loading,
  // errored, and genuinely-clean are three distinct states; only the last one
  // may render as clean.
  const statusResolved = !status.isLoading && !status.isError;
  const isClean = statusResolved && !!gitStatus && dirtyCount === 0;
  const ahead = gitStatus?.ahead ?? 0;
  const behind = gitStatus?.behind ?? 0;
  const unpushed = gitStatus?.unpushed ?? ahead;
  // #1536 G5: Push was live in a checkout with nowhere to push, so the only
  // way to learn there was no remote was to press it and read git's error.
  // `absent` is a positive observation; `unknown` (or an older server that
  // sends no field) is not, and must not take the action away.
  const noRemote = gitStatus?.remote === 'absent';

  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [newBranchMode, setNewBranchMode] = useState(false);
  const [showAgentBranches, setShowAgentBranches] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const newBranchInputRef = useRef<HTMLInputElement>(null);

  // ── Repo switcher state ────────────────────────────────────────────────
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [repoActiveIndex, setRepoActiveIndex] = useState(0);
  const repoMenuId = useId();
  const repoTriggerRef = useRef<HTMLButtonElement>(null);
  const repoMenuRef = useRef<HTMLDivElement>(null);
  // The switcher is only meaningful when there is a genuine choice between
  // multiple discovered repos. A single repo (or a repo-rooted workspace) has
  // nothing to switch, and its name is already the pane's project: the
  // branch chip's title carries the folder.
  const showSwitcher = repos.length > 1;

  const allBranches = branchesQuery.data ?? [];
  // What agents left stands apart, folded, after the person's own branches.
  const agentBranches = allBranches.filter(
    ({ name }) => name !== currentBranch && isStationBranch(name),
  );
  const branches = [
    ...allBranches.filter((branch) => !agentBranches.includes(branch)),
    ...(showAgentBranches ? agentBranches : []),
  ];
  // Read only once somebody looks at them. The list has what one may read.
  const { data: titleRows } = useOrchestrationSessionsQuery({
    enabled: menuOpen && showAgentBranches,
    select: titlesByBranchName,
  });
  const chatTitles = useMemo(() => new Map(titleRows), [titleRows]);
  /** Where the group's own row stands among the rows the arrow keys visit. */
  const groupIndex = allBranches.length - agentBranches.length;
  const rows = branches.length + (agentBranches.length > 0 ? 1 : 0);
  const branchAt = (row: number) =>
    agentBranches.length > 0 && row > groupIndex
      ? branches[row - 1]
      : branches[row];

  // Move focus into the branch menu when it opens so arrow keys work.
  useEffect(() => {
    if (menuOpen && !newBranchMode) menuRef.current?.focus();
  }, [menuOpen, newBranchMode]);

  // The focus stays on the menu, so the row it stands for is kept in sight.
  const activeRowId = `${menuId}-row-${activeIndex}`;
  useEffect(() => {
    if (menuOpen)
      document.getElementById(activeRowId)?.scrollIntoView?.({
        block: 'nearest',
      });
  }, [menuOpen, activeRowId]);

  // Focus the new-branch input when entering create mode.
  useEffect(() => {
    if (newBranchMode) newBranchInputRef.current?.focus();
  }, [newBranchMode]);

  // Move focus into the repo menu when it opens.
  useEffect(() => {
    if (repoMenuOpen) repoMenuRef.current?.focus();
  }, [repoMenuOpen]);

  // Close menus on outside click.
  useEffect(() => {
    if (!menuOpen && !repoMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setRepoMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen, repoMenuOpen]);

  const openMenu = () => {
    // What the last choice met lay where the list is about to open.
    if (checkout.error) checkout.reset();
    setNewBranchMode(false);
    setShowAgentBranches(false);
    setActiveIndex(
      Math.max(
        0,
        branches.findIndex((b) => b.name === currentBranch),
      ),
    );
    setMenuOpen(true);
  };

  const closeMenu = () => {
    setMenuOpen(false);
    triggerRef.current?.focus();
  };

  const selectBranch = (name: string) => {
    setMenuOpen(false);
    if (name === currentBranch) return;
    checkout.mutate({ branch: name });
  };

  const createBranch = () => {
    const name = newBranchName.trim();
    if (!name) return;
    setMenuOpen(false);
    setNewBranchMode(false);
    setNewBranchName('');
    checkout.mutate({ branch: name, create: true });
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!menuOpen) openMenu();
    }
  };

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
      return;
    }
    if (newBranchMode) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      menuRef.current?.focus();
      setActiveIndex((i) => Math.min(rows - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      menuRef.current?.focus();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      // A row reached with Tab answers for itself.
      if (e.target !== menuRef.current) return;
      e.preventDefault();
      if (agentBranches.length > 0 && activeIndex === groupIndex) {
        setShowAgentBranches((shown) => !shown);
        return;
      }
      const branch = branchAt(activeIndex);
      if (branch) selectBranch(branch.name);
    }
  };

  // ── Repo switcher handlers ─────────────────────────────────────────────
  const openRepoMenu = () => {
    setRepoActiveIndex(
      Math.max(
        0,
        repos.findIndex((r) => r.root === repoRoot),
      ),
    );
    setRepoMenuOpen(true);
  };

  const closeRepoMenu = () => {
    setRepoMenuOpen(false);
    repoTriggerRef.current?.focus();
  };

  const selectRepo = (repo: DiscoveredRepo) => {
    setRepoMenuOpen(false);
    setPinnedRoot(repo.root);
  };

  const followActiveFile = () => {
    setRepoMenuOpen(false);
    setPinnedRoot(null);
  };

  const onRepoTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!repoMenuOpen) openRepoMenu();
    }
  };

  const onRepoMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeRepoMenu();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setRepoActiveIndex((i) => Math.min(repos.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setRepoActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const repo = repos[repoActiveIndex];
      if (repo) selectRepo(repo);
    }
  };

  // A commit that empties the tree takes the commit row with it; focus goes
  // to the branch chip rather than falling to <body>.
  const focusChipWhenRowLeaves = useRef(false);

  /** Refused at the branch button, where the choice was made. */
  const heldElsewhere =
    checkout.error instanceof StationHttpError &&
    checkout.error.code === 'branch-open-elsewhere'
      ? checkout.error
      : null;
  const error = (heldElsewhere ? null : checkout.error) || branchesQuery.error;
  /** The other folder this one already shares its branch with. */
  const sharedWith = allBranches.find(
    ({ name }) => name === currentBranch,
  )?.openIn;

  function errorMessage(error: Error) {
    if (error instanceof StationHttpError) {
      if (error === checkout.error && error.status === 400 && !error.code)
        return 'Check the current branch and local changes before switching branches again.';
    }
    return describeStationFailure(error).body;
  }

  // The commit row exists while there may be something to commit. Only a
  // resolved, clean read takes it away; a loading or errored read keeps it,
  // because neither has earned the claim that there is nothing to do.
  const showCommitRow = showCommit && !jj && !isClean && repoLocation !== null;
  // With nothing left to commit, the next step stands where the list was.
  const showPushRow =
    showCommit &&
    !jj &&
    isClean &&
    unpushed > 0 &&
    !noRemote &&
    repoLocation !== null;
  const showJjRow = showCommit && jj && (!isClean || unpushed > 0);
  const row = showCommitRow ? 'commit' : showPushRow ? 'push' : 'none';
  /** Kept here because a commit that empties the tree takes the row away. */
  const [committed, setCommitted] = useState<
    (CommitResult & { root: string }) | null
  >(null);
  const clearCommitted = useCallback(() => setCommitted(null), []);
  useEffect(() => {
    // Never onto Push itself: Enter commits, and a second one must not push.
    if (row === 'commit' || !focusChipWhenRowLeaves.current) return;
    focusChipWhenRowLeaves.current = false;
    triggerRef.current?.focus();
  }, [row]);

  // No repos discovered. Subtle, non-error inline toolbar note — a short
  // status phrase inside a horizontal toolbar row, not a list/card placeholder,
  // so this deliberately stays a plain inline span rather than adopting the
  // canonical `Empty` component (which renders a framed, centered card even
  // in its `compact` variant — a poor visual fit for a toolbar strip; see the
  // state-primitives work, archive#192).
  // archive#771: an errored discovery query also settles with `repos = []`
  // (the `dataonly` fallback below), which used to read identically to
  // "no repository here" — a real read failure with no trace, and no way to
  // retry short of reloading the whole layout.
  if (!reposQuery.isLoading && reposQuery.isError && repos.length === 0) {
    return (
      <div className="branch-toolbar branch-toolbar--no-repo" ref={rootRef}>
        {leading}
        <span className="branch-toolbar__no-repo-text" role="alert">
          Couldn’t discover git repositories.{' '}
          <button
            type="button"
            className="button button--link"
            onClick={() => reposQuery.refetch()}
          >
            Retry
          </button>
        </span>
      </div>
    );
  }
  if (!reposQuery.isLoading && repos.length === 0) {
    return (
      <div className="branch-toolbar branch-toolbar--no-repo" ref={rootRef}>
        {leading}
        <span className="branch-toolbar__no-repo-text">
          No git repository in this folder
        </span>
      </div>
    );
  }

  /** Why a push was refused, at the button that asked for it. */
  const notPushed: AttachedNoticeMessage | null = push.error && {
    tone: 'warning',
    text: 'Not pushed',
    detail:
      push.error instanceof StationHttpError && push.error.code
        ? push.error.message.replace(/^Not pushed: /, '')
        : behind > 0
          ? `The remote is ${commits(behind)} ahead. Pull in a terminal, then push again.`
          : errorMessage(push.error),
    // In its own row it covers nothing; over the next one it can be put away.
    onDismiss: showPushRow ? undefined : () => push.reset(),
  };

  const hasActions = !!repoRoot;
  const pushName = noRemote
    ? 'Push unavailable — no remote configured'
    : unpushed > 0
      ? `Push ${commits(unpushed)}`
      : 'Push to remote';
  const pushBranch = () => {
    clearCommitted();
    push.mutate(
      { setUpstream: true },
      {
        onSuccess: () => {
          if (checkout.error) checkout.reset();
          // The row that asked for it leaves with the last commit.
          focusChipWhenRowLeaves.current = true;
          setCommitted({
            title: unpushed > 0 ? `Pushed ${commits(unpushed)}` : 'Pushed',
            root: repoRoot!,
          });
        },
      },
    );
  };

  return (
    <div className="branch-toolbar" ref={rootRef}>
      <div className="branch-toolbar__row">
        {leading}
        <div className="branch-toolbar__scope">
          {/* ── Repo switcher: only where there is a choice ──────────── */}
          {showSwitcher && (
            <div className="branch-toolbar__repo">
              <button
                ref={repoTriggerRef}
                type="button"
                className="branch-toolbar__chip branch-toolbar__repo-trigger"
                aria-haspopup="menu"
                aria-expanded={repoMenuOpen}
                aria-controls={repoMenuOpen ? repoMenuId : undefined}
                aria-label={
                  activeRepo
                    ? `Active repository: ${activeRepo.name}. Switch repository`
                    : 'Switch repository'
                }
                onClick={() =>
                  repoMenuOpen ? setRepoMenuOpen(false) : openRepoMenu()
                }
                onKeyDown={onRepoTriggerKeyDown}
              >
                <span className="branch-toolbar__chip-name">
                  {activeRepo?.name ?? 'Select repo'}
                </span>
                {pinnedRoot && (
                  <span
                    className="branch-toolbar__repo-pin"
                    title="Pinned — not following active file"
                    aria-hidden="true"
                  >
                    <PinGlyph />
                  </span>
                )}
                <ArrowDownGlyph className="choice-caret" />
              </button>

              {repoMenuOpen && (
                <div
                  id={repoMenuId}
                  ref={repoMenuRef}
                  className="branch-toolbar__menu branch-toolbar__repo-menu"
                  role="menu"
                  aria-label="Repositories"
                  tabIndex={-1}
                  onKeyDown={onRepoMenuKeyDown}
                >
                  {repos.map((repo, index) => (
                    <button
                      key={repo.root}
                      type="button"
                      role="menuitemradio"
                      aria-checked={repo.root === repoRoot}
                      className={`branch-toolbar__menu-item branch-toolbar__repo-item${
                        index === repoActiveIndex
                          ? ' branch-toolbar__menu-item--active'
                          : ''
                      }`}
                      onMouseEnter={() => setRepoActiveIndex(index)}
                      onClick={() => selectRepo(repo)}
                    >
                      <span
                        className="branch-toolbar__menu-item-check"
                        aria-hidden="true"
                      >
                        {repo.root === repoRoot ? <CheckGlyph /> : null}
                      </span>
                      <span className="branch-toolbar__repo-item-body">
                        <span className="branch-toolbar__menu-item-name">
                          {repo.name}
                        </span>
                        <span className="branch-toolbar__repo-item-meta">
                          <span className="branch-toolbar__repo-item-path">
                            {repo.relativePath}
                          </span>
                          <span className="branch-toolbar__repo-item-branch">
                            <BranchGlyph className="branch-toolbar__repo-item-branch-icon" />{' '}
                            {branchLabel(repo)}
                          </span>
                        </span>
                      </span>
                    </button>
                  ))}

                  <div className="branch-toolbar__menu-divider" />

                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={pinnedRoot === null}
                    className="branch-toolbar__menu-item branch-toolbar__menu-item--follow"
                    disabled={pinnedRoot === null}
                    onClick={followActiveFile}
                  >
                    <span
                      className="branch-toolbar__menu-item-check"
                      aria-hidden="true"
                    >
                      {pinnedRoot === null ? <CheckGlyph /> : null}
                    </span>
                    <span className="branch-toolbar__menu-item-name">
                      Follow active file
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── Branch switcher ──────────────────────────────────────── */}
          {jj ? (
            <span className="branch-toolbar__chip branch-toolbar__chip--fixed">
              <BranchGlyph className="branch-toolbar__branch-icon" />
              <span className="branch-toolbar__chip-name">jj</span>
            </span>
          ) : (
            <div className="branch-toolbar__switcher">
              <button
                ref={triggerRef}
                type="button"
                className="branch-toolbar__chip branch-toolbar__branch-trigger"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? menuId : undefined}
                aria-label={
                  currentBranch
                    ? `Current branch: ${currentBranch}. Switch branch`
                    : 'Switch branch'
                }
                title={
                  activeRepo
                    ? `${activeRepo.name} · ${currentBranch ?? 'no branch'}`
                    : undefined
                }
                disabled={checkout.isPending || !hasActions}
                onClick={() => (menuOpen ? setMenuOpen(false) : openMenu())}
                onKeyDown={onTriggerKeyDown}
              >
                <BranchGlyph className="branch-toolbar__branch-icon" />
                <span className="branch-toolbar__chip-name">
                  {checkout.isPending
                    ? 'Switching…'
                    : (currentBranch ?? 'No branch')}
                </span>
                <ArrowDownGlyph className="choice-caret" />
              </button>

              {menuOpen && (
                <div
                  id={menuId}
                  ref={menuRef}
                  className="branch-toolbar__menu"
                  role="menu"
                  aria-label="Branches"
                  aria-activedescendant={activeRowId}
                  tabIndex={-1}
                  onKeyDown={onMenuKeyDown}
                >
                  {branchesQuery.isLoading && (
                    <SkeletonList
                      count={3}
                      withIcon={false}
                      label="Loading branches"
                    />
                  )}
                  {/* archive#771: a failed branch list also settles as
                    `branches = []`; say so instead of the indistinguishable
                    "No branches" — the inline error banner below the toolbar
                    already carries `branchesQuery.error`, but this is the
                    surface a user opening the menu actually stares at. */}
                  {!branchesQuery.isLoading && branchesQuery.isError && (
                    <div className="branch-toolbar__menu-status" role="alert">
                      Couldn't load branches.{' '}
                      <button
                        type="button"
                        className="button button--link"
                        onClick={() => branchesQuery.refetch()}
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {!branchesQuery.isLoading &&
                    !branchesQuery.isError &&
                    allBranches.length === 0 && (
                      <div className="branch-toolbar__menu-status">
                        No branches
                      </div>
                    )}
                  {Array.from({ length: rows }, (_, row) => {
                    const branch = branchAt(row);
                    if (agentBranches.length > 0 && row === groupIndex)
                      return (
                        <button
                          key="agent-branches"
                          id={`${menuId}-row-${row}`}
                          type="button"
                          role="menuitem"
                          aria-expanded={showAgentBranches}
                          className={`branch-toolbar__menu-item branch-toolbar__menu-item--group${
                            row === activeIndex
                              ? ' branch-toolbar__menu-item--active'
                              : ''
                          }`}
                          onFocus={() => setActiveIndex(row)}
                          onMouseEnter={() => setActiveIndex(row)}
                          onClick={() =>
                            setShowAgentBranches((shown) => !shown)
                          }
                        >
                          <span
                            className="branch-toolbar__menu-item-check"
                            aria-hidden="true"
                          >
                            {showAgentBranches ? (
                              <ArrowDownGlyph />
                            ) : (
                              <ArrowRightGlyph />
                            )}
                          </span>
                          <span className="branch-toolbar__menu-item-name">
                            {agentBranches.length === 1
                              ? '1 branch of an agent'
                              : `${agentBranches.length} branches of agents`}
                          </span>
                        </button>
                      );
                    if (!branch) return null;
                    return (
                      <button
                        key={branch.name}
                        id={`${menuId}-row-${row}`}
                        title={branch.name}
                        type="button"
                        role="menuitemradio"
                        aria-checked={branch.name === currentBranch}
                        className={`branch-toolbar__menu-item${
                          row === activeIndex
                            ? ' branch-toolbar__menu-item--active'
                            : ''
                        }${
                          isStationBranch(branch.name)
                            ? ' branch-toolbar__menu-item--agent'
                            : ''
                        }`}
                        onFocus={() => setActiveIndex(row)}
                        onMouseEnter={() => setActiveIndex(row)}
                        onClick={() => selectBranch(branch.name)}
                      >
                        <span
                          className="branch-toolbar__menu-item-check"
                          aria-hidden="true"
                        >
                          {branch.name === currentBranch ? (
                            <CheckGlyph />
                          ) : null}
                        </span>
                        <span className="branch-toolbar__menu-item-name">
                          {isStationBranch(branch.name)
                            ? stationBranchLabel(branch.name, chatTitles)
                            : branch.name}
                        </span>
                        {isStationBranch(branch.name) && !branch.openIn && (
                          <span className="branch-toolbar__menu-item-note">
                            {branch.date}
                          </span>
                        )}
                        {branch.openIn && (
                          <span className="branch-toolbar__menu-item-note">
                            {`${branch.name === currentBranch ? 'Also open' : 'Open'} in ${folderNamed(branch.openIn)}`}
                          </span>
                        )}
                      </button>
                    );
                  })}

                  {/* Stays in sight however long the list is: the way out. */}
                  <div className="branch-toolbar__menu-foot">
                    <div className="branch-toolbar__menu-divider" />

                    {sharedWith && (
                      <div className="branch-toolbar__menu-status">
                        {`Changes committed here and in ${folderNamed(sharedWith)} go to the same branch. Make a new branch to keep them apart.`}
                      </div>
                    )}

                    {newBranchMode ? (
                      <form
                        className="branch-toolbar__new-branch"
                        onSubmit={(e) => {
                          e.preventDefault();
                          createBranch();
                        }}
                      >
                        <input
                          ref={newBranchInputRef}
                          type="text"
                          className="branch-toolbar__new-branch-input"
                          aria-label="New branch name"
                          placeholder="new-branch-name"
                          value={newBranchName}
                          onChange={(e) => setNewBranchName(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="branch-toolbar__new-branch-create"
                          disabled={!newBranchName.trim()}
                        >
                          Create
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        className="branch-toolbar__menu-item branch-toolbar__menu-item--new"
                        onClick={() => setNewBranchMode(true)}
                      >
                        <span
                          className="branch-toolbar__menu-item-check"
                          aria-hidden="true"
                        >
                          +
                        </span>
                        <span className="branch-toolbar__menu-item-name">
                          New branch…
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Push: an icon that counts what is ahead ─────────────── */}
          {!jj && (
            <button
              type="button"
              className="branch-toolbar__push"
              aria-label={pushName}
              title={
                noRemote
                  ? 'This checkout has no remote configured, so there is nowhere to push.'
                  : pushName
              }
              disabled={push.isPending || !hasActions || noRemote}
              onClick={pushBranch}
            >
              <ArrowUpGlyph />
              {(unpushed > 0 || behind > 0) && (
                <span className="branch-toolbar__sync" aria-hidden="true">
                  {unpushed > 0 ? `${unpushed}` : ''}
                  {behind > 0 ? `↓${behind}` : ''}
                </span>
              )}
            </button>
          )}
        </div>
        <AttachedNotice
          place="over"
          className="branch-toolbar__refused"
          notice={
            heldElsewhere
              ? {
                  tone: 'warning',
                  text: currentBranch
                    ? `Still on ${currentBranch}`
                    : 'Not switched',
                  detail: heldElsewhere.message,
                  onDismiss: () => checkout.reset(),
                }
              : showPushRow
                ? null
                : notPushed
          }
        />
      </div>

      {showCommitRow && (
        <CommitChooser
          key={repoRoot}
          location={repoLocation!}
          disabled={!hasActions}
          onStart={() => {
            clearCommitted();
            if (checkout.error) checkout.reset();
          }}
          onEdit={clearCommitted}
          onChooseBranch={openMenu}
          onCommitted={(result) => {
            focusChipWhenRowLeaves.current = true;
            setCommitted({ ...result, root: repoRoot! });
          }}
        />
      )}

      {showJjRow && (
        <p className="branch-toolbar__jj">
          Use jj in Terminal to commit, switch or push, or ask an agent.
        </p>
      )}

      {showPushRow && (
        <div className="branch-toolbar__unpushed">
          <AttachedNotice notice={notPushed}>
            {`${commits(unpushed)} not pushed`}
          </AttachedNotice>
          <Button
            variant="primary"
            size="sm"
            pending={push.isPending}
            pendingLabel="Pushing…"
            onClick={pushBranch}
          >
            Push
          </Button>
        </div>
      )}

      {showCommit && (
        <CommitResultNotice
          result={committed?.root === repoRoot ? committed : null}
          onClose={clearCommitted}
        />
      )}

      {error && (
        <span className="branch-toolbar__error" role="alert">
          {errorMessage(error)}
        </span>
      )}
    </div>
  );
}
