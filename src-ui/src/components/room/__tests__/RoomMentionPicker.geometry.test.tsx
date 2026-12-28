/**
 * @vitest-environment jsdom
 *
 * The @ list lies over the conversation. Opening it, waiting for agents,
 * typing and closing it never move a message or the message box, which only
 * a real layout can show: the real components are measured in Chromium.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { MOBILE_MEDIA_QUERY } from '../../../hooks/useIsMobile';
import { RoomComposer } from '../RoomComposer';
import {
  type RoomMentionCandidate,
  RoomMentionPicker,
  useRoomMention,
} from '../RoomMentionPicker';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../');
const css = [
  '../../../index.css',
  '../../../views/project-page/ProjectRoom.css',
  '../RoomComposer.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const PEOPLE: RoomMentionCandidate[] = ['Maya', 'Alex'].map((name) => ({
  id: name.toLowerCase(),
  name,
  agent: false,
  ready: true,
}));
const AGENTS: RoomMentionCandidate[] = [
  'Scout',
  'Reviewer',
  'Planner',
  'Writer',
  'Tester',
  'Builder',
].map((name) => ({
  id: name.toLowerCase(),
  name,
  agent: true,
  ready: true,
  description: 'Helps with this Project',
}));

function Room({
  candidates,
  loading,
}: {
  candidates: RoomMentionCandidate[];
  loading: boolean;
}) {
  const [value, setValue] = useState('');
  const mention = useRoomMention({ candidates, enabled: true, onPick() {} });
  return (
    <section
      className="project-room project-room--full"
      style={{ height: 600 }}
    >
      <div className="room-conversation" style={{ overflowY: 'auto' }}>
        {Array.from({ length: 30 }, (_, index) => (
          <p key={index} data-message>
            Message {index + 1}
          </p>
        ))}
      </div>
      <RoomComposer
        id="room"
        label="Message the room"
        placeholder="Message"
        value={value}
        onValueChange={(next, caret) => {
          setValue(next);
          mention.find(next, caret);
        }}
        onSend={() => {}}
        canSend
        sendLabel="Send message"
        inputProps={{ onKeyDown: mention.onKeyDown }}
        below={
          <RoomMentionPicker
            id="mentions"
            state={mention}
            loading={loading}
            onClearQuery={() => {}}
          />
        }
      />
    </section>
  );
}

const STATES = {
  closed: { text: '', candidates: PEOPLE, loading: false },
  'loading, nobody yet': { text: '@', candidates: [], loading: true },
  loading: { text: '@', candidates: PEOPLE, loading: true },
  open: { text: '@', candidates: [...PEOPLE, ...AGENTS], loading: false },
  narrowed: { text: '@may', candidates: PEOPLE, loading: false },
  'nobody matches': { text: '@zzz', candidates: PEOPLE, loading: false },
};

function markup(state: (typeof STATES)[keyof typeof STATES]) {
  const { container, unmount } = render(
    <Room candidates={state.candidates} loading={state.loading} />,
  );
  if (state.text)
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Message the room' }),
      { target: { value: state.text } },
    );
  const html = container.innerHTML;
  unmount();
  return html;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.skipIf(!chromiumIsInstalled(REPO_ROOT))('the @ list', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  test.each([390, 900, 1440])(
    'moves neither the messages nor the message box at %ipx',
    async (width) => {
      const phone = width <= 768;
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === MOBILE_MEDIA_QUERY && phone,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }));
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      try {
        const measured: Record<
          string,
          Awaited<ReturnType<typeof measure>>
        > = {};
        const measure = () =>
          page.evaluate(() => {
            const list = document.querySelector('.room-conversation');
            if (!list) throw new Error('the conversation did not render');
            list.scrollTop = list.scrollHeight;
            const box = (selector: string) =>
              document.querySelector(selector)?.getBoundingClientRect();
            const last = Array.from(
              document.querySelectorAll('[data-message]'),
            ).at(-1);
            const picker = box('.room-mention-picker');
            const finding = box('.room-mention-picker__finding');
            return {
              last: last?.getBoundingClientRect().bottom,
              frame: box('.room-composer__frame')?.top,
              compact: !!document.querySelector('.room-composer--compact'),
              picker: picker && {
                top: picker.top,
                bottom: picker.bottom,
                left: picker.left,
                right: picker.right,
              },
              // What a tap reaches: the list, and never a message under it.
              through: picker
                ? [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((x) =>
                    [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((y) => {
                      const hit = document.elementFromPoint(
                        picker.left + picker.width * x,
                        picker.top + picker.height * y,
                      );
                      return hit?.closest('.room-mention-picker')
                        ? []
                        : [`${hit?.tagName} at ${x}, ${y}`];
                    }),
                  )
                : [],
              fill: getComputedStyle(
                document.querySelector('.room-mention-picker') ?? document.body,
              ).backgroundColor,
              finding: finding && {
                height: finding.height,
                below: (picker?.bottom ?? 0) - finding.bottom,
              },
            };
          });
        for (const [name, state] of Object.entries(STATES)) {
          await page.setContent(
            `<!doctype html><style>${css}</style><body style="margin:0">${markup(state)}</body>`,
          );
          measured[name] = await measure();
        }
        const { closed, ...opened } = measured;
        expect(closed.last).toBeGreaterThan(0);
        expect(closed.compact).toBe(phone);
        expect(closed.picker).toBeUndefined();
        for (const [name, state] of Object.entries(opened)) {
          expect(state.last, `${name}: last message`).toBe(closed.last);
          expect(state.frame, `${name}: message box`).toBe(closed.frame);
          const { picker } = state;
          if (!picker || !closed.frame) throw new Error(`${name}: no list`);
          expect(state.through, `${name}: a tap on the list`).toEqual([]);
          expect(state.fill, `${name}: a solid list`).toMatch(/^rgb\(/);
          // Anchored at the box, over the messages, inside the window.
          expect(picker.bottom, name).toBeLessThanOrEqual(closed.frame);
          expect(closed.frame - picker.bottom, name).toBeLessThanOrEqual(12);
          expect(picker.top, name).toBeGreaterThanOrEqual(0);
          expect(picker.left, name).toBeGreaterThanOrEqual(0);
          expect(picker.right, name).toBeLessThanOrEqual(width);
        }
        // One quiet row at the bottom while agents are being found.
        for (const name of ['loading, nobody yet', 'loading']) {
          expect(measured[name].finding?.height, name).toBe(44);
          expect(measured[name].finding?.below, name).toBeLessThanOrEqual(8);
        }
        expect(measured.open.finding).toBeUndefined();
      } finally {
        await page.close();
      }
    },
  );
});

test.skipIf(chromiumIsInstalled(REPO_ROOT))(
  'the @ list: Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed, so nothing about the @ list could be measured: a missing precondition, not a passing check. Run `npm run install:playwright`.',
    );
  },
);
