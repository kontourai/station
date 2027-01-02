/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  clipboardAbsent,
  clipboardRefuses,
  clipboardWrites,
} from './clipboard-stubs';

// Mutable SDK query/mutation state, reset per test.
const state = {
  readiness: { data: undefined as unknown, isLoading: false, error: null },
  bundles: { data: undefined as unknown, isLoading: false, error: null },
  trustReport: { data: undefined as unknown, isLoading: false, error: null },
  initReadinessResult: undefined as unknown,
};

const showSurface = vi.fn();
const shell = vi.fn();
const dock = { projectId: 'dev-id', projectSlug: 'dev', pending: false };
let canOperate = true;
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));
vi.mock('../workspace-panes/useDockProject', () => ({
  useDockProject: () => dock,
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: canOperate ? { grant: { kind: 'operator' } } : null,
  }),
}));
vi.mock('../components/coding-layout/terminalShellRequest', () => ({
  requestProjectShell: (slug: string) => shell(slug),
}));

const initFlowMutate = vi.fn();
const initReadinessMutate = vi.fn();
const refreshMutate = vi.fn();

vi.mock('@kontourai/station-sdk', () => ({
  useReadinessQuery: () => state.readiness,
  useRefreshReadinessMutation: () => ({
    mutate: refreshMutate,
    isPending: false,
    error: null,
  }),
  useTrustBundlesQuery: () => state.bundles,
  useTrustReportQuery: () => state.trustReport,
  useInitFlowMutation: () => ({
    mutate: initFlowMutate,
    isPending: false,
    error: null,
    data: undefined,
  }),
  useInitReadinessMutation: () => ({
    mutate: initReadinessMutate,
    isPending: false,
    error: null,
    data: state.initReadinessResult,
  }),
}));

// The content components the builtin workspace pane registry mounts for the
// Coding Plan, Readiness and Trust panes (`builtinWorkspacePaneRegistry.tsx`).
import {
  ReadinessInspectorContent,
  TrustInspectorContent,
  WorkflowPlanInspectorContent,
} from '../components/coding-layout/CodingInspectorPanel';

beforeEach(() => {
  state.readiness = { data: undefined, isLoading: false, error: null };
  state.bundles = { data: undefined, isLoading: false, error: null };
  state.trustReport = { data: undefined, isLoading: false, error: null };
  state.initReadinessResult = undefined;
  clipboardAbsent();
  dock.projectId = 'dev-id';
  canOperate = true;
  showSurface.mockClear();
  shell.mockClear();
  initFlowMutate.mockClear();
  initReadinessMutate.mockClear();
  refreshMutate.mockClear();
});

describe('WorkflowPlanInspectorContent — the Coding Plan pane', () => {
  test('leaving the selected Project cancels Flow setup without writing', () => {
    const plan = (projectSlug: string) => (
      <WorkflowPlanInspectorContent
        projectSlug={projectSlug}
        artifact={null}
        configured={false}
      />
    );
    const view = render(plan('first'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Add a delivery flow' }),
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.rerender(plan('other'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(initFlowMutate).not.toHaveBeenCalled();
  });
  test('not-configured shows the "Add a delivery flow" CTA and confirms before init', () => {
    render(
      <WorkflowPlanInspectorContent
        projectSlug="dev"
        artifact={null}
        configured={false}
      />,
    );

    expect(screen.getByText('No delivery flow')).toBeTruthy();
    const cta = screen.getByRole('button', { name: 'Add a delivery flow' });
    fireEvent.click(cta);

    // A confirm dialog appears; init only fires after confirm.
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(initFlowMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add flow' }));
    expect(initFlowMutate).toHaveBeenCalledTimes(1);
  });

  test('configured renders the workflow plan panel, not the CTA', () => {
    render(
      <WorkflowPlanInspectorContent
        projectSlug="dev"
        artifact={null}
        configured
      />,
    );
    expect(screen.queryByText('No delivery flow')).toBeNull();
    expect(screen.getByText('Workflow plan')).toBeTruthy();
  });
});

describe('ReadinessInspectorContent — the Coding Readiness pane', () => {
  test('switching Projects cancels a pending setup confirmation', () => {
    state.readiness = {
      data: { configured: false, reason: 'no-veritas-dir' },
      isLoading: false,
      error: null,
    };
    const view = render(
      <ReadinessInspectorContent projectId="dev-id" projectSlug="first" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Set up readiness' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.rerender(
      <ReadinessInspectorContent projectId="dev-id" projectSlug="other" />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(
      <ReadinessInspectorContent projectId="dev-id" projectSlug="first" />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(initReadinessMutate).not.toHaveBeenCalled();
  });
  test('not-configured shows the "Set up readiness" CTA and confirms before init', () => {
    state.readiness = {
      data: { configured: false, reason: 'no-veritas-dir' },
      isLoading: false,
      error: null,
    };
    render(<ReadinessInspectorContent projectId="dev-id" projectSlug="dev" />);

    expect(screen.getByText('Veritas not configured')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set up readiness' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(initReadinessMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(initReadinessMutate).toHaveBeenCalledTimes(1);
  });
});

describe('TrustInspectorContent — the Coding Trust pane', () => {
  test('renders guidance and a docs link, no one-click action', () => {
    state.bundles = { data: [], isLoading: false, error: null };
    render(<TrustInspectorContent projectSlug="dev" />);
    expect(screen.getByText(/Trust bundles/)).toBeTruthy();
    // Guidance docs link is present; there is no init button.
    expect(
      screen.getByRole('link', { name: 'How trust bundles work' }),
    ).toBeTruthy();
  });
});

// archive#3341 Class B: `await navigator.clipboard?.writeText(command)` inside
// a try/catch RESOLVES when there is no clipboard at all, so the insecure-origin
// case — the one this button most needs to report — rendered "Copied".
describe('ReadinessInspectorContent — copyable setup command', () => {
  function renderNoCliCta(command = 'pnpm add -D @kontourai/veritas') {
    state.readiness = {
      data: { configured: false, reason: 'no-veritas-dir' },
      isLoading: false,
      error: null,
    };
    state.initReadinessResult = {
      outcome: 'no-cli',
      command,
    };
    return render(
      <ReadinessInspectorContent projectId="dev-id" projectSlug="dev" />,
    );
  }

  function copyButton() {
    return screen.getByRole('button', {
      name: 'Copy command',
    });
  }

  test('reports the copy only once the write resolved', async () => {
    const writeText = clipboardWrites();
    renderNoCliCta();

    fireEvent.click(copyButton());

    expect(writeText).toHaveBeenCalledWith('pnpm add -D @kontourai/veritas');
    expect(await screen.findByText('Copied.')).toBeTruthy();
    expect(shell).not.toHaveBeenCalled();
  });

  test('opens only the matching Project shell and retries setup after confirmation', () => {
    const write = clipboardWrites();
    renderNoCliCta();
    expect(screen.getByText(/Install Veritas in the project/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Open project terminal' }),
    );
    expect(shell).toHaveBeenCalledWith('dev');
    expect(showSurface).toHaveBeenCalledWith('coding:terminal', undefined, {
      region: 'bottom',
    });
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry setup' }));
    expect(initReadinessMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(initReadinessMutate).toHaveBeenCalledTimes(1);
  });

  test.each(['other project', 'no authority'])(
    'keeps copy without terminal access when there is %s',
    (reason) => {
      if (reason === 'other project') dock.projectId = 'other-id';
      else canOperate = false;
      renderNoCliCta();
      expect(
        screen.queryByRole('button', { name: 'Open project terminal' }),
      ).toBeNull();
      expect(copyButton()).toBeTruthy();
    },
  );

  test('an older host cannot offer a temporary unscoped package', () => {
    renderNoCliCta('npx veritas init --non-interactive');
    expect(screen.queryByText(/npx/)).toBeNull();
    expect(screen.getByText(/Add @kontourai\/veritas/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
  });

  // ONE failure case here, not the primitive's matrix. Which clipboard states
  // resolve `false` (absent, no `writeText`, rejected, throwing) is
  // `copyToClipboard`'s own contract, pinned in
  // `src-ui/src/lib/__tests__/clipboard.test.ts` -- 'resolves false when the
  // origin has no clipboard API at all'. What is this panel's to prove is that
  // it derives its affordance from that boolean rather than from the call.
  test('a refused write never claims a copy', async () => {
    clipboardRefuses();
    renderNoCliCta();

    fireEvent.click(copyButton());

    expect(
      await screen.findByText('Select and copy the command above.'),
    ).toBeTruthy();
    expect(screen.queryByText('Copied.')).toBeNull();
  });
});
