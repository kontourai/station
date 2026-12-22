import type {
  SessionGoal,
  SessionGoalCommand,
} from '@kontourai/station-contracts/session-goal';
import {
  useSessionGoalMutation,
  useSessionGoalQuery,
} from '@kontourai/station-sdk/session-goals';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { ResponsiveSurfaceActions } from '../ResponsiveDialogSurface';
import { StatusChip } from '../StatusChip';
import { ErrorState, SkeletonBlock } from '../state';

/**
 * The usage line, from only what the implementation reported: an absent
 * figure is left out, never shown as zero (Muse reports none of them).
 */
function goalUsage(goal: SessionGoal): string | undefined {
  const parts = [
    ...(goal.tokensUsed !== undefined
      ? [`${goal.tokensUsed} tokens used`]
      : []),
    ...(goal.tokenBudget !== undefined
      ? [`${goal.tokenBudget ?? 'No'} token budget`]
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
  /** Chat workspace's copy and layout; without it, main's words. */
  redesigned: boolean;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const query = useSessionGoalQuery(sessionId, scope);
  const mutation = useSessionGoalMutation(sessionId, scope);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [objective, setObjective] = useState('');
  const [budget, setBudget] = useState('');
  const objectiveId = useId();
  const budgetId = useId();
  const submit = async (command: SessionGoalCommand) => {
    if (!canMutate || !scope.isCurrent()) return;
    setMessage('');
    try {
      const result = await mutation.mutateAsync(command);
      if (result.state === 'applied') {
        setEditing(false);
        setMessage('Goal updated.');
      } else if (result.state === 'indeterminate') {
        setMessage(
          'The outcome is unconfirmed. Refresh and inspect before trying again.',
        );
      } else
        setMessage(
          result.state === 'unsupported'
            ? 'This operation is unsupported.'
            : 'The engine could not apply this operation.',
        );
    } catch {
      setMessage(
        'The outcome could not be confirmed. Refresh and inspect before trying again.',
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
  if (
    redesigned &&
    data?.state === 'available' &&
    !goal &&
    !data.capability.operations.includes('set')
  )
    return null;
  const title = redesigned ? 'Goal' : 'Session goal';
  return (
    <section className="content-stack" aria-label={title}>
      <h4>{title}</h4>
      {query.isFetching || query.isPending ? (
        <SkeletonBlock count={1} label="Loading goal" />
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
      ) : data?.state === 'available' ? (
        <>
          <p>
            {!inInspector &&
              (data.capability.implementation === 'engine'
                ? 'Engine-owned · '
                : 'Station-owned · ')}
            <StatusChip>
              {data.goal
                ? inInspector
                  ? goalStatusLabel[data.goal.status]
                  : data.goal.status
                : redesigned
                  ? 'None'
                  : 'No goal'}
            </StatusChip>
          </p>
          {data.goal && (
            <>
              <p>{data.goal.objective}</p>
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
                  {/* Shown only for an engine-owned budget (see showBudget). */}
                  <div>The engine enforces the budget.</div>
                </div>
              ) : (
                goalUsage(data.goal) && <p>{goalUsage(data.goal)}</p>
              )}
            </>
          )}
          {!redesigned &&
            !inInspector &&
            data.capability.operations.includes('set') && (
              <p>
                Save a paused objective. Automatic goal execution is not
                available in Station yet.
              </p>
            )}
          {canMutate && editing ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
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
              <label htmlFor={objectiveId}>Objective</label>
              <textarea
                id={objectiveId}
                className="editor-input"
                value={objective}
                maxLength={data.capability.maxObjectiveChars}
                required
                onChange={(event) => setObjective(event.target.value)}
              />
              {data.capability.tokenBudget !== 'unsupported' && (
                <>
                  <label htmlFor={budgetId}>Token budget (optional)</label>
                  <input
                    id={budgetId}
                    className="editor-input"
                    type="number"
                    min="1"
                    step="1"
                    value={budget}
                    onChange={(event) => setBudget(event.target.value)}
                  />
                </>
              )}
              {redesigned && (
                <p>Saved paused. Station can’t start a goal yet.</p>
              )}
              <ResponsiveSurfaceActions>
                <Button
                  type="submit"
                  disabled={mutation.isPending || !objective.trim()}
                >
                  {redesigned ? 'Save goal' : 'Save paused goal'}
                </Button>
                <Button
                  type="button"
                  disabled={mutation.isPending}
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </Button>
              </ResponsiveSurfaceActions>
            </form>
          ) : null}
        </>
      ) : null}
      <ActionRow
        overflowLabel="More goal actions"
        primary={
          canMutate &&
          !editing &&
          data?.state === 'available' &&
          data.capability.operations.includes('set') && (
            <Button
              disabled={mutation.isPending}
              onClick={() => {
                setObjective(data.goal?.objective ?? '');
                setBudget(data.goal?.tokenBudget?.toString() ?? '');
                setEditing(true);
              }}
            >
              {data.goal ? (redesigned ? 'Edit' : 'Edit goal') : 'Set goal'}
            </Button>
          )
        }
        overflow={[
          {
            key: 'refresh',
            label: 'Refresh goal',
            disabled: query.isFetching || mutation.isPending,
            onSelect: () => void query.refetch(),
          },
          ...(canMutate &&
          data?.state === 'available' &&
          data.goal &&
          data.capability.operations.includes('pause') &&
          (redesigned
            ? data.goal.status === 'active'
            : data.goal.status !== 'paused')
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
          data.goal &&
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
      {message && <p role="status">{message}</p>}
    </section>
  );
}
