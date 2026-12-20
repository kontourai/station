import { Button } from '../../components/Button';
import { EngineGlyph } from '../../components/icons/Glyph';
import {
  describeReadFailure,
  describeWriteFailure,
  ErrorState,
  SkeletonBlock,
} from '../../components/state';

interface ProjectKnowledgeRulesEditorProps {
  rulesLoaded: boolean;
  rulesLoading: boolean;
  rulesError?: boolean;
  /** The query's actual `error` — read failure text comes from this, not a boolean. */
  rulesFailure?: unknown;
  onRetryRules?: () => void;
  rulesContent: string;
  savingRules: boolean;
  rulesSaveFailure?: unknown;
  dirty?: boolean;
  changed?: boolean;
  onDiscard?: () => void;
  onRulesChange: (value: string) => void;
  onSaveRules: () => void;
}

export function ProjectKnowledgeRulesEditor({
  rulesLoaded,
  rulesLoading,
  rulesError,
  rulesFailure,
  onRetryRules,
  rulesContent,
  savingRules,
  rulesSaveFailure,
  dirty,
  changed,
  onDiscard,
  onRulesChange,
  onSaveRules,
}: ProjectKnowledgeRulesEditorProps) {
  return (
    <div className="project-page__rules-editor">
      <div className="project-page__rules-hint">
        <EngineGlyph /> Edit <code>project-rules.md</code> only. For new
        sessions, manage Project instructions in General.
      </div>
      {!rulesLoaded && (rulesLoading || !rulesError) ? (
        <SkeletonBlock count={1} label="Loading rules" />
      ) : // archive#771: this used to fall straight through to an EMPTY,
      // EDITABLE textarea on a settled error — no message at all, and the
      // save button's own guard (`!rulesContent.trim`) is the only thing
      // standing between that and silently clobbering saved rules.
      !rulesLoaded && rulesError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load project rules"
          description={describeReadFailure(rulesFailure)}
          action={
            onRetryRules ? (
              <button type="button" onClick={onRetryRules}>
                Retry
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <textarea
            aria-label="Project rules"
            readOnly={savingRules || changed}
            value={rulesContent}
            onChange={(event) => onRulesChange(event.target.value)}
            placeholder="Add project rules"
            className="project-page__rules-textarea"
          />
          {changed && (
            <ErrorState
              variant="compact"
              title="The rules document changed."
              description="Copy your draft before discarding it to load the current document."
            />
          )}
          <Button
            variant="primary"
            onClick={onSaveRules}
            pending={savingRules}
            disabled={!dirty || changed || !rulesContent.trim()}
          >
            Save Rules
          </Button>
          {dirty && (
            <Button onClick={onDiscard} disabled={savingRules}>
              Discard draft
            </Button>
          )}
          {rulesSaveFailure != null && (
            <ErrorState
              variant="compact"
              title="Couldn't save project rules"
              description={describeWriteFailure(
                rulesSaveFailure,
                'save the project rules',
              )}
            />
          )}
        </>
      )}
    </div>
  );
}
