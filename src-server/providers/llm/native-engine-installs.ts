/**
 * Install recipes for the engines Station runs through its own adapters
 * rather than as saved ACP connections: Claude Code and Codex. They have no
 * entry in `builtin-acp-engines.ts` (and must not: an ACP connection may not
 * take a native engine's id, `routes/connections/acp.ts` `nativeEngineIdCollision`),
 * so the install route finds them here.
 *
 * A recipe is the vendor's own install command, reviewed by pull request like
 * the built-in ones. Station runs it in a terminal on the Station computer
 * after the operator confirms the exact text. Windows commands are PowerShell.
 *
 * Claude Code uses Anthropic's native installer (https://code.claude.com/docs/en/setup).
 * On macOS and Linux the vendor's `curl … | bash` is wrapped so a failed
 * download cannot read as success: a pipe hands `bash` an empty script when
 * `curl` fails, and `bash` then exits 0. The script is downloaded to a file,
 * checked to be non-empty, then run, inside a subshell so pasting the text
 * into a terminal never closes that terminal. On Windows the vendor's
 * `irm … | iex` already exits non-zero on a closed port, an HTTP error and an
 * empty body (`native-engine-installs.test.ts` repeats that against a local
 * server).
 *
 * Codex uses npm (https://github.com/openai/codex). On Windows the shim is
 * named, `npm.cmd`, because PowerShell resolves a bare `npm` to `npm.ps1`,
 * which a `Restricted` execution policy (the Windows client default) refuses.
 */
import type { ACPEngineInstallRecipes } from '@kontourai/station-contracts/acp';

export interface NativeEngineInstall {
  /** The engine id; also the program the install puts on the PATH. */
  id: 'claude' | 'codex';
  name: string;
  /** The managed-policy identity the install is checked against. */
  policyEngine: 'claude' | 'codex';
  install: ACPEngineInstallRecipes;
}

const POWERSHELL = 'Run in PowerShell.';
const CLAUDE_DOCS = 'https://code.claude.com/docs/en/setup';
const CODEX_DOCS = 'https://github.com/openai/codex';

const CLAUDE_POSIX =
  '(f="$(mktemp)" && curl -fsSL https://claude.ai/install.sh -o "$f" && test -s "$f" && bash "$f"; s=$?; rm -f "$f"; exit $s)';
const CLAUDE_WINDOWS = 'irm https://claude.ai/install.ps1 | iex';
const CODEX_POSIX = 'npm install -g @openai/codex';
const CODEX_WINDOWS = 'npm.cmd install -g @openai/codex';

export const NATIVE_ENGINE_INSTALLS: readonly NativeEngineInstall[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    policyEngine: 'claude',
    install: {
      darwin: { command: CLAUDE_POSIX, docsUrl: CLAUDE_DOCS },
      linux: { command: CLAUDE_POSIX, docsUrl: CLAUDE_DOCS },
      win32: {
        command: CLAUDE_WINDOWS,
        docsUrl: CLAUDE_DOCS,
        note: POWERSHELL,
      },
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    policyEngine: 'codex',
    install: {
      darwin: {
        command: CODEX_POSIX,
        docsUrl: CODEX_DOCS,
        note: 'Needs Node.js.',
      },
      linux: {
        command: CODEX_POSIX,
        docsUrl: CODEX_DOCS,
        note: 'Needs Node.js.',
      },
      win32: {
        command: CODEX_WINDOWS,
        docsUrl: CODEX_DOCS,
        note: `${POWERSHELL} Needs Node.js.`,
      },
    },
  },
];

export function nativeEngineInstall(
  id: string,
): NativeEngineInstall | undefined {
  return NATIVE_ENGINE_INSTALLS.find((entry) => entry.id === id);
}
