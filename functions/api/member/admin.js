/**
 * GET /api/member/admin
 * Owner-only: returns all members with locker and subscription info.
 */
import { getSessionMember, d1, corsHeaders } from "./_auth.js";

async function stripe(env, path) {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  return res.json();
}

export async function onRequestGet({ request, env }) {
  try {
    const token = (request.headers.get("Authorization") || "").replace("Bearer ", "").trim();
    const owner = await getSessionMember(env, token);
    if (!owner || owner.role !== "owner")
      return Response.json({ ok: false, error: "Not authorized." }, { status: 403, headers: corsHeaders() });

    const members = await d1(env,
      "SELECT id, full_name, preferred_name, email, tier, locker_id, stripe_subscription_id, stripe_customer_id, created_at FROM members WHERE role = 'member' OR role IS NULL ORDER BY created_at ASC"
    );

    // Fetch live Stripe subscription status for each member
    const enriched = await Promise.all(members.map(async (m) => {
      let sub_status = null;
      let sub_amount = null;
      let sub_period_end = null;

      if (m.stripe_subscription_id) {
        try {
          const sub = await stripe(env, `/subscriptions/${m.stripe_subscription_id}`);
          sub_status     = sub.status;
          sub_amount     = sub.items?.data?.[0]?.price?.unit_amount;
          sub_period_end = sub.current_period_end;
        } catch (_) {}
      }

      return {
        id:             m.id,
        full_name:      m.full_name,
        preferred_name: m.preferred_name,
        email:          m.email,
        tier:           m.tier,
        locker_id:      m.locker_id,
        member_since:   m.created_at,
        sub_status,
        sub_amount,
        sub_period_end,
      };
    }));

    return Response.json({ ok: true, members: enriched }, { headers: corsHeaders() });
  } catch (e) {
    return Response.json({ ok: false, error: "Server error." }, { status: 500, headers: corsHeaders() });
  }
}
