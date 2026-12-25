/**
 * VoiceOrb — the composer's microphone.
 *
 * It dictates: click to record, click again to stop, and the words land in
 * the draft. Where a phone composer folds Talk behind it (`call`), it opens a
 * two-row menu instead, so the row carries one voice control.
 *
 * Until dictation can record, pressing it opens setup in place: who hears
 * you, any download that needs, then a deliberate Record.
 */

import type { STTState } from '@kontourai/station-sdk';
import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useOptionalVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { Dialog } from '../Dialog';
import { CloseGlyph, MicGlyph, TalkGlyph } from '../icons/Glyph';
import { LazyBoundary, pressedPartNotice } from '../LazyBoundary';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { AttachedNotice } from '../state';
import {
  microphoneNeedsSecureConnection,
  SecureConnectionGate,
} from './secureConnection';
import { useDictationEntry } from './useDictationEntry';
import type { VoiceCallEntry } from './voiceCallEntry';
import './VoiceOrb.css';

const loadDictationSetup = () => import('./DictationSetup');

interface VoiceOrbProps {
  state: STTState;
  supported: boolean;
  unsupportedReason?: string;
  disabled?: boolean;
  onStart: () => void;
  onStop: () => void;
  /** Discards the recording: nothing is transcribed or added. */
  onCancel?: () => void;
  /** The row ends at a fixed right edge, so what it gains goes before. */
  rightAnchored?: boolean;
  /** The call this microphone also opens, on a phone. */
  call?: VoiceCallEntry;
}

export function VoiceOrb(props: VoiceOrbProps) {
  // Outside the voice provider there is no choice to set up.
  return useOptionalVoiceProviderContext() ? (
    <GuidedOrb {...props} />
  ) : (
    <Orb {...props} />
  );
}

function GuidedOrb(props: VoiceOrbProps) {
  const entry = useDictationEntry(props.onStart, props.disabled);
  return (
    <>
      <Orb {...props} onStart={entry.begin} entry={entry} />
      {entry.setupOpen && (
        <LazyBoundary
          load={loadDictationSetup}
          pending={<SetupWindow onClose={entry.closeSetup} />}
          unavailable={(_retry, gone) => (
            <SetupWindow onClose={entry.closeSetup} gone={gone} />
          )}
          componentProps={{
            supported: props.supported && !props.disabled,
            onRecord: props.onStart,
            onClose: entry.closeSetup,
          }}
        />
      )}
    </>
  );
}

/** Time for setup that is nearly here to open without a window before it. */
const NEARLY_HERE_MS = 400;

/** Setup's own window from the press on, while its contents are on the way. */
function SetupWindow({
  onClose,
  gone,
}: {
  onClose: () => void;
  /** Set once the contents are missing: whether only a reload brings them. */
  gone?: boolean;
}) {
  const loading = gone === undefined;
  const [shown, setShown] = useState(!loading);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), NEARLY_HERE_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <Dialog
      title="Set up dictation"
      closeLabel="Close dictation setup"
      size="sm"
      onClose={onClose}
    >
      <AttachedNotice
        notice={
          loading ? { tone: 'info', text: 'Loading…' } : pressedPartNotice(gone)
        }
      />
    </Dialog>
  );
}

function Orb({
  state,
  supported: canRecord,
  unsupportedReason,
  disabled = false,
  onStart,
  onStop,
  onCancel,
  rightAnchored = false,
  call,
  entry,
}: VoiceOrbProps & { entry?: ReturnType<typeof useDictationEntry> }) {
  const [showReason, setShowReason] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const isListening = state === 'listening';
  const isError = state === 'error';
  const isTranscribing = state === 'transcribing';
  const checking = entry?.checking === true;
  // Setup is something this control can do, so it is not an unavailable one.
  const needsSetup =
    entry?.needsSetup === true && !isListening && !isTranscribing;
  const supported = canRecord || needsSetup;

  const className = [
    'voice-orb',
    isListening ? 'voice-orb--listening' : '',
    isError ? 'voice-orb--error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const unavailable = disabled || !supported;
  const reason = !supported
    ? entry && microphoneNeedsSecureConnection()
      ? 'Microphone input needs a secure connection. Open Station over HTTPS.'
      : (unsupportedReason ?? call?.needs ?? 'Microphone input is unavailable.')
    : 'Dictation is unavailable while this composer cannot accept input.';
  // A capture in progress keeps the one-tap stop; the menu returns after it.
  // With nothing to choose between (this device can neither dictate nor
  // call), the microphone gives its one reason instead of two dead rows.
  const menu =
    call !== undefined &&
    !disabled &&
    !isListening &&
    !isTranscribing &&
    !checking &&
    // One row to set up and one that waits on the same setup is no choice.
    (canRecord || !call.needs);
  const name = isTranscribing
    ? 'Cancel transcription'
    : checking
      ? 'Cancel dictation'
      : menu
        ? 'Voice'
        : needsSetup
          ? 'Set up dictation'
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
        else if (checking) entry?.stopChecking();
        else if (menu) setMenuOpen(true);
        else if (unavailable) setShowReason(true);
        else if (isListening) onStop();
        else onStart();
      }}
      aria-disabled={(unavailable && !isTranscribing && !menu) || undefined}
      aria-busy={isTranscribing || checking || undefined}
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
                  : needsSetup
                    ? entry?.off
                      ? 'Dictation is off. Choose who hears you to turn it on.'
                      : 'Choose who hears you before recording'
                    : ['Dictate into the message', entry?.recipient]
                        .filter(Boolean)
                        .join('. ')
      }
    >
      {isListening && <span className="voice-orb__pulse" aria-hidden />}
      <MicGlyph />
    </button>
  );

  // On the side the row grows toward, so the microphone stays under the thumb
  // that pressed it: a second press there stops the recording and keeps it.
  const discard = isListening && onCancel && (
    <button
      type="button"
      className="voice-orb"
      aria-label="Discard recording"
      title="Discard recording"
      onClick={onCancel}
    >
      <CloseGlyph />
    </button>
  );

  return (
    <>
      {rightAnchored && discard}
      {button}
      {!rightAnchored && discard}
      {call && menu && menuOpen && (
        <VoiceMenu
          call={call}
          dictationReason={supported ? undefined : reason}
          dictationHint={
            needsSetup ? 'Choose who hears you first.' : entry?.recipient
          }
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
  dictationHint,
  anchor,
  onDictate,
  onClose,
}: {
  call: VoiceCallEntry;
  dictationReason?: string;
  /** Who hears the dictation, or that it still needs choosing. */
  dictationHint?: string;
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
      hint:
        dictationReason ??
        ['Your words go into the message.', dictationHint]
          .filter(Boolean)
          .join(' '),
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
