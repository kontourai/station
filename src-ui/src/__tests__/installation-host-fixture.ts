import type {
  InstallationRecord,
  InstallationResult,
} from '@kontourai/station-contracts/acp';
import {
  type InstallationEvent,
  move,
} from '../../../src-server/services/engines/installation-record';

export const INSTALLER_TERMINAL = '51d5b28e-d89a-4aba-99f9-063f854a2958';

type Request = { method: string; path: string; body?: Record<string, string> };

/**
 * A host's one installation, for a page to talk to: the server's own record
 * and rules, with the process stood in for. A test moves it on by hand
 * (`finish`, `becomes`), and may lose a request on its way there or back.
 */
export function installationHost({
  names = {},
  record,
}: {
  names?: Record<string, string>;
  record?: Partial<InstallationRecord>;
} = {}) {
  const host = {
    record: {
      state: 'none',
      number: 'fixture.1',
      ...record,
    } as InstallationRecord,
    /** Every request about it, as it arrives. */
    requests: [] as Request[],
    /** Installers that really began. */
    launches: 0,
    /** Another device's, until this page starts one. */
    elsewhere: false,
    /** It stays there until the test moves it on. */
    staysPreparing: false,
    staysEnding: false,
    /** The next change is lost before or after the host has acted on it. */
    lose: undefined as 'before' | 'after' | undefined,
    /** How many reads fail from now on. */
    failingReads: 0,
    /** The next start is refused with this code. */
    refuse: undefined as { code: string; error: string } | undefined,
    terminalId: INSTALLER_TERMINAL,
    /** Before a read is answered: a test may have it end by then. */
    beforeRead: () => {},
    /** What a page does besides: a terminal appears, or stands still. */
    changed: (_record: InstallationRecord) => {},
    becomes(event: Record<string, unknown> & { kind: string }) {
      const next = move(host.record, {
        number: host.record.number,
        ...event,
      } as InstallationEvent);
      if (!next) return false;
      host.record = next;
      host.changed(next);
      return true;
    },
    begin() {
      if (host.becomes({ kind: 'begun', terminalId: host.terminalId }))
        host.launches += 1;
    },
    /** Its process is over; `result` is what the host makes of its end. */
    finish(result: InstallationResult) {
      host.becomes({ kind: 'gone', result });
    },
    requested: (method: string, path = '') =>
      host.requests.filter(
        (one) =>
          one.method === method && one.path === `/acp/installation${path}`,
      ),
    /** Answers what is about the installation, and nothing else. */
    async answer(
      path: string,
      method: string,
      sent?: unknown,
    ): Promise<Response | undefined> {
      if (!path.startsWith('/acp/installation')) return undefined;
      const body =
        typeof sent === 'string'
          ? (JSON.parse(sent) as Record<string, string>)
          : undefined;
      host.requests.push({ method, path, ...(body ? { body } : {}) });
      const lost = () => new TypeError('connection lost');
      if (method === 'GET') {
        if (host.failingReads > 0) {
          host.failingReads -= 1;
          throw lost();
        }
        host.beforeRead();
        return reply(200, { success: true, data: shown() });
      }
      const { lose, refuse } = host;
      host.lose = undefined;
      if (lose === 'before') throw lost();
      const answered = act(method, path, body ?? {}, refuse);
      if (lose === 'after') throw lost();
      return answered;
    },
  };
  const shown = () => ({
    ...host.record,
    ...(host.elsewhere ? { startedElsewhere: true } : {}),
  });
  const refused = (code: string, error: string) =>
    reply(409, { success: false, code, error, record: shown() });
  function act(
    method: string,
    path: string,
    { number, id = '' }: Record<string, string>,
    refuse: (typeof host)['refuse'],
  ) {
    const { state, tool } = host.record;
    const starts = method === 'POST' && path === '/acp/installation';
    if (starts && refuse) {
      host.refuse = undefined;
      return refused(refuse.code, refuse.error);
    }
    if (starts && tool && state !== 'none' && state !== 'ended')
      return refused(
        'installation-running',
        `${tool.name} is being installed. Wait for it to finish.`,
      );
    if (path.endsWith('/check'))
      return reply(200, { success: true, data: shown() });
    const event = starts
      ? { kind: 'start', number, tool: { id, name: names[id] ?? id } }
      : { kind: path.endsWith('/clear') ? 'clear' : 'stop', number };
    if (!host.becomes(event))
      return refused('installation-changed', 'This is how it stands by now.');
    if (starts) host.elsewhere = false;
    const data = shown();
    // The rest happens after the answer.
    if (host.record.state === 'preparing' && !host.staysPreparing) host.begin();
    if (host.record.state === 'ending' && !host.staysEnding)
      if (host.record.terminalId) host.finish({ exitCode: null });
      else host.becomes({ kind: 'not-begun', reason: '' });
    return reply(200, { success: true, data });
  }
  return host;
}

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
