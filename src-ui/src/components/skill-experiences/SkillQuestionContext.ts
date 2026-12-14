import type { SkillExperienceSessionInvocationV1 } from '@kontourai/station-contracts/skill-experience';
import { createContext, useContext } from 'react';
import type { PendingApprovalRequest } from '../../hooks/orchestration/pendingRequestRows';

// Presentation only. The request card still owns the draft and response.
export const SkillQuestionContext =
  createContext<SkillExperienceSessionInvocationV1 | null>(null);

export function useGuidedQuestion(request: PendingApprovalRequest) {
  const stage = useContext(SkillQuestionContext);
  const rounds = stage?.snapshot?.definition.interaction.questionRounds;
  const form = request.inputRequest;
  return Boolean(
    rounds &&
      stage?.turnId &&
      stage.threadId === request.approvalThreadId &&
      stage.turnId === request.inputTurnId &&
      form?.source.startsWith('harness:') &&
      form.body.fields.length <= rounds.maxQuestionsPerRound &&
      form.body.fields.every((field) => {
        if ('secret' in field && field.secret) return false;
        switch (field.kind) {
          case 'string':
            return rounds.answerKinds.includes('text');
          case 'choice':
            return rounds.answerKinds.includes('single-choice');
          case 'multi-choice':
            return rounds.answerKinds.includes('multi-choice');
          default:
            return false;
        }
      }),
  );
}
