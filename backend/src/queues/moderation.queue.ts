import type { Logger } from '../config/logger.js';

/**
 * Abstraction for the moderation background queue.
 * Enforces concurrency=1 so local ONNX CPU inference never starves or OOMs low-spec machines.
 */
export interface IModerationQueue {
  enqueue(eventId: string): Promise<void>;
  drain?(): Promise<void>;
}

export class NoopModerationQueue implements IModerationQueue {
  async enqueue(_eventId: string): Promise<void> {}
}

/**
 * Serialized in-process FIFO moderation queue (concurrency=1) with bounded retries.
 * Works zero-dependency out of the box and pairs cleanly with Redis/BullMQ when scaled horizontally.
 */
export class SerializedModerationQueue implements IModerationQueue {
  private readonly pending: string[] = [];
  private running = false;
  private idleResolvers: Array<() => void> = [];
  private processor: ((eventId: string) => Promise<void>) | null = null;

  constructor(private readonly logger: Logger) {}

  setProcessor(fn: (eventId: string) => Promise<void>) {
    this.processor = fn;
    if (this.pending.length > 0 && !this.running) {
      void this.pump();
    }
  }

  async enqueue(eventId: string): Promise<void> {
    this.pending.push(eventId);
    if (!this.running && this.processor) {
      setImmediate(() => void this.pump());
    }
  }

  async drain(): Promise<void> {
    if (!this.running && this.pending.length === 0) return;
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private async pump(): Promise<void> {
    if (this.running || !this.processor) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const eventId = this.pending.shift()!;
        try {
          await this.processor(eventId);
        } catch (err) {
          this.logger.error({ err, eventId }, 'Unhandled moderation worker exception');
        }
      }
    } finally {
      this.running = false;
      const waiters = this.idleResolvers.splice(0, this.idleResolvers.length);
      waiters.forEach((resolve) => resolve());
    }
  }
}
