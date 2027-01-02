/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TOUCH_KEYBOARD_QUERY } from '../composerKeys';
import { RoomComposer, type RoomNotice } from '../RoomComposer';
import {
  type RoomMentionCandidate,
  RoomMentionPicker,
  useRoomMention,
} from '../RoomMentionPicker';
import { useRoomDraft } from '../useRoomDraft';

let touch = false;
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === TOUCH_KEYBOARD_QUERY ? touch : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  touch = false;
});

function Composer({
  room,
  onSend,
}: {
  room: string;
  onSend: (text: string) => void;
}) {
  const [value, setValue] = useRoomDraft(`test:${room}`);
  return (
    <RoomComposer
      id="composer"
      label="Message the room"
      placeholder="Message"
      value={value}
      onValueChange={(next) => setValue(next)}
      onSend={() => onSend(value)}
      canSend={!!value.trim()}
      sendLabel="Send message"
    />
  );
}

function Rooms({ onSend }: { onSend: (text: string) => void }) {
  const [room, setRoom] = useState('general');
  return (
    <>
      <button type="button" onClick={() => setRoom('general')}>
        general
      </button>
      <button type="button" onClick={() => setRoom('design')}>
        design
      </button>
      <Composer room={room} onSend={onSend} />
    </>
  );
}

const PICKER_CANDIDATES: RoomMentionCandidate[] = [
  {
    id: 'station',
    name: 'Station Assistant',
    agent: true,
    ready: false,
    unavailableReason: 'No provider is set up.',
  },
  { id: 'scout', name: 'Scout', agent: true, ready: true },
];
function Picker({
  onPick,
  onSend,
}: {
  onPick: (candidate: RoomMentionCandidate) => void;
  onSend: () => void;
}) {
  const [value, setValue] = useState('');
  const mention = useRoomMention({
    candidates: PICKER_CANDIDATES,
    enabled: true,
    onPick,
  });
  return (
    <RoomComposer
      id="picker"
      label="Message the room"
      placeholder="Message"
      value={value}
      onValueChange={(next, caret) => {
        setValue(next);
        mention.find(next, caret);
      }}
      onSend={onSend}
      canSend={!!value.trim()}
      sendLabel="Send message"
      inputProps={{ onKeyDown: mention.onKeyDown }}
      below={
        <RoomMentionPicker
          id="picker-mentions"
          state={mention}
          onClearQuery={() => {}}
        />
      }
    />
  );
}

const field = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the room',
  });

/** The picker's outer box: the list and what is said about it. */
function OpenPicker({
  text,
  candidates,
  loading,
}: {
  text: string;
  candidates: typeof PICKER_CANDIDATES;
  loading?: boolean;
}) {
  const mention = useRoomMention({
    candidates,
    enabled: true,
    onPick: vi.fn(),
  });
  return (
    <>
      <button type="button" onClick={() => mention.find(text, text.length)}>
        Type
      </button>
      <RoomMentionPicker
        id="mentions"
        state={mention}
        loading={loading}
        onClearQuery={() => {}}
      />
    </>
  );
}

describe('RoomMentionPicker', () => {
  test('the list holds only its options, and what else there is to say is said beside it', () => {
    render(<OpenPicker text="@" candidates={PICKER_CANDIDATES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Type' }));
    const list = screen.getByRole('listbox', {
      name: 'Mention a person or agent',
    });
    expect(list.id).toBe('mentions');
    expect(
      [...list.children].map((child) => child.getAttribute('role')),
    ).toEqual(PICKER_CANDIDATES.map(() => 'option'));
    expect(screen.getByRole('status').textContent).toBe('');
  });

  test.each([
    ['nobody matches', '@zzz', false, 'No people or agents match “zzz”'],
    ['nobody is here', '@', false, 'Nothing available'],
    ['agents are still being found', '@', true, 'Finding agents…'],
  ])(
    'while %s there is no list, and the status says why',
    (_case, text, loading, said) => {
      render(<OpenPicker text={text} candidates={[]} loading={loading} />);
      fireEvent.click(screen.getByRole('button', { name: 'Type' }));
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(screen.getAllByRole('status').map((s) => s.textContent)).toEqual([
        said,
      ]);
    },
  );
});

describe('RoomComposer', () => {
  test('on a hardware keyboard Enter sends; Shift+Enter and composition do not', () => {
    const onSend = vi.fn();
    render(<Rooms onSend={onSend} />);
    fireEvent.change(field(), { target: { value: 'Ship it' } });
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    const enter = fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Ship it');
    // Enter that sends does not also insert a line.
    expect(enter).toBe(false);
  });

  test('on a touch keyboard Return adds a line and only the round button sends', () => {
    touch = true;
    const onSend = vi.fn();
    render(<Rooms onSend={onSend} />);
    fireEvent.change(field(), { target: { value: 'Ship it' } });
    const returned = fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    // The browser's default (a new line) is left alone.
    expect(returned).toBe(true);
    expect(field().getAttribute('enterkeyhint')).toBe('enter');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Ship it');
  });

  test('a draft is kept per room, across switching rooms and a reload', () => {
    const view = render(<Rooms onSend={vi.fn()} />);
    fireEvent.change(field(), { target: { value: 'General draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'design' }));
    expect(field().value).toBe('');
    fireEvent.change(field(), { target: { value: 'Design draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'general' }));
    expect(field().value).toBe('General draft');
    // A reload mounts from nothing but the tab's storage.
    view.unmount();
    render(<Rooms onSend={vi.fn()} />);
    expect(field().value).toBe('General draft');
    fireEvent.click(screen.getByRole('button', { name: 'design' }));
    expect(field().value).toBe('Design draft');
  });

  test('the send button is round and named, and disabled until there is text', () => {
    render(<Rooms onSend={vi.fn()} />);
    const send = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Send message',
    });
    expect(send.disabled).toBe(true);
    fireEvent.change(field(), { target: { value: 'x' } });
    expect(send.disabled).toBe(false);
  });

  test('a composition Enter never picks from the @ list (#4810 review 4)', () => {
    const onPick = vi.fn();
    const onSend = vi.fn();
    render(<Picker onPick={onPick} onSend={onSend} />);
    fireEvent.change(field(), { target: { value: '@' } });
    expect(
      screen.getByRole('option', { name: /^Scout Agent @scout\b/ }),
    ).toBeTruthy();
    // Safari and some IMEs report composition only as keyCode 229.
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    expect(onPick).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onPick).toHaveBeenCalledOnce();
  });

  test('Enter picks the first who can answer, and on one who can’t it says why', () => {
    const onPick = vi.fn();
    render(<Picker onPick={onPick} onSend={vi.fn()} />);
    fireEvent.change(field(), { target: { value: '@' } });
    const [first, last] = screen.getAllByRole('option');
    expect(first.textContent).toContain('Scout');
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(last.textContent).toContain('No provider is set up.');
    const said = () => screen.getByRole('status').textContent;
    expect(said()).toBe('');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(said()).toBe('Station Assistant: No provider is set up.');
    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    expect(said()).toBe('');
    fireEvent.click(last);
    expect(said()).toBe('Station Assistant: No provider is set up.');
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onPick).toHaveBeenCalledOnce();
    expect(onPick.mock.calls[0]?.[0]).toMatchObject({ id: 'scout' });
  });
});

test('a lasting notice is read out once, also after a short answer stood in its place', () => {
  const stands: RoomNotice = {
    tone: 'info',
    text: 'Sends when Station is ready.',
    lasting: true,
  };
  const refusal: RoomNotice = {
    tone: 'warning',
    text: 'Pick an agent from the list to send a request',
  };
  const box = (notice: RoomNotice | null) => (
    <RoomComposer
      id="room"
      label="Message"
      placeholder="Message…"
      value="@Reviewer check this"
      onValueChange={() => {}}
      onSend={() => {}}
      canSend
      sendLabel="Send"
      notice={notice}
    />
  );
  const view = render(box(null));
  const line = () =>
    view.container.querySelector('.room-composer__edge [role="status"]');
  const show = (notice: RoomNotice | null) => {
    view.rerender(box(notice));
    return [line()?.textContent, line()?.getAttribute('aria-live')];
  };
  // The region is there before it says anything, or nobody would hear it.
  expect(line()).toBeTruthy();
  expect(show(stands)).toEqual([stands.text, null]);
  expect(show(refusal)).toEqual([refusal.text, null]);
  expect(show(stands)).toEqual([stands.text, 'off']);
  // The same answer to the next press is heard again.
  expect(show(refusal)).toEqual([refusal.text, null]);
  // What was typed is untouched by any of it.
  expect(view.container.querySelector('textarea')?.value).toBe(
    '@Reviewer check this',
  );
  // Over and back later: news again.
  show(null);
  expect(show(stands)).toEqual([stands.text, null]);
});
