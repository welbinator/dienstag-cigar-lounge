/**
 * POST /api/member/login
 * Body: { email, password }
 * Returns: { ok, token, member: { full_name, email, tier } }
 */
import { d1, verifyPassword, createSession, corsHeaders } from "./_auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const { email, password } = await request.json();
    if (!email || !password)
      return Response.json({ ok: false, error: "Email and password required." }, { status: 400, headers: corsHeaders() });

    const rows = await d1(env, "SELECT * FROM members WHERE email = ?", [email.trim().toLowerCase()]);
    const member = rows[0];

    if (!member) return Response.json({ ok: false, error: "Invalid email or password." }, { status: 401, headers: corsHeaders() });

    const valid = await verifyPassword(password, member.password_hash);
    if (!valid) return Response.json({ ok: false, error: "Invalid email or password." }, { status: 401, headers: corsHeaders() });

    const token = await createSession(env, member.id);

    return Response.json({
      ok: true,
      token,
      role: member.role || "member",
      member: { full_name: member.full_name, email: member.email, tier: member.tier, role: member.role || "member" },
    }, { headers: corsHeaders() });
  } catch (e) {
    return Response.json({ ok: false, error: "Server error." }, { status: 500, headers: corsHeaders() });
  }
}
