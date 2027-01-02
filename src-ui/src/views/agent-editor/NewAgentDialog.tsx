import { Input, Select } from '@kontourai/ui/react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { PageRow } from '../../components/PageRow';
import { ErrorState } from '../../components/state/ErrorState';
import type { AgentData } from '../../contexts/AgentsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { AgentRunsOnFields } from './AgentRunsOnFields';
import type { AgentEditorFormProps } from './types';
import { slugify } from './utils';
import '../../components/Segmented.css';
import './AgentPage.css';

type Props = Pick<
  AgentEditorFormProps,
  | 'form'
  | 'setForm'
  | 'engineKind'
  | 'appConfig'
  | 'draftInstructions'
  | 'isEnriching'
  | 'validationErrors'
> & {
  agents: AgentData[];
  copySource?: AgentData;
  onCopy: (source: AgentData) => void;
  onBlank: () => void;
  onClose: () => void;
  onCreate: () => void;
  runsOn: string;
  error: string | null;
  saving: boolean;
  refreshInventory: () => void;
  refreshingInventory: boolean;
};

export function NewAgentDialog({
  agents,
  form,
  setForm,
  copySource,
  onCopy,
  onBlank,
  onClose,
  onCreate,
  runsOn,
  error,
  saving,
  refreshInventory,
  refreshingInventory,
  draftInstructions,
  isEnriching,
  validationErrors,
  ...runtime
}: Props) {
  const mobile = useIsMobile();
  const nameId = useId();
  const formId = useId();
  const [copying, setCopying] = useState(!!copySource);
  const [changing, setChanging] = useState(false);
  const [draftHint, setDraftHint] = useState(false);
  const nameError = validationErrors.name;
  const refusal = useRef<HTMLDivElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (validationErrors.engine) setChanging(true);
  }, [validationErrors]);
  useEffect(() => {
    if (!changing || !validationErrors.engine || !error) return;
    // Refresh is disabled while providers load and cannot take focus, which is
    // also what scrolls the refusal into view.
    const refresh = refreshButton.current;
    (refresh && !refresh.disabled ? refresh : refusal.current)?.focus();
  }, [changing, validationErrors, error]);
  return (
    <Dialog
      title="New agent"
      historyMode="none"
      closeLabel="Close new agent"
      onClose={onClose}
      dismissible={!saving}
      panelClassName={mobile ? 'agent-create--mobile' : undefined}
      overlayClassName={mobile ? 'agent-create-overlay--mobile' : undefined}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={saving || (copying && !copySource)}
            pending={saving}
          >
            Create
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="content-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!saving && (!copying || copySource)) onCreate();
        }}
      >
        <div className="editor-field">
          <label className="editor-label" htmlFor={nameId}>
            Name
          </label>
          <Input
            id={nameId}
            name="name"
            disabled={saving}
            value={form.name}
            required
            maxLength={100}
            invalid={!!nameError}
            aria-describedby={nameError ? `${nameId}-error` : undefined}
            onChange={(event) => {
              const name = event.currentTarget.value;
              const slug = slugify(name).slice(0, 50).replace(/-$/, '');
              setForm((current) => ({
                ...current,
                name,
                slug: /^[a-z]/.test(slug)
                  ? slug
                  : slug
                    ? `agent-${slug.slice(0, 44)}`
                    : 'agent',
              }));
              setDraftHint(false);
            }}
          />
          {nameError && (
            <div id={`${nameId}-error`}>
              <ErrorState variant="compact" mark="glyph" title={nameError} />
            </div>
          )}
        </div>
        <div className="editor-field">
          <div className="editor-label-row">
            <label className="editor-label" htmlFor={`${formId}-prompt`}>
              What should it do?
            </label>
            <Button
              variant="ghost"
              size="sm"
              disabled={isEnriching || saving}
              onClick={() => {
                if (!form.name.trim()) {
                  setDraftHint(true);
                  return;
                }
                void draftInstructions();
              }}
            >
              {isEnriching ? 'Drafting…' : 'Draft it for me'}
            </Button>
          </div>
          {draftHint && (
            <span className="editor-hint" role="status">
              Add a name first
            </span>
          )}
          <textarea
            id={`${formId}-prompt`}
            name="prompt"
            disabled={saving}
            className="editor-textarea"
            rows={4}
            value={form.prompt}
            onChange={(event) => {
              const prompt = event.currentTarget.value;
              setForm((current) => ({ ...current, prompt }));
            }}
          />
        </div>
        <PageRow
          title="Runs on"
          description={runsOn}
          control={
            <Button
              onClick={() => setChanging((current) => !current)}
              aria-expanded={changing}
            >
              {changing ? 'Done' : 'Change'}
            </Button>
          }
        />
        {changing && (
          <AgentRunsOnFields
            {...runtime}
            form={form}
            setForm={setForm}
            locked={saving}
            isPlugin={false}
            isLocked={false}
          />
        )}
        {error && (
          <div ref={refusal} tabIndex={-1}>
            <ErrorState
              variant="compact"
              mark="glyph"
              title={error}
              action={
                changing && validationErrors.engine ? (
                  <Button
                    ref={refreshButton}
                    onClick={refreshInventory}
                    disabled={saving || refreshingInventory}
                    pending={refreshingInventory}
                  >
                    {runtime.engineKind === 'model'
                      ? 'Refresh providers'
                      : 'Refresh engines'}
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}
        <fieldset className="agent-create__start editor-field">
          <legend className="editor-label">Start from</legend>
          <div className="segmented">
            <button
              type="button"
              className="segmented__option"
              disabled={saving}
              aria-pressed={!copying}
              onClick={() => {
                setCopying(false);
                if (copySource) onBlank();
              }}
            >
              Blank
            </button>
            <button
              type="button"
              className="segmented__option"
              disabled={saving}
              aria-pressed={copying}
              onClick={() => setCopying(true)}
            >
              Copy an agent
            </button>
          </div>
          {copying && (
            <Select
              aria-label="Agent to copy"
              disabled={saving}
              value={copySource?.slug ?? ''}
              onChange={(event) => {
                const source = agents.find(
                  (agent) => agent.slug === event.currentTarget.value,
                );
                if (source) onCopy(source);
              }}
            >
              <option value="">Choose an agent</option>
              {agents.map((agent) => (
                <option key={agent.slug} value={agent.slug}>
                  {agent.name}
                </option>
              ))}
            </Select>
          )}
        </fieldset>
        {copySource?.slug === 'station' && (
          <p>
            The copy doesn't get Station's own tools (Station Control,
            Knowledge, Docs).
          </p>
        )}
      </form>
    </Dialog>
  );
}
