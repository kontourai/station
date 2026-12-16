import { authenticatedFetch } from '@kontourai/station-sdk';
import type { FileIntakeScope } from '../../lib/conversation-file-intake';
import { StationUiError } from '../../utils/StationUiError';
import { type Frame, readGuide } from './frames';

export async function askAboutFrames(
  scope: FileIntakeScope,
  mode: 'Ask' | 'Guide',
  prompt: string,
  frames: Frame[],
  signal: AbortSignal,
): Promise<ReturnType<typeof readGuide>> {
  const response = await authenticatedFetch(`${scope.apiBase}/invoke`, {
    method: 'POST',
    requestScope: scope,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      visual: {
        mode: mode.toLowerCase(),
        frames: frames.map((f) => f.url),
      },
    }),
  });
  if (!response.ok)
    throw new StationUiError(
      response.status === 403
        ? 'This account cannot ask the Station model.'
        : 'Check the Station vision model and preview settings. The request may have used credits.',
    );
  const result = await response.json();

  if (typeof result.response !== 'string' || !result.response.trim())
    throw new StationUiError('The model returned no answer.');
  return mode === 'Guide'
    ? readGuide(result.response)
    : { text: result.response };
}
