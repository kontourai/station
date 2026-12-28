#!/usr/bin/env node
/**
 * A program that answers like Claude Code and talks to nobody. A spec puts it
 * on the isolated Station's PATH as `claude`, next to a `stand-in` folder that
 * holds its state:
 *
 * - `mode`: `signed-in` answers, `expired` refuses as an ended login does while
 *   `auth status` still reads signed in, `signed-out` was never signed in.
 * - `log`: one line for every message it was given and what it did.
 *
 * "Work until it stops" runs one tool after another until the mode changes.
 * "Ask which gate" asks the person a question and waits for the answer.
 * "Say <word>" runs a tool on the word and answers with it.
 * While a `hold` file is there, every other answer waits until it is gone.
 */
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const state = join(
  dirname(realpathSync(fileURLToPath(import.meta.url))),
  'stand-in',
);
const args = process.argv.slice(2);
const signedIn = () =>
  readFileSync(join(state, 'mode'), 'utf8').trim() === 'signed-in';
const log = (line) => appendFileSync(join(state, 'log'), `${line}\n`);
const REFUSAL =
  'Failed to authenticate: OAuth session expired and could not be refreshed';
const VERSION = '2.99.0';

if (args.includes('--version') || args.includes('-v')) {
  console.log(`${VERSION} (Claude Code)`);
} else if (args[0] === 'auth' && args.includes('--help')) {
  console.log(
    'Usage: claude auth login [options]\n  --claudeai   Sign in with your Claude subscription\n  --console    Sign in with Anthropic Console',
  );
} else if (args[0] === 'auth' && args[1] === 'status') {
  const out = readFileSync(join(state, 'mode'), 'utf8').trim() === 'signed-out';
  console.log(
    JSON.stringify(
      out
        ? { loggedIn: false, authMethod: 'none' }
        : {
            loggedIn: true,
            authMethod: 'claude.ai',
            email: 'casey@example.test',
            subscriptionType: 'max',
          },
    ),
  );
  if (out) process.exitCode = 1;
} else if (args[0] === 'auth' && args[1] === 'login') {
  console.log(
    `Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&client_id=stand-in&code_challenge=${'c'.repeat(43)}&state=stand-in`,
  );
  process.stdout.write('Paste code here if prompted > ');
  createInterface({ input: process.stdin }).once('line', (line) => {
    if (line.trim() !== 'good-code') {
      console.error('Invalid code');
      process.exit(1);
    }
    writeFileSync(join(state, 'mode'), 'signed-in');
    log('signed in');
    console.log('\nLogin successful.');
    process.exit(0);
  });
} else if (args.includes('stream-json')) {
  converse();
} else {
  process.exit(2);
}

function converse() {
  const flag = (name) => {
    const joined = args.find((arg) => arg.startsWith(`${name}=`));
    if (joined) return joined.slice(name.length + 1);
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const session_id = flag('--resume') ?? flag('--session-id') ?? randomUUID();
  const model = 'claude-opus-5-6';
  const send = (message) =>
    process.stdout.write(
      `${JSON.stringify({ session_id, uuid: randomUUID(), ...message })}\n`,
    );
  let greeted = false;
  const greet = () => {
    if (greeted) return;
    greeted = true;
    send({
      type: 'system',
      subtype: 'init',
      apiKeySource: 'none',
      cwd: process.cwd(),
      tools: ['Bash'],
      mcp_servers: [],
      model,
      permissionMode: 'default',
      slash_commands: [],
      output_style: 'default',
      claude_code_version: VERSION,
      agents: [],
      skills: [],
      plugins: [],
    });
  };
  const say = (content, extra = {}) =>
    send({
      type: 'assistant',
      parent_tool_use_id: null,
      ...extra,
      message: {
        id: `msg_${randomUUID()}`,
        type: 'message',
        role: 'assistant',
        model: extra.error ? '<synthetic>' : model,
        content,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 5 },
      },
    });
  const finish = (result, is_error) =>
    send({
      type: 'result',
      subtype: 'success',
      is_error,
      duration_ms: 400,
      duration_api_ms: 0,
      num_turns: 1,
      result,
      stop_reason: is_error ? 'stop_sequence' : 'end_turn',
      total_cost_usd: 0,
      usage: {
        input_tokens: 5,
        output_tokens: 5,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: {},
      permission_denials: [],
    });
  const end = () => {
    const refused = !signedIn();
    const text = refused ? REFUSAL : 'Hello from the stand-in.';
    log(refused ? 'refused' : 'answered');
    say(
      [{ type: 'text', text }],
      refused ? { error: 'authentication_failed' } : {},
    );
    finish(text, refused);
  };
  const released = async () => {
    while (existsSync(join(state, 'hold')))
      await new Promise((resolve) => setTimeout(resolve, 100));
  };
  const work = async () => {
    for (let step = 1; signedIn(); step += 1) {
      const id = `toolu_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
      say([
        {
          type: 'tool_use',
          id,
          name: 'Bash',
          input: { command: `echo step ${step}` },
        },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      send({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: id,
              content: `step ${step} done`,
            },
          ],
        },
      });
    }
    end();
  };
  const repeat = (word) => {
    const id = `toolu_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    say([
      {
        type: 'tool_use',
        id,
        name: 'Bash',
        input: { command: `echo ${word}-ran` },
      },
    ]);
    send({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: id, content: `${word}-result` },
        ],
      },
    });
    const text = `The answer is ${word}-answer.`;
    say([{ type: 'text', text }]);
    finish(text, false);
    log('answered');
  };
  const asked = randomUUID();
  const ask = () => {
    const tool_use_id = `toolu_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const name = 'AskUserQuestion';
    const input = {
      questions: [
        {
          question: 'Which gate should I name?',
          header: 'Gate',
          multiSelect: false,
          options: [
            { label: 'North gate', description: 'By the ferry' },
            { label: 'South gate', description: 'By the museum' },
          ],
        },
      ],
    };
    say([{ type: 'tool_use', id: tool_use_id, name, input }]);
    send({
      type: 'control_request',
      request_id: asked,
      request: {
        subtype: 'can_use_tool',
        tool_name: name,
        input,
        tool_use_id,
      },
    });
    log('asked');
  };
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const message = JSON.parse(line);
      if (
        message.type === 'control_response' &&
        message.response?.request_id === asked
      ) {
        end();
        return;
      }
      if (message.type === 'control_request') {
        send({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: message.request_id,
            response:
              message.request.subtype === 'initialize'
                ? {
                    mcp_servers_applied: true,
                    settings_applied: true,
                    disallowed_tools_applied: true,
                    additional_directories_applied: true,
                    hooks_applied: true,
                    plugins_applied: true,
                    managed_settings_applied: true,
                    claude_code_version: VERSION,
                    pid: process.pid,
                    commands: [],
                    agents: [],
                    output_style: 'default',
                    available_output_styles: ['default'],
                    models: [
                      {
                        value: 'default',
                        displayName: 'Default',
                        description: 'Stand-in',
                      },
                    ],
                    account: {
                      email: 'casey@example.test',
                      subscriptionType: 'max',
                    },
                  }
                : {},
          },
        });
        return;
      }
      if (message.type !== 'user') return;
      const content = message.message?.content;
      const said =
        typeof content === 'string'
          ? content
          : (content ?? []).map((part) => part.text ?? '').join(' ');
      // The person's own words are the last line; Station's context leads it.
      const words = said.trim().split('\n').at(-1).trim();
      log(`said ${JSON.stringify(words.slice(-60))}`);
      greet();
      if (words === 'Work until it stops.') void work();
      else if (words === 'Ask which gate.') ask();
      else if (words.startsWith('Say ')) repeat(words.slice(4));
      else void released().then(end);
    })
    .on('close', () => process.exit(signedIn() ? 0 : 1));
}
