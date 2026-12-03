import type { Db } from './db.js';

export interface AuditEntry {
  userId: string | null;
  action: string;
  entity?: string;
  entityId?: string;
  details?: Record<string, unknown>;
  ip?: string;
}

/** Grava uma linha no registro de auditoria. Nunca colocar senhas ou chaves em `details`. */
export async function audit(db: Db, e: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs (user_id, action, entity, entity_id, details, ip)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [e.userId, e.action, e.entity ?? null, e.entityId ?? null, JSON.stringify(e.details ?? {}), e.ip ?? null],
  );
}
