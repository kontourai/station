/**
 * command-palette-utils — pure logic for the ⌘K command palette.
 *
 * Kept dependency-free and side-effect-free so it can be unit tested in
 * isolation. The fuzzy scorer is a lightweight subsequence matcher (no cmdk /
 * fuse dependency) over a command's label + keywords.
 */

import {
  type CommandFrecencyEntry,
  commandFrecencyBoost,
} from './command-frecency';

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  keywords?: string[];
  /** Prefer contiguous Settings terms to scattered letters across long keyword descriptions. */
  matchContiguous?: boolean;
  run: () => void;
  /** Optional decorative icon (rendered by the component, ignored by scoring). */
  icon?: unknown;
  /** Secondary bounded context shown without changing ranking behavior. */
  detail?: string;
  /**
   * The command's live keyboard chord, already spelled for this platform
   * (#4407). Shown in place of the group tag, which repeats the group header.
   */
  shortcut?: string;
  /** Unavailable options reveal their state/action instead of closing the palette. */
  closeOnRun?: boolean;
  /** Rendered as unavailable while retaining its explanatory command row. */
  disabled?: boolean;
  /**
   * The quiet tag at a row's right when it has no chord: what kind of place
   * the row goes to ("Project", "Customize"). Without one the group names it.
   */
  kind?: string;
  /**
   * Where a row stands in Go to when the palette is empty. A row without one
   * is found by typing only (`navigation-22` 2 and 4: the common rows lead,
   * the rest appear as you type).
   */
  goToOrder?: number;
  /**
   * What ⌘↵ does with the row: open it beside the page, not instead of it. A
   * row without one opens as it does on Enter.
   */
  beside?: () => void;
  /**
   * A live execution guard for commands whose availability can change after
   * the palette index was built. Unavailable rows that explain themselves do
   * not use this; this is for registry actions that must never run raw.
   */
  canExecute?: () => boolean;
}

export interface ScoredCommand extends PaletteCommand {
  score: number;
}

type TextualTier = 0 | 1 | 2;

/**
 * Subsequence fuzzy score of `query` against `text`.
 *
 * Returns a non-negative score when every character of the (lower-cased) query
 * appears in order within `text`, or -1 when there is no subsequence match.
 *
 * Scoring rewards:
 *  - matches at the very start of the text (prefix)
 *  - matches at word boundaries (after a space / `-` / `_` / `/`)
 *  - consecutive (contiguous) matched characters
 * so that "ag" ranks "Agents" above "Manage" and an exact prefix wins.
 */
export function fuzzyScore(query: string, text: string): number {
  return fuzzyScoreLowered(query.toLowerCase(), text.toLowerCase());
}

/** `fuzzyScore` over text both sides have already lower-cased. */
function fuzzyScoreLowered(q: string, t: string): number {
  if (q.length === 0) return 0;
  if (q.length > t.length) return -1;

  // Strong exact / prefix bonuses up front.
  if (t === q) return 1000;
  if (t.startsWith(q)) return 600 - (t.length - q.length);

  let score = 0;
  let qi = 0;
  let prevMatchIdx = -2;

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) continue;

    let charScore = 1;
    const prevChar = ti > 0 ? t[ti - 1] : '';
    const atWordBoundary =
      ti === 0 ||
      prevChar === ' ' ||
      prevChar === '-' ||
      prevChar === '_' ||
      prevChar === '/';
    if (atWordBoundary) charScore += 8;
    if (ti === prevMatchIdx + 1) charScore += 4; // contiguous run

    score += charScore;
    prevMatchIdx = ti;
    qi++;
  }

  if (qi < q.length) return -1; // not all query chars consumed → no match

  // Prefer shorter targets so a tight match outranks a long one.
  return score + Math.max(0, 20 - t.length);
}

/**
 * Score floor a label match has to clear to be treated as exact-or-prefix.
 * `fuzzyScore` returns 1000 for an exact match and `600 - (extra chars)` for a
 * prefix, so any prefix match on a label up to 100 characters lands above this
 * and every non-prefix (subsequence) match lands far below it.
 */
const LABEL_PREFIX_FLOOR = 500;

/**
 * Best score across a command's label and keywords, with the label winning
 * whenever it is what the user actually typed.
 *
 * 6-OPS-31: typing `monitor` returned `["Activity", "Monitoring"]` in that
 * order and Enter navigated to Activity. Activity's `keywords` include
 * "monitor", which scored an exact 1000, while Monitoring's LABEL only scored
 * a prefix match — so a keyword synonym outranked the literal name on screen.
 * Keyword matches are now capped below the exact/prefix band, which is the
 * band a typed label lands in; their ranking relative to each other, and to
 * weaker label matches, is unchanged.
 */
export function scoreCommand(query: string, command: PaletteCommand): number {
  return scoreLoweredCommand(query.toLowerCase(), command);
}

/**
 * A command's label and keywords, lower-cased once. The palette keeps its
 * command objects across keys, so each key ranks against this cache instead
 * of lower-casing every label and keyword again.
 */
const loweredCommandText = new WeakMap<
  PaletteCommand,
  { label: string; keywords: readonly string[] }
>();
function lowered(command: PaletteCommand) {
  let text = loweredCommandText.get(command);
  if (!text) {
    text = {
      label: command.label.toLowerCase(),
      keywords: (command.keywords ?? []).map((keyword) =>
        keyword.toLowerCase(),
      ),
    };
    loweredCommandText.set(command, text);
  }
  return text;
}

function scoreLoweredCommand(q: string, command: PaletteCommand): number {
  const text = lowered(command);
  const matches = (t: string) =>
    !command.matchContiguous || t.includes(q) ? fuzzyScoreLowered(q, t) : -1;
  const labelScore = matches(text.label);
  if (labelScore >= LABEL_PREFIX_FLOOR) return labelScore;
  let best = labelScore;
  for (const kw of text.keywords) {
    const s = Math.min(matches(kw), LABEL_PREFIX_FLOOR - 1);
    if (s > best) best = s;
  }
  return best;
}

function textualTier(normalized: string, command: PaletteCommand): TextualTier {
  const label = lowered(command).label;
  if (label === normalized) return 2;
  if (label.startsWith(normalized)) return 1;
  return 0;
}

/** Only rows that can execute may receive or retain a ranking boost. */
export function isFrecencyEligible(command: PaletteCommand): boolean {
  return (
    !command.disabled &&
    command.closeOnRun !== false &&
    !command.id.startsWith('message:') &&
    command.id !== ASK_COMMAND_ID &&
    command.id !== 'action:reset-command-history'
  );
}

/**
 * Rank commands for a query.
 *
 * Empty query → return commands in their natural (registry) order so the
 * palette shows a sensible default list. Non-empty → keep only matches,
 * sorted by descending score (stable on ties via original index).
 */
export function rankCommands(
  query: string,
  commands: PaletteCommand[],
  frecency: readonly CommandFrecencyEntry[] = [],
  now = Date.now(),
): ScoredCommand[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return commands.map((c) => ({ ...c, score: 0 }));
  }

  const byId = new Map(frecency.map((entry) => [entry.commandId, entry]));
  const normalized = trimmed.toLowerCase();
  const scored: Array<
    ScoredCommand & { _idx: number; _tier: TextualTier; _boost: number }
  > = [];
  commands.forEach((command, idx) => {
    const score = scoreLoweredCommand(normalized, command);
    if (score < 0) return;
    const tier = textualTier(normalized, command);
    // History never crosses textual tiers and never changes a fuzzy/keyword
    // result. It only resolves literal exact/prefix matches more helpfully.
    const boost =
      tier > 0 && isFrecencyEligible(command)
        ? commandFrecencyBoost(byId.get(command.id), now)
        : 0;
    scored.push({ ...command, score, _idx: idx, _tier: tier, _boost: boost });
  });

  scored.sort(
    (a, b) =>
      b._tier - a._tier ||
      b.score + b._boost - (a.score + a._boost) ||
      a._idx - b._idx,
  );
  return scored.map(({ _idx, _tier, _boost, ...rest }) => rest);
}

export interface PaletteGroup {
  label: string;
  commands: ScoredCommand[];
}

/** The groups the palette is drawn in, in the order it draws them. */
export const THIS_CHAT_GROUP = 'This chat';

export const GO_TO_GROUP = 'Go to';
export const ACTIONS_GROUP = 'Actions';
export const CHATS_GROUP = 'Chats';
export const ASK_GROUP = 'Ask';

/** The one "Ask Station about …" row, which is never ranked or remembered. */
export const ASK_COMMAND_ID = 'ask:station';
export const COPY_LINK_COMMAND_ID = 'action:copy-link';

/**
 * The Actions an empty palette leads with, in display order (`navigation-22`
 * 4). Each is shown only when the live index holds it and it can run; every
 * other Action appears once something is typed.
 */
const EMPTY_QUERY_ACTION_IDS: readonly string[] = [
  'command:dock.newChat',
  'command:app.newLayout',
  'action:connect-device',
  'action:add-provider',
];

/**
 * `>` with nothing after it (`navigation-22` 6): the Actions the empty palette
 * leads with come first, in its order, then every other row as it was ranked. A
 * lead Action that is disabled keeps its ranked place instead.
 */
export function leadWithEmptyQueryActions(
  ranked: ScoredCommand[],
): ScoredCommand[] {
  const lead = EMPTY_QUERY_ACTION_IDS.flatMap((id) =>
    ranked.filter((command) => command.id === id && !command.disabled),
  );
  const led = new Set(lead.map((command) => command.id));
  return [...lead, ...ranked.filter((command) => !led.has(command.id))];
}

/** Open chats listed when the query is empty; typing reaches the rest. */
const EMPTY_QUERY_CHAT_LIMIT = 6;

/** The query's own text, and whether a leading `>` asked for actions only. */
export function parsePaletteQuery(query: string): {
  text: string;
  actionsOnly: boolean;
} {
  const actionsOnly = query.startsWith('>');
  return { text: actionsOnly ? query.slice(1) : query, actionsOnly };
}

/**
 * The empty palette (`navigation-22` 2 and 4): Go to, the common Actions,
 * then the open Chats. Everything else is found by typing, so the first view
 * is a short list, not the whole index. A row appears once. Sections with no
 * rows are omitted.
 */
export function emptyQueryGroups(
  commands: readonly PaletteCommand[],
): PaletteGroup[] {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const shown = new Set<string>();
  const take = (command: PaletteCommand | undefined): ScoredCommand[] => {
    if (!command || command.disabled || shown.has(command.id)) return [];
    shown.add(command.id);
    return [{ ...command, score: 0 }];
  };

  const goTo = commands
    .filter((command) => command.goToOrder !== undefined)
    // Array.prototype.sort is stable, so rows that share a place (every
    // project, every app) keep the order they were listed in.
    .sort((a, b) => (a.goToOrder ?? 0) - (b.goToOrder ?? 0))
    .flatMap(take);
  const thisChat = ['fresh-context', 'fork', 'details'].flatMap((key) =>
    take(byId.get(`this-chat:${key}`)),
  );
  const actions = EMPTY_QUERY_ACTION_IDS.flatMap((id) => take(byId.get(id)));
  const chats = commands
    .filter((command) => command.group === CHATS_GROUP)
    .slice(0, EMPTY_QUERY_CHAT_LIMIT)
    .flatMap(take);

  return [
    { label: THIS_CHAT_GROUP, commands: thisChat },
    { label: GO_TO_GROUP, commands: goTo },
    { label: ACTIONS_GROUP, commands: actions },
    { label: CHATS_GROUP, commands: chats },
  ].filter((group) => group.commands.length > 0);
}
