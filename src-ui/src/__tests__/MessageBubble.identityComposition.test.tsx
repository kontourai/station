/**
 * @vitest-environment jsdom
 *
 * archive#1434 — the assistant row's identity surfaces compose into ONE
 * story, with #1410's turn provenance envelope as the single per-turn
 * authority.
 *
 * The two halves shipped separately and deferred to each other: #1424's
 * attribution strip suppressed its engine chip everywhere (constant-null
 * `resolveTurnEngine`), and #1410's card rendered engine/model identity next
 * to a pre-existing `message__model-badge` that showed the *requested* model
 * bare while the card's pill preferred `reportedModel` — two model statements
 * on one row, the less truthful one unlabelled.
 *
 * Every assertion below reads RENDERED HUMAN TEXT, because the defect class
 * this closes ("the row says two different things about the same fact") only
 * ever shows up in what a person sees.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../types';

vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: string }) => <div>{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: () => null }));
vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => null,
}));

const { MessageBubble } = await import('../components/chat/MessageBubble');

/**
 * archive#1423 added a share affordance to the assistant row, and it mints
 * through a react-query mutation — so the real row now needs a client. Given
 * for real rather than mocked away: this file exists to prove what the REAL
 * row renders, and a row that cannot mount inside the app's own provider tree
 * is exactly the defect it would otherwise miss.
 */
function withQueryClient(ui: ReactElement) {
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

const gap = { state: 'unavailable', reason: 'not-reported-by-engine' } as const;
const stationGap = {
  state: 'unavailable',
  reason: 'not-captured-by-station',
} as const;

function observed<T>(value: T, eventId = 'e1') {
  return {
    state: 'observed' as const,
    value,
    observedFrom: [{ eventId, method: 'turn.completed' as const }],
  };
}

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    envelopeVersion: 1,
    sessionId: 'thread-1',
    turnId: 'turn-7',
    outcome: 'completed',
    observedAt: '2026-08-01T00:00:00.000Z',
    engine: observed({ provider: 'claude' }),
    requestedModel: gap,
    reportedModel: gap,
    tools: gap,
    usage: gap,
    routingReceipt: stationGap,
    sources: stationGap,
    trustReport: stationGap,
    ...overrides,
  };
}

function renderRow(msg: ChatMessage, liveTurnId?: string) {
  return render(
    withQueryClient(
      <MessageBubble
        msg={msg}
        idx={0}
        activeSession={{
          id: 'thread-1',
          agentSlug: 'dev-agent',
          agentName: 'Dev Agent',
          messageCount: 1,
          liveTurnId,
        }}
        agents={[]}
        chatFontSize={14}
        showReasoning={false}
        showToolDetails={false}
        onCopy={() => {}}
        owner={{ id: 'casey', label: 'Casey Example' }}
      />,
    ),
  );
}

/** How many times a string appears in the row's rendered text. */
function occurrences(container: HTMLElement, needle: string): number {
  const text = container.textContent ?? '';
  return text.split(needle).length - 1;
}

/**
 * #2211: the card left the resting row. It opens from the overflow menu as a
 * dialog — the same card, one deliberate click deeper into the turn record.
 */
async function openProvenanceDialog() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'More answer actions' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Answer details' }));
  await screen.findByLabelText(/^Answer provenance/);
}

describe('assistant row identity composition (station#1434)', () => {
  it('hides available reply metrics while the answer row is streaming', () => {
    const msg: ChatMessage = {
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      provenance: envelope({ replyMetrics: { durationMs: 112_000 } }),
    };

    const live = renderRow(msg, msg.turnId);
    expect(screen.getByText('Here is the answer.')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Reply signature' })).toBeNull();
    live.unmount();

    renderRow(msg);
    const signature = screen.getByRole('group', { name: 'Reply signature' });
    expect(within(signature).getByText('1m 52s')).toBeTruthy();
  });

  it('resolves the engine chip from the turn envelope, in the card’s own vocabulary', async () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      provenance: envelope(),
    });

    // The strip's engine chip is back — and it names the engine the way the
    // card does (`engineDisplayLabel`), not the raw slug.
    const chip = container.querySelector('.engine-chip');
    expect(chip?.textContent).toBe('Claude Code');
    // …and it is stated exactly ONCE on the row: the dialog-hosted card does
    // not put a second statement on the resting row.
    expect(occurrences(container, 'Claude Code')).toBe(1);
    // The card is still there — one click deeper — and still the checkable
    // record, opened expanded.
    await openProvenanceDialog();
    const card = screen.getByLabelText('Answer provenance for turn turn-7');
    expect(card).toBeTruthy();
    const summary = card.querySelector('.turn-provenance__summary');
    expect(summary?.textContent).toContain('Provenance');
  });

  it('names Station’s own engine "Station", never the raw adapter slug, on the governed naming surface', () => {
    // `station-agent` is the provider the Station-agent orchestration adapter
    // stamps on its canonical events; `bedrock`/`ollama` are Model
    // connections Station's own engine executes through. All three are the
    // same engine the picker and `agentEngineDescriptor` call "Station", so
    // a turn's chip must not read them back as ids.
    for (const provider of ['station-agent', 'bedrock', 'ollama']) {
      const { container, unmount } = renderRow({
        role: 'assistant',
        content: 'Here is the answer.',
        turnId: 'turn-7',
        provenance: envelope({ engine: observed({ provider }) }),
      });
      expect(container.querySelector('.engine-chip')?.textContent).toBe(
        'Station',
      );
      expect(occurrences(container, provider)).toBe(0);
      unmount();
    }
  });

  it('keeps the raw provider slug when the envelope names an engine this build has no product name for', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      provenance: envelope({
        engine: observed({ provider: 'some-new-engine' }),
      }),
    });

    // No invented label: the identifier the envelope observed IS the honest
    // answer, and it matches what the card's Engine row shows.
    expect(container.querySelector('.engine-chip')?.textContent).toBe(
      'some-new-engine',
    );
  });

  it('renders requested and reported models as two LABELLED claims when they disagree, and never repeats either', async () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      // The pre-existing bare badge would have shown this requested model
      // with no label at all, next to a card pill preferring the reported
      // one — the archive#1182 disagree case.
      model: 'sonnet-latest',
      provenance: envelope({
        requestedModel: observed('sonnet-latest', 'e2'),
        reportedModel: observed('sonnet-9-20260701', 'e3'),
      }),
    });

    const claims = container.querySelector('.message__model-claims');
    expect(claims).toBeTruthy();
    expect(within(claims as HTMLElement).getByText('Requested')).toBeTruthy();
    expect(within(claims as HTMLElement).getByText('Reported')).toBeTruthy();

    // The label and the value are separate WORDS, not one welded token: the
    // rendered text a person reads (and a screen reader announces, and a
    // copy-paste yields) is "Requested Sonnet Latest". #1536 B5: the VALUE is
    // the shared identity label, never the raw observed id, which now lives in
    // the title alongside it.
    const rendered = Array.from(
      (claims as HTMLElement).querySelectorAll('.message__model-claim'),
    ).map((claim) => claim.textContent);
    expect(rendered).toEqual([
      'Requested Sonnet Latest',
      'Reported Sonnet 9 20260701',
    ]);

    // Each model identity is claimed exactly once on the row — the card's
    // collapsed pill does not restate the model the row already labels.
    expect(occurrences(container, 'Sonnet 9 20260701')).toBe(1);
    // 'Sonnet Latest' is a substring of nothing else here.
    expect(occurrences(container, 'Sonnet Latest')).toBe(1);
    // And the raw ids reach the reader only through the claim titles.
    expect(occurrences(container, 'sonnet-9-20260701')).toBe(0);

    // And the legacy bare badge is gone: no unlabelled model claim survives.
    expect(container.querySelector('.message__model-badge')).toBeNull();

    // With BOTH facts stated on the row, the dialog-hosted card still opens
    // as the checkable record.
    await openProvenanceDialog();
    const card = screen.getByLabelText('Answer provenance for turn turn-7');
    const summary = card.querySelector('.turn-provenance__summary');
    expect(summary?.textContent).toContain('Provenance');
  });

  it('keeps the request’s options attached to the claim that names the request, attributed so they never read as engine-reported', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      modelOptions: { effort: 'high' },
      provenance: envelope({
        requestedModel: observed('sonnet-latest', 'e2'),
        reportedModel: observed('sonnet-9-20260701', 'e3'),
      }),
    });

    const [requested, reported] = Array.from(
      container.querySelectorAll('.message__model-claim'),
    );
    // The hover text a person reads: options ride the requested claim…
    expect(requested.getAttribute('title')).toBe(
      'Model requested (sonnet-latest) · Station requested: Reasoning effort: high',
    );
    // …and never the reported one, which would read as the engine's report.
    expect(reported.getAttribute('title')).toBe(
      'Model reported by engine (sonnet-9-20260701)',
    );
  });

  it('still surfaces the request’s options when the envelope observed only the model the engine reported', () => {
    // The pre-#1434 badge always carried effort/thinking; a reported-only
    // row must not lose them silently just because the request slot is a gap.
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      modelOptions: { effort: 'high' },
      provenance: envelope({
        reportedModel: observed('sonnet-9-20260701', 'e3'),
      }),
    });

    const claims = container.querySelectorAll('.message__model-claim');
    expect(claims).toHaveLength(1);
    expect(claims[0].textContent).toBe('Reported Sonnet 9 20260701');
    expect(claims[0].getAttribute('title')).toBe(
      'Model reported by engine (sonnet-9-20260701) · Station requested: Reasoning effort: high',
    );
  });

  it('adds no options note to a row that has none', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      provenance: envelope({
        reportedModel: observed('sonnet-9-20260701', 'e3'),
      }),
    });

    expect(
      container.querySelector('.message__model-claim')?.getAttribute('title'),
    ).toBe('Model reported by engine (sonnet-9-20260701)');
  });

  it('states one model claim when the engine reported back exactly what Station requested', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      model: 'sonnet-9-20260701',
      provenance: envelope({
        requestedModel: observed('sonnet-9-20260701', 'e2'),
        reportedModel: observed('sonnet-9-20260701', 'e3'),
      }),
    });

    const claims = container.querySelector('.message__model-claims');
    expect(within(claims as HTMLElement).getByText('Model')).toBeTruthy();
    expect(occurrences(container, 'Sonnet 9 20260701')).toBe(1);
    expect(within(claims as HTMLElement).queryByText('Requested')).toBeNull();
  });

  it('claims no model at all when the envelope observed none — never back-filled from the request record the card is simultaneously reporting as a gap', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      // Station's own stored request. The envelope observed no model, and
      // the card says so; showing this next to that gap is exactly the
      // contradiction #1434 closes.
      model: 'claude-3-7-sonnet-latest',
      provenance: envelope(),
    });

    expect(container.querySelector('.message__model-claims')).toBeNull();
    expect(occurrences(container, '3.7 Sonnet Latest')).toBe(0);
    expect(occurrences(container, 'claude-3-7-sonnet-latest')).toBe(0);
  });

  it('degrades the strip to honest absence — and never crashes — on an envelope this build cannot read', async () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      model: 'claude-3-7-sonnet-latest',
      provenance: { envelopeVersion: 9999, engine: { state: 'observed' } },
    });

    // No engine chip, no partial claim, transcript intact.
    expect(container.querySelector('.engine-chip')).toBeNull();
    expect(screen.getByText('Here is the answer.')).toBeTruthy();
    // An unreadable envelope is not an envelope: the row keeps the pre-#1434
    // badge behaviour rather than silently dropping the model it does know.
    expect(container.querySelector('.message__model-claims')).toBeNull();
    // #1536 B5: through the shared identity rule. The private table this
    // replaced answered "Custom" for every model newer than Claude 3, so a row
    // running claude-opus-5 named it "Custom" while Home named it "Opus 5".
    expect(screen.getByText('3.7 Sonnet Latest')).toBeTruthy();
    // The unreadable record is still reachable — and still honest about
    // reading nothing (#2211: from the overflow menu's dialog).
    await openProvenanceDialog();
    expect(
      screen.getByText(/format this version of Station cannot read\.$/),
    ).toBeTruthy();
  });

  it('states no engine when the envelope is readable but its engine slot is a gap', async () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      turnId: 'turn-7',
      provenance: envelope({ engine: gap }),
    });

    expect(container.querySelector('.engine-chip')).toBeNull();
    // The card keeps its own honest headline when the row states nothing.
    await openProvenanceDialog();
    const card = screen.getByLabelText('Answer provenance for turn turn-7');
    const summary = card.querySelector('.turn-provenance__summary');
    expect(summary?.textContent).toContain('Engine unknown');
  });

  it('preserves non-accessibility output for a row with no provenance', () => {
    // The assertions pin existing row content and provenance behavior while
    // explicitly allowing the intentional button and SVG accessibility work.
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      model: 'claude-3-7-sonnet-latest',
      modelOptions: { effort: 'high' },
    });

    const copy =
      container.querySelector<HTMLButtonElement>('.message__copy-btn');
    expect(copy?.type).toBe('button');
    expect(copy?.getAttribute('aria-label')).toBe('Copy answer');
    expect(copy?.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(screen.getByText('3.7 Sonnet Latest')).toBeTruthy();
    expect(screen.getByText('Here is the answer.')).toBeTruthy();
  });
  /**
   * #1536 B5 / review H1. The badge is the row's ONLY model statement when the
   * envelope is absent or unreadable, and the private table it used to call —
   * five Claude 3 ids, "Custom" for everything else — was deleted with no
   * render assertion left behind. Calling the helper directly (as
   * `modelIdentityLabel.test.ts` does) does not prove this element renders its
   * result: the badge could go back to a table, or to `msg.requestedModel`,
   * and every helper test would stay green.
   */
  it('renders the shared identity label as the badge text when no envelope is readable', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      model: 'claude-opus-5',
      provenance: { envelopeVersion: 9999, engine: { state: 'observed' } },
    });

    const badge = container.querySelector('.message__model-badge');
    expect(badge).toBeTruthy();
    // The exact string is the whole assertion: neither the raw id nor the
    // retired table's "Custom" can satisfy it, so restating those as separate
    // `not.toBe` lines proved nothing the equality did not already.
    expect(badge?.textContent).toBe('Opus 5');
  });

  it('renders the badge for a row carrying no provenance at all', () => {
    const { container } = renderRow({
      role: 'assistant',
      content: 'Here is the answer.',
      model: 'claude-opus-5[1m]',
    });

    expect(container.querySelector('.message__model-badge')?.textContent).toBe(
      'Opus 5 (1M)',
    );
  });
});

/**
 * #3355: the assistant avatar's engine mark comes from the turn's own
 * envelope, the same authority as the engine chip — never the agent's live
 * binding (archive#1424). Before, a row carrying `agentDisplayName` drew
 * initials ("RR") under a dock header that showed the Codex mark.
 */
describe('assistant avatar engine mark (#3355)', () => {
  function renderWithAgents(msg: ChatMessage, agents: unknown[]) {
    return render(
      withQueryClient(
        <MessageBubble
          msg={msg}
          idx={0}
          activeSession={{
            id: 'thread-1',
            agentSlug: 'release-reviewer',
            agentName: 'Release Reviewer',
            messageCount: 1,
          }}
          agents={agents as never}
          chatFontSize={14}
          showReasoning={false}
          showToolDetails={false}
          onCopy={() => {}}
          owner={{ id: 'casey', label: 'Casey Example' }}
        />,
      ),
    );
  }

  function avatarBrand(container: HTMLElement) {
    const avatar = container.querySelector('.brand-icon');
    expect(avatar).not.toBeNull();
    return avatar?.getAttribute('data-brand-key') ?? null;
  }

  const codexTurn = {
    role: 'assistant' as const,
    content: 'OK',
    turnId: 'turn-7',
    agentSlug: agentId('release-reviewer'),
    provenance: envelope({ engine: observed({ provider: 'codex' }) }),
  };

  it('draws the engine the turn recorded on a row that carries its own display name', () => {
    const { container } = renderWithAgents(
      { ...codexTurn, agentDisplayName: 'Release Reviewer' },
      [],
    );
    expect(avatarBrand(container)).toBe('codex');
  });

  it('keeps the recorded engine after the agent is rebound to another engine', () => {
    // The catalog now says Claude; the turn ran on Codex. History keeps Codex.
    const { container } = renderWithAgents(codexTurn, [
      {
        slug: 'release-reviewer',
        name: 'Release Reviewer',
        engineId: 'claude',
      },
    ]);
    expect(avatarBrand(container)).toBe('codex');
  });

  it('draws the recorded engine for a deleted agent', () => {
    const { container } = renderWithAgents(codexTurn, []);
    expect(avatarBrand(container)).toBe('codex');
  });

  it('a row with no envelope renders as before', () => {
    const { container } = renderWithAgents(
      { ...codexTurn, provenance: undefined },
      [
        {
          slug: 'release-reviewer',
          name: 'Release Reviewer',
          engineId: 'claude',
        },
      ],
    );
    expect(avatarBrand(container)).toBe('claude');
  });
});
