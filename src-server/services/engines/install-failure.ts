/**
 * Why an engine installer stopped, read from what it printed.
 *
 * An installer runs in a terminal, so Station has an exit code and a stream of
 * text, nothing structured. The exit code alone says little: a missing program
 * is 127 under a POSIX shell but 1 under PowerShell, which is the shell Station
 * uses on Windows. So the text decides, and the exit code is only reported.
 *
 * When several causes appear, the first one printed wins: later lines are
 * usually its consequence (a missing `curl` makes the shell after the pipe
 * complain too). Output nothing here recognises is `stopped`, never guessed.
 *
 * Three rules keep it from claiming what the text does not say:
 * - Lines are read whole. A bounded tail that starts mid-line drops that
 *   partial line, so the cut-off front of a diagnostic is not read as one.
 * - npm's own `npm warn` lines (`npm WARN` before npm 10) are not causes. Its
 *   rollback prints a cleanup warning (`EPERM`, say) before the error that
 *   actually stopped it, so when the output holds an `npm error` (`npm ERR!`)
 *   line the warnings are set aside.
 * - A program is named only from a closed list. The names in installer output
 *   are text Station does not control, so any other is left out.
 */
import {
  ENGINE_INSTALL_TOOLS,
  type EngineInstallFailure,
  type EngineInstallFailureKind,
  type EngineInstallTool,
} from '@kontourai/station-contracts/acp';

// Escape sequences a terminal adds for colour and cursor moves.
const ANSI =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape byte is the point.
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-B]|\u001b[=>78]/g;
// The tail is all the classifier needs; bounding it bounds the patterns' work.
const MAX_OUTPUT_CHARS = 64 * 1024;

const NODE_TOOLS: ReadonlySet<EngineInstallTool> = new Set([
  'npm',
  'npx',
  'node',
]);
const KNOWN_TOOLS: ReadonlySet<string> = new Set(ENGINE_INSTALL_TOOLS);

/**
 * The listed program a complete diagnostic token names, or nothing. The token
 * is a program name or a path to one, with no `.exe` or script extension, in
 * any case; `nodejs` is Node.js. Anything else is not repeated.
 */
function knownTool(raw: string): EngineInstallTool | undefined {
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? '';
  const name = base.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
  const listed = name === 'nodejs' ? 'node' : name;
  return KNOWN_TOOLS.has(listed) ? (listed as EngineInstallTool) : undefined;
}

const TOOL = String.raw`([A-Za-z0-9._+/\\-]{1,60})`;

/** Patterns that name the program a shell could not find. */
const MISSING_PROGRAM: readonly RegExp[] = [
  // sh, dash, bash: `sh: 1: npm: not found`, `/usr/bin/sh: line 1: npm: command not found`
  new RegExp(
    String.raw`(?:^|\n)[ \t]*-?(?:[\w.-]*/)*(?:ba|da|a|k)?sh:[ \t]*(?:line \d+:|\d+:)?[ \t]*${TOOL}: (?:command )?not found`,
  ),
  // zsh: `zsh:1: command not found: npm`
  new RegExp(String.raw`(?:^|\n)[ \t]*zsh:\d*:? ?command not found: ${TOOL}`),
  // PowerShell: `The term 'npm' is not recognized as the name of a cmdlet`
  new RegExp(
    String.raw`The\s+term\s+'${TOOL}'\s+is\s+not\s+recognized\s+as\s+(?:the|a)\s+name\s+of\s+a\s+cmdlet`,
  ),
  // cmd.exe
  new RegExp(
    String.raw`'${TOOL}'\s+is\s+not\s+recognized\s+as\s+an\s+internal\s+or\s+external\s+command`,
  ),
];

const NETWORK: readonly RegExp[] = [
  /\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH)\b/,
  /network request to .+ failed/i,
  /\bnetwork (?:timeout|error)\b/i,
  /could not resolve host/i,
  /could not resolve proxy/i,
  /failed to connect to /i,
  /connection (?:timed out|refused|reset)/i,
  /\bcurl: \((?:6|7|28|35|52|56)\)/,
  // PowerShell web cmdlets
  /the remote name could not be resolved/i,
  /unable to connect to the remote server/i,
  /a connection attempt failed/i,
  /the operation has timed out/i,
  // A proxy that re-signs traffic breaks the connection the same way.
  /(?:ssl certificate problem|unable_to_get_issuer_cert|self[- ]signed certificate)/i,
];

/**
 * PowerShell refusing to load a `.ps1` because of the execution policy: npm
 * started through `npm.ps1` on a Windows client where scripts are blocked (the
 * default). `about_Execution_Policies` is the help topic its message names;
 * "running scripts is disabled" and "is not digitally signed" both carry it.
 * The program is the one in the `.ps1` path, named only from the closed list.
 */
const SCRIPT_BLOCKED =
  /([A-Za-z0-9._+\\/:-]{1,200})\.ps1\s+cannot\s+be\s+loaded\b[\s\S]{0,300}?about_Execution_Policies/;

const PERMISSIONS: readonly RegExp[] = [
  /\bEACCES\b/,
  /\bEPERM\b/,
  /permission denied/i,
  /operation not permitted/i,
  /access to the path .+ is denied/i,
  /\baccess is denied\b/i,
  /UnauthorizedAccessException/,
];

function firstMatch(
  patterns: readonly RegExp[],
  text: string,
  named = false,
): { index: number; tool?: EngineInstallTool } | undefined {
  let best: { index: number; tool?: EngineInstallTool } | undefined;
  for (const pattern of patterns) {
    const found = pattern.exec(text);
    if (!found || (best && found.index >= best.index)) continue;
    const tool =
      named && found[1] !== undefined ? knownTool(found[1]) : undefined;
    best = { index: found.index, ...(tool ? { tool } : {}) };
  }
  return best;
}

/**
 * Whole lines only. When the text is a tail (`complete: false`) or was cut to
 * the probe bound, its first line may have lost its beginning, so it goes.
 */
function wholeLines(text: string, complete: boolean): string {
  const cut = text.length > MAX_OUTPUT_CHARS;
  const tail = cut ? text.slice(-MAX_OUTPUT_CHARS) : text;
  if (complete && !cut) return tail;
  const newline = tail.indexOf('\n');
  return newline === -1 ? '' : tail.slice(newline + 1);
}

// npm prints `warn` and `error` from version 10 on, and `WARN` and `ERR!` before
// it (Node.js 20 ships npm 9), so both pairs are read.
const NPM_ERROR_LINE = /^npm (?:error|ERR!)(?=\s|$)/m;
const NPM_WARN_LINE = /^npm (?:warn|WARN)(?=\s|$)/;

/** npm's own warnings are not what stopped it, when it printed an error. */
function withoutNpmWarnings(text: string): string {
  if (!NPM_ERROR_LINE.test(text)) return text;
  return text
    .split('\n')
    .filter((line) => !NPM_WARN_LINE.test(line))
    .join('\n');
}

/** The ends of a line that waits for a person, as installers print them. */
const QUESTIONS: readonly RegExp[] = [
  // `Start it now? [y/N]`, `Overwrite (yes/no):`. Not `[1/3]`: that counts steps.
  /(?:\?|[([]y(?:es)?\/n(?:o)?[)\]])\s*:?$/i,
  // winget and PowerShell: `[Y] Yes  [N] No:`
  /\[y\] yes\b.*\[n\] no\b.*$/i,
  // `Press Enter to exit:`, `[sudo] password for fixture:`
  /\b(?:password|passphrase|press|enter|choose|choice|select)\b[^:]{0,60}:$/i,
  // The last line of a menu: its keys, or its way out.
  /\bdo nothing$/i,
  /\besc(?:ape)?\b.{0,12}\b(?:cancel|quit|exit|back)$/i,
  /^[(\s]*[\u25cf\u25cb\u25c9\u25ef]/,
];

/** Whether what an installer printed ends with something only a person answers. */
export function endsWithQuestion(output: string): boolean {
  const last = output
    .slice(-MAX_OUTPUT_CHARS)
    .replace(ANSI, '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  if (!last) return false;
  const line = last.slice(-300);
  return QUESTIONS.some((pattern) => pattern.test(line));
}

/**
 * Why an installer behind a pipe never began, though it ended well: `curl … |
 * bash` ends with bash's 0 when curl got nothing. Only the first line counts.
 * Later lines come from an installer that ran, and it saw no failure in them.
 */
export function downloadFailure(
  output: string,
): EngineInstallFailure | undefined {
  const first = output
    .slice(0, MAX_OUTPUT_CHARS)
    .replace(ANSI, '')
    .split(/[\r\n]+/)
    .find((line) => line.trim());
  const failure = classifyInstallFailure({ exitCode: 0, output: first ?? '' });
  return failure.kind === 'stopped' ? undefined : failure;
}

export function classifyInstallFailure(input: {
  exitCode: number | null;
  output: string;
  /**
   * The output starts where the installer's did. False for a tail of it, whose
   * first line may be missing its beginning. Default: true.
   */
  complete?: boolean;
}): EngineInstallFailure {
  // Stopped by Station, a person or the time limit while it waited: what it
  // printed before that did not stop it.
  if (input.exitCode === null && endsWithQuestion(input.output))
    return { kind: 'needs-answer', exitCode: null };
  const text = withoutNpmWarnings(
    wholeLines(
      input.output.replace(ANSI, '').replace(/\r\n?/g, '\n'),
      input.complete ?? true,
    ),
  );
  const missing = firstMatch(MISSING_PROGRAM, text, true);
  const network = firstMatch(NETWORK, text);
  const permissions = firstMatch(PERMISSIONS, text);
  const blocked = firstMatch([SCRIPT_BLOCKED], text, true);
  const candidates: {
    kind: EngineInstallFailureKind;
    index: number;
    tool?: EngineInstallTool;
  }[] = [];
  if (missing)
    candidates.push({
      kind:
        missing.tool && NODE_TOOLS.has(missing.tool)
          ? 'missing-node'
          : 'missing-tool',
      index: missing.index,
      ...(missing.tool ? { tool: missing.tool } : {}),
    });
  if (blocked)
    candidates.push({
      kind: 'script-blocked',
      index: blocked.index,
      ...(blocked.tool ? { tool: blocked.tool } : {}),
    });
  if (network) candidates.push({ kind: 'network', index: network.index });
  if (permissions)
    candidates.push({ kind: 'permissions', index: permissions.index });
  const cause = candidates.sort((a, b) => a.index - b.index)[0];
  if (cause)
    return {
      kind: cause.kind,
      ...(cause.tool ? { tool: cause.tool } : {}),
      exitCode: input.exitCode,
    };
  // Exit 127 with no readable message is not claimed as a missing program: an
  // installer's own script can return it for other reasons.
  return { kind: 'stopped', exitCode: input.exitCode };
}
