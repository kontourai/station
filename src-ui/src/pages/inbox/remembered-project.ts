export const ALL_PROJECTS = '';
export const NO_PROJECT = 'none';

type Projects = readonly { slug: string }[];

const key = (namespace: string) => `station.inbox-project.v1:${namespace}`;

/** Links and old Inbox rows can name Projects outside the current list. */
function knownProject(value: string | null, projects: Projects) {
  if (!value) return;
  if (value === NO_PROJECT) return NO_PROJECT;
  return projects.find(({ slug }) => slug === value)?.slug;
}

/** The Project this person last chose here, on this device. */
export function readRememberedProject(
  namespace: string | undefined,
  projects: Projects,
): string {
  if (!namespace) return ALL_PROJECTS;
  try {
    return (
      knownProject(localStorage.getItem(key(namespace)), projects) ??
      ALL_PROJECTS
    );
  } catch {
    return ALL_PROJECTS;
  }
}

export function rememberProject(
  namespace: string | undefined,
  project: string,
  projects: Projects,
): void {
  if (!namespace) return;
  try {
    if (project === ALL_PROJECTS) {
      localStorage.removeItem(key(namespace));
      return;
    }
    const slug = knownProject(project, projects);
    if (slug) localStorage.setItem(key(namespace), slug);
  } catch {
    // The choice still holds for as long as the page is open.
  }
}
