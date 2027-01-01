/**
 * Stripe Webhook Handler — CF Pages Function
 *
 * Receives subscription lifecycle events from Stripe and sends
 * notification emails via Brevo to membership@dienstagcigars.com.
 *
 * Setup in Stripe dashboard:
 *   Developers > Webhooks > Add endpoint
 *   URL: https://dienstagcigar.com/api/stripe-webhook
 *   Events to send:
 *     checkout.session.completed
 *     customer.subscription.deleted
 *     customer.subscription.updated
 *     invoice.payment_failed
 *
 * Required Pages secrets:
 *   STRIPE_WEBHOOK_SECRET  — from Stripe webhook endpoint config (whsec_...)
 *   BREVO_API_KEY          — for notification emails
 */

export async function onRequestPost(context) {
  const { request, env } = context;

  const rawBody = await request.text();
  const sigHeader = request.headers.get("stripe-signature") || "";
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;

  // ── Signature verification ────────────────────────────────────────────────
  if (webhookSecret) {
    const verified = await verifyStripeSignature(sigHeader, rawBody, webhookSecret);
    if (!verified) {
      console.warn("Stripe webhook: signature verification failed");
      return new Response("Unauthorized", { status: 401 });
    }
  } else {
    console.warn("STRIPE_WEBHOOK_SECRET not set — skipping verification (dev only)");
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const type   = event.type || "";
  const object = event.data?.object || {};

  console.log("Stripe webhook:", type);

  switch (type) {

    case "checkout.session.completed": {
      // A new member completed the Stripe checkout flow
      const customerEmail = object.customer_email || object.customer_details?.email || "";
      const customerId    = object.customer || "";
      const meta          = object.metadata || {};
      const sub           = object.subscription || "";
      const sessionId     = object.id || "";

      // Promote pending_member → full member account in D1
      if (sessionId && env.CF_ACCOUNT_ID && env.CF_D1_LOCKERS_DB_ID) {
        try {
          const pending = await d1fetch(env,
            "SELECT * FROM pending_members WHERE checkout_session_id = ?", [sessionId]);
          if (pending[0]) {
            const pm = pending[0];
            await d1fetch(env,
              `INSERT OR REPLACE INTO members
               (email, password_hash, full_name, preferred_name, tier, locker_id,
                stripe_customer_id, stripe_subscription_id, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?)`,
              [pm.email, pm.password_hash, pm.full_name, pm.preferred_name,
               pm.tier, pm.locker_id, customerId, sub,
               pm.created_at, new Date().toISOString()]
            );
            await d1fetch(env, "DELETE FROM pending_members WHERE checkout_session_id = ?", [sessionId]);
          }
        } catch (e) {
          console.error("member account creation error:", e);
        }
      }

      await notify(env, {
        subject: `New Dienstag member: ${meta.full_name || customerEmail} (${meta.tier || "unknown tier"})`,
        body: `
          <p>A new membership subscription was completed through Stripe checkout.</p>
          <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px;">
            ${row("Full name",      meta.full_name)}
            ${row("Preferred name", meta.preferred_name)}
            ${row("Email",          customerEmail)}
            ${row("Mobile",         meta.mobile)}
            ${row("Tier",           meta.tier)}
            ${row("Locker",         meta.locker_id ? `#${meta.locker_id}` : "None")}
            ${row("Subscription ID",sub)}
          </table>
          <p style="color:#888;font-size:12px;margin-top:16px;">View in <a href="https://dashboard.stripe.com/subscriptions/${esc(sub)}">Stripe dashboard</a>.</p>
        `,
      });
      break;
    }

    case "customer.subscription.deleted": {
      const customerId = object.customer || "";
      const meta       = object.metadata || {};
      // Release the locker back to available
      if (meta.locker_id && env.CF_ACCOUNT_ID && env.CF_D1_LOCKERS_DB_ID) {
        await d1Release(env, meta.locker_id);
      }
      await notify(env, {
        subject: `Membership cancelled: ${meta.full_name || customerId} (${meta.tier || ""})`,
        body: `
          <p>A Dienstag membership was cancelled in Stripe.</p>
          <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px;">
            ${row("Name",           meta.full_name)}
            ${row("Tier",           meta.tier)}
            ${row("Locker",         meta.locker_id ? `#${meta.locker_id}` : "None")}
            ${row("Subscription ID",object.id)}
            ${row("Status",         object.status)}
          </table>
        `,
      });
      break;
    }

    case "invoice.payment_failed": {
      const customerEmail = object.customer_email || "";
      const sub           = object.subscription   || "";
      const attempt       = object.attempt_count  || "";
      await notify(env, {
        subject: `Payment failed: ${customerEmail} (attempt ${attempt})`,
        body: `
          <p>A subscription payment failed for <strong>${esc(customerEmail)}</strong>.</p>
          <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px;">
            ${row("Email",          customerEmail)}
            ${row("Subscription ID",sub)}
            ${row("Attempt #",      attempt)}
            ${row("Amount due",     object.amount_due ? `$${(object.amount_due / 100).toFixed(2)}` : "")}
          </table>
          <p style="color:#888;font-size:12px;margin-top:16px;">Stripe will retry automatically. <a href="https://dashboard.stripe.com/subscriptions/${esc(sub)}">View in Stripe</a>.</p>
        `,
      });
      break;
    }

    case "customer.subscription.updated": {
      // Only notify on status changes worth knowing about
      const prev   = event.data?.previous_attributes || {};
      const meta   = object.metadata || {};
      if (prev.status && prev.status !== object.status) {
        await notify(env, {
          subject: `Subscription status changed: ${meta.full_name || object.customer} — ${prev.status} → ${object.status}`,
          body: `
            <p>Subscription status changed for <strong>${esc(meta.full_name || object.customer)}</strong>.</p>
            <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px;">
              ${row("Name",           meta.full_name)}
              ${row("Tier",           meta.tier)}
              ${row("Previous status",prev.status)}
              ${row("New status",     object.status)}
              ${row("Subscription ID",object.id)}
            </table>
          `,
        });
      }
      break;
    }

    default:
      // Acknowledge unhandled events without error
      break;
  }

  return Response.json({ ok: true });
}

// ── Helpers ───────────────────────────────────────────────────────────────

async function d1fetch(env, sql, params = []) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params }),
    }
  );
  const d = await res.json();
  return d.result?.[0]?.results ?? [];
}

async function d1Release(env, lockerId) {
  try {
    await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          sql: "UPDATE lockers SET status='available', member_name=NULL, member_email=NULL, stripe_subscription_id=NULL, reserved_at=NULL WHERE id=?",
          params: [lockerId],
        }),
      }
    );
  } catch (e) {
    console.error("d1Release error:", e);
  }
}

async function verifyStripeSignature(header, payload, secret) {
  // header format: "t=1234,v1=abc123,v0=def456"
  const parts     = Object.fromEntries(header.split(",").map(p => p.split("=")));
  const timestamp = parts["t"];
  const v1        = parts["v1"];
  if (!timestamp || !v1) return false;

  const signed = `${timestamp}.${payload}`;
  const key    = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac    = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed));
  const hex    = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");

  // Constant-time compare
  if (hex.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ v1.charCodeAt(i);
  return diff === 0;
}

async function notify(env, { subject, body }) {
  const BREVO_KEY = env.BREVO_API_KEY;
  if (!BREVO_KEY) {
    console.warn("BREVO_API_KEY not set — skipping notification");
    return;
  }
  try {
    await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": BREVO_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: { name: "Dienstag Cigar Lounge", email: "james@apexbranding.design" },
        to: [{ email: "membership@dienstagcigars.com", name: "Dienstag Membership" }],
        subject,
        htmlContent: `<div style="font-family:Georgia,serif;max-width:600px;color:#222;">${body}</div>`,
      }),
    });
  } catch (err) {
    console.error("Stripe webhook: Brevo notify failed", err);
  }
}

function esc(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function row(label, value) {
  return `<tr>
    <td style="padding:4px 12px 4px 0;font-weight:600;color:#333;white-space:nowrap;">${esc(label)}</td>
    <td style="padding:4px 0;color:#555;">${esc(value) || "<em style='color:#aaa'>—</em>"}</td>
  </tr>`;
}
