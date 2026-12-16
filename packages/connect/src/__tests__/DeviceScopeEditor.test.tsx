/** @vitest-environment jsdom */

import {
  PAIRING_SCOPE_ENGINE_LOGIN,
  PAIRING_SCOPE_GRANT_PATHS,
  PAIRING_SCOPE_TELEMETRY_MANAGE,
  PAIRING_SCOPES,
  type PairingScope,
} from '@kontourai/station-contracts/environment-security';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import {
  COLLABORATOR_MANAGEMENT_CHOICE,
  closestBasePreset,
  DeviceScopeEditor,
  scopeChoiceTokens,
} from '../react/connection-manager-modal/DeviceScopeEditor';

/**
 * station#3816. A device's access was fixed at pairing time — the only
 * mutation was revoking the whole device, so narrowing meant unpairing and
 * starting over.
 *
 * The model these pin: the base ladder is ORCHESTRATION access (with a real
 * "none" rung), and everything that composes freely with it — fleet
 * inference, home transfer, and the operator-promotion grants (pairing
 * approval, consent, engine sign-in) — is a capability. An
 * earlier version modelled inference as a base rung, which made valid MIXED
 * scopes unrepresentable and silently dropped tokens on Apply.
 */

function openEditor(
  currentScope: string,
  onApply = vi.fn(),
  accountBound = false,
) {
  render(
    <DeviceScopeEditor
      deviceName="Phone"
      currentScope={currentScope}
      busy={false}
      accountBound={accountBound}
      onApply={onApply}
      onCancel={vi.fn()}
    />,
  );
  return onApply;
}

const apply = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

test('companion management is an explicit elevated choice applied against the captured device grant', () => {
  const onApply = openEditor('orchestration:read');
  const control = screen.getByRole('checkbox', {
    name: /Manage telemetry companion/,
  });
  expect(control).toHaveProperty('checked', false);
  fireEvent.click(control);
  expect(onApply).not.toHaveBeenCalled();
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', PAIRING_SCOPE_TELEMETRY_MANAGE],
    'orchestration:read',
  );
});

test('initialises from the device’s CURRENT scope, base and capabilities alike', () => {
  openEditor(
    'orchestration:read orchestration:operate terminal:operate consent:decide',
  );
  expect(
    (screen.getByRole('radio', { name: /Standard/ }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(
    (
      screen.getByRole('checkbox', {
        name: /Decide consent requests/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    (
      screen.getByRole('checkbox', {
        name: /Approve pairing requests/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
});

test('narrowing to read-only applies exactly the read-only tokens, with the scope it was opened against', () => {
  const onApply = openEditor(
    'orchestration:read orchestration:operate terminal:operate',
  );
  fireEvent.click(screen.getByRole('radio', { name: /Read-only/ }));
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read'],
    'orchestration:read orchestration:operate terminal:operate',
  );
});

test('an intervening scope refresh cannot replace the editor’s captured compare-and-swap value', () => {
  const onApply = vi.fn();
  const openedScope =
    'orchestration:read orchestration:operate terminal:operate';
  const props = {
    deviceName: 'Browser',
    busy: false,
    accountBound: true,
    onApply,
    onCancel: vi.fn(),
  };
  const { rerender } = render(
    <DeviceScopeEditor {...props} currentScope={openedScope} />,
  );
  fireEvent.click(
    screen.getByRole('radio', { name: /Participate in shared Projects/ }),
  );
  rerender(<DeviceScopeEditor {...props} currentScope="orchestration:read" />);
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate'],
    openedScope,
  );
});

test('a MIXED inference scope survives an unrelated edit (review MEDIUM)', () => {
  // `orchestration:read inference:invoke` is a scope the server accepts.
  // Modelling inference as a base rung made this initialise as Read-only and
  // drop inference on Apply — a capability lost to an edit that never
  // mentioned it.
  const onApply = openEditor('orchestration:read inference:invoke');
  expect(
    (
      screen.getByRole('checkbox', {
        name: /Fleet inference/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate', 'inference:invoke'],
    'orchestration:read inference:invoke',
  );
});

test('a home-transfer scope survives an unrelated orchestration edit', () => {
  const onApply = openEditor('orchestration:read home:transfer');
  expect(
    (
      screen.getByRole('checkbox', {
        name: /Home transfer/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);

  fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate', 'home:transfer'],
    'orchestration:read home:transfer',
  );
});

test.each([
  ['home:control', /Home control/],
  ['access:devices', /Manage device access/],
] as const)(
  'an operator-promoted %s scope survives an unrelated edit',
  (token, label) => {
    const onApply = openEditor(`orchestration:read ${token}`);
    expect(
      (
        screen.getByRole('checkbox', {
          name: label,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
    apply();
    expect(onApply).toHaveBeenCalledWith(
      ['orchestration:read', 'orchestration:operate', token],
      `orchestration:read ${token}`,
    );
  },
);

test('a pure fleet-inference device holds no orchestration access, and keeps it that way', () => {
  const onApply = openEditor('inference:invoke');
  expect(
    (screen.getByRole('radio', { name: /No work access/ }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['inference:invoke'],
    'inference:invoke',
  );
});

test('promotion is a deliberate switch on top of the base', () => {
  const onApply = openEditor('orchestration:read');
  fireEvent.click(
    screen.getByRole('checkbox', { name: /Decide consent requests/ }),
  );
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'consent:decide'],
    'orchestration:read',
  );
});

test('an empty selection cannot be applied — revoking is the control for no access', () => {
  openEditor('orchestration:read');
  fireEvent.click(screen.getByRole('radio', { name: /No work access/ }));
  expect(
    (screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

test('a personal base edit preserves inherited access without offering it as a new grant', () => {
  const scope =
    'orchestration:read orchestration:operate terminal:operate access:manage';
  const onApply = openEditor(scope);
  fireEvent.click(screen.getByRole('radio', { name: /^Read-only/ }));
  expect(screen.queryByText(/no way to grant it back/)).toBeNull();
  expect(screen.queryByRole('checkbox', { name: /^Manage access/ })).toBeNull();
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'access:manage'],
    scope,
  );
});

test('replacing inherited access with participation warns about the permanent loss', () => {
  const scope =
    'orchestration:read orchestration:operate terminal:operate access:manage';
  const onApply = openEditor(scope, vi.fn(), true);
  expect(screen.queryByText(/no way to grant it back/)).toBeNull();
  fireEvent.click(
    screen.getByRole('radio', { name: /Participate in shared Projects/ }),
  );
  // "device management access" was wrong — a paired device is refused the
  // pairing family regardless. The notice must name the surfaces the token
  // really gates, or it asks for a decision the reader cannot make.
  expect(screen.getByText(/telemetry disclosure/)).toBeTruthy();
  expect(screen.getByText(/credential recovery/)).toBeTruthy();
  expect(screen.getByText(/there is no way to grant it back/)).toBeTruthy();
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate'],
    scope,
  );
});

test('a device without access:manage sees no such notice', () => {
  openEditor('orchestration:read');
  expect(screen.queryByText(/no way to grant it back/)).toBeNull();
});

test('the derivations agree with the contracts vocabulary', () => {
  expect(closestBasePreset('orchestration:read')).toBe('read-only');
  expect(closestBasePreset('orchestration:read orchestration:operate')).toBe(
    'delegation',
  );
  expect(
    closestBasePreset(
      'orchestration:read orchestration:operate terminal:operate',
    ),
  ).toBe('standard');
  // No orchestration access, and an unparseable legacy scope, both resolve
  // to the none rung — never the widest, which would make the first Apply a
  // silent widening.
  expect(closestBasePreset('inference:invoke')).toBeNull();
  expect(closestBasePreset('home:transfer')).toBeNull();
  expect(closestBasePreset('legacy-unparseable')).toBeNull();

  expect(scopeChoiceTokens('delegation', new Set(['access:approve']))).toEqual([
    'orchestration:read',
    'orchestration:operate',
    'access:approve',
  ]);
  expect(scopeChoiceTokens(null, new Set())).toEqual([]);
  expect(scopeChoiceTokens(null, new Set(['home:transfer']))).toEqual([
    'home:transfer',
  ]);
});

test.each([
  { token: 'engine:login', label: /Start engine sign-in/ },
  { token: 'relay:manage', label: /Manage remote access/ },
  { token: 'terminal:observe', label: /Watch terminals/ },
] satisfies ReadonlyArray<{ token: PairingScope; label: RegExp }>)(
  'an operator can grant $token, and it is marked elevated',
  ({ token, label }) => {
    const standard =
      'orchestration:read orchestration:operate terminal:operate';
    const onApply = openEditor(standard);
    const toggle = screen.getByRole('checkbox', {
      name: label,
    }) as HTMLInputElement;

    expect(toggle.checked).toBe(false);
    expect(toggle.closest('label')?.textContent).toContain('Elevated');

    fireEvent.click(toggle);
    apply();

    expect(onApply).toHaveBeenCalledWith(
      [
        'orchestration:read',
        'orchestration:operate',
        'terminal:operate',
        token,
      ],
      standard,
    );
  },
);

test('personal devices can delegate without being offered guest participation', () => {
  const onApply = openEditor('orchestration:read');
  expect(
    screen.getByRole('radio', { name: /Participate in shared Projects/ }),
  ).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate'],
    'orchestration:read',
  );
});

test('a stored read+operate scope still initialises as Delegation, not the collaborator choice', () => {
  openEditor('orchestration:read orchestration:operate');
  expect(
    (screen.getByRole('radio', { name: /^Delegation/ }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(
    (
      screen.getByRole('radio', {
        name: /Participate in shared Projects/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
});

test('the collaborator choice resolves to exactly the delegation tokens', () => {
  expect(scopeChoiceTokens(COLLABORATOR_MANAGEMENT_CHOICE, new Set())).toEqual([
    'orchestration:read',
    'orchestration:operate',
  ]);
  expect(
    scopeChoiceTokens(COLLABORATOR_MANAGEMENT_CHOICE, new Set()).length,
  ).toBe(2);
  // Even previously ticked capabilities take no effect: the choice claims
  // exactly read+operate, so the derivation enforces it rather than
  // silently retaining extra privileges.
  expect(
    scopeChoiceTokens(
      COLLABORATOR_MANAGEMENT_CHOICE,
      new Set<PairingScope>([
        PAIRING_SCOPE_ENGINE_LOGIN,
        'inference:invoke' as PairingScope,
      ]),
    ),
  ).toEqual(['orchestration:read', 'orchestration:operate']);
});

test('selecting collaborator management from a broader grant narrows visibly, with CAS', () => {
  const standard =
    'orchestration:read orchestration:operate terminal:operate engine:login';
  const onApply = openEditor(standard, vi.fn(), true);
  expect(
    (
      screen.getByRole('checkbox', {
        name: /Start engine sign-in/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);

  fireEvent.click(
    screen.getByRole('radio', { name: /Participate in shared Projects/ }),
  );

  // The previously ticked capability is cleared, not silently kept, and
  // the group disables while the narrow choice is selected.
  const toggle = screen.getByRole('checkbox', {
    name: /Start engine sign-in/,
  }) as HTMLInputElement;
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(true);
  expect(
    screen.getByText(/Participation removes extra permissions/),
  ).toBeTruthy();
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate'],
    standard,
  );
});

test('a guest can participate without being offered a terminal upgrade', () => {
  const onApply = openEditor('orchestration:read', vi.fn(), true);
  expect(screen.getAllByRole('radio')).toHaveLength(2);
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));
  expect(screen.getByRole('radio', { name: /^Read-only/ })).toHaveProperty(
    'checked',
    true,
  );
  expect(
    screen.getByRole('checkbox', { name: /Manage remote access/ }),
  ).toBeTruthy();
  expect(screen.queryByRole('radio', { name: /^Standard/ })).toBeNull();
  expect(
    screen.queryByRole('checkbox', { name: /Watch terminals/ }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole('radio', { name: /Participate in shared Projects/ }),
  );
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate'],
    'orchestration:read',
  );
});

test('an existing Standard guest grant remains visible and can be narrowed', () => {
  const scope = 'orchestration:read orchestration:operate terminal:operate';
  const onApply = openEditor(scope, vi.fn(), true);
  expect(
    screen.getByRole('radio', { name: /^Standard.*guest accounts can’t use/ }),
  ).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: /^Read-only/ }));
  apply();
  expect(onApply).toHaveBeenCalledWith(['orchestration:read'], scope);
});

test('switching back from participation keeps existing guest permissions editable', () => {
  const scope = 'orchestration:read terminal:observe relay:manage';
  const onApply = openEditor(scope, vi.fn(), true);
  const watch = screen.getByRole('checkbox', { name: /Watch terminals/ });
  expect(watch).toHaveProperty('checked', true);
  fireEvent.click(
    screen.getByRole('radio', { name: /Participate in shared Projects/ }),
  );
  expect(watch).toHaveProperty('checked', false);
  fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
  expect(watch).toHaveProperty('checked', true);
  fireEvent.click(watch);
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate', 'relay:manage'],
    scope,
  );
});

test('an account-bound exact read+operate grant reopens as the collaborator choice', () => {
  openEditor('orchestration:read orchestration:operate', vi.fn(), true);
  expect(
    (
      screen.getByRole('radio', {
        name: /Participate in shared Projects/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(screen.getAllByRole('radio')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));
  expect(
    (screen.getByRole('radio', { name: /^Delegation/ }) as HTMLInputElement)
      .checked,
  ).toBe(false);
});

test('an account-bound grant with extras still opens as Delegation, extras intact', () => {
  // The collaborator choice means exactly read+operate; a bound device
  // carrying more must not reopen as that choice, or Apply would silently
  // narrow it. Delegation keeps the capabilities ticked instead.
  const onApply = openEditor(
    'orchestration:read orchestration:operate inference:invoke',
    vi.fn(),
    true,
  );
  expect(
    (screen.getByRole('radio', { name: /^Delegation/ }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(
    (
      screen.getByRole('checkbox', {
        name: /Fleet inference/,
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  apply();
  expect(onApply).toHaveBeenCalledWith(
    ['orchestration:read', 'orchestration:operate', 'inference:invoke'],
    'orchestration:read orchestration:operate inference:invoke',
  );
});

test.each([
  { token: 'engine:login', label: /Start engine sign-in/ },
  { token: 'relay:manage', label: /Manage remote access/ },
  { token: 'terminal:observe', label: /Watch terminals/ },
] satisfies ReadonlyArray<{ token: PairingScope; label: RegExp }>)(
  'an existing $token grant survives an unrelated base edit',
  ({ token, label }) => {
    const currentScope = `orchestration:read orchestration:operate terminal:operate ${token}`;
    const onApply = openEditor(currentScope);
    expect(
      (
        screen.getByRole('checkbox', {
          name: label,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
    apply();

    expect(onApply).toHaveBeenCalledWith(
      ['orchestration:read', 'orchestration:operate', token],
      currentScope,
    );
  },
);

/*
 * The editor offers operator-promotion grants from a hand-written list, and the
 * contracts vocabulary grows independently of it. When `engine:login` joined
 * the contracts with `operator-promotion` as its only grant path, this editor
 * silently could not grant it and no test noticed, so the capability was
 * unreachable from the product. Compared as sets through the editor's own
 * selection derivation, so a token missing from the list is a failure here.
 */
test('every operator-promotion token in the contracts is offered by the editor', () => {
  const promotionTokens = PAIRING_SCOPES.filter((token) =>
    PAIRING_SCOPE_GRANT_PATHS[token].includes('operator-promotion'),
  );
  expect(promotionTokens.length).toBeGreaterThan(0);

  const offered = scopeChoiceTokens(null, new Set(promotionTokens));

  expect([...offered].sort()).toEqual([...promotionTokens].sort());
});
