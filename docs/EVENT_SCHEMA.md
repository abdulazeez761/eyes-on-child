# Unified Event Schema (v1.0.0)

Every telemetry and moderation signal emitted by the Android client uses one consistent JSON envelope validated strictly on the backend with Zod.

## 1. Envelope Structure

```json
{
  "event_id": "550e8400-e29b-41d4-a716-446655440000",
  "schema_version": "1.0.0",
  "device_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "child_profile_id": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "event_type": "APP_USAGE",
  "timestamp": "2026-12-23T18:00:00.000Z",
  "source_app": {
    "package_name": "com.google.android.youtube",
    "app_name": "YouTube"
  },
  "payload": {},
  "risk": {
    "score": 0,
    "level": "LOW",
    "categories": []
  },
  "metadata": {
    "app_version": "1.0.0",
    "android_version": 15
  }
}
```

### Field Guarantees
- `event_id` (UUID v4): Client-generated idempotency key. Backend enforces `UNIQUE (event_id)`. Retrying a batch returns `DUPLICATE` instead of inserting twice.
- `schema_version`: Semver string (`"1.0.0"`), enabling safe forward-compatible schema evolution.
- `device_id` & `child_profile_id`: Verified against the authenticated Device JWT on the backend; client cannot spoof another device or family.
- `timestamp`: ISO-8601 UTC timestamp of when the event occurred on-device.
- `source_app`: Optional for device-level events (`DEVICE_HEARTBEAT`, `PERMISSION_STATUS_CHANGED`, `DEVICE_STATUS_CHANGED`), required for app-specific events.
- `risk`: Optional **advisory** client-side pre-filter score (`0–100`). **The backend never trusts this as the final moderation verdict.**
- `metadata`: Client `app_version`, numeric `android_version` (SDK release version or major OS version), optional `timezone`.

---

## 2. Event-Specific Payloads

### 2.1 `APP_USAGE`
```json
{
  "usage_date": "2026-12-23",
  "window_start": "2026-12-23T00:00:00.000Z",
  "window_end": "2026-12-23T18:00:00.000Z",
  "total_duration_ms": 5400000,
  "session_count": 4,
  "longest_session_ms": 3720000,
  "is_unusually_long": true,
  "timezone": "Asia/Riyadh"
}
```

### 2.2 `APP_INSTALLED`
```json
{
  "package_name": "com.example.game",
  "app_name": "Example Game",
  "version_name": "2.1.0",
  "version_code": 210,
  "is_update": false,
  "installed_at": "2026-12-23T17:42:00.000Z"
}
```

### 2.3 `APP_UNINSTALLED`
```json
{
  "package_name": "com.example.game",
  "app_name": "Example Game",
  "removed_at": "2026-12-23T17:50:00.000Z",
  "is_replacing": false
}
```

### 2.4 `TEXT_DETECTED`
```json
{
  "text_excerpt": "Normalized suspicious excerpt (min length enforced)",
  "text_hash": "sha256-hex-digest",
  "char_count": 48,
  "matched_rules": ["bullying_pattern_02"],
  "capture_source": "ACCESSIBILITY",
  "window_context": "comment_input"
}
```

### 2.5 `MODERATION_ALERT`
```json
{
  "source_event_id": "uuid",
  "category": "CYBERBULLYING",
  "severity": "HIGH",
  "reason": "Potential repeated targeted harassment detected.",
  "recommended_action": "Review the event and discuss it with your child."
}
```

### 2.6 `SCREENSHOT_CAPTURED`
```json
{
  "media_ref": "encrypted-object-storage-key",
  "content_type": "image/webp",
  "size_bytes": 84210,
  "width": 720,
  "height": 1280,
  "sha256": "hex-digest",
  "authorized_session_id": "uuid",
  "expires_at": "2026-12-30T18:00:00.000Z"
}
```

### 2.7 `DEVICE_HEARTBEAT`
```json
{
  "battery_percent": 74,
  "is_charging": false,
  "network_type": "WIFI",
  "last_sync_at": "2026-12-23T17:55:00.000Z",
  "monitoring_active": true,
  "permissions": {
    "usage_stats": true,
    "accessibility": false,
    "notifications": true,
    "media_projection": false
  }
}
```

### 2.8 `PERMISSION_STATUS_CHANGED`
```json
{
  "permission_name": "PACKAGE_USAGE_STATS",
  "status": "GRANTED",
  "previous_status": "DENIED",
  "checked_at": "2026-12-23T17:40:00.000Z"
}
```

### 2.9 `DEVICE_STATUS_CHANGED`
```json
{
  "status": "ONLINE",
  "previous_status": "STALE_CONNECTIVITY",
  "reason": "Device resumed heartbeat transmission"
}
```

---

## 3. Data Minimization: Stored Locally vs. Sent to Backend

| Data Element | Stored Locally (On-Device) | Sent to Backend | Rationale |
|---|---|---|---|
| Raw `UsageEvents` stream | Ephemeral in memory only | No | Verbose, high volume, unnecessary PII. |
| Aggregated per-app daily usage | Room queue until acknowledged | Yes (`APP_USAGE`) | Core Phase 1 parental insight. |
| Passwords / OTPs / Auth tokens | Never read or stored | Never | Strict privacy boundary. |
| Benign visible text nodes (Phase 3) | Discarded immediately in memory | Never | Privacy by design; drastically cuts cost & risk. |
| Deduplication hashes | Short-lived in-memory LRU | Only for suspicious events | Prevents duplicate alerts without storing full text. |
| Suspicious text excerpts (Phase 3) | Encrypted/TTL-limited queue until ack | Yes (`TEXT_DETECTED`) | Required for Stage 1 & Stage 2 AI moderation. |
| Authorized screenshots (Phase 6) | Encrypted temp file; deleted after upload or expiry | Yes (encrypted ref only) | Never retained unnecessarily on device. |
| Device JWT & refresh tokens | Android Keystore AES-256-GCM | Refresh token only on `/auth/device/refresh` | Secure authentication without plaintext prefs. |
