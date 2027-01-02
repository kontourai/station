import { useConnections } from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { useAccountWayOut } from '../hooks/useAccountWayOut';
import {
  accountInTheWay,
  type AccountInTheWay as Kind,
} from '../lib/account-in-the-way';
import { Button } from './Button';
import { StartupScreen } from './StartupScreen';
import { AttachedNotice } from './state';

/** How often in a row a refusal that broke off is asked for again. */
const LOST_ANSWERS = 3;
const ASK_AGAIN_MS = 1_000;
/** A refusal may arrive and its text never end: nobody waits longer for it. */
const READ_LIMIT_MS = 3_000;
let lostAnswers = 0;

/** Station's refusal of this browser, read; null where it breaks off. */
async function readToEnd(refusal: Response): Promise<StationHttpError | null> {
  try {
    const body = await refusal.clone().json();
    return new StationHttpError(refusal.status, 'refused', {
      code: body?.error?.code,
      details: body?.details,
    });
  } catch (error) {
    // No JSON is an answer too; it just says nothing of an account.
    return error instanceof SyntaxError
      ? new StationHttpError(refusal.status, 'refused')
      : null;
  }
}

function read(refusal: Response): Promise<StationHttpError | 'stalled' | null> {
  let limit: number | undefined;
  return Promise.race([
    readToEnd(refusal),
    new Promise<'stalled'>((resolve) => {
      limit = window.setTimeout(() => resolve('stalled'), READ_LIMIT_MS);
    }),
  ]).finally(() => window.clearTimeout(limit));
}

/**
 * After Station refused this browser: the connect screen, unless an account
 * signed in here is in the way. Then the browser's own access holds, and
 * connecting it again wouldn't help.
 */
export function AfterRefusal({
  refusal,
  onAskAgain,
  connect,
}: {
  refusal: Response;
  onAskAgain?: () => void;
  connect: ReactNode;
}) {
  const [kind, setKind] = useState<Kind | 'none'>();
  useEffect(() => {
    let current = true;
    let again: number | undefined;
    void read(refusal).then((said) => {
      if (!current) return;
      if (said && said !== 'stalled') {
        lostAnswers = 0;
        setKind(accountInTheWay(said) ?? 'none');
      } else if (onAskAgain && lostAnswers < LOST_ANSWERS) {
        // One that stalled has cost its time: it is asked for once more only.
        lostAnswers += said === 'stalled' ? LOST_ANSWERS : 1;
        again = window.setTimeout(onAskAgain, ASK_AGAIN_MS);
      } else setKind('none');
    });
    return () => {
      current = false;
      window.clearTimeout(again);
    };
  }, [refusal, onAskAgain]);
  if (kind === undefined) return <Checking />;
  return kind === 'none' ? connect : <AccountInTheWay kind={kind} />;
}

/** The line the start has shown so far, for as long as it isn't known. */
function Checking() {
  return (
    <StartupScreen
      message={`Checking ${currentDeviceNoun().noun}'s Station access…`}
    />
  );
}

/** In the place and look of the connect screen: whose account, and out of it. */
function AccountInTheWay({ kind }: { kind: Kind }) {
  const { apiBase } = useConnections();
  const noticeId = useId();
  const { words, error, pending, signOut } = useAccountWayOut({
    apiBase,
    kind,
    onSignedOut: () => window.location.reload(),
  });
  if (!words) return <Checking />;
  return (
    <div className="guided-connect">
      <div className="guided-connect__inner">
        <img src="/favicon.png" alt="" className="guided-connect__logo" />
        <h1 className="guided-connect__title">{words.title}</h1>
        <p className="guided-connect__description">{words.description}</p>
        <div className="guided-connect__sign-out">
          <Button
            variant="primary"
            aria-describedby={error ? noticeId : undefined}
            pending={pending}
            onClick={() => void signOut()}
          >
            Sign out on this device
          </Button>
          <AttachedNotice
            id={noticeId}
            place="over"
            notice={error ? { tone: 'warning', text: error } : null}
          />
        </div>
      </div>
    </div>
  );
}
