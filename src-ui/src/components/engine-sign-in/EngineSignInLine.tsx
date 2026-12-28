import { useLayoutEffect, useRef } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { SIGN_IN_ELSEWHERE } from '../../utils/chatErrorTranslation';
import { EngineSignInButton } from './EngineSignInButton';
import { useMayNotSignIn } from './useMayNotSignIn';
import { useSignInElsewhere } from './useSignInElsewhere';

/**
 * The line goes once the engine is signed in, with its button and the sign-in
 * opened from it. Whoever was there goes on writing in the box above. On a phone
 * that would open the keyboard, so there nothing takes the focus.
 */
function useFocusBackInTheBox() {
  const line = useRef<HTMLSpanElement>(null);
  const isMobile = useIsMobile();
  const phone = useRef(isMobile);
  phone.current = isMobile;
  // React's focus events also come from the sign-in window, which is a child of
  // the line and not inside it on the page.
  const held = useRef(false);
  useLayoutEffect(() => {
    const box = line.current?.closest('form');
    return () => {
      if (!box || !held.current || phone.current) return;
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (!now || now === document.body || now === box)
          box.querySelector('textarea')?.focus({ preventScroll: true });
      });
    };
  }, []);
  return {
    ref: line,
    onFocus: () => {
      held.current = true;
    },
    onBlur: () => {
      held.current = false;
    },
  };
}

/**
 * The one sentence for an engine that is waiting for a sign-in, with the way to
 * do it: under a box that would start on it, and where it is chosen in Settings.
 */
export function EngineSignInLine({
  engineId,
  engineName,
  messageKept,
}: {
  engineId: string;
  engineName: string;
  /** The person has written something here, and it stays while they sign in. */
  messageKept?: boolean;
}) {
  const line = useFocusBackInTheBox();
  useSignInElsewhere(engineId);
  if (useMayNotSignIn(engineId, true))
    return (
      <span {...line}>
        {engineName} needs a sign-in. {SIGN_IN_ELSEWHERE}
      </span>
    );
  return (
    <span {...line}>
      {engineName} needs you to sign in.{' '}
      <EngineSignInButton
        engineId={engineId}
        engineName={engineName}
        messageKept={messageKept}
        variant="ghost"
        tone="link"
      />
    </span>
  );
}
