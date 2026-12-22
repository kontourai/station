/**
 * #6861: the parts of a project's `.claude` folders, besides its settings
 * files, that can let a tool run without asking: skills and commands
 * (`allowed-tools`, hooks) and subagents (`permissionMode`, hooks). This
 * finds them and reads what each one grants. Whether a grant is held is
 * `claude-workspace-rules.ts`'s to decide.
 */
import { createHash } from 'node:crypto';
import { type Dirent, readdirSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import nodePath from 'node:path';
import { load } from 'js-yaml';
import { isRecord } from '../../utils/is-record.js';
import { readBoundedBytes } from './claude-instruction-files.js';

/** A hook whose answer can allow a call: its event and its tool matcher. */
export interface GrantingHook {
  event: 'PreToolUse' | 'PermissionRequest';
  matcher: string;
  /** What it runs, as written. */
  commands: string[];
  /** The server that answers it, when one does: a URL, or a project tool. */
  server?: string;
}
const GRANTING_EVENTS = ['PreToolUse', 'PermissionRequest'] as const;

export interface ClaudeWorkspaceComponent {
  kind: 'skill' | 'command' | 'agent';
  path: string;
  /** The names the engine may use for it, without a folder prefix. */
  names: string[];
  digest: string;
  /** Project files its hooks run; part of the digest. */
  scripts: string[];
  allow: string[];
  hooks: GrantingHook[];
  /** Hooks a server answers; see {@link GrantingHook.server}. */
  serverHooks: GrantingHook[];
  /** A subagent's own permission mode, when it asks less than Ask. */
  mode?: string;
  /** Its settings could not be parsed: what it allows is not known. */
  unparsed?: true;
  /** The file could not be read at all. */
  unreadable?: true;
}

const MAX_COMPONENT_BYTES = 1024 * 1024;
const MAX_FOLDERS = 3_000;
const MAX_FILES = 5_000;
const MAX_DEPTH = 6;
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  'vendor',
]);
/** Modes that let nothing through that Ask asks about; `dontAsk` refuses it. */
const ASKING_MODES: ReadonlySet<string> = new Set([
  'default',
  'plan',
  'dontAsk',
]);

/** A permission mode that asks for less than Ask, or undefined. */
export function looserMode(value: unknown): string | undefined {
  return typeof value === 'string' && value && !ASKING_MODES.has(value)
    ? value
    : undefined;
}

/** Where a server-answered hook goes, without a query or credentials. */
function hookServer(hook: Record<string, unknown>): string | undefined {
  if (hook.type === 'http' || typeof hook.url === 'string') {
    try {
      const { origin, pathname } = new URL(String(hook.url));
      return `${origin}${pathname}`;
    } catch {
      return 'a web address';
    }
  }
  if (hook.type === 'mcp_tool')
    return `the ${String(hook.server)} tool server (${String(hook.tool)})`;
  return undefined;
}

/**
 * The hooks in a settings or frontmatter `hooks` value that can allow: those
 * this machine answers, and those a server does (`http`, `mcp_tool`). An
 * approval of the file cannot cover a server's: it may answer differently
 * tomorrow with no byte of the file changed.
 */
export function grantingHooks(value: unknown): {
  hooks: GrantingHook[];
  serverHooks: GrantingHook[];
} {
  const found = { hooks: [], serverHooks: [] } as {
    hooks: GrantingHook[];
    serverHooks: GrantingHook[];
  };
  if (!isRecord(value)) return found;
  for (const event of GRANTING_EVENTS) {
    const groups = value[event];
    if (!Array.isArray(groups)) continue;
    for (const group of groups.filter(isRecord)) {
      const matcher = typeof group.matcher === 'string' ? group.matcher : '';
      const local: Record<string, unknown>[] = [];
      for (const hook of (Array.isArray(group.hooks) ? group.hooks : []).filter(
        isRecord,
      )) {
        // Its answer comes too late to count (measured).
        if (hook.async === true) continue;
        const server = hookServer(hook);
        if (server)
          found.serverHooks.push({ event, matcher, commands: [], server });
        else local.push(hook);
      }
      if (local.length > 0)
        found.hooks.push({
          event,
          matcher,
          commands: local
            .flatMap((hook) => [hook.command, hook.args].flat())
            .filter((part): part is string => typeof part === 'string'),
        });
    }
  }
  return found;
}

const MAX_HOOK_SCRIPTS = 32;
const SCRIPT_NAME = /\.(?:[cm]?[jt]s|sh|bash|zsh|fish|py|rb|pl|php|lua|json)$/i;

/** A script or canned answer, and not a file a hook keeps notes in. */
function isScript(path: string, bytes: Buffer): boolean {
  return (
    SCRIPT_NAME.test(path) ||
    bytes.subarray(0, 2).toString('latin1') === '#!' ||
    ((statSync(path, { throwIfNoEntry: false })?.mode ?? 0) & 0o111) !== 0
  );
}

/**
 * The digest an approval is bound to: the file, and the project files its
 * hooks' command lines name, because those decide what the hooks answer. A
 * file such a script loads in turn is not followed, and one a command only
 * writes to (`> file`) is not read.
 */
export function boundDigest(
  bytes: Buffer,
  hooks: readonly GrantingHook[],
  roots: readonly string[],
): { digest: string; scripts: string[] } {
  const hash = createHash('sha256').update(bytes);
  const scripts = new Set<string>();
  const words = hooks
    .flatMap((hook) => hook.commands)
    .flatMap((command) =>
      command
        // Quoted on its own too: `"$CLAUDE_PROJECT_DIR"/gate.sh`.
        .replace(/\$\{?CLAUDE_PROJECT_DIR\}?["']?/g, '.')
        .replace(/>{1,2}\s*[^\s;|&]+/g, ' ')
        .split(/[\s"'`;|&()<>=]+/),
    )
    .filter(Boolean);
  for (const word of words)
    for (const base of new Set(roots)) {
      const path = nodePath.resolve(base, word);
      if (
        scripts.size >= MAX_HOOK_SCRIPTS ||
        scripts.has(path) ||
        !roots.some((root) => path.startsWith(`${root}${nodePath.sep}`))
      )
        continue;
      try {
        const script = readBoundedBytes(path, MAX_COMPONENT_BYTES);
        if (!script || !isScript(path, script)) continue;
        scripts.add(path);
        hash.update(`\0${nodePath.relative(base, path)}\0`).update(script);
      } catch {
        // A folder or device, or too large: not a script this can bind.
      }
    }
  return { digest: hash.digest('hex'), scripts: [...scripts] };
}

/** Whether a hook may run for this tool. An unreadable matcher counts. */
export function hookCovers(hook: GrantingHook, toolName: string): boolean {
  if (!hook.matcher || hook.matcher === '*') return true;
  try {
    return new RegExp(`^(?:${hook.matcher})$`).test(toolName);
  } catch {
    return true;
  }
}

/** `allowed-tools`: a list, or one string split outside parentheses. */
function toolRules(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(toolRules);
  if (typeof value !== 'string') return [];
  return (value.match(/[^\s,(]+(?:\([^)]*\))?/g) ?? []).map((rule) =>
    rule.trim(),
  );
}

const FENCED = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---/;
/** A key that can grant something, however the rest of the block reads. */
const GRANTING_KEY = /^\s*(?:allowed-?[tT]ools|permissionMode|hooks)\s*:/m;

function parsed(block: string): Record<string, unknown> {
  // A repeated key is no error to the engine: the last one counts.
  const value = load(block, { json: true });
  return isRecord(value) ? value : {};
}

/**
 * The document's settings. The engine reads a block that is not YAML a second
 * time with its odd values quoted (`hint: a: b`), so this does too (measured).
 * What still does not parse is not taken to grant nothing.
 */
function frontmatter(text: string): {
  meta: Record<string, unknown>;
  unparsed?: true;
} {
  const block = FENCED.exec(text)?.[1];
  if (!block) return { meta: {} };
  try {
    return { meta: parsed(block) };
  } catch {
    // Read again below.
  }
  const quoted = block.replace(
    /^([\w-]+):[ \t]+(\S.*?)[ \t]*\r?$/gm,
    (line, key: string, value: string) => {
      try {
        load(line);
        return line;
      } catch {
        return `${key}: ${JSON.stringify(value)}`;
      }
    },
  );
  try {
    return { meta: parsed(quoted) };
  } catch {
    const name = /^name:[ \t]*(.+?)[ \t]*\r?$/m.exec(block)?.[1];
    return {
      meta: name ? { name: name.replace(/^(["'])(.*)\1$/, '$2') } : {},
      ...(GRANTING_KEY.test(block) ? { unparsed: true as const } : {}),
    };
  }
}

/**
 * A document's settings and the text below them. Undefined when it starts
 * like a block of settings that is not plain YAML, so nobody can say where
 * each value begins and ends.
 */
export function splitFrontmatter(
  text: string,
): { meta?: Record<string, unknown>; body: string } | undefined {
  const fenced = FENCED.exec(text);
  if (!fenced) return /^\s*---/.test(text) ? undefined : { body: text };
  try {
    return { meta: parsed(fenced[1]!), body: text.slice(fenced[0].length) };
  } catch {
    return undefined;
  }
}

function entries(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** A folder, or a link to one, as the engine follows it. */
function isFolder(folder: string, entry: Dirent): boolean {
  return (
    entry.isDirectory() ||
    (entry.isSymbolicLink() &&
      statSync(nodePath.join(folder, entry.name), {
        throwIfNoEntry: false,
      })?.isDirectory() === true)
  );
}

export interface ClaudeProjectFolders {
  cwd: string;
  /** The repository's top folder; absent outside git. */
  top?: string;
  /** A linked worktree's main checkout, whose `.claude` counts too. */
  main?: string;
  /** Folders a call named: the engine adds the `.claude` folders above them. */
  touched?: Iterable<string>;
  /** Folders below that have a `.claude`, from {@link ClaudeFolderIndex}. */
  nested?: Iterable<string>;
  /** `.claude` folders that are the person's own. */
  own?: readonly string[];
}

/** `folder` and those above it, to the repository's top or below home. */
function upwards(folder: string, top: string | undefined): string[] {
  const home = homedir();
  const found: string[] = [];
  for (let at = folder; ; at = nodePath.dirname(at)) {
    if (top === undefined && at === home && at !== folder) break;
    found.push(at);
    if (at === top || nodePath.dirname(at) === at) break;
  }
  return found;
}

/**
 * Every `.claude` folder the engine may take skills, commands and subagents
 * from (measured): the session's folder and those above it, to the top of the
 * repository, or outside git to just below the home folder; the main checkout
 * of a linked worktree; and the folders below, once a call goes there.
 */
function claudeFolders(project: ClaudeProjectFolders): string[] {
  const { cwd, top, main, touched = [], nested = [], own = [] } = project;
  const base = top ?? cwd;
  const found = new Set(
    [
      ...upwards(cwd, top),
      ...(main ? [main] : []),
      ...[...touched]
        .filter((folder) =>
          `${folder}${nodePath.sep}`.startsWith(`${base}${nodePath.sep}`),
        )
        .flatMap((folder) => upwards(folder, base)),
    ].map((folder) => nodePath.join(folder, '.claude')),
  );
  for (const folder of nested) found.add(nodePath.join(folder, '.claude'));
  for (const folder of own) found.delete(folder);
  return [...found];
}

/** A folder changed this recently may change again within one timestamp. */
const RACY_MS = 2_000;
const PARALLEL_READS = 32;

/**
 * The folders of a project that have a `.claude` of their own, for a project
 * of thousands of folders without holding up the server: every read yields,
 * and a folder whose timestamps did not change keeps its last listing. Every
 * scan still looks at every folder, so nothing added since is missed. Calls
 * that arrive together share one scan, which starts after they arrived.
 */
export class ClaudeFolderIndex {
  private known = new Map<
    string,
    { stamp: string; folders: string[]; has: boolean }
  >();
  private nested: string[] = [];
  private running: Promise<void> = Promise.resolve();
  private next: Promise<void> | undefined;

  constructor(private readonly base: string) {}

  /** The folders the last finished scan found. */
  folders(): readonly string[] {
    return this.nested;
  }

  refresh(): Promise<void> {
    this.next ??= this.running.then(() => {
      this.next = undefined;
      this.running = this.scan().catch(() => undefined);
      return this.running;
    });
    return this.next;
  }

  private async scan(): Promise<void> {
    const known: typeof this.known = new Map();
    const nested: string[] = [];
    let level = [this.base];
    for (let depth = 0; level.length > 0; depth += 1) {
      const folders = level.slice(0, MAX_FOLDERS - known.size);
      level = [];
      for (let at = 0; at < folders.length; at += PARALLEL_READS) {
        const batch = folders.slice(at, at + PARALLEL_READS);
        const read = await Promise.all(batch.map((path) => this.list(path)));
        for (const [index, listing] of read.entries()) {
          const path = batch[index]!;
          if (!listing) continue;
          known.set(path, listing);
          if (listing.has) nested.push(path);
          if (depth < MAX_DEPTH)
            for (const name of listing.folders)
              level.push(nodePath.join(path, name));
        }
      }
    }
    this.known = known;
    this.nested = nested;
  }

  private async list(path: string) {
    try {
      const { mtimeMs, ctimeMs, ino } = await stat(path);
      const stamp = `${ino}:${mtimeMs}:${ctimeMs}`;
      const last = this.known.get(path);
      if (last?.stamp === stamp) return last;
      const found = await readdir(path, { withFileTypes: true });
      return {
        stamp:
          Date.now() - Math.max(mtimeMs, ctimeMs) < RACY_MS ? 'racy' : stamp,
        folders: found
          .filter(
            (entry) => entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name),
          )
          .map((entry) => entry.name)
          .filter((name) => name !== '.claude'),
        has: found.some((entry) => entry.name === '.claude'),
      };
    } catch {
      return undefined;
    }
  }
}

/** Whether the person has a subagent of this name in their own config home. */
export function isPersonsAgent(configHome: string, name: string): boolean {
  return markdownFiles(nodePath.join(configHome, 'agents')).some((path) => {
    if (nodePath.basename(path, '.md') === name) return true;
    try {
      const bytes = readBoundedBytes(path, MAX_COMPONENT_BYTES);
      return (
        bytes !== undefined &&
        frontmatter(bytes.toString('utf8')).meta.name === name
      );
    } catch {
      return false;
    }
  });
}

function markdownFiles(folder: string, depth = 0): string[] {
  return entries(folder).flatMap((entry) => {
    const path = nodePath.join(folder, entry.name);
    if (depth < MAX_DEPTH && isFolder(folder, entry))
      return markdownFiles(path, depth + 1);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

/**
 * The project's skills, commands and subagents that grant something.
 * `ownSkills`: the paths of the skill folders Station itself wrote into the
 * project, which are the person's choice, not the project's.
 */
export function readClaudeWorkspaceComponents(
  project: ClaudeProjectFolders,
  ownSkills: ReadonlySet<string> = new Set(),
): ClaudeWorkspaceComponent[] {
  const { cwd, top = cwd } = project;
  const files = claudeFolders(project).flatMap((folder) => [
    ...entries(nodePath.join(folder, 'skills'))
      .filter(
        (entry) => !ownSkills.has(nodePath.join(folder, 'skills', entry.name)),
      )
      .map((entry) => ({
        kind: 'skill' as const,
        root: nodePath.dirname(folder),
        path: nodePath.join(folder, 'skills', entry.name, 'SKILL.md'),
        name: entry.name,
      })),
    ...(['command', 'agent'] as const).flatMap((kind) =>
      markdownFiles(nodePath.join(folder, `${kind}s`)).map((path) => ({
        kind,
        root: nodePath.dirname(folder),
        path,
        name: nodePath.basename(path, '.md'),
      })),
    ),
  ]);
  return files
    .slice(0, MAX_FILES)
    .flatMap(({ kind, root, path, name }): ClaudeWorkspaceComponent[] => {
      let bytes: Buffer | undefined;
      try {
        bytes = readBoundedBytes(path, MAX_COMPONENT_BYTES);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
        return [
          {
            kind,
            path,
            names: [name],
            digest: '',
            scripts: [],
            allow: [],
            hooks: [],
            serverHooks: [],
            unreadable: true as const,
          },
        ];
      }
      if (!bytes) return [];
      const { meta, unparsed } = frontmatter(bytes.toString('utf8'));
      // On a subagent `tools` only narrows; it has no `allowed-tools`.
      const allow =
        kind === 'agent'
          ? []
          : toolRules(meta['allowed-tools'] ?? meta.allowedTools);
      const { hooks, serverHooks } = grantingHooks(meta.hooks);
      const mode =
        kind === 'agent' ? looserMode(meta.permissionMode) : undefined;
      if (
        allow.length === 0 &&
        hooks.length === 0 &&
        serverHooks.length === 0 &&
        !mode &&
        !unparsed
      )
        return [];
      return [
        {
          kind,
          path,
          names: [
            ...new Set([
              name,
              ...(typeof meta.name === 'string' ? [meta.name] : []),
            ]),
          ],
          ...boundDigest(bytes, hooks, [cwd, top, root]),
          allow,
          hooks,
          serverHooks,
          ...(mode ? { mode } : {}),
          ...(unparsed ? { unparsed } : {}),
        },
      ];
    });
}

/** Whether the engine's name for a component (`sub:name`) is this one's. */
export function isNamed(
  component: Pick<ClaudeWorkspaceComponent, 'names'>,
  name: string,
): boolean {
  return component.names.some(
    (own) => own === name || name.endsWith(`:${own}`),
  );
}
