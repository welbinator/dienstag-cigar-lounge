/**
 * Membership Application — CF Pages Function
 *
 * 1. Validates required fields + honeypot
 * 2. Sends a notification email via Brevo to membership@dienstagcigars.com
 * 3. Creates a Stripe Checkout session (subscription mode) and returns the URL
 *    so the frontend can redirect the user to complete payment
 *
 * Required Pages secrets:
 *   BREVO_API_KEY           — Brevo transactional email
 *   STRIPE_SECRET_KEY       — Stripe secret key (sk_live_... or sk_test_...)
 *   STRIPE_PRICE_ID_FOUNDER
 *   STRIPE_PRICE_ID_KAISER
 *   STRIPE_PRICE_ID_CHANCELLOR
 *   STRIPE_PRICE_ID_OFFICER
 */

async function hashPassword(password) {
  const salt = crypto.randomUUID().replace(/-/g, "");
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
    key, 256
  );
  return `${salt}:${btoa(String.fromCharCode(...new Uint8Array(bits)))}`;
}

async function d1query(env, sql, params = []) {
  await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params }),
    }
  );
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const body = await request.json();

    // Honeypot
    if (body.website_hp) {
      return Response.json({ ok: true }); // silently swallow spam
    }

    const { full_name, preferred_name, email, mobile, age_confirmed, tier, locker_id, password } = body;
    if (!full_name || !email || !mobile || !age_confirmed || !tier || !password) {
      return Response.json(
        { ok: false, error: "Please fill in all required fields." },
        { status: 400 }
      );
    }
    if (password.length < 8) {
      return Response.json(
        { ok: false, error: "Password must be at least 8 characters." },
        { status: 400 }
      );
    }

    // Locker tiers require a locker selection
    const LOCKER_TIERS = ["founder", "founders", "kaiser"];
    const lockerTierKey = (tier || "").toLowerCase().replace(/\s+/g, "");
    if (LOCKER_TIERS.includes(lockerTierKey) && !locker_id) {
      return Response.json(
        { ok: false, error: "Please select a locker before continuing." },
        { status: 400 }
      );
    }

    // Atomically claim the locker before charging (prevents double-booking)
    if (locker_id && env.CF_ACCOUNT_ID && env.CF_D1_LOCKERS_DB_ID) {
      const lockRes = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.CF_D1_LOCKERS_DB_ID}/query`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            sql: "UPDATE lockers SET status='reserved', member_name=?, member_email=?, reserved_at=? WHERE id=? AND status='available'",
            params: [full_name, email, new Date().toISOString(), locker_id],
          }),
        }
      );
      const lockData = await lockRes.json();
      const changed = lockData?.result?.[0]?.meta?.changes ?? 0;
      if (changed === 0) {
        return Response.json(
          { ok: false, error: "That locker was just reserved. Please go back and choose another.", code: "locker_taken" },
          { status: 409 }
        );
      }
    }

    // ── Brevo notification ──────────────────────────────────────────────────
    const BREVO_KEY = env.BREVO_API_KEY;
    if (BREVO_KEY) {
      await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": BREVO_KEY,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          sender: { name: "Dienstag Cigar Lounge", email: "james@apexbranding.design" },
          to: [{ email: "membership@dienstagcigars.com", name: "Dienstag Membership" }],
          replyTo: { email, name: full_name },
          subject: `Membership Application — ${full_name} (${tier})`,
          htmlContent: buildEmail(body),
        }),
      });
    } else {
      console.warn("BREVO_API_KEY not set — skipping notification email");
    }

    // ── Stripe Checkout session ─────────────────────────────────────────────
    const STRIPE_KEY = env.STRIPE_SECRET_KEY;
    const PRICE_IDS = {
      founders:   env.STRIPE_PRICE_ID_FOUNDER,
      founder:    env.STRIPE_PRICE_ID_FOUNDER,
      kaiser:     env.STRIPE_PRICE_ID_KAISER,
      chancellor: env.STRIPE_PRICE_ID_CHANCELLOR,
      officer:    env.STRIPE_PRICE_ID_OFFICER,
    };

    const tierKey = (tier || "").toLowerCase().replace(/\s+/g, "");
    const priceId = PRICE_IDS[tierKey];

    if (STRIPE_KEY && priceId) {
      const params = new URLSearchParams({
        mode:                                          "subscription",
        customer_email:                                email,
        "line_items[0][price]":                        priceId,
        "line_items[0][quantity]":                     "1",
        success_url:                                   "https://dienstagcigars.com/membership/success?session_id={CHECKOUT_SESSION_ID}",
        cancel_url:                                    "https://dienstagcigars.com/apply",
        "subscription_data[metadata][full_name]":      full_name,
        "subscription_data[metadata][preferred_name]": preferred_name || "",
        "subscription_data[metadata][mobile]":         mobile,
        "subscription_data[metadata][tier]":           tier,
        "subscription_data[metadata][locker_id]":      locker_id || "",
      });

      const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization:  `Bearer ${STRIPE_KEY}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
      });

      if (stripeRes.ok) {
        const session = await stripeRes.json();

        // Store pending member — webhook will promote to full account on payment
        if (env.CF_ACCOUNT_ID && env.CF_D1_LOCKERS_DB_ID) {
          const pwHash = await hashPassword(password);
          await d1query(env,
            "INSERT OR REPLACE INTO pending_members (checkout_session_id, email, full_name, preferred_name, tier, locker_id, password_hash, created_at) VALUES (?,?,?,?,?,?,?,?)",
            [session.id, email.trim().toLowerCase(), full_name, preferred_name || "", tier, locker_id || null, pwHash, new Date().toISOString()]
          );
        }

        return Response.json({ ok: true, checkout_url: session.url });
      } else {
        const err = await stripeRes.json();
        console.error("Stripe session error:", err);
        // Fall through — Brevo email already sent, show pending state
      }
    } else {
      if (!STRIPE_KEY) console.warn("STRIPE_SECRET_KEY not set");
      if (!priceId)    console.warn("No Stripe price ID for tier:", tierKey);
    }

    // Stripe not configured yet (or session failed) — pending state
    return Response.json({ ok: true, checkout_url: null });

  } catch (e) {
    console.error("apply error:", e);
    return Response.json(
      { ok: false, error: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

function esc(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function row(label, value) {
  return `<tr>
    <td style="padding:7px 12px 7px 0;border-bottom:1px solid #e8e0d4;font-weight:600;color:#333;width:38%;vertical-align:top;">${label}</td>
    <td style="padding:7px 0;border-bottom:1px solid #e8e0d4;color:#555;">${esc(value) || "<em style='color:#aaa'>not provided</em>"}</td>
  </tr>`;
}

function buildEmail(data) {
  const { full_name, preferred_name, email, mobile, tier } = data;
  return `
<div style="font-family:Georgia,serif;max-width:600px;margin:0 auto;color:#222;background:#fdfaf7;border:1px solid #e0d8cc;padding:36px 40px;">
  <h2 style="margin:0 0 4px;font-size:1.6rem;color:#1a1a1a;">New Membership Application</h2>
  <p style="margin:0 0 28px;color:#888;font-size:0.85rem;font-family:Arial,sans-serif;">Member is being redirected to Stripe checkout to complete payment.</p>
  <table style="width:100%;border-collapse:collapse;margin-bottom:28px;">
    ${row("Full name", full_name)}
    ${row("Preferred name", preferred_name)}
    ${row("Email", email)}
    ${row("Mobile", mobile)}
    ${row("Membership tier", tier)}
    ${row("Age confirmed (21+)", "Yes")}
  </table>
  <p style="font-family:Arial,sans-serif;font-size:0.8rem;color:#aaa;border-top:1px solid #e8e0d4;padding-top:16px;margin:0;">
    Reply directly to this email to contact the applicant at ${esc(email)}.
  </p>
</div>`;
}
