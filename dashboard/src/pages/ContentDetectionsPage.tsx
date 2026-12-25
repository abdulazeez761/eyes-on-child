import type { ContentDetectionItem } from '../api/types';
import { AuthorizedScreenshotViewer } from '../components/AuthorizedScreenshotViewer';

const RISK_STYLES: Record<string, string> = {
  CRITICAL: 'bg-rose-100 text-rose-800',
  HIGH: 'bg-orange-100 text-orange-800',
  MEDIUM: 'bg-amber-100 text-amber-800',
  LOW: 'bg-slate-100 text-slate-700',
};

export function ContentDetectionsPage({
  detections,
  hasMore,
  isLoadingMore,
  onLoadMore,
  onRefresh,
  isRefreshing,
}: {
  detections: ContentDetectionItem[];
  hasMore: boolean;
  isLoadingMore: boolean;
  onLoadMore: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Content Detections & Moderation History</h2>
          <p className="text-sm text-slate-500">
            Showing {detections.length} newest detection(s) (sorted newest → oldest, loaded 20 at a
            time).
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {isRefreshing ? 'Refreshing...' : 'Refresh Now'}
        </button>
      </div>

      {detections.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm font-medium text-slate-700">No suspicious content detections yet.</p>
          <p className="mt-1 text-xs text-slate-500">
            Enable the FamilyGuard Content Safety Accessibility service on the child device to screen
            available visible text on Instagram, Facebook, and YouTube.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {detections.map((item) => {
            const finalLevel = item.moderation?.risk_level ?? item.client_risk.level ?? 'LOW';
            return (
              <div key={item.event_id} className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        RISK_STYLES[finalLevel] ?? RISK_STYLES.LOW
                      }`}
                    >
                      {item.moderation ? `AI Verdict: ${finalLevel}` : `On-Device Hint: ${finalLevel}`}
                      {item.moderation
                        ? ` (${Math.round(item.moderation.confidence * 100)}%)`
                        : item.client_risk.score !== null
                          ? ` (${item.client_risk.score})`
                          : ''}
                    </span>
                    <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                      {item.source_app.app_name}
                    </span>
                    {item.capture_source === 'VIDEO_OCR' && (
                      <span className="rounded-md bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-700">
                        Video / Reel OCR
                      </span>
                    )}
                    {item.capture_source === 'VISUAL_FRAME' && (
                      <span className="rounded-md bg-fuchsia-50 px-2 py-0.5 text-xs font-medium text-fuchsia-700">
                        Visual Reel / Video AI
                      </span>
                    )}
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                      Status: {item.moderation_status}
                    </span>
                    {item.screenshot_media_ref && (
                      <span className="rounded-md bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-700">
                        Screenshot Attached
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-slate-400">
                    {item.device_name} • {new Date(item.timestamp).toLocaleString()}
                  </span>
                </div>

                <p className="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
                  {item.text_excerpt}
                </p>

                {item.moderation && (
                  <div className="mt-2 rounded-lg border border-slate-100 bg-slate-50/70 p-3 text-xs text-slate-700">
                    <div className="flex flex-wrap items-center justify-between gap-1 font-medium text-slate-900">
                      <span>
                        {item.moderation.stage} • {item.moderation.provider}
                        {item.moderation.model_name ? ` (${item.moderation.model_name})` : ''}
                      </span>
                      {item.moderation.latency_ms !== null && (
                        <span className="text-slate-400">{item.moderation.latency_ms}ms</span>
                      )}
                    </div>
                    {item.moderation.reason && (
                      <p className="mt-1 text-slate-600">{item.moderation.reason}</p>
                    )}
                    {item.moderation.recommended_action && (
                      <p className="mt-1 text-blue-800">
                        Guidance: {item.moderation.recommended_action}
                      </p>
                    )}
                  </div>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {(item.moderation?.categories.length
                    ? item.moderation.categories
                    : item.client_risk.categories
                  ).map((cat) => (
                    <span
                      key={cat}
                      className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700"
                    >
                      {cat}
                    </span>
                  ))}
                  {item.matched_rules.map((rule) => (
                    <span
                      key={rule}
                      className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-500"
                    >
                      {rule}
                    </span>
                  ))}
                </div>

                {item.screenshot_media_ref && (
                  <AuthorizedScreenshotViewer mediaRef={item.screenshot_media_ref} />
                )}
              </div>
            );
          })}

          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={isLoadingMore}
                className="rounded-lg border border-slate-300 bg-white px-5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {isLoadingMore ? 'Loading older detections...' : 'Load 20 Older Detections'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
