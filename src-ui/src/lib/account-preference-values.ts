import {
  type AccountPreferences,
  type AccountPreferencesPatch,
  applyCustomizePinOp,
  type ChatSendMode,
  INTERACTIVE_APPROVAL_ENGINES,
  type InteractiveApprovalEngine,
} from '@kontourai/station-contracts/account-preferences';
import { mergeInterruptionChoices } from '@kontourai/station-contracts/interruptions';

export const DEFAULT_CHAT_SEND_MODE: ChatSendMode = 'queue';

export function interactiveApprovalEngine(
  engine?: string | null,
): InteractiveApprovalEngine | undefined {
  return INTERACTIVE_APPROVAL_ENGINES.find((candidate) => candidate === engine);
}

export function personalApprovalMode(
  values?: AccountPreferences,
  engine?: string | null,
) {
  const override = interactiveApprovalEngine(engine);
  return (
    (override ? values?.interactiveApprovalModes?.[override] : undefined) ??
    values?.interactiveApprovalDefault
  );
}

export function applyAccountPreferencePatch(
  current: AccountPreferences,
  patch: AccountPreferencesPatch,
  onlyMissing = false,
): AccountPreferences {
  const values = { ...current };
  for (const key of Object.keys(patch) as (keyof AccountPreferencesPatch)[]) {
    if (onlyMissing && Object.hasOwn(current, key)) continue;
    if (key === 'customizePinOp') {
      // The same change the server makes to the list it holds. Where the list
      // is absent the Station stores no pins, and nothing is projected.
      if (patch.customizePinOp && values.customizePins)
        values.customizePins =
          applyCustomizePinOp(values.customizePins, patch.customizePinOp) ??
          values.customizePins;
    } else if (
      patch[key] === null ||
      (key === 'chatDefaultSendMode' && patch[key] === DEFAULT_CHAT_SEND_MODE)
    )
      delete values[key];
    else if (
      key === 'interactiveApprovalModes' &&
      patch.interactiveApprovalModes
    ) {
      const modes = { ...values.interactiveApprovalModes };
      for (const engine of INTERACTIVE_APPROVAL_ENGINES) {
        const pick = patch.interactiveApprovalModes[engine];
        if (pick === null) delete modes[engine];
        else if (pick !== undefined) modes[engine] = pick;
      }
      values.interactiveApprovalModes = modes;
    } else if (key === 'interruptions' && patch.interruptions) {
      const choices = mergeInterruptionChoices(
        values.interruptions,
        patch.interruptions,
      );
      if (Object.keys(choices).length) values.interruptions = choices;
      else delete values.interruptions;
    } else Object.assign(values, { [key]: patch[key] });
  }
  return values;
}
