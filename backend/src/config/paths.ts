import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Stable path to the `backend/` root directory regardless of `process.cwd()`.
 * Works both under `tsx` (`src/config/paths.ts`) and compiled `dist/config/paths.js`.
 */
export const BACKEND_ROOT = path.resolve(THIS_DIR, '..', '..');

export function resolveBackendPath(targetPath: string): string {
  return path.isAbsolute(targetPath) ? targetPath : path.resolve(BACKEND_ROOT, targetPath);
}
