// A stand-in agent without a model or account: takes a message and works until it is stopped.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const record = process.argv[2];
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined || !m.method) return;
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'busy', title: 'Busy', version: '1.0.0' }, agentCapabilities: {}, authMethods: [] } });
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: `busy-${process.pid}` } });
  if (m.method === 'session/prompt') {
    appendFileSync(record, `working ${process.pid}\n`);
    let n = 0;
    setInterval(() => send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `step ${++n}. ` } } } }), 500);
    return; // never answers: the turn stays open
  }
  send({ id: m.id, error: { code: -32601, message: 'not here' } });
}).on('close', () => process.exit(0));
