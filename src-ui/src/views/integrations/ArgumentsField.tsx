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
import { argumentRefusalMessage } from './pastedSecrets';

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
    <div className="content-stack">
      {moves.map(({ index, name }) => (
        <div className="editor-field" key={index}>
          <span className="editor-label">Argument {index + 1}</span>
          <span>Hidden: this argument holds a credential.</span>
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
    refusal && refusal.index >= 0
      ? argumentRefusalMessage(refusal.index)
      : undefined;
  const suggestions =
    !hidden && !multiline && onMove
      ? toolServerArgumentSuggestions(args, secureNames).filter(
          ({ index }) => kept[index] !== args[index],
        )
      : [];
  const reserved = new Set([...secureNames, ...secureReferenceNames(args)]);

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
          aria-describedby={id + '-help' + (error ? ' ' + id + '-error' : '')}
          aria-invalid={error ? true : undefined}
          value={text}
          onChange={(event) => change(event.target.value)}
          placeholder="One argument per line."
          readOnly={!onChange || hidden || multiline}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
        />
        <div id={id + '-help'} className="content-stack">
          <p className="page__subtitle">Arguments are saved as settings.</p>
          <p className="page__subtitle">
            Station shows them here, includes them in exported settings, and
            passes them on the program’s command line.
          </p>
          <p className="page__subtitle">
            Put a secret in a secure field and write <code>{'${NAME}'}</code>{' '}
            where it goes.
          </p>
          <p className="page__subtitle">
            While the server runs, other programs on this computer can see its
            command line.
          </p>
          <p className="page__subtitle">
            If the program can read the secret from an environment variable,
            that is safer.
          </p>
        </div>
        {multiline && (
          <p className="page__subtitle">
            Use Raw JSON to edit an argument that contains a line break.
          </p>
        )}
        {error && (
          <p className="editor-error" id={id + '-error'} role="alert">
            {error}
          </p>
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
      {suggestions.map(({ index }) => (
        <div className="editor-field" key={index}>
          <span className="editor-label">Argument {index + 1}</span>
          <span>This might be a secret. Move it to a secure field?</span>
          <ActionRow
            overflowLabel="More suggestion actions"
            primary={
              <Button
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => move(index)}
              >
                Move
              </Button>
            }
            secondary={
              <Button
                disabled={disabled}
                onClick={() => setKept({ ...kept, [index]: args[index] })}
              >
                Keep as setting
              </Button>
            }
          />
        </div>
      ))}
    </div>
  );
}
