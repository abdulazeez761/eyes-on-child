# Database Schema — PostgreSQL 16

Source DDL: [001_initial_schema.sql](../backend/src/database/migrations/001_initial_schema.sql)

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ child_profiles : "owns"
    users ||--o{ devices : "owns"
    users ||--o{ refresh_tokens : "issues"
    users ||--o{ pairing_codes : "generates"
    users ||--o{ alerts : "receives"
    users ||--o{ audit_logs : "records"

    child_profiles ||--o{ devices : "assigned_to"
    child_profiles ||--o{ events : "attributed_to"
    child_profiles ||--o{ alerts : "triggers"

    devices ||--o{ device_permissions : "reports"
    devices ||--o{ app_usage : "tracks"
    devices ||--o{ installed_apps : "lists"
    devices ||--o{ events : "emits"
    devices ||--o{ refresh_tokens : "rotates"

    events ||--o{ moderation_results : "analyzed_by"
    events ||--o{ alerts : "escalates_to"
    alerts ||--o{ notification_logs : "delivers"
```

## 2. Table Summary & Retention Policies

| Table | Primary Key | Key Constraints & Indexes | Retention |
|---|---|---|---|
| `users` | `id UUID` | `UNIQUE (email)` | Until account deletion |
| `child_profiles` | `id UUID` | FK `user_id -> users(id) ON DELETE CASCADE`, index `(user_id)` | Until profile/account deletion |
| `devices` | `id UUID` | FK `user_id`, `child_profile_id`, index `(user_id, status)`, `(last_heartbeat_at)` | Until device deletion |
| `device_permissions` | `id UUID` | `UNIQUE (device_id, permission_name)` | Overwritten in place |
| `app_usage` | `id UUID` | `UNIQUE (device_id, package_name, usage_date)`, index `(device_id, usage_date DESC)` | 90 days rolling |
| `installed_apps` | `id UUID` | `UNIQUE (device_id, package_name)` | Current state + 30 days after uninstall |
| `events` | `id UUID` | `UNIQUE (event_id)` (idempotency), index `(device_id, event_timestamp DESC)`, `(moderation_status)` | 30 days (90 days for alerted events) |
| `moderation_results` | `id UUID` | FK `event_id -> events(event_id) ON DELETE CASCADE`, index `(event_id, stage)` | 90 days |
| `alerts` | `id UUID` | FK `user_id`, `device_id`, `event_id`, index `(user_id, status, created_at DESC)` | 180 days |
| `notification_logs` | `id UUID` | FK `alert_id -> alerts(id) ON DELETE CASCADE` | 90 days |
| `refresh_tokens` | `id UUID` | `UNIQUE (token_hash)`, index `(family_id)`, `(subject_type, subject_id)` | Pruned 7 days post-expiry |
| `pairing_codes` | `id UUID` | `UNIQUE (code_hash)`, index `(expires_at)` | Pruned 24h post-expiry |
| `audit_logs` | `id UUID` | index `(user_id, created_at DESC)`, `(action)` | 365 days |

## 3. Tenant (Family) Isolation
Every parent-authenticated query scopes rows strictly by `WHERE user_id = $1` (derived solely from the verified Parent JWT `sub` claim). Every device-authenticated endpoint enforces `device.id === body.device_id` and `device.status === 'ACTIVE'`.
