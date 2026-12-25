import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REQUIRED_TABLES = [
  'users',
  'child_profiles',
  'devices',
  'device_permissions',
  'app_usage',
  'installed_apps',
  'events',
  'moderation_results',
  'alerts',
  'notification_logs',
  'refresh_tokens',
  'pairing_codes',
  'audit_logs',
];

describe('PostgreSQL 001_initial_schema.sql', () => {
  it('defines all required tables, constraints, and indexes', async () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const sqlPath = path.join(dir, '..', 'src', 'database', 'migrations', '001_initial_schema.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');

    for (const table of REQUIRED_TABLES) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`, 'i'));
    }

    expect(sql).toContain('event_id UUID NOT NULL UNIQUE');
    expect(sql).toContain('UNIQUE (device_id, package_name, usage_date)');
    expect(sql).toContain('UNIQUE (device_id, permission_name)');
    expect(sql).toContain('ON DELETE CASCADE');
    expect(sql).toContain('client_risk_score');
  });
});
