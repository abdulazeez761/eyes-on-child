import type { RiskLevel } from '../../database/types.js';

export interface ParentNotificationPayload {
  alertId: string;
  userId: string;
  appName: string;
  category: string;
  riskLevel: RiskLevel;
  timestampIso: string;
  reason: string;
  recommendedAction: string;
  /** Lock-screen safe: raw sensitive content is omitted by default. */
  includeRawContent: false;
}

/** Provider-agnostic notifier interface (FCM primary, Telegram optional MVP in Phase 5). */
export interface INotificationProvider {
  readonly channel: 'FCM' | 'TELEGRAM';
  send(payload: ParentNotificationPayload): Promise<{ messageId: string }>;
}
