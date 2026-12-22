import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import {
  AgentGlyph,
  CalendarGlyph,
  MessageGlyph,
} from '../../components/icons/Glyph';
import { PageSection } from '../../components/PageSection';
import { browserTimeZone } from '../../components/scheduler/scheduleValue';
import { Empty } from '../../components/state';
import { useLocale } from '../../i18n/LocaleContext';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { getScheduleStarterTemplates } from './utils';
import './automations-list.css';

/** Two things a person could ask any chat; an agent proposes the automation. */
const CHAT_EXAMPLES = [
  'Every morning, tell me which tests failed overnight',
  'Remind me Friday to review open pull requests',
];

/**
 * Automations with none yet: what an automation is (when, who does what,
 * where results go), the four templates, and that any chat can propose one.
 */
export function ScheduleEmptyState({
  onSelectTemplate,
}: {
  onSelectTemplate: (template: {
    name: string;
    schedule: SchedulerSchedule;
    prompt: string;
  }) => void;
}) {
  const locale = useLocale();
  const readerZone = browserTimeZone();
  return (
    <div {...locale.textProps} className="automations-empty">
      <section
        className="automations-empty__intro"
        aria-labelledby="automations-intro-title"
      >
        <div className="automations-empty__intro-text">
          <h2 {...locale.textProps} id="automations-intro-title">
            {locale.ui('An agent, a task, a time')}
          </h2>
          <Empty
            variant="compact"
            label={locale.ui('Pick what to do and when.')}
            description={locale.ui(
              'Each run lands in a chat you can open, with the same approvals as your other chats.',
            )}
          />
        </div>
        <ul
          className="automations-empty__parts"
          aria-label={locale.ui('For example')}
        >
          <li>
            <CalendarGlyph /> {locale.ui('Every weekday at 8:00 AM')}
          </li>
          <li>
            <AgentGlyph /> {locale.ui('An agent sums up new pull requests')}
          </li>
          <li>
            <MessageGlyph /> {locale.ui('Results in its own chat')}
          </li>
        </ul>
      </section>
      <PageSection title={locale.ui('Start from one of these')}>
        <ul className="automations-empty__templates">
          {getScheduleStarterTemplates().map((template) => (
            <li key={template.name}>
              <button
                type="button"
                className="automations-empty__template"
                onClick={() =>
                  onSelectTemplate({
                    // The form takes the name people read and keeps the
                    // slug it derives hidden.
                    name: locale.builtIn(template.label),
                    schedule: template.schedule,
                    prompt: template.prompt,
                  })
                }
              >
                <span className="automations-empty__template-name">
                  {locale.builtIn(template.label)}
                </span>
                <span className="automations-empty__template-text">
                  {locale.builtIn(template.description)}
                </span>
                <span dir="auto" className="automations-empty__template-when">
                  <CalendarGlyph />{' '}
                  {scheduleSentence(template.schedule, readerZone, locale)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PageSection>
      <PageSection title={locale.ui('Or ask in any chat')}>
        <ul className="automations-empty__asks">
          {CHAT_EXAMPLES.map((example) => (
            <li key={example}>
              <MessageGlyph /> “{locale.builtIn(example)}”
            </li>
          ))}
        </ul>
      </PageSection>
    </div>
  );
}
