/**
 * Who a bulk send goes to, worked out in SQL so the Worker never loops over thousands of rows (10 ms CPU):
 * extra addresses first, then list members in list order; minus excluded lists and addresses; one row per
 * address (the first entry wins, but the first non-empty name and fields are kept, so a name fixed in the
 * send screen wins); then flags: suppressed (never sent) and prior (already got this template: sent, or
 * queued in a scheduled/sending/paused send).
 */
export interface RecipientQuery {
  listIds: string[];
  excludeListIds: string[];
  /** Valid, lowercased extra addresses in screen order. */
  extra: { email: string; name: string | null }[];
  /** Lowercased. */
  excludeEmails: string[];
  templateId: string;
  skipPrior: boolean;
  /** The send being created (never prior to itself); '' for a preview. */
  sendId: string;
}

/** ?1 extra · ?2 lists · ?3 excluded lists · ?4 excluded addresses · ?5 template · ?6 skip prior · ?7 send id */
const CTE = `
WITH src AS (
  SELECT lower(trim(json_extract(j.value, '$.email'))) AS email, json_extract(j.value, '$.name') AS name,
         '{}' AS fields, 0 AS grp, CAST(j.key AS INTEGER) AS pos
    FROM json_each(?1) AS j
  UNION ALL
  SELECT m.email, m.name, m.fields, 1, m.rowid FROM list_members m WHERE m.list_id IN (SELECT value FROM json_each(?2))
),
kept AS (
  SELECT * FROM src
   WHERE email NOT IN (SELECT value FROM json_each(?4))
     AND email NOT IN (SELECT x.email FROM list_members x WHERE x.list_id IN (SELECT value FROM json_each(?3)))
),
ranked AS (
  SELECT email, grp, pos,
         ROW_NUMBER() OVER (PARTITION BY email ORDER BY grp, pos) AS rn,
         FIRST_VALUE(name) OVER (PARTITION BY email ORDER BY COALESCE(name, '') = '', grp, pos) AS name,
         FIRST_VALUE(fields) OVER (PARTITION BY email ORDER BY fields = '{}', grp, pos) AS fields
    FROM kept
),
flagged AS (
  SELECT email, name, fields, grp, pos,
         EXISTS (SELECT 1 FROM suppressions s WHERE s.email = ranked.email) AS suppressed,
         EXISTS (SELECT 1 FROM send_recipients pr JOIN sends ps ON ps.id = pr.send_id
                  WHERE pr.email = ranked.email AND ps.template_id = ?5 AND ps.id <> ?7
                    AND (pr.status = 'sent' OR (pr.status = 'queued' AND ps.status IN ('scheduled', 'sending', 'paused')))) AS prior
    FROM ranked WHERE rn = 1
),
eligible AS (
  SELECT flagged.*, NOT suppressed AND NOT (?6 AND prior) AS ok FROM flagged
)`;

function binds(q: RecipientQuery): unknown[] {
  return [
    JSON.stringify(q.extra),
    JSON.stringify(q.listIds),
    JSON.stringify(q.excludeListIds),
    JSON.stringify(q.excludeEmails),
    q.templateId,
    q.skipPrior ? 1 : 0,
    q.sendId,
  ];
}

export interface RecipientCounts {
  /** Entries after explicit exclusions, duplicates included. */
  entries: number;
  unique: number;
  suppressed: number;
  /** Not suppressed and already received (skipped only when skipPrior). */
  prior: number;
  /** Not suppressed, not skipped as prior. */
  eligible: number;
  /** Eligible without a name ({{name}} would be blank). */
  nameless: number;
}

export function countRecipientsStmt(db: D1Database, q: RecipientQuery): D1PreparedStatement {
  return db
    .prepare(
      `${CTE}
       SELECT (SELECT COUNT(*) FROM kept) AS entries, COUNT(*) AS "unique",
              COALESCE(SUM(suppressed), 0) AS suppressed, COALESCE(SUM(NOT suppressed AND prior), 0) AS prior,
              COALESCE(SUM(ok), 0) AS eligible, COALESCE(SUM(ok AND COALESCE(name, '') = ''), 0) AS nameless
         FROM eligible`,
    )
    .bind(...binds(q));
}

export const FLAGGED_MAX = 1000;

export function flaggedRecipientsStmt(db: D1Database, q: RecipientQuery): D1PreparedStatement {
  return db
    .prepare(
      `${CTE}
       SELECT email, CASE WHEN suppressed THEN 'suppressed' ELSE 'prior' END AS reason
         FROM eligible WHERE suppressed OR prior ORDER BY grp, pos LIMIT ${FLAGGED_MAX}`,
    )
    .bind(...binds(q));
}

export type FlaggedRow = { email: string; reason: 'suppressed' | 'prior' };

/**
 * Copy the recipients into send_recipients, queue order = screen order. `cap` ≥ 0 queues only that many
 * (the rest are skipped as over_cap); -1 queues every eligible one (schedules: limits are checked when they run).
 */
export function insertRecipientsStmt(db: D1Database, q: RecipientQuery, cap: number): D1PreparedStatement {
  return db
    .prepare(
      `${CTE}
       INSERT INTO send_recipients (send_id, email, name, fields, status, skip_reason)
       SELECT ?7, email, name, fields,
              CASE WHEN ok AND (?8 < 0 OR n <= ?8) THEN 'queued' ELSE 'skipped' END,
              CASE WHEN suppressed THEN 'suppressed' WHEN NOT ok THEN 'prior' WHEN ?8 >= 0 AND n > ?8 THEN 'over_cap' END
         FROM (SELECT eligible.*, ROW_NUMBER() OVER (PARTITION BY ok ORDER BY grp, pos) AS n FROM eligible)
        -- Only when the send row went in (POST /sends inserts it in the same batch, unless a duplicate came first).
        WHERE EXISTS (SELECT 1 FROM sends WHERE id = ?7)
        ORDER BY grp, pos`,
    )
    .bind(...binds(q), cap);
}

/**
 * When a send starts (a schedule) or resumes (stopped, paused, failed), skip as prior its untried recipients who got
 * the same template from another send meanwhile: sent, or queued in a scheduled/sending/paused one (the rule above).
 * Runs in the batch that sets status 'sending' with started_at = `startedAt`, and only when that UPDATE did.
 */
export function skipPriorStmt(db: D1Database, sendId: string, templateId: string, startedAt: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE send_recipients SET status = 'skipped', skip_reason = 'prior'
        WHERE send_id = ?1 AND status = 'queued' AND attempt_at IS NULL
          AND EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'sending' AND started_at = ?2)
          AND EXISTS (SELECT 1 FROM send_recipients pr JOIN sends ps ON ps.id = pr.send_id
                       WHERE pr.email = send_recipients.email AND ps.template_id = ?3 AND ps.id <> ?1
                         AND (pr.status = 'sent' OR (pr.status = 'queued' AND ps.status IN ('scheduled', 'sending', 'paused'))))`,
    )
    .bind(sendId, startedAt, templateId);
}
