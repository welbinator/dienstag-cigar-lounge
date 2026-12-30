/**
 * Toast Subscription Webhook Handler
 *
 * Toast calls this endpoint when subscription events occur.
 * Set the webhook URL in Toast Web: Integrations > Webhooks > https://dienstagcigar.com/api/toast-webhook
 *
 * Required Pages secrets (set via wrangler pages secret put):
 *   TOAST_WEBHOOK_SECRET  — HMAC secret from Toast's webhook config
 *   BREVO_API_KEY         — for sending notification/welcome emails
 *
 * Toast webhook event types handled:
 *   SUBSCRIPTION_CREATED        — new member subscribed
 *   SUBSCRIPTION_CANCELLED      — member cancelled
 *   SUBSCRIPTION_PAYMENT_FAILED — payment failed; needs follow-up
 *   SUBSCRIPTION_RESUMED        — cancelled subscription reactivated
 */

const TOAST_SUBSCRIPTION_EVENTS = new Set([
  "SUBSCRIPTION_CREATED",
  "SUBSCRIPTION_CANCELLED",
  "SUBSCRIPTION_PAYMENT_FAILED",
  "SUBSCRIPTION_RESUMED",
]);

export async function onRequestPost(context) {
  const { request, env } = context;

  // ── Signature verification ────────────────────────────────────────────────
  // Toast signs webhooks with HMAC-SHA256. The signature is in the
  // Toast-Signature header as "t=<timestamp>,v1=<hex_digest>".
  // Signed payload: "<timestamp>.<raw_body>"
  //
  // TODO: confirm exact header/scheme from Toast's webhook docs when setting up.
  const sigHeader = request.headers.get("Toast-Signature") || "";
  const webhookSecret = env.TOAST_WEBHOOK_SECRET;

  const rawBody = await request.text();

  if (webhookSecret) {
    const verified = await verifyToastSignature(sigHeader, rawBody, webhookSecret);
    if (!verified) {
      console.warn("Toast webhook: signature verification failed");
      return new Response("Unauthorized", { status: 401 });
    }
  } else {
    // Secret not configured yet — log and continue (dev/staging only)
    console.warn("Toast webhook: TOAST_WEBHOOK_SECRET not set, skipping verification");
  }

  // ── Parse event ───────────────────────────────────────────────────────────
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const eventType = event?.eventType || event?.type || "";
  console.log("Toast webhook received:", eventType);

  if (!TOAST_SUBSCRIPTION_EVENTS.has(eventType)) {
    // Not a subscription event — acknowledge and ignore
    return Response.json({ ok: true, ignored: true });
  }

  const subscription = event?.subscription || event?.data?.subscription || {};
  const guest = subscription.guest || {};
  const plan = subscription.plan || {};

  const memberName  = [guest.firstName, guest.lastName].filter(Boolean).join(" ") || "Member";
  const memberEmail = guest.email || "";
  const planName    = plan.name || subscription.planName || "";
  const planPrice   = plan.amount != null ? `$${(plan.amount / 100).toFixed(2)}` : "";

  // ── Handle by event type ─────────────────────────────────────────────────
  switch (eventType) {
    case "SUBSCRIPTION_CREATED":
      await notifyOwner(env, {
        subject: `New Dienstag member: ${memberName} (${planName})`,
        body: `
          <p>A new membership subscription was completed through Toast.</p>
          <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px;">
            <tr><td style="padding:4px 12px 4px 0;font-weight:600;">Name</td><td>${esc(memberName)}</td></tr>
            <tr><td style="padding:4px 12px 4px 0;font-weight:600;">Email</td><td>${esc(memberEmail)}</td></tr>
            <tr><td style="padding:4px 12px 4px 0;font-weight:600;">Plan</td><td>${esc(planName)} — ${esc(planPrice)}/mo</td></tr>
          </table>
          <p style="color:#888;font-size:12px;">View in Toast Web &gt; Finance &gt; Subscription Plans.</p>
        `,
      });
      break;

    case "SUBSCRIPTION_CANCELLED":
      await notifyOwner(env, {
        subject: `Membership cancelled: ${memberName} (${planName})`,
        body: `<p><strong>${esc(memberName)}</strong> (${esc(memberEmail)}) has cancelled their <strong>${esc(planName)}</strong> membership.</p>`,
      });
      break;

    case "SUBSCRIPTION_PAYMENT_FAILED":
      await notifyOwner(env, {
        subject: `Payment failed: ${memberName} (${planName})`,
        body: `
          <p>A subscription payment failed for <strong>${esc(memberName)}</strong> (${esc(memberEmail)}) on the <strong>${esc(planName)}</strong> plan.</p>
          <p>Toast will retry automatically. If it continues to fail the subscription may be paused. Check Toast Web for details.</p>
        `,
      });
      break;

    case "SUBSCRIPTION_RESUMED":
      await notifyOwner(env, {
        subject: `Membership resumed: ${memberName} (${planName})`,
        body: `<p><strong>${esc(memberName)}</strong> (${esc(memberEmail)}) has reactivated their <strong>${esc(planName)}</strong> membership.</p>`,
      });
      break;
  }

  return Response.json({ ok: true });
}

// ── Helpers ───────────────────────────────────────────────────────────────

async function verifyToastSignature(header, body, secret) {
  // Expected header format: "t=1234567890,v1=abc123..."
  const parts = Object.fromEntries(header.split(",").map(p => p.split("=")));
  const timestamp = parts["t"];
  const signature = parts["v1"];
  if (!timestamp || !signature) return false;

  const payload = `${timestamp}.${body}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const hex = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");
  return hex === signature;
}

async function notifyOwner(env, { subject, body }) {
  const BREVO_KEY = env.BREVO_API_KEY;
  if (!BREVO_KEY) {
    console.warn("Toast webhook: BREVO_API_KEY not set, skipping notification");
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
    console.error("Toast webhook: Brevo notify failed", err);
  }
}

function esc(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
