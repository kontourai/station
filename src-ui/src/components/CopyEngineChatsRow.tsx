import { PageRow } from './PageRow';
import { Toggle } from './Toggle';
// The row's own styles. New project is a dialog over any page, so no page has
// loaded them for it, and they would arrive later and move the form.
import '../views/page-layout.css';

const LABEL = 'Copy chats from other tools';

/** What is true with the switch as it stands; whole sentences, one per case. */
function description(creating: boolean, checked: boolean): string {
  if (creating)
    return checked
      ? 'Station copies the full text of the chats you have in this folder with Claude Code, Codex and other tools.'
      : 'Chats you have in this folder with Claude Code, Codex and other tools stay out of Station.';
  return checked
    ? 'Station copies the full text of chats you have in this folder with Claude Code, Codex and other tools. Copied chats stay if you turn it off.'
    : 'Chats you have in this folder with Claude Code, Codex and other tools stay out of Station. Chats copied before stay in Station.';
}

/**
 * The Project's one switch for the chats Station copies by itself
 * (`ProjectConfig.copyEngineChats`). New project says it before anything is
 * copied; the Project's settings show the same choice afterwards.
 */
export function CopyEngineChatsRow({
  id,
  creating = false,
  checked,
  onChange,
}: {
  id: string;
  creating?: boolean;
  checked: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <PageRow
      className="page-row--control-inline"
      label={LABEL}
      description={
        <span id={`${id}-description`}>{description(creating, checked)}</span>
      }
      control={
        <Toggle
          id={id}
          label={LABEL}
          describedBy={`${id}-description`}
          checked={checked}
          onChange={onChange}
        />
      }
    />
  );
}
