# Custom Slash Commands

A slash command can run a Station UI action, expand a reusable prompt, or pass
text to the selected engine. Its behavior depends on the command source and
engine connection. The command catalog shows the source and, where available,
why a command is unavailable.

## Overview

| Source | Where it comes from | What handles it |
| --- | --- | --- |
| Built-in | Station's command registry, such as `/help`, `/stats`, and `/model` | A UI handler; some actions require a capability supported by the current engine |
| Authored Agent command | The Agent specification's `commands` field | Positional prompt expansion in the chat client |
| Command skill | An enabled skill command, offered globally or attached through the Agent's `skills` list | Skill body lookup, variable validation, then prompt expansion |
| MCP prompt | A prompt offered by an MCP server in the Station agent's tool view, typed as `/<server>:<prompt>` | The server reads the prompt (`prompts/get`) with the typed arguments; its text is sent as the turn |
| Engine command | Commands advertised by an engine connected through ACP | Raw command text sent to that engine |

For an ACP connection, the catalog and handler use the engine's commands;
Station does not first expand authored commands or command skills. Other
connections check authored commands, then offered command skills, then MCP
prompts, then built-in handlers. Unrecognized commands pass through for Claude and Codex chat
providers; other providers get an unknown-command notice. A command appearing
in a catalog is not proof that a remote engine will accept it. A command that
runs takes its line out of the composer and out of the chat's saved draft,
which keeps its quotes. One that does not run (unknown, refused, or a line the
parser cannot read) stays in the composer, and saved, to be corrected.

The built-in `/new` opens New chat, the same action as the chat panel's New
chat button; where a surface has none, it says so. `/new` takes no text: a line
with text after it stays in the composer as typed. There is no built-in
`/clear`: it only emptied the message list on screen, while the agent's memory
and the stored transcript stayed. Typing `/clear` answers "/clear isn’t a
Station command. Use /new for a new chat." and is not passed through, even for
Claude and Codex. An ACP connection still receives every slash command,
`/clear` included, as described above.

With the `side-chats` Feature Preview on, `/side` alone opens a side chat of
the chat ([Open a side chat](../user/getting-started.md#open-a-side-chat)): the
same fork action as **Fork from here**, with the side chat marker. It takes no
question. It is read as the line is submitted, before the parser below and
before any engine's own handling of the line (an ACP connection included), and
it is Station's whether or not a side chat can be made from this chat, so it
never reaches an engine. `/side` with text after it creates nothing and leaves
the line exactly as typed, saying to send `/side` alone; inside a side chat, or
where no side chat can be made (no finished reply yet, another chat on screen),
it says why and leaves the line as typed. Sent alone and started, only the bare
command leaves the composer. The slash menu lists `/side` only where it can be
used. With the preview off the line is handled as above, an ACP connection's
native passthrough included. Its one definition is
[`SIDE_CHAT_COMMAND`](../../src-ui/src/slashCommands/side-chat-command.ts).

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

Keep the map key and `name` identical and lowercase. The catalog displays
`name`; dispatch looks up the lowercase typed word in the map. Parameters have
names, descriptions, an optional `required` declaration, and string defaults;
they do not have a typed-value conversion system. The Agent editor currently
displays authored commands and links to the catalog; it is not a parameter
editor.

## Usage

Type `/` in the chat composer to inspect available commands. Quote text that
must be one argument:

```text
/summarize "This is a long piece of text"
/explain "quantum computing" technical
/explain blockchain
```

The non-ACP client parser groups single- or double-quoted words. A backslash
escapes the next character outside single quotes. An unterminated quote shows
an error without dispatching. ACP passthrough occurs before that local refusal,
so the selected engine interprets its own command text.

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
command is submitted. ACP commands pass through without loading it. A failed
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

Existing [catalog tests](../../src-ui/src/__tests__/useSlashCommands.test.ts) and
[skill-handler tests](../../src-ui/src/__tests__/useSlashCommandHandler.skills.test.tsx)
exercise synthetic chat state and bodies. They do not establish that a live
engine supports a particular slash command. The
[MCP prompt route tests](../../src-server/routes/agents/__tests__/mcp-prompts.routes.test.ts)
run a fixture MCP server's prompt through the real route and `MCPService`;
the [prompt handler tests](../../src-ui/src/__tests__/useSlashCommandHandler.mcpPrompts.test.tsx)
stub only the run request.
