import { useState } from 'react';
import {
  SHARING_LABELS,
  type SharingCounts,
  type SharingDisclosure,
  UsageSharingIncluded,
} from '../../components/UsageSharingChoices';
import { useUiMessages } from '../../i18n/UiMessages';
import { SettingsPageRow as PageRow } from './SettingsPageRow';
import { settingsRow } from './settings-catalog';

export function UsageDisclosureRow({
  counts,
  disclosure,
}: {
  counts?: SharingCounts;
  disclosure?: SharingDisclosure;
}) {
  const text = useUiMessages();
  const [open, setOpen] = useState(false);
  return (
    <PageRow
      {...settingsRow('usage-disclosure')}
      description="Review the fields this Station reports for each usage sharing choice."
    >
      <details
        className="usage-telemetry-disclosure__inventory"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>View included fields</summary>
        {open && (
          <>
            {counts && (
              <UsageSharingIncluded
                counts={counts}
                heading={text(SHARING_LABELS.lite)}
              />
            )}
            {disclosure && (
              <UsageSharingIncluded
                data={disclosure}
                heading="Detailed usage"
                confirmation="none"
              />
            )}
            {!counts && !disclosure && (
              <p role="status">
                This Station did not report the usage sharing fields.
              </p>
            )}
          </>
        )}
      </details>
    </PageRow>
  );
}
