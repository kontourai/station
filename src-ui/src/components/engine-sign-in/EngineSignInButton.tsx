import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useQueryClient } from '@kontourai/station-sdk';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import { SIGN_IN_QUERIES, signsInHere } from './account-sign-in-engine';
import { useMayNotSignIn } from './useMayNotSignIn';

const loadChatSignIn = () =>
  import('./ChatSignIn').then((module) => ({ default: module.ChatSignIn }));

/**
 * "Sign in", wherever an engine is shown that refuses its sign-in. It opens the
 * same sign-in as the chat does, right where the person is. An engine whose
 * login Station can't run opens on its own page, which says how.
 */
export function EngineSignInButton({
  engineId,
  engineName = engineDisplayLabel(engineId) ?? engineId,
  fallback = null,
  messageKept = false,
  variant,
  tone,
  size,
  className,
}: {
  engineId: string;
  engineName?: string;
  /** Shown to a person who may not sign the engine in on this device. */
  fallback?: ReactNode;
  /** A message waits where this is pressed; the sign-in says that it stays. */
  messageKept?: boolean;
} & Pick<
  ComponentProps<typeof Button>,
  'variant' | 'tone' | 'size' | 'className'
>) {
  const { navigate } = useNavigationActions();
  const queryClient = useQueryClient();
  const mayNot = useMayNotSignIn(engineId, true);
  const [open, setOpen] = useState(false);
  if (mayNot) return fallback;
  return (
    <>
      <Button
        variant={variant}
        tone={tone}
        size={size}
        className={className}
        aria-label={`Sign in to ${engineName}`}
        onClick={() =>
          signsInHere(engineId)
            ? setOpen(true)
            : navigate(`/customize/engines/${encodeURIComponent(engineId)}`)
        }
      >
        Sign in
      </Button>
      {open && (
        <LazyBoundary
          load={loadChatSignIn}
          componentProps={{
            engineId,
            engineName,
            messageKept,
            onClose: () => setOpen(false),
            onSignedIn: () => {
              setOpen(false);
              for (const queryKey of SIGN_IN_QUERIES)
                void queryClient.invalidateQueries({ queryKey });
            },
          }}
          opens={{
            title: `Sign in to ${engineName}`,
            closeLabel: `Close sign in to ${engineName}`,
          }}
        />
      )}
    </>
  );
}
