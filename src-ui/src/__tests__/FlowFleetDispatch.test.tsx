// @vitest-environment jsdom
import { resolve } from 'node:path';
import type {
  FlowFleetAction,
  FlowFleetAssignment,
} from '@kontourai/station-contracts/work-item-provider';
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { FlowFleetDispatch } from '../views/project-page/FlowFleetDispatch';

const state = vi.hoisted(() => ({
  scope: {
    apiBase: 'http://localhost:4656',
    authorityKey: 'owner',
    isCurrent: vi.fn(() => true),
  },
  revision: 1,
  configured: true,
  connected: true,
  hidden: false,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => state.scope,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectIdentityQuery: () => ({
    data: {
      identity: state.configured
        ? {
            id: 'portable-alpha',
            repos: [{ id: 'repo', label: 'Station web' }],
          }
        : null,
    },
  }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  usePeerCredentialsQuery: () => ({
    data: !state.connected
      ? []
      : [
          {
            environmentId: 'station-b',
            updatedAt: state.revision,
            scope: 'orchestration:operate orchestration:read',
            label: 'Linux Studio',
            apiBase: 'https://b.example.test',
          },
        ],
  }),
  useSshEnvironmentsQuery: () => ({ data: [] }),
  useDelegationOptionsQuery: () => ({
    data: {
      environment: { id: 'station-b' },
      targets: [
        { id: 'reviewer', name: 'Reviewer', ready: true },
        { id: 'busy', name: 'Offline', ready: false },
      ],
    },
  }),
}));
const ref = 'github:acme/repo#12';
const assignment: FlowFleetAssignment = {
  localProjectId: 'local-alpha',
  portableProjectId: 'portable-alpha',
  environmentId: 'station-b',
  peerUpdatedAt: 1,
  resourceId: 'repo',
  workItemRef: ref,
  agentId: 'reviewer',
  requestId: '55555555-5555-4555-8555-555555555555',
  state: 'sent',
  createdAt: 0,
  updatedAt: 1,
};
const item = {
  id: ref,
  workItemRef: ref,
  provider: {
    kind: 'flow-agents-github' as const,
    id: 'github:acme/repo',
    label: 'GitHub',
  },
  status: 'ready' as const,
  title: 'Improve checkout recovery on mobile',
};
let records: FlowFleetAssignment[] = [];
const actions: FlowFleetAction[] = [];
beforeEach(() => {
  state.scope.isCurrent.mockReturnValue(true);
  state.revision = 1;
  state.configured = true;
  state.connected = true;
  state.hidden = false;
  records = [];
  actions.length = 0;
  _setApiBase(state.scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: state.scope.apiBase,
    requestAuthority: { ...state.scope },
  }));
  const url = `${state.scope.apiBase}/api/projects/alpha/work-items/assignments`;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (state.hidden)
      return Response.json(
        { success: false, error: 'Forbidden' },
        { status: 403 },
      );
    if (path === `${url}?localProjectId=local-alpha`)
      return Response.json({ success: true, data: records });
    if (path === url && init?.method === 'POST') {
      const action = JSON.parse(String(init.body)) as FlowFleetAction;
      actions.push(action);
      if (action.action === 'send')
        records = [{ ...assignment, ...action.input }];
      return Response.json({ success: true, data: records[0] });
    }
    throw new Error(`Unexpected request ${path}`);
  });
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  _setApiBase('');
  vi.unstubAllGlobals();
});
function mount() {
  const client = new QueryClient();
  const tree = (
    <QueryClientProvider client={client}>
      <FlowFleetDispatch
        slug="alpha"
        localProjectId="local-alpha"
        items={[item]}
      />
    </QueryClientProvider>
  );
  return { ...render(tree), client };
}
async function expand() {
  const view = mount();
  fireEvent.click(
    await screen.findByRole('button', { name: /Assign to another Station/ }),
  );
  return view;
}
function fill() {
  fireEvent.change(screen.getByLabelText('Ready issue'), {
    target: { value: ref },
  });
  fireEvent.change(screen.getByLabelText('Station'), {
    target: { value: JSON.stringify(['station-b', 1]) },
  });
  fireEvent.change(screen.getByLabelText('Worker'), {
    target: { value: 'reviewer' },
  });
}
test('sends only the chosen references through the SDK and offers only a status check after sending', async () => {
  await expand();
  expect(
    (screen.getByRole('button', { name: 'Assign issue' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fill();
  expect(screen.queryByText('Offline')).toBeNull();
  expect(actions).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Assign issue' }));
  const check = await screen.findByRole('button', { name: 'Check status' });
  expect(actions).toEqual([
    {
      action: 'send',
      input: {
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        localProjectId: 'local-alpha',
        portableProjectId: 'portable-alpha',
        environmentId: 'station-b',
        peerUpdatedAt: 1,
        resourceId: 'repo',
        workItemRef: ref,
        agentId: 'reviewer',
      },
    },
  ]);
  expect(
    screen.queryByRole('button', { name: /Cancel|Try sending|Assign issue/ }),
  ).toBeNull();
  fireEvent.click(check);
  await waitFor(() => expect(actions).toHaveLength(2));
  expect(actions[1]).toEqual({
    action: 'check',
    requestId: records[0]?.requestId,
    localProjectId: 'local-alpha',
  });
});
test.each([
  ['interrupted', 'Interrupted'],
  ['aborted', 'Stopped'],
  ['canceled', 'Canceled'],
  ['error', 'Failed'],
] as const)(
  'a closed %s assignment shows the recorded outcome without resending',
  async (outcome, label) => {
    records = [{ ...assignment, state: 'closed', outcome }];
    await expand();
    expect(screen.getByRole('status').textContent).toBe(`${label} · reviewer`);
    expect(
      screen.queryByRole('button', { name: /Try sending|Check status/ }),
    ).toBeNull();
    expect(actions).toEqual([]);
  },
);
test.each([
  ['Cancel', 'cancel'],
  ['Try sending', 'retry'],
])(
  'a waiting assignment exposes %s without automatically resending',
  async (label, action) => {
    records = [{ ...assignment, state: 'queued' }];
    await expand();
    expect(actions).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() =>
      expect(actions).toEqual([
        {
          action,
          requestId: assignment.requestId,
          localProjectId: 'local-alpha',
        },
      ]),
    );
  },
);
test('an owner without a destination can open task connections without submitting the issue', async () => {
  state.connected = false;
  await expand();
  expect(
    screen
      .getByRole('link', { name: 'Connect a Station for tasks' })
      .getAttribute('href'),
  ).toBe('/station/other-stations');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(actions).toEqual([]);
});

test('a missing portable identity explains setup and an unauthorized owner sees no control', async () => {
  state.configured = false;
  const view = await expand();
  expect(screen.getByText(/Prepare a Project folder/)).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  state.hidden = true;
  await view.client.invalidateQueries();
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'Remote assignments' }),
    ).toBeNull(),
  );
});
test('a replaced task connection cannot receive an older queued assignment', async () => {
  records = [{ ...assignment, state: 'queued' }];
  state.revision = 2;
  await expand();
  expect(screen.getByText(/saved connection changed/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try sending' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(actions).toHaveLength(0);
});
test('does not act after the active sign-in changes', async () => {
  await expand();
  fill();
  state.scope.isCurrent.mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Assign issue' }));
  expect(actions).toEqual([]);
});
const root = resolve(import.meta.dirname, '../../..');
const browserAvailable = chromiumIsInstalled(root);
if (chromiumRequired() && !browserAvailable)
  throw new Error('Chromium is required for the Flow layout check');
test.skipIf(!browserAvailable)(
  'the assignment fields stack on a phone and remain usable in both themes',
  async () => {
    records = [
      { ...assignment, workItemRef: 'github:acme/repo#11', state: 'queued' },
    ];
    const view = await expand();
    fill();
    const css = [
      '../index.css',
      '../components/control-surfaces.css',
      '../views/project-page/ProjectTasksSection.css',
      '../views/page-layout.css',
      '../components/DisclosureToggle.css',
      '../components/ActionRow.css',
    ]
      .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
      .join('\n');
    assertNoImportsSurvive(css);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const theme of ['light', 'dark']) {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body>${view.container.innerHTML}</body></html>`,
          );
          const issue = page.getByLabel('Ready issue');
          await issue.selectOption(ref);
          const issueValue = page.locator('.page-select-wrap__value');
          const fullLabel = `acme/repo#12 · ${item.title}`;
          expect(await issue.locator('option:checked').textContent()).toBe(
            fullLabel,
          );
          expect(await issueValue.textContent()).toBe(fullLabel);
          expect(await issueValue.getAttribute('aria-hidden')).toBe('true');
          const labelLayout = await issueValue.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const rects = Array.from(range.getClientRects());
            const select = node.parentElement!.querySelector('select')!;
            const box = select.getBoundingClientRect();
            return {
              lines: rects.length,
              labelSize: Number.parseFloat(getComputedStyle(node).fontSize),
              selectSize: Number.parseFloat(getComputedStyle(select).fontSize),
              contained: rects.every(
                (line) =>
                  line.left >= box.left &&
                  line.right <= box.right &&
                  line.top >= box.top &&
                  line.bottom <= box.bottom,
              ),
              clickable: rects.every(
                (line) =>
                  document.elementFromPoint(line.left + 1, line.top + 1) ===
                  select,
              ),
            };
          });
          expect(labelLayout.selectSize).toBe(labelLayout.labelSize);
          expect(labelLayout.contained).toBe(true);
          expect(labelLayout.clickable).toBe(true);
          if (width === 390) {
            expect(labelLayout.selectSize).toBeGreaterThanOrEqual(16);
            expect(labelLayout.lines).toBeGreaterThan(1);
          } else {
            expect(labelLayout.lines).toBe(1);
          }
          await page.emulateMedia({ forcedColors: 'active' });
          expect(await issueValue.isVisible()).toBe(false);
          expect(await issue.isVisible()).toBe(true);
          expect(await issue.inputValue()).toBe(ref);
          await page.emulateMedia({ forcedColors: 'none' });
          const station = page.getByLabel('Station', { exact: true });
          await station.selectOption({ label: 'Linux Studio' });
          await page.getByLabel('Worker').selectOption('reviewer');
          const first = await issue.boundingBox();
          const second = await station.boundingBox();
          expect(first?.height).toBeGreaterThanOrEqual(44);
          expect(
            width === 390 ? second!.y > first!.y : second!.x > first!.x,
          ).toBe(true);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          ).toBe(true);
          const button = page.getByRole('button', { name: 'Assign issue' });
          await button.focus();
          expect(
            await button.evaluate(
              (node) =>
                node === document.activeElement &&
                node.getBoundingClientRect().right <= window.innerWidth,
            ),
          ).toBe(true);
          const evidence = process.env.STATION_UI_EVIDENCE_DIR;
          if (evidence)
            await page.screenshot({
              path: resolve(evidence, `flow-assignments-${theme}-${width}.png`),
              fullPage: true,
            });
        }
      }
    } finally {
      await browser.close();
    }
  },
);
