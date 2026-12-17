/**
 * Suppression writes (unsubscribe page, Resend webhook, manual adds). The rules come from core/suppression:
 * an address keeps its first record, and only a more severe reason (bounce, complaint) replaces a milder one.
 */
import { SUPPRESSION_REASONS, type SuppressionReason } from '@email-blast/api';
import { SUPPRESSION_REASON_RANK, canSelfResubscribe, normalizeSuppressionEmail } from '@email-blast/core/suppression';

const REASONS = SUPPRESSION_REASONS;
const rank = (col: string) => `CASE ${col} ${REASONS.map((r) => `WHEN '${r}' THEN ${SUPPRESSION_REASON_RANK[r]}`).join(' ')} ELSE 0 END`;
/** Reasons the person may lift through the resubscribe link (bounces and complaints need the operator). */
const SELF_LIFTABLE = REASONS.filter((r) => canSelfResubscribe(r));

export function suppressStmt(db: D1Database, email: string, reason: SuppressionReason, source: string, at: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO suppressions (email, reason, source, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(email) DO UPDATE SET reason = excluded.reason, source = excluded.source
       WHERE ${rank('excluded.reason')} > ${rank('suppressions.reason')}`,
    )
    .bind(normalizeSuppressionEmail(email), reason, source, at);
}

/** suppressStmt for many addresses (lowercased, distinct) in one statement. */
export function suppressManyStmt(db: D1Database, emails: string[], reason: SuppressionReason, source: string, at: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO suppressions (email, reason, source, created_at) SELECT value, ?2, ?3, ?4 FROM json_each(?1) WHERE true
       ON CONFLICT(email) DO UPDATE SET reason = excluded.reason, source = excluded.source
       WHERE ${rank('excluded.reason')} > ${rank('suppressions.reason')}`,
    )
    .bind(JSON.stringify(emails.map(normalizeSuppressionEmail)), reason, source, at);
}

/** Resubscribe: removes the entry only when its reason may be lifted by the person themselves. */
export function selfResubscribeStmt(db: D1Database, email: string): D1PreparedStatement {
  return db
    .prepare(`DELETE FROM suppressions WHERE email = ? AND reason IN (${SELF_LIFTABLE.map(() => '?').join(', ')})`)
    .bind(normalizeSuppressionEmail(email), ...SELF_LIFTABLE);
}

export async function getSuppressionReason(db: D1Database, email: string): Promise<SuppressionReason | null> {
  const row = await db.prepare('SELECT reason FROM suppressions WHERE email = ?').bind(normalizeSuppressionEmail(email)).first<{ reason: SuppressionReason }>();
  return row?.reason ?? null;
}
