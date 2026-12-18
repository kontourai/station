/**
 * VoiceOrb — the composer's microphone.
 *
 * It dictates: click to record, click again to stop, and the words land in
 * the draft. Where a phone composer folds Talk behind it (`call`), it opens a
 * two-row menu instead, so the row carries one voice control.
 */

import type { STTState } from '@kontourai/station-sdk';
import { type RefObject, useId, useRef, useState } from 'react';
import { Dialog } from '../Dialog';
import { MicGlyph, TalkGlyph } from '../icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { SecureConnectionGate } from './secureConnection';
import type { VoiceCallEntry } from './voiceCallEntry';
import './VoiceOrb.css';

interface VoiceOrbProps {
  state: STTState;
  supported: boolean;
  unsupportedReason?: string;
  disabled?: boolean;
  onStart: () => void;
  onStop: () => void;
  /** The call this microphone also opens, on a phone. */
  call?: VoiceCallEntry;
}

export function VoiceOrb({
  state,
  supported,
  unsupportedReason,
  disabled = false,
  onStart,
  onStop,
  call,
}: VoiceOrbProps) {
  const [showReason, setShowReason] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const isListening = state === 'listening';
  const isError = state === 'error';
  const isTranscribing = state === 'transcribing';

  const className = [
    'voice-orb',
    isListening ? 'voice-orb--listening' : '',
    isError ? 'voice-orb--error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const unavailable = disabled || !supported;
  const reason = !supported
    ? (unsupportedReason ?? call?.needs ?? 'Microphone input is unavailable.')
    : 'Dictation is unavailable while this composer cannot accept input.';
  // A capture in progress keeps the one-tap stop; the menu returns after it.
  // With nothing to choose between (this device can neither dictate nor
  // call), the microphone gives its one reason instead of two dead rows.
  const menu =
    call !== undefined &&
    !disabled &&
    !isListening &&
    !isTranscribing &&
    (supported || !call.needs);
  const name = isTranscribing
    ? 'Cancel transcription'
    : menu
      ? 'Voice'
      : supported
        ? 'Dictate message'
        : 'Microphone unavailable';

  const button = (
    <button
      ref={trigger}
      type="button"
      className={className}
      data-testid="voice-orb"
      onClick={() => {
        if (isTranscribing) onStop();
        else if (menu) setMenuOpen(true);
        else if (unavailable) setShowReason(true);
        else if (isListening) onStop();
        else onStart();
      }}
      aria-disabled={(unavailable && !isTranscribing && !menu) || undefined}
      aria-busy={isTranscribing || undefined}
      aria-haspopup={menu ? 'menu' : undefined}
      aria-expanded={menu ? menuOpen : undefined}
      aria-label={name}
      title={
        isTranscribing
          ? 'Cancel transcription on this Station'
          : menu
            ? name
            : unavailable
              ? reason
              : isListening
                ? 'Stop dictating'
                : isError
                  ? 'Dictation failed. Try again.'
                  : 'Dictate into the message'
      }
    >
      {isListening && <span className="voice-orb__pulse" aria-hidden />}
      <MicGlyph />
    </button>
  );

  return (
    <>
      {button}
      {call && menu && menuOpen && (
        <VoiceMenu
          call={call}
          dictationReason={supported ? undefined : reason}
          anchor={trigger}
          onDictate={onStart}
          onClose={() => setMenuOpen(false)}
        />
      )}
      {unavailable && showReason && (
        // A page reached over plain HTTP gets a way to an HTTPS address.
        <SecureConnectionGate
          when={!supported}
          onNavigate={() => setShowReason(false)}
        >
          {(recovery) => (
            <Dialog
              title="Microphone unavailable"
              closeLabel="Close microphone explanation"
              size="sm"
              footer={recovery?.action}
              onClose={() => setShowReason(false)}
            >
              <p>{recovery?.description ?? reason}</p>
            </Dialog>
          )}
        </SecureConnectionGate>
      )}
    </>
  );
}

/**
 * Dictation and the call, named and described together: the two are easy to
 * mistake for each other as adjacent buttons. Rows and shell are the composer
 * "+" menu's, so a phone gets the same bottom sheet.
 */
function VoiceMenu({
  call,
  dictationReason,
  anchor,
  onDictate,
  onClose,
}: {
  call: VoiceCallEntry;
  dictationReason?: string;
  anchor: RefObject<HTMLButtonElement | null>;
  onDictate: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const rows = [
    {
      key: 'dictate',
      Glyph: MicGlyph,
      label: 'Dictate',
      // A row that cannot run says why and stays reachable.
      hint: dictationReason ?? 'Your words go into the message.',
      refused: dictationReason !== undefined,
      run: onDictate,
    },
    {
      key: 'talk',
      Glyph: TalkGlyph,
      label: `Talk with ${call.agentName}`,
      // The call's own sheet repeats what it needs beside Voice settings.
      hint: call.needs ?? 'Speak, then hear the reply.',
      refused: false,
      run: call.open,
    },
  ];
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel="Voice"
      onClose={onClose}
      historyMode="entry"
      returnFocusTarget={anchor.current}
      anchorRef={anchor}
      overlayClassName="composer-popover-overlay composer-popover-overlay--end"
      panelClassName="composer-popover-panel composer-actions-menu__panel"
    >
      <ResponsiveDialogHeader
        title="Voice"
        closeLabel="Close voice menu"
        onClose={onClose}
      />
      <div className="composer-actions-menu__list" role="menu">
        {rows.map((row) => (
          <button
            key={row.key}
            type="button"
            role="menuitem"
            className="composer-actions-menu__item voice-orb-menu__item"
            aria-labelledby={`${id}-${row.key}`}
            aria-describedby={`${id}-${row.key}-hint`}
            aria-disabled={row.refused || undefined}
            onClick={() => {
              if (row.refused) return;
              onClose();
              row.run();
            }}
          >
            <row.Glyph className="voice-orb-menu__glyph" />
            <span className="voice-orb-menu__words">
              <span id={`${id}-${row.key}`}>{row.label}</span>
              <span
                id={`${id}-${row.key}-hint`}
                className="composer-actions-menu__item-hint"
              >
                {row.hint}
              </span>
            </span>
          </button>
        ))}
      </div>
    </ResponsiveDialogSurface>
  );
}
