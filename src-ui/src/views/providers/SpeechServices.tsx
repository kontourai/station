import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { PageGroup } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { SpeechReadiness } from '../../components/voice/SpeechReadiness';
import { speechRecipient } from '../../components/voice/speechRecipient';
import { useOptionalVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { settingsDeepLinkUrl } from '../settings/settings-deep-link';

import { SpeechEndpointSetup } from './SpeechEndpoint';

export function SpeechServices({
  scope,
  local,
  endpoints,
}: {
  scope?: ApiRequestScope;
  local: boolean;
  /** Station Voice also manages direct speech servers here. */
  endpoints: boolean;
}) {
  const voice = useOptionalVoiceProviderContext();
  return (
    <PageGroup label="Speech services" id="speech-services">
      <PageRow
        label="Voice on this device"
        description={[
          voice?.activeSTT
            ? speechRecipient(voice.activeSTT, voice.stationName).name
            : 'No dictation service',
          voice?.activeTTS
            ? speechRecipient(voice.activeTTS, voice.stationName).name
            : 'No playback service',
        ].join(' → ')}
        to={settingsDeepLinkUrl({ view: 'voice', highlight: 'speech-to-text' })}
      />
      {endpoints && voice && scope && (
        <SpeechEndpointSetup scope={scope} voice={voice} />
      )}
      {!local ? (
        // Local speech graduated; a Station that does not list it (a hosted
        // one) does not serve its tools.
        <PageRow
          label="Station speech"
          description="Speech tools run on a personal Station."
        />
      ) : scope ? (
        <SpeechReadiness
          detailed
          scope={scope}
          station={voice?.stationName ?? 'this Station'}
        />
      ) : (
        <PageRow label="Reconnect to check speech tools" />
      )}
    </PageGroup>
  );
}
