import { voiceRegistry } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Select } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import type { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import {
  SpeechEndpoint,
  type SpeechModel,
} from '../../providers/voice/EndpointSpeechProviders';

const inputId = 'speaches-session-input';
const outputId = 'speaches-session-output';
type Voice = ReturnType<typeof useVoiceProviderContext>;

export function SpeechEndpointSetup({
  scope,
  voice,
}: {
  scope: ApiRequestScope;
  voice: Voice;
}) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('http://localhost:8000');
  const [models, setModels] = useState<SpeechModel[]>([]);
  const [catalog, setCatalog] = useState<SpeechModel[]>([]);
  const [choice, setChoice] = useState('');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [remove, setRemove] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const connected =
    voice.availableSTT.some((p) => p.id === inputId) ||
    voice.availableTTS.some((p) => p.id === outputId);
  const chosen = [...models, ...catalog].find((m) => m.id === choice);
  const installed = models.some((m) => m.id === choice);
  const reset = () => {
    setChoice('');
    setInput('');
    setOutput('');
    setSpeaker('');
    setRemove(false);
  };
  async function check(
    action: 'installed' | 'catalog' | 'download' | 'remove',
  ) {
    const job = new AbortController();
    request.current?.abort();
    request.current = job;
    setPending(true);
    setNotice('');
    try {
      const service = new SpeechEndpoint(address, scope);
      if (action === 'download' || action === 'remove') {
        if (!chosen || (action === 'remove' && (!remove || connected))) return;
        await service.change(
          chosen,
          action === 'remove' ? 'DELETE' : 'POST',
          job.signal,
        );
      }
      const available = await service.list(false, job.signal);
      const remote =
        action === 'catalog' ? await service.list(true, job.signal) : [];
      if (job.signal.aborted) return;
      reset();
      setModels(available);
      setCatalog(
        remote.filter((m) => !available.some((local) => local.id === m.id)),
      );
      setNotice(
        available.length
          ? 'Installed models refreshed.'
          : 'No speech models installed.',
      );
    } catch {
      if (!job.signal.aborted) {
        reset();
        setModels([]);
        setCatalog([]);
        setNotice(
          'Could not confirm the models. Check the address and browser access on the speech server.',
        );
      }
    } finally {
      if (!job.signal.aborted) setPending(false);
    }
  }

  function connect() {
    const service = new SpeechEndpoint(address, scope);
    const mic = input ? service.input(input, inputId) : undefined;
    const playback = output
      ? service.output(output, speaker.trim(), outputId)
      : undefined;
    const releaseInput = mic && voiceRegistry.registerSTT(mic);
    const releaseOutput = playback && voiceRegistry.registerTTS(playback);
    voice.connectSpeech(() => {
      mic?.destroy();
      playback?.cancel();
      releaseInput?.();
      releaseOutput?.();
    });
    if (mic) voice.setSTTProvider(mic.id);
    if (playback) voice.setTTSProvider(playback.id);
    setOpen(false);
    setNotice('');
  }

  return (
    <>
      <PageRow
        label="Speaches"
        description="Use a speech server from this device until reload. Audio and replies go directly to the services you choose."
        control={
          connected ? (
            <Button onClick={voice.disconnectSpeech}>Disconnect</Button>
          ) : (
            <Button onClick={() => setOpen(!open)}>
              {open ? 'Close setup' : 'Set up'}
            </Button>
          )
        }
      />
      {open && !connected && (
        <div className="content-stack">
          <label htmlFor="speech-address">Server address</label>
          <input
            id="speech-address"
            type="url"
            value={address}
            disabled={pending}
            onChange={(e) => {
              reset();
              setAddress(e.currentTarget.value);
              setModels([]);
              setCatalog([]);
              setNotice('');
            }}
          />
          <p className="form-help">
            Use HTTPS or a loopback address. The server must allow this browser
            origin without a key. Downloads and removals affect everyone using
            that server.
          </p>
          <div className="settings__row-controls">
            <Button disabled={pending} onClick={() => void check('installed')}>
              Check installed models
            </Button>
            <Button disabled={pending} onClick={() => void check('catalog')}>
              Browse downloads
            </Button>
          </div>
          {(pending || notice) && (
            <p role="status">{pending ? 'Checking models…' : notice}</p>
          )}
          {(models.length > 0 || catalog.length > 0) && (
            <>
              <label htmlFor="model-management">Manage server models</label>
              <Select
                id="model-management"
                disabled={pending}
                value={choice}
                onChange={(e) => {
                  setChoice(e.currentTarget.value);
                  setRemove(false);
                }}
              >
                <option value="">Choose a model</option>
                {[...models, ...catalog].map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} · {models.includes(m) ? 'Installed' : 'Available'}
                  </option>
                ))}
              </Select>
              {chosen &&
                (installed ? (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        disabled={pending}
                        checked={remove}
                        onChange={(e) => setRemove(e.currentTarget.checked)}
                      />{' '}
                      Remove {choice} from {address} for all users
                    </label>
                    <Button
                      disabled={pending || !remove}
                      onClick={() => void check('remove')}
                    >
                      Remove model
                    </Button>
                  </>
                ) : (
                  <Button
                    disabled={pending}
                    onClick={() => void check('download')}
                  >
                    Download {choice} on {address}
                  </Button>
                ))}
            </>
          )}
          {models.length > 0 && (
            <>
              <label htmlFor="speech-input-model">Transcription model</label>
              <Select
                id="speech-input-model"
                value={input}
                onChange={(e) => setInput(e.currentTarget.value)}
              >
                <option value="">Keep current input</option>
                {models
                  .filter((m) => m.task === 'automatic-speech-recognition')
                  .map((m) => (
                    <option key={m.id}>{m.id}</option>
                  ))}
              </Select>
              <label htmlFor="speech-output-model">Playback model</label>
              <Select
                id="speech-output-model"
                value={output}
                onChange={(e) => setOutput(e.currentTarget.value)}
              >
                <option value="">Keep current playback</option>
                {models
                  .filter((m) => m.task === 'text-to-speech')
                  .map((m) => (
                    <option key={m.id}>{m.id}</option>
                  ))}
              </Select>
              {output && (
                <>
                  <label htmlFor="speech-speaker">
                    Voice name on the server
                  </label>
                  <input
                    id="speech-speaker"
                    value={speaker}
                    onChange={(e) => setSpeaker(e.currentTarget.value)}
                  />
                </>
              )}
              <Button
                disabled={
                  pending ||
                  (!input && !output) ||
                  Boolean(output && !speaker.trim())
                }
                onClick={connect}
              >
                Use selected models
              </Button>
            </>
          )}
        </div>
      )}
    </>
  );
}
