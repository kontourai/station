/**
 * `station environment people sign-ins | mine <sign-in> | not-mine <sign-in>`:
 * the owner's answer to "Is <sign-in> you?" on a Station without the app,
 * from the terminal on Station's computer. It uses the same address as the
 * page (`POST /api/pairing/logins/owner`) with the operator credential, and no
 * new rule: Station refuses its own agent tools there, as on the page.
 *
 * Answering asks at a terminal and only there: the owner types the sign-in's
 * name, and there is no `--force`. That is a hurdle against accident and
 * habit, not a wall: an agent with a full shell under the same user can
 * imitate a terminal.
 */
import { ownLoginWarning } from '@kontourai/station-contracts/pairing-login-copy';
import { terminalSafeText } from './terminal-safe.js';

export const SIGN_IN_USAGE = [
  'station environment people sign-ins [--json] [--api-base=<loopback-url>|--station=<name>]',
  'station environment people mine <sign-in> [--api-base=<loopback-url>|--station=<name>]',
  'station environment people not-mine <sign-in> [--api-base=<loopback-url>|--station=<name>]',
] as const;

type Request = (path: string, init?: RequestInit) => Promise<unknown>;

interface LoginAnswer {
  login: string;
  decision: 'mine' | 'keep' | 'open';
  ownLogin?: boolean;
}

interface ListedDevice {
  id: string;
  name?: string;
  revokedAt?: number | null;
  login?: { login?: string };
}

interface SignIn {
  answer: LoginAnswer;
  devices: string[];
  tokens: number;
}

/** What Station says about each Tailscale sign-in, and what hangs on it. */
async function readSignIns(request: Request): Promise<SignIn[]> {
  const listed = (await request('/api/pairing/devices')) as {
    loginAnswers?: LoginAnswer[];
    devices?: ListedDevice[];
  };
  const answers = listed.loginAnswers;
  if (!Array.isArray(answers))
    throw new Error(
      'Station didn’t list its Tailscale sign-ins. See them under Manage Station › Devices with access.',
    );
  const people = (
    (await request('/api/pairing/people')) as {
      people?: { principalId: string; tokens: unknown[] }[];
    }
  ).people;
  return answers.map((answer) => ({
    answer,
    devices: (listed.devices ?? [])
      .filter(
        (device) =>
          !device.revokedAt &&
          device.login?.login?.toLowerCase() === answer.login.toLowerCase(),
      )
      .map((device) => terminalSafeText(device.name ?? device.id)),
    tokens:
      people?.find(
        (person) =>
          person.principalId.toLowerCase() ===
          `human:tailscale-serve:${answer.login.toLowerCase()}`,
      )?.tokens.length ?? 0,
  }));
}

const STATE = {
  open: 'not answered',
  mine: 'it’s you',
  keep: 'somebody else’s',
} as const;

function underIt(signIn: SignIn): string {
  const parts = [
    signIn.devices.length
      ? `devices: ${signIn.devices.join(', ')}`
      : 'no device listed',
    `${signIn.tokens} access token${signIn.tokens === 1 ? '' : 's'}`,
  ];
  return `${parts.join('; ')}. Chats and automations made under it go with it.`;
}

export interface SignInDependencies {
  write: (line: string) => void;
  isInteractive: boolean;
  /** One typed line from the terminal (`readTerminalAnswer`). */
  readLine?: (question: string) => Promise<string>;
}

const BROWSER_WAY =
  'Run it in a terminal on Station’s computer and type the sign-in’s name, or answer in the browser there: open Station with “station open”, then Manage Station › Devices with access.';

export async function runSignInCommand(
  action: 'sign-ins' | 'mine' | 'not-mine',
  login: string | undefined,
  json: boolean,
  request: Request,
  deps: SignInDependencies,
): Promise<void> {
  const signIns = await readSignIns(request);
  if (action === 'sign-ins') {
    if (json) {
      deps.write(JSON.stringify({ signIns }, null, 2));
      return;
    }
    if (signIns.length === 0) {
      deps.write('No Tailscale sign-ins are listed on this Station.');
      return;
    }
    for (const signIn of signIns) {
      const name = terminalSafeText(signIn.answer.login);
      deps.write(
        `${name}  ${STATE[signIn.answer.decision]}${signIn.answer.ownLogin ? ' · this computer’s sign-in' : ''}`,
      );
      deps.write(`    ${underIt(signIn)}`);
    }
    const open = signIns.filter(({ answer }) => answer.decision === 'open');
    if (open.length > 0) {
      deps.write('');
      deps.write(
        'Answer with: station environment people mine <sign-in>, or: station environment people not-mine <sign-in>',
      );
    }
    return;
  }

  const signIn = signIns.find(
    ({ answer }) => answer.login.toLowerCase() === (login ?? '').toLowerCase(),
  );
  if (!signIn)
    throw new Error(
      `No Tailscale sign-in “${terminalSafeText(login ?? '')}” on this Station. See them with: station environment people sign-ins`,
    );
  const name = terminalSafeText(signIn.answer.login);
  if (!deps.isInteractive || !deps.readLine)
    throw new Error(`Answering for “${name}” needs a terminal. ${BROWSER_WAY}`);
  deps.write(`${name}: ${underIt(signIn)}`);
  deps.write(
    action === 'mine'
      ? `If “${name}” is yours, everything under it then acts as you, the Station owner, and can run commands on this computer.`
      : `If “${name}” is somebody else’s, its chats leave your list and its automations stay but don’t run. You can change this answer later.`,
  );
  // The page warns here too, in the same words: a typo
  // in the wrong place must not shut the owner's own phones out unsaid.
  if (action === 'not-mine' && signIn.answer.ownLogin)
    deps.write(ownLoginWarning(name));
  const typed = (
    await deps.readLine(
      `Type “${name}” to say it’s ${action === 'mine' ? 'yours' : 'somebody else’s'} (Enter to cancel): `,
    )
  ).trim();
  if (typed === '') {
    deps.write('Cancelled. Nothing was changed.');
    return;
  }
  if (typed.toLowerCase() !== signIn.answer.login.toLowerCase())
    throw new Error(`That isn’t “${name}”. Nothing was changed.`);
  await request('/api/pairing/logins/owner', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      login: signIn.answer.login,
      decision: action === 'mine' ? 'mine' : 'keep',
    }),
  });
  deps.write(
    action === 'mine'
      ? `“${name}” is yours now: everything under it acts as you.`
      : `“${name}” is somebody else’s now. To change it: station environment people mine ${name}, or Manage Station › Devices with access.`,
  );
}
