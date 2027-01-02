# Commands

**A command is a skill you call with “/”.** Turn it on in the skill (**Customize ›
Skills**, **Runnable as a slash command**), then type `/` and its word in a chat.
It is offered to every agent; turn **Offer to every agent** off to keep it to the agents you
add the skill to. A saved [skill assignment](agent-configuration.md#skill-assignment)
with a source identity offers the command only while that source matches.
A global command remains available even when the agent has no assigned skills.
Station fills in what you typed and sends the finished text, so it works with
every engine you chat with. A remote task takes no commands.

A slash command can also run a Station UI action, expand a reusable prompt, or pass
text to the selected engine. Its behavior depends on the command source and
engine connection. The command catalog shows the source and, where available,
why a command is unavailable.

## Overview

| Source | Where it comes from | What handles it |
| --- | --- | --- |
| Built-in | Station's command registry, such as `/help`, `/usage`, and `/model` | A UI handler; some actions require a capability supported by the current engine |
| Authored Agent command | The Agent specification's `commands` field | Positional prompt expansion in the chat client |
| Command skill | An enabled skill command, offered globally or attached through the Agent's `skills` list | Skill body lookup, variable validation, then prompt expansion |
| MCP prompt | A prompt offered by an MCP server in the Station agent's tool view, typed as `/<server>:<prompt>` | The server reads the prompt (`prompts/get`) with the typed arguments; its text is sent as the turn |
| Engine command | Commands advertised by an engine connected through ACP | Raw command text sent to that engine |

Station handles `/usage` before checking any other command source. Every
connection then checks authored commands and offered command skills. An ACP
connection sends any other slash command to the engine as typed. Other
connections go on to MCP prompts, then built-in handlers.

When your command and an ACP engine's have the same word, yours runs. The menu
shows both: yours as `/review` and the engine's as `/engine:review`, marked
with the engine's name, which always goes to the engine as `/review`. Claude and Codex take `/engine:<name>`
the same way, except `/engine:clear`.

Claude and Codex receive unrecognized commands, and other providers show an
unknown-command notice. A command appearing in a catalog is not proof that a remote engine will accept it. A command that
runs takes its line out of the composer and out of the chat's saved draft,
which keeps its quotes. One that does not run (unknown, refused, or a line the
parser cannot read) stays in the composer, and saved, to be corrected. When the
typed values are the reason, one notice on the composer says so, for example
"Nothing was sent. /review needs: The file." It uses the description the skill
or the Agent gave that value, and goes when the line changes.

The built-in `/new` opens New chat, the same action as the chat panel's New
chat button; where a surface has none, it says so. `/new` takes no text: a line
with text after it stays in the composer as typed. There is no built-in
`/clear`: it only emptied the message list on screen, while the agent's memory
and the stored transcript stayed. Typing `/clear` answers "/clear isn’t a
Station command. Use /new for a new chat." and is not passed through, even for
Claude and Codex. An ACP connection still receives `/clear`.

This guide describes Station's chat-client path. Sending a slash-prefixed
string directly through the Session API does not invoke these UI handlers.
See [the ACP guide](acp.md) for engine discovery and its autocomplete limits.

## Refresh or compact context

The context-compaction preview offers `/compact` when Station owns compaction.
Declared native and ACP commands keep their precedence. Task-bound work refreshes
its bounded Task state without a summary model; interactive summaries are a
separate model effect. See [bounded agent work](agent-efficiency.md#compact-without-rewriting-history)
for safe-boundary, automatic-policy and unknown-usage limits.

## Example Agent Configuration

The `commands` field belongs to the [Agent specification](agent-configuration.md).
It is persisted with the Agent under `<STATION_HOME>/agents/<id>/agent.json`
and returned in the enriched Agent projection. Add the following field to an
existing valid specification; this is not a complete Agent file:

```json
{
  "commands": {
    "summarize": {
      "name": "summarize",
      "description": "Summarize text or a topic",
      "prompt": "Summarize: {{text}}",
      "params": [
        { "name": "text", "description": "Text or topic", "required": true }
      ]
    },
    "explain": {
      "name": "explain",
      "description": "Explain a concept",
      "prompt": "Explain {{concept}} in {{style}} terms",
      "params": [
        { "name": "concept", "description": "Concept to explain", "required": true },
        { "name": "style", "description": "Explanation style", "default": "simple" }
      ]
    }
  }
}
```

Keep the map key and `name` identical. The catalog displays `name`; the typed
word finds its key in any letter case. Parameters have
names, descriptions, an optional `required` declaration, and string defaults;
they do not have a typed-value conversion system. Authored commands stay saved
with the Agent and appear in the eligible chat command catalog. For this
release, edit an Agent's authored command definitions through its configuration.

## Usage

Type `/usage` in a chat to open Usage in its Details sheet. Usage shows context size,
account limits where permitted, and the usage this chat reported. Older links
to Station’s `/stats` page redirect to `/usage`. The composer still sends an
engine’s own `/stats` command to that engine. Reported costs and estimates
have separate labels. To see only reported costs, open **Settings → Chat →
Under each answer**, choose **Customize** and turn off **Estimated costs**.

Type `/` at the start of a message to inspect available commands. The list
puts the closest name or alias first, then commands whose description has a
word starting with what you typed. Arrow keys move through it and Enter or Tab
chooses. With text after the command word, choosing a command replaces the
word and keeps the rest of the message. Quote text that must be one argument:

```text
/summarize "This is a long piece of text"
/explain "quantum computing" technical
/explain blockchain
```

The non-ACP client parser groups single- or double-quoted words. A backslash
escapes the next character outside single quotes. An unterminated quote shows
an error without dispatching. An ACP engine interprets its own commands. Station handles `/usage` and its alias locally.

## Parameter Expansion

For an **authored Agent command**, arguments fill parameters positionally.
Quote a value that contains spaces. An omitted argument or an explicit empty
value (`""`) uses the parameter's default when supplied. Required parameters
need a nonblank value after defaulting. Optional parameters without a value
or default expand to an empty string. Each parameter requires a name.
Descriptions are optional. Station rejects surplus words before sending,
including arguments to a command with no parameters. Named assignment is
available for command skills.

For a **command skill**, a word such as `style=technical` assigns a declared
variable by name. Remaining words fill unassigned variables in declaration
order. Extra positional words are rejected. Empty/whitespace values fall back
to a usable default; a variable with neither a value nor a usable default
produces an error and nothing is sent. The handler reads the body on demand;
a body-read failure also stops dispatch. The skill Test surface uses the same
substitution helper.

For an **MCP prompt**, arguments use the same `name=value` and positional
parser as skill variables, in the order the server declares them. MCP prompt
arguments are named strings with an optional `required` flag; the protocol
gives them no other type. A missing required argument, an unknown argument,
or a value longer than 12,000 characters is refused and nothing is sent. The
server-side run also refuses prompt content Station cannot insert as message
text (image, audio, blob and resource-link content) and output over 100,000
characters, rather than dropping or cutting it. A prompt whose messages are
all `user` text is sent as that text; any `assistant` message is labelled by
role in the inserted text.

A prompt is offered only from a server the agent attaches (`tools.mcpServers`)
and only when the agent's `tools.available` restriction admits
`<server>_<prompt>` — the same pattern grammar its tools use — so an agent
narrowed to specific tools is not offered that server's prompts by default.
Station-managed servers (`station-control`, `station-knowledge`,
`station-docs`) are not asked for prompts.

Command skills and authored Agent commands preserve supplied values as
literal text. Dollar patterns such as `$$` and `$&` stay intact, and inserted
text that looks like another placeholder stays literal. The quoting rules
above still apply when a slash command line is parsed.

A recorded skill run is attempted after expansion. The run count indicates
that expansion succeeded and proceeding was attempted. Engine completion
is reported through the normal conversation lifecycle.

## Command Composition

Expansion produces message text, not another pass through the command router.
For example, this prompt does not automatically execute two commands:

```text
/review {{content}}
Then /summarize the key findings
```

An engine can interpret the resulting text according to its own behavior;
Station's client does not provide recursive command execution or a workflow
transaction here.

## Notes

- The catalog can retain disabled skill declarations with a diagnostic. The
  server resolves skill-command collisions; attaching a losing skill does not
  change which skill owns the command word.
- Capability-gated built-ins remain visible in the full catalog with a reason;
  autocomplete filters to commands marked available.
- Configuration watching can refresh Agent definitions. It is not a guarantee
  that a running engine reloads every setting or that a file edit is immediately
  visible in every client. Follow the [Agent lifecycle](agent-configuration.md).
- Prompt substitution is not shell execution. Tools the engine later chooses
  still follow their own authority and approval rules.

## Implementation and evidence

The [catalog](../../src-ui/src/hooks/useSlashCommands.ts) composes sources and
availability; the [hook](../../src-ui/src/hooks/useSlashCommandHandler.ts)
loads the [dispatcher](../../src-ui/src/slashCommands/dispatch.ts) when a
command is submitted. An ACP engine's own commands pass through without loading it. A failed
dispatcher load reports that nothing was sent. The dispatcher owns command
precedence and authored expansion. The
[catalog helpers](../../src-ui/src/utils/skill-command-catalog.ts) select
offered skills; the [input helpers](../../src-ui/src/utils/skill-commands.ts)
own parsing and skill variable assignment. The
[chat sender](../../src-ui/src/hooks/useActiveChatSessionMessaging.ts) consumes
expanded text or a handled result before its normal turn submission. The
[Agent projection](../../src-server/routes/agents/enriched-agents.ts) exposes
persisted commands; [ConfigLoader](../../src-server/domain/config-loader.ts)
owns file loading/watching. MCP prompts are listed and run by the
[prompt routes](../../src-server/routes/agents/mcp-prompts.ts) over the
[prompt service](../../src-server/services/plugins/mcp-prompts.ts). The
[MCP prompt runner](../../src-ui/src/slashCommands/mcpPrompt.ts) loads when
the dispatcher matches an offered prompt.
The [command menu](../../src-ui/src/components/chat/SlashCommandSelector.tsx)
ranks offered commands with the shared
[composer search](../../src-ui/src/components/AutocompleteSelector.tsx); the
[autocomplete state](../../src-ui/src/hooks/useAutocompleteState.ts) opens it
only for a `/` that begins the message, using the
[trigger detector](../../src-ui/src/lib/composerTrigger.ts).

The [delivery tests](../../src-ui/src/slashCommands/__tests__/dispatch-person-commands.test.ts)
pin the finished text for every engine and the same-word rule. Existing [catalog tests](../../src-ui/src/__tests__/useSlashCommands.test.ts) and
[skill-handler tests](../../src-ui/src/__tests__/useSlashCommandHandler.skills.test.tsx)
exercise synthetic chat state and bodies. The
[ranking tests](../../src-ui/src/__tests__/SlashCommandSelector.ranking.test.tsx)
and [composer tests](../../src-ui/src/__tests__/ChatInputArea.test.tsx) cover
menu order, start-only opening and keyboard selection in jsdom. They do not
establish that a live engine supports a particular slash command. The
[MCP prompt route tests](../../src-server/routes/agents/__tests__/mcp-prompts.routes.test.ts)
run a fixture MCP server's prompt through the real route and `MCPService`;
the [prompt handler tests](../../src-ui/src/__tests__/useSlashCommandHandler.mcpPrompts.test.tsx)
stub only the run request.
