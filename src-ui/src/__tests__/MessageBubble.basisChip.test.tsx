/**
 * @vitest-environment jsdom
 *
 * The answer's Basis chip, through the REAL MessageBubble and the REAL lazy
 * chip (`ConnectedAnswerBasisAffordance`). Only the launcher's outer seams are
 * replaced: the Basis Pane launcher (a spy standing in for the Pane host) and
 * the authority/project hooks that would otherwise need the app's providers.
 *
 * Session ids are the colon-shaped ids real sessions carry, not `session-a`.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  closeSessionInventoryOccurrence,
  registerSessionInventoryHost,
  useSessionInventoryOccurrence,
} from '../components/chat-dock/sessionInventoryOccurrence';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
import type { ChatMessage } from '../types';

const mocks = vi.hoisted(() => ({
  openBasis: vi.fn(),
  isMobile: false,
  realLauncher: false,
  authority: {
    apiBase: 'http://station.test',
    authorityKey: 'authority-a',
    isCurrent: () => true,
  },
}));

vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: string }) => <div>{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: () => null }));
vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../contexts/VoiceProviderContext', () => {
  const voice = {
    stationVoice: true,
    activeTTS: { isSupported: true, speaking: false },
  };
  return {
    useOptionalVoiceProviderContext: () => voice,
    useVoiceProviderContext: () => voice,
  };
});
vi.mock('../components/icons/UserIcon', () => ({ UserIcon: () => null }));
vi.mock('../hooks/useIsMobile', async (original) => ({
  ...(await original<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => mocks.isMobile,
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => mocks.authority,
}));
vi.mock('../contexts/ProjectsContext', async (original) => ({
  ...(await original<typeof import('../contexts/ProjectsContext')>()),
  useScopedProjectQuery: () => ({ data: undefined }),
}));
vi.mock('../workspace-panes/BasisPaneLauncher', async (original) => {
  const actual =
    await original<typeof import('../workspace-panes/BasisPaneLauncher')>();
  return {
    ...actual,
    useBasisPaneLauncher: () =>
      mocks.realLauncher
        ? // biome-ignore lint/correctness/useHookAtTopLevel: the branch is fixed per test, never per render.
          actual.useBasisPaneLauncher()
        : { openBasis: mocks.openBasis, fallback: null },
  };
});
// The fallback dialog's body is the Basis Pane itself; it is not under test
// here, only that the launcher opened it for this exact answer.
vi.mock('../workspace-panes/BasisPaneFallbackContent', () => ({
  ConnectedBasisFallbackPane: ({
    scope,
  }: {
    scope: { initialScope?: unknown };
  }) => (
    <output data-testid="fallback-scope">
      {JSON.stringify(scope.initialScope)}
    </output>
  ),
}));

const { MessageBubble } = await import('../components/chat/MessageBubble');

const SESSION = 'agent:1792425046978';
/** Every chip's accessible name starts with its visible text. */
const CHIP = /^Basis for the answer/;
const CHAT_STORE = 'agent:1792425046978';

const envelope = {
  envelopeVersion: 1,
  sessionId: SESSION,
  turnId: 'turn-7',
  outcome: 'completed',
  observedAt: '2026-08-01T00:00:00.000Z',
  engine: {
    state: 'observed',
    value: { provider: 'codex' },
    observedFrom: [{ eventId: 'e1', method: 'turn.completed' }],
  },
  requestedModel: { state: 'unavailable', reason: 'not-reported-by-engine' },
  reportedModel: { state: 'unavailable', reason: 'not-reported-by-engine' },
  tools: { state: 'unavailable', reason: 'not-reported-by-engine' },
  usage: { state: 'unavailable', reason: 'not-reported-by-engine' },
  routingReceipt: { state: 'unavailable', reason: 'not-captured-by-station' },
  sources: { state: 'unavailable', reason: 'not-captured-by-station' },
  trustReport: { state: 'unavailable', reason: 'not-captured-by-station' },
};

function answer(turnId: string, overrides: Partial<ChatMessage> = {}) {
  return {
    role: 'assistant',
    content: `Answer for ${turnId}.`,
    sessionId: SESSION,
    turnId,
    answerEligible: true,
    provenance: { ...envelope, turnId },
    ...overrides,
  } as ChatMessage;
}

function withQueryClient(ui: ReactNode) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {ui}
    </QueryClientProvider>
  );
}

/** Renders `messages` as one transcript, so `isLastMessage` is real. */
function renderTranscript(
  messages: ChatMessage[],
  session: { isThinking?: boolean; conversationId?: string } = {},
) {
  return render(
    withQueryClient(
      messages.map((msg, idx) => (
        <MessageBubble
          key={msg.turnId ?? idx}
          msg={msg}
          idx={idx}
          activeSession={{
            id: CHAT_STORE,
            agentSlug: 'agent',
            messageCount: messages.length,
            ...session,
          }}
          agents={[]}
          chatFontSize={14}
          showReasoning={false}
          showToolDetails={false}
          onCopy={() => {}}
        />
      )),
    ),
  );
}

function expectOpenedBasisFor(turnId: string, trigger: HTMLElement) {
  expect(mocks.openBasis).toHaveBeenCalledTimes(1);
  expect(mocks.openBasis).toHaveBeenCalledWith(
    null,
    {
      kind: 'session-inventory',
      sessionId: SESSION,
      initialScope: { kind: 'current-answer', sessionId: SESSION, turnId },
    },
    trigger,
  );
}

describe('MessageBubble answer Basis chip', () => {
  beforeEach(() => {
    mocks.openBasis.mockReset();
    mocks.isMobile = false;
    closeSessionInventoryOccurrence();
  });

  it('puts Basis on an eligible settled answer and opens that exact answer', async () => {
    const { container } = renderTranscript([answer('turn-7')]);

    const chip = await screen.findByRole('button', { name: CHIP });
    // In the answer's own footer, beside (never inside) the hover-revealed
    // action row: no menu or dialog to open first (#926 amendment). It comes
    // first in the DOM, so keyboard focus reaches the visible chip before
    // the hidden row; the Chromium check below proves it is drawn last.
    expect(chip.parentElement?.classList.contains('turn-footer__bar')).toBe(
      true,
    );
    expect(chip.closest('.turn-footer__actions')).toBeNull();
    expect(chip.previousElementSibling).toBeNull();
    expect(
      chip.nextElementSibling?.classList.contains('turn-footer__actions'),
    ).toBe(true);
    expect(container.querySelector('.turn-footer__actions')).not.toBeNull();
    // The chip claims nothing it did not compute: no count, no standing.
    expect(chip.textContent).toBe('Basis');

    fireEvent.click(chip);
    expectOpenedBasisFor('turn-7', chip);
  });

  it.each(['direct', 'relay'] as const)(
    'keeps host answer actions off a %s answer even with identical IDs',
    async (route) => {
      const bubble = (
        <MessageBubble
          msg={answer('turn-7', { id: 'answer-7' })}
          idx={0}
          activeSession={{
            id: CHAT_STORE,
            agentSlug: 'agent',
            followUpEnabled: true,
            messageCount: 1,
          }}
          agents={[]}
          chatFontSize={14}
          showReasoning={false}
          showToolDetails={false}
          onCopy={() => {}}
        />
      );
      const transcript = (kind: 'host' | typeof route) => {
        const station = conversationConnection(kind);
        return withQueryClient(
          <ConversationConnectionProvider
            value={{ apiBase: station.targetApiBase, station }}
          >
            {bubble}
          </ConversationConnectionProvider>,
        );
      };
      const view = render(transcript('host'));
      await screen.findByRole('button', { name: CHIP });
      const actions = { name: 'More answer actions' };
      const follow = { name: 'Keep follow-up…' };
      const playback = { name: 'Read aloud' };
      fireEvent.click(await screen.findByRole('button', actions));
      expect(await screen.findByRole('menuitem', follow)).toBeTruthy();
      expect(screen.getByRole('menuitem', playback)).toBeTruthy();
      const share = { name: 'Share answer (turn turn-7)' };
      fireEvent.click(screen.getByRole('menuitem', { name: 'Answer details' }));
      expect(await screen.findByRole('button', share)).toBeTruthy();
      // Switch with sharing already mounted so a pending lazy import cannot
      // make the absence check pass.
      view.rerender(transcript(route));
      expect(
        screen.getByLabelText('Answer provenance for turn turn-7'),
      ).toBeTruthy();
      expect(screen.queryByRole('button', share)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Close provenance' }));
      fireEvent.click(await screen.findByRole('button', actions));
      expect(
        await screen.findByRole('menuitem', { name: 'Answer details' }),
      ).toBeTruthy();
      expect(screen.queryByRole('menuitem', follow)).toBeNull();
      expect(screen.queryByRole('menuitem', playback)).toBeNull();
      expect(screen.getByText('Answer for turn-7.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: CHIP })).toBeNull();
      view.rerender(transcript('host'));
      await screen.findByRole('button', { name: CHIP });
    },
  );

  it('names each chip for its own answer, and each opens its own turn', async () => {
    renderTranscript([
      answer('turn-a', { content: 'First answer about deploys.' }),
      answer('turn-b', { content: 'Second answer about tests.' }),
    ]);

    const first = await screen.findByRole('button', {
      name: 'Basis for the answer “First answer about deploys.”',
    });
    const second = screen.getByRole('button', {
      name: 'Basis for the answer “Second answer about tests.”',
    });
    expect(first.textContent).toBe('Basis');
    fireEvent.click(second);
    expectOpenedBasisFor('turn-b', second);
  });

  it('hands the exact answer scope to the chat host that owns the session', async () => {
    const unregister = registerSessionInventoryHost('chat-host', {
      authorityKey: mocks.authority.authorityKey,
      chatStoreId: CHAT_STORE,
      executionId: SESSION,
    });
    try {
      renderTranscript([answer('turn-7')]);
      fireEvent.click(await screen.findByRole('button', { name: CHIP }));

      const occurrence = renderHook(() =>
        useSessionInventoryOccurrence('chat-host'),
      ).result.current;
      expect(occurrence?.requestedScope).toEqual({
        kind: 'current-answer',
        sessionId: SESSION,
        turnId: 'turn-7',
      });
      expect(mocks.openBasis).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it('is the only Basis entry: the provenance dialog no longer repeats it', async () => {
    renderTranscript([answer('turn-7')]);
    await screen.findByRole('button', { name: CHIP });

    fireEvent.click(
      await screen.findByRole('button', { name: 'More answer actions' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Answer details' }));
    const dialog = await screen.findByLabelText(/^Answer provenance/);
    expect(within(dialog).queryByRole('button', { name: /Basis/ })).toBeNull();
  });

  /**
   * Each ineligible row renders beside an eligible one in the same transcript,
   * so the lazy chip has demonstrably loaded: exactly one chip, and it opens
   * the eligible turn, never the ineligible one.
   */
  describe('offers no Basis where the route cannot answer', () => {
    const ineligible: Array<[string, ChatMessage]> = [
      [
        'an answer not marked eligible',
        answer('turn-x', { answerEligible: undefined }),
      ],
      [
        'an answer marked ineligible',
        answer('turn-x', { answerEligible: false }),
      ],
      [
        'an aborted turn',
        answer('turn-x', {
          provenance: { ...envelope, turnId: 'turn-x', outcome: 'aborted' },
        }),
      ],
      [
        'a turn with no provenance envelope',
        answer('turn-x', { provenance: undefined }),
      ],
      ['a row with no turn id', answer('turn-x', { turnId: undefined })],
    ];

    it.each(ineligible)('%s', async (_label, row) => {
      renderTranscript([row, answer('turn-ok')]);

      const chips = await screen.findAllByRole('button', { name: CHIP });
      expect(chips).toHaveLength(1);
      fireEvent.click(chips[0]!);
      expectOpenedBasisFor('turn-ok', chips[0]!);
    });

    it('the still-streaming last answer', async () => {
      renderTranscript([answer('turn-ok'), answer('turn-live')], {
        isThinking: true,
      });

      const chips = await screen.findAllByRole('button', { name: CHIP });
      expect(chips).toHaveLength(1);
      fireEvent.click(chips[0]!);
      expectOpenedBasisFor('turn-ok', chips[0]!);
    });

    it('a conversation row whose execution Session is unknown', async () => {
      renderTranscript(
        [answer('turn-x', { sessionId: undefined }), answer('turn-ok')],
        { conversationId: 'conversation-1' },
      );

      const chips = await screen.findAllByRole('button', { name: CHIP });
      expect(chips).toHaveLength(1);
      fireEvent.click(chips[0]!);
      expectOpenedBasisFor('turn-ok', chips[0]!);
    });
  });

  describe('on a phone', () => {
    afterEach(() => {
      mocks.isMobile = false;
      mocks.realLauncher = false;
    });

    it("opens through the phone dock's one inventory host when it is registered", async () => {
      // The dock mounts exactly one host per chat on a phone too (its
      // full-height sheet); the chip's occurrence goes to that host, never to
      // the launcher's own dialog beside it.
      mocks.isMobile = true;
      mocks.realLauncher = true;
      const unregister = registerSessionInventoryHost('phone-dock-host', {
        authorityKey: mocks.authority.authorityKey,
        chatStoreId: CHAT_STORE,
        executionId: SESSION,
      });
      try {
        renderTranscript([answer('turn-7')]);
        fireEvent.click(
          screen.getByRole('button', { name: 'Answer details and actions' }),
        );
        fireEvent.click(await screen.findByRole('button', { name: CHIP }));

        const occurrence = renderHook(() =>
          useSessionInventoryOccurrence('phone-dock-host'),
        ).result.current;
        expect(occurrence?.requestedScope).toEqual({
          kind: 'current-answer',
          sessionId: SESSION,
          turnId: 'turn-7',
        });
        expect(screen.queryByRole('dialog', { name: 'Basis' })).toBeNull();
      } finally {
        unregister();
      }
    });

    it('falls back to the launcher dialog, in front, while no chat host is registered', async () => {
      // Before the dock's host has registered (or where no dock hosts this
      // chat), the handoff is refused. The chip must still open this
      // answer's Basis, not do nothing.
      mocks.isMobile = true;
      mocks.realLauncher = true;
      renderTranscript([answer('turn-7')]);

      fireEvent.click(
        screen.getByRole('button', { name: 'Answer details and actions' }),
      );
      fireEvent.click(await screen.findByRole('button', { name: CHIP }));

      const dialog = await screen.findByRole('dialog', { name: 'Basis' });
      expect(
        JSON.parse(
          (await within(dialog).findByTestId('fallback-scope')).textContent ??
            '',
        ),
      ).toEqual({
        kind: 'current-answer',
        sessionId: SESSION,
        turnId: 'turn-7',
      });
    });

    it('opens the exact answer from its details sheet', async () => {
      mocks.isMobile = true;
      renderTranscript([answer('turn-7')]);

      expect(screen.queryByRole('button', { name: CHIP })).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'Answer details and actions' }),
      );
      const chip = await screen.findByRole('button', { name: CHIP });
      expect(
        within(
          screen.getByRole('dialog', { name: 'Answer details and actions' }),
        ).getByRole('button', { name: CHIP }),
      ).toBe(chip);
      fireEvent.click(chip);
      expectOpenedBasisFor('turn-7', chip);
    });
  });
});

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

/**
 * The placement above is DOM structure; whether the chip is actually visible
 * at rest is the cascade's answer. This lays the real row out with the real
 * stylesheets in Chromium, on a hover-capable pointer, with nothing hovered.
 */
describe.skipIf(!chromiumAvailable)('Basis chip at rest, in Chromium', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    ['normal entry', ''],
    [
      'delayed entry',
      '.message-row { animation-delay: 1s; animation-fill-mode: backwards; }',
    ],
  ])(
    'is visible and hittable while the hover-revealed row is hidden (%s)',
    async (_entry, fixtureTiming) => {
      const { container } = renderTranscript([answer('turn-7')]);
      await screen.findByRole('button', { name: CHIP });
      const css = `${resolveCssImports(resolve(HERE, '../index.css'))}\n${resolveCssImports(resolve(HERE, '../components/control-surfaces.css'))}\n${resolveCssImports(resolve(HERE, '../components/chat/chat.css'))}`;
      assertNoImportsSurvive(css);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      try {
        await page.setContent(
          `<!doctype html><style>${css}\n${fixtureTiming}</style><main style="padding:24px">${container.innerHTML}</main>`,
        );
        expect(
          await page.evaluate(() => matchMedia('(hover: hover)').matches),
        ).toBe(true);
        // Measure the at-rest cascade, after the message's real entry animation.
        await page.locator('.message-row').evaluate(async (node) => {
          await Promise.all(
            node
              .getAnimations({ subtree: true })
              .filter(
                (animation) =>
                  animation.effect?.getTiming().iterations !== Infinity,
              )
              .map((animation) => animation.finished),
          );
        });
        await page.mouse.move(1, 1);
        const result = await page.evaluate(() => {
          const chip =
            document.querySelector<HTMLElement>('.answer-basis-chip')!;
          const row = document.querySelector<HTMLElement>(
            '.turn-footer__actions',
          )!;
          const box = chip.getBoundingClientRect();
          const rowBox = row.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          return {
            chipVisible: chip.checkVisibility({ opacityProperty: true }),
            rowVisible: row.checkVisibility({ opacityProperty: true }),
            hitIsChip: hit === chip,
            height: Math.round(box.height),
            // Drawn at the bar's end, past the hidden row's reserved space.
            drawnAfterRow: box.left >= rowBox.right,
          };
        });
        expect(result).toEqual({
          chipVisible: true,
          rowVisible: false,
          hitIsChip: true,
          height: 28,
          drawnAfterRow: true,
        });
      } finally {
        await page.close();
      }
    },
  );
});

it.skipIf(chromiumAvailable)(
  'Basis chip at rest — Chromium not installed',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the at-rest visibility of the Basis chip cannot be verified. Run npm run install:playwright and retry.',
    );
  },
);

describe('answerBasisLabels', () => {
  it('names the answer by its words or its time, for the chip and its Retry', async () => {
    const { answerBasisLabels } = await import(
      '../components/chat/MessageBubble'
    );
    expect(answerBasisLabels('Short answer.', Number.NaN)).toEqual({
      answer: 'the answer “Short answer.”',
      retry: 'Basis didn’t load · Retry for the answer “Short answer.”',
    });
    expect(
      answerBasisLabels('', Date.parse('2026-08-01T00:00:00Z')).answer,
    ).toMatch(/^the answer at \S/);
    expect(answerBasisLabels('', Number.NaN)).toEqual({
      answer: 'this answer',
      retry: 'Basis didn’t load · Retry for this answer',
    });
    const long = answerBasisLabels('word '.repeat(40), Number.NaN).answer;
    expect(long.startsWith('the answer “word word')).toBe(true);
    expect(long.endsWith('…”')).toBe(true);
    expect(long.length).toBeLessThan(70);
  });
});
