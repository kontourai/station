import { useQuery } from '@tanstack/react-query';
import { useOptionalVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { LOCAL_SPEECH_ID } from '../../providers/voice/speechChoice';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InlineLink } from '../InlineLink';
import { DictationDestination } from './DictationDestination';
import { speechReadiness, speechToolsQuery } from './speechTools';

/**
 * First microphone use: who hears you, then a deliberate Record. Opening it,
 * choosing a service or finishing a download never starts the microphone.
 */
export default function DictationSetup({
  supported,
  onRecord,
  onClose,
}: {
  /** The composer can record now with the service in effect. */
  supported: boolean;
  onRecord: () => void;
  onClose: () => void;
}) {
  const voice = useOptionalVoiceProviderContext();
  const local = voice?.activeSTT?.id === LOCAL_SPEECH_ID;
  const scope = local ? voice?.scope : undefined;
  // Reads what the readiness row below reads; it starts no request itself.
  const check = useQuery({
    ...speechToolsQuery(scope ?? { apiBase: '', authorityKey: '' }),
    enabled: false,
  });
  // A check that failed, or is still out, keeps the older answer. Record
  // waits for the new one.
  const tools =
    scope && check.data && !check.isError && !check.isFetching
      ? speechReadiness(check.data).status
      : undefined;
  const ready =
    supported &&
    voice?.dictationStatus === 'ready' &&
    // Not being the operator hides the status, not the right to dictate.
    (!local || tools === 'ready' || tools === 'restricted');
  return (
    <Dialog
      title="Set up dictation"
      subtitle="Your words go into the message. You review and send it."
      closeLabel="Close dictation setup"
      size="sm"
      onClose={onClose}
      footer={
        <ActionRow
          overflowLabel="More dictation actions"
          primary={
            <Button
              variant="primary"
              disabled={!ready}
              onClick={() => {
                onClose();
                onRecord();
              }}
            >
              Record
            </Button>
          }
          secondary={
            <InlineLink
              to="/settings?view=voice&highlight=speech-to-text"
              onNavigate={onClose}
            >
              Voice settings
            </InlineLink>
          }
        />
      }
    >
      <DictationDestination label="Transcribe with" />
    </Dialog>
  );
}
