/** Signature rows: mapping, the signature a mail uses, and writes that keep one default per address. */
import type { Signature, SignatureInput } from '@email-blast/api';
import { notFound, parseJson } from '../../lib/http';

export interface SignatureRow {
  id: string;
  name: string;
  text: string;
  logo_url: string | null;
  default_for: string;
  created_at: string;
  updated_at: string;
}

export function toSignature(r: SignatureRow): Signature {
  const d = parseJson<unknown>(r.default_for, []);
  return {
    id: r.id,
    name: r.name,
    text: r.text,
    logoUrl: r.logo_url,
    defaultFor: Array.isArray(d) ? d.map(String) : [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function getSignatureRow(db: D1Database, id: string): Promise<SignatureRow | null> {
  return db.prepare('SELECT * FROM signatures WHERE id = ?').bind(id).first<SignatureRow>();
}

/** The signature a mail from `from` carries: the chosen one, none (null), or the address's default (undefined). */
export async function findSignature(db: D1Database, choice: string | null | undefined, from: string): Promise<SignatureRow | null> {
  if (choice === null) return null;
  if (choice !== undefined) {
    const row = await getSignatureRow(db, choice);
    if (!row) throw notFound('Signature');
    return row;
  }
  return db
    .prepare('SELECT * FROM signatures WHERE EXISTS (SELECT 1 FROM json_each(signatures.default_for) WHERE value = ?) ORDER BY updated_at DESC LIMIT 1')
    .bind(from)
    .first<SignatureRow>();
}

/** Insert or replace one signature and take its default addresses away from every other signature. */
export function saveSignatureStmts(db: D1Database, id: string, input: SignatureInput, now: string): D1PreparedStatement[] {
  const defaults = JSON.stringify(input.defaultFor);
  return [
    db
      .prepare(
        `UPDATE signatures
            SET default_for = (SELECT json_group_array(value) FROM json_each(signatures.default_for)
                                WHERE value NOT IN (SELECT value FROM json_each(?))),
                updated_at = ?
          WHERE id <> ? AND EXISTS (SELECT 1 FROM json_each(signatures.default_for) WHERE value IN (SELECT value FROM json_each(?)))`,
      )
      .bind(defaults, now, id, defaults),
    db
      .prepare(
        `INSERT INTO signatures (id, name, text, logo_url, default_for, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, text = excluded.text, logo_url = excluded.logo_url,
                                       default_for = excluded.default_for, updated_at = excluded.updated_at`,
      )
      .bind(id, input.name, input.text, input.logoUrl, defaults, now, now),
  ];
}
