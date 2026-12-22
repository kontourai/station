import { useId } from 'react';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import {
  LOCAL_SPEECH_ID,
  type SpeechStatus,
} from '../../providers/voice/speechChoice';
import { InlineLink } from '../InlineLink';
import { PageRow } from '../PageRow';
import { SkeletonBlock } from '../state';
import { SpeechReadiness } from './SpeechReadiness';
import { SpeechServiceSelect } from './SpeechServiceSelect';
import { speechRecipient } from './speechRecipient';

/** What an unusable choice needs, beside the control that supplies it. */
function explain(
  status: Exclude<SpeechStatus, 'ready' | 'checking'>,
  station: string,
): string {
  switch (status) {
    case 'unset':
      return 'Choose who hears you before you record.';
    case 'off':
      return 'The microphone stays off until you choose a service.';
    case 'preview-off':
      return `Local speech is off on ${station}. Choose another service.`;
    case 'station-unverified':
      return `Reconnect or sign in to ${station} before sending it recordings.`;
    case 'confirm-station':
      return `Choose ${station} again to confirm it receives your recordings.`;
    case 'other-station':
      return `You chose a different Station. Choose ${station} to send recordings here.`;
    case 'unavailable':
      return 'Your saved service isn’t connected. Nothing replaces it until you choose.';
  }
}

/**
 * The one dictation control: Voice settings and the microphone's setup both
 * render it. It names the recipient and never opens the microphone.
 */
export function DictationDestination({ label }: { label: string }) {
  const voice = useVoiceProviderContext();
  const station = voice.stationName;
  const checkingLabel = `Checking speech on ${station}`;
  const id = useId();
  const { activeSTT, dictationStatus, scope, identity } = voice;
  const recipient = activeSTT && speechRecipient(activeSTT, station);
  // Station transcription can only be chosen once the Station is verified:
  // the choice is saved with that Station's identity.
  const services = voice.availableSTT.filter(
    (service) => service.id !== LOCAL_SPEECH_ID || identity,
  );
  return (
    <div className="content-stack">
      <div>
        <SpeechServiceSelect
          id="stt-provider"
          testId="stt-provider-select"
          label={label}
          services={services}
          selected={activeSTT?.id}
          choice={voice.dictationChoice}
          station={station}
          onSelect={voice.setSTTProvider}
          describedBy={id}
        />
        {dictationStatus === 'checking' ? (
          <>
            <span id={id} hidden>
              {checkingLabel}
            </span>
            <SkeletonBlock count={1} label={checkingLabel} />
          </>
        ) : (
          <p
            id={id}
            className="voice-provider-section__hint"
            role="status"
            data-testid="dictation-recipient"
          >
            {recipient
              ? (activeSTT.unsupportedReason ?? recipient.hears)
              : dictationStatus !== 'ready' &&
                explain(dictationStatus, station)}
          </p>
        )}
      </div>
      {recipient?.place === 'station' && scope && (
        <SpeechReadiness
          key={scope.authorityKey}
          scope={scope}
          station={station}
        />
      )}
      {voice.localSpeech === 'on' &&
        !identity &&
        dictationStatus !== 'ready' &&
        dictationStatus !== 'station-unverified' && (
          <p className="form-help">
            To transcribe on {station}, reconnect or sign in to it.
          </p>
        )}
      {voice.localSpeech === 'off' && dictationStatus !== 'ready' && (
        <PageRow
          label={`Transcribe on ${station}`}
          description="Turn on the Local speech preview first."
          control={
            <InlineLink
              to="/settings?view=feature-previews&highlight=feature-previews"
              className="button button--secondary"
            >
              Feature previews
            </InlineLink>
          }
        />
      )}
    </div>
  );
}
