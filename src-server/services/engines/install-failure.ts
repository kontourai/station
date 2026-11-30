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
 */
import type {
  EngineInstallFailure,
  EngineInstallFailureKind,
} from '@kontourai/station-contracts/acp';

// Escape sequences a terminal adds for colour and cursor moves.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape byte is the point.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
// The tail is all the classifier needs; bounding it bounds the patterns' work.
const MAX_OUTPUT_CHARS = 64 * 1024;

const NODE_TOOLS = new Set(['npm', 'npx', 'node', 'nodejs']);

/** A program name as the shells print it: no path, no `.exe`, lower case. */
function bareToolName(raw: string): string {
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? raw;
  return base.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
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
): { index: number; tool?: string } | undefined {
  let best: { index: number; tool?: string } | undefined;
  for (const pattern of patterns) {
    const found = pattern.exec(text);
    if (found && (!best || found.index < best.index))
      best = {
        index: found.index,
        ...(found[1] !== undefined ? { tool: bareToolName(found[1]) } : {}),
      };
  }
  return best;
}

export function classifyInstallFailure(input: {
  exitCode: number | null;
  output: string;
}): EngineInstallFailure {
  const text = input.output
    .replace(ANSI, '')
    .replace(/\r/g, '')
    .slice(-MAX_OUTPUT_CHARS);
  const missing = firstMatch(MISSING_PROGRAM, text);
  const network = firstMatch(NETWORK, text);
  const permissions = firstMatch(PERMISSIONS, text);
  const candidates: {
    kind: EngineInstallFailureKind;
    index: number;
    tool?: string;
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
