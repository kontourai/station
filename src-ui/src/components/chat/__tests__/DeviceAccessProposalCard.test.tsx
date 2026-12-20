// @vitest-environment jsdom
import type { DeviceAccessProposal } from '@kontourai/station-contracts/device-toolchain';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  authorizeScope,
  click,
  renderInQueryClient,
} from '../../../workspace-panes/__tests__/deviceWorkspacePaneHarness';
import { ConversationConnectionProvider } from '../../conversation/ConversationConnectionContext';
import { ToolCallDisplay } from '../ToolCallDisplay';

const SCOPE = {
  apiBase: 'http://device-approval.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};
const ID = '8d3ebdcf-2169-48ca-973c-00145b44a7a1';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

test.each([
  ['Allow and install', 'approve', 'approved', 'codex'],
  ['Decline', 'decline', 'declined', 'mcp'],
] as const)(
  'the chat card submits %s only after the operator clicks',
  async (label, decision, settled, engine) => {
    authorizeScope(SCOPE);
    const proposal: DeviceAccessProposal = {
      id: ID,
      state: 'pending',
      version: '0.21.12',
      expiresAt: Date.now() + 60_000,
    };
    const decisions: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(
          `${SCOPE.apiBase}/api/mobile-devices/toolchain/agent-access-proposals/${ID}`,
        );
        if (init?.method === 'POST') {
          decisions.push(JSON.parse(String(init.body)));
          proposal.state = settled;
        }
        return Response.json({ success: true, data: proposal });
      }),
    );
    const text = JSON.stringify({ ok: true, proposal });
    renderInQueryClient(
      <ConversationConnectionProvider
        value={{ apiBase: SCOPE.apiBase, requestScope: SCOPE }}
      >
        <ToolCallDisplay
          toolCall={{
            type: 'tool-invocation',
            toolName:
              engine === 'codex'
                ? 'request_device_agent_access'
                : 'station-control/request_device_agent_access',
            output:
              engine === 'codex'
                ? [{ type: 'inputText', text }]
                : { content: [{ type: 'text', text }] },
          }}
        />
      </ConversationConnectionProvider>,
    );
    const button = await screen.findByRole('button', { name: label });
    expect(
      screen.getByText(
        /control simulators and emulators.*agent-device 0\.21\.12 from npm/,
      ),
    ).toBeTruthy();
    expect(decisions).toEqual([]);
    await click(button);
    expect(await screen.findByText(`Device access ${settled}`)).toBeTruthy();
    expect(decisions).toEqual([{ decision }]);
  },
);

const PROPOSAL_URL = `${SCOPE.apiBase}/api/mobile-devices/toolchain/agent-access-proposals/${ID}`;
const UPDATE_URL = `${SCOPE.apiBase}/api/mobile-devices/toolchain/update`;

function renderApprovedCard(
  answer: (url: string, init?: RequestInit) => Response,
) {
  authorizeScope(SCOPE);
  const calls: Array<{ url: string; body?: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return answer(url, init);
    }),
  );
  const text = JSON.stringify({
    ok: true,
    proposal: {
      id: ID,
      state: 'pending',
      version: '0.21.12',
      expiresAt: Date.now() + 60_000,
    },
  });
  renderInQueryClient(
    <ConversationConnectionProvider
      value={{ apiBase: SCOPE.apiBase, requestScope: SCOPE }}
    >
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolName: 'station-control/request_device_agent_access',
          output: { content: [{ type: 'text', text }] },
        }}
      />
    </ConversationConnectionProvider>,
  );
  return calls;
}

const approved = (install?: unknown) =>
  ({
    id: ID,
    state: 'approved',
    version: '0.21.12',
    expiresAt: Date.now() + 60_000,
    ...(install === undefined ? {} : { install }),
  }) as DeviceAccessProposal;

test('an approval whose install failed says so, and Retry reinstalls through Device setup without re-enabling access', async () => {
  let proposal = approved({
    state: 'failed',
    reason: 'install-failed',
    retryable: true,
  });
  const calls = renderApprovedCard((url) => {
    if (url === UPDATE_URL) {
      proposal = approved({ state: 'installing' });
      return Response.json({ success: true, data: {} }, { status: 202 });
    }
    return Response.json({ success: true, data: proposal });
  });
  expect(
    await screen.findByText(
      /Device access approved, but installing agent-device 0\.21\.12 failed\. npm did not finish the install\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByText('Device access approved')).toBeNull();
  expect(
    screen.getByText(
      'Agents can still control devices through the device helper.',
    ),
  ).toBeTruthy();

  await click(screen.getByRole('button', { name: 'Retry' }));
  expect(
    await screen.findByText(
      'Device access approved. Installing agent-device 0.21.12…',
    ),
  ).toBeTruthy();
  expect(calls.filter((call) => call.url === UPDATE_URL)).toEqual([
    { url: UPDATE_URL, body: { tool: 'agent-device' } },
  ]);
  // Retry never goes through the access switch or the decision.
  expect(
    calls.every(
      (call) =>
        call.url === UPDATE_URL ||
        (call.url === PROPOSAL_URL && call.body === undefined),
    ),
  ).toBe(true);
});

test('a Retry refused because access was revoked says the agent can ask again', async () => {
  renderApprovedCard((url) =>
    url === UPDATE_URL
      ? Response.json({ success: false, code: 'not-set-up' }, { status: 409 })
      : Response.json({
          success: true,
          data: approved({
            state: 'failed',
            reason: 'install-failed',
            retryable: true,
          }),
        }),
  );
  await click(await screen.findByRole('button', { name: 'Retry' }));
  expect(
    await screen.findByText(
      'Agent access is off now. The agent can ask again.',
    ),
  ).toBeTruthy();
});

test('a failure Station cannot retry names the reason and offers no Retry', async () => {
  renderApprovedCard(() =>
    Response.json({
      success: true,
      data: approved({
        state: 'failed',
        reason: 'package-manager-unavailable',
        retryable: false,
      }),
    }),
  );
  expect(
    await screen.findByText(
      /failed\. Station could not find a supported Node\.js with npm\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('an install still running shows progress, then the installed version', async () => {
  let proposal = approved({ state: 'installing' });
  renderApprovedCard(() => Response.json({ success: true, data: proposal }));
  const progress = await screen.findByText(
    'Device access approved. Installing agent-device 0.21.12…',
  );
  expect(progress.getAttribute('role')).toBe('status');
  expect(screen.queryByText('Device access approved')).toBeNull();
  proposal = approved({ state: 'installed', version: '0.21.12' });
  // The card polls while the install runs.
  expect(
    await screen.findByText(
      'Device access approved. agent-device 0.21.12 is installed.',
      {},
      { timeout: 5000 },
    ),
  ).toBeTruthy();
});

test.each([
  ['an older host that sends no install', undefined],
  [
    'a newer host with an install state this client does not know',
    {
      state: 'verifying-signature',
    },
  ],
])('%s reads as a plain approval', async (_name, install) => {
  renderApprovedCard(() =>
    Response.json({ success: true, data: approved(install) }),
  );
  expect(await screen.findByText('Device access approved')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('a chat that cannot decide shows the request in its frame, says where to decide it, and reads nothing', async () => {
  authorizeScope(SCOPE);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const text = JSON.stringify({
    ok: true,
    proposal: {
      id: ID,
      state: 'pending',
      version: '0.21.12',
      expiresAt: Date.now() + 60_000,
    },
  });
  renderInQueryClient(
    <ConversationConnectionProvider
      value={{
        apiBase: SCOPE.apiBase,
        requestScope: SCOPE,
        record: { readOnly: true },
      }}
    >
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolName: 'station-control/request_device_agent_access',
          output: { content: [{ type: 'text', text }] },
        }}
      />
    </ConversationConnectionProvider>,
  );
  const card = await screen.findByRole('region', {
    name: 'Device access request',
  });
  expect(card.textContent).toContain(
    'Open the chat on this Station to decide the device access request.',
  );
  expect(
    screen.queryByRole('button', { name: 'Allow and install' }),
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
