import { PeopleSection } from '../settings/PeopleSection';

/**
 * People, as it is in Settings today, moved onto the Station page: a person's
 * role caps what every device tied to them may do.
 */
export function StationPeople() {
  return <PeopleSection embedded showReadRefusal />;
}
