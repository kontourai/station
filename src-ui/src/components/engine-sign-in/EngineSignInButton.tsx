import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useQueryClient } from '@kontourai/station-sdk';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import {
  type AccountSignInEngine,
  isAccountSignInEngine,
} from './account-sign-in-engine';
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
  variant,
  size,
}: {
  engineId: string;
  engineName?: string;
  /** Shown to a person who may not sign the engine in on this device. */
  fallback?: ReactNode;
} & Pick<ComponentProps<typeof Button>, 'variant' | 'size'>) {
  const { navigate } = useNavigationActions();
  const queryClient = useQueryClient();
  const mayNot = useMayNotSignIn(engineId, true);
  const [open, setOpen] = useState<AccountSignInEngine | null>(null);
  if (mayNot) return fallback;
  return (
    <>
      <Button
        variant={variant}
        size={size}
        aria-label={`Sign in to ${engineName}`}
        onClick={() =>
          isAccountSignInEngine(engineId)
            ? setOpen(engineId)
            : navigate(`/customize/engines/${encodeURIComponent(engineId)}`)
        }
      >
        Sign in
      </Button>
      {open && (
        <LazyBoundary
          load={loadChatSignIn}
          componentProps={{
            engineId: open,
            engineName,
            messageKept: false,
            onClose: () => setOpen(null),
            onSignedIn: () => {
              setOpen(null);
              void queryClient.invalidateQueries({
                queryKey: ['engine-connections'],
              });
              void queryClient.invalidateQueries({ queryKey: ['attention'] });
            },
          }}
          pending={null}
        />
      )}
    </>
  );
}
