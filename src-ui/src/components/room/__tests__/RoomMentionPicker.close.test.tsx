/**
 * @vitest-environment jsdom
 *
 * The @ list lies over the newest messages. A phone has no Escape, so a press
 * on the messages closes it, and what is typed stays.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { RoomComposer } from '../RoomComposer';
import {
  type RoomMentionCandidate,
  RoomMentionPicker,
  useRoomMention,
} from '../RoomMentionPicker';

const PEOPLE: RoomMentionCandidate[] = ['Maya', 'Marco'].map((name) => ({
  id: name.toLowerCase(),
  name,
  agent: false,
  ready: true,
}));

let picked: string[] = [];

function Room() {
  const [value, setValue] = useState('');
  const mention = useRoomMention({
    candidates: PEOPLE,
    enabled: true,
    onPick: (candidate) => picked.push(candidate.name),
  });
  return (
    <>
      <p>Can you update both before we ship?</p>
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
            onClearQuery={() => {}}
          />
        }
      />
    </>
  );
}

const box = () =>
  screen.getByRole('textbox', { name: 'Message the room' }) as HTMLInputElement;
const list = () => screen.queryByRole('listbox');
const type = (value: string) => fireEvent.change(box(), { target: { value } });

beforeEach(() => {
  picked = [];
  render(<Room />);
  type('Thanks @ma');
  expect(list()).not.toBeNull();
});
afterEach(cleanup);

test('a press on the messages closes the @ list and keeps what is typed', () => {
  fireEvent.pointerDown(screen.getByText(/before we ship/));
  expect(list()).toBeNull();
  expect(box().value).toBe('Thanks @ma');
  expect(picked).toEqual([]);
  // Typing on opens it again.
  type('Thanks @may');
  expect(list()).not.toBeNull();
});

test('a press in the message box or on a name leaves the @ list open', () => {
  fireEvent.pointerDown(box());
  expect(list()).not.toBeNull();
  const name = screen.getByRole('option', { name: /Marco/ });
  fireEvent.pointerDown(name);
  expect(list()).not.toBeNull();
  fireEvent.click(name);
  expect(picked).toEqual(['Marco']);
});
