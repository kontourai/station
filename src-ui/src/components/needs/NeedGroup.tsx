import { type ComponentProps, useState } from 'react';
import { NeedRow } from './NeedRow';
import type { Need } from './needs-model';

/**
 * Several waiting things in one row, which its button unfolds in place. The
 * unfolded ones are rows of the same list, each with its own button.
 */
export function NeedGroup({
  need,
  members,
  factsOf,
  ...row
}: Omit<ComponentProps<typeof NeedRow>, 'expanded' | 'facts' | 'member'> & {
  members: readonly Need[];
  factsOf: (need: Need) => ComponentProps<typeof NeedRow>['facts'];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <NeedRow
        need={{ ...need, action: open ? 'Hide' : 'Show' }}
        now={row.now}
        expanded={open}
        onOpen={() => setOpen(!open)}
      />
      {open &&
        members.map((member) => (
          <NeedRow
            key={member.key}
            {...row}
            need={member}
            facts={factsOf(member)}
            member
          />
        ))}
    </>
  );
}
