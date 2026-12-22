/**
 * Unpaired sample workspace — the #2652 first-run tour when there is no
 * Station host (Apple 4.2 / #1772).
 *
 * The native phone welcome can open this workspace without loading the
 * protected application. The optional coachmarks point at the sample cards
 * using the shared tour's anchors.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { conversationPartToContentParts } from '../../hooks/orchestration/conversationTranscriptParts';
import { Button } from '../Button';
import { MessageContent } from '../chat/message-bubble/MessageContent';
import { AgentIcon } from '../icons/AgentIcon';
import {
  ArrowRightGlyph,
  CalendarGlyph,
  CheckGlyph,
  InboxGlyph,
  PlayGlyph,
  SettingsGlyph,
} from '../icons/Glyph';
import { StationMarkGlyph } from '../icons/StationMarkGlyph';
import { Coachmark } from './Coachmark';
import '../chat/chat.css';
import '../control-surfaces.css';
import { firstRunStore } from './first-run-store';
import { FIRST_RUN_TOUR_STEPS } from './tour-steps';
import { sampleSurfaceForAnchor, unpairedSample } from './unpaired-sample';
import './UnpairedSampleWorkspace.css';

const sections = {
  notifications: { label: 'Review', Icon: CheckGlyph },
  schedule: { label: 'Schedule', Icon: CalendarGlyph },
  customize: { label: 'Customize', Icon: SettingsGlyph },
};

export function UnpairedSampleWorkspace({
  onConnect,
  tour = true,
}: {
  onConnect: () => void;
  /** Open with the coachmark tour running. Off, it is a sample to look around. */
  tour?: boolean;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [tourActive, setTourActive] = useState(tour);
  const [approved, setApproved] = useState(false);
  const inspector = useRef<HTMLElement>(null);
  const inspectorHeading = useRef<HTMLHeadingElement>(null);
  const focusInspector = useRef(false);
  const revealInspector = useRef(false);
  const step = FIRST_RUN_TOUR_STEPS[stepIndex];
  const surface = sampleSurfaceForAnchor(step.anchor);
  const { project, session, approval, schedule } = unpairedSample;
  const [prompt, reply] = session.transcript;

  useEffect(() => {
    if (tourActive || revealInspector.current) {
      inspector.current?.scrollIntoView?.({ block: 'end' });
      revealInspector.current = false;
    }
    if (tourActive) {
      firstRunStore.enterChapter('tour');
      firstRunStore.recordTourStep(step.id);
    }
    if (focusInspector.current) {
      focusInspector.current = false;
      inspectorHeading.current?.focus();
    }
  }, [step.id, tourActive]);

  const endTour = useCallback(() => {
    firstRunStore.finish();
    setTourActive(false);
  }, []);

  const advance = useCallback(() => {
    if (stepIndex >= FIRST_RUN_TOUR_STEPS.length - 1) {
      endTour();
      return;
    }
    setStepIndex((current) => current + 1);
  }, [endTour, stepIndex]);

  const back = useCallback(() => {
    setStepIndex((current) => Math.max(0, current - 1));
  }, []);

  const openSampleStep = (id: string) => {
    const index = FIRST_RUN_TOUR_STEPS.findIndex((item) => item.id === id);
    if (index === -1) return;
    focusInspector.current = !tourActive;
    setStepIndex(index);
  };

  return (
    <div className="unpaired-sample" data-testid="unpaired-sample-workspace">
      <header className="unpaired-sample__banner">
        <div className="unpaired-sample__bar">
          <strong>
            <StationMarkGlyph /> {project.sampleLabel} project
          </strong>
          <Button
            variant="ghost"
            tone="link"
            aria-label="Connect your Station"
            onClick={onConnect}
          >
            Connect <ArrowRightGlyph />
          </Button>
        </div>
      </header>
      <div className="unpaired-sample__workspace">
        <main
          className="unpaired-sample__conversation"
          aria-label="Sample conversation"
        >
          <div className="unpaired-sample__title">
            <h1>{schedule.title}</h1>
            <Button
              variant="ghost"
              onClick={() => {
                setStepIndex(0);
                setTourActive(true);
              }}
            >
              <PlayGlyph /> Tour
            </Button>
          </div>
          <div className="unpaired-sample__user">{prompt.parts[0].text}</div>
          <div className="unpaired-sample__answer">
            <strong>
              <AgentIcon agent={session.agent} size={24} />
              {session.agent.name}
            </strong>
            <MessageContent
              textContent=""
              chatFontSize={15}
              showReasoning={false}
              isStreamingMessage={false}
              contentParts={reply.parts.flatMap(conversationPartToContentParts)}
            />
          </div>
        </main>
        <nav
          className="unpaired-sample__nav"
          aria-label="Sample workspace navigation"
        >
          {FIRST_RUN_TOUR_STEPS.map((item, index) => {
            const { label, Icon } = sections[item.anchor];
            return (
              <Button
                key={item.id}
                variant="ghost"
                aria-current={index === stepIndex ? 'step' : undefined}
                onClick={() => {
                  revealInspector.current = index !== stepIndex;
                  setStepIndex(index);
                }}
              >
                <Icon />
                {label}
              </Button>
            );
          })}
        </nav>
        <aside
          ref={inspector}
          className="unpaired-sample__inspector"
          data-first-run-anchor={step.anchor}
          data-testid={`unpaired-sample-surface-${step.anchor}`}
        >
          {step.anchor !== 'customize' && (
            <p className="unpaired-sample__eyebrow">
              {approved && step.anchor === 'notifications'
                ? 'Approved'
                : surface?.eyebrow}
            </p>
          )}
          <h2 ref={inspectorHeading} tabIndex={-1}>
            {step.anchor === 'notifications'
              ? approval.title
              : step.anchor === 'schedule'
                ? 'Run schedule'
                : 'After pairing'}
          </h2>
          {step.anchor === 'notifications' && (
            <>
              <p>{approval.description}</p>
              <div className="unpaired-sample__fact">
                <strong>{approval.artifactPath}</strong>
                <span>{approval.findingCount} findings</span>
              </div>
              <Button
                variant="primary"
                disabled={approved}
                onClick={() => setApproved(true)}
              >
                {approved ? 'Approved in sample' : 'Approve sample draft'}
              </Button>
              <p role="status">
                {approved
                  ? 'Sample decision recorded. Nothing was shared.'
                  : 'Sample only. No files change or messages are sent.'}
              </p>
            </>
          )}
          {step.anchor === 'schedule' && (
            <>
              <div className="unpaired-sample__fact">
                <strong>{schedule.timingLabel}</strong>
                <span>{schedule.description}</span>
              </div>
              <p>This sample schedule is off.</p>
            </>
          )}
          {step.anchor === 'customize' && (
            <>
              <p>Choose which agents and tools can work on your projects.</p>
              <div className="unpaired-sample__shortcuts">
                <Button
                  variant="ghost"
                  tone="link"
                  aria-label="Open sample inbox"
                  onClick={() => openSampleStep('decisions')}
                >
                  <InboxGlyph /> Inbox
                </Button>
                <Button
                  variant="ghost"
                  tone="link"
                  aria-label="Open sample Schedule"
                  onClick={() => openSampleStep('schedule')}
                >
                  <CalendarGlyph /> Schedule
                </Button>
              </div>
            </>
          )}
        </aside>
      </div>

      {tourActive ? (
        <Coachmark
          anchor={step.anchor}
          title={step.title}
          body={step.body}
          stepNumber={stepIndex + 1}
          stepCount={FIRST_RUN_TOUR_STEPS.length}
          onNext={advance}
          onBack={back}
          onSkip={endTour}
          isLastStep={stepIndex === FIRST_RUN_TOUR_STEPS.length - 1}
        />
      ) : null}
    </div>
  );
}
