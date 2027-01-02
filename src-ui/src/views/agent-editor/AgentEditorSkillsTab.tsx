import { matchesSkillSource } from '@kontourai/station-contracts/agent';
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
import { selectAgentSkills } from './agentsViewUtils';
import type { AgentEditorFormProps } from './types';

export function AgentEditorSkillsTab({
  form,
  setForm,
  locked,
  availableSkills,
  onOpenAddModal,
  finding,
  connectionSkills,
  stationSkills,
  pinnedAdd,
  callable = false,
}: Pick<
  AgentEditorFormProps,
  'form' | 'setForm' | 'locked' | 'availableSkills' | 'onOpenAddModal'
> & {
  finding?: AgentEngineValidationFinding;
  connectionSkills?: string[];
  stationSkills?: boolean;
  pinnedAdd?: boolean;
  /** The engine takes a skill called with `/`, even if it can't look one up. */
  callable?: boolean;
}) {
  const editable = !locked && (!finding || callable);
  const skills = new Map(availableSkills.map((skill) => [skill.name, skill]));
  const availableSources = availableSkills.flatMap(({ name, sourceId }) =>
    sourceId ? [[name, sourceId] as const] : [],
  );
  const inherited = form.skillBindings?.mode === 'inherit';
  const global = availableSkills.flatMap((skill) => {
    const command = resolveSkillCommandName(skill);
    return command &&
      skill.command?.global &&
      (!form.skills.includes(skill.name) ||
        !matchesSkillSource(skill, form.skillBindings))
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
      {connectionSkills && (
        <p className="editor-hint">
          Inherits from the engine connection ·{' '}
          {connectionSkills.join(', ') || 'No defaults'}
        </p>
      )}
      {inherited && (
        <p className="editor-hint">
          Inherited from Station. New skills stay off until you add them.
        </p>
      )}
      {editable && (form.skills.length > 0 || connectionSkills) && (
        <div>
          <Button
            onClick={() => setForm((current) => selectAgentSkills(current, []))}
          >
            Use no skills
          </Button>
        </div>
      )}
      {editable &&
        stationSkills &&
        !form.skills.length &&
        availableSkills.length > 0 &&
        availableSources.length === availableSkills.length && (
          <div>
            <Button
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  skills: availableSkills.map((s) => s.name),
                  skillBindings: {
                    mode: 'inherit',
                    sources: Object.fromEntries(availableSources),
                  },
                  inheritConnectionSkills: undefined,
                }))
              }
            >
              Inherit current skills ({availableSkills.length})
            </Button>
            <p className="editor-hint">
              Review the list before saving. Skills added later stay off.
            </p>
          </div>
        )}
      {form.skills.length === 0 ? (
        !connectionSkills && (
          <Empty variant="compact" label="No skills attached" />
        )
      ) : (
        <PageGroupList>
          {form.skills.map((name) => {
            const candidate = skills.get(name);
            const skill =
              candidate && matchesSkillSource(candidate, form.skillBindings)
                ? candidate
                : undefined;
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
                    !skill
                      ? 'Source unavailable. Remove and add again to change it.'
                      : undefined,
                    skill?.source && skill.source !== 'local'
                      ? [skill.source, skill.version].filter(Boolean).join(' ')
                      : undefined,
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
                      setForm((current) =>
                        selectAgentSkills(
                          current,
                          current.skills.filter((entry) => entry !== name),
                        ),
                      )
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
          Global commands available separately ·{' '}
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
        A command is a skill you call with “/” in a chat. The engine can also
        supply its own skills.
      </p>
      <p className="editor-hint">
        <InlineLink to="/skills">
          Turn it on, or write a new skill, in Customize › Skills
        </InlineLink>
      </p>
    </div>
  );
}
