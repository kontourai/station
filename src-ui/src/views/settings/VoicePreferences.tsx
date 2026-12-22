import { Select } from '@kontourai/ui/react';
import { useEffect, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { useAgents } from '../../contexts/AgentsContext';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import { agentVoiceKey, useTTS } from '../../hooks/useTTS';

export function VoicePreferences() {
  const { settings, update } = useFeatureSettings();
  const { activeTTS, activeSTT, connectionId } = useVoiceProviderContext();
  const [agent, setAgent] = useState('');
  const agents = useAgents();
  const tts = useTTS(agent);
  const key = agentVoiceKey(connectionId, agent);
  const selected = key ? settings.agentVoices?.[key] : settings.speechVoice;
  function selectVoice(value: string) {
    if (!key) return update({ speechVoice: value });
    const agentVoices = { ...settings.agentVoices };
    if (value) agentVoices[key] = value;
    else delete agentVoices[key];
    update({ agentVoices });
  }
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const system = activeTTS?.id === 'webspeech';
  useEffect(() => {
    if (!system || !window.speechSynthesis) return;
    const synth = window.speechSynthesis;
    const refresh = () => setVoices(synth.getVoices());
    refresh();
    synth.addEventListener('voiceschanged', refresh);
    return () => synth.removeEventListener('voiceschanged', refresh);
  }, [system]);

  const missing =
    system && selected && !voices.some((voice) => voice.voiceURI === selected);
  return (
    <div className="content-stack">
      {system && (
        <>
          {connectionId && agents.length > 0 && (
            <label htmlFor="voice-agent" className="voice-provider-section">
              Voice for
              <Select
                id="voice-agent"
                value={agent}
                onChange={(e) => setAgent(e.currentTarget.value)}
              >
                <option value="">All agents</option>
                {agents.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label htmlFor="speech-voice" className="voice-provider-section">
            Speaking voice
            <Select
              id="speech-voice"
              value={selected ?? ''}
              onChange={(event) => selectVoice(event.currentTarget.value)}
            >
              <option value="">
                {key ? 'Use the voice for all agents' : 'System default'}
              </option>
              {missing && (
                <option disabled value={selected}>
                  Saved voice unavailable
                </option>
              )}
              {voices.map((voice) => (
                <option value={voice.voiceURI} key={voice.voiceURI}>
                  {voice.name} · {voice.lang} ·{' '}
                  {voice.localService ? 'On device' : 'Online'}
                </option>
              ))}
            </Select>
          </label>
          <label htmlFor="speech-rate" className="voice-provider-section">
            Playback speed
            <Select
              id="speech-rate"
              value={String(settings.speechRate ?? 1)}
              onChange={(event) =>
                update({ speechRate: Number(event.currentTarget.value) })
              }
            >
              {[0.75, 1, 1.25, 1.5, 2].map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </Select>
          </label>
        </>
      )}
      <p className="form-help">
        {activeSTT?.id === 'station-local'
          ? 'Recordings go to this Station for English transcription.'
          : 'Your speech service may process audio online.'}{' '}
        Playback can send reply text to the selected service.
      </p>
      {tts.errorMessage && <p role="status">{tts.errorMessage}</p>}
      <ActionRow
        primaryFirst
        overflowLabel="More voice actions"
        primary={
          <Button
            disabled={!tts.supported || Boolean(missing)}
            onClick={() =>
              tts.speaking
                ? tts.cancel()
                : tts.speak('Welcome to Station. Your voice is ready.')
            }
          >
            {tts.speaking ? 'Stop playback' : 'Preview voice'}
          </Button>
        }
        secondary={
          <InlineLink to="/customize/providers">
            Manage speech services
          </InlineLink>
        }
      />
    </div>
  );
}
