import type { AppEnv } from '../../config/env.js';
import type { Logger } from '../../config/logger.js';
import type { INotificationRepository } from '../../database/repositories.js';
import type {
  INotificationProvider,
  ParentNotificationPayload,
} from './notification.interface.js';

function formatCategoryTitle(category: string): string {
  return category
    .toLowerCase()
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

/**
 * Formats a lock-screen-safe parent notification message.
 * Never includes raw sensitive text or unencrypted screenshot URLs.
 */
export function formatLockScreenSafeNotification(payload: ParentNotificationPayload): {
  title: string;
  body: string;
} {
  const categoryLabel = formatCategoryTitle(payload.category);
  const timeStr = new Date(payload.timestampIso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const title = `${payload.riskLevel} RISK ALERT — ${payload.appName}`;
  const body = [
    `Application: ${payload.appName}`,
    `Category: ${categoryLabel}`,
    `Time: ${timeStr}`,
    `Reason: ${payload.reason}`,
    `Action: ${payload.recommendedAction}`,
  ].join('\n');
  return { title, body };
}

/**
 * Primary production notification channel: Firebase Cloud Messaging (FCM).
 * Supports FCM HTTP v1 (projectId + OAuth token) or legacy server key when configured.
 */
export class FcmNotificationProvider implements INotificationProvider {
  readonly channel = 'FCM' as const;

  constructor(
    private readonly env: AppEnv,
    private readonly notifRepo: INotificationRepository,
  ) {}

  isConfigured(): boolean {
    return Boolean(
      (this.env.FCM_PROJECT_ID && this.env.FCM_OAUTH_ACCESS_TOKEN) || this.env.FCM_SERVER_KEY,
    );
  }

  async send(payload: ParentNotificationPayload): Promise<{ messageId: string }> {
    const tokens = await this.notifRepo.listPushTokensByUser(payload.userId);
    if (tokens.length === 0) {
      throw new Error('No FCM registration tokens registered for parent account.');
    }

    const { title, body } = formatLockScreenSafeNotification(payload);
    const targetToken = tokens[0];

    if (this.env.FCM_PROJECT_ID && this.env.FCM_OAUTH_ACCESS_TOKEN) {
      const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(
        this.env.FCM_PROJECT_ID,
      )}/messages:send`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.env.FCM_OAUTH_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          message: {
            token: targetToken,
            notification: { title, body },
            data: {
              alert_id: payload.alertId,
              app_name: payload.appName,
              category: payload.category,
              risk_level: payload.riskLevel,
              timestamp: payload.timestampIso,
            },
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`FCM v1 HTTP ${res.status}`);
      }
      const json = (await res.json()) as { name?: string };
      return { messageId: json.name ?? `fcm-${Date.now()}` };
    }

    if (this.env.FCM_SERVER_KEY) {
      const res = await fetch('https://fcm.googleapis.com/fcm/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `key=${this.env.FCM_SERVER_KEY}`,
        },
        body: JSON.stringify({
          registration_ids: tokens,
          notification: { title, body },
          data: {
            alert_id: payload.alertId,
            category: payload.category,
            risk_level: payload.riskLevel,
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`FCM legacy HTTP ${res.status}`);
      }
      const json = (await res.json()) as { multicast_id?: number | string };
      return { messageId: String(json.multicast_id ?? `fcm-${Date.now()}`) };
    }

    throw new Error('FCM credentials are not configured.');
  }
}

/**
 * Optional MVP testing adapter using Telegram Bot API.
 * Strictly for local MVP testing; FCM remains the primary production channel.
 */
export class TelegramNotificationProvider implements INotificationProvider {
  readonly channel = 'TELEGRAM' as const;

  constructor(private readonly env: AppEnv) {}

  isConfigured(): boolean {
    return Boolean(this.env.TELEGRAM_BOT_TOKEN && this.env.TELEGRAM_CHAT_ID);
  }

  async send(payload: ParentNotificationPayload): Promise<{ messageId: string }> {
    if (!this.env.TELEGRAM_BOT_TOKEN || !this.env.TELEGRAM_CHAT_ID) {
      throw new Error('Telegram bot token/chat ID not configured.');
    }
    const { title, body } = formatLockScreenSafeNotification(payload);
    const url = `https://api.telegram.org/bot${encodeURIComponent(
      this.env.TELEGRAM_BOT_TOKEN,
    )}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.env.TELEGRAM_CHAT_ID,
        text: `${title}\n\n${body}\n\nOpen the FamilyGuard Parent Dashboard to inspect full context.`,
      }),
    });
    if (!res.ok) {
      throw new Error(`Telegram HTTP ${res.status}`);
    }
    const json = (await res.json()) as { result?: { message_id?: number } };
    return { messageId: String(json.result?.message_id ?? `tg-${Date.now()}`) };
  }
}

export class NotificationService {
  private readonly providers: Array<{ provider: INotificationProvider; configured: boolean }>;

  constructor(
    private readonly notifRepo: INotificationRepository,
    private readonly env: AppEnv,
    private readonly logger: Logger,
    customProviders?: INotificationProvider[],
  ) {
    if (customProviders) {
      this.providers = customProviders.map((provider) => ({ provider, configured: true }));
    } else {
      const fcm = new FcmNotificationProvider(env, notifRepo);
      const tg = new TelegramNotificationProvider(env);
      this.providers = [
        { provider: fcm, configured: fcm.isConfigured() },
        { provider: tg, configured: tg.isConfigured() },
      ];
    }
  }

  getChannelStatus() {
    return {
      fcm_configured: Boolean(
        (this.env.FCM_PROJECT_ID && this.env.FCM_OAUTH_ACCESS_TOKEN) || this.env.FCM_SERVER_KEY,
      ),
      telegram_mvp_configured: Boolean(this.env.TELEGRAM_BOT_TOKEN && this.env.TELEGRAM_CHAT_ID),
      primary_channel: 'FCM',
    };
  }

  async registerPushToken(userId: string, token: string, platform: string): Promise<void> {
    await this.notifRepo.upsertPushToken(userId, token, platform);
  }

  async dispatchAlert(payload: ParentNotificationPayload): Promise<void> {
    const active = this.providers.filter((p) => p.configured);
    if (active.length === 0) {
      // Record queued/deferred status so notification_logs always maintains an audit trail
      await this.notifRepo.insertLog({
        alertId: payload.alertId,
        channel: 'FCM',
        deliveryStatus: 'QUEUED',
        errorMessage: 'No external push provider configured (visible in Parent Dashboard via SSE).',
      });
      return;
    }

    for (const { provider } of active) {
      try {
        const res = await provider.send(payload);
        await this.notifRepo.insertLog({
          alertId: payload.alertId,
          channel: provider.channel,
          deliveryStatus: 'SENT',
          providerMessageId: res.messageId,
          sentAt: new Date(),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Notification delivery failed';
        this.logger.warn(
          { err, channel: provider.channel, alertId: payload.alertId },
          'Parent notification delivery failed',
        );
        await this.notifRepo.insertLog({
          alertId: payload.alertId,
          channel: provider.channel,
          deliveryStatus: 'FAILED',
          errorMessage: msg.slice(0, 500),
        });
      }
    }
  }
}
