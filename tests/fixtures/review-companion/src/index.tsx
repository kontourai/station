import { type LayoutComponent, useNavigation } from '@kontourai/station-sdk';

function Checklist() {
  const { isDockOpen } = useNavigation();
  return (
    <section aria-label="Review checklist">
      <h2>Before asking for help</h2>
      <ol>
        <li>Check when the wait was recorded.</li>
        <li>Open the Task to confirm what changed.</li>
      </ol>
      <p>Chat dock {isDockOpen ? 'open' : 'closed'}</p>
    </section>
  );
}

export const components = { 'review-checklist': Checklist } satisfies Record<
  string,
  LayoutComponent
>;
export default Checklist;
