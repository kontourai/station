import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import type { STTProvider, TTSProvider } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { MicGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { useMessageContextContext } from '../../contexts/MessageContextContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import type { BooleanFeatureSetting } from '../../hooks/useFeatureSettings';
import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import { useLocale } from '../../i18n/LocaleContext';
import { AgentActivitySetting } from './AgentActivitySetting';
import { BrowserPushStatus } from './BrowserPushStatus';
import { FeatureToggle, SettingsToggle } from './feature-toggle';
import { NotificationSoundSettings } from './NotificationSoundSettings';
import { SettingsSection } from './SettingsSection';
import { localizedSettingsTargetLabel, settingsRow } from './settings-catalog';
import { VoicePreferences } from './VoicePreferences';

// #2586: Station-wide delivery preferences; its SDK queries load with it.
const loadNotificationDeliverySettings = () =>
  import('./NotificationDeliverySettings');

// The `key` literals here trip gitleaks' generic-api-key rule, and the
//gitleaks.toml allowlist for this file only masks identifiers matching
// ^[a-z][A-Za-z0-9]{2,40}Enabled$ — a new key NOT ending in `Enabled` will
// fail the secret scan until that regex is widened alongside it.
const FEATURE_META: Array<{
  catalogId: 'voice-pill' | 'tts-readback';
  key: BooleanFeatureSetting;
  description: string;
  privacyNote?: string;
}> = [
  {
    catalogId: 'voice-pill',
    key: 'voiceS2SEnabled',
    description:
      'Show a floating control for two-way voice conversations and app control.',
  },
  {
    catalogId: 'tts-readback',
    key: 'ttsReadbackEnabled',
    description:
      'Read replies from this Station’s chats with the selected speech service.',
  },
];

function VoiceService({
  kind,
  providers,
  selected,
  onSelect,
}: {
  kind: 'stt' | 'tts';
  providers: (STTProvider | TTSProvider)[];
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  const locale = useLocale();
  const target = kind === 'stt' ? 'speech-to-text' : 'text-to-speech';
  const row = settingsRow(target);
  const id = `${kind}-provider`;
  return (
    <div className="voice-provider-section" {...row} tabIndex={-1}>
      <label className="voice-provider-section__label" htmlFor={id}>
        {localizedSettingsTargetLabel(target, locale)}
      </label>
      <Select
        id={id}
        data-testid={`${id}-select`}
        disabled={!providers.some((provider) => provider.isSupported)}
        value={selected ?? ''}
        onChange={(event) => onSelect(event.currentTarget.value)}
      >
        {!selected && (
          <option value="" disabled>
            {providers.length ? 'Choose a service' : 'No services available'}
          </option>
        )}
        {providers.map((provider) => (
          <option
            key={provider.id}
            value={provider.id}
            disabled={!provider.isSupported}
          >
            {provider.name}
            {provider.isSupported ? '' : ' (not available)'}
          </option>
        ))}
      </Select>
      {kind === 'stt' && (
        <div className="voice-provider-section__hint">
          Using a dictation app? Focus the chat input and use its shortcut.
        </div>
      )}
    </div>
  );
}

export function VoiceFeaturesSection({
  stationVoice = false,
}: {
  stationVoice?: boolean;
} = {}) {
  const locale = useLocale();
  const { settings, toggle } = useFeatureSettings();
  const {
    availableSTT,
    availableTTS,
    activeSTT,
    activeTTS,
    setSTTProvider,
    setTTSProvider,
  } = useVoiceProviderContext();
  const { providers: contextProviders, toggleProvider } =
    useMessageContextContext();

  return (
    <SettingsSection
      icon={<MicGlyph />}
      title={locale.ui('Voice')}
      id="section-voice"
    >
      <VoiceService
        kind="stt"
        providers={availableSTT}
        selected={activeSTT?.id}
        onSelect={setSTTProvider}
      />
      <VoiceService
        kind="tts"
        providers={availableTTS}
        selected={activeTTS?.id}
        onSelect={setTTSProvider}
      />

      {stationVoice && <VoicePreferences />}
      <div
        className="context-provider-section"
        {...settingsRow('message-context')}
        tabIndex={-1}
      >
        {contextProviders.length > 0 && (
          <>
            <div className="context-provider-section__label">
              {localizedSettingsTargetLabel('message-context', locale)}
            </div>
            {contextProviders.map((provider) => {
              const builtIn = [
                'geolocation',
                'timezone',
                'coding-files',
              ].includes(provider.id);
              const name = builtIn
                ? locale.builtIn(provider.name)
                : provider.name;
              return (
                <SettingsToggle
                  key={provider.id}
                  className="settings__feature-toggle"
                  checked={provider.enabled}
                  onChange={() => toggleProvider(provider.id)}
                  label={name}
                >
                  <div>
                    <div className="settings__toggle-name">{name}</div>
                    {provider.description && (
                      <div className="settings__toggle-detail">
                        {builtIn
                          ? locale.builtIn(provider.description)
                          : provider.description}
                      </div>
                    )}
                  </div>
                </SettingsToggle>
              );
            })}
          </>
        )}
      </div>

      <div>
        {FEATURE_META.map((feature) => (
          <div
            key={feature.key}
            {...settingsRow(feature.catalogId)}
            tabIndex={-1}
          >
            <FeatureToggle
              featureKey={feature.key}
              label={localizedSettingsTargetLabel(feature.catalogId, locale)}
              description={locale.builtIn(feature.description)}
              privacyNote={feature.privacyNote}
              checked={settings[feature.key]}
              onToggle={toggle}
            />
          </div>
        ))}
      </div>

      <span className="form-help settings__form-help-block">
        Voice service choices are saved on this device. Message context choices
        apply until you reload Station. Install plugins to add voice services.
      </span>
    </SettingsSection>
  );
}

export function NotificationsSection() {
  const locale = useLocale();
  const { navigate } = useNavigation();
  const { settings: featureSettings, toggle: toggleFeature } =
    useFeatureSettings();

  return (
    <SettingsSection
      icon="◉"
      title={locale.ui('Notifications')}
      id="section-notifications"
    >
      <div {...settingsRow('push-notifications')} tabIndex={-1}>
        <SettingsToggle
          className="settings__toggle-row"
          checked={featureSettings.pushNotificationsEnabled}
          onChange={() => toggleFeature('pushNotificationsEnabled')}
          describedBy="notif-desc"
          label={localizedSettingsTargetLabel('push-notifications', locale)}
        >
          <div>
            <div className="settings__toggle-label">
              {localizedSettingsTargetLabel('push-notifications', locale)}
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
          pending={null}
        />
        <NotificationSoundSettings />
        <button
          {...locale.textProps}
          type="button"
          className="button button--link settings__notifications-inbox-link"
          onClick={() => navigate(INBOX_PATH)}
        >
          {locale.ui('View the notifications inbox')}
        </button>
      </div>
    </SettingsSection>
  );
}
