import type { PeerEnrollment } from '@kontourai/station-contracts/environment-security';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { useNativeConsentBroker } from '../../platform/native/useNativeConsentBroker';

interface Props {
  review: NonNullable<PeerEnrollment['ownerReview']>;
  apiBase: string;
  disabled: boolean;
  onReviewed: () => void;
}

function NativeReview({ review, disabled, onReviewed }: Props) {
  const broker = useNativeConsentBroker();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = async () => {
    if (!broker || busy || disabled) return;
    setBusy(true);
    setFailed(false);
    try {
      const reply = await broker(review.id);
      if (reply.status === 'ok') onReviewed();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        variant="primary"
        disabled={disabled || busy || !broker}
        onClick={open}
      >
        {busy ? 'Waiting for review…' : 'Review in the desktop app'}
      </Button>
      {failed && (
        <ErrorState
          variant="compact"
          title="Couldn’t open the review"
          description="Try again in the desktop app."
        />
      )}
    </>
  );
}

function reviewHref({ review, apiBase }: Props) {
  try {
    const app = new URL(apiBase, window.location.href);
    const url = new URL(review.reviewUrl ?? '');
    if (
      url.hostname === app.hostname &&
      url.protocol === app.protocol &&
      url.origin !== app.origin &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === `/consent/${encodeURIComponent(review.id)}`
    )
      return url.href;
  } catch {
    return undefined;
  }
}

export function PeerEnrollmentReview(props: Props) {
  if (props.review.reviewUrl === null) return <NativeReview {...props} />;
  const href = reviewHref(props);
  if (!href)
    return (
      <ErrorState
        variant="compact"
        title="Check the review address"
        description="Reopen this Station on its own computer to review access."
      />
    );
  return (
    <Button
      variant="primary"
      disabled={props.disabled}
      onClick={() => window.open(href, '_blank', 'noopener,noreferrer')}
    >
      Review in a new tab
    </Button>
  );
}
