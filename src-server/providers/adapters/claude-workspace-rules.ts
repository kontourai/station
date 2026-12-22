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
import { SecurityAuditLog } from '../../security/security-audit-log.js';
import { readBoundedBytes } from './claude-instruction-files.js';

const MAX_SETTINGS_BYTES = 1024 * 1024;
const MAX_APPROVALS = 512;

export interface ClaudeWorkspaceRuleFile {
  path: string;
  /** The file as a person names it, relative to its project. */
  name: string;
  /** The project the approval belongs to; a git worktree shares its repo's. */
  project: string;
  /** SHA-256 of the file's exact bytes. */
  digest: string;
  /** `permissions.allow` as written, less what the person's own file has. */
  allow: string[];
  /** `permissions.additionalDirectories`: folders whose files may be read. */
  directories: string[];
  /** `sandbox.autoAllowBashIfSandboxed`: sandboxed Bash runs unasked. */
  sandboxAutoAllow: boolean;
  /** Station could not read it, so what it allows is not known. */
  unreadable?: true;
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
  'allow' | 'directories' | 'sandboxAutoAllow'
>;
const NO_GRANTS: SettingsGrants = {
  allow: [],
  directories: [],
  sandboxAutoAllow: false,
};

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is string => typeof entry === 'string' && !!entry.trim(),
      )
    : [];
}

/** What a settings file lets run unasked, as the engine reads the file. */
function settingsGrants(bytes: Buffer): SettingsGrants {
  const text =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? bytes.toString('utf16le')
      : bytes.toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    // The engine refuses the whole file too (measured), so it grants nothing.
    return NO_GRANTS;
  }
  const settings = parsed as {
    permissions?: { allow?: unknown; additionalDirectories?: unknown };
    sandbox?: { autoAllowBashIfSandboxed?: unknown };
  } | null;
  return {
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

/**
 * Every project and local settings file that lets something run and that the
 * engine could
 * load for a session in `cwd`. The engine reads the project file in `cwd`,
 * and the local file in `cwd` and in the repository's main checkout; all
 * three folders are read for both, so an engine that looks further than
 * the measured ones is still held.
 */
export function readClaudeWorkspaceRuleFiles(
  cwd: string,
  userSettingsPath?: string,
): ClaudeWorkspaceRuleFile[] {
  const start = real(cwd);
  const git = gitCheckout(start);
  // The person's own settings, when the session runs in their home folder.
  const own = userSettingsPath && real(userSettingsPath);
  const mine = ownGrants(own);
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
        allow: written.allow.filter((rule) => !mine.allow.includes(rule)),
        directories: written.directories.filter(
          (folder) => !mine.directories.includes(folder),
        ),
        sandboxAutoAllow: written.sandboxAutoAllow && !mine.sandboxAutoAllow,
      };
      if (
        grants.allow.length === 0 &&
        grants.directories.length === 0 &&
        !grants.sandboxAutoAllow
      )
        continue;
      files.push({
        ...identity,
        ...grants,
        digest: createHash('sha256').update(bytes).digest('hex'),
      });
    }
  return files;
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
  /** A file Station could not read: every call asks. */
  everything: boolean;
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
  editsAnswered = false,
): HeldRulePlan {
  const ask = new Set<string>();
  const directories = files.some((file) => file.directories.length > 0);
  const plan = {
    sandboxAsks: files.some((file) => file.sandboxAutoAllow),
    outsideReads: directories,
    outsideEdits: directories,
    outsideShell: directories,
    shellWrites: false,
    everything: files.some((file) => file.unreadable),
  };
  for (const raw of files.flatMap((file) => file.allow)) {
    const rule = raw.trim();
    // Allows nothing in the engine; as an ask rule it would stop every call.
    if (rule === '*') continue;
    const match = /^([A-Za-z]+)(?:\(([\s\S]*)\))?$/.exec(rule);
    const tool = match?.[1] ?? '';
    const pattern = match?.[2];
    if (EDIT_TOOLS.has(tool) && pattern !== undefined) plan.shellWrites = true;
    if (EDIT_TOOLS.has(tool) && editsAnswered) {
      plan.outsideEdits = true;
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
  const path = resolved(nodePath.resolve(cwd, target));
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
      (typeof pattern === 'string' && /^[/~]|\.\./.test(pattern))
    );
  }
  if (EDIT_TOOLS.has(toolName))
    return (
      plan.outsideEdits &&
      !inside(
        String(input.file_path ?? input.notebook_path ?? ''),
        cwd,
        folders,
      )
    );
  if (toolName === 'PowerShell') return plan.outsideShell || plan.shellWrites;
  if (toolName !== 'Bash') return false;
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
  unapproved(files: ClaudeWorkspaceRuleFile[]): ClaudeWorkspaceRuleFile[] {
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

/** Modes in which the person asked to be asked. Unknown counts as one. */
function modeAsks(mode: string | undefined): boolean {
  return mode === undefined || mode === 'default' || mode === 'plan';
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

const MAX_HELD_CALLS = 256;

export type HeldFlagSettings = Pick<HeldRulePlan, 'ask' | 'sandboxAsks'>;
const NOTHING_HELD: HeldFlagSettings = { ask: [], sandboxAsks: false };

/** One session's hold: what is held now, and what the engine was told. */
export class ClaudeWorkspaceRuleHold {
  private held: ClaudeWorkspaceRuleFile[] = [];
  /** What the engine's flag settings hold; undefined: not known. */
  private applied: string | undefined = JSON.stringify(NOTHING_HELD);
  private queue: Promise<unknown> = Promise.resolve();
  private readonly declined = new Set<string>();
  private readonly heldCalls = new Set<string>();
  /** The mode the engine last ran the main thread in. */
  private engineMode: string | undefined;

  constructor(
    private readonly options: {
      cwd: string;
      userSettingsPath?: string;
      folders: readonly string[];
      approvals: ClaudeWorkspaceRuleApprovals;
      timeoutMs: number;
    },
  ) {}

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
    /** The mode Station last sent or heard of. */
    recordedMode: PermissionMode | undefined;
    /** See {@link planHeldRules}. */
    editsAnswered?: boolean;
    applyHeld: (held: HeldFlagSettings) => Promise<void>;
  }): Promise<string | undefined> {
    const { approvals, cwd, folders, timeoutMs, userSettingsPath } =
      this.options;
    const held = this.asksIn(call)
      ? approvals.unapproved(
          readClaudeWorkspaceRuleFiles(cwd, userSettingsPath),
        )
      : [];
    this.held = held;
    const plan = planHeldRules(held, call.editsAnswered);
    const applied = await this.sync(
      { ask: plan.ask, sandboxAsks: plan.sandboxAsks },
      call.applyHeld,
      timeoutMs,
    );
    if (held.length === 0) return undefined;
    if (
      applied &&
      !heldRuleNeedsAsk(plan, call.toolName, call.toolInput, call.cwd ?? cwd, [
        cwd,
        ...folders,
      ])
    )
      return undefined;
    this.heldCalls.add(call.toolUseId);
    if (this.heldCalls.size > MAX_HELD_CALLS)
      this.heldCalls.delete(this.heldCalls.values().next().value!);
    const names = held.map((file) => file.name).join(' and ');
    return plan.everything
      ? `Station could not read ${names}, so it asks before each call.`
      : `Allow rules in ${names} are held until you approve that file.`;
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
   * (file edits: see {@link planHeldRules}). For a shell command the engine reports the rule INSTEAD
   * of a safety check, a path outside the session's folders or a sandbox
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
    const { ask } = planHeldRules(this.held);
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
    const next = this.queue.then(run, run);
    this.queue = next;
    return next;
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
    const heldCall =
      toolUseId !== undefined && this.heldCalls.delete(toolUseId);
    if (
      !heldCall &&
      askReason !== null &&
      askReason !== 'rule' &&
      askReason !== 'subcommandResults' &&
      !(toolName === 'Bash' && this.held.some((file) => file.sandboxAutoAllow))
    )
      return [];
    return this.options.approvals
      .unapproved(this.held)
      .filter((file) => !file.unreadable && !this.declined.has(file.digest));
  }

  /** Whether the file still holds what the person was shown. */
  isCurrent(file: ClaudeWorkspaceRuleFile): boolean {
    return readClaudeWorkspaceRuleFiles(
      this.options.cwd,
      this.options.userSettingsPath,
    ).some((now) => now.path === file.path && now.digest === file.digest);
  }

  /** The person said no: the rules stay held, and this session stops asking. */
  decline(file: ClaudeWorkspaceRuleFile): void {
    this.declined.add(file.digest);
  }
}
