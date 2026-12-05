import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import {
  deriveFeatures,
  deriveGatingSummary,
  deriveToolControlSummary,
  deriveToolsOwnership,
  EngineRecoveryDetails,
} from '../../components/acp-connections/EngineCapabilitySummary';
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
      <details className="engine-about">
        <summary>
          About {connection.name} · {have} of {features.length} features ·{' '}
          {notes.length} safety {notes.length === 1 ? 'note' : 'notes'}
        </summary>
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
        />
      </details>
    </PageSection>
  );
}
