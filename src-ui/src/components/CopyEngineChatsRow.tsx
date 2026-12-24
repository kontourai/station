import { PageRow } from './PageRow';
import { Toggle } from './Toggle';

const LABEL = 'Copy chats from other tools';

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
      label={LABEL}
      description={
        <span id={`${id}-description`}>
          {creating
            ? 'Station copies the full text of the chats you have in this folder with Claude Code, Codex and other tools.'
            : 'Station copies the full text of the chats you have in this folder with Claude Code, Codex and other tools. If you turn this off, chats copied before stay in Station.'}
        </span>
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
