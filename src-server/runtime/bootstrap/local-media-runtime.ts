import type { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import { MediaToolsAcquisition } from '../../services/media-tools/media-tools-acquisition.js';
import { SherpaTranscriber } from '../../services/transcription/sherpa-transcriber.js';

/** Runtime composition owns one downloader and one bounded recognizer for every consumer. */
export function composeLocalMedia(home: string) {
  const mediaTools = new MediaToolsAcquisition(home);
  const transcriber = new SherpaTranscriber(mediaTools);
  return { mediaTools, transcriber };
}

/**
 * Local speech graduated on 2026-12-21; Walkthroughs stays a Feature Preview
 * (owner decision 2026-12-23: with Visual assistance it becomes one feature,
 * "Show it", after the first Stable). Bound only on a personal host, where
 * the media routes are mounted. Clients read the local-speech entry as "this
 * Station serves it". The media-tool download both share stays open: it
 * served Walkthroughs or Local speech, and Local speech is always on.
 */
export function bindLocalMediaPreviews(
  featurePreviews: FeaturePreviewRegistry,
) {
  const walkthroughsPreview = featurePreviews.bind({
    id: 'walkthroughs',
    label: 'Walkthroughs',
    description:
      'Import narrated screen recordings into Walkthroughs that agents can read. Processing stays on this Station; missing media and speech tools need a one-time consented download.',
  });
  featurePreviews.keepGraduated({
    id: 'local-speech',
    label: 'Local speech',
    description:
      'Now part of Settings › Chat and voice. This switch can no longer be changed.',
    enabled: () => true,
  });
  return { walkthroughsPreview };
}
