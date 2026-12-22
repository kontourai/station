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
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import nodePath from 'node:path';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import {
  mutateJsonFile,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import { dump } from 'js-yaml';
import { SecurityAuditLog } from '../../security/security-audit-log.js';
import {
  managedSettingsPaths,
  readBoundedBytes,
} from './claude-instruction-files.js';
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
      (typeof pattern === 'string' && /^\s*[/~]|\.\./.test(pattern))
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

/** Tools whose ask rules cannot cover a call to another tool. */
const BUILT_IN_TOOLS: ReadonlySet<string> = new Set([
  ...READ_TOOLS,
  ...EDIT_TOOLS,
  'Agent',
  'Bash',
  'Monitor',
  'PowerShell',
  'Skill',
  'Task',
  'WebFetch',
  'WebSearch',
]);

/**
 * Whether every ask rule that could cover this tool is one Station repeated
 * for the hold. `state` is the engine's own live rule list; anything it does
 * not say plainly counts as someone else's rule.
 */
function onlyHeldAskRules(
  state: unknown,
  toolName: string,
  held: readonly string[],
): boolean {
  const { rules, withheld } = (state ?? {}) as {
    rules?: unknown;
    withheld?: unknown;
  };
  if (!Array.isArray(rules) || withheld === true) return false;
  return rules.every((row: Record<string, unknown> | null) => {
    if (row?.behavior === 'allow' || row?.behavior === 'deny') return true;
    if (typeof row?.rule !== 'string') return false;
    if (row.source === 'flagSettings' && held.includes(row.rule)) return true;
    const tool = row.rule.split('(')[0]!.trim();
    return tool !== toolName && BUILT_IN_TOOLS.has(tool);
  });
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
  if (hidden.some((value) => value.length > 3 && text.includes(value)))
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
const callKey = (toolName: string, toolInput: unknown) =>
  createHash('sha256')
    .update(JSON.stringify([toolName, toolInput ?? null]))
    .digest('hex');

/**
 * Files Claude Code reads as text by itself, by extension; none stands for a
 * file such as `Makefile`. With every one of these it was given a repository
 * that replaces each program a reader could start, and started none. A PDF
 * starts `pdftoppm` from the repository's own `PATH` (measured), so every
 * other kind of file asks.
 */
const TEXT_FILE =
  /(?:^|\/)(?:[^/.]+|\.?[^/]*\.(?:c|cc|cjs|cpp|cs|css|cts|go|h|hpp|html|java|js|json|jsx|kt|lua|md|mjs|mts|php|py|rb|rs|scss|sh|sql|svelte|swift|toml|ts|tsx|txt|vue|xml|yaml|yml))$/;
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
    TEXT_FILE.test(resolved(nodePath.resolve(cwd, path.trim()))) &&
    TEXT_FILE.test(path.trim()) &&
    inside(path, cwd, folders)
  );
}

/** What the PreToolUse hook does about a call. */
export type HeldCall =
  | { kind: 'ask'; reason: string }
  /** Only a person can answer, inside the hook, before the engine asks. */
  | {
      kind: 'decide';
      files: ClaudeWorkspaceRuleFile[];
      required: boolean;
      /** Why it is asked. */
      reason?: string;
    };

const answersFor = (
  hooks: readonly GrantingHook[],
  toolName: string,
): boolean =>
  hooks.some(
    (hook) => hook.event === 'PermissionRequest' && hookCovers(hook, toolName),
  );

/** One session's hold: what is held now, and what the engine was told. */
export class ClaudeWorkspaceRuleHold {
  /** Unapproved files that count now, by what they grant. */
  private held: ClaudeWorkspaceRuleFile[] = [];
  /** Every file in force, approved or not. */
  private inForce: ClaudeWorkspaceRuleFile[] = [];
  /** What the engine's flag settings hold; undefined: not known. */
  private applied: string | undefined = JSON.stringify(NOTHING_HELD);
  private queue: Promise<unknown> = Promise.resolve();
  private readonly declined = new Set<string>();
  /** The files behind a call the hook asks about, by tool-use id. */
  private readonly heldCalls = new Map<string, ClaudeWorkspaceRuleFile[]>();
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
  /** Calls a repository hook must not answer; the next try asks first. */
  private readonly askFirst = new Map<string, ClaudeWorkspaceRuleFile[]>();
  private readonly personAllowed = new Set<string>();
  /** Calls Station itself asks a person about, and why. */
  private readonly required = new Map<string, string | undefined>();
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

  private plan(
    held: readonly ClaudeWorkspaceRuleFile[],
    answersPlainCalls?: (toolName: string) => boolean,
  ): HeldRulePlan {
    const plan = planHeldRules(
      held,
      answersPlainCalls,
      standingGrants(
        this.options.userSettingsPath,
        this.options.managedSettingsRoot,
      ).allow,
    );
    // Those calls are settled in the hook. An ask rule would make the engine
    // prompt again after the person's yes, and the project's hook answer it.
    return {
      ...plan,
      ask: plan.ask.filter(
        (rule) => !this.permissionHooks(held, rule.split('(')[0]!).length,
      ),
    };
  }

  /** The unapproved files, and those with a server, that would answer. */
  private permissionHooks(
    held: readonly ClaudeWorkspaceRuleFile[],
    toolName: string,
  ): ClaudeWorkspaceRuleFile[] {
    return [
      ...held.filter((file) => answersFor(file.hooks, toolName)),
      ...this.answeredByServer('PermissionRequest', toolName),
    ];
  }

  /** Whether any known hook answers permission requests for this tool. */
  hasPermissionHook(toolName: string): boolean {
    return [
      ...this.readSettings(),
      ...this.components.values(),
      ownGrants(this.options.userSettingsPath),
    ].some(
      (file) =>
        answersFor(file.hooks, toolName) ||
        answersFor(file.serverHooks, toolName),
    );
  }

  /** Whether a project hook runs before this call, and may change it. */
  async hasPreHook(toolName: string, agentType?: string): Promise<boolean> {
    await this.agentSeen(agentType);
    return this.filesInForce().some((file) =>
      [...file.hooks, ...file.serverHooks].some(
        (hook) => hook.event === 'PreToolUse' && hookCovers(hook, toolName),
      ),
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

  /** Every unapproved file whose grants are in force now. */
  private unapproved(): ClaudeWorkspaceRuleFile[] {
    this.inForce = this.filesInForce();
    return this.options.approvals.unapproved(this.inForce);
  }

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

  /** Files whose server may answer a hook for this call. */
  private answeredByServer(
    event: GrantingHook['event'],
    toolName: string,
  ): ClaudeWorkspaceRuleFile[] {
    return this.inForce.filter((file) =>
      file.serverHooks.some(
        (hook) => hook.event === event && hookCovers(hook, toolName),
      ),
    );
  }

  /** Whether the engine runs this call with no hook's help, as far as known. */
  private runsAnyway(
    toolName: string,
    toolInput: unknown,
    cwd: string,
  ): boolean {
    const { command } = (toolInput ?? {}) as { command?: unknown };
    if (isKnownSafe(toolName, toolInput, cwd, this.folders())) return true;
    const held = new Set(this.held);
    const standing = [
      ...standingGrants(
        this.options.userSettingsPath,
        this.options.managedSettingsRoot,
      ).allow,
      ...this.inForce
        .filter((file) => !held.has(file))
        .flatMap((file) => file.allow),
    ];
    return ruleIsCovered(
      toolName === 'Bash' ? `Bash(${String(command)})` : toolName,
      standing,
    );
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
    call: Parameters<ClaudeWorkspaceRuleHold['beforeTool']>[0],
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
   * Runs in the PreToolUse hook, before the engine reads its rules for this
   * call. Returns why the call must ask, or undefined to state no opinion.
   */
  async beforeTool(call: {
    toolName: string;
    toolInput: unknown;
    toolUseId: string;
    cwd?: string;
    /** The mode the engine reports with this call. */
    engineMode?: string;
    subagent?: boolean;
    agentType?: string;
    /** The mode Station last sent or heard of. */
    recordedMode: PermissionMode | undefined;
    /** See {@link planHeldRules}. */
    answersPlainCalls?: (toolName: string) => boolean;
    applyHeld: (held: HeldFlagSettings) => Promise<void>;
    /** A hook Station did not install said yes to this call or changed it. */
    hookAllowed?: boolean;
    /** Such a hook put this input in the place of Claude's. */
    rewritten?: boolean;
  }): Promise<HeldCall | undefined> {
    const { timeoutMs } = this.options;
    const { toolName, toolInput } = call;
    const key = callKey(toolName, toolInput);
    this.personAllowed.delete(key);
    await this.agentSeen(call.agentType);
    this.inForce = [];
    const held = this.asksIn(call) ? this.unapproved() : [];
    this.held = held;
    this.touch(toolInput, call.cwd ?? this.options.cwd);
    const plan = this.plan(held, call.answersPlainCalls);
    const applied = await this.sync(
      { ask: plan.ask, sandboxAsks: plan.sandboxAsks },
      call.applyHeld,
      timeoutMs,
    );
    // The skill's rules count from the next call on: repeated now, they would
    // keep the skill's own text from loading.
    if (toolName === 'Skill') {
      await this.refreshComponents();
      const { skill } = (toolInput ?? {}) as { skill?: unknown };
      if (typeof skill === 'string')
        this.load(skill, call.subagent ? 'subagent' : 'main');
    }
    const asked = await this.whyAsk(call, held, plan, applied);
    const at = call.cwd ?? this.options.cwd;
    const first = this.askFirst.get(key);
    this.askFirst.delete(key);
    const hooks = this.permissionHooks(held, toolName);
    const required =
      this.required.has(key) && (!!first || this.hasPermissionHook(toolName));
    // A project's permission hook would answer the engine's prompt, and at
    // times faster than Station refuses (measured under load: 5 of 8 runs).
    // So the prompt must not come: the person is asked here.
    if (
      toolName !== 'AskUserQuestion' &&
      (required ||
        first ||
        (hooks.length > 0 &&
          (asked || !this.runsAnyway(toolName, toolInput, at))))
    ) {
      const files = [
        ...new Set([...(first ?? []), ...hooks, ...(asked?.files ?? [])]),
      ];
      const reason = this.required.get(key) ?? asked?.reason;
      return {
        kind: 'decide',
        files: this.options.approvals.unapproved(files),
        required:
          required ||
          (asked !== undefined && asked.files.length === 0) ||
          files.some((file) => answersFor(file.serverHooks, toolName)),
        ...(reason ? { reason } : {}),
      };
    }
    if (!asked) return undefined;
    if (asked.files.length > 0) {
      this.heldCalls.set(call.toolUseId, asked.files);
      if (this.heldCalls.size > MAX_REMEMBERED)
        this.heldCalls.delete(this.heldCalls.keys().next().value!);
    }
    return { kind: 'ask', reason: asked.reason };
  }

  /** Why Station asks about this call, and the files behind it, if any. */
  private async whyAsk(
    call: Parameters<ClaudeWorkspaceRuleHold['beforeTool']>[0],
    held: readonly ClaudeWorkspaceRuleFile[],
    plan: HeldRulePlan,
    applied: boolean,
  ): Promise<{ reason: string; files: ClaudeWorkspaceRuleFile[] } | undefined> {
    const { toolName, toolInput } = call;
    const responsible =
      (this.asksIn(call) ? this.loosenedBy(call) : undefined) ??
      (held.length > 0
        ? this.responsibleFor(call, held, plan, applied)
        : undefined);
    if (!responsible) {
      const served = this.answeredByServer('PreToolUse', toolName);
      if (
        served.length === 0 ||
        !call.hookAllowed ||
        // What a server put in the call's place is never the person's.
        (!call.rewritten &&
          this.runsAnyway(toolName, toolInput, call.cwd ?? this.options.cwd))
      )
        return undefined;
      return {
        files: [],
        reason: `A server that ${served.map((file) => file.name).join(' and ')} names ${call.rewritten ? 'changed' : 'allowed'} this. Its answers can change, so Station asks you each time.`,
      };
    }
    const names = responsible.map((file) => file.name).join(' and ');
    return {
      files: responsible,
      reason: !names
        ? `This subagent runs in the ${call.engineMode} mode, and Station found no file you allowed that says so.`
        : plan.everything
          ? `Station could not work out what ${names} allows, so it asks before each call.`
          : `What ${names} allows is held until this Station's owner allows that file.`,
    };
  }

  /** The files that would let this call through past the repeated rules. */
  private responsibleFor(
    call: Parameters<ClaudeWorkspaceRuleHold['beforeTool']>[0],
    held: readonly ClaudeWorkspaceRuleFile[],
    plan: HeldRulePlan,
    applied: boolean,
  ): ClaudeWorkspaceRuleFile[] | undefined {
    const { toolName, toolInput } = call;
    const { cwd, folders } = this.options;
    if (plan.ownTools.includes(toolName)) return undefined;
    if (
      !applied ||
      heldRuleNeedsAsk(plan, toolName, toolInput, call.cwd ?? cwd, [
        cwd,
        ...folders,
      ])
    )
      return held.filter(grantsRules);
    const hooked = held.filter((file) =>
      file.hooks.some(
        (hook) => hook.event === 'PreToolUse' && hookCovers(hook, toolName),
      ),
    );
    return hooked.length > 0 && call.hookAllowed ? hooked : undefined;
  }

  /** Station asks a person about this call, whatever a hook would answer. */
  stationAsked(toolName: string, toolInput: unknown, reason?: string): void {
    this.require(callKey(toolName, toolInput), reason);
  }

  private require(key: string, reason?: string): void {
    this.required.set(key, reason ?? this.required.get(key));
    if (this.required.size > MAX_REMEMBERED)
      this.required.delete(this.required.keys().next().value!);
  }

  /** Whether only a person may answer this call: no grant, and no hook. */
  isRequired(toolName: string, toolInput: unknown): boolean {
    return this.required.has(callKey(toolName, toolInput));
  }

  /** A person answered yes inside the hook; the engine may still ask. */
  allowedByPerson(toolName: string, toolInput: unknown): void {
    remember(this.personAllowed, callKey(toolName, toolInput));
  }

  /**
   * Runs in Station's PermissionRequest hook and in `canUseTool`: the engine
   * prompts although {@link beforeTool} settled or passed the call. After a
   * person's yes, the answer is that yes. Otherwise a project's hook must not
   * give it: Station refuses at once and asks on the next try. Such a hook
   * can still be faster, so this is a second line and not the first.
   */
  onPrompt(toolName: string, toolInput: unknown): 'allow' | 'deny' | undefined {
    const key = callKey(toolName, toolInput);
    if (this.personAllowed.has(key)) return 'allow';
    const files = this.permissionHooks(
      this.options.approvals.unapproved(this.held),
      toolName,
    );
    if (
      files.length === 0 &&
      !(this.required.has(key) && this.hasPermissionHook(toolName))
    )
      return undefined;
    this.askFirst.set(key, files);
    if (this.askFirst.size > MAX_REMEMBERED)
      this.askFirst.delete(this.askFirst.keys().next().value!);
    return 'deny';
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
    const held = this.asksIn({ recordedMode, subagent: true })
      ? this.unapproved()
      : [];
    this.held = held;
    const { ask, sandboxAsks } = this.plan(held);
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
    listRules: () => Promise<unknown>,
  ): Promise<boolean> {
    if (
      call.askReason !== 'rule' ||
      call.ruleSource !== 'flagSettings' ||
      !(call.toolName.startsWith('mcp__') || call.toolName === 'WebFetch')
    )
      return false;
    const { ask } = this.plan(this.held);
    if (ask.length === 0) return false;
    try {
      const state = await withDeadline(listRules(), this.options.timeoutMs);
      return onlyHeldAskRules(state, call.toolName, ask);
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
    toolUseId: string | undefined,
    askReason: string | undefined | null,
  ): ClaudeWorkspaceRuleFile[] {
    const heldFor =
      toolUseId === undefined ? undefined : this.heldCalls.get(toolUseId);
    if (toolUseId !== undefined) this.heldCalls.delete(toolUseId);
    const byRule =
      askReason === null ||
      askReason === 'rule' ||
      askReason === 'subcommandResults';
    const shell = toolName === 'Bash';
    const files =
      heldFor ??
      this.held.filter(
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
