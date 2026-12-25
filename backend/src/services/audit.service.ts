import type { IAuditRepository } from '../database/repositories.js';

export class AuditService {
  constructor(private readonly auditRepo: IAuditRepository) {}

  async log(params: {
    userId: string | null;
    actorType: 'PARENT' | 'DEVICE' | 'SYSTEM';
    actorId: string | null;
    action: string;
    resourceType?: string;
    resourceId?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await this.auditRepo.record(params);
  }
}
