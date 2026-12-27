// REST API keys (Increment I). Keys look like ss_live_<48 hex chars>,
// are shown exactly once at creation, and are stored only as a SHA-256
// hash plus a short display prefix. Scopes: 'read' (GET endpoints) and
// 'write' (POST endpoints); a read+write key carries both. Keys can
// expire and can be revoked; last use is recorded (throttled).

import { Env, randomToken, sha256Hex } from "./core";

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_by: string;
  created_at: string;
}

export function parseScopes(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s === "read" || s === "write");
}

export async function createApiKey(
  env: Env,
  input: {
    name: string;
    scopes: string[];
    expiresAt: string | null;
    createdBy: string;
  },
): Promise<{ id: string; plaintext: string; prefix: string }> {
  const plaintext = `ss_live_${randomToken(24)}`;
  const prefix = plaintext.slice(0, 16);
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO api_keys
       (id, name, key_prefix, key_hash, scopes, expires_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      input.name.slice(0, 80),
      prefix,
      await sha256Hex(plaintext),
      input.scopes.join(","),
      input.expiresAt,
      input.createdBy,
    )
    .run();
  return { id, plaintext, prefix };
}

export type ApiKeyAuth =
  | { ok: true; key: ApiKeyRow; scopes: string[] }
  | { ok: false; status: 401; code: string; message: string };

// Bearer-token authentication for /api/v1/*. Every failure is a 401
// with a machine-readable code; scope failures are the caller's 403.
export async function authenticateApiKey(
  env: Env,
  authorizationHeader: string | undefined,
): Promise<ApiKeyAuth> {
  const match = /^Bearer\s+(.+)$/i.exec((authorizationHeader ?? "").trim());
  if (!match) {
    return {
      ok: false,
      status: 401,
      code: "missing_api_key",
      message: "Send an API key as: Authorization: Bearer ss_live_...",
    };
  }
  const presented = match[1].trim();
  const row = await env.DB.prepare(
    "SELECT * FROM api_keys WHERE key_hash = ?",
  )
    .bind(await sha256Hex(presented))
    .first<ApiKeyRow>();
  if (!row) {
    return {
      ok: false,
      status: 401,
      code: "invalid_api_key",
      message: "That API key is not recognised.",
    };
  }
  if (row.revoked_at) {
    return {
      ok: false,
      status: 401,
      code: "revoked_api_key",
      message: "That API key has been revoked.",
    };
  }
  if (
    row.expires_at &&
    row.expires_at <= new Date().toISOString().replace("T", " ").slice(0, 19)
  ) {
    return {
      ok: false,
      status: 401,
      code: "expired_api_key",
      message: "That API key has expired.",
    };
  }
  // Throttled last-used touch (at most one write per key per 5 min).
  await env.DB.prepare(
    `UPDATE api_keys SET last_used_at = datetime('now')
     WHERE id = ?
       AND (last_used_at IS NULL OR last_used_at < datetime('now', '-5 minutes'))`,
  )
    .bind(row.id)
    .run()
    .catch(() => undefined);
  return { ok: true, key: row, scopes: parseScopes(row.scopes) };
}
