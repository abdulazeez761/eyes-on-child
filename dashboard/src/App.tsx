import { useCallback, useEffect, useState } from 'react';
import { api, BackendUnavailableError } from './api/client';
import type {
  AlertItem,
  ChildProfile,
  ContentDetectionItem,
  Device,
  InstalledAppsResponse,
  NavSection,
  UsageSummaryResponse,
} from './api/types';
import { Layout } from './components/Layout';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AlertsPage } from './pages/AlertsPage';
import { AuthPage } from './pages/AuthPage';
import { ContentDetectionsPage } from './pages/ContentDetectionsPage';
import { DevicesPage } from './pages/DevicesPage';
import { InstalledAppsPage } from './pages/InstalledAppsPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsagePage } from './pages/UsagePage';

const PAGE_SIZE = 20;

function mergeNewestFirst<T>(
  freshPage: T[],
  existing: T[],
  getId: (item: T) => string,
  getTime: (item: T) => number,
): T[] {
  const byId = new Map<string, T>();
  for (const item of existing) byId.set(getId(item), item);
  for (const item of freshPage) byId.set(getId(item), item);
  return [...byId.values()].sort((a, b) => getTime(b) - getTime(a));
}

function DashboardShell() {
  const { isAuthenticated, isLoading, initialBackendOffline } = useAuth();
  const [section, setSection] = useState<NavSection>('overview');
  const [profiles, setProfiles] = useState<ChildProfile[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [alertsHasMore, setAlertsHasMore] = useState(false);
  const [loadingMoreAlerts, setLoadingMoreAlerts] = useState(false);
  const [installedApps, setInstalledApps] = useState<InstalledAppsResponse | null>(null);
  const [includeUninstalled, setIncludeUninstalled] = useState(false);
  const [detections, setDetections] = useState<ContentDetectionItem[]>([]);
  const [detectionsHasMore, setDetectionsHasMore] = useState(false);
  const [loadingMoreDetections, setLoadingMoreDetections] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [backendOffline, setBackendOffline] = useState(initialBackendOffline);
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (initialBackendOffline) {
      setBackendOffline(true);
    }
  }, [initialBackendOffline]);

  const refreshData = useCallback(
    async (resetPagination = false) => {
      if (!isAuthenticated) return;
      setIsRefreshing(true);
      setLoadError(null);
      try {
        const [pRes, dRes, uRes, aRes, appsRes, detRes] = await Promise.all([
          api.listProfiles(),
          api.listDevices(),
          api.getUsageSummary({ days: 7 }),
          api.listAlerts({ limit: PAGE_SIZE, offset: 0 }),
          api.listInstalledApps({ include_uninstalled: includeUninstalled }),
          api.listContentDetections({ limit: PAGE_SIZE, offset: 0 }),
        ]);
        setProfiles(pRes.profiles);
        setDevices(dRes.devices);
        setUsage(uRes);
        setInstalledApps(appsRes);
        setBackendOffline(false);

        if (resetPagination) {
          setAlerts(aRes.alerts);
          setAlertsHasMore(Boolean(aRes.pagination?.has_more));
          setDetections(detRes.detections);
          setDetectionsHasMore(Boolean(detRes.pagination?.has_more));
        } else {
          setAlerts((prev) =>
            prev.length <= PAGE_SIZE
              ? aRes.alerts
              : mergeNewestFirst(
                  aRes.alerts,
                  prev,
                  (x) => x.id,
                  (x) => new Date(x.created_at).getTime(),
                ),
          );
          if (aRes.pagination) {
            setAlertsHasMore((prevMore) => prevMore || Boolean(aRes.pagination?.has_more));
          }
          setDetections((prev) =>
            prev.length <= PAGE_SIZE
              ? detRes.detections
              : mergeNewestFirst(
                  detRes.detections,
                  prev,
                  (x) => x.event_id,
                  (x) => new Date(x.timestamp).getTime(),
                ),
          );
          if (detRes.pagination) {
            setDetectionsHasMore((prevMore) => prevMore || Boolean(detRes.pagination?.has_more));
          }
        }
      } catch (err) {
        if (err instanceof BackendUnavailableError) {
          setBackendOffline(true);
          setLiveConnected(false);
        } else {
          setLoadError(err instanceof Error ? err.message : 'Could not load dashboard data.');
        }
      } finally {
        setIsRefreshing(false);
      }
    },
    [isAuthenticated, includeUninstalled],
  );

  const loadMoreDetections = useCallback(async () => {
    if (!isAuthenticated || loadingMoreDetections) return;
    setLoadingMoreDetections(true);
    try {
      const res = await api.listContentDetections({
        limit: PAGE_SIZE,
        offset: detections.length,
      });
      setDetections((prev) =>
        mergeNewestFirst(
          res.detections,
          prev,
          (x) => x.event_id,
          (x) => new Date(x.timestamp).getTime(),
        ),
      );
      setDetectionsHasMore(Boolean(res.pagination?.has_more));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load more detections.');
    } finally {
      setLoadingMoreDetections(false);
    }
  }, [isAuthenticated, loadingMoreDetections, detections.length]);

  const loadMoreAlerts = useCallback(async () => {
    if (!isAuthenticated || loadingMoreAlerts) return;
    setLoadingMoreAlerts(true);
    try {
      const res = await api.listAlerts({
        limit: PAGE_SIZE,
        offset: alerts.length,
      });
      setAlerts((prev) =>
        mergeNewestFirst(
          res.alerts,
          prev,
          (x) => x.id,
          (x) => new Date(x.created_at).getTime(),
        ),
      );
      setAlertsHasMore(Boolean(res.pagination?.has_more));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load more alerts.');
    } finally {
      setLoadingMoreAlerts(false);
    }
  }, [isAuthenticated, loadingMoreAlerts, alerts.length]);

  useEffect(() => {
    void refreshData(true);
  }, [refreshData, section]);

  // Real-time Server-Sent Events subscription + periodic fallback poll
  useEffect(() => {
    if (!isAuthenticated || backendOffline) return;
    let cancelled = false;
    let es: EventSource | null = null;

    void (async () => {
      const streamUrl = await api.createFreshStreamUrl();
      if (cancelled || !streamUrl || typeof EventSource === 'undefined') return;
      es = new EventSource(streamUrl);
      es.addEventListener('connected', () => {
        if (!cancelled) {
          setLiveConnected(true);
          setBackendOffline(false);
        }
      });
      es.addEventListener('alert_created', () => void refreshData(false));
      es.addEventListener('detection_moderated', () => void refreshData(false));
      es.addEventListener('device_heartbeat', () => void refreshData(false));
      es.onerror = () => {
        if (cancelled) return;
        setLiveConnected(false);
        es?.close();
        es = null;
        void api.checkHealth().then((health) => {
          if (cancelled) return;
          if (!health) {
            setBackendOffline(true);
          } else {
            // Backend is up (e.g., JWT rotated or brief blip): reconnect with fresh token
            setStreamEpoch((n) => n + 1);
          }
        });
      };
    })();

    const timer = window.setInterval(() => {
      void refreshData(false);
    }, 15_000);
    return () => {
      cancelled = true;
      es?.close();
      setLiveConnected(false);
      window.clearInterval(timer);
    };
  }, [isAuthenticated, backendOffline, streamEpoch, refreshData]);

  // Automatic backend availability watchdog: detects when the parent starts the backend again
  useEffect(() => {
    if (!isAuthenticated || !backendOffline) return;
    let cancelled = false;
    const probe = async () => {
      const health = await api.checkHealth();
      if (!cancelled && health?.status === 'ok') {
        setBackendOffline(false);
        setStreamEpoch((n) => n + 1);
        void refreshData(false);
      }
    };
    const timer = window.setInterval(() => void probe(), 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isAuthenticated, backendOffline, refreshData]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Loading FamilyGuard...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthPage />;
  }

  const unreadAlertsCount = alerts.filter((a) => a.status === 'UNREAD').length;

  return (
    <Layout
      active={section}
      onSelect={setSection}
      unreadAlertsCount={unreadAlertsCount}
      liveConnected={liveConnected}
      backendOffline={backendOffline}
      onRetryConnection={() => {
        void api.checkHealth().then((health) => {
          if (health?.status === 'ok') {
            setBackendOffline(false);
            setStreamEpoch((n) => n + 1);
            void refreshData(false);
          }
        });
      }}
    >
      {loadError && !backendOffline && (
        <div className="mb-4 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">{loadError}</div>
      )}

      {section === 'overview' && (
        <OverviewPage
          usage={usage}
          devices={devices}
          alerts={alerts}
          detections={detections}
          onOpenDetections={() => setSection(unreadAlertsCount > 0 ? 'alerts' : 'moderation')}
        />
      )}
      {(section === 'devices' || section === 'health' || section === 'permissions') && (
        <DevicesPage profiles={profiles} devices={devices} onRefresh={() => refreshData(true)} />
      )}
      {section === 'screen-time' && <UsagePage usage={usage} mode="screen-time" />}
      {section === 'app-usage' && <UsagePage usage={usage} mode="app-usage" />}
      {section === 'installed-apps' && (
        <InstalledAppsPage
          data={installedApps}
          includeUninstalled={includeUninstalled}
          onToggleIncludeUninstalled={setIncludeUninstalled}
        />
      )}
      {section === 'moderation' && (
        <ContentDetectionsPage
          detections={detections}
          hasMore={detectionsHasMore}
          isLoadingMore={loadingMoreDetections}
          onLoadMore={() => void loadMoreDetections()}
          onRefresh={() => void refreshData(true)}
          isRefreshing={isRefreshing}
        />
      )}
      {section === 'alerts' && (
        <AlertsPage
          alerts={alerts}
          hasMore={alertsHasMore}
          isLoadingMore={loadingMoreAlerts}
          onLoadMore={() => void loadMoreAlerts()}
          onRefresh={() => void refreshData(true)}
          isRefreshing={isRefreshing}
        />
      )}
      {section === 'settings' && <SettingsPage />}
    </Layout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <DashboardShell />
    </AuthProvider>
  );
}
