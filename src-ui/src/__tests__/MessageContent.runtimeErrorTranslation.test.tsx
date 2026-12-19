/**
 * @vitest-environment jsdom
 *
 * #765 A1 — the durable-projection half of the failure presentation. A
 * chat rehydrated from the server event window renders its `runtime.error`
 * as an ordinary text part (`runtime-event-projection.ts` writes
 * `⚠️ <raw engine prose>` with `runtimeError: true` and, when the durable
 * event carried one, `runtimeErrorCode`). The audit's re-verification
 * (#765, main 3088300c8) showed exactly that raw prose — a verbatim
 * "No conversation found with session ID: <uuid>" — as the whole failure
 * story. These pin: a CODED part renders the same translated copy the live
 * SSE path shows (raw text demoted to the disclosure), and an UNCODED part
 * keeps its verbatim engine prose — the same honesty rule the live
 * `turnHandlers.ts` path applies.
 */
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';

import { MessageContent } from '../components/chat/message-bubble/MessageContent';

afterEach(cleanup);

const RAW_MESSAGE =
  'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';

function renderPart(
  part: Record<string, unknown>,
  callerAccess?: { continue: boolean; startChat: boolean },
) {
  return render(
    <MessageContent
      callerAccess={callerAccess}
      contentParts={[part as any]}
      textContent=""
      chatFontSize={14}
      showReasoning={false}
      showToolDetails={false}
      isStreamingMessage={false}
    />,
  );
}

describe('MessageContent projected runtime-error translation (#765 A1)', () => {
  test('a coded runtime-error part renders translated copy with the raw prose demoted to the disclosure', async () => {
    const { container } = renderPart({
      type: 'text',
      content: `⚠️ ${RAW_MESSAGE}`,
      runtimeError: true,
      runtimeErrorCode: 'engine-session-binding-dead',
    });

    // LazyMarkdown resolves asynchronously.
    await waitFor(() =>
      expect(container.textContent).toMatch(/engine session was lost/i),
    );
    // Details offers the raw engine text; it is not the headline.
    expect(container.textContent).toContain('Details');
    expect(container.textContent).toContain(RAW_MESSAGE);
    expect(container.textContent!.indexOf(RAW_MESSAGE)).toBeGreaterThan(
      container.textContent!.toLowerCase().indexOf('engine session was lost'),
    );
  });

  // The reloaded bubble's hint follows the server's open-read answer, the
  // same rule as the error card and the live bubble.
  test.each([
    [undefined, true, true],
    [{ continue: true, startChat: false }, true, false],
    [{ continue: false, startChat: false }, false, false],
  ] as const)(
    'a reloaded bubble for caller access %j recommends send=%s, new chat=%s',
    async (callerAccess, namesSend, namesNewChat) => {
      const { container } = renderPart(
        {
          type: 'text',
          content: `⚠️ ${RAW_MESSAGE}`,
          runtimeError: true,
          runtimeErrorCode: 'engine-session-binding-dead',
        },
        callerAccess,
      );
      await waitFor(() =>
        expect(container.textContent).toMatch(/engine session was lost/i),
      );
      expect(container.textContent?.includes('Send your message again')).toBe(
        namesSend,
      );
      expect(/new chat/i.test(container.textContent ?? '')).toBe(namesNewChat);
    },
  );

  // The open read can land after the transcript first renders: the memoized
  // bubble must re-render on a changed answer.
  test('a reloaded bubble picks up an open read that lands after its first render', async () => {
    const part = {
      type: 'text',
      content: `⚠️ ${RAW_MESSAGE}`,
      runtimeError: true,
      runtimeErrorCode: 'engine-session-binding-dead',
    };
    const props = {
      contentParts: [part as any],
      textContent: '',
      chatFontSize: 14,
      showReasoning: false,
      showToolDetails: false,
      isStreamingMessage: false,
    };
    const { container, rerender } = render(<MessageContent {...props} />);
    await waitFor(() =>
      expect(container.textContent).toContain('Send your message again'),
    );
    rerender(
      <MessageContent
        {...props}
        callerAccess={{ continue: false, startChat: false }}
      />,
    );
    await waitFor(() =>
      expect(container.textContent).not.toContain('Send your message again'),
    );
    expect(container.textContent).toMatch(/engine session was lost/i);
  });

  test('an uncoded runtime-error part keeps its verbatim engine prose', async () => {
    const { container } = renderPart({
      type: 'text',
      content: `⚠️ ${RAW_MESSAGE}`,
      runtimeError: true,
    });

    await waitFor(() => expect(container.textContent).toContain(RAW_MESSAGE));
    expect(container.textContent).not.toMatch(/engine session was lost/i);
  });

  test('a part with an unmapped code keeps its verbatim engine prose', async () => {
    const { container } = renderPart({
      type: 'text',
      content: '⚠️ some other failure',
      runtimeError: true,
      runtimeErrorCode: 'some-unmapped-code',
    });

    await waitFor(() =>
      expect(container.textContent).toContain('some other failure'),
    );
    expect(container.textContent).not.toMatch(/engine session was lost/i);
  });
});

test('a failed engine turn preserves its refusal without claiming the session was lost', async () => {
  const message =
    "API Error: Opus 5 (1M context)'s safeguards flagged this message.";
  const { container } = renderPart({
    type: 'text',
    content: `⚠️ ${message}`,
    runtimeError: true,
    runtimeErrorCode: 'engine-turn-failed',
  });
  await waitFor(() =>
    expect(container.textContent).toContain('This turn did not complete'),
  );
  expect(container.textContent).toContain('Details');
  expect(container.textContent).toContain(message);
  expect(container.textContent).not.toMatch(
    /engine session was lost|fresh engine session|send your message again/i,
  );
});

test('a classified Claude version refusal shows the proxy check in the message', async () => {
  const { container } = renderPart({
    type: 'text',
    content:
      '⚠️ Claude reported a client version requirement. If the connection uses a model proxy, check the proxy’s upstream client version.',
    runtimeError: true,
    runtimeErrorCode: 'engine-turn-failed',
  });
  await waitFor(() =>
    expect(container.textContent).toContain(
      'check the proxy’s upstream client version',
    ),
  );
  expect(container.textContent).toContain('This turn did not complete');
  expect(container.textContent).not.toContain('Open Details');
});

test('a station-agent retriable turn failure renders translated copy with a retry hint, not the bare engine sentence', async () => {
  const { container } = renderPart({
    type: 'text',
    content: '⚠️ The response stream failed.',
    runtimeError: true,
    runtimeErrorCode: 'station_agent_turn_failed',
  });
  await waitFor(() =>
    expect(container.textContent).toMatch(/did not complete/i),
  );
  expect(container.textContent).toMatch(/send it again to retry/i);
  expect(container.textContent).not.toContain('Raw engine message');
});

test('a station-agent failure with a status-derived reason renders that reason', async () => {
  const reason = 'The model provider returned an error (HTTP 500).';
  const { container } = renderPart({
    type: 'text',
    content: `⚠️ ${reason}`,
    runtimeError: true,
    runtimeErrorCode: 'station_agent_turn_failed',
  });
  await waitFor(() =>
    expect(container.textContent).toMatch(/did not complete/i),
  );
  expect(container.textContent).toContain(reason);
  expect(container.textContent).not.toContain('could not finish this turn');
});

test('a station-agent failure never renders provider text under its code', async () => {
  const { container } = renderPart({
    type: 'text',
    content: '⚠️ upstream exploded sk-live-SECRET-42 leaked detail',
    runtimeError: true,
    runtimeErrorCode: 'station_agent_turn_failed',
  });
  await waitFor(() =>
    expect(container.textContent).toMatch(/did not complete/i),
  );
  expect(container.textContent).not.toContain('sk-live-SECRET');
});

test.each([undefined, 'station_agent_turn_unavailable'] as const)(
  'a stored provider ambiguity with code %s shows the provider title and keeps the original under closed Details',
  async (runtimeErrorCode) => {
    const raw =
      'Station agent did not accept the task turn: Multiple enabled LLM provider connections require an explicit default.';
    const { container } = renderPart({
      type: 'text',
      content: `⚠️ ${raw}`,
      runtimeError: true,
      runtimeErrorCode,
    });
    await waitFor(() =>
      expect(container.textContent).toContain(
        'Station can’t choose a provider',
      ),
    );
    expect(container.textContent).toContain(
      'Couldn’t start: more than one provider',
    );
    const detail = container.querySelector('details');
    expect(detail?.open).toBe(false);
    expect(detail?.textContent).toContain(raw);
    const outside = container.cloneNode(true) as HTMLElement;
    outside.querySelector('details')?.remove();
    expect(outside.textContent).not.toContain(raw);
    expect(outside.textContent).not.toContain('Not sent');
  },
);
