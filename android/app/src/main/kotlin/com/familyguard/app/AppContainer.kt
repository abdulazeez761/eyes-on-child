package com.familyguard.app

import android.content.Context
import android.os.Build
import android.util.Log
import com.familyguard.data.local.AppDatabase
import com.familyguard.data.remote.ApiClientFactory
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.data.repository.AuthRepositoryImpl
import com.familyguard.data.repository.EventRepository
import com.familyguard.data.repository.OfflineSyncCoordinator
import com.familyguard.data.repository.PendingScreenshotRepository
import com.familyguard.data.repository.RoomInstalledAppSnapshotStore
import com.familyguard.data.repository.ScreenshotUploaderImpl
import com.familyguard.domain.repository.IAuthRepository
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IInstalledAppSnapshotStore
import com.familyguard.domain.repository.IPendingScreenshotRepository
import com.familyguard.domain.repository.IScreenshotUploader
import com.familyguard.domain.repository.ITokenStore
import com.familyguard.domain.repository.IUsageStatsRepository
import com.familyguard.monitoring.capture.LiteRtVisualSafetyClassifier
import com.familyguard.monitoring.capture.MlKitFrameOcrAnalyzer
import com.familyguard.monitoring.capture.ProjectionPermissionManager
import com.familyguard.monitoring.capture.ScreenCaptureManager
import com.familyguard.monitoring.capture.ScreenshotConfig
import com.familyguard.monitoring.capture.ScreenshotProcessor
import com.familyguard.monitoring.capture.VideoKeyframeSampler
import com.familyguard.monitoring.capture.VideoSamplerConfig
import com.familyguard.monitoring.content.AccessibilityEventProcessor
import com.familyguard.monitoring.content.ContentEventEmitter
import com.familyguard.monitoring.content.ContentFilter
import com.familyguard.monitoring.content.ContentMonitoringConfig
import com.familyguard.monitoring.content.EventDeduplicator
import com.familyguard.monitoring.content.RateLimiter
import com.familyguard.monitoring.content.TextExtractor
import com.familyguard.monitoring.packages.AndroidPackageInfoSource
import com.familyguard.monitoring.packages.PackageEventRepository
import com.familyguard.monitoring.usage.AndroidUsageStatsDataSource
import com.familyguard.monitoring.usage.UsageStatsRepository
import com.familyguard.security.EncryptedTokenStore
import com.familyguard.services.MonitoringServiceState
import com.familyguard.workers.WorkScheduler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.ConcurrentHashMap

class AppContainer(context: Context) {
    private val appContext = context.applicationContext
    private val apiCache = ConcurrentHashMap<String, MonitoringApiService>()
    private val backgroundSyncScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val tokenStore: ITokenStore = EncryptedTokenStore(appContext)
    val database: AppDatabase = AppDatabase.getInstance(appContext)
    val serviceState: MonitoringServiceState = MonitoringServiceState()
    val contentMonitoringConfig: ContentMonitoringConfig = ContentMonitoringConfig()

    val apiProvider: (String) -> MonitoringApiService = { rawUrl ->
        val normalized = ApiClientFactory.normalizeBaseUrl(rawUrl)
        apiCache.getOrPut(normalized) {
            ApiClientFactory.create(
                baseUrl = normalized,
                tokenStore = tokenStore,
                enableDebugLogging = BuildConfig.DEBUG,
            )
        }
    }

    val authRepository: IAuthRepository = AuthRepositoryImpl(tokenStore, apiProvider)
    val eventRepository: IEventRepository = EventRepository(
        eventDao = database.eventDao(),
        tokenStore = tokenStore,
        apiProvider = apiProvider,
        onRejectedEvent = { eventId, reason ->
            Log.w("EventRepository", "Backend rejected event=$eventId reason=$reason")
        },
    )
    val usageStatsRepository: IUsageStatsRepository = UsageStatsRepository(
        dataSource = AndroidUsageStatsDataSource(appContext),
        selfPackageName = appContext.packageName,
    )
    val installedAppSnapshotStore: IInstalledAppSnapshotStore =
        RoomInstalledAppSnapshotStore(database.installedAppDao())

    val packageEventRepository: PackageEventRepository = PackageEventRepository(
        packageSource = AndroidPackageInfoSource(appContext),
        snapshotStore = installedAppSnapshotStore,
        eventRepository = eventRepository,
        tokenStore = tokenStore,
        selfPackageName = appContext.packageName,
        appVersion = BuildConfig.VERSION_NAME,
        androidVersion = Build.VERSION.SDK_INT,
    )

    // Short 5s dedup window avoids instant burst spam while allowing repeated occurrences to be reported again
    private val contentDeduplicator = EventDeduplicator(ttlMs = 5_000L)
    private val contentRateLimiter = RateLimiter(maxPerMinute = 60, maxPerHour = 1_000)

    private val screenshotConfig = ScreenshotConfig(
        maxWidthPx = 540,
        maxHeightPx = 960,
        initialQuality = 65,
        minCaptureIntervalMs = 1_000L,
    )

    val projectionPermissionManager: ProjectionPermissionManager =
        ProjectionPermissionManager(appContext)
    val screenshotProcessor: ScreenshotProcessor = ScreenshotProcessor(appContext.cacheDir, screenshotConfig)
    val screenshotUploader: IScreenshotUploader = ScreenshotUploaderImpl(tokenStore, apiProvider)
    val pendingScreenshotRepository: IPendingScreenshotRepository = PendingScreenshotRepository(
        dao = database.pendingScreenshotDao(),
        storageDir = File(appContext.filesDir, "fg_pending_screenshots"),
        tokenStore = tokenStore,
        screenshotUploader = screenshotUploader,
        eventRepository = eventRepository,
        appVersion = BuildConfig.VERSION_NAME,
        androidVersion = Build.VERSION.SDK_INT,
    )
    val screenCaptureManager: ScreenCaptureManager = ScreenCaptureManager(
        context = appContext,
        permissionManager = projectionPermissionManager,
        processor = screenshotProcessor,
        uploader = screenshotUploader,
        config = screenshotConfig,
        pendingScreenshotRepository = pendingScreenshotRepository,
        cachedScreenshotTtlMs = contentMonitoringConfig.sensitiveEventTtlMs,
    )

    val syncCoordinator: OfflineSyncCoordinator = OfflineSyncCoordinator(
        eventRepository = eventRepository,
        pendingScreenshotRepository = pendingScreenshotRepository,
        tokenStore = tokenStore,
    )

    @Volatile
    private var reconnectLoopJob: Job? = null

    @Volatile
    private var cacheObserverStarted: Boolean = false

    fun syncCachedContentAsync() {
        backgroundSyncScope.launch {
            val result = runCatching { syncCoordinator.syncAll() }.getOrNull()
            if (result != null && result.failedRetryable) {
                ensureReconnectLoopRunning()
            }
        }
    }

    /**
     * Watches the local Room queues and runs a lightweight reconnect poller whenever cached
     * content exists and the parent's backend is offline. Sleeps with zero overhead once empty.
     */
    fun startOfflineCacheReconnectObserver() {
        if (cacheObserverStarted) return
        cacheObserverStarted = true
        backgroundSyncScope.launch {
            combine(
                eventRepository.observePendingCount(),
                pendingScreenshotRepository.observePendingCount(),
            ) { events, shots -> events + shots }.collect { totalPending ->
                if (totalPending > 0 && tokenStore.getCredentials() != null) {
                    ensureReconnectLoopRunning()
                }
            }
        }
    }

    private fun ensureReconnectLoopRunning() {
        if (reconnectLoopJob?.isActive == true) return
        reconnectLoopJob = backgroundSyncScope.launch {
            var delayMs = RECONNECT_INITIAL_DELAY_MS
            while (true) {
                if (tokenStore.getCredentials() == null) break
                if (syncCoordinator.totalPendingCount() == 0) break

                val result = runCatching { syncCoordinator.syncAll() }.getOrNull()
                if (result != null && !result.failedRetryable && syncCoordinator.totalPendingCount() == 0) {
                    Log.i(
                        "OfflineSync",
                        "Drained offline cache: shots=${result.screenshotsUploaded} events=${result.eventsAccepted}",
                    )
                    break
                }
                if (result != null && !result.failedRetryable && result.errorMessage != null) {
                    Log.w("OfflineSync", "Stopping reconnect loop due to non-retryable error: ${result.errorMessage}")
                    break
                }
                if (result != null && (result.screenshotsUploaded > 0 || result.eventsAccepted > 0)) {
                    // Made forward progress; reset backoff
                    delayMs = RECONNECT_INITIAL_DELAY_MS
                } else {
                    Log.d(
                        "OfflineSync",
                        "Backend offline (${result?.errorMessage}); retrying cached sync in ${delayMs / 1000}s",
                    )
                    delay(delayMs)
                    delayMs = (delayMs * 2).coerceAtMost(RECONNECT_MAX_DELAY_MS)
                }
            }
        }
    }

    fun createContentProcessor(scope: CoroutineScope): AccessibilityEventProcessor {
        val sink = ContentEventEmitter(
            eventRepository = eventRepository,
            tokenStore = tokenStore,
            config = contentMonitoringConfig,
            appVersion = BuildConfig.VERSION_NAME,
            androidVersion = Build.VERSION.SDK_INT,
            onQueued = {
                // Upload immediately on IO (avoids OEM WorkManager throttling while Instagram is open)
                // and also schedule WorkManager as a durable retry fallback if offline.
                syncCachedContentAsync()
                WorkScheduler.enqueueImmediateSync(appContext)
            },
            screenCaptureTrigger = screenCaptureManager,
        )
        val sharedFilter = ContentFilter()
        val videoSampler = VideoKeyframeSampler(
            frameSource = screenCaptureManager,
            ocrAnalyzer = MlKitFrameOcrAnalyzer(),
            contentFilter = sharedFilter,
            deduplicator = contentDeduplicator,
            rateLimiter = contentRateLimiter,
            sink = sink,
            scope = scope,
            visualClassifier = LiteRtVisualSafetyClassifier(appContext),
            visualSink = sink,
            config = VideoSamplerConfig(
                settleDelayMs = 300L,
                minSampleIntervalMs = 1_000L,
                enablePeriodicVlmSampling = true,
                minVlmSampleIntervalMs = 1_000L,
            ),
            onLog = { msg -> Log.i("VideoKeyframeSampler", msg) },
        )
        return AccessibilityEventProcessor(
            config = contentMonitoringConfig,
            textExtractor = TextExtractor(contentMonitoringConfig),
            contentFilter = sharedFilter,
            deduplicator = contentDeduplicator,
            rateLimiter = contentRateLimiter,
            sink = sink,
            scope = scope,
            onStatsUpdated = { st ->
                serviceState.updateContentDiagnostics(
                    eventsSeen = st.eventsReceived,
                    screensScanned = st.extractions,
                    flaggedCount = st.emitted,
                    lastStatus = st.lastStatus,
                )
            },
            onSafeVisualWindowActive = { pkg ->
                videoSampler.onVisualContentChanged(pkg)
            },
        )
    }

    companion object {
        private const val RECONNECT_INITIAL_DELAY_MS = 10_000L
        private const val RECONNECT_MAX_DELAY_MS = 60_000L
    }
}
