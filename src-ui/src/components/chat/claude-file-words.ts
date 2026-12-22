/**
 * What a Claude permission rule lets happen, in words. The exact rule is
 * always shown beside it, so words that say less than the rule are safe and
 * words that claim more are not: a form this does not know says so.
 */
const MCP_RULE = /^mcp__([^_].*?)(?:__(.+))?$/;
const READS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const UNKNOWN_PATTERN = 'when it matches this pattern';

/** `//abs/**`, `~/x/**`, `src/**`: every file under one folder. */
function folderOf(pattern: string): string | undefined {
  const folder = /^([^*?[\]{}]+)\/\*\*(?:\/\*)?$/.exec(pattern)?.[1];
  return folder?.replace(/^\/\//, '/');
}

function fileRule(verb: 'Read' | 'Change', pattern: string | undefined) {
  if (pattern === undefined) return `${verb} any file`;
  if (pattern === '**' || pattern === './**')
    return `${verb} any file in this project`;
  const folder = folderOf(pattern);
  if (folder) return `${verb} any file in ${folder}`;
  return /[*?[\]{}]/.test(pattern)
    ? `${verb} files that match this pattern`
    : `${verb} ${pattern.replace(/^\/\//, '/')}`;
}

function commandRule(shell: string, pattern: string | undefined): string {
  if (pattern === undefined || pattern === '*' || pattern === ':*')
    return `Run any ${shell} command`;
  const prefix = /^([^*]+?)(?::\*| \*)$/.exec(pattern)?.[1];
  if (prefix) return `Run commands that start with “${prefix}”`;
  return pattern.includes('*')
    ? `Run ${shell} commands that match this pattern`
    : `Run “${pattern}”`;
}

export function claudeRuleWords(rule: string): string {
  const [, tool = '', pattern] =
    /^([^(]+)(?:\(([\s\S]*)\))?$/.exec(rule.trim()) ?? [];
  if (tool === 'Bash') return commandRule('shell', pattern);
  if (tool === 'PowerShell') return commandRule('PowerShell', pattern);
  if (READS.has(tool)) return fileRule('Read', pattern);
  if (EDITS.has(tool)) return fileRule('Change', pattern);
  if (tool === 'WebSearch') return 'Search the web';
  if (tool === 'WebFetch') {
    const domain = pattern && /^domain:(.+)$/.exec(pattern)?.[1];
    if (pattern === undefined) return 'Open any web page';
    return domain
      ? `Open pages on ${domain}`
      : `Open web pages ${UNKNOWN_PATTERN}`;
  }
  const mcp = MCP_RULE.exec(tool);
  if (mcp)
    return !mcp[2] || mcp[2] === '*'
      ? `Use every tool from ${mcp[1]}`
      : `Use ${mcp[2]} from ${mcp[1]}`;
  if (tool === 'Skill' && pattern) return `Load the ${pattern} skill`;
  if ((tool === 'Agent' || tool === 'Task') && pattern)
    return `Start the ${pattern} subagent`;
  if (!tool) return 'Something Station does not recognize';
  return pattern === undefined
    ? `Use ${tool}`
    : `Use ${tool} ${UNKNOWN_PATTERN}`;
}

const MODE_WORDS: Record<string, string> = {
  acceptEdits: 'Change files and run file commands',
  auto: 'Decide by itself which calls to run',
  bypassPermissions: 'Use every tool',
};
export const claudeModeWords = (mode: string): string =>
  MODE_WORDS[mode] ?? 'Use a permission mode Station does not recognize';

export interface ClaudeFileHook {
  event: string;
  /** The hook's tool matcher; empty for every tool. */
  tool: string;
  server?: string;
}

/** The moment a hook answers, for a person. */
export function claudeHookWords({ event, tool }: ClaudeFileHook): string {
  const what =
    !tool || tool === '*'
      ? 'any tool'
      : tool
          .split('|')
          .map((name) => (name === 'Bash' ? 'the shell' : name))
          .join(' or ');
  return event === 'PermissionRequest'
    ? `When Claude asks to use ${what}`
    : `Before Claude uses ${what}`;
}
