# System Architecture — FamilyGuard Parental Control & AI Moderation Platform

## 1. High-Level Architecture Diagram

```mermaid
flowchart TB
    subgraph ChildDevice["Android Child Device (Manually Installed APK)"]
        US["UsageStatsManager<br/>(Periodic Aggregation)"]
        PR["Package Events Receiver<br/>(Phase 2: Install/Update/Remove)"]
        AS["AccessibilityService<br/>(Phase 3: Target Apps Only)"]
        MP["MediaProjection API<br/>(Phase 6: User-Authorized Session)"]

        subgraph OnDevice["On-Device Event Processor"]
            KD["Keyword & Regex Filter<br/>(Phase 3)"]
            RS["Weighted Risk Scoring"]
            DD["Deduplication & Rate Limiter"]
            RQ["Room Offline Event Queue<br/>(Encrypted Token Store via Keystore)"]
        end

        WM["WorkManager Sync & Heartbeat<br/>(Exponential Backoff)"]
    end

    subgraph Backend["Backend Platform (Node.js + TypeScript + Express)"]
        API["HTTPS Batch Ingestion & Auth API<br/>(JWT + Refresh Rotation + Zod)"]
        EP["Event Processor<br/>(Auth, Ownership, Validation,<br/>Normalization, Idempotency)"]
        HB["Heartbeat & Device Status Worker"]

        subgraph AI["Two-Stage AI Moderation Pipeline (Phase 4)"]
            S1["Stage 1: Fast Classifier<br/>(Rules + Regex + Risk Model)"]
            S2["Stage 2: Contextual LLM / Optional VLM<br/>(Provider-Agnostic Interface)"]
            DE["Moderation Decision Engine"]
        end

        MQ["BullMQ / Redis Job Queue"]
    end

    subgraph Data["Persistence & Cache"]
        PG[("PostgreSQL 16<br/>(System of Record)")]
        RD[("Redis 7<br/>(Ephemeral Status, Queues, TTL)")]
    end

    subgraph Parent["Parent Experience"]
        WD["Parent Web Dashboard<br/>(React + TypeScript + Tailwind + Chart.js)"]
        FCM["FCM / Optional Telegram Notifier<br/>(Phase 5: Privacy-Safe Alerts)"]
    end

    US --> DD
    PR -.-> DD
    AS -.-> KD --> RS --> DD
    MP -.-> RQ

    DD --> RQ --> WM
    WM -->|"HTTPS POST /api/v1/events/batch<br/>& /api/v1/devices/heartbeat"| API
    API --> EP
    EP -->|"Idempotent Insert"| PG
    EP -->|"Suspicious Events"| MQ
    MQ --> S1
    S1 -->|"Ambiguous / High Risk"| S2
    S1 --> DE
    S2 --> DE
    DE --> PG
    DE -->|"Alert Warranted"| FCM

    HB <--> RD
    HB --> PG
    API <--> RD

    PG --> API
    API -->|"REST + SSE/WS (Phase 5)"| WD
    WD -.->|"Pairing Code, Revoke Device"| API
```

---

## 2. Module Responsibilities

### 2.1 Android Client (`android/`) — 8 Gradle Modules

| Module | Type | Responsibility | Phase |
|---|---|---|---|
| `:domain` | Pure Kotlin JVM | Unified Event Schema v1.0.0 models (`EventEnvelope`, `EventType`, typed payloads), `UsageSession`, `UsageSummary`, device/auth models, and repository interfaces. Zero Android dependencies for fast unit testing. | 1 |
| `:security` | Android Library | `KeystoreCryptoManager` (AES-256-GCM via Android Keystore with random 12-byte IV) and `EncryptedTokenStore` persisting device JWTs, refresh tokens, and pairing metadata. | 1 |
| `:data` | Android Library | Room database (`AppDatabase`, `EventEntity`, `EventDao`), `EventRepository` (queue cap, TTL expiration, dedup, batch upload, ack deletion), Retrofit API client (`MonitoringApiService`), `AuthInterceptor`, and `TokenAuthenticator` for transparent refresh-token rotation. | 1 |
| `:monitoring` | Android Library | `UsageStatsRepository`, `UsageStatsDataSource`, and pure `UsageSessionCalculator` (timezone-aware windowing, midnight clamping, unusually long session detection). Phase 2–6 add `PackageEventReceiver`, `AccessibilityEventProcessor`, `ContentFilter`, and `ScreenCaptureManager`. | 1+ |
| `:services` | Android Library | Holds `MonitoringServiceState` for transparent capability reporting. Phase 1 intentionally uses **no always-running foreground service** to preserve battery. Phase 3/6 add `ContentAccessibilityService` and foreground-service-backed `MediaProjection` only when explicitly authorized. | 1+ |
| `:workers` | Android Library | `UsageStatsWorker`, `EventSyncWorker`, `HeartbeatWorker`, `WorkScheduler`, and `BootCompletedReceiver` using `WorkManager` with `NetworkType.CONNECTED` constraints and exponential backoff. | 1 |
| `:presentation` | Android Library | Jetpack Compose Material 3 UI: `TransparencyNoticeScreen`, `PairingScreen`, `PermissionsScreen`, `DeviceStatusScreen`, and `MainViewModel`. | 1 |
| `:app` | Android App | Composition root (`AppContainer`, `MonitoringWorkerFactory`, `MonitoringApplication`, `MainActivity`), `AndroidManifest.xml`, network security configs (HTTPS-only release, localhost debug), and APK signing configuration. | 1 |

### 2.2 Backend Platform (`backend/`)

| Module / Layer | Responsibility |
|---|---|
| `config/` | Zod-validated environment configuration and Pino structured logging with automatic secret/header redaction. |
| `modules/auth/` | Parent registration/login, device refresh endpoint, strict refresh-token rotation with **token-family reuse detection**, logout, scrypt password hashing. |
| `modules/profiles/` | Child profile CRUD strictly isolated by authenticated `parent_user_id`. |
| `modules/devices/` | Short-lived single-use 6-character pairing codes, device pairing issuing Device JWT + refresh token, device listing/revocation, and heartbeat ingestion with Redis TTL status. |
| `modules/events/` | Unified Event Schema v1.0.0 batch ingestion (`POST /api/v1/events/batch`), ownership check, payload/size limits, per-event `event_id` idempotency, client risk untrusted by design, projection into `app_usage` and `device_permissions`. |
| `modules/usage/` | Daily screen time, top applications, per-day trend series, and unusually long session queries strictly scoped to family account. |
| `modules/alerts/` | Family-scoped alert retrieval endpoint (wired in Phase 1; populated by moderation pipeline in Phase 4/5). |
| `modules/moderation/` | Provider-agnostic interfaces for Stage 1 fast classifier and Stage 2 LLM/VLM contextual analyzers (Phase 4). |
| `modules/notifications/` | Provider-agnostic notifier interface for FCM (primary) and optional Telegram MVP testing adapter (Phase 5). |
| `workers/heartbeat.worker.ts` | Evaluates stale devices distinguishing `online`, `stale_connectivity`, and `offline_extended` without making false tampering claims. |
| `database/` | PostgreSQL 16 migration (`001_initial_schema.sql`), `PgRepositories`, Redis wrapper (`ioredis`), and interface-identical `InMemoryRepositories` fallback (`STORAGE_DRIVER=memory`) for zero-dependency dev/tests. |

### 2.3 Parent Dashboard (`dashboard/`)

React 19 + TypeScript + Vite + Tailwind CSS v4 + Chart.js.
Covers all 10 required sections in the sidebar: Overview, Registered Devices, Daily Screen Time, App Usage Statistics, Installed Applications (P2), Safety Alerts (P5), Moderation History (P4), Device Health, Permission Status, and Settings.

---

## 3. Technical Risks & Android API Limitations

### 3.1 `UsageStatsManager` Is Aggregated, Not Real-Time
- `UsageStatsManager.queryEvents()` returns buffered system events (`ACTIVITY_RESUMED` / `ACTIVITY_PAUSED` on API 29+, `MOVE_TO_FOREGROUND` / `MOVE_TO_BACKGROUND` on API 26–28). It is **not** a guaranteed real-time lifecycle stream.
- System retention is limited (typically ~7 days for raw events). `UsageStatsWorker` runs periodically every 30 minutes via `WorkManager` rather than polling continuously.
- **Mitigation:** Window calculations clamp sessions to local day boundaries in the device's current timezone, handle missing `ACTIVITY_PAUSED` events gracefully, and persist idempotent `APP_USAGE` events keyed by deterministic window IDs or UUIDs.
- **Permission:** `PACKAGE_USAGE_STATS` is a special AppOps permission (`OPSTR_GET_USAGE_STATS`) that cannot be granted via a standard runtime dialog; users must be guided transparently to `Settings.ACTION_USAGE_ACCESS_SETTINGS`.

### 3.2 Package Broadcast Restrictions & Self-Uninstall
- On Android 8.0+ (API 26+), implicit manifest-declared broadcast receivers for many events are restricted. While `ACTION_PACKAGE_ADDED`, `ACTION_PACKAGE_REMOVED`, and `ACTION_PACKAGE_REPLACED` are still exempt when using `<data android:scheme="package"/>`, OEM background killers may delay delivery.
- **Self-uninstall:** An Android app **cannot reliably receive its own uninstall broadcast**. We detect unexpected loss of communication using backend heartbeat monitoring (`DEVICE_HEARTBEAT` + `heartbeat.worker.ts`) and present cautious status classifications (`offline_extended` / `stale_connectivity`), never claiming tampering as a certainty.

### 3.3 `AccessibilityService` Visibility & Privacy Constraints (Phase 3)
- Accessibility APIs do **not** guarantee access to all on-screen content. Custom-rendered canvases (games, Flutter/Unity views), `FLAG_SECURE` windows, protected video surfaces, and certain WebViews expose no text nodes.
- **Mitigation:** Gracefully handle empty/null node text, debounce and deduplicate aggressively, restrict strictly to configured target packages (`com.instagram.android`, `com.facebook.katana`, `com.google.android.youtube`), and never collect password fields (`isPassword == true`) or unrelated personal content.

### 3.4 `MediaProjection` Restrictions on Android 14 & 15 (Phase 6)
- `MediaProjection` requires explicit user authorization via the system consent dialog every session on Android 14+.
- On Android 14+ (API 34+), starting a capture requires a foreground service explicitly declared with `foregroundServiceType="mediaProjection"` **after** the user grants the consent token.
- An `AccessibilityService` **cannot** silently initiate `MediaProjection`. If denied or inactive, the platform seamlessly continues with text-only moderation.

### 3.5 Battery Optimization, Doze Mode & API 31–35 Restrictions
- **Doze Mode & App Standby:** Deferred network calls and alarms are coalesced. `WorkManager` respects Doze and maintenance windows automatically.
- **Android 12+ (API 31+):** Restrictions on starting foreground services from the background.
- **Android 13+ (API 33+):** Requires runtime `POST_NOTIFICATIONS` permission to display notifications.
- **Android 14+ (API 34+):** Requires explicit `foregroundServiceType` declarations and permissions for any foreground service.
- **Android 15 (API 35+):** Stricter foreground service timeouts (e.g., `dataSync` capped at 6 hours/day), reinforcing our choice to rely on `WorkManager` instead of always-running foreground services.
- **Battery Optimization Exemption:** We do **not** request `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` by default. Guidance is offered only if an OEM aggressively kills scheduled `WorkManager` jobs and the parent/user voluntarily enables it.

### 3.6 Manual APK Distribution Realities
- Sideloaded APKs do **not** receive elevated system privileges.
- Users may see Android's "Install unknown apps" prompt and Google Play Protect scanning dialogs.
- Release builds must be signed with a stable keystore so future updates preserve Room data and encrypted credentials.
- No silent/background auto-update or privilege escalation is implemented.

---

## 4. Manual APK Setup Guide

1. **Build the APK** (debug for development, signed release for field testing):
   ```powershell
   cd android
   .\gradlew.bat assembleDebug
   # Output: android\app\build\outputs\apk\debug\app-debug.apk
   ```
2. **Transfer** the APK to the child's Android device via USB (`adb install app-debug.apk`) or trusted local download.
3. **Allow installation** from the selected trusted source when prompted by Android.
4. **Open FamilyGuard Child** and review the transparent monitoring notice.
5. **Create a child profile** and generate a 6-character pairing code in the Parent Dashboard.
6. **Pair the device** by entering the backend URL and pairing code.
7. **Review & enable permissions** transparently: Usage Access (required for Phase 1 tracking) and Notifications (optional on Android 13+).
8. **Verify connectivity** in the Device Status screen (`Last Heartbeat` and `Pending Queue Count`).
9. **Run an initial sync** using the **Sync Now** button and confirm `APP_USAGE` events appear in the Parent Dashboard.

---

## 5. Key Trade-Offs

| Decision | Trade-Off | Rationale |
|---|---|---|
| On-device filtering before upload (Phase 3) | Slight local CPU usage & possible missed subtle slang | Dramatically lowers network traffic, privacy exposure, and AI inference costs. |
| Untrusted client risk score | Backend must re-score events | Prevents compromised clients from suppressing alerts by spoofing `risk.score = 0`. |
| WorkManager over persistent Foreground Service | Sync/usage updates are periodic (~15–30 min), not instant | Massive battery savings, full Android 14/15 compliance, no persistent annoyance notification in Phase 1. |
| Storage repository abstraction (`postgres` + `memory`) | Slight extra interface code | Enables production PostgreSQL 16 DDL + fast zero-dependency unit/integration testing without requiring local Docker. |
| Manual DI (`AppContainer`) in Android | Less annotation magic than Hilt | Faster Gradle builds, zero KSP/Hilt version friction across 8 modules, transparent wiring. |
