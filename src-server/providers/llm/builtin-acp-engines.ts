/**
 * Built-in engine catalogue: the local-command engines Station knows how to
 * launch, with what onboarding needs to install and describe each one.
 * Install recipes are copied from each vendor's own install docs. Detection
 * never runs them; only the Station operator can, after reviewing the exact
 * command (see the engine setup routes). Windows commands are PowerShell.
 * `homepageUrl` is data only, not yet applied.
 *
 * `auth.statusCommand` is set only where the vendor's source or docs, or a
 * recorded run of the vendor's release, pin what the command prints signed
 * in and signed out (2026-10-21 review; Antigravity recorded 2026-11-13);
 * everywhere else sign-in stays unchecked rather than guessed.
 */

/** Anthropic's statement on subscription logins in other tools. */
const ANTHROPIC_SUBSCRIPTION_TERMS =
  'https://code.claude.com/docs/en/legal-and-compliance';

import type { ACPConnectionRegistryEntry } from '@kontourai/station-contracts/acp';
import {
  MANAGED_RUNTIME_SCRIPT_TOKEN,
  managedRuntimeCommand,
} from '@kontourai/station-contracts/managed-engine-install';
import { KAS_INSTALL_ID } from '../../services/engines/managed-install-pins.js';

type BuiltinEngine = Omit<
  ACPConnectionRegistryEntry,
  'detected' | 'installed' | 'installedSource' | 'source' | 'hostInstall'
>;

const POWERSHELL = 'Run in PowerShell.';

const KIRO_CLI_INSTALL: BuiltinEngine['install'] = {
  darwin: {
    command: 'curl -fsSL https://cli.kiro.dev/install | bash',
    docsUrl: 'https://kiro.dev/docs/getting-started/installation/',
  },
  linux: {
    command: 'curl -fsSL https://cli.kiro.dev/install | bash',
    docsUrl: 'https://kiro.dev/docs/getting-started/installation/',
  },
  win32: {
    command: "irm 'https://cli.kiro.dev/install.ps1' | iex",
    docsUrl: 'https://kiro.dev/docs/getting-started/installation/',
    note: POWERSHELL,
  },
};

/** Names Station to kiro-cli (its telemetry and client-specific behaviour). */
const KIRO_CLI_LAUNCH_ENV = { KIRO_CLI_CLIENT_APPLICATION: 'station' };

const KIRO_CLI_AUTH: BuiltinEngine['auth'] = {
  // Strings present in the kiro-cli binary and in the open-source
  // Amazon Q CLI it grew from (crates/chat-cli/src/cli/user.rs). Other
  // output (a login kind that code does not print) stays unknown.
  statusCommand: ['kiro-cli', 'whoami'],
  terminalAccount: {
    scope: 'Kiro CLI',
    signOut: {
      id: 'station:cli-sign-out',
      name: 'Sign out',
      args: ['logout'],
      helpArgs: ['--help'],
      requiredHelpText: 'logout',
    },
    signInMethods: [
      {
        id: 'station:google-sign-in',
        name: 'Sign in with Google',
        args: ['login', '--social', 'google', '--use-device-flow'],
        helpArgs: ['login', '--help'],
        requiredHelpText: '--social',
      },
      {
        id: 'station:github-sign-in',
        name: 'Sign in with GitHub',
        args: ['login', '--social', 'github', '--use-device-flow'],
        helpArgs: ['login', '--help'],
        requiredHelpText: '--social',
      },
    ],
  },
  terminalLogin: {
    id: 'station:device-login',
    name: 'Sign in from this device',
    args: ['login', '--use-device-flow'],
    helpArgs: ['login', '--help'],
    requiredHelpText: '--use-device-flow',
  },
  statusRule: {
    signedOutText: ['Not logged in'],
    signedInText: ['Logged in with'],
  },
  signInHint: 'Run kiro-cli login on the computer Station runs on.',
  credentialEnvVars: ['KIRO_API_KEY'],
};

export const BUILTIN_ACP_ENGINES: readonly BuiltinEngine[] = [
  {
    id: 'kiro',
    name: 'Kiro CLI',
    description: "Kiro's coding agent, run from its kiro-cli command.",
    command: 'kiro-cli',
    // The id predates the KAS entries below; a saved `kiro` connection keeps
    // its own arguments. Pin v2 here so changes to the CLI default do not
    // switch engines for new connections using this entry.
    args: ['acp', '--agent-engine', 'v2'],
    icon: 'brand:kiro',
    tags: ['acp', 'kiro'],
    homepageUrl: 'https://kiro.dev/docs/cli/',
    install: KIRO_CLI_INSTALL,
    launchEnv: KIRO_CLI_LAUNCH_ENV,
    auth: KIRO_CLI_AUTH,
  },
  {
    id: 'kiro-kas',
    name: 'Kiro (KAS)',
    description:
      "Kiro's agent service (KAS), run through kiro-cli, which keeps its own sign-in.",
    command: 'kiro-cli',
    // `--auth-method cli`: kiro-cli answers the agent service's token
    // requests from its own login, so Station never handles a Kiro token on
    // this route (kiro-cli 2.35.0, /tmp evidence in the Kiro-parity design).
    args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'],
    icon: 'brand:kiro',
    tags: ['acp', 'kiro'],
    homepageUrl: 'https://kiro.dev/docs/cli/',
    install: KIRO_CLI_INSTALL,
    launchEnv: KIRO_CLI_LAUNCH_ENV,
    // `kiro-cli whoami` reports kiro-cli's one login, the same one both
    // kiro-cli routes run on, so the same rule reads it.
    auth: KIRO_CLI_AUTH,
  },
  {
    id: 'kiro-kas-bundle',
    name: 'Kiro (KAS, no CLI)',
    description:
      "Kiro's agent service, run from a pinned build Station downloads. Station keeps the Kiro sign-in; no kiro-cli needed.",
    // Not a program on PATH: Station resolves it at launch to the installed
    // runtime and `managedRuntime.argv` (managed-engine-install.ts).
    command: managedRuntimeCommand(KAS_INSTALL_ID),
    args: [],
    icon: 'brand:kiro',
    tags: ['acp', 'kiro'],
    homepageUrl: 'https://kiro.dev/',
    platforms: ['darwin', 'linux', 'win32'],
    managedRuntime: {
      installId: KAS_INSTALL_ID,
      // kirocrew acp/kas_transport.py: the engine delegates its token to the
      // host (`_kiro/auth/getAccessToken`) under `--auth=acp-callback`.
      argv: [
        '--experimental-wasm-modules',
        MANAGED_RUNTIME_SCRIPT_TOKEN,
        '--transport=stdio',
        '--auth=acp-callback',
      ],
    },
    auth: {
      signInHint:
        'Install it, then sign in to Kiro here with AWS Builder ID, IAM Identity Center, or Google or GitHub. Station keeps the credential and gives the engine only a short-lived access token.',
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    description: "Cursor's coding agent, run from its cursor-agent command.",
    // The installer also links a bare `agent`, which other CLIs claim too
    // (xAI's grok installs one), so detection and launch use only this name.
    command: 'cursor-agent',
    args: ['acp'],
    icon: 'C',
    tags: ['acp', 'cursor'],
    homepageUrl: 'https://cursor.com/docs/cli/acp',
    install: {
      darwin: {
        command: 'curl https://cursor.com/install -fsS | bash',
        docsUrl: 'https://cursor.com/docs/cli/installation',
      },
      linux: {
        command: 'curl https://cursor.com/install -fsS | bash',
        docsUrl: 'https://cursor.com/docs/cli/installation',
      },
      win32: {
        command: "irm 'https://cursor.com/install?win32=true' | iex",
        docsUrl: 'https://cursor.com/docs/cli/installation',
        note: POWERSHELL,
      },
    },
    auth: {
      // `status` exits 0 signed in or out; the JSON field is the answer
      // (src/commands/status.ts in the installed cursor-agent bundle).
      statusCommand: ['cursor-agent', 'status', '--format', 'json'],
      statusRule: { signedInJsonField: 'isAuthenticated' },
      signInHint:
        'Run cursor-agent login on the computer Station runs on, or provide a Cursor API key.',
      credentialEnvVars: ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'],
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    description: 'The open-source OpenCode coding agent.',
    command: 'opencode',
    args: ['acp'],
    icon: 'brand:opencode',
    tags: ['acp', 'opencode'],
    homepageUrl: 'https://opencode.ai/docs/',
    install: {
      darwin: {
        command: 'curl -fsSL https://opencode.ai/install | bash',
        docsUrl: 'https://opencode.ai/docs/',
      },
      linux: {
        command: 'curl -fsSL https://opencode.ai/install | bash',
        docsUrl: 'https://opencode.ai/docs/',
      },
      win32: {
        command: 'npm i -g opencode-ai',
        docsUrl: 'https://opencode.ai/docs/',
      },
    },
    auth: {
      // `opencode auth list` exits 0 and lists only some credential sources,
      // so it is not a sign-in check.
      signInHint:
        'Run opencode auth login on the computer Station runs on to add a model provider.',
    },
  },
  {
    id: 'goose',
    name: 'Goose',
    description: 'The open-source Goose agent.',
    command: 'goose',
    args: ['acp'],
    icon: 'G',
    tags: ['acp', 'goose'],
    homepageUrl: 'https://goose-docs.ai/',
    // Goose's keyring lookup can block indefinitely behind a hidden macOS
    // Keychain prompt when nothing is attached to a terminal.
    launchEnv: { GOOSE_DISABLE_KEYRING: '1' },
    install: {
      darwin: {
        command:
          'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
        docsUrl: 'https://goose-docs.ai/docs/getting-started/installation',
      },
      linux: {
        command:
          'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
        docsUrl: 'https://goose-docs.ai/docs/getting-started/installation',
      },
      win32: {
        docsUrl: 'https://goose-docs.ai/docs/getting-started/installation',
        note: 'Download and run the Windows install script from the guide.',
      },
    },
    auth: {
      // `goose info --check` is the only check with a documented exit code,
      // and it sends a real model request, so Station does not run it.
      signInHint:
        'Run goose configure on the computer Station runs on to choose a model provider.',
    },
  },
  {
    id: 'qwen-code',
    name: 'Qwen Code',
    description: "Alibaba's Qwen Code coding agent.",
    command: 'qwen',
    args: ['--acp'],
    icon: 'Q',
    tags: ['acp', 'qwen'],
    homepageUrl: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview',
    install: {
      darwin: {
        command: 'npm i -g @qwen-code/qwen-code',
        docsUrl: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview',
        note: 'Needs Node.js 22 or later.',
      },
      linux: {
        command: 'npm i -g @qwen-code/qwen-code',
        docsUrl: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview',
        note: 'Needs Node.js 22 or later.',
      },
      win32: {
        command: 'npm i -g @qwen-code/qwen-code',
        docsUrl: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview',
        note: 'Needs Node.js 22 or later.',
      },
    },
    auth: {
      signInHint:
        'Start qwen in a terminal and run /auth, or set a provider API key.',
      credentialEnvVars: ['DASHSCOPE_API_KEY', 'OPENAI_API_KEY'],
    },
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    description: "GitHub's Copilot coding agent CLI.",
    command: 'copilot',
    args: ['--acp'],
    icon: 'GH',
    tags: ['acp', 'copilot'],
    homepageUrl: 'https://github.com/features/copilot/cli/',
    install: {
      darwin: {
        command:
          'curl -fsSL https://gh.io/copilot-install | PATH="$HOME/.local/bin:$PATH" bash',
        docsUrl:
          'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
      },
      linux: {
        // The script asks about the shell's profile only when its folder is not
        // on the search path. Station looks there either way.
        command:
          'curl -fsSL https://gh.io/copilot-install | PATH="$HOME/.local/bin:$PATH" bash',
        docsUrl:
          'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
      },
      win32: {
        command:
          'winget install --id GitHub.Copilot --exact --source winget --accept-source-agreements --disable-interactivity',
        docsUrl:
          'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
      },
    },
    auth: {
      signInHint:
        'Run copilot login on the computer Station runs on, or provide a GitHub token.',
      credentialEnvVars: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
    },
  },
  {
    id: 'grok-build',
    name: 'Grok Build',
    description: "xAI's Grok Build coding agent CLI.",
    command: 'grok',
    args: ['agent', 'stdio'],
    icon: 'brand:grok-build',
    tags: ['acp', 'grok'],
    homepageUrl: 'https://docs.x.ai/build/cli/headless-scripting',
    install: {
      darwin: {
        command: 'curl -fsSL https://x.ai/cli/install.sh | bash',
        docsUrl: 'https://docs.x.ai/build/cli/headless-scripting',
      },
      linux: {
        command: 'curl -fsSL https://x.ai/cli/install.sh | bash',
        docsUrl: 'https://docs.x.ai/build/cli/headless-scripting',
      },
      win32: {
        command: 'irm https://x.ai/cli/install.ps1 | iex',
        docsUrl: 'https://docs.x.ai/build/cli/headless-scripting',
        note: POWERSHELL,
      },
    },
    auth: {
      // `grok models` states the sign-in first, exit 0 either way (grok
      // 1.0.77, live: "You are logged in with grok.com." / "You are not
      // authenticated."). Other output stays unknown.
      statusCommand: ['grok', 'models'],
      terminalAccount: {
        scope: 'Grok',
        signOut: {
          id: 'station:cli-sign-out',
          name: 'Sign out',
          args: ['logout'],
          helpArgs: ['--help'],
          requiredHelpText: 'logout',
        },
        signInMethods: [],
      },
      terminalLogin: {
        id: 'station:device-login',
        name: 'Sign in with a device code',
        args: ['login', '--device-auth'],
        helpArgs: ['login', '--help'],
        requiredHelpText: '--device-auth',
      },
      statusRule: {
        signedOutText: ['You are not authenticated'],
        signedInText: ['You are logged in with'],
      },
      signInHint:
        'Run grok login on the computer Station runs on, or provide an xAI API key.',
      credentialEnvVars: ['XAI_API_KEY'],
    },
  },
  {
    id: 'mistral-vibe',
    name: 'Mistral Vibe',
    description: "Mistral's open-source Vibe coding agent.",
    command: 'vibe-acp',
    args: [],
    icon: 'MV',
    tags: ['acp', 'mistral'],
    homepageUrl: 'https://github.com/mistralai/mistral-vibe',
    install: {
      darwin: {
        command: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
        docsUrl: 'https://github.com/mistralai/mistral-vibe',
      },
      linux: {
        command: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
        docsUrl: 'https://github.com/mistralai/mistral-vibe',
      },
      win32: {
        // Brings uv along where it is missing, as the vendor's own script does
        // on the other systems.
        command:
          'if (!(Get-Command uv -ErrorAction SilentlyContinue)) { irm https://astral.sh/uv/install.ps1 | iex }; $env:Path += ";$env:USERPROFILE\\.local\\bin"; uv tool install mistral-vibe',
        docsUrl: 'https://github.com/mistralai/mistral-vibe',
        note: 'Installs uv, the tool Mistral Vibe comes with, if it is missing.',
      },
    },
    auth: {
      signInHint:
        'Run vibe --setup on the computer Station runs on, or provide a Mistral API key.',
      credentialEnvVars: ['MISTRAL_API_KEY'],
    },
  },
  {
    id: 'antigravity',
    name: 'Google Antigravity',
    description: "Google's Antigravity agent, run from its agy command.",
    // Google's ACP guide (antigravity.google/docs/cli/acp) runs `agy acp`.
    // `--process-per-session` is its documented flag for HTTP MCP servers the
    // client supplies; with it, 1.5.8 declares `mcpCapabilities.http`, which
    // Station's own tools need. Station runs one process per session anyway.
    command: 'agy',
    args: ['acp', '--process-per-session'],
    icon: 'brand:antigravity',
    tags: ['acp', 'antigravity', 'google'],
    homepageUrl: 'https://antigravity.google/docs/cli/acp',
    install: {
      darwin: {
        command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        docsUrl: 'https://antigravity.google/docs/getting-started',
      },
      linux: {
        command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        docsUrl: 'https://antigravity.google/docs/getting-started',
      },
      win32: {
        command: 'irm https://antigravity.google/cli/install.ps1 | iex',
        docsUrl: 'https://antigravity.google/docs/getting-started',
        note: POWERSHELL,
      },
    },
    auth: {
      // Recorded from Antigravity CLI 1.5.8 (2026-11-13): signed out, `agy
      // models` exits 1 with "Error: Please sign in to view available
      // models."; signed in it exits 0 and lists the account's models.
      statusCommand: ['agy', 'models'],
      statusRule: {
        signedOutText: ['Please sign in to view available models'],
        exitZeroMeansSignedIn: true,
      },
      signInHint:
        'Run agy on the computer Station runs on and sign in with Google, or run agy acp --login there over SSH.',
      // The `gemini-api-key` sign-in reads it from the engine's environment.
      credentialEnvVars: ['GEMINI_API_KEY'],
    },
    // `agy acp` arrived in Antigravity CLI 1.5.0; 1.4.4 has no such command
    // and never answers (services/acp/__tests__/fixtures/
    // antigravity-1.4.4-acp-help.txt). `agy --version` prints the bare version.
    minimumVersion: {
      versionCommand: ['agy', '--version'],
      minimum: '1.5.0',
      updateHint:
        'Run agy update on the computer Station runs on, then check again.',
    },
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    // Google's 2026-05-19 notice (developers.googleblog.com, "transitioning
    // Gemini CLI to Antigravity CLI"): from 2026-06-18 it serves only paid
    // API keys and Gemini Code Assist Standard or Enterprise.
    description:
      "Google's Gemini CLI. Since June 18, 2026 Google serves it only to paid Gemini API keys and Gemini Code Assist Standard or Enterprise, not to free or Google AI Pro and Ultra accounts.",
    command: 'gemini',
    // `--experimental-acp` still parses but is deprecated in favour of
    // `--acp` (packages/cli/src/config/config.ts, google-gemini/gemini-cli
    // 4ed06ed0dd, v0.68.0).
    args: ['--acp'],
    icon: 'GM',
    tags: ['acp', 'gemini', 'google'],
    homepageUrl: 'https://geminicli.com/docs/',
    install: {
      darwin: {
        command: 'npm install -g @google/gemini-cli',
        docsUrl: 'https://www.geminicli.com/docs/get-started/installation',
        note: 'Needs Node.js 20 or later.',
      },
      linux: {
        command: 'npm install -g @google/gemini-cli',
        docsUrl: 'https://www.geminicli.com/docs/get-started/installation',
        note: 'Needs Node.js 20 or later.',
      },
      win32: {
        command: 'npm install -g @google/gemini-cli',
        docsUrl: 'https://www.geminicli.com/docs/get-started/installation',
        note: 'Needs Node.js 20 or later.',
      },
    },
    auth: {
      signInHint:
        'Sign in with a Google account that has Gemini Code Assist Standard or Enterprise, or provide a paid Gemini API key. Gemini CLI uses its saved sign-in first and the key only when none is saved.',
      // Precedence (packages/cli/src/acp/acpSessionManager.ts, 4ed06ed0dd):
      // `newSession` uses the saved `security.auth.selectedType`, else the
      // key (`GEMINI_API_KEY`, read by packages/core contentGenerator.ts).
      // `loadSession` has no key fallback and asks for authentication when
      // nothing is saved; see acp-reattach-identity.ts for how a key-only
      // reattach is handled. `GOOGLE_API_KEY` is read only for Vertex AI,
      // which also needs GOOGLE_GENAI_USE_VERTEXAI=true, so a key field
      // cannot use it.
      credentialEnvVars: ['GEMINI_API_KEY'],
      // Every advertised method stays offered. The key field does not
      // replace `gemini-api-key`: with a Google sign-in saved, Gemini CLI
      // ignores the key until that method is chosen (and choosing it clears
      // the cached Google login, acpRpcDispatcher.ts authenticate).
      // The Google sign-in carries Gemini CLI's terms, which name
      // "using third-party software" with its OAuth (docs/resources/
      // tos-privacy.md); the person decides with that in view.
      subscriptionTermsNotices: [
        {
          provider: 'Google',
          termsUrl:
            'https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md',
          authMethodIds: ['oauth-personal'],
        },
      ],
    },
  },
  {
    id: 'factory-droid',
    name: 'Factory Droid',
    description: "Factory's Droid coding agent CLI.",
    command: 'droid',
    // Factory's docs for droid 1.x list `-o acp` and never `acp-daemon`
    // (docs.factory.com/droid-exec/overview.md, 2026-11-13), but Factory's
    // own ACP registry entry for droid 1.10.1 still launches `acp-daemon`
    // (agentclientprotocol/registry factory-droid/agent.json @ 270502f077c8).
    // What differs between the two is not documented; kept until a live
    // `initialize` on 1.x says otherwise.
    args: ['exec', '--output-format', 'acp-daemon'],
    icon: 'FD',
    tags: ['acp', 'factory', 'droid'],
    homepageUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
    // Both spellings: the first is documented, the second is what Factory's
    // own registry entry sets.
    launchEnv: {
      FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false',
      DROID_DISABLE_AUTO_UPDATE: 'true',
    },
    install: {
      darwin: {
        command: 'curl -fsSL https://app.factory.ai/cli | sh',
        docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
      },
      linux: {
        command: 'curl -fsSL https://app.factory.ai/cli | sh',
        docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
        note: 'Needs xdg-utils.',
      },
      win32: {
        command: 'irm https://app.factory.ai/cli/windows | iex',
        docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
        note: POWERSHELL,
      },
    },
    auth: {
      signInHint:
        'Run droid in a terminal on the computer Station runs on and sign in, or provide a Factory API key.',
      credentialEnvVars: ['FACTORY_API_KEY'],
      // Its `authenticate` only reads FACTORY_API_KEY, which the key field
      // above provides.
      hiddenAuthMethodIds: ['factory-api-key'],
    },
  },
  {
    id: 'hermes',
    name: 'Hermes Agent',
    description: "Nous Research's Hermes Agent.",
    command: 'hermes',
    // From v0.22.1 `hermes acp` is a viewer of the `hermes gateway` daemon,
    // and starts that daemon itself when none runs
    // (hermes_cli/gateway_client.py connect_gateway, ensure_gateway_runtime;
    // NousResearch/hermes-agent v0.23.1), so connecting needs no extra step.
    args: ['acp'],
    icon: 'HA',
    tags: ['acp', 'hermes', 'nous'],
    homepageUrl:
      'https://hermes-agent.nousresearch.com/docs/user-guide/features/acp',
    install: {
      darwin: {
        command:
          'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive',
        docsUrl:
          'https://hermes-agent.nousresearch.com/docs/user-guide/features/acp',
        note: 'Then add the editor-integration extra the linked guide describes.',
      },
      linux: {
        command:
          'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive',
        docsUrl:
          'https://hermes-agent.nousresearch.com/docs/user-guide/features/acp',
        note: 'Then add the editor-integration extra the linked guide describes.',
      },
      win32: {
        command:
          '& ([scriptblock]::Create((irm https://hermes-agent.nousresearch.com/install.ps1))) -NonInteractive; exit $LASTEXITCODE',
        docsUrl:
          'https://hermes-agent.nousresearch.com/docs/user-guide/features/acp',
        note: `${POWERSHELL} Then add the editor-integration extra the linked guide describes.`,
      },
    },
    auth: {
      // `hermes status` never exits non-zero and `hermes auth status` is
      // per provider, so neither is a sign-in check.
      signInHint:
        'Run hermes setup on the computer Station runs on to choose a model provider.',
      // Hermes setup offers Anthropic OAuth (website/docs/integrations/providers.md).
      subscriptionTermsNotices: [
        {
          provider: 'Anthropic',
          termsUrl: ANTHROPIC_SUBSCRIPTION_TERMS,
          authMethodIds: ['hermes-setup'],
        },
      ],
    },
  },
  {
    id: 'pi',
    name: 'pi',
    description:
      'The pi coding agent, through the community pi-acp bridge. The bridge does not pass Station tool servers to pi and has no model switching yet.',
    command: 'pi-acp',
    args: [],
    icon: 'brand:pi',
    tags: ['acp', 'pi', 'community'],
    homepageUrl: 'https://github.com/svkozak/pi-acp',
    install: {
      darwin: {
        command: 'npm i -g @earendil-works/pi-coding-agent pi-acp',
        docsUrl: 'https://github.com/svkozak/pi-acp',
        note: 'Installs pi and the bridge. The bridge needs Node.js 22 or later.',
      },
      linux: {
        command: 'npm i -g @earendil-works/pi-coding-agent pi-acp',
        docsUrl: 'https://github.com/svkozak/pi-acp',
        note: 'Installs pi and the bridge. The bridge needs Node.js 22 or later.',
      },
      win32: {
        command: 'npm i -g @earendil-works/pi-coding-agent pi-acp',
        docsUrl: 'https://github.com/svkozak/pi-acp',
        note: 'Installs pi and the bridge. The bridge needs Node.js 22 or later, and pi runs its commands in Git Bash (Git for Windows).',
      },
    },
    auth: {
      signInHint:
        'Start pi in a terminal on the computer Station runs on and run /login.',
      // pi's /login offers "Anthropic (Claude Pro/Max)"
      // (packages/ai/src/auth/oauth/anthropic.ts).
      subscriptionTermsNotices: [
        {
          provider: 'Anthropic',
          termsUrl: ANTHROPIC_SUBSCRIPTION_TERMS,
          authMethodIds: ['pi_terminal_login'],
        },
      ],
    },
  },
  {
    id: 'cline',
    name: 'Cline',
    description: 'The Cline coding agent CLI.',
    command: 'cline',
    args: ['--acp'],
    icon: 'CL',
    tags: ['acp', 'cline'],
    homepageUrl: 'https://docs.cline.bot/usage/acp',
    install: {
      darwin: { command: 'npm i -g cline', docsUrl: 'https://cline.bot/cli' },
      linux: { command: 'npm i -g cline', docsUrl: 'https://cline.bot/cli' },
      win32: { command: 'npm i -g cline', docsUrl: 'https://cline.bot/cli' },
    },
    auth: {
      signInHint: 'Run cline auth on the computer Station runs on.',
      credentialEnvVars: ['CLINE_API_KEY'],
    },
  },
  {
    id: 'devin',
    name: 'Devin',
    description: "Cognition's Devin coding agent CLI.",
    command: 'devin',
    args: ['acp'],
    icon: 'DV',
    tags: ['acp', 'devin'],
    homepageUrl: 'https://docs.devin.ai/cli',
    install: {
      darwin: {
        command: 'curl -fsSL https://cli.devin.ai/install.sh | bash',
        docsUrl: 'https://docs.devin.ai/cli',
      },
      linux: {
        command: 'curl -fsSL https://cli.devin.ai/install.sh | bash',
        docsUrl: 'https://docs.devin.ai/cli',
      },
      win32: {
        command: 'irm https://static.devin.ai/cli/setup.ps1 | iex',
        docsUrl: 'https://docs.devin.ai/cli',
        note: POWERSHELL,
      },
    },
    auth: {
      // `devin auth status` documents no output or exit codes.
      signInHint: 'Run devin auth login on the computer Station runs on.',
      credentialEnvVars: ['WINDSURF_API_KEY'],
    },
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    description: "Moonshot AI's Kimi Code coding agent.",
    command: 'kimi',
    args: ['acp'],
    icon: 'KM',
    tags: ['acp', 'kimi', 'moonshot'],
    homepageUrl: 'https://moonshotai.github.io/kimi-code/en/',
    install: {
      darwin: {
        command: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
        docsUrl: 'https://moonshotai.github.io/kimi-code/en/',
      },
      linux: {
        command: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
        docsUrl: 'https://moonshotai.github.io/kimi-code/en/',
      },
      win32: {
        command: 'irm https://code.kimi.com/kimi-code/install.ps1 | iex',
        docsUrl: 'https://moonshotai.github.io/kimi-code/en/',
        note: `${POWERSHELL} Needs Git for Windows.`,
      },
    },
    auth: {
      signInHint: 'Run kimi login on the computer Station runs on.',
    },
  },
  {
    id: 'kilo',
    name: 'Kilo',
    description: 'The open-source Kilo coding agent CLI.',
    command: 'kilo',
    args: ['acp'],
    icon: 'KL',
    tags: ['acp', 'kilo'],
    homepageUrl: 'https://kilo.ai/docs/cli',
    install: {
      darwin: {
        command: 'curl -fsSL https://kilo.ai/cli/install | bash',
        docsUrl: 'https://kilo.ai/docs/cli',
      },
      linux: {
        command: 'curl -fsSL https://kilo.ai/cli/install | bash',
        docsUrl: 'https://kilo.ai/docs/cli',
      },
      win32: {
        command: 'npm i -g @kilocode/cli',
        docsUrl: 'https://kilo.ai/docs/cli',
      },
    },
    auth: {
      // `kilo auth list` is OpenCode's provider list: it exits 0 and is not
      // a sign-in check.
      signInHint: 'Run kilo auth login on the computer Station runs on.',
      credentialEnvVars: ['KILO_API_KEY'],
    },
  },
  {
    id: 'junie',
    name: 'Junie',
    description: "JetBrains' Junie coding agent CLI.",
    command: 'junie',
    args: ['--acp=true'],
    icon: 'JN',
    tags: ['acp', 'junie', 'jetbrains'],
    homepageUrl: 'https://junie.jetbrains.com/docs/junie-cli.html',
    install: {
      darwin: {
        command: 'curl -fsSL https://junie.jetbrains.com/install.sh | bash',
        docsUrl: 'https://junie.jetbrains.com/docs/junie-cli.html',
      },
      linux: {
        command: 'curl -fsSL https://junie.jetbrains.com/install.sh | bash',
        docsUrl: 'https://junie.jetbrains.com/docs/junie-cli.html',
      },
      win32: {
        command: "iex (irm 'https://junie.jetbrains.com/install.ps1')",
        docsUrl: 'https://junie.jetbrains.com/docs/junie-cli.html',
        note: POWERSHELL,
      },
    },
    auth: {
      signInHint:
        'Start junie in a terminal on the computer Station runs on and sign in with your JetBrains account or a Junie API key.',
      credentialEnvVars: ['JUNIE_API_KEY'],
    },
  },
  {
    id: 'auggie',
    name: 'Auggie',
    description: "Augment Code's Auggie coding agent CLI.",
    command: 'auggie',
    args: ['--acp'],
    icon: 'AU',
    tags: ['acp', 'auggie', 'augment'],
    homepageUrl: 'https://docs.augmentcode.com/cli/acp/agent',
    // The same variable Augment's own registry entry sets.
    launchEnv: { AUGMENT_DISABLE_AUTO_UPDATE: '1' },
    install: {
      darwin: {
        command: 'npm install -g @augmentcode/auggie@latest',
        docsUrl: 'https://github.com/augmentcode/auggie',
      },
      linux: {
        command: 'npm install -g @augmentcode/auggie@latest',
        docsUrl: 'https://github.com/augmentcode/auggie',
      },
      win32: {
        command: 'npm install -g @augmentcode/auggie@latest',
        docsUrl: 'https://github.com/augmentcode/auggie',
      },
    },
    auth: {
      // Auggie advertises no sign-in methods; it reads a stored login or the
      // session JSON `auggie token print` prints.
      signInHint:
        'Run auggie login on the computer Station runs on, or paste the session JSON that auggie token print shows.',
      credentialEnvVars: ['AUGMENT_SESSION_AUTH'],
    },
  },
];
