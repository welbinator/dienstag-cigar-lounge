/**
 * Shared auth helpers for CF Pages Functions.
 * Password hashing: PBKDF2-SHA256 via Web Crypto (works in Workers runtime).
 * Sessions: random UUID token stored in D1, 30-day expiry.
 */

const D1_URL = (env) =>
  `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`;

export async function d1(env, sql, params = []) {
  const res = await fetch(D1_URL(env), {
    method: "POST",
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  const d = await res.json();
  if (!d.success) throw new Error(JSON.stringify(d.errors));
  return d.result?.[0]?.results ?? [];
}

export async function hashPassword(password) {
  const salt = crypto.randomUUID().replace(/-/g, "");
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
    key, 256
  );
  const hash = btoa(String.fromCharCode(...new Uint8Array(bits)));
  return `${salt}:${hash}`;
}

export async function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
    key, 256
  );
  const computed = btoa(String.fromCharCode(...new Uint8Array(bits)));
  return computed === hash;
}

export async function createSession(env, memberId) {
  const token = crypto.randomUUID() + "-" + crypto.randomUUID();
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  await d1(env,
    "INSERT INTO member_sessions (token, member_id, expires_at, created_at) VALUES (?,?,?,?)",
    [token, memberId, expires.toISOString(), now.toISOString()]
  );
  return token;
}

export async function getSessionMember(env, token) {
  if (!token) return null;
  const rows = await d1(env,
    "SELECT m.* FROM members m JOIN member_sessions s ON s.member_id = m.id WHERE s.token = ? AND s.expires_at > ?",
    [token, new Date().toISOString()]
  );
  return rows[0] || null;
}

export function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/json",
  };
}
