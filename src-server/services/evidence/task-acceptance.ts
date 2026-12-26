import type {
  IndependentReviewReceipt,
  ReviewRequirementCheck,
} from '@kontourai/station-contracts/review-evidence';
import {
  type TaskCodeReviewRequest,
  type TaskCodeReviewView,
  taskPlan,
} from '@kontourai/station-contracts/task-review';

export function reviewRequirements(
  plan: string,
  revision: string,
): Pick<TaskCodeReviewView, 'requirements' | 'requirementsUnavailable'> {
  const { checklist } = taskPlan(plan);
  if (!checklist.length)
    return {
      requirementsUnavailable: 'Add a Done when checklist to the saved plan.',
    };
  if (
    checklist.length > 64 ||
    checklist.some(
      ({ text }) =>
        text.length > 500 || !text.trim() || /[\u0080-\u009f]/u.test(text),
    )
  )
    return {
      requirementsUnavailable:
        'Use up to 64 requirements with 1–500 characters each.',
    };
  return {
    requirements: {
      revision,
      items: checklist.map(({ index, text }) => ({ line: index + 1, text })),
    },
  };
}

export function selectRequirements(
  plan: ReviewRequirementCheck | undefined,
  selection: NonNullable<TaskCodeReviewRequest['check']>,
): ReviewRequirementCheck | undefined {
  if (!plan || plan.revision !== selection.revision) return;
  const items = plan.items.filter(({ line }) => selection.lines.includes(line));
  if (
    items.length !== selection.lines.length ||
    !items.length ||
    items.length > 8 ||
    items.some(({ line }, i) => line !== selection.lines[i])
  )
    return;
  return { revision: plan.revision, items };
}

/** Task plan lines must never enter the Project review feed. */
export function isRequirementReceipt(receipt: IndependentReviewReceipt) {
  return receipt.executions.some(({ check }) => check !== undefined);
}
