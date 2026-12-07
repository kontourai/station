import type { Prerequisite } from '@kontourai/station-contracts/tool';
import { Fragment } from 'react';
import { InlineCodeText } from '../../components/connections/InlineCodeText';
import { InlineLink } from '../../components/InlineLink';
import { PageSectionGroup } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { Tag } from '../../components/Tag';
import {
  prerequisiteCategoryLabel,
  prerequisiteChip,
} from '../../utils/execution';

export function EnginePrerequisites({
  prerequisites,
  engineOn,
}: {
  prerequisites: readonly Prerequisite[];
  engineOn: boolean;
}) {
  return (
    <PageSectionGroup title="Prerequisites">
      {prerequisites.length === 0 ? (
        <p className="editor-help">None reported.</p>
      ) : (
        <dl className="page-facts">
          {prerequisites.map((item) => {
            const chip = prerequisiteChip(item, engineOn);
            return (
              <Fragment key={item.id}>
                <dt>{item.name}</dt>
                <dd>
                  <div className="editor-row">
                    <Tag>{prerequisiteCategoryLabel(item.category)}</Tag>
                    <StatusChip
                      tone={
                        chip.tone === 'ok'
                          ? 'positive'
                          : chip.tone === 'error'
                            ? 'negative'
                            : 'neutral'
                      }
                    >
                      {chip.label}
                    </StatusChip>
                  </div>
                  {item.description && <p>{item.description}</p>}
                  {item.installGuide && (
                    <>
                      <ol>
                        {item.installGuide.steps.map((step) => (
                          <li key={step}>
                            <InlineCodeText text={step} />
                          </li>
                        ))}
                      </ol>
                      {item.installGuide.links?.map((link) => (
                        <InlineLink key={link} to={link} external>
                          Documentation
                        </InlineLink>
                      ))}
                    </>
                  )}
                </dd>
              </Fragment>
            );
          })}
        </dl>
      )}
    </PageSectionGroup>
  );
}
