// An ACP process whose first contact can be held across a Station restart.
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.argv[2];
const gate = join(root, 'hold-initialize');
const exits = join(root, 'exit-on-start');
if (existsSync(exits)) {
  appendFileSync(exits, `${Date.now()}\n`);
  // Bound a broken server's loop while leaving enough starts to detect it.
  if (readFileSync(exits, 'utf8').trim().split('\n').length <= 9) {
    process.stderr.write('Missing library. Bearer fake-launch-secret\n');
    process.exit(1);
  }
}
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const answer = (result) => send({ id, result });
  switch (method) {
    case 'initialize':
      if (existsSync(gate)) {
        writeFileSync(join(root, 'checking'), '');
        while (existsSync(gate) && !process.stdin.destroyed) await delay(20);
        if (existsSync(join(root, 'fail-after-probe')))
          writeFileSync(exits, '');
      }
      if (existsSync(join(root, 'signed-out'))) {
        send({
          id,
          error: { code: -32000, message: 'Authentication required' },
        });
        break;
      }
      answer({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      });
      break;
    case 'session/new':
      answer({ sessionId: randomUUID() });
      break;
    case 'session/load':
      answer({});
      break;
    case 'session/prompt': {
      const prompt = params.prompt.map((part) => part.text).join('\n');
      appendFileSync(join(root, 'prompts'), `${JSON.stringify(prompt)}\n`);
      if (prompt.includes('hold-this-turn')) break;
      send({
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Done' },
          },
        },
      });
      answer({ stopReason: 'end_turn' });
      break;
    }
    default:
      send({ id, error: { code: -32601, message: 'Unknown request' } });
  }
}
