import { useApplyCredentialProfileMutation } from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useState } from 'react';
import { useEngineRecovery } from './useEngineRecovery';
import { useSettledWrite } from './useSettledWrite';

/** Both the engine and its subscription ask before a potentially billable turn. */
export function useEngineAccountSwitch(id: string) {
  const { scope, recovery } = useEngineRecovery(id);
  const accounts = useEngineAccountsQuery(
    id,
    scope ?? { apiBase: '', authorityKey: '' },
    !!scope,
  );
  const application = useApplyCredentialProfileMutation({
    requestScope: scope,
  });
  const [choice, setChoice] = useState<{
    id: string;
    ref: string;
    apiBase: string;
    authorityKey: string;
  }>();
  // Each try sends a message that can cost money, so it is only looked up.
  const write = useSettledWrite({
    write: (input: { ref: string; label: string; from?: string | null }) =>
      application.mutateAsync({ id, ref: input.ref, confirmed: true }),
    isCurrent: () => scope?.isCurrent() ?? false,
    readBack: async ({ ref, from }) => {
      const now = await recovery.refetch();
      const application = now.data?.application;
      if (now.isError || !application) return 'unknown';
      if (application.activeProfileRef === ref) return 'applied';
      if (application.pendingProfileRef) return 'absent';
      return application.activeProfileRef === from ? 'not-applied' : 'absent';
    },
    what: ({ label }) => `The account ${label}`,
    verb: 'switched to',
    onSaved: () => {
      if (scope?.isCurrent()) void accounts.refetch();
    },
  });
  const apply = {
    state: write.state,
    isPending: write.pending,
    ref: application.variables?.ref,
  };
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
    void write.run({
      ref: selected.ref,
      label: selected.label,
      from: recovery.data?.application?.activeProfileRef,
    });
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
