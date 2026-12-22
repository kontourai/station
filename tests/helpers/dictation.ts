import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Records an explicit choice of browser speech. Dictation has no default
 * recipient, so a page that never chose opens setup instead of recording.
 */
export async function chooseBrowserDictation(page: Page) {
  await page.addInitScript(() => {
    const key = 'station-device-settings-v1';
    const saved = localStorage.getItem(key);
    if (!saved) {
      localStorage.setItem('station-stt-provider', 'webspeech');
      return;
    }
    const envelope = JSON.parse(saved);
    if (envelope.values?.sttProvider) return;
    envelope.values = { ...envelope.values, sttProvider: 'webspeech' };
    localStorage.setItem(key, JSON.stringify(envelope));
  });
}

export async function installSpeechInput(
  page: Page,
  denyFirst = false,
  retryTranscript?: string,
  /** False leaves dictation unchosen, as on a first visit. */
  chosen = true,
) {
  if (chosen) await chooseBrowserDictation(page);
  await page.addInitScript(
    ({ denyFirst, retryTranscript }) => {
      let audio: AudioContext;
      let permissionTrack: MediaStreamTrack | undefined;
      let finished = false;
      class Recognition {
        onstart?: () => void;
        onspeechstart?: () => void;
        onresult?: (event: { results: { transcript: string }[][] }) => void;
        onend?: () => void;

        start() {
          if (permissionTrack?.readyState !== 'ended') {
            throw new Error(
              'Microphone permission stream was not released before recognition',
            );
          }
          void audio.close();
          document.documentElement.dataset.micStarted = 'yes';
          window.addEventListener('finish-speech', this.finish);
          this.onstart?.();
          this.onspeechstart?.();
        }
        finish = () => this.stop();
        abort() {
          window.removeEventListener('finish-speech', this.finish);
          this.onend?.();
        }
        stop() {
          window.removeEventListener('finish-speech', this.finish);
          this.onresult?.({
            results:
              finished && retryTranscript
                ? [[{ transcript: retryTranscript }]]
                : [[{ transcript: 'the release' }], [{ transcript: 'notes' }]],
          });
          finished = true;
          this.onend?.();
        }
      }
      Object.defineProperty(window, 'SpeechRecognition', {
        value: Recognition,
      });
      let denied = denyFirst;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            if (denied) {
              denied = false;
              throw new DOMException('Microphone blocked', 'NotAllowedError');
            }
            audio = new AudioContext();
            const stream = audio.createMediaStreamDestination().stream;
            [permissionTrack] = stream.getAudioTracks();
            if (permissionTrack.readyState !== 'live')
              throw new Error('No live audio track');
            return stream;
          },
        },
      });
    },
    { denyFirst, retryTranscript },
  );
}

export async function checkDictationRetry(
  page: Page,
  draft: Locator,
  microphone: Locator,
) {
  const sends: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/orchestration/chat'
    ) {
      sends.push(request.url());
    }
  });
  await draft.fill('Review');
  await microphone.click();
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'Microphone permission was denied' }),
  ).toBeVisible();
  await expect(draft).toHaveValue('Review');
  await microphone.click();
  await expect(microphone).toHaveAttribute('title', 'Stop dictating');
  await microphone.click();
  await expect(microphone).toHaveAttribute(
    'title',
    /^Dictate into the message\. Your browser’s speech service/,
  );
  await expect(draft).toHaveValue('Review the release notes');
  expect(sends).toEqual([]);
}
