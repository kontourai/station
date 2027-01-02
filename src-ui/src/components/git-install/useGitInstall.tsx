import {
  type GitInstallPlan,
  readGitReady,
} from '@kontourai/station-sdk/engine-setup';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { openExternalLink } from '../../platform/openExternalLink';
import { useOneInstallation } from '../engine-install/useOneInstallation';
import { hostLabel } from '../host-action/host-action-copy';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import { CopyCommand } from './CopyCommand';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const GIT_DOWNLOADS = 'https://git-scm.com/downloads';
const LOOK_FOR_GIT_MS = 2_500;
/** Apple's download takes minutes. After this nobody expects it to go on. */
const WAIT_FOR_GIT_MS = 30 * 60_000;

/**
 * Getting Git onto the computer Station runs on, for whatever needs it: one
 * press, and `onArrived` once Git is there, whoever installed it. The words
 * and the ways are the same everywhere; what surrounds them is the caller's.
 *
 * What is being installed, and how it ended, is the Station's record
 * (`useOneInstallation`). It comes before everything else here: while it runs
 * it is shown and can be stopped, also when Git answers already or would be
 * installed another way by now.
 */
export function useGitInstall({
  scope,
  plan,
  ready,
  onArrived,
}: {
  scope: Scope;
  /** Absent when Git is there. */
  plan: GitInstallPlan | undefined;
  /** What the first look for Git said. */
  ready: boolean;
  onArrived: () => void;
}) {
  const device = useDevicePresentation();
  const hostName = hostLabel(device);
  const away = device?.deviceClass === 'paired';
  const installation = useOneInstallation('git', scope);
  const { isKnown, record, running, result, stopped } = installation;
  const [attempt, setAttempt] = useState(0);
  /** The person does it there, or finishes it there: Station waits for Git. */
  const [byThem, setByThem] = useState(false);
  /** The installation whose Git nobody waits for any more. */
  const [given, setGiven] = useState<string | null>(null);
  /** Waited long enough: nothing goes on by itself any more. */
  const [expired, setExpired] = useState(false);

  // Nobody is at that computer to answer Linux's window: the command instead.
  const byHand =
    plan?.how === 'copy'
      ? plan.command
      : plan?.how === 'run' && away
        ? plan.byHand
        : undefined;
  const runs = plan?.how === 'run' && !byHand;
  const licence = plan?.how === 'copy' && plan.why === 'apple-licence';
  /** Its installer is done, and what it opened or left goes on without it. */
  const endedWell =
    result !== null &&
    (result.installed === true || (result.exitCode === 0 && !result.failure));
  const handedOver = endedWell && record?.number !== given;
  const failed = result !== null && !endedWell && !stopped && !result.cleared;
  const waits = Boolean(plan) && !running && (byThem || handedOver);
  const waiting = running || waits || installation.preparing;

  const [there, setThere] = useState(ready);
  useEffect(() => {
    if (ready) setThere(true);
  }, [ready]);
  // Its file is there before the installer has finished with it, so it counts
  // once Station has said that none is at work.
  const arrives = there && isKnown && !running;
  const gone = useRef(false);
  const arrived = useRef(onArrived);
  arrived.current = onArrived;
  useEffect(() => {
    if (!arrives || gone.current) return;
    gone.current = true;
    arrived.current();
  }, [arrives]);

  const number = record?.number;
  useEffect(() => {
    // Asked only while somebody waits for it.
    if (!waits && !running) return;
    let live = true;
    const timer = setInterval(() => {
      readGitReady(scope)
        .then((answer) => live && setThere(answer))
        .catch(() => undefined);
    }, LOOK_FOR_GIT_MS);
    const enough = setTimeout(() => {
      if (running) return;
      setByThem(false);
      setGiven(number ?? null);
      setExpired(true);
    }, WAIT_FOR_GIT_MS);
    return () => {
      live = false;
      clearInterval(timer);
      clearTimeout(enough);
    };
  }, [waits, running, scope, number]);

  const message = (): AttachedNoticeMessage | null => {
    if (record?.unclear && running)
      return {
        tone: 'warning',
        text: 'Station can’t tell whether the installer has ended',
        detail: `It may still be running on ${hostName}.`,
        action: { label: 'Check again', onClick: installation.checkAgain },
        attempt,
      };
    if (installation.said)
      return { tone: 'warning', text: installation.said, attempt };
    if (failed && !waiting)
      return {
        tone: 'danger',
        text: 'Git wasn’t installed',
        detail:
          result?.reason ?? `Try again, or install it on ${hostName} yourself.`,
        action: {
          label: 'Get Git',
          onClick: () => void openExternalLink(GIT_DOWNLOADS),
        },
        attempt,
      };
    if (expired && !waiting)
      return {
        tone: 'warning',
        text: 'Git still isn’t there',
        detail: 'Try again when you’re ready.',
        attempt,
      };
    if (running && record?.state === 'ending')
      return { tone: 'info', text: 'Ending the installation' };
    if (running && (!plan || record?.startedElsewhere))
      return {
        tone: 'info',
        text: `Installing Git on ${hostName}`,
        ...(record?.startedElsewhere
          ? { detail: 'Started on another device.' }
          : {}),
      };
    if (!waiting || !plan) return null;
    if (byHand)
      return {
        tone: 'info',
        text: licence
          ? `Accept Apple’s licence on ${hostName}`
          : `Run this on ${hostName}`,
        detail: (
          <span className="git-install__command">
            <code>{byHand}</code>
            <CopyCommand text={byHand} />
          </span>
        ),
      };
    if (plan.how !== 'run')
      return {
        tone: 'info',
        text: `Install Git on ${hostName}`,
        detail: 'Station goes on by itself when it’s there.',
      };
    switch (plan.asks) {
      case 'apple':
        // Its window is there once the installer has handed over to it.
        if (!handedOver)
          return {
            tone: 'info',
            text: `Opening Apple’s window on ${hostName}`,
          };
        return away
          ? {
              tone: 'info',
              text: `Continue on ${hostName}`,
              detail: 'Apple’s window is open there. This goes on by itself.',
            }
          : {
              tone: 'info',
              text: 'Continue in Apple’s window',
              detail: 'Station goes on when it’s done.',
            };
      case 'linux':
        return {
          tone: 'info',
          text: 'Continue in the window that asks for your password',
          detail: 'Station goes on when it’s done.',
        };
      case 'windows':
        return {
          tone: 'info',
          text: `Installing Git on ${hostName}`,
          detail: 'If Windows asks for permission, answer there.',
        };
      default:
        return { tone: 'info', text: `Installing Git on ${hostName}` };
    }
  };

  return {
    hostName,
    /** What the button is called, and what is said about it before a press. */
    label: licence ? 'Accept licence' : 'Install Git',
    missing: licence
      ? `Apple’s licence isn’t accepted on ${hostName}`
      : `Git isn’t installed on ${hostName}`,
    /** What comes with it, said before the press. */
    comesWith:
      plan?.how !== 'run' || byHand
        ? undefined
        : plan.asks === 'apple'
          ? 'Git comes with Apple’s developer tools. Apple’s window downloads all of them, which can take a while.'
          : plan.asks === 'windows'
            ? 'Git comes from Microsoft’s package source, for your Windows account only. Installing it accepts that source’s terms.'
            : plan.container
              ? 'This Station runs in a container. Add Git to its image as well, or it is gone when the container is made again.'
              : undefined,
    /** What runs, or what there is to copy. */
    command: byHand ?? (plan?.how === 'run' ? plan.command : undefined),
    waiting,
    isAsking: installation.isAsking,
    /** What the pressed button says meanwhile. */
    waitingLabel: running || runs ? 'Installing Git…' : 'Waiting for Git…',
    running,
    /** What Stop does: end the installer, or only the waiting. */
    stopLabel: running ? 'Stop' : 'Stop waiting',
    stopping: running && !record?.unclear && record?.state === 'ending',
    /** Station can't tell, so a person may say that it's over. */
    unclearNumber: running && record?.unclear ? record.number : undefined,
    notice: message(),
    press: () => {
      if (!plan) return;
      setAttempt((value) => value + 1);
      setExpired(false);
      setGiven(record?.number ?? null);
      if (runs) {
        installation.install(plan.command);
        return;
      }
      setByThem(true);
      if (plan.how === 'guide') void openExternalLink(GIT_DOWNLOADS);
    },
    stop: () => {
      if (running) {
        installation.stop();
        return;
      }
      setByThem(false);
      setGiven(record?.number ?? null);
    },
    clear: installation.clear,
  };
}
