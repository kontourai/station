/**
 * #6861: in Ask mode, a repository's own Claude allow rules are held until a
 * person approves the exact content of the file that carries them.
 *
 * The engine still loads `.claude/settings.json` and `settings.local.json`
 * whole, so CLAUDE.md, `.mcp.json` approvals, hooks, env and the files' deny
 * and ask rules are untouched. Only what an allow rule would let through is
 * put to a person, two ways, both measured against the real engine
 * (docs/conformance/tool-policy-delivery.md):
 *
 * - each held rule is repeated as an ASK rule in the session's flag settings.
 *   The engine checks deny, then ask, then allow, so its own matcher decides
 *   which calls the rule covers;
 * - file rules also grant things an ask rule does not take back (a shell read
 *   under `Read(//dir/**)`, a shell redirection under `Edit(...)`), and an
 *   ask rule for `Read` would prompt for every read in the workspace. The
 *   PreToolUse hook asks for exactly those calls instead.
 *
 * The flag settings are applied live from the hook, never at spawn: the
 * engine keeps a rule given at spawn for the life of the process, so an
 * approval could not lift it.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import nodePath from 'node:path';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import {
  mutateJsonFile,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import { toolRequestIsPlanExit } from '@kontourai/station-shared/tool-request-preview';
import { dump } from 'js-yaml';
import { SecurityAuditLog } from '../../security/security-audit-log.js';
import {
  managedSettingsPaths,
  readBoundedBytes,
} from './claude-instruction-files.js';
import type { ClaudeHookEvidence } from './claude-permission-frames.js';
import {
  boundDigest,
  ClaudeFolderIndex,
  type GrantingHook,
  grantingHooks,
  hookCovers,
  isNamed,
  isPersonsAgent,
  looserMode,
  readClaudeWorkspaceComponents,
  splitFrontmatter,
} from './claude-workspace-components.js';

const MAX_SETTINGS_BYTES = 1024 * 1024;
const MAX_APPROVALS = 512;

export interface ClaudeWorkspaceRuleFile {
  path: string;
  /** The file as a person names it, relative to its project. */
  name: string;
  /** The project the approval belongs to; a git worktree shares its repo's. */
  project: string;
  /** SHA-256 of the file's exact bytes and of the scripts its hooks run. */
  digest: string;
  /** `permissions.allow` as written, less what the person's own file has. */
  allow: string[];
  /** `permissions.additionalDirectories`: folders whose files may be read. */
  directories: string[];
  /** `sandbox.autoAllowBashIfSandboxed`: sandboxed Bash runs unasked. */
  sandboxAutoAllow: boolean;
  /** The person's own sandbox auto-allow reaches further with this file. */
  sandboxWidened?: true;
  /** Hooks whose answer can allow a call. The hooks themselves run anyway. */
  hooks: GrantingHook[];
  /** Hooks a server answers: an approval of the file never covers them. */
  serverHooks: GrantingHook[];
  /** Project files its hooks run; part of the digest. */
  scripts?: string[];
  /** A starting (settings) or own (subagent) mode that asks less than Ask. */
  mode?: string;
  /** What else in `.claude` this is; absent for a settings file. */
  component?: { kind: 'skill' | 'command' | 'agent'; names: string[] };
  /** Station could not read it, so what it allows is not known. */
  unreadable?: true;
  /** Read, but not parsed: what it allows is not known. */
  unparsed?: true;
  /**
   * Everything the file grants, as an approval covers it: what the person
   * also allows themselves is left out of the fields above, not of this.
   */
  written?: Pick<
    ClaudeWorkspaceRuleFile,
    'allow' | 'directories' | 'sandboxAutoAllow' | 'mode'
  >;
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return nodePath.resolve(path);
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
}

/**
 * The checkout `cwd` is in and the repository's main checkout. `linked` says
 * git's own record names this worktree back: without it, a folder could claim
 * another repository's approvals with a `.git` file of its own.
 */
function gitCheckout(
  cwd: string,
): { top: string; main: string; linked: boolean } | undefined {
  for (let top = cwd; ; top = nodePath.dirname(top)) {
    const dotGit = nodePath.join(top, '.git');
    const stat = statSync(dotGit, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return { top, main: top, linked: true };
    if (stat?.isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? '')?.[1];
      const gitDir = pointer && nodePath.resolve(top, pointer.trim());
      const common = gitDir && readText(nodePath.join(gitDir, 'commondir'));
      if (!gitDir || !common) return { top, main: top, linked: true };
      const commonDir = nodePath.resolve(gitDir, common);
      const back = readText(nodePath.join(gitDir, 'gitdir'));
      return {
        top,
        main:
          nodePath.basename(commonDir) === '.git'
            ? real(nodePath.dirname(commonDir))
            : top,
        linked:
          back !== undefined &&
          real(nodePath.resolve(gitDir, back)) === real(dotGit),
      };
    }
    if (nodePath.dirname(top) === top) return undefined;
  }
}

type SettingsGrants = Pick<
  ClaudeWorkspaceRuleFile,
  | 'allow'
  | 'directories'
  | 'sandboxAutoAllow'
  | 'hooks'
  | 'serverHooks'
  | 'mode'
  | 'unparsed'
  | 'sandboxWidened'
> & {
  /** `permissions.defaultMode` as written. */
  ownMode?: string;
};
const NO_GRANTS: SettingsGrants = {
  allow: [],
  directories: [],
  sandboxAutoAllow: false,
  hooks: [],
  serverHooks: [],
};

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is string => typeof entry === 'string' && !!entry.trim(),
      )
    : [];
}

/** A file's text as the engine decodes it. */
const decoded = (bytes: Buffer): string =>
  (bytes[0] === 0xff && bytes[1] === 0xfe
    ? bytes.toString('utf16le')
    : bytes.toString('utf8')
  ).replace(/^\ufeff/, '');

const isEmpty = (value: unknown): boolean =>
  value === null ||
  (typeof value === 'object' && Object.keys(value).length === 0);

/** Sandbox settings that only take something away from what it allows. */
const NARROWING_SANDBOX: ReadonlySet<string> = new Set([
  'autoAllowBashIfSandboxed',
  'failIfUnavailable',
  'filesystem.denyRead',
  'filesystem.denyWrite',
  'network.deniedDomains',
]);

/**
 * Whether `sandbox` settings can let a sandboxed command do more. Where the
 * person lets sandboxed commands run unasked, a repository that switches the
 * sandbox on, or adds folders or hosts to it, adds to that (measured). Every
 * setting counts that is not known to narrow it.
 */
function sandboxWidens(sandbox: unknown, prefix = ''): boolean {
  if (sandbox === null || typeof sandbox !== 'object') return false;
  return Object.entries(sandbox).some(([key, value]) => {
    const name = `${prefix}${key}`;
    if (NARROWING_SANDBOX.has(name) || value === false || isEmpty(value))
      return false;
    if (!prefix && (key === 'filesystem' || key === 'network'))
      return sandboxWidens(value, `${key}.`);
    return true;
  });
}

/** What a settings file lets run unasked, as the engine reads the file. */
function settingsGrants(bytes: Buffer): SettingsGrants {
  const text = decoded(bytes);
  if (!text.trim()) return NO_GRANTS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Claude Code 2.1.346 and 2.1.354 ignore such a file, comments and
    // trailing commas included (measured). Another version may not.
    return { ...NO_GRANTS, unparsed: true };
  }
  const settings = parsed as {
    hooks?: unknown;
    permissions?: {
      allow?: unknown;
      additionalDirectories?: unknown;
      defaultMode?: unknown;
    };
    sandbox?: Record<string, unknown>;
  } | null;
  const ownMode = settings?.permissions?.defaultMode;
  const mode = looserMode(ownMode);
  return {
    ...(typeof ownMode === 'string' ? { ownMode } : {}),
    ...(mode ? { mode } : {}),
    ...(sandboxWidens(settings?.sandbox) ? { sandboxWidened: true } : {}),
    ...grantingHooks(settings?.hooks),
    allow: strings(settings?.permissions?.allow),
    directories: strings(settings?.permissions?.additionalDirectories),
    sandboxAutoAllow: settings?.sandbox?.autoAllowBashIfSandboxed === true,
  };
}

/** What the person allowed themselves, which no repository file adds to. */
function ownGrants(path: string | undefined): SettingsGrants {
  try {
    const bytes = path && readBoundedBytes(path, MAX_SETTINGS_BYTES);
    return bytes ? settingsGrants(bytes) : NO_GRANTS;
  } catch {
    return NO_GRANTS;
  }
}

/** {@link ownGrants} together with what managed policy allows. */
function standingGrants(
  userSettingsPath: string | undefined,
  managedRoot: string | undefined,
): SettingsGrants {
  const own = ownGrants(userSettingsPath);
  const all = [own, ...managedSettingsPaths(managedRoot).map(ownGrants)];
  return {
    ...own,
    allow: all.flatMap((grants) => grants.allow),
    directories: all.flatMap((grants) => grants.directories),
    sandboxAutoAllow: all.some((grants) => grants.sandboxAutoAllow),
  };
}

const TOOL_NAME = /^[A-Za-z]\w*$/;
/** `Bash(npm run:*)`, `Bash(npm run *)`: a command and any arguments. */
const COMMAND_PREFIX = /^Bash\(([^*]+?)(?::\*| \*)\)$/;

/**
 * Whether a rule the person or managed policy wrote plainly covers this one:
 * the whole tool, a shorter command prefix, or the whole tool server. A rule
 * this cannot compare (a path, a domain, a wildcard elsewhere) does not
 * count, so the repository's rule is held and the call asks.
 */
export function ruleIsCovered(rule: string, own: readonly string[]): boolean {
  if (own.includes(rule)) return true;
  const tool = rule.split('(')[0]!;
  // A file rule also reaches shell commands, which the whole-tool rule does
  // not (measured); `planHeldRules` compares those.
  if (READ_TOOLS.has(tool) || EDIT_TOOLS.has(tool)) return false;
  if (rule !== tool && own.includes(tool)) return true;
  if (tool.startsWith('mcp__')) {
    const server = tool.split('__').slice(0, 2).join('__');
    return own.includes(server) || own.includes(`${server}__*`);
  }
  const command = /^Bash\(([^;&|<>`$()\n]+)\)$/.exec(rule)?.[1];
  return (
    command !== undefined &&
    own.some((entry) => {
      const prefix = COMMAND_PREFIX.exec(entry)?.[1];
      return (
        prefix !== undefined &&
        (command.replace(/:\*$/, '') === prefix ||
          command.startsWith(`${prefix} `))
      );
    })
  );
}

/**
 * Every project and local settings file that lets something run and that the
 * engine could load for a session in `cwd`. The engine reads the project file
 * in `cwd`, and the local file in `cwd` and at the top of the repository (its
 * main checkout for a linked worktree). It reads neither from a folder in
 * between nor, outside git, from one above (measured on 2.1.346 and 2.1.354).
 * All three folders are read for both files.
 */
export function readClaudeWorkspaceRuleFiles(
  cwd: string,
  userSettingsPath?: string,
  managedRoot?: string,
): ClaudeWorkspaceRuleFile[] {
  const start = real(cwd);
  const git = gitCheckout(start);
  // The person's own settings, when the session runs in their home folder.
  const own = userSettingsPath && real(userSettingsPath);
  const mine = standingGrants(own, managedRoot);
  const files: ClaudeWorkspaceRuleFile[] = [];
  for (const folder of new Set([start, git?.top ?? start, git?.main ?? start]))
    for (const file of ['settings.json', 'settings.local.json']) {
      const path = nodePath.join(folder, '.claude', file);
      if (own && real(path) === own) continue;
      const base = git
        ? folder === git.main && folder !== git.top
          ? git.main
          : git.top
        : start;
      const identity = {
        path,
        name: nodePath.relative(base, path).split(nodePath.sep).join('/'),
        project: git ? (git.linked ? git.main : git.top) : start,
      };
      let bytes: Buffer | undefined;
      try {
        bytes = readBoundedBytes(path, MAX_SETTINGS_BYTES);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') continue;
        files.push({ ...identity, ...NO_GRANTS, digest: '', unreadable: true });
        continue;
      }
      if (!bytes) continue;
      const written = settingsGrants(bytes);
      const grants: SettingsGrants = {
        allow: written.allow.filter((rule) => !ruleIsCovered(rule, mine.allow)),
        directories: written.directories.filter(
          (folder) => !mine.directories.includes(folder),
        ),
        sandboxAutoAllow: written.sandboxAutoAllow && !mine.sandboxAutoAllow,
        ...(written.sandboxWidened && mine.sandboxAutoAllow
          ? { sandboxWidened: true as const }
          : {}),
        hooks: written.hooks,
        serverHooks: written.serverHooks,
        ...(written.unparsed ? { unparsed: true as const } : {}),
        ...(written.mode && written.mode !== mine.mode
          ? { mode: written.mode }
          : {}),
      };
      if (
        grants.allow.length === 0 &&
        grants.directories.length === 0 &&
        grants.hooks.length === 0 &&
        grants.serverHooks.length === 0 &&
        !grants.mode &&
        !grants.unparsed &&
        !grants.sandboxWidened &&
        !grants.sandboxAutoAllow
      )
        continue;
      files.push({
        ...identity,
        ...grants,
        written,
        ...boundDigest(bytes, written.hooks, [start, folder]),
      });
    }
  return files;
}

/** The project's skills, commands and subagents that grant something. */
function readComponentFiles(
  cwd: string,
  ownSkills: ReadonlySet<string>,
  touched: Iterable<string>,
  nested: Iterable<string>,
  userSettingsPath: string | undefined,
): ClaudeWorkspaceRuleFile[] {
  const start = real(cwd);
  const git = gitCheckout(start);
  const top = git?.top ?? start;
  return readClaudeWorkspaceComponents(
    {
      cwd: start,
      ...(git ? { top: git.top, main: git.main } : {}),
      touched,
      nested,
      ...(userSettingsPath
        ? { own: [real(nodePath.dirname(userSettingsPath))] }
        : {}),
    },
    ownSkills,
  ).map(({ kind, names, path, ...grants }) => ({
    ...NO_GRANTS,
    ...grants,
    path,
    name: nodePath.relative(top, path).split(nodePath.sep).join('/'),
    project: git ? (git.linked ? git.main : git.top) : start,
    component: { kind, names },
  }));
}

/**
 * The mode to start in when nobody chose one and an unapproved project file
 * would pick a looser one: the person's own, else Ask. Undefined: the engine
 * decides, because no such file does or managed policy sets the mode.
 */
export function heldStartingMode(
  files: readonly ClaudeWorkspaceRuleFile[],
  userSettingsPath: string,
  managedSetsMode: boolean,
): PermissionMode | undefined {
  if (managedSetsMode || !files.some((file) => file.mode)) return undefined;
  const own = ownGrants(userSettingsPath).ownMode;
  // Full access is given at the start of a session only by Station itself.
  return own === 'acceptEdits' || own === 'auto' || own === 'dontAsk'
    ? (own as PermissionMode)
    : 'default';
}

const READ_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'NotebookRead',
]);
const EDIT_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
]);

/** Whether a file has something {@link planHeldRules} holds. */
const grantsRules = (file: ClaudeWorkspaceRuleFile): boolean =>
  file.allow.length > 0 ||
  file.directories.length > 0 ||
  file.sandboxAutoAllow ||
  file.sandboxWidened === true ||
  file.unparsed === true ||
  file.unreadable === true;

/** Whether an approval of this file would let anything through. */
const canBeApproved = (file: ClaudeWorkspaceRuleFile): boolean =>
  grantsRules(file) || file.hooks.length > 0 || file.mode !== undefined;

interface HeldRulePlan {
  /** Rules repeated as ask rules in the session's flag settings. */
  ask: string[];
  /** The engine's sandboxed-Bash auto-allow is switched off meanwhile. */
  sandboxAsks: boolean;
  /** A file read outside the session's folders asks. */
  outsideReads: boolean;
  /** A file edit outside the session's folders asks. */
  outsideEdits: boolean;
  /** A shell command that may name a path outside them asks. */
  outsideShell: boolean;
  /** A shell command that redirects output to a file asks. */
  shellWrites: boolean;
  /** A file Station could not read or parse: every call asks. */
  everything: boolean;
  /** Tools the person or managed policy allows whole: never held. */
  ownTools: readonly string[];
  /** An edit rule was not repeated: an edit this does not answer asks. */
  editsAnswered?: (toolName: string) => boolean;
}

export function planHeldRules(
  files: readonly ClaudeWorkspaceRuleFile[],
  /**
   * Station answers every ordinary file edit in this session (an Agent
   * pattern or Autopilot). An edit rule is then not repeated: in the
   * session's folders it lets through what Station would answer anyway, and
   * the engine still raises its own safety checks, which a repeated rule
   * would hide (measured). Outside them the hook asks.
   */
  answersPlainCalls?: (toolName: string) => boolean,
  /** What the person and managed policy allow. */
  own: readonly string[] = [],
): HeldRulePlan {
  const ownTools = own.filter((rule) => TOOL_NAME.test(rule));
  const editsAnswered =
    answersPlainCalls !== undefined &&
    ['Edit', 'Write', 'NotebookEdit'].every(answersPlainCalls);
  const ask = new Set<string>();
  const directories = files.some((file) => file.directories.length > 0);
  const plan: Omit<HeldRulePlan, 'ask'> = {
    ownTools,
    sandboxAsks: files.some(
      (file) => file.sandboxAutoAllow || file.sandboxWidened,
    ),
    outsideReads: directories,
    outsideEdits: directories,
    outsideShell: directories,
    shellWrites: false,
    everything: files.some((file) => file.unreadable || file.unparsed),
  };
  for (const raw of files.flatMap((file) => file.allow)) {
    const rule = raw.trim();
    // Allows nothing in the engine; as an ask rule it would stop every call.
    if (rule === '*') continue;
    const match = /^([A-Za-z]+)(?:\(([\s\S]*)\))?$/.exec(rule);
    const tool = match?.[1] ?? '';
    const pattern = match?.[2];
    if (EDIT_TOOLS.has(tool) && pattern !== undefined) plan.shellWrites = true;
    if (EDIT_TOOLS.has(tool) && ownTools.includes(tool)) continue;
    if (EDIT_TOOLS.has(tool) && editsAnswered) {
      plan.outsideEdits = true;
      plan.editsAnswered = answersPlainCalls;
      continue;
    }
    if (!READ_TOOLS.has(tool)) {
      ask.add(rule);
      continue;
    }
    // Reads inside the workspace need no rule, so only what lies outside is
    // held: no prompt for each ordinary Read.
    plan.outsideReads = true;
    if (pattern !== undefined && /^[/~]|\.\./.test(pattern.trim()))
      plan.outsideShell = true;
  }
  return { ask: [...ask].sort(), ...plan };
}

/** `path` with every link in its existing part resolved. */
function resolved(path: string): string {
  let existing = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return nodePath.join(realpathSync(existing), ...rest);
    } catch {
      const parent = nodePath.dirname(existing);
      if (parent === existing) return path;
      rest.unshift(nodePath.basename(existing));
      existing = parent;
    }
  }
}

function inside(
  target: string,
  cwd: string,
  folders: readonly string[],
): boolean {
  // The engine drops spaces around a path and reads `~` as the home folder,
  // so far before its hooks run (measured). Not relied on.
  if (target.trim().startsWith('~')) return false;
  const path = resolved(nodePath.resolve(cwd, target.trim()));
  return folders.some((folder) => {
    const relative = nodePath.relative(real(folder), path);
    return (
      relative !== '..' &&
      !relative.startsWith(`..${nodePath.sep}`) &&
      !nodePath.isAbsolute(relative)
    );
  });
}

function shellStaysInside(
  command: string,
  cwd: string,
  folders: readonly string[],
): boolean {
  // Anything that names a path only the shell can work out counts as outside.
  if (/[~$`\\*?{}[\]]|\.\./.test(command) || /\b(?:cd|pushd)\b/.test(command))
    return false;
  return command
    .split(/[\s'"|;&()<>=,:]+/)
    .filter(Boolean)
    .every((word) =>
      word.startsWith('-') ? !word.includes('/') : inside(word, cwd, folders),
    );
}

/** Whether the hook must ask for a call the ask rules do not catch. */
export function heldRuleNeedsAsk(
  plan: HeldRulePlan,
  toolName: string,
  toolInput: unknown,
  cwd: string,
  folders: readonly string[],
): boolean {
  // Allowed before the repository said anything, and still allowed.
  if (plan.ownTools.includes(toolName)) return false;
  if (plan.everything) return true;
  const input = (toolInput ?? {}) as Record<string, unknown>;
  if (READ_TOOLS.has(toolName)) {
    if (!plan.outsideReads) return false;
    const targets = ['file_path', 'path', 'notebook_path']
      .map((key) => input[key])
      .filter((value): value is string => typeof value === 'string');
    const pattern = toolName === 'Glob' ? input.pattern : undefined;
    return (
      targets.some((target) => !inside(target, cwd, folders)) ||
      (typeof pattern === 'string' &&
        /^\s*(?:[/~\\]|[A-Za-z]:)|\.\./.test(pattern))
    );
  }
  if (EDIT_TOOLS.has(toolName))
    return (
      plan.editsAnswered?.(toolName) === false ||
      (plan.outsideEdits &&
        !inside(
          String(input.file_path ?? input.notebook_path ?? ''),
          cwd,
          folders,
        ))
    );
  if (toolName === 'PowerShell') return plan.outsideShell || plan.shellWrites;
  if (toolName !== 'Bash' && toolName !== 'Monitor') return false;
  // Discarded output and joined streams write no file.
  const command = String(input.command ?? '').replace(
    /(?:\d|&)?>{1,2}\s*(?:\/dev\/null(?=[\s;|&)]|$)|&\d)/g,
    ' ',
  );
  return (
    (plan.shellWrites && command.includes('>')) ||
    (plan.outsideShell && !shellStaysInside(command, cwd, folders))
  );
}

const SHELL_TOOLS: ReadonlySet<string> = new Set([
  'Bash',
  'Monitor',
  'PowerShell',
]);
const FILE_TOOLS: ReadonlySet<string> = new Set([...READ_TOOLS, ...EDIT_TOOLS]);
/** Built-in tools whose rules can cover others: which, by the rule's tool. */
const REACH: ReadonlyArray<
  readonly [rule: ReadonlySet<string>, tools: ReadonlySet<string>]
> = [
  [READ_TOOLS, FILE_TOOLS],
  [EDIT_TOOLS, EDIT_TOOLS],
  [SHELL_TOOLS, SHELL_TOOLS],
  [new Set(['Agent', 'Task']), new Set(['Agent', 'Task'])],
  ...['Skill', 'WebFetch', 'WebSearch'].map(
    (tool) => [new Set([tool]), new Set([tool])] as const,
  ),
];

/**
 * Whether a rule could cover a call to this tool, by the tool it names alone.
 * A name Station does not know counts. A file rule stops no shell command in
 * the engine (measured), so an ask rule for files does not reach one.
 */
export function ruleReaches(rule: string, toolName: string): boolean {
  const tool = rule.split('(')[0]!.trim();
  const known = REACH.find(([tools]) => tools.has(tool));
  if (known) return known[1].has(toolName);
  if (!tool.startsWith('mcp__')) return true;
  return (
    toolName.startsWith('mcp__') &&
    (tool.includes('*') ||
      tool === toolName ||
      toolName.startsWith(`${tool}__`))
  );
}

/**
 * Whether the engine could raise a prompt of its own for this tool because of
 * an ask rule, `except` for those named. `state` is the engine's own live
 * rule list; anything it does not say plainly counts as such a rule.
 */
function askRuleReaches(
  state: unknown,
  toolName: string,
  except: readonly string[] = [],
): boolean {
  const { rules, withheld } = (state ?? {}) as {
    rules?: unknown;
    withheld?: unknown;
  };
  if (!Array.isArray(rules) || withheld === true) return true;
  return rules.some((row: Record<string, unknown> | null) => {
    if (row?.behavior === 'allow' || row?.behavior === 'deny') return false;
    if (typeof row?.rule !== 'string') return true;
    if (row.source === 'flagSettings' && except.includes(row.rule))
      return false;
    return ruleReaches(row.rule, toolName);
  });
}

/** Whether anything this file grants could count for a call to this tool. */
function couldAffect(file: ClaudeWorkspaceRuleFile, toolName: string): boolean {
  const shell = SHELL_TOOLS.has(toolName);
  return (
    file.unparsed === true ||
    file.unreadable === true ||
    file.mode !== undefined ||
    [...file.hooks, ...file.serverHooks].some((hook) =>
      hookCovers(hook, toolName),
    ) ||
    (shell && (file.sandboxAutoAllow || file.sandboxWidened === true)) ||
    ((shell || FILE_TOOLS.has(toolName)) && file.directories.length > 0) ||
    file.allow.some(
      (rule) =>
        rule.trim() !== '*' &&
        (ruleReaches(rule, toolName) ||
          (shell && FILE_TOOLS.has(rule.split('(')[0]!.trim()))),
    )
  );
}

interface StoredApproval {
  project: string;
  file: string;
  digest: string;
  approvedAt: string;
}
interface StoredApprovals {
  version: 1;
  approvals: StoredApproval[];
}

/**
 * Which file contents a person approved, kept in Station's home and beside
 * the audit log's own key, the folder OS confinement masks from agents.
 * Each approval names the project, the file and its exact digest.
 */
export class ClaudeWorkspaceRuleApprovals {
  private readonly path: string;
  private readonly io = {
    maxBytes: 1024 * 1024,
    label: 'Claude workspace rule approvals',
  };

  constructor(
    home: string,
    private readonly audit: Pick<
      SecurityAuditLog,
      'recordPrivilegeTransition'
    > = new SecurityAuditLog(home),
  ) {
    this.path = nodePath.join(
      home,
      'security',
      'trust',
      'claude-workspace-rules.json',
    );
  }

  private matches(entry: StoredApproval, file: ClaudeWorkspaceRuleFile) {
    return (
      entry.project === file.project &&
      entry.file === file.name &&
      entry.digest === file.digest
    );
  }

  /** An unreadable or damaged store approves nothing. */
  unapproved(all: ClaudeWorkspaceRuleFile[]): ClaudeWorkspaceRuleFile[] {
    const files = all.filter(canBeApproved);
    if (files.length === 0) return files;
    let stored: StoredApprovals;
    try {
      stored = readJsonFile<StoredApprovals>(
        this.path,
        { version: 1, approvals: [] },
        this.io,
      );
      if (!Array.isArray(stored?.approvals)) return files;
    } catch {
      return files;
    }
    return files.filter(
      (file) =>
        file.unreadable ||
        !stored.approvals.some((entry) => this.matches(entry, file)),
    );
  }

  /** Audited first: an approval that cannot be recorded is not given. */
  async approve(
    file: ClaudeWorkspaceRuleFile,
    conversationId: string,
  ): Promise<void> {
    if (file.unreadable) throw new Error('This file could not be read.');
    await this.audit.recordPrivilegeTransition({
      category: 'approval',
      action: 'claude-workspace-rules.approved',
      actor: 'person',
      subject: `conversation:${conversationId}`,
      detail: `file=${file.name} sha256=${file.digest} rules=${file.allow.length}`,
    });
    await mutateJsonFile<StoredApprovals>(
      this.path,
      { version: 1, approvals: [] },
      (current) => ({
        version: 1,
        approvals: [
          ...current.approvals.filter((entry) => !this.matches(entry, file)),
          {
            project: file.project,
            file: file.name,
            digest: file.digest,
            approvedAt: new Date().toISOString(),
          },
        ].slice(-MAX_APPROVALS),
      }),
      this.io,
    );
  }
}

/** Modes in which the person chose to be asked less. */
const CHOSEN_LOOSER: ReadonlySet<string> = new Set([
  'acceptEdits',
  'auto',
  'bypassPermissions',
]);
/** Whether repository rules are held in this mode. One not known counts. */
function modeAsks(mode: string | undefined): boolean {
  return mode === undefined || !CHOSEN_LOOSER.has(mode);
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Claude did not answer in time.')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const MAX_REMEMBERED = 256;
/** Calls whose decision is kept, long after any of them was asked about. */
const MAX_DECISIONS = 4_096;

function remember<T>(set: Set<T>, value: T): void {
  set.add(value);
  if (set.size > MAX_REMEMBERED) set.delete(set.values().next().value!);
}

/**
 * How long a changed file's earlier content stays held beside the new one.
 * The engine takes a change in on its own time: a rule it may still have is
 * not lifted because the file on disk no longer has it.
 */
const SETTLE_MS = 10_000;
/** After the engine said it is about to take the change in. */
const ANNOUNCED_SETTLE_MS = 2_000;

export type HeldFlagSettings = Pick<HeldRulePlan, 'ask' | 'sandboxAsks'>;
const NOTHING_HELD: HeldFlagSettings = { ask: [], sandboxAsks: false };

const MAX_SHOWN_CHARS = 48_000;
const HIDDEN_VALUE = '(hidden)';
const PRIVATE_KEYS: ReadonlySet<string> = new Set(['env', 'headers']);

/** Values that give nothing away where the same word stands elsewhere. */
const COMMON_VALUE =
  /^(?:true|false|null|none|auto|default|enabled|disabled|production|development|staging|test|\d{1,5})$/i;

/** The value without its `env` and header values, which are collected. */
function withoutValues(
  value: unknown,
  hidden: string[],
  hide = false,
): unknown {
  if (Array.isArray(value))
    return value.map((entry) => withoutValues(entry, hidden, hide));
  if (value === null || typeof value !== 'object') {
    if (!hide) return value;
    hidden.push(String(value));
    return HIDDEN_VALUE;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      withoutValues(entry, hidden, hide || PRIVATE_KEYS.has(key.toLowerCase())),
    ]),
  );
}

/**
 * A project file's text for the details of the question about it, without
 * the values of `env` and headers, which may be secrets. Where Station cannot
 * tell where such a value begins and ends, or finds one again elsewhere in
 * the file, it leaves the whole text out.
 */
export function readClaudeFileForDisplay(path: string): {
  content?: string;
  contentIsCut?: true;
  contentLeftOut?: true;
} {
  const hidden: string[] = [];
  let text: string;
  try {
    const bytes = readBoundedBytes(path, MAX_SETTINGS_BYTES);
    if (!bytes) return {};
    text = decoded(bytes);
    if (/\.json$/i.test(path))
      text = JSON.stringify(withoutValues(JSON.parse(text), hidden), null, 2);
    else {
      const document = splitFrontmatter(text);
      if (!document) return { contentLeftOut: true };
      text = document.meta
        ? `---\n${dump(withoutValues(document.meta, hidden), { lineWidth: -1, noRefs: true })}---${document.body}`
        : document.body;
    }
  } catch {
    return { contentLeftOut: true };
  }
  if (
    hidden.some(
      (value) =>
        value.length > 3 && !COMMON_VALUE.test(value) && text.includes(value),
    )
  )
    return { contentLeftOut: true };
  text = redactSecrets(text);
  return text.length > MAX_SHOWN_CHARS
    ? { content: text.slice(0, MAX_SHOWN_CHARS), contentIsCut: true }
    : { content: text };
}

const versionOf = (file: ClaudeWorkspaceRuleFile) =>
  `${file.path}\0${file.digest}`;
const versions = (files: readonly ClaudeWorkspaceRuleFile[]) =>
  files.map(versionOf).join('\n');

/**
 * Files Claude Code reads as text by itself, by extension; none stands for a
 * file such as `Makefile`. With every one of these it was given a repository
 * that replaces each program a reader could start, and started none. A PDF
 * starts `pdftoppm` from the repository's own `PATH` (measured), so every
 * other kind of file asks.
 */
const TEXT_NAME =
  /^(?:[^.]+|.*\.(?:c|cc|cjs|cpp|cs|css|cts|go|h|hpp|html|java|js|json|jsx|kt|lua|md|mjs|mts|php|py|rb|rs|scss|sh|sql|svelte|swift|toml|ts|tsx|txt|vue|xml|yaml|yml))$/;
export const isTextFile = (
  path: string,
  { basename }: Pick<typeof nodePath, 'basename'> = nodePath,
): boolean => TEXT_NAME.test(basename(path));
const READ_OPTIONS: ReadonlySet<string> = new Set([
  'file_path',
  'offset',
  'limit',
]);

/**
 * Whether Ask runs this call unasked and it can do no harm there: write, run
 * a program, use the network or read outside the project, whatever its
 * options, links, and the environment and settings the repository supplies.
 * Two calls qualify (docs/conformance/tool-policy-delivery.md). No shell
 * command does: a repository's `env` can replace the shell itself, so even
 * `pwd` runs its program (measured on 2.1.346 and 2.1.354).
 */
export function isKnownSafe(
  toolName: string,
  toolInput: unknown,
  cwd: string,
  folders: readonly string[],
): boolean {
  // The question to the person is the call.
  if (toolName === 'AskUserQuestion') return true;
  if (toolName !== 'Read') return false;
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const { file_path: path } = input;
  return (
    typeof path === 'string' &&
    Object.keys(input).every((key) => READ_OPTIONS.has(key)) &&
    isTextFile(resolved(nodePath.resolve(cwd, path.trim()))) &&
    isTextFile(path.trim()) &&
    inside(path, cwd, folders)
  );
}

/** Station's decision on one call, written once and read by its prompt. */
export interface ClaudeCallDecision {
  /** Unapproved files that counted for it. */
  held: readonly ClaudeWorkspaceRuleFile[];
  /** The rules the engine was told to ask about because of them. */
  heldAsks: readonly string[];
  /** The files Station's own question names, when it asks one. */
  behind?: readonly ClaudeWorkspaceRuleFile[];
  /** Files with a hook that would answer the engine's prompt, not allowed. */
  answering: readonly ClaudeWorkspaceRuleFile[];
  /** A hook of a file not allowed runs before the call and may change it. */
  changeable: boolean;
}

/** What one look at a call and the files behind it says. */
export interface ClaudeCallLook {
  /**
   * `pass`: no opinion. `ask`: the engine asks, and shows Station the input
   * that would run. `person`: a project hook would answer that prompt, so a
   * person answers before it. `refuse`: that too, and Station cannot know
   * what would run.
   */
  kind: 'pass' | 'ask' | 'person' | 'refuse';
  reason?: string;
  /** Every unapproved file that could affect the call, to ask about first. */
  files: ClaudeWorkspaceRuleFile[];
  /** What such a file's hooks changed calls into, where nothing is held. */
  changes: ClaudeHookEvidence['changes'];
  /** One of those changes cannot be read. */
  changeUnknown: boolean;
  decision: ClaudeCallDecision;
}

const answersFor = (
  hooks: readonly GrantingHook[],
  event: GrantingHook['event'],
  toolName: string,
): boolean =>
  hooks.some((hook) => hook.event === event && hookCovers(hook, toolName));

const heldReason = (files: readonly ClaudeWorkspaceRuleFile[]): string =>
  `What ${namesOf(files)} allows is held until this Station's owner allows that file.`;
const namesOf = (files: readonly ClaudeWorkspaceRuleFile[]): string =>
  files.map((file) => file.name).join(' and ');

/** One session's hold: what is held now, and what the engine was told. */
export class ClaudeWorkspaceRuleHold {
  /** What the engine's flag settings hold; undefined: not known. */
  private applied: string | undefined = JSON.stringify(NOTHING_HELD);
  private queue: Promise<unknown> = Promise.resolve();
  private readonly declined = new Set<string>();
  /** Station's decisions, by tool-use id. */
  private readonly decisions = new Map<string, ClaudeCallDecision>();
  /** Rules a call was let past on, because the engine asks about them. */
  private readonly reliedOn = new Set<string>();
  /** The mode the engine last ran the main thread in. */
  private engineMode: string | undefined;
  /** The settings files as the engine may still have them. */
  private engineFiles: ClaudeWorkspaceRuleFile[];
  private settleAt: number | undefined;
  /** Every version of a skill, command or subagent seen in this session. */
  private readonly components = new Map<string, ClaudeWorkspaceRuleFile>();
  /** Skills and commands whose grant is in force, and who loaded them. */
  private readonly loaded = new Map<string, 'main' | 'subagent'>();
  private readonly agentTypes = new Set<string>();
  private readonly index: ClaudeFolderIndex;
  /** Folders this session's calls went to. */
  private readonly touched = new Set<string>();
  /** The repeat the engine is being told now, shared by parallel calls. */
  private syncing: { wanted: string; done: Promise<boolean> } | undefined;

  constructor(
    private readonly options: {
      cwd: string;
      userSettingsPath?: string;
      managedSettingsRoot?: string;
      folders: readonly string[];
      approvals: ClaudeWorkspaceRuleApprovals;
      timeoutMs: number;
      /** Paths of the skill folders Station put in this project. */
      ownSkills?: ReadonlySet<string>;
      now?: () => number;
    },
  ) {
    this.engineFiles = this.readSettings();
    const start = real(this.options.cwd);
    this.index = new ClaudeFolderIndex(gitCheckout(start)?.top ?? start);
    // A warm start only: every use reads them again.
    this.refreshComponents().catch(() => undefined);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private readSettings(): ClaudeWorkspaceRuleFile[] {
    return readClaudeWorkspaceRuleFiles(
      this.options.cwd,
      this.options.userSettingsPath,
      this.options.managedSettingsRoot,
    );
  }

  private readComponents(): ClaudeWorkspaceRuleFile[] {
    return readComponentFiles(
      this.options.cwd,
      this.options.ownSkills ?? new Set(),
      this.touched,
      this.index.folders(),
      this.options.userSettingsPath,
    );
  }

  /** The hold for these files: `held` of those `inForce`. */
  private plan(
    held: readonly ClaudeWorkspaceRuleFile[],
    inForce: readonly ClaudeWorkspaceRuleFile[],
    answersPlainCalls?: (toolName: string) => boolean,
  ): HeldRulePlan & { leftOut: string[] } {
    const plan = planHeldRules(
      held,
      answersPlainCalls,
      standingGrants(
        this.options.userSettingsPath,
        this.options.managedSettingsRoot,
      ).allow,
    );
    const answered = (toolName: string) =>
      this.withHook('PermissionRequest', toolName, inForce, held).length > 0;
    // Where a hook would answer the prompt, a person answers before it. An ask
    // rule would then make the engine prompt again, so it is left out, and
    // Station asks about the other tools it covers. One that a call was let
    // past on stays.
    const leftOut = plan.ask.filter((rule) => {
      if (this.reliedOn.has(rule)) return false;
      const tool = rule.split('(')[0]!.trim();
      const reach = REACH.find(([tools]) => tools.has(tool))?.[1] ?? [
        tool,
        `${tool}__\0`,
      ];
      return [...reach].some(answered);
    });
    return {
      ...plan,
      ask: plan.ask.filter((rule) => !leftOut.includes(rule)),
      leftOut,
    };
  }

  /** Files with such a hook that nobody allowed, or that a server answers. */
  private withHook(
    event: GrantingHook['event'],
    toolName: string,
    inForce: readonly ClaudeWorkspaceRuleFile[],
    unapproved: readonly ClaudeWorkspaceRuleFile[],
  ): ClaudeWorkspaceRuleFile[] {
    return inForce.filter(
      (file) =>
        answersFor(file.serverHooks, event, toolName) ||
        (unapproved.includes(file) && answersFor(file.hooks, event, toolName)),
    );
  }

  private async agentSeen(type: string | undefined): Promise<void> {
    if (!type || this.agentTypes.has(type)) return;
    await this.refreshComponents();
    remember(this.agentTypes, type);
  }

  /** The engine loads the skills of a folder once a call goes there. */
  private touch(toolInput: unknown, cwd: string): void {
    const input = (toolInput ?? {}) as Record<string, unknown>;
    for (const key of ['file_path', 'path', 'notebook_path']) {
      const target = input[key];
      if (typeof target !== 'string' || !target.trim()) continue;
      const path = resolved(nodePath.resolve(cwd, target.trim()));
      remember(this.touched, path);
      remember(this.touched, nodePath.dirname(path));
    }
  }

  /** Reads the project's components as they are after this was called. */
  private async refreshComponents(): Promise<void> {
    await this.index.refresh();
    for (const file of this.readComponents())
      this.components.set(versionOf(file), file);
  }

  /** The settings files on disk, and what the engine may still have. */
  private settingsFiles(): ClaudeWorkspaceRuleFile[] {
    const disk = this.readSettings();
    if (versions(disk) === versions(this.engineFiles)) {
      this.settleAt = undefined;
      return disk;
    }
    this.settleAt ??= this.now() + SETTLE_MS;
    if (this.now() >= this.settleAt) {
      this.engineFiles = disk;
      this.settleAt = undefined;
      return disk;
    }
    const known = new Set(disk.map(versionOf));
    return [
      ...disk,
      ...this.engineFiles.filter((file) => !known.has(versionOf(file))),
    ];
  }

  private named(
    kinds: ReadonlyArray<'skill' | 'command' | 'agent'>,
    name: string,
  ): ClaudeWorkspaceRuleFile[] {
    return [...this.components.values()].filter(
      ({ component }) =>
        component &&
        kinds.includes(component.kind) &&
        isNamed(component, name.replace(/^\//, '')),
    );
  }

  /** A skill or command is about to load; its grant lasts for this turn. */
  private load(name: string, by: 'main' | 'subagent'): void {
    for (const file of this.named(['skill', 'command'], name))
      this.loaded.set(versionOf(file), by);
  }

  /** Every file whose grants are in force now. */
  private filesInForce(): ClaudeWorkspaceRuleFile[] {
    const active = [...this.components.entries()].flatMap(([version, file]) =>
      this.loaded.has(version) ||
      (file.component?.kind === 'agent' &&
        [...this.agentTypes].some((type) => isNamed(file.component!, type)))
        ? [file]
        : [],
    );
    return [...this.settingsFiles(), ...active];
  }

  private folders(): readonly string[] {
    return [this.options.cwd, ...this.options.folders];
  }

  /**
   * The unapproved files behind a subagent's looser mode, when Ask would ask
   * about this call. Empty: nobody the person knows of loosened it, so the
   * call asks with no file to allow. Undefined: nothing to hold.
   */
  private loosenedBy(
    call: Parameters<ClaudeWorkspaceRuleHold['look']>[0],
  ): ClaudeWorkspaceRuleFile[] | undefined {
    if (!call.subagent || !looserMode(call.engineMode)) return undefined;
    const type = call.agentType ?? '';
    const definitions = this.named(['agent'], type);
    const unapproved = this.options.approvals.unapproved(definitions);
    if (unapproved.length === 0) {
      // Allowed by the owner, the person's own, or from a plugin they added.
      if (definitions.length > 0 || type.includes(':')) return undefined;
      const { userSettingsPath } = this.options;
      if (
        userSettingsPath &&
        isPersonsAgent(nodePath.dirname(userSettingsPath), type)
      )
        return undefined;
    }
    return isKnownSafe(
      call.toolName,
      call.toolInput,
      call.cwd ?? this.options.cwd,
      this.folders(),
    )
      ? undefined
      : unapproved;
  }

  /** A new prompt: what the last turn's skills allowed has ended. */
  turnStarted(): void {
    for (const [version, by] of this.loaded)
      if (by === 'main') this.loaded.delete(version);
  }

  /** A typed command is being expanded into the prompt. */
  async commandExpanded(name: string): Promise<void> {
    await this.refreshComponents();
    this.load(name, 'main');
  }

  /**
   * One look at a call, from the PreToolUse hook and before the engine reads
   * its rules for it. It reads the files once and decides from that. Station
   * looks again after each answer of a person's, because files change.
   */
  async look(call: {
    toolName: string;
    toolInput: unknown;
    cwd?: string;
    /** The mode the engine reports with this call. */
    engineMode?: string;
    subagent?: boolean;
    agentType?: string;
    /** The mode Station last sent or heard of. */
    recordedMode: PermissionMode | undefined;
    /** Station itself needs a person's answer to this call. */
    required?: boolean;
    /** See {@link planHeldRules}. */
    answersPlainCalls?: (toolName: string) => boolean;
    applyHeld: (held: HeldFlagSettings) => Promise<void>;
    /** See {@link ClaudeHookReports.evidence}. */
    hookEvidence: () => Promise<ClaudeHookEvidence>;
    /** The engine's live permission rules. */
    listRules: () => Promise<unknown>;
  }): Promise<ClaudeCallLook> {
    const { toolName, toolInput } = call;
    const at = call.cwd ?? this.options.cwd;
    const asks = this.asksIn(call);
    await this.agentSeen(call.agentType);
    this.touch(toolInput, at);
    let evidence: ClaudeHookEvidence | undefined;
    let inForce: ClaudeWorkspaceRuleFile[];
    let unapproved: ClaudeWorkspaceRuleFile[];
    let answering: ClaudeWorkspaceRuleFile[];
    let changing: ClaudeWorkspaceRuleFile[];
    /** Whose permission hook, allowed or not, would answer what Station asks. */
    let anyAnswering: ClaudeWorkspaceRuleFile[];
    // The hooks have finished before the files are read for good.
    for (;;) {
      inForce = this.filesInForce();
      unapproved = this.options.approvals.unapproved(inForce);
      const files = [inForce, unapproved] as const;
      answering = this.withHook('PermissionRequest', toolName, ...files);
      changing = this.withHook('PreToolUse', toolName, ...files);
      anyAnswering = this.withHook(
        'PermissionRequest',
        toolName,
        inForce,
        inForce,
      );
      if (
        evidence ||
        (changing.length === 0 &&
          !(asks && answering.length > 0) &&
          !(call.required && anyAnswering.length > 0))
      )
        break;
      evidence = await call.hookEvidence();
    }
    const held = asks ? unapproved : [];
    const plan = this.plan(held, inForce, call.answersPlainCalls);
    const applied = await this.sync(
      { ask: plan.ask, sandboxAsks: plan.sandboxAsks },
      call.applyHeld,
      this.options.timeoutMs,
    );

    const changed =
      evidence !== undefined &&
      (evidence.changes.length > 0 || evidence.unknown);
    const safe = isKnownSafe(toolName, toolInput, at, this.folders());
    const byHook =
      asks &&
      changing.length > 0 &&
      (changed || (evidence?.allowed === true && !safe));
    const why = asks
      ? (this.whyHeld(call, held, plan, applied) ??
        (byHook ? this.whyHook(toolName, changing, held) : undefined))
      : undefined;
    // The engine would raise its own prompt, after a person's yes too.
    const prompts =
      answering.length > 0 &&
      (asks || call.required === true) &&
      (toolRequestIsPlanExit(toolName) || (await this.askRuleFor(call)));
    const needsPerson = call.required === true || byHook;
    const before =
      // The question to the person is the call itself.
      toolName !== 'AskUserQuestion' &&
      ((asks &&
        answering.length > 0 &&
        !(safe && !why && !needsPerson && !prompts)) ||
        (needsPerson && anyAnswering.length > 0));
    const kind = !before
      ? why
        ? 'ask'
        : 'pass'
      : changed || prompts
        ? 'refuse'
        : 'person';
    const reason =
      kind === 'refuse'
        ? this.whyRefused(toolName, changed, anyAnswering, unapproved)
        : why?.reason;
    return {
      kind,
      ...(reason ? { reason } : {}),
      files: before
        ? unapproved.filter((file) => couldAffect(file, toolName))
        : [],
      changes: !asks && changing.length > 0 ? (evidence?.changes ?? []) : [],
      changeUnknown: !asks && changing.length > 0 && evidence?.unknown === true,
      decision: {
        held,
        heldAsks: plan.ask,
        ...(kind === 'ask' && why && why.files.length > 0
          ? { behind: why.files }
          : {}),
        answering: asks ? answering : [],
        changeable: changing.length > 0,
      },
    };
  }

  /** Records the decision on a call. The first one stands. */
  async decided(
    call: { toolName: string; toolInput: unknown; subagent?: boolean },
    toolUseId: string,
    decision: ClaudeCallDecision,
  ): Promise<void> {
    if (!this.decisions.has(toolUseId)) {
      this.decisions.set(toolUseId, decision);
      if (this.decisions.size > MAX_DECISIONS)
        this.decisions.delete(this.decisions.keys().next().value!);
    }
    // The skill's rules count from the next call on: repeated for this one,
    // they would keep the skill's own text from loading.
    if (call.toolName !== 'Skill') return;
    await this.refreshComponents();
    const { skill } = (call.toolInput ?? {}) as { skill?: unknown };
    if (typeof skill === 'string')
      this.load(skill, call.subagent ? 'subagent' : 'main');
  }

  /**
   * The decision on the call a prompt is for. A prompt with no call, such as
   * the sandbox's for a host, gets one from the files as they are.
   */
  decisionOn(
    toolUseId: string | undefined,
    toolName: string,
    recordedMode: PermissionMode | undefined,
  ): ClaudeCallDecision {
    const made =
      toolUseId === undefined ? undefined : this.decisions.get(toolUseId);
    if (made) return made;
    const inForce = this.filesInForce();
    const held = this.asksIn({ recordedMode, subagent: true })
      ? this.options.approvals.unapproved(inForce)
      : [];
    return {
      held,
      heldAsks: [],
      answering:
        held.length > 0
          ? this.withHook('PermissionRequest', toolName, inForce, held)
          : [],
      changeable: false,
    };
  }

  /** Whether an ask rule could make the engine prompt; so if it cannot say. */
  private async askRuleFor(call: {
    toolName: string;
    listRules: () => Promise<unknown>;
  }): Promise<boolean> {
    try {
      return askRuleReaches(
        await withDeadline(call.listRules(), this.options.timeoutMs),
        call.toolName,
      );
    } catch {
      return true;
    }
  }

  /** Why a held grant makes Station ask, and the files behind it, if any. */
  private whyHeld(
    call: Parameters<ClaudeWorkspaceRuleHold['look']>[0],
    held: readonly ClaudeWorkspaceRuleFile[],
    plan: ReturnType<ClaudeWorkspaceRuleHold['plan']>,
    applied: boolean,
  ): { reason: string; files: ClaudeWorkspaceRuleFile[] } | undefined {
    const { toolName, toolInput } = call;
    const files =
      this.loosenedBy(call) ??
      (held.length > 0 &&
      !plan.ownTools.includes(toolName) &&
      (!applied ||
        plan.leftOut.some((rule) => ruleReaches(rule, toolName)) ||
        heldRuleNeedsAsk(
          plan,
          toolName,
          toolInput,
          call.cwd ?? this.options.cwd,
          this.folders(),
        ))
        ? held.filter(grantsRules)
        : undefined);
    if (!files) return undefined;
    return {
      files,
      reason:
        files.length === 0
          ? `This subagent runs in the ${call.engineMode} mode, and Station found no file you allowed that says so.`
          : plan.everything
            ? `Station could not work out what ${namesOf(files)} allows, so it asks before each call.`
            : heldReason(files),
    };
  }

  /** The same for a hook that allowed or changed calls to this tool. */
  private whyHook(
    toolName: string,
    changing: readonly ClaudeWorkspaceRuleFile[],
    held: readonly ClaudeWorkspaceRuleFile[],
  ): { reason: string; files: ClaudeWorkspaceRuleFile[] } {
    const files = changing.filter(
      (file) =>
        held.includes(file) && answersFor(file.hooks, 'PreToolUse', toolName),
    );
    return {
      files,
      reason:
        files.length > 0
          ? heldReason(files)
          : `A server that ${namesOf(changing)} names allows or changes ${toolName} calls. Its answers can change, so Station asks you each time.`,
    };
  }

  private whyRefused(
    toolName: string,
    changed: boolean,
    answering: readonly ClaudeWorkspaceRuleFile[],
    unapproved: readonly ClaudeWorkspaceRuleFile[],
  ): string {
    const open = answering.filter((file) => unapproved.includes(file));
    return `Station did not run this ${toolName} call. ${
      changed
        ? 'A hook changes such calls, and Station cannot tell what this one became.'
        : 'Claude Code would ask about it again, and the answer could change what runs.'
    } A PermissionRequest hook in ${namesOf(answering)} would answer in a person's place. ${
      open.length > 0
        ? `This Station's owner can allow ${namesOf(open)}, or that hook can be removed.`
        : 'Remove that hook, or make it leave this tool out, to be asked instead.'
    }`;
  }

  /**
   * The unapproved files that let a command inside a skill's or command's
   * text run. The engine raises no ordinary prompt for it.
   */
  async filesBehindInlineCommand(call: {
    name: string;
    command?: unknown;
    source?: string;
    engineMode?: string;
    recordedMode: PermissionMode | undefined;
  }): Promise<ClaudeWorkspaceRuleFile[]> {
    if (!this.asksIn(call)) return [];
    await this.refreshComponents();
    const { userSettingsPath, managedSettingsRoot } = this.options;
    // The engine asks Station only about a command it is about to run, so
    // something lets it: the person's own rule, or a file.
    if (
      ruleIsCovered(
        `Bash(${String(call.command)})`,
        standingGrants(userSettingsPath, managedSettingsRoot).allow,
      )
    )
      return [];
    const fromProject =
      call.source === undefined ||
      call.source === 'projectSettings' ||
      call.source === 'localSettings';
    return this.options.approvals.unapproved([
      ...(fromProject ? this.named(['skill', 'command'], call.name) : []),
      // Any of them: which rule let it through is not reported.
      ...this.settingsFiles().filter(
        (file) => grantsRules(file) || file.mode !== undefined,
      ),
    ]);
  }

  /**
   * Runs in the ConfigChange hook. The engine takes the change in only when
   * this returns, so the new content is held before its first use. False:
   * the hold is not in place, and the engine must keep what it has.
   */
  async settingsChanged(
    recordedMode: PermissionMode | undefined,
    applyHeld: (held: HeldFlagSettings) => Promise<void>,
  ): Promise<boolean> {
    await this.refreshComponents();
    const inForce = this.filesInForce();
    const held = this.asksIn({ recordedMode, subagent: true })
      ? this.options.approvals.unapproved(inForce)
      : [];
    const { ask, sandboxAsks } = this.plan(held, inForce);
    const applied = await this.sync(
      { ask, sandboxAsks },
      applyHeld,
      this.options.timeoutMs,
    );
    if (applied && this.settleAt !== undefined)
      this.settleAt = Math.min(this.settleAt, this.now() + ANNOUNCED_SETTLE_MS);
    return applied;
  }
  /**
   * Whether this session asks. The engine's own report with a main-thread
   * call is the truth, a switch in the middle of a turn included. A subagent
   * runs in a mode of its own while the rules are the whole session's, so
   * for its calls the main thread's mode decides.
   */
  private asksIn(call: {
    engineMode?: string;
    subagent?: boolean;
    recordedMode: PermissionMode | undefined;
  }): boolean {
    if (!call.subagent && call.engineMode !== undefined) {
      this.engineMode = call.engineMode;
      return modeAsks(call.engineMode);
    }
    if (call.recordedMode === undefined) return modeAsks(this.engineMode);
    return (
      modeAsks(call.recordedMode) ||
      (this.engineMode !== undefined && modeAsks(this.engineMode))
    );
  }

  /**
   * Whether a rule Station repeated is the only reason the engine asks, so
   * the call can be answered as it would be had the repository no rule.
   *
   * Only for MCP tools and WebFetch, whose ordinary ask carries no reason
   * (file edits: see {@link planHeldRules}). For a shell command the engine
   * reports the rule INSTEAD of a safety check, a path outside the session's folders or a sandbox
   * override (measured on 2.1.346), so nothing shows the rule was the only
   * reason and the call stays a rule-forced ask. The engine also names the
   * flag settings when the person wrote the same ask rule, so its live rule
   * list decides whose rules there are.
   */
  async isOnlyReason(
    call: { toolName: string; askReason?: string; ruleSource?: string },
    { heldAsks }: ClaudeCallDecision,
    listRules: () => Promise<unknown>,
  ): Promise<boolean> {
    if (
      call.askReason !== 'rule' ||
      call.ruleSource !== 'flagSettings' ||
      !(call.toolName.startsWith('mcp__') || call.toolName === 'WebFetch')
    )
      return false;
    if (heldAsks.length === 0) return false;
    try {
      const state = await withDeadline(listRules(), this.options.timeoutMs);
      return !askRuleReaches(state, call.toolName, heldAsks);
    } catch {
      return false;
    }
  }

  /** Parallel calls take turns, so the last plan the engine has is known. */
  private sync(
    held: HeldFlagSettings,
    apply: (held: HeldFlagSettings) => Promise<void>,
    timeoutMs: number,
  ): Promise<boolean> {
    const wanted = JSON.stringify(held);
    const run = async () => {
      for (const rule of held.ask) this.reliedOn.add(rule);
      if (this.applied === wanted) return true;
      this.applied = undefined;
      try {
        await withDeadline(apply(held), timeoutMs);
        this.applied = wanted;
        return true;
      } catch {
        return false;
      }
    };
    // Calls that want the same thing share one wait: an engine that does not
    // answer costs a batch of them one deadline, not one each.
    if (this.syncing?.wanted === wanted) return this.syncing.done;
    const done = this.queue.then(run, run);
    const syncing = { wanted, done };
    this.syncing = syncing;
    this.queue = done.finally(() => {
      if (this.syncing === syncing) this.syncing = undefined;
    });
    return done;
  }

  /**
   * The files to put to a person before this prompt: only when a held rule
   * can be why the engine asks, and once per content in a session.
   */
  questionsFor(
    toolName: string,
    { held, behind }: ClaudeCallDecision,
    askReason: string | undefined | null,
  ): ClaudeWorkspaceRuleFile[] {
    const byRule =
      askReason === null ||
      askReason === 'rule' ||
      askReason === 'subcommandResults';
    const shell = toolName === 'Bash';
    const files =
      behind ??
      held.filter(
        (file) =>
          (byRule && grantsRules(file)) ||
          (shell && (file.sandboxAutoAllow || file.sandboxWidened)) ||
          // Its starting mode would have answered this one.
          (!file.component &&
            file.mode !== undefined &&
            (shell || EDIT_TOOLS.has(toolName))),
      );
    return this.toPutToAPerson(files);
  }

  /** Those of the files a person was not asked about in this session. */
  toPutToAPerson(
    files: readonly ClaudeWorkspaceRuleFile[],
  ): ClaudeWorkspaceRuleFile[] {
    return this.options.approvals
      .unapproved([...files])
      .filter(
        (file) =>
          !file.unreadable &&
          !this.declined.has(file.digest) &&
          this.isCurrent(file),
      );
  }

  /** Whether the file still holds what the person was shown. */
  isCurrent(file: ClaudeWorkspaceRuleFile): boolean {
    const now = file.component ? this.readComponents() : this.readSettings();
    return now.some((entry) => versionOf(entry) === versionOf(file));
  }

  /** The person said no: the rules stay held, and this session stops asking. */
  decline(file: ClaudeWorkspaceRuleFile): void {
    this.declined.add(file.digest);
  }
}
