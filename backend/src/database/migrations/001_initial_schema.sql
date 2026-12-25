-- FamilyGuard PostgreSQL 16 Initial Schema
-- Schema Version: 1.0.0
-- Enforces family-level isolation, event idempotency, token rotation, and audit logging.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Parent / Family Accounts
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'PARENT' CHECK (role IN ('PARENT', 'ADMIN')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Child Profiles (strictly owned by a user)
CREATE TABLE IF NOT EXISTS child_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    display_name VARCHAR(120) NOT NULL,
    birth_year SMALLINT CHECK (birth_year IS NULL OR (birth_year >= 1995 AND birth_year <= 2030)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_child_profiles_user_id ON child_profiles(user_id);

-- 3. Registered Child Devices
CREATE TABLE IF NOT EXISTS devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    child_profile_id UUID NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
    device_name VARCHAR(120) NOT NULL,
    manufacturer VARCHAR(100),
    model VARCHAR(100),
    android_version SMALLINT NOT NULL,
    app_version VARCHAR(32) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
    connectivity_status VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN'
        CHECK (connectivity_status IN ('ONLINE', 'STALE_CONNECTIVITY', 'OFFLINE_EXTENDED', 'UNKNOWN')),
    monitoring_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_heartbeat_at TIMESTAMPTZ,
    last_sync_at TIMESTAMPTZ,
    battery_percent SMALLINT CHECK (battery_percent IS NULL OR (battery_percent BETWEEN 0 AND 100)),
    is_charging BOOLEAN,
    network_type VARCHAR(32),
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_devices_user_status ON devices(user_id, status);
CREATE INDEX IF NOT EXISTS idx_devices_profile_id ON devices(child_profile_id);
CREATE INDEX IF NOT EXISTS idx_devices_last_heartbeat ON devices(last_heartbeat_at) WHERE status = 'ACTIVE';

-- 4. Device Permission Snapshots
CREATE TABLE IF NOT EXISTS device_permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    permission_name VARCHAR(64) NOT NULL,
    is_granted BOOLEAN NOT NULL,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (device_id, permission_name)
);
CREATE INDEX IF NOT EXISTS idx_device_permissions_device_id ON device_permissions(device_id);

-- 5. Daily App Usage Aggregates
CREATE TABLE IF NOT EXISTS app_usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    child_profile_id UUID NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
    package_name VARCHAR(255) NOT NULL,
    app_name VARCHAR(255) NOT NULL,
    usage_date DATE NOT NULL,
    total_duration_ms BIGINT NOT NULL CHECK (total_duration_ms >= 0),
    session_count INTEGER NOT NULL DEFAULT 0 CHECK (session_count >= 0),
    longest_session_ms BIGINT NOT NULL DEFAULT 0 CHECK (longest_session_ms >= 0),
    is_unusually_long BOOLEAN NOT NULL DEFAULT FALSE,
    timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (device_id, package_name, usage_date)
);
CREATE INDEX IF NOT EXISTS idx_app_usage_device_date ON app_usage(device_id, usage_date DESC);
CREATE INDEX IF NOT EXISTS idx_app_usage_profile_date ON app_usage(child_profile_id, usage_date DESC);

-- 6. Installed Applications (Populated in Phase 2)
CREATE TABLE IF NOT EXISTS installed_apps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    package_name VARCHAR(255) NOT NULL,
    app_name VARCHAR(255) NOT NULL,
    version_name VARCHAR(64),
    version_code BIGINT,
    is_installed BOOLEAN NOT NULL DEFAULT TRUE,
    installed_at TIMESTAMPTZ,
    uninstalled_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (device_id, package_name)
);
CREATE INDEX IF NOT EXISTS idx_installed_apps_device_installed ON installed_apps(device_id, is_installed);

-- 7. Unified Telemetry & Moderation Events
CREATE TABLE IF NOT EXISTS events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL UNIQUE,
    schema_version VARCHAR(16) NOT NULL DEFAULT '1.0.0',
    device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    child_profile_id UUID NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
    event_type VARCHAR(40) NOT NULL CHECK (event_type IN (
        'APP_USAGE',
        'APP_INSTALLED',
        'APP_UNINSTALLED',
        'TEXT_DETECTED',
        'MODERATION_ALERT',
        'SCREENSHOT_CAPTURED',
        'DEVICE_HEARTBEAT',
        'PERMISSION_STATUS_CHANGED',
        'DEVICE_STATUS_CHANGED'
    )),
    event_timestamp TIMESTAMPTZ NOT NULL,
    source_package_name VARCHAR(255),
    source_app_name VARCHAR(255),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- Client risk is stored strictly as advisory metadata, never trusted as final verdict
    client_risk_score SMALLINT CHECK (client_risk_score IS NULL OR (client_risk_score BETWEEN 0 AND 100)),
    client_risk_level VARCHAR(16),
    client_risk_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    moderation_status VARCHAR(24) NOT NULL DEFAULT 'NOT_REQUIRED'
        CHECK (moderation_status IN ('NOT_REQUIRED', 'PENDING', 'COMPLETED', 'FAILED')),
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_events_device_timestamp ON events(device_id, event_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_events_profile_type ON events(child_profile_id, event_type, event_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_events_moderation_pending ON events(moderation_status) WHERE moderation_status = 'PENDING';

-- 8. AI Moderation Results (Populated in Phase 4)
CREATE TABLE IF NOT EXISTS moderation_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
    stage VARCHAR(16) NOT NULL CHECK (stage IN ('STAGE_1', 'STAGE_2')),
    provider VARCHAR(64) NOT NULL,
    model_name VARCHAR(128),
    risk_level VARCHAR(16) NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    categories JSONB NOT NULL DEFAULT '[]'::jsonb,
    confidence NUMERIC(4, 3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    reason TEXT,
    recommended_action TEXT,
    requires_stage_2 BOOLEAN NOT NULL DEFAULT FALSE,
    requires_parent_notification BOOLEAN NOT NULL DEFAULT FALSE,
    latency_ms INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_moderation_results_event_id ON moderation_results(event_id, stage);

-- 9. Parent Safety Alerts (Populated in Phase 4/5)
CREATE TABLE IF NOT EXISTS alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    child_profile_id UUID NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    event_id UUID REFERENCES events(event_id) ON DELETE SET NULL,
    category VARCHAR(64) NOT NULL,
    risk_level VARCHAR(16) NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    title VARCHAR(200) NOT NULL,
    reason TEXT NOT NULL,
    recommended_action TEXT,
    status VARCHAR(24) NOT NULL DEFAULT 'UNREAD' CHECK (status IN ('UNREAD', 'ACKNOWLEDGED', 'DISMISSED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    acknowledged_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_alerts_user_status ON alerts(user_id, status, created_at DESC);

-- 10. Parent Notification Delivery Logs (Populated in Phase 5)
CREATE TABLE IF NOT EXISTS notification_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alert_id UUID NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
    channel VARCHAR(24) NOT NULL CHECK (channel IN ('FCM', 'TELEGRAM')),
    delivery_status VARCHAR(24) NOT NULL CHECK (delivery_status IN ('QUEUED', 'SENT', 'FAILED')),
    provider_message_id VARCHAR(255),
    error_message TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notification_logs_alert_id ON notification_logs(alert_id);

-- 11. Refresh Tokens (Parent & Device Rotation + Reuse Detection)
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash CHAR(64) NOT NULL UNIQUE,
    family_id UUID NOT NULL,
    subject_type VARCHAR(16) NOT NULL CHECK (subject_type IN ('PARENT', 'DEVICE')),
    subject_id UUID NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    replaced_by_id UUID REFERENCES refresh_tokens(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_id ON refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_subject ON refresh_tokens(subject_type, subject_id);

-- 12. Single-Use Device Pairing Codes
CREATE TABLE IF NOT EXISTS pairing_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash CHAR(64) NOT NULL UNIQUE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    child_profile_id UUID NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    used_by_device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires_at ON pairing_codes(expires_at);

-- 13. Security Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('PARENT', 'DEVICE', 'SYSTEM')),
    actor_id UUID,
    action VARCHAR(80) NOT NULL,
    resource_type VARCHAR(64),
    resource_id UUID,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);

-- 14. Parent Push Notification Tokens (FCM registration tokens)
CREATE TABLE IF NOT EXISTS parent_push_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    platform VARCHAR(24) NOT NULL DEFAULT 'WEB',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_parent_push_tokens_user_id ON parent_push_tokens(user_id);
