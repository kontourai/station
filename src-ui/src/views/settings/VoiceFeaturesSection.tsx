import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { InlineLink } from '../../components/InlineLink';
import { MicGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageRow } from '../../components/PageRow';
import { PageSectionGroup } from '../../components/PageSection';
import { DictationDestination } from '../../components/voice/DictationDestination';
import { SpeechServiceSelect } from '../../components/voice/SpeechServiceSelect';
import { speechRecipient } from '../../components/voice/speechRecipient';
import { VoiceDiagnostics } from '../../components/voice/VoiceDiagnostics';
import { useNavigation } from '../../contexts/NavigationContext';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import { SPEECH_OFF } from '../../providers/voice/speechChoice';
import { AgentActivitySetting } from './AgentActivitySetting';
import { BrowserPushStatus } from './BrowserPushStatus';
import { FeatureToggle, SettingsToggle } from './feature-toggle';
import { NotificationSoundSettings } from './NotificationSoundSettings';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';
import { VoicePreferences } from './VoicePreferences';

// #2586: Station-wide delivery preferences; its SDK queries load with it.
const loadNotificationDeliverySettings = () =>
  import('./NotificationDeliverySettings');

function VoiceToggle({
  catalogId,
  feature,
  description,
}: {
  catalogId: 'voice-pill' | 'tts-readback';
  feature: 'voiceS2SEnabled' | 'ttsReadbackEnabled';
  description: string;
}) {
  const { settings, toggle } = useFeatureSettings();
  const row = settingsRow(catalogId);
  return (
    <div {...row} tabIndex={-1}>
      <FeatureToggle
        featureKey={feature}
        label={row.title}
        description={description}
        checked={settings[feature]}
        onToggle={toggle}
      />
    </div>
  );
}

function ReadAloud({ stationVoice }: { stationVoice: boolean }) {
  const voice = useVoiceProviderContext();
  const row = settingsRow('text-to-speech');
  const { activeTTS, playbackChoice, stationName } = voice;
  return (
    <PageSectionGroup title={row.title}>
      <div className="voice-provider-section" {...row} tabIndex={-1}>
        <SpeechServiceSelect
          id="tts-provider"
          testId="tts-provider-select"
          label="Read with"
          services={voice.availableTTS}
          selected={activeTTS?.id}
          choice={playbackChoice}
          station={stationName}
          onSelect={voice.setTTSProvider}
          describedBy="tts-provider-hint"
        />
        <p id="tts-provider-hint" className="voice-provider-section__hint">
          {activeTTS
            ? speechRecipient(activeTTS, stationName).reads
            : playbackChoice === SPEECH_OFF
              ? 'Nothing is read aloud.'
              : 'Your saved service isn’t connected. Nothing replaces it until you choose.'}
        </p>
      </div>
      <div className="content-stack">
        {stationVoice && <VoicePreferences />}
        <VoiceToggle
          catalogId="tts-readback"
          feature="ttsReadbackEnabled"
          description="Read each finished reply from this Station’s chats without being asked."
        />
      </div>
    </PageSectionGroup>
  );
}

export function VoiceFeaturesSection({
  stationVoice = false,
}: {
  stationVoice?: boolean;
} = {}) {
  const voice = useVoiceProviderContext();
  return (
    <SettingsSection icon={<MicGlyph />} title="Voice" id="section-voice">
      <PageSectionGroup title={settingsRow('speech-to-text').title}>
        <div
          className="voice-provider-section"
          {...settingsRow('speech-to-text')}
          tabIndex={-1}
        >
          <DictationDestination label="Transcribe with" />
          <div className="voice-provider-section__hint">
            Using a dictation app? Focus the chat input and use its shortcut.
          </div>
          {!stationVoice && voice.localSpeech === 'on' && (
            <InlineLink
              to="/customize/providers"
              className="button button--secondary"
            >
              Manage speech services
            </InlineLink>
          )}
        </div>
        <div {...settingsRow('voice-tests')} tabIndex={-1}>
          <VoiceDiagnostics />
        </div>
      </PageSectionGroup>

      <ReadAloud stationVoice={stationVoice} />

      <PageSectionGroup title={settingsRow('talk').title}>
        <div {...settingsRow('talk')} tabIndex={-1}>
          <PageRow
            label="Talk with an agent in a chat"
            description={
              !stationVoice
                ? 'Talk is part of the Station Voice preview, which is off.'
                : voice.activeSTT && voice.activeTTS
                  ? 'You review your words before sending, unless you allow automatic sending for one call.'
                  : 'Choose a service for both Dictation and Read aloud first.'
            }
            control={
              stationVoice ? undefined : (
                <InlineLink
                  to="/settings?view=feature-previews&highlight=feature-previews"
                  className="button button--secondary"
                >
                  Feature previews
                </InlineLink>
              )
            }
          />
        </div>
      </PageSectionGroup>

      <PageSectionGroup title="Realtime voice">
        <VoiceToggle
          catalogId="voice-pill"
          feature="voiceS2SEnabled"
          description="Show a floating control for a separate realtime session. It does not use the services above."
        />
      </PageSectionGroup>

      <span className="form-help settings__form-help-block">
        Voice choices are saved on this device. Install plugins to add services.
      </span>
    </SettingsSection>
  );
}

export function NotificationsSection() {
  const { navigate } = useNavigation();
  const { settings: featureSettings, toggle: toggleFeature } =
    useFeatureSettings();

  return (
    <SettingsSection icon="◉" title="Notifications" id="section-notifications">
      <div {...settingsRow('push-notifications')} tabIndex={-1}>
        <SettingsToggle
          className="settings__toggle-row"
          checked={featureSettings.pushNotificationsEnabled}
          onChange={() => toggleFeature('pushNotificationsEnabled')}
          describedBy="notif-desc"
          label={settingsRow('push-notifications').title}
        >
          <div>
            <div className="settings__toggle-label">
              {settingsRow('push-notifications').title}
            </div>
            <div className="settings__toggle-desc" id="notif-desc">
              Receive alerts from this Station {currentDeviceNoun().location}.
            </div>
          </div>
        </SettingsToggle>
        <BrowserPushStatus />
        {/* Native (FCM) delivery to the Android app. Independent of the browser
            push switch above, which a WebView cannot use. */}
        <AgentActivitySetting />
        <LazyBoundary
          load={loadNotificationDeliverySettings}
          componentProps={{}}
          surface={{
            id: 'notification-settings',
            label: 'notification settings',
          }}
          pending={null}
        />
        <NotificationSoundSettings />
        <button
          type="button"
          className="button button--link settings__notifications-inbox-link"
          onClick={() => navigate(INBOX_PATH)}
        >
          View the notifications inbox
        </button>
      </div>
    </SettingsSection>
  );
}
