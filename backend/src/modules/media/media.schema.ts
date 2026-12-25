import { z } from 'zod';

export const uploadScreenshotSchema = z.object({
  source_event_id: z.string().uuid(),
  authorized_session_id: z.string().uuid(),
  content_type: z.enum(['image/webp', 'image/jpeg', 'image/png']),
  image_base64: z.string().min(16).max(600_000),
  width: z.number().int().positive().max(4096),
  height: z.number().int().positive().max(4096),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
});
