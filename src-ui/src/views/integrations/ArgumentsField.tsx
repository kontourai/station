import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { isSafeToolServerCredentialKey } from '@kontourai/station-contracts/tool';
import {
  type MoveToolServerArgument,
  secureReferenceNames,
  type ToolServerArgumentRefusal,
  toolServerArgumentSuggestions,
} from '@kontourai/station-contracts/tool-server-arguments';
import { useId, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state/ErrorState';
import { argumentRefusalMessage, CONFIG_MESSAGES } from './pastedSecrets';

const EMPTY_ARGS: readonly string[] = [];

function nextSecureName(index: number, names: ReadonlySet<string>): string {
  const base = 'ARG_' + (index + 1);
  let name = base;
  let suffix = 1;
  while (names.has(name)) name = base + '_' + ++suffix;
  return name;
}

export function HiddenArgumentRows({
  indexes,
  secureNames,
  disabled,
  onMove,
  onReplace,
}: {
  indexes: readonly number[];
  secureNames: readonly string[];
  disabled?: boolean;
  onMove?: (moves: MoveToolServerArgument[]) => void;
  onReplace?: () => void;
}) {
  const [names, setNames] = useState<Record<number, string>>({});
  if (indexes.length === 0) return null;
  const used = new Set(secureNames);
  const moves = indexes.map((index) => {
    const name = names[index] ?? nextSecureName(index, used);
    used.add(name);
    return { index, name };
  });
  const ready =
    moves.every(
      ({ name }) =>
        isSafeToolServerCredentialKey(name) && !secureNames.includes(name),
    ) && new Set(moves.map(({ name }) => name)).size === moves.length;
  return (
    <div className="content-stack content-stack--sections">
      {moves.map(({ index, name }) => (
        <div className="content-stack" key={index}>
          <div>
            <span className="editor-label">Argument {index + 1}</span>
            <p className="editor-field-hint">
              Hidden: this argument holds a credential.
            </p>
          </div>
          {onMove && (
            <label className="editor-field">
              <span className="editor-label">Secure field name</span>
              <input
                className="editor-input"
                value={name}
                disabled={disabled}
                onChange={(event) =>
                  setNames({ ...names, [index]: event.target.value })
                }
              />
            </label>
          )}
        </div>
      ))}
      {(onMove || onReplace) && (
        <ActionRow
          overflowLabel="More argument actions"
          primary={
            onMove && (
              <Button
                disabled={disabled || !ready}
                onClick={() => onMove(moves)}
              >
                Move to secure fields
              </Button>
            )
          }
          secondary={
            onReplace && (
              <Button disabled={disabled} onClick={onReplace}>
                Replace arguments
              </Button>
            )
          }
        />
      )}
    </div>
  );
}

export function ArgumentsField({
  args = EMPTY_ARGS,
  secureNames,
  refusal,
  hiddenIndexes = [],
  disabled,
  onChange,
  onMove,
  onMoveHidden,
  onReplace,
}: {
  args?: readonly string[];
  secureNames: readonly string[];
  refusal?: ToolServerArgumentRefusal;
  hiddenIndexes?: readonly number[];
  disabled?: boolean;
  onChange?: (args: string[]) => void;
  onMove?: (args: string[], name: string, value: string) => void;
  onMoveHidden?: (moves: MoveToolServerArgument[]) => void;
  onReplace?: () => void;
}) {
  const id = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState<{ text: string; args: string[] }>();
  const [kept, setKept] = useState<Record<number, string>>({});
  const multiline = args.some((arg) => arg.includes('\n'));
  const hidden = hiddenIndexes.length > 0;
  const text =
    editing && editing.args === args ? editing.text : args.join('\n');
  const error =
    refusal?.rule === 'definition'
      ? CONFIG_MESSAGES.definition
      : refusal && refusal.index >= 0
        ? argumentRefusalMessage(refusal.index)
        : undefined;
  const suggestions =
    !hidden && !multiline && onMove
      ? toolServerArgumentSuggestions(args, secureNames).filter(
          ({ index }) => kept[index] !== args[index],
        )
      : [];
  const reserved = new Set([...secureNames, ...secureReferenceNames(args)]);
  const description = [
    id + '-help',
    multiline && id + '-multiline',
    error && id + '-error',
  ]
    .filter(Boolean)
    .join(' ');

  function change(value: string) {
    const next = value.split('\n').map((line) => line.replace(/\r$/, ''));
    while (next.at(-1) === '') next.pop();
    setEditing({ text: value, args: next });
    onChange?.(next);
  }

  function move(index: number) {
    const arg = args[index];
    const name = nextSecureName(index, reserved);
    const startOfLine =
      index === 0 ? 0 : args.slice(0, index).join('\n').length + 1;
    const start = (textarea.current?.selectionStart ?? 0) - startOfLine;
    const end = (textarea.current?.selectionEnd ?? 0) - startOfLine;
    const selected = start >= 0 && end > start && end <= arg.length;
    const reference = '${' + name + '}';
    const next = [...args];
    next[index] = selected
      ? arg.slice(0, start) + reference + arg.slice(end)
      : reference;
    onMove?.(next, name, selected ? arg.slice(start, end) : arg);
  }

  return (
    <div className="content-stack">
      <div className="editor-field">
        <label className="editor-label" htmlFor={id}>
          Arguments
        </label>
        <textarea
          id={id}
          ref={textarea}
          className="editor-input"
          aria-describedby={description}
          rows={Math.max(3, Math.min(10, text.split('\n').length))}
          aria-invalid={error ? true : undefined}
          value={text}
          onChange={(event) => change(event.target.value)}
          placeholder="One argument per line."
          readOnly={!onChange || hidden || multiline}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
        />
        <div id={id + '-help'} className="editor-field-hint">
          <div>One argument per line.</div>
          <div>
            Arguments are saved as settings: Station shows them here, includes
            them in exported settings, and passes them on the program’s command
            line.
          </div>
          <div>
            To use a secret, put it in a secure field and write{' '}
            <code>{'${NAME}'}</code> where it goes.
          </div>
          <div>
            {`Station fills in the value when it starts the program, so other programs ${currentDeviceNoun().onStationComputer} can see it while the server runs.`}
          </div>
          <div>
            If the program can read the secret from an environment variable,
            that is safer.
          </div>
        </div>
        {multiline && (
          <p className="editor-field-hint" id={id + '-multiline'}>
            Edit arguments with line breaks in Raw JSON.
          </p>
        )}
        {error && (
          <div id={id + '-error'}>
            <ErrorState variant="compact" mark="glyph" title={error} />
          </div>
        )}
      </div>
      {hidden && (
        <HiddenArgumentRows
          indexes={hiddenIndexes}
          secureNames={[...reserved]}
          disabled={disabled}
          onMove={onMoveHidden}
          onReplace={onReplace}
        />
      )}
      <div className="sr-only" role="status">
        {suggestions.length > 0 &&
          'Secure field suggestions for ' +
            suggestions
              .map(({ index }) => 'argument ' + (index + 1))
              .join(', ') +
            '.'}
      </div>
      {suggestions.length > 0 && (
        <div className="content-stack content-stack--sections">
          {suggestions.map(({ index }) => (
            <div className="content-stack" key={index}>
              <div>
                <span className="editor-label">Argument {index + 1}</span>
                <p className="editor-field-hint">
                  This might be a secret. Move it to a secure field?
                </p>
              </div>
              <ActionRow
                label={'Argument ' + (index + 1)}
                overflowLabel="More suggestion actions"
                primary={
                  <Button
                    disabled={disabled}
                    aria-label={
                      'Move argument ' + (index + 1) + ' to a secure field'
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => move(index)}
                  >
                    Move
                  </Button>
                }
                secondary={
                  <Button
                    disabled={disabled}
                    aria-label={'Keep as setting for argument ' + (index + 1)}
                    onClick={() => setKept({ ...kept, [index]: args[index] })}
                  >
                    Keep as setting
                  </Button>
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
