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
import { Coachmark } from './Coachmark';
import '../chat/chat.css';
import '../control-surfaces.css';
import { firstRunStore } from './first-run-store';
import { FIRST_RUN_TOUR_STEPS } from './tour-steps';
import {
  sampleSurfaceForAnchor,
  UNPAIRED_SAMPLE_PROJECT,
  unpairedSample,
} from './unpaired-sample';
import './UnpairedSampleWorkspace.css';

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
  const inspectorHeading = useRef<HTMLHeadingElement>(null);
  const focusInspector = useRef(false);
  const step = FIRST_RUN_TOUR_STEPS[stepIndex];
  const surface = sampleSurfaceForAnchor(step.anchor);
  const { project, session, approval, schedule } = unpairedSample;
  const [prompt, reply] = session.transcript;

  useEffect(() => {
    if (tour) {
      firstRunStore.enterChapter('tour');
      firstRunStore.recordTourStep(step.id);
    }
    if (focusInspector.current) {
      focusInspector.current = false;
      inspectorHeading.current?.focus();
    }
  }, [step.id, tour]);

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
        <p className="unpaired-sample__banner-copy">
          Explore {UNPAIRED_SAMPLE_PROJECT} with sample data. Nothing here runs
          agents or changes your files.
        </p>
        <Button variant="primary" onClick={onConnect}>
          Connect your Station
        </Button>
      </header>

      <div className="unpaired-sample__workspace">
        <nav
          className="unpaired-sample__nav"
          aria-label="Sample workspace navigation"
        >
          <strong>Station</strong>
          <span>{project.sampleLabel} project</span>
          <h2>{project.name}</h2>
          {FIRST_RUN_TOUR_STEPS.map((item, index) => (
            <Button
              key={item.id}
              active={index === stepIndex}
              onClick={() => {
                setStepIndex(index);
                setTourActive(true);
              }}
            >
              {
                {
                  decisions: 'Decisions',
                  activity: 'Activity',
                  schedule: 'Schedule',
                  'command-palette': 'Customize',
                }[item.id]
              }
            </Button>
          ))}
        </nav>
        <main
          className="unpaired-sample__conversation"
          aria-label="Sample conversation"
        >
          <header>
            <AgentIcon agent={session.agent} size={24} />
            <div>
              <strong>{session.title}</strong>
              <p>
                {session.agent.name} · {session.sampleLabel} conversation
              </p>
            </div>
          </header>
          <div className="unpaired-sample__messages">
            <div className="unpaired-sample__user">{prompt.parts[0].text}</div>
            <div className="unpaired-sample__answer">
              <MessageContent
                textContent=""
                chatFontSize={15}
                showReasoning={false}
                showToolDetails={true}
                isStreamingMessage={false}
                contentParts={reply.parts.flatMap(
                  conversationPartToContentParts,
                )}
              />
            </div>
          </div>
          <div className="unpaired-sample__composer">
            <textarea
              aria-label="Sample message"
              placeholder="Connect a Station to start your own conversation"
              disabled
            />
            <span>Sample only — no messages are sent</span>
          </div>
        </main>
        <aside
          className="unpaired-sample__inspector"
          data-first-run-anchor={step.anchor}
          data-testid={`unpaired-sample-surface-${step.anchor}`}
        >
          <p className="unpaired-sample__eyebrow">
            {surface?.eyebrow ?? 'Sample'}
          </p>
          <h2 ref={inspectorHeading} tabIndex={-1}>
            {step.anchor === 'notifications'
              ? approval.title
              : step.anchor === 'schedule'
                ? schedule.title
                : 'Find anything'}
          </h2>
          {step.anchor === 'notifications' && (
            <>
              <p>{approval.description}</p>
              <div className="unpaired-sample__fact">
                <strong>{approval.artifactPath}</strong>
                <span>
                  {approval.findingCount} findings · {approval.sampleLabel}{' '}
                  approval
                </span>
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
                  : 'This button changes the sample only.'}
              </p>
            </>
          )}
          {step.anchor === 'schedule' && (
            <>
              <p>
                Repeat a useful task without starting it manually each time.
              </p>
              <div className="unpaired-sample__fact">
                <strong>{schedule.timingLabel}</strong>
                <span>{schedule.description}</span>
              </div>
              <p>
                Each run appears in the inbox. This sample schedule is not
                enabled.
              </p>
            </>
          )}
          {step.anchor === 'customize' && (
            <>
              <p>Choose the agents and tools that power your work.</p>
              <div className="unpaired-sample__fact">
                <strong>Agents · Skills · Engines · Tools</strong>
                <span>Available after pairing a Station</span>
              </div>
              <Button onClick={() => openSampleStep('decisions')}>
                Open sample inbox
              </Button>
              <Button onClick={() => openSampleStep('schedule')}>
                Open sample Schedule
              </Button>
            </>
          )}
        </aside>
      </div>

      {tourActive ? (
        <Coachmark
          key={step.id}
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
      ) : tour ? (
        <div className="unpaired-sample__done">
          <p>The tour is the same one a paired Station shows after setup.</p>
          <Button variant="primary" onClick={onConnect}>
            Connect your Station
          </Button>
        </div>
      ) : null}
    </div>
  );
}
