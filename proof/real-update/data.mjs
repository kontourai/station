// data.mjs make|read|read-chat <station home> <ports> <folder>: makes a Project, or prints what must survive an update as one line.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [what, home, ports, folder] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
const secret = readFileSync(join(home, 'runtime', 'local-grant.secret'), 'utf8').trim();
let api, auth;
for (const port of ports.split(',')) {
  const r = await fetch(`http://127.0.0.1:${port}/.well-known/station/v1/pairing/local-grant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret, deviceName: 'update-proof', clientInstanceId: crypto.randomUUID() }) }).catch(() => undefined);
  const grant = r?.ok ? await r.json().catch(() => undefined) : undefined;
  if (grant?.credential) { api = `http://127.0.0.1:${port}`; auth = { authorization: `Bearer ${grant.credential}`, 'content-type': 'application/json' }; break; }
}
if (!api) throw new Error(`no port of ${ports} signed in`);
const call = async (method, path, body) => { const r = await fetch(api + path, { method, headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) }); const text = await r.text(); if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${text.slice(0, 300)}`); return JSON.parse(text); };
if (what === 'make') { await call('POST', '/api/projects', { name: 'Kept over updates', slug: 'kept-over-updates', workingDirectory: folder }); console.log('made'); }
else {
  const environment = await (await fetch(`${api}/.well-known/station/v1`)).json();
  const list = (v) => (Array.isArray(v) ? v : (v?.data ?? v?.items ?? []));
  const projects = list(await call('GET', '/api/projects')).map((p) => p.slug).sort();
  const sessions = list(await call('GET', '/api/orchestration/sessions')).map((s) => s.conversationId ?? s.sessionId ?? s.id).sort();
  if (!projects.includes('kept-over-updates')) throw new Error(`Projects: ${projects}`);
  if (what === 'read-chat' && !sessions.length) throw new Error('no chat');
  console.log(JSON.stringify({ station: environment.environmentId, projects, sessions }));
}
