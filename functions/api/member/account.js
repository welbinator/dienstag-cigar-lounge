/**
 * GET /api/member/account
 * Header: Authorization: Bearer <token>
 * Returns: { ok, member, subscription, invoices }
 * Fetches live data from Stripe for subscription details + payment history.
 */
import { getSessionMember, corsHeaders } from "./_auth.js";

async function stripe(env, path) {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  return res.json();
}

export async function onRequestGet({ request, env }) {
  try {
    const token = (request.headers.get("Authorization") || "").replace("Bearer ", "").trim();
    const member = await getSessionMember(env, token);
    if (!member) return Response.json({ ok: false, error: "Not authenticated." }, { status: 401, headers: corsHeaders() });

    let subscription = null;
    let invoices = [];

    if (member.stripe_subscription_id) {
      const sub = await stripe(env, `/subscriptions/${member.stripe_subscription_id}?expand[]=latest_invoice`);
      if (sub.id) {
        subscription = {
          id: sub.id,
          status: sub.status,
          tier: sub.metadata?.tier || member.tier,
          current_period_end: sub.current_period_end,
          cancel_at_period_end: sub.cancel_at_period_end,
          amount: sub.items?.data?.[0]?.price?.unit_amount,
          currency: sub.items?.data?.[0]?.price?.currency || "usd",
        };
      }

      const inv = await stripe(env, `/invoices?customer=${member.stripe_customer_id}&limit=10`);
      if (inv.data) {
        invoices = inv.data.map((i) => ({
          id: i.id,
          amount_paid: i.amount_paid,
          currency: i.currency,
          status: i.status,
          created: i.created,
          invoice_pdf: i.invoice_pdf,
          hosted_invoice_url: i.hosted_invoice_url,
        }));
      }
    }

    return Response.json({
      ok: true,
      member: {
        full_name: member.full_name,
        preferred_name: member.preferred_name,
        email: member.email,
        tier: member.tier,
        locker_id: member.locker_id,
        created_at: member.created_at,
      },
      subscription,
      invoices,
    }, { headers: corsHeaders() });
  } catch (e) {
    return Response.json({ ok: false, error: "Server error." }, { status: 500, headers: corsHeaders() });
  }
}
