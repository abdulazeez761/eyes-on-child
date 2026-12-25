# FamilyGuard — Release APK Signing, Security & Hardening Guide (Phase 7)

## 1. Security & Privacy Verification Checklist

- [x] **No hardcoded secrets:** All JWT secrets, `MEDIA_ENCRYPTION_KEY`, AI provider API keys, FCM/Telegram tokens, and Android release keystore passwords are supplied exclusively via environment variables.
- [x] **HTTPS everywhere in release builds:** `android/app/src/main/res/xml/network_security_config.xml` enforces `cleartextTrafficPermitted="false"`. Debug cleartext overrides exist only in `src/debug/res/xml/network_security_config.xml`.
- [x] **Token rotation & reuse detection:** Parent and Device refresh tokens rotate on every refresh (`POST /api/v1/auth/refresh`, `POST /api/v1/auth/device/refresh`). Replaying a previously rotated token immediately revokes the entire token family and writes an audit log.
- [x] **Encrypted local storage:** Device tokens are encrypted with Android Keystore AES-256-GCM (`KeystoreCryptoManager` + `EncryptedTokenStore`).
- [x] **Encrypted screenshot storage:** Authorized screenshots are compressed on-device (`<= 250 KB`), SHA-256 verified, encrypted at rest with AES-256-GCM (`EncryptedScreenshotStorage`), served only to the owning family account via RBAC (`GET /api/v1/media/screenshots/:mediaRef`), and expired automatically.
- [x] **Transparent monitoring:** No stealth mode, no hidden launcher icon, no permission bypasses, no silent MediaProjection, no collection of password fields or private messaging threads.
- [x] **Automated data retention & account deletion:** `DataRetentionWorker` prunes expired sensitive events (`30d`), telemetry (`90d`), screenshots (`7d`), and expired refresh tokens every 6 hours. Parents can permanently delete their account and all associated family data via `DELETE /api/v1/auth/account` (password-verified).

---

## 2. Manual Release APK Signing & Build Steps

### Step 1: Generate a Release Keystore (one-time, keep offline & never commit)

```powershell
keytool -genkey -v `
  -keystore C:\secure\familyguard-release.jks `
  -alias familyguard `
  -keyalg RSA -keysize 2048 -validity 10000
```

### Step 2: Build the Minified & Signed Release APK

```powershell
$env:FG_KEYSTORE_PATH = "C:\secure\familyguard-release.jks"
$env:FG_KEYSTORE_PASSWORD = "<your-store-password>"
$env:FG_KEY_ALIAS = "familyguard"
$env:FG_KEY_PASSWORD = "<your-key-password>"

cd android
.\gradlew.bat :app:assembleRelease --no-daemon
```

Output APK: `android/app/build/outputs/apk/release/app-release.apk` (minified with R8 using `android/app/proguard-rules.pro` and HTTPS-only network policy).

### Step 3: Manual Installation Checklist on Child Device

1. Transfer `app-release.apk` to the child's Android device via USB or trusted private link.
2. Enable **Install unknown apps** only for the transfer source when prompted by Android.
3. Install the APK and open **FamilyGuard**.
4. Read and acknowledge the transparent monitoring disclosure screen.
5. Generate a 6-character pairing code in the Parent Dashboard (`Registered Devices`), enter your HTTPS server URL and pairing code, and pair the device.
6. Explicitly authorize requested permissions through Android Settings:
   - **Usage Access** (`PACKAGE_USAGE_STATS`)
   - **Accessibility Service** (*FamilyGuard Content Safety* — on Android 13+ sideloaded APKs, first enable *Allow restricted settings* in App Info)
   - **Notifications** (`POST_NOTIFICATIONS` on Android 13+)
   - **Optional Authorized Capture Session** (`MediaProjection` — user-visible foreground notification with one-tap Stop; enables screenshot context & on-device Reel/Video OCR screening)
7. Tap **Sync Now** and verify online status, screen time, installed apps, and test detection in the Parent Dashboard.

---

## 3. Android Battery & Reliability Summary (API 26–35)

- **Doze Mode & App Standby:** All periodic telemetry (`UsageStatsWorker`, `PackageInventoryWorker`, `HeartbeatWorker`, `EventSyncWorker`) runs via `WorkManager` with `NetworkType.CONNECTED` constraints and exponential backoff.
- **No default battery exemption request:** The app does NOT request `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`. On aggressive OEM devices (Xiaomi/Honor/Huawei), parents may voluntarily set Battery -> Unrestricted in Android Settings if heartbeats stall.
- **Android 14/15 MediaProjection compliance:** `ScreenCaptureForegroundService` declares `foregroundServiceType="mediaProjection"`, registers `MediaProjection.Callback` before `createVirtualDisplay`, and releases `VirtualDisplay`/`ImageReader` immediately after a single frame.
- **Device Reboot Recovery:** `BootCompletedReceiver` re-registers periodic WorkManager jobs on `BOOT_COMPLETED`, `TIMEZONE_CHANGED`, and `MY_PACKAGE_REPLACED`.
