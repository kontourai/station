/**
 * Default voice provider registrations.
 *
 * `VoiceRuntime` imports this once to register the built-in WebSpeech STT and
 * TTS providers into the voiceRegistry.
 */
import { voiceRegistry } from '@kontourai/station-sdk';

import { markBuiltInSpeech } from './speechChoice';
import { webSpeechSTTProvider } from './WebSpeechSTTProvider';
import { webSpeechTTSProvider } from './WebSpeechTTSProvider';

voiceRegistry.registerSTT(markBuiltInSpeech(webSpeechSTTProvider));
voiceRegistry.registerTTS(markBuiltInSpeech(webSpeechTTSProvider));
