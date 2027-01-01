/**
 * POST /api/member/cancel
 * Header: Authorization: Bearer <token>
 * Cancels the member's Stripe subscription at period end (they keep access until it expires).
 */
import { getSessionMember, d1, corsHeaders } from "./_auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const token = (request.headers.get("Authorization") || "").replace("Bearer ", "").trim();
    const member = await getSessionMember(env, token);
    if (!member) return Response.json({ ok: false, error: "Not authenticated." }, { status: 401, headers: corsHeaders() });

    if (!member.stripe_subscription_id)
      return Response.json({ ok: false, error: "No active subscription found." }, { status: 400, headers: corsHeaders() });

    // Cancel at period end — member keeps access until current period expires
    const res = await fetch(`https://api.stripe.com/v1/subscriptions/${member.stripe_subscription_id}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "cancel_at_period_end=true",
    });
    const sub = await res.json();

    if (sub.cancel_at_period_end) {
      return Response.json({
        ok: true,
        message: "Your membership will end at the close of your current billing period. You will not be charged again.",
        current_period_end: sub.current_period_end,
      }, { headers: corsHeaders() });
    }

    return Response.json({ ok: false, error: "Could not cancel. Please contact support." }, { status: 500, headers: corsHeaders() });
  } catch (e) {
    return Response.json({ ok: false, error: "Server error." }, { status: 500, headers: corsHeaders() });
  }
}
