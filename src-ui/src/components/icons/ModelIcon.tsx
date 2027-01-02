import type { ReactNode } from 'react';
import type { SelectableModel } from '../../utils/modelCapabilities';
import { BrandIcon, type BrandKey, resolveBrandKey } from './BrandIcon';

function brandForProvider(value: string | undefined): BrandKey | undefined {
  if (!value) return undefined;
  const key = value.toLowerCase();
  if (key === 'anthropic' || key === 'claude' || key === 'claude-code')
    return 'claude';
  if (key === 'openai' || key === 'codex') return 'codex';
  if (
    key === 'google' ||
    key === 'gemini' ||
    key === 'google-ai' ||
    key === 'vertex'
  ) {
    return 'gemini';
  }
  if (key === 'xai' || key === 'grok' || key === 'grok-build')
    return 'grok-build';
  if (key === 'mistral' || key === 'mistral-vibe') return 'mistral-vibe';
  if (key === 'qwen' || key === 'qwen-code' || key === 'dashscope')
    return 'qwen';
  if (key === 'moonshot' || key === 'kimi') return 'kimi';
  if (key === 'copilot' || key === 'github-copilot') return 'copilot';
  if (key === 'kiro' || key === 'kiro-kas' || key === 'kiro-kas-bundle')
    return 'kiro';
  if (key === 'opencode') return 'opencode';
  if (key === 'antigravity') return 'antigravity';
  if (key === 'cursor') return 'cursor';
  if (key === 'goose') return 'goose';
  if (key === 'muse') return 'muse';
  if (key === 'pi') return 'pi';
  if (key === 'station' || key === 'station-agent') return 'station';
  return undefined;
}

function brandForModelId(modelId: string | undefined): BrandKey | undefined {
  if (!modelId) return undefined;
  const normalized = modelId.toLowerCase().replace(/^.*\//, '');
  if (normalized.startsWith('claude')) return 'claude';
  if (/^(?:gpt-|o[134](?:-|$)|codex|chatgpt-)/.test(normalized)) return 'codex';
  if (normalized.startsWith('gemini')) return 'gemini';
  if (normalized.startsWith('grok')) return 'grok-build';
  if (
    /^(?:mistral|ministral|mixtral|codestral|devstral|pixtral)/.test(normalized)
  )
    return 'mistral-vibe';
  if (normalized.startsWith('qwen') || normalized.startsWith('qwq'))
    return 'qwen';
  if (normalized.startsWith('kimi') || normalized.startsWith('moonshot'))
    return 'kimi';
  return undefined;
}

/** Resolves a model's bundled brand mark from structured identity, model id, and provider route metadata. */
export function resolveModelBrandKey(
  model: SelectableModel,
): BrandKey | undefined {
  const canonical = model.canonicalModelIdentity?.canonicalId;
  const [canonicalProvider, canonicalModel] = canonical
    ? canonical.split(':')
    : [undefined, undefined];
  return (
    brandForProvider(canonicalProvider) ??
    brandForModelId(
      canonicalModel ?? model.catalogRoute?.modelId ?? model.id,
    ) ??
    brandForProvider(model.providerType) ??
    brandForProvider(model.catalogRoute?.providerId) ??
    brandForProvider(model.providerId)
  );
}

export function ModelIcon({
  model,
  size = 24,
  adjacentEngineId,
  adjacentIcons,
  fallback,
}: {
  model: SelectableModel;
  size?: number;
  /** With the engine mark already beside it, use the model glyph for a matching brand. */
  adjacentEngineId?: string;
  adjacentIcons?: readonly (string | undefined)[];
  /**
   * Shown when no brand mark resolves, in place of the name's initials. A
   * labelled control (a picker row) passes a glyph: initials are visible text
   * its accessible name does not contain (WCAG 2.5.3, label in name).
   */
  fallback?: ReactNode;
}) {
  const key = resolveModelBrandKey(model);
  const brand =
    (adjacentEngineId && key === resolveBrandKey(adjacentEngineId)) ||
    (key && adjacentIcons?.includes(`brand:${key}`))
      ? undefined
      : key;
  return (
    <BrandIcon
      name={model.name}
      icon={brand ? `brand:${brand}` : undefined}
      size={size}
      fallback={fallback}
    />
  );
}
