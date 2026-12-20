import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useSTT } from '../../hooks/useSTT';

export function useNarration(
  receive: (words: string) => void,
  sample: () => void,
) {
  const stt = useSTT();
  const [recording, setRecording] = useState(false);
  const heard = useRef(false);
  const released = useRef(false);
  const start = () => {
    if (recording || !stt.supported || document.hidden) return;
    heard.current = false;
    released.current = false;
    setRecording(true);
    try {
      stt.startListening({ continuous: false });
    } catch {
      setRecording(false);
      receive('');
    }
  };
  const stop = () => {
    released.current = true;
    if (!recording) return;
    if (stt.state === 'listening') stt.stopListening();
    else if (stt.state === 'idle' && !heard.current) {
      setRecording(false);
      receive('');
    }
  };
  const handle = useEffectEvent(
    (state: typeof stt.state, transcript: string) => {
      if (state === 'error') setRecording(false);
      if (state === 'listening' || state === 'transcribing') {
        heard.current = true;
        if (released.current && state === 'listening') stt.stopListening();
      }
      if (state === 'idle' && heard.current) {
        heard.current = false;
        setRecording(false);
        receive(transcript.trim());
      }
    },
  );
  useEffect(() => {
    if (recording) handle(stt.state, stt.transcript);
  }, [recording, stt.state, stt.transcript]);
  const tick = useEffectEvent(() => {
    if (stt.state === 'listening' && !released.current) sample();
  });
  const finish = useEffectEvent(stop);
  useEffect(() => {
    if (!recording) return;
    const interval = setInterval(tick, 1000);
    const timeout = setTimeout(finish, 30000);
    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [recording]);
  return { start, stop, recording, stt };
}
