import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { useSTT } from '../../hooks/useSTT';
import { useTTS } from '../../hooks/useTTS';
import { claimAudio, releaseAudio } from '../../providers/voice/voicePlayback';

export function useLiveVoice(
  receive: (words: string, auto: boolean) => void,
  fail: (message: string) => void,
  pause: () => void,
  agentSlug?: string,
) {
  const { activeSTT, activeTTS } = useVoiceProviderContext();
  const recording = () =>
    activeSTT?.state === 'listening' || activeSTT?.state === 'transcribing';
  const token = useRef(Symbol('live conversation')).current;
  const stt = useSTT(token);
  const tts = useTTS(agentSlug, token);
  const [listening, setListening] = useState(false);
  const [reading, setReading] = useState(false);
  const auto = useRef(false);
  const heard = useRef(false);
  const playback = useRef<'starting' | 'playing' | null>(null);
  const owned = useRef(false);
  const release = () => {
    if (!owned.current) return;
    owned.current = false;
    auto.current = false;
    heard.current = false;
    stt.cancelListening();
    if (playback.current) {
      playback.current = null;
      tts.cancel();
    }
    releaseAudio(token);
  };
  function mute() {
    release();
    setListening(false);
    setReading(false);
  }
  function stop(message: string) {
    mute();
    fail(message);
  }
  function listen(automatic = false) {
    if (
      document.hidden ||
      recording() ||
      activeTTS?.speaking ||
      !stt.supported ||
      !claimAudio(token)
    )
      return stop('Microphone unavailable. Type a question instead.');
    owned.current = true;
    auto.current = automatic;
    heard.current = false;
    setListening(true);
    try {
      stt.startListening({ continuous: false });
    } catch {
      stop('Could not start the microphone.');
    }
  }
  const processSpeech = useEffectEvent(
    (state: typeof stt.state, transcript: string) => {
      if (!owned.current) return;
      if (state === 'error')
        return stop(stt.errorMessage ?? 'Check the microphone.');
      if (state !== 'idle') {
        heard.current = true;
        return;
      }
      if (!heard.current) return;
      heard.current = false;
      setListening(false);
      const words = transcript.trim();
      if (!words) return stop('No speech detected.');
      if (auto.current && /^(pause|stop sharing|mute)[.!?]?$/i.test(words)) {
        pause();
        return;
      }
      const automatic = auto.current;
      if (!automatic) release();
      receive(words, automatic);
    },
  );
  useEffect(() => {
    if (listening) processSpeech(stt.state, stt.transcript);
  }, [listening, stt.state, stt.transcript]);
  function speak(answer: string) {
    if (
      recording() ||
      !tts.supported ||
      activeTTS?.speaking ||
      !claimAudio(token)
    )
      return stop('Could not start playback.');
    owned.current = true;
    playback.current = 'starting';
    setReading(true);
    try {
      tts.speak(answer.slice(0, 800));
    } catch {
      stop('Could not read the reply aloud.');
    }
  }
  const finish = useEffectEvent((playing: boolean) => {
    if (!owned.current) return;
    if (playing) {
      playback.current = 'playing';
      return;
    }
    if (playback.current !== 'playing') return;
    playback.current = null;
    setReading(false);
    if (auto.current) listen(true);
    else release();
  });
  useEffect(() => {
    if (reading) finish(tts.speaking);
  }, [reading, tts.speaking]);
  const timeout = useEffectEvent(() =>
    stop('Voice paused. Try again or type a question.'),
  );
  useEffect(() => {
    if (!listening && !reading) return;
    const timer = setTimeout(
      timeout,
      listening ? 30000 : tts.speaking ? 120000 : 5000,
    );
    return () => clearTimeout(timer);
  }, [reading, listening, tts.speaking]);
  const dispose = useEffectEvent(release);
  useEffect(() => () => dispose(), []);
  return {
    listen,
    listening,
    reading,
    mute,
    speak,
    done: stt.stopListening,
    transcribing: stt.state === 'transcribing',
    supported: stt.supported,
    handsFree: stt.supported && activeSTT?.id === 'webspeech' && tts.supported,
    playback: tts.supported,
  };
}
