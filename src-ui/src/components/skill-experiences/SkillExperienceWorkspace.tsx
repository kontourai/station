import { useSkillExperienceSessionQuery } from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import { chatBelongsToStation } from '../../connections/station-state';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { ChatSession } from '../../types';
import { SkillQuestionContext } from '../chat/ChatInteractionContexts';
import { LazyBoundary } from '../LazyBoundary';
import './skill-experiences.css';

const loadSkillExperiencePanel = () =>
  import('./SkillExperiencePanel').then((module) => ({
    default: module.SkillExperiencePanel,
  }));

export function SkillExperienceWorkspace({
  session,
  children,
}: {
  session: ChatSession | null;
  children?: ReactNode;
}) {
  if (!session)
    return <div className="skill-experience-workspace">{children}</div>;
  return <SessionWorkspace session={session}>{children}</SessionWorkspace>;
}

function SessionWorkspace({
  session,
  children,
}: {
  session: ChatSession;
  children: ReactNode;
}) {
  const enabled = useSurfaceVisibilityFlags().has('adaptive-skill-questions');
  const threadId = chatBelongsToStation(session)
    ? (session.currentSessionId ?? session.conversationId)
    : undefined;
  const view = useSkillExperienceSessionQuery(threadId, {
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const stage = view.data?.current;
  const draft = session.skillExperienceDraft;
  const mode =
    session.skillExperienceMode ??
    (draft?.definition ?? stage?.snapshot?.definition)?.presentation
      .defaultMode ??
    'guided';
  const guided =
    enabled &&
    mode !== 'chat' &&
    !draft &&
    !session.skillExperienceDraftInvalid &&
    !view.error &&
    threadId &&
    stage?.threadId === threadId &&
    stage.availability.status === 'available' &&
    stage.snapshot?.questionnaireDelivery === 'canonical-request';
  return (
    <div className="skill-experience-workspace" data-presentation={mode}>
      <LazyBoundary
        key={session.id}
        load={loadSkillExperiencePanel}
        componentProps={{ session, threadId, view, mode }}
        surface={{ id: 'skill', label: 'this skill' }}
        pending={null}
      />
      <SkillQuestionContext.Provider value={guided ? stage : null}>
        {children}
      </SkillQuestionContext.Provider>
    </div>
  );
}
