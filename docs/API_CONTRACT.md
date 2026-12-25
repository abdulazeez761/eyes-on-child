# REST API Contract (v1)

Base URL: `/api/v1` (HTTPS required in production).

## 1. Error Envelope
All non-2xx responses return:
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable description",
    "details": []
  }
}
```

## 2. Authentication

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/register` | Public | Register parent account. Returns `{ user, access_token, refresh_token }`. |
| `POST` | `/auth/login` | Public | Parent login. Returns `{ user, access_token, refresh_token }`. |
| `POST` | `/auth/refresh` | Public | Rotate parent refresh token. Reuse of a revoked token revokes the entire token family. |
| `POST` | `/auth/logout` | Public/Parent | Revoke the supplied refresh token. |
| `POST` | `/auth/device/refresh` | Public | Rotate device refresh token. Returns new device `{ access_token, refresh_token }`. |

## 3. Child Profiles (Parent JWT)

| Method | Path | Description |
|---|---|---|
| `GET` | `/profiles` | List child profiles owned by authenticated parent. |
| `POST` | `/profiles` | Create child profile `{ display_name, birth_year? }`. |
| `PATCH` | `/profiles/:profileId` | Update child profile (strictly family-scoped). |
| `DELETE` | `/profiles/:profileId` | Delete child profile (cascades to devices/data). |

## 4. Devices & Pairing

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/devices/pairing-codes` | Parent JWT | Generate single-use 6-char pairing code (10m expiry) for `{ child_profile_id }`. |
| `POST` | `/devices/pair` | Public | Redeem `{ pairing_code, device_name, manufacturer?, model?, android_version, app_version }`. Returns `{ device, access_token, refresh_token }`. |
| `GET` | `/devices` | Parent JWT | List all family devices with live connectivity status & permissions. |
| `GET` | `/devices/:deviceId` | Parent JWT | Fetch single device with permission snapshot. |
| `POST` | `/devices/:deviceId/revoke` | Parent JWT | Revoke device access and invalidate all device refresh tokens. |
| `POST` | `/devices/heartbeat` | Device JWT | Report `{ app_version, android_version, battery_percent?, is_charging?, network_type?, last_sync_at?, monitoring_active, permissions }`. Updates Redis TTL + PostgreSQL. |

## 5. Event Ingestion (Device JWT)

### `POST /events/batch`
- Rate limited (60 req/min per device/IP default).
- Max request body: `512kb`; max batch size: `100` events.
- Verifies `body.device_id === req.device.deviceId` and device is `ACTIVE`.
- Validates every event against Unified Event Schema v1.0.0.
- Deduplicates by `event_id` (UUID).
- Client `risk` is stored as `client_risk_score` only; backend never treats it as final moderation result.

Request:
```json
{
  "device_id": "uuid",
  "events": [ { "event_id": "uuid", "schema_version": "1.0.0", "event_type": "APP_USAGE", "..." : "..." } ]
}
```

Response (`200 OK` / `207 Multi-Status` semantics on partial acceptance — returns `200 OK` with explicit per-event array):
```json
{
  "device_id": "uuid",
  "summary": { "accepted": 2, "duplicate": 1, "rejected": 0 },
  "results": [
    { "event_id": "uuid-1", "status": "ACCEPTED" },
    { "event_id": "uuid-2", "status": "DUPLICATE" }
  ]
}
```

## 6. Installed Applications & Content Detections (Parent JWT — Phases 2 & 3)

| Method | Path | Query Params | Description |
|---|---|---|---|
| `GET` | `/apps` | `device_id?`, `include_uninstalled?` (`true`\|`false`) | Returns tracked installed apps inventory and recent `APP_INSTALLED` / `APP_UNINSTALLED` lifecycle changes scoped to the family account. |
| `GET` | `/events/detections` | `device_id?`, `limit?` (1–100, default 50) | Returns on-device flagged `TEXT_DETECTED` excerpts from Instagram, Facebook, and YouTube with advisory client risk hints, optional `screenshot_media_ref`, and backend `moderation_status`. |
| `POST` | `/media/screenshots` | Device JWT | Uploads a single compressed, user-authorized screenshot (`image/webp`, `image/jpeg`, or `image/png`, `<= 350 KB`, SHA-256 verified), encrypts it at rest (AES-256-GCM), and returns `{ media_ref, expires_at }`. |
| `GET` | `/media/screenshots/:mediaRef` | Parent JWT | Family-scoped RBAC endpoint that decrypts and streams an authorized screenshot (`Cache-Control: private, no-store`; returns `410 Gone` after TTL expiry). |

## 7. Usage Analytics (Parent JWT)

| Method | Path | Query Params | Description |
|---|---|---|---|
| `GET` | `/usage/summary` | `device_id?`, `profile_id?`, `date?` (YYYY-MM-DD), `days?` (1–30, default 7) | Returns total screen time, daily series, top apps, unusually long sessions, and active devices summary. |

## 8. Alerts (Parent JWT — Populated in Phase 4/5)

| Method | Path | Description |
|---|---|---|
| `GET` | `/alerts` | Returns paginated alerts scoped to parent account. |

## 9. Health

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | Public | Returns `{ status: "ok", storage: "postgres"|"memory", uptime_seconds, phase: 7, moderation_provider, moderation_model }`. |
| `PATCH` | `/alerts/:alertId` | Parent JWT | Updates alert triage status (`ACKNOWLEDGED` or `DISMISSED`). Family-scoped RBAC + audit log. |
| `GET` | `/notifications/status` | Parent JWT | Returns configured notification channel status (`fcm_configured`, `telegram_mvp_configured`). |
| `POST` | `/notifications/tokens` | Parent JWT | Registers an FCM device push token (`{ token, platform }`) for the parent account. |
| `GET` | `/stream` | Parent JWT / `?token=` | Authenticated Server-Sent Events (SSE) live stream (`connected`, `alert_created`, `detection_moderated`, `device_heartbeat`). |
| `GET` | `/settings` | Parent JWT | Returns active AI moderation provider/model, notification channel status, and data retention windows. |
| `DELETE` | `/auth/account` | Parent JWT | Permanently deletes parent account and all cascaded family data after password confirmation (`{ password }`). |
