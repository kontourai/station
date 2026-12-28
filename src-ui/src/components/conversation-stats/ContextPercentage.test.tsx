/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  refetch: vi.fn(),
  stats: { contextWindowPercentage: 25 } as {
    contextWindowPercentage?: number;
    reportedCosts?: Array<{ unit: string; amount: number }>;
    contextAwaiting?: { provider: string };
  },
}));

vi.mock('../../contexts/StatsContext', () => ({
  useStats: () => ({ stats: harness.stats, refetch: harness.refetch }),
}));

import { ChatDetailsIntentContext } from '../chat-dock/chatDetailsIntent';
import { ContextPercentage } from './ContextPercentage';

const props = {
  agentSlug: 'acp-engine',
  conversationId: 'thread-1',
  apiBase: 'http://localhost:3242',
};

describe('ContextPercentage live ACP usage', () => {
  beforeEach(() => {
    harness.refetch.mockReset();
    harness.stats = { contextWindowPercentage: 25 };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test('uses a valid live context observation over stale refetched stats', () => {
    render(
      <ContextPercentage
        {...props}
        liveUsage={{ contextTokens: 100_000, contextWindowTokens: 200_000 }}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Context 50.0% used' }),
    ).toBeTruthy();
    expect(screen.getByText('50%')).toBeTruthy();
  });

  test('paints the meter fill and its rest tint through theme rungs, never a pigment (#2140)', () => {
    // The fill used to be a hex from `getContextWindowColor`. What is pinned
    // is that it NAMES a rung; `theme-rung-contrast.test.ts` measures what the
    // rung resolves to. The rest of the chip is styled by its stylesheet.
    const { container } = render(
      <ContextPercentage
        {...props}
        liveUsage={{ contextTokens: 120_000, contextWindowTokens: 200_000 }}
      />,
    );
    const button = container.querySelector(
      'button.context-meter',
    ) as HTMLElement;
    expect(button.getAttribute('style')).toBeNull();
    const fill = container.querySelector('.context-meter__fill') as HTMLElement;
    expect(fill.getAttribute('stroke-dasharray')).toBe('60 100');
    expect(fill.style.stroke).toBe('var(--meter-mid)');
  });

  test('renders an exact zero-used observation as 0%', () => {
    render(
      <ContextPercentage
        {...props}
        liveUsage={{ contextTokens: 0, contextWindowTokens: 200_000 }}
      />,
    );

    expect(screen.getByText('0%')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Context 0.0% used' }),
    ).toBeTruthy();
  });

  test('falls back to refetched stats when the live pair is invalid', () => {
    render(
      <ContextPercentage
        {...props}
        liveUsage={{ contextTokens: 100, contextWindowTokens: 0 }}
      />,
    );

    expect(screen.getByText('25%')).toBeTruthy();
  });

  test.each([undefined, Number.NaN, -1])(
    'omits unknown or malformed refetched percentage %s',
    (contextWindowPercentage) => {
      harness.stats = { contextWindowPercentage };
      const { container } = render(<ContextPercentage {...props} />);
      expect(container.innerHTML).toBe('');
    },
  );

  test('continues to refetch when the message count changes', () => {
    const view = render(<ContextPercentage {...props} messageCount={0} />);
    expect(harness.refetch).not.toHaveBeenCalled();

    view.rerender(<ContextPercentage {...props} messageCount={1} />);
    expect(harness.refetch).toHaveBeenCalledTimes(1);
  });

  test("falls back to the engine's own context reading and names its cost in the engine's unit", () => {
    harness.stats = {};
    render(
      <ContextPercentage
        {...props}
        liveUsage={{
          contextPercent: 12.5,
          reportedCost: { amount: 0.0745, unit: 'credit', scope: 'turn' },
        }}
      />,
    );
    const button = screen.getByRole('button', {
      name: 'Context 12.5% used · 0.0745 credits last turn',
    });
    expect(button).toBeTruthy();
    expect(button.getAttribute('aria-label')).not.toMatch(/\$/);
    expect(screen.getByText('13%')).toBeTruthy();
  });

  test.each([
    [0.0535, '0.0535'],
    [0, '0'],
    [1.2e-10, '1.2e-10'],
  ] as const)(
    'a reopened conversation preserves %s credits',
    (amount, label) => {
      harness.stats = {
        contextWindowPercentage: 2.2,
        reportedCosts: [{ unit: 'credit', amount }],
      };
      render(<ContextPercentage {...props} />);
      expect(
        screen.getByRole('button', {
          name: `Context 2.2% used · ${label} credits this session`,
        }),
      ).toBeTruthy();
    },
  );

  test('a token-pair observation outranks the engine reading', () => {
    render(
      <ContextPercentage
        {...props}
        liveUsage={{
          contextTokens: 50_000,
          contextWindowTokens: 200_000,
          contextPercent: 90,
        }}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Context 25.0% used' }),
    ).toBeTruthy();
  });
});

describe('after Start fresh or an engine switch, while the new context is awaited', () => {
  beforeEach(() => {
    harness.stats = {
      contextWindowPercentage: 40,
      contextAwaiting: { provider: 'codex' },
    };
  });

  test('with Chat details off the ring keeps the last figure, as on main', () => {
    render(<ContextPercentage {...props} onClick={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: 'Context 40.0% used' }),
    ).toBeTruthy();
  });

  test('with Chat details on the ring says it is waiting instead of the old figure', () => {
    render(
      <ChatDetailsIntentContext.Provider value={vi.fn()}>
        <ContextPercentage {...props} />
      </ChatDetailsIntentContext.Provider>,
    );
    expect(
      screen.getByRole('button', { name: 'Context: waiting for codex' }),
    ).toBeTruthy();
    expect(screen.queryByText('40%')).toBeNull();
  });
});
