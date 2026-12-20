import { join } from 'node:path';
import { isRuntimeEventContentRef } from '@kontourai/station-contracts/runtime-event-content';
import type {
  CanonicalRuntimeEvent,
  TurnStartedEvent,
} from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { boundedPrompt } from '../../../providers/tool-output-projection.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();
const SOURCE_DATE = '2026-07-22T00:00:00.000Z';
const LEGACY_WRITE = '2026-12-09T22:00:00.000Z';
const CURRENT_WRITE = '2026-12-10T05:00:00.000Z';
const notice = [
  '<task-notification>',
  '<task-id>abc123</task-id>',
  '<tool-use-id>toolu_123</tool-use-id>',
  '<output-file>/tmp/claude/tasks/abc123.output</output-file>',
  '<status>completed</status>',
  '<summary>Link checker finished.</summary>',
  '</task-notification>',
].join('\n');

// Redacted field layout from a Claude Code Monitor transcript capture.
const monitorNotice = [
  '<task-notification>',
  '<task-id>[TASK ID]</task-id>',
  '<summary>[SUMMARY]</summary>',
  '<event>[EVENT]</event>',
  '</task-notification>',
].join('\n');

const monitorNoticeWithFooter = monitorNotice.replace(
  '</task-notification>',
  "If this event is something the user would act on now, send a PushNotification. Routine or benign output doesn't need one.\n</task-notification>",
);

// Use the legacy importer's JSON-escaped 32 KiB boundary.
const truncatedNotice = boundedPrompt(
  notice.replace(
    '</task-notification>',
    `<result>${'Checked. '.repeat(5000)}</result>\n</task-notification>`,
  ),
  { maxBytes: 32 * 1024, source: 'claude-transcript' },
);

test.each<{
  name: string;
  prompt: string;
  observedAt: string;
  metadata?: TurnStartedEvent['metadata'];
  marker?: string;
  spilled?: boolean;
}>([
  {
    name: 'replays pre-#6120 notices as an event line',
    prompt: notice,
    observedAt: LEGACY_WRITE,
    marker: 'Background task finished',
  },
  {
    name: 'replays a bounded out-of-line notice as an event line',
    prompt: notice.replace(
      '</task-notification>',
      `<result>${'Checked link. '.repeat(1500)}</result>\n</task-notification>`,
    ),
    observedAt: LEGACY_WRITE,
    marker: 'Background task finished',
    spilled: true,
  },
  {
    name: 'preserves a spilled wrapper with two closing tags',
    prompt: notice.replace(
      '</task-notification>',
      `<result>${'Checked link. '.repeat(1500)}</result>\n</task-notification>\n</task-notification>`,
    ),
    observedAt: LEGACY_WRITE,
    spilled: true,
  },
  {
    name: 'preserves a spilled wrapper over the legacy byte limit',
    prompt: notice.replace(
      '</task-notification>',
      `<result>${'Checked link. '.repeat(2750)}</result>\n</task-notification>`,
    ),
    observedAt: LEGACY_WRITE,
    spilled: true,
  },
  {
    name: 'preserves a person prompt quoting an entire notice',
    prompt: `Explain this Claude record:\n${notice}`,
    observedAt: LEGACY_WRITE,
  },
  {
    name: 'preserves wrapper markup lacking notice fields',
    prompt: '<task-notification>Sample markup</task-notification>',
    observedAt: LEGACY_WRITE,
  },
  {
    name: 'preserves a post-#6120 typed wrapper-only prompt even if the transcript date is old',
    prompt: notice,
    observedAt: CURRENT_WRITE,
  },
  {
    name: 'replays a pre-cutoff Claude Monitor notice as an event line',
    prompt: monitorNotice,
    observedAt: LEGACY_WRITE,
    marker: 'Background task update',
  },
  {
    name: 'preserves a person prompt quoting a full Monitor notice',
    prompt: `Explain this Claude record:\n${monitorNotice}`,
    observedAt: LEGACY_WRITE,
  },
  {
    name: 'preserves a post-cutoff Monitor wrapper-only prompt',
    prompt: monitorNotice,
    observedAt: CURRENT_WRITE,
  },
  {
    name: 'replays a Monitor notice with the Claude footer',
    prompt: monitorNoticeWithFooter,
    observedAt: LEGACY_WRITE,
    marker: 'Background task update',
  },
  {
    name: 'preserves a quoted Monitor notice with the Claude footer',
    prompt: `Explain this Claude record:\n${monitorNoticeWithFooter}`,
    observedAt: LEGACY_WRITE,
  },
  {
    name: 'preserves a post-cutoff Monitor notice with the Claude footer',
    prompt: monitorNoticeWithFooter,
    observedAt: CURRENT_WRITE,
  },
  {
    name: 'preserves a legacy Monitor wrapper with an unrecognized footer',
    prompt: monitorNoticeWithFooter.replace(
      'send a PushNotification',
      'post a summary',
    ),
    observedAt: LEGACY_WRITE,
  },
  {
    name: 'honors a stored prompt provenance flag during replay',
    prompt: notice,
    observedAt: LEGACY_WRITE,
    metadata: { claudeTranscriptPrompt: true },
  },
  {
    name: 'replays a legacy-size truncated notice when explicit source origin survives',
    prompt: truncatedNotice.value,
    observedAt: LEGACY_WRITE,
    metadata: {
      ...truncatedNotice.metadata,
      origin: { kind: 'task-notification' },
    },
    marker: 'Background task finished',
    spilled: true,
  },
  {
    name: 'preserves the same legacy-size truncated prompt without notice origin',
    prompt: truncatedNotice.value,
    observedAt: LEGACY_WRITE,
    metadata: truncatedNotice.metadata,
    spilled: true,
  },
  {
    name: 'preserves the same legacy-size truncated typed prompt despite conflicting origin',
    prompt: truncatedNotice.value,
    observedAt: LEGACY_WRITE,
    metadata: {
      ...truncatedNotice.metadata,
      origin: { kind: 'task-notification' },
      promptSource: 'typed',
    },
    spilled: true,
  },
  {
    name: 'preserves an intact wrapper with an unrecognized stored origin',
    prompt: notice,
    observedAt: LEGACY_WRITE,
    metadata: { origin: { source: 'unknown' } },
  },
  {
    name: 'accepts explicit task-notice origin on replay if a future writer provides it',
    prompt: 'Monitor reported an update',
    observedAt: CURRENT_WRITE,
    metadata: { origin: { kind: 'task-notification' } },
    marker: 'Background task update',
  },
])('$name', ({ prompt, observedAt, metadata, marker, spilled }) => {
  const database = join(makeTempDir('claude-notice-replay-'), 'events.sqlite');
  const base = {
    provider: 'claude' as const,
    threadId: 'attached-claude-session',
    turnId: 'notice-1',
    createdAt: SOURCE_DATE,
  };
  const writer = new EventStore(database);
  try {
    vi.setSystemTime(new Date(observedAt));
    const turn: TurnStartedEvent = {
      ...base,
      eventId:
        'attached:claude:25fb5a6ddd69c1b1fec30157132ddde83079b7f6baf8a16b4256b04dcf501236',
      method: 'turn.started',
      prompt,
      ...(metadata ? { metadata } : {}),
    };
    writer.appendEvent(turn);
    writer.appendEvent({
      ...base,
      eventId: 'reply-1',
      method: 'content.text-delta',
      itemId: 'reply-1',
      delta: 'The links passed.',
    });
    writer.appendEvent({
      ...base,
      eventId: 'done-1',
      method: 'turn.completed',
      finishReason: 'stop',
    });
  } finally {
    vi.useRealTimers();
    writer.close();
  }

  const reader = new EventStore(database);
  const resolveContent = vi.spyOn(reader, 'resolveEventContent');
  const readContent = vi.spyOn(reader, 'readEventContent');
  try {
    const window = reader.listEventWindowByTurn(base.threadId, {
      turnLimit: 1,
      direction: 'newest',
    });
    if (spilled) {
      const first = window.events[0]?.payload;
      expect(
        first?.method === 'turn.started' &&
          isRuntimeEventContentRef(first.prompt),
      ).toBe(true);
    }
    if (metadata) expect(window.events[0]?.payload).toMatchObject({ metadata });
    expect(resolveContent).not.toHaveBeenCalled();
    expect(readContent).not.toHaveBeenCalled();
    expect(
      projectRuntimeEventsToMessages(
        window.events.map((event) => event.payload),
      ),
    ).toMatchObject([
      marker
        ? {
            role: 'system',
            parts: [{ type: 'transcript-marker', text: marker }],
          }
        : {
            role: 'user',
            parts: [
              spilled
                ? { type: 'text', spilledText: { threadId: base.threadId } }
                : { type: 'text', text: prompt },
            ],
          },
      {
        role: 'assistant',
        metadata: {
          turnId: base.turnId,
          ...(marker ? { sender: { kind: 'provider' } } : {}),
        },
        parts: [{ text: 'The links passed.' }],
      },
    ]);
  } finally {
    reader.close();
  }
});

test.each([undefined, 'newest'] as const)(
  'replays both #6120 notices without a late orphan completion in window direction %s',
  (direction) => {
    const database = join(
      makeTempDir('claude-orphan-replay-'),
      'events.sqlite',
    );
    const base = {
      provider: 'claude' as const,
      threadId: 'external:claude:abcdef0123456789abcdef0123456789',
      createdAt: SOURCE_DATE,
    };
    const events: CanonicalRuntimeEvent[] = [
      {
        ...base,
        eventId: 'notice-1',
        method: 'extension.notification',
        namespace: 'claude-transcript',
        type: 'background-task-finished',
        payload: {},
      },
      {
        ...base,
        eventId: 'attached:claude:start-1',
        method: 'turn.started',
        turnId: 'waiting-1',
        metadata: { trigger: 'provider' },
      },
      {
        ...base,
        eventId: 'notice-2',
        method: 'extension.notification',
        turnId: 'waiting-1',
        namespace: 'claude-transcript',
        type: 'background-task-update',
        payload: {},
      },
      {
        ...base,
        eventId: 'attached:claude:start-2',
        method: 'turn.started',
        turnId: 'waiting-2',
        metadata: { trigger: 'provider' },
      },
      {
        ...base,
        eventId: 'typed',
        method: 'turn.started',
        turnId: 'typed',
        prompt: 'My question',
      },
      {
        ...base,
        eventId: 'reply-1',
        method: 'content.text-delta',
        turnId: 'typed',
        itemId: 'reply',
        delta: 'One ',
      },
      {
        ...base,
        eventId: 'old-done-1',
        method: 'turn.completed',
        turnId: 'waiting-1',
        finishReason: 'stop',
        metadata: { trigger: 'provider' },
      },
      {
        ...base,
        eventId: 'old-done-2',
        method: 'turn.completed',
        turnId: 'waiting-2',
        finishReason: 'stop',
        metadata: { trigger: 'provider' },
      },
      {
        ...base,
        eventId: 'reply-2',
        method: 'content.text-delta',
        turnId: 'typed',
        itemId: 'reply',
        delta: 'answer',
      },
      {
        ...base,
        eventId: 'done',
        method: 'turn.completed',
        turnId: 'typed',
        finishReason: 'stop',
      },
    ];
    const writer = new EventStore(database);
    try {
      for (const event of events) writer.appendEvent(event);
    } finally {
      writer.close();
    }
    const reader = new EventStore(database);
    try {
      const window = reader.listEventWindowByTurn(base.threadId, {
        turnLimit: 3,
        direction,
      });
      expect(
        projectRuntimeEventsToMessages(
          window.events.map(({ payload }) => payload),
          { markEndedTurns: true },
        ),
      ).toMatchObject([
        { role: 'system', parts: [{ text: 'Background task finished' }] },
        {
          role: 'system',
          parts: [{ text: 'Background task update' }],
        },
        { role: 'user', parts: [{ text: 'My question' }] },
        {
          role: 'assistant',
          parts: [{ text: 'One answer' }],
          metadata: { turnId: 'typed', turnEnded: 'completed' },
        },
      ]);
    } finally {
      reader.close();
    }
  },
);
