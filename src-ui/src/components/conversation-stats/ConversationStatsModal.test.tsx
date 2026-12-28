/** @vitest-environment jsdom */

import { buildThreadUsageTree } from '@kontourai/station-shared/thread-usage-tree';
import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ConversationStatsModal } from './ConversationStatsModal';
import type { ConversationStatsSnapshot } from './types';

/**
 * archive#3201: the panel used to render every absent measurement as `0`
 * and `$0.0000`, beside a header that WAS derived — one heading, one real
 * number, six invented ones, with no way to tell them apart. These tests
 * pin the three states apart end to end.
 */

const baseProps = {
  isVisible: true,
  isLoading: false,
  onToggle: vi.fn(),
};

function renderModal(stats: ConversationStatsSnapshot) {
  return render(<ConversationStatsModal {...baseProps} stats={stats} />);
}

/** Reads the "<label>: <value>" row the modal renders for a figure. */
function rowValue(label: string): string | undefined {
  const node = screen
    .getAllByText((_, element) => {
      const text = element?.textContent ?? '';
      return (
        element?.children.length === 0 && text.trim().startsWith(`${label}:`)
      );
    })
    .at(0);
  return node?.textContent?.split(':').slice(1).join(':').trim();
}

const MEASURED: ConversationStatsSnapshot = {
  modelId: 'claude-sonnet-4-5',
  conversationId: 'c1',
  turns: 2,
  toolCalls: 3,
  inputTokens: 1_200,
  outputTokens: 340,
  totalTokens: 1_540,
  estimatedCost: 0.0125,
  contextTokens: 20_000,
  contextWindowPercentage: 10,
  userMessageTokens: 400,
  assistantMessageTokens: 340,
  systemPromptTokens: 900,
  mcpServerTokens: 120,
  contextFilesTokens: 0,
  measurement: { source: 'station-memory' },
};

describe('ConversationStatsModal — measured figures', () => {
  test('renders every reported figure, cost included', () => {
    renderModal(MEASURED);

    expect(rowValue('In')).toBe('1,200');
    expect(rowValue('Out')).toBe('340');
    expect(rowValue('Total')).toBe('1,540');
    expect(screen.getByText('Total: $0.0125 est.')).toBeTruthy();
    expect(screen.getByText('Per Turn: $0.0063 est.')).toBeTruthy();
  });

  test('a Station-measured session gets no unreported disclosure', () => {
    renderModal(MEASURED);

    expect(screen.queryByText(/did not report/)).toBeNull();
  });

  test('a reported zero cost still renders as a cost, not a dash', () => {
    renderModal({ ...MEASURED, estimatedCost: 0 });

    expect(screen.getByText('Total: $0.0000 est.')).toBeTruthy();
  });

  test('two models that read alike each show their id beside the name', () => {
    const measured = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
    renderModal({
      ...MEASURED,
      modelStats: {
        'gpt-5.5': { ...measured, turns: 1, toolCalls: 0 },
        'gpt-5-5': { ...measured, turns: 2, toolCalls: 0 },
        'zai/glm-5.3': { ...measured, turns: 3, toolCalls: 0 },
        'openrouter/glm-5.3': { ...measured, turns: 4, toolCalls: 0 },
        'claude-opus-5': { ...measured, turns: 5, toolCalls: 0 },
      } as unknown as ConversationStatsSnapshot['modelStats'],
    });

    for (const name of [
      'GPT 5.5 (gpt-5.5)',
      'GPT 5.5 (gpt-5-5)',
      'zai/glm-5.3',
      'openrouter/glm-5.3',
      'Claude Opus 5',
    ])
      expect(screen.getByText(name)).toBeTruthy();
  });

  test('keeps per-model missing measurements distinct from measured zeroes', () => {
    renderModal({
      ...MEASURED,
      modelStats: {
        'missing-model': { turns: 1, toolCalls: 0 },
        'zero-model': {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          turns: 0,
          toolCalls: 0,
          estimatedCost: 0,
          contextTokens: 0,
        },
      } as unknown as ConversationStatsSnapshot['modelStats'],
    });

    expect(screen.getByText('Missing Model')).toBeTruthy();
    expect(screen.getByText('Zero Model')).toBeTruthy();
    expect(screen.getByText('In: Not reported')).toBeTruthy();
    expect(screen.getByText('Out: Not reported')).toBeTruthy();
    expect(screen.getByText('Total: Not reported')).toBeTruthy();
    expect(screen.getByText('Cost: Not reported')).toBeTruthy();
    expect(screen.getByText('In: 0')).toBeTruthy();
    expect(screen.getByText('Out: 0')).toBeTruthy();
    expect(screen.getByText('Total: 0')).toBeTruthy();
    expect(screen.getByText('Cost: $0.0000 est.')).toBeTruthy();
  });
});

describe('ConversationStatsModal — unmeasured figures', () => {
  /**
   * The exact shape behind archive#3201's screenshot: an ACP/OpenCode
   * session reports context occupancy and nothing else.
   */
  const UNMEASURED: ConversationStatsSnapshot = {
    modelId: 'opencode-glm',
    conversationId: 'c2',
    turns: 1,
    toolCalls: 0,
    contextTokens: 27_554,
    contextWindowPercentage: 13.8,
    measurement: { source: 'engine-events', provider: 'acp' },
  };

  test('collapses the sections whose every figure the engine left unreported', () => {
    renderModal(UNMEASURED);

    // An ACP session reports context occupancy only, so three cards used to
    // sit fully dashed above the disclosure — reading as broken data rather
    // than absent data. The disclosure alone carries an all-unreported class.
    expect(screen.queryByText('Total LLM Consumption')).toBeNull();
    expect(screen.queryByText('Per Turn Averages')).toBeNull();
    expect(screen.queryByText('Cost')).toBeNull();
    expect(screen.queryByText('In: Not reported')).toBeNull();
    // Activity is Station's own count of the session, not the engine's
    // report, so it stays.
    expect(screen.getByText('Activity')).toBeTruthy();
    expect(screen.getByText('Turns: 1')).toBeTruthy();
  });

  test('a section with any reported figure keeps its dashes for the unreported ones', () => {
    renderModal({
      ...UNMEASURED,
      inputTokens: 500,
      outputTokens: 60,
      totalTokens: 560,
    });

    expect(rowValue('In')).toBe('500');
    expect(rowValue('Out')).toBe('60');
    expect(rowValue('Total')).toBe('560');
    // The cost section is still entirely unreported, so it stays collapsed.
    expect(screen.queryByText('Cost')).toBeNull();
  });

  test('names the engine and the classes it did not report', () => {
    renderModal(UNMEASURED);

    const note = screen.getByText(/did not report/).textContent ?? '';
    expect(note).toContain('Custom engine');
    expect(note).toContain('token counts');
    expect(note).toContain('cost');
    // Context usage WAS reported here, so the note must not claim it wasn't.
    expect(note).not.toContain('context usage');
  });

  test('engine-reported credits and a context reading are not called unreported, and the engine is named', () => {
    // Kiro (KAS): credits in its own unit and a context percentage, no tokens.
    render(
      <ConversationStatsModal
        {...baseProps}
        engineName="Kiro (KAS)"
        stats={{
          modelId: 'auto',
          conversationId: 'c-kas',
          turns: 1,
          toolCalls: 0,
          contextWindowPercentage: 2.2,
          reportedCosts: [{ unit: 'credit', amount: 0.0535 }],
          measurement: { source: 'engine-events', provider: 'acp' },
        }}
      />,
    );
    const note = screen.getByText(/did not report/).textContent ?? '';
    expect(note).toMatch(
      /^Kiro \(KAS\) did not report token counts for this session/,
    );
    expect(note).not.toContain('Custom engine');
    expect(note).not.toContain('cost');
    expect(note).not.toContain('context usage');
  });

  test('the derived context header still renders — it is the one real number', () => {
    renderModal(UNMEASURED);

    expect(screen.getByText('13.8%')).toBeTruthy();
    expect(screen.getByText(/27,554 tokens/)).toBeTruthy();
  });

  test('falls back to the raw provider id, and then to a neutral phrase, rather than inventing an engine name', () => {
    renderModal({
      ...UNMEASURED,
      measurement: { source: 'engine-events', provider: 'brand-new-engine' },
    });
    expect(screen.getByText(/brand-new-engine did not report/)).toBeTruthy();

    screen.getByText(/brand-new-engine/); // sanity: rendered once above
  });

  test('a session with no provider attributed says so without naming one', () => {
    renderModal({
      ...UNMEASURED,
      measurement: { source: 'engine-events' },
    });

    expect(
      screen.getByText(/This session’s engine did not report/),
    ).toBeTruthy();
  });
});

describe('ConversationStatsModal — partially measured figures', () => {
  /** Claude Code: tokens and cost reported, context occupancy reported too. */
  const PARTIAL: ConversationStatsSnapshot = {
    modelId: 'claude-sonnet-4-5',
    conversationId: 'c3',
    turns: 2,
    toolCalls: 5,
    inputTokens: 900,
    outputTokens: 120,
    totalTokens: 1_020,
    measurement: { source: 'engine-events', provider: 'claude' },
  };

  test('shows the tokens that were reported and collapses the unreported cost section', () => {
    renderModal(PARTIAL);

    // Claude's declared cache-inclusivity is 'disjoint' (input excludes
    // cache), so the In label carries the qualifier the declaration backs
    // (archive#4196).
    expect(rowValue('In (uncached)')).toBe('900');
    expect(rowValue('Out')).toBe('120');
    expect(rowValue('Total')).toBe('1,020');
    // Cost was reported by neither a turn nor the engine, so its card —
    // every figure a dash — collapses into the disclosure.
    expect(screen.queryByText('Cost')).toBeNull();
  });

  test('the disclosure names only the classes actually missing', () => {
    renderModal(PARTIAL);

    const note = screen.getByText(/did not report/).textContent ?? '';
    expect(note).toContain('Claude Code');
    expect(note).toContain('cost');
    expect(note).toContain('context usage');
    expect(note).not.toContain('token counts');
  });

  test('per-turn averages dash the unmeasured breakdown instead of averaging zero', () => {
    renderModal(PARTIAL);

    // `userMessageTokens` is a Station-engine context measurement; an
    // external engine never reports it, and `|| 0` used to average it to 0.
    expect(rowValue('User')).toBe('Not reported');
    expect(rowValue('Assistant')).toBe('Not reported');
    expect(screen.getByText(/Total In \(uncached\)\s*:\s*450/)).toBeTruthy();
  });

  test('activity counts still render as numbers — Station counts those itself', () => {
    renderModal(PARTIAL);

    expect(screen.getByText('Turns: 2')).toBeTruthy();
    expect(screen.getByText('Tool Calls: 5')).toBeTruthy();
  });
});

/**
 * `stats === null` is what a settled-empty read AND a failed read
 * both look like, and `useStats` dropped the query error entirely — so a
 * failed stats read was drawn as "No stats available", a measurement claim
 * over a request that never answered. Same defect shape as SHELL-09.
 */
describe('ConversationStatsModal read failure', () => {
  test('renders the failure with a retry, not "No stats available"', () => {
    const onRetry = vi.fn();
    render(
      <ConversationStatsModal
        {...baseProps}
        stats={null}
        error={new Error('stats read failed')}
        onRetry={onRetry}
      />,
    );

    expect(screen.queryByText('No stats available')).toBeNull();
    expect(
      screen.getByText("Couldn't load conversation statistics"),
    ).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('stats read failed')).toBeNull();

    screen.getByRole('button', { name: 'Retry' }).click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('still says "No stats available" when the read genuinely settled empty', () => {
    render(<ConversationStatsModal {...baseProps} stats={null} />);

    expect(screen.getByText('No stats available')).toBeTruthy();
    expect(
      screen.queryByText("Couldn't load conversation statistics"),
    ).toBeNull();
  });

  test('the wait outranks the failure while the first read is in flight', () => {
    render(
      <ConversationStatsModal
        {...baseProps}
        isLoading
        stats={null}
        error={new Error('stats read failed')}
      />,
    );

    expect(
      screen.getByLabelText('Loading conversation statistics'),
    ).toBeTruthy();
    expect(
      screen.queryByText("Couldn't load conversation statistics"),
    ).toBeNull();
  });
});

describe('ConversationStatsModal — cache-honest totals (station#4196)', () => {
  /**
   * The wire shape the 212x known-answer fixture produces end to end (the
   * fold->wire half is pinned in `conversation-manager.test.ts` with the
   * same numbers): cold-cache 3-turn Claude session, input 30/45/60,
   * cache_creation 9000/400/700, cache_read 0/9000/9400.
   */
  const DISJOINT_CLAUDE: ConversationStatsSnapshot = {
    modelId: 'claude-sonnet-4-5',
    conversationId: 'c-cache',
    turns: 3,
    toolCalls: 0,
    inputTokens: 135,
    outputTokens: 600,
    totalTokens: 735,
    cacheReadTokens: 18_400,
    cacheWriteTokens: 10_100,
    measurement: { source: 'engine-events', provider: 'claude' },
  };

  test('renders cache rows and the exact honest prompt-side total for a disjoint provider', () => {
    renderModal(DISJOINT_CLAUDE);

    expect(rowValue('In (uncached)')).toBe('135');
    expect(rowValue('Cache read')).toBe('18,400');
    expect(rowValue('Cache write')).toBe('10,100');
    // The known answer: 135 + 10,100 + 18,400 — where the pre-fix modal
    // said 135 under the same "sent across all API calls" subtitle.
    expect(rowValue('Input total')).toBe('28,635');
    // And the card total includes cache too: 735 + 28,500.
    expect(rowValue('Total')).toBe('29,235');
  });

  test("an 'unverified' provider's figures are never summed — components render separately", () => {
    renderModal({
      modelId: 'gpt-5.3-codex',
      conversationId: 'c-codex',
      turns: 2,
      toolCalls: 1,
      inputTokens: 2_200,
      outputTokens: 800,
      totalTokens: 3_000,
      cacheReadTokens: 900,
      measurement: { source: 'engine-events', provider: 'codex' },
    });

    // No inclusivity claim on the label (whether codex's input already
    // contains its cached tokens is undeclared-as-unverified), no
    // Station-built sum anywhere — the provider's own figures stand.
    expect(rowValue('In')).toBe('2,200');
    expect(rowValue('Cache read')).toBe('900');
    expect(screen.queryByText(/Input total/)).toBeNull();
    expect(rowValue('Total')).toBe('3,000');
    expect(screen.queryByText(/3,900/)).toBeNull();
  });

  test('an absent-cache session gets no invented cache rows and keeps the uncached labeling', () => {
    renderModal({
      modelId: 'claude-sonnet-4-5',
      conversationId: 'c-nocache',
      turns: 1,
      toolCalls: 0,
      inputTokens: 500,
      outputTokens: 200,
      totalTokens: 700,
      measurement: { source: 'engine-events', provider: 'claude' },
    });

    // The declaration still backs the qualifier — claude input excludes
    // cache whether or not this session used any — but with no cache
    // observation there is no row and no summed claim (absent is not zero).
    expect(rowValue('In (uncached)')).toBe('500');
    expect(screen.queryByText(/Cache read/)).toBeNull();
    expect(screen.queryByText(/Cache write/)).toBeNull();
    expect(screen.queryByText(/Input total/)).toBeNull();
    expect(rowValue('Total')).toBe('700');
  });

  test('a Station-memory view keeps its plain labels — inclusivity is an engine-events concept', () => {
    renderModal(MEASURED);

    expect(rowValue('In')).toBe('1,200');
    expect(screen.queryByText(/uncached/)).toBeNull();
    expect(screen.queryByText(/Input total/)).toBeNull();
  });
});

describe('ConversationStatsModal — engine-reported usage and MCP servers', () => {
  const KIRO: ConversationStatsSnapshot = {
    modelId: 'claude-sonnet-4.6',
    turns: 1,
    toolCalls: 0,
    contextWindowPercentage: 1.2,
    reportedCosts: [{ unit: 'credit', amount: 0.0745 }],
    measurement: { source: 'engine-events', provider: 'acp' },
  };

  test("shows credits in the engine's unit, never as dollars, and the engine's own context reading", () => {
    renderModal(KIRO);
    expect(screen.getByText('Engine-reported usage')).toBeTruthy();
    expect(screen.getByText('0.0745 credits')).toBeTruthy();
    expect(screen.queryByText(/\$0\.0745/)).toBeNull();
    expect(screen.getByText('As the engine reported it')).toBeTruthy();
    expect(screen.getByText('1.2%')).toBeTruthy();
  });

  test('mounts the engine MCP panel with the servers the session reported', () => {
    render(
      <ConversationStatsModal
        {...baseProps}
        stats={KIRO}
        engineMcpServers={[
          { name: 'remote', state: 'needs-auth', scope: 'engine-config' },
        ]}
        onReconnectMcpServer={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('region', { name: 'Engine MCP servers' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Sign in: remote' }),
    ).toBeTruthy();
  });
});

describe('ConversationStatsModal — "Not reported", never a false 0 (#5390)', () => {
  /**
   * What the stats route returns for a Station-agent chat whose model
   * reported no usage, after one turn: Station counted the turn, nothing
   * reported tokens or cost, and the agent's prompt is unknown. The same
   */
  const NO_USAGE: ConversationStatsSnapshot = {
    turns: 1,
    toolCalls: 0,
    conversationId: 'station:1',
    modelId: '',
    modelStats: {},
    mcpServerTokens: 26_238,
    userMessageTokens: 3,
    contextFilesTokens: 0,
    measurement: { source: 'station-memory' },
  };

  /** The route's response after Claude Code reported a turn of zeros. */
  const REPORTED_ZERO: ConversationStatsSnapshot = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    contextTokens: 0,
    turns: 1,
    toolCalls: 0,
    estimatedCost: 0,
    engines: [
      {
        provider: 'claude',
        turns: 1,
        toolCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedCost: 0,
      },
    ],
    conversationId: 'conv',
    modelId: 'configured-model',
    modelStats: {},
    assistantMessageTokens: 0,
    measurement: { source: 'engine-events', provider: 'claude' },
  };

  test('says once that the model reported no token counts, and shows no invented 0', () => {
    renderModal(NO_USAGE);

    expect(
      screen.getByText('The model did not report token counts for this chat.'),
    ).toBeTruthy();
    expect(screen.queryByText('Total LLM Consumption')).toBeNull();
    expect(screen.getByText('Turns: 1')).toBeTruthy();
    expect(screen.getByText('Total: Not reported')).toBeTruthy();
    expect(screen.getByText('Per Turn: Not reported')).toBeTruthy();
    expect(screen.queryByText(/\$0\.0000/)).toBeNull();
    expect(screen.queryByText(/^(In|Out|Total): 0$/)).toBeNull();
  });

  test('a reported zero stays zero', () => {
    renderModal(REPORTED_ZERO);

    expect(rowValue('In (uncached)')).toBe('0');
    expect(rowValue('Out')).toBe('0');
    expect(screen.getByText('Total: 0')).toBeTruthy();
    expect(screen.getByText('Total: $0.0000 est.')).toBeTruthy();
    expect(screen.getByText('Per Turn: $0.0000 est.')).toBeTruthy();
    expect(screen.queryByText(/did not report/)).toBeNull();
  });

  test('the cost card shows both the figures its heading names', () => {
    renderModal({ ...NO_USAGE, turns: 0 });

    expect(screen.getByText('Total and per-turn cost')).toBeTruthy();
    expect(screen.getByText('Total: Not reported')).toBeTruthy();
    expect(screen.getByText('Per Turn: Not reported')).toBeTruthy();
  });

  test("lists only Station's own estimates that exist", () => {
    renderModal({ ...NO_USAGE, contextWindowPercentage: 13 });

    // The same labels `slash-stats-cache-honesty.test.ts` expects.
    expect(screen.getByText('MCP Tools:')).toBeTruthy();
    expect(screen.getByText('User Messages:')).toBeTruthy();
    expect(screen.queryByText('System Prompt:')).toBeNull();
    expect(screen.queryByText('Assistant Messages:')).toBeNull();
  });
});

describe('ConversationStatsModal — several engines reported tokens (#5389)', () => {
  /**
   * The stats route's response after Claude Code then Codex both counted
   * tokens (`conversation-stats-engine-change.routes.test.ts`): no chat-wide
   * token fields, one row per engine.
   */
  const MIXED: ConversationStatsSnapshot = {
    conversationId: 'conv',
    modelId: 'codex-model',
    turns: 4,
    toolCalls: 0,
    estimatedCost: 0.25,
    modelStats: {},
    measurement: { source: 'engine-events', provider: 'codex' },
    engines: [
      {
        provider: 'claude',
        turns: 2,
        toolCalls: 0,
        inputTokens: 14,
        outputTokens: 11,
        totalTokens: 25,
        cacheReadTokens: 220,
        cacheWriteTokens: 20,
        estimatedCost: 0.25,
      },
      {
        provider: 'codex',
        turns: 2,
        toolCalls: 0,
        inputTokens: 700,
        outputTokens: 90,
        totalTokens: 790,
        cacheReadTokens: 500,
        modelId: 'codex-model',
      },
    ],
  };

  const engineBlock = (name: string) => {
    const heading = screen.getByText(name);
    return heading.parentElement?.textContent ?? '';
  };

  test("shows each engine's own token figures, and no total across engines", () => {
    renderModal(MIXED);

    expect(screen.getByText('Total LLM Consumption')).toBeTruthy();
    expect(
      screen.getByText(
        'Each engine counts tokens its own way, so there is no total across engines',
      ),
    ).toBeTruthy();
    const claude = engineBlock('Claude Code');
    expect(claude).toContain('Out: 11');
    expect(claude).toContain('Cache read: 220');
    expect(claude).toContain('Cache write: 20');
    // Claude Code's declared cache accounting backs its own sums.
    expect(claude).toContain('In (uncached): 14');
    expect(claude).toContain('Input total: 254');
    expect(claude).toContain('Total: 265');
    const codex = engineBlock('Codex');
    expect(codex).toContain('Out: 90');
    expect(codex).toContain('Cache read: 500');
    expect(codex).toContain('Total: 790');
    // Nothing says "Not reported" for figures the engines did report, and no
    // row adds the two engines' scales together.
    expect(screen.queryByText(/Not reported/)).toBeNull();
    expect(screen.queryByText(/815/)).toBeNull();
    expect(screen.queryByText(/did not report token counts/)).toBeNull();
  });

  test('one engine with tokens keeps the single chat-wide rows', () => {
    renderModal({
      ...MIXED,
      inputTokens: 14,
      outputTokens: 11,
      totalTokens: 25,
      engines: [
        MIXED.engines![0]!,
        { provider: 'acp', turns: 1, toolCalls: 0 },
      ],
    });

    expect(screen.queryByText('Claude Code')).toBeNull();
    expect(rowValue('Out')).toBe('11');
    expect(
      screen.getByText('Tokens sent/received across all API calls'),
    ).toBeTruthy();
  });
});

describe('ConversationStatsModal — usage tree for a Station chat (#5390)', () => {
  /** The tree the usage-tree route builds for a Station chat: no receipts. */
  const childless = buildThreadUsageTree({
    conversationId: 'station:1',
    provider: 'station-agent',
    receipts: [],
    subagents: [],
    delegates: [],
  });
  const STATION_CHAT: ConversationStatsSnapshot = {
    modelId: 'scripted-echo',
    conversationId: 'station:1',
    turns: 3,
    toolCalls: 0,
    inputTokens: 3,
    outputTokens: 19,
    totalTokens: 22,
    measurement: { source: 'station-memory' },
  };

  test('a Station chat with no children shows no tree contradicting its own figures', () => {
    render(
      <ConversationStatsModal
        {...baseProps}
        stats={STATION_CHAT}
        usageTree={childless}
      />,
    );

    expect(screen.getByText('Total: 22')).toBeTruthy();
    expect(screen.queryByText('Usage with children')).toBeNull();
    expect(screen.queryByText(/tokens not reported/)).toBeNull();
  });

  test('a Station chat shows nothing while its tree is still loading', () => {
    render(
      <ConversationStatsModal
        {...baseProps}
        stats={STATION_CHAT}
        usageTreeLoading
      />,
    );

    expect(screen.getByText('Total: 22')).toBeTruthy();
    expect(screen.queryByText('Usage with children')).toBeNull();
    expect(screen.queryByText(/Reading usage/)).toBeNull();
  });

  test('an engine chat keeps its tree', () => {
    render(
      <ConversationStatsModal
        {...baseProps}
        stats={{
          ...STATION_CHAT,
          measurement: { source: 'engine-events', provider: 'claude' },
        }}
        usageTree={childless}
      />,
    );

    expect(screen.getByText('Usage with children')).toBeTruthy();
  });
});
