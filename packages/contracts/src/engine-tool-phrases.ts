/**
 * Engine tool calls in plain words, the same for every engine.
 *
 * Station's own tools are worded by `station-tool-phrases`. This module words
 * the two other families a transcript shows:
 *
 * - an engine's built-in tools that name no file, command or query a generic
 *   verb could show (Claude's `TodoWrite`, Codex's `update_plan`, OpenCode's
 *   `todowrite` all read "Updated the plan · 3 of 6 done");
 * - a tool from another MCP server (`mcp__github__create_pull_request`,
 *   `github/create_pull_request`, or a bare name plus `server`), worded from
 *   its own name: server "GitHub", phrase "Created pull request · Fix labels".
 *
 * Phrases read only the call's own arguments. Every argument is model or
 * engine text, so a slot is one line with control and bidirectional-override
 * characters removed, cut by code point.
 */

import { displayLines, displayText, truncateDisplay } from './display-text.js';
import { stationToolOf } from './station-tool-identity.js';

/** How far the call has got, which decides the verb's form. */
export type ToolPhrasePhase = 'done' | 'running' | 'pending';

/**
 * What an engine built-in call does, for a batch's inventory phrase
 * ("updated the plan, fetched 2 pages").
 */
export type EngineToolActivity =
  | 'plan'
  | 'web-fetch'
  | 'web-search'
  | 'skill'
  | 'tool-load'
  | 'question'
  | 'plan-mode'
  | 'subagent'
  | 'background'
  | 'resource'
  | 'image'
  | 'input'
  | 'time'
  | 'script';

export interface EngineToolPhrase {
  readonly text: string;
  readonly activity: EngineToolActivity;
}

type Args = Readonly<Record<string, unknown>>;
type Verbs = readonly [done: string, running: string, pending: string];

const MAX_SLOT_CHARS = 48;

/** One line of untrusted text in its displayed form, cut by code point. */
function slot(value: unknown, max = MAX_SLOT_CHARS): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return `${value}`;
  if (typeof value !== 'string') return undefined;
  const line = displayText(displayLines(value)[0] ?? '');
  return line ? truncateDisplay(line, max) : undefined;
}

const quoted = (value: string | undefined) =>
  value === undefined ? undefined : `“${value}”`;

function record(value: unknown): Args {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Args)
    : {};
}

function firstSlot(args: Args, keys: readonly string[]) {
  for (const key of keys) {
    const value = slot(args[key]);
    if (value) return value;
  }
  return undefined;
}

/** A URL's host, or nothing: the path and query can carry tokens. */
function host(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /https?:\/\/[^\s"'<>]+/iu.exec(value);
  if (!match) return undefined;
  try {
    const name = new URL(match[0]).hostname.replace(/^www\./u, '');
    return slot(name);
  } catch {
    return undefined;
  }
}

function verbForm(verbs: Verbs, phase: ToolPhrasePhase) {
  return phase === 'done'
    ? verbs[0]
    : phase === 'running'
      ? verbs[1]
      : verbs[2];
}

/** "3 of 6 done" from a todo list (`todos`) or a Codex plan (`plan`). */
function planProgress(args: Args): string | undefined {
  const items = Array.isArray(args.todos)
    ? args.todos
    : Array.isArray(args.plan)
      ? args.plan
      : undefined;
  if (!items || items.length === 0) return undefined;
  const done = items.filter(
    (item) =>
      record(item).status === 'completed' || record(item).status === 'done',
  ).length;
  return `${done} of ${items.length} done`;
}

/** Tool names from `select:Read,Edit` (Claude's ToolSearch direct load). */
function selectedTools(args: Args): string[] | undefined {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query.startsWith('select:')) return undefined;
  const names = query
    .slice('select:'.length)
    .split(',')
    .map((name) => slot(name.trim().replace(/^mcp__.+?__/u, ''), 32))
    .filter((name): name is string => Boolean(name));
  return names.length > 0 ? names : undefined;
}

function firstQuestion(args: Args): string | undefined {
  if (Array.isArray(args.questions)) {
    const question = slot(record(args.questions[0]).question);
    if (question) return question;
  }
  return firstSlot(args, ['question', 'prompt']);
}

interface EngineEntry {
  readonly activity: EngineToolActivity;
  readonly phrase: (phase: ToolPhrasePhase, args: Args) => string;
  /** When present, the entry words only calls it returns true for; any other
   * call keeps the generic wording ("Used http request"). */
  readonly applies?: (args: Args) => boolean;
}

const fixed =
  (verbs: Verbs, object: string) =>
  (phase: ToolPhrasePhase): string =>
    `${verbForm(verbs, phase)} ${object}`;

const PLAN: EngineEntry = {
  activity: 'plan',
  phrase: (phase, args) => {
    const base = fixed(['Updated', 'Updating', 'Update'], 'the plan')(phase);
    const progress = planProgress(args);
    return progress ? `${base} · ${progress}` : base;
  },
};

const WEB_FETCH: EngineEntry = {
  activity: 'web-fetch',
  phrase: (phase, args) => {
    const verb = verbForm(['Fetched', 'Fetching', 'Fetch'], phase);
    const site = host(args.url) ?? host(args.uri) ?? host(args.prompt);
    return site ? `${verb} ${site}` : `${verb} a web page`;
  },
};

const WEB_SEARCH: EngineEntry = {
  activity: 'web-search',
  phrase: (phase, args) => {
    const verb = verbForm(['Searched', 'Searching', 'Search'], phase);
    const query = quoted(firstSlot(args, ['query', 'q', 'search']));
    return query ? `${verb} the web for ${query}` : `${verb} the web`;
  },
};

const SKILL: EngineEntry = {
  activity: 'skill',
  phrase: (phase, args) => {
    const verb = verbForm(['Used', 'Using', 'Use'], phase);
    const name = quoted(firstSlot(args, ['skill', 'name', 'command']));
    return name ? `${verb} skill ${name}` : `${verb} a skill`;
  },
};

const TOOL_LOAD: EngineEntry = {
  activity: 'tool-load',
  phrase: (phase, args) => {
    const selected = selectedTools(args);
    if (selected) {
      const verb = verbForm(['Loaded', 'Loading', 'Load'], phase);
      const noun = selected.length === 1 ? 'tool' : 'tools';
      return `${verb} ${noun} ${selected.join(', ')}`;
    }
    const verb = verbForm(['Searched', 'Searching', 'Search'], phase);
    const query = quoted(slot(args.query));
    return query ? `${verb} available tools for ${query}` : `${verb} tools`;
  },
};

const QUESTION: EngineEntry = {
  activity: 'question',
  phrase: (phase, args) => {
    const verb = verbForm(['Asked', 'Asking', 'Ask'], phase);
    const question = quoted(firstQuestion(args));
    return question ? `${verb} ${question}` : `${verb} a question`;
  },
};

const SUBAGENT: EngineEntry = {
  activity: 'subagent',
  phrase: (phase, args) => {
    const verb = verbForm(['Started', 'Starting', 'Start'], phase);
    const name = quoted(
      firstSlot(args, ['description', 'subagent_type', 'agent_type', 'name']),
    );
    return name ? `${verb} subagent ${name}` : `${verb} a subagent`;
  },
};

const entry = (
  activity: EngineToolActivity,
  verbs: Verbs,
  object: string,
): EngineEntry => ({ activity, phrase: fixed(verbs, object) });

/** "a to-do" or the to-do's own subject, quoted. Station's "Task" is a
 * product noun, so these never say "task". */
const todo = (args: Args) => quoted(slot(args.subject)) ?? 'a to-do';

/** Claude Code's to-do list tools (TaskCreate/TaskUpdate/TaskList/TaskGet). */
const TODO_CREATE: EngineEntry = {
  activity: 'plan',
  phrase: (phase, args) =>
    `${verbForm(['Added', 'Adding', 'Add'], phase)} ${todo(args)}`,
};
const TODO_UPDATE: EngineEntry = {
  activity: 'plan',
  phrase: (phase, args) => {
    const verbs: Verbs =
      args.status === 'completed'
        ? ['Completed', 'Completing', 'Complete']
        : args.status === 'deleted'
          ? ['Removed', 'Removing', 'Remove']
          : args.status === 'in_progress'
            ? ['Started', 'Starting', 'Start']
            : ['Updated', 'Updating', 'Update'];
    return `${verbForm(verbs, phase)} ${todo(args)}`;
  },
};

const BACKGROUND_OUTPUT = entry(
  'background',
  ['Checked', 'Checking', 'Check'],
  'background output',
);
const BACKGROUND_STOP = entry(
  'background',
  ['Stopped', 'Stopping', 'Stop'],
  'a background command',
);

/**
 * Built-in tools by normalized name (lowercase, letters and digits only), as
 * Claude Code, Codex, OpenCode, Gemini, Copilot and Strands report them.
 * Tools whose own name and arguments already read well through the generic
 * verbs (`Read {file_path}`, `Bash {command}`, `Grep {pattern}`, Codex's
 * `apply_patch` and `view_image`) are deliberately absent.
 */
const ENGINE_TOOLS: Readonly<Record<string, EngineEntry>> = {
  todowrite: PLAN,
  updateplan: PLAN,
  todoread: entry('plan', ['Checked', 'Checking', 'Check'], 'the plan'),
  taskcreate: TODO_CREATE,
  taskupdate: TODO_UPDATE,
  tasklist: entry('plan', ['Checked', 'Checking', 'Check'], 'the to-do list'),
  taskget: entry('plan', ['Read', 'Reading', 'Read'], 'a to-do'),
  webfetch: WEB_FETCH,
  // Strands' http_request also sends POST, PUT and DELETE: only a read is a
  // fetch. Anything else keeps the generic wording, never "Fetched".
  httprequest: {
    ...WEB_FETCH,
    applies: (args) => {
      const method =
        typeof args.method === 'string' ? args.method.trim().toUpperCase() : '';
      return method === '' || method === 'GET' || method === 'HEAD';
    },
  },
  websearch: WEB_SEARCH,
  googlewebsearch: WEB_SEARCH,
  skill: SKILL,
  toolsearch: TOOL_LOAD,
  askuserquestion: QUESTION,
  requestuserinput: QUESTION,
  exitplanmode: entry(
    'plan-mode',
    ['Proposed', 'Proposing', 'Propose'],
    'a plan',
  ),
  enterplanmode: entry(
    'plan-mode',
    ['Entered', 'Entering', 'Enter'],
    'plan mode',
  ),
  agent: SUBAGENT,
  task: SUBAGENT,
  spawnagent: SUBAGENT,
  bashoutput: BACKGROUND_OUTPUT,
  taskoutput: BACKGROUND_OUTPUT,
  killshell: BACKGROUND_STOP,
  killbash: BACKGROUND_STOP,
  taskstop: BACKGROUND_STOP,
  monitor: entry(
    'background',
    ['Watched', 'Watching', 'Watch'],
    'a background command',
  ),
  writestdin: entry(
    'input',
    ['Sent', 'Sending', 'Send'],
    'input to a running command',
  ),
  listmcpresources: entry(
    'resource',
    ['Listed', 'Listing', 'List'],
    'resources',
  ),
  listmcpresourcestool: entry(
    'resource',
    ['Listed', 'Listing', 'List'],
    'resources',
  ),
  readmcpresource: {
    activity: 'resource',
    phrase: (phase, args) => {
      const verb = verbForm(['Read', 'Reading', 'Read'], phase);
      const uri = quoted(firstSlot(args, ['uri', 'name']));
      return uri ? `${verb} resource ${uri}` : `${verb} a resource`;
    },
  },
  imagegeneration: entry(
    'image',
    ['Generated', 'Generating', 'Generate'],
    'an image',
  ),
  currenttime: entry('time', ['Checked', 'Checking', 'Check'], 'the time'),
  // OpenCode's code mode: `execute` runs a JavaScript snippet against its
  // tool catalog (`{code}`), which is no shell command. A call with no `code`
  // keeps the generic wording.
  execute: {
    ...entry('script', ['Ran', 'Running', 'Run'], 'a script'),
    applies: (args) => typeof args.code === 'string' && args.code.trim() !== '',
  },
};

function normalizedName(toolName: string): string {
  return toolName.toLowerCase().replace(/[^a-z0-9]/gu, '');
}

/**
 * Whether `toolName` is an engine built-in this module words. Only a bare name
 * qualifies: a tool another MCP server happens to call `task` or `skill` is
 * that server's tool, not the engine's.
 */
export function isEngineBuiltinTool(
  toolName: string | undefined,
  server?: unknown,
): boolean {
  if (typeof toolName !== 'string') return false;
  const name = toolName.trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(name)) return false;
  if (typeof server === 'string' && server.trim()) return false;
  return Object.hasOwn(ENGINE_TOOLS, normalizedName(name));
}

/** An engine built-in call's phrase, or `undefined` when it is not one. */
export function engineToolPhrase(
  toolName: string | undefined,
  phase: ToolPhrasePhase,
  input: { args?: unknown; server?: unknown } = {},
): EngineToolPhrase | undefined {
  if (!isEngineBuiltinTool(toolName, input.server)) return undefined;
  const found = ENGINE_TOOLS[normalizedName(toolName!.trim())]!;
  const args = record(input.args);
  if (found.applies && !found.applies(args)) return undefined;
  return { text: found.phrase(phase, args), activity: found.activity };
}

/** A batch's inventory segment for one activity, per tense. */
export const ENGINE_ACTIVITY_SUMMARY: Readonly<
  Record<
    EngineToolActivity,
    Readonly<Record<'done' | 'pending', (count: number) => string>>
  >
> = {
  plan: {
    done: () => 'Updated the plan',
    pending: (n) => plural(n, 'plan update', 'plan updates'),
  },
  'web-fetch': {
    done: (n) => `Fetched ${plural(n, 'page', 'pages')}`,
    pending: (n) => plural(n, 'page fetch', 'page fetches'),
  },
  'web-search': {
    done: () => 'Searched the web',
    pending: (n) => plural(n, 'web search', 'web searches'),
  },
  skill: {
    done: (n) => `Used ${plural(n, 'skill', 'skills')}`,
    pending: (n) => plural(n, 'skill', 'skills'),
  },
  'tool-load': {
    done: () => 'Loaded tools',
    pending: (n) => plural(n, 'tool lookup', 'tool lookups'),
  },
  question: {
    done: (n) => `Asked ${plural(n, 'question', 'questions')}`,
    pending: (n) => plural(n, 'question', 'questions'),
  },
  'plan-mode': {
    done: () => 'Worked on a plan',
    pending: (n) => plural(n, 'plan step', 'plan steps'),
  },
  subagent: {
    done: (n) => `Started ${plural(n, 'subagent', 'subagents')}`,
    pending: (n) => plural(n, 'subagent', 'subagents'),
  },
  background: {
    done: () => 'Managed background commands',
    pending: (n) =>
      plural(n, 'background command check', 'background command checks'),
  },
  resource: {
    done: (n) => `Read ${plural(n, 'resource', 'resources')}`,
    pending: (n) => plural(n, 'resource read', 'resource reads'),
  },
  image: {
    done: (n) => `Generated ${plural(n, 'image', 'images')}`,
    pending: (n) => plural(n, 'image', 'images'),
  },
  input: {
    done: () => 'Sent input to a command',
    pending: (n) => plural(n, 'input', 'inputs'),
  },
  time: {
    done: () => 'Checked the time',
    pending: (n) => plural(n, 'time check', 'time checks'),
  },
  script: {
    done: (n) => `Ran ${plural(n, 'script', 'scripts')}`,
    pending: (n) => plural(n, 'script', 'scripts'),
  },
};

/** Fixed order for a batch's activity segments: stable, never call order. */
export const ENGINE_ACTIVITY_ORDER: readonly EngineToolActivity[] = [
  'plan',
  'plan-mode',
  'web-search',
  'web-fetch',
  'skill',
  'tool-load',
  'script',
  'subagent',
  'question',
  'background',
  'input',
  'resource',
  'image',
  'time',
];

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------
// Tools from other MCP servers
// ---------------------------------------------------------------------------

/** A tool of another MCP server: which server, and the tool's own name. */
export interface ExternalTool {
  /** The server as the engine named it (`github`, `claude_ai_Linear`). */
  readonly server: string;
  /** The tool's name on that server (`create_pull_request`). */
  readonly tool: string;
}

const SERVER_PART = '[A-Za-z0-9][A-Za-z0-9_-]*';
const TOOL_PART = '[A-Za-z0-9][A-Za-z0-9_-]*';
const QUALIFIED = [
  // Claude Code and Claude Agent SDK.
  new RegExp(`^mcp__(${SERVER_PART}?)__(${TOOL_PART})$`, 'u'),
  // Codex `server/tool` and ACP titles `Tool: server/tool`.
  new RegExp(`^(?:Tool: )?(${SERVER_PART})/(${TOOL_PART})$`, 'u'),
];
const BARE_TOOL = new RegExp(`^${TOOL_PART}$`, 'u');

/**
 * The other-server tool a call is, by its qualified name or a bare name plus
 * the engine's `server` field. Station's own tools are never external.
 */
export function externalToolOf(
  toolName: string | undefined,
  server?: unknown,
): ExternalTool | undefined {
  if (typeof toolName !== 'string') return undefined;
  const name = toolName.trim();
  if (
    !name ||
    stationToolOf(name, typeof server === 'string' ? server : undefined)
  )
    return undefined;
  const mcp = QUALIFIED[0]!.exec(name);
  if (mcp?.[1] && mcp[2]) return { server: mcp[1], tool: mcp[2] };
  // `server/tool` is also how a bare directory path looks (an ACP title such
  // as `src/components`), so the tool half must read as a programmatic name:
  // several words joined by `_`, `-` or camel case.
  const slash = QUALIFIED[1]!.exec(name);
  if (slash?.[1] && slash[2] && /[_-]|[a-z][A-Z]/u.test(slash[2]))
    return { server: slash[1], tool: slash[2] };
  if (typeof server === 'string' && server.trim() && BARE_TOOL.test(name)) {
    return { server: server.trim(), tool: name };
  }
  return undefined;
}

/** Product names whose casing a word split cannot guess. */
const SERVER_NAMES: Readonly<Record<string, string>> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
  hubspot: 'HubSpot',
  pagerduty: 'PagerDuty',
  clickup: 'ClickUp',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
  aws: 'AWS',
  gcp: 'GCP',
  gmail: 'Gmail',
  postgres: 'Postgres',
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  sqlite: 'SQLite',
  mongodb: 'MongoDB',
  openai: 'OpenAI',
  posthog: 'PostHog',
  dbt: 'dbt',
  npm: 'npm',
  context7: 'Context7',
  devtools: 'DevTools',
  'chrome-devtools': 'Chrome DevTools',
};

/**
 * The server as a person would name it: Claude's connector and plugin
 * prefixes removed (`claude_ai_Linear` → "Linear", `plugin_playwright_playwright`
 * → "Playwright"), words split and capitalized (`google-drive` → "Google
 * Drive").
 */
export function externalServerLabel(server: string): string {
  let name = server.trim();
  name = name.replace(/^claude_ai_/u, '');
  const plugin = /^plugin_([^_]+)_/u.exec(name);
  if (plugin?.[1]) name = plugin[1];
  const known = SERVER_NAMES[name.toLowerCase()];
  if (known) return known;
  const words = name
    .split(/[-_.\s]+/u)
    .filter(Boolean)
    .map((word) => {
      const lower = word.toLowerCase();
      if (SERVER_NAMES[lower]) return SERVER_NAMES[lower];
      return word === lower
        ? `${word[0]!.toUpperCase()}${word.slice(1)}`
        : word;
    });
  return slot(words.join(' '), 32) ?? 'Tool server';
}

/** Leading words a tool name uses as its verb, in three forms. */
const VERBS: Readonly<Record<string, Verbs>> = {
  create: ['Created', 'Creating', 'Create'],
  new: ['Created', 'Creating', 'Create'],
  add: ['Added', 'Adding', 'Add'],
  append: ['Added', 'Adding', 'Add'],
  insert: ['Inserted', 'Inserting', 'Insert'],
  get: ['Read', 'Reading', 'Read'],
  fetch: ['Fetched', 'Fetching', 'Fetch'],
  retrieve: ['Read', 'Reading', 'Read'],
  read: ['Read', 'Reading', 'Read'],
  view: ['Viewed', 'Viewing', 'View'],
  show: ['Viewed', 'Viewing', 'View'],
  describe: ['Described', 'Describing', 'Describe'],
  list: ['Listed', 'Listing', 'List'],
  search: ['Searched', 'Searching', 'Search'],
  find: ['Searched', 'Searching', 'Search'],
  query: ['Queried', 'Querying', 'Query'],
  lookup: ['Looked up', 'Looking up', 'Look up'],
  update: ['Updated', 'Updating', 'Update'],
  edit: ['Edited', 'Editing', 'Edit'],
  modify: ['Updated', 'Updating', 'Update'],
  patch: ['Updated', 'Updating', 'Update'],
  set: ['Set', 'Setting', 'Set'],
  delete: ['Deleted', 'Deleting', 'Delete'],
  remove: ['Removed', 'Removing', 'Remove'],
  send: ['Sent', 'Sending', 'Send'],
  post: ['Posted', 'Posting', 'Post'],
  reply: ['Replied', 'Replying', 'Reply'],
  comment: ['Commented on', 'Commenting on', 'Comment on'],
  merge: ['Merged', 'Merging', 'Merge'],
  close: ['Closed', 'Closing', 'Close'],
  open: ['Opened', 'Opening', 'Open'],
  reopen: ['Reopened', 'Reopening', 'Reopen'],
  run: ['Ran', 'Running', 'Run'],
  execute: ['Ran', 'Running', 'Run'],
  start: ['Started', 'Starting', 'Start'],
  stop: ['Stopped', 'Stopping', 'Stop'],
  cancel: ['Canceled', 'Canceling', 'Cancel'],
  navigate: ['Opened', 'Opening', 'Open'],
  click: ['Clicked', 'Clicking', 'Click'],
  type: ['Typed', 'Typing', 'Type'],
  press: ['Pressed', 'Pressing', 'Press'],
  hover: ['Hovered over', 'Hovering over', 'Hover over'],
  select: ['Selected', 'Selecting', 'Select'],
  fill: ['Filled', 'Filling', 'Fill'],
  take: ['Took', 'Taking', 'Take'],
  capture: ['Captured', 'Capturing', 'Capture'],
  upload: ['Uploaded', 'Uploading', 'Upload'],
  download: ['Downloaded', 'Downloading', 'Download'],
  write: ['Wrote', 'Writing', 'Write'],
  move: ['Moved', 'Moving', 'Move'],
  rename: ['Renamed', 'Renaming', 'Rename'],
  copy: ['Copied', 'Copying', 'Copy'],
  assign: ['Assigned', 'Assigning', 'Assign'],
  publish: ['Published', 'Publishing', 'Publish'],
  deploy: ['Deployed', 'Deploying', 'Deploy'],
  install: ['Installed', 'Installing', 'Install'],
  invite: ['Invited', 'Inviting', 'Invite'],
  approve: ['Approved', 'Approving', 'Approve'],
  review: ['Reviewed', 'Reviewing', 'Review'],
  check: ['Checked', 'Checking', 'Check'],
  generate: ['Generated', 'Generating', 'Generate'],
  save: ['Saved', 'Saving', 'Save'],
  schedule: ['Scheduled', 'Scheduling', 'Schedule'],
  scrape: ['Scraped', 'Scraping', 'Scrape'],
  crawl: ['Crawled', 'Crawling', 'Crawl'],
  resolve: ['Resolved', 'Resolving', 'Resolve'],
  archive: ['Archived', 'Archiving', 'Archive'],
  link: ['Linked', 'Linking', 'Link'],
  export: ['Exported', 'Exporting', 'Export'],
  import: ['Imported', 'Importing', 'Import'],
  sync: ['Synced', 'Syncing', 'Sync'],
  evaluate: ['Evaluated', 'Evaluating', 'Evaluate'],
  wait: ['Waited for', 'Waiting for', 'Wait for'],
  analyze: ['Analyzed', 'Analyzing', 'Analyze'],
  summarize: ['Summarized', 'Summarizing', 'Summarize'],
  translate: ['Translated', 'Translating', 'Translate'],
  resize: ['Resized', 'Resizing', 'Resize'],
  drag: ['Dragged', 'Dragging', 'Drag'],
  scroll: ['Scrolled', 'Scrolling', 'Scroll'],
};

const USED: Verbs = ['Used', 'Using', 'Use'];

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(Boolean);
}

/** The call's most telling argument: a title, a number, a query, a site. */
function externalTarget(args: Args): string | undefined {
  const title = firstSlot(args, ['title', 'subject', 'name', 'summary']);
  if (title) return title;
  for (const key of ['number', 'issue_number', 'pull_number', 'pr_number']) {
    const value = args[key];
    if (
      (typeof value === 'number' && Number.isSafeInteger(value)) ||
      (typeof value === 'string' && /^\d{1,10}$/u.test(value))
    )
      return `#${value}`;
  }
  const query = quoted(firstSlot(args, ['query', 'q', 'search', 'pattern']));
  if (query) return query;
  const site = host(args.url) ?? host(args.uri);
  if (site) return site;
  const path = firstSlot(args, ['path', 'file_path', 'filePath', 'filename']);
  if (path)
    return slot(
      path
        .split(/[/\\]+/u)
        .filter(Boolean)
        .at(-1),
    );
  return undefined;
}

/**
 * A tool of another server, worded from its own name: the leading verb in the
 * phase's form, the rest as its object, the call's most telling argument
 * after a middle dot. A name with no known verb keeps "Used" in front.
 */
export function externalToolPhrase(
  tool: ExternalTool,
  phase: ToolPhrasePhase,
  args?: unknown,
  /** The engine's own display name for the tool (Claude connectors send
   * one), used when the name has no verb this module knows. */
  options: { title?: unknown } = {},
): string {
  let parts = words(tool.tool);
  // `browser_navigate`, `linear_create_issue`: a leading noun before the verb.
  if (parts.length > 1 && !VERBS[parts[0]!] && VERBS[parts[1]!]) {
    parts = parts.slice(1);
  }
  const verbs = VERBS[parts[0] ?? ''];
  const object = (verbs ? parts.slice(1) : parts).join(' ');
  const target = externalTarget(record(args));
  // A verb with no object of its own takes the target directly: "Opened
  // example.com", not "Opened · example.com".
  if (verbs && !object)
    return target
      ? `${verbForm(verbs, phase)} ${target}`
      : verbForm(verbs, phase);
  const base = verbs
    ? `${verbForm(verbs, phase)} ${object}`
    : `${verbForm(USED, phase)} ${slot(options.title) ?? (object || 'a tool')}`;
  return target ? `${base} · ${target}` : base;
}

/**
 * The phrase for a tool known only by name (live status lines that carry no
 * arguments): an engine built-in or another server's tool, or `undefined`.
 */
export function toolNamePhrase(
  toolName: string | undefined,
  phase: ToolPhrasePhase,
  server?: unknown,
): string | undefined {
  const builtin = engineToolPhrase(toolName, phase, { server });
  if (builtin) return builtin.text;
  const external = externalToolOf(toolName, server);
  return external ? externalToolPhrase(external, phase) : undefined;
}
