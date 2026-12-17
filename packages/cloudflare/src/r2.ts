/** R2 buckets. Without an R2 subscription every call fails with 10042 (`r2_not_entitled`). */
import type { Cloudflare } from './client.ts';
import { isCloudflareError } from './errors.ts';

export interface Bucket {
  name: string;
  creation_date?: string;
}

/** Dashboard page where R2 is enabled (the free tier still asks for a payment method at checkout). */
export const r2DashboardUrl = (accountId: string) => `https://dash.cloudflare.com/${accountId}/r2/overview`;

export async function findBucket(cf: Cloudflare, accountId: string, name: string): Promise<Bucket | null> {
  const res = await cf.get<{ buckets: Bucket[] }>(`/accounts/${accountId}/r2/buckets`, { name_contains: name, per_page: 1000 });
  return (res?.buckets ?? []).find((b) => b.name === name) ?? null;
}

/** Returns whether the bucket was created now. A name taken meanwhile (10073) counts as existing. */
export async function ensureBucket(cf: Cloudflare, accountId: string, name: string): Promise<{ created: boolean }> {
  if (await findBucket(cf, accountId, name)) return { created: false };
  try {
    await cf.send('POST', `/accounts/${accountId}/r2/buckets`, { name });
    return { created: true };
  } catch (e) {
    if (isCloudflareError(e, 'conflict')) return { created: false };
    throw e;
  }
}

/** Cheap read: true when R2 is usable, false on 10042. Other failures throw. */
export async function r2Enabled(cf: Cloudflare, accountId: string): Promise<boolean> {
  try {
    await cf.get(`/accounts/${accountId}/r2/buckets`, { per_page: 1 });
    return true;
  } catch (e) {
    if (isCloudflareError(e, 'r2_not_entitled')) return false;
    throw e;
  }
}
