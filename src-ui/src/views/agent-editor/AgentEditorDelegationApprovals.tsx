import { Toggle } from '../../components/Toggle';
import type { AgentEditorFormProps } from './types';

/**
 * The Agent's `delegation.denyApprovals`: whether the tasks it delegates
 * (`delegate_task`, `send_message`) may ask a person for tool approval. On
 * (absent, the default since 2026-11-28) their requests reach the Inbox like
 * this Agent's own chats; off, the server denies them
 * (`createChildDelegationContext`), and the denial carries down to their own
 * delegated tasks. Other `delegation` fields the record holds are kept.
 */
export function AgentEditorDelegationApprovals({
  form,
  setForm,
  locked,
}: Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked'>) {
  const asks = form.delegation?.denyApprovals !== true;
  return (
    <section className="agent-editor__section" aria-labelledby="ae-delegation">
      <h3 id="ae-delegation" className="agent-editor__section-title">
        Delegated tasks
      </h3>
      <div className="editor-field">
        <div className="editor-label-row">
          <span className="editor-label">
            Delegated tasks can ask for approval
          </span>
          <Toggle
            checked={asks}
            disabled={locked}
            label="Delegated tasks can ask for approval"
            describedBy="ae-delegation-approvals-hint"
            onChange={(next) =>
              setForm((current) => {
                const { denyApprovals: _previous, ...rest } =
                  current.delegation ?? {};
                return {
                  ...current,
                  delegation: next ? rest : { ...rest, denyApprovals: true },
                };
              })
            }
          />
        </div>
        <p className="editor-hint" id="ae-delegation-approvals-hint">
          {asks
            ? 'Tasks this agent delegates ask you in the Inbox when a tool needs approval.'
            : 'Tools that need approval are refused in tasks this agent delegates.'}
        </p>
      </div>
    </section>
  );
}
