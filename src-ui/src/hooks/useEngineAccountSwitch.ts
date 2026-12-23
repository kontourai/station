import { useApplyCredentialProfileMutation } from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useState } from 'react';
import { useEngineRecovery } from './useEngineRecovery';

/** Both the engine and its subscription ask before a potentially billable turn. */
export function useEngineAccountSwitch(id: string) {
  const { scope, recovery } = useEngineRecovery(id);
  const accounts = useEngineAccountsQuery(
    id,
    scope ?? { apiBase: '', authorityKey: '' },
    !!scope,
  );
  const apply = useApplyCredentialProfileMutation({ requestScope: scope });
  const [choice, setChoice] = useState<{
    id: string;
    ref: string;
    apiBase: string;
    authorityKey: string;
  }>();
  const known =
    scope && !accounts.isError ? (accounts.data?.accounts ?? []) : [];
  const active = accounts.data?.activeProfileRef;
  const canSwitch =
    !!scope &&
    !accounts.isError &&
    !recovery.isError &&
    !recovery.data?.application?.pendingProfileRef &&
    recovery.data?.application?.capability === 'restart_resume';
  const selected =
    canSwitch &&
    choice?.id === id &&
    choice.apiBase === scope.apiBase &&
    choice.authorityKey === scope.authorityKey
      ? known.find(
          (item) =>
            item.ref === choice.ref &&
            item.ref !== active &&
            item.authState === 'authenticated',
        )
      : undefined;
  // A closed confirmation must stay closed when access returns.
  if (choice && !selected) setChoice(undefined);
  const choose = (ref: string | null) =>
    setChoice(
      scope && ref
        ? { id, ref, apiBase: scope.apiBase, authorityKey: scope.authorityKey }
        : undefined,
    );
  const confirm = () => {
    setChoice(undefined);
    if (!scope?.isCurrent() || !selected?.ref || apply.isPending) return;
    apply.mutate(
      { id, ref: selected.ref, confirmed: true },
      {
        onSuccess: () => {
          if (scope.isCurrent()) void accounts.refetch();
        },
      },
    );
  };
  return {
    scope,
    accounts,
    known,
    active,
    recovery,
    canSwitch,
    apply,
    selected,
    choose,
    confirm,
  };
}
