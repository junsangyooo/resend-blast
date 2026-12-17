/** UTC calendar helpers. send_counts days and the carriers' daily quotas use UTC. */
export const utcDay = (now: Date) => now.toISOString().slice(0, 10);
export const monthStart = (now: Date) => `${now.toISOString().slice(0, 7)}-01`;
export const nextUtcMidnight = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
export const nextMonthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
