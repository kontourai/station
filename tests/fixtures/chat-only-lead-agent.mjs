#!/usr/bin/env node
// A Task's lead Agent with no review tools, as an ordinary Agent has none. It
// needs no model or account and speaks real ACP, so its answers reach Chat the
// way any Agent's do.
//
//   chat-only-lead-agent.mjs --record <file> --hold <file>
//
// `--record` gets one JSON line per turn with the message it was sent and the
// tool servers it was given. While the `--hold` file exists a turn stays open.
import { appendFileSync, existsSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import * as acp from '@agentclientprotocol/sdk/unstable';

const flag = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
const sessions = new Map();

/** Long enough that the next answer pushes this one out of view. */
const answer = (number) =>
  [
    `Comment #${number}: done, and checked at both widths.`,
    ...Array.from(
      { length: 24 },
      (_, line) => `Step ${line + 1} for comment ${number} is in place.`,
    ),
  ].join('\n\n');

acp
  .agent({ name: 'chat-only-lead' })
  .onRequest('initialize', () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentInfo: { name: 'chat-only-lead', title: 'Lead', version: '1.0.0' },
    agentCapabilities: { mcpCapabilities: { http: true } },
    authMethods: [],
  }))
  .onRequest('session/new', ({ params }) => {
    const sessionId = `chat-only-${process.pid}-${sessions.size + 1}`;
    sessions.set(
      sessionId,
      (params.mcpServers ?? []).map(({ name }) => name),
    );
    return { sessionId };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const message = params.prompt
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');
    appendFileSync(
      flag('record'),
      `${JSON.stringify({ message, servers: sessions.get(params.sessionId) })}\n`,
    );
    while (existsSync(flag('hold'))) await delay(50);
    // Quoted review data starts with "> ", so only Station's own lines match.
    const numbers = [...message.matchAll(/^Comment #(\d+)$/gm)].map(
      ([, number]) => number,
    );
    await client.notify(acp.methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: numbers.length ? numbers.map(answer).join('\n\n') : 'Ready.',
        },
      },
    });
    return { stopReason: 'end_turn' };
  })
  .connect(
    acp.ndJsonStream(
      Writable.toWeb(process.stdout),
      Readable.toWeb(process.stdin),
    ),
  );
process.stdin.on('end', () => process.exit(0));
