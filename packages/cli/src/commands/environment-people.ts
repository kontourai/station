/**
 * `station environment people`: who can connect to this Station and their
 * personal access tokens, for the operator on the Station's own computer.
 *
 * The People page reads the same list, but only with the operator credential
 * or the desktop app's local grant. An owner without the app (a headless or
 * Linux Station, opened in a browser) had no way to keep a token that waits
 * after the update, nor to see who can connect. The command line holds the
 * operator credential anyway, through the local operator channel, which proves
 * the loopback listener before the credential is sent.
 *
 * Keeping and revoking go through the same addresses as the People page.
 * Station’s own agent tools can’t keep or revoke a waiting token. Keeping one
 * always asks at the terminal: there is no number to type, as `access approve`
 * has, so `--force` can’t stand in for the answer. Revoking asks too, or takes
 * `--force` for a script.
 */
import {
  type PersonalAccessToken,
  type PersonalTokenWaiting,
  tokenWaitsForOwner,
} from '@kontourai/station-contracts/personal-tokens';
import type { StationPerson } from '@kontourai/station-contracts/station-groups';
import {
  runSignInCommand,
  SIGN_IN_USAGE,
} from './environment-people-sign-ins.js';
import { terminalSafeText } from './terminal-safe.js';

export const PEOPLE_USAGE = [
  'station environment people [list] [--json] [--api-base=<loopback-url>|--station=<name>]',
  'station environment people keep <token-id> [--api-base=<loopback-url>|--station=<name>]',
  'station environment people revoke <token-id> [--force] [--api-base=<loopback-url>|--station=<name>]',
  ...SIGN_IN_USAGE,
] as const;

export interface PeopleCommandDependencies {
  write: (line: string) => void;
  isInteractive: boolean;
  confirm?: (question: string) => Promise<boolean>;
  /** One typed line from the terminal, for answering a sign-in by its name. */
  readLine?: (question: string) => Promise<string>;
  /**
   * Opens the local operator channel (it proves the loopback listener before
   * the operator credential is sent) and returns its request. Called only
   * after the arguments were checked.
   */
  openChannel: () => Promise<
    (path: string, init?: RequestInit) => Promise<unknown>
  >;
  now?: () => number;
}

const WAITING_WORDS: Record<PersonalTokenWaiting, string> = {
  'maker-not-recorded':
    'waits for you: made before Station recorded which device made it',
  'maker-not-found':
    'waits for you: Station can’t tell what became of the device that made it',
  'maker-unconfirmed':
    'waits for your answer about the device that made it: Manage Station › Devices with access',
  'maker-narrowed':
    'opens nothing: the device that made it may not read any more',
};

const OPENS_NOTHING = 'opens nothing any more';

interface FoundToken {
  person: StationPerson;
  token: PersonalAccessToken;
}

function usage(): Error {
  return new Error(
    `Usage:\n${PEOPLE_USAGE.map((line) => `  ${line}`).join('\n')}`,
  );
}

function parsePeople(value: unknown): StationPerson[] {
  const people = (value as { people?: unknown } | null)?.people;
  if (!Array.isArray(people))
    throw new Error('Station returned an invalid list of people.');
  return people as StationPerson[];
}

function day(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

function tokenLine(token: PersonalAccessToken, now: number): string {
  const state = token.waiting
    ? (WAITING_WORDS[token.waiting] ?? `waits (${token.waiting})`)
    : token.effectiveScope
      ? `works: ${token.effectiveScope}`
      : OPENS_NOTHING;
  const ends =
    token.expiresAt === null
      ? 'never expires'
      : token.expiresAt <= now
        ? `expired ${day(token.expiresAt)}`
        : `expires ${day(token.expiresAt)}`;
  const used = token.lastUsedAt === null ? 'never' : day(token.lastUsedAt);
  return `    ${terminalSafeText(token.name)}  [${token.id}]  ${state}; made ${day(token.createdAt)}, last used ${used}, ${ends}`;
}

function describe(people: StationPerson[], now: number): string[] {
  if (people.length === 0)
    return [
      'No other people and no access tokens are listed. For devices, run: station environment access devices',
    ];
  const lines: string[] = [];
  for (const person of people) {
    const name = terminalSafeText(person.displayName);
    const devices = person.devices.length;
    lines.push(
      person.stationOwner
        ? `${name} (your own access tokens)`
        : `${name}  ${terminalSafeText(person.principalId)}  group ${person.group}${devices ? `, ${devices} device${devices === 1 ? '' : 's'}` : ''}`,
    );
    for (const device of person.devices)
      lines.push(
        `    device: ${terminalSafeText(device.name)}  ${device.effectiveScope}`,
      );
    if (person.tokens.length === 0) lines.push('    no access tokens');
    for (const token of person.tokens) lines.push(tokenLine(token, now));
  }
  const waiting = people.flatMap((p) => p.tokens).filter(tokenWaitsForOwner);
  if (waiting.length > 0)
    lines.push(
      '',
      `${waiting.length} token${waiting.length === 1 ? ' waits' : 's wait'} for you. Keep one with: station environment people keep <token-id>`,
    );
  return lines;
}

function findToken(
  people: StationPerson[],
  id: string,
): FoundToken | undefined {
  for (const person of people) {
    const token = person.tokens.find((entry) => entry.id === id);
    if (token) return { person, token };
  }
  return undefined;
}

/** Who a kept token acts as, said to the owner. */
function actsAs(person: StationPerson): string {
  return person.stationOwner ? 'you' : terminalSafeText(person.displayName);
}

function keepOneQuestion(token: PersonalAccessToken, person: StationPerson) {
  return `Keep “${terminalSafeText(token.name)}”? It works again: anything that has it acts as ${actsAs(person)}. Keep it only if you know what uses it.`;
}

/**
 * The person at the terminal answers. Only revoking takes `--force` instead
 * (`force` is then `true` or `false`); keeping passes `undefined`: always asked.
 */
async function ask(
  question: string,
  force: boolean | undefined,
  what: string,
  deps: PeopleCommandDependencies,
): Promise<boolean> {
  if (force === true) return true;
  if (!deps.isInteractive || !deps.confirm)
    throw new Error(
      force === undefined
        ? `${what} needs a person at the terminal: run it there and answer the question.`
        : `${what} needs a person at the terminal: run it there and answer, or pass --force.`,
    );
  return deps.confirm(question);
}

/** A refusal Station gives for a token, said as what to do. */
function tokenRefusal(error: unknown): never {
  const signal = error as { status?: unknown; code?: unknown } | null;
  if (signal?.code === 'not_found' || signal?.status === 404)
    throw new Error(
      'That token no longer waits or no longer exists. See the list with: station environment people',
    );
  if (signal?.code === 'tokens_unavailable')
    throw new Error('Tokens can’t be changed on this Station right now.');
  throw error;
}

/** Runs `station environment people …` once the operator channel is open. */
export async function runPeopleCommand(
  positionals: readonly string[],
  flags: Record<string, string | boolean>,
  deps: PeopleCommandDependencies,
): Promise<void> {
  const action = positionals[0] ?? 'list';
  const operand = positionals[1];
  const allowed: Record<string, readonly string[]> = {
    list: ['json', 'api-base', 'station'],
    // One at a time: nobody keeps tokens they weren't shown one by one.
    keep: ['api-base', 'station'],
    revoke: ['force', 'api-base', 'station'],
    'sign-ins': ['json', 'api-base', 'station'],
    // No --force: answering for a sign-in is typed at a terminal, or not at all.
    mine: ['api-base', 'station'],
    'not-mine': ['api-base', 'station'],
  };
  const names = allowed[action];
  if (!names || Object.keys(flags).some((flag) => !names.includes(flag)))
    throw usage();
  for (const flag of ['json', 'force'])
    if (flags[flag] !== undefined && flags[flag] !== true) throw usage();
  if (positionals.length > 2) throw usage();
  if (action === 'list' && operand !== undefined) throw usage();
  if (action === 'keep' && operand === undefined) throw usage();
  if (action === 'revoke' && operand === undefined) throw usage();
  if (action === 'sign-ins' && operand !== undefined) throw usage();
  if ((action === 'mine' || action === 'not-mine') && operand === undefined)
    throw usage();

  if (action === 'sign-ins' || action === 'mine' || action === 'not-mine') {
    await runSignInCommand(
      action,
      operand,
      flags.json === true,
      await deps.openChannel(),
      {
        write: deps.write,
        isInteractive: deps.isInteractive,
        readLine: deps.readLine,
      },
    );
    return;
  }

  const request = await deps.openChannel();
  const people = parsePeople(await request('/api/pairing/people'));
  const now = (deps.now ?? Date.now)();

  if (action === 'list') {
    if (flags.json === true) deps.write(JSON.stringify({ people }, null, 2));
    else for (const line of describe(people, now)) deps.write(line);
    return;
  }

  const found = findToken(people, operand ?? '');
  if (!found)
    throw new Error(
      `No access token ${terminalSafeText(operand ?? '')}. See the list with: station environment people`,
    );
  const { person, token } = found;
  const label = `“${terminalSafeText(token.name)}” of ${terminalSafeText(person.displayName)}`;
  const path = `/api/pairing/people/${encodeURIComponent(person.principalId)}/tokens/${encodeURIComponent(token.id)}`;

  if (action === 'keep') {
    if (!tokenWaitsForOwner(token))
      throw new Error(
        token.waiting
          ? `${label} ${WAITING_WORDS[token.waiting] ?? 'waits'}; keeping it here doesn’t change that.`
          : token.effectiveScope
            ? `${label} already works; there is nothing to keep.`
            : `${label} opens nothing any more, and keeping it can’t change that. Make a new token instead.`,
      );
    // What it is, as the list says it, before the question.
    deps.write(tokenLine(token, now));
    if (
      !(await ask(
        keepOneQuestion(token, person),
        undefined,
        'Keeping a token',
        deps,
      ))
    ) {
      deps.write('Cancelled. Nothing was kept.');
      return;
    }
    await request(`${path}/keep`, { method: 'POST' }).catch(tokenRefusal);
    deps.write(`Kept ${label}. Anything using it works again.`);
    return;
  }

  // revoke
  if (
    !(await ask(
      `Revoke ${label}? Anything using it stops working immediately. This can’t be undone.`,
      flags.force === true,
      'Revoking a token',
      deps,
    ))
  ) {
    deps.write('Cancelled. Nothing was revoked.');
    return;
  }
  await request(path, { method: 'DELETE' }).catch(tokenRefusal);
  deps.write(`Revoked ${label}.`);
}
