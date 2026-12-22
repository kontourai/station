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
 * Walkthroughs and Local speech graduated on 2026-12-21. Clients read each
 * catalog entry as "this Station serves it" (an older host still lists its
 * preview the same way), so only a personal host, where the media routes are
 * mounted, keeps the entries.
 */
export function keepLocalMediaCatalogEntries(
  featurePreviews: Pick<FeaturePreviewRegistry, 'keepGraduated'>,
): void {
  featurePreviews.keepGraduated({
    id: 'walkthroughs',
    label: 'Walkthroughs',
    description:
      'Now part of Station on this computer. This switch can no longer be changed.',
    enabled: () => true,
  });
  featurePreviews.keepGraduated({
    id: 'local-speech',
    label: 'Local speech',
    description:
      'Now part of Settings › Chat and voice. This switch can no longer be changed.',
    enabled: () => true,
  });
}
