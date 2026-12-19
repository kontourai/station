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
  notice,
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
  /**
   * A fact the closed trigger states, such as "Default differs" when the
   * Agent now points at another engine. It stays whole while the model gives
   * way; the phone bar, which shows only the marks, shows it as a dot.
   */
  notice?: string;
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
      aria-label={
        notice
          ? `${label || AGENT_MODEL_LABEL}; ${notice}`
          : label || AGENT_MODEL_LABEL
      }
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
        {notice && !safety && (
          <span className="agent-model-trigger__notice-dot" />
        )}
      </span>
      <span className="agent-model-trigger__model">{model}</span>
      {effort && !isMobile && <span>{effort}</span>}
      {notice && (
        <span className="agent-model-trigger__notice" aria-hidden="true">
          {`· ${notice}`}
        </span>
      )}
    </button>
  );
}
