import { BUILTIN_KNOWLEDGE_NAMESPACES } from '@kontourai/station-contracts/knowledge';
import {
  PROJECT_GOAL_MAX_CHARS,
  PROJECT_INSTRUCTIONS_MAX_CHARS,
} from '@kontourai/station-contracts/project-session-context';
import { useKnowledgeDocsQuery } from '@kontourai/station-sdk';
import { getJson } from '@kontourai/station-sdk/client';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { ErrorState } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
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
  const showOffer = canAdoptRules && !form.rulesAdopted && !form.rulesDismissed;
  const goalTooLong = form.goal.length > PROJECT_GOAL_MAX_CHARS;
  const rules = useKnowledgeDocsQuery(slug, 'rules', { enabled: showOffer });
  const authority = useHostRequestAuthorityScope();
  const [copying, setCopying] = useState(false);

  async function copyRules() {
    setCopyError(undefined);
    if (!authority || !rules.data) return;
    setCopying(true);
    try {
      const documents = [...rules.data].sort(
        (a, b) =>
          Number(b.filename === 'project-rules.md') -
          Number(a.filename === 'project-rules.md'),
      );
      const parts: string[] = [];
      let size = 0;
      for (const { id } of documents) {
        const response = await getJson(
          `${authority.apiBase}/api/projects/${encodeURIComponent(slug)}/knowledge/ns/rules/${encodeURIComponent(id)}/content`,
          { requestScope: authority, maxResponseBytes: 128 * 1024 },
        );
        const body = await response.json();
        const content = body?.data?.content;
        if (
          !response.ok ||
          body?.success !== true ||
          typeof content !== 'string'
        )
          throw new Error("Couldn't load the project rules.");
        if (content.trim()) {
          size += content.length + (parts.length ? 2 : 0);
          parts.push(content);
        }
        if (size > PROJECT_INSTRUCTIONS_MAX_CHARS) break;
      }
      if (!authority.isCurrent()) return;
      if (!parts.length) throw new Error("Couldn't load the project rules.");
      const combined = [currentInstructions.current, ...parts]
        .filter((part) => part.trim())
        .join('\n\n');
      if (combined.length > PROJECT_INSTRUCTIONS_MAX_CHARS) {
        setCopyError(
          'Instructions and rules exceed 16,000 characters. Shorten them before copying.',
        );
        return;
      }
      setField('instructions', combined);
      setField('rulesAdopted', true);
    } catch {
      setCopyError("Couldn't load the project rules.");
    } finally {
      setCopying(false);
    }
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
          aria-invalid={goalTooLong || undefined}
          value={form.goal}
          placeholder="What this project is for, in one line"
          onChange={(event) =>
            setField('goal', event.target.value.replace(/[\r\n]+/g, ' '))
          }
        />
        <p id={goalHintId} className="project-settings__brief-hint">
          One line, shown on the Project page. {form.goal.length} /{' '}
          {PROJECT_GOAL_MAX_CHARS}
          {goalTooLong && (
            <span role="status">{' · Shorten the goal before saving.'}</span>
          )}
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
        <p id={instructionsHintId} className="project-settings__brief-hint">
          {form.instructions.length.toLocaleString()} /{' '}
          {PROJECT_INSTRUCTIONS_MAX_CHARS.toLocaleString()}
        </p>
        <span className="sr-only" role="status">
          {form.instructions.length >= PROJECT_INSTRUCTIONS_MAX_CHARS - 100
            ? 'Instructions are within 100 characters of the limit.'
            : ''}
        </span>
      </div>
      {showOffer && !!rules.data?.length && (
        <div className="content-stack project-settings__rules-offer">
          <p className="project-settings__brief-hint">
            Agents on Station's engine still get this project's rules from
            Knowledge ›{' '}
            {
              BUILTIN_KNOWLEDGE_NAMESPACES.find(({ id }) => id === 'rules')
                ?.label
            }
            .
          </p>
          <p className="project-settings__brief-hint">
            Copy them into Instructions, or dismiss them so agents stop getting
            them. Save to apply.
          </p>
          <ResponsiveSurfaceActions>
            <Button
              pending={copying}
              disabled={!authority}
              onClick={() => void copyRules()}
            >
              Copy them here
            </Button>
            <Button
              variant="ghost"
              className="project-settings__rules-dismiss"
              disabled={copying}
              onClick={() => setField('rulesDismissed', true)}
            >
              Dismiss
            </Button>
          </ResponsiveSurfaceActions>
          {copyError && <ErrorState variant="compact" title={copyError} />}
        </div>
      )}
    </PageSection>
  );
}
