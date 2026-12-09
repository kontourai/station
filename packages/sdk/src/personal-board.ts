import {
  PERSONAL_BOARD_SURFACE,
  type PersonalBoardValidationIssue,
} from '@kontourai/station-contracts/personal-board';
import { z } from 'zod/v3';

const surface = PERSONAL_BOARD_SURFACE;
const stationPath = surface.link.stationPath;
export const personalBoardSlugSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .refine((value) => !value.includes('..'), 'Use a safe path segment');
const projectSlug = personalBoardSlugSchema.optional();
const limit = z
  .number()
  .int()
  .min(surface.itemsPerSection.min)
  .max(surface.itemsPerSection.max);
const sectionBase = {
  id: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().trim().min(1).max(120),
  width: z.enum(surface.widths),
};
const href = z
  .string()
  .max(surface.link.maxLength)
  .refine((value) => {
    if (
      value.startsWith(stationPath.prefix) &&
      !value.startsWith(stationPath.forbiddenPrefix) &&
      !Array.from(value).some(
        (character) =>
          character === stationPath.forbiddenCharacter ||
          character.charCodeAt(0) <= stationPath.maxForbiddenAsciiCode,
      )
    )
      return true;
    try {
      const { protocol } = new URL(value);
      return surface.link.protocols.some((allowed) => allowed === protocol);
    } catch {
      return false;
    }
  }, 'Use an internal Station path or an http/https URL');

export const personalBoardDefinitionSchema = z
  .object({
    version: z.literal(surface.version),
    name: z.string().trim().min(1).max(120),
    description: z.string().max(1000),
    sections: z
      .array(
        z.discriminatedUnion('kind', [
          z
            .object({
              ...sectionBase,
              kind: z.literal(surface.sectionKinds.tasks),
              projectSlug,
              includeCompleted: z.boolean().optional(),
              limit,
            })
            .strict(),
          z
            .object({
              ...sectionBase,
              kind: z.literal(surface.sectionKinds.attention),
              projectSlug,
              limit,
            })
            .strict(),
          z
            .object({
              ...sectionBase,
              kind: z.literal(surface.sectionKinds.recentWork),
              projectSlug,
              limit,
            })
            .strict(),
          z
            .object({
              ...sectionBase,
              kind: z.literal(surface.sectionKinds.projects),
              limit,
            })
            .strict(),
          z
            .object({
              ...sectionBase,
              kind: z.literal(surface.sectionKinds.note),
              body: z.string().max(12000),
            })
            .strict(),
          z
            .object({
              ...sectionBase,
              kind: z.literal(surface.sectionKinds.links),
              links: z
                .array(
                  z
                    .object({ label: z.string().trim().min(1).max(120), href })
                    .strict(),
                )
                .max(surface.maxLinksPerSection),
            })
            .strict(),
        ]),
      )
      .max(surface.maxSections),
  })
  .strict()
  .superRefine((board, ctx) => {
    if (
      new Set(board.sections.map((section) => section.id)).size !==
      board.sections.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sections'],
        message: 'Section IDs must be unique',
      });
    }
  });

export function inspectPersonalBoardDefinition(value: unknown): {
  definition: z.infer<typeof personalBoardDefinitionSchema> | null;
  issues: PersonalBoardValidationIssue[];
} {
  const parsed = personalBoardDefinitionSchema.safeParse(value);
  return parsed.success
    ? { definition: parsed.data, issues: [] }
    : {
        definition: null,
        issues: parsed.error.issues.map(({ path, message }) => ({
          path,
          message,
        })),
      };
}

export const personalBoardProposalSchema = z
  .object({
    revision: z.string().length(64).nullable(),
    definition: personalBoardDefinitionSchema,
  })
  .strict();
export const personalBoardSaveSchema = personalBoardProposalSchema.extend({
  revision: z.string().length(64),
});
export const personalBoardDismissSchema = z
  .object({ revision: z.string().length(64) })
  .strict();
