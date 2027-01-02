#!/usr/bin/env node
// A Task's lead Agent without a model or an account. It speaks real ACP and
// answers sent review threads through the station-control connection Station
// gives its session, so identity, Task binding and evidence checks are real.
//
//   review-lead-agent.mjs --evidence <json file> --record <file>
//
// The evidence file is read when a thread is answered. `--record` appends one
// JSON line per turn, so a failing test can say what the Agent saw.
import { appendFileSync, readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const flag = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
const record = (entry) =>
  appendFileSync(flag('record'), `${JSON.stringify(entry)}\n`);
const sessions = new Map();

// Works from the delivered message alone and never lists the Task's threads.
// Quoted review data is prefixed with "> ", so only Station's own lines match.
async function answerSentThreads(servers, prompt) {
  const delivered = prompt
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
  const deliveryKey = /^Delivery key for these threads: "([^"]+)"/m.exec(
    delivered,
  )?.[1];
  const threadIds = [...delivered.matchAll(/^Thread "([^"]+)"$/gm)].map(
    ([, threadId]) => threadId,
  );
  if (!deliveryKey) return { replies: [] };
  const control = servers.find(
    (server) => server.type === 'http' && server.name === 'station-control',
  );
  if (!control) return { servers: servers.map(({ name }) => name) };
  const client = new Client({ name: 'review-lead', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(control.url), {
      requestInit: {
        headers: Object.fromEntries(
          control.headers.map(({ name, value }) => [name, value]),
        ),
      },
    }),
  );
  try {
    const replies = [];
    for (const threadId of threadIds) {
      const result = await client.callTool({
        name: 'task_thread_reply',
        arguments: {
          threadId,
          deliveryKey,
          ...JSON.parse(readFileSync(flag('evidence'), 'utf8')),
        },
      });
      const text = result.content.find((part) => part.type === 'text')?.text;
      replies.push({
        isError: result.isError === true,
        code: JSON.parse(text ?? '{}').code,
      });
    }
    return { replies };
  } finally {
    await client.close();
  }
}

acp
  .agent({ name: 'review-lead' })
  .onRequest('initialize', () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentInfo: { name: 'review-lead', title: 'Review lead', version: '1.0.0' },
    agentCapabilities: { mcpCapabilities: { http: true } },
    authMethods: [],
  }))
  .onRequest('session/new', ({ params }) => {
    const sessionId = `review-lead-${process.pid}-${sessions.size + 1}`;
    sessions.set(sessionId, params.mcpServers ?? []);
    return { sessionId };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    let turn;
    try {
      turn = await answerSentThreads(
        sessions.get(params.sessionId) ?? [],
        params.prompt,
      );
    } catch (error) {
      turn = { error: String(error) };
    }
    record(turn);
    await client.notify(acp.methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: turn.replies?.length ? 'Answered the review.' : 'Ready.',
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
