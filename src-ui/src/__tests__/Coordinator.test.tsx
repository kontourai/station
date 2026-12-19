// @vitest-environment jsdom
/**
 * #3628: the person's coordinator on Home and in a chat's More menu, as the
 * real components over the real hook. Only the network is stubbed, answering
 * the envelopes the coordinator routes produce.
 */
import type {
  CoordinatorDelivery,
  CoordinatorDesignation,
} from '@kontourai/station-contracts/coordinator';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CoordinatorToolsNotice } from '../components/chat-dock/CoordinatorToolsNotice';
import { useCoordinatorDockActions } from '../components/chat-dock/useCoordinatorDockActions';
import { HomeCoordinatorCard } from '../components/home/HomeCoordinatorCard';
import { COORDINATOR_PRODUCT_NAME } from '../lib/productNames';

const sessionPreview = vi.hoisted(() => ({ enabled: true }));
/**
 * The host's preview catalog as Home reads it. A current host lists the
 * graduated notes entry as on; an older host lists its own notes switch, and
 * a host from before the notes lists none.
 */
const hostCatalog = vi.hoisted(() => ({
  entries: [] as Array<{ id: string; enabled: boolean; graduated?: boolean }>,
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set([
      ...(sessionPreview.enabled ? ['coordinator-session'] : []),
      ...hostCatalog.entries
        .filter(({ id, enabled }) => id === 'coordinator-picture' && enabled)
        .map(({ id }) => id),
    ]),
}));
const CURRENT_HOST_CATALOG = [
  { id: 'coordinator-session', enabled: true },
  { id: 'coordinator-picture', enabled: true, graduated: true },
];
const API = 'http://station.test';
const authority = vi.hoisted(() => ({
  current: {
    apiBase: 'http://station.test',
    authorityKey: 'device-a',
    requiresEnrolledCredential: false,
    isCurrent: (): boolean => true,
  },
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority.current,
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));

let designation: CoordinatorDesignation | null;
let delivery: CoordinatorDelivery | undefined;
let status: number;
let calls: Array<{ method: string; body?: unknown }>;
let pictureReads: number;
/** What the notes leaf answers: 404 is a host from before the notes. */
let pictureStatus: number;
let pictureItems: Array<{
  conversationId: string;
  status: 'waiting';
  summary: string;
  updatedAt: number;
}>;

beforeEach(() => {
  designation = null;
  delivery = undefined;
  hostCatalog.entries = CURRENT_HOST_CATALOG;
  pictureStatus = 200;
  sessionPreview.enabled = true;
  status = 200;
  showToast.mockReset();
  calls = [];
  pictureReads = 0;
  pictureItems = [
    {
      conversationId: 'work-a',
      status: 'waiting',
      summary: 'Needs review',
      updatedAt: 10,
    },
  ];
  navigate.mockReset();
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, ...(body ? { body } : {}) });
      if (url === `${API}/api/orchestration/coordinator/picture`) {
        pictureReads += 1;
        if (pictureStatus !== 200)
          return Response.json(
            { success: false, error: 'Not found' },
            { status: pictureStatus },
          );
        return Response.json({
          success: true,
          data: {
            items: pictureItems,
          },
        });
      }
      if (url !== `${API}/api/orchestration/coordinator`)
        return Response.json({ success: false }, { status: 404 });
      if (status !== 200)
        return Response.json(
          { success: false, code: 'coordinator_unavailable' },
          { status },
        );
      if (method === 'PUT') {
        if (designation && !body.replace)
          return Response.json(
            { success: false, code: 'coordinator_already_designated' },
            { status: 409 },
          );
        designation = {
          conversationId: body.conversationId,
          designatedAt: '2026-10-28T09:00:00.000Z',
        };
        return Response.json({
          success: true,
          data: { designation, ...(delivery ? { delivery } : {}) },
        });
      }
      if (method === 'DELETE') {
        designation = null;
        return Response.json({ success: true, data: { undesignated: true } });
      }
      return Response.json({
        success: true,
        data: {
          designation,
          ...(designation && delivery ? { delivery } : {}),
        },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('Home coordinator card', () => {
  test('the designated chat explains a completed tools restart', async () => {
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    delivery = { wakes: 'ready', toolsPending: false, toolsRestarted: true };
    render(<CoordinatorToolsNotice conversationId="chat-houston" />, {
      wrapper: wrapper(),
    });
    expect(
      await screen.findByText(/restarted its session to pick up Station tools/),
    ).toBeTruthy();
  });

  test('unsupported tools stay visible on the card and in the designated chat, and clear when supported', async () => {
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    delivery = { wakes: 'ready', toolsPending: false, toolsUnavailable: true };
    const view = render(
      <>
        <HomeCoordinatorCard />
        <CoordinatorToolsNotice conversationId="chat-houston" />
      </>,
      { wrapper: wrapper() },
    );
    expect(
      await screen.findAllByText(/This engine can’t use Station tools/),
    ).toHaveLength(2);
    expect(
      screen.getAllByText(/Choose Claude Code for Station tools/),
    ).toHaveLength(2);
    view.unmount();
    const callsBefore = calls.length;
    delivery = { wakes: 'ready', toolsPending: false };
    render(<CoordinatorToolsNotice conversationId="chat-houston" />, {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(calls.length).toBeGreaterThan(callsBefore));
    expect(
      screen.queryByText(/This engine can’t use Station tools/),
    ).toBeNull();
  });

  test('shows the readable working picture with Coordinator chat, with no separate switch', async () => {
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(await screen.findByText('Needs review')).toBeTruthy();
    expect(screen.getByText('Needs you')).toBeTruthy();
  });

  test('shows an empty working picture after its read completes', async () => {
    pictureItems = [];
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
    expect(screen.queryByText('Loading working picture')).toBeNull();
  });

  test('an older host whose notes switch is off: Home reads no notes and keeps the coordinator', async () => {
    hostCatalog.entries = [
      { id: 'coordinator-session', enabled: true },
      { id: 'coordinator-picture', enabled: false },
    ];
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(
      await screen.findByRole('button', {
        name: `Talk to ${COORDINATOR_PRODUCT_NAME}`,
      }),
    ).toBeTruthy();
    // Let any query that would start settle: no picture is read.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pictureReads).toBe(0);
    expect(
      screen.queryByRole('heading', { name: 'Working picture' }),
    ).toBeNull();
  });

  test('a host from before the notes lists no notes entry: Home reads none and shows no error', async () => {
    hostCatalog.entries = [{ id: 'coordinator-session', enabled: true }];
    pictureStatus = 404;
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(
      await screen.findByRole('button', {
        name: `Talk to ${COORDINATOR_PRODUCT_NAME}`,
      }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pictureReads).toBe(0);
    expect(
      screen.queryByRole('heading', { name: 'Working picture' }),
    ).toBeNull();
    expect(screen.queryByText('Working picture unavailable')).toBeNull();
    expect(
      screen.getByRole('button', {
        name: `Talk to ${COORDINATOR_PRODUCT_NAME}`,
      }),
    ).toBeTruthy();
  });

  test('a failed notes read on a current host offers a retry', async () => {
    pictureStatus = 500;
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(await screen.findByText('Working picture unavailable')).toBeTruthy();
  });

  test('pins the coordinator with one action that opens its chat', async () => {
    designation = {
      conversationId: 'chat-houston',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    const open = await screen.findByRole('button', {
      name: `Talk to ${COORDINATOR_PRODUCT_NAME}`,
    });
    expect(
      screen.getByRole('heading', { name: COORDINATOR_PRODUCT_NAME }),
    ).toBeTruthy();
    fireEvent.click(open);
    expect(navigate).toHaveBeenCalledWith('/', {
      chat: 'chat-houston',
      dock: 'open',
    });
  });

  test('without one, it says what it is, then where to make one', async () => {
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(
      await screen.findByText(
        `${COORDINATOR_PRODUCT_NAME} is a chat you choose as your personal agent. Station tells it when work you can read needs you, fails or finishes.`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        `To set it up, open a chat and choose Make this ${COORDINATOR_PRODUCT_NAME} from its menu.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test.each([404, 503])(
    'a host answering %s (older, or hosted) shows nothing',
    async (code) => {
      status = code;
      const { container } = render(<HomeCoordinatorCard />, {
        wrapper: wrapper(),
      });
      await waitFor(() => expect(calls).toHaveLength(1));
      await waitFor(() => expect(container.innerHTML).toBe(''));
    },
  );
});

describe('chat More-menu coordinator rows', () => {
  test('makes the chat the coordinator, then offers to stop', async () => {
    const { result } = renderHook(() => useCoordinatorDockActions('chat-a'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]!.label).toBe(
      `Make this ${COORDINATOR_PRODUCT_NAME}`,
    );
    result.current[0]!.onSelect(document.createElement('button'));
    await waitFor(() =>
      expect(result.current[0]?.label).toBe(
        `Stop using as ${COORDINATOR_PRODUCT_NAME}`,
      ),
    );
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      conversationId: 'chat-a',
    });
  });

  test('another chat being the coordinator is an explicit replace', async () => {
    designation = {
      conversationId: 'chat-old',
      designatedAt: '2026-10-28T09:00:00.000Z',
    };
    const { result } = renderHook(() => useCoordinatorDockActions('chat-new'), {
      wrapper: wrapper(),
    });
    await waitFor(() =>
      expect(result.current[0]?.label).toBe(
        `Make this ${COORDINATOR_PRODUCT_NAME} instead`,
      ),
    );
    result.current[0]!.onSelect(document.createElement('button'));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        conversationId: 'chat-new',
        replace: true,
      }),
    );
  });
});

describe('what the person is told about delivery', () => {
  const houston = {
    conversationId: 'chat-houston',
    designatedAt: '2026-10-28T09:00:00.000Z',
  };

  test.each([
    [
      { wakes: 'blocked', toolsPending: false, engine: 'codex' },
      "Updates can't reach this chat yet: its engine doesn't report when a turn ends.",
    ],
    [
      { wakes: 'ready', toolsPending: true },
      'It hears when your work needs you. Station will add its tools on the next turn.',
    ],
    [
      { wakes: 'ready', toolsPending: false },
      'Your personal agent. It hears when your work needs you.',
    ],
  ] as const)('the card states %o', async (state, line) => {
    designation = houston;
    delivery = state;
    render(<HomeCoordinatorCard />, { wrapper: wrapper() });
    expect(await screen.findByText(line)).toBeTruthy();
  });

  test('designating a running chat says its tools arrive on the next turn', async () => {
    delivery = { wakes: 'ready', toolsPending: true };
    const { result } = renderHook(() => useCoordinatorDockActions('chat-a'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current).toHaveLength(1));
    result.current[0]!.onSelect(document.createElement('button'));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        `This chat is ${COORDINATOR_PRODUCT_NAME}. It hears when your work needs you. Station will add its tools on the next turn.`,
        undefined,
        undefined,
        undefined,
        'success',
      ),
    );
  });

  test('a refused designation is told, not silent', async () => {
    const { result } = renderHook(() => useCoordinatorDockActions('chat-a'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current).toHaveLength(1));
    // Another device designated a chat in the meantime.
    designation = houston;
    result.current[0]!.onSelect(document.createElement('button'));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        `Another chat is ${COORDINATOR_PRODUCT_NAME}. Reopen this menu to replace it.`,
        undefined,
        undefined,
        undefined,
        'error',
      ),
    );
  });
});

describe('with the coordinator-session preview off', () => {
  const houston = {
    conversationId: 'chat-houston',
    designatedAt: '2026-10-28T09:00:00.000Z',
  };

  test('Home, the chat menu and the tools notice offer nothing and read nothing, even with a stored designation', async () => {
    sessionPreview.enabled = false;
    designation = houston;
    delivery = { wakes: 'ready', toolsPending: false, toolsUnavailable: true };
    const { container } = render(
      <>
        <HomeCoordinatorCard />
        <CoordinatorToolsNotice conversationId="chat-houston" />
      </>,
      { wrapper: wrapper() },
    );
    const menu = renderHook(() => useCoordinatorDockActions('chat-houston'), {
      wrapper: wrapper(),
    });
    // Let any query that would start settle.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.innerHTML).toBe('');
    expect(menu.result.current).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('turned on, the same surfaces appear', async () => {
    sessionPreview.enabled = false;
    const { rerender, container } = render(<HomeCoordinatorCard />, {
      wrapper: wrapper(),
    });
    expect(container.innerHTML).toBe('');
    sessionPreview.enabled = true;
    rerender(<HomeCoordinatorCard />);
    expect(
      await screen.findByRole('heading', { name: COORDINATOR_PRODUCT_NAME }),
    ).toBeTruthy();
  });
});
