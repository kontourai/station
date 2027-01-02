import { useEffect, useEffectEvent } from 'react';
import {
  type BackgroundStart,
  onBackgroundStart,
} from '../../lib/background-start';
import type {
  SeveralModelStart,
  StartAnother,
} from '../chat-start/startChatSelection';
import { reportDraftStart } from './reportDraftStart';
import { runSeveralModelStart } from './severalModelStart';

/** Takes the starts other pages hand to this dock, once its first view is up. */
export default function BackgroundStarts({
  start,
}: {
  start: (
    run: typeof runSeveralModelStart,
    report: typeof reportDraftStart,
    starts: SeveralModelStart[],
    draftText: string,
    sender: StartAnother,
    fromPage: true,
  ) => unknown;
}) {
  const take = useEffectEvent((detail: BackgroundStart) => {
    start(
      runSeveralModelStart,
      reportDraftStart,
      [detail.start],
      detail.draftText,
      detail.sender,
      true,
    );
  });
  useEffect(() => onBackgroundStart(take), []);
  return null;
}
