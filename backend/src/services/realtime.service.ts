import type { Response } from 'express';

interface SseClient {
  id: string;
  userId: string;
  res: Response;
  heartbeatTimer: ReturnType<typeof setInterval>;
}

/**
 * Lightweight Server-Sent Events (SSE) hub for real-time Parent Dashboard updates.
 * Strictly isolated by authenticated parent userId.
 */
export class RealtimeEventHub {
  private readonly clientsByUser = new Map<string, Set<SseClient>>();

  subscribe(userId: string, clientId: string, res: Response): () => void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ status: 'connected' })}\n\n`);

    const heartbeatTimer = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        cleanup();
      }
    }, 25_000);
    heartbeatTimer.unref();

    const client: SseClient = { id: clientId, userId, res, heartbeatTimer };
    let bucket = this.clientsByUser.get(userId);
    if (!bucket) {
      bucket = new Set();
      this.clientsByUser.set(userId, bucket);
    }
    bucket.add(client);

    const cleanup = () => {
      clearInterval(heartbeatTimer);
      const set = this.clientsByUser.get(userId);
      if (set) {
        set.delete(client);
        if (set.size === 0) this.clientsByUser.delete(userId);
      }
    };

    res.on('close', cleanup);
    return cleanup;
  }

  publishToUser(userId: string, eventName: string, payload: Record<string, unknown>): void {
    const clients = this.clientsByUser.get(userId);
    if (!clients || clients.size === 0) return;
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      try {
        client.res.write(serialized);
      } catch {
        // Broken pipe cleaned up on close
      }
    }
  }

  closeAll(): void {
    for (const bucket of this.clientsByUser.values()) {
      for (const client of bucket) {
        clearInterval(client.heartbeatTimer);
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
    this.clientsByUser.clear();
  }
}
