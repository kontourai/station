import type {
  SessionGoal,
  SessionGoalCapability,
  SessionGoalCommand,
} from '@kontourai/station-contracts/session-goal';
import {
  useSessionGoalMutation,
  useSessionGoalQuery,
} from '@kontourai/station-sdk/session-goals';
import { Field, Input } from '@kontourai/ui/react';
import { useEffect, useId, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { StatusChip } from '../StatusChip';
import { ErrorState, SkeletonBlock } from '../state';
import './SessionGoalControl.css';

/**
 * The usage line, from only what the implementation reported: an absent
 * figure is left out, never shown as zero (Muse reports none of them).
 */
function goalUsage(goal: SessionGoal): string | undefined {
  const parts = [
    ...(goal.tokensUsed !== undefined
      ? [`${goal.tokensUsed.toLocaleString()} tokens used`]
      : []),
    ...(goal.tokenBudget !== undefined
      ? [`${goal.tokenBudget?.toLocaleString() ?? 'No'} token budget`]
      : []),
    ...(goal.timeUsedSeconds !== undefined ? [`${goal.timeUsedSeconds}s`] : []),
  ];
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

const goalStatusLabel = {
  active: 'Active',
  paused: 'Paused',
  blocked: 'Blocked',
  'usage-limited': 'Usage limit reached',
  'budget-limited': 'Budget reached',
  complete: 'Complete',
} satisfies Record<SessionGoal['status'], string>;

export function SessionGoalControl({
  sessionId,
  inInspector,
  canMutate = true,
}: {
  sessionId: string;
  inInspector?: boolean;
  /** A read-only chat shows its goal with no actions. */
  canMutate?: boolean;
}) {
  const flags = useSurfaceVisibilityFlags();
  const scope = useHostRequestAuthorityScope();
  if (!scope || !flags.has('session-goals') || !sessionId) return null;
  return (
    <GoalSurface
      key={`${scope.apiBase}:${scope.authorityKey}:${sessionId}`}
      sessionId={sessionId}
      scope={scope}
      inInspector={inInspector}
      canMutate={canMutate}
      redesigned={flags.has('chat-workspace')}
    />
  );
}

function GoalSurface({
  sessionId,
  scope,
  inInspector,
  canMutate,
  redesigned,
}: {
  sessionId: string;
  inInspector?: boolean;
  canMutate: boolean;
  /** Chat workspace's words; without it, main's. */
  redesigned: boolean;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const query = useSessionGoalQuery(sessionId, scope);
  const mutation = useSessionGoalMutation(sessionId, scope);
  const [message, setMessage] = useState('');
  /**
   * What the engine accepted when the editor opened. The query withholds its
   * data during every re-read, and a refused save causes one, so the open
   * editor reads this instead and keeps the draft and the focus in place.
   */
  const [editing, setEditing] = useState<SessionGoalCapability | null>(null);
  const [objective, setObjective] = useState('');
  const [budget, setBudget] = useState('');
  const objectiveId = useId();
  const budgetId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const objectiveRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const closeEditor = () => {
    returnFocus.current = true;
    setEditing(null);
  };
  useEffect(() => {
    if (editing) objectiveRef.current?.focus();
  }, [editing]);
  useEffect(() => {
    // After a save the button returns only once the goal has been read again, and is
    // enabled once the mutation has settled.
    if (!returnFocus.current || !editRef.current || editRef.current.disabled)
      return;
    returnFocus.current = false;
    // Closing the editor drops focus to the page or the dialog around this.
    // Anywhere else is where the reader has since gone.
    if (document.activeElement?.contains(sectionRef.current))
      editRef.current.focus();
  });
  const submit = async (command: SessionGoalCommand) => {
    if (!canMutate || !scope.isCurrent()) return;
    setMessage('');
    try {
      const result = await mutation.mutateAsync(command);
      if (result.state === 'applied') {
        closeEditor();
        setMessage('Goal updated.');
      } else if (result.state === 'indeterminate') {
        setMessage(
          'Couldn’t confirm the change. Check the current goal before trying again.',
        );
      } else
        setMessage(
          result.state === 'unsupported'
            ? 'This operation is unsupported.'
            : 'The engine could not apply this operation.',
        );
    } catch {
      setMessage(
        'Couldn’t confirm the change. Check the current goal before trying again.',
      );
    }
  };
  const data = query.data;
  const goal = data?.state === 'available' ? data.goal : null;
  const tokenBudget = goal?.tokenBudget;
  const tokensUsed = goal?.tokensUsed;
  const showBudget =
    inInspector &&
    data?.state === 'available' &&
    data.capability.implementation === 'engine' &&
    data.capability.tokenBudget === 'enforced-by-implementation' &&
    typeof tokenBudget === 'number' &&
    tokenBudget > 0 &&
    tokensUsed !== undefined;
  const tokens = new Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const settable =
    data?.state === 'available' && data.capability.operations.includes('set');
  const canSet = canMutate && settable;
  const saveBlocked = mutation.isPending || !canSet;
  const refresh = {
    key: 'refresh',
    label: 'Refresh goal',
    disabled: query.isFetching || mutation.isPending,
    onSelect: () => void query.refetch(),
  };
  // With Chat workspace, an engine that can't set a goal and has none
  // draws nothing.
  if (redesigned && data?.state === 'available' && !goal && !settable)
    return null;
  const title = redesigned ? 'Goal' : 'Session goal';
  return (
    <section
      ref={sectionRef}
      className="chat-settings__section session-goal content-stack"
      aria-label={title}
    >
      <div className="session-goal__head">
        <h4>{title}</h4>
        {data?.state === 'available' && (
          <StatusChip>
            {goal
              ? goalStatusLabel[goal.status]
              : redesigned
                ? 'None'
                : 'No goal'}
          </StatusChip>
        )}
      </div>
      {editing && (
        <form
          className="content-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (saveBlocked) return;
            const tokenBudget = budget.trim() ? Number(budget) : null;
            if (
              tokenBudget !== null &&
              (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0)
            ) {
              setMessage('Enter a positive whole token budget.');
              return;
            }
            void submit({ operation: 'set', objective, tokenBudget });
          }}
        >
          <Field
            label="Objective"
            htmlFor={objectiveId}
            hint="Saves as paused. Station can’t run goals yet."
          >
            <textarea
              ref={objectiveRef}
              id={objectiveId}
              className="control control--textarea"
              rows={3}
              value={objective}
              maxLength={editing.maxObjectiveChars}
              required
              onChange={(event) => setObjective(event.target.value)}
            />
          </Field>
          {editing.tokenBudget !== 'unsupported' && (
            <Field label="Token budget (optional)" htmlFor={budgetId}>
              <Input
                id={budgetId}
                type="number"
                min="1"
                step="1"
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
              />
            </Field>
          )}
          <ActionRow
            primaryFirst
            overflowLabel="More goal actions"
            primary={
              // Blocked without `disabled`, which would drop keyboard focus.
              <Button
                type="submit"
                variant="primary"
                disabled={!objective.trim()}
                aria-disabled={saveBlocked || undefined}
              >
                {redesigned ? 'Save goal' : 'Save paused goal'}
              </Button>
            }
            secondary={
              <Button
                aria-disabled={mutation.isPending || undefined}
                onClick={() => {
                  if (mutation.isPending) return;
                  setMessage('');
                  closeEditor();
                }}
              >
                Cancel
              </Button>
            }
            overflow={[refresh]}
          />
        </form>
      )}
      {query.isFetching || query.isPending ? (
        !editing && <SkeletonBlock count={1} label="Loading goal" />
      ) : query.error ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read the Goal"
          action={<Button onClick={() => void query.refetch()}>Retry</Button>}
        />
      ) : data?.state === 'unsupported' ? (
        <p>Session goals are not available here.</p>
      ) : data?.state === 'unavailable' ? (
        <p>
          The engine session is unavailable. Continue the chat, then refresh.
        </p>
      ) : goal && !editing ? (
        <>
          <p className="session-goal__objective">{goal.objective}</p>
          {showBudget ? (
            <div>
              <div>
                Token budget {tokens.format(tokensUsed)} of{' '}
                {tokens.format(tokenBudget)}
              </div>
              <meter
                aria-label="Token budget"
                value={tokensUsed}
                max={tokenBudget}
              />
              <div>The engine enforces the budget.</div>
            </div>
          ) : (
            goalUsage(goal) && (
              <p className="session-goal__meta">{goalUsage(goal)}</p>
            )
          )}
        </>
      ) : null}
      {message && <p role="status">{message}</p>}
      {editing && message && goal && (
        <p className="session-goal__objective">
          Current goal: {goal.objective}
        </p>
      )}
      {!editing && (
        <ActionRow
          overflowLabel="More goal actions"
          primary={
            canSet && (
              <Button
                ref={editRef}
                disabled={mutation.isPending}
                onClick={() => {
                  setObjective(goal?.objective ?? '');
                  setBudget(goal?.tokenBudget?.toString() ?? '');
                  setMessage('');
                  setEditing(data.capability);
                }}
              >
                {goal ? (redesigned ? 'Edit' : 'Edit goal') : 'Set goal'}
              </Button>
            )
          }
          overflow={[
            refresh,
            ...(canMutate &&
            data?.state === 'available' &&
            goal &&
            data.capability.operations.includes('pause') &&
            goal.status !== 'paused'
              ? [
                  {
                    key: 'pause',
                    label: 'Pause goal',
                    disabled: mutation.isPending,
                    onSelect: () => void submit({ operation: 'pause' }),
                  },
                ]
              : []),
            ...(canMutate &&
            data?.state === 'available' &&
            goal &&
            data.capability.operations.includes('clear')
              ? [
                  {
                    key: 'clear',
                    label: 'Clear goal',
                    tone: 'danger' as const,
                    disabled: mutation.isPending,
                    onSelect: () => void submit({ operation: 'clear' }),
                  },
                ]
              : []),
          ]}
        />
      )}
    </section>
  );
}
