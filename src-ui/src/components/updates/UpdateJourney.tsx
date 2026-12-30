import type { ServiceUpdateProgress } from '@kontourai/station-contracts/system-status';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../Button';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { StationPreparingSurface } from '../StationPreparingSurface';
import './UpdateJourney.css';

type Running = Extract<ServiceUpdateProgress, { state: 'updating' }>;

// A stop can be the last push before disconnect. A matching outcome from
// either source ends the presentation while the other still shows a restart.
export function restartPresentation(
  current: ServiceUpdateProgress | undefined,
  pushed: ServiceUpdateProgress | undefined,
  polled: ServiceUpdateProgress | undefined,
  requestId?: string,
) {
  if (pushed?.state === 'updating' && pushed.requestId) {
    if (
      polled &&
      'finishedAt' in polled &&
      polled.requestId === pushed.requestId
    )
      return polled;
    if (requestId === pushed.requestId && polled?.state !== 'updating')
      return pushed;
  }
  if (
    current?.state === 'updating' &&
    current.requestId &&
    pushed &&
    'finishedAt' in pushed &&
    current.requestId === pushed.requestId
  )
    return pushed;
  return current;
}

function progressLabel(progress: Running) {
  switch (progress.phase) {
    case 'stopping':
      return progress.at?.step === 'silent'
        ? 'Waiting for the server to stop'
        : 'Stopping the earlier version';
    case 'backing-up':
      return 'Saving a copy of your data';
    case 'trial':
      return 'Starting the new version';
    case 'restoring':
      return 'Restoring the previous version';
  }
}

function needsRoom() {
  return (
    document.hidden ||
    (window.visualViewport?.height ?? window.innerHeight) <= 480 ||
    document.activeElement?.matches(
      'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
    )
  );
}

/**
 * Mounted once per accepted request. Only the requesting card may expand.
 * Closing it, writing or making it smaller leaves the ordinary status in
 * the card and the shared Station indicator alone for the rest of the attempt.
 */
export function UpdateJourney({
  active,
  progress,
}: {
  active: boolean;
  progress?: Running;
}) {
  const [mode, setMode] = useState<'waiting' | 'full' | 'compact'>('waiting');
  const smaller = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (mode === 'compact') return;
    if (!active || (mode === 'full' && !progress)) {
      setMode('compact');
      return;
    }
    if (!progress) return;
    const check = () => {
      if (needsRoom()) setMode('compact');
    };
    if (mode === 'waiting') {
      setMode(needsRoom() ? 'compact' : 'full');
      return;
    }
    document.addEventListener('visibilitychange', check);
    document.addEventListener('focusin', check);
    window.addEventListener('resize', check);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      document.removeEventListener('focusin', check);
      window.removeEventListener('resize', check);
      viewport?.removeEventListener('resize', check);
    };
  }, [active, progress, mode]);

  if (!active || !progress || mode !== 'full') return null;
  const compact = () => setMode('compact');
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      overlayClassName="update-journey__overlay"
      panelClassName="update-journey"
      ariaLabel="Updating Station"
      initialFocusRef={smaller}
      initialFocusPolicy="always"
      sheetGesture={false}
      historyMode="none"
      dismissOnBackdrop={false}
      onClose={compact}
    >
      <StationPreparingSurface busy={false} message={progressLabel(progress)}>
        <Button ref={smaller} variant="ghost" onClick={compact}>
          Make smaller
        </Button>
      </StationPreparingSurface>
    </ResponsiveDialogSurface>
  );
}
