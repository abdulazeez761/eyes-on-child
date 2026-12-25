import { z } from 'zod';

export const createProfileSchema = z.object({
  display_name: z.string().trim().min(1).max(120),
  birth_year: z.number().int().min(1995).max(2030).nullable().optional(),
});

export const updateProfileSchema = z.object({
  display_name: z.string().trim().min(1).max(120).optional(),
  birth_year: z.number().int().min(1995).max(2030).nullable().optional(),
});
