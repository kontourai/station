import type { AgentEngineValidationFinding } from '@kontourai/station-contracts/agent-validation';
import { resolveSkillCommandName } from '@kontourai/station-contracts/skill-command';
import { skillDetailPath } from '../../app-shell/skill-routes';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { Empty } from '../../components/state';
import { Tag } from '../../components/Tag';
import { skillOriginTag } from '../skills/skill-view-utils';
import type { AgentEditorFormProps } from './types';

export function AgentEditorSkillsTab({
  form,
  setForm,
  locked,
  availableSkills,
  onOpenAddModal,
  finding,
  engineDefaultSkillsHint,
  pinnedAdd,
  callable = false,
}: Pick<
  AgentEditorFormProps,
  'form' | 'setForm' | 'locked' | 'availableSkills' | 'onOpenAddModal'
> & {
  finding?: AgentEngineValidationFinding;
  engineDefaultSkillsHint?: number;
  pinnedAdd?: boolean;
  /** The engine takes a skill called with `/`, even if it can't look one up. */
  callable?: boolean;
}) {
  const editable = !locked && (!finding || callable);
  const skills = new Map(availableSkills.map((skill) => [skill.name, skill]));
  const global = availableSkills.flatMap((skill) => {
    const command = resolveSkillCommandName(skill);
    return command && skill.command?.global && !form.skills.includes(skill.name)
      ? [skill.name]
      : [];
  });

  return (
    <div className="content-stack">
      {finding && <p role="status">{finding.message}</p>}
      {editable && !pinnedAdd && (
        <div>
          <Button onClick={() => onOpenAddModal('skills')}>Add skill</Button>
        </div>
      )}
      {!finding && !!engineDefaultSkillsHint && form.skills.length === 0 && (
        <p className="editor-hint">
          This engine connection supplies {engineDefaultSkillsHint} default
          skills.
        </p>
      )}
      {form.skills.length === 0 ? (
        <Empty variant="compact" label="No skills attached" />
      ) : (
        <PageGroupList>
          {form.skills.map((name) => {
            const skill = skills.get(name);
            const word = skill && resolveSkillCommandName(skill);
            const runs = skill?.statsUnavailable
              ? undefined
              : skill?.stats?.runs;
            return (
              <PageRow
                key={name}
                title={
                  skill ? (
                    <InlineLink
                      className="agent-page__source"
                      to={skillDetailPath(skill.name)}
                    >
                      {skill.name}
                    </InlineLink>
                  ) : (
                    name
                  )
                }
                tag={skill && <Tag>{skillOriginTag(skill)}</Tag>}
                description={
                  [
                    word ? `Call it with /${word}` : undefined,
                    runs === undefined
                      ? undefined
                      : `${runs} ${runs === 1 ? 'run' : 'runs'} · all agents`,
                  ]
                    .filter(Boolean)
                    .join(' · ') || undefined
                }
              >
                {editable && (
                  <button
                    type="button"
                    className="inline-link agent-page__tool-action"
                    aria-label={`Remove ${name}`}
                    onClick={() =>
                      setForm((current) => ({
                        ...current,
                        skills: current.skills.filter(
                          (entry) => entry !== name,
                        ),
                      }))
                    }
                  >
                    Remove
                  </button>
                )}
              </PageRow>
            );
          })}
        </PageGroupList>
      )}
      {global.length > 0 && (
        <p className="editor-hint">
          Every agent also gets{' '}
          {global.map((name, index) => (
            <span key={name}>
              {index > 0 ? (index === global.length - 1 ? ' and ' : ', ') : ''}
              <InlineLink to={skillDetailPath(name)}>{name}</InlineLink>
            </span>
          ))}
          .
        </p>
      )}
      <p className="editor-hint">
        A command is a skill you call with “/” in a chat. Turn it on in the
        skill itself.
      </p>
      <p className="editor-hint">
        <InlineLink to="/skills">
          Write new skills in Customize › Skills
        </InlineLink>
      </p>
    </div>
  );
}
