export interface ACPConnectionDraft {
  id: string;
  name: string;
  command: string;
  args?: string | null;
  icon: string;
  cwd: string;
}
