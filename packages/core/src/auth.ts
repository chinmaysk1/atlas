import { z } from 'zod';

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'At least 3 characters')
  .max(32, 'At most 32 characters')
  .regex(/^[A-Za-z0-9._-]+$/, 'Letters, numbers, dots, dashes and underscores only');

export const passwordSchema = z
  .string()
  .min(10, 'At least 10 characters')
  .max(200, 'At most 200 characters');

export const setupInput = z.object({
  setupCode: z.string().trim().min(1, 'Enter the setup code'),
  username: usernameSchema,
  password: passwordSchema,
});

export const loginInput = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200),
});

export type SetupInput = z.infer<typeof setupInput>;
export type LoginInput = z.infer<typeof loginInput>;

export interface MeResponse {
  setupRequired: boolean;
  user: { id: string; username: string } | null;
  csrfToken: string | null;
}
