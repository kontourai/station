import {
  modelIdentityLabel,
  modelOptionLabel,
  type SelectableModel,
  shortModelLabel,
} from '../../utils/modelCapabilities';

interface WorkingDirectoryParts {
  parentPath: string;
  leafName: string;
  hasWorkingDirectory: boolean;
}

export function splitWorkingDirectoryPath(
  workingDirectory: string | null | undefined,
): WorkingDirectoryParts {
  if (!workingDirectory) {
    return {
      parentPath: '',
      leafName: '',
      hasWorkingDirectory: false,
    };
  }

  const parts = workingDirectory.replace(/\/+$/, '').split('/');
  const leafName = parts.pop() || '';
  const parentPath = parts.length ? `${parts.join('/')}/` : '';

  return {
    parentPath,
    leafName,
    hasWorkingDirectory: true,
  };
}

const DOCK_FIRST_RUN_KEY = 'station.dockFirstRunSeen';

/**
 * First-run nudge: a brand-new user lands with the chat dock collapsed and can
 * miss the primary surface entirely. This surfaces the dock once on the first
 * load. Returns false for automated sessions (`navigator.webdriver`) so e2e and
 * other tooling stay deterministic, and false once the nudge has been shown.
 */
export function shouldOpenDockForFirstRun(): boolean {
  if (typeof window === 'undefined') return false;
  if (navigator.webdriver) return false;
  try {
    return !window.localStorage.getItem(DOCK_FIRST_RUN_KEY);
  } catch {
    return false;
  }
}

/**
 * What the first-run nudge should do this render (#2151). Pure, so the
 * decision is testable without mounting the dock; `ChatDock` applies it.
 *
 * - `wait`: the inbox read is still pending. Nothing is consumed -- the
 *   one-shot flag stays unset so a slow first fetch still nudges once it
 *   settles.
 * - `skip`: the nudge has already happened, this is a fullscreen placement,
 *   or the read failed. A failed read leaves the dock where it is rather
 *   than guessing.
 * - `settle`: the inbox is known and EMPTY. The flag is consumed and the
 *   dock is left collapsed -- opening it spent a third of the screen on two
 *   empties side by side, and the collapsed bar keeps the entry point.
 * - `open`: the inbox is known and holds something. The flag is consumed
 *   and the dock opens.
 *
 * This only ever moves the dock TOWARD open: a dock the user opened
 * (`dock=open`) is never closed here.
 */
export function firstRunDockNudge(input: {
  isFullscreenPlacement: boolean;
  sessionsStatus: 'pending' | 'success' | 'error';
  sessionCount: number;
  firstRunPending: boolean;
}): 'wait' | 'skip' | 'settle' | 'open' {
  if (input.isFullscreenPlacement) return 'skip';
  if (input.sessionsStatus === 'pending') return 'wait';
  if (!input.firstRunPending) return 'skip';
  if (input.sessionsStatus !== 'success') return 'skip';
  return input.sessionCount > 0 ? 'open' : 'settle';
}

export function markDockFirstRunSeen(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DOCK_FIRST_RUN_KEY, '1');
  } catch {
    // Ignore storage failures (e.g. private mode); the nudge just won't persist.
  }
}

/**
 * #3013: whether an immutably project-scoped dock should ROUTE a request
 * targeting another project instead of handling it in place. The answer is
 * yes only when the route can actually be performed — this seam previously
 * claimed the route unconditionally while navigating only when a layout slug
 * existed, and every caller returned on that claim, so the user's click
 * (including New Chat agent selection) died with no chat, no navigation, and
 * no error.
 */
export function shouldRouteScopedChatProject(input: {
  hasImmutableProjectScope: boolean;
  targetProjectSlug: string | undefined;
  currentProjectSlug: string | undefined;
  layoutSlug: string | undefined;
}): boolean {
  return (
    input.hasImmutableProjectScope &&
    Boolean(input.targetProjectSlug) &&
    input.targetProjectSlug !== input.currentProjectSlug &&
    Boolean(input.layoutSlug)
  );
}

type DockChrome = {
  isMobile: boolean;
  dockMode: string;
  isFullscreenPlacement: boolean;
};

/** Side docks keep the transcript's width. Mobile uses its own Inbox. */
export function inboxPanelMounts({
  isMobile,
  dockMode,
  isFullscreenPlacement,
}: DockChrome): boolean {
  return !isMobile && (isFullscreenPlacement || dockMode === 'bottom');
}

/**
 * The token the inbox panel's exit animates on (station#3309). The CSS owns
 * the animation's duration; `useExitTransition` reads the same token when the
 * panel closes to decide when it leaves the tree, so the two always agree,
 * whatever the kit step behind `--motion-base` is.
 */
export const CHAT_DOCK_INBOX_EXIT = '--motion-base' as const;

/**
 * The one expression for "which model is this chat actually running"
 * (station#3309). The dock header's identity chip and the delegation
 * launcher's inherited model are the same fact read from two places, and
 * station#3391 is what happens when a fact like this gets computed twice: Home
 * resolved a model id two ways and one of the answers showed a user an
 * internal id.
 *
 * Order matches the composer's own resolution — the live session override
 * first, then what the session reports, then the agent's default. `undefined`
 * when nothing reported one at all; the caller renders no model rather than
 * naming a guess.
 *
 * At the dock's call site `sessionModel` is currently unreachable: `composerModel`
 * is `useChatInput`'s own fold, which already falls back to the same session
 * field, so it is non-empty whenever this one would be. The arm is kept
 * because the parameter is the honest description of the precedence and a
 * second caller need not share that fold — but it is not doing work today,
 * and a test asserting it is asserting the shape, not a live path.
 */
export function effectiveChatModelId(input: {
  composerModel?: string | null;
  sessionModel?: string | null;
  agentDefaultModel?: string | null;
}): string | undefined {
  return (
    input.composerModel?.trim() ||
    input.sessionModel?.trim() ||
    input.agentDefaultModel?.trim() ||
    undefined
  );
}

/**
 * What to CALL the model a chat is running, for a surface that names it
 * alongside the composer (station#3309).
 *
 * Not a second derivation: `modelIdentityLabel` is the one rule, shared with
 * the composer chip, Home, the sidebar rows and the transcript's provenance
 * strip (#1536 B5). This adds only the `null` contract — no model id reported
 * means the caller shows nothing, rather than "Model not reported", which is a
 * claim about the SESSION and not something a compact identity row is entitled
 * to make.
 */
export function chatModelLabel(
  modelId: string | undefined,
  models: SelectableModel[],
): string | null {
  if (!modelId) return null;
  return modelIdentityLabel(modelId, models);
}

/**
 * The line under a phone chat's title: who answers, and the model it runs.
 * The open chat's bar and the minimised bar both show this one line. They
 * used to build their own, and one chat read "Codex · GPT 6.3 Astra" open and
 * "Codex · CLI Proxy (bmedia)" minimised: its model in one, the connection
 * that reaches it in the other. The connection is the composer's to name:
 * a `route/model` label reads as its model here, as it does in the composer's
 * Agent & model control (`shortModelLabel`), unless another of the chat's
 * `models` has the same name.
 */
export function chatIdentityLine(
  agentName: string | undefined,
  modelLabel: string | null | undefined,
  models: readonly Pick<
    SelectableModel,
    'id' | 'originalId' | 'name' | 'catalogRoute'
  >[] = [],
): string {
  const model = modelLabel?.includes('/')
    ? shortModelLabel(
        modelLabel,
        models.map((offered) => modelOptionLabel(offered)),
      )
    : modelLabel;
  return [agentName, model].filter(Boolean).join(' · ');
}

/** The minimal shape every project-name lookup below needs. */
interface ProjectNameLookup {
  slug: string;
  name: string;
}

interface DockProjectNameInput {
  /** The project CHAT-SCOPE filter (or a full-screen placement's own immutable project) — wins unconditionally. */
  scopedProjectSlug: string | null | undefined;
  /** The dock's own bound project (DockShell-owned, station#4525) — read only when no scope is active. */
  dockProjectSlug: string | null | undefined;
  sessionProjectSlug: string | null | undefined;
  sessionProjectName: string | null | undefined;
  projects: ProjectNameLookup[];
}

/**
 * station#4525 review MED-1 (owner design ruling): the badge always names
 * the dock's BOUND project (the owner's persistent-context design,
 * unchanged) — it never suppresses or substitutes the active session's own
 * directory, git, and layout-link facts for that. (Named without the
 * layout directory's path token: this file has no Coding dependency, and
 * the literal token anchors coding-composition-inventory-gate's semantic
 * scan — the same false-positive class PR #4527 fixed in Tabs.tsx.)
 * Those facts are truth about
 * the chat actually ON SCREEN and always derive from the active session,
 * unconditionally (station#1146 / review HIGH-2: a badge-gated fact row is
 * the exact defect station#1146 already fixed once, reintroduced).
 *
 * When the two diverge — an existing chat from a different project is open
 * while the dock is bound elsewhere — the header would otherwise imply the
 * visible transcript belongs to the badge's project. This is the muted
 * lead-in label the facts row shows in that case (e.g. "ProjectB ·
 * ~/dev/foo"); `null` on a genuine match, so the row renders exactly as it
 * did before this fix.
 *
 * WHAT #1536 G6 CHANGED, and what it did not: the ruling above stands for the
 * git and layout-link facts, and for the directory whenever a session has
 * one. `resolveDockProjectContextDirectory` adds one step BELOW those — the
 * bound project's own directory — reached only when no session reports one,
 * and refused outright when the session on screen belongs to a different
 * project. So the ruling's subject (never substituting the badge's facts for
 * the visible session's) is intact; the case it did not face is "no session at
 * all", where the row used to print "Home folder" beside a project whose
 * directory is set.
 */
export function resolveSessionProjectMismatchLabel(
  input: Omit<DockProjectNameInput, 'projects'>,
): string | null {
  if (input.scopedProjectSlug) return null;
  if (!input.sessionProjectSlug) return null;
  if (input.sessionProjectSlug === input.dockProjectSlug) return null;
  return input.sessionProjectName || input.sessionProjectSlug;
}

/** New chat follows the project shown in its dock; an explicit fork wins. */
export function resolveNewChatModalDefaultProjectSlug(input: {
  forkProjectSlug: string | undefined;
  hasImmutableProjectScope: boolean;
  immutableProjectSlug: string | undefined;
  scopedProjectSlug?: string | null;
  dockChromeProjectSlug: string | null;
  routeActiveProjectSlug: string | null;
}): string | undefined {
  if (input.forkProjectSlug) return input.forkProjectSlug;
  if (input.hasImmutableProjectScope) return input.immutableProjectSlug;
  return input.scopedProjectSlug ?? input.dockChromeProjectSlug ?? undefined;
}
