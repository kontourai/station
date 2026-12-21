# Supported engines

Station runs its own agent on a model you connect, and it runs the
coding-agent CLIs you already use. Station calls each of these an engine.
Every engine keeps its own behavior and tool loop. Station supplies the
Project context, records the activity, and connects the workflows you
configure.

## Running on your computer

You can use Station on one computer without enabling remote access. Your
choice of model still matters. A hosted model sends requests to its provider.
For offline work, install a local engine and model first and choose tools
that work offline.

Today, isolation varies by engine, operating system and approval mode.
An approval prompt alone cannot prevent an agent running as you from
reading files you can read, including Station credentials.

The planned local setup requires operating system isolation by default,
even if you use Station only while the app is open. An agent may need
permission to use files outside your project. If isolation is unavailable,
you’ll be able to choose a supported engine or explicitly trust the agent
to run with your access. Only do this for software you trust with your
account. This protection is still being developed.

## Built-in engines

Station recognizes these engines by name. Open **Customize → Engines** to see
which ones it found on this computer. Choose **Add engine** for setup
options. When an install command is available for your platform, review it
before running it. Finding an engine does not sign you in.

| Engine | Runs through | Where it comes from |
| --- | --- | --- |
| Claude Code | Station’s own adapter | [Claude Code](https://code.claude.com/docs) |
| Codex | Station’s own adapter | [Codex](https://github.com/openai/codex) |
| Muse Code | Station’s own adapter | [Muse Code](https://dev.meta.ai/docs/muse-code) |
| Kiro CLI | Agent Client Protocol | [Kiro CLI](https://kiro.dev/docs/cli/) |
| Kiro (KAS) | Agent Client Protocol | [Kiro CLI](https://kiro.dev/docs/cli/) |
| Kiro (KAS, no CLI) | Agent Client Protocol, with a Station-managed install | [Kiro](https://kiro.dev/) |
| Cursor | Agent Client Protocol | [Cursor CLI](https://cursor.com/docs/cli/acp) |
| OpenCode | Agent Client Protocol | [OpenCode](https://opencode.ai/docs/) |
| Goose | Agent Client Protocol | [Goose](https://goose-docs.ai/) |
| Qwen Code | Agent Client Protocol | [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/overview) |
| GitHub Copilot | Agent Client Protocol | [GitHub Copilot CLI](https://github.com/features/copilot/cli/) |
| Grok Build | Agent Client Protocol | [Grok Build](https://docs.x.ai/build/cli/headless-scripting) |
| Mistral Vibe | Agent Client Protocol | [Mistral Vibe](https://github.com/mistralai/mistral-vibe) |
| Google Antigravity | Agent Client Protocol | [Antigravity CLI](https://antigravity.google/docs/cli/acp) |
| Gemini CLI | Agent Client Protocol | [Gemini CLI](https://www.geminicli.com/docs/get-started/installation) |
| Factory Droid | Agent Client Protocol | [Factory CLI](https://docs.factory.ai/cli/getting-started/quickstart) |
| Hermes Agent | Agent Client Protocol | [Hermes Agent](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp) |
| pi | Agent Client Protocol, through the community pi-acp bridge | [pi-acp](https://github.com/svkozak/pi-acp) |
| Cline | Agent Client Protocol | [Cline CLI](https://cline.bot/cli) |
| Devin | Agent Client Protocol | [Devin CLI](https://docs.devin.ai/cli) |
| Kimi Code | Agent Client Protocol | [Kimi Code](https://moonshotai.github.io/kimi-code/en/) |
| Kilo | Agent Client Protocol | [Kilo CLI](https://kilo.ai/docs/cli) |
| Junie | Agent Client Protocol | [Junie CLI](https://junie.jetbrains.com/docs/junie-cli.html) |
| Auggie | Agent Client Protocol | [Auggie](https://docs.augmentcode.com/cli/acp/agent) |

On a personal Station, Station can also run GitHub Copilot through its own
adapter, the GitHub Copilot (SDK) engine. Each message spends your Copilot
requests, and it uses the Copilot CLI's own sign-in.

Any other command that speaks the Agent Client Protocol can be added with the
custom option under **Add engine**, which also lists the engines publishers
put in the public Agent Client Protocol registry. What an engine accepts from
Station, such as Station’s tools, skills and images, differs by engine. The
engine’s page under **Customize → Engines** shows what applies to it.

<a id="engine-program-and-environment"></a>

## Choose the program and environment

On an engine's page, **Advanced** can name the program the engine starts, and
**Runs through** lists the engine's environment variables by name. Both
change what Station runs, so changing either needs permission to run
commands.

- **Program** (Claude Code, Codex, Muse Code, GitHub Copilot SDK). An
  organization's locked pin comes first, then the program you set, then the
  organization's unlocked pin, then Station's own search for the program by
  name. A program you set that is missing, not runnable or not a full path stops
  that engine and shows **Program not found**; Station does not start a
  different program instead. Claude Code starts a program you set even when it
  is older than the Claude Code bundled with Station.
- **Environment** (Claude Code, Codex). Values are write-only: Station shows
  names, never values. You can add or replace a variable whose name ends in
  `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL` or `PAT` and keep the
  others. Adding, changing or removing any other variable, or changing the
  program, asks you to enter the remaining values again, because it can change
  where a credential goes or what runs.

Sending a saved program back unchanged is not a change. Station refuses a
program or environment change from a device that cannot run commands. See
[the connections guide](https://github.com/kontourai/station/blob/main/docs/guides/connections.md#choose-the-program-and-manage-environment-values)
for the API and managed-policy details.
