import type { LayoutReadView } from './layout.js';

export const PERSONAL_BOARD_SURFACE = {
  version: 1,
  sectionKinds: {
    tasks: 'tasks',
    attention: 'attention',
    recentWork: 'recent-work',
    projects: 'projects',
    note: 'note',
    links: 'links',
  },
  widths: ['half', 'full'],
  maxSections: 24,
  itemsPerSection: { min: 1, max: 30 },
  maxLinksPerSection: 30,
  link: {
    maxLength: 2048,
    protocols: ['https:', 'http:'],
    stationPath: {
      prefix: '/',
      forbiddenPrefix: '//',
      forbiddenCharacter: '\\',
      maxForbiddenAsciiCode: 32,
    },
  },
} as const;

const kinds = PERSONAL_BOARD_SURFACE.sectionKinds;

export type PersonalBoardSection = {
  id: string;
  title: string;
  width: (typeof PERSONAL_BOARD_SURFACE.widths)[number];
} & (
  | {
      kind: typeof kinds.tasks;
      projectSlug?: string;
      includeCompleted?: boolean;
      limit: number;
    }
  | { kind: typeof kinds.attention; projectSlug?: string; limit: number }
  | { kind: typeof kinds.recentWork; projectSlug?: string; limit: number }
  | { kind: typeof kinds.projects; limit: number }
  | { kind: typeof kinds.note; body: string }
  | { kind: typeof kinds.links; links: { label: string; href: string }[] }
);

export interface PersonalBoardDefinition {
  version: typeof PERSONAL_BOARD_SURFACE.version;
  name: string;
  description: string;
  sections: PersonalBoardSection[];
}

export interface PersonalBoardDocument {
  layout: LayoutReadView;
  /** Opaque precondition over the entire saved Layout, including pending proposals. */
  revision: string;
  definition: PersonalBoardDefinition | null;
  proposal: PersonalBoardDefinition | null;
  /** Present on a read that requested surface inspection. */
  inspection?: PersonalBoardInspection;
}

export interface PersonalBoardValidationIssue {
  path: (string | number)[];
  message: string;
}

export interface PersonalBoardInspection {
  surface: typeof PERSONAL_BOARD_SURFACE;
  revisionStatus: 'not-requested' | 'current' | 'stale';
  issues: {
    definition: PersonalBoardValidationIssue[];
    proposal: PersonalBoardValidationIssue[];
  };
}

export interface PersonalBoardProposalInput {
  /** Null creates a new Board; an existing Board requires its current revision. */
  revision: string | null;
  definition: PersonalBoardDefinition;
}

export interface PersonalBoardSaveInput {
  revision: string;
  definition: PersonalBoardDefinition;
}
