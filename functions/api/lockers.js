/**
 * GET  /api/lockers  — returns all locker statuses (public)
 * POST /api/lockers  — internal: reserve a locker atomically (called from apply.js)
 *
 * Required Pages secrets:
 *   CF_ACCOUNT_ID
 *   CF_D1_LOCKERS_DB_ID
 *   CF_API_TOKEN
 */

const D1_URL = (env) =>
  `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`;

async function d1(env, sql, params = []) {
  const res = await fetch(D1_URL(env), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.CF_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, params }),
  });
  const d = await res.json();
  if (!d.success) throw new Error(JSON.stringify(d.errors));
  return d.result?.[0]?.results ?? [];
}

export async function onRequestGet({ env }) {
  try {
    const rows = await d1(env, "SELECT id, status, member_name FROM lockers ORDER BY id");
    return Response.json({ ok: true, lockers: rows });
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}

// Internal POST: atomically claim a locker. Returns {ok, error?}
export async function onRequestPost({ request, env }) {
  try {
    const { locker_id, member_name, member_email } = await request.json();
    if (!locker_id) return Response.json({ ok: false, error: "locker_id required" }, { status: 400 });

    // Atomic claim: only succeeds if still available
    const now = new Date().toISOString();
    await d1(env,
      "UPDATE lockers SET status='reserved', member_name=?, member_email=?, reserved_at=? WHERE id=? AND status='available'",
      [member_name || "", member_email || "", now, locker_id]
    );

    // Check if our update landed
    const rows = await d1(env, "SELECT status, member_email FROM lockers WHERE id=?", [locker_id]);
    const locker = rows[0];

    if (!locker) return Response.json({ ok: false, error: "Locker not found." }, { status: 404 });

    if (locker.status === "reserved" && locker.member_email === (member_email || "")) {
      return Response.json({ ok: true });
    }

    // Someone else got it
    return Response.json({
      ok: false,
      error: "That locker was just reserved by someone else. Please choose another.",
      code: "locker_taken",
    }, { status: 409 });

  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}
