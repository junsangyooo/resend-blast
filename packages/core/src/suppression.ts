/**
 * Suppression rules for unsubscribes / bounces / spam complaints (pure — no storage).
 * Addresses on the suppression list are excluded at the send dedupe step.
 * Sources: user unsubscribe, Resend webhook (bounced/complained), manual add (opt-out requests received by email, etc.).
 * Scope: company-wide. Addresses on the list are excluded no matter which sender is used.
 *
 * The Worker stores the list in D1 and applies these rules in SQL (apps/worker/src/services/sends/suppressions.ts):
 * an existing entry keeps its time and only moves to a more severe reason.
 */

import type { SuppressionReason } from "@email-blast/api";

/** Key used for the list (lowercase, trimmed). */
export function normalizeSuppressionEmail(email: string): string {
  return String(email ?? "").toLowerCase().trim();
}

/** Severity: a later complaint/bounce must not stay hidden behind an earlier unsubscribe. */
export const SUPPRESSION_REASON_RANK: Record<SuppressionReason, number> = { manual: 1, unsubscribe: 1, bounce: 2, complaint: 3 };

/** Reasons a person may lift themselves (resubscribe link). Bounces/complaints need an admin. */
export function canSelfResubscribe(reason: SuppressionReason | undefined): boolean {
  return reason === "unsubscribe" || reason === "manual";
}
