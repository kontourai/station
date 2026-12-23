const key = (namespace: string) => `station.inbox-project.v1:${namespace}`;

/** The Project this person last chose here, on this device. */
export function readRememberedProject(namespace: string | undefined): string {
  if (!namespace) return '';
  try {
    return localStorage.getItem(key(namespace)) ?? '';
  } catch {
    return '';
  }
}

export function rememberProject(
  namespace: string | undefined,
  project: string,
): void {
  if (!namespace) return;
  try {
    if (project) localStorage.setItem(key(namespace), project);
    else localStorage.removeItem(key(namespace));
  } catch {
    // The choice still holds for as long as the page is open.
  }
}
