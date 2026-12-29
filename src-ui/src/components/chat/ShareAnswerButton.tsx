import { answerSharePermalink } from '@kontourai/station-contracts/answer-share';
import {
  isSupportedTurnProvenanceEnvelope,
  type TurnProvenanceEnvelope,
} from '@kontourai/station-contracts/turn-provenance';
import {
  AnswerShareAuthRequiredError,
  useMintAnswerShareMutation,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';
import { errorText } from '../../utils/errorText';
import { formatDateTime } from '../../utils/relativeTime';
import { deriveShareUiOrigin } from '../../utils/shareUiOrigin';
import { Button } from '../Button';
import { CopyGlyph, LinkGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import './ShareAnswerButton.css';

/**
 * The pairing path, loaded only once a 401 has actually happened. It pulls in
 * the connect package's pairing core, which has no business in the entry
 * chunk for a case most operators never hit.
 */
const loadShareAnswerPairingPrompt = () =>
  import('./ShareAnswerPairingPrompt').then((module) => ({
    default: module.ShareAnswerPairingPrompt,
  }));

export interface ShareAnswerButtonProps {
  /** The same value the sibling provenance card receives. */
  provenance: unknown;
  /** Defaults to the live UI origin; injectable for deterministic host tests. */
  uiOrigin?: string;
  menuItem?: boolean;
}

function idsFrom(
  provenance: unknown,
): Pick<TurnProvenanceEnvelope, 'sessionId' | 'turnId'> | null {
  return isSupportedTurnProvenanceEnvelope(provenance)
    ? { sessionId: provenance.sessionId, turnId: provenance.turnId }
    : null;
}

export function ShareAnswerButton({
  provenance,
  uiOrigin = window.location.origin,
  menuItem = false,
}: ShareAnswerButtonProps) {
  const ids = idsFrom(provenance);
  if (!ids) return null;
  // A different answer or Station must never inherit an earlier link.
  return (
    <ShareAction
      key={JSON.stringify([uiOrigin, ids.sessionId, ids.turnId])}
      ids={ids}
      uiOrigin={uiOrigin}
      menuItem={menuItem}
    />
  );
}

type LinkReceipt = { id: string; permalink: string; expiresAt: string };

function ShareAction({
  ids,
  uiOrigin,
  menuItem,
}: {
  ids: NonNullable<ReturnType<typeof idsFrom>>;
  uiOrigin: string;
  menuItem: boolean;
}) {
  const mint = useMintAnswerShareMutation();
  const [minted, setMinted] = useState<
    (LinkReceipt & { copied: boolean | null }) | null
  >(null);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const origin = deriveShareUiOrigin(uiOrigin);
  if (menuItem && !origin.verified) {
    return (
      <span className="turn-footer__unavailable-note">
        Share answer is unavailable. {origin.explanation}
      </span>
    );
  }

  // The server keeps only a digest. Preserve this link even when clipboard
  // permission is pending or refused, and never mint again to retry a copy.
  async function copy(link: LinkReceipt) {
    setMinted({ ...link, copied: null });
    const copied = await copyToClipboard(link.permalink);
    setMinted({ ...link, copied });
  }

  const busy = mint.isPending || minted?.copied === null;
  function share() {
    if (busy) return;
    if (!origin.verified) {
      setShowUnavailable(true);
      return;
    }
    if (minted) {
      void copy(minted);
      return;
    }
    mint.mutate(ids, {
      onSuccess: (result) => {
        // The backend may sit behind a UI proxy. Only the browser knows
        // which origin serves the reader page.
        void copy({
          id: result.share.id,
          permalink: answerSharePermalink(origin.origin, result.token),
          expiresAt: result.share.expiresAt,
        });
      },
    });
  }

  const label = minted ? 'Copy link' : 'Share answer';
  return (
    <span className="share-answer">
      <span className="share-answer__row">
        <span className="share-answer__status">
          {origin.verified && 'Anyone with the link can read this answer.'}
          {origin.verified &&
            isLoopbackOrigin(origin.origin) &&
            ' This address points to the reader’s own computer.'}
        </span>
        <Button
          variant="secondary"
          role={menuItem ? 'menuitem' : undefined}
          aria-busy={busy || undefined}
          aria-disabled={busy || !origin.verified || undefined}
          onClick={share}
          title={origin.verified ? undefined : origin.explanation}
          aria-label={
            origin.verified
              ? `${label} (turn ${ids.turnId})`
              : `${label} (turn ${ids.turnId}) — ${origin.explanation}`
          }
        >
          {minted ? <CopyGlyph /> : <LinkGlyph />}
          {label}
        </Button>
      </span>
      {!origin.verified && showUnavailable && (
        <span className="share-answer__status" role="alert">
          {origin.explanation}
        </span>
      )}
      {mint.isError && (
        <span className="share-answer__status" role="alert">
          {errorText(mint.error)}
        </span>
      )}
      {/* archive#1423 put minting behind a presented credential, so an
          operator whose browser was never paired hits the auth boundary
          rather than the route. Only the 401 gets the pairing path: a 403
          means a credential WAS presented and refused, and telling that
          caller to pair would send them to re-do something already done
          (N-3). */}
      {mint.error instanceof AnswerShareAuthRequiredError && (
        <LazyBoundary
          load={loadShareAnswerPairingPrompt}
          componentProps={{}}
          surface={{ id: 'pairing', label: 'pairing' }}
          pending={null}
        />
      )}
      {minted && (
        <>
          <span className="share-answer__status" role="status">
            {minted.copied === null
              ? 'Copying…'
              : minted.copied
                ? 'Share link copied.'
                : 'Copy this link now.'}{' '}
            Link {minted.id.slice(-8)} expires{' '}
            {formatDateTime(minted.expiresAt, 'in 7 days')}. Revoke it in
            Settings.
          </span>
          {/* Shown once and never re-fetchable: the server stores only a
              digest of the token, so this element is the only place the link
              exists after the response is gone. */}
          <output aria-label="Answer link" className="share-answer__permalink">
            {minted.permalink}
          </output>
        </>
      )}
    </span>
  );
}
