import {
  PROJECT_GOAL_MAX_CHARS,
  PROJECT_INSTRUCTIONS_MAX_CHARS,
} from '@kontourai/station-contracts/project-session-context';
import {
  useKnowledgeDocContentQuery,
  useKnowledgeDocsQuery,
} from '@kontourai/station-sdk';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { ErrorState } from '../../components/state';
import type { ProjectForm, SetProjectField } from './types';

/**
 * The prompts a brief answers, as placeholder structure. From Anthropic's
 * guidance for Claude Projects' instructions.
 */
const PROJECT_BRIEF_TEMPLATE = [
  'What this Project is for:',
  'Where work happens (repository, base branch, pull request naming):',
  'How to check your own work before saying it is done:',
  "When something you need is missing: say what's missing and stop; don't substitute, mock or guess.",
  'What needs my go-ahead first:',
].join('\n\n');

/**
 * #5062: the Project brief. Every new Session in the Project starts with it,
 * on every engine. Saved with the page's Save.
 */
export function InstructionsCard({
  slug,
  canAdoptRules,
  form,
  setField,
}: {
  slug: string;
  canAdoptRules: boolean;
  form: ProjectForm;
  setField: SetProjectField;
}) {
  const goalId = useId();
  const goalHintId = useId();
  const instructionsId = useId();
  const instructionsHintId = useId();
  const currentInstructions = useRef(form.instructions);
  currentInstructions.current = form.instructions;
  const [copyError, setCopyError] = useState<string>();
  const showOffer = canAdoptRules && !form.instructions.trim();
  const rules = useKnowledgeDocsQuery(slug, 'rules', { enabled: showOffer });
  const documentId =
    (
      rules.data?.find(({ filename }) => filename === 'project-rules.md') ??
      rules.data?.[0]
    )?.id ?? null;
  const content = useKnowledgeDocContentQuery(slug, documentId, 'rules', {
    enabled: false,
  });

  async function copyRules() {
    setCopyError(undefined);
    const result = await content.refetch();
    if (!result.isSuccess || !result.data?.trim()) {
      setCopyError('Could not read project rules.');
      return;
    }
    if (result.data.length > PROJECT_INSTRUCTIONS_MAX_CHARS) {
      setCopyError(
        'These rules exceed 16,000 characters. Shorten them in Project knowledge first.',
      );
      return;
    }
    if (currentInstructions.current.trim()) return;
    setField('instructions', result.data);
    setField('rulesAdopted', true);
  }
  return (
    <PageSection
      id="section-brief"
      className="project-settings__section"
      title="Instructions for agents"
      description={`Every new chat and Task in ${form.name} starts with these, on any engine. Chats already running keep what they started with.`}
    >
      <div className="project-settings__brief-field">
        <label htmlFor={goalId} className="project-settings__brief-label">
          Goal
        </label>
        <input
          id={goalId}
          className="editor-input"
          type="text"
          aria-describedby={goalHintId}
          maxLength={PROJECT_GOAL_MAX_CHARS}
          value={form.goal}
          placeholder="What this project is for, in one line"
          onChange={(event) =>
            setField('goal', event.target.value.replace(/[\r\n]+/g, ' '))
          }
        />
        <p id={goalHintId} className="project-settings__brief-hint">
          One line, shown on the Project page.
        </p>
      </div>
      <div className="project-settings__brief-field">
        <label
          htmlFor={instructionsId}
          className="project-settings__brief-label"
        >
          Instructions
        </label>
        <textarea
          id={instructionsId}
          className="editor-input project-settings__brief-textarea"
          aria-describedby={instructionsHintId}
          maxLength={PROJECT_INSTRUCTIONS_MAX_CHARS}
          rows={12}
          value={form.instructions}
          placeholder={PROJECT_BRIEF_TEMPLATE}
          onChange={(event) => setField('instructions', event.target.value)}
        />
        <p
          id={instructionsHintId}
          className="project-settings__brief-hint"
          aria-live="polite"
        >
          {form.instructions.length.toLocaleString()} /{' '}
          {PROJECT_INSTRUCTIONS_MAX_CHARS.toLocaleString()}
        </p>
      </div>
      {showOffer && documentId && (
        <div>
          <p>This project has rules in Project knowledge.</p>
          <Button pending={content.isFetching} onClick={() => void copyRules()}>
            Copy them here
          </Button>
          {copyError && <ErrorState variant="compact" title={copyError} />}
        </div>
      )}
    </PageSection>
  );
}
