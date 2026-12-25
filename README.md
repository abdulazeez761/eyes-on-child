# FamilyGuard — Android Parental Control & AI Content Moderation Platform

A privacy-first, modular parental safety platform inspired by products like Bark, distributed manually via signed APK files (not published on Google Play).

> **Transparency & Security First:** Manual APK installation does not remove Android security restrictions. FamilyGuard never hides its launcher icon, never bypasses permission dialogs, never silently captures screens, and never collects passwords or authentication tokens.

## Current Phase: Phase 1 — Android Foundation

Phase 1 delivers:
- Complete system architecture, Unified Event Schema v1.0.0, PostgreSQL 16 schema, and REST API contract.
- Multi-module Kotlin Android client (`:app`, `:domain`, `:security`, `:data`, `:monitoring`, `:workers`, `:services`, `:presentation`) with transparent onboarding, device pairing, `UsageStatsManager` tracking, Room offline queue, WorkManager sync, and Keystore-backed encrypted credential storage.
- Node.js + TypeScript + Express backend with JWT + refresh-token rotation (with reuse detection), family-scoped profiles & devices, pairing code flow, batch event ingestion with idempotency, device heartbeat tracking, and PostgreSQL + Redis implementations (plus an interface-identical `memory` driver for zero-dependency local runs and unit tests).
- React + TypeScript + Vite + Tailwind CSS + Chart.js Parent Dashboard with auth, device pairing, overview metrics, usage charts, and device health/permission status views.

## Project Layout

```
monitoring_app/
├── docs/                  # Architecture, Event Schema, Database Schema, API Contract
├── infra/                 # Docker Compose for PostgreSQL 16 & Redis 7
├── backend/               # Node.js + TypeScript + Express API
├── android/               # Multi-module Kotlin + Jetpack Compose Android client
└── dashboard/             # React + TypeScript + Tailwind + Chart.js Parent Dashboard
```

## Quick Start

### 1. Documentation
- [Architecture & Android Limitations](docs/ARCHITECTURE.md)
- [Unified Event Schema v1.0.0](docs/EVENT_SCHEMA.md)
- [PostgreSQL Database Schema](docs/DATABASE_SCHEMA.md)
- [REST API Contract](docs/API_CONTRACT.md)

### 2. Backend
```powershell
cd backend
npm install
Copy-Item .env.example .env
# With Docker (PostgreSQL + Redis):
#   docker compose -f ../infra/docker-compose.yml up -d
# Without Docker (local testing/dev):
#   $env:STORAGE_DRIVER="memory"; npm run dev
npm run typecheck
npm test
```

### 3. Parent Dashboard
```powershell
cd dashboard
npm install
Copy-Item .env.example .env
npm run dev       # http://localhost:5173
npm run build     # Production build
```

### 4. Android Client
```powershell
cd android
.\gradlew.bat testDebugUnitTest assembleDebug
# Debug APK output: android\app\build\outputs\apk\debug\app-debug.apk
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for manual APK installation steps, API-level constraints, and battery optimization guidance.
