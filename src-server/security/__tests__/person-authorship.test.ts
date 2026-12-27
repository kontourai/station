/**
 * The person checks, principal by principal. `personTypedRequest` is what
 * settles Station's own question about a chat's default tools (#6067 second
 * review, finding 1); `agentAttributableRequest` is what the Task status
 * route refuses; `personInStationClientRequest` guards removing a text from a
 * Task's history. Each principal is bound as the auth boundary binds it.
 */
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import { describe, expect, test } from 'vitest';
import {
  agentAttributableRequest,
  personCredentialRequest,
  personInStationClientRequest,
  personTypedRequest,
} from '../person-authorship.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../runtime-request-security.js';

const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator',
  authority: 'operator-credential',
  source: 'bearer',
};
const device = (
  deviceKind: 'device' | 'delegation',
): RuntimeAuthenticatedRequestPrincipal => ({
  kind: 'credential',
  credential: deviceKind,
  authority: 'device-credential',
  deviceId: `${deviceKind}-1`,
  deviceKind,
  source: 'bearer',
});
const INTERNAL: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'internal',
  credential: 'internal',
  authority: undefined,
  source: 'bearer',
};

function request(
  principal: RuntimeAuthenticatedRequestPrincipal | undefined,
  headers: Record<string, string> = {},
): Request {
  const made = new Request('http://station.test/api/orchestration/commands', {
    method: 'POST',
    headers,
  });
  if (principal) setRuntimeAuthenticatedRequestPrincipal(made, principal);
  return made;
}
const surface = (name: string) => ({
  [CLIENT_ORIGIN_HEADER]: `1;${name};9.9.9+abcdef0`,
});
const MARKED = { 'x-station-control-origin': 'agent-tool' };

const ROWS: Array<
  [
    string,
    Request,
    { typed: boolean; credential: boolean; agentAttributable: boolean },
  ]
> = [
  [
    'the operator in the web app',
    request(OPERATOR, surface('web')),
    { typed: true, credential: true, agentAttributable: false },
  ],
  [
    'the operator in the desktop app',
    request(OPERATOR, surface('desktop')),
    { typed: true, credential: true, agentAttributable: false },
  ],
  [
    'a person’s paired phone',
    request(device('device'), surface('mobile')),
    { typed: true, credential: true, agentAttributable: false },
  ],
  [
    'the CLI under the operator’s credential',
    request(OPERATOR, surface('cli')),
    { typed: false, credential: true, agentAttributable: false },
  ],
  [
    'an MCP client under the operator’s credential',
    request(OPERATOR, surface('mcp')),
    { typed: false, credential: true, agentAttributable: false },
  ],
  [
    'the operator’s credential with no client surface',
    request(OPERATOR),
    { typed: false, credential: true, agentAttributable: false },
  ],
  [
    'the web surface carrying Station’s agent-tool marker',
    request(OPERATOR, { ...surface('web'), ...MARKED }),
    { typed: false, credential: false, agentAttributable: true },
  ],
  [
    'Station’s internal principal, claiming the web surface',
    request(INTERNAL, surface('web')),
    { typed: false, credential: false, agentAttributable: true },
  ],
  [
    'another Station’s delegation device, claiming the web surface',
    request(device('delegation'), surface('web')),
    { typed: false, credential: false, agentAttributable: true },
  ],
  [
    'a request with no authenticated principal',
    request(undefined, surface('web')),
    { typed: false, credential: false, agentAttributable: false },
  ],
];

describe('the person checks, by principal', () => {
  test.each(ROWS)('%s', (_label, made, expected) => {
    expect({
      typed: personTypedRequest(made),
      credential: personCredentialRequest(made),
      agentAttributable: agentAttributableRequest(made),
    }).toEqual(expected);
  });

  test.each([
    ['the operator in the web app', OPERATOR, surface('web'), true],
    ['a paired phone', device('device'), surface('mobile'), true],
    ['the CLI, as an agent’s shell runs it', OPERATOR, surface('cli'), false],
    ['an MCP client', OPERATOR, surface('mcp'), false],
    ['no client surface', OPERATOR, {}, false],
    ['an agent’s tool', OPERATOR, { ...surface('web'), ...MARKED }, false],
    ['Station itself', INTERNAL, surface('web'), false],
    ['another Station', device('delegation'), surface('web'), false],
  ])('in Station’s own window: %s', (_label, principal, headers, expected) => {
    expect(
      personInStationClientRequest(
        request(principal, headers as Record<string, string>),
      ),
    ).toBe(expected);
  });

  test('a device the route resolved as a delegation grant is refused whatever the principal says', () => {
    const made = request(device('device'), surface('web'));
    expect(personTypedRequest(made, 'delegation')).toBe(false);
    expect(personCredentialRequest(made, 'delegation')).toBe(false);
    expect(agentAttributableRequest(made, 'delegation')).toBe(true);
    expect(personInStationClientRequest(made, 'delegation')).toBe(false);
  });
});
