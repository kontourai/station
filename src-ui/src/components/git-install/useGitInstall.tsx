import {
  type GitInstallPlan,
  readGitReady,
  useEngineInstallTerminal,
} from '@kontourai/station-sdk/engine-setup';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { openExternalLink } from '../../platform/openExternalLink';
import { hostLabel } from '../host-action/host-action-copy';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import { CopyCommand } from './CopyCommand';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const GIT_DOWNLOADS = 'https://git-scm.com/downloads';
const LOOK_FOR_GIT_MS = 2_500;
/** Apple's download takes minutes. After this nobody expects it to go on. */
const WAIT_FOR_GIT_MS = 30 * 60_000;
/** A start that Station hasn't heard of by then didn't arrive. */
const ARRIVES_WITHIN_MS = 10_000;

/**
 * The person's last press, by host. A view that is closed and opened again
 * still knows it; what became of it, only Station says.
 */
const presses = new Map<string, { operation: string; at: number }>();

/** Station said no. Without an answer nobody knows yet what happened. */
const answered = (error: Error) =>
  'status' in error && error.status !== 502 && error.status !== 504;
const codeOf = (error: Error) =>
  'code' in error ? String(error.code) : undefined;

/**
 * Getting Git onto the computer Station runs on, for whatever needs it: one
 * press, and `onArrived` once Git is there, whoever installed it. The words
 * and the ways are the same everywhere; what surrounds them is the caller's.
 *
 * Only a press starts an installation, and only once. Everything else asks:
 * what is running, how it ended and whether Git is there is Station's answer,
 * never what this view remembers.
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
  const host = `${scope.apiBase}:${scope.authorityKey}`;
  const [press, setPress] = useState(() => {
    const last = presses.get(host);
    return last && Date.now() - last.at < WAIT_FOR_GIT_MS ? last : null;
  });
  const remember = (next: typeof press) => {
    if (next) presses.set(host, next);
    else presses.delete(host);
    setPress(next);
  };
  /** The person does it there, and Station waits. */
  const [byThem, setByThem] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Why the last press came to nothing. */
  const [problem, setProblem] = useState<{ detail?: string } | null>(null);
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

  const [known, setKnown] = useState(false);
  const { query, start, stop } = useEngineInstallTerminal('git', scope, {
    follow: press !== null || !known,
  });
  // One failed read is no news, so it is no "nothing runs" either.
  const isKnown = query.isSuccess;
  useEffect(() => setKnown(isKnown), [isKnown]);
  const view = query.data;
  const terminal = view?.terminal;
  const running =
    terminal?.status === 'running' || terminal?.status === 'starting';
  const active = running || Boolean(view?.preparing) || start.isPending;
  const mine = press !== null && terminal?.operationId === press.operation;
  const over = mine && !active && isKnown;
  const endedWell =
    over &&
    (view?.installed === true ||
      (terminal?.status === 'exited' &&
        terminal.exitCode === 0 &&
        !view?.failure));
  /** Pressed, and Station hasn't said yet what became of it. */
  const asking = press !== null && !mine && !active;
  /** The installer has handed over to Apple's window: nothing left to stop. */
  const handedOver = plan?.how === 'run' && plan.asks === 'apple' && endedWell;
  const failed = !active && (problem !== null || (over && !endedWell));
  const waiting =
    Boolean(plan) && !failed && (active || press !== null || byThem !== null);

  const [there, setThere] = useState(ready);
  const gone = useRef(false);
  const now = useRef({ arrive: () => {}, look: () => {} });
  now.current = {
    // Its file is there before the installer has finished with it, so it
    // counts once Station has said that none is at work.
    arrive: () => {
      if (gone.current || !isKnown || active || asking) return;
      gone.current = true;
      remember(null);
      setByThem(null);
      onArrived();
    },
    look: () => {
      const since = press?.at ?? byThem;
      if (since !== null && !active && Date.now() - since > WAIT_FOR_GIT_MS) {
        remember(null);
        setByThem(null);
        setExpired(true);
      }
      if (
        asking &&
        isKnown &&
        !stop.isPending &&
        Date.now() - press.at > ARRIVES_WITHIN_MS &&
        query.dataUpdatedAt - press.at > ARRIVES_WITHIN_MS
      )
        // It never arrived. Station is told so first, so that it can't start
        // anything any more should it still come.
        void stop
          .mutateAsync({ operationId: press.operation })
          .then(() => {
            remember(null);
            setProblem({});
          })
          .catch(() => undefined);
    },
  };
  useEffect(() => {
    if (ready) setThere(true);
  }, [ready]);
  const settled = isKnown && !active && !asking;
  useEffect(() => {
    if (there && settled) now.current.arrive();
  }, [there, settled]);
  useEffect(() => {
    let live = true;
    const timer = setInterval(() => {
      now.current.look();
      readGitReady(scope)
        .then((answer) => live && setThere(answer))
        .catch(() => undefined);
    }, LOOK_FOR_GIT_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [scope]);

  async function begin(command: string) {
    // Station's present state and its number for this one start.
    const { data, isError } = await query.refetch();
    if (isError || !data) {
      setProblem({ detail: `${hostName} didn’t answer. Try again.` });
      return;
    }
    const status = data.terminal?.status;
    // Somebody was quicker: there is one to follow, and none to start.
    if (data.preparing || status === 'running' || status === 'starting') return;
    const operation = data.operation ?? randomCorrelationId();
    remember({ operation, at: Date.now() });
    try {
      await start.mutateAsync({ command, operationId: operation });
    } catch (error) {
      if (!(error instanceof Error) || !answered(error)) return;
      remember(null);
      const code = codeOf(error);
      if (
        code !== 'engine-install-running' &&
        code !== 'engine-install-stopped'
      )
        setProblem({ detail: error.message });
    }
  }

  const message = (): AttachedNoticeMessage | null => {
    if (failed)
      return {
        tone: 'danger',
        text: 'Git wasn’t installed',
        detail:
          problem?.detail ??
          `Try again, or install it on ${hostName} yourself.`,
        action: {
          label: 'Get Git',
          onClick: () => void openExternalLink(GIT_DOWNLOADS),
        },
        attempt,
      };
    if (stop.error)
      return {
        tone: 'danger',
        text: 'The installer couldn’t be stopped',
        detail: `It may still be running on ${hostName}. Choose Stop again.`,
        attempt,
      };
    if (expired && !waiting)
      return {
        tone: 'warning',
        text: 'Git still isn’t there',
        detail: 'Try again when you’re ready.',
        attempt,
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
    /** What the pressed button says meanwhile. */
    waitingLabel: runs ? 'Installing Git…' : 'Waiting for Git…',
    /** Stop is there until Station has confirmed the end. */
    stopLabel: active || asking ? 'Stop' : 'Stop waiting',
    stopping: stop.isPending,
    mayStop: !active || view?.canStop !== false,
    notice: message(),
    press: () => {
      if (!plan) return;
      setAttempt((value) => value + 1);
      setProblem(null);
      setExpired(false);
      start.reset();
      stop.reset();
      if (!runs) {
        setByThem(Date.now());
        if (plan.how === 'guide') void openExternalLink(GIT_DOWNLOADS);
        return;
      }
      void begin(plan.command);
    },
    stop: () => {
      const operationId = running
        ? terminal?.operationId
        : (view?.preparing ?? press?.operation);
      if (!operationId || !(active || asking)) {
        remember(null);
        setByThem(null);
        return;
      }
      setAttempt((value) => value + 1);
      // Forgotten only when Station says that it has ended.
      void stop
        .mutateAsync({ operationId })
        .then(() => remember(null))
        .catch(() => undefined);
    },
  };
}
