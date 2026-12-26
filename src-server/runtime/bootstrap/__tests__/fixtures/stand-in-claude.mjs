#!/usr/bin/env node
// A stand-in for the Claude Code program, for tests that run the real Station
// server: it contacts nobody. It keeps the id it is asked to resume, or makes
// a new one, as the real program does. Beside itself it writes what it was
// started with and told (`stand-in-claude.jsonl`). A message with ASK waits
// for an approval; any other, also one with WORK that repeats an earlier ASK,
// is answered at once.
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const log = (entry) =>
  appendFileSync(
    new URL('./stand-in-claude.jsonl', import.meta.url),
    `${JSON.stringify(entry)}\n`,
  );
if (argv.includes('--version') || argv.includes('-v')) {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (argv[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
  process.exit(0);
}
const flag = (name) => {
  const joined = argv.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};
const resumed = flag('--resume');
const session = resumed ?? flag('--session-id') ?? randomUUID();
const model = flag('--model') ?? 'claude-sonnet-5-6';
const usage = { input_tokens: 1, output_tokens: 1 };
const base = () => ({
  session_id: session,
  uuid: randomUUID(),
  parent_tool_use_id: null,
});
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const assistant = (content) =>
  write({
    type: 'assistant',
    message: {
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
    ...base(),
  });

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    const { subtype } = message.request;
    write({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: message.request_id,
        response:
          subtype === 'initialize'
            ? {
                commands: [],
                agents: [],
                models: [],
                output_style: 'default',
                available_output_styles: ['default'],
                account: {},
                pid: process.pid,
              }
            : {},
      },
    });
    return;
  }
  if (message.type !== 'user') return;
  const { content } = message.message;
  const text =
    typeof content === 'string'
      ? content
      : content.map((part) => part.text ?? '').join('');
  log({ session, resumed: resumed ?? null, text });
  write({
    type: 'system',
    subtype: 'init',
    cwd: process.cwd(),
    model,
    tools: ['Bash'],
    mcp_servers: [],
    permissionMode: flag('--permission-mode') ?? 'default',
    slash_commands: [],
    output_style: 'default',
    skills: [],
    plugins: [],
    apiKeySource: 'none',
    claude_code_version: '9.9.9',
    ...base(),
  });
  if (text.includes('ASK') && !text.includes('WORK')) {
    const input = { command: 'true' };
    const id = `toolu_${randomUUID()}`;
    assistant([{ type: 'tool_use', id, name: 'Bash', input }]);
    write({
      type: 'control_request',
      request_id: randomUUID(),
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        display_name: 'Bash',
        input,
        tool_use_id: id,
      },
    });
    return;
  }
  assistant([{ type: 'text', text: 'Done.' }]);
  write({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    stop_reason: 'end_turn',
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    total_cost_usd: 0,
    usage,
    modelUsage: {},
    permission_denials: [],
    ...base(),
  });
});
