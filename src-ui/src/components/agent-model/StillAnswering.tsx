import { joinNames } from '../../utils/joinNames';
import type { StillAnswering as Source } from '../../utils/readiness-wait';

/**
 * Whose models may still come, below the ones that are there, so that nothing
 * above it moves when they do.
 */
export function StillAnswering({ sources }: { sources: readonly Source[] }) {
  const names = (noAnswer: boolean) =>
    sources
      .filter((source) => source.noAnswer === noAnswer)
      .map((source) => source.name);
  const asked = names(false);
  const silent = names(true);
  return (
    <p className="agent-model-picker__meta-note" role="status">
      {[
        asked.length &&
          `${joinNames(asked)} ${asked.length > 1 ? 'are' : 'is'} still answering.`,
        silent.length &&
          `${joinNames(silent)} ${silent.length > 1 ? 'have' : 'has'} not answered yet.`,
      ]
        .filter(Boolean)
        .join(' ')}
    </p>
  );
}
