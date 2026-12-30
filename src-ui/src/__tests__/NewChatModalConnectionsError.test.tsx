// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { NewChatModal } from '../components/modals/NewChatModal';
import { GLOBAL_CONTEXT } from '../components/modals/new-chat-modal-utils';

// Minimal SDK mock: NewChatModal's Enable action posts through this mutation,
// and a mocked `useNewChatSelectionModel` below removes every other query.
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('@kontourai/station-sdk', () => ({
  // Station config behind the No project folder hint (#4389): nothing saved.
  useConfigQuery: () => ({
    data: undefined,
    error: null,
    dataUpdatedAt: 0,
    isFetching: false,
    refetch: vi.fn(),
  }),
  // The Station list behind the draft's "on <Station>" line: no saved or
  // paired Stations, so only this one.
  useSshEnvironmentsQuery: () => ({ isSuccess: false, isError: false }),
  usePeerCredentialsQuery: () => ({ isSuccess: false, isError: false }),
  // The visual-skills Feature Preview on, so the start composer offers them.
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'visual-skills', enabled: true }],
  }),
  useSkillExperienceInventoryQuery: () => ({
    data: { experiences: [], diagnostics: [] },
    refetch: vi.fn(),
  }),
  useMaterializeEngineAgentMutation: () => ({ mutateAsync: vi.fn() }),
  authenticatedFetch: vi.fn(async () => ({ ok: false })),
}));

vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));

const refetchAgentConnections = vi.fn();
const refetchModelConnections = vi.fn();
let runtimeLoading = false;
let modelsLoading = false;
let runtimeError: unknown;
let modelsError: unknown;

const emptyViewModel = {
  isGlobal: true,
  selectedProject: undefined,
  contextOptions: [
    { value: GLOBAL_CONTEXT, label: 'No workspace', glyph: 'globe' },
  ],
  filteredContextOptions: [
    { value: GLOBAL_CONTEXT, label: 'No workspace', glyph: 'globe' },
  ],
  currentContextOption: {
    value: GLOBAL_CONTEXT,
    label: 'No workspace',
    glyph: 'globe',
  },
  groups: [],
  flatList: [],
  compatibilityMessage: undefined,
};

vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: () => ({
    viewModel: emptyViewModel,
    agentConnections: [],
    modelConnections: [],
    acpConnections: [],
    runtimeLoading,
    modelsLoading,
    runtimeError,
    modelsError,
    refetchAgentConnections,
    refetchModelConnections,
    modelPickerAgent: null,
    setModelPickerAgent: vi.fn(),
    modelChoices: {},
    setModelChoices: vi.fn(),
    modelsForAgent: () => [],
    executionModelsForAgent: () => [],
    stillAnsweringFor: () => [],
    modelChoiceKey: (agent: { slug: string }) => agent.slug,
    defaultEffectiveModelForAgent: () => undefined,
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});

/**
 * archive#771 regression. `NewChatModal`'s empty-list branch used to check
 * only `runtimeLoading || modelsLoading` — a settled read failure fell
 * straight through to "Nothing to chat with yet", identical to a host with
 * genuinely no engines or model connections configured, with no error and no
 * retry.
 */
describe('NewChatModal connections read failure (#771)', () => {
  beforeEach(() => {
    runtimeLoading = false;
    modelsLoading = false;
    runtimeError = undefined;
    modelsError = undefined;
    refetchAgentConnections.mockReset();
    refetchModelConnections.mockReset();
  });

  test('renders an error state with retry instead of the empty state when the engine connections read fails', () => {
    runtimeError = new Error('engine connections unavailable');

    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        agents={[]}
        projects={[]}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("Couldn't load engines or models")).toBeTruthy();
    expect(screen.queryByText('Nothing to chat with yet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchAgentConnections).toHaveBeenCalledTimes(1);
    expect(refetchModelConnections).not.toHaveBeenCalled();
  });

  test('renders an error state with retry instead of the empty state when the providers read fails', () => {
    modelsError = new Error('providers unavailable');

    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        agents={[]}
        projects={[]}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("Couldn't load engines or models")).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchModelConnections).toHaveBeenCalledTimes(1);
    expect(refetchAgentConnections).not.toHaveBeenCalled();
  });

  test('still shows the genuine empty state when nothing errored and nothing is configured', () => {
    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        agents={[]}
        projects={[]}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('Nothing to chat with yet')).toBeTruthy();
    expect(screen.queryByText("Couldn't load engines or models")).toBeNull();
  });
});

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderView(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}
