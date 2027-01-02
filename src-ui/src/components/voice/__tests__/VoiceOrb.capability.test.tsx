// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { VoiceOrb } from '../VoiceOrb';

afterEach(cleanup);

test.each([false, true])(
  'explains unavailable dictation on activation (composer disabled: %s)',
  (disabled) => {
    const onStart = vi.fn();
    render(
      <VoiceOrb
        state="idle"
        supported={disabled}
        disabled={disabled}
        unsupportedReason="Microphone capture is unavailable in this browser."
        onStart={onStart}
        onStop={vi.fn()}
      />,
    );

    const mic = screen.getByRole('button', {
      name: disabled ? 'Dictate message' : 'Microphone unavailable',
    });
    expect((mic as HTMLButtonElement).disabled).toBe(false);
    expect(mic.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(mic);
    expect(
      screen.getByRole('dialog', { name: 'Microphone unavailable' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        disabled
          ? 'Dictation is unavailable while this composer cannot accept input.'
          : 'Microphone capture is unavailable in this browser.',
      ),
    ).toBeTruthy();
    expect(onStart).not.toHaveBeenCalled();
  },
);

test('batch transcription is visibly busy and offers cancellation', () => {
  const onStart = vi.fn(),
    onStop = vi.fn();
  render(
    <VoiceOrb
      state="transcribing"
      supported
      onStart={onStart}
      onStop={onStop}
    />,
  );
  const mic = screen.getByRole('button', { name: 'Cancel transcription' });
  expect(mic.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(mic);
  expect(onStart).not.toHaveBeenCalled();
  expect(onStop).toHaveBeenCalledTimes(1);
});

test('alone, the microphone dictates in one tap and names what it does', () => {
  const onStart = vi.fn();
  render(
    <VoiceOrb state="idle" supported onStart={onStart} onStop={vi.fn()} />,
  );
  const mic = screen.getByRole('button', { name: 'Dictate message' });
  expect(mic.getAttribute('aria-haspopup')).toBeNull();
  fireEvent.click(mic);
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('with a call folded behind it, the microphone lists dictation and the call apart', () => {
  const onStart = vi.fn();
  const open = vi.fn();
  render(
    <VoiceOrb
      state="idle"
      supported
      onStart={onStart}
      onStop={vi.fn()}
      call={{ agentName: 'Aster', open }}
    />,
  );
  const voice = screen.getByRole('button', { name: 'Voice' });
  expect(voice.getAttribute('aria-haspopup')).toBe('menu');
  expect(voice.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(voice);
  // Opening the menu starts nothing: the microphone waits for a choice.
  expect(onStart).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(voice.getAttribute('aria-expanded')).toBe('true');
  const rows = screen.getAllByRole('menuitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    'DictateYour words go into the message.',
    'Talk with AsterSpeak, then hear the reply.',
  ]);

  fireEvent.click(screen.getByRole('menuitem', { name: 'Talk with Aster' }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(onStart).not.toHaveBeenCalled();
  expect(screen.queryByRole('menu')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Dictate' }));
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});

test('a folded row that cannot run says why and the other still runs', () => {
  const onStart = vi.fn();
  const open = vi.fn();
  render(
    <VoiceOrb
      state="idle"
      supported={false}
      unsupportedReason="Finish the current dictation first."
      onStart={onStart}
      onStop={vi.fn()}
      call={{ agentName: 'Aster', open }}
    />,
  );
  // The control still opens: one of its rows can run.
  const voice = screen.getByRole('button', { name: 'Voice' });
  expect(voice.getAttribute('aria-disabled')).toBeNull();
  fireEvent.click(voice);
  const dictate = screen.getByRole('menuitem', { name: 'Dictate' });
  expect(dictate.getAttribute('aria-disabled')).toBe('true');
  expect(dictate.textContent).toContain('Finish the current dictation first.');
  fireEvent.click(dictate);
  expect(onStart).not.toHaveBeenCalled();
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Talk with Aster' }));
  expect(open).toHaveBeenCalledTimes(1);
});

test('a call that needs something says so on its row and still opens to explain', () => {
  const open = vi.fn();
  render(
    <VoiceOrb
      state="idle"
      supported
      onStart={vi.fn()}
      onStop={vi.fn()}
      call={{
        agentName: 'Aster',
        needs: 'Browser voice cannot play replies in this browser.',
        open,
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
  const talk = screen.getByRole('menuitem', { name: 'Talk with Aster' });
  expect(talk.textContent).toContain(
    'Browser voice cannot play replies in this browser.',
  );
  // The call's own sheet repeats the need beside the Voice settings link.
  fireEvent.click(talk);
  expect(open).toHaveBeenCalledTimes(1);
});

test('a device that can neither dictate nor call gives one reason, not two dead rows', () => {
  const onStart = vi.fn();
  const open = vi.fn();
  const needs =
    'Microphone input needs a secure connection. Open Station over HTTPS.';
  render(
    <VoiceOrb
      state="idle"
      supported={false}
      unsupportedReason={needs}
      onStart={onStart}
      onStop={vi.fn()}
      call={{ agentName: 'Aster', needs, open }}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull();
  const mic = screen.getByRole('button', { name: 'Microphone unavailable' });
  expect(mic.getAttribute('aria-disabled')).toBe('true');
  expect(mic.getAttribute('aria-haspopup')).toBe('dialog');
  expect(mic.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(mic);
  expect(mic.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(
    screen.getByRole('dialog', { name: 'Microphone unavailable' }),
  ).toBeTruthy();
  expect(screen.getAllByText(needs)).toHaveLength(1);
  expect(onStart).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

test('with no input service chosen, the microphone passes on what the call needs', () => {
  render(
    <VoiceOrb
      state="idle"
      supported={false}
      onStart={vi.fn()}
      onStop={vi.fn()}
      call={{
        agentName: 'Aster',
        needs:
          'Choose available input and playback services in Voice settings.',
        open: vi.fn(),
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Microphone unavailable' }),
  );
  expect(
    screen.getByText(
      'Choose available input and playback services in Voice settings.',
    ),
  ).toBeTruthy();
});

test('a capture in progress keeps the one-tap stop over the menu', () => {
  const onStop = vi.fn();
  render(
    <VoiceOrb
      state="listening"
      supported
      onStart={vi.fn()}
      onStop={onStop}
      call={{ agentName: 'Aster', open: vi.fn() }}
    />,
  );
  const mic = screen.getByRole('button', { name: 'Dictate message' });
  expect(mic.getAttribute('title')).toBe('Stop dictating');
  fireEvent.click(mic);
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});
