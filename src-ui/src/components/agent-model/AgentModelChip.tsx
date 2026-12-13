import type { ReactNode, Ref } from 'react';
import { AGENT_MODEL_LABEL } from '../../hooks/useAgentModelLabel';
import { useIsMobile } from '../../hooks/useIsMobile';
import { BrandIcon } from '../icons/BrandIcon';
import { AgentGlyph, EngineGlyph, WarningGlyph } from '../icons/Glyph';
import './AgentModelPicker.css';

export function AgentModelChip({
  buttonRef,
  agentMark,
  engineId,
  model,
  effort,
  label,
  description,
  safety,
  open,
  disabled,
  onOpen,
}: {
  buttonRef: Ref<HTMLButtonElement>;
  agentMark?: ReactNode;
  engineId?: string;
  model: string;
  effort?: string;
  label: string;
  description?: string;
  safety?: string;
  open: boolean;
  disabled?: boolean;
  onOpen: () => void;
}) {
  const isMobile = useIsMobile();
  return (
    <button
      type="button"
      ref={buttonRef}
      className="choice-trigger agent-model-trigger"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label || AGENT_MODEL_LABEL}
      aria-description={
        [description, safety].filter(Boolean).join(' ') || undefined
      }
      disabled={disabled}
      onClick={onOpen}
    >
      <span aria-hidden="true" className="agent-model-trigger__marks">
        {agentMark ?? <AgentGlyph />}
        {engineId && (
          <BrandIcon
            name=""
            engineId={engineId}
            size={16}
            fallback={<EngineGlyph />}
          />
        )}
        {safety && (
          <span className="agent-model-trigger__safety">
            <WarningGlyph />
          </span>
        )}
      </span>
      <span className="agent-model-trigger__model">{model}</span>
      {effort && !isMobile && <span>{effort}</span>}
    </button>
  );
}
