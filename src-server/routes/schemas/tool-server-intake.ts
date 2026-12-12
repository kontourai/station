import {
  isSafeToolServerCredentialKey,
  isSafeToolServerId,
} from '@kontourai/station-contracts/tool';
import { z } from 'zod';

export const reviewKey = z.string().regex(/^[0-9a-f]{64}$/);
export const reviewedDefinition = z
  .object({
    id: z.string().max(128).refine(isSafeToolServerId),
    displayName: z.string().trim().min(1).max(120),
    transport: z.enum(['stdio', 'sse', 'streamable-http']),
    command: z.string().max(1024).optional(),
    args: z.array(z.string().max(2048)).max(128).optional(),
    endpoint: z.string().max(2048).optional(),
    enabled: z.boolean().optional(),
    secureArgumentNames: z
      .array(z.string().refine(isSafeToolServerCredentialKey))
      .max(128)
      .optional(),
  })
  .strict();
export const reviewedEnvironment = z
  .object({
    executionReview: reviewKey,
    launch: z
      .object({
        command: reviewedDefinition.shape.command.unwrap(),
        args: reviewedDefinition.shape.args.unwrap(),
      })
      .strict()
      .optional(),
    values: z
      .record(
        z.string().refine(isSafeToolServerCredentialKey),
        z.string().min(1).max(16384),
      )
      .default({}),
    moveArguments: z
      .array(
        z
          .object({
            index: z.number().int().nonnegative(),
            name: z.string().refine(isSafeToolServerCredentialKey),
          })
          .strict(),
      )
      .min(1)
      .max(128)
      .optional(),
    removeKeys: z
      .array(z.string().refine(isSafeToolServerCredentialKey))
      .max(128)
      .optional(),
  })
  .strict()
  .refine(
    ({ moveArguments, launch, values, removeKeys }) =>
      !moveArguments ||
      (!launch && Object.keys(values).length === 0 && !removeKeys?.length),
  );
