// data.mjs make|remember|compare <station home> <ports> <folder> [chat]
// make: a Project. remember: writes down which Station, which Project and, with "chat", which chat is there. compare: whether exactly these are
// still there: the same Station, the same Project (its id and folder, not only its name) and the same chat with the person's own words in it.
// Prints one line of fixed words, numbers and yes or no; no names, ids or texts. Ends with 0 when it is all there, 3 when something is
// missing or different, 4 when a question got no usable answer.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const [what, home, ports, folder, withChat] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
const kept = join(folder, 'remembered.json'), busy = join(folder, 'busy-chat.json');
const SLUG = 'kept-over-updates', BUDGET = Number(process.env.TRIAL_BUDGET_MS ?? 60_000);
const said = { what, all: false, questions: {} };
const end = (code) => { said.all = code === 0; console.log(JSON.stringify(said)); process.exit(code); };
// The only codes that may get out of an answer. Everything else is "other".
const CODES = new Set(['local_grant_forbidden', 'authentication_required', 'insufficient_scope', 'rate_limited', 'not_found', 'conflict', 'service_unavailable']);
const codeOf = (body) => [body?.code, body?.error?.code, body?.error].find((c) => CODES.has(c)) ?? 'other';
const filled = (v) => typeof v === 'string' && v.trim() !== '';

// One question, for at most BUDGET in all. `good` says whether an answer can be used. A question that makes something (`once`) is asked
// once: also after a refusal or a silence it may have been done. Only the sign-in's own limit (`limited`) says so before it makes anything.
async function ask(name, method, path, good, { auth, body, base, once = false, limited = false } = {}) {
  const until = Date.now() + BUDGET; let last = { status: 0, code: 'not-asked', tries: 0 };
  for (let tries = 1; Date.now() < until; tries++) {
    let again = !once;
    try {
      const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...auth }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, Math.min(15_000, until - Date.now()))) });
      const json = await r.json().catch(() => undefined);
      if (r.ok && good(json)) { said.questions[name] = { status: r.status, tries }; return json; }
      last = { status: r.status, code: r.ok ? 'unusable-answer' : codeOf(json), tries };
      again ||= limited && r.status === 429 && last.code === 'rate_limited';
    } catch (error) { last = { status: 0, code: error.name === 'TimeoutError' ? 'timeout' : 'no-connection', tries }; }
    if (!again) break;
    await sleep(Math.max(0, Math.min(1000, until - Date.now())));
  }
  said.questions[name] = last;
  return undefined;
}
const need = (answer) => answer ?? end(4);
const envelope = (v) => v?.success === true && Array.isArray(v.data);

// The one port that is this Station's own: the others do not know the handshake.
let base, station; const search = Date.now() + BUDGET;
while (!base && Date.now() < search) {
  for (const port of ports.split(',')) {
    const r = await fetch(`http://127.0.0.1:${port}/.well-known/station/v1`, { signal: AbortSignal.timeout(Math.max(1, Math.min(5000, search - Date.now()))) }).catch(() => undefined);
    const id = r?.ok ? (await r.json().catch(() => undefined))?.environmentId : undefined;
    if (filled(id)) { base = `http://127.0.0.1:${port}`; station = id; break; }
  }
  if (!base) await sleep(Math.max(0, Math.min(1000, search - Date.now())));
}
if (!base) { said.questions.identity = { status: 0, code: 'no-identity' }; end(4); }
const secret = readFileSync(join(home, 'runtime', 'local-grant.secret'), 'utf8').trim();
const grant = need(await ask('sign-in', 'POST', '/.well-known/station/v1/pairing/local-grant', (v) => filled(v?.credential), { base, once: true, limited: true, body: { secret, deviceName: 'update-proof', clientInstanceId: crypto.randomUUID() } }));
const auth = { authorization: `Bearer ${grant.credential}` };
const same = (a, b) => filled(a) && filled(b) && resolve(a).toLowerCase() === resolve(b).toLowerCase();
const projects = async (name) => need(await ask(name, 'GET', '/api/projects', envelope, { base, auth })).data;

if (what === 'make') {
  const made = await ask('make', 'POST', '/api/projects', (v) => v?.success === true, { base, auth, once: true, body: { name: 'Kept over updates', slug: SLUG, workingDirectory: folder } });
  // Whatever the answer was, only a look tells whether it was made.
  const there = (await projects('made')).filter((p) => p.slug === SLUG);
  said.answered = made !== undefined; said.projectThere = there.length === 1 && filled(there[0].id) && same(there[0].workingDirectory, folder);
  end(said.projectThere ? 0 : 3);
}

const now = { station };
const mine = (await projects('projects')).filter((p) => p.slug === SLUG);
now.project = mine.length === 1 && filled(mine[0].id) && same(mine[0].workingDirectory, folder) ? mine[0].id : undefined;
if (withChat === 'chat') {
  // Exactly the chat that make-busy.mjs has started, with exactly the words it has sent, which no other chat has.
  if (!existsSync(busy)) { said.questions.chat = { status: 0, code: 'no-chat-started' }; end(4); }
  const { sessionId, text } = JSON.parse(readFileSync(busy, 'utf8'));
  if (!filled(sessionId) || !filled(text)) { said.questions.chat = { status: 0, code: 'no-chat-started' }; end(4); }
  // The stored list. `/sessions` alone names only what an engine holds at this moment, so nothing after a restart.
  const listed = need(await ask('chats', 'GET', '/api/orchestration/sessions/read-model', envelope, { base, auth })).data;
  const messages = need(await ask('messages', 'GET', `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/messages`, envelope, { base, auth })).data;
  const words = (m) => (Array.isArray(m?.parts) ? m.parts : []).filter((p) => p?.type === 'text').map((p) => p.text ?? '').join('');
  now.chat = sessionId; now.text = text;
  said.chatListed = listed.filter((s) => s?.threadId === sessionId).length === 1;
  said.personsWords = messages.filter((m) => m?.role === 'user' && words(m) === text).length === 1;
  // For reading only: an answer that was cut off by the restart may end differently.
  said.messages = messages.length; said.answerBegun = messages.some((m) => m?.role === 'assistant' && words(m).trim() !== '');
}
const chatGood = withChat !== 'chat' || (said.chatListed && said.personsWords);

if (what === 'remember') {
  said.projectThere = filled(now.project);
  if (said.projectThere && chatGood) writeFileSync(kept, JSON.stringify(now));
  end(said.projectThere && chatGood ? 0 : 3);
}
if (what !== 'compare' || !existsSync(kept)) { said.questions.remembered = { status: 0, code: 'nothing-remembered' }; end(4); }
const before = JSON.parse(readFileSync(kept, 'utf8'));
said.sameStation = filled(before.station) && before.station === now.station;
said.sameProject = filled(before.project) && before.project === now.project;
said.sameChat = withChat !== 'chat' ? 'not asked' : filled(before.chat) && before.chat === now.chat && before.text === now.text && chatGood;
end(said.sameStation && said.sameProject && said.sameChat !== false ? 0 : 3);
