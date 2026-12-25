import { z } from 'zod';

export const usageSummaryQuerySchema = z.object({
  device_id: z.string().uuid().optional(),
  profile_id: z.string().uuid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days: z.coerce.number().int().min(1).max(30).default(7),
});
