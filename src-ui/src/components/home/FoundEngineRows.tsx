import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAddFoundEngine } from '../../hooks/useAddFoundEngine';
import { useNewChatDefaultEngineId } from '../../hooks/useNewChatDefaultEngineId';
import {
  allowancePercent,
  weeklyAllowanceLeft,
} from '../../lib/accountAllowance';
import { Button } from '../Button';
import { AgentIcon } from '../icons/AgentIcon';
import {
  NewChatDefaultChooser,
  NewChatDefaultWords,
  useNewChatDefaultChoices,
  useNewChatDefaultSentence,
} from '../NewChatDefaultChooser';
import { StatusChip } from '../StatusChip';
import { ErrorState } from '../state';
import { Tag } from '../Tag';
import type { useFoundEngines } from './FoundEngines';
import { installedButNoneSignedIn } from './first-run-sign-in';
import { useFirstRunStart } from './first-run-start';
import type { FoundEngine } from './found-engines';

/**
 * The share of the week's allowance left, for the two engines that report one.
 * The provider-reported allowance needs credential-management access, so a
 * viewer without it, or a provider that reports no weekly window, shows no
 * number rather than a guess.
 */
function AllowanceLeft({
  row,
  scope,
}: {
  row: FoundEngine;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const accounts = useEngineAccountsQuery(row.id, scope, true);
  const active = accounts.isSuccess
    ? accounts.data.accounts.find(
        (item) => item.ref === accounts.data.activeProfileRef,
      )
    : undefined;
  const signedIn = active?.authState === 'authenticated';
  const usage = useEngineAccountUsageQuery(
    row.id,
    active?.ref ?? null,
    scope,
    signedIn,
  );
  const left =
    signedIn && !usage.isError && usage.data?.status === 'ok'
      ? weeklyAllowanceLeft(usage.data.windows)
      : undefined;
  // The allowance is read with the subscription sign-in credential (an API
  // key cannot answer it), so a successful read is what names the subscription.
  return left === undefined ? null : (
    <p className="home-found__detail">
      Signed in with your {row.subscription} subscription ·{' '}
      {allowancePercent(left)} of this week left
    </p>
  );
}

function FoundEngineRow({
  row,
  isDefault,
  onSignIn,
  onUse,
  onAdd,
  adding,
}: {
  row: FoundEngine;
  isDefault: boolean;
  onSignIn: () => void;
  /** Start with this engine though Station cannot check its sign-in; absent when something verified runs. */
  onUse?: () => void;
  onAdd: () => void;
  adding: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  return (
    <li className="home-found__row" data-step={row.step}>
      <span className="home-found__icon" aria-hidden="true">
        <AgentIcon
          agent={{ name: row.name, slug: row.id }}
          size={24}
          markAfterHomePaint
        />
      </span>
      <div className="home-found__main">
        <div className="home-found__title">
          <strong>{row.name}</strong>
          {isDefault && <Tag>Default for new chats</Tag>}
        </div>
        {row.step === 'signed-in' && row.allowanceEngine && scope ? (
          <AllowanceLeft row={row} scope={scope} />
        ) : row.detail ? (
          <p className="home-found__detail">{row.detail}</p>
        ) : null}
      </div>
      <div className="home-found__state">
        {row.step === 'signed-in' && (
          <StatusChip tone="positive">Signed in</StatusChip>
        )}
        {row.step === 'sign-in-not-checked' &&
          (onUse ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={onUse}
              aria-label={`Use ${row.name}`}
            >
              Use {row.name}
            </Button>
          ) : (
            <StatusChip tone="neutral">Sign-in not checked</StatusChip>
          ))}
        {row.step === 'off' && <StatusChip tone="neutral">Off</StatusChip>}
        {row.step === 'sign-in-needed' && row.signIn && (
          <Button
            size="sm"
            onClick={onSignIn}
            aria-label={`Sign in to ${row.name}`}
          >
            Sign in
          </Button>
        )}
        {row.step === 'add' &&
          (adding ? (
            <StatusChip tone="neutral">Adding…</StatusChip>
          ) : (
            <Button size="sm" onClick={onAdd} aria-label={`Add ${row.name}`}>
              Add
            </Button>
          ))}
      </div>
    </li>
  );
}

function useDefaultRow() {
  const id = useNewChatDefaultEngineId();
  return (row: FoundEngine) => row.step !== 'add' && row.id === id;
}

export function FoundEngineRows({
  found,
  installedHere,
}: {
  found: ReturnType<typeof useFoundEngines>;
  /** The engine this page just installed: choosing it was the Add. */
  installedHere?: string;
}) {
  const firstRun = useFirstRunStart();
  const { add, addNative, addingId, addError } = useAddFoundEngine(
    found.hostName,
    found.refetch,
    firstRun
      ? (id, name) =>
          firstRun.signIn({
            id,
            name,
            step: 'sign-in-needed',
            signIn: { kind: 'panel' },
          })
      : undefined,
  );
  const isDefault = useDefaultRow();
  const { rows } = found;
  const offerUse = firstRun && installedButNoneSignedIn(rows);
  const addFound = (row: FoundEngine) =>
    row.nativeEngineId &&
    addNative(row.nativeEngineId, row.name, () =>
      firstRun?.engineAdded(row.nativeEngineId ?? row.id, row.name),
    );
  const installed = rows.find(
    (row) => installedHere && row.nativeEngineId === installedHere,
  );
  const addInstalled = useEffectEvent(addFound);
  const installedId = installed?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for the engine that appeared.
  useEffect(() => {
    if (installed) addInstalled(installed);
  }, [installedId]);
  const beingAdded =
    rows.find(
      (row) =>
        addingId !== null &&
        addingId === (row.registryEntryId ?? row.nativeEngineId),
    ) ?? (addError ? undefined : installed);
  const adding = beingAdded?.step === 'add' ? beingAdded.name : undefined;
  const setAdding = firstRun?.setAdding;
  useEffect(() => {
    setAdding?.(adding);
    return () => setAdding?.(undefined);
  }, [adding, setAdding]);
  return (
    <>
      <ul className="home-found__list">
        {rows.map((row) => (
          <FoundEngineRow
            key={`${row.step === 'add' ? 'add' : 'connection'}:${row.id}`}
            row={row}
            isDefault={isDefault(row)}
            onSignIn={() => firstRun?.signIn(row)}
            // With nothing verified signed in, an engine Station cannot check
            // is offered as a way to start; otherwise the pill says so.
            onUse={offerUse ? () => firstRun.chooseEngine(row) : undefined}
            adding={row === beingAdded}
            onAdd={() => {
              if (row.nativeEngineId) return addFound(row);
              if (row.registryEntryId)
                add(row.registryEntryId, row.name, () =>
                  firstRun?.engineAdded(row.id, row.name),
                );
            }}
          />
        ))}
      </ul>
      {addError && <ErrorState variant="compact" title={addError} />}
    </>
  );
}

export function HomeChatDefault({ rows }: { rows: FoundEngine[] }) {
  const isDefault = useDefaultRow();
  const choice = useNewChatDefaultChoices();
  const [changingDefault, setChangingDefault] = useState(false);
  const sentence = useNewChatDefaultSentence();
  const changeDefault = useRef<HTMLButtonElement>(null);
  const sayDefault = sentence !== null && !rows.some(isDefault);
  return (
    <>
      {(sayDefault || choice.canChange) && (
        <div className="home-found__default">
          {sayDefault && (
            <span data-testid="home-found-default">
              <NewChatDefaultWords segments={sentence} />
            </span>
          )}
          {choice.canChange && (
            <Button
              variant="ghost"
              tone="link"
              ref={changeDefault}
              aria-expanded={changingDefault}
              onClick={() => setChangingDefault((open) => !open)}
            >
              Change default
            </Button>
          )}
        </div>
      )}
      {changingDefault && choice.canChange && (
        <div className="home-found__chooser">
          <NewChatDefaultChooser
            onClose={() => setChangingDefault(false)}
            restoreFocusTo={changeDefault}
          />
        </div>
      )}
    </>
  );
}
