import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useId, useState } from 'react';
import {
  deriveFeatures,
  deriveGatingSummary,
  deriveToolControlSummary,
  deriveToolsOwnership,
  EngineRecoveryDetails,
} from '../../components/acp-connections/EngineCapabilitySummary';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { CheckGlyph, CloseGlyph } from '../../components/icons/Glyph';
import { PageSection } from '../../components/PageSection';
import './EngineAbout.css';

/**
 * "About Claude Code · 5 of 6 features · 2 safety notes": what the engine can
 * do and what Station gates, folded. Every word traces to the engine's
 * capability matrix, the one declaration the agent editor and session delivery
 * read, so this page cannot say more than they act on. Recovery and
 * durability stay one click deeper.
 */
export function EngineAbout({
  connection,
}: {
  connection: AgentConnectionView;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const matrix = resolveEngineCapabilityMatrix(connection.id, connection);
  const features = deriveFeatures(matrix);
  const have = features.filter((feature) => feature.supported).length;
  // Two notes: what Station gates, and who owns the tools and whether Station
  // can switch them off (one sentence pair, since they are one fact).
  const notes = [
    deriveGatingSummary(matrix),
    [
      deriveToolsOwnership(matrix, connection.name),
      deriveToolControlSummary(matrix),
    ]
      .filter((sentence): sentence is string => sentence !== null)
      .join(' '),
  ];
  return (
    <PageSection headingAs="h2">
      <div className="engine-about">
        {/* The toggle is the card's heading, at the size of its neighbours'. */}
        <h2 className="page-section__title engine-about__title">
          <DisclosureToggle
            expanded={open}
            onToggle={() => setOpen((value) => !value)}
            controls={bodyId}
          >
            About {connection.name} · {have} of {features.length} features ·{' '}
            {notes.length} safety {notes.length === 1 ? 'note' : 'notes'}
          </DisclosureToggle>
        </h2>
        {open && (
          <div id={bodyId}>
            <ul className="engine-about__features">
              {features.map((feature) => (
                <li
                  key={feature.chip}
                  className={
                    feature.supported
                      ? 'engine-about__feature'
                      : 'engine-about__feature engine-about__feature--off'
                  }
                >
                  {feature.supported ? (
                    <CheckGlyph aria-hidden="true" />
                  ) : (
                    <CloseGlyph aria-hidden="true" />
                  )}
                  <span>
                    {feature.phrase}
                    {feature.supported ? null : (
                      <span className="engine-about__off-word">
                        {' '}
                        · not available
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <ul className="engine-about__notes">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <EngineRecoveryDetails
              matrix={matrix}
              label="Recovery after a restart, and other details"
            >
              {connection.continuity ? (
                <dl className="page-facts">
                  <dt>Resume</dt>
                  <dd>
                    {connection.continuity.resume === 'same-session'
                      ? 'Yes'
                      : 'No'}
                  </dd>
                  <dt>Branch</dt>
                  <dd>
                    {connection.continuity.fork === 'native'
                      ? 'Yes'
                      : connection.continuity.fork === 'replay-seed'
                        ? 'Copies the transcript only'
                        : 'No'}
                  </dd>
                  <dt>Rewind</dt>
                  <dd>
                    {connection.continuity.rewind === 'in-place' ? 'Yes' : 'No'}
                  </dd>
                </dl>
              ) : (
                <p className="editor-help">Continuity not reported.</p>
              )}
            </EngineRecoveryDetails>
          </div>
        )}
      </div>
    </PageSection>
  );
}
