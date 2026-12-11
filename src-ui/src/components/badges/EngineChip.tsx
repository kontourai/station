import type { EngineDescriptor } from '../../utils/engine';
import { Tag } from '../Tag';
import './EngineChip.css';

interface EngineChipProps {
  engine: EngineDescriptor | null;
  className?: string;
}

/**
 * What the chip WILL say. A caller deciding whether the chip repeats the
 * agent's name (Y1) has to compare against this, not against `engine.name`:
 * an ACP engine's chip is "OpenCode · GLM-4.7" while its `name` is
 * "OpenCode", so comparing names dropped a chip that was carrying the model.
 */
export function engineChipLabel(engine: EngineDescriptor | null): string {
  if (!engine) return '';
  return engine.model ? `${engine.name} · ${engine.model}` : engine.name;
}

export function EngineChip({ engine, className = '' }: EngineChipProps) {
  if (!engine) return null;
  return (
    <span className={`engine-chip ${className}`.trim()}>
      <Tag className="engine-chip__pill">{engineChipLabel(engine)}</Tag>
    </span>
  );
}
