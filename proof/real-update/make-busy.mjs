// make-busy.mjs <station home> <port[,port...]> <folder>: signs in to the Station on this computer, gives it the
// stand-in agent, starts a chat with it, and returns once the agent is at work.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const [home, ports, folder] = process.argv.slice(2);
let api = ''; const record = join(folder, 'agent-working.txt');
mkdirSync(folder, { recursive: true }); rmSync(record, { force: true });
let auth = {};
const call = async (method, path, body) => {
  const r = await fetch(api + path, { method, headers: { ...auth, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  return { ok: r.ok, status: r.status, json };
};
const must = (what, r) => { if (!r.ok) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 400)}`); return r.json; };
const secret = readFileSync(join(home, 'runtime', 'local-grant.secret'), 'utf8').trim();
let grant;
for (const port of ports.split(',')) {
  api = `http://127.0.0.1:${port}`;
  const r = await call('POST', '/.well-known/station/v1/pairing/local-grant', { secret, deviceName: 'update-proof', clientInstanceId: crypto.randomUUID() }).catch(() => undefined);
  if (r?.ok && r.json?.credential) { grant = r.json; break; }
}
if (!grant) throw new Error(`no port of ${ports} signed in`);
auth = { authorization: `Bearer ${grant.credential}` };
const r = await call('POST', '/acp/connections', { id: 'busy', name: 'Busy', command: process.execPath, args: [join(import.meta.dirname, 'busy-agent.mjs'), record], enabled: true });
if (!r.ok && r.status !== 409) must('connection', r);
let slug;
for (let i = 0; i < 90 && !slug; i++) {
  const list = must('agents', await call('GET', '/api/agents')); const all = list.data ?? list;
  slug = Array.isArray(all) ? all.find((a) => /busy/i.test(`${a.slug} ${a.name}`))?.slug : undefined; if (!slug) await sleep(1000);
}
if (!slug) {
  const made = must('agent', await call('POST', '/api/agents', { name: 'Busy', slug: 'busy', execution: { agentConnectionId: 'busy' } })); slug = made.data?.slug ?? made.slug ?? 'busy';
}
// Words that no other chat has, so that data.mjs can find exactly this one again.
const text = `Work until you are stopped. ${crypto.randomUUID()}`;
// First only looks, until the agent can be used; then starts the chat once. Whatever comes back, it is not started a second time.
let usable = false;
for (let i = 0; i < 60 && !usable; i++) {
  const list = must('agents', await call('GET', '/api/agents')); const agent = (list.data ?? list).find((a) => a.slug === slug);
  usable = agent !== undefined && !agent.unavailableReason; if (!usable) await sleep(1000);
}
if (!usable) throw new Error('the agent cannot be used');
const started = await call('POST', '/api/orchestration/chat', { target: { environment: { kind: 'current' }, agent: slug, workspace: { kind: 'directory', cwd: folder } }, message: text, conversationId: `proof:${crypto.randomUUID()}`, clientTurnId: crypto.randomUUID() });
const chat = must('chat', started).data;
if (!chat?.sessionId) throw new Error('the chat has no id');
writeFileSync(join(folder, 'busy-chat.json'), JSON.stringify({ sessionId: chat.sessionId, text }));
for (let i = 0; i < 60; i++) { if (existsSync(record)) { console.log(`agent at work (${slug})`); process.exit(0); } await sleep(500); }
throw new Error('the agent never got the message');
