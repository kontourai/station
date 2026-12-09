import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { PageRow } from '../../components/PageRow';
import type { AgentData } from '../../contexts/AgentsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { AgentRunsOnFields } from './AgentRunsOnFields';
import type { AgentEditorFormProps } from './types';
import { buildSystemPromptPrompt, slugify } from './utils';
import '../../components/Segmented.css';
import './AgentPage.css';

type Props = Pick<
  AgentEditorFormProps,
  | 'form'
  | 'setForm'
  | 'engineKind'
  | 'onEngineKindChange'
  | 'stationConnectionId'
  | 'appConfig'
  | 'enrich'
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
  enrich,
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
  return (
    <Dialog
      title="New agent"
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
          <input
            id={nameId}
            name="name"
            className={
              nameError ? 'editor-input agent-create__invalid' : 'editor-input'
            }
            value={form.name}
            required
            maxLength={100}
            aria-invalid={!!nameError}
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
            <span className="editor-error" id={`${nameId}-error`} role="alert">
              {nameError}
            </span>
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
              onClick={async () => {
                if (!form.name.trim()) {
                  setDraftHint(true);
                  return;
                }
                const generated = await enrich(buildSystemPromptPrompt(form));
                if (generated)
                  setForm((current) => ({
                    ...current,
                    prompt: generated.trim(),
                  }));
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
        <fieldset className="agent-create__start editor-field">
          <legend className="editor-label">Start from</legend>
          <div className="segmented">
            <Button
              className="segmented__option"
              variant="ghost"
              aria-pressed={!copying}
              onClick={() => {
                setCopying(false);
                if (copySource) onBlank();
              }}
            >
              Blank
            </Button>
            <Button
              className="segmented__option"
              variant="ghost"
              aria-pressed={copying}
              onClick={() => setCopying(true)}
            >
              Copy an agent
            </Button>
          </div>
          {copying && (
            <Select
              aria-label="Agent to copy"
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
        {error && (
          <p className="editor-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
