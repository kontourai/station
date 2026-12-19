import { normalizeTaskReviewText } from '@kontourai/station-contracts/task-review';
import type { SharedTaskRoomResultSummary } from '@kontourai/station-sdk/client';
import { Select } from '@kontourai/ui/react';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ArrowLeftGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import {
  type RenderedSourceMode,
  RenderedSourceToggle,
} from '../../components/RenderedSourceToggle';
import { StatusChip } from '../../components/StatusChip';
import { SkeletonBlock } from '../../components/state';

const loadAnswer = () =>
  import('../../workspace-panes/InertRenderedMarkdown').then(
    ({ InertRenderedMarkdown }) => ({ default: InertRenderedMarkdown }),
  );

export function AnswerHistory({
  answers,
  selected,
  revision,
  principalId,
  disabled,
  onSelect,
  back,
  history,
}: {
  answers: readonly (SharedTaskRoomResultSummary & { key: string })[];
  selected?: string;
  revision?: number;
  principalId: string;
  disabled: boolean;
  onSelect(key: string): void;
  back?: { number: number; open(): void };
  history: RefObject<HTMLFieldSetElement | null>;
}) {
  const many = answers.length > 2;
  const latest = answers.at(-1);
  const jump = many && latest && latest.key !== selected;
  const focused = useRef(false);
  // A new publication can replace the focused buttons with a picker. Avoid
  // moving focus if someone is writing a comment or an agent request.
  useLayoutEffect(() => {
    if (focused.current && document.activeElement === document.body)
      history.current
        ?.querySelector<HTMLElement>(
          many ? 'select' : 'button[aria-pressed="true"]',
        )
        ?.focus();
  }, [many, history]);
  const options = answers.map(({ key, agentId, requesterId }, index) => ({
    value: key,
    label: `Answer ${index + 1} · ${requesterId === principalId ? 'You' : 'Teammate'}`,
    agentId,
  }));
  return (
    <>
      <fieldset
        className="guest-agent__row guest-agent__history"
        aria-label="Published answers"
        ref={history}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
        }}
        disabled={disabled}
      >
        {many ? (
          <Select
            aria-label="Answer history"
            value={selected ?? ''}
            placeholder="Choose an answer"
            onChange={(event) => onSelect(event.target.value)}
          >
            {options.reverse().map(({ value, label, agentId }) => (
              <option value={value} key={value}>
                {label} · {agentId}
              </option>
            ))}
          </Select>
        ) : (
          options.map(({ value, label }) => (
            <Button
              key={value}
              aria-pressed={selected === value}
              disabled={disabled}
              variant={selected === value ? 'secondary' : 'ghost'}
              onClick={() => onSelect(value)}
            >
              {label}
            </Button>
          ))
        )}
        <span
          aria-live="polite"
          className={many && !jump ? 'guest-agent__count' : 'sr-only'}
        >
          {answers.length} {answers.length === 1 ? 'answer' : 'answers'}
        </span>
        {jump && (
          <Button
            variant="ghost"
            tone="link"
            aria-label={`Latest answer · ${answers.length}`}
            disabled={disabled}
            onClick={() => {
              // Keep a focus target when the shortcut disappears or the
              // draft confirmation returns to this answer.
              history.current?.querySelector('select')?.focus();
              onSelect(latest.key);
            }}
          >
            Latest · {answers.length}
          </Button>
        )}
      </fieldset>
      {revision !== undefined && (
        <StatusChip className="guest-agent__revision">
          {revision === 0 ? 'Original' : `Revision ${revision}`}
        </StatusChip>
      )}
      {back && (
        <Button
          variant="ghost"
          tone="link"
          aria-label={`Back to comments on answer ${back.number}`}
          onClick={back.open}
          disabled={disabled}
        >
          <ArrowLeftGlyph /> Back to comments
        </Button>
      )}
    </>
  );
}

export function PublishedAnswer({
  text,
  root,
}: {
  text: string;
  root: RefObject<HTMLElement | null>;
}) {
  const [mode, setMode] = useState<RenderedSourceMode>('rendered');
  return (
    <>
      <RenderedSourceToggle
        className="guest-agent__mode"
        mode={mode}
        onChange={setMode}
        labels={{
          group: 'Answer format',
          rendered: 'Readable',
          source: 'Plain text',
        }}
      />
      <section
        ref={root}
        className="guest-agent__answer"
        aria-label="Published answer"
        aria-live="polite"
      >
        {mode === 'source' ? (
          <pre>{normalizeTaskReviewText(text)}</pre>
        ) : (
          <LazyBoundary
            load={loadAnswer}
            componentProps={{ content: text }}
            pending={<SkeletonBlock label="Rendering answer" />}
          />
        )}
      </section>
    </>
  );
}
