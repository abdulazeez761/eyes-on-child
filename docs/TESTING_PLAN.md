# FamilyGuard — Complete Testing & Verification Matrix

## 1. Automated Backend & AI Moderation Tests (`cd backend && npm test`)

| Test Suite | Coverage |
|---|---|
| `tests/schema.test.ts` | Unified Event Schema v1.0.0 validation for all 9 event types |
| `tests/auth.test.ts` | Register, login, refresh rotation, reuse-detection family revocation, expired JWT (`TOKEN_EXPIRED`) |
| `tests/profiles-devices.test.ts` | Child profile CRUD, single-use pairing code expiry/consumption, cross-family isolation, device revocation |
| `tests/events-batch.test.ts` | Valid batch ingestion, idempotent deduplication, per-item invalid schema rejection, device ownership mismatch (403), rate limiting (429) |
| `tests/usage-heartbeat.test.ts` | Daily screen time aggregation, unusually long sessions, heartbeat online/stale/offline classification |
| `tests/apps-content.test.ts` | Phase 2 installed/updated/uninstalled apps tracking, Phase 3 family-scoped content detections |
| `tests/media-screenshots.test.ts` | Phase 6 AES-256-GCM encryption at rest, SHA-256 verification, RBAC download isolation, expiration |
| `tests/ai-moderation.test.ts` | Phase 4 labeled dataset (Cyberbullying, Self-Harm, Violence, Harassment, Sexual, Drugs, Challenges, Predatory, Benign, False-Positive traps) asserting Precision >= 0.85, Recall >= 0.85, F1 >= 0.85, FPR <= 0.15, latency < 50ms, cost = \$0/1k local; end-to-end Stage 1 -> Stage 2 -> Alert -> Notification; Stage 2 AI timeout fallback |
| `tests/notifications-hardening.test.ts` | Phase 5 lock-screen-safe formatting (no raw content leak), FCM/Telegram failure handling without crashing moderation, alert acknowledge/dismiss RBAC, Phase 7 retention cleanup & verified account deletion |

## 2. Automated Android Unit Tests (`cd android && .\gradlew.bat :domain:test testDebugUnitTest`)

- **UsageStats (`UsageSessionCalculatorTest`):** Midnight boundary splitting, timezone changes, unusually long session detection, missing permission fallback.
- **Package Lifecycle (`PackageInventoryDifferTest`, `PackageEventRepositoryTest`):** Install vs update (`EXTRA_REPLACING`) vs genuine uninstall, ignoring self package, deterministic idempotent IDs.
- **Accessibility & Content Filtering (`ContentFilterTest`, `ProfanityLexiconTest`, `TextExtractorTest`, `AccessibilityEventProcessorTest`, `EventDeduplicatorTest`):** Target-app scoping (IG/FB/YT), password & private DM skipping, English + Arabic + 1,565-term lexicon scoring, single ambiguous word suppression, deduplication, rate limiting, throttle + trailing scan (no debounce starvation).
- **Offline Queue (`EventRepositoryTest`):** Room persistence, duplicate ignore, bounded queue trim, HTTP 503 retryable backoff, `explicitNulls = false` JSON serialization regression test.
- **Optional Capture & Reel OCR (`ScreenshotProcessorTest`, `VideoKeyframeSamplerTest`):** Dimension scaling, compression bounds, benign Reel frame local discard (0 uploads), suspicious OCR frame upload + `VIDEO_OCR` event emission + 20s throttle.

## 3. Manual Device Verification Scenarios

1. **Permission Denied Graceful Handling:** Deny Usage Access / Accessibility / MediaProjection -> app remains usable, reports accurate status in `DeviceStatusScreen` and Heartbeat.
2. **Instagram / YouTube Live Detection:** Type or browse suspicious text -> `Content Scanner` increments within <1s -> `POST /api/v1/events/batch` returns `200`, backend Stage 1/2 moderates -> Dashboard updates live via SSE (`Safety Alerts` + `Content Detections`).
3. **Authorized Reel/Video OCR + Screenshot:** Enable *Authorized Capture Session* -> stay >2s on a Reel/Video with suspicious text overlay -> single compressed screenshot uploaded encrypted -> parent views decrypted screenshot in Dashboard `Safety Alerts`.
4. **Offline Queue & Reconnect:** Turn on Airplane Mode -> trigger detection -> `Offline Queue Pending` increases -> disable Airplane Mode -> `EventSyncWorker` drains queue cleanly with zero duplicates.
5. **Device Reboot:** Reboot child phone -> `BootCompletedReceiver` reschedules WorkManager jobs cleanly.
