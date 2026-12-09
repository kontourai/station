export function isProjectShared(project: {
  kind?: unknown;
  sharingEnabled?: boolean;
}): boolean {
  return project.kind === 'member-project' || project.sharingEnabled === true;
}
